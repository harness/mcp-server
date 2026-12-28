import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MANIFEST_RUNTIME_LIMITS,
  compareRegistryManifests,
  evaluateManifestCallContract,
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

  it("distinguishes compatible additive changes from breaking contract drift across old/new snapshots", async () => {
    const base = await generateRegistryContractManifest(REPO_ROOT);
    expect(MANIFEST_RUNTIME_LIMITS).toEqual([
      "dynamic_route_resolver_mode_selection",
      "imperative_validate_input_and_body_builders",
      "backend_entitlements_governance_and_state",
    ]);

    const compatibleNext = structuredClone(base);
    compatibleNext.toolsets.push("synthetic-new-toolset");
    compatibleNext.schemaUris.push("schema:///synthetic_v2");
    compatibleNext.resources.synthetic_entity = {
      toolset: "synthetic-new-toolset",
      scope: "project",
      operations: ["list", "get"],
      executeActions: [],
      identifierFields: ["synthetic_id"],
      listFilterFields: ["search_term"],
      requiredListFilters: [],
      operationContracts: {
        list: { policy: { risk: "read", retryPolicy: "safe" }, requiredParams: [], bodyFields: [] },
        get: { policy: { risk: "read", retryPolicy: "safe" }, requiredParams: [], bodyFields: [] },
      },
      actionContracts: {},
    };
    compatibleNext.resources.pipeline_v1.executeActions.push("dry_run");
    compatibleNext.resources.pipeline_v1.actionContracts.dry_run = {
      policy: { risk: "read", retryPolicy: "safe" },
      requiredParams: [],
      bodyFields: [{ name: "notes", type: "string", required: false }],
    };

    const okDiff = compareRegistryManifests(base, compatibleNext);
    expect(okDiff.compatible).toBe(true);
    expect(okDiff.breaking).toEqual([]);
    expect(okDiff.additive).toEqual(
      expect.arrayContaining([
        "added toolset 'synthetic-new-toolset'",
        "added schema URI 'schema:///synthetic_v2'",
        "added canonical resource_type 'synthetic_entity'",
        "pipeline_v1: added execute action 'dry_run'",
      ]),
    );

    const breakingNext = structuredClone(base);
    delete breakingNext.resources.fme_metric;
    breakingNext.resources.fme_segment.requiredListFilters.push("new_mandatory_filter");
    breakingNext.resources.fme_segment.listFilterFields = breakingNext.resources.fme_segment.listFilterFields.filter(
      (f: string) => f !== "status",
    );
    breakingNext.resources.pipeline_v1.executeActions = breakingNext.resources.pipeline_v1.executeActions.filter(
      (a: string) => a !== "run",
    );
    delete breakingNext.resources.pipeline_v1.actionContracts.run;
    breakingNext.resources.pipeline_v1.identifierFields = ["parent_id", "pipeline_id"];
    breakingNext.resources.pull_request.identifierFields = ["pr_number", "repo_id"];
    breakingNext.resources.pipeline_v1.operationContracts.create.policy.risk = "high_write";
    breakingNext.resources.pipeline_v1.operationContracts.update.policy.risk = "read";
    breakingNext.resources.fme_segment.operationContracts.delete.policy.risk = "read";
    breakingNext.resources.pipeline_v1.operationContracts.create.bodyFields =
      breakingNext.resources.pipeline_v1.operationContracts.create.bodyFields.filter(
        (f: { name: string }) => f.name !== "description",
      );
    breakingNext.resources.fme_segment_definition.actionContracts.add_keys.policy.destructiveWhen = undefined;
    breakingNext.resources.fme_segment_definition.actionContracts.add_keys.requiredParams.push("extra_required_param");
    breakingNext.resources.fme_segment_definition.actionContracts.add_keys.bodyFields.push({
      name: "ticket_id",
      type: "string",
      required: true,
    });

    const badDiff = compareRegistryManifests(base, breakingNext);
    expect(badDiff.compatible).toBe(false);
    expect(badDiff.breaking).toEqual(
      expect.arrayContaining([
        "removed canonical resource_type 'fme_metric'",
        "fme_segment.list: added required list filter 'new_mandatory_filter'",
        "fme_segment.list: removed list filter 'status'",
        "pipeline_v1: removed execute action 'run'",
        'pipeline_v1: identifierFields changed from ["pipeline_id"] to ["parent_id","pipeline_id"]',
        'pull_request: identifierFields changed from ["repo_id","pr_number"] to ["pr_number","repo_id"]',
        "pipeline_v1.operation:create: policy.risk escalated from 'low_write' to 'high_write'",
        "pipeline_v1.operation:update: policy.risk downgraded from 'low_write' to 'read' (alters safety/read-only gating)",
        "fme_segment.operation:delete: policy.risk downgraded from 'destructive' to 'read' (alters safety/read-only gating)",
        "pipeline_v1.operation:create: removed body field 'description'",
        'fme_segment_definition.action:add_keys: policy.destructiveWhen changed from "replace" to null',
        "fme_segment_definition.action:add_keys: added required param 'extra_required_param'",
        "fme_segment_definition.action:add_keys: added required body field 'ticket_id'",
      ]),
    );

    const tmp = mkdtempSync(join(tmpdir(), "harness-compat-cli-"));
    try {
      const currentSnapPath = join(tmp, "current.json");
      const futureRequiredPath = join(tmp, "future-required.json");
      writeFileSync(currentSnapPath, `${JSON.stringify(base, null, 2)}\n`, "utf8");

      const futureBaseline = structuredClone(base);
      futureBaseline.resources.synthetic_future_only = compatibleNext.resources.synthetic_entity;
      writeFileSync(futureRequiredPath, `${JSON.stringify(futureBaseline, null, 2)}\n`, "utf8");

      const passCli = spawnSync(process.execPath, [CLI_PATH, "--compatible-with", currentSnapPath], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      });
      expect(passCli.status).toBe(0);
      expect(passCli.stderr).toContain("Contract compatible with");

      const failCli = spawnSync(process.execPath, [CLI_PATH, "--compatible-with", futureRequiredPath], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      });
      expect(failCli.status).toBe(1);
      expect(failCli.stderr).toContain("removed canonical resource_type 'synthetic_future_only'");
      expect(readFileSync(futureRequiredPath, "utf8")).toContain("synthetic_future_only");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("validates omitted required arguments, changed actions, and conditional risk against the exported contract", async () => {
    const manifest = await generateRegistryContractManifest(REPO_ROOT);

    const missingFilter = evaluateManifestCallContract(manifest, {
      tool: "harness_list",
      args: { resource_type: "fme_segment", org_id: "o1", project_id: "p1" },
    });
    expect(missingFilter.valid).toBe(false);
    expect(missingFilter.errors).toContain("fme_segment.list: missing required filter 'segment_type'");

    const validList = evaluateManifestCallContract(manifest, {
      tool: "harness_list",
      args: { resource_type: "fme_segment", org_id: "o1", project_id: "p1", filters: { segment_type: "STANDARD" } },
    });
    expect(validList).toEqual({ valid: true, errors: [], effectiveRisk: "read" });

    const missingIdOnGet = evaluateManifestCallContract(manifest, {
      tool: "harness_get",
      args: { resource_type: "pipeline_v1", org_id: "o1", project_id: "p1" },
    });
    expect(missingIdOnGet.valid).toBe(false);
    expect(missingIdOnGet.errors[0]).toContain("pipeline_v1.get: missing resource identifier");

    const changedAction = evaluateManifestCallContract(manifest, {
      tool: "harness_execute",
      args: { resource_type: "fme_experiment_result", action: "obsolete_summary", params: { experiment_id: "e1" } },
    });
    expect(changedAction.valid).toBe(false);
    expect(changedAction.errors).toContain("fme_experiment_result: unsupported execute action 'obsolete_summary'");

    const missingActionParamAndBody = evaluateManifestCallContract(manifest, {
      tool: "harness_execute",
      args: {
        resource_type: "fme_segment_definition",
        action: "add_keys",
        params: { segment_name: "beta" },
        body: {},
      },
    });
    expect(missingActionParamAndBody.valid).toBe(false);
    expect(missingActionParamAndBody.errors).toEqual(
      expect.arrayContaining([
        "fme_segment_definition: missing required param 'environment_id'",
        "fme_segment_definition: missing required body field 'keys'",
      ]),
    );

    const omittedBodyOnExecute = evaluateManifestCallContract(manifest, {
      tool: "harness_execute",
      args: {
        resource_type: "fme_segment_definition",
        action: "add_keys",
        params: { segment_name: "beta", environment_id: "env-1" },
      },
    });
    expect(omittedBodyOnExecute.valid).toBe(false);
    expect(omittedBodyOnExecute.errors).toContain("fme_segment_definition: missing required body field 'keys'");

    const omittedBodyOnCreate = evaluateManifestCallContract(manifest, {
      tool: "harness_create",
      args: {
        resource_type: "connector",
        org_id: "o1",
        project_id: "p1",
      },
    });
    expect(omittedBodyOnCreate.valid).toBe(false);
    expect(omittedBodyOnCreate.errors).toEqual(
      expect.arrayContaining([
        "connector.create: missing required 'body'",
        "connector: missing required body field 'identifier'",
        "connector: missing required body field 'spec'",
      ]),
    );

    const additiveKeys = evaluateManifestCallContract(manifest, {
      tool: "harness_execute",
      args: {
        resource_type: "fme_segment_definition",
        action: "add_keys",
        params: { segment_name: "beta", environment_id: "env-1" },
        body: { keys: ["u1"], replace: false },
      },
    });
    expect(additiveKeys).toEqual({ valid: true, errors: [], effectiveRisk: "medium_write" });

    const missingLeafIdOnMultiIdGet = evaluateManifestCallContract(manifest, {
      tool: "harness_get",
      args: { resource_type: "pull_request", org_id: "o1", project_id: "p1", params: { repo_id: "r1" } },
    });
    expect(missingLeafIdOnMultiIdGet.valid).toBe(false);
    expect(missingLeafIdOnMultiIdGet.errors).toContain(
      "pull_request.get: missing resource identifier ('resource_id' or 'pr_number')",
    );

    const validMultiIdGetViaResourceId = evaluateManifestCallContract(manifest, {
      tool: "harness_get",
      args: { resource_type: "pull_request", org_id: "o1", project_id: "p1", resource_id: "42", params: { repo_id: "r1" } },
    });
    expect(validMultiIdGetViaResourceId).toEqual({ valid: true, errors: [], effectiveRisk: "read" });

    const fmeNativeGet = evaluateManifestCallContract(manifest, {
      tool: "harness_get",
      args: { resource_type: "fme_feature_flag", org_id: "o1", project_id: "p1", resource_id: "checkout_v2" },
    });
    expect(fmeNativeGet).toEqual({ valid: true, errors: [], effectiveRisk: "read" });

    const fmeDefinitionMissingEnv = evaluateManifestCallContract(manifest, {
      tool: "harness_get",
      args: { resource_type: "fme_feature_flag_definition", org_id: "o1", project_id: "p1", resource_id: "checkout_v2" },
    });
    expect(fmeDefinitionMissingEnv.valid).toBe(false);
    expect(fmeDefinitionMissingEnv.errors).toContain(
      "fme_feature_flag_definition.get: missing parent identifier 'environment_id'",
    );

    const fileContentRepoRoot = evaluateManifestCallContract(manifest, {
      tool: "harness_get",
      args: { resource_type: "file_content", params: { repo_id: "my-repo" } },
    });
    expect(fileContentRepoRoot).toEqual({ valid: true, errors: [], effectiveRisk: "read" });

    const executionLogByExecutionId = evaluateManifestCallContract(manifest, {
      tool: "harness_get",
      args: { resource_type: "execution_log", org_id: "o1", project_id: "p1", params: { execution_id: "exec-1" } },
    });
    expect(executionLogByExecutionId).toEqual({ valid: true, errors: [], effectiveRisk: "read" });

    const discoveredServiceChildRemap = evaluateManifestCallContract(manifest, {
      tool: "harness_execute",
      args: {
        resource_type: "discovered_service",
        action: "list_dependencies",
        org_id: "o1",
        project_id: "p1",
        resource_id: "svc-1",
        params: { agent_identity: "agent-1", environment_id: "env-1" },
      },
    });
    expect(discoveredServiceChildRemap).toEqual({ valid: true, errors: [], effectiveRisk: "read" });

    const prUrlGet = evaluateManifestCallContract(manifest, {
      tool: "harness_get",
      args: { url: "https://app.harness.io/ng/account/acct/module/code/orgs/o1/projects/p1/repos/r1/pulls/42" },
    });
    expect(prUrlGet).toEqual({ valid: true, errors: [], effectiveRisk: "read" });

    const prUrlMissingCommentId = evaluateManifestCallContract(manifest, {
      tool: "harness_execute",
      args: {
        resource_type: "pr_comment",
        action: "resolve",
        url: "https://app.harness.io/ng/account/acct/module/code/orgs/o1/projects/p1/repos/r1/pulls/42",
      },
    });
    expect(prUrlMissingCommentId.valid).toBe(false);
    expect(prUrlMissingCommentId.errors).toContain("pr_comment: missing required param 'comment_id'");

    const prUrlWithExplicitCommentId = evaluateManifestCallContract(manifest, {
      tool: "harness_execute",
      args: {
        resource_type: "pr_comment",
        action: "resolve",
        url: "https://app.harness.io/ng/account/acct/module/code/orgs/o1/projects/p1/repos/r1/pulls/42",
        resource_id: "99",
      },
    });
    expect(prUrlWithExplicitCommentId).toEqual({ valid: true, errors: [], effectiveRisk: "low_write" });

    const hqlBatchTooMany = evaluateManifestCallContract(manifest, {
      tool: "harness_execute",
      args: {
        resource_type: "hql_query",
        action: "validate",
        queries: Array.from({ length: 21 }, (_, idx) => ({
          query_string: `find view "ci:pipeline_execution_summary_ci" | limit ${idx + 1}`,
        })),
      },
    });
    expect(hqlBatchTooMany.valid).toBe(false);
    expect(hqlBatchTooMany.errors).toContain("hql_query: 'queries' supports at most 20 entries");

    const hqlBatchValidate = evaluateManifestCallContract(manifest, {
      tool: "harness_execute",
      args: {
        resource_type: "hql_query",
        action: "validate",
        queries: [{ query_string: 'find view "ci:pipeline_execution_summary_ci" | select {count()}' }],
      },
    });
    expect(hqlBatchValidate).toEqual({ valid: true, errors: [], effectiveRisk: "read" });

    const hqlBatchRun = evaluateManifestCallContract(manifest, {
      tool: "harness_execute",
      args: {
        resource_type: "hql_query",
        action: "run",
        queries: [{ query_string: 'find view "ci:pipeline_execution_summary_ci" | select {count()}' }],
      },
    });
    expect(hqlBatchRun).toEqual({ valid: true, errors: [], effectiveRisk: "read" });

    const hqlBatchEmptyQuery = evaluateManifestCallContract(manifest, {
      tool: "harness_execute",
      args: {
        resource_type: "hql_query",
        action: "validate",
        queries: [{ query_string: "   " }],
      },
    });
    expect(hqlBatchEmptyQuery.valid).toBe(false);
    expect(hqlBatchEmptyQuery.errors).toContain(
      "hql_query: every entry in 'queries' requires a non-empty 'query_string'",
    );

    const destructiveReplace = evaluateManifestCallContract(manifest, {
      tool: "harness_execute",
      args: {
        resource_type: "fme_segment_definition",
        action: "add_keys",
        params: { segment_name: "beta", environment_id: "env-1", replace: true },
        body: { keys: [] },
      },
    });
    expect(destructiveReplace).toEqual({ valid: true, errors: [], effectiveRisk: "destructive" });
  });
});
