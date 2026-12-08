import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, posix } from "node:path";
import {
  SkillCatalog,
  memorySkillFiles,
  type SkillWarning,
} from "@modelcontextprotocol/server/ext/skills";
import { createLogger } from "../utils/logger.js";
import {
  ALLOWED_SKILL_FILE_EXTENSIONS,
  HarnessSkillFrontmatterSchema,
  type IndexedSkill,
  type IndexedSkillFile,
  type LoadedSkillCatalog,
} from "./types.js";

const log = createLogger("skills");

const INCLUDE_DIRECTIVE_RE = /^[ \t]*<!--\s*@include\s+_shared\/([A-Za-z0-9._-]+\.md)\s*-->[ \t]*$/gm;

function mimeTypeForPath(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case ".md":
      return "text/markdown";
    case ".yaml":
    case ".yml":
      return "application/yaml";
    case ".json":
      return "application/json";
    default:
      return "text/plain";
  }
}

function sha256HexPrefixed(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function normalizeSkillText(raw: string): string {
  const lf = raw.replaceAll("\r\n", "\n");
  return lf.endsWith("\n") ? lf : `${lf}\n`;
}

/**
 * Expand `<!-- @include _shared/<file>.md -->` markers against the `_shared` map,
 * and copy any `_shared/<file>.md` referenced via `references/<file>.md` Markdown links
 * into `<skill>/references/<file>.md` when not already authored locally.
 */
export function materializeSkillFilesFromDisk(
  catalogDir: string,
  sharedDir?: string,
): Record<string, string> {
  if (!existsSync(catalogDir)) return {};

  const sharedFiles = new Map<string, string>();
  if (sharedDir && existsSync(sharedDir)) {
    for (const entry of readdirSync(sharedDir).sort()) {
      if (entry.startsWith(".")) continue;
      const full = join(sharedDir, entry);
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) {
        throw new Error(`Symlink forbidden in skills _shared directory: ${full}`);
      }
      if (stat.isFile() && ALLOWED_SKILL_FILE_EXTENSIONS.has(extname(entry).toLowerCase())) {
        sharedFiles.set(entry, normalizeSkillText(readFileSync(full, "utf8")));
      }
    }
  }

  const out: Record<string, string> = {};

  function walkSkill(skillName: string, absDir: string, relPrefix: string): void {
    for (const entry of readdirSync(absDir).sort()) {
      if (entry.startsWith(".")) continue;
      const full = join(absDir, entry);
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) {
        throw new Error(`Symlink forbidden in skill '${skillName}': ${full}`);
      }
      const relPath = relPrefix ? posix.join(relPrefix, entry) : entry;
      if (stat.isDirectory()) {
        walkSkill(skillName, full, relPath);
        continue;
      }
      if (!stat.isFile()) {
        throw new Error(`Unsupported special file in skill '${skillName}': ${full}`);
      }
      let text = normalizeSkillText(readFileSync(full, "utf8"));
      text = text.replace(INCLUDE_DIRECTIVE_RE, (_match, sharedName: string) => {
        const shared = sharedFiles.get(sharedName);
        if (shared === undefined) {
          throw new Error(`Skill '${skillName}/${relPath}' includes unknown _shared file '${sharedName}'`);
        }
        return shared.trimEnd();
      });
      out[posix.join(skillName, relPath)] = normalizeSkillText(text);
    }
  }

  for (const skillName of readdirSync(catalogDir).sort()) {
    if (skillName.startsWith(".")) continue;
    const skillDir = join(catalogDir, skillName);
    const stat = lstatSync(skillDir);
    if (stat.isSymbolicLink()) {
      throw new Error(`Symlink forbidden in skills catalog: ${skillDir}`);
    }
    if (!stat.isDirectory()) continue;
    walkSkill(skillName, skillDir, "");

    // Materialize any shared reference linked as `references/<sharedName>` when not overridden locally.
    const prefix = `${skillName}/`;
    const skillTexts = Object.entries(out)
      .filter(([k]) => k.startsWith(prefix))
      .map(([, v]) => v);
    for (const [sharedName, sharedContent] of sharedFiles) {
      const targetKey = posix.join(skillName, "references", sharedName);
      if (targetKey in out) continue;
      const needle = `references/${sharedName}`;
      if (skillTexts.some((t) => t.includes(needle))) {
        out[targetKey] = sharedContent;
      }
    }
  }

  return out;
}

/**
 * Build a validated, immutable `LoadedSkillCatalog` from an in-memory `{ "<skill>/<path>": content }` record.
 */
export async function buildLoadedSkillCatalog(
  rawFiles: Record<string, string>,
  options?: { onWarning?: (warning: SkillWarning) => void },
): Promise<LoadedSkillCatalog> {
  const normalizedFiles: Record<string, string> = {};
  for (const [key, content] of Object.entries(rawFiles)) {
    normalizedFiles[key] = content;
  }

  const warn =
    options?.onWarning ??
    ((w: SkillWarning) => log.warn("Skill catalog warning", { path: w.path, message: w.message }));

  const sdkCatalog = await SkillCatalog.load(memorySkillFiles(normalizedFiles), {
    strict: true,
    onWarning: warn,
  });

  const encoder = new TextEncoder();
  const skills: IndexedSkill[] = [];
  const bySkillUri = new Map<string, IndexedSkill>();
  const fileOwnerByUri = new Map<string, IndexedSkill>();

  for (const entry of sdkCatalog.entries) {
    const parsedFm = HarnessSkillFrontmatterSchema.parse(entry.frontmatter);
    if (!Array.isArray(entry.resources)) {
      throw new Error(`Dynamic skill manifests are forbidden (${entry.uri})`);
    }

    const files = new Map<string, IndexedSkillFile>();
    const uriPrefix = `skill://${parsedFm.name}/`;
    for (const res of entry.resources) {
      if (!res.uri.startsWith(uriPrefix)) {
        throw new Error(`Manifest URI '${res.uri}' escapes skill root '${uriPrefix}'`);
      }
      const encodedRelativePath = res.uri.slice(uriPrefix.length);
      const relativePath = encodedRelativePath
        .split("/")
        .map((segment) => decodeURIComponent(segment))
        .join("/");
      const mapKey = `${parsedFm.name}/${relativePath}`;
      const text = normalizedFiles[mapKey];
      if (text === undefined) {
        throw new Error(`Missing materialized skill file '${mapKey}' for URI '${res.uri}'`);
      }
      const bytes = encoder.encode(text);
      const digest = sha256HexPrefixed(bytes);
      if (bytes.byteLength !== res.size || digest !== res.digest) {
        throw new Error(`Digest/size mismatch on '${res.uri}'`);
      }
      files.set(res.uri, {
        uri: res.uri,
        relativePath,
        text,
        bytes,
        mimeType: mimeTypeForPath(relativePath),
        digest,
        size: bytes.byteLength,
      });
    }

    const indexed: IndexedSkill = {
      uri: entry.uri,
      name: parsedFm.name,
      skill: entry,
      frontmatter: parsedFm,
      files,
    };
    skills.push(indexed);
    bySkillUri.set(entry.uri, indexed);
    for (const fileUri of files.keys()) {
      fileOwnerByUri.set(fileUri, indexed);
    }
  }

  return { skills, bySkillUri, fileOwnerByUri };
}

let cachedDefaultCatalogPromise: Promise<LoadedSkillCatalog> | undefined;

/**
 * Resolve and load the bundled skill catalog once per process.
 * Works identically in compiled `build/skills/` (including Docker and `.mcpb` `server/skills/`)
 * and when running TypeScript directly under Vitest (`src/skills/`).
 */
export function getBundledSkillCatalog(): Promise<LoadedSkillCatalog> {
  if (!cachedDefaultCatalogPromise) {
    cachedDefaultCatalogPromise = (async () => {
      const localCatalogDir = join(import.meta.dirname, "catalog");
      const localSharedDir = join(import.meta.dirname, "_shared");
      const files = materializeSkillFilesFromDisk(
        localCatalogDir,
        existsSync(localSharedDir) ? localSharedDir : undefined,
      );
      return buildLoadedSkillCatalog(files);
    })();
  }
  return cachedDefaultCatalogPromise;
}
