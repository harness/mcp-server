import { readFileSync } from "node:fs";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Config } from "../../src/config.js";
import { HarnessClient } from "../../src/client/harness-client.js";
import { Registry } from "../../src/registry/index.js";
import { vibeToolset } from "../../src/registry/toolsets/vibe.js";
import { AuditManager } from "../../src/audit/manager.js";
import type { AuditEvent } from "../../src/audit/types.js";
import {
  vibeOnboardingStatusExtract,
  vibeAppDeployExtract,
  vibeDeploymentListExtract,
  vibeStageLogsExtract,
  vibeLogsDownloadExtract,
  vibeFrameworkDetectExtract,
  vibeAppConfigExtract,
} from "../../src/registry/extractors.js";

function config(overrides: Partial<Config> = {}): Config {
  return {
    HARNESS_MCP_MODE: "single-user", HARNESS_API_KEY: "pat.account.id.secret", HARNESS_ACCOUNT_ID: "account",
    HARNESS_BASE_URL: "https://app.harness.io", HARNESS_ORG: "ambient-org", HARNESS_PROJECT: "ambient-project",
    HARNESS_API_TIMEOUT_MS: 5000, HARNESS_MAX_RETRIES: 2, HARNESS_RATE_LIMIT_RPS: 1000,
    HARNESS_TOOLSETS: "vibe", HARNESS_READ_ONLY: false, HARNESS_AUTO_APPROVE_RISK: "all", LOG_LEVEL: "error",
    ...overrides,
  } as Config;
}

function response(value: unknown): Response { return new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } }); }

const spaceId = "s".repeat(22);
const v2AppId = "a".repeat(22);
const onboardingId = "o".repeat(22);
const deploymentId = "d".repeat(22);
const workflowId = "w".repeat(22);
const sourceId = "i".repeat(22);
const sourceVersionId = "j".repeat(22);
const otherVersionId = "k".repeat(22);
const workloadVersionId = "v".repeat(22);
const workloadId = "u".repeat(22);

const emptyPage = { content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 };
const runStatus = { status: "PENDING", previewReady: false, stages: [] };
const v2OpenApi = JSON.parse(readFileSync(new URL("../fixtures/vibe-mode-v2-openapi.json", import.meta.url), "utf8"));

function v2WirePath(path: string): string {
  return path
    .replaceAll("{space_id}", "{spaceId}")
    .replaceAll("{app_id}", "{appId}")
    .replaceAll("{onboarding_id}", "{onboardingId}")
    .replaceAll("{deployment_id}", "{deploymentId}")
    .replaceAll("{workflow_id}", "{workflowId}")
    .replaceAll("{source_id}", "{sourceId}")
    .replaceAll("{source_version_id}", "{versionId}")
    .replaceAll("{workload_id}", "{workloadId}")
    .replaceAll("{stage_key}", "{stageKey}");
}

function v2SchemaValue(schema: any, path: string): any {
  if (schema.$ref) {
    const name = schema.$ref.split("/").at(-1);
    return v2SchemaValue(v2OpenApi.components.schemas[name], name);
  }
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.includes("array")) return [v2SchemaValue(schema.items, `${path}[]`)];
  if (types.includes("string")) return "value";
  if (types.includes("integer") || types.includes("number")) return 1;
  if (types.includes("boolean")) return true;
  if (types.length === 1 && types[0] === "null") return null;
  return new Proxy({}, {
    get(target, field) {
      if (typeof field !== "string") return undefined;
      if (Reflect.has(target, field)) return Reflect.get(target, field);
      const property = schema.properties?.[field];
      if (!property) throw new Error(`${path}.${field} is absent from the pinned OpenAPI schema`);
      return v2SchemaValue(property, `${path}.${field}`);
    },
  });
}

function v2Specs() {
  return vibeToolset.resources
    .filter(r => ["vibe_space", "vibe_app", "vibe_app_config", "vibe_onboarding", "vibe_deployment"].includes(r.resourceType))
    .flatMap(r => [...Object.values(r.operations), ...Object.values(r.executeActions ?? {})]);
}

function v2Operation(spec: ReturnType<typeof v2Specs>[number]) {
  return v2OpenApi.paths[v2WirePath(spec.path)][spec.method.toLowerCase()];
}

function v2SuccessSchema(operation: any): any {
  const success = Object.entries(operation.responses).find(([status]) => status.startsWith("2"))?.[1] as any;
  return success?.content?.["application/json"]?.schema;
}

function v2ResolvedSchema(schema: any): any {
  if (!schema?.$ref) return schema;
  return v2OpenApi.components.schemas[schema.$ref.split("/").at(-1)];
}

function expectV2BodyFields(body: unknown, schema: any, path: string): void {
  schema = v2ResolvedSchema(schema);
  if (body === null || body === undefined || schema === true || (schema && Object.keys(schema).length === 0)) return;
  if (Array.isArray(body)) {
    for (const [index, item] of body.entries()) expectV2BodyFields(item, schema.items, `${path}[${index}]`);
    return;
  }
  if (typeof body !== "object") return;
  for (const [key, value] of Object.entries(body)) {
    const property = schema.properties?.[key] ?? schema.additionalProperties;
    expect(property, `${path}.${key} is absent from the pinned request schema`).toBeDefined();
    if (property !== false) expectV2BodyFields(value, property, `${path}.${key}`);
  }
}

describe("Vibe Mode v2 OpenAPI coverage and policies", () => {
  it("maps every registered Vibe operation from the pinned contract exactly once", () => {
    expect(v2OpenApi["x-source-sha"]).toBe("06315a1dbd6f07d7b62ea03cf77dc2e1912436bd");
    const expected = Object.entries(v2OpenApi.paths).flatMap(([path, methods]) =>
      Object.keys(methods as object).map(method => `${method.toUpperCase()} ${path}`));
    const specs = v2Specs();
    const actual = specs.flatMap(spec => {
      if (spec.pathBuilder && spec.path.endsWith("/approvals")) {
        return ["approvals", "security-approvals"].map(route => `${spec.method} ${v2WirePath(spec.path).replace(/\/approvals$/, `/${route}`)}`);
      }
      if (spec.pathBuilder && spec.path.endsWith("/logs/download")) {
        const paths = [spec.path, spec.path.replace("/logs/download", "/stage/{stage_key}/logs/download")];
        return paths.map(path => `${spec.method} ${v2WirePath(path)}`);
      }
      return [`${spec.method} ${v2WirePath(spec.path)}`];
    });
    actual.push(`GET /vibe-mode/v2/vibe-spaces/{spaceId}/apps/{appId}/sources/{sourceId}`);
    actual.push(`GET /vibe-mode/v2/vibe-spaces/{spaceId}/apps/{appId}/workloads`);
    expect([...new Set(actual)].sort()).toEqual(expected.sort());
    expect(specs).toHaveLength(41);
    for (const spec of specs) {
      if (spec.method === "GET") expect(spec.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
      else expect(spec.operationPolicy).toEqual({ risk: expect.stringMatching(/^(low|medium|high)_write$|^destructive$/), retryPolicy: "do_not_retry" });
      expect(spec.userFixableStatuses).toEqual([403, 409]);
    }
  });

  it("keeps the toolset opt-in and removes the legacy resources from registration and search", () => {
    const registry = new Registry(config());
    expect(registry.getAllResourceTypes()).toEqual(["vibe_app", "vibe_app_config", "vibe_deployment", "vibe_onboarding", "vibe_space"]);
    expect(new Registry(config({ HARNESS_TOOLSETS: undefined })).getAllResourceTypes()).not.toContain("vibe_app");
    expect(() => registry.getResource("vibe_project")).toThrow();
    expect(() => registry.getResource("vibe_app_lifecycle")).toThrow();
    expect(registry.searchResources("vibe").map(resource => resource.type)).not.toContain("vibe_project");
    expect(registry.searchResources("vibe").map(resource => resource.type)).not.toContain("vibe_app_lifecycle");
    expect(registry.getResource("vibe_app").operations.delete?.operationPolicy).toEqual({ risk: "destructive", retryPolicy: "do_not_retry" });
  });

  it("selects only fields present in each operation's pinned response schema", () => {
    const specs = v2Specs();
    expect(specs).toHaveLength(41);
    for (const spec of specs) {
      const operation = v2Operation(spec);
      const schema = v2SuccessSchema(operation);
      if (!schema) {
        expect(operation.operationId).toBe("deleteVibeApp");
        expect(spec.responseExtractor?.({}, { space_id: spaceId, app_id: v2AppId })).toEqual({ space_id: spaceId, app_id: v2AppId });
        continue;
      }
      const schemaName = schema.$ref.split("/").at(-1);
      const raw = v2SchemaValue(v2ResolvedSchema(schema), schemaName);
      if (schemaName === "SourceVersionResponse") raw.status = "READY";
      if (schemaName === "SourceSummaryResponse") raw.status = "READY";
      if (schemaName === "WorkloadConfigResponse") raw.env = "default";
      expect(() => spec.responseExtractor!(raw, {
        space_id: spaceId, app_id: v2AppId, onboarding_id: onboardingId, deployment_id: deploymentId,
        workflow_id: workflowId, source_id: sourceId, source_version_id: sourceVersionId, workload_id: workloadId, env: "default", gate: "publish",
      }), `${operation.operationId}: ${schemaName}`).not.toThrow();
    }
  });

  it("builds only request body fields present in each operation's pinned schema", () => {
    for (const spec of v2Specs().filter(spec => spec.method === "POST" || spec.method === "PATCH")) {
      const operation = v2Operation(spec);
      const input: Record<string, unknown> = {
        space_id: spaceId, app_id: v2AppId, source_id: sourceId, source_version_id: sourceVersionId,
        workload_version_id: workloadVersionId, onboarding_id: onboardingId, gate: "publish",
        size: "small", subdomain: "demo-app",
      };
      if (operation.operationId === "createVibeApp" || operation.operationId === "updateVibeApp") input.body = { name: "Demo", description: "" };
      if (operation.operationId === "createVibeOnboarding") input.body = {
        framework: "nextjs", database: "supabase",
        configs: { default: { appConfigs: { hpa: { enabled: false }, replicas: 0 }, runtimeConfigs: { FEATURE: "off" }, runtimeSecrets: { CONFIG: "account.config" } } },
      };
      const body = spec.bodyBuilder?.(input, {});
      if (body === undefined) {
        expect(operation.requestBody?.required ?? false, operation.operationId).toBe(false);
        continue;
      }
      expectV2BodyFields(body, operation.requestBody.content["application/json"].schema, operation.operationId);
    }
    const deploy = v2Specs().find(spec => spec.path.endsWith("/versions") && spec.method === "POST")!;
    expect(deploy.bodyBuilder?.({ space_id: spaceId, app_id: v2AppId }, {})).toBeUndefined();
  });
});

type V2ReadCase = {
  resource: string;
  operation: string;
  kind: "list" | "get" | "execute";
  input: Record<string, unknown>;
  path: string;
  query?: Record<string, string[]>;
  out: unknown;
};

const v2ReadCases: V2ReadCase[] = [
  { resource: "vibe_space", operation: "list", kind: "list", input: { org_id: "org", project_id: "project", status: "ACTIVE", page: 0, size: 20 }, path: "/vibe-spaces", query: { organizationId: ["org"], projectId: ["project"], status: ["ACTIVE"], page: ["0"], size: ["20"] }, out: emptyPage },
  { resource: "vibe_space", operation: "get", kind: "get", input: { space_id: spaceId }, path: `/vibe-spaces/${spaceId}`, out: { id: spaceId, status: "ACTIVE" } },
  { resource: "vibe_app", operation: "list", kind: "list", input: { space_id: spaceId, status: ["ACTIVE", "FAILED"], created_by: "creator", sort_by: "createdAt", order: "asc", include_all_owners: false, page: 0, size: 20 }, path: `/vibe-spaces/${spaceId}/apps`, query: { status: ["ACTIVE", "FAILED"], createdBy: ["creator"], sortBy: ["createdAt"], order: ["asc"], includeOwnedByAll: ["false"], page: ["0"], size: ["20"] }, out: emptyPage },
  { resource: "vibe_app", operation: "get", kind: "get", input: { space_id: spaceId, app_id: v2AppId, include_all_owners: true }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}`, query: { includeOwnedByAll: ["true"] }, out: { id: v2AppId, identifier: "app", name: "App", status: "ACTIVE" } },
  { resource: "vibe_app", operation: "summary", kind: "execute", input: { space_id: spaceId, include_all_owners: false }, path: `/vibe-spaces/${spaceId}/apps/summary`, query: { includeOwnedByAll: ["false"] }, out: { status: { ACTIVE: 0 } } },
  { resource: "vibe_app", operation: "versions", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, page: 0, size: 20 }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/versions`, query: { page: ["0"], size: ["20"] }, out: emptyPage },
  { resource: "vibe_app", operation: "environments", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, page: 0, size: 20 }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/environments`, query: { page: ["0"], size: ["20"] }, out: emptyPage },
  { resource: "vibe_app", operation: "framework_status", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, source_id: sourceId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/sources/${sourceId}/summary`, out: { status: "PENDING", framework: null, error: null } },
  { resource: "vibe_app", operation: "workflow_status", kind: "execute", input: { space_id: spaceId, workflow_id: workflowId }, path: `/vibe-spaces/${spaceId}/workflow/${workflowId}/status`, out: { id: workflowId, status: "RUNNING", stages: [] } },
  { resource: "vibe_onboarding", operation: "list", kind: "list", input: { space_id: spaceId, app_id: v2AppId, page: 0, size: 20 }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/onboardings`, query: { page: ["0"], size: ["20"] }, out: emptyPage },
  { resource: "vibe_onboarding", operation: "get", kind: "get", input: { space_id: spaceId, app_id: v2AppId, onboarding_id: onboardingId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/onboardings/${onboardingId}`, out: { id: onboardingId, appId: v2AppId, status: "COMPLETED", stages: [] } },
  { resource: "vibe_onboarding", operation: "status", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, onboarding_id: onboardingId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/onboardings/${onboardingId}/status`, out: runStatus },
  { resource: "vibe_onboarding", operation: "logs", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, onboarding_id: onboardingId, stage_key: "BUILD" }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/onboardings/${onboardingId}/stage/BUILD/logs`, out: { status: "SUCCESS", lines: [] } },
  { resource: "vibe_onboarding", operation: "download_logs", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, onboarding_id: onboardingId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/onboardings/${onboardingId}/logs/download`, out: { status: "not_available" } },
  { resource: "vibe_onboarding", operation: "download_logs", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, onboarding_id: onboardingId, stage_key: "PUBLISH" }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/onboardings/${onboardingId}/stage/PUBLISH/logs/download`, out: { status: "not_available" } },
  { resource: "vibe_deployment", operation: "list", kind: "list", input: { space_id: spaceId, app_id: v2AppId, kind: ["NEW_VERSION"], sort_by: "createdAt", order: "desc", page: 0, size: 20 }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments`, query: { kind: ["NEW_VERSION"], sortBy: ["createdAt"], order: ["desc"], page: ["0"], size: ["20"] }, out: emptyPage },
  { resource: "vibe_deployment", operation: "get", kind: "get", input: { space_id: spaceId, app_id: v2AppId, deployment_id: deploymentId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments/${deploymentId}`, out: { id: deploymentId, appId: v2AppId, status: "SUCCESS" } },
  { resource: "vibe_deployment", operation: "status", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, deployment_id: deploymentId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments/${deploymentId}/status`, out: runStatus },
  { resource: "vibe_deployment", operation: "logs", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, deployment_id: deploymentId, stage_key: "BUILD" }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments/${deploymentId}/stage/BUILD/logs`, out: { status: "SUCCESS", lines: [] } },
  { resource: "vibe_deployment", operation: "download_logs", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, deployment_id: deploymentId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments/${deploymentId}/logs/download`, out: { status: "not_available" } },
  { resource: "vibe_deployment", operation: "download_logs", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, deployment_id: deploymentId, stage_key: "PUBLISH" }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments/${deploymentId}/stage/PUBLISH/logs/download`, out: { status: "not_available" } },
];

describe("Vibe fixture curation", () => {
  it("does not show appConfigs.size in onboarding examples that the backend rejects", () => {
    const requestExample = v2OpenApi.components.schemas.CreateOnboardingRequest.properties.configs.example;
    const environmentExample = v2OpenApi.components.schemas.OnboardingEnvConfig.properties.appConfigs.example;
    expect(JSON.stringify(requestExample)).not.toContain('"size"');
    expect(JSON.stringify(environmentExample)).not.toContain('"size"');
  });
});

describe("Vibe Mode v2 wire contracts", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { fetchSpy = vi.spyOn(globalThis, "fetch"); });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each(v2ReadCases)("$resource $operation sends the exact path and query with header scoping", async testCase => {
    fetchSpy.mockResolvedValue(response(testCase.out));
    const cfg = config({ HARNESS_MAX_RETRIES: 0 });
    const registry = new Registry(cfg);
    const client = new HarnessClient(cfg);
    const input = { ...testCase.input, org_id: testCase.input.org_id ?? "explicit-org", project_id: testCase.input.project_id ?? "explicit-project" };
    const result = testCase.kind === "execute"
      ? await registry.dispatchExecute(client, testCase.resource, testCase.operation, input)
      : await registry.dispatch(client, testCase.resource, testCase.operation, input);
    expect(result).toBeDefined();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [rawUrl, init] = fetchSpy.mock.calls[0]!;
    const url = new URL(String(rawUrl));
    expect(url.origin + url.pathname).toBe(`https://app.harness.io/vibe-mode/v2${testCase.path}`);
    const expectedQuery = testCase.query ?? {};
    expect([...new Set(url.searchParams.keys())].sort()).toEqual(Object.keys(expectedQuery).sort());
    for (const [key, values] of Object.entries(expectedQuery)) expect(url.searchParams.getAll(key)).toEqual(values);
    expect(url.searchParams.has("orgIdentifier")).toBe(false);
    expect(url.searchParams.has("projectIdentifier")).toBe(false);
    expect(url.searchParams.has("accountIdentifier")).toBe(false);
    expect(init?.method).toBe("GET");
    expect(init?.body).toBeUndefined();
    expect(init?.headers).toMatchObject({ "Harness-Account": "account", "x-api-key": cfg.HARNESS_API_KEY });
  });

  it("maps the workload preflight response id to the public config workload_id", async () => {
    fetchSpy.mockImplementation(async rawUrl => {
      const url = String(rawUrl);
      if (url.endsWith(`/apps/${v2AppId}/workloads`)) return response({ content: [{ id: workloadId }], page: 0, size: 20, totalElements: 1, totalPages: 1 });
      if (url.endsWith(`/apps/${v2AppId}/workloads/${workloadId}/config/default`)) {
        return response({ env: "default", revision: 1, appConfigs: {}, runtimeConfigs: {}, runtimeSecrets: {} });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    const result = await new Registry(config({ HARNESS_MAX_RETRIES: 0 })).dispatch(
      new HarnessClient(config({ HARNESS_MAX_RETRIES: 0 })), "vibe_app_config", "get",
      { space_id: spaceId, app_id: v2AppId, env: "default" },
    ) as Record<string, unknown>;
    expect(result.workload_id).toBe(workloadId);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(new URL(String(fetchSpy.mock.calls[0]![0])).pathname).toBe(`/vibe-mode/v2/vibe-spaces/${spaceId}/apps/${v2AppId}/workloads`);
  });

  it.each([
    { name: "configured", env: {}, input: {} },
    { name: "explicit", env: {}, input: { org_id: "explicit-org", project_id: "explicit-project" } },
    { name: "absent", env: { HARNESS_ORG: undefined, HARNESS_PROJECT: undefined }, input: {} },
    { name: "partial", env: { HARNESS_ORG: undefined, HARNESS_PROJECT: undefined }, input: { org_id: "org" } },
  ])("resolves the account's space without org or project filters when scope is $name", async ({ env, input }) => {
    fetchSpy
      .mockResolvedValueOnce(response({ content: [{ id: spaceId, status: "ACTIVE" }] }))
      .mockResolvedValueOnce(response(emptyPage));
    const cfg = config({ ...env, HARNESS_MAX_RETRIES: 0 });
    const result = await new Registry(cfg).dispatch(new HarnessClient(cfg), "vibe_app", "list", input) as Record<string, unknown>;
    expect(result.space_id).toBe(spaceId);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const lookup = new URL(String(fetchSpy.mock.calls[0]![0]));
    expect(lookup.pathname).toMatch(/\/vibe-mode\/v2\/vibe-spaces$/);
    expect([...lookup.searchParams.keys()]).toEqual([]);
    expect(String(fetchSpy.mock.calls[1]![0])).toContain(`/vibe-spaces/${spaceId}/apps`);
  });

  it("skips the space lookup when space_id is explicit", async () => {
    fetchSpy.mockResolvedValue(response(emptyPage));
    const cfg = config({ HARNESS_MAX_RETRIES: 0 });
    await new Registry(cfg).dispatch(new HarnessClient(cfg), "vibe_app", "list", { space_id: spaceId });
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(String(fetchSpy.mock.calls[0]![0])).toContain(`/vibe-spaces/${spaceId}/apps`);
  });

  it("rejects an empty account space page with the actionable resolution hint", async () => {
    fetchSpy.mockResolvedValue(response({ content: [] }));
    const cfg = config({ HARNESS_MAX_RETRIES: 0 });
    await expect(new Registry(cfg).dispatch(new HarnessClient(cfg), "vibe_app", "list", {})).rejects.toThrow("No Vibe space exists in this account; pass space_id or create the account's space in the Vibe UI");
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("uses the first space when the account lookup returns several", async () => {
    const otherSpaceId = "t".repeat(22);
    fetchSpy
      .mockResolvedValueOnce(response({ content: [{ id: spaceId }, { id: otherSpaceId }] }))
      .mockResolvedValueOnce(response(emptyPage));
    const cfg = config({ HARNESS_MAX_RETRIES: 0 });
    const result = await new Registry(cfg).dispatch(new HarnessClient(cfg), "vibe_app", "list", {}) as Record<string, unknown>;
    expect(result.space_id).toBe(spaceId);
    expect(String(fetchSpy.mock.calls[1]![0])).toContain(`/vibe-spaces/${spaceId}/apps`);
  });

  it("returns a signed log link without adding it to audit events", async () => {
    const link = "https://storage.example/logs.zip?X-Goog-Signature=signed-secret&X-Goog-Expires=300";
    fetchSpy.mockResolvedValue(response({ status: "ready", link }));
    const events: AuditEvent[] = [];
    const auditManager = new AuditManager();
    auditManager.addSink({ name: "test", emit: event => { events.push(event); } });
    const cfg = config({ HARNESS_MAX_RETRIES: 0 });
    const registry = new Registry(cfg, { auditManager });
    const result = await registry.dispatchExecute(new HarnessClient(cfg), "vibe_deployment", "download_logs", { space_id: spaceId, app_id: v2AppId, deployment_id: deploymentId });
    expect(result).toMatchObject({ link });
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain("signed-secret");
    expect(JSON.stringify(events)).not.toContain("X-Goog-Signature");
  });

  it("retries a final read on 5xx and preserves the parsed error details", async () => {
    fetchSpy.mockImplementation(async () => new Response(JSON.stringify({ status: 503, code: "upstream_unavailable", message: "Later", requestId: "request-1" }), { status: 503, headers: { "Content-Type": "application/json" } }));
    const cfg = config({ HARNESS_MAX_RETRIES: 2 });
    await expect(new Registry(cfg).dispatch(new HarnessClient(cfg), "vibe_app", "get", { space_id: spaceId, app_id: v2AppId })).rejects.toMatchObject({
      statusCode: 503,
      harnessCode: "upstream_unavailable",
      message: "Later — code: upstream_unavailable; hint: retry the read later and quote the request id if the failure persists; requestId: request-1",
    });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("retries preflight reads with an explicit safe policy", async () => {
    fetchSpy.mockImplementation(async () => new Response(JSON.stringify({ status: 503, code: "upstream_unavailable", message: "Later", requestId: "request-2" }), { status: 503 }));
    const cfg = config({ HARNESS_MAX_RETRIES: 1 });
    await expect(new Registry(cfg).dispatch(new HarnessClient(cfg), "vibe_app", "list", {})).rejects.toMatchObject({ statusCode: 503 });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  const malformed = [
    { resource: "vibe_space", operation: "get", kind: "get", input: { space_id: "bad" } },
    { resource: "vibe_app", operation: "list", kind: "list", input: { space_id: "bad!" } },
    { resource: "vibe_app", operation: "get", kind: "get", input: { space_id: spaceId, app_id: "bad" } },
    { resource: "vibe_app", operation: "workflow_status", kind: "execute", input: { space_id: spaceId, workflow_id: "bad" } },
    { resource: "vibe_onboarding", operation: "status", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, onboarding_id: "bad" } },
    { resource: "vibe_deployment", operation: "logs", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, deployment_id: "bad", stage_key: "BUILD" } },
  ] as const;
  it.each(malformed)("rejects malformed $resource $operation ids before any request", async testCase => {
    const cfg = config();
    const registry = new Registry(cfg);
    const client = new HarnessClient(cfg);
    const call = testCase.kind === "execute"
      ? registry.dispatchExecute(client, testCase.resource, testCase.operation, testCase.input)
      : registry.dispatch(client, testCase.resource, testCase.operation, testCase.input);
    await expect(call).rejects.toThrow("22-character base64url id");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

const v2Upload = {
  method: "PUT",
  url: "https://storage.example/upload.zip?X-Goog-Signature=signed-placeholder&X-Goog-Expires=900",
  contentType: "application/zip",
  expiresAt: "2026-12-23T01:00:00Z",
};
const v2SourceVersion = {
  id: sourceVersionId, sourceId, versionNumber: 1, status: "RECEIVING", failureCode: null, failureMessage: null,
  upload: v2Upload, createdBy: "creator", createdAt: "2026-12-23T00:00:00Z", updatedBy: "creator", updatedAt: "2026-12-23T00:00:00Z",
};
const v2CreatedApp = {
  id: v2AppId, spaceId, identifier: "demo-app", name: "Demo app", description: "Example", status: "PENDING_ONBOARDING",
  expiresAt: null, previewUrl: null, productionUrl: null, repositoryUrl: null,
  source: {
    id: sourceId, appId: v2AppId, sourceType: "ZIP_UPLOAD", origin: "zip", status: "RECEIVING", branchName: "main",
    versions: [v2SourceVersion], scm: null, harnessCode: null, publicGit: null,
    createdBy: "creator", createdAt: "2026-12-23T00:00:00Z", updatedBy: "creator", updatedAt: "2026-12-23T00:00:00Z",
  },
  createdBy: "creator", createdAt: "2026-12-23T00:00:00Z", updatedBy: "creator", updatedAt: "2026-12-23T00:00:00Z",
};
const v2PendingOnboarding = {
  id: onboardingId, appId: v2AppId, sourceId, sourceVersionId, repository: null, status: "PENDING_UPLOAD",
  workloads: [], previewReady: false, stages: [], execution: null, failure: null,
  createdBy: "creator", createdAt: "2026-12-23T00:00:00Z", updatedBy: "creator", updatedAt: "2026-12-23T00:00:00Z",
};
const v2Source = {
  id: sourceId, appId: v2AppId, sourceType: "ZIP_UPLOAD", origin: "zip", status: "RECEIVING", branchName: "main",
  versions: [v2SourceVersion], scm: null, harnessCode: null, publicGit: null,
  createdBy: "creator", createdAt: "2026-12-23T00:00:00Z", updatedBy: "creator", updatedAt: "2026-12-23T00:00:00Z",
};
const v2Deployment = {
  id: deploymentId, appId: v2AppId, workloadVersionId, versionTag: "v2.0.0", versionNumber: 2,
  kind: "NEW_VERSION", status: "RUNNING", awaitingDecision: false,
  createdBy: "creator", createdAt: "2026-12-23T00:00:00Z", failure: null,
};
const v2AppVersion = {
  id: workloadVersionId, versionNumber: 2, status: "PENDING", versionTag: "v2.0.0", live: false, preview: false,
  commitSha: null, commitMessage: null, createdBy: "creator", deploymentId,
  deploymentAuthor: "creator", onboardingId: null, createdAt: "2026-12-23T00:00:00Z",
};
const v2DeployOutcome = { started: true, deploymentId, version: v2AppVersion };

type V2WriteCase = {
  resource: string;
  operation: string;
  kind: "create" | "update" | "delete" | "execute";
  input: Record<string, unknown>;
  path: string;
  method?: "POST" | "PATCH" | "DELETE";
  body?: unknown;
  out: unknown;
};

const gateInput = { space_id: spaceId, app_id: v2AppId, onboarding_id: onboardingId, deployment_id: deploymentId };
const v2WriteCases: V2WriteCase[] = [
  { resource: "vibe_app", operation: "create", kind: "create", input: { space_id: spaceId, body: { name: "Demo app", description: "Example" } }, path: `/vibe-spaces/${spaceId}/apps`, body: { name: "Demo app", description: "Example", includeUpload: true, source: "zip" }, out: v2CreatedApp },
  { resource: "vibe_app", operation: "update", kind: "update", input: { space_id: spaceId, app_id: v2AppId, body: { name: "Renamed app", description: "" } }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}`, method: "PATCH", body: { name: "Renamed app", description: "" }, out: v2CreatedApp },
  { resource: "vibe_app", operation: "delete", kind: "delete", input: { space_id: spaceId, app_id: v2AppId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}`, method: "DELETE", out: undefined },
  { resource: "vibe_app", operation: "deploy", kind: "execute", input: { space_id: spaceId, app_id: v2AppId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/versions`, out: v2DeployOutcome },
  { resource: "vibe_app", operation: "deploy", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, source_version_id: sourceVersionId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/versions`, body: { sourceVersionId }, out: v2DeployOutcome },
  { resource: "vibe_app", operation: "rollback", kind: "execute", input: { space_id: spaceId, app_id: v2AppId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments/rollback`, out: v2Deployment },
  { resource: "vibe_app", operation: "pause", kind: "execute", input: { space_id: spaceId, app_id: v2AppId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/pause`, out: { id: workflowId, state: "PAUSED" } },
  { resource: "vibe_app", operation: "resume", kind: "execute", input: { space_id: spaceId, app_id: v2AppId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/resume`, out: { id: workflowId, state: "RESUMED" } },
  { resource: "vibe_app", operation: "scale", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, size: "small" }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/scale`, body: { size: "SMALL" }, out: { id: workflowId, size: "SMALL" } },
  { resource: "vibe_app", operation: "set_subdomain", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, subdomain: "demo-app" }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/subdomain`, method: "PATCH", body: { subdomain: "demo-app" }, out: { id: workflowId, status: "registered" } },
  { resource: "vibe_deployment", operation: "create", kind: "create", input: { space_id: spaceId, app_id: v2AppId, workload_version_id: workloadVersionId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments`, body: { workloadVersionId }, out: v2Deployment },
  { resource: "vibe_app", operation: "prepare_upload", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, source_id: sourceId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/sources/${sourceId}/versions`, out: v2SourceVersion },
  { resource: "vibe_app", operation: "complete_upload", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, source_id: sourceId, source_version_id: sourceVersionId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/sources/${sourceId}/versions/${sourceVersionId}/upload-complete`, out: { ...v2SourceVersion, status: "READY", upload: null } },
  { resource: "vibe_app", operation: "detect_framework", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, source_id: sourceId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/sources/${sourceId}/summary`, out: { status: "PENDING", ref: null, commitSha: null, branches: null, content: null, framework: null, db: null, error: null } },
  { resource: "vibe_onboarding", operation: "create", kind: "create", input: { space_id: spaceId, app_id: v2AppId, source_version_id: sourceVersionId, body: { framework: "nextjs", configs: { default: { runtimeConfigs: { FEATURE: "off" } } } } }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/onboardings`, body: { sourceVersionId, framework: "nextjs", configs: { default: { runtimeConfigs: { FEATURE: "off" } } } }, out: v2PendingOnboarding },
  { resource: "vibe_deployment", operation: "approve", kind: "execute", input: { ...gateInput, gate: "publish" }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments/${deploymentId}/approvals`, body: { decision: "APPROVED" }, out: v2Deployment },
  { resource: "vibe_deployment", operation: "approve", kind: "execute", input: { ...gateInput, gate: "security" }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments/${deploymentId}/security-approvals`, body: { decision: "APPROVED" }, out: v2Deployment },
  { resource: "vibe_deployment", operation: "reject", kind: "execute", input: { ...gateInput, gate: "publish" }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments/${deploymentId}/approvals`, body: { decision: "REJECTED" }, out: { ...v2Deployment, status: "FAILED" } },
  { resource: "vibe_deployment", operation: "reject", kind: "execute", input: { ...gateInput, gate: "security" }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments/${deploymentId}/security-approvals`, body: { decision: "REJECTED" }, out: { ...v2Deployment, status: "FAILED" } },
  { resource: "vibe_deployment", operation: "approve", kind: "execute", input: { ...gateInput, gate: "publish" }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments/${deploymentId}/approvals`, body: { decision: "APPROVED" }, out: v2Deployment },
  { resource: "vibe_deployment", operation: "approve", kind: "execute", input: { ...gateInput, gate: "security" }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments/${deploymentId}/security-approvals`, body: { decision: "APPROVED" }, out: v2Deployment },
  { resource: "vibe_deployment", operation: "reject", kind: "execute", input: { ...gateInput, gate: "publish" }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments/${deploymentId}/approvals`, body: { decision: "REJECTED" }, out: { ...v2Deployment, status: "FAILED" } },
  { resource: "vibe_deployment", operation: "reject", kind: "execute", input: { ...gateInput, gate: "security" }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments/${deploymentId}/security-approvals`, body: { decision: "REJECTED" }, out: { ...v2Deployment, status: "FAILED" } },
  { resource: "vibe_onboarding", operation: "approve", kind: "execute", input: { ...gateInput, gate: "publish" }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/onboardings/${onboardingId}/approvals`, body: { decision: "APPROVED" }, out: { ...v2PendingOnboarding, status: "UPLOADED" } },
  { resource: "vibe_onboarding", operation: "approve", kind: "execute", input: { ...gateInput, gate: "security" }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/onboardings/${onboardingId}/security-approvals`, body: { decision: "APPROVED" }, out: { ...v2PendingOnboarding, status: "UPLOADED" } },
  { resource: "vibe_onboarding", operation: "reject", kind: "execute", input: { ...gateInput, gate: "publish" }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/onboardings/${onboardingId}/approvals`, body: { decision: "REJECTED" }, out: { ...v2PendingOnboarding, status: "FAILED" } },
  { resource: "vibe_onboarding", operation: "reject", kind: "execute", input: { ...gateInput, gate: "security" }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/onboardings/${onboardingId}/security-approvals`, body: { decision: "REJECTED" }, out: { ...v2PendingOnboarding, status: "FAILED" } },
];
const resumeWriteCase: V2WriteCase = {
  resource: "vibe_app", operation: "resume_upload", kind: "execute",
  input: { space_id: spaceId, app_id: v2AppId, source_id: sourceId },
  path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/sources/${sourceId}/versions/${sourceVersionId}/upload-url`,
  out: v2Upload,
};
const v2RetryCases = [
  ...v2WriteCases.filter(testCase => testCase.input.gate !== "security"),
  resumeWriteCase,
];

describe("Vibe Mode v2 write contracts", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { fetchSpy = vi.spyOn(globalThis, "fetch"); });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each(v2WriteCases)("$resource $operation $input.gate sends exactly one exact write", async testCase => {
    fetchSpy.mockResolvedValue(response(testCase.out));
    const cfg = config({ HARNESS_MAX_RETRIES: 2 });
    const registry = new Registry(cfg);
    const client = new HarnessClient(cfg);
    const result = testCase.kind === "execute"
      ? await registry.dispatchExecute(client, testCase.resource, testCase.operation, testCase.input)
      : await registry.dispatch(client, testCase.resource, testCase.kind, testCase.input);
    expect(result).toBeDefined();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [rawUrl, init] = fetchSpy.mock.calls[0]!;
    const url = new URL(String(rawUrl));
    expect(url.origin + url.pathname).toBe(`https://app.harness.io/vibe-mode/v2${testCase.path}`);
    expect([...url.searchParams.keys()]).toEqual([]);
    expect(init?.method).toBe(testCase.method ?? "POST");
    expect(init?.body).toBe(testCase.body === undefined ? undefined : JSON.stringify(testCase.body));
    expect(init?.headers).toMatchObject({ "Harness-Account": "account", "x-api-key": "pat.account.id.secret" });
    if (testCase.resource === "vibe_app" && testCase.operation === "create") {
      expect(result).toMatchObject({ app_id: v2AppId, source_id: sourceId, version_id: sourceVersionId, upload: v2Upload });
      expect(Object.keys((result as Record<string, unknown>).upload as object).sort()).toEqual(["contentType", "expiresAt", "method", "url"]);
    }
    if (testCase.resource === "vibe_onboarding" && testCase.operation === "create") {
      expect(result).toMatchObject({ status: "PENDING_UPLOAD", next: "not started, call create again with the same source_version_id" });
    }
    if (["pause", "resume", "scale", "set_subdomain"].includes(testCase.operation)) {
      expect(result).toMatchObject({ workflow_id: workflowId, next: "Poll vibe_app workflow_status with workflow_id." });
    }
    if (testCase.operation === "deploy") expect(result).toMatchObject({ started: true, deploymentId, next: expect.stringContaining("vibe_deployment status") });
  });

  it("resume_upload reads once and re-signs the newest RECEIVING version once", async () => {
    const source = {
      ...v2Source,
      versions: [
        v2SourceVersion,
        { ...v2SourceVersion, id: "l".repeat(22), versionNumber: 3, status: "READY", upload: null },
        { ...v2SourceVersion, id: otherVersionId, versionNumber: 2, status: "RECEIVING", upload: null },
      ],
    };
    fetchSpy.mockResolvedValueOnce(response(source)).mockResolvedValueOnce(response(v2Upload));
    const cfg = config({ HARNESS_MAX_RETRIES: 2 });
    const result = await new Registry(cfg).dispatchExecute(new HarnessClient(cfg), "vibe_app", "resume_upload", resumeWriteCase.input);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls[0]![1]?.method).toBe("GET");
    expect(String(fetchSpy.mock.calls[0]![0])).toContain(`/sources/${sourceId}`);
    expect(String(fetchSpy.mock.calls[1]![0])).toContain(`/versions/${otherVersionId}/upload-url`);
    expect(fetchSpy.mock.calls[1]![1]?.method).toBe("POST");
    expect(result).toMatchObject({ version_id: otherVersionId, versionNumber: 2, status: "RECEIVING", upload: v2Upload });
  });

  it("resume_upload reports when no RECEIVING version exists and sends no write", async () => {
    fetchSpy.mockResolvedValue(response({ ...v2Source, status: "READY", versions: [{ ...v2SourceVersion, status: "READY", upload: null }] }));
    const cfg = config();
    await expect(new Registry(cfg).dispatchExecute(new HarnessClient(cfg), "vibe_app", "resume_upload", resumeWriteCase.input)).rejects.toThrow("No RECEIVING source version");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]![1]?.method).toBe("GET");
  });

  it("complete_upload surfaces failureCode and failureMessage as an error", async () => {
    fetchSpy.mockResolvedValue(response({ ...v2SourceVersion, status: "FAILED", failureCode: "unsafe_path", failureMessage: "The archive contains an unsafe path.", upload: null }));
    const testCase = v2WriteCases.find(testCase => testCase.operation === "complete_upload")!;
    const cfg = config();
    await expect(new Registry(cfg).dispatchExecute(new HarnessClient(cfg), testCase.resource, testCase.operation, testCase.input))
      .rejects.toThrow("Source upload failed (unsafe_path): The archive contains an unsafe path.");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it.each(v2RetryCases)("$operation sends one write on success, conflicts, rate limits, server errors, and timeouts", async testCase => {
    for (const outcome of ["success", 409, 429, 503, "timeout"] as const) {
      fetchSpy.mockReset();
      fetchSpy.mockImplementation(async (_url, init) => {
        if (init?.method === "GET") return response(v2Source);
        if (outcome === "success") return response(testCase.out);
        if (outcome === "timeout") {
          return new Promise<Response>((_resolve, reject) => {
            const abort = () => reject(new DOMException("The operation timed out", "AbortError"));
            if (init?.signal?.aborted) abort();
            else init?.signal?.addEventListener("abort", abort, { once: true });
          });
        }
        return new Response(JSON.stringify({ status: outcome, code: "conflict", message: "Write did not complete", requestId: "request-write" }), { status: outcome });
      });
      const cfg = config({ HARNESS_MAX_RETRIES: 2, HARNESS_API_TIMEOUT_MS: 5 });
      const registry = new Registry(cfg);
      const client = new HarnessClient(cfg);
      const call = testCase.kind === "execute"
        ? registry.dispatchExecute(client, testCase.resource, testCase.operation, testCase.input)
        : registry.dispatch(client, testCase.resource, testCase.kind, testCase.input);
      if (outcome === "success") await expect(call).resolves.toBeDefined();
      else await expect(call).rejects.toThrow(outcome === "timeout" ? "Request timed out" : "Write did not complete");
      const writes = fetchSpy.mock.calls.filter(([, init]) => ["POST", "PATCH", "DELETE"].includes(String(init?.method)));
      expect(writes, `${testCase.operation} ${outcome}`).toHaveLength(1);
      expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === "GET"), `${testCase.operation} ${outcome}`).toHaveLength(testCase.operation === "resume_upload" ? 1 : 0);
    }
  });

  it("returns signed uploads to the caller without adding them to audit events", async () => {
    fetchSpy.mockResolvedValue(response(v2CreatedApp));
    const events: AuditEvent[] = [];
    const auditManager = new AuditManager();
    auditManager.addSink({ name: "test", emit: event => { events.push(event); } });
    const cfg = config({ HARNESS_MAX_RETRIES: 0 });
    const registry = new Registry(cfg, { auditManager });
    const result = await registry.dispatch(new HarnessClient(cfg), "vibe_app", "create", v2WriteCases[0]!.input);
    expect(result).toMatchObject({ upload: v2Upload });
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain("signed-placeholder");
    expect(JSON.stringify(events)).not.toContain("X-Goog-Signature");
  });
});

describe("Vibe Mode v2 response projections", () => {
  it("follows an existing deployment or the onboarding that built an unchanged version", () => {
    const existing = vibeAppDeployExtract({ started: false, deploymentId, version: { ...v2AppVersion, onboardingId: null } }, { space_id: spaceId, app_id: v2AppId });
    expect(existing).toMatchObject({ started: false, deploymentId, next: expect.stringContaining("vibe_deployment status") });
    const first = vibeAppDeployExtract({ started: false, deploymentId: null, version: { ...v2AppVersion, deploymentId: null, onboardingId } }, { space_id: spaceId, app_id: v2AppId });
    expect(first).toMatchObject({ started: false, deploymentId: null, onboardingId, next: expect.stringContaining("vibe_onboarding status") });
  });

  it("keeps an empty deployment page empty", () => {
    expect(vibeDeploymentListExtract(emptyPage, { space_id: spaceId, app_id: v2AppId })).toEqual({ space_id: spaceId, app_id: v2AppId, items: [], total: 0, page: 0, size: 20, total_pages: 0 });
  });

  it("preserves false and missing failure while deriving publish, security, and null gates", () => {
    const repository = { sourceType: "GIT_PUBLIC", provider: null, repositoryUrl: "https://git.example.org/acme/web.git", ref: "main", branchName: "main", internal: "drop" };
    const base = vibeOnboardingStatusExtract({ ...runStatus, createdAt: "then", repository, execution: { executionId: "execution", startedAt: "then" } }, { space_id: spaceId }) as Record<string, unknown>;
    expect(base.previewReady).toBe(false);
    expect(base).not.toHaveProperty("failure");
    expect(base).not.toHaveProperty("createdAt");
    expect(base.execution).toEqual({ executionId: "execution" });
    expect(base.repository).toEqual({ sourceType: "GIT_PUBLIC", provider: null, repositoryUrl: "https://git.example.org/acme/web.git", ref: "main", branchName: "main" });
    expect(base.waiting_gate).toBeNull();
    const publish = vibeOnboardingStatusExtract({ status: "WAITING", stages: [{ key: "PUBLISH_GATE", status: "WAITING", steps: [] }] }) as Record<string, unknown>;
    expect(publish.waiting_gate).toBe("publish");
    const security = vibeOnboardingStatusExtract({ status: "WAITING", stages: [{ key: "SECURITY", status: "WAITING", details: { awaitingApproval: true, violations: [{ policy: "policy" }] }, message: { type: "waiting", content: "Review required" }, steps: [] }] }) as Record<string, unknown>;
    expect(security.waiting_gate).toBe("security");
    expect(security.stages).toEqual([expect.objectContaining({ details: { awaitingApproval: true, violations: [{ policy: "policy" }] }, message: { type: "waiting", content: "Review required" } })]);
  });

  it("maps every framework detection state with an actionable next step", () => {
    expect(vibeFrameworkDetectExtract({ status: "PENDING", framework: null, error: null }, { space_id: spaceId })).toMatchObject({ status: "PENDING", next: expect.stringContaining("framework_status") });
    expect(vibeFrameworkDetectExtract({ status: "READY", framework: [{ id: "nextjs", name: "Next.js", detected: true }, { id: "vite", name: "Vite", detected: false }], error: null })).toEqual({ status: "READY", framework: "nextjs", framework_name: "Next.js" });
    for (const framework of [
      [{ id: "nextjs", name: "Next.js", detected: false }],
      [{ id: "nextjs", name: "Next.js", detected: true }, { id: "vite", name: "Vite", detected: true }],
    ]) {
      expect(vibeFrameworkDetectExtract({ status: "READY", framework, error: null })).toMatchObject({ status: "READY", next: expect.stringContaining("omit framework") });
      expect(vibeFrameworkDetectExtract({ status: "READY", framework, error: null })).not.toHaveProperty("framework");
    }
    expect(vibeFrameworkDetectExtract({ status: "FAILED", framework: null, error: "Detection failed" })).toEqual({ status: "FAILED", error: "Detection failed", next: "Omit framework when creating onboarding to use backend detection." });
    expect(vibeFrameworkDetectExtract({ status: "READY", framework: [{ id: "nextjs", detected: true }], db: [{ type: "supabase", supported: true }, { type: "neon-postgres", supported: false }] })).toMatchObject({ db: [{ type: "supabase", supported: true }, { type: "neon-postgres", supported: false }] });
  });

  it("keeps only the last 200 log lines and points to the download action", () => {
    const result = vibeStageLogsExtract({ status: "SUCCESS", lines: Array.from({ length: 205 }, (_, i) => `line-${i}`) }, { space_id: spaceId, app_id: v2AppId, onboarding_id: onboardingId, stage_key: "BUILD" }) as Record<string, unknown>;
    expect(result.lines).toHaveLength(200);
    expect((result.lines as string[])[0]).toBe("line-5");
    expect(result.total_lines).toBe(205);
    expect(result.truncated).toBe(true);
    expect(result.note).toContain("download_logs");
    expect(result.note).toContain("production-publish logs are not included");
    expect(result.note).not.toContain("complete log archive");
  });

  it("returns the signed log link and state to the caller without altering it", () => {
    const link = "https://storage.example/logs.zip?X-Goog-Signature=placeholder&X-Goog-Expires=300";
    expect(vibeLogsDownloadExtract({ status: "ready", expires: "later", link }, { space_id: spaceId })).toEqual({ space_id: spaceId, status: "ready", expires: "later", link });
  });
});

describe("Vibe Mode v2 environment config", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  const storedConfig = (env = "default", revision = 4, overrides: Record<string, unknown> = {}) => ({
    env,
    revision,
    appConfigs: { hpa: { enabled: true, minReplicas: 1, maxReplicas: 3 } },
    runtimeConfigs: { KEEP: "stored", CHANGE: "old" },
    runtimeSecrets: { VIBE_SAT_SECRET: "vibe_sat", KEEP_SECRET: "account.keep" },
    ...overrides,
  });
  const workloadPage = { content: [{ id: workloadId }], page: 0, size: 20, totalElements: 1, totalPages: 1 };

  function dispatchConfig(client: HarnessClient, registry: Registry, operation: "get" | "update" | "execute", input: Record<string, unknown>, action?: string) {
    return operation === "execute"
      ? registry.dispatchExecute(client, "vibe_deployment", action!, input)
      : registry.dispatch(client, "vibe_app_config", operation, input);
  }

  function mockUpdateApi(fetchSpy: ReturnType<typeof vi.spyOn>, stored: Record<string, unknown>) {
    const puts: Record<string, unknown>[] = [];
    fetchSpy.mockImplementation(async (rawUrl, init) => {
      const url = String(rawUrl);
      if (url.endsWith(`/apps/${v2AppId}/workloads`)) return response(workloadPage);
      if (init?.method === "GET") return response(stored);
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        puts.push(body);
        return response({ ...body, env: stored.env, revision: Number(stored.revision) + 1 });
      }
      throw new Error(`Unexpected request ${init?.method} ${url}`);
    });
    return puts;
  }

  it("gets one environment or all three in contract order after resolving the primary workload", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (rawUrl) => {
      const url = String(rawUrl);
      if (url.endsWith(`/apps/${v2AppId}/workloads`)) return response(workloadPage);
      const env = ["default", "preview", "production"].find(name => url.endsWith(`/config/${name}`));
      if (env) return response(storedConfig(env, env.length));
      throw new Error(`Unexpected GET ${url}`);
    });
    const cfg = config({ HARNESS_MAX_RETRIES: 0 });
    const registry = new Registry(cfg);
    const client = new HarnessClient(cfg);
    const one = await dispatchConfig(client, registry, "get", { space_id: spaceId, app_id: v2AppId, env: "default" }) as Record<string, unknown>;
    expect(one).toMatchObject({ space_id: spaceId, app_id: v2AppId, workload_id: workloadId, env: "default", revision: 7 });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    fetchSpy.mockClear();
    const all = await dispatchConfig(client, registry, "get", { space_id: spaceId, app_id: v2AppId }) as Record<string, unknown>;
    expect(all).toMatchObject({ space_id: spaceId, app_id: v2AppId, workload_id: workloadId });
    const items = all.items as Record<string, unknown>[];
    expect(items.map(item => item.env)).toEqual(["default", "preview", "production"]);
    expect(items.map(item => item.revision)).toEqual([7, 7, 10]);
    expect(fetchSpy).toHaveBeenCalledTimes(4);
  });

  it("deep-merges appConfigs, replaces arrays and scalars, deletes nested nulls, and preserves untouched variables and secrets", async () => {
    const stored = storedConfig("default", 4, {
      appConfigs: {
        hpa: { enabled: true, minReplicas: 1, maxReplicas: 3, removeMe: "stored" },
        resources: {
          limits: { cpu: "1", memory: "1Gi" }, requests: ["old"], mapToScalar: { nested: "stored" }, scalarToMap: "stored",
        },
      },
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const puts = mockUpdateApi(fetchSpy, stored);
    const cfg = config({ HARNESS_MAX_RETRIES: 2 });
    const result = await dispatchConfig(new HarnessClient(cfg), new Registry(cfg), "update", {
      space_id: spaceId, app_id: v2AppId, env: "default",
      body: {
        appConfigs: {
          hpa: { maxReplicas: 5, removeMe: null },
          resources: { limits: { cpu: "2" }, requests: ["new"], mapToScalar: "file", scalarToMap: { nested: "file", dropped: null } },
          workloads: { dropFromNewObject: null, added: true },
        },
        runtimeConfigs: { CHANGE: "new", ADDED: "yes" },
      },
    }) as Record<string, unknown>;
    expect(puts).toHaveLength(1);
    expect(puts[0]).toEqual({
      revision: 4,
      appConfigs: {
        hpa: { enabled: true, minReplicas: 1, maxReplicas: 5 },
        resources: { limits: { cpu: "2", memory: "1Gi" }, requests: ["new"], mapToScalar: "file", scalarToMap: { nested: "file" } },
        workloads: { added: true },
      },
      runtimeConfigs: { KEEP: "stored", CHANGE: "new", ADDED: "yes" },
      runtimeSecrets: { VIBE_SAT_SECRET: "vibe_sat", KEEP_SECRET: "account.keep" },
    });
    expect(result).toMatchObject({ env: "default", revision: 5, next: expect.stringContaining("not applied") });
  });

  it.each([
    { env: "default", stored: { REMOVE: "yes", KEEP: "yes" }, want: { KEEP: "yes" } },
    { env: "preview", stored: {}, want: { REMOVE: null } },
    { env: "production", stored: { REMOVE: "override" }, want: { REMOVE: null } },
  ])("applies unset to runtime configs and secrets in $env", async ({ env, stored, want }) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const puts = mockUpdateApi(fetchSpy, storedConfig(env, 2, {
      runtimeConfigs: stored,
      runtimeSecrets: { VIBE_SAT_SECRET: "registry", KEEP_SECRET: "account.keep", REMOVE: "account.remove" },
    }));
    const cfg = config();
    await dispatchConfig(new HarnessClient(cfg), new Registry(cfg), "update", {
      space_id: spaceId, app_id: v2AppId, env, body: { unset: ["REMOVE"] },
    });
    expect(puts[0]?.runtimeConfigs).toEqual(want);
    const secrets = puts[0]?.runtimeSecrets as Record<string, unknown>;
    expect(secrets).toHaveProperty("VIBE_SAT_SECRET");
    expect(secrets).toHaveProperty("KEEP_SECRET");
    if (env === "default") expect(secrets).not.toHaveProperty("REMOVE");
    else expect(secrets.REMOVE).toBeNull();
  });

  it("refuses to update a stored config containing an unsafe integer instead of rounding it", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mockUpdateApi(fetchSpy, storedConfig("default", 4, { appConfigs: { replicas: 9007199254740992 } }));
    const cfg = config();
    await expect(dispatchConfig(new HarnessClient(cfg), new Registry(cfg), "update", {
      space_id: spaceId, app_id: v2AppId, env: "default", body: { runtimeConfigs: { CHANGE: "new" } },
    })).rejects.toThrow("Stored default config contains an integer too large");
    expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(0);
  });

  it("re-reads and re-merges exactly once on stale_version", async () => {
    let gets = 0;
    let puts = 0;
    const bodies: Record<string, unknown>[] = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (rawUrl, init) => {
      const url = String(rawUrl);
      if (url.endsWith(`/apps/${v2AppId}/workloads`)) return response(workloadPage);
      if (init?.method === "GET") {
        gets += 1;
        return response(storedConfig("default", gets, {
          runtimeConfigs: gets === 1 ? { KEEP: "first" } : { KEEP: "second", CONCURRENT: "kept" },
        }));
      }
      if (init?.method === "PUT") {
        puts += 1;
        const body = JSON.parse(String(init.body));
        if (puts === 1) return new Response(JSON.stringify({ status: 409, code: "stale_version", message: "revision changed" }), { status: 409 });
        bodies.push(body);
        return response({ ...body, env: "default", revision: 3 });
      }
      throw new Error(`Unexpected request ${init?.method} ${url}`);
    });
    const cfg = config({ HARNESS_MAX_RETRIES: 2 });
    await dispatchConfig(new HarnessClient(cfg), new Registry(cfg), "update", {
      space_id: spaceId, app_id: v2AppId, env: "default", body: { runtimeConfigs: { FLAG: "value" } },
    });
    expect(gets).toBe(2);
    expect(puts).toBe(2);
    expect(bodies[0]).toMatchObject({
      revision: 2,
      runtimeConfigs: { KEEP: "second", CONCURRENT: "kept", FLAG: "value" },
      runtimeSecrets: { VIBE_SAT_SECRET: "vibe_sat", KEEP_SECRET: "account.keep" },
    });
  });

  it("returns the second stale_version error after two GETs and two PUTs", async () => {
    let gets = 0;
    let puts = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (rawUrl, init) => {
      const url = String(rawUrl);
      if (url.endsWith(`/apps/${v2AppId}/workloads`)) return response(workloadPage);
      if (init?.method === "GET") {
        gets += 1;
        return response(storedConfig("preview", gets));
      }
      if (init?.method === "PUT") {
        puts += 1;
        return new Response(JSON.stringify({ status: 409, code: "stale_version", message: "revision changed" }), { status: 409 });
      }
      throw new Error(`Unexpected request ${init?.method} ${url}`);
    });
    const cfg = config({ HARNESS_MAX_RETRIES: 2 });
    await expect(dispatchConfig(new HarnessClient(cfg), new Registry(cfg), "update", {
      space_id: spaceId, app_id: v2AppId, env: "preview", body: {},
    })).rejects.toThrow("stale_version");
    expect(gets).toBe(2);
    expect(puts).toBe(2);
  });

  it("sends exactly one PUT when the config write returns 503", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (rawUrl, init) => {
      const url = String(rawUrl);
      if (url.endsWith(`/apps/${v2AppId}/workloads`)) return response(workloadPage);
      if (init?.method === "GET") return response(storedConfig());
      if (init?.method === "PUT") return new Response(JSON.stringify({ status: 503, code: "internal_error", message: "unavailable" }), { status: 503 });
      throw new Error(`Unexpected request ${init?.method} ${url}`);
    });
    const cfg = config({ HARNESS_MAX_RETRIES: 2 });
    await expect(dispatchConfig(new HarnessClient(cfg), new Registry(cfg), "update", {
      space_id: spaceId, app_id: v2AppId, env: "default", body: {},
    })).rejects.toThrow("unavailable");
    expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
  });

  it("finds the live version across pages and sends one deployment POST", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (rawUrl, init) => {
      const url = new URL(String(rawUrl));
      if (init?.method === "POST") return response(v2Deployment);
      const page = Number(url.searchParams.get("page"));
      return response({
        content: page === 0
          ? Array.from({ length: 100 }, () => ({ id: workloadVersionId, live: false }))
          : [{ id: otherVersionId, live: true }],
      });
    });
    const cfg = config({ HARNESS_MAX_RETRIES: 2 });
    await dispatchConfig(new HarnessClient(cfg), new Registry(cfg), "execute", { space_id: spaceId, app_id: v2AppId }, "redeploy");
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    const writes = fetchSpy.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(writes).toHaveLength(1);
    expect(JSON.parse(String(writes[0]![1]?.body))).toEqual({ workloadVersionId: otherVersionId });
    expect(new URL(String(fetchSpy.mock.calls[1]![0])).searchParams.get("page")).toBe("1");
  });

  it("sends no deployment POST when no version is live", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(response({ content: [] }));
    const cfg = config();
    await expect(dispatchConfig(new HarnessClient(cfg), new Registry(cfg), "execute", { space_id: spaceId, app_id: v2AppId }, "redeploy"))
      .rejects.toThrow("No live version");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
  });

  it("projects revision and all config blocks without forwarding secret values", () => {
    expect(vibeAppConfigExtract({
      env: "preview", revision: 0, appConfigs: null, runtimeConfigs: { INHERIT: null }, runtimeSecrets: {},
      updatedAt: null, updatedBy: null, secretValue: "never-forward",
    }, { space_id: spaceId, app_id: v2AppId, workload_id: workloadId })).toEqual({
      space_id: spaceId, app_id: v2AppId, workload_id: workloadId,
      env: "preview", revision: 0, appConfigs: {}, runtimeConfigs: { INHERIT: null }, runtimeSecrets: {}, updatedAt: null, updatedBy: null,
    });
  });
});
