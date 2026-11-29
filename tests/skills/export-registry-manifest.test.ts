import { describe, expect, it } from "vitest";
import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  exportSkillBundles,
  generateRegistryContractManifest,
} from "../../scripts/export-registry-manifest.mjs";

const REPO_ROOT = join(import.meta.dirname, "../..");

describe("Registry & Skills contract manifest exporter", () => {
  it("exports all 11 tools, canonical resources, schema URIs, and bundled skills", { timeout: 20_000 }, async () => {
    const manifest = await generateRegistryContractManifest(REPO_ROOT);

    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.tools).toHaveLength(11);
    expect(manifest.tools).toContain("harness_schema");
    expect(manifest.toolsets.length).toBeGreaterThanOrEqual(50);
    expect(Object.keys(manifest.resources).length).toBeGreaterThanOrEqual(300);
    expect(manifest.resources.pipeline_v1).toMatchObject({
      toolset: "pipelines",
      operations: expect.arrayContaining(["create", "get", "list", "update"]),
      executeActions: expect.arrayContaining(["run"]),
    });
    expect(manifest.schemaUris).toContain("schema:///pipeline_v1");
    expect(manifest.skills.length).toBeGreaterThanOrEqual(1);
    expect(manifest.skills.some((s: { name: string }) => s.name === "harness-platform-conventions")).toBe(true);
  });

  it("exports self-contained skill bundles with materialized shared references", () => {
    const tmp = mkdtempSync(join(tmpdir(), "harness-skills-export-"));
    try {
      exportSkillBundles(tmp, REPO_ROOT);
      expect(existsSync(join(tmp, "harness-platform-conventions/SKILL.md"))).toBe(true);
      expect(existsSync(join(tmp, "harness-platform-conventions/references/scope-resolution.md"))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
