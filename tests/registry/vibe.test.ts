import { readFileSync } from "node:fs";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import YAML from "yaml";
import type { Config } from "../../src/config.js";
import { HarnessClient } from "../../src/client/harness-client.js";
import { Registry } from "../../src/registry/index.js";
import { vibeToolset } from "../../src/registry/toolsets/vibe.js";
import { AuditManager } from "../../src/audit/manager.js";
import type { AuditEvent } from "../../src/audit/types.js";
import {
  vibeLifecycleExtract,
  vibeLifecycleEventsExtract,
  vibePrepareExtract,
  vibeOnboardingStatusExtract,
  vibeDeploymentListExtract,
  vibeStageLogsExtract,
  vibeLogsDownloadExtract,
  vibeFrameworkDetectExtract,
} from "../../src/registry/extractors.js";

const appId = "08aff27b-6108-4589-bc39-eb32f94c8d5e";
const imported = { id: appId, name: "demo", source_type: "github", source_path: "repo", latest_execution_id: null, created_at: "2026-09-09T00:00:00Z" };
const upload = {
  projectId: appId,
  sourceId: "source-1",
  upload: { uploadId: "upload-1", expiresAt: "2026-09-09T01:00:00Z", files: [
    { path: "app.zip", objectPath: "sources/a.zip", uploadUrl: "https://storage.example/a.zip?sig=a%2Bb&expires=123", method: "PUT", headers: { "Content-Type": "application/zip", "x-custom": "signed-value" }, expiresAt: "2026-09-09T01:00:00Z" },
  ] },
};
const execution = { id: "exec-1", project_id: appId, status: "pending", error_message: null, created_at: "2026-09-09T00:00:00Z" };
const progress = {
  app: { id: appId, name: "demo", status: "building", approvalStatus: "pending", previewUrl: null, productionUrl: null, isOnboarded: false },
  execution: { id: "exec-1", appId, type: "import_and_preview", status: "running", startedAt: "2026-09-09T00:00:00Z", triggeredBy: "user", stages: [] },
  currentStageKey: null, overallPercent: 0, elapsedSeconds: 0, phase: "setting_up",
};
const event = { type: "heartbeat", payload: { percent: 0 }, at: "2026-09-09T00:00:00Z" };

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

describe("Vibe OpenAPI coverage", () => {
  it("maps every operation from the supplied contract exactly once", () => {
    const api = YAML.parse(readFileSync(new URL("../fixtures/vibe-bff-openapi.yaml", import.meta.url), "utf8"));
    const expected = Object.entries(api.paths).flatMap(([path, methods]) => Object.keys(methods as object).map(method => `${method.toUpperCase()} ${api.servers[0].url}${path}`));
    const specs = vibeToolset.resources
      .filter(r => r.resourceType === "vibe_project" || r.resourceType === "vibe_app_lifecycle")
      .flatMap(r => [...Object.values(r.operations), ...Object.values(r.executeActions ?? {})]);
    expect(specs.map(s => `${s.method} ${s.path}`).sort()).toEqual(expected.sort());
    expect(specs).toHaveLength(5);
    expect(new Registry(config()).getAllResourceTypes()).toEqual([
      "vibe_app",
      "vibe_app_lifecycle",
      "vibe_deployment",
      "vibe_onboarding",
      "vibe_project",
      "vibe_space",
    ]);
  });

  it("supports opt-in discovery and filtering without inventing additional legacy CRUD endpoints", () => {
    const defaultTypes = new Registry(config({ HARNESS_TOOLSETS: undefined })).getAllResourceTypes();
    expect(defaultTypes).not.toContain("vibe_project");
    expect(defaultTypes).not.toContain("vibe_app");
    expect(defaultTypes).not.toContain("vibe_space");
    expect(new Registry(config({ HARNESS_TOOLSETS: "-vibe" })).getAllResourceTypes()).not.toContain("vibe_project");
    const registry = new Registry(config());
    expect(Object.keys(registry.getResource("vibe_project").operations)).toEqual(["create"]);
    expect(Object.keys(registry.getResource("vibe_app_lifecycle").operations)).toEqual(["get"]);
    expect(registry.searchResources("vibe").map(r => r.type)).toEqual(expect.arrayContaining(["vibe_project", "vibe_app_lifecycle"]));
  });
});

describe("Vibe wire contracts through the registry and HTTP client", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { fetchSpy = vi.spyOn(globalThis, "fetch"); });
  afterEach(() => { vi.restoreAllMocks(); });

  const cases = [
    { resource: "vibe_project", operation: "create", path: "/projects/import", method: "POST", body: { mode: "github_connector", connector_ref: "org.github", repository: "demo", options: { branch: "main", enabled: false } }, out: imported },
    { resource: "vibe_project", operation: "prepare", path: "/projects/prepare", method: "POST", body: { name: "demo", file: { path: "app.zip", size_bytes: 0, content_type: null, md5: null } }, out: upload },
    { resource: "vibe_project", operation: "deploy", path: "/projects/deploy", method: "POST", body: { project_id: appId }, out: execution },
    { resource: "vibe_app_lifecycle", operation: "get", path: `/apps/${appId}/lifecycle`, method: "GET", body: undefined, out: progress },
    { resource: "vibe_app_lifecycle", operation: "events", path: `/apps/${appId}/lifecycle/events`, method: "GET", body: undefined, out: event },
  ];
  it.each(cases)("$operation sends the exact path/body with no ambient scope leakage", async ({ resource, operation, path, method, body, out }) => {
    fetchSpy.mockResolvedValue(operation === "events" ? new Response(`data: ${JSON.stringify(out)}\n\n`, { headers: { "Content-Type": "text/event-stream; charset=utf-8" } }) : response(out));
    const cfg = config();
    const registry = new Registry(cfg);
    const client = new HarnessClient(cfg);
    const input = { app_id: appId, body, org_id: "explicit-org", project_id: "harness-project" };
    const result = operation === "get" || operation === "create"
      ? await registry.dispatch(client, resource, operation, input)
      : await registry.dispatchExecute(client, resource, operation, input);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(String(url)).toBe(`https://app.harness.io/vibe/v1${path}`);
    expect(init?.method).toBe(method);
    expect(init?.body).toBe(body === undefined ? undefined : JSON.stringify(body));
    expect(init?.headers).toMatchObject({ "Harness-Account": "account", "x-api-key": cfg.HARNESS_API_KEY });
    if (operation === "events") {
      expect(init?.headers).toMatchObject({ Accept: "text/event-stream" });
      expect(result).toEqual({ events: [event], stop_reason: "end" });
    } else expect(result).toEqual(out);
  });

  it("forwards per-session OAuth bearer auth on the same Harness connection", async () => {
    fetchSpy.mockResolvedValue(response(progress));
    const cfg = config({ HARNESS_MCP_MODE: "oauth", HARNESS_API_KEY: "" });
    const client = new HarnessClient(cfg);
    client.setBearerTokenResolver(() => "session-token");
    await new Registry(cfg).dispatch(client, "vibe_app_lifecycle", "get", { app_id: appId });
    const headers = fetchSpy.mock.calls[0]![1]?.headers;
    expect(headers).toMatchObject({ Authorization: "Bearer session-token" });
    expect(headers).not.toHaveProperty("x-api-key");
  });

  it("keeps the team-tested PAT connection available when the toolset is opted in", async () => {
    fetchSpy.mockResolvedValue(response(imported));
    const cfg = config();
    await new Registry(cfg).dispatch(new HarnessClient(cfg), "vibe_project", "create", { body: { mode: "github_link" } });
    expect(fetchSpy.mock.calls[0]![1]?.headers).toMatchObject({ "x-api-key": cfg.HARNESS_API_KEY, "Harness-Account": "account" });
  });

  it("preserves additional prepare properties allowed by the OpenAPI", async () => {
    fetchSpy.mockResolvedValue(response(upload));
    const cfg = config();
    const body = { name: "demo", extra: { enabled: false }, file: { path: "app.zip", size_bytes: 0, content_type: null, extra: { value: 0 } } };
    await new Registry(cfg).dispatchExecute(new HarnessClient(cfg), "vibe_project", "prepare", { body });
    expect(JSON.parse(fetchSpy.mock.calls[0]![1]!.body as string)).toEqual(body);
  });

  it.each([429, 500, 502, 503, 504])("does not retry the initial event connection on HTTP %s", async status => {
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ error: { code: "UNAVAILABLE", message: "Try later" } }), { status }));
    const cfg = config();
    await expect(new Registry(cfg).dispatchExecute(new HarnessClient(cfg), "vibe_app_lifecycle", "events", { app_id: appId })).rejects.toMatchObject({ statusCode: status });
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("does not reconnect after a stream abort, even when HTTP retries are enabled", async () => {
    const body = new ReadableStream<Uint8Array>({ start(controller) { controller.error(new DOMException("Connection lost", "AbortError")); } });
    fetchSpy.mockResolvedValue(new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
    const cfg = config();
    await expect(new Registry(cfg).dispatchExecute(new HarnessClient(cfg), "vibe_app_lifecycle", "events", { app_id: appId }))
      .rejects.toMatchObject({ statusCode: 502, message: "Event stream read failed" });
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it.each(["create", "prepare", "deploy"])("does not retry %s on a server error", async operation => {
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ error: { code: "VIBE_FAILED", message: "Vibe rejected this operation" } }), { status: 503 }));
    const cfg = config();
    const registry = new Registry(cfg);
    const client = new HarnessClient(cfg);
    const body = operation === "create" ? { mode: "github_link" } : operation === "prepare" ? { name: "demo", file: { path: "a.zip" } } : { project_id: appId };
    const call = operation === "create" ? registry.dispatch(client, "vibe_project", "create", { body }) : registry.dispatchExecute(client, "vibe_project", operation, { body });
    await expect(call).rejects.toMatchObject({ message: "Vibe rejected this operation", harnessCode: "VIBE_FAILED", statusCode: 503 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("preserves nested BFF errors from the event endpoint", async () => {
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ error: { code: "APP_NOT_FOUND", message: "App was not found" } }), { status: 404 }));
    const cfg = config();
    await expect(new Registry(cfg).dispatchExecute(new HarnessClient(cfg), "vibe_app_lifecycle", "events", { app_id: appId })).rejects.toMatchObject({ harnessCode: "APP_NOT_FOUND", statusCode: 404, message: "App was not found" });
  });

  it("encodes app path identifiers and rejects unsupported resource scopes", async () => {
    fetchSpy.mockResolvedValue(response(progress));
    const cfg = config();
    const registry = new Registry(cfg);
    const client = new HarnessClient(cfg);
    await registry.dispatch(client, "vibe_app_lifecycle", "get", { app_id: "app /?#" });
    expect(String(fetchSpy.mock.calls[0]![0])).toContain("/apps/app%20%2F%3F%23/lifecycle");
    await expect(registry.dispatch(client, "vibe_app_lifecycle", "get", { app_id: appId, resource_scope: "project" })).rejects.toThrow("does not support project scope");
  });
});

describe("Vibe validation and projection", () => {
  const invalid = [
    { action: "create", input: {}, error: "body must" },
    { action: "create", input: { body: { mode: " " } }, error: "body.mode" },
    { action: "create", input: { body: { mode: 1 } }, error: "body.mode" },
    { action: "prepare", input: { body: { name: "demo" } }, error: "body.file" },
    { action: "prepare", input: { body: { name: "demo", file: [] } }, error: "body.file" },
    { action: "prepare", input: { body: { name: "demo", file: { path: "" } } }, error: "body.file.path" },
    ...[-1, 1.5, "100", false].map(size => ({ action: "prepare", input: { body: { name: "demo", file: { path: "a.zip", size_bytes: size } } }, error: "size_bytes" })),
    { action: "deploy", input: { project_id: "ambient-project" }, error: "Vibe app id" },
    { action: "deploy", input: { body: { projectId: appId } }, error: "body.project_id" },
    { action: "deploy", input: { app_id: "a", body: { project_id: "b" } }, error: "conflicts" },
    { action: "deploy", input: { body: { project_id: null } }, error: "body.project_id" },
  ];
  it.each(invalid)("rejects invalid $action input before HTTP", async ({ action, input, error }) => {
    const request = vi.fn();
    const client = { request } as unknown as HarnessClient;
    const registry = new Registry(config());
    const call = action === "create" ? registry.dispatch(client, "vibe_project", "create", input) : registry.dispatchExecute(client, "vibe_project", action, input);
    await expect(call).rejects.toThrow(error);
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps signed upload URLs and headers byte-for-byte while removing internal fields", () => {
    const raw = structuredClone(upload);
    Object.assign(raw, { internal: "remove" });
    Object.assign(raw.upload, { debug: true });
    Object.assign(raw.upload.files[0]!, { secretInternal: "remove" });
    expect(vibePrepareExtract(raw)).toEqual(upload);
    expect(raw).toHaveProperty("internal");
  });

  it("preserves detailed lifecycle failures, empty arrays, zero values and nulls", () => {
    const failure = { stageKey: "build", summary: "failed", exitCode: 0, logLines: [], attempt: 0, aiReason: { rootCause: "dependency", primaryError: { ref: "line:1", message: "compile" }, suggestedFix: null, fixPrompt: "Fix the compile error", generatedInMs: 0 } };
    const stage = { id: "stage-1", executionId: "exec-1", appId, stageKey: "build", order: 0, status: "failed", endUserMessage: "failed", adminMessage: "compile", failure, subSteps: [{ key: "compile", label: "Compile", state: "failed", detail: null }], logs: [], artifactRefs: [] };
    const expected = { ...progress, execution: { ...progress.execution, stages: [stage] }, failure };
    const raw = structuredClone(expected);
    Object.assign(raw, { debug: true });
    Object.assign(raw.app, { internal: true });
    Object.assign(raw.execution.stages[0]!, { internal: true });
    Object.assign(raw.failure.aiReason.primaryError, { internal: true });
    expect(vibeLifecycleExtract(raw)).toEqual(expected);
    expect(vibeLifecycleEventsExtract({ events: [{ ...event, payload: { arbitrary: { values: [] } }, debug: true }], stop_reason: "duration_limit", internal: true })).toEqual({ events: [{ ...event, payload: { arbitrary: { values: [] } } }], stop_reason: "duration_limit" });
  });
});

const spaceId = "s".repeat(22);
const v2AppId = "a".repeat(22);
const onboardingId = "o".repeat(22);
const deploymentId = "d".repeat(22);
const workflowId = "w".repeat(22);
const sourceId = "i".repeat(22);
const sourceVersionId = "j".repeat(22);
const otherVersionId = "k".repeat(22);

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
    .filter(r => ["vibe_space", "vibe_app", "vibe_onboarding", "vibe_deployment"].includes(r.resourceType))
    .flatMap(r => [...Object.values(r.operations), ...Object.values(r.executeActions ?? {})]);
}

function v2Operation(spec: ReturnType<typeof v2Specs>[number]) {
  return v2OpenApi.paths[v2WirePath(spec.path)][spec.method.toLowerCase()];
}

function v2SuccessSchema(operation: any): any {
  const success = Object.entries(operation.responses).find(([status]) => status.startsWith("2"))?.[1] as any;
  return success.content["application/json"].schema;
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
  it("maps every phase-one and phase-two operation from the pinned contract exactly once", () => {
    expect(v2OpenApi["x-source-sha"]).toBe("06315a1dbd6f07d7b62ea03cf77dc2e1912436bd");
    const expected = Object.entries(v2OpenApi.paths).flatMap(([path, methods]) =>
      Object.keys(methods as object).map(method => `${method.toUpperCase()} ${path}`));
    const specs = v2Specs();
    const actual = specs.flatMap(spec => spec.pathBuilder
      ? ["approvals", "security-approvals"].map(route => `${spec.method} ${v2WirePath(spec.path).replace(/\/approvals$/, `/${route}`)}`)
      : [`${spec.method} ${v2WirePath(spec.path)}`]);
    actual.push(`GET /vibe-mode/v2/vibe-spaces/{spaceId}/apps/{appId}/sources/{sourceId}`);
    expect([...new Set(actual)].sort()).toEqual(expected.sort());
    expect(specs).toHaveLength(27);
    for (const spec of specs) {
      if (spec.method === "GET") expect(spec.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
      else expect(spec.operationPolicy).toEqual({ risk: expect.stringMatching(/^(low|medium|high)_write$/), retryPolicy: "do_not_retry" });
      expect(spec.userFixableStatuses).toEqual([403, 409]);
    }
  });

  it("selects only fields present in each operation's pinned response schema", () => {
    const specs = v2Specs();
    expect(specs).toHaveLength(27);
    for (const spec of specs) {
      const operation = v2Operation(spec);
      const schema = v2SuccessSchema(operation);
      const schemaName = schema.$ref.split("/").at(-1);
      const raw = v2SchemaValue(v2ResolvedSchema(schema), schemaName);
      if (schemaName === "SourceVersionResponse") raw.status = "READY";
      if (schemaName === "SourceSummaryResponse") raw.status = "READY";
      expect(() => spec.responseExtractor!(raw, {
        space_id: spaceId, app_id: v2AppId, onboarding_id: onboardingId, deployment_id: deploymentId,
        workflow_id: workflowId, source_id: sourceId, source_version_id: sourceVersionId, gate: "publish",
      }), `${operation.operationId}: ${schemaName}`).not.toThrow();
    }
  });

  it("builds only request body fields present in each operation's pinned schema", () => {
    for (const spec of v2Specs().filter(spec => spec.method === "POST")) {
      const operation = v2Operation(spec);
      const input: Record<string, unknown> = {
        space_id: spaceId, app_id: v2AppId, source_id: sourceId, source_version_id: sourceVersionId,
        onboarding_id: onboardingId, gate: "publish",
      };
      if (operation.operationId === "createVibeApp") input.body = { name: "Demo", description: "" };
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
  { resource: "vibe_deployment", operation: "list", kind: "list", input: { space_id: spaceId, app_id: v2AppId, kind: ["NEW_VERSION"], sort_by: "createdAt", order: "desc", page: 0, size: 20 }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments`, query: { kind: ["NEW_VERSION"], sortBy: ["createdAt"], order: ["desc"], page: ["0"], size: ["20"] }, out: emptyPage },
  { resource: "vibe_deployment", operation: "get", kind: "get", input: { space_id: spaceId, app_id: v2AppId, deployment_id: deploymentId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments/${deploymentId}`, out: { id: deploymentId, appId: v2AppId, status: "SUCCESS" } },
  { resource: "vibe_deployment", operation: "status", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, deployment_id: deploymentId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments/${deploymentId}/status`, out: runStatus },
  { resource: "vibe_deployment", operation: "logs", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, deployment_id: deploymentId, stage_key: "BUILD" }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments/${deploymentId}/stage/BUILD/logs`, out: { status: "SUCCESS", lines: [] } },
  { resource: "vibe_deployment", operation: "download_logs", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, deployment_id: deploymentId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/deployments/${deploymentId}/logs/download`, out: { status: "not_available" } },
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

  it("resolves the configured scope's only space with both filters and returns its id", async () => {
    fetchSpy
      .mockResolvedValueOnce(response({ content: [{ id: spaceId, status: "ACTIVE" }] }))
      .mockResolvedValueOnce(response(emptyPage));
    const cfg = config({ HARNESS_MAX_RETRIES: 0 });
    const result = await new Registry(cfg).dispatch(new HarnessClient(cfg), "vibe_app", "list", { org_id: "explicit-org", project_id: "explicit-project" }) as Record<string, unknown>;
    expect(result.space_id).toBe(spaceId);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const lookup = new URL(String(fetchSpy.mock.calls[0]![0]));
    expect([...lookup.searchParams.keys()].sort()).toEqual(["organizationId", "projectId"]);
    expect(lookup.searchParams.get("organizationId")).toBe("explicit-org");
    expect(lookup.searchParams.get("projectId")).toBe("explicit-project");
    expect(String(fetchSpy.mock.calls[1]![0])).toContain(`/vibe-spaces/${spaceId}/apps`);
  });

  it.each([{ org_id: "org" }, { project_id: "project" }])("rejects a partial org/project lookup without HTTP: %j", async input => {
    fetchSpy.mockResolvedValue(response(emptyPage));
    const cfg = config({ HARNESS_ORG: undefined, HARNESS_PROJECT: undefined, HARNESS_MAX_RETRIES: 0 });
    await expect(new Registry(cfg).dispatch(new HarnessClient(cfg), "vibe_app", "list", input)).rejects.toThrow("pass space_id or configure HARNESS_ORG and HARNESS_PROJECT");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects an empty scoped space page with the actionable resolution hint", async () => {
    fetchSpy.mockResolvedValue(response({ content: [] }));
    const cfg = config({ HARNESS_MAX_RETRIES: 0 });
    await expect(new Registry(cfg).dispatch(new HarnessClient(cfg), "vibe_app", "list", {})).rejects.toThrow("No Vibe space matches");
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("does not choose arbitrarily when a scoped lookup returns several spaces", async () => {
    fetchSpy.mockResolvedValue(response({ content: [{ id: spaceId }, { id: "t".repeat(22) }] }));
    const cfg = config({ HARNESS_MAX_RETRIES: 0 });
    await expect(new Registry(cfg).dispatch(new HarnessClient(cfg), "vibe_app", "list", {})).rejects.toThrow("pass space_id explicitly");
    expect(fetchSpy).toHaveBeenCalledOnce();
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

type V2WriteCase = {
  resource: string;
  operation: string;
  kind: "create" | "execute";
  input: Record<string, unknown>;
  path: string;
  body?: unknown;
  out: unknown;
};

const gateInput = { space_id: spaceId, app_id: v2AppId, onboarding_id: onboardingId };
const v2WriteCases: V2WriteCase[] = [
  { resource: "vibe_app", operation: "create", kind: "create", input: { space_id: spaceId, body: { name: "Demo app", description: "Example" } }, path: `/vibe-spaces/${spaceId}/apps`, body: { name: "Demo app", description: "Example", includeUpload: true, source: "zip" }, out: v2CreatedApp },
  { resource: "vibe_app", operation: "prepare_upload", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, source_id: sourceId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/sources/${sourceId}/versions`, out: v2SourceVersion },
  { resource: "vibe_app", operation: "complete_upload", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, source_id: sourceId, source_version_id: sourceVersionId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/sources/${sourceId}/versions/${sourceVersionId}/upload-complete`, out: { ...v2SourceVersion, status: "READY", upload: null } },
  { resource: "vibe_app", operation: "detect_framework", kind: "execute", input: { space_id: spaceId, app_id: v2AppId, source_id: sourceId }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/sources/${sourceId}/summary`, out: { status: "PENDING", ref: null, commitSha: null, branches: null, content: null, framework: null, db: null, error: null } },
  { resource: "vibe_onboarding", operation: "create", kind: "create", input: { space_id: spaceId, app_id: v2AppId, source_version_id: sourceVersionId, body: { framework: "nextjs", configs: { default: { runtimeConfigs: { FEATURE: "off" } } } } }, path: `/vibe-spaces/${spaceId}/apps/${v2AppId}/onboardings`, body: { sourceVersionId, framework: "nextjs", configs: { default: { runtimeConfigs: { FEATURE: "off" } } } }, out: v2PendingOnboarding },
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
    const result = testCase.kind === "create"
      ? await registry.dispatch(client, testCase.resource, "create", testCase.input)
      : await registry.dispatchExecute(client, testCase.resource, testCase.operation, testCase.input);
    expect(result).toBeDefined();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [rawUrl, init] = fetchSpy.mock.calls[0]!;
    const url = new URL(String(rawUrl));
    expect(url.origin + url.pathname).toBe(`https://app.harness.io/vibe-mode/v2${testCase.path}`);
    expect([...url.searchParams.keys()]).toEqual([]);
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(testCase.body === undefined ? undefined : JSON.stringify(testCase.body));
    expect(init?.headers).toMatchObject({ "Harness-Account": "account", "x-api-key": "pat.account.id.secret" });
    if (testCase.resource === "vibe_app" && testCase.operation === "create") {
      expect(result).toMatchObject({ app_id: v2AppId, source_id: sourceId, version_id: sourceVersionId, upload: v2Upload });
      expect(Object.keys((result as Record<string, unknown>).upload as object).sort()).toEqual(["contentType", "expiresAt", "method", "url"]);
    }
    if (testCase.resource === "vibe_onboarding" && testCase.operation === "create") {
      expect(result).toMatchObject({ status: "PENDING_UPLOAD", next: "not started, call create again with the same source_version_id" });
    }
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
      const call = testCase.kind === "create"
        ? registry.dispatch(client, testCase.resource, "create", testCase.input)
        : registry.dispatchExecute(client, testCase.resource, testCase.operation, testCase.input);
      if (outcome === "success") await expect(call).resolves.toBeDefined();
      else await expect(call).rejects.toThrow(outcome === "timeout" ? "Request timed out" : "Write did not complete");
      const writes = fetchSpy.mock.calls.filter(([, init]) => init?.method === "POST");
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
