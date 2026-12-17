import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  exportSkillBundles,
  generateRegistryContractManifest,
} from "../../scripts/export-registry-manifest.mjs";

const REPO_ROOT = join(import.meta.dirname, "../..");
const CLI_PATH = join(REPO_ROOT, "scripts/export-registry-manifest.mjs");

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
    expect(manifest.resources.fme_segment.requiredListFilters).toEqual(["segment_type"]);
    expect(manifest.resources.fme_feature_flag_definition.requiredListFilters).toEqual(["feature_flag_name"]);
    expect(manifest.resources.fme_segment_definition.actionContracts.add_keys).toMatchObject({
      requiredParams: ["environment_id", "segment_name"],
      policy: { risk: "medium_write", destructiveWhen: "replace", retryPolicy: "do_not_retry" },
      bodyFields: expect.arrayContaining([{ name: "keys", type: "array", required: true }]),
    });
    expect(manifest.resources.pipeline_v1.operationContracts.create.policy.risk).toBe("low_write");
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

  it("fails loudly when build/skills/catalog is missing", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "harness-missing-catalog-"));
    try {
      writeFileSync(join(tmp, "package.json"), JSON.stringify({ version: "1.0.0" }), "utf8");
      mkdirSync(join(tmp, "build", "data"), { recursive: true });
      symlinkSync(join(REPO_ROOT, "build", "registry"), join(tmp, "build", "registry"));
      symlinkSync(join(REPO_ROOT, "build", "data", "schemas"), join(tmp, "build", "data", "schemas"));

      await expect(generateRegistryContractManifest(tmp)).rejects.toThrow(/build\/ artifacts not found/);

      mkdirSync(join(tmp, "build", "skills", "catalog"), { recursive: true });
      await expect(generateRegistryContractManifest(tmp)).rejects.toThrow(/contains 0 skills/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("exercises CLI entry paths (--out, --check fresh/stale/missing-out, unsafe --export-skills, stdout, and cleanup)", { timeout: 30_000 }, () => {
    const missingOut = spawnSync(process.execPath, [CLI_PATH, "--check"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    expect(missingOut.status).toBe(1);
    expect(missingOut.stderr).toContain("--check requires --out");

    const unsafeDest = spawnSync(process.execPath, [CLI_PATH, "--export-skills", "."], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    expect(unsafeDest.status).toBe(1);
    expect(unsafeDest.stderr).toContain("Refusing to overwrite unsafe --export-skills destination");
    expect(existsSync(join(REPO_ROOT, "package.json"))).toBe(true);

    const tmp = mkdtempSync(join(tmpdir(), "harness-manifest-cli-"));
    try {
      const symlinkToRepo = join(tmp, "repo-link");
      symlinkSync(REPO_ROOT, symlinkToRepo);
      const symlinkSubdir = spawnSync(
        process.execPath,
        [CLI_PATH, "--export-skills", join(symlinkToRepo, "src")],
        { cwd: REPO_ROOT, encoding: "utf8" },
      );
      expect(symlinkSubdir.status).toBe(1);
      expect(symlinkSubdir.stderr).toContain("Refusing to overwrite unsafe --export-skills destination");
      expect(existsSync(join(REPO_ROOT, "src", "index.ts"))).toBe(true);

      const outPath = join(tmp, "registry-contract-manifest.json");
      const skillsDir = join(tmp, "skills");
      const staleMarker = join(skillsDir, "obsolete-skill.txt");

      // Seed a stale file inside --export-skills target to verify clean replacement
      execFileSync(process.execPath, [CLI_PATH, "--out", outPath, "--export-skills", skillsDir], {
        cwd: REPO_ROOT,
      });
      writeFileSync(staleMarker, "stale", "utf8");
      const original = readFileSync(outPath, "utf8");
      for (const content of [original, "{}\n"]) {
        writeFileSync(outPath, content);
        const combined = spawnSync(process.execPath, [CLI_PATH, "--check", "--out", outPath, "--export-skills", skillsDir], {
          cwd: REPO_ROOT,
          encoding: "utf8",
        });
        expect(combined.status).toBe(1);
        expect(combined.stderr).toContain("--check cannot be combined with --export-skills");
        expect(readFileSync(outPath, "utf8")).toBe(content);
        expect(readFileSync(staleMarker, "utf8")).toBe("stale");
      }
      execFileSync(process.execPath, [CLI_PATH, "--out", outPath, "--export-skills", skillsDir], {
        cwd: REPO_ROOT,
      });
      expect(existsSync(staleMarker)).toBe(false);
      expect(existsSync(join(skillsDir, "harness-platform-conventions/SKILL.md"))).toBe(true);

      // --check passes on up-to-date manifest
      const freshCheck = spawnSync(process.execPath, [CLI_PATH, "--check", "--out", outPath], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      });
      expect(freshCheck.status).toBe(0);

      // --check fails when manifest drifts
      writeFileSync(outPath, `${readFileSync(outPath, "utf8")} `, "utf8");
      const staleCheck = spawnSync(process.execPath, [CLI_PATH, "--check", "--out", outPath], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      });
      expect(staleCheck.status).toBe(1);
      expect(staleCheck.stderr).toContain("Stale manifest");

      // Default stdout mode emits valid JSON manifest
      const stdoutJson = execFileSync(process.execPath, [CLI_PATH], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      });
      const parsed = JSON.parse(stdoutJson) as { schemaVersion: number; tools: string[] };
      expect(parsed.schemaVersion).toBe(1);
      expect(parsed.tools).toHaveLength(11);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
