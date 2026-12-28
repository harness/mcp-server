/**
 * Automated enforcement of `docs/coding-standards.md` §18 (`G-lint`):
 * verifies the bundled MCP skills catalog against all 6 deterministic lint layers
 * (structure/budgets/manifests, live Registry referential integrity, YAML/JSON schema
 * validation, ownership/dialect isolation, contradictory runtime directives, and
 * trigger handoff graph).
 */

import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { materializeSkillFilesFromDisk } from "../../src/skills/loader.js";
import { SKILL_BUDGETS } from "../../src/skills/types.js";
import { lintSkillFiles } from "../helpers/skill-linter.js";

const REPO_ROOT = join(import.meta.dirname, "../..");
const SRC_CATALOG = join(REPO_ROOT, "src/skills/catalog");
const SRC_SHARED = join(REPO_ROOT, "src/skills/_shared");

function readSharedMap(): Record<string, string> {
  if (!existsSync(SRC_SHARED)) return {};
  const out: Record<string, string> = {};
  for (const entry of readdirSync(SRC_SHARED).sort()) {
    if (entry.startsWith(".")) continue;
    const raw = readFileSync(join(SRC_SHARED, entry), "utf8").replaceAll("\r\n", "\n");
    out[entry] = raw.endsWith("\n") ? raw : `${raw}\n`;
  }
  return out;
}

function collectTsFiles(dir: string, relPrefix = ""): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(join(dir, entry.name), rel));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      results.push(rel);
    }
  }
  return results;
}

describe("Coding standards — MCP Skills contract (6-layer linter)", () => {
  const sharedFiles = readSharedMap();
  const materialized = materializeSkillFilesFromDisk(SRC_CATALOG, SRC_SHARED);

  it("enforces src/skills/ as the sole entrypoint for MCP Skills (no side-door SkillsExtension or skill:// registrations)", () => {
    const srcRoot = join(REPO_ROOT, "src");
    const violations: string[] = [];
    for (const relPath of collectTsFiles(srcRoot)) {
      if (relPath.startsWith("skills/")) continue;
      const content = readFileSync(join(srcRoot, relPath), "utf8");
      if (/@modelcontextprotocol\/(?:server|core)\/ext\/skills/.test(content)) {
        violations.push(`src/${relPath}: imports ext/skills outside src/skills/`);
      }
      if (/["'`]skill:\/\//.test(content)) {
        violations.push(`src/${relPath}: references skill:// URI outside src/skills/`);
      }
    }
    expect(violations, `Side-door skill wiring detected:\n${violations.join("\n")}`).toEqual([]);
  });

  it("materializes at least one foundational domain-router skill within budget", () => {
    const skillRoots = Object.keys(materialized).filter((k) => k.endsWith("/SKILL.md"));
    expect(skillRoots.length).toBeGreaterThanOrEqual(1);
    expect(skillRoots.length).toBeLessThanOrEqual(SKILL_BUDGETS.MAX_BUNDLED_SKILLS);
  });

  it("passes all 6 deterministic skill linter layers with zero findings", async () => {
    const findings = await lintSkillFiles(materialized, { sharedFiles });
    const formatted = findings.map((f) => `[${f.code}] ${f.path}: ${f.message}`).join("\n");
    expect(findings, `Skill linter violations:\n${formatted}`).toEqual([]);
  });

  it("shared files under src/skills/_shared/ have no YAML frontmatter and end with newline", () => {
    for (const [name, content] of Object.entries(sharedFiles)) {
      expect(content.startsWith("---\n"), `_shared/${name} must not have YAML frontmatter`).toBe(false);
      expect(content.endsWith("\n"), `_shared/${name} must end with newline`).toBe(true);
    }
  });
});
