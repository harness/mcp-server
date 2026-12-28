import * as z from "zod/v4";
import { SKILLS_EXTENSION_ID, type Skill } from "@modelcontextprotocol/server/ext/skills";

export { SKILLS_EXTENSION_ID, type Skill };

/**
 * Hard architectural & enterprise-scanner budgets enforced by `pnpm standards:check`
 * (see docs/coding-standards.md §18, INV-03..INV-05).
 */
export const SKILL_BUDGETS = {
  /** Maximum discoverable domain-router SKILL.md entries across the server. */
  MAX_SKILLS: 20,
  MAX_BUNDLED_SKILLS: 6,
  MAX_MODULE_BYTES: 3_000,
  MAX_CATALOG_BYTES: 29_999,
  /** Maximum UTF-8 bytes of serialized `frontmatter` across all skills in `skills/list`. */
  MAX_CATALOG_FRONTMATTER_BYTES: 8_192,
  /** Maximum UTF-8 bytes per individual file inside a skill (enterprise scanner cap: 100 KB). */
  MAX_FILE_BYTES: 100_000,
  /** Maximum UTF-8 bytes summed across all files in a single skill (below 400 KB scanner cap). */
  MAX_SKILL_BYTES: 350_000,
  /** Maximum number of files in a single skill manifest. */
  MAX_FILES_PER_SKILL: 50,
  /** Maximum characters in `SKILL.md` `description`. */
  MAX_DESCRIPTION_CHARS: 1_024,
  /** Maximum characters in `metadata.summary`. */
  MAX_SUMMARY_CHARS: 120,
} as const;

export const ALLOWED_SKILL_FILE_EXTENSIONS = new Set([".md", ".yaml", ".yml", ".json", ".txt"]);

/**
 * Parse a comma-separated string value from SEP-2640 `frontmatter.metadata`
 * (per Agent Skills / SEP-2640, `metadata` must be `Record<string, string>`).
 */
export function parseMetadataCsv(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Note: SEP-2640 (`@modelcontextprotocol/core/ext/skills`) requires every value
 * inside `frontmatter.metadata` to be a `string` (`Record<string, string>`).
 */
export const HarnessSkillMetadataSchema = z.strictObject({
  author: z.string().min(1).describe("Skill author organization"),
  version: z.string().regex(/^\d+\.\d+\.\d+$/, "metadata.version must be semver (X.Y.Z)").describe("Semantic version"),
  "mcp-server": z.literal("harness-mcp-server").describe("Owning MCP server identifier"),
  summary: z
    .string()
    .min(1)
    .max(SKILL_BUDGETS.MAX_SUMMARY_CHARS)
    .refine((s) => !s.includes("|"), "metadata.summary must not contain '|'")
    .describe("One-line summary"),
  toolsets: z
    .string()
    .min(1)
    .refine((s) => parseMetadataCsv(s).length > 0, "metadata.toolsets must list at least one toolset")
    .describe("Comma-separated ToolsetName entries gated by Registry"),
  "toolsets-mode": z
    .enum(["all", "any"])
    .optional()
    .describe("Whether all (default) or any listed toolsets must be active"),
  "optional-toolsets": z
    .string()
    .min(1)
    .optional()
    .describe("Comma-separated additional toolsets referenced by sub-modules"),
  "owns-resources": z
    .string()
    .min(1)
    .optional()
    .describe("Comma-separated canonical resource_types whose mutation workflow this skill owns"),
  "requires-write": z
    .enum(["true", "false"])
    .optional()
    .describe("When 'true', omit this skill in HARNESS_READ_ONLY=true mode"),
});

export type HarnessSkillMetadata = z.infer<typeof HarnessSkillMetadataSchema>;

export const HarnessSkillFrontmatterSchema = z.strictObject({
  name: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Skill name must be kebab-case").describe("Skill directory and URI name"),
  description: z
    .string()
    .min(1)
    .max(SKILL_BUDGETS.MAX_DESCRIPTION_CHARS)
    .refine((s) => !/[<>]/.test(s), "description must not contain '<' or '>'")
    .describe("Trigger description for model and user selection"),
  license: z.literal("Apache-2.0").describe("Skill license"),
  compatibility: z.string().min(1).describe("Runtime compatibility requirement"),
  metadata: HarnessSkillMetadataSchema.describe("Harness skill governance metadata (string values per SEP-2640)"),
  "allowed-tools": z
    .union([z.string().min(1), z.array(z.string().min(1))])
    .optional()
    .describe("Optional MCP tool allowlist (mcp__harness__* only)"),
});

export type HarnessSkillFrontmatter = z.infer<typeof HarnessSkillFrontmatterSchema>;

export interface IndexedSkillFile {
  readonly uri: string;
  readonly relativePath: string;
  readonly text: string;
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly digest: string;
  readonly size: number;
}

export interface IndexedSkill {
  readonly uri: string;
  readonly name: string;
  readonly skill: Skill;
  readonly frontmatter: HarnessSkillFrontmatter;
  readonly files: ReadonlyMap<string, IndexedSkillFile>;
}

export interface LoadedSkillCatalog {
  readonly skills: readonly IndexedSkill[];
  readonly bySkillUri: ReadonlyMap<string, IndexedSkill>;
  readonly fileOwnerByUri: ReadonlyMap<string, IndexedSkill>;
}
