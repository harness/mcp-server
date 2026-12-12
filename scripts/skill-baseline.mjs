#!/usr/bin/env node

/**
 * Deterministic `< 2s` baseline counter for MCP Skills & guidance budgets (`G-baseline`).
 *
 * Reports:
 *  - Discoverable MCP skills count & `skills/list` frontmatter bytes (budget <= 20 skills, <= 8,192 B)
 *  - Total materialized skill files & bytes across `build/skills/catalog`
 *  - `ALLOWED_LONG_RESOURCE_DESCRIPTIONS` debt count from `tests/coding-standards/registry-contract.test.ts`
 *  - Default `Registry` resource/toolset counts
 *
 * Pass `--json` for machine-readable output. Requires `pnpm build` first.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import { nodeSkillFiles } from "@modelcontextprotocol/server/ext/skills/node";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const BUILT_CATALOG = join(ROOT, "build", "skills", "catalog");
const REGISTRY_INDEX = join(ROOT, "build", "registry", "index.js");
const REGISTRY_CONTRACT_TEST = join(ROOT, "tests", "coding-standards", "registry-contract.test.ts");

function countLongDescriptionAllowlist() {
  const src = readFileSync(REGISTRY_CONTRACT_TEST, "utf8");
  const match = src.match(/const ALLOWED_LONG_RESOURCE_DESCRIPTIONS\s*=\s*new Set\(\[([\s\S]*?)\]\);/);
  if (!match) throw new Error("Could not parse ALLOWED_LONG_RESOURCE_DESCRIPTIONS in registry-contract.test.ts");
  return [...match[1].matchAll(/"([^"]+)"/g)].length;
}

async function main() {
  if (!existsSync(BUILT_CATALOG) || !existsSync(REGISTRY_INDEX)) {
    throw new Error("build/ is missing — run `pnpm build` before `pnpm skills:baseline`.");
  }

  const catalog = await SkillCatalog.load(nodeSkillFiles(BUILT_CATALOG), { strict: true });
  const frontmatterBytes = Buffer.byteLength(
    JSON.stringify(catalog.entries.map((e) => e.frontmatter)),
    "utf8",
  );
  let totalFiles = 0;
  let totalBytes = 0;
  for (const entry of catalog.entries) {
    if (Array.isArray(entry.resources)) {
      totalFiles += entry.resources.length;
      totalBytes += entry.resources.reduce((acc, r) => acc + r.size, 0);
    }
  }

  const { SKILL_BUDGETS } = await import("../build/skills/types.js");
  const { Registry } = await import(REGISTRY_INDEX);
  const reg = new Registry({
    HARNESS_API_KEY: "pat.baseline.gen.token",
    HARNESS_ACCOUNT_ID: "baseline",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_API_TIMEOUT_MS: 30000,
    HARNESS_MAX_RETRIES: 3,
    LOG_LEVEL: "error",
  });

  const summary = {
    skills_count: catalog.entries.length,
    skills_max_budget: SKILL_BUDGETS.MAX_SKILLS,
    skills_bundled_budget: SKILL_BUDGETS.MAX_BUNDLED_SKILLS,
    skills_frontmatter_bytes: frontmatterBytes,
    skills_frontmatter_max_bytes: SKILL_BUDGETS.MAX_CATALOG_FRONTMATTER_BYTES,
    skills_total_max_bytes: SKILL_BUDGETS.MAX_CATALOG_BYTES,
    skills_total_files: totalFiles,
    skills_total_bytes: totalBytes,
    allowed_long_resource_descriptions: countLongDescriptionAllowlist(),
    default_toolsets: reg.getAllToolsets().length,
    default_resource_types: reg.getAllResourceTypes().length,
    skills: catalog.entries.map((e) => ({
      name: e.frontmatter.name,
      uri: e.uri,
      files: Array.isArray(e.resources) ? e.resources.length : 0,
      bytes: Array.isArray(e.resources) ? e.resources.reduce((a, r) => a + r.size, 0) : 0,
    })),
  };

  if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    return;
  }

  console.error("=== MCP Skills & Guidance Baseline ===");
  console.error(`  Skills count:                     ${summary.skills_count} / ${summary.skills_bundled_budget} (hard limit ${summary.skills_max_budget})`);
  console.error(`  skills/list frontmatter bytes:    ${summary.skills_frontmatter_bytes} / ${summary.skills_frontmatter_max_bytes} B`);
  console.error(`  Materialized skill files / bytes: ${summary.skills_total_files} files (${summary.skills_total_bytes} / ${summary.skills_total_max_bytes} B)`);
  console.error(`  Long resource descriptions debt:  ${summary.allowed_long_resource_descriptions} (ratchet target: 0)`);
  console.error(`  Default Registry surface:         ${summary.default_resource_types} resource types across ${summary.default_toolsets} toolsets`);
}

main().catch((err) => {
  console.error(`[skills:baseline] FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
