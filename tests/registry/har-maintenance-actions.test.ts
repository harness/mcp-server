/**
 * Artifact Registry maintenance actions: registry index rebuild and its status, registry-wide version
 * metadata rebuild, package index rebuild, and version copy, as execute actions on registry, package
 * and package_version. All of these endpoints take only account_identifier.
 */
import { describe, it, expect, vi } from "vitest";
import * as z from "zod/v4";
import { Registry } from "../../src/registry/index.js";
import type { Config } from "../../src/config.js";
import type { HarnessClient } from "../../src/client/harness-client.js";
import type { ToolResult } from "../../src/utils/response-formatter.js";
import { harV3Queued } from "../../src/registry/extractors.js";
import { HarnessApiError } from "../../src/utils/errors.js";
import { ACCEPTED_CONFIRMATION, toolHandlerContext } from "../helpers/request-context.js";

type Json = Record<string, unknown>;

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    HARNESS_API_KEY: "pat.test.abc.xyz",
    HARNESS_ACCOUNT_ID: "acct123",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_ORG: "PROD",
    HARNESS_PROJECT: "Harness_Commons",
    HARNESS_API_TIMEOUT_MS: 30000,
    HARNESS_MAX_RETRIES: 3,
    LOG_LEVEL: "info",
    HARNESS_MAX_BODY_SIZE_MB: 10,
    HARNESS_RATE_LIMIT_RPS: 10,
    HARNESS_READ_ONLY: false,
    HARNESS_SKIP_ELICITATION: false,
    HARNESS_ALLOW_HTTP: false,
    HARNESS_FME_BASE_URL: "https://api.split.io",
    HARNESS_TOOLSETS: "+registries-v3",
    ...overrides,
  };
}

/** The client's answer to an empty 2xx body. */
const NO_CONTENT = { status: "SUCCESS", message: "No content" };

function mockClient(response: unknown = NO_CONTENT) {
  const request = vi.fn().mockResolvedValue(response);
  return { client: { request } as unknown as HarnessClient, request };
}

const onlyCall = (request: ReturnType<typeof vi.fn>) => {
  expect(request).toHaveBeenCalledOnce();
  return request.mock.calls[0][0] as { method: string; path: string; params?: Json; body?: unknown; retryPolicy?: string };
};

const ACCOUNT_ONLY = { account_identifier: "acct123" };
const scopeParams = (params: Json = {}) =>
  Object.fromEntries(Object.entries(params).filter(([k]) => k.endsWith("_identifier")));

describe("maintenance actions", () => {
  const registry = new Registry(makeConfig());

  it("registry.rebuild_index POSTs to the registry UUID and returns the request to poll", async () => {
    const { client, request } = mockClient({ data: { id: "req-1", status: "PENDING", statusUrl: "/api/v3/x" } });
    const result = await registry.dispatchExecute(client, "registry", "rebuild_index", { registry_uuid: "reg-uuid" });
    const call = onlyCall(request);
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/har/api/v3/registries/reg-uuid/rebuild-index");
    expect(call.body).toBeUndefined();
    expect(scopeParams(call.params)).toEqual(ACCOUNT_ONLY);
    expect(result).toEqual({ id: "req-1", status: "PENDING", statusUrl: "/api/v3/x" });
  });

  it("registry.rebuild_index_status GETs the request status", async () => {
    const { client, request } = mockClient({ data: { id: "req-1", status: "FAILED", message: "boom", updatedAt: 1 } });
    const result = await registry.dispatchExecute(client, "registry", "rebuild_index_status", {
      registry_uuid: "reg-uuid",
      request_id: "req-1",
    });
    const call = onlyCall(request);
    expect(call.method).toBe("GET");
    expect(call.path).toBe("/har/api/v3/registries/reg-uuid/rebuild-index/req-1");
    expect(scopeParams(call.params)).toEqual(ACCOUNT_ONLY);
    expect(result).toEqual({ id: "req-1", status: "FAILED", message: "boom", updatedAt: 1 });
  });

  it("registry.rebuild_metadata sends the registry UUID in the body and reports the job as queued", async () => {
    const { client, request } = mockClient();
    const result = await registry.dispatchExecute(client, "registry", "rebuild_metadata", { registry_uuid: " reg-uuid " });
    const call = onlyCall(request);
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/har/api/v3/versions/rebuild-metadata");
    expect(call.body).toEqual({ registryId: "reg-uuid" });
    expect(scopeParams(call.params)).toEqual(ACCOUNT_ONLY);
    expect(result).toEqual({ status: "QUEUED", message: expect.stringMatching(/metadata rebuild was queued.*no job id/) });
  });

  it("package.rebuild_index sends the package UUID in the body and reports the job as queued", async () => {
    const { client, request } = mockClient();
    const result = await registry.dispatchExecute(client, "package", "rebuild_index", { package_id: "pkg-uuid" });
    const call = onlyCall(request);
    expect(call.path).toBe("/har/api/v3/packages/rebuild-index");
    expect(call.body).toEqual({ packageId: "pkg-uuid" });
    expect(scopeParams(call.params)).toEqual(ACCOUNT_ONLY);
    expect(result).toMatchObject({ status: "QUEUED" });
  });

  it("package_version.copy sends source and target and keeps the backend's success result", async () => {
    const { client, request } = mockClient();
    const result = await registry.dispatchExecute(client, "package_version", "copy", {
      version_id: "ver-uuid",
      target_registry_uuid: "reg-target",
    });
    const call = onlyCall(request);
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/har/api/v3/copy");
    expect(call.body).toEqual({ source: { versionId: "ver-uuid" }, target: { registryId: "reg-target" } });
    expect(scopeParams(call.params)).toEqual(ACCOUNT_ONLY);
    expect(result).toEqual(NO_CONTENT);
  });

  it.each([
    ["registry", "rebuild_index", { org_id: "o", project_id: "p", registry_uuid: "r" }],
    ["registry", "rebuild_metadata", { org_id: "o", project_id: "p", registry_uuid: "r" }],
    ["package", "rebuild_index", { org_id: "o", project_id: "p", package_id: "k" }],
    ["package_version", "copy", { org_id: "o", project_id: "p", version_id: "v", target_registry_uuid: "r" }],
  ])("%s.%s stays account-scoped even when org and project are passed", async (type, action, input) => {
    const { client, request } = mockClient();
    await registry.dispatchExecute(client, type, action, input);
    expect(scopeParams(onlyCall(request).params)).toEqual(ACCOUNT_ONLY);
  });

  it.each([
    ["registry", "rebuild_index", {}, /registry_uuid/],
    ["registry", "rebuild_index_status", { registry_uuid: "r" }, /request_id/],
    ["registry", "rebuild_metadata", {}, /Pass registry_uuid, the registry `uuid` from registry list\/get \(got nothing\)/],
    ["registry", "rebuild_metadata", { registry_uuid: 7 }, /registry_uuid.*\(got number\)/],
    ["package", "rebuild_index", { package_id: "  " }, /Pass package_id, the package UUID \(resource_id\) \(got string\)/],
    ["package_version", "copy", { version_id: "v" }, /Pass target_registry_uuid/],
    ["package_version", "copy", { target_registry_uuid: "r" }, /Pass version_id/],
  ])("%s.%s refuses a missing or invalid id before calling the API", async (type, action, input, message) => {
    const { client, request } = mockClient();
    await expect(registry.dispatchExecute(client, type, action, input)).rejects.toThrow(message);
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    ["rebuild_index", { registry_uuid: "   " }, /Pass registry_uuid.*\(got string\)/],
    ["rebuild_index", { registry_uuid: 42 }, /registry_uuid.*\(got number\)/],
    ["rebuild_index", { registry_uuid: { id: "r" } }, /registry_uuid.*\(got object\)/],
    ["rebuild_index_status", { registry_uuid: "", request_id: "q" }, /Pass registry_uuid/],
    ["rebuild_index_status", { registry_uuid: "r", request_id: " " }, /Pass request_id.*\(got string\)/],
    ["rebuild_index_status", { registry_uuid: "r", request_id: 5 }, /request_id.*\(got number\)/],
  ])("registry.%s rejects blank or non-string path ids before calling the API", async (action, input, message) => {
    const { client, request } = mockClient();
    await expect(registry.dispatchExecute(client, "registry", action, input)).rejects.toThrow(message);
    expect(request).not.toHaveBeenCalled();
  });

  it("registry.rebuild_index trims ids and keeps them to one path segment", async () => {
    const { client, request } = mockClient({ data: { id: "q", status: "PENDING" } });
    await registry.dispatchExecute(client, "registry", "rebuild_index_status", { registry_uuid: " a/b ", request_id: " q?x " });
    expect(onlyCall(request).path).toBe("/har/api/v3/registries/a%2Fb/rebuild-index/q%3Fx");
  });

  it("sets the risk and retry policy for every action", () => {
    const policy = (type: string, action: string) => registry.getResource(type).executeActions?.[action]?.operationPolicy;
    const write = { risk: "medium_write", retryPolicy: "do_not_retry" };
    expect(policy("registry", "rebuild_index")).toEqual(write);
    expect(policy("registry", "rebuild_metadata")).toEqual(write);
    expect(policy("package", "rebuild_index")).toEqual(write);
    expect(policy("package_version", "copy")).toEqual(write);
    expect(policy("registry", "rebuild_index_status")).toEqual({ risk: "read", retryPolicy: "safe" });
  });

  it("sends do_not_retry on every write", async () => {
    for (const [type, action, input] of [
      ["registry", "rebuild_index", { registry_uuid: "r" }],
      ["registry", "rebuild_metadata", { registry_uuid: "r" }],
      ["package", "rebuild_index", { package_id: "k" }],
      ["package_version", "copy", { version_id: "v", target_registry_uuid: "r" }],
    ] as const) {
      const { client, request } = mockClient();
      await registry.dispatchExecute(client, type, action, input);
      expect(onlyCall(request).retryPolicy, `${type}.${action}`).toBe("do_not_retry");
    }
  });

  it("read-only mode blocks every write before any request, and still allows the status read", async () => {
    const readOnly = new Registry(makeConfig({ HARNESS_READ_ONLY: true }));
    for (const [type, action, input] of [
      ["registry", "rebuild_index", { registry_uuid: "r" }],
      ["registry", "rebuild_metadata", { registry_uuid: "r" }],
      ["package", "rebuild_index", { package_id: "k" }],
      ["package_version", "copy", { version_id: "v", target_registry_uuid: "r" }],
    ] as const) {
      const { client, request } = mockClient();
      await expect(readOnly.dispatchExecute(client, type, action, input), `${type}.${action}`).rejects.toThrow(/read-only/i);
      expect(request).not.toHaveBeenCalled();
    }
    const { client, request } = mockClient({ data: { id: "q", status: "SUCCESS", updatedAt: 1 } });
    await readOnly.dispatchExecute(client, "registry", "rebuild_index_status", { registry_uuid: "r", request_id: "q" });
    expect(request).toHaveBeenCalledOnce();
  });

  it("documents the package types each rebuild supports", () => {
    const describe = (type: string, action: string) => registry.getResource(type).executeActions?.[action]?.actionDescription;
    expect(describe("registry", "rebuild_index")).toMatch(/HELM_HTTP, RUBY, CONDA, CRAN, ALPINE and WOLFI.*405/);
    expect(describe("package", "rebuild_index")).toMatch(/Only RUBY.*405/);
    expect(describe("package_version", "copy")).toMatch(/409.*nothing is overwritten/);
  });

  it("keeps the registry deep link on get and list, and adds none to job results", async () => {
    const get = mockClient({ data: { identifier: "docker-prod", uuid: "reg-uuid" } });
    const got = (await registry.dispatch(get.client, "registry", "get", { registry_id: "docker-prod" })) as Json;
    expect(got.openInHarness).toMatch(/\/registries\/docker-prod$/);

    const list = mockClient({ data: { registries: [{ identifier: "a" }], itemCount: 1 } });
    const listed = (await registry.dispatch(list.client, "registry", "list", {})) as { items: Json[] };
    expect(listed.items[0]?.openInHarness).toMatch(/\/registries\/a$/);

    const job = mockClient({ data: { id: "req-1", status: "PENDING" } });
    const queued = (await registry.dispatchExecute(job.client, "registry", "rebuild_index", { registry_uuid: "r" })) as Json;
    expect(queued.openInHarness).toBeUndefined();
  });

  it("adds no new resource types", () => {
    const types = registry.getAllResourceTypes();
    for (const t of ["registry_rebuild", "rebuild_index_status", "version_copy", "copy", "package_rebuild"]) {
      expect(types).not.toContain(t);
    }
  });
});

describe("harV3Queued", () => {
  it("turns the client's empty-body success into a queued result", () => {
    expect(harV3Queued("The job")(NO_CONTENT)).toEqual({
      status: "QUEUED",
      message: "The job was queued and runs in the background. There is no job id to poll.",
    });
  });

  it("passes any other response through", () => {
    expect(harV3Queued("x")({ data: { id: "1" } })).toEqual({ data: { id: "1" } });
    expect(harV3Queued("x")({ status: "SUCCESS", message: "done" })).toEqual({ status: "SUCCESS", message: "done" });
    expect(harV3Queued("x")(undefined)).toBeUndefined();
  });
});

describe("maintenance actions through harness_execute", () => {
  async function setup(response: unknown = NO_CONTENT) {
    const tools = new Map<string, { schema: { inputSchema: z.ZodType }; handler: (...a: unknown[]) => Promise<ToolResult> }>();
    const server = {
      server: { getClientCapabilities: () => ({}) },
      registerTool: vi.fn((name: string, schema: { inputSchema: z.ZodType }, handler: (...a: unknown[]) => Promise<ToolResult>) => {
        tools.set(name, { schema, handler });
      }),
    };
    const config = makeConfig();
    const { client, request } = mockClient(response);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(server as never, new Registry(config), client, config);
    return { tool: tools.get("harness_execute")!, request };
  }

  it.each([
    ["package", "rebuild_index", { resource_id: "pkg-uuid" }, "/har/api/v3/packages/rebuild-index", { packageId: "pkg-uuid" }],
    [
      "package_version", "copy", { resource_id: "ver-uuid", params: { target_registry_uuid: "reg-target" } },
      "/har/api/v3/copy", { source: { versionId: "ver-uuid" }, target: { registryId: "reg-target" } },
    ],
    ["registry", "rebuild_metadata", { params: { registry_uuid: "reg-uuid" } }, "/har/api/v3/versions/rebuild-metadata", { registryId: "reg-uuid" }],
  ])("%s.%s maps resource_id and params", async (resourceType, action, args, path, body) => {
    const { tool, request } = await setup();
    const result = await tool.handler(
      { resource_type: resourceType, action, confirm: true, ...args },
      toolHandlerContext(new AbortController().signal, ACCEPTED_CONFIRMATION),
    );
    expect(result.isError, JSON.stringify(result.content)).toBeUndefined();
    const call = onlyCall(request);
    expect(call.path).toBe(path);
    expect(call.body).toEqual(body);
    expect(scopeParams(call.params)).toEqual(ACCOUNT_ONLY);
  });

  it.each([
    ["registry", "rebuild_index", { params: { registry_uuid: "r" } }],
    ["package_version", "copy", { resource_id: "v", params: { target_registry_uuid: "r" } }],
  ])("%s.%s is not sent when the client cannot ask for approval and confirm is not set", async (resourceType, action, args) => {
    const { tool, request } = await setup();
    const result = await tool.handler({ resource_type: resourceType, action, ...args }, toolHandlerContext());
    expect(result.isError).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });

  it("runs the status read without asking for approval", async () => {
    const { tool, request } = await setup({ data: { id: "q", status: "PROCESSING", updatedAt: 5 } });
    const result = await tool.handler(
      { resource_type: "registry", action: "rebuild_index_status", params: { registry_uuid: "r", request_id: "q" } },
      toolHandlerContext(),
    );
    expect(result.isError).toBeUndefined();
    expect(onlyCall(request).path).toBe("/har/api/v3/registries/r/rebuild-index/q");
  });
});

describe("documented request failures come back as tool errors", () => {
  async function setup(status: number) {
    const tools = new Map<string, { handler: (...a: unknown[]) => Promise<ToolResult> }>();
    const server = {
      server: { getClientCapabilities: () => ({}) },
      registerTool: vi.fn((name: string, _schema: unknown, handler: (...a: unknown[]) => Promise<ToolResult>) => {
        tools.set(name, { handler });
      }),
    };
    const config = makeConfig();
    const request = vi.fn().mockRejectedValue(new HarnessApiError(`HTTP ${status}: backend said no`, status));
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(server as never, new Registry(config), { request } as unknown as HarnessClient, config);
    return tools.get("harness_execute")!;
  }
  const run = (tool: { handler: (...a: unknown[]) => Promise<ToolResult> }, args: Json) =>
    tool.handler({ confirm: true, ...args }, toolHandlerContext(new AbortController().signal, ACCEPTED_CONFIRMATION));

  it.each([
    ["registry", "rebuild_index", { params: { registry_uuid: "r" } }, 405],
    ["package", "rebuild_index", { resource_id: "p" }, 405],
    ["package_version", "copy", { resource_id: "v", params: { target_registry_uuid: "r" } }, 405],
    ["package_version", "copy", { resource_id: "v", params: { target_registry_uuid: "r" } }, 409],
  ])("%s.%s %i is returned to the agent, not thrown", async (resource_type, action, args, status) => {
    const result = await run(await setup(status), { resource_type, action, ...args });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain(`HTTP ${status}: backend said no`);
  });

  it("still throws statuses an action does not declare", async () => {
    await expect(
      run(await setup(500), { resource_type: "package_version", action: "copy", resource_id: "v", params: { target_registry_uuid: "r" } }),
    ).rejects.toThrow(/backend said no/);
    await expect(
      run(await setup(409), { resource_type: "registry", action: "rebuild_index", params: { registry_uuid: "r" } }),
    ).rejects.toThrow(/backend said no/);
  });
});
