/**
 * Verifies the discovered_service execute actions over the Service Discovery v2 graph:
 * list_connections, list_dependencies, list_traffic, get_fault_params and list_buckets.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Registry } from "../../src/registry/index.js";
import { registerExecuteTool } from "../../src/tools/harness-execute.js";
import { registerDescribeTool } from "../../src/tools/harness-describe.js";
import { sdServiceConnectionsExtract, sdServiceDependenciesExtract, sdTrafficListExtract } from "../../src/registry/extractors.js";
import { toolHandlerContext } from "../helpers/request-context.js";
import type { Config } from "../../src/config.js";
import type { HarnessClient } from "../../src/client/harness-client.js";
import type { ToolResult } from "../../src/utils/response-formatter.js";

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    HARNESS_API_KEY: "pat.test",
    HARNESS_ACCOUNT_ID: "test-account",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_ORG: "default",
    HARNESS_PROJECT: "test-project",
    HARNESS_API_TIMEOUT_MS: 30000,
    HARNESS_MAX_RETRIES: 3,
    LOG_LEVEL: "info",
    HARNESS_MAX_BODY_SIZE_MB: 10,
    HARNESS_RATE_LIMIT_RPS: 10,
    HARNESS_READ_ONLY: false,
    HARNESS_SKIP_ELICITATION: false,
    HARNESS_ALLOW_HTTP: false,
    HARNESS_FME_BASE_URL: "https://api.split.io",
    ...overrides,
  };
}

function makeClient(requestFn: (...args: unknown[]) => unknown): HarnessClient {
  return { request: requestFn, account: "test-account" } as unknown as HarnessClient;
}

const edge = { id: "e1", sourceID: "a", destinationID: "b", counters: { connections: 2 } };

describe("discovered_service execute: list_connections", () => {
  let registry: Registry;
  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("calls the v2 connections route with the agent, environment and limit", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ source: "traffic", items: [edge], correlationID: "c" });
    const result = await registry.dispatchExecute(makeClient(mockRequest), "discovered_service", "list_connections", {
      org_id: "o",
      project_id: "p",
      agent_identity: "agent-1",
      environment_id: "env-1",
      limit: 100,
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("GET");
    expect(call.path).toBe("/gateway/servicediscovery/api/v2/agents/agent-1/discoveredserviceconnections");
    expect(call.params.environmentIdentifier).toBe("env-1");
    expect(call.params.limit).toBe(100);
    expect(result).toEqual({ source: "traffic", items: [edge], total: 1 });
  });

  it("rejects a missing or blank environment before calling the API", async () => {
    const mockRequest = vi.fn();
    const client = makeClient(mockRequest);
    await expect(registry.dispatchExecute(client, "discovered_service", "list_connections", {
      org_id: "o",
      project_id: "p",
      agent_identity: "agent-1",
    })).rejects.toThrow(/environment_id/);
    await expect(registry.dispatchExecute(client, "discovered_service", "list_connections", {
      org_id: "o",
      project_id: "p",
      agent_identity: "agent-1",
      environment_id: "  ",
    })).rejects.toThrow(/environment_id/);
    expect(mockRequest).not.toHaveBeenCalled();
  });
});

describe("discovered_service execute: list_dependencies", () => {
  let registry: Registry;
  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("calls the v2 dependencies route for one service and tags each edge with its direction", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ upstream: [edge], downstream: [], correlationID: "c" });
    const result = await registry.dispatchExecute(makeClient(mockRequest), "discovered_service", "list_dependencies", {
      org_id: "o",
      project_id: "p",
      agent_identity: "agent-1",
      environment_id: "env-1",
      service_id: "65f0c0ffee",
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.path).toBe(
      "/gateway/servicediscovery/api/v2/agents/agent-1/discoveredservices/65f0c0ffee/dependencies",
    );
    expect(call.params.environmentIdentifier).toBe("env-1");
    expect(result).toEqual({
      items: [{ ...edge, direction: "upstream" }],
      total: 1,
      upstream: 1,
      downstream: 0,
    });
  });
});

describe("discovered_service execute: list_traffic", () => {
  let registry: Registry;
  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("calls the v2 traffic route and counts the edges", async () => {
    const trafficEdge = { id: "edge-1", port: 80, protocol: "tcp" };
    const mockRequest = vi.fn().mockResolvedValue({ items: [trafficEdge], correlationID: "c" });
    const result = await registry.dispatchExecute(makeClient(mockRequest), "discovered_service", "list_traffic", {
      org_id: "o",
      project_id: "p",
      agent_identity: "agent-1",
      environment_id: "env-1",
      limit: 50,
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("GET");
    expect(call.path).toBe("/gateway/servicediscovery/api/v2/agents/agent-1/traffic");
    expect(call.params.environmentIdentifier).toBe("env-1");
    expect(call.params.limit).toBe(50);
    expect(result).toEqual({ items: [trafficEdge], total: 1 });
  });

  it("forwards cursor and keeps nextCursor", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ items: [edge], nextCursor: "page-2", correlationID: "c" });
    const result = await registry.dispatchExecute(makeClient(mockRequest), "discovered_service", "list_traffic", {
      org_id: "o",
      project_id: "p",
      agent_identity: "agent-1",
      environment_id: "env-1",
      cursor: "page-1",
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.params.cursor).toBe("page-1");
    expect(result).toMatchObject({ nextCursor: "page-2", total: 1 });
  });
});

describe("discovered_service execute: get_fault_params", () => {
  let registry: Registry;
  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("calls the fault-params route for one edge and returns the body unchanged", async () => {
    const params = { edgeID: "edge-1", destinationPorts: [443] };
    const mockRequest = vi.fn().mockResolvedValue(params);
    const result = await registry.dispatchExecute(makeClient(mockRequest), "discovered_service", "get_fault_params", {
      org_id: "o",
      project_id: "p",
      agent_identity: "agent-1",
      environment_id: "env-1",
      edge_id: "edge-1",
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("GET");
    expect(call.path).toBe("/gateway/servicediscovery/api/v2/agents/agent-1/traffic/edges/edge-1/faultparams");
    expect(call.params.environmentIdentifier).toBe("env-1");
    expect(result).toEqual(params);
  });
});

describe("discovered_service execute: list_buckets", () => {
  let registry: Registry;
  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("calls the buckets route for one edge and passes the window", async () => {
    const bucket = { bucketStart: "2026-11-19T09:00:00Z", client: { connections: 10 }, server: { connections: 4 } };
    const mockRequest = vi.fn().mockResolvedValue({ items: [bucket], correlationID: "c" });
    const result = await registry.dispatchExecute(makeClient(mockRequest), "discovered_service", "list_buckets", {
      org_id: "o",
      project_id: "p",
      agent_identity: "agent-1",
      environment_id: "env-1",
      edge_id: "edge-1",
      from: "2026-11-19T00:00:00Z",
      to: "2026-11-20T00:00:00Z",
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("GET");
    expect(call.path).toBe("/gateway/servicediscovery/api/v2/agents/agent-1/traffic/edges/edge-1/buckets");
    expect(call.params.environmentIdentifier).toBe("env-1");
    expect(call.params.from).toBe("2026-11-19T00:00:00Z");
    expect(call.params.to).toBe("2026-11-20T00:00:00Z");
    expect(result).toEqual({ items: [bucket], total: 1 });
  });

  it("omits the window so the server defaults to the last 24 hours", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ items: [], correlationID: "c" });
    await registry.dispatchExecute(makeClient(mockRequest), "discovered_service", "list_buckets", {
      org_id: "o",
      project_id: "p",
      agent_identity: "agent-1",
      environment_id: "env-1",
      edge_id: "edge-1",
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.params.from).toBeUndefined();
    expect(call.params.to).toBeUndefined();
  });
});

describe("sdServiceConnectionsExtract", () => {
  it("keeps the source and counts the items", () => {
    expect(sdServiceConnectionsExtract({ source: "connection", items: [edge, edge] })).toEqual({
      source: "connection",
      items: [edge, edge],
      total: 2,
    });
  });

  it("adds a hint when the graph is empty", () => {
    const result = sdServiceConnectionsExtract({ source: "connection" });
    expect(result.items).toEqual([]);
    expect(result.total).toBe(0);
    expect(result._hint).toContain("agent_identity");
  });
});

describe("sdServiceDependenciesExtract", () => {
  it("puts upstream edges before downstream edges", () => {
    const result = sdServiceDependenciesExtract({ upstream: [{ id: "u" }], downstream: [{ id: "d1" }, { id: "d2" }] });
    expect(result.items.map(i => [i.id, i.direction])).toEqual([
      ["u", "upstream"],
      ["d1", "downstream"],
      ["d2", "downstream"],
    ]);
    expect(result).toMatchObject({ total: 3, upstream: 1, downstream: 2 });
  });

  it("handles a missing body", () => {
    expect(sdServiceDependenciesExtract({})).toEqual({ items: [], total: 0, upstream: 0, downstream: 0 });
  });

  it("continues only upstream when downstream is complete", () => {
    const result = sdServiceDependenciesExtract({
      upstream: [{ id: "u" }],
      downstream: [],
      nextUpstreamCursor: "up-1",
    });
    expect(result.nextUpstreamCursor).toBe("up-1");
    expect(result._hint).toContain("downstream is complete");
    expect(result._hint).toContain("direction set to upstream");
    expect(result._hint).toContain("upstream_cursor");
    expect(result._hint).toContain("up-1");
    expect(result._hint).not.toContain("downstream_cursor");
  });

  it("does not mark downstream complete after an upstream-only request", () => {
    const result = sdServiceDependenciesExtract({
      upstream: [{ id: "u" }],
      downstream: [],
      nextUpstreamCursor: "up-1",
    }, { direction: "upstream" });
    expect(result._hint).toContain("downstream was not queried");
    expect(result._hint).not.toContain("downstream is complete");
  });

  it("continues only downstream when upstream is complete", () => {
    const result = sdServiceDependenciesExtract({
      upstream: [],
      downstream: [{ id: "d" }],
      nextDownstreamCursor: "down-1",
    });
    expect(result.nextDownstreamCursor).toBe("down-1");
    expect(result._hint).toContain("upstream is complete");
    expect(result._hint).toContain("direction set to downstream");
    expect(result._hint).toContain("downstream_cursor");
    expect(result._hint).toContain("down-1");
    expect(result._hint).not.toContain("upstream_cursor");
  });

  it("does not mark upstream complete after a downstream-only request", () => {
    const result = sdServiceDependenciesExtract({
      upstream: [],
      downstream: [{ id: "d" }],
      nextDownstreamCursor: "down-1",
    }, { direction: "downstream" });
    expect(result._hint).toContain("upstream was not queried");
    expect(result._hint).not.toContain("upstream is complete");
  });

  it("continues both directions without a direction filter when both have more edges", () => {
    const result = sdServiceDependenciesExtract({
      nextUpstreamCursor: "up-1",
      nextDownstreamCursor: "down-1",
    });
    expect(result._hint).toContain("upstream_cursor");
    expect(result._hint).toContain("downstream_cursor");
    expect(result._hint).not.toContain("direction set");
  });
});

describe("sdTrafficListExtract", () => {
  it("counts the edges and stays quiet under the cap", () => {
    expect(sdTrafficListExtract({ items: [edge] })).toEqual({ items: [edge], total: 1 });
  });

  it("tells the caller how to read the next slice", () => {
    const result = sdTrafficListExtract({ items: [edge], nextCursor: "page-2" });
    expect(result.total).toBe(1);
    expect(result.nextCursor).toBe("page-2");
    expect(result._hint).toContain("cursor");
    expect(result._hint).toContain("page-2");
  });
});

function makeExecuteServer() {
  const tools = new Map<string, { handler: (args: Record<string, unknown>, ctx: unknown) => Promise<ToolResult> }>();
  return {
    server: {
      getClientCapabilities: () => ({}),
      elicitInput: vi.fn(),
    },
    registerTool: vi.fn((
      name: string,
      _schema: unknown,
      handler: (args: Record<string, unknown>, ctx: unknown) => Promise<ToolResult>,
    ) => {
      tools.set(name, { handler });
    }),
    async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
      const tool = tools.get(name);
      if (!tool) throw new Error(`Tool "${name}" not registered`);
      return tool.handler(args, toolHandlerContext());
    },
  };
}

function executeError(result: ToolResult): string {
  const text = result.content[0]?.text ?? "";
  return JSON.parse(text).error as string;
}

describe("harness_execute discovered_service traffic actions", () => {
  it("keeps the agent and project scope on a read, without write confirmation", async () => {
    const config = makeConfig({ HARNESS_READ_ONLY: true });
    const mockRequest = vi.fn().mockResolvedValue({ source: "traffic", items: [edge], correlationID: "c" });
    const server = makeExecuteServer();
    registerExecuteTool(server as never, new Registry(config), makeClient(mockRequest), config);

    const result = await server.call("harness_execute", {
      resource_type: "discovered_service",
      action: "list_connections",
      org_id: "org-explicit",
      project_id: "proj-explicit",
      params: { agent_identity: "agent-1", environment_id: "env-1", limit: 25 },
    });

    expect(result.isError).toBeUndefined();
    const call = mockRequest.mock.calls[0][0];
    expect(call.path).toBe("/gateway/servicediscovery/api/v2/agents/agent-1/discoveredserviceconnections");
    expect(call.params).toMatchObject({
      organizationIdentifier: "org-explicit",
      projectIdentifier: "proj-explicit",
      environmentIdentifier: "env-1",
      limit: 25,
    });
    expect(server.server.elicitInput).not.toHaveBeenCalled();
  });

  it("fills service_id from resource_id and leaves the explicit agent in place", async () => {
    const config = makeConfig({ HARNESS_READ_ONLY: true });
    const mockRequest = vi.fn().mockResolvedValue({ upstream: [], downstream: [], correlationID: "c" });
    const server = makeExecuteServer();
    registerExecuteTool(server as never, new Registry(config), makeClient(mockRequest), config);

    const result = await server.call("harness_execute", {
      resource_type: "discovered_service",
      action: "list_dependencies",
      resource_id: "65f0c0ffee",
      org_id: "org-explicit",
      project_id: "proj-explicit",
      params: { agent_identity: "agent-1", environment_id: "env-1" },
    });

    expect(result.isError).toBeUndefined();
    const call = mockRequest.mock.calls[0][0];
    expect(call.path).toBe(
      "/gateway/servicediscovery/api/v2/agents/agent-1/discoveredservices/65f0c0ffee/dependencies",
    );
    expect(call.params.environmentIdentifier).toBe("env-1");
    expect(call.params.organizationIdentifier).toBe("org-explicit");
  });

  it("forwards a direction-aware asymmetric dependency continuation", async () => {
    const config = makeConfig({ HARNESS_READ_ONLY: true });
    const mockRequest = vi.fn().mockResolvedValue({
      upstream: [edge],
      downstream: [],
      nextUpstreamCursor: "up-2",
      correlationID: "c",
    });
    const server = makeExecuteServer();
    registerExecuteTool(server as never, new Registry(config), makeClient(mockRequest), config);

    const result = await server.call("harness_execute", {
      resource_type: "discovered_service",
      action: "list_dependencies",
      params: {
        agent_identity: "agent-1",
        environment_id: "env-1",
        service_id: "svc-1",
        direction: "upstream",
        upstream_cursor: "up-1",
      },
    });

    expect(result.isError).toBeUndefined();
    expect(mockRequest.mock.calls[0][0].params).toMatchObject({
      direction: "upstream",
      upstreamCursor: "up-1",
    });
    expect(mockRequest.mock.calls[0][0].params.downstreamCursor).toBeUndefined();
    const text = result.content[0]?.text ?? "";
    expect(text).toContain("downstream was not queried");
    expect(text).not.toContain("downstream is complete");
  });

  it("describes completeness only for unfiltered dependency responses", async () => {
    const config = makeConfig({ HARNESS_READ_ONLY: true });
    const server = makeExecuteServer();
    registerDescribeTool(server as never, new Registry(config));

    const result = await server.call("harness_describe", { resource_type: "discovered_service" });

    const text = result.content[0]?.text ?? "";
    expect(text).toContain("In an unfiltered response, a direction without a next cursor is complete");
    expect(text).toContain("was not queried and must not be treated as complete");
    expect(text).not.toContain("A direction without a next cursor is complete. When only one direction");
  });

  it("does not replace an explicit service id or agent when resource_id is also set", async () => {
    const config = makeConfig({ HARNESS_READ_ONLY: true });
    const mockRequest = vi.fn().mockResolvedValue({ upstream: [], downstream: [], correlationID: "c" });
    const server = makeExecuteServer();
    registerExecuteTool(server as never, new Registry(config), makeClient(mockRequest), config);

    const result = await server.call("harness_execute", {
      resource_type: "discovered_service",
      action: "list_dependencies",
      resource_id: "not-the-agent",
      params: { agent_identity: "agent-1", environment_id: "env-1", service_id: "svc-real" },
    });

    expect(result.isError).toBeUndefined();
    expect(mockRequest.mock.calls[0][0].path).toBe(
      "/gateway/servicediscovery/api/v2/agents/agent-1/discoveredservices/svc-real/dependencies",
    );
  });

  it("fills edge_id from resource_id without replacing the agent", async () => {
    const config = makeConfig({ HARNESS_READ_ONLY: true });
    const mockRequest = vi.fn().mockResolvedValue({ items: [], correlationID: "c" });
    const server = makeExecuteServer();
    registerExecuteTool(server as never, new Registry(config), makeClient(mockRequest), config);

    const result = await server.call("harness_execute", {
      resource_type: "discovered_service",
      action: "list_buckets",
      resource_id: "edge-9",
      params: { agent_identity: "agent-1", environment_id: "env-1", edge_id: "" },
    });

    expect(result.isError).toBeUndefined();
    expect(mockRequest.mock.calls[0][0].path).toBe(
      "/gateway/servicediscovery/api/v2/agents/agent-1/traffic/edges/edge-9/buckets",
    );
  });

  it("rejects a blank environment from the public execute tool", async () => {
    const config = makeConfig({ HARNESS_READ_ONLY: true });
    const mockRequest = vi.fn();
    const server = makeExecuteServer();
    registerExecuteTool(server as never, new Registry(config), makeClient(mockRequest), config);

    const result = await server.call("harness_execute", {
      resource_type: "discovered_service",
      action: "list_traffic",
      params: { agent_identity: "agent-1", environment_id: "" },
    });

    expect(result.isError).toBe(true);
    expect(executeError(result)).toContain("environment_id");
    expect(mockRequest).not.toHaveBeenCalled();
  });
});
