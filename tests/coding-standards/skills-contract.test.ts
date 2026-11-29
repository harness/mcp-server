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

describe("Coding standards — MCP Skills contract (6-layer linter)", () => {
  const sharedFiles = readSharedMap();
  const materialized = materializeSkillFilesFromDisk(SRC_CATALOG, SRC_SHARED);

  it("materializes at least one foundational domain-router skill within budget", () => {
    const skillRoots = Object.keys(materialized).filter((k) => k.endsWith("/SKILL.md"));
    expect(skillRoots.length).toBeGreaterThanOrEqual(1);
    expect(skillRoots.length).toBeLessThanOrEqual(SKILL_BUDGETS.MAX_SKILLS);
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
