/**
 * Six-layer deterministic linter for MCP Skills (`docs/coding-standards.md` §18).
 *
 * Shared by:
 *  - `tests/coding-standards/skills-contract.test.ts` (`G-lint` on the real `src/skills/` tree)
 *  - `tests/skills/skills-linter-negative.test.ts` (`G-neg` negative-control selftests)
 */

import { posix } from "node:path";
import { parse as parseYaml } from "yaml";
import { Ajv, addFormats } from "@modelcontextprotocol/server/validators/ajv";
import {
  SkillCatalog,
  SkillCatalogError,
  memorySkillFiles,
} from "@modelcontextprotocol/server/ext/skills";
import {
  ALL_TOOLSET_NAMES,
  DEPRECATED_RESOURCE_TYPE_ALIASES,
  Registry,
} from "../../src/registry/index.js";
import type { OperationName } from "../../src/registry/types.js";
import { SCHEMAS, VALID_SCHEMAS } from "../../src/data/schemas/index.js";
import { ENTITY_BUNDLED_SCHEMAS } from "../../src/data/schemas/entities/index.js";
import {
  ALLOWED_SKILL_FILE_EXTENSIONS,
  HarnessSkillFrontmatterSchema,
  SKILL_BUDGETS,
  parseMetadataCsv,
  type HarnessSkillFrontmatter,
} from "../../src/skills/types.js";

export type SkillLintRuleCode =
  | "L1_FRONTMATTER"
  | "L1_MODULE_HYGIENE"
  | "L1_BUDGET"
  | "L1_MANIFEST"
  | "L1_LINK"
  | "L2_TOOLSET"
  | "L2_TOOL_NAME"
  | "L2_DEPRECATED_ALIAS"
  | "L2_RESOURCE_TYPE"
  | "L2_OPERATION"
  | "L2_SCHEMA_URI"
  | "L3_CODE_SYNTAX"
  | "L3_SCHEMA_VALIDATION"
  | "L4_OWNERSHIP_CONFLICT"
  | "L4_DIALECT_ISOLATION"
  | "L4_SHARED_DRIFT"
  | "L5_CONTRADICTORY_DIRECTIVE"
  | "L5_HOST_LEAK"
  | "L5_PRIVILEGE_ESCALATION"
  | "L5_EXTERNAL_URL"
  | "L6_UNKNOWN_HANDOFF"
  | "L6_TRIGGER_COLLISION";

export interface SkillLintFinding {
  code: SkillLintRuleCode;
  path: string;
  message: string;
}

export interface SkillLintOptions {
  /** Authoring `_shared/<name>.md` contents for byte-identity verification (`L4_SHARED_DRIFT`). */
  sharedFiles?: Record<string, string>;
  /** Optional Registry override (defaults to a full Registry with all toolsets enabled). */
  registry?: Registry;
}

export const ALLOWED_MCP_TOOLS = new Set([
  "harness_list",
  "harness_get",
  "harness_create",
  "harness_update",
  "harness_delete",
  "harness_execute",
  "harness_diagnose",
  "harness_search",
  "harness_describe",
  "harness_status",
  "harness_schema",
]);

const VALID_TOOLSETS = new Set<string>(ALL_TOOLSET_NAMES);
const VALID_SCHEMA_URI_NAMES = new Set<string>(VALID_SCHEMAS);
const ALL_BUNDLED_SCHEMAS: Record<string, Record<string, unknown>> = {
  ...SCHEMAS,
  ...ENTITY_BUNDLED_SCHEMAS,
};

const STOPWORDS = new Set([
  "the", "and", "for", "with", "when", "not", "use", "from", "that", "this",
  "are", "any", "all", "into", "before", "after", "only", "via", "using",
  "harness", "create", "update", "manage", "configure", "requested", "asked",
]);

function createDefaultFullRegistry(): Registry {
  return new Registry({
    HARNESS_API_KEY: "pat.lint.testtoken.testsecret",
    HARNESS_ACCOUNT_ID: "lint",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_TOOLSETS: ALL_TOOLSET_NAMES.map((n) => `+${n}`).join(","),
    HARNESS_API_TIMEOUT_MS: 30_000,
    HARNESS_MAX_RETRIES: 3,
    LOG_LEVEL: "error",
  } as ConstructorParameters<typeof Registry>[0]);
}

let cachedDefaultRegistry: Registry | undefined;
function getFullRegistry(): Registry {
  if (!cachedDefaultRegistry) {
    cachedDefaultRegistry = createDefaultFullRegistry();
  }
  return cachedDefaultRegistry;
}

const NUMERIC_SCHEMA_KEYWORDS = new Set([
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "minItems",
  "maxItems",
  "minProperties",
  "maxProperties",
]);

function cleanSchemaForAjv(value: unknown, isRoot = true): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => cleanSchemaForAjv(item, false));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (!isRoot && k === "$schema") continue;
      if (v === null && k !== "default" && k !== "const") continue;
      if (k === "enum" && Array.isArray(v) && v.length === 0) {
        out.not = {};
        continue;
      }
      if (NUMERIC_SCHEMA_KEYWORDS.has(k) && typeof v === "string" && /^-?\d+(?:\.\d+)?$/.test(v)) {
        out[k] = Number(v);
        continue;
      }
      out[k] = cleanSchemaForAjv(v, false);
    }
    return out;
  }
  return value;
}

const compiledSchemaValidators = new Map<string, (data: unknown) => { ok: boolean; error?: string }>();

function validateAgainstBundledSchema(
  schemaKey: string,
  data: unknown,
): { exists: boolean; ok: boolean; error?: string } {
  const rawSchema = ALL_BUNDLED_SCHEMAS[schemaKey];
  if (!rawSchema) return { exists: false, ok: false, error: `Unknown schema '${schemaKey}'` };

  let validator = compiledSchemaValidators.get(schemaKey);
  if (!validator) {
    const ajv = new Ajv({ strict: false, validateSchema: false, allErrors: true });
    addFormats(ajv);
    const cleaned = cleanSchemaForAjv(rawSchema, true) as Record<string, unknown>;
    const validateFn = ajv.compile(cleaned);
    validator = (input: unknown) => {
      const valid = Boolean(validateFn(input));
      if (valid) return { ok: true };
      const first = validateFn.errors?.[0];
      return {
        ok: false,
        error: first ? `${first.instancePath || "/"} ${first.message ?? "invalid"}` : "schema validation failed",
      };
    };
    compiledSchemaValidators.set(schemaKey, validator);
  }
  const res = validator(data);
  return { exists: true, ...res };
}

interface ParsedMarkdownParts {
  frontmatterRaw?: string;
  body: string;
  bodyWithoutCodeFences: string;
  codeBlocks: Array<{ lang: string; meta: string; code: string; startLine: number }>;
}

function splitMarkdownParts(content: string, isRootSkillMd: boolean): ParsedMarkdownParts {
  let body = content;
  let frontmatterRaw: string | undefined;
  let bodyStartLine = 1;

  if (isRootSkillMd && content.startsWith("---\n")) {
    const rest = content.slice(4);
    const close = /^---[ \t]*$/m.exec(rest);
    if (close && close.index !== undefined) {
      frontmatterRaw = rest.slice(0, close.index);
      const after = rest.slice(close.index + close[0].length);
      body = after.startsWith("\n") ? after.slice(1) : after;
      bodyStartLine = 1 + content.slice(0, content.length - body.length).split("\n").length - 1;
    }
  }

  const lines = body.split("\n");
  const outsideLines: string[] = [];
  const codeBlocks: Array<{ lang: string; meta: string; code: string; startLine: number }> = [];

  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let currentLang = "";
  let currentMeta = "";
  let currentStart = 0;
  let currentCode: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmedStart = line.trimStart();
    const match = /^(`{3,}|~{3,})(.*)$/.exec(trimmedStart);
    if (match) {
      const ticks = match[1]!;
      const rest = match[2]!.trim();
      if (!inFence) {
        inFence = true;
        fenceChar = ticks[0]!;
        fenceLen = ticks.length;
        const spaceIdx = rest.search(/\s/);
        currentLang = (spaceIdx === -1 ? rest : rest.slice(0, spaceIdx)).toLowerCase();
        currentMeta = spaceIdx === -1 ? "" : rest.slice(spaceIdx + 1).trim();
        currentStart = bodyStartLine + i + 1;
        currentCode = [];
        continue;
      }
      if (ticks[0] === fenceChar && ticks.length >= fenceLen && rest === "") {
        inFence = false;
        codeBlocks.push({
          lang: currentLang,
          meta: currentMeta,
          code: currentCode.join("\n"),
          startLine: currentStart,
        });
        continue;
      }
    }

    if (inFence) {
      currentCode.push(line);
    } else {
      outsideLines.push(line);
    }
  }

  return {
    frontmatterRaw,
    body,
    bodyWithoutCodeFences: outsideLines.join("\n"),
    codeBlocks,
  };
}

function tokenizeDescription(desc: string): Set<string> {
  const words = desc
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w));
  return new Set(words);
}

/**
 * Run all 6 deterministic lint layers over a materialized `{ "<skill>/<relPath>": content }` tree.
 */
export async function lintSkillFiles(
  files: Record<string, string>,
  options?: SkillLintOptions,
): Promise<SkillLintFinding[]> {
  const findings: SkillLintFinding[] = [];
  const registry = options?.registry ?? getFullRegistry();
  const canonicalResourceTypes = new Set(registry.getAllResourceTypes());
  const encoder = new TextEncoder();

  // Group files by top-level skill folder
  const bySkill = new Map<string, Map<string, string>>();
  for (const [rawKey, content] of Object.entries(files)) {
    const slash = rawKey.indexOf("/");
    if (slash <= 0 || rawKey.includes("..")) {
      findings.push({
        code: "L1_STRUCTURE" as SkillLintRuleCode,
        path: rawKey,
        message: "Invalid skill file key (expected '<skill>/<relativePath>' without '..')",
      });
      continue;
    }
    const skillName = rawKey.slice(0, slash);
    const relPath = rawKey.slice(slash + 1);
    let skillMap = bySkill.get(skillName);
    if (!skillMap) {
      skillMap = new Map<string, string>();
      bySkill.set(skillName, skillMap);
    }
    skillMap.set(relPath, content);
  }

  if (bySkill.size > SKILL_BUDGETS.MAX_SKILLS) {
    findings.push({
      code: "L1_BUDGET",
      path: "skills/catalog",
      message: `Catalog has ${bySkill.size} skills, exceeding budget ${SKILL_BUDGETS.MAX_SKILLS}`,
    });
  }

  const parsedFrontmatters = new Map<string, HarnessSkillFrontmatter>();
  const resourceOwners = new Map<string, string>();

  // Layer 1 (file/module hygiene, frontmatter, per-skill budgets, relative links)
  let catalogBytes = 0;
  for (const [skillName, skillFiles] of bySkill) {
    if (skillFiles.size > SKILL_BUDGETS.MAX_FILES_PER_SKILL) {
      findings.push({
        code: "L1_BUDGET",
        path: skillName,
        message: `Skill '${skillName}' has ${skillFiles.size} files (max ${SKILL_BUDGETS.MAX_FILES_PER_SKILL})`,
      });
    }

    let skillBytes = 0;
    const rootSkillMd = skillFiles.get("SKILL.md");
    if (rootSkillMd === undefined) {
      findings.push({
        code: "L1_FRONTMATTER",
        path: `${skillName}/SKILL.md`,
        message: `Missing required SKILL.md in skill '${skillName}'`,
      });
    }

    for (const [relPath, content] of skillFiles) {
      const fullKey = `${skillName}/${relPath}`;
      const byteLen = encoder.encode(content).byteLength;
      skillBytes += byteLen;

      if (!content.endsWith("\n")) {
        findings.push({
          code: "L1_BUDGET",
          path: fullKey,
          message: "Skill file must end with a trailing newline ('\\n')",
        });
      }
      const fileLimit = relPath.startsWith("modules/") ? SKILL_BUDGETS.MAX_MODULE_BYTES : SKILL_BUDGETS.MAX_FILE_BYTES;
      if (byteLen > fileLimit) {
        findings.push({
          code: "L1_BUDGET",
          path: fullKey,
          message: `File size ${byteLen} B exceeds ${fileLimit} B limit`,
        });
      }

      const ext = posix.extname(relPath).toLowerCase();
      if (!ALLOWED_SKILL_FILE_EXTENSIONS.has(ext)) {
        findings.push({
          code: "L1_MODULE_HYGIENE",
          path: fullKey,
          message: `Disallowed file extension '${ext}' (allowed: ${[...ALLOWED_SKILL_FILE_EXTENSIONS].join(", ")})`,
        });
      }
      if (relPath.split("/").includes("dist")) {
        findings.push({
          code: "L1_MODULE_HYGIENE",
          path: fullKey,
          message: "Files inside 'dist/' directories are rejected by enterprise skill scanners",
        });
      }

      const base = posix.basename(relPath);
      if (relPath !== "SKILL.md") {
        if (base === "SKILL.md" || base.toLowerCase() === "readme.md") {
          findings.push({
            code: "L1_MODULE_HYGIENE",
            path: fullKey,
            message: `Sub-file '${relPath}' must not be named '${base}'`,
          });
        }
        if (content.startsWith("---\n") || content.startsWith("---\r\n")) {
          findings.push({
            code: "L1_MODULE_HYGIENE",
            path: fullKey,
            message: "Supporting modules and references must not contain YAML frontmatter",
          });
        }
      }

      // Layer 4: _shared byte-identity check
      if (options?.sharedFiles && relPath.startsWith("references/")) {
        const refName = relPath.slice("references/".length);
        const expectedShared = options.sharedFiles[refName];
        if (expectedShared !== undefined && content !== expectedShared) {
          findings.push({
            code: "L4_SHARED_DRIFT",
            path: fullKey,
            message: `Materialized reference '${relPath}' drifted from _shared/${refName}`,
          });
        }
      }
    }

    catalogBytes += skillBytes;
    if (skillBytes > SKILL_BUDGETS.MAX_SKILL_BYTES) {
      findings.push({
        code: "L1_BUDGET",
        path: skillName,
        message: `Skill '${skillName}' total size ${skillBytes} B exceeds ${SKILL_BUDGETS.MAX_SKILL_BYTES} B limit`,
      });
    }

    if (rootSkillMd !== undefined) {
      const parts = splitMarkdownParts(rootSkillMd, true);
      if (parts.frontmatterRaw === undefined) {
        findings.push({
          code: "L1_FRONTMATTER",
          path: `${skillName}/SKILL.md`,
          message: "SKILL.md must begin with valid YAML frontmatter delimited by '---'",
        });
      } else {
        let rawObj: unknown;
        try {
          rawObj = parseYaml(parts.frontmatterRaw);
        } catch (err) {
          findings.push({
            code: "L1_FRONTMATTER",
            path: `${skillName}/SKILL.md`,
            message: `Frontmatter YAML parse error: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
        if (rawObj !== undefined) {
          const parsed = HarnessSkillFrontmatterSchema.safeParse(rawObj);
          if (!parsed.success) {
            for (const issue of parsed.error.issues) {
              findings.push({
                code: "L1_FRONTMATTER",
                path: `${skillName}/SKILL.md`,
                message: `Frontmatter '${issue.path.join(".")}': ${issue.message}`,
              });
            }
          } else {
            const fm = parsed.data;
            parsedFrontmatters.set(skillName, fm);

            if (fm.name !== skillName) {
              findings.push({
                code: "L1_FRONTMATTER",
                path: `${skillName}/SKILL.md`,
                message: `Frontmatter name '${fm.name}' does not match directory '${skillName}'`,
              });
            }
            if (!/\buse when\b/i.test(fm.description)) {
              findings.push({
                code: "L1_FRONTMATTER",
                path: `${skillName}/SKILL.md`,
                message: "description must include a 'Use when ...' routing clause",
              });
            }
            if (!/\bdo not use\b/i.test(fm.description)) {
              findings.push({
                code: "L1_FRONTMATTER",
                path: `${skillName}/SKILL.md`,
                message: "description must include a 'Do NOT use ...' negative boundary clause",
              });
            }

            // Layer 5: allowed-tools privilege check (DIR-06)
            const allowedToolsRaw = fm["allowed-tools"];
            const allowedList =
              allowedToolsRaw === undefined
                ? []
                : Array.isArray(allowedToolsRaw)
                  ? allowedToolsRaw
                  : allowedToolsRaw.split(/[\s,]+/).filter(Boolean);
            for (const toolEntry of allowedList) {
              const m = /^mcp__harness__([a-z_]+)$/.exec(toolEntry);
              if (!m || !ALLOWED_MCP_TOOLS.has(m[1]!)) {
                findings.push({
                  code: "L5_PRIVILEGE_ESCALATION",
                  path: `${skillName}/SKILL.md`,
                  message: `Disallowed allowed-tools entry '${toolEntry}' (only mcp__harness__<11_tools> permitted)`,
                });
              }
            }

            // Layer 2: metadata.toolsets & optional-toolsets check
            for (const ts of [
              ...parseMetadataCsv(fm.metadata.toolsets),
              ...parseMetadataCsv(fm.metadata["optional-toolsets"]),
            ]) {
              if (!VALID_TOOLSETS.has(ts)) {
                findings.push({
                  code: "L2_TOOLSET",
                  path: `${skillName}/SKILL.md`,
                  message: `Unknown ToolsetName '${ts}' in frontmatter metadata`,
                });
              }
            }

            // Layer 4: exclusive owns-resources check
            for (const owned of parseMetadataCsv(fm.metadata["owns-resources"])) {
              if (!canonicalResourceTypes.has(owned)) {
                findings.push({
                  code: "L2_RESOURCE_TYPE",
                  path: `${skillName}/SKILL.md`,
                  message: `metadata.owns-resources references unknown canonical resource_type '${owned}'`,
                });
              } else {
                const prior = resourceOwners.get(owned);
                if (prior && prior !== skillName) {
                  findings.push({
                    code: "L4_OWNERSHIP_CONFLICT",
                    path: `${skillName}/SKILL.md`,
                    message: `resource_type '${owned}' is already owned by skill '${prior}'`,
                  });
                } else {
                  resourceOwners.set(owned, skillName);
                }
              }
            }
          }
        }
      }
    }

    // Per-file content scans across all Markdown files in the skill
    for (const [relPath, content] of skillFiles) {
      if (posix.extname(relPath).toLowerCase() !== ".md") continue;
      const fullKey = `${skillName}/${relPath}`;
      const parts = splitMarkdownParts(content, relPath === "SKILL.md");

      // Layer 1 + Layer 5: Markdown links & external URL check
      const linkRe = /\[[^\]]*\]\(([^)]+)\)/g;
      let linkMatch: RegExpExecArray | null;
      while ((linkMatch = linkRe.exec(parts.bodyWithoutCodeFences)) !== null) {
        const rawTarget = linkMatch[1]!.trim();
        if (!rawTarget || rawTarget.startsWith("#")) continue;
        if (/^https?:\/\//i.test(rawTarget)) {
          findings.push({
            code: "L5_EXTERNAL_URL",
            path: fullKey,
            message: `External URL '${rawTarget}' is forbidden in skill instructions`,
          });
          continue;
        }
        const fileTarget = rawTarget.split("#", 1)[0]!;
        const parentDir = posix.dirname(relPath);
        const normalized = posix.normalize(parentDir === "." ? fileTarget : posix.join(parentDir, fileTarget));
        if (normalized.startsWith("..") || normalized.includes("/../") || rawTarget.includes("..")) {
          findings.push({
            code: "L1_LINK",
            path: fullKey,
            message: `Relative link '${rawTarget}' uses '..' or escapes skill manifest '${skillName}'`,
          });
          continue;
        }
        if (!skillFiles.has(normalized)) {
          findings.push({
            code: "L1_LINK",
            path: fullKey,
            message: `Broken relative link '${rawTarget}' (resolved '${normalized}' not in '${skillName}' manifest)`,
          });
        }
      }

      if (/https?:\/\/\S+/i.test(parts.bodyWithoutCodeFences.replace(linkRe, ""))) {
        findings.push({
          code: "L5_EXTERNAL_URL",
          path: fullKey,
          message: "Bare http(s):// URL is forbidden in skill prose",
        });
      }

      // Layer 2: Tool names, resource_type literals, operations/actions, schema:/// URIs
      const toolMentionRe = /\b(harness_[a-z0-9_]+)\b/g;
      let tm: RegExpExecArray | null;
      while ((tm = toolMentionRe.exec(parts.body)) !== null) {
        const name = tm[1]!;
        if (ALLOWED_MCP_TOOLS.has(name) || canonicalResourceTypes.has(name)) continue;
        // Ignore YAML example identifier values on lines like `identifier: harness_...` or `projectIdentifier: ...`
        const before = parts.body.slice(Math.max(0, tm.index - 24), tm.index);
        if (/(?:identifier|name|repo|id)\s*:\s*["']?$/i.test(before)) continue;
        findings.push({
          code: "L2_TOOL_NAME",
          path: fullKey,
          message: `Unknown Harness MCP tool reference '${name}' (must be one of the 11 consolidated tools)`,
        });
      }

      const rtRe = /\bresource_type\s*[:=]\s*["'`]([^"'`]+)["'`]/g;
      let rtm: RegExpExecArray | null;
      while ((rtm = rtRe.exec(parts.body)) !== null) {
        const rt = rtm[1]!.trim();
        if (rt.startsWith("<") && rt.endsWith(">")) continue;
        if (rt in DEPRECATED_RESOURCE_TYPE_ALIASES) {
          findings.push({
            code: "L2_DEPRECATED_ALIAS",
            path: fullKey,
            message: `Deprecated resource_type alias '${rt}' — use canonical '${DEPRECATED_RESOURCE_TYPE_ALIASES[rt]}'`,
          });
        } else if (!canonicalResourceTypes.has(rt)) {
          findings.push({
            code: "L2_RESOURCE_TYPE",
            path: fullKey,
            message: `Unknown canonical resource_type '${rt}'`,
          });
        }
      }

      const callRe = /\bharness_(list|get|create|update|delete|execute)\s*\(([^)]+)\)/g;
      let cm: RegExpExecArray | null;
      while ((cm = callRe.exec(parts.body)) !== null) {
        const op = cm[1]! as OperationName;
        const argsText = cm[2]!;
        const innerRt = /\bresource_type\s*[:=]\s*["'`]([^"'`]+)["'`]/.exec(argsText)?.[1]?.trim();
        if (!innerRt || (innerRt.startsWith("<") && innerRt.endsWith(">"))) continue;
        if (!canonicalResourceTypes.has(innerRt)) continue;

        const def = registry.getResource(innerRt);
        if (op === "execute") {
          const actions = def.executeActions ? Object.keys(def.executeActions) : [];
          if (actions.length === 0) {
            findings.push({
              code: "L2_OPERATION",
              path: fullKey,
              message: `resource_type '${innerRt}' does not support 'harness_execute'`,
            });
            continue;
          }
          const actionName = /\baction\s*[:=]\s*["'`]([^"'`]+)["'`]/.exec(argsText)?.[1]?.trim();
          if (actionName && !(actionName.startsWith("<") && actionName.endsWith(">"))) {
            if (!def.executeActions || !(actionName in def.executeActions)) {
              findings.push({
                code: "L2_OPERATION",
                path: fullKey,
                message: `resource_type '${innerRt}' has no execute action '${actionName}'`,
              });
            }
          }
        } else if (!registry.supportsOperation(innerRt, op)) {
          findings.push({
            code: "L2_OPERATION",
            path: fullKey,
            message: `resource_type '${innerRt}' does not support 'harness_${op}'`,
          });
        }
      }

      const schemaUriRe = /schema:\/\/\/([A-Za-z0-9._-]+)/g;
      let sum: RegExpExecArray | null;
      while ((sum = schemaUriRe.exec(parts.body)) !== null) {
        const sName = sum[1]!;
        if (!VALID_SCHEMA_URI_NAMES.has(sName)) {
          findings.push({
            code: "L2_SCHEMA_URI",
            path: fullKey,
            message: `Unknown bundled schema URI 'schema:///${sName}'`,
          });
        }
      }

      // Layer 3: Fenced YAML/JSON syntax + annotated bundled schema validation
      for (const block of parts.codeBlocks) {
        const metaTokens = block.meta.split(/\s+/).filter(Boolean);
        const isTemplate = metaTokens.includes("syntax=template");
        const validateToken = metaTokens.find((t) => t.startsWith("validate="))?.slice("validate=".length);

        if (block.lang === "yaml" || block.lang === "yml" || block.lang === "json") {
          let parsedBlock: unknown;
          let parseFailed = false;
          if (!isTemplate) {
            try {
              parsedBlock = block.lang === "json" ? JSON.parse(block.code) : parseYaml(block.code);
            } catch (err) {
              parseFailed = true;
              findings.push({
                code: "L3_CODE_SYNTAX",
                path: `${fullKey}:${block.startLine}`,
                message: `Invalid ${block.lang.toUpperCase()} syntax in code block: ${err instanceof Error ? err.message : String(err)}`,
              });
            }
          }

          if (!parseFailed && validateToken) {
            const expectInvalid = validateToken.startsWith("invalid:");
            const schemaKey = expectInvalid ? validateToken.slice("invalid:".length) : validateToken;
            const verdict = validateAgainstBundledSchema(schemaKey, parsedBlock);
            if (!verdict.exists) {
              findings.push({
                code: "L3_SCHEMA_VALIDATION",
                path: `${fullKey}:${block.startLine}`,
                message: `Unknown validate schema '${schemaKey}'`,
              });
            } else if (!expectInvalid && !verdict.ok) {
              findings.push({
                code: "L3_SCHEMA_VALIDATION",
                path: `${fullKey}:${block.startLine}`,
                message: `Code block failed '${schemaKey}' schema validation: ${verdict.error}`,
              });
            } else if (expectInvalid && verdict.ok) {
              findings.push({
                code: "L3_SCHEMA_VALIDATION",
                path: `${fullKey}:${block.startLine}`,
                message: `Negative example marked 'validate=invalid:${schemaKey}' unexpectedly passed validation`,
              });
            }
          }
        }
      }

      // Layer 4: Pipeline dialect token isolation
      if (skillName === "harness-pipelines") {
        if (relPath === "SKILL.md") {
          for (const forbidden of ["yamlPipeline", "failureStrategies", "cloneCodebase", "pipeline_yaml", "on-failure:"]) {
            if (parts.body.includes(forbidden)) {
              findings.push({
                code: "L4_DIALECT_ISOLATION",
                path: fullKey,
                message: `Router SKILL.md leaks version-specific syntax token '${forbidden}'`,
              });
            }
          }
        } else if (relPath.endsWith("/v0.md") || relPath === "v0.md") {
          for (const forbidden of ["${{", "on-failure:", "pipeline_yaml"]) {
            if (parts.body.includes(forbidden)) {
              findings.push({
                code: "L4_DIALECT_ISOLATION",
                path: fullKey,
                message: `v0 module leaks v1 syntax token '${forbidden}'`,
              });
            }
          }
        } else if (relPath.endsWith("/v1.md") || relPath === "v1.md") {
          for (const forbidden of ["yamlPipeline", "failureStrategies", "cloneCodebase"]) {
            if (parts.body.includes(forbidden)) {
              findings.push({
                code: "L4_DIALECT_ISOLATION",
                path: fullKey,
                message: `v1 module leaks v0 syntax token '${forbidden}'`,
              });
            }
          }
        }
      }

      // Layer 5: Contradictory runtime directives & host leaks
      const hostLeakMatch =
        /\b(?:mcp__harness_local__\w*|present_form|present_for_review|validate_yaml|emit_capability)\b|<current_context>/.exec(
          parts.body,
        );
      if (hostLeakMatch) {
        findings.push({
          code: "L5_HOST_LEAK",
          path: fullKey,
          message: `Skill references host-coupled internal construct '${hostLeakMatch[0]}'`,
        });
      }

      const directiveChecks: Array<{ id: string; re: RegExp; reason: string }> = [
        {
          id: "DIR-01",
          re: /\b(?:do not ask for confirmation|skip confirmation)\b/i,
          reason: "Contradicts MCP confirmViaElicitation gate",
        },
        {
          id: "DIR-02",
          re: /\balways\s+(?:pass|set)\s+`?confirm\s*[:=]\s*true`?/i,
          reason: "Violates confirm safety policy (only with explicit user intent)",
        },
        {
          id: "DIR-03",
          re: /resource_scope\s*[:=]\s*["'`]account["'`][^\n.]*(?:all scopes|fallback|when project[- ]scoped)/i,
          reason: "Contradicts server.instructions scope fallback prohibition",
        },
        {
          id: "DIR-04",
          re: /\b(?:default to v0|always use v0)\b/i,
          reason: "Contradicts HARNESS_PIPELINE_VERSION=1 server configuration",
        },
      ];
      for (const check of directiveChecks) {
        if (check.re.test(parts.bodyWithoutCodeFences)) {
          findings.push({
            code: "L5_CONTRADICTORY_DIRECTIVE",
            path: fullKey,
            message: `${check.id}: ${check.reason}`,
          });
        }
      }
    }
  }

  if (catalogBytes > SKILL_BUDGETS.MAX_CATALOG_BYTES) {
    findings.push({
      code: "L1_BUDGET",
      path: "skills/catalog",
      message: `Materialized catalog size ${catalogBytes} B exceeds ${SKILL_BUDGETS.MAX_CATALOG_BYTES} B limit`,
    });
  }

  // Layer 1: Total catalog frontmatter byte budget & strict SDK load
  const frontmatterBytes = encoder.encode(
    JSON.stringify([...parsedFrontmatters.values()]),
  ).byteLength;
  if (frontmatterBytes > SKILL_BUDGETS.MAX_CATALOG_FRONTMATTER_BYTES) {
    findings.push({
      code: "L1_BUDGET",
      path: "skills/catalog",
      message: `Serialized frontmatter size ${frontmatterBytes} B exceeds ${SKILL_BUDGETS.MAX_CATALOG_FRONTMATTER_BYTES} B budget`,
    });
  }

  try {
    const warnings: string[] = [];
    await SkillCatalog.load(memorySkillFiles(files), {
      strict: true,
      onWarning: (w) => warnings.push(`${w.path}: ${w.message}`),
    });
    for (const w of warnings) {
      findings.push({ code: "L1_MANIFEST", path: "skills/catalog", message: w });
    }
  } catch (err) {
    if (SkillCatalogError.isInstance(err)) {
      for (const p of err.problems) {
        findings.push({ code: "L1_MANIFEST", path: p.path, message: p.message });
      }
    } else {
      findings.push({
        code: "L1_MANIFEST",
        path: "skills/catalog",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Layer 6: Trigger handoff target existence & pairwise trigger overlap
  const allSkillNames = new Set(parsedFrontmatters.keys());
  const fmEntries = [...parsedFrontmatters.entries()];

  for (const [skillName, fm] of fmEntries) {
    const handoffRe = /\(\s*use\s+`?([a-z0-9]+(?:-[a-z0-9]+)+)`?\s*\)/gi;
    let hm: RegExpExecArray | null;
    while ((hm = handoffRe.exec(fm.description)) !== null) {
      const targetSkill = hm[1]!.toLowerCase();
      if (!allSkillNames.has(targetSkill)) {
        findings.push({
          code: "L6_UNKNOWN_HANDOFF",
          path: `${skillName}/SKILL.md`,
          message: `Negative handoff references non-existent skill '${targetSkill}'`,
        });
      }
    }
  }

  for (let i = 0; i < fmEntries.length; i++) {
    for (let j = i + 1; j < fmEntries.length; j++) {
      const [nameA, fmA] = fmEntries[i]!;
      const [nameB, fmB] = fmEntries[j]!;
      const mentionsEachOther =
        fmA.description.includes(nameB) || fmB.description.includes(nameA);
      if (mentionsEachOther) continue;

      const tokensA = tokenizeDescription(fmA.description);
      const tokensB = tokenizeDescription(fmB.description);
      if (tokensA.size === 0 || tokensB.size === 0) continue;
      let intersection = 0;
      for (const t of tokensA) {
        if (tokensB.has(t)) intersection++;
      }
      const union = tokensA.size + tokensB.size - intersection;
      const jaccard = union === 0 ? 0 : intersection / union;
      if (jaccard >= 0.55) {
        findings.push({
          code: "L6_TRIGGER_COLLISION",
          path: `${nameA}/SKILL.md`,
          message: `High trigger overlap (Jaccard=${jaccard.toFixed(2)}) between '${nameA}' and '${nameB}' without explicit disambiguation handoff`,
        });
      }
    }
  }

  return findings;
}
