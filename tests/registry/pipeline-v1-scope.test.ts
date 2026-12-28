/**
 * Request-shape coverage for account/org-scoped V1 pipelines (PIPE_ACCOUNT_ORG_LEVEL_PIPELINES).
 * Drives Registry.dispatch with a mock client and asserts the API path that is hit.
 */
import { describe, it, expect, vi } from "vitest";
import { Registry } from "../../src/registry/index.js";
import type { Config } from "../../src/config.js";
import type { HarnessClient } from "../../src/client/harness-client.js";

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    HARNESS_API_KEY: "pat.test.abc.xyz",
    HARNESS_ACCOUNT_ID: "test-account",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_ORG: "default",
    HARNESS_PROJECT: "test-project",
    HARNESS_API_TIMEOUT_MS: 30000,
    HARNESS_MAX_RETRIES: 0,
    LOG_LEVEL: "error",
    HARNESS_TOOLSETS: "pipelines",
    ...overrides,
  } as Config;
}

function setup(overrides: Partial<Config> = {}) {
  const request = vi.fn().mockResolvedValue({ identifier: "p1" });
  const client = { request, account: "test-account" } as unknown as HarnessClient;
  const registry = new Registry(makeConfig(overrides));
  const lastPath = () => (request.mock.calls.at(-1)![0] as { path: string }).path;
  return { registry, client, request, lastPath };
}

const YAML_V1 = "pipeline:\n  stages: []\n";

describe("pipeline_v1 scope routing", () => {
  it.each([
    ["account", {}, "/v1/pipelines/p1"],
    ["org", { org_id: "myorg" }, "/v1/orgs/myorg/pipelines/p1"],
    ["project", { org_id: "myorg", project_id: "myproj" }, "/v1/orgs/myorg/projects/myproj/pipelines/p1"],
  ])("get at %s scope hits %s", async (scope, extra, expected) => {
    const { registry, client, lastPath } = setup();
    await registry.dispatch(client, "pipeline_v1", "get", { resource_scope: scope, pipeline_id: "p1", ...extra });
    expect(lastPath()).toBe(expected);
  });

  it("delete at account scope hits the account path", async () => {
    const { registry, client, lastPath, request } = setup();
    await registry.dispatch(client, "pipeline_v1", "delete", { resource_scope: "account", pipeline_id: "p1" });
    expect((request.mock.calls[0]![0] as { method: string }).method).toBe("DELETE");
    expect(lastPath()).toBe("/v1/pipelines/p1");
  });

  it("create at org scope posts to the org path", async () => {
    const { registry, client, lastPath } = setup();
    await registry.dispatch(client, "pipeline_v1", "create", {
      resource_scope: "org",
      org_id: "myorg",
      body: { identifier: "p1", name: "p1", pipeline_yaml: YAML_V1 },
    });
    expect(lastPath()).toBe("/v1/orgs/myorg/pipelines");
  });

  it("omitted scope with configured defaults stays project-scoped", async () => {
    const { registry, client, lastPath } = setup();
    await registry.dispatch(client, "pipeline_v1", "get", { pipeline_id: "p1" });
    expect(lastPath()).toBe("/v1/orgs/default/projects/test-project/pipelines/p1");
  });

  it("omitted scope without defaults fails instead of widening to account scope", async () => {
    const { registry, client, request } = setup({ HARNESS_ORG: undefined, HARNESS_PROJECT: undefined });
    await expect(registry.dispatch(client, "pipeline_v1", "get", { pipeline_id: "p1" })).rejects.toThrow(/org_id is required/);
    expect(request).not.toHaveBeenCalled();
  });

  it("omitted scope with only an org default fails instead of widening to org scope", async () => {
    const { registry, client, request } = setup({ HARNESS_PROJECT: undefined });
    await expect(registry.dispatch(client, "pipeline_v1", "get", { pipeline_id: "p1" })).rejects.toThrow(/project_id is required/);
    expect(request).not.toHaveBeenCalled();
  });
});

describe("project-only operations reject account/org scope", () => {
  it.each(["account", "org"])("pipeline_v1 run rejects resource_scope=%s", async (scope) => {
    const { registry, client, request } = setup();
    await expect(
      registry.dispatchExecute(client, "pipeline_v1", "run", { resource_scope: scope, pipeline_id: "p1", org_id: "o" }),
    ).rejects.toThrow(/project-scope only/);
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    ["create", { body: { yaml: "pipeline:\n  identifier: p\n" } }],
    ["update", { pipeline_id: "p1", body: { yaml: "pipeline:\n  identifier: p\n" } }],
    ["delete", { pipeline_id: "p1" }],
  ] as const)("v0 pipeline %s rejects account scope", async (op, extra) => {
    const { registry, client, request } = setup();
    await expect(
      registry.dispatch(client, "pipeline", op, { resource_scope: "account", ...extra }),
    ).rejects.toThrow(/project-scope only/);
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    ["run", {}],
    ["retry", { params: { execution_id: "e1" } }],
    ["import", { params: { repo_name: "r", branch: "b", file_path: "f.yaml" } }],
  ] as const)("v0 pipeline %s rejects org scope", async (action, extra) => {
    const { registry, client, request } = setup();
    await expect(
      registry.dispatchExecute(client, "pipeline", action, { resource_scope: "org", org_id: "o", pipeline_id: "p1", ...extra }),
    ).rejects.toThrow(/project-scope only/);
    expect(request).not.toHaveBeenCalled();
  });
});
