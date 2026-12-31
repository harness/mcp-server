import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import * as z from "zod/v4";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Config } from "../../src/config.js";
import type { ToolResult } from "../../src/utils/response-formatter.js";
import { HarnessClient } from "../../src/client/harness-client.js";
import { Registry } from "../../src/registry/index.js";
import { registerCreateTool } from "../../src/tools/harness-create.js";
import { registerExecuteTool } from "../../src/tools/harness-execute.js";
import { registerListTool } from "../../src/tools/harness-list.js";
import { registerGetTool } from "../../src/tools/harness-get.js";
import { registerUpdateTool } from "../../src/tools/harness-update.js";
import { issuePreviewToken } from "../../src/code-engine/preview-token.js";import { registerDeleteTool } from "../../src/tools/harness-delete.js";
import { registerDescribeTool } from "../../src/tools/harness-describe.js";
import { ACCEPTED_CONFIRMATION, toolHandlerContext } from "../helpers/request-context.js";
import type { ConfirmationAnswer } from "../helpers/request-context.js";
import { setLogLevel } from "../../src/utils/logger.js";
import { AuditManager } from "../../src/audit/manager.js";

const appId = "08aff27b-6108-4589-bc39-eb32f94c8d5e";
function setup(overrides: Partial<Config> = {}, supportsElicitation = false, auditManager?: AuditManager) {
  const config = {
    HARNESS_MCP_MODE: "single-user", HARNESS_API_KEY: "pat.account.id.secret", HARNESS_ACCOUNT_ID: "account",
    HARNESS_BASE_URL: "https://app.harness.io", HARNESS_ORG: "ambient-org", HARNESS_PROJECT: "ambient-project",
    HARNESS_API_TIMEOUT_MS: 5000, HARNESS_MAX_RETRIES: 0, HARNESS_RATE_LIMIT_RPS: 1000,
    HARNESS_TOOLSETS: "vibe", HARNESS_READ_ONLY: false, HARNESS_AUTO_APPROVE_RISK: "all", LOG_LEVEL: "error", ...overrides,
  } as Config;
  type Handler = (args: Record<string, unknown>, extra: { signal: AbortSignal; sendNotification: () => Promise<void>; _meta: object }) => Promise<ToolResult>;
  const registrations = new Map<string, { schema: { inputSchema: z.ZodRawShape }; handler: Handler }>();
  const stub = { server: { getClientCapabilities: () => supportsElicitation ? { elicitation: { form: {} } } : {} }, registerTool: (name: string, schema: { inputSchema: z.ZodRawShape }, handler: Handler) => { registrations.set(name, { schema, handler }); } };
  const server = stub as unknown as McpServer;
  const registry = new Registry(config, auditManager ? { auditManager } : undefined);
  const client = new HarnessClient(config);
  registerCreateTool(server, registry, client, config);
  registerExecuteTool(server, registry, client, config);
  registerListTool(server, registry, client);
  registerGetTool(server, registry, client);
  registerUpdateTool(server, registry, client, config);
  registerDeleteTool(server, registry, client, config);
  registerDescribeTool(server, registry);
  return {
    async call(name: string, args: Record<string, unknown>, signal = new AbortController().signal, confirmation?: ConfirmationAnswer) {
      const tool = registrations.get(name)!;
      const inputSchema = tool.schema.inputSchema as z.ZodRawShape | z.ZodType;
      const parsed = ("~standard" in inputSchema ? inputSchema as z.ZodType : z.object(inputSchema)).parse(args);
      return tool.handler(parsed, toolHandlerContext(signal, confirmation));
    },
  };
}
function json(value: unknown) { return new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } }); }
function data(result: ToolResult): Record<string, unknown> {
  const content = result.content[0]!;
  if (content.type !== "text") throw new Error("Expected text content");
  return JSON.parse(content.text);
}
afterEach(() => { vi.restoreAllMocks(); });

const spaceId = "s".repeat(22);
const v2AppId = "a".repeat(22);
const onboardingId = "o".repeat(22);
const deploymentId = "d".repeat(22);
const workflowId = "w".repeat(22);
const emptyPage = { content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 };
const publishWaitingStage = {
  key: "PUBLISH_GATE", label: "Publish", status: "WAITING", failure: null,
  steps: [{ key: "PUBLISH_GATE", label: "Publish", status: "WAITING", startedAt: "2026-12-22T00:00:00Z", finishedAt: null }],
  updatedAt: "2026-12-22T00:00:00Z", createdAt: "2026-12-22T00:00:00Z", startedAt: "2026-12-22T00:00:00Z", finishedAt: null, details: null, message: null,
};
const securityWaitingStage = {
  ...publishWaitingStage,
  key: "SECURITY", label: "Security",
  steps: [{ key: "SECURITY", label: "Security", status: "WAITING", startedAt: "2026-12-22T00:00:00Z", finishedAt: null }],
  details: { status: "AWAITING_APPROVAL", awaitingApproval: true, policy: {}, scans: {}, secretsFindings: 0, violations: [], securityUrl: null },
  message: { type: "waiting", content: "Review required" },
};
function onboardingWaiting(stage: Record<string, unknown>) {
  return {
    id: onboardingId, appId: v2AppId, sourceId: "i".repeat(22), sourceVersionId: "j".repeat(22), repository: null,
    status: "UPLOADED", workloads: [], previewReady: true, stages: [stage], execution: null, failure: null,
    createdBy: "creator", createdAt: "2026-12-22T00:00:00Z", updatedBy: "creator", updatedAt: "2026-12-22T00:00:00Z",
  };
}
const deploymentWaiting = {
  id: deploymentId, appId: v2AppId, workloadVersionId: "v".repeat(22), versionTag: "v2.0.0", versionNumber: 2,
  kind: "NEW_VERSION", status: "WAITING", awaitingDecision: true, createdBy: "creator", createdAt: "2026-12-22T00:00:00Z", failure: null,
};

type V2ToolCase = { tool: string; args: Record<string, unknown>; out: unknown };
const v2ToolCases: V2ToolCase[] = [
  { tool: "harness_list", args: { resource_type: "vibe_space", org_id: "org", project_id: "project", page: 0 }, out: emptyPage },
  { tool: "harness_get", args: { resource_type: "vibe_space", resource_id: spaceId }, out: { id: spaceId, status: "ACTIVE" } },
  { tool: "harness_list", args: { resource_type: "vibe_app", params: { space_id: spaceId }, filters: { include_all_owners: false }, page: 0 }, out: emptyPage },
  { tool: "harness_get", args: { resource_type: "vibe_app", resource_id: v2AppId, params: { space_id: spaceId } }, out: { id: v2AppId, status: "ACTIVE" } },
  { tool: "harness_execute", args: { resource_type: "vibe_app", action: "summary", params: { space_id: spaceId, include_all_owners: false } }, out: { status: {} } },
  { tool: "harness_execute", args: { resource_type: "vibe_app", action: "versions", resource_id: v2AppId, params: { space_id: spaceId, page: 0 } }, out: emptyPage },
  { tool: "harness_execute", args: { resource_type: "vibe_app", action: "environments", resource_id: v2AppId, params: { space_id: spaceId, page: 0 } }, out: emptyPage },
  { tool: "harness_execute", args: { resource_type: "vibe_app", action: "framework_status", resource_id: v2AppId, params: { space_id: spaceId, source_id: "i".repeat(22) } }, out: { status: "PENDING", framework: null, error: null } },
  { tool: "harness_execute", args: { resource_type: "vibe_app", action: "workflow_status", params: { space_id: spaceId, workflow_id: workflowId } }, out: { id: workflowId, status: "RUNNING", stages: [] } },
  { tool: "harness_list", args: { resource_type: "vibe_onboarding", params: { space_id: spaceId, app_id: v2AppId }, page: 0 }, out: emptyPage },
  { tool: "harness_get", args: { resource_type: "vibe_onboarding", resource_id: onboardingId, params: { space_id: spaceId, app_id: v2AppId } }, out: { id: onboardingId, stages: [] } },
  { tool: "harness_execute", args: { resource_type: "vibe_onboarding", action: "status", resource_id: onboardingId, params: { space_id: spaceId, app_id: v2AppId } }, out: { status: "PENDING", previewReady: false, stages: [] } },
  { tool: "harness_execute", args: { resource_type: "vibe_onboarding", action: "logs", resource_id: onboardingId, params: { space_id: spaceId, app_id: v2AppId, stage_key: "BUILD" } }, out: { status: "SUCCESS", lines: [] } },
  { tool: "harness_execute", args: { resource_type: "vibe_onboarding", action: "download_logs", resource_id: onboardingId, params: { space_id: spaceId, app_id: v2AppId } }, out: { status: "not_available" } },
  { tool: "harness_list", args: { resource_type: "vibe_deployment", params: { space_id: spaceId, app_id: v2AppId }, page: 0 }, out: emptyPage },
  { tool: "harness_get", args: { resource_type: "vibe_deployment", resource_id: deploymentId, params: { space_id: spaceId, app_id: v2AppId } }, out: { id: deploymentId } },
  { tool: "harness_execute", args: { resource_type: "vibe_deployment", action: "status", resource_id: deploymentId, params: { space_id: spaceId, app_id: v2AppId } }, out: { status: "PENDING", previewReady: false, stages: [] } },
  { tool: "harness_execute", args: { resource_type: "vibe_deployment", action: "logs", resource_id: deploymentId, params: { space_id: spaceId, app_id: v2AppId, stage_key: "BUILD" } }, out: { status: "SUCCESS", lines: [] } },
  { tool: "harness_execute", args: { resource_type: "vibe_deployment", action: "download_logs", resource_id: deploymentId, params: { space_id: spaceId, app_id: v2AppId } }, out: { status: "not_available" } },
];

describe("Vibe Mode v2 generic MCP tools", () => {
  it("allows every read in read-only mode through the public handlers", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const tools = setup({ HARNESS_READ_ONLY: true, HARNESS_AUTO_APPROVE_RISK: "none" });
    expect(v2ToolCases).toHaveLength(19);
    for (const testCase of v2ToolCases) {
      fetchSpy.mockReset().mockResolvedValue(json(testCase.out));
      const result = await tools.call(testCase.tool, testCase.args);
      expect(result.isError, JSON.stringify(testCase.args)).toBeUndefined();
      expect(fetchSpy, JSON.stringify(testCase.args)).toHaveBeenCalledTimes(1);
    }
  });

  it.each([
    { stage: publishWaitingStage, gate: "publish", tool: "harness_get" },
    { stage: securityWaitingStage, gate: "security", tool: "harness_get" },
    { stage: publishWaitingStage, gate: "publish", tool: "harness_list" },
  ])("derives the onboarding $gate gate from stages through $tool with one request", async ({ stage, gate, tool }) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(json(tool === "harness_list"
      ? { ...emptyPage, content: [onboardingWaiting(stage)], totalElements: 1, totalPages: 1 }
      : onboardingWaiting(stage)));
    const result = await setup().call(tool, tool === "harness_list"
      ? { resource_type: "vibe_onboarding", compact: false, params: { space_id: spaceId, app_id: v2AppId } }
      : { resource_type: "vibe_onboarding", resource_id: onboardingId, params: { space_id: spaceId, app_id: v2AppId } });
    expect(result.isError).toBeUndefined();
    const run = tool === "harness_list" ? (data(result).items as Record<string, unknown>[])[0]! : data(result);
    expect(run.status).toBe("UPLOADED");
    expect(run.waiting_gate).toBe(gate);
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("omits synthetic stages and gates from deployment base reads while status still reports the gate", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const tools = setup();
    for (const tool of ["harness_get", "harness_list"]) {
      fetchSpy.mockReset().mockResolvedValue(json(tool === "harness_list"
        ? { ...emptyPage, content: [deploymentWaiting], totalElements: 1, totalPages: 1 }
        : deploymentWaiting));
      const result = await tools.call(tool, tool === "harness_list"
        ? { resource_type: "vibe_deployment", compact: false, params: { space_id: spaceId, app_id: v2AppId } }
        : { resource_type: "vibe_deployment", resource_id: deploymentId, params: { space_id: spaceId, app_id: v2AppId } });
      const run = tool === "harness_list" ? (data(result).items as Record<string, unknown>[])[0]! : data(result);
      expect(run.status).toBe("WAITING");
      expect(run).not.toHaveProperty("stages");
      expect(run).not.toHaveProperty("waiting_gate");
      expect(fetchSpy).toHaveBeenCalledOnce();
    }

    fetchSpy.mockReset().mockResolvedValue(json({
      status: "WAITING", previewReady: true, workloadVersionId: "v".repeat(22), versionTag: "v2.0.0", versionNumber: 2,
      stages: [publishWaitingStage], execution: null, createdAt: "2026-12-22T00:00:00Z", repository: null,
    }));
    const status = await tools.call("harness_execute", { resource_type: "vibe_deployment", action: "status", resource_id: deploymentId, params: { space_id: spaceId, app_id: v2AppId } });
    expect(data(status).waiting_gate).toBe("publish");
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it.each([
    { status: 400, code: "invalid_request" },
    { status: 403, code: "forbidden" },
    { status: 404, code: "not_found" },
    { status: 409, code: "conflict" },
  ])("returns $status as a tool error with code, hint, and request id", async ({ status, code }) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ status, code, message: "Vibe rejected the request", requestId: "request-1" }), { status }));
    const result = await setup({ HARNESS_MAX_RETRIES: 0 }).call("harness_get", { resource_type: "vibe_app", resource_id: v2AppId, params: { space_id: spaceId } });
    expect(result.isError).toBe(true);
    const message = data(result).error;
    expect(message).toContain("Vibe rejected the request");
    expect(message).toContain(`code: ${code}`);
    expect(message).toContain("hint:");
    expect(message).toContain("requestId: request-1");
  });

  it.each([400, 403, 404, 409])("returns preflight HTTP %s as a tool error with the same details", async status => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ status, code: "not_found", message: "No matching space", requestId: "request-preflight" }), { status }));
    const result = await setup({ HARNESS_MAX_RETRIES: 0 }).call("harness_list", { resource_type: "vibe_app" });
    expect(result.isError).toBe(true);
    expect(data(result).error).toContain("code: not_found");
    expect(data(result).error).toContain("hint:");
    expect(data(result).error).toContain("requestId: request-preflight");
  });

  it.each(["approve", "reject"] as const)("preserves the space error and audits the failed %s when path inputs are unresolved", async action => {
    const events: Array<{ outcome?: string; action?: string; resource_type?: string; http_path?: string }> = [];
    const auditManager = new AuditManager();
    auditManager.addSink({ name: "test", emit: event => { events.push(event); } });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => json(emptyPage));
    const result = await setup({}, false, auditManager).call("harness_execute", {
      resource_type: "vibe_onboarding", action, resource_id: onboardingId,
      params: { app_id: v2AppId, onboarding_id: onboardingId, org_id: "missing-org", project_id: "missing-project", gate: "publish" },
    });
    expect(result.isError).toBe(true);
    const message = data(result).error;
    expect(message).toContain("No Vibe space exists in this account");
    expect(message).not.toContain("space_id must be a 22-character base64url id");
    const gateEvents = events.filter(event => event.resource_type === "vibe_onboarding");
    expect(gateEvents).toHaveLength(1);
    expect(gateEvents[0]).toMatchObject({ outcome: "error", action, resource_type: "vibe_onboarding" });
    expect(gateEvents[0]?.http_path).toContain("/onboardings/{onboarding_id}");
  });

  it("keeps a 5xx as a protocol error after the configured read retries", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ status: 503, code: "upstream_unavailable", message: "Later", requestId: "request-5xx" }), { status: 503 }));
    const call = setup({ HARNESS_MAX_RETRIES: 0 }).call("harness_get", { resource_type: "vibe_app", resource_id: v2AppId, params: { space_id: spaceId } });
    await expect(call).rejects.toThrow("code: upstream_unavailable");
    await expect(call).rejects.toThrow("requestId: request-5xx");
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("keeps a compact app list item below 1 KiB despite bulky recent deployments", async () => {
    const app = {
      id: v2AppId,
      identifier: "demo-app",
      name: "Demo app",
      status: "ACTIVE",
      previewUrl: null,
      productionUrl: null,
      createdBy: "creator",
      updatedAt: "now",
      latestProgress: { id: deploymentId, status: "RUNNING", stages: [{ key: "BUILD", output: "x".repeat(17_000) }] },
      recentDeployments: [{ id: deploymentId, output: "x".repeat(17_000) }],
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ ...emptyPage, content: [app], totalElements: 1, totalPages: 1 }));
    const result = await setup().call("harness_list", { resource_type: "vibe_app", params: { space_id: spaceId } });
    expect(result.isError, JSON.stringify(data(result))).toBeUndefined();
    const payload = data(result);
    expect(payload.space_id).toBe(spaceId);
    const item = (payload.items as Record<string, unknown>[])[0]!;
    expect(Buffer.byteLength(JSON.stringify(item))).toBeLessThan(1024);
    expect(item).not.toHaveProperty("recentDeployments");
    expect(item).not.toHaveProperty("latestProgress");
    expect(item.id).toBe(v2AppId);
    expect(item.name).toContain("Demo app");
  });

  it("keeps project ownership in compact space lists", async () => {
    const space = {
      id: spaceId,
      scope: "PROJECT",
      account: { identifier: "account" },
      organization: { identifier: "org" },
      project: { identifier: "project", name: "Project" },
      status: "ACTIVE",
      harnessObjects: [{ payload: "x".repeat(5000) }],
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ ...emptyPage, content: [space], totalElements: 1, totalPages: 1 }));
    const result = await setup().call("harness_list", { resource_type: "vibe_space" });
    const item = (data(result).items as Record<string, unknown>[])[0]!;
    expect(item).toMatchObject({ id: spaceId, scope: "PROJECT", project: { identifier: "project", name: "Project" } });
    expect(item).not.toHaveProperty("harnessObjects");
  });

  it("omits placeholder latest-version metadata from app get", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ id: v2AppId, name: "Demo app", status: "ACTIVE", versions: { latestVersion: "v1" } }));
    const result = await setup().call("harness_get", { resource_type: "vibe_app", resource_id: v2AppId, params: { space_id: spaceId } });
    expect(data(result)).not.toHaveProperty("versions");
    const described = data(await setup().call("harness_describe", { resource_type: "vibe_app" }));
    const get = (described.operations as Array<{ operation: string; description?: string }>).find(operation => operation.operation === "get");
    expect(get?.description).toContain("Use the versions action");
  });

  it.each(["vibe_onboarding", "vibe_deployment"])("exposes archive limits for %s through public tools", async resource_type => {
    const isOnboarding = resource_type === "vibe_onboarding";
    const runId = isOnboarding ? onboardingId : deploymentId;
    vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ status: "SUCCESS", lines: Array.from({ length: 205 }, (_, index) => `line-${index}`) }));
    const tools = setup();
    const result = await tools.call("harness_execute", {
      resource_type, action: "logs", resource_id: runId,
      params: { space_id: spaceId, app_id: v2AppId, stage_key: "BUILD" },
    });
    expect(data(result).note).toContain("production-publish logs are not included");
    const described = data(await tools.call("harness_describe", { resource_type }));
    const download = (described.executeActions as Array<{ action: string; description?: string }>).find(action => action.action === "download_logs");
    expect(download?.description).toContain("production-publish logs are not included");
  });

  it.each(["vibe_onboarding", "vibe_deployment"])("maps PUBLISH stage downloads through public harness_execute for %s", async resource_type => {
    const runId = resource_type === "vibe_onboarding" ? onboardingId : deploymentId;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ status: "SUCCESS", expires: "2026-12-31T00:00:00Z", link: "https://storage.example.invalid/archive.zip" }));
    const result = await setup().call("harness_execute", {
      resource_type, action: "download_logs", resource_id: runId,
      params: { space_id: spaceId, app_id: v2AppId, stage_key: "PUBLISH" },
    });
    expect(result.isError).toBeUndefined();
    expect(data(result).status).toBe("SUCCESS");
    expect(data(result).link).toBe("https://storage.example.invalid/archive.zip");
    expect(fetchSpy).toHaveBeenCalledOnce();
    const collection = resource_type === "vibe_onboarding" ? "onboardings" : "deployments";
    expect(String(fetchSpy.mock.calls[0]![0])).toContain(`/apps/${v2AppId}/${collection}/${runId}/stage/PUBLISH/logs/download`);
  });

  it("describes every v2 resource and its read actions", async () => {
    const tools = setup();
    const expectations = [
      { type: "vibe_space", operations: ["list", "get"], actions: [] },
      { type: "vibe_app", operations: ["list", "get", "create", "update", "delete"], actions: ["summary", "versions", "environments", "workflow_status", "prepare_upload", "resume_upload", "complete_upload", "detect_framework", "framework_status", "deploy", "rollback", "pause", "resume", "scale", "set_subdomain"] },
      { type: "vibe_onboarding", operations: ["list", "get", "create"], actions: ["status", "logs", "download_logs", "approve", "reject"] },
      { type: "vibe_app_config", operations: ["get", "update"], actions: [] },
      { type: "vibe_deployment", operations: ["list", "get", "create"], actions: ["status", "logs", "download_logs", "redeploy", "approve", "reject"] },
    ];
    for (const expected of expectations) {
      const described = data(await tools.call("harness_describe", { resource_type: expected.type }));
      expect((described.operations as Array<{ operation: string }>).map(operation => operation.operation).sort()).toEqual(expected.operations.sort());
      expect(((described.executeActions ?? []) as Array<{ action: string }>).map(action => action.action).sort()).toEqual(expected.actions.sort());
      if (expected.type === "vibe_deployment") {
        for (const operation of described.operations as Array<{ description?: string }>) expect(operation.description).toContain("status");
      }
      if (expected.type === "vibe_onboarding" || expected.type === "vibe_deployment") {
        const status = (described.executeActions as Array<{ action: string; description?: string }>).find(action => action.action === "status")!;
        expect(status.description).toContain("vibe_app get");
      }
    }
  });

  it("discloses immediate runtime operations and archived-app version reads", async () => {
    const described = data(await setup().call("harness_describe", { resource_type: "vibe_app" }));
    const operations = described.operations as Array<{ operation: string; description?: string }>;
    expect(operations.find(operation => operation.operation === "delete")?.description).toContain("Archive an app");
    const actions = described.executeActions as Array<{ action: string; description?: string; paramsSchema?: { fields: Array<{ name: string; enum?: string[] }> } }>;
    expect(actions.find(action => action.action === "versions")?.description).toContain("Archived apps are omitted");
    for (const name of ["pause", "resume", "scale"]) expect(actions.find(action => action.action === name)?.description).toContain("Immediately");
    const size = actions.find(action => action.action === "scale")?.paramsSchema?.fields.find(field => field.name === "size");
    expect(size?.enum).toEqual(["SMALL", "MEDIUM", "LARGE", "XLARGE"]);
  });

  it("labels onboarding identifiers consistently across discovery", async () => {
    const described = data(await setup().call("harness_describe", { resource_type: "vibe_onboarding" }));
    expect(JSON.stringify(described)).not.toContain("22-character deployment id");
    expect(JSON.stringify(described)).toContain("22-character onboarding id");
  });

  it("does not advertise PENDING_ONBOARDING as a supported app list filter", async () => {
    const described = data(await setup().call("harness_describe", { resource_type: "vibe_app" }));
    const status = (described.listFilterFields as Array<{ name: string; enum?: string[] }>).find(field => field.name === "status");
    expect(status?.enum).toContain("ACTIVE");
    expect(status?.enum).not.toContain("PENDING_ONBOARDING");
    const list = (described.operations as Array<{ operation: string; description?: string }>).find(operation => operation.operation === "list");
    expect(list?.description).toContain("retain the app_id returned by create");
  });

  it("documents concise workspace link persistence and cross-session recovery", async () => {
    const tools = setup();
    const app = data(await tools.call("harness_describe", { resource_type: "vibe_app" }));
    const create = (app.operations as Array<{ operation: string; description?: string }>).find(operation => operation.operation === "create");
    const prepare = (app.executeActions as Array<{ action: string; description?: string }>).find(action => action.action === "prepare_upload");
    const resume = (app.executeActions as Array<{ action: string; description?: string }>).find(action => action.action === "resume_upload");
    const deployment = data(await tools.call("harness_describe", { resource_type: "vibe_deployment" }));
    const redeploy = (deployment.executeActions as Array<{ action: string; description?: string }>).find(action => action.action === "redeploy");

    for (const operation of [create, prepare, resume, redeploy]) expect(operation?.description?.length).toBeLessThanOrEqual(500);

    expect(create?.description).toContain("Before creating, read any `.harness/vibeapp.yaml`");
    expect(create?.description).toContain("if a link already exists, ask before replacing it");
    expect(create?.description).toContain("send no create on decline");
    expect(create?.description).toContain("After success");
    for (const field of ["space_id", "app_id", "source_id"]) expect(create?.description).toContain(field);
    expect(create?.description).toContain("Do not change `.gitignore`");

    for (const action of [prepare, resume]) {
      expect(action?.description).toContain("Read `.harness/vibeapp.yaml` first");
      expect(action?.description).toContain("reject explicit mismatches with no upload write");
      expect(action?.description).toContain("source_id");
      expect(action?.description).toContain("vibe_app.get");
      expect(action?.description).toContain("persist");
      expect(action?.description).toContain("Missing files or insufficient app/space targets require clarification");
    }
    expect(prepare?.description).toContain("recover `source.id`");
    expect(prepare?.description).toContain("never use a source-version ID");

    expect(redeploy?.description).toContain("Read `.harness/vibeapp.yaml` before confirmation");
    expect(redeploy?.description).toContain("reject explicit mismatches with no deployment write");
    expect(redeploy?.description).toContain("`source_id` is not an input");
    expect(redeploy?.description).toContain("Missing or insufficient targets require clarification");
    expect(redeploy?.description).toContain("never guess from listings");
    expect(JSON.stringify({ create, prepare, resume, redeploy })).not.toMatch(/\bV1\b|\bV2\b|app-only/);
  });

  it("keeps README workspace recovery guidance consistent", () => {
    const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
    expect(readme).toContain("reads any existing workspace binding before creating an app");
    expect(readme).toContain("asks before replacing it and sends no create on decline");
    expect(readme).toContain("before `prepare_upload`, `resume_upload`, or redeploy");
    expect(readme).toContain("If only `source_id` is missing");
    expect(readme).toContain("recovers `source.id`, and persists it back to the link");
    expect(readme).toContain("A missing link file or insufficient app/space information requires clarification");
    expect(readme).toContain("rejects explicit mismatches before confirmation with no deployment write");
  });

  it.each(["vibe_project", "vibe_app_lifecycle"])("does not describe removed legacy resource %s", async resource_type => {
    const result = data(await setup().call("harness_describe", { resource_type }));
    expect(result.error).toContain(`Unknown resource_type "${resource_type}"`);
    expect(JSON.stringify(result.resource_types)).not.toContain(`"type":"${resource_type}"`);
  });
});

const sourceId = "i".repeat(22);
const sourceVersionId = "j".repeat(22);
const phase2Upload = {
  method: "PUT", url: "https://storage.example/upload.zip?X-Goog-Signature=signed-placeholder&X-Goog-Expires=900",
  contentType: "application/zip", expiresAt: "2026-12-23T01:00:00Z",
};
const phase2Version = {
  id: sourceVersionId, sourceId, versionNumber: 1, status: "RECEIVING", failureCode: null, failureMessage: null,
  upload: phase2Upload, createdBy: "creator", createdAt: "2026-12-23T00:00:00Z", updatedBy: "creator", updatedAt: "2026-12-23T00:00:00Z",
};
const phase2Onboarding = {
  id: onboardingId, appId: v2AppId, sourceId, sourceVersionId, repository: null, status: "PENDING_UPLOAD",
  workloads: [], previewReady: false, stages: [], execution: null, failure: null,
  createdBy: "creator", createdAt: "2026-12-23T00:00:00Z", updatedBy: "creator", updatedAt: "2026-12-23T00:00:00Z",
};

type Phase2Call = { name: string; tool: string; args: Record<string, unknown>; out: unknown };
const phase2Calls: Phase2Call[] = [
  { name: "app create", tool: "harness_create", args: { resource_type: "vibe_app", params: { space_id: spaceId }, body: { name: "Demo app", description: "Example" } }, out: {
    id: v2AppId, spaceId, identifier: "demo-app", name: "Demo app", description: "Example", status: "PENDING_ONBOARDING",
    expiresAt: null, previewUrl: null, productionUrl: null, repositoryUrl: null,
    source: { id: sourceId, appId: v2AppId, sourceType: "ZIP_UPLOAD", origin: "zip", status: "RECEIVING", branchName: "main", versions: [phase2Version], scm: null, harnessCode: null, publicGit: null, createdBy: "creator", createdAt: "2026-12-23T00:00:00Z", updatedBy: "creator", updatedAt: "2026-12-23T00:00:00Z" },
    createdBy: "creator", createdAt: "2026-12-23T00:00:00Z", updatedBy: "creator", updatedAt: "2026-12-23T00:00:00Z",
  } },
  { name: "prepare_upload", tool: "harness_execute", args: { resource_type: "vibe_app", action: "prepare_upload", resource_id: v2AppId, params: { space_id: spaceId, source_id: sourceId } }, out: phase2Version },
  { name: "resume_upload", tool: "harness_execute", args: { resource_type: "vibe_app", action: "resume_upload", resource_id: v2AppId, params: { space_id: spaceId, source_id: sourceId } }, out: phase2Upload },
  { name: "complete_upload", tool: "harness_execute", args: { resource_type: "vibe_app", action: "complete_upload", resource_id: v2AppId, params: { space_id: spaceId, source_id: sourceId, source_version_id: sourceVersionId } }, out: { ...phase2Version, status: "READY", upload: null } },
  { name: "detect_framework", tool: "harness_execute", args: { resource_type: "vibe_app", action: "detect_framework", resource_id: v2AppId, params: { space_id: spaceId, source_id: sourceId } }, out: { status: "PENDING", ref: null, commitSha: null, branches: null, content: null, framework: null, db: null, error: null } },
  { name: "onboarding create", tool: "harness_create", args: { resource_type: "vibe_onboarding", params: { space_id: spaceId, app_id: v2AppId, source_version_id: sourceVersionId }, body: {} }, out: phase2Onboarding },
  { name: "approve", tool: "harness_execute", args: { resource_type: "vibe_onboarding", action: "approve", resource_id: onboardingId, params: { space_id: spaceId, app_id: v2AppId, gate: "publish" } }, out: { ...phase2Onboarding, status: "UPLOADED" } },
  { name: "reject", tool: "harness_execute", args: { resource_type: "vibe_onboarding", action: "reject", resource_id: onboardingId, params: { space_id: spaceId, app_id: v2AppId, gate: "publish" } }, out: { ...phase2Onboarding, status: "FAILED" } },
];

const unpromptedCalls = ["complete_upload", "detect_framework"];
const promptedCalls = phase2Calls.filter(testCase => !unpromptedCalls.includes(testCase.name));

function mockPhase2Api(fetchSpy: ReturnType<typeof vi.spyOn>, testCase: Phase2Call) {
  fetchSpy.mockImplementation(async (rawUrl, init) => {
    const url = String(rawUrl);
    if (init?.method === "GET") {
      if (url.endsWith(`/sources/${sourceId}`)) return json({
        id: sourceId, appId: v2AppId, sourceType: "ZIP_UPLOAD", origin: "zip", status: "RECEIVING", branchName: "main",
        versions: [phase2Version], scm: null, harnessCode: null, publicGit: null,
        createdBy: "creator", createdAt: "2026-12-23T00:00:00Z", updatedBy: "creator", updatedAt: "2026-12-23T00:00:00Z",
      });
      return json({ id: v2AppId, identifier: "demo-app", name: "Demo app", status: "PENDING_ONBOARDING" });
    }
    return json(testCase.out);
  });
}

function phase2Writes(fetchSpy: ReturnType<typeof vi.spyOn>) {
  return fetchSpy.mock.calls.filter(([, init]) => ["POST", "PUT", "PATCH", "DELETE"].includes(String(init?.method)));
}

function confirmationMessage(result: unknown): string {
  return (result as { inputRequests?: { confirm?: { params?: { message?: string } } } }).inputRequests?.confirm?.params?.message ?? "";
}

describe("Vibe Mode v2 onboarding config discovery", () => {
  it("documents that initial configs are stored only on the first onboarding", async () => {
    const described = data(await setup().call("harness_describe", { resource_type: "vibe_onboarding" }));
    const create = (described.operations as Array<Record<string, unknown>>).find(operation => operation.operation === "create");
    const fields = (create?.bodySchema as { fields?: Array<{ name: string; description?: string }> } | undefined)?.fields;
    const configs = fields?.find(field => field.name === "configs");
    expect(create?.description).toContain("later changes require vibe_app_config.update");
    expect(configs?.description).toContain("stored only on the first onboarding");
    expect(JSON.stringify(described)).toContain("vibe_app_config.update");
  });
});

describe("Vibe Mode v2 phase-two public tool writes", () => {
  it("retries the confirmation app-name lookup with all owners only after a 404", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async rawUrl => {
      const url = new URL(String(rawUrl));
      if (url.searchParams.get("includeOwnedByAll") === "true") return json({ id: v2AppId, name: "Colleague app" });
      return new Response(JSON.stringify({ status: 404, code: "not_found", message: "App not found" }), { status: 404 });
    });
    const result = await setup({ HARNESS_AUTO_APPROVE_RISK: "none" }, true).call("harness_execute", {
      resource_type: "vibe_onboarding", action: "approve", resource_id: onboardingId,
      params: { space_id: spaceId, app_id: v2AppId, onboarding_id: onboardingId, gate: "publish" },
    });
    expect(confirmationMessage(result)).toContain("Colleague app");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(String(fetchSpy.mock.calls[0]?.[0])).not.toContain("includeOwnedByAll=true");
    expect(String(fetchSpy.mock.calls[1]?.[0])).toContain("includeOwnedByAll=true");
  });

  it("prompts for every write that changes the app and names the app and next effect in create and gate prompts", async () => {
    expect(promptedCalls).toHaveLength(6);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const tools = setup({ HARNESS_AUTO_APPROVE_RISK: "none" }, true);
    for (const testCase of promptedCalls) {
      fetchSpy.mockClear();
      mockPhase2Api(fetchSpy, testCase);
      const result = await tools.call(testCase.tool, testCase.args);
      const message = confirmationMessage(result);
      expect(message, testCase.name).not.toBe("");
      expect(phase2Writes(fetchSpy), testCase.name).toHaveLength(0);
      if (["app create", "onboarding create", "approve", "reject"].includes(testCase.name)) expect(message, testCase.name).toContain("Demo app");
      if (testCase.name === "app create") expect(message).toContain("upload the source");
      if (testCase.name === "onboarding create") expect(message).toContain("preview");
      if (testCase.name === "approve") expect(message).toContain("onboarding continues");
      if (testCase.name === "reject") expect(message).toContain("ends without publishing");
    }
  });

  it("sends exactly one write after each elicited acceptance", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const tools = setup({ HARNESS_AUTO_APPROVE_RISK: "none" }, true);
    for (const testCase of phase2Calls) {
      fetchSpy.mockClear();
      mockPhase2Api(fetchSpy, testCase);
      const result = await tools.call(testCase.tool, testCase.args, new AbortController().signal, ACCEPTED_CONFIRMATION);
      expect(result.isError, `${testCase.name}: ${JSON.stringify(data(result))}`).toBeUndefined();
      expect(phase2Writes(fetchSpy), testCase.name).toHaveLength(1);
      if (testCase.name === "app create") {
        expect(data(result)).toMatchObject({ space_id: spaceId, app_id: v2AppId, source_id: sourceId, upload: phase2Upload });
      }
      if (testCase.name === "onboarding create") expect(data(result).next).toBe("not started, call create again with the same source_version_id");
    }
  });

  it("returns the signed upload while keeping its query out of debug logs", async () => {
    const testCase = phase2Calls.find(testCase => testCase.name === "app create")!;
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    setLogLevel("debug");
    try {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      mockPhase2Api(fetchSpy, testCase);
      const result = await setup({ LOG_LEVEL: "debug" }).call(testCase.tool, testCase.args);
      expect(data(result).upload).toEqual(phase2Upload);
      const logged = consoleError.mock.calls.map(call => String(call[0])).join("\n");
      expect(logged).toContain("Response body");
      expect(logged).not.toContain("signed-placeholder");
      expect(logged).not.toContain("X-Goog-Signature");
    } finally {
      setLogLevel("error");
    }
  });

  it("sends no write when a prompted phase-two call is declined", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const tools = setup({ HARNESS_AUTO_APPROVE_RISK: "none" }, true);
    for (const testCase of promptedCalls) {
      fetchSpy.mockClear();
      mockPhase2Api(fetchSpy, testCase);
      const result = await tools.call(testCase.tool, testCase.args, new AbortController().signal, { action: "decline" });
      expect(result.isError, testCase.name).toBe(true);
      expect(data(result).error).toContain("declined");
      expect(phase2Writes(fetchSpy), testCase.name).toHaveLength(0);
    }
  });

  it("sends no write when confirmation is blocked or the server is read-only", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const blockedTools = setup({ HARNESS_AUTO_APPROVE_RISK: "none" });
    for (const testCase of phase2Calls) {
      fetchSpy.mockClear();
      mockPhase2Api(fetchSpy, testCase);
      const blocked = await blockedTools.call(testCase.tool, testCase.args);
      const unprompted = unpromptedCalls.includes(testCase.name);
      expect(blocked.isError ?? false, testCase.name).toBe(!unprompted);
      expect(phase2Writes(fetchSpy), testCase.name).toHaveLength(unprompted ? 1 : 0);
      fetchSpy.mockClear();
      const readOnly = await setup({ HARNESS_READ_ONLY: true, HARNESS_AUTO_APPROVE_RISK: "none" }, true)
        .call(testCase.tool, { ...testCase.args, confirm: true });
      expect(readOnly.isError, testCase.name).toBe(true);
      expect(fetchSpy, testCase.name).not.toHaveBeenCalled();
    }
  });

  it.each([
    { configs: { qa: {} }, error: "configs.qa is unknown; use default, preview, or production" },
    { configs: { default: { swaroop: true } }, error: "configs.default.swaroop is unknown; use appConfigs, runtimeConfigs, or runtimeSecrets" },
    { configs: { default: { appConfigs: { network: {} } } }, error: "configs.default.appConfigs.network is unknown; use hpa, resources, replicas, or workloads" },
    { configs: { default: { appConfigs: { size: "SMALL" } } }, error: "configs.default.appConfigs.size is not supported; use hpa, resources, replicas, or workloads" },
    { configs: { default: { runtimeConfigs: { FEATURE: null } } }, error: "configs.default.runtimeConfigs.FEATURE must not be null in default" },
    { configs: { default: { runtimeSecrets: { DATABASE_URL: "literal-secret-value" } } }, error: "configs.default.runtimeSecrets.DATABASE_URL must be a Harness secret reference" },
  ])("rejects bad configs before any request: $error", async ({ configs, error }) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const result = await setup().call("harness_create", {
      resource_type: "vibe_onboarding",
      params: { space_id: spaceId, app_id: v2AppId, source_version_id: sourceVersionId },
      body: { configs },
    });
    expect(result.isError).toBe(true);
    expect(data(result).error).toContain(error);
    expect(data(result).error).not.toContain("literal-secret-value");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    { hpa: { maxReplicas: 9007199254740992 } },
    { resources: { limits: [{ cpu: 1 }, { cpu: 9007199254740992 }] } },
    { workloads: { web: { ports: { offset: -9007199254740992 } } } },
  ])("rejects nested integers that JSON cannot carry exactly before any request: %j", async appConfigs => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const result = await setup().call("harness_create", {
      resource_type: "vibe_onboarding",
      params: { space_id: spaceId, app_id: v2AppId, source_version_id: sourceVersionId },
      body: { configs: { default: { appConfigs } } },
    });
    expect(result.isError).toBe(true);
    expect(data(result).error).toContain(`configs.default.appConfigs.${Object.keys(appConfigs)[0]} contains an integer too large`);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends the largest safe integers and fractions in appConfigs unchanged", async () => {
    const configs = { default: { appConfigs: { hpa: { max: Number.MAX_SAFE_INTEGER, min: Number.MIN_SAFE_INTEGER }, resources: { cpu: [0.5, 0] } } } };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => json(phase2Onboarding));
    await setup().call("harness_create", {
      resource_type: "vibe_onboarding",
      params: { space_id: spaceId, app_id: v2AppId, source_version_id: sourceVersionId },
      body: { configs },
    });
    expect(phase2Writes(fetchSpy)).toHaveLength(1);
    expect(JSON.parse(String(phase2Writes(fetchSpy)[0]![1]?.body)).configs).toEqual(configs);
  });

  it("polls READY, ambiguous, and FAILED framework states without a write or prompt", async () => {
    const testCase = v2ToolCases.find(testCase => testCase.args.action === "framework_status")!;
    const tools = setup({ HARNESS_AUTO_APPROVE_RISK: "none" });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const cases = [
      { out: { status: "READY", framework: [{ id: "nextjs", name: "Next.js", detected: true }], error: null }, key: "framework", value: "nextjs" },
      { out: { status: "READY", framework: [], error: null }, key: "next", value: "Expected one detected framework, found 0; omit framework when creating onboarding to use backend detection." },
      { out: { status: "READY", framework: [{ id: "nextjs", detected: true }, { id: "vite", detected: true }], error: null }, key: "next", value: "Expected one detected framework, found 2; omit framework when creating onboarding to use backend detection." },
      { out: { status: "FAILED", framework: null, error: "Detection failed" }, key: "error", value: "Detection failed" },
    ];
    for (const expected of cases) {
      fetchSpy.mockReset().mockResolvedValue(json(expected.out));
      const result = await tools.call(testCase.tool, testCase.args);
      expect(result.isError).toBeUndefined();
      expect(data(result)[expected.key]).toBe(expected.value);
      expect(fetchSpy).toHaveBeenCalledOnce();
      expect(phase2Writes(fetchSpy)).toHaveLength(0);
    }
  });

  it("returns upload rejection details as a tool error after one write", async () => {
    const testCase = phase2Calls.find(testCase => testCase.name === "complete_upload")!;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ ...phase2Version, status: "FAILED", failureCode: "unsafe_path", failureMessage: "Unsafe archive path", upload: null }));
    const result = await setup().call(testCase.tool, testCase.args);
    expect(result.isError).toBe(true);
    expect(data(result).error).toContain("unsafe_path");
    expect(data(result).error).toContain("Unsafe archive path");
    expect(phase2Writes(fetchSpy)).toHaveLength(1);
  });

  it("accepts a repeated decision and returns an opposite decision conflict without retrying", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const tools = setup({ HARNESS_MAX_RETRIES: 2 });
    fetchSpy.mockImplementation(async (_url, init) => init?.method === "GET"
      ? json({ id: v2AppId, name: "Demo app", status: "PROVISIONING" })
      : json({ ...phase2Onboarding, status: "UPLOADED" }));
    const approve = phase2Calls.find(testCase => testCase.name === "approve")!;
    const repeated = await tools.call(approve.tool, approve.args);
    expect(repeated.isError).toBeUndefined();
    const reject = phase2Calls.find(testCase => testCase.name === "reject")!;
    fetchSpy.mockImplementation(async (_url, init) => init?.method === "GET"
      ? json({ id: v2AppId, name: "Demo app", status: "PROVISIONING" })
      : new Response(JSON.stringify({ status: 409, code: "approval_already_decided", message: "A different decision is recorded", requestId: "request-decision" }), { status: 409 }));
    const opposite = await tools.call(reject.tool, reject.args);
    expect(opposite.isError).toBe(true);
    expect(data(opposite).error).toContain("approval_already_decided");
    expect(data(opposite).error).toContain("request-decision");
    expect(phase2Writes(fetchSpy)).toHaveLength(2);
  });
});

const workloadVersionId = "v".repeat(22);
const phase3Deployment = {
  id: deploymentId, appId: v2AppId, workloadVersionId, versionTag: "v2.0.0", versionNumber: 2,
  kind: "NEW_VERSION", status: "RUNNING", awaitingDecision: false,
  createdBy: "creator", createdAt: "2026-12-23T00:00:00Z", failure: null,
};
const phase3Version = {
  id: workloadVersionId, versionNumber: 2, status: "PENDING", versionTag: "v2.0.0", live: false, preview: false,
  commitSha: null, commitMessage: null, createdBy: "creator", deploymentId,
  deploymentAuthor: "creator", onboardingId: null, createdAt: "2026-12-23T00:00:00Z",
};
const phase3Calls: Phase2Call[] = [
  { name: "update", tool: "harness_update", args: { resource_type: "vibe_app", resource_id: v2AppId, params: { space_id: spaceId }, body: { name: "Renamed app", description: "" } }, out: { id: v2AppId, name: "Renamed app", description: null, status: "ACTIVE" } },
  { name: "delete", tool: "harness_delete", args: { resource_type: "vibe_app", resource_id: v2AppId, params: { space_id: spaceId } }, out: undefined },
  { name: "deploy", tool: "harness_execute", args: { resource_type: "vibe_app", action: "deploy", resource_id: v2AppId, params: { space_id: spaceId } }, out: { started: true, deploymentId, version: phase3Version } },
  { name: "rollback", tool: "harness_execute", args: { resource_type: "vibe_app", action: "rollback", resource_id: v2AppId, params: { space_id: spaceId } }, out: phase3Deployment },
  { name: "pause", tool: "harness_execute", args: { resource_type: "vibe_app", action: "pause", resource_id: v2AppId, params: { space_id: spaceId } }, out: { id: workflowId, state: "PAUSED" } },
  { name: "resume", tool: "harness_execute", args: { resource_type: "vibe_app", action: "resume", resource_id: v2AppId, params: { space_id: spaceId } }, out: { id: workflowId, state: "RESUMED" } },
  { name: "scale", tool: "harness_execute", args: { resource_type: "vibe_app", action: "scale", resource_id: v2AppId, params: { space_id: spaceId, size: "small" } }, out: { id: workflowId, size: "SMALL" } },
  { name: "set_subdomain", tool: "harness_execute", args: { resource_type: "vibe_app", action: "set_subdomain", resource_id: v2AppId, params: { space_id: spaceId, subdomain: "demo-app" } }, out: { id: workflowId, status: "registered" } },
  { name: "deployment approve", tool: "harness_execute", args: { resource_type: "vibe_deployment", action: "approve", resource_id: deploymentId, params: { space_id: spaceId, app_id: v2AppId, gate: "publish" } }, out: phase3Deployment },
  { name: "deployment reject", tool: "harness_execute", args: { resource_type: "vibe_deployment", action: "reject", resource_id: deploymentId, params: { space_id: spaceId, app_id: v2AppId, gate: "security" } }, out: { ...phase3Deployment, status: "FAILED" } },
  { name: "deployment create", tool: "harness_create", args: { resource_type: "vibe_deployment", params: { space_id: spaceId, app_id: v2AppId, workload_version_id: workloadVersionId }, body: {} }, out: phase3Deployment },
];

const promptedPhase3Calls = phase3Calls.filter(testCase => testCase.name !== "update");

function mockPhase3Api(fetchSpy: ReturnType<typeof vi.spyOn>, testCase: Phase2Call) {
  fetchSpy.mockImplementation(async (rawUrl, init) => {
    const url = String(rawUrl);
    if (init?.method === "GET") {
      if (url.includes(`/workflow/${workflowId}/status`)) return json({ id: workflowId, status: "RUNNING", stages: [] });
      return json({ id: v2AppId, identifier: "demo-app", name: "Demo app", status: "ACTIVE" });
    }
    return json(testCase.out);
  });
}

describe("Vibe Mode v2 phase-three public tool writes", () => {
  it("prompts for every write and names the app and its actual consequence", async () => {
    expect(promptedPhase3Calls).toHaveLength(10);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const tools = setup({ HARNESS_AUTO_APPROVE_RISK: "none" }, true);
    for (const testCase of promptedPhase3Calls) {
      fetchSpy.mockClear();
      mockPhase3Api(fetchSpy, testCase);
      const result = await tools.call(testCase.tool, testCase.args);
      const message = confirmationMessage(result);
      expect(message, testCase.name).toContain("Demo app");
      expect(phase2Writes(fetchSpy), testCase.name).toHaveLength(0);
      if (["pause", "resume", "scale"].includes(testCase.name)) {
        expect(message, testCase.name).toContain("Immediately");
        expect(message, testCase.name).toContain("saved config");
        expect(message, testCase.name).toContain("without an approval gate");
      }
      if (["pause", "resume"].includes(testCase.name)) expect(message).toContain("discards custom HPA/replica overrides");
      if (["deploy", "rollback"].includes(testCase.name)) expect(message, testCase.name).toContain("saved config");
      if (testCase.name === "set_subdomain") expect(message.toLowerCase(), testCase.name).not.toContain("deploy");
      if (testCase.name === "delete") {
        expect(message).toContain("Archives Vibe app");
        expect(message).toContain("Version lists omit archived apps");
      }
      if (testCase.name === "rollback") expect(message).toContain("previous successful version");
      if (testCase.name === "deployment create") expect(message).toContain(workloadVersionId);
      if (testCase.name === "deployment approve") expect(message).toContain(deploymentId);
      if (testCase.name === "deployment reject") {
        expect(message).toContain(deploymentId);
        expect(message).toContain("without publishing that version");
      }
    }
  });

  it("sends exactly one write for each accepted or low-write call", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const tools = setup({ HARNESS_AUTO_APPROVE_RISK: "none" }, true);
    for (const testCase of phase3Calls) {
      fetchSpy.mockClear();
      mockPhase3Api(fetchSpy, testCase);
      const result = await tools.call(testCase.tool, testCase.args, new AbortController().signal, ACCEPTED_CONFIRMATION);
      expect(result.isError, `${testCase.name}: ${JSON.stringify(data(result))}`).toBeUndefined();
      expect(phase2Writes(fetchSpy), testCase.name).toHaveLength(1);
      if (testCase.name === "update") expect(JSON.parse(String(phase2Writes(fetchSpy)[0]![1]?.body))).toEqual({ name: "Renamed app", description: "" });
      if (testCase.name === "scale") expect(JSON.parse(String(phase2Writes(fetchSpy)[0]![1]?.body))).toEqual({ size: "SMALL" });
      if (testCase.name === "delete") expect(data(result)).toMatchObject({ deleted: true, resource_id: v2AppId, details: { space_id: spaceId, app_id: v2AppId } });
    }
  });

  it("accepts a body-only chosen-version deployment", async () => {
    const testCase = phase3Calls.find(testCase => testCase.name === "deployment create")!;
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mockPhase3Api(fetchSpy, testCase);
    const result = await setup().call("harness_create", {
      resource_type: "vibe_deployment",
      params: { space_id: spaceId, app_id: v2AppId },
      body: { workloadVersionId },
    });
    expect(result.isError, JSON.stringify(data(result))).toBeUndefined();
    expect(JSON.parse(String(phase2Writes(fetchSpy)[0]![1]?.body))).toEqual({ workloadVersionId });
  });

  it("supports JSON patches for app metadata without sending read-only fields", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_rawUrl, init) => {
      if (init?.method === "PATCH") return json({ id: v2AppId, name: "Patched app", description: null, status: "ACTIVE" });
      return json({ id: v2AppId, name: "Demo app", description: null, status: "ACTIVE" });
    });
    const result = await setup().call("harness_update", {
      resource_type: "vibe_app", resource_id: v2AppId, params: { space_id: spaceId },
      patches: [{ op: "set", field: "name", value: "Patched app" }],
    });
    expect(result.isError, JSON.stringify(data(result))).toBeUndefined();
    expect(JSON.parse(String(phase2Writes(fetchSpy)[0]![1]?.body))).toEqual({ name: "Patched app", description: "" });
  });

  it("allows the low-write update without a prompt", async () => {
    const testCase = phase3Calls.find(testCase => testCase.name === "update")!;
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mockPhase3Api(fetchSpy, testCase);
    const result = await setup({ HARNESS_AUTO_APPROVE_RISK: "none" }, true).call(testCase.tool, testCase.args);
    expect(result.isError).toBeUndefined();
    expect(confirmationMessage(result)).toBe("");
    expect(phase2Writes(fetchSpy)).toHaveLength(1);
  });

  it("sends no write when a confirmed phase-three call is declined, blocked, or read-only", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const tools = setup({ HARNESS_AUTO_APPROVE_RISK: "none" }, true);
    const blockedTools = setup({ HARNESS_AUTO_APPROVE_RISK: "none" });
    for (const testCase of promptedPhase3Calls) {
      fetchSpy.mockClear();
      mockPhase3Api(fetchSpy, testCase);
      const declined = await tools.call(testCase.tool, testCase.args, new AbortController().signal, { action: "decline" });
      expect(declined.isError, testCase.name).toBe(true);
      expect(phase2Writes(fetchSpy), testCase.name).toHaveLength(0);
      fetchSpy.mockClear();
      const blocked = await blockedTools.call(testCase.tool, testCase.args);
      expect(blocked.isError, testCase.name).toBe(true);
      expect(phase2Writes(fetchSpy), testCase.name).toHaveLength(0);
      fetchSpy.mockClear();
      const readOnly = await setup({ HARNESS_READ_ONLY: true, HARNESS_AUTO_APPROVE_RISK: "none" }, true)
        .call(testCase.tool, { ...testCase.args, confirm: true });
      expect(readOnly.isError, testCase.name).toBe(true);
      expect(fetchSpy, testCase.name).not.toHaveBeenCalled();
    }
    const update = phase3Calls.find(testCase => testCase.name === "update")!;
    const readOnlyUpdate = await setup({ HARNESS_READ_ONLY: true, HARNESS_AUTO_APPROVE_RISK: "none" }, true)
      .call(update.tool, { ...update.args, confirm: true });
    expect(readOnlyUpdate.isError).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(["pause", "resume", "scale", "set_subdomain"])("returns a workflow id accepted by workflow_status for %s", async name => {
    const testCase = phase3Calls.find(testCase => testCase.name === name)!;
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mockPhase3Api(fetchSpy, testCase);
    const tools = setup();
    const started = await tools.call(testCase.tool, testCase.args);
    expect(data(started).workflow_id).toBe(workflowId);
    expect(phase2Writes(fetchSpy)).toHaveLength(1);
    fetchSpy.mockClear();
    const status = await tools.call("harness_execute", { resource_type: "vibe_app", action: "workflow_status", params: { space_id: spaceId, workflow_id: data(started).workflow_id } });
    expect(status.isError).toBeUndefined();
    expect(data(status)).toMatchObject({ id: workflowId, status: "RUNNING" });
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(String(fetchSpy.mock.calls[0]![0])).toContain(`/workflow/${workflowId}/status`);
  });

  it.each([
    { tool: "harness_update", args: { resource_type: "vibe_app", resource_id: v2AppId, params: { space_id: spaceId }, body: { name: " " } }, error: "body.name must be a non-empty string" },
    { tool: "harness_execute", args: { resource_type: "vibe_app", action: "scale", resource_id: v2AppId, params: { space_id: spaceId, size: "HUGE" } }, error: "size must be SMALL, MEDIUM, LARGE, or XLARGE" },
    ...["", "Bad", "a-", "1abc", "a".repeat(27)].map(subdomain => ({ tool: "harness_execute", args: { resource_type: "vibe_app", action: "set_subdomain", resource_id: v2AppId, params: { space_id: spaceId, subdomain } }, error: "subdomain must" })),
  ])("rejects invalid operation input before any request: $error", async ({ tool, args, error }) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const result = await setup().call(tool, args);
    expect(result.isError).toBe(true);
    expect(data(result).error).toContain(error);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns the existing deployment or onboarding without probing or starting another run", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const tools = setup();
    for (const outcome of [
      { started: false, deploymentId, version: phase3Version, expected: "vibe_deployment status" },
      { started: false, deploymentId: null, version: { ...phase3Version, deploymentId: null, onboardingId }, expected: "vibe_onboarding status" },
    ]) {
      fetchSpy.mockClear();
      mockPhase3Api(fetchSpy, { name: "deploy", tool: "harness_execute", args: {}, out: outcome });
      const result = await tools.call("harness_execute", { resource_type: "vibe_app", action: "deploy", resource_id: v2AppId, params: { space_id: spaceId } });
      expect(result.isError).toBeUndefined();
      expect(data(result).next).toContain(outcome.expected);
      expect(phase2Writes(fetchSpy)).toHaveLength(1);
      expect(phase2Writes(fetchSpy)[0]![1]?.body).toBeUndefined();
    }
  });

  it("accepts omitted source versions for Git apps and maps an explicit version to source_type_mismatch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const tools = setup({ HARNESS_MAX_RETRIES: 2 });
    fetchSpy.mockImplementation(async (_rawUrl, init) => {
      if (init?.method === "GET") return json({ id: v2AppId, name: "Demo app", status: "ACTIVE" });
      if (init?.body === undefined) return json({ started: true, deploymentId, version: phase3Version });
      return new Response(JSON.stringify({ status: 409, code: "source_type_mismatch", message: "This is a Git source", requestId: "request-git" }), { status: 409 });
    });
    const omitted = await tools.call("harness_execute", { resource_type: "vibe_app", action: "deploy", resource_id: v2AppId, params: { space_id: spaceId } });
    expect(omitted.isError).toBeUndefined();
    const explicit = await tools.call("harness_execute", { resource_type: "vibe_app", action: "deploy", resource_id: v2AppId, params: { space_id: spaceId, source_version_id: sourceVersionId } });
    expect(explicit.isError).toBe(true);
    expect(data(explicit).error).toContain("source_type_mismatch");
    expect(data(explicit).error).toContain("redeploy Git-sourced apps from their Git source");
    expect(phase2Writes(fetchSpy)).toHaveLength(2);
    expect(JSON.parse(String(phase2Writes(fetchSpy)[1]![1]?.body))).toEqual({ sourceVersionId });

    fetchSpy.mockClear().mockResolvedValue(json({ id: v2AppId, name: "Demo app", status: "ACTIVE" }));
    const prompted = await setup({ HARNESS_AUTO_APPROVE_RISK: "none" }, true).call("harness_execute", {
      resource_type: "vibe_app", action: "deploy", resource_id: v2AppId,
      params: { space_id: spaceId, source_version_id: sourceVersionId },
    });
    expect(confirmationMessage(prompted)).toContain(sourceVersionId);
    expect(phase2Writes(fetchSpy)).toHaveLength(0);
  });
});

describe("Vibe Mode v2 phase-four public config tools and live redeploy", () => {
  const configWorkloadId = "u".repeat(22);
  const configWorkloadVersionId = "v".repeat(22);
  const configStored = {
    env: "default", revision: 4,
    appConfigs: { size: "MEDIUM", hpa: { enabled: true, minReplicas: 1, maxReplicas: 3 } },
    runtimeConfigs: { KEEP: "stored", CHANGE: "old" },
    runtimeSecrets: { API_KEY: "account.api_key", VIBE_SAT_SECRET: "vibe_sat" },
  };
  const configUpdateArgs = {
    resource_type: "vibe_app_config", resource_id: v2AppId,
    params: { space_id: spaceId, env: "default" },
    body: { runtimeConfigs: { CHANGE: "new" } },
  };
  const redeployArgs = {
    resource_type: "vibe_deployment", action: "redeploy", resource_id: v2AppId,
    params: { space_id: spaceId },
  };

  function mockConfigApi(fetchSpy: ReturnType<typeof vi.spyOn>) {
    fetchSpy.mockImplementation(async (rawUrl, init) => {
      const url = String(rawUrl);
      if (url.endsWith(`/apps/${v2AppId}/workloads`)) return json({ content: [{ id: configWorkloadId }] });
      if (url.includes(`/config/`)) {
        if (init?.method === "PUT") return json({ ...JSON.parse(String(init.body)), env: "default", revision: 5 });
        const env = url.endsWith("/config/default") ? "default" : url.endsWith("/config/preview") ? "preview" : "production";
        return json({ ...configStored, env });
      }
      if (url.includes(`/versions`)) return json({ content: [{ id: configWorkloadVersionId, live: true }] });
      if (init?.method === "POST") return json(phase3Deployment);
      return json({ id: v2AppId, identifier: "demo-app", name: "Demo app", status: "ACTIVE" });
    });
  }

  it("gets one or all environments through harness_get in read-only mode", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mockConfigApi(fetchSpy);
    const tools = setup({ HARNESS_READ_ONLY: true, HARNESS_AUTO_APPROVE_RISK: "none" });
    const one = await tools.call("harness_get", {
      resource_type: "vibe_app_config", resource_id: v2AppId, params: { space_id: spaceId, env: "default" },
    });
    expect(one.isError).toBeUndefined();
    expect(data(one)).toMatchObject({ env: "default", revision: 4, workload_id: configWorkloadId });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    fetchSpy.mockClear();
    const all = await tools.call("harness_get", {
      resource_type: "vibe_app_config", resource_id: v2AppId, params: { space_id: spaceId },
    });
    expect(all.isError).toBeUndefined();
    expect(data(all)).toMatchObject({ workload_id: configWorkloadId });
    expect((data(all).items as Record<string, unknown>[]).map(item => item.env)).toEqual(["default", "preview", "production"]);
    expect(fetchSpy).toHaveBeenCalledTimes(4);
  });

  it("confirms config merge-latest updates and live redeploy separately", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const tools = setup({ HARNESS_AUTO_APPROVE_RISK: "none" }, true);
    mockConfigApi(fetchSpy);
    const updatePrompt = await tools.call("harness_update", configUpdateArgs);
    expect(confirmationMessage(updatePrompt)).toContain("Saves the default config");
    expect(confirmationMessage(updatePrompt)).toContain("no deployment is started");
    expect(confirmationMessage(updatePrompt)).toContain("latest saved config");
    expect(confirmationMessage(updatePrompt)).toContain("concurrent changes");
    expect(confirmationMessage(updatePrompt)).not.toContain("default revision 4");
    expect(confirmationMessage(updatePrompt)).not.toContain("account.api_key");
    expect(fetchSpy.mock.calls.filter(call => String(call[0]).includes("/config/") || String(call[0]).includes("/versions"))).toHaveLength(0);
    expect(phase2Writes(fetchSpy)).toHaveLength(0);
    fetchSpy.mockClear();
    const updated = await tools.call("harness_update", configUpdateArgs, new AbortController().signal, ACCEPTED_CONFIRMATION);
    expect(updated.isError).toBeUndefined();
    expect(data(updated)).toMatchObject({ revision: 5, next: expect.stringContaining("not applied") });
    expect(data(updated).next).toContain("vibe_deployment redeploy");
    expect(phase2Writes(fetchSpy)).toHaveLength(1);
    expect(phase2Writes(fetchSpy)[0]![1]?.method).toBe("PUT");
    fetchSpy.mockClear();
    const redeployPrompt = await tools.call("harness_execute", redeployArgs);
    expect(confirmationMessage(redeployPrompt)).toContain("Redeploys the current live version");
    expect(confirmationMessage(redeployPrompt)).toContain("current saved config");
    expect(confirmationMessage(redeployPrompt)).toContain("security and production approval gates");
    expect(confirmationMessage(redeployPrompt)).not.toContain(configWorkloadVersionId);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(phase2Writes(fetchSpy)).toHaveLength(0);
    fetchSpy.mockClear();
    const redeployed = await tools.call("harness_execute", redeployArgs, new AbortController().signal, ACCEPTED_CONFIRMATION);
    expect(redeployed.isError).toBeUndefined();
    expect(data(redeployed).workloadVersionId).toBe(configWorkloadVersionId);
    expect(phase2Writes(fetchSpy)).toHaveLength(1);
    expect(phase2Writes(fetchSpy)[0]![1]?.method).toBe("POST");
    expect(JSON.parse(String(phase2Writes(fetchSpy)[0]![1]?.body))).toEqual({ workloadVersionId: configWorkloadVersionId });
  });

  it("merges an accepted update into the latest saved config and revision", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    let configReads = 0;
    fetchSpy.mockImplementation(async (rawUrl, init) => {
      const url = String(rawUrl);
      if (url.endsWith(`/apps/${v2AppId}/workloads`)) return json({ content: [{ id: configWorkloadId }] });
      if (url.includes(`/config/`)) {
        if (init?.method === "PUT") return json({ ...JSON.parse(String(init.body)), env: "default", revision: 6 });
        configReads += 1;
        return json({ ...configStored, revision: 5, runtimeConfigs: { KEEP: "stored", CHANGE: "old", CONCURRENT: "revision-5" } });
      }
      return json({ id: v2AppId, name: "Demo app", status: "ACTIVE" });
    });
    const tools = setup({ HARNESS_AUTO_APPROVE_RISK: "none" }, true);
    const result = await tools.call("harness_update", configUpdateArgs, new AbortController().signal, ACCEPTED_CONFIRMATION);
    expect(result.isError).toBeUndefined();
    expect(configReads).toBe(1);
    expect(phase2Writes(fetchSpy)).toHaveLength(1);
    const request = JSON.parse(String(phase2Writes(fetchSpy)[0]![1]?.body));
    expect(request).toMatchObject({ revision: 5, runtimeConfigs: { KEEP: "stored", CHANGE: "new", CONCURRENT: "revision-5" } });
  });

  it("retries one stale_version with a fresh read instead of requiring new evidence", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    let puts = 0;
    fetchSpy.mockImplementation(async (rawUrl, init) => {
      const url = String(rawUrl);
      if (url.endsWith(`/apps/${v2AppId}/workloads`)) return json({ content: [{ id: configWorkloadId }] });
      if (url.includes(`/config/`)) {
        if (init?.method === "PUT") {
          puts += 1;
          if (puts === 1) return new Response(JSON.stringify({ status: 409, code: "stale_version", message: "revision changed" }), { status: 409 });
          return json({ ...JSON.parse(String(init.body)), env: "default", revision: 5 });
        }
        return json(configStored);
      }
      return json({ id: v2AppId, name: "Demo app", status: "ACTIVE" });
    });
    const tools = setup({ HARNESS_AUTO_APPROVE_RISK: "none" }, true);
    const result = await tools.call("harness_update", configUpdateArgs, new AbortController().signal, ACCEPTED_CONFIRMATION);
    expect(result.isError).toBeUndefined();
    expect(puts).toBe(2);
    expect(phase2Writes(fetchSpy)).toHaveLength(2);
    expect(data(result).error).toBeUndefined();
  });

  it("discovers a non-SUCCEEDED live version on totalPages page two after confirmation", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const versionUrls: string[] = [];
    fetchSpy.mockImplementation(async (rawUrl, init) => {
      const url = String(rawUrl);
      if (url.includes("/versions")) {
        versionUrls.push(url);
        const page = new URL(url).searchParams.get("page");
        return json(page === "0"
          ? { content: [{ id: "x".repeat(22), live: false }], totalPages: 2 }
          : { content: [{ id: configWorkloadVersionId, live: true, status: "FAILED" }], totalPages: 2 });
      }
      if (init?.method === "POST") return json({ ...phase3Deployment, workloadVersionId: configWorkloadVersionId });
      return json({ id: v2AppId, name: "Demo app", status: "ACTIVE" });
    });
    const tools = setup({ HARNESS_AUTO_APPROVE_RISK: "none" }, true);
    const prompt = await tools.call("harness_execute", redeployArgs);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(versionUrls).toHaveLength(0);
    expect(phase2Writes(fetchSpy)).toHaveLength(0);
    expect(confirmationMessage(prompt)).not.toContain(configWorkloadVersionId);
    const declined = await tools.call("harness_execute", redeployArgs, new AbortController().signal, { action: "decline" });
    expect(declined.isError).toBe(true);
    expect(versionUrls).toHaveLength(0);
    expect(phase2Writes(fetchSpy)).toHaveLength(0);
    const result = await tools.call("harness_execute", redeployArgs, new AbortController().signal, ACCEPTED_CONFIRMATION);
    expect(result.isError).toBeUndefined();
    expect(versionUrls).toHaveLength(2);
    expect(new URL(versionUrls[1]!).searchParams.get("page")).toBe("1");
    expect(phase2Writes(fetchSpy)).toHaveLength(1);
    expect(JSON.parse(String(phase2Writes(fetchSpy)[0]![1]?.body))).toEqual({ workloadVersionId: configWorkloadVersionId });
  });

  it("fails live redeploy before POST when no live version exists", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    fetchSpy.mockImplementation(async rawUrl => String(rawUrl).includes("/versions")
      ? json({ content: [{ id: "x".repeat(22), live: false }], totalPages: 1 })
      : json({ id: v2AppId, name: "Demo app", status: "ACTIVE" }));
    const result = await setup().call("harness_execute", redeployArgs);
    expect(result.isError).toBe(true);
    expect(data(result).error).toContain("No live version");
    expect(phase2Writes(fetchSpy)).toHaveLength(0);
  });

  it.each([429, 500])("does not retry a rejected live redeployment POST after HTTP %s", async status => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    fetchSpy.mockImplementation(async (rawUrl, init) => {
      const url = String(rawUrl);
      if (url.includes("/versions")) return json({ content: [{ id: configWorkloadVersionId, live: true }], totalPages: 1 });
      if (init?.method === "POST") return new Response(JSON.stringify({ status, message: "transient failure" }), { status });
      return json({ id: v2AppId, name: "Demo app", status: "ACTIVE" });
    });
    await expect(setup({ HARNESS_MAX_RETRIES: 2 }).call("harness_execute", redeployArgs)).rejects.toThrow("transient failure");
    expect(phase2Writes(fetchSpy)).toHaveLength(1);
  });

  it("retries a safe live-version read before one deployment POST", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    let versionReads = 0;
    fetchSpy.mockImplementation(async (rawUrl, init) => {
      const url = String(rawUrl);
      if (url.includes("/versions")) {
        versionReads += 1;
        if (versionReads === 1) return new Response(JSON.stringify({ status: 500, message: "temporary read failure" }), { status: 500 });
        return json({ content: [{ id: configWorkloadVersionId, live: true }], totalPages: 1 });
      }
      if (init?.method === "POST") return json({ ...phase3Deployment, workloadVersionId: configWorkloadVersionId });
      return json({ id: v2AppId, name: "Demo app", status: "ACTIVE" });
    });
    const result = await setup({ HARNESS_MAX_RETRIES: 1 }).call("harness_execute", redeployArgs);
    expect(result.isError).toBeUndefined();
    expect(versionReads).toBe(2);
    expect(phase2Writes(fetchSpy)).toHaveLength(1);
  });

  it("rejects conflicting app identifiers before redeploy confirmation or any fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const result = await setup({ HARNESS_AUTO_APPROVE_RISK: "none" }, true).call("harness_execute", {
      ...redeployArgs,
      resource_id: "b".repeat(22),
      params: { space_id: spaceId, app_id: v2AppId },
    });
    expect(result.isError).toBe(true);
    expect(data(result).error).toContain("resource_id and params.app_id");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(phase2Writes(fetchSpy)).toHaveLength(0);
  });

  it("reports incomplete live discovery at the page cap instead of no live version", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    let versionReads = 0;
    fetchSpy.mockImplementation(async rawUrl => {
      if (String(rawUrl).includes("/versions")) {
        versionReads += 1;
        return json({ content: [], totalPages: 51 });
      }
      return json({ id: v2AppId, name: "Demo app", status: "ACTIVE" });
    });
    const result = await setup().call("harness_execute", redeployArgs);
    expect(result.isError).toBe(true);
    expect(versionReads).toBe(50);
    expect(data(result).error).toContain("incomplete");
    expect(data(result).error).not.toContain("No live version");
    expect(phase2Writes(fetchSpy)).toHaveLength(0);
  });

  it("unsets secret references and removes legacy stored size", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mockConfigApi(fetchSpy);
    const result = await setup().call("harness_update", { ...configUpdateArgs, body: { unset: ["API_KEY"] } });
    expect(result.isError, JSON.stringify(data(result))).toBeUndefined();
    const request = JSON.parse(String(phase2Writes(fetchSpy)[0]![1]?.body));
    expect(request.runtimeSecrets).not.toHaveProperty("API_KEY");
    expect(request.runtimeSecrets).toHaveProperty("VIBE_SAT_SECRET");
    expect(request.appConfigs).not.toHaveProperty("size");
    expect(request.appConfigs).toHaveProperty("hpa");
  });

  it("supports JSON patches without sending read-only config fields", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mockConfigApi(fetchSpy);
    const result = await setup().call("harness_update", {
      resource_type: "vibe_app_config", resource_id: v2AppId,
      params: { space_id: spaceId, env: "default" },
      patches: [{ op: "set", field: "runtimeConfigs.CHANGE", value: "patched" }],
    });
    expect(result.isError, JSON.stringify(data(result))).toBeUndefined();
    const request = JSON.parse(String(phase2Writes(fetchSpy)[0]![1]?.body));
    expect(request).toMatchObject({ revision: 4, runtimeConfigs: { KEEP: "stored", CHANGE: "patched" } });
    expect(request).not.toHaveProperty("env");
    expect(request).not.toHaveProperty("space_id");
    expect(request).not.toHaveProperty("workload_id");
  });

  it("preserves removals in full JSON Patch config replacements", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mockConfigApi(fetchSpy);
    const result = await setup().call("harness_update", {
      resource_type: "vibe_app_config", resource_id: v2AppId,
      params: { space_id: spaceId, env: "default" },
      patches: [{ op: "unset", field: "runtimeConfigs.KEEP" }],
    });
    expect(result.isError, JSON.stringify(data(result))).toBeUndefined();
    const request = JSON.parse(String(phase2Writes(fetchSpy)[0]![1]?.body));
    expect(request.revision).toBe(4);
    expect(request.runtimeConfigs).not.toHaveProperty("KEEP");
    expect(request.runtimeConfigs).toHaveProperty("CHANGE", "old");
  });

  it("uses full replacement semantics for a revisioned config document", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mockConfigApi(fetchSpy);
    const result = await setup().call("harness_update", {
      resource_type: "vibe_app_config", resource_id: v2AppId,
      params: { space_id: spaceId, env: "default" },
      body: {
        env: "default", revision: 4,
        appConfigs: { hpa: { enabled: true, minReplicas: 1, maxReplicas: 3 } },
        runtimeConfigs: { CHANGE: "replacement-only" },
        runtimeSecrets: { VIBE_SAT_SECRET: "vibe_sat" },
      },
    });
    expect(result.isError, JSON.stringify(data(result))).toBeUndefined();
    const request = JSON.parse(String(phase2Writes(fetchSpy)[0]![1]?.body));
    expect(request.revision).toBe(4);
    expect(request.runtimeConfigs).toEqual({ CHANGE: "replacement-only" });
    expect(request).not.toHaveProperty("env");
    expect(request).not.toHaveProperty("space_id");
    expect(request).not.toHaveProperty("workload_id");
  });

  it("distinguishes full config replacement from merge-latest in confirmation and describe text", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const tools = setup({ HARNESS_AUTO_APPROVE_RISK: "none" }, true);
    mockConfigApi(fetchSpy);
    const result = await tools.call("harness_update", {
      resource_type: "vibe_app_config", resource_id: v2AppId,
      params: { space_id: spaceId, env: "default" },
      body: {
        env: "default", revision: 4,
        appConfigs: { hpa: { enabled: true, minReplicas: 1, maxReplicas: 3 } },
        runtimeConfigs: { CHANGE: "replacement-only" },
        runtimeSecrets: { VIBE_SAT_SECRET: "vibe_sat" },
      },
    });
    expect(confirmationMessage(result)).toContain("Replaces the entire default config");
    expect(confirmationMessage(result)).toContain("omitted blocks are removed");
    expect(confirmationMessage(result)).toContain("without merge or retry");
    const described = data(await tools.call("harness_describe", { resource_type: "vibe_app_config" }));
    const update = (described.operations as Array<{ operation: string; description?: string }>).find(operation => operation.operation === "update");
    expect(update?.description).toContain("replaces the entire environment config");
    expect(update?.description).toContain("omitted blocks are removed");
  });

  it.each(["revision", ".revision", "app_id", ".app_id", "workload_id", ".workload_id"])("rejects JSON Patch metadata edits to %s with zero PUTs", async field => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mockConfigApi(fetchSpy);
    const result = await setup().call("harness_update", {
      resource_type: "vibe_app_config", resource_id: v2AppId,
      params: { space_id: spaceId, env: "default" },
      patches: [{ op: "set", field, value: field === "revision" ? 5 : "x".repeat(22) }],
    });
    expect(data(result).error).toContain(`${field.replace(/^\./, "")} metadata cannot be patched`);
    expect(result.isError).toBe(true);
    expect(phase2Writes(fetchSpy)).toHaveLength(0);
  });

  it("rejects revision metadata edits during preview generation with zero PUTs", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mockConfigApi(fetchSpy);
    const result = await setup().call("harness_update", {
      resource_type: "vibe_app_config", resource_id: v2AppId,
      params: { space_id: spaceId, env: "default" },
      patches: [{ op: "set", field: "revision", value: 5 }],
      dry_run: true,
    });
    expect(result.isError).toBe(true);
    expect(data(result).error).toContain("revision metadata cannot be patched");
    expect(data(result).preview_token).toBeUndefined();
    expect(phase2Writes(fetchSpy)).toHaveLength(0);
  });

  it("applies a verified preview token without metadata edits", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mockConfigApi(fetchSpy);
    const preview = await setup().call("harness_update", {
      resource_type: "vibe_app_config", resource_id: v2AppId,
      params: { space_id: spaceId, env: "default" },
      patches: [{ op: "set", field: "runtimeConfigs.CHANGE", value: "patched" }],
      dry_run: true,
    });
    expect(preview.isError, JSON.stringify(data(preview))).toBeUndefined();
    const token = data(preview).preview_token as string;
    const result = await setup().call("harness_update", {
      resource_type: "vibe_app_config", resource_id: v2AppId,
      params: { space_id: spaceId, env: "default" },
      preview_token: token,
    });
    expect(result.isError, JSON.stringify(data(result))).toBeUndefined();
    expect(phase2Writes(fetchSpy)).toHaveLength(1);
  });

  it("rejects a signed preview token containing revision metadata with zero PUTs", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mockConfigApi(fetchSpy);
    const preview = await setup().call("harness_update", {
      resource_type: "vibe_app_config", resource_id: v2AppId,
      params: { space_id: spaceId, env: "default" },
      patches: [{ op: "set", field: "runtimeConfigs.CHANGE", value: "patched" }],
      dry_run: true,
    });
    expect(preview.isError, JSON.stringify(data(preview))).toBeUndefined();
    const token = data(preview).preview_token as string;
    const payload = JSON.parse(Buffer.from(token.slice(3).split(".")[0]!, "base64url").toString("utf8"));
    const edited = issuePreviewToken({
      ...payload,
      operations: [{ op: "set", field: "revision", value: 5 }],
    });
    const result = await setup().call("harness_update", {
      resource_type: "vibe_app_config", resource_id: v2AppId,
      params: { space_id: spaceId, env: "default" },
      preview_token: edited.token,
    });
    expect(result.isError).toBe(true);
    expect(data(result).error).toContain("revision metadata cannot be patched");
    expect(phase2Writes(fetchSpy)).toHaveLength(0);
  });

  it("rejects a revisioned config document for a different app with zero PUTs", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mockConfigApi(fetchSpy);
    const result = await setup().call("harness_update", {
      resource_type: "vibe_app_config", resource_id: v2AppId,
      params: { space_id: spaceId, env: "default" },
      body: {
        env: "default", revision: 4, app_id: "x".repeat(22), workload_id: configWorkloadId,
        appConfigs: { hpa: { enabled: true, minReplicas: 1, maxReplicas: 3 } },
        runtimeConfigs: { CHANGE: "replacement-only" },
        runtimeSecrets: { VIBE_SAT_SECRET: "vibe_sat" },
      },
    });
    expect(result.isError).toBe(true);
    expect(data(result).error).toContain("app_id");
    expect(data(result).error).toContain("does not match the target app");
    expect(phase2Writes(fetchSpy)).toHaveLength(0);
  });

  it("rejects a revisioned config document for a different workload with zero PUTs", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mockConfigApi(fetchSpy);
    const result = await setup().call("harness_update", {
      resource_type: "vibe_app_config", resource_id: v2AppId,
      params: { space_id: spaceId, env: "default" },
      body: {
        env: "default", revision: 4, workload_id: "x".repeat(22),
        appConfigs: { hpa: { enabled: true, minReplicas: 1, maxReplicas: 3 } },
        runtimeConfigs: { CHANGE: "replacement-only" },
        runtimeSecrets: { VIBE_SAT_SECRET: "vibe_sat" },
      },
    });
    expect(result.isError).toBe(true);
    expect(data(result).error).toContain("workload_id");
    expect(data(result).error).toContain("does not match the target workload");
    expect(phase2Writes(fetchSpy)).toHaveLength(0);
  });

  it("rejects a revisioned config body for a different environment without a PUT", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const result = await setup().call("harness_update", {
      resource_type: "vibe_app_config", resource_id: v2AppId,
      params: { space_id: spaceId, env: "production" },
      body: {
        env: "default", revision: 4,
        appConfigs: { hpa: { enabled: true, minReplicas: 1, maxReplicas: 3 } },
        runtimeConfigs: { CHANGE: "replacement-only" },
        runtimeSecrets: { VIBE_SAT_SECRET: "vibe_sat" },
      },
    });
    expect(result.isError).toBe(true);
    expect(data(result).error).toContain('body.env "default" conflicts with params.env "production"');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(phase2Writes(fetchSpy)).toHaveLength(0);
  });

  it("rejects a stale full config replacement without a merge or retry", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    let puts = 0;
    fetchSpy.mockImplementation(async (rawUrl, init) => {
      const url = String(rawUrl);
      if (url.endsWith(`/apps/${v2AppId}/workloads`)) return json({ content: [{ id: configWorkloadId }] });
      if (url.includes(`/config/`)) {
        if (init?.method === "PUT") {
          puts += 1;
          return new Response(JSON.stringify({ status: 409, code: "stale_version", message: "revision changed" }), { status: 409 });
        }
        return json(configStored);
      }
      return json({ id: v2AppId, name: "Demo app", status: "ACTIVE" });
    });
    const result = await setup().call("harness_update", {
      resource_type: "vibe_app_config", resource_id: v2AppId,
      params: { space_id: spaceId, env: "default" },
      patches: [{ op: "set", field: "runtimeConfigs.CHANGE", value: "patched" }],
    });
    expect(result.isError).toBe(true);
    expect(data(result).error).toContain("stale_version");
    expect(puts).toBe(1);
    expect(phase2Writes(fetchSpy)).toHaveLength(1);
    expect(JSON.parse(String(phase2Writes(fetchSpy)[0]![1]?.body)).revision).toBe(4);
  });

  it.each([
    { action: "deploy", params: {} },
    { action: "pause", params: {} },
    { action: "resume", params: {} },
    { action: "rollback", params: {} },
    { action: "scale", params: { size: "small" } },
    { action: "set_subdomain", params: { subdomain: "demo-app" } },
  ])("rejects conflicting original app identifiers before $action without fetch or write", async ({ action, params }) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ id: v2AppId, status: "ACTIVE" }));
    const result = await setup().call("harness_execute", {
      resource_type: "vibe_app", action, resource_id: v2AppId,
      params: { space_id: spaceId, app_id: "x".repeat(22), ...params },
    });
    expect(result.isError).toBe(true);
    expect(data(result).error).toContain("Conflicting identifiers");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(phase2Writes(fetchSpy)).toHaveLength(0);
  });

  it("falls back to the validated target app ID when confirmation name lookup has no name", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ id: v2AppId, status: "ACTIVE" }));
    const result = await setup({ HARNESS_AUTO_APPROVE_RISK: "none" }, true).call("harness_delete", {
      resource_type: "vibe_app", resource_id: v2AppId, params: { space_id: spaceId },
    });
    const message = confirmationMessage(result);
    expect(message).toContain(v2AppId);
    expect(message).not.toContain("undefined");
    expect(message).not.toContain("Demo app");
    expect(phase2Writes(fetchSpy)).toHaveLength(0);
  });

  it.each([
    { body: { swaroop: true }, error: "default.swaroop is unknown" },
    { body: { appConfigs: { foo: {} } }, error: "configs.default.appConfigs.foo is unknown" },
    { body: { appConfigs: { size: "SMALL" } }, error: "configs.default.appConfigs.size is not supported" },
    { body: { runtimeConfigs: null }, error: "default.runtimeConfigs must not be null" },
    { body: { runtimeConfigs: { FEATURE: null } }, error: "configs.default.runtimeConfigs.FEATURE must not be null in default" },
    { body: { runtimeConfigs: { FEATURE: " " } }, error: "configs.default.runtimeConfigs.FEATURE must be 1 to 4096 characters" },
    { body: { runtimeConfigs: { "BAD-NAME": "value" } }, error: "not a valid environment variable name" },
    { body: { runtimeSecrets: { DATABASE_URL: "literal-secret-value" } }, error: "must be a Harness secret reference" },
    { body: { appConfigs: { hpa: { maxReplicas: 9007199254740992 } } }, error: "contains an integer too large" },
    { body: { unset: ["BAD-NAME"] }, error: "body.unset must contain" },
  ])("rejects invalid config updates before any request: $error", async ({ body, error }) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const result = await setup().call("harness_update", { ...configUpdateArgs, body });
    expect(result.isError).toBe(true);
    expect(data(result).error).toContain(error);
    expect(data(result).error).not.toContain("literal-secret-value");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
