import { createHash } from "node:crypto";
import { ProtocolError, ProtocolErrorCode, type McpServer, type Resource } from "@modelcontextprotocol/server";
import {
  DIRECTORY_MIME_TYPE,
  SkillsExtension,
  type Skill,
  type SkillReadResult,
  type SkillSource,
} from "@modelcontextprotocol/server/ext/skills";
import type { Config } from "../config.js";
import type { Registry } from "../registry/index.js";
import { createLogger } from "../utils/logger.js";
import { getBundledSkillCatalog } from "./loader.js";
import {
  SKILLS_EXTENSION_ID,
  parseMetadataCsv,
  type HarnessSkillMetadata,
  type IndexedSkill,
  type LoadedSkillCatalog,
} from "./types.js";

const log = createLogger("skills");

export { SKILLS_EXTENSION_ID };

const DEFAULT_PAGE_SIZE = 100;

export function skillsEnabled(config: Config): boolean {
  return config.HARNESS_MCP_SKILLS !== "off";
}

/**
 * Determine whether a skill's required toolsets and write requirements are satisfied
 * by the active session's `Registry` and `HARNESS_READ_ONLY` setting (INV-08).
 */
export function isSkillPermitted(
  metadata: HarnessSkillMetadata,
  enabledToolsets: ReadonlySet<string>,
  readOnly: boolean,
): boolean {
  if (readOnly && metadata["requires-write"] === "true") {
    return false;
  }
  const required = parseMetadataCsv(metadata.toolsets);
  const mode = metadata["toolsets-mode"] ?? "all";
  if (mode === "any") {
    return required.some((t) => enabledToolsets.has(t));
  }
  return required.every((t) => enabledToolsets.has(t));
}

function canonicalizeSkillUri(uri: string): string {
  try {
    const parsed = new URL(uri);
    return parsed.href;
  } catch {
    return uri;
  }
}

function encodeCursor(uri: string): string {
  return Buffer.from(uri, "utf8").toString("base64url");
}

function decodeCursor(cursor: string): string | undefined {
  try {
    const decoded = Buffer.from(cursor, "base64url").toString("utf8");
    return decoded.startsWith("skill://") ? decoded : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Build a `SkillSource` filtered by the session's active `Registry` toolsets
 * and `HARNESS_READ_ONLY` flag.
 *
 * `listResources` is intentionally omitted so skill Markdown files do not clutter
 * general `@` data-resource listings (`resources/list`), while `resources/read`
 * serves every permitted `skill://<name>/...` file with SHA-256 verification.
 */
export function createRegistryFilteredSkillSource(
  registry: Registry,
  config: Config,
  catalogProvider: () => Promise<LoadedSkillCatalog> = getBundledSkillCatalog,
): SkillSource {
  const enabledToolsets = new Set(registry.getAllToolsets().map((t) => t.name));
  const readOnly = Boolean(config.HARNESS_READ_ONLY);

  const permitted = (entry: IndexedSkill): boolean =>
    isSkillPermitted(entry.frontmatter.metadata, enabledToolsets, readOnly);

  return {
    async list({ cursor }): Promise<{ skills: Skill[]; nextCursor?: string }> {
      const catalog = await catalogProvider();
      const visible = catalog.skills.filter(permitted).map((s) => s.skill);

      let start = 0;
      if (cursor !== undefined) {
        const afterUri = decodeCursor(cursor);
        if (afterUri === undefined) {
          throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid cursor");
        }
        const idx = visible.findIndex((s) => s.uri > afterUri);
        start = idx === -1 ? visible.length : idx;
      }

      const page = visible.slice(start, start + DEFAULT_PAGE_SIZE);
      const last = page.at(-1);
      if (start + DEFAULT_PAGE_SIZE < visible.length && last !== undefined) {
        return { skills: page, nextCursor: encodeCursor(last.uri) };
      }
      return { skills: page };
    },

    async get(uri: string): Promise<Skill | undefined> {
      const catalog = await catalogProvider();
      const entry = catalog.bySkillUri.get(canonicalizeSkillUri(uri));
      if (!entry || !permitted(entry)) return undefined;
      return entry.skill;
    },

    async read(uri: string): Promise<SkillReadResult | undefined> {
      const catalog = await catalogProvider();
      const canonical = canonicalizeSkillUri(uri);
      const owner = catalog.fileOwnerByUri.get(canonical);
      if (!owner || !permitted(owner)) return undefined;
      const file = owner.files.get(canonical);
      if (!file) return undefined;

      const digest = `sha256:${createHash("sha256").update(file.bytes).digest("hex")}`;
      if (file.bytes.byteLength !== file.size || digest !== file.digest) {
        log.error("Skill file integrity check failed", { uri: canonical });
        throw new Error(`Skill integrity verification failed for ${canonical}`);
      }
      return { text: file.text, mimeType: file.mimeType };
    },

    async readDirectory(
      uri: string,
      { cursor }: { cursor?: string },
    ): Promise<{ resources: Resource[]; nextCursor?: string } | undefined> {
      const catalog = await catalogProvider();
      const canonical = canonicalizeSkillUri(uri).replace(/\/+$/, "");
      if (!canonical.startsWith("skill://")) return undefined;

      const rest = canonical.slice("skill://".length);
      if (!rest) return undefined;

      const firstSlash = rest.indexOf("/");
      const skillName = firstSlash === -1 ? rest : rest.slice(0, firstSlash);

      const owner = catalog.bySkillUri.get(`skill://${skillName}/SKILL.md`);
      if (!owner || !permitted(owner)) return undefined;

      const prefix = `${canonical}/`;
      const childrenByUri = new Map<string, Resource>();
      for (const file of owner.files.values()) {
        if (!file.uri.startsWith(prefix)) continue;
        const remainder = file.uri.slice(prefix.length);
        if (!remainder) continue;

        const slashIdx = remainder.indexOf("/");
        if (slashIdx === -1) {
          childrenByUri.set(file.uri, {
            uri: file.uri,
            name: decodeURIComponent(remainder),
            mimeType: file.mimeType,
            size: file.size,
          });
        } else {
          const encodedDirName = remainder.slice(0, slashIdx);
          const dirUri = `${canonical}/${encodedDirName}`;
          if (!childrenByUri.has(dirUri)) {
            childrenByUri.set(dirUri, {
              uri: dirUri,
              name: decodeURIComponent(encodedDirName),
              mimeType: DIRECTORY_MIME_TYPE,
            });
          }
        }
      }

      if (childrenByUri.size === 0) return undefined;

      const sorted = [...childrenByUri.values()].sort((a, b) =>
        a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0,
      );
      let start = 0;
      if (cursor !== undefined) {
        const afterUri = decodeCursor(cursor);
        if (afterUri === undefined) {
          throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid cursor");
        }
        const idx = sorted.findIndex((r) => r.uri > afterUri);
        start = idx === -1 ? sorted.length : idx;
      }

      const page = sorted.slice(start, start + DEFAULT_PAGE_SIZE);
      const last = page.at(-1);
      if (start + DEFAULT_PAGE_SIZE < sorted.length && last !== undefined) {
        return { resources: page, nextCursor: encodeCursor(last.uri) };
      }
      return { resources: page };
    },
  };
}

/**
 * Attach the MCP Skills extension (`io.modelcontextprotocol/skills`, SEP-2640)
 * to `server` when `HARNESS_MCP_SKILLS` is enabled (`auto`).
 */
export function attachHarnessSkills(
  server: McpServer,
  registry: Registry,
  config: Config,
  catalogProvider?: () => Promise<LoadedSkillCatalog>,
): void {
  if (!skillsEnabled(config)) return;

  const ext = new SkillsExtension({
    source: createRegistryFilteredSkillSource(registry, config, catalogProvider),
    cacheHint: { ttlMs: 60_000, cacheScope: "private" },
    strict: true,
    onWarning: (w) => log.warn("Skills extension warning", { path: w.path, message: w.message }),
  });
  ext.attach(server);
}
