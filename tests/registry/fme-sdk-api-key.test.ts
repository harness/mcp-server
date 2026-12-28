import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../../src/config.js";
import type { HarnessClient } from "../../src/client/harness-client.js";
import type { RequestOptions } from "../../src/client/types.js";
import { Registry } from "../../src/registry/index.js";
import { featureFlagsToolset } from "../../src/registry/toolsets/feature-flags.js";
import type { ToolResult } from "../../src/utils/response-formatter.js";
import { registerCreateTool } from "../../src/tools/harness-create.js";
import { registerDeleteTool } from "../../src/tools/harness-delete.js";
import { registerListTool } from "../../src/tools/harness-list.js";
import { registerDescribeTool } from "../../src/tools/harness-describe.js";
import { ACCEPTED_CONFIRMATION, toolHandlerContext } from "../helpers/request-context.js";

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    HARNESS_MCP_MODE: "single-user",
    HARNESS_API_KEY: "test-api-key",
    HARNESS_ACCOUNT_ID: "test-account",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_ORG: "default",
    HARNESS_PROJECT: "test-project",
    HARNESS_API_TIMEOUT_MS: 30000,
    HARNESS_MAX_RETRIES: 3,
    LOG_LEVEL: "info",
    HARNESS_TOOLSETS: "feature-flags",
    HARNESS_MAX_BODY_SIZE_MB: 10,
    HARNESS_RATE_LIMIT_RPS: 10,
    HARNESS_READ_ONLY: false,
    HARNESS_SKIP_ELICITATION: false,
    HARNESS_AUTO_APPROVE_RISK: "none",
    HARNESS_ALLOW_HTTP: false,
    HARNESS_MCP_ALLOWED_HOSTS: undefined,
    HARNESS_MCP_AUTH_TOKEN: undefined,
    HARNESS_MCP_ALLOW_UNAUTHENTICATED_HTTP: false,
    HARNESS_FME_API_KEY: undefined,
    HARNESS_FME_BASE_URL: "https://api.split.io",
    HARNESS_LOG_UNSAFE_BODIES: false,
    HARNESS_PIPELINE_VERSION: undefined,
    HARNESS_AUDIT_FILE: undefined,
    HARNESS_AUDIT_WEBHOOK_URL: undefined,
    HARNESS_AUDIT_WEBHOOK_TOKEN: undefined,
    HARNESS_AUDIT_WEBHOOK_BATCH_SIZE: 10,
    HARNESS_AUDIT_WEBHOOK_FLUSH_MS: 5000,
    ...overrides,
  };
}

function makeClient(requestFn?: (options: RequestOptions) => Promise<unknown>): HarnessClient {
  return {
    request: requestFn ?? vi.fn().mockResolvedValue({}),
    account: "test-account",
  } as unknown as HarnessClient;
}

function firstRequest(mockRequest: ReturnType<typeof vi.fn>): RequestOptions {
  return mockRequest.mock.calls[0][0] as RequestOptions;
}

const nativeScope = { org_id: "o1", project_id: "p1" };
const environmentId = "env-1";

function findResource() {
  const resource = featureFlagsToolset.resources.find((r) => r.resourceType === "fme_sdk_api_key");
  if (!resource) throw new Error("fme_sdk_api_key is not registered");
  return resource;
}

describe("fme_sdk_api_key", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("lists both key types with native scope and optional environment and type filters", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_sdk_api_key", "list", {
      ...nativeScope,
      environment_id: environmentId,
      type: "CLIENT_SIDE",
    });

    const request = firstRequest(mockRequest);
    expect(request.method).toBe("GET");
    expect(request.path).toBe("/fme/api/v4/sdk-api-keys");
    expect(request.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
      environment_id: environmentId,
      type: "CLIENT_SIDE",
    });
  });

  it("uses project scope and rejects explicit account scope", async () => {
    expect(registry.getSupportedScopes("fme_sdk_api_key")).toEqual(["project"]);
    const mockRequest = vi.fn().mockResolvedValue({ data: [], totalCount: 0 });
    const client = makeClient(mockRequest);
    await registry.dispatch(client, "fme_sdk_api_key", "list", { ...nativeScope, resource_scope: "project" });
    expect(firstRequest(mockRequest).params).toMatchObject({ organization_identifier: "o1", project_identifier: "p1" });
    await expect(registry.dispatch(client, "fme_sdk_api_key", "list", { ...nativeScope, resource_scope: "account" }))
      .rejects.toThrow(/does not support account scope/);
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it("creates with the required environment and returns the credential only from create", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      entity: {
        name: "checkout",
        type: "CLIENT_SIDE",
        environmentId,
        createdAt: "2026-01-01T00:00:00Z",
        key: "created-key-value",
      },
      governance: { status: "NONE", details: [] },
    });
    const client = makeClient(mockRequest);

    const result = await registry.dispatch(client, "fme_sdk_api_key", "create", {
      ...nativeScope,
      environment_id: environmentId,
      body: { name: "checkout", type: "CLIENT_SIDE", title: "Provision", comment: "Automation", extra: "ignored" },
    });

    const request = firstRequest(mockRequest);
    expect(request.method).toBe("POST");
    expect(request.path).toBe("/fme/api/v4/sdk-api-keys");
    expect(request.params).toMatchObject({ environment_id: environmentId });
    expect(request.body).toEqual({ name: "checkout", type: "CLIENT_SIDE", title: "Provision", comment: "Automation" });
    expect(result).toMatchObject({ name: "checkout", type: "CLIENT_SIDE", key: "created-key-value" });
  });

  it("create requires environment_id", async () => {
    await expect(registry.dispatch(makeClient(), "fme_sdk_api_key", "create", {
      ...nativeScope,
      body: { name: "checkout", type: "SERVER_SIDE" },
    })).rejects.toThrow(/environment_id.*Pass them via params/s);
  });

  it("delete uses the exact encoded name, environment, and governance body", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ governance: { status: "NONE", details: [] } });
    const client = makeClient(mockRequest);

    const result = await registry.dispatch(client, "fme_sdk_api_key", "delete", {
      ...nativeScope,
      environment_id: environmentId,
      sdk_api_key_name: "legacy/name",
      body: { title: "Retire", comment: "Cleanup", extra: "ignored" },
    });

    const request = firstRequest(mockRequest);
    expect(request.method).toBe("DELETE");
    expect(request.path).toBe("/fme/api/v4/sdk-api-keys/legacy%2Fname");
    expect(request.params).toMatchObject({ environment_id: environmentId });
    expect(request.body).toEqual({ title: "Retire", comment: "Cleanup" });
    expect(result).toEqual({ governance: { status: "NONE", details: [] } });
  });

  it("delete requires environment_id and a key name", async () => {
    await expect(registry.dispatch(makeClient(), "fme_sdk_api_key", "delete", {
      ...nativeScope,
      sdk_api_key_name: "checkout",
    })).rejects.toThrow(/environment_id.*Pass them via params/s);
    await expect(registry.dispatch(makeClient(), "fme_sdk_api_key", "delete", {
      ...nativeScope,
      environment_id: environmentId,
    })).rejects.toThrow(/sdk_api_key_name/);
  });

  it.each(["list", "create", "delete"] as const)("%s rejects legacy workspace scope", async (operation) => {
    await expect(registry.dispatch(makeClient(), "fme_sdk_api_key", operation, {
      workspace_id: "ws1",
      environment_id: environmentId,
      sdk_api_key_name: "checkout",
      body: { name: "checkout", type: "SERVER_SIDE" },
    })).rejects.toThrow(/Harness-native \(org_id\/project_id\) only/);
  });

  it("documents backend name rules and SDK-key failure modes", () => {
    const resource = findResource();
    expect(resource.operations.create?.bodySchema?.fields.find((field) => field.name === "name")?.description)
      .toMatch(/backend rejects.*control characters.*exactly \. or \.\./);
    expect(resource.operations.list?.description).toMatch(/every environment.*403.*pass environment_id/);
    expect(resource.operations.create?.description).toMatch(/write gate.*409 can come from another project/);
    expect(resource.operations.delete?.description).toContain("write gate");
  });

  it("uses non-retrying write policies and compacts list items without credentials", () => {
    const resource = findResource();
    expect(resource.operations.create?.operationPolicy).toEqual({ risk: "low_write", retryPolicy: "do_not_retry" });
    expect(resource.operations.delete?.operationPolicy).toEqual({ risk: "destructive", retryPolicy: "do_not_retry" });
    expect(resource.listFilterFields?.find((field) => field.name === "limit")?.description).toContain("default 20");
    expect(resource.operations.create?.paramsSchema?.fields).toEqual([
      expect.objectContaining({ name: "environment_id", required: true, description: expect.stringContaining("params") }),
    ]);
    expect(resource.operations.delete?.paramsSchema).toEqual(resource.operations.create?.paramsSchema);
    expect(resource.operations.create?.bodySchema?.description).toContain("params");
    expect(resource.operations.delete?.bodySchema?.description).toContain("params");
    expect(resource.operations.create?.bodySchema?.fields.find((field) => field.name === "title")?.description).toContain("120");
    expect(resource.operations.create?.bodySchema?.fields.find((field) => field.name === "comment")?.description).toContain("480");
    expect(resource.operations.delete?.bodySchema?.fields.find((field) => field.name === "title")?.description).toContain("120");
    expect(resource.operations.delete?.bodySchema?.fields.find((field) => field.name === "comment")?.description).toContain("480");
    expect(resource.compactItem?.({ name: "checkout", type: "SERVER_SIDE", environmentId, key: "must-not-leak" }))
      .toEqual({ name: "checkout", type: "SERVER_SIDE", environmentId });
  });
});

function makeMcpServer(elicitAction: "accept" | "decline" | "prompt" = "accept") {
  const tools = new Map<string, { schema: { inputSchema: { safeParse: (v: unknown) => { success: boolean } } }; handler: (...args: unknown[]) => Promise<ToolResult> }>();
  return {
    server: {
      getClientCapabilities: () => ({ elicitation: { form: {} } }),
      elicitInput: vi.fn().mockResolvedValue({ action: elicitAction === "prompt" ? "accept" : elicitAction }),
    },
    registerTool: vi.fn((name: string, schema: never, handler: (...args: unknown[]) => Promise<ToolResult>) => {
      tools.set(name, { schema, handler });
    }),
    tool(name: string) {
      const tool = tools.get(name);
      if (!tool) throw new Error(`Tool "${name}" not registered`);
      return tool;
    },
    async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
      const confirmation = elicitAction === "accept" ? ACCEPTED_CONFIRMATION : elicitAction === "decline" ? { action: elicitAction } : undefined;
      const context = confirmation
        ? toolHandlerContext(new AbortController().signal, confirmation)
        : toolHandlerContext(new AbortController().signal);
      return this.tool(name).handler(args, context);
    },
    async callParsed(name: string, args: Record<string, unknown>): Promise<ToolResult> {
      const parsed = this.tool(name).schema.inputSchema.safeParse(args) as { success: boolean; data: Record<string, unknown> };
      expect(parsed.success).toBe(true);
      const confirmation = elicitAction === "accept" ? ACCEPTED_CONFIRMATION : elicitAction === "decline" ? { action: elicitAction } : undefined;
      const context = confirmation
        ? toolHandlerContext(new AbortController().signal, confirmation)
        : toolHandlerContext(new AbortController().signal);
      return this.tool(name).handler(parsed.data, context);
    },
  } as any;
}

function resultText(result: ToolResult): string {
  const item = result.content[0]!;
  return item.type === "text" ? item.text : "";
}

function describePayload(result: ToolResult): {
  description: string;
  toolset: string;
  operations: Array<{ operation: string; bodySchema?: { description: string } }>;
} {
  return JSON.parse(resultText(result)) as {
    description: string;
    toolset: string;
    operations: Array<{ operation: string; bodySchema?: { description: string } }>;
  };
}

describe("fme_sdk_api_key consolidated tools", () => {
  it.each(["list", "create", "delete"] as const)("harness_%s uses configured scope for an explicit project-scope request", async (operation) => {
    const config = makeConfig();
    const registry = new Registry(config);
    const server = makeMcpServer();
    const mockRequest = vi.fn().mockResolvedValue({
      data: [],
      totalCount: 0,
      entity: { name: "checkout", type: "CLIENT_SIDE", environmentId, key: "created-key-value" },
      governance: { status: "NONE", details: [] },
    });
    const client = makeClient(mockRequest);
    if (operation === "list") registerListTool(server, registry, client);
    else if (operation === "create") registerCreateTool(server, registry, client, config);
    else registerDeleteTool(server, registry, client, config);

    const common = { resource_type: "fme_sdk_api_key", resource_scope: "project" };
    const args = operation === "list"
      ? common
      : operation === "create"
        ? { ...common, params: { environment_id: environmentId }, body: { name: "checkout", type: "CLIENT_SIDE" } }
        : { ...common, resource_id: "checkout", params: { environment_id: environmentId }, confirm: true };
    const result = await server.callParsed(`harness_${operation}`, args);

    expect(result.isError).not.toBe(true);
    expect(firstRequest(mockRequest).params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "default",
      project_identifier: "test-project",
    });
  });

  it("harness_list reports missing native scope without suggesting workspace_id", async () => {
    const config = makeConfig({ HARNESS_ORG: undefined, HARNESS_PROJECT: undefined });
    const registry = new Registry(config);
    const server = makeMcpServer();
    const mockRequest = vi.fn().mockResolvedValue({});
    registerListTool(server, registry, makeClient(mockRequest));

    const result = await server.callParsed("harness_list", { resource_type: "fme_sdk_api_key" });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("fme_sdk_api_key: org_id and project_id are required (account is taken from config).");
    expect(resultText(result)).not.toContain("workspace_id");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("harness_list without resource_scope does not inherit configured scope", async () => {
    const registry = new Registry(makeConfig());
    const server = makeMcpServer();
    const mockRequest = vi.fn().mockResolvedValue({});
    registerListTool(server, registry, makeClient(mockRequest));

    const result = await server.callParsed("harness_list", { resource_type: "fme_sdk_api_key" });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("org_id and project_id are required");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("harness_create preserves params.environment_id through public schema parsing", async () => {
    const server = makeMcpServer();
    const mockRequest = vi.fn().mockResolvedValue({
      entity: { name: "checkout", type: "CLIENT_SIDE", environmentId, key: "created-key-value" },
      governance: { status: "NONE", details: [] },
    });
    registerCreateTool(server, new Registry(makeConfig()), makeClient(mockRequest), makeConfig());

    await server.callParsed("harness_create", {
      resource_type: "fme_sdk_api_key",
      ...nativeScope,
      params: { environment_id: environmentId },
      body: { name: "checkout", type: "CLIENT_SIDE" },
    });

    expect(firstRequest(mockRequest).params).toMatchObject({ environment_id: environmentId });
  });

  it("harness_create rejects a missing type without sending a request", async () => {
    const server = makeMcpServer();
    const mockRequest = vi.fn().mockResolvedValue({});
    registerCreateTool(server, new Registry(makeConfig()), makeClient(mockRequest), makeConfig());

    const result = await server.call("harness_create", {
      resource_type: "fme_sdk_api_key",
      ...nativeScope,
      params: { environment_id: environmentId },
      body: { name: "checkout" },
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toMatch(/Missing required fields for fme_sdk_api_key: type/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("harness_delete preserves params.environment_id through public schema parsing", async () => {
    const server = makeMcpServer();
    const mockRequest = vi.fn().mockResolvedValue({ governance: { status: "NONE", details: [] } });
    registerDeleteTool(server, new Registry(makeConfig()), makeClient(mockRequest), makeConfig());

    await server.callParsed("harness_delete", {
      resource_type: "fme_sdk_api_key",
      resource_id: "checkout",
      ...nativeScope,
      params: { environment_id: environmentId },
      confirm: true,
    });

    expect(firstRequest(mockRequest).path).toBe("/fme/api/v4/sdk-api-keys/checkout");
    expect(firstRequest(mockRequest).params).toMatchObject({ environment_id: environmentId });
  });

  it("harness_delete maps resource_id to the key name after confirmation", async () => {
    const server = makeMcpServer("accept");
    const mockRequest = vi.fn().mockResolvedValue({ governance: { status: "NONE", details: [] } });
    registerDeleteTool(server, new Registry(makeConfig()), makeClient(mockRequest), makeConfig());

    const result = await server.call("harness_delete", {
      resource_type: "fme_sdk_api_key",
      resource_id: "checkout",
      ...nativeScope,
      params: { environment_id: environmentId },
    });

    expect(result.isError).toBeUndefined();
    expect(firstRequest(mockRequest).path).toBe("/fme/api/v4/sdk-api-keys/checkout");
  });

  it("harness_delete prompt identifies the org, project, environment, and key before dispatch", async () => {
    const server = makeMcpServer("prompt");
    const mockRequest = vi.fn().mockResolvedValue({});
    registerDeleteTool(server, new Registry(makeConfig()), makeClient(mockRequest), makeConfig());

    const result = await server.call("harness_delete", {
      resource_type: "fme_sdk_api_key",
      resource_id: "checkout",
      ...nativeScope,
      params: { environment_id: environmentId },
    });

    const message = (result as unknown as { inputRequests?: { confirm?: { params?: { message?: string } } } })
      .inputRequests?.confirm?.params?.message;
    expect(message).toBe(
      'Delete fme_sdk_api_key "checkout"?\n' +
      'Delete SDK API key "checkout" in org "o1", project "p1", environment "env-1". This is destructive and cannot be undone.',
    );
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("harness_delete prompt uses configured org and project for explicit project scope", async () => {
    const server = makeMcpServer("prompt");
    const mockRequest = vi.fn().mockResolvedValue({});
    registerDeleteTool(server, new Registry(makeConfig()), makeClient(mockRequest), makeConfig());

    const result = await server.call("harness_delete", {
      resource_type: "fme_sdk_api_key",
      resource_id: "checkout",
      resource_scope: "project",
      params: { environment_id: environmentId },
    });

    const message = (result as unknown as { inputRequests?: { confirm?: { params?: { message?: string } } } })
      .inputRequests?.confirm?.params?.message;
    expect(message).toBe(
      'Delete fme_sdk_api_key "checkout"?\n' +
      'Delete SDK API key "checkout" in org "default", project "test-project", environment "env-1". This is destructive and cannot be undone.',
    );
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("harness_delete prompt omits configured scope when resource_scope is omitted", async () => {
    const server = makeMcpServer("prompt");
    const mockRequest = vi.fn().mockResolvedValue({});
    registerDeleteTool(server, new Registry(makeConfig()), makeClient(mockRequest), makeConfig());

    const result = await server.call("harness_delete", {
      resource_type: "fme_sdk_api_key",
      resource_id: "checkout",
      params: { environment_id: environmentId },
    });

    const message = (result as unknown as { inputRequests?: { confirm?: { params?: { message?: string } } } })
      .inputRequests?.confirm?.params?.message;
    expect(message).toBe(
      'Delete fme_sdk_api_key "checkout"?\n' +
      'Delete SDK API key "checkout" in environment "env-1". This is destructive and cannot be undone.',
    );
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it.each(["compact", "full"] as const)("sdk_api_key alias and page mapping work in %s mode", async (mode) => {
    const config = makeConfig({ HARNESS_SCHEMA_MODE: mode });
    const registry = new Registry(config);
    const server = makeMcpServer();
    const mockRequest = vi.fn().mockResolvedValue({ data: [], totalCount: 0 });
    const client = makeClient(mockRequest);
    registerListTool(server, registry, client);
    registerDescribeTool(server, registry);

    const listArgs = {
      resource_type: "sdk_api_key",
      ...nativeScope,
      page: 2,
      size: 10,
      filters: { environment_id: environmentId, type: "client_side" },
    };
    expect(server.tool("harness_list").schema.inputSchema.safeParse(listArgs).success).toBe(true);
    await server.call("harness_list", listArgs);
    expect(firstRequest(mockRequest).params).toMatchObject({
      organization_identifier: "o1",
      project_identifier: "p1",
      environment_id: environmentId,
      type: "CLIENT_SIDE",
      offset: 20,
      limit: 10,
    });

    const describeArgs = { resource_type: "sdk_api_key" };
    expect(server.tool("harness_describe").schema.inputSchema.safeParse(describeArgs).success).toBe(true);
    const described = await server.call("harness_describe", describeArgs);
    expect(resultText(described)).toContain('"resource_type":"fme_sdk_api_key"');
    expect(resultText(described)).toContain('"scope":"project"');
    expect(resultText(described)).toContain("write gate");
    expect(resultText(described)).toContain("every environment");
    expect(resultText(described)).toContain("another project");
  });

  it("harness_delete forwards params.body governance fields and documents their location", async () => {
    const config = makeConfig();
    const registry = new Registry(config);
    const server = makeMcpServer();
    const mockRequest = vi.fn().mockResolvedValue({ governance: { status: "NONE", details: [] } });
    registerDeleteTool(server, registry, makeClient(mockRequest), config);
    registerDescribeTool(server, registry);

    await server.callParsed("harness_delete", {
      resource_type: "fme_sdk_api_key",
      resource_id: "checkout",
      ...nativeScope,
      params: {
        environment_id: environmentId,
        body: { title: "Retire", comment: "Cleanup" },
      },
      confirm: true,
    });

    expect(firstRequest(mockRequest).body).toEqual({ title: "Retire", comment: "Cleanup" });
    const described = describePayload(await server.callParsed("harness_describe", { resource_type: "fme_sdk_api_key" }));
    const deleteOperation = described.operations.find((operation) => operation.operation === "delete");
    expect(deleteOperation?.bodySchema?.description).toContain("params.body");
  });

  it("harness_describe keeps the resource description concise and complete", async () => {
    const server = makeMcpServer();
    registerDescribeTool(server, new Registry(makeConfig()));

    const described = describePayload(await server.callParsed("harness_describe", { resource_type: "fme_sdk_api_key" }));

    expect(described.description.length).toBeLessThanOrEqual(500);
    expect(described.description.match(/[.!?](?:\s|$)/g)?.length ?? 0).toBeLessThanOrEqual(2);
    expect(described.description).toContain("Server-side or client-side SDK credential");
    expect(described.description).toContain("Harness-native org_id+project_id");
    expect(described.description).toContain("params.environment_id");
    expect(described.description).toMatch(/list and delete never return the credential.*create returns it once/i);
  });

  it("uses Harness routing without declaring the legacy FME resource product", async () => {
    const registry = new Registry(makeConfig());
    const server = makeMcpServer();
    const mockRequest = vi.fn().mockResolvedValue({ data: [], totalCount: 0 });
    registerListTool(server, registry, makeClient(mockRequest));
    registerDescribeTool(server, registry);

    const described = await server.callParsed("harness_describe", { resource_type: "fme_sdk_api_key" });
    expect(describePayload(described).toolset).toBe("feature-flags");
    expect(JSON.parse(resultText(described)) as Record<string, unknown>).not.toHaveProperty("product");
    await server.callParsed("harness_list", { resource_type: "fme_sdk_api_key", ...nativeScope });
    expect(firstRequest(mockRequest).baseUrl).toBeUndefined();
    expect(firstRequest(mockRequest).product).toBeUndefined();
    expect(findResource().product).toBeUndefined();
  });

  it("harness_list treats a stale workspace_id as invalid even when a URL supplies native scope", async () => {
    const registry = new Registry(makeConfig());
    const server = makeMcpServer();
    const mockRequest = vi.fn().mockResolvedValue({});
    registerListTool(server, registry, makeClient(mockRequest));

    const result = await server.callParsed("harness_list", {
      resource_type: "fme_sdk_api_key",
      url: "https://app.harness.io/ng/account/abc/all/orgs/url-org/projects/url-project/services",
      params: { workspace_id: "stale-ws" },
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("Harness-native (org_id/project_id) only");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("harness_delete sends no request when confirmation is declined", async () => {
    const server = makeMcpServer("decline");
    const mockRequest = vi.fn().mockResolvedValue({});
    registerDeleteTool(server, new Registry(makeConfig()), makeClient(mockRequest), makeConfig());

    const result = await server.call("harness_delete", {
      resource_type: "fme_sdk_api_key",
      resource_id: "checkout",
      ...nativeScope,
      params: { environment_id: environmentId },
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toMatch(/declined/);
    expect(mockRequest).not.toHaveBeenCalled();
  });
});
