/**
 * Generic tool handler tests for all 11 MCP tools.
 *
 * Tests input validation and error handling paths with mocked registry/client.
 * Does not test actual API calls — that's covered by registry dispatch tests.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import YAML from "yaml";
import type { Config } from "../../src/config.js";
import type { HarnessClient } from "../../src/client/harness-client.js";
import type { ToolResult } from "../../src/utils/response-formatter.js";
import { Registry } from "../../src/registry/index.js";
import { HarnessApiError } from "../../src/utils/errors.js";
import { listOutputSchema } from "../../src/tools/output-schemas.js";
import { ACCEPTED_CONFIRMATION, inputShape, toolHandlerContext } from "../helpers/request-context.js";

// Top-level mocks for execution_log tests — must be before any imports that pull these in
vi.mock("../../src/utils/log-resolver.js", () => ({
  resolveLogContent: vi.fn().mockResolvedValue("[2026-03-09T17:01:23Z] info: mvn clean install\n[2026-03-09T17:01:45Z] error: BUILD FAILURE"),
  resolveLogDownloadUrl: vi.fn().mockResolvedValue("https://storage.example.com/logs.zip?signed=1"),
}));
vi.mock("../../src/utils/log-prefix.js", () => ({
  buildLogPrefixFromExecution: vi.fn().mockResolvedValue({
    prefix: "acct1/pipeline/my-pipe/42/-exec-123",
  }),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    HARNESS_API_KEY: "pat.test.abc.xyz",
    HARNESS_ACCOUNT_ID: "test-account",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_ORG: "default",
    HARNESS_PROJECT: "test-project",
    HARNESS_API_TIMEOUT_MS: 30000,
    HARNESS_MAX_RETRIES: 3,
    LOG_LEVEL: "info",
    HARNESS_SCHEMA_MODE: "full",
    ...overrides,
  };
}

function makeClient(requestFn?: (...args: unknown[]) => unknown): HarnessClient {
  return {
    request: requestFn ?? vi.fn().mockResolvedValue({}),
    account: "test-account",
  } as unknown as HarnessClient;
}

/** Minimal McpServer stub that captures registered tools. */
function makeMcpServer(elicitAction: "accept" | "decline" | "cancel" | "none" = "accept") {
  const tools = new Map<string, { schema: unknown; handler: (...args: unknown[]) => Promise<ToolResult> }>();
  return {
    server: {
      getClientCapabilities: () => ({ elicitation: { form: {} } }),
      elicitInput: vi.fn().mockResolvedValue(
        elicitAction === "accept" ? { action: elicitAction, content: { confirm: true } } : { action: elicitAction },
      ),
    },
    registerTool: vi.fn((name: string, schema: unknown, handler: (...args: unknown[]) => Promise<ToolResult>) => {
      tools.set(name, { schema, handler });
    }),
    _tools: tools,
    /** Invoke a registered tool handler by name. */
    async call(name: string, args: Record<string, unknown>, extra?: Record<string, unknown>): Promise<ToolResult> {
      const tool = tools.get(name);
      if (!tool) throw new Error(`Tool "${name}" not registered`);
      const confirmation = elicitAction === "none"
        ? undefined
        : elicitAction === "accept"
          ? ACCEPTED_CONFIRMATION
          : { action: elicitAction };
      const defaultExtra = toolHandlerContext(new AbortController().signal, confirmation);
      return tool.handler(args, { ...defaultExtra, ...extra }) as Promise<ToolResult>;
    },
    /** Return the registration schema for assertions about agent-facing metadata. */
    schema(name: string): unknown {
      const tool = tools.get(name);
      if (!tool) throw new Error(`Tool "${name}" not registered`);
      const registered = tool.schema as { inputSchema?: Record<string, unknown> | { shape: Record<string, unknown> } };
      if (registered?.inputSchema) {
        return { ...registered, inputSchema: inputShape(registered as { inputSchema: Record<string, unknown> }) };
      }
      return tool.schema;
    },
  } as any;
}

function parseResult(result: ToolResult): unknown {
  return JSON.parse(result.content[0]!.text);
}

function confirmationMessage(result: unknown): string {
  const requests = (result as { inputRequests?: { confirm?: { params?: { message?: string } } } }).inputRequests;
  return requests?.confirm?.params?.message ?? "";
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("harness_list", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let registry: Registry;
  let client: HarnessClient;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer();
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pipelines" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { content: [{ identifier: "p1" }], totalElements: 1 } });
    client = makeClient(mockRequest);
    const { registerListTool } = await import("../../src/tools/harness-list.js");
    registerListTool(server, registry, client);
  });

  it("returns error when resource_type is missing", async () => {
    const result = await server.call("harness_list", {});
    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("resource_type is required") });
  });

  it("returns error for unknown resource_type", async () => {
    const result = await server.call("harness_list", { resource_type: "nonexistent" });
    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("Unknown resource_type") });
  });

  it("rejects the same key in params and filters with different values", async () => {
    const result = await server.call("harness_list", {
      resource_type: "pipeline",
      params: { pipeline_id: "a" },
      filters: { pipeline_id: "b" },
    });
    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({
      error: expect.stringContaining('"pipeline_id" is set in both params and filters'),
    });
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("allows the same key in params and filters when the values match", async () => {
    const result = await server.call("harness_list", {
      resource_type: "pipeline",
      params: { search_term: "a" },
      filters: { search_term: "a" },
    });
    expect(result.isError).toBeUndefined();
  });

  it("allows equal array and object values in params and filters", async () => {
    const result = await server.call("harness_list", {
      resource_type: "pipeline",
      params: { tags: ["backend", "api"], meta: { team: { name: "a" } } },
      filters: { tags: ["backend", "api"], meta: { team: { name: "a" } } },
    });
    expect(result.isError).toBeUndefined();
  });

  it("rejects differing array and object values in params and filters", async () => {
    for (const [fromParams, fromFilters] of [
      [["backend"], ["frontend"]],
      [["backend"], ["backend", "api"]],
      [{ team: "a" }, { team: "b" }],
    ]) {
      const result = await server.call("harness_list", {
        resource_type: "pipeline",
        params: { tags: fromParams },
        filters: { tags: fromFilters },
      });
      expect(result.isError).toBe(true);
      expect(parseResult(result)).toMatchObject({
        error: expect.stringContaining('"tags" is set in both params and filters'),
      });
    }
  });

  it("returns results for valid resource_type", async () => {
    const result = await server.call("harness_list", { resource_type: "pipeline" });
    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { items: unknown[]; total: number };
    expect(data.items).toBeDefined();
  });

  it("returns schema-valid structured content for passthrough list responses", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "repositories" }));
    mockRequest = vi.fn().mockResolvedValue({ content: [{ identifier: "repo-1" }], totalElements: 1 });
    client = makeClient(mockRequest);
    const repositoryServer = makeMcpServer();
    const { registerListTool } = await import("../../src/tools/harness-list.js");
    registerListTool(repositoryServer, registry, client);

    const result = await repositoryServer.call("harness_list", { resource_type: "repository" });

    expect(result.isError).toBeUndefined();
    expect(listOutputSchema.safeParse(result.structuredContent).success).toBe(true);
  });

  it("wraps top-level array list responses so output schema validation can run", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "repositories" }));
    mockRequest = vi.fn().mockResolvedValue([{ identifier: "repo-1" }]);
    client = makeClient(mockRequest);
    const repositoryServer = makeMcpServer();
    const { registerListTool } = await import("../../src/tools/harness-list.js");
    registerListTool(repositoryServer, registry, client);

    const result = await repositoryServer.call("harness_list", { resource_type: "repository" });

    expect(result.isError).toBeUndefined();
    expect(parseResult(result)).toMatchObject({ items: [{ identifier: "repo-1" }] });
    expect(listOutputSchema.safeParse(result.structuredContent).success).toBe(true);
  });

  it("documents resource_scope in the registered input schema", () => {
    const schema = server.schema("harness_list") as {
      inputSchema: { resource_scope?: { description?: string | null } };
    };
    expect(schema.inputSchema.resource_scope?.description).toContain("do not use account to skip a known org/project");
  });

  it("uses account scope from account-level connector URLs instead of config defaults", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "connectors" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { content: [], totalElements: 0 } });
    client = makeClient(mockRequest);
    const connectorServer = makeMcpServer();
    const { registerListTool } = await import("../../src/tools/harness-list.js");
    registerListTool(connectorServer, registry, client);

    const result = await connectorServer.call("harness_list", {
      url: "https://app.harness.io/ng/account/test-account/all/settings/connectors",
    });

    expect(result.isError).toBeUndefined();
    const call = mockRequest.mock.calls[0]![0] as { params: Record<string, unknown> };
    expect(call.params.orgIdentifier).toBeUndefined();
    expect(call.params.projectIdentifier).toBeUndefined();
  });

  it("propagates user-fixable API errors as errorResult", async () => {
    mockRequest.mockRejectedValueOnce(new HarnessApiError("Not found", 404));
    const result = await server.call("harness_list", { resource_type: "pipeline" });
    expect(result.isError).toBe(true);
  });

  it("throws for infrastructure API errors", async () => {
    mockRequest.mockRejectedValueOnce(new HarnessApiError("Server error", 500));
    await expect(server.call("harness_list", { resource_type: "pipeline" })).rejects.toThrow();
  });

  it("preserves Harness-native fme_feature_flag collection totals across pages and compact modes over MCP tools/call", async () => {
    const { McpServer, createMcpHandler, CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY } =
      await import("@modelcontextprotocol/server");
    const { registerListTool } = await import("../../src/tools/harness-list.js");

    const catalog = Array.from({ length: 33 }, (_, idx) => ({
      type: "FEATURE_FLAG",
      id: `00000000-0000-0000-0000-${String(idx).padStart(12, "0")}`,
      name: `flag_${idx}`,
      description: `Flag ${idx}`,
      trafficType: { id: `tt-${idx}`, type: "TRAFFIC_TYPE", name: "user" },
      rolloutStatus: { id: "rs-1", name: "Active" },
    }));

    let mode: "paged" | "zero" | "explicit_total" | "absent_total" | "legacy" = "paged";
    const fmeRequest = vi.fn(async (opts: { path: string; params?: Record<string, unknown> }) => {
      if (mode === "legacy") {
        return {
          objects: [{ id: "split-1", name: "legacy_flag", trafficType: { id: "tt-legacy", name: "user" }, rolloutStatus: { id: "rs-1" } }],
          offset: 0,
          limit: 20,
        };
      }
      if (mode === "zero") {
        return { data: [], totalCount: 0, offset: 0, limit: 10 };
      }
      if (mode === "explicit_total") {
        return { data: [catalog[0]!], total: 17 };
      }
      if (mode === "absent_total") {
        return { data: catalog.slice(0, 4) };
      }
      const offset = Number(opts.params?.offset ?? 0);
      const limit = Number(opts.params?.limit ?? 20);
      return {
        data: catalog.slice(offset, offset + limit),
        totalCount: 33,
        offset,
        limit,
      };
    });

    const fmeRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "feature-flags" }));
    const fmeClient = makeClient(fmeRequest);
    const mcpHandler = createMcpHandler(() => {
      const mcpServer = new McpServer({ name: "fme-list-test", version: "1.0.0" });
      registerListTool(mcpServer, fmeRegistry, fmeClient);
      return mcpServer;
    }, { legacy: "reject" });

    let nextId = 1;
    const callList = async (args: Record<string, unknown>) => {
      const res = await mcpHandler.fetch(
        new Request("http://mcp.local/mcp", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            "MCP-Protocol-Version": "2026-07-28",
            "Mcp-Method": "tools/call",
            "Mcp-Name": "harness_list",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: nextId++,
            method: "tools/call",
            params: {
              name: "harness_list",
              arguments: args,
              _meta: {
                [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
                [CLIENT_INFO_META_KEY]: { name: "test", version: "1.0.0" },
                [CLIENT_CAPABILITIES_META_KEY]: {},
              },
            },
          }),
        }),
      );
      expect(res.status).toBe(200);
      const rpcBody = (await res.json()) as {
        result: { content: Array<{ text: string }>; structuredContent: Record<string, unknown>; isError?: boolean };
      };
      expect(rpcBody.result.isError).toBeUndefined();
      expect(listOutputSchema.safeParse(rpcBody.result.structuredContent).success).toBe(true);
      return rpcBody.result;
    };

    const pageSpecs = [
      { offset: 0, size: 10, count: 10 },
      { offset: 10, size: 10, count: 10 },
      { offset: 0, size: 5, count: 5 },
      { offset: 30, size: 10, count: 3 },
      { offset: 33, size: 10, count: 0 },
    ] as const;

    for (const compact of [true, false]) {
      const seenFirstIds: string[] = [];
      for (const spec of pageSpecs) {
        const out = await callList({
          resource_type: "fme_feature_flag",
          org_id: "acme",
          project_id: "web",
          size: spec.size,
          filters: { offset: spec.offset },
          compact,
        });
        const sc = out.structuredContent as { items: Array<Record<string, unknown>>; total: number; data?: unknown };
        expect(sc.total).toBe(33);
        expect(sc.items).toHaveLength(spec.count);
        expect(sc.data).toBeUndefined();
        expect(JSON.parse(out.content[0]!.text)).toEqual(sc);
        if (spec.count > 0) {
          seenFirstIds.push(String(sc.items[0]!.id));
          expect(sc.items[0]!.trafficTypeId).toBe(`tt-${spec.offset}`);
          if (compact) {
            expect(sc.items[0]!.rolloutStatus).toBeUndefined();
            expect(sc.items[0]!.trafficType).toBeUndefined();
          } else {
            expect(sc.items[0]!.rolloutStatus).toEqual({ id: "rs-1", name: "Active" });
            expect(sc.items[0]!.trafficType).toEqual({ id: `tt-${spec.offset}`, type: "TRAFFIC_TYPE", name: "user" });
          }
        }
      }
      expect(seenFirstIds[0]).not.toBe(seenFirstIds[1]);
      expect(seenFirstIds[1]).not.toBe(seenFirstIds[3]);
    }

    mode = "zero";
    expect((await callList({ resource_type: "fme_feature_flag", org_id: "acme", project_id: "web" })).structuredContent).toEqual({
      items: [],
      total: 0,
    });

    mode = "explicit_total";
    const explicitOut = (await callList({ resource_type: "fme_feature_flag", org_id: "acme", project_id: "web" })).structuredContent as {
      items: unknown[];
      total: number;
    };
    expect(explicitOut.total).toBe(17);
    expect(explicitOut.items).toHaveLength(1);

    mode = "absent_total";
    const absentOut = (await callList({ resource_type: "fme_feature_flag", org_id: "acme", project_id: "web" })).structuredContent as {
      items: unknown[];
      total: number;
    };
    expect(absentOut.total).toBe(4);
    expect(absentOut.items).toHaveLength(4);

    mode = "legacy";
    for (const compact of [true, false]) {
      const legacyOut = (await callList({
        resource_type: "fme_feature_flag",
        filters: { workspace_id: "ws-legacy" },
        compact,
      })).structuredContent as { items: Array<Record<string, unknown>>; objects: Array<Record<string, unknown>>; total: number };
      expect(legacyOut.total).toBe(1);
      expect(legacyOut.items).toHaveLength(1);
      expect(legacyOut.items[0]!.trafficTypeId).toBe("tt-legacy");
      expect(legacyOut.objects).toHaveLength(1);
    }
  });

  it("preserves collection totals, drops raw data, and keeps domain summary fields on fme_feature_flag_definition, fme_segment, and fme_segment_definition", async () => {
    const { McpServer, createMcpHandler, CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY } =
      await import("@modelcontextprotocol/server");
    const { registerListTool } = await import("../../src/tools/harness-list.js");
    const prerequisites = { featureFlags: [{ flagName: "parent", acceptedTreatments: ["on"] }] };
    const fmeRequest = vi.fn(async (opts: { path: string; params?: Record<string, unknown> }) => {
      if (opts.path === "/fme/api/v4/feature-flag-definitions") {
        return {
          data: [
            {
              id: "def-1",
              featureFlag: { id: "ff-1", name: "checkout" },
              environment: { id: "env-prod", name: "Prod" },
              defaultTreatment: "off",
              trafficAllocation: 100,
              isKilled: true,
              prerequisites,
              treatments: [{ name: "on" }, { name: "off" }],
              rules: [{ condition: { combiners: "AND" }, buckets: [{ treatment: "on", size: 100 }] }],
              defaultRule: [{ treatment: "on", size: 100 }],
              openInHarness: "https://app.harness.io/flag/checkout",
            },
          ],
          totalCount: 12,
          offset: Number(opts.params?.offset ?? 0),
          limit: Number(opts.params?.limit ?? 20),
        };
      }
      if (opts.path === "/fme/api/v4/segments") {
        return {
          data: [
            {
              id: "seg-1",
              name: "beta_users",
              segmentType: "STANDARD",
              trafficType: { id: "tt-user", name: "user" },
              status: "ACTIVE",
              owners: [{ id: "u1", type: "USER" }],
              extraInternalField: "dropped-when-compact",
            },
          ],
          totalCount: 9,
          offset: 0,
          limit: 20,
        };
      }
      if (opts.path === "/fme/api/v4/segment-definitions") {
        return {
          data: [
            {
              id: "sd-1",
              segment: { id: "seg-1", name: "beta_users" },
              environment: { id: "env-prod", name: "Prod" },
              segmentType: "STANDARD",
              status: "ACTIVE",
              extraInternalField: "dropped-when-compact",
            },
          ],
          totalCount: 7,
          offset: 0,
          limit: 20,
        };
      }
      throw new Error(`Unexpected path: ${opts.path}`);
    });

    const fmeRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "feature-flags" }));
    const fmeClient = makeClient(fmeRequest);
    const mcpHandler = createMcpHandler(() => {
      const mcpServer = new McpServer({ name: "fme-dep-list-test", version: "1.0.0" });
      registerListTool(mcpServer, fmeRegistry, fmeClient);
      return mcpServer;
    }, { legacy: "reject" });

    let nextId = 1;
    const callList = async (args: Record<string, unknown>) => {
      const res = await mcpHandler.fetch(
        new Request("http://mcp.local/mcp", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            "MCP-Protocol-Version": "2026-07-28",
            "Mcp-Method": "tools/call",
            "Mcp-Name": "harness_list",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: nextId++,
            method: "tools/call",
            params: {
              name: "harness_list",
              arguments: { org_id: "acme", project_id: "web", ...args },
              _meta: {
                [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
                [CLIENT_INFO_META_KEY]: { name: "test", version: "1.0.0" },
                [CLIENT_CAPABILITIES_META_KEY]: {},
              },
            },
          }),
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { result: { structuredContent: Record<string, unknown>; isError?: boolean } };
      expect(body.result.isError).toBeUndefined();
      return body.result.structuredContent as { items: Array<Record<string, unknown>>; total: number; data?: unknown };
    };

    const defCompact = await callList({
      resource_type: "fme_feature_flag_definition",
      size: 1,
      filters: { feature_flag_name: "checkout" },
      compact: true,
    });
    expect(defCompact.total).toBe(12);
    expect(defCompact.data).toBeUndefined();
    expect(defCompact.items[0]).toMatchObject({
      id: "def-1",
      environment: { id: "env-prod", name: "Prod" },
      defaultTreatment: "off",
      isKilled: true,
      prerequisites,
      openInHarness: "https://app.harness.io/flag/checkout",
    });
    expect(defCompact.items[0]!.rules).toBeUndefined();
    expect(defCompact.items[0]!.treatments).toBeUndefined();

    const defFull = await callList({
      resource_type: "fme_feature_flag_definition",
      size: 1,
      filters: { feature_flag_name: "checkout" },
      compact: false,
    });
    expect(defFull.total).toBe(12);
    expect(defFull.data).toBeUndefined();
    expect(defFull.items[0]!.prerequisites).toEqual(prerequisites);
    expect(defFull.items[0]!.rules).toBeDefined();
    expect(defFull.items[0]!.treatments).toBeDefined();

    const segCompact = await callList({
      resource_type: "fme_segment",
      filters: { segment_type: "STANDARD" },
      compact: true,
    });
    expect(segCompact.total).toBe(9);
    expect(segCompact.data).toBeUndefined();
    expect(segCompact.items[0]).toMatchObject({
      id: "seg-1",
      name: "beta_users",
      segmentType: "STANDARD",
      trafficType: { id: "tt-user", name: "user" },
      status: "ACTIVE",
    });
    expect(segCompact.items[0]!.extraInternalField).toBeUndefined();

    const segDefCompact = await callList({
      resource_type: "fme_segment_definition",
      filters: { environment_id: "env-prod" },
      compact: true,
    });
    expect(segDefCompact.total).toBe(7);
    expect(segDefCompact.data).toBeUndefined();
    expect(segDefCompact.items[0]).toMatchObject({
      id: "sd-1",
      segment: { id: "seg-1", name: "beta_users" },
      environment: { id: "env-prod", name: "Prod" },
      segmentType: "STANDARD",
      status: "ACTIVE",
    });
    expect(segDefCompact.items[0]!.extraInternalField).toBeUndefined();
  });
});

describe("harness_get", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let registry: Registry;
  let client: HarnessClient;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer();
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pipelines" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { identifier: "my-pipeline" } });
    client = makeClient(mockRequest);
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    registerGetTool(server, registry, client);
  });

  it("returns error when resource_type is missing", async () => {
    const result = await server.call("harness_get", {});
    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("resource_type is required") });
  });

  it("returns error for unknown resource_type", async () => {
    const result = await server.call("harness_get", { resource_type: "nonexistent" });
    expect(result.isError).toBe(true);
  });

  it("returns data for valid resource_type and id", async () => {
    const result = await server.call("harness_get", { resource_type: "pipeline", resource_id: "my-pipeline" });
    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { identifier: string };
    expect(data.identifier).toBe("my-pipeline");
  });

  it("fetches and projects the v1 runtime input template", async () => {
    mockRequest.mockResolvedValueOnce({
      inputs: {},
      template_yaml: "pipeline:\n  clone:\n    ref:\n      name: \"${{ inputs.branch }}\"\n",
      resolved_yaml: "pipeline:\n  inputs:\n    branch:\n      type: string\n      default: main\n",
      has_input_sets: false,
      modules: ["ci"],
    });

    const result = await server.call("harness_get", {
      resource_type: "runtime_input_template_v1",
      resource_id: "my-pipeline",
      params: {
        branch_name: "feature/my-fix",
        connector_ref: "account.git",
        repo_name: "my-repo",
      },
    });

    expect(result.isError).toBeUndefined();
    expect(parseResult(result)).toMatchObject({
      template_yaml: expect.stringContaining("${{ inputs.branch }}"),
      resolved_yaml: expect.stringContaining("branch:"),
      modules: ["ci"],
      _hint: expect.stringContaining("${{ inputs.* }}"),
    });
    expect(mockRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        path: "/v1/orgs/default/projects/test-project/pipelines/my-pipeline/inputs",
        params: expect.objectContaining({
          branch_name: "feature/my-fix",
          connector_ref: "account.git",
          repo_name: "my-repo",
        }),
        body: { stage_ids: [] },
        headerBasedScoping: true,
      }),
    );
  });

  it("documents resource_scope in the registered input schema", () => {
    const schema = server.schema("harness_get") as {
      inputSchema: { resource_scope?: { description?: string | null } };
    };
    expect(schema.inputSchema.resource_scope?.description).toContain("do not use account to skip a known org/project");
  });

  it("propagates 404 as errorResult", async () => {
    mockRequest.mockRejectedValueOnce(new HarnessApiError("Not found", 404));
    const result = await server.call("harness_get", { resource_type: "pipeline", resource_id: "missing" });
    expect(result.isError).toBe(true);
  });

  it("maps global=true to global templates account for template get", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { identifier: "helmDeployAction" } });
    client = makeClient(mockRequest);
    const templateServer = makeMcpServer();
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    registerGetTool(templateServer, registry, client);

    const result = await templateServer.call("harness_get", {
      resource_type: "template",
      resource_id: "helmDeployAction",
      params: { version_label: "1.0.8", global: true },
    });

    expect(result.isError).toBeUndefined();
    const call = mockRequest.mock.calls[0]![0] as { params: Record<string, unknown>; path: string };
    expect(call.path).toBe("/template/api/templates/helmDeployAction");
    expect(call.params.accountIdentifier).toBe("__GLOBAL_TEMPLATES_ACCOUNT_ID__");
    expect(call.params.versionLabel).toBe("1.0.8");
  });

  it("does not infer resource_scope for account APIs with org/project UI URLs", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "feature-flags" }));
    mockRequest = vi.fn().mockResolvedValue({ id: "my_flag" });
    client = makeClient(mockRequest);
    const fmeServer = makeMcpServer();
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    registerGetTool(fmeServer, registry, client);

    const result = await fmeServer.call("harness_get", {
      url: "https://app.harness.io/ng/account/abc123/cf/orgs/default/projects/myProject/feature-flags/my_flag",
      params: { workspace_id: "workspace-1" },
    });

    expect(result.isError).toBeUndefined();
    const call = mockRequest.mock.calls[0]![0] as { path: string; params: Record<string, unknown> };
    expect(call.path).toBe("/internal/api/v2/splits/ws/workspace-1/my_flag");
    expect(call.params.orgIdentifier).toBeUndefined();
    expect(call.params.projectIdentifier).toBeUndefined();
  });

  it("gets a branch from a files URL with a path when resource_type is branch", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "repositories" }));
    mockRequest = vi.fn().mockResolvedValue({ name: "feature/foo" });
    client = makeClient(mockRequest);
    const repoServer = makeMcpServer();
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    registerGetTool(repoServer, registry, client);

    const result = await repoServer.call("harness_get", {
      resource_type: "branch",
      url: "https://app.harness.io/ng/account/acc/module/code/orgs/o/projects/p/repos/r/files/feature/foo/~/src/index.ts",
    });

    expect(result.isError).toBeUndefined();
    expect(mockRequest).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/code/api/v1/repos/r/branches/feature/foo",
    }));
  });
});

describe("harness_get — execution_inputs", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let registry: Registry;
  let client: HarnessClient;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer();
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pipelines" }));
    mockRequest = vi.fn().mockResolvedValue({
      status: "SUCCESS",
      data: {
        inputSetYaml: "yaml-1",
        inputSetTemplateYaml: "yaml-2",
        resolvedYaml: null,
        inputSetDetails: [{ identifier: "is1", name: "One" }],
        inputSetBranchName: "main",
      },
    });
    client = makeClient(mockRequest);
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    registerGetTool(server, registry, client);
  });

  it("maps resource_id to execution_id and returns the projected response shape", async () => {
    const result = await server.call("harness_get", {
      resource_type: "execution_inputs",
      resource_id: "exec-abc123",
    });

    expect(result.isError).toBeUndefined();
    expect(parseResult(result)).toEqual({
      executionId: "exec-abc123",
      inputSetYaml: "yaml-1",
      inputSetTemplateYaml: "yaml-2",
      resolvedYaml: null,
      inputSetDetails: [{ identifier: "is1", name: "One" }],
      inputSetBranchName: "main",
    });

    expect(mockRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GET",
        path: "/pipeline/api/pipelines/execution/exec-abc123/inputsetV2",
      }),
    );
  });

  it("passes org/project scope and expression params through the public harness_get contract", async () => {
    const result = await server.call("harness_get", {
      resource_type: "execution_inputs",
      resource_id: "exec-abc123",
      org_id: "AI_Devops",
      project_id: "Sanity",
      params: {
        resolve_expressions: true,
        resolve_expressions_type: "RESOLVE_ALL_EXPRESSIONS",
      },
    });

    expect(result.isError).toBeUndefined();
    const call = mockRequest.mock.calls[0]![0] as { params?: Record<string, unknown> };
    expect(call.params).toEqual(
      expect.objectContaining({
        orgIdentifier: "AI_Devops",
        projectIdentifier: "Sanity",
        resolveExpressions: true,
        resolveExpressionsType: "RESOLVE_ALL_EXPRESSIONS",
      }),
    );
  });

  it("omits expression resolution params when not provided", async () => {
    const result = await server.call("harness_get", {
      resource_type: "execution_inputs",
      resource_id: "exec-abc123",
    });

    expect(result.isError).toBeUndefined();
    const call = mockRequest.mock.calls[0]![0] as { params?: Record<string, unknown> };
    expect(call.params).not.toHaveProperty("resolveExpressions");
    expect(call.params).not.toHaveProperty("resolveExpressionsType");
  });

  it("fails at registry dispatch when execution_id is missing", async () => {
    const result = await server.call("harness_get", {
      resource_type: "execution_inputs",
    });

    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({
      error: expect.stringContaining('Missing required field "execution_id" for execution_inputs'),
    });
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("is allowed in read-only mode because the get operation is read-risk", async () => {
    const roServer = makeMcpServer();
    const roRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pipelines", HARNESS_READ_ONLY: true }));
    const roRequest = vi.fn().mockResolvedValue({
      status: "SUCCESS",
      data: { inputSetYaml: "yaml-1", inputSetDetails: [] },
    });
    const roClient = makeClient(roRequest);
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    registerGetTool(roServer, roRegistry, roClient);

    const result = await roServer.call("harness_get", {
      resource_type: "execution_inputs",
      resource_id: "exec-readonly",
    });

    expect(result.isError).toBeUndefined();
    expect(roRequest).toHaveBeenCalledOnce();
  });
});

describe("harness_get — execution_log", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let registry: Registry;
  let client: HarnessClient;
  let mockRequest: ReturnType<typeof vi.fn>;
  let resolveLogContentMock: ReturnType<typeof vi.fn>;
  let resolveLogDownloadUrlMock: ReturnType<typeof vi.fn>;
  let buildLogPrefixMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    const logResolver = await import("../../src/utils/log-resolver.js");
    const logPrefix = await import("../../src/utils/log-prefix.js");

    resolveLogContentMock = logResolver.resolveLogContent as ReturnType<typeof vi.fn>;
    resolveLogDownloadUrlMock = logResolver.resolveLogDownloadUrl as ReturnType<typeof vi.fn>;
    buildLogPrefixMock = logPrefix.buildLogPrefixFromExecution as ReturnType<typeof vi.fn>;

    // Reset to default behavior each test
    resolveLogContentMock.mockReset().mockResolvedValue("[2026-03-09T17:01:23Z] info: mvn clean install\n[2026-03-09T17:01:45Z] error: BUILD FAILURE");
    resolveLogDownloadUrlMock.mockReset().mockResolvedValue("https://storage.example.com/logs.zip?signed=1");
    buildLogPrefixMock.mockReset().mockResolvedValue({
      prefix: "acct1/pipeline/my-pipe/42/-exec-123",
    });

    server = makeMcpServer();
    // Include both pipelines (for execution) and logs (for execution_log)
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pipelines,logs" }));
    mockRequest = vi.fn().mockResolvedValue({ data: {} });
    client = makeClient(mockRequest);
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    registerGetTool(server, registry, client);
  });

  it("resolves log content when prefix is provided explicitly via params", async () => {
    const result = await server.call("harness_get", {
      resource_type: "execution_log",
      params: { prefix: "acct1/pipeline/my-pipe/42/-exec-123" },
    });
    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { log_content: string };
    expect(data.log_content).toContain("mvn clean install");
    expect(data.log_content).toContain("BUILD FAILURE");
    expect(resolveLogContentMock).toHaveBeenCalledWith(
      client,
      "acct1/pipeline/my-pipe/42/-exec-123",
      { commandUnitNames: undefined },
    );
    expect(buildLogPrefixMock).not.toHaveBeenCalled();
  });

  it("returns download URL when return_download_url is true", async () => {
    const result = await server.call("harness_get", {
      resource_type: "execution_log",
      params: {
        prefix: "acct1/pipeline/my-pipe/42/-exec-123",
        return_download_url: true,
      },
    });
    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { download_url: string };
    expect(data.download_url).toBe("https://storage.example.com/logs.zip?signed=1");
    expect(resolveLogDownloadUrlMock).toHaveBeenCalledWith(client, "acct1/pipeline/my-pipe/42/-exec-123");
    expect(resolveLogContentMock).not.toHaveBeenCalled();
  });

  it("maps resource_id to execution_id and auto-builds prefix", async () => {
    const result = await server.call("harness_get", {
      resource_type: "execution_log",
      resource_id: "exec-123",
      params: { step_id: "step-1" },
    });
    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { log_content: string };
    expect(data.log_content).toContain("BUILD FAILURE");
    expect(buildLogPrefixMock).toHaveBeenCalledWith(
      client,
      registry,
      "exec-123",
      expect.objectContaining({ execution_id: "exec-123" }),
    );
    expect(resolveLogContentMock).toHaveBeenCalledWith(
      client,
      "acct1/pipeline/my-pipe/42/-exec-123",
      { commandUnitNames: undefined },
    );
  });

  it("auto-builds prefix from execution_id when provided in params", async () => {
    const result = await server.call("harness_get", {
      resource_type: "execution_log",
      params: { execution_id: "exec-123", step_id: "step-1" },
    });
    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { log_content: string };
    expect(data.log_content).toContain("BUILD FAILURE");
    expect(buildLogPrefixMock).toHaveBeenCalledWith(
      client,
      registry,
      "exec-123",
      expect.objectContaining({ resource_type: "execution_log" }),
    );
    expect(resolveLogContentMock).toHaveBeenCalledWith(
      client,
      "acct1/pipeline/my-pipe/42/-exec-123",
      { commandUnitNames: undefined },
    );
  });

  it("forwards unitProgresses commandUnitNames from graph resolution", async () => {
    buildLogPrefixMock.mockResolvedValueOnce({
      prefix: "acct1/pipeline/my-pipe/42/-exec-123",
      commandUnitNames: ["Initialize", "Execute"],
    });
    const result = await server.call("harness_get", {
      resource_type: "execution_log",
      params: { execution_id: "exec-123", step_id: "step-1" },
    });
    expect(result.isError).toBeUndefined();
    expect(resolveLogContentMock).toHaveBeenCalledWith(
      client,
      "acct1/pipeline/my-pipe/42/-exec-123",
      { commandUnitNames: ["Initialize", "Execute"] },
    );
  });

  it("forwards exact logKeys from graph resolution", async () => {
    buildLogPrefixMock.mockResolvedValueOnce({
      prefix: "acct1/steps/helm",
      logKeys: ["acct1/steps/helm-commandUnit:Fetch Files", "acct1/steps/helm-commandUnit:Install / Upgrade"],
    });
    const result = await server.call("harness_get", {
      resource_type: "execution_log",
      params: { execution_id: "exec-123", step_id: "helm" },
    });
    expect(result.isError).toBeUndefined();
    expect(resolveLogContentMock).toHaveBeenCalledWith(
      client,
      "acct1/steps/helm",
      {
        commandUnitNames: undefined,
        logKeys: ["acct1/steps/helm-commandUnit:Fetch Files", "acct1/steps/helm-commandUnit:Install / Upgrade"],
      },
    );
  });

  it("does not override explicit execution_id with resource_id", async () => {
    const result = await server.call("harness_get", {
      resource_type: "execution_log",
      resource_id: "ignored-id",
      params: { execution_id: "exec-456" },
    });
    expect(result.isError).toBeUndefined();
    expect(buildLogPrefixMock).toHaveBeenCalledWith(
      client,
      registry,
      "exec-456",
      expect.objectContaining({ execution_id: "exec-456" }),
    );
  });

  it("passes step query params from the Harness URL into log prefix resolution", async () => {
    const result = await server.call("harness_get", {
      resource_type: "execution_log",
      url: "https://app.harness.io/ng/account/acc123/module/ci/orgs/test_org/projects/test_project/pipelines/sample_pipeline/executions/exec_123/pipeline?step=step_uuid_123&stage=stage_uuid_456&stageExecId=stage_exec_456",
    });
    expect(result.isError).toBeUndefined();
    expect(buildLogPrefixMock).toHaveBeenCalledWith(
      client,
      registry,
      "exec_123",
      expect.objectContaining({
        step_id: "step_uuid_123",
        stage_id: "stage_uuid_456",
        stage_execution_id: "stage_exec_456",
      }),
    );
  });

  it("returns error when neither prefix nor execution_id provided", async () => {
    const result = await server.call("harness_get", {
      resource_type: "execution_log",
    });
    expect(result.isError).toBe(true);
    const data = parseResult(result) as { error: string };
    expect(data.error).toContain("prefix or execution_id is required");
  });

  it("falls back to the zip download URL when execution_id has no step_id", async () => {
    const result = await server.call("harness_get", {
      resource_type: "execution_log",
      params: { execution_id: "exec-123", stage_id: "deploy" },
    });
    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { download_url: string; note: string };
    expect(data.download_url).toBe("https://storage.example.com/logs.zip?signed=1");
    expect(data.note).toContain("step_id");
    expect(resolveLogDownloadUrlMock).toHaveBeenCalledWith(client, "acct1/pipeline/my-pipe/42/-exec-123");
    expect(resolveLogContentMock).not.toHaveBeenCalled();
  });

  it("omits the fallback note when return_download_url is true without step_id", async () => {
    const result = await server.call("harness_get", {
      resource_type: "execution_log",
      return_download_url: true,
      params: { execution_id: "exec-123" },
    });
    const data = parseResult(result) as Record<string, unknown>;
    expect(data).toEqual({ download_url: "https://storage.example.com/logs.zip?signed=1" });
  });

  it("returns errorResult when resolveLogContent throws", async () => {
    resolveLogContentMock.mockRejectedValueOnce(new Error("Log blob not ready after 3 attempts (status: queued)"));
    const result = await server.call("harness_get", {
      resource_type: "execution_log",
      resource_id: "some-exec-id",
      params: { step_id: "step-1" },
    });
    expect(result.isError).toBe(true);
    const data = parseResult(result) as { error: string };
    expect(data.error).toContain("not ready after 3 attempts");
    expect(data.error).toContain("harness_diagnose");
  });

  it("returns errorResult when buildLogPrefixFromExecution throws", async () => {
    buildLogPrefixMock.mockRejectedValueOnce(new Error("Could not extract pipelineIdentifier/runSequence"));
    const result = await server.call("harness_get", {
      resource_type: "execution_log",
      resource_id: "bad-exec-id",
    });
    expect(result.isError).toBe(true);
    const data = parseResult(result) as { error: string };
    expect(data.error).toContain("pipelineIdentifier/runSequence");
  });

  it("prefers explicit prefix over resource_id when both are given", async () => {
    const result = await server.call("harness_get", {
      resource_type: "execution_log",
      resource_id: "some-exec-id",
      params: { prefix: "explicit/log/prefix/key" },
    });
    expect(result.isError).toBeUndefined();
    // Should use the explicit prefix directly, not buildLogPrefix
    expect(resolveLogContentMock).toHaveBeenCalledWith(
      client,
      "explicit/log/prefix/key",
      { commandUnitNames: undefined },
    );
    expect(buildLogPrefixMock).not.toHaveBeenCalled();
  });

  it("does not map resource_id to prefix field for other resource types", async () => {
    // Regression: ensure execution_log special-casing doesn't affect pipeline gets
    mockRequest.mockResolvedValueOnce({ data: { identifier: "my-pipeline" } });
    const result = await server.call("harness_get", {
      resource_type: "pipeline",
      resource_id: "my-pipeline",
    });
    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { identifier: string };
    expect(data.identifier).toBe("my-pipeline");
  });

  it("forwards step_id and stage_id from URL to buildLogPrefixFromExecution", async () => {
    const result = await server.call("harness_get", {
      resource_type: "execution_log",
      url: "https://app.harness.io/ng/account/acc1/module/ci/orgs/org1/projects/proj1/pipelines/pipe1/executions/exec-xyz/pipeline?step=nodeExec123&stageExecId=stageExec456",
    });
    expect(result.isError).toBeUndefined();
    expect(buildLogPrefixMock).toHaveBeenCalledWith(
      client,
      registry,
      "exec-xyz",
      expect.objectContaining({
        step_id: "nodeExec123",
        stage_execution_id: "stageExec456",
        execution_id: "exec-xyz",
      }),
    );
  });
});

describe("harness_create", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let registry: Registry;
  let client: HarnessClient;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer("accept");
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pipelines" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { identifier: "new-pipe" } });
    client = makeClient(mockRequest);
    const { registerCreateTool } = await import("../../src/tools/harness-create.js");
    registerCreateTool(server, registry, client, makeConfig());
  });

  it("keeps optional input descriptions visible in the registered schema", () => {
    const schema = server.schema("harness_create") as {
      inputSchema: {
        url?: { description?: string | null };
        org_id?: { description?: string | null };
        project_id?: { description?: string | null };
        confirm?: { description?: string | null };
        params?: { description?: string | null };
      };
    };

    expect(schema.inputSchema.url?.description).toContain("supported resource_scope");
    expect(schema.inputSchema.org_id?.description).toContain("Organization identifier");
    expect(schema.inputSchema.project_id?.description).toContain("Project identifier");
    expect(schema.inputSchema.confirm?.description).toContain("Set to true");
    expect(schema.inputSchema.params?.description).toContain("Additional parameters");
  });

  it("returns error for resource with no create operation", async () => {
    // execution only supports list/get, not create
    const fullRegistry = new Registry(makeConfig());
    const fullServer = makeMcpServer("accept");
    const { registerCreateTool } = await import("../../src/tools/harness-create.js");
    registerCreateTool(fullServer, fullRegistry, client, makeConfig());

    const result = await fullServer.call("harness_create", {
      resource_type: "execution",
      body: { name: "test" },
    });
    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("does not support") });
  });

  it("does not surface elicitation prompt for low_write create even when client declines", async () => {
    // pipeline.create is low_write — confirmation is gated on
    // requiresConfirmation(risk) which kicks in at medium_write. The
    // simulated decline below should be ignored entirely (elicitInput
    // is never called).
    const declineServer = makeMcpServer("decline");
    const { registerCreateTool } = await import("../../src/tools/harness-create.js");
    registerCreateTool(declineServer, registry, client, makeConfig());

    const result = await declineServer.call("harness_create", {
      resource_type: "pipeline",
      body: { pipeline: { name: "Test", identifier: "test", stages: [] } },
    });
    expect(result.isError).toBeUndefined();
  });

  it("creates resource when user confirms", async () => {
    const result = await server.call("harness_create", {
      resource_type: "pipeline",
      body: { yamlPipeline: "pipeline:\n  name: Test" },
    });
    expect(result.isError).toBeUndefined();
    expect(mockRequest).toHaveBeenCalledOnce();
  });

  it("passes git params as query parameters for remote pipeline create", async () => {
    const result = await server.call("harness_create", {
      resource_type: "pipeline",
      body: { yamlPipeline: "pipeline:\n  name: Remote Pipe\n  identifier: remote_pipe" },
      params: {
        store_type: "REMOTE",
        connector_ref: "my_github",
        repo_name: "my-repo",
        branch: "main",
        file_path: ".harness/remote-pipe.yaml",
        commit_msg: "Add pipeline via MCP",
      },
    });
    expect(result.isError).toBeUndefined();
    // Verify the request was made with git query params
    const callArgs = mockRequest.mock.calls[0]![0] as { params: Record<string, unknown> };
    expect(callArgs.params.storeType).toBe("REMOTE");
    expect(callArgs.params.connectorRef).toBe("my_github");
    expect(callArgs.params.repoName).toBe("my-repo");
    expect(callArgs.params.branch).toBe("main");
    expect(callArgs.params.filePath).toBe(".harness/remote-pipe.yaml");
    expect(callArgs.params.commitMsg).toBe("Add pipeline via MCP");
    // Verify storeType is propagated to the response (create API doesn't return it)
    const parsed = parseResult(result);
    expect(parsed.storeType).toBe("REMOTE");
    expect(parsed.openInHarness).toContain("storeType=REMOTE");
  });

  it("defaults storeType to INLINE for inline pipeline create", async () => {
    const result = await server.call("harness_create", {
      resource_type: "pipeline",
      body: { yamlPipeline: "pipeline:\n  name: Inline Pipe\n  identifier: inline_pipe" },
    });
    expect(result.isError).toBeUndefined();
    const parsed = parseResult(result);
    // No storeType in query params and API doesn't return one → should be absent
    expect(parsed.storeType).toBeUndefined();
    // Deep link should still work (without storeType query param)
    expect(parsed.openInHarness).toBeDefined();
    expect(parsed.openInHarness).not.toContain("storeType=");
  });

  it("extracts v1 pipeline identifiers from raw YAML id fields", async () => {
    const yaml = [
      "pipeline:",
      "  id: simple_build",
      "  name: Simple Build",
      "  clone:",
      "    enabled: false",
      "  stages: []",
    ].join("\n");

    const result = await server.call("harness_create", {
      resource_type: "pipeline_v1",
      body: yaml,
    });

    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { body: Record<string, unknown> };
    expect(callArgs.body).toMatchObject({
      pipeline_yaml: yaml,
      identifier: "simple_build",
      name: "Simple Build",
      version: "1",
    });
  });

  it("extracts v1 pipeline identifiers from JSON pipeline id fields", async () => {
    const result = await server.call("harness_create", {
      resource_type: "pipeline_v1",
      body: {
        pipeline: {
          id: "json_build",
          name: "JSON Build",
          clone: { enabled: false },
          stages: [],
        },
      },
    });

    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { body: Record<string, unknown> };
    expect(callArgs.body).toMatchObject({
      identifier: "json_build",
      name: "JSON Build",
      version: "1",
    });
    expect(callArgs.body.pipeline_yaml).toContain("id: json_build");
    expect(callArgs.body.pipeline_yaml).not.toContain("identifier:");
  });

  it("coerces JSON-string bodies before dispatch", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "ccm" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { uuid: "category-1" } });
    client = makeClient(mockRequest);
    const ccmServer = makeMcpServer("accept");
    const { registerCreateTool } = await import("../../src/tools/harness-create.js");
    registerCreateTool(ccmServer, registry, client, makeConfig());

    const result = await ccmServer.call("harness_create", {
      resource_type: "cost_category",
      body: JSON.stringify({
        name: "Engineering",
        costTargets: [{ name: "Development", rules: [] }],
      }),
    });

    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { body: Record<string, unknown> };
    expect(callArgs.body).toMatchObject({
      accountId: "test-account",
      name: "Engineering",
    });
  });

  it("uses account scope from account-level connector URLs during create", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "connectors" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { identifier: "account_conn" } });
    client = makeClient(mockRequest);
    const connectorServer = makeMcpServer("accept");
    const { registerCreateTool } = await import("../../src/tools/harness-create.js");
    registerCreateTool(connectorServer, registry, client, makeConfig());

    const result = await connectorServer.call("harness_create", {
      resource_type: "connector",
      url: "https://app.harness.io/ng/account/test-account/all/settings/connectors",
      body: {
        identifier: "account_conn",
        name: "Account Connector",
        type: "Bitbucket",
        spec: {},
      },
    });

    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { params: Record<string, unknown> };
    expect(callArgs.params.orgIdentifier).toBeUndefined();
    expect(callArgs.params.projectIdentifier).toBeUndefined();
  });

  it("uses account scope from account-level File Store URLs during create", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "file_store" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { identifier: "scripts" } });
    client = makeClient(mockRequest);
    const fileStoreServer = makeMcpServer("accept");
    const { registerCreateTool } = await import("../../src/tools/harness-create.js");
    registerCreateTool(fileStoreServer, registry, client, makeConfig());

    const result = await fileStoreServer.call("harness_create", {
      resource_type: "file_store",
      url: "https://app.harness.io/ng/account/test-account/all/settings/file-store",
      body: {
        name: "scripts",
        type: "FOLDER",
        parent_identifier: "Root",
      },
    });

    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { params: Record<string, unknown>; body: FormData };
    expect(callArgs.params.orgIdentifier).toBeUndefined();
    expect(callArgs.params.projectIdentifier).toBeUndefined();
    expect(callArgs.body).toBeInstanceOf(FormData);
  });

  it("redacts File Store upload content from create confirmation prompts", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "file_store" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { identifier: "script-file" } });
    client = makeClient(mockRequest);
    const fileStoreServer = makeMcpServer("none");
    const { registerCreateTool } = await import("../../src/tools/harness-create.js");
    registerCreateTool(fileStoreServer, registry, client, makeConfig());
    const contentBase64 = Buffer.from("sensitive file payload").toString("base64");

    const result = await fileStoreServer.call("harness_create", {
      resource_type: "file_store",
      body: {
        name: "script.sh",
        type: "FILE",
        parent_identifier: "Root",
        content_base64: contentBase64,
      },
    });

    expect(result.isError).toBeUndefined();
    const message = confirmationMessage(result);
    expect(message).toContain("[redacted");
    expect(message).not.toContain(contentBase64);
  });

  it("redacts File Store upload content from JSON-string create confirmation prompts", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "file_store" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { identifier: "script-file" } });
    client = makeClient(mockRequest);
    const fileStoreServer = makeMcpServer("none");
    const { registerCreateTool } = await import("../../src/tools/harness-create.js");
    registerCreateTool(fileStoreServer, registry, client, makeConfig());
    const contentBase64 = Buffer.from("sensitive json body payload").toString("base64");

    const result = await fileStoreServer.call("harness_create", {
      resource_type: "file_store",
      body: JSON.stringify({
        name: "script.sh",
        type: "FILE",
        parent_identifier: "Root",
        content_base64: contentBase64,
      }),
    });

    expect(result.isError).toBeUndefined();
    const message = confirmationMessage(result);
    expect(message).toContain("[redacted");
    expect(message).not.toContain(contentBase64);
  });
});

describe("iacm_workspace create/update via MCP tools", () => {
  const workspaceBody = {
    identifier: "payments-prod",
    name: "Payments Production",
    provider_connector: "account.aws",
    provisioner: "terraform",
    terraform_variables: {},
    environment_variables: {},
  };

  it("harness_create dispatches iacm_workspace and returns projected policy_evaluation", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "iacm" }));
    const mockRequest = vi.fn().mockResolvedValue({
      policy_evaluation: { status: "success" },
      identifier: "payments-prod",
    });
    const client = makeClient(mockRequest);
    const server = makeMcpServer("accept");
    const { registerCreateTool } = await import("../../src/tools/harness-create.js");
    registerCreateTool(server, registry, client, makeConfig({ HARNESS_TOOLSETS: "iacm" }));

    const result = await server.call("harness_create", {
      resource_type: "iacm_workspace",
      org_id: "default",
      project_id: "test-project",
      body: workspaceBody,
    });

    expect(result.isError).toBeUndefined();
    expect(parseResult(result)).toEqual({ policy_evaluation: { status: "success" } });
    const callArgs = mockRequest.mock.calls[0]![0] as {
      method: string;
      path: string;
      body: Record<string, unknown>;
    };
    expect(callArgs.method).toBe("POST");
    expect(callArgs.path).toBe("/iacm/api/orgs/default/projects/test-project/workspaces");
    expect(callArgs.body).toEqual(workspaceBody);
  });

  it("harness_update maps resource_id to workspace_id and projects policy_evaluation", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "iacm" }));
    const mockRequest = vi.fn().mockResolvedValue({
      policy_evaluation: { status: "success" },
      name: "Payments Production",
    });
    const client = makeClient(mockRequest);
    const server = makeMcpServer("accept");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(server, registry, client, makeConfig({ HARNESS_TOOLSETS: "iacm" }));
    const updateBody = { ...workspaceBody };
    delete (updateBody as { identifier?: string }).identifier;

    const result = await server.call("harness_update", {
      resource_type: "iacm_workspace",
      resource_id: "payments-prod",
      org_id: "default",
      project_id: "test-project",
      body: updateBody,
    });

    expect(result.isError).toBeUndefined();
    expect(parseResult(result)).toEqual({ policy_evaluation: { status: "success" } });
    const callArgs = mockRequest.mock.calls[0]![0] as {
      method: string;
      path: string;
      body: Record<string, unknown>;
    };
    expect(callArgs.method).toBe("PUT");
    expect(callArgs.path).toBe(
      "/iacm/api/orgs/default/projects/test-project/workspaces/payments-prod",
    );
    expect(callArgs.body).toEqual(updateBody);
  });

  it("harness_create declines medium_write iacm_workspace without calling the API", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "iacm" }));
    const mockRequest = vi.fn();
    const client = makeClient(mockRequest);
    const declineServer = makeMcpServer("decline");
    const { registerCreateTool } = await import("../../src/tools/harness-create.js");
    registerCreateTool(declineServer, registry, client, makeConfig({ HARNESS_TOOLSETS: "iacm" }));

    const result = await declineServer.call("harness_create", {
      resource_type: "iacm_workspace",
      org_id: "default",
      project_id: "test-project",
      body: workspaceBody,
    });

    expect(result.isError).toBe(true);
    expect(mockRequest).not.toHaveBeenCalled();
  });
});

describe("iacm_variable_set create/update via MCP tools", () => {
  const variableSetBody = {
    identifier: "shared-env",
    name: "Shared Env",
    terraform_variables: {},
    environment_variables: {},
  };

  it("harness_create returns the VariableSet resource for iacm_variable_set", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "iacm" }));
    const mockRequest = vi.fn().mockResolvedValue(variableSetBody);
    const client = makeClient(mockRequest);
    const server = makeMcpServer("accept");
    const { registerCreateTool } = await import("../../src/tools/harness-create.js");
    registerCreateTool(server, registry, client, makeConfig({ HARNESS_TOOLSETS: "iacm" }));

    const result = await server.call("harness_create", {
      resource_type: "iacm_variable_set",
      org_id: "default",
      project_id: "test-project",
      body: variableSetBody,
    });

    expect(result.isError).toBeUndefined();
    expect(parseResult(result)).toEqual(variableSetBody);
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string; body: unknown };
    expect(callArgs.method).toBe("POST");
    expect(callArgs.path).toBe("/iacm/api/orgs/default/projects/test-project/variable-set");
    expect(callArgs.body).toEqual(variableSetBody);
  });

  it("harness_update maps resource_id to variable_set_id", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "iacm" }));
    const mockRequest = vi.fn().mockResolvedValue({
      identifier: "shared-env",
      name: "Shared Env Updated",
    });
    const client = makeClient(mockRequest);
    const server = makeMcpServer("accept");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(server, registry, client, makeConfig({ HARNESS_TOOLSETS: "iacm" }));

    const result = await server.call("harness_update", {
      resource_type: "iacm_variable_set",
      resource_id: "shared-env",
      org_id: "default",
      project_id: "test-project",
      body: {
        name: "Shared Env Updated",
        terraform_variables: {},
        environment_variables: {},
      },
    });

    expect(result.isError).toBeUndefined();
    expect(parseResult(result)).toEqual({
      identifier: "shared-env",
      name: "Shared Env Updated",
    });
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string; body: unknown };
    expect(callArgs.method).toBe("PUT");
    expect(callArgs.path).toBe(
      "/iacm/api/orgs/default/projects/test-project/variable-set/shared-env",
    );
    expect(callArgs.body).toEqual({
      name: "Shared Env Updated",
      terraform_variables: {},
      environment_variables: {},
    });
  });
});

describe("iacm_module create/update via MCP tools", () => {
  const moduleBody = {
    name: "vpc",
    system: "aws",
    repository: "terraform-modules",
    repository_connector: "account.github",
  };

  it("harness_create returns the module resource for iacm_module", async () => {
    const created = { id: "4640", ...moduleBody };
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "iacm" }));
    const mockRequest = vi.fn().mockResolvedValue(created);
    const client = makeClient(mockRequest);
    const server = makeMcpServer("accept");
    const { registerCreateTool } = await import("../../src/tools/harness-create.js");
    registerCreateTool(server, registry, client, makeConfig({ HARNESS_TOOLSETS: "iacm" }));

    const result = await server.call("harness_create", {
      resource_type: "iacm_module",
      org_id: "default",
      project_id: "test-project",
      body: moduleBody,
    });

    expect(result.isError).toBeUndefined();
    expect(parseResult(result)).toEqual(created);
    const callArgs = mockRequest.mock.calls[0]![0] as {
      method: string;
      path: string;
      params?: Record<string, unknown>;
      body: unknown;
    };
    expect(callArgs.method).toBe("POST");
    expect(callArgs.path).toBe("/iacm/api/modules");
    expect(callArgs.params).toMatchObject({
      scope_org: "default",
      scope_project: "test-project",
    });
    expect(callArgs.body).toEqual(moduleBody);
  });

  it("harness_update maps resource_id to module id", async () => {
    const updated = { id: "4640", name: "vpc", system: "aws", description: "updated" };
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "iacm" }));
    const mockRequest = vi.fn().mockResolvedValue(updated);
    const client = makeClient(mockRequest);
    const server = makeMcpServer("accept");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(server, registry, client, makeConfig({ HARNESS_TOOLSETS: "iacm" }));

    const result = await server.call("harness_update", {
      resource_type: "iacm_module",
      resource_id: "4640",
      org_id: "default",
      body: {
        name: "vpc",
        system: "aws",
        description: "updated",
      },
    });

    expect(result.isError).toBeUndefined();
    expect(parseResult(result)).toEqual(updated);
    const callArgs = mockRequest.mock.calls[0]![0] as {
      method: string;
      path: string;
      params?: Record<string, unknown>;
      body: unknown;
    };
    expect(callArgs.method).toBe("PUT");
    expect(callArgs.path).toBe("/iacm/api/modules/4640");
    expect(callArgs.params).toMatchObject({ scope_org: "default" });
    expect(callArgs.body).toEqual({
      name: "vpc",
      system: "aws",
      description: "updated",
    });
  });
});

describe("iacm_provider create/update via MCP tools", () => {
  it("harness_create maps body.type to the provider path segment", async () => {
    const created = { id: "1" };
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "iacm" }));
    const mockRequest = vi.fn().mockResolvedValue(created);
    const client = makeClient(mockRequest);
    const server = makeMcpServer("accept");
    const { registerCreateTool } = await import("../../src/tools/harness-create.js");
    registerCreateTool(server, registry, client, makeConfig({ HARNESS_TOOLSETS: "iacm" }));

    const result = await server.call("harness_create", {
      resource_type: "iacm_provider",
      body: {
        type: "aws",
        description: "AWS provider",
      },
    });

    expect(result.isError).toBeUndefined();
    expect(parseResult(result)).toEqual(created);
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string; body: unknown };
    expect(callArgs.method).toBe("POST");
    expect(callArgs.path).toBe("/iacm/api/providers/aws");
    expect(callArgs.body).toEqual({ description: "AWS provider" });
  });

  it("harness_create creates a managed_infra chaos_loadtest through the real MCP tool-entry path", async () => {
    const created = { identity: "k6managed", name: "k6-managed", managedInfra: true, targetType: "kubernetes" };
    const cfg = makeConfig({ HARNESS_TOOLSETS: "chaos" });
    const registry = new Registry(cfg);
    const mockRequest = vi.fn().mockResolvedValue(created);
    const client = makeClient(mockRequest);
    const server = makeMcpServer("accept");
    const { registerCreateTool } = await import("../../src/tools/harness-create.js");
    registerCreateTool(server, registry, client, cfg);

    const result = await server.call("harness_create", {
      resource_type: "chaos_loadtest",
      body: {
        name: "k6-managed",
        tool_type: "K6",
        managed_infra: true,
        target_url: "https://api.example.com",
        script: "export default function () {}",
      },
    });

    expect(result.isError).toBeUndefined();
    expect(parseResult(result)).toMatchObject({ identity: "k6managed", managedInfra: true });
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string; body: Record<string, unknown> };
    expect(callArgs.method).toBe("POST");
    expect(callArgs.path).toBe("/loadTest/manager/api/v1/load-tests");
    expect(callArgs.body.managedInfra).toBe(true);
    expect(callArgs.body.targetType).toBe("kubernetes");
    expect(callArgs.body.environmentIdentifier).toBeUndefined();
    expect(callArgs.body.infraIdentifier).toBeUndefined();
  });

  it("harness_list retains managedInfra on chaos_loadtest default compact responses and harness_update names cleared infra in the approval prompt", async () => {
    const cfg = makeConfig({ HARNESS_TOOLSETS: "chaos" });
    const registry = new Registry(cfg);
    const mockRequest = vi.fn().mockImplementation(async (opts: { method: string; path: string }) => {
      if (opts.method === "GET" && opts.path === "/loadTest/manager/api/v1/load-tests") {
        return {
          items: [
            {
              identity: "lt-1",
              name: "Managed K6",
              toolType: "K6",
              targetType: "kubernetes",
              managedInfra: true,
              yaml: "a2luZDogTG9hZFRlc3Q=",
              toolConfig: { k6: { mode: "script" } },
            },
          ],
          pagination: { totalItems: 1 },
        };
      }
      if (opts.method === "GET" && opts.path === "/loadTest/manager/api/v1/load-tests/lt-owned") {
        return {
          identity: "lt-owned",
          name: "Owned Locust",
          toolType: "Locust",
          targetType: "machine-chaos-linux",
          managedInfra: false,
          environmentIdentifier: "env91x",
          infraIdentifier: "infra91x",
          serviceReferences: ["svc-checkout"],
        };
      }
      return {};
    });
    const client = makeClient(mockRequest);

    const listServer = makeMcpServer("accept");
    const { registerListTool } = await import("../../src/tools/harness-list.js");
    registerListTool(listServer, registry, client);
    const listOut = parseResult(await listServer.call("harness_list", {
      resource_type: "chaos_loadtest",
      org_id: "o",
      project_id: "p",
    })) as { items: Array<Record<string, unknown>> };
    expect(listOut.items[0]!.managedInfra).toBe(true);
    expect(listOut.items[0]!.yaml).toBeUndefined();
    expect(listOut.items[0]!.toolConfig).toBeUndefined();

    const promptServer = makeMcpServer("none");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(promptServer, registry, client, cfg);
    const prompt = await promptServer.call("harness_update", {
      resource_type: "chaos_loadtest",
      resource_id: "lt-owned",
      org_id: "o",
      project_id: "p",
      body: { managed_infra: true },
    });
    const msg = confirmationMessage(prompt);
    expect(msg).toContain("Switches to Harness-managed Kubernetes infrastructure");
    expect(msg).toContain("environment_id=env91x");
    expect(msg).toContain("infra_id=infra91x");
    expect(msg).toContain("service_references=[svc-checkout]");
    expect(msg).toContain("target_type=machine-chaos-linux -> kubernetes");

    // Non-managed updates keep the byte-for-byte standard prompt with zero prefetch GETs.
    mockRequest.mockClear();
    const normalPrompt = await promptServer.call("harness_update", {
      resource_type: "chaos_loadtest",
      resource_id: "lt-owned",
      org_id: "o",
      project_id: "p",
      body: { description: "new desc" },
    });
    expect(confirmationMessage(normalPrompt)).toBe('Update chaos_loadtest "lt-owned"?\n\n{\n  "description": "new desc"\n}');
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("harness_update creates a provider version when params.version is omitted", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "iacm" }));
    const mockRequest = vi.fn().mockResolvedValue({ status: "SUCCESS", message: "No content" });
    const client = makeClient(mockRequest);
    const server = makeMcpServer("accept");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(server, registry, client, makeConfig({ HARNESS_TOOLSETS: "iacm" }));

    const result = await server.call("harness_update", {
      resource_type: "iacm_provider",
      resource_id: "1",
      body: {
        version: "1.0.0",
        protocol: ["5.0"],
        gpg_key_id: "key-1",
      },
    });

    expect(result.isError).toBeUndefined();
    expect(parseResult(result)).toEqual({ status: "SUCCESS", message: "No content" });
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string; body: unknown };
    expect(callArgs.method).toBe("POST");
    expect(callArgs.path).toBe("/iacm/api/providers/1/version");
    expect(callArgs.body).toEqual({
      version: "1.0.0",
      protocol: ["5.0"],
      gpg_key_id: "key-1",
    });
  });
});

describe("harness_update", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let registry: Registry;
  let client: HarnessClient;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer("accept");
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pipelines" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { identifier: "my-pipe" } });
    client = makeClient(mockRequest);
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(server, registry, client, makeConfig());
  });

  it("returns error for resource with no update operation", async () => {
    const fullRegistry = new Registry(makeConfig());
    const fullServer = makeMcpServer("accept");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(fullServer, fullRegistry, client, makeConfig());

    const result = await fullServer.call("harness_update", {
      resource_type: "execution",
      resource_id: "exec-1",
      body: {},
    });
    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("does not support") });
  });

  it("does not surface elicitation prompt for low_write update even when client declines", async () => {
    // pipeline.update is low_write — confirmation is gated on
    // requiresConfirmation(risk) which kicks in at medium_write.
    const declineServer = makeMcpServer("decline");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(declineServer, registry, client, makeConfig());

    const result = await declineServer.call("harness_update", {
      resource_type: "pipeline",
      resource_id: "my-pipe",
      body: { yamlPipeline: "pipeline:\n  name: Updated" },
      params: { store_type: "INLINE" },
    });
    expect(result.isError).toBeUndefined();
  });

  it("updates resource when confirmed", async () => {
    const result = await server.call("harness_update", {
      resource_type: "pipeline",
      resource_id: "my-pipe",
      body: { yamlPipeline: "pipeline:\n  name: Updated" },
      params: { store_type: "INLINE" },
    });
    expect(result.isError).toBeUndefined();
    expect(mockRequest).toHaveBeenCalledOnce();
  });

  it("coerces JSON-string bodies before dispatch", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "platform" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { identifier: "proj1" } });
    client = makeClient(mockRequest);
    const platformServer = makeMcpServer("accept");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(platformServer, registry, client, makeConfig());

    const result = await platformServer.call("harness_update", {
      resource_type: "project",
      resource_id: "proj1",
      body: JSON.stringify({ name: "Project One", identifier: "proj1" }),
    });

    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { body: { project?: Record<string, unknown> } };
    expect(callArgs.body.project).toMatchObject({
      name: "Project One",
      identifier: "proj1",
    });
  });

  it("updates IDP entities at the configured project scope when only resource_id and kind are provided", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "idp" }));
    mockRequest = vi.fn().mockResolvedValue({ identifier: "boutique-service" });
    client = makeClient(mockRequest);
    const idpServer = makeMcpServer("accept");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(idpServer, registry, client, makeConfig());

    const result = await idpServer.call("harness_update", {
      resource_type: "idp_entity",
      resource_id: "boutique-service",
      params: { kind: "component" },
      body: { yaml: "apiVersion: harness.io/v1\nkind: component\nmetadata:\n  name: boutique-service\nspec: {}" },
    });

    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as {
      path: string;
      params: Record<string, string>;
      body: Record<string, unknown>;
    };
    expect(callArgs.path).toBe("/v1/entities/account.default.test-project/component/boutique-service");
    expect(callArgs.params.orgIdentifier).toBe("default");
    expect(callArgs.params.projectIdentifier).toBe("test-project");
    expect(callArgs.body).toEqual({
      yaml: "apiVersion: harness.io/v1\nkind: component\nmetadata:\n  name: boutique-service\nspec: {}",
    });
  });

  it("rejects raw YAML update bodies whose identifier conflicts with resource_id", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "connectors" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { identifier: "prod_connector" } });
    client = makeClient(mockRequest);
    const connectorServer = makeMcpServer("accept");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(connectorServer, registry, client, makeConfig());

    const result = await connectorServer.call("harness_update", {
      resource_type: "connector",
      resource_id: "dev_connector",
      body: `
connector:
  identifier: prod_connector
  name: Prod Connector
  type: K8sCluster
  spec:
    credential:
      type: InheritFromDelegate
`,
      confirm: true,
    });

    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("Conflicting identifiers") });
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("injects connector identifier into wrapped YAML update bodies when missing", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "connectors" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { connector: { identifier: "dev_connector" } } });
    client = makeClient(mockRequest);
    const connectorServer = makeMcpServer("accept");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(connectorServer, registry, client, makeConfig());

    const result = await connectorServer.call("harness_update", {
      resource_type: "connector",
      resource_id: "dev_connector",
      body: `
connector:
  name: Dev Connector
  type: K8sCluster
  spec:
    credential:
      type: InheritFromDelegate
`,
      confirm: true,
    });

    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { body: { connector?: Record<string, unknown> } };
    expect(callArgs.body.connector).toMatchObject({
      identifier: "dev_connector",
      name: "Dev Connector",
    });
  });

  it("injects environment identifier into unwrapped YAML update bodies when missing", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "environments" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { environment: { identifier: "prod_env" } } });
    client = makeClient(mockRequest);
    const environmentServer = makeMcpServer("accept");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(environmentServer, registry, client, makeConfig());

    const result = await environmentServer.call("harness_update", {
      resource_type: "environment",
      resource_id: "prod_env",
      org_id: "default",
      project_id: "project",
      body: `
environment:
  name: Production
  type: Production
`,
      confirm: true,
    });

    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { body: Record<string, unknown> };
    expect(callArgs.body).toMatchObject({
      identifier: "prod_env",
      name: "Production",
      type: "Production",
    });
    expect(callArgs.body).not.toHaveProperty("environment");
  });

  it("uses account scope from account-level File Store URLs during update", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "file_store" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { identifier: "scripts" } });
    client = makeClient(mockRequest);
    const fileStoreServer = makeMcpServer("accept");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(fileStoreServer, registry, client, makeConfig());

    const result = await fileStoreServer.call("harness_update", {
      resource_type: "file_store",
      resource_id: "scripts",
      url: "https://app.harness.io/ng/account/test-account/all/settings/file-store/scripts",
      body: {
        name: "scripts",
        type: "FOLDER",
        parent_identifier: "Root",
      },
    });

    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { params: Record<string, unknown>; path: string; body: FormData };
    expect(callArgs.path).toBe("/ng/api/file-store/scripts");
    expect(callArgs.params.orgIdentifier).toBeUndefined();
    expect(callArgs.params.projectIdentifier).toBeUndefined();
    expect(callArgs.body).toBeInstanceOf(FormData);
  });

  it("uses resource id from account-level File Store URLs during update", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "file_store" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { identifier: "scripts" } });
    client = makeClient(mockRequest);
    const fileStoreServer = makeMcpServer("accept");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(fileStoreServer, registry, client, makeConfig());

    const result = await fileStoreServer.call("harness_update", {
      resource_type: "file_store",
      url: "https://app.harness.io/ng/account/test-account/all/settings/file-store/scripts",
      body: {
        name: "scripts",
        type: "FOLDER",
        parent_identifier: "Root",
      },
    });

    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { params: Record<string, unknown>; path: string; body: FormData };
    expect(callArgs.path).toBe("/ng/api/file-store/scripts");
    expect(callArgs.params.orgIdentifier).toBeUndefined();
    expect(callArgs.params.projectIdentifier).toBeUndefined();
    expect(callArgs.body).toBeInstanceOf(FormData);
  });

  it("redacts File Store upload content from update confirmation prompts", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "file_store" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { identifier: "script-file" } });
    client = makeClient(mockRequest);
    const fileStoreServer = makeMcpServer("none");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(fileStoreServer, registry, client, makeConfig());
    const content = "sensitive replacement file payload";

    const result = await fileStoreServer.call("harness_update", {
      resource_type: "file_store",
      resource_id: "script-file",
      body: {
        name: "script.sh",
        type: "FILE",
        parent_identifier: "Root",
        content,
      },
    });

    expect(result.isError).toBeUndefined();
    const message = confirmationMessage(result);
    expect(message).toContain("[redacted");
    expect(message).not.toContain(content);
  });

  it("redacts File Store upload content from JSON-string update confirmation prompts", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "file_store" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { identifier: "script-file" } });
    client = makeClient(mockRequest);
    const fileStoreServer = makeMcpServer("none");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(fileStoreServer, registry, client, makeConfig());
    const content = "sensitive json replacement file payload";

    const result = await fileStoreServer.call("harness_update", {
      resource_type: "file_store",
      resource_id: "script-file",
      body: JSON.stringify({
        name: "script.sh",
        type: "FILE",
        parent_identifier: "Root",
        content,
      }),
    });

    expect(result.isError).toBeUndefined();
    const message = confirmationMessage(result);
    expect(message).toContain("[redacted");
    expect(message).not.toContain(content);
  });

  it("fails loudly when update has neither resource_id nor URL id", async () => {
    const result = await server.call("harness_update", {
      resource_type: "pipeline",
      body: { yamlPipeline: "pipeline:\n  name: Updated" },
    });

    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("resource_id is required") });
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("keeps optional input descriptions visible in the registered update schema", () => {
    const schema = server.schema("harness_update") as {
      inputSchema: {
        resource_id?: { description?: string | null };
        url?: { description?: string | null };
        org_id?: { description?: string | null };
        project_id?: { description?: string | null };
        confirm?: { description?: string | null };
        params?: { description?: string | null };
      };
    };

    expect(schema.inputSchema.resource_id?.description).toContain("Optional when url contains");
    expect(schema.inputSchema.url?.description).toContain("supported resource_scope");
    expect(schema.inputSchema.org_id?.description).toContain("Organization identifier");
    expect(schema.inputSchema.project_id?.description).toContain("Project identifier");
    expect(schema.inputSchema.confirm?.description).toContain("Set to true");
    expect(schema.inputSchema.params?.description).toContain("Additional identifiers");
  });

  it("rejects conflicting resource_id from URL vs params", async () => {
    const result = await server.call("harness_update", {
      resource_type: "pipeline",
      url: "https://app.harness.io/ng/account/acc/module/ci/orgs/default/projects/proj/pipelines/pipe-from-url",
      params: { pipeline_id: "pipe-from-params" },
      body: { name: "test" },
      confirm: true,
    });

    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("Conflicting identifiers") });
  });
});

describe("harness_update — pull request", () => {
  it("updates a PR title from a Harness URL via harness_update", async () => {
    const prServer = makeMcpServer("accept");
    const prRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pull-requests" }));
    const prRequest = vi.fn().mockResolvedValue({ number: 42, title: "New Title" });
    const prClient = makeClient(prRequest);
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(prServer, prRegistry, prClient, makeConfig());

    const result = await prServer.call("harness_update", {
      resource_type: "pull_request",
      resource_id: "42",
      url: "https://app.harness.io/ng/account/test-account/module/code/orgs/default/projects/test-project/repos/my-repo/pull-requests/42",
      body: { title: "New Title" },
    });

    expect(result.isError).toBeUndefined();
    expect(prRequest).toHaveBeenCalledOnce();
    const call = prRequest.mock.calls[0]![0] as { method?: string; path?: string; body?: unknown };
    expect(call.method).toBe("PATCH");
    expect(call.path).toBe("/code/api/v1/repos/my-repo/pullreq/42");
    expect(call.body).toEqual({ title: "New Title" });
  });

  it("closes a PR from a Harness URL via harness_update", async () => {
    const prServer = makeMcpServer("accept");
    const prRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pull-requests" }));
    const prRequest = vi.fn().mockResolvedValue({ number: 42, state: "closed" });
    const prClient = makeClient(prRequest);
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(prServer, prRegistry, prClient, makeConfig());

    const result = await prServer.call("harness_update", {
      resource_type: "pull_request",
      resource_id: "42",
      url: "https://app.harness.io/ng/account/test-account/module/code/orgs/default/projects/test-project/repos/my-repo/pull-requests/42",
      body: { state: "closed", is_draft: false },
    });

    expect(result.isError).toBeUndefined();
    const call = prRequest.mock.calls[0]![0] as { method?: string; path?: string; body?: unknown };
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/code/api/v1/repos/my-repo/pullreq/42/state");
    expect(call.body).toEqual({ state: "closed", is_draft: false });
  });

  it("rejects mixed state + metadata via harness_update", async () => {
    const prServer = makeMcpServer("accept");
    const prRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pull-requests" }));
    const prRequest = vi.fn().mockResolvedValue({});
    const prClient = makeClient(prRequest);
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(prServer, prRegistry, prClient, makeConfig());

    const result = await prServer.call("harness_update", {
      resource_type: "pull_request",
      resource_id: "42",
      params: { repo_id: "my-repo" },
      body: { state: "closed", title: "Nope" },
    });

    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({
      error: expect.stringContaining("Cannot combine state change"),
    });
    expect(prRequest).not.toHaveBeenCalled();
  });
});

describe("harness_update — PR comment", () => {
  it("maps resource_id to comment_id for comment updates", async () => {
    const prServer = makeMcpServer("accept");
    const prRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pull-requests" }));
    const prRequest = vi.fn().mockResolvedValue({ id: 123, text: "Updated comment" });
    const prClient = makeClient(prRequest);
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(prServer, prRegistry, prClient, makeConfig());

    const result = await prServer.call("harness_update", {
      resource_type: "pr_comment",
      resource_id: "123",
      params: { repo_id: "my-repo", pr_number: "42" },
      body: { text: "Updated comment" },
    });

    expect(result.isError).toBeUndefined();
    expect(prRequest).toHaveBeenCalledOnce();
    const call = prRequest.mock.calls[0]![0] as { method?: string; path?: string; body?: unknown };
    expect(call.method).toBe("PATCH");
    expect(call.path).toBe("/code/api/v1/repos/my-repo/pullreq/42/comments/123");
    expect(call.body).toEqual({ text: "Updated comment" });
  });
});

describe("harness_execute — PR comment", () => {
  it("maps resource_id to comment_id for resolve without overwriting repo_id (identifierFields[0])", async () => {
    // pr_comment.identifierFields is ["repo_id", "pr_number", "comment_id"].
    // resolve's pathParams also use repo_id, so applyExecuteActionTargetRemap
    // must NOT let resource_id clobber the already-set repo_id — it should
    // land on the last identifier field (comment_id) instead.
    const prServer = makeMcpServer("accept");
    const prRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pull-requests" }));
    const prRequest = vi.fn().mockResolvedValue({ id: 123, parent_id: null, resolved: 1700000000 });
    const prClient = makeClient(prRequest);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(prServer, prRegistry, prClient, makeConfig());

    const result = await prServer.call("harness_execute", {
      resource_type: "pr_comment",
      action: "resolve",
      resource_id: "123",
      params: { repo_id: "my-repo", pr_number: "42" },
    });

    expect(result.isError).toBeUndefined();
    expect(prRequest).toHaveBeenCalledOnce();
    const call = prRequest.mock.calls[0]![0] as { method?: string; path?: string; body?: unknown };
    expect(call.method).toBe("PUT");
    expect(call.path).toBe("/code/api/v1/repos/my-repo/pullreq/42/comments/123/status");
    expect(call.body).toEqual({ status: "resolved" });
  });
});

describe("harness_delete", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let registry: Registry;
  let client: HarnessClient;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer("accept");
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pipelines" }));
    mockRequest = vi.fn().mockResolvedValue({ data: true });
    client = makeClient(mockRequest);
    const { registerDeleteTool } = await import("../../src/tools/harness-delete.js");
    registerDeleteTool(server, registry, client, makeConfig());
  });

  it("returns error for resource with no delete operation", async () => {
    const fullRegistry = new Registry(makeConfig());
    const fullServer = makeMcpServer("accept");
    const { registerDeleteTool } = await import("../../src/tools/harness-delete.js");
    registerDeleteTool(fullServer, fullRegistry, client, makeConfig());

    const result = await fullServer.call("harness_delete", {
      resource_type: "execution",
      resource_id: "exec-1",
    });
    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("does not support") });
  });

  it("returns error when user declines destructive operation", async () => {
    const declineServer = makeMcpServer("decline");
    const { registerDeleteTool } = await import("../../src/tools/harness-delete.js");
    registerDeleteTool(declineServer, registry, client, makeConfig());

    const result = await declineServer.call("harness_delete", {
      resource_type: "pipeline",
      resource_id: "my-pipe",
    });
    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("declined") });
  });

  it("deletes resource when confirmed", async () => {
    const result = await server.call("harness_delete", {
      resource_type: "pipeline",
      resource_id: "my-pipe",
    });
    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { deleted: boolean };
    expect(data.deleted).toBe(true);
  });

  it("returns structured delete payload without spreading API fields at top level", async () => {
    const templateRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const templateServer = makeMcpServer("accept");
    mockRequest.mockResolvedValue({
      identifier: "my_tpl",
      account: "acct",
      scope: "project",
      version_label: "1.0.0",
    });
    const { registerDeleteTool } = await import("../../src/tools/harness-delete.js");
    registerDeleteTool(templateServer, templateRegistry, client, makeConfig());

    const result = await templateServer.call("harness_delete", {
      resource_type: "template_v1",
      resource_id: "my_tpl",
      org_id: "default",
      project_id: "proj",
      params: { version_label: "1.0.0" },
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      deleted: true,
      resource_type: "template_v1",
      resource_id: "my_tpl",
      version_label: "1.0.0",
      details: {
        identifier: "my_tpl",
        account: "acct",
        scope: "project",
        version_label: "1.0.0",
      },
    });
    expect(result.structuredContent).not.toHaveProperty("account");
    expect(result.structuredContent).not.toHaveProperty("scope");
  });

  it("uses account scope from account-level File Store URLs during delete", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "file_store" }));
    mockRequest = vi.fn().mockResolvedValue({ data: true });
    client = makeClient(mockRequest);
    const fileStoreServer = makeMcpServer("accept");
    const { registerDeleteTool } = await import("../../src/tools/harness-delete.js");
    registerDeleteTool(fileStoreServer, registry, client, makeConfig());

    const result = await fileStoreServer.call("harness_delete", {
      resource_type: "file_store",
      resource_id: "scripts",
      url: "https://app.harness.io/ng/account/test-account/all/settings/file-store/scripts",
    });

    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { params: Record<string, unknown>; path: string };
    expect(callArgs.path).toBe("/ng/api/file-store/scripts");
    expect(callArgs.params.orgIdentifier).toBeUndefined();
    expect(callArgs.params.projectIdentifier).toBeUndefined();
  });

  it("uses resource id from account-level File Store URLs during delete", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "file_store" }));
    mockRequest = vi.fn().mockResolvedValue({ data: true });
    client = makeClient(mockRequest);
    const fileStoreServer = makeMcpServer("accept");
    const { registerDeleteTool } = await import("../../src/tools/harness-delete.js");
    registerDeleteTool(fileStoreServer, registry, client, makeConfig());

    const result = await fileStoreServer.call("harness_delete", {
      resource_type: "file_store",
      url: "https://app.harness.io/ng/account/test-account/all/settings/file-store/scripts",
    });

    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { params: Record<string, unknown>; path: string };
    expect(callArgs.path).toBe("/ng/api/file-store/scripts");
    expect(callArgs.params.orgIdentifier).toBeUndefined();
    expect(callArgs.params.projectIdentifier).toBeUndefined();
  });

  it("fails loudly when delete has neither resource_id nor URL id", async () => {
    const result = await server.call("harness_delete", {
      resource_type: "pipeline",
    });

    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("resource_id is required") });
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("keeps optional input descriptions visible in the registered delete schema", () => {
    const schema = server.schema("harness_delete") as {
      inputSchema: {
        resource_id?: { description?: string | null };
        url?: { description?: string | null };
        org_id?: { description?: string | null };
        project_id?: { description?: string | null };
        confirm?: { description?: string | null };
        params?: { description?: string | null };
      };
    };

    expect(schema.inputSchema.resource_id?.description).toContain("Optional when url contains");
    expect(schema.inputSchema.url?.description).toContain("supported resource_scope");
    expect(schema.inputSchema.org_id?.description).toContain("Organization identifier");
    expect(schema.inputSchema.project_id?.description).toContain("Project identifier");
    expect(schema.inputSchema.confirm?.description).toContain("Set to true");
    expect(schema.inputSchema.params?.description).toContain("Additional identifiers");
  });

  it("rejects conflicting resource_id from URL vs params", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pipelines" }));
    const conflictServer = makeMcpServer("accept");
    const { registerDeleteTool } = await import("../../src/tools/harness-delete.js");
    registerDeleteTool(conflictServer, registry, client, makeConfig());

    const result = await conflictServer.call("harness_delete", {
      resource_type: "pipeline",
      url: "https://app.harness.io/ng/account/acc/module/ci/orgs/default/projects/proj/pipelines/pipe-from-url",
      params: { pipeline_id: "pipe-from-params" },
      confirm: true,
    });

    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("Conflicting identifiers") });
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("deletes a branch from a files URL with a path when resource_type is branch", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "repositories" }));
    mockRequest = vi.fn().mockResolvedValue({ status: "SUCCESS" });
    client = makeClient(mockRequest);
    const repoServer = makeMcpServer("accept");
    const { registerDeleteTool } = await import("../../src/tools/harness-delete.js");
    registerDeleteTool(repoServer, registry, client, makeConfig());

    const result = await repoServer.call("harness_delete", {
      resource_type: "branch",
      url: "https://app.harness.io/ng/account/acc/module/code/orgs/o/projects/p/repos/r/files/feature/foo/~/src/index.ts",
      confirm: true,
    });

    expect(result.isError).toBeUndefined();
    expect(parseResult(result)).toMatchObject({
      deleted: true,
      resource_type: "branch",
      resource_id: "feature/foo",
    });
    expect(mockRequest).toHaveBeenCalledWith(expect.objectContaining({
      method: "DELETE",
      path: "/code/api/v1/repos/r/branches/feature/foo",
    }));
  });
});

describe("harness_execute — segment membership risk", () => {
  const args = {
    resource_type: "fme_segment_definition", action: "add_keys", org_id: "o", project_id: "p",
    params: { segment_name: "beta", environment_id: "env" }, body: { keys: ["new-member"] },
  };

  async function setup(readOnly = false) {
    const config = makeConfig({ HARNESS_TOOLSETS: "feature-flags", HARNESS_AUTO_APPROVE_RISK: "high_write", HARNESS_READ_ONLY: readOnly });
    const emit = vi.fn();
    const registry = new Registry(config, { auditManager: { emit } as never });
    const request = vi.fn().mockResolvedValue({});
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    const server = makeMcpServer("none");
    registerExecuteTool(server, registry, makeClient(request), config);
    return { server, request, emit };
  }

  it.each([true, "true"])("requires destructive approval for replace=%j, including an empty set", async (replace) => {
    const { server, request, emit } = await setup();
    const call = { ...args, params: { ...args.params, replace }, body: { keys: [] } };
    expect(confirmationMessage(await server.call("harness_execute", call))).toContain("Replace the entire segment membership");
    expect(request).not.toHaveBeenCalled();
    await server.call("harness_execute", call, toolHandlerContext(undefined, ACCEPTED_CONFIRMATION));
    expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ params: expect.objectContaining({ replace }), body: { keys: [] } }));
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ risk: "destructive", outcome: "success" }));
  });

  it.each([false, "false", undefined])("preserves the append policy for replace=%j", async (replace) => {
    const { server, request, emit } = await setup();
    await server.call("harness_execute", { ...args, params: { ...args.params, replace } });
    expect(request).toHaveBeenCalledOnce();
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ risk: "medium_write", outcome: "success" }));
  });

  it.each([
    ["add_keys", true, ["first", "second"]],
    ["add_keys", true, Array.from({ length: 10_000 }, (_, i) => String(i))],
  ] as const)("requests destructive confirmation for %s with nonempty replacement %#", async (action, replace, keys) => {
    const { server, request } = await setup();
    const result = await server.call("harness_execute", { ...args, action, params: { ...args.params, replace }, body: { keys } });
    expect(confirmationMessage(result)).toContain("Replace the entire segment membership");
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    ["add_keys", false, []], ["remove_keys", true, []], ["add_keys", true, [1]],
    ["add_keys", true, Array(10_001).fill("key")], ["remove_keys", false, Array(10_001).fill("key")],
  ])("rejects invalid %s keys before prompting or writing %#", async (action, replace, keys) => {
    const { server, request } = await setup();
    const result = await server.call("harness_execute", { ...args, action, params: { ...args.params, replace }, body: { keys } });
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("body.keys") });
    expect(request).not.toHaveBeenCalled();
  });

  it("rejects ambiguous replace values and audits read-only blocks at effective risk", async () => {
    const { server, request } = await setup();
    const result = await server.call("harness_execute", { ...args, params: { ...args.params, replace: "yes" } });
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("params.replace") });
    expect(request).not.toHaveBeenCalled();
    const ro = await setup(true);
    await ro.server.call("harness_execute", { ...args, params: { ...args.params, replace: true } });
    expect(ro.request).not.toHaveBeenCalled();
    expect(ro.emit).toHaveBeenCalledWith(expect.objectContaining({ risk: "destructive", outcome: "blocked" }));
  });
});

describe("harness_execute", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let registry: Registry;
  let client: HarnessClient;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer("accept");
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pipelines" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { planExecutionId: "exec-123" } });
    client = makeClient(mockRequest);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(server, registry, client, makeConfig());
  });

  it("returns error when resource_type is missing", async () => {
    const result = await server.call("harness_execute", { action: "run" });
    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("resource_type is required") });
  });

  it("returns error for invalid action", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "invalid_action",
    });
    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("no execute action") });
  });

  it("documents resource_scope in the registered input schema", () => {
    const schema = server.schema("harness_execute") as {
      inputSchema: { resource_scope?: { description?: string | null } };
    };
    expect(schema.inputSchema.resource_scope?.description).toContain("Scope for the operation");
  });

  it("exposes a description on every documented input field (Zod 4 chaining order regression)", () => {
    // Regression for Cursor PR #351 finding: in Zod 4, `.optional()` /
    // `.default()` / `.min()` / `.max()` each return a fresh wrapper schema
    // whose `.description` getter does NOT walk into the inner schema. The
    // MCP SDK reads `schema.description` directly via getSchemaDescription,
    // so any chain that calls `.describe(...)` BEFORE `.optional()` would
    // strip the description from the public tool surface. This test asserts
    // every documented field has a non-empty description after registration.
    const schema = server.schema("harness_execute") as {
      inputSchema: Record<string, { description?: string | null } | undefined>;
    };
    const documented = [
      "resource_type", "url", "action", "resource_id", "org_id", "project_id",
      "resource_scope", "inputs", "input_set_ids", "body", "params", "confirm",
      "wait", "wait_timeout_seconds", "wait_poll_interval_seconds", "queries",
    ];
    for (const field of documented) {
      const desc = schema.inputSchema[field]?.description;
      expect(desc, `field "${field}" must expose a description on the registered schema`).toBeTruthy();
      expect(desc!.length, `field "${field}" description must be non-empty`).toBeGreaterThan(5);
    }
  });

  it("returns error when user declines", async () => {
    const declineServer = makeMcpServer("decline");
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(declineServer, registry, client, makeConfig());

    const result = await declineServer.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "my-pipe",
    });
    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("declined") });
  });

  it("executes action when confirmed", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "my-pipe",
    });
    expect(result.isError).toBeUndefined();
    expect(mockRequest).toHaveBeenCalled();
  });

  it("wraps pipeline_v1 input values under the inputs YAML root", async () => {
    mockRequest.mockResolvedValueOnce({
      execution_details: { execution_id: "v1-exec", status: "RUNNING" },
    });
    const result = await server.call("harness_execute", {
      resource_type: "pipeline_v1",
      action: "run",
      resource_id: "my-pipe",
      inputs: {
        branch: "feature/my-fix",
        deploy: { environment: "qa" },
      },
      params: {
        branch_name: "feature/my-fix",
        connector_ref: "account.git",
        repo_name: "my-repo",
      },
    });

    const call = mockRequest.mock.calls[0]![0] as {
      path: string;
      params: Record<string, unknown>;
      body: { inputs_yaml: string };
    };
    expect(parseResult(result)).toMatchObject({
      execution_id: "v1-exec",
      status: "RUNNING",
    });
    expect(call.path).toBe("/v1/orgs/default/projects/test-project/pipelines/my-pipe/execute");
    expect(call.params).toMatchObject({
      branch_name: "feature/my-fix",
      connector_ref: "account.git",
      repo_name: "my-repo",
    });
    expect(call.body.inputs_yaml).toContain("inputs:");
    expect(call.body.inputs_yaml).toContain("branch: feature/my-fix");
    expect(call.body.inputs_yaml).toContain("environment: qa");
  });

  it("sends an empty body when pipeline_v1 has no runtime inputs", async () => {
    await server.call("harness_execute", {
      resource_type: "pipeline_v1",
      action: "run",
      resource_id: "my-pipe",
    });

    const call = mockRequest.mock.calls[0]![0] as { body: Record<string, unknown> };
    expect(call.body).toEqual({});
  });

  it("wraps empty pipeline_v1 input values under an empty inputs mapping", async () => {
    await server.call("harness_execute", {
      resource_type: "pipeline_v1",
      action: "run",
      resource_id: "my-pipe",
      inputs: {},
    });

    const call = mockRequest.mock.calls[0]![0] as { body: { inputs_yaml: string } };
    expect(YAML.parse(call.body.inputs_yaml)).toEqual({ inputs: {} });
  });

  it("wraps an unrooted pipeline_v1 YAML string", async () => {
    await server.call("harness_execute", {
      resource_type: "pipeline_v1",
      action: "run",
      resource_id: "my-pipe",
      inputs: "branch: feature/my-fix\n",
    });

    const call = mockRequest.mock.calls[0]![0] as { body: { inputs_yaml: string } };
    expect(YAML.parse(call.body.inputs_yaml)).toEqual({
      inputs: { branch: "feature/my-fix" },
    });
  });

  it("preserves arrays as named pipeline_v1 input values", async () => {
    await server.call("harness_execute", {
      resource_type: "pipeline_v1",
      action: "run",
      resource_id: "my-pipe",
      inputs: { services: ["api", "worker"] },
    });

    const call = mockRequest.mock.calls[0]![0] as { body: { inputs_yaml: string } };
    expect(YAML.parse(call.body.inputs_yaml)).toEqual({
      inputs: { services: ["api", "worker"] },
    });
  });

  it("supports a pipeline_v1 runtime input literally named inputs", async () => {
    await server.call("harness_execute", {
      resource_type: "pipeline_v1",
      action: "run",
      resource_id: "my-pipe",
      inputs: { inputs: "literal-value" },
    });

    const call = mockRequest.mock.calls[0]![0] as { body: { inputs_yaml: string } };
    expect(YAML.parse(call.body.inputs_yaml)).toEqual({
      inputs: { inputs: "literal-value" },
    });
  });

  it("preserves pipeline_v1 YAML that already has an inputs root", async () => {
    const inputsYaml = "inputs:\n  branch: feature/my-fix\n";

    await server.call("harness_execute", {
      resource_type: "pipeline_v1",
      action: "run",
      resource_id: "my-pipe",
      inputs: inputsYaml,
    });

    const call = mockRequest.mock.calls[0]![0] as { body: { inputs_yaml: string } };
    expect(call.body).toEqual({ inputs_yaml: inputsYaml });
  });

  it.each([
    ["invalid YAML", "inputs: [\n"],
    ["an array root", "- branch\n- environment\n"],
    ["a non-mapping inputs root", "inputs:\n  - branch\n"],
    ["additional top-level roots", "inputs:\n  branch: main\nextra: value\n"],
  ])("rejects pipeline_v1 %s before execution", async (_caseName, inputs) => {
    const result = await server.call("harness_execute", {
      resource_type: "pipeline_v1",
      action: "run",
      resource_id: "my-pipe",
      inputs,
    });

    expect(result.isError).toBe(true);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("accepts body.inputs as a pipeline_v1 compatibility alias", async () => {
    await server.call("harness_execute", {
      resource_type: "pipeline_v1",
      action: "run",
      resource_id: "my-pipe",
      body: { inputs: { branch: "feature/my-fix" } },
    });

    const call = mockRequest.mock.calls[0]![0] as { body: { inputs_yaml: string } };
    expect(call.body.inputs_yaml).toContain("inputs:");
    expect(call.body.inputs_yaml).toContain("branch: feature/my-fix");
  });

  it("accepts body.inputs_yaml as a pipeline_v1 compatibility alias", async () => {
    const inputsYaml = "inputs:\n  branch: feature/my-fix\n";

    await server.call("harness_execute", {
      resource_type: "pipeline_v1",
      action: "run",
      resource_id: "my-pipe",
      body: { inputs_yaml: inputsYaml },
    });

    const call = mockRequest.mock.calls[0]![0] as { body: { inputs_yaml: string } };
    expect(call.body).toEqual({ inputs_yaml: inputsYaml });
  });

  it("rejects a non-string body.inputs_yaml compatibility alias", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "pipeline_v1",
      action: "run",
      resource_id: "my-pipe",
      body: { inputs_yaml: { inputs: { branch: "feature/my-fix" } } },
    });

    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({
      error: expect.stringContaining("body.inputs_yaml must be a YAML string"),
    });
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("rejects conflicting pipeline_v1 input sources before execution", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "pipeline_v1",
      action: "run",
      resource_id: "my-pipe",
      inputs: { branch: "feature/a" },
      body: { inputs_yaml: "inputs:\n  branch: feature/b\n" },
    });

    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({
      error: expect.stringContaining("Conflicting pipeline_v1 runtime inputs"),
    });
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("passes pipeline_branch from params as ?branch= query param", async () => {
    await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "my-pipe",
      params: { pipeline_branch: "feature/my-fix" },
    });
    expect(mockRequest).toHaveBeenCalledOnce();
    const request = mockRequest.mock.calls[0][0];
    expect(request).toMatchObject({
      method: "POST",
      path: "/pipeline/api/pipeline/execute/my-pipe",
      params: { branch: "feature/my-fix" },
      headers: { "Content-Type": "application/yaml" },
      body: "",
    });
    expect(request.params).not.toHaveProperty("pipelineBranchName");
  });

  it("pipeline_branch coexists with other params without clobbering", async () => {
    await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "my-pipe",
      params: { pipeline_branch: "feature/my-fix", module: "ci" },
    });
    const postCall = mockRequest.mock.calls.find((c) => c[0].method === "POST");
    expect(postCall).toBeDefined();
    expect(postCall![0].params).toMatchObject({ branch: "feature/my-fix", module: "ci" });
  });

  it("defaults remote pipeline_branch from branch and runs without read-cache preflight", async () => {
    mockRequest.mockImplementation((request: { method?: string }) => {
      if (request.method === "GET") {
        throw new Error("pipeline.get read-cache preflight should not run");
      }
      return Promise.resolve({ data: { planExecutionId: "exec-remote" } });
    });

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "my-pipe",
      params: {
        storeType: "REMOTE",
        connectorRef: "account.github",
        repoName: "testdataserv",
        branch: "feature/my-fix",
      },
    });

    expect(result.isError).toBeUndefined();
    expect(mockRequest).toHaveBeenCalledOnce();

    const postCall = mockRequest.mock.calls[0]![0] as { method?: string; params?: Record<string, unknown> };
    expect(postCall.method).toBe("POST");
    expect(postCall.params).toMatchObject({
      branch: "feature/my-fix",
      storeType: "REMOTE",
      connectorRef: "account.github",
      repoName: "testdataserv",
    });
  });

  it("defaults remote pipeline branch from full runtime YAML codebase branch", async () => {
    mockRequest.mockImplementation((request: { method?: string }) => {
      if (request.method === "GET") {
        throw new Error("pipeline.get read-cache preflight should not run");
      }
      return Promise.resolve({ data: { planExecutionId: "exec-yaml" } });
    });

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "my-pipe",
      inputs: `
pipeline:
  identifier: my-pipe
  properties:
    ci:
      codebase:
        repoName: testdataserv
        build:
          type: branch
          spec:
            branch: feature/from-yaml
`,
    });

    expect(result.isError).toBeUndefined();
    expect(mockRequest).toHaveBeenCalledOnce();

    const postCall = mockRequest.mock.calls[0]![0] as { method?: string; params?: Record<string, unknown> };
    expect(postCall.method).toBe("POST");
    expect(postCall.params).toMatchObject({
      branch: "feature/from-yaml",
      storeType: "REMOTE",
      repoName: "testdataserv",
    });
  });

  it.each([
    { name: "pipeline_branch", params: { pipeline_branch: "feature/definition" } },
    { name: "branch alias", params: { branch: "feature/definition" } },
    { name: "explicit pipeline_branch over alias", params: { pipeline_branch: "feature/definition", branch: "feature/alias" } },
  ])("preserves $name independently of the runtime YAML codebase branch", async ({ params }) => {
    const inputs = YAML.stringify({
      pipeline: {
        identifier: "my-pipe",
        properties: {
          ci: {
            codebase: {
              build: { type: "branch", spec: { branch: "feature/application-code" } },
            },
          },
        },
      },
    });
    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "my-pipe",
      params,
      inputs,
    });

    expect(result.isError).toBeUndefined();
    expect(mockRequest).toHaveBeenCalledOnce();
    const request = mockRequest.mock.calls[0][0];
    expect(request.params).toMatchObject({ branch: "feature/definition" });
    expect(request.params).not.toHaveProperty("pipelineBranchName");
    expect(request.body).toBe(inputs);
  });

  it("closes a pull request from a Harness PR URL", async () => {
    const prServer = makeMcpServer("accept");
    const prRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pull-requests" }));
    const prRequest = vi.fn().mockResolvedValue({ number: 42, state: "closed" });
    const prClient = makeClient(prRequest);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(prServer, prRegistry, prClient, makeConfig());

    const result = await prServer.call("harness_execute", {
      url: "https://app.harness.io/ng/account/test-account/module/code/orgs/default/projects/test-project/repos/my-repo/pull-requests/42",
      action: "close",
      body: { is_draft: false },
    });

    expect(result.isError).toBeUndefined();
    expect(prRequest).toHaveBeenCalledOnce();
    const call = prRequest.mock.calls[0]![0] as { method?: string; path?: string; body?: unknown };
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/code/api/v1/repos/my-repo/pullreq/42/state");
    expect(call.body).toEqual({ state: "closed", is_draft: false });
  });

  it("uses resource_id for the missing child identifier when parent params are provided", async () => {
    const prServer = makeMcpServer("accept");
    const prRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pull-requests" }));
    const prRequest = vi.fn().mockResolvedValue({ number: 42, state: "closed" });
    const prClient = makeClient(prRequest);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(prServer, prRegistry, prClient, makeConfig());

    const result = await prServer.call("harness_execute", {
      resource_type: "pull_request",
      action: "close",
      resource_id: "42",
      params: { repo_id: "my-repo" },
      body: { is_draft: false },
    });

    expect(result.isError).toBeUndefined();
    const call = prRequest.mock.calls[0]![0] as { path?: string };
    expect(call.path).toBe("/code/api/v1/repos/my-repo/pullreq/42/state");
  });

  it("explicit resource_id overrides URL-derived pr_number", async () => {
    const prServer = makeMcpServer("accept");
    const prRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pull-requests" }));
    const prRequest = vi.fn().mockResolvedValue({ number: 43, state: "closed" });
    const prClient = makeClient(prRequest);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(prServer, prRegistry, prClient, makeConfig());

    const result = await prServer.call("harness_execute", {
      url: "https://app.harness.io/ng/account/test-account/module/code/orgs/default/projects/test-project/repos/my-repo/pull-requests/42",
      resource_id: "43",
      action: "close",
      body: { is_draft: false },
    });

    expect(result.isError).toBeUndefined();
    const call = prRequest.mock.calls[0]![0] as { path?: string };
    expect(call.path).toBe("/code/api/v1/repos/my-repo/pullreq/43/state");
  });

  it("passes pull request merge delete_source_branch=false from params to the API body", async () => {
    const prServer = makeMcpServer("accept");
    const prRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pull-requests" }));
    const prRequest = vi.fn().mockResolvedValue({ branch_deleted: false });
    const prClient = makeClient(prRequest);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(prServer, prRegistry, prClient, makeConfig());

    const result = await prServer.call("harness_execute", {
      resource_type: "pull_request",
      action: "merge",
      resource_id: "42",
      params: {
        repo_id: "my-repo",
        method: "squash",
        source_sha: "abc123",
        delete_source_branch: false,
        dry_run: false,
      },
      org_id: "default",
      project_id: "test-project",
    });

    expect(result.isError).toBeUndefined();
    const call = prRequest.mock.calls[0]![0] as { method?: string; path?: string; body?: unknown };
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/code/api/v1/repos/my-repo/pullreq/42/merge");
    expect(call.body).toEqual({
      method: "squash",
      source_sha: "abc123",
      delete_source_branch: false,
      dry_run: false,
    });
  });

  it("does not remap resource_id to child field when primary matches (GitOps contract)", async () => {
    const gitopsServer = makeMcpServer("accept");
    const gitopsRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "gitops" }));
    const gitopsRequest = vi.fn().mockResolvedValue({});
    const gitopsClient = makeClient(gitopsRequest);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(gitopsServer, gitopsRegistry, gitopsClient, makeConfig());

    const result = await gitopsServer.call("harness_execute", {
      resource_type: "gitops_application",
      action: "cancel_operation",
      resource_id: "account.myagent",
      params: { agent_id: "account.myagent", app_name: "my-app" },
    });

    expect(result.isError).toBeUndefined();
    const call = gitopsRequest.mock.calls[0]![0] as { path?: string };
    expect(call.path).toContain("/agents/account.myagent/applications/my-app/operation");
  });

  it("maps resource_id to file_store_id for File Store list_children", async () => {
    const fileStoreServer = makeMcpServer("accept");
    const fileStoreRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "file_store" }));
    const fileStoreRequest = vi.fn().mockResolvedValue({ data: { nodes: [] } });
    const fileStoreClient = makeClient(fileStoreRequest);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(fileStoreServer, fileStoreRegistry, fileStoreClient, makeConfig());

    const result = await fileStoreServer.call("harness_execute", {
      resource_type: "file_store",
      action: "list_children",
      resource_id: "folder123",
      params: { folder_name: "scripts" },
    });

    expect(result.isError).toBeUndefined();
    expect(fileStoreRequest).toHaveBeenCalledOnce();
    const call = fileStoreRequest.mock.calls[0]![0] as { method?: string; path?: string; body?: unknown };
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/ng/api/file-store/folder");
    expect(call.body).toEqual({ identifier: "folder123", name: "scripts", type: "FOLDER" });
  });

  it("passes resource_scope through for File Store list_children", async () => {
    const fileStoreServer = makeMcpServer("accept");
    const fileStoreRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "file_store" }));
    const fileStoreRequest = vi.fn().mockResolvedValue({ data: { nodes: [] } });
    const fileStoreClient = makeClient(fileStoreRequest);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(fileStoreServer, fileStoreRegistry, fileStoreClient, makeConfig());

    const result = await fileStoreServer.call("harness_execute", {
      resource_type: "file_store",
      action: "list_children",
      resource_id: "folder123",
      resource_scope: "account",
      params: { folder_name: "scripts" },
    });

    expect(result.isError).toBeUndefined();
    const call = fileStoreRequest.mock.calls[0]![0] as { params?: Record<string, unknown> };
    expect(call.params?.orgIdentifier).toBeUndefined();
    expect(call.params?.projectIdentifier).toBeUndefined();
  });

  it("uses URL-derived account scope for File Store list_children", async () => {
    const fileStoreServer = makeMcpServer("accept");
    const fileStoreRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "file_store" }));
    const fileStoreRequest = vi.fn().mockResolvedValue({ data: { nodes: [] } });
    const fileStoreClient = makeClient(fileStoreRequest);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(fileStoreServer, fileStoreRegistry, fileStoreClient, makeConfig());

    const result = await fileStoreServer.call("harness_execute", {
      url: "https://app.harness.io/ng/account/test-account/all/settings/file-store/folder123",
      action: "list_children",
      params: { folder_name: "scripts" },
    });

    expect(result.isError).toBeUndefined();
    const call = fileStoreRequest.mock.calls[0]![0] as { params?: Record<string, unknown>; body?: unknown };
    expect(call.params?.orgIdentifier).toBeUndefined();
    expect(call.params?.projectIdentifier).toBeUndefined();
    expect(call.body).toEqual({ identifier: "folder123", name: "scripts", type: "FOLDER" });
  });

  it("rejects File Store list_children shorthand fields inside body before dispatch", async () => {
    const fileStoreServer = makeMcpServer("accept");
    const fileStoreRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "file_store" }));
    const fileStoreRequest = vi.fn().mockResolvedValue({ data: { nodes: [] } });
    const fileStoreClient = makeClient(fileStoreRequest);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(fileStoreServer, fileStoreRegistry, fileStoreClient, makeConfig());

    const result = await fileStoreServer.call("harness_execute", {
      resource_type: "file_store",
      action: "list_children",
      body: { file_store_id: "folder123", folder_name: "scripts" },
    });

    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("body.identifier as a string") });
    expect(fileStoreRequest).not.toHaveBeenCalled();
  });

  it.each([
    { action: "enable", method: "POST", expectedBody: {} },
    { action: "disable", method: "DELETE", expectedBody: undefined },
  ])("maps resource_id to segment_name for FME rule-based segment $action", async ({ action, method, expectedBody }) => {
    const fmeServer = makeMcpServer("accept");
    const fmeRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "feature-flags" }));
    const fmeRequest = vi.fn().mockResolvedValue({});
    const fmeClient = makeClient(fmeRequest);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(fmeServer, fmeRegistry, fmeClient, makeConfig());

    const result = await fmeServer.call("harness_execute", {
      resource_type: "fme_rule_based_segment_definition",
      action,
      resource_id: "beta_users",
      params: { environment_id: "env-prod" },
    });

    expect(result.isError).toBeUndefined();
    expect(fmeRequest).toHaveBeenCalledOnce();
    const call = fmeRequest.mock.calls[0]![0] as { method?: string; path?: string; body?: unknown };
    expect(call.method).toBe(method);
    expect(call.path).toBe("/internal/api/v2/rule-based-segments/env-prod/beta_users");
    expect(call.body).toEqual(expectedBody);
  });

  it("maps resource_id to exemption_id for successful security_exemption approve", async () => {
    const stoServer = makeMcpServer("accept");
    const stoRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "sto" }));
    const stoRequest = vi.fn().mockResolvedValue({ status: "APPROVED" });
    const stoClient = {
      request: stoRequest,
      account: "test-account",
      getCurrentUserId: vi.fn().mockResolvedValue("user-uuid-1"),
    } as unknown as HarnessClient;
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(stoServer, stoRegistry, stoClient, makeConfig());

    const result = await stoServer.call("harness_execute", {
      resource_type: "security_exemption",
      action: "approve",
      resource_id: "ex-1",
      body: { scope: "CURRENT" },
    });

    expect(result.isError).toBeUndefined();
    expect(stoRequest).toHaveBeenCalledOnce();
    const call = stoRequest.mock.calls[0]![0] as { method?: string; path?: string; body?: Record<string, unknown> };
    expect(call.method).toBe("PUT");
    expect(call.path).toBe("/sto/api/v2/exemptions/ex-1/approve");
    expect(call.body).toMatchObject({ approverId: "user-uuid-1" });
    expect(call.body).not.toHaveProperty("scope");
  });

  it("maps resource_id to feature_flag_name for successful FME kill and wraps primitive response", async () => {
    const fmeServer = makeMcpServer("accept");
    const fmeRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "feature-flags" }));
    const fmeRequest = vi.fn().mockResolvedValue(true);
    const fmeClient = makeClient(fmeRequest);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(fmeServer, fmeRegistry, fmeClient, makeConfig());

    const result = await fmeServer.call("harness_execute", {
      resource_type: "fme_feature_flag",
      action: "kill",
      resource_id: "my-flag",
      params: { workspace_id: "ws-1", environment_id: "env-prod" },
    });

    expect(result.isError).toBeUndefined();
    expect(fmeRequest).toHaveBeenCalledOnce();
    const call = fmeRequest.mock.calls[0]![0] as { method?: string; path?: string };
    expect(call.method).toBe("PUT");
    expect(call.path).toBe("/internal/api/v2/splits/ws/ws-1/my-flag/environments/env-prod/kill");

    const data = parseResult(result) as Record<string, unknown>;
    expect(data).toMatchObject({ success: true, result: true });
  });

  it.each([
    { action: "kill", path: "/fme/api/v4/feature-flag-definitions/my-flag/kill", withEnv: true },
    { action: "restore", path: "/fme/api/v4/feature-flag-definitions/my-flag/restore", withEnv: true },
    { action: "reallocate", path: "/fme/api/v4/feature-flag-definitions/my-flag/reallocate", withEnv: true },
    { action: "archive", path: "/fme/api/v4/feature-flags/my-flag/archive", withEnv: false },
    { action: "unarchive", path: "/fme/api/v4/feature-flags/my-flag/unarchive", withEnv: false },
  ])(
    "maps resource_id to feature_flag_name (not workspace_id) for Harness-native FME $action",
    async ({ action, path, withEnv }) => {
      const fmeServer = makeMcpServer("accept");
      const fmeRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "feature-flags" }));
      const fmeRequest = vi.fn().mockResolvedValue(true);
      const fmeClient = makeClient(fmeRequest);
      const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
      registerExecuteTool(fmeServer, fmeRegistry, fmeClient, makeConfig());

      const result = await fmeServer.call("harness_execute", {
        resource_type: "fme_feature_flag",
        action,
        resource_id: "my-flag",
        org_id: "default",
        project_id: "puthraya",
        ...(withEnv ? { params: { environment_id: "env-prod" } } : {}),
      });

      expect(result.isError).toBeUndefined();
      expect(fmeRequest).toHaveBeenCalledOnce();
      const call = fmeRequest.mock.calls[0]![0] as { method?: string; path?: string; params?: Record<string, unknown> };
      expect(call.method).toBe("POST");
      expect(call.path).toBe(path);
      expect(call.params).toMatchObject({ organization_identifier: "default", project_identifier: "puthraya" });
      expect(call.params).not.toHaveProperty("workspace_id");
    },
  );

  describe("selected pipeline stages", () => {
    const yamlPipeline = `pipeline:
  identifier: stages_pipe
  stages:
    - parallel:
        - stage:
            identifier: Build
        - stage:
            identifier: Deploy
`;
    const selectedRun = {
      resource_type: "pipeline",
      action: "run",
      resource_id: "stages_pipe",
      org_id: "example_org",
      project_id: "example_project",
      params: { stage_identifiers: ["Build"] },
    };

    it("validates the pipeline definition and returns an execution ID without waiting", async () => {
      mockRequest
        .mockResolvedValueOnce({ data: { yamlPipeline } })
        .mockResolvedValueOnce({ data: { planExecution: { uuid: "selected-exec" } } });

      const result = await server.call("harness_execute", selectedRun);

      expect(result.isError).toBeUndefined();
      expect(parseResult(result)).toMatchObject({ execution_id: "selected-exec", stage_identifiers: ["Build"] });
      expect(mockRequest).toHaveBeenCalledTimes(2);
      expect(mockRequest.mock.calls[0]![0]).toMatchObject({
        method: "GET",
        path: "/pipeline/api/pipelines/stages_pipe",
        params: { orgIdentifier: "example_org", projectIdentifier: "example_project" },
      });
      expect(mockRequest.mock.calls[1]![0]).toMatchObject({
        method: "POST",
        path: "/pipeline/api/pipeline/execute/stages_pipe/stages",
        headers: { "Content-Type": "application/json" },
        params: { orgIdentifier: "example_org", projectIdentifier: "example_project" },
      });
      expect(mockRequest.mock.calls[1]![0].body).toEqual({ stageIdentifiers: ["Build"], runtimeInputYaml: "" });
    });

    it("rejects unknown stage identifiers before posting an execution", async () => {
      mockRequest.mockResolvedValueOnce({ data: { yamlPipeline } });

      const result = await server.call("harness_execute", {
        ...selectedRun, params: { stage_identifiers: ["Build", "Missing"] },
      });

      expect(result.isError).toBe(true);
      expect(parseResult(result)).toMatchObject({ error: 'Unknown stage identifiers for pipeline "stages_pipe": Missing.' });
      expect(mockRequest).toHaveBeenCalledTimes(1);
    });

    it("rejects empty stage selection before making a request", async () => {
      const result = await server.call("harness_execute", {
        ...selectedRun, params: { stage_identifiers: [] },
      });

      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("non-empty array");
      expect(mockRequest).not.toHaveBeenCalled();
    });

    it("inlines input sets and resolves overrides against only the selected stages, then waits", async () => {
      const inputSetYaml = `inputSet:
  pipeline:
    identifier: stages_pipe
    variables:
      - name: shared
        value: from_set
      - name: version
        value: from_set
`;
      const inputSetTemplateYaml = `pipeline:
  identifier: stages_pipe
  variables:
    - name: version
      value: <+input>
  stages:
    - parallel:
        - stage:
            identifier: Build
            spec:
              buildTarget: <+input>
        - stage:
            identifier: Deploy
            spec:
              deployTarget: <+input>
`;
      mockRequest
        .mockResolvedValueOnce({ data: { inputSetYaml } })
        .mockResolvedValueOnce({ data: { inputSetTemplateYaml } })
        .mockResolvedValueOnce({ data: { yamlPipeline } })
        .mockResolvedValueOnce({ data: { planExecution: { uuid: "selected-wait" } } })
        .mockResolvedValueOnce({
          data: { pipelineExecutionSummary: { planExecutionId: "selected-wait", status: "Success" } },
        });

      const result = await server.call("harness_execute", {
        ...selectedRun,
        params: { ...selectedRun.params, pipeline_branch: "feature/build", repo_name: "repo", store_type: "REMOTE", connector_ref: "git" },
        input_set_ids: ["saved_set"],
        inputs: { version: "inline", buildTarget: "app" },
        wait: true,
        wait_timeout_seconds: 10,
      });

      expect(result.isError).toBeUndefined();
      expect(parseResult(result)).toMatchObject({
        execution_id: "selected-wait",
        stage_identifiers: ["Build"],
        execution_status: "Success",
        execution_terminal: true,
      });
      expect(mockRequest).toHaveBeenCalledTimes(5);
      for (const [call] of mockRequest.mock.calls.slice(0, 4)) {
        expect(call.params).toMatchObject({
          branch: "feature/build", repoName: "repo", storeType: "REMOTE", connectorRef: "git",
        });
      }
      const run = mockRequest.mock.calls[3]![0];
      expect(run.path).toBe("/pipeline/api/pipeline/execute/stages_pipe/stages");
      expect(run.params).not.toHaveProperty("inputSetIdentifiers");
      expect(run.body).toEqual({ stageIdentifiers: ["Build"], runtimeInputYaml: expect.any(String) });
      expect(YAML.parse(run.body.runtimeInputYaml)).toMatchObject({
        pipeline: {
          variables: [
            { name: "shared", value: "from_set" },
            { name: "version", value: "inline" },
          ],
          stages: [{ parallel: [{ stage: { identifier: "Build", spec: { buildTarget: "app" } } }] }],
        },
      });
      expect(run.body.runtimeInputYaml).not.toContain("Deploy");
      expect(mockRequest.mock.calls[4]![0].path).toBe("/pipeline/api/pipelines/execution/v2/selected-wait");
    });
  });

  describe("Yes/No string runtime inputs", () => {
    const stagesYaml = (value: string) => `  stages:
    - stage:
        identifier: Build
        type: CI
        variables:
          - name: RunWiz
            type: String
            value: ${value}
`;
    const overlay = `pipeline:\n${stagesYaml('"No"')}`;
    const savedSet = (value: string) => `inputSet:\n  pipeline:\n${stagesYaml(value).replace(/^/gm, "  ")}`;
    const withStages = { params: { stage_identifiers: ["Build"] } };

    it.each([
      { name: "input set", savedValue: '"No"', args: { input_set_ids: ["saved_set"] } },
      { name: "input set with stage_identifiers", savedValue: '"No"', args: { input_set_ids: ["saved_set"], ...withStages } },
      { name: "YAML overlay with stage_identifiers", args: { inputs: overlay, ...withStages } },
      { name: "object overlay with stage_identifiers", args: { inputs: YAML.parse(overlay), ...withStages } },
      { name: "input set and YAML overlay", savedValue: '"Yes"', args: { input_set_ids: ["saved_set"], inputs: overlay } },
      { name: "input set and YAML overlay with stage_identifiers", savedValue: '"Yes"', args: { input_set_ids: ["saved_set"], inputs: overlay, ...withStages } },
      { name: "key-value input", args: { inputs: { RunWiz: "No" } } },
      { name: "key-value input with stage_identifiers", args: { inputs: { RunWiz: "No" }, ...withStages } },
      { name: "input set and key-value input", savedValue: '"Yes"', args: { input_set_ids: ["saved_set"], inputs: { RunWiz: "No" } } },
      { name: "input set and key-value input with stage_identifiers", savedValue: '"Yes"', args: { input_set_ids: ["saved_set"], inputs: { RunWiz: "No" }, ...withStages } },
    ])("keeps \"No\" a string for a YAML 1.1 reader: $name", async ({ savedValue, args }) => {
      const pipelineId = "yes_no_pipe";
      const template = `pipeline:\n${stagesYaml("<+input>.default(Yes).selectOneFrom(Yes,No)")}`;
      mockRequest.mockImplementation(async ({ method, path }: { method?: string; path: string }) => {
        if (method === "GET" && path.startsWith("/pipeline/api/inputSets/")) {
          return { data: { inputSetYaml: savedSet(savedValue!) } };
        }
        if (path === "/pipeline/api/inputSets/template") return { data: { inputSetTemplateYaml: template } };
        if (method === "GET") return { data: { yamlPipeline: template } };
        return { data: { planExecution: { uuid: "yes-no-exec" } } };
      });

      const result = await server.call("harness_execute", {
        resource_type: "pipeline",
        action: "run",
        resource_id: pipelineId,
        org_id: "example_org",
        project_id: "example_project",
        ...args,
      });

      expect(result.isError).toBeUndefined();
      const run = mockRequest.mock.calls.at(-1)![0];
      const selected = "params" in args;
      expect(run.path).toBe(`/pipeline/api/pipeline/execute/${pipelineId}${selected ? "/stages" : ""}`);
      expect(run.params).not.toHaveProperty("inputSetIdentifiers");
      if (selected) expect(run.body.stageIdentifiers).toEqual(["Build"]);
      const runtimeYaml = selected ? run.body.runtimeInputYaml : run.body;
      // The run API reads an unquoted No as false (#1690), as a YAML 1.1 reader does.
      expect(YAML.parse(runtimeYaml, { version: "1.1" }).pipeline.stages[0].stage.variables).toEqual([
        { name: "RunWiz", type: "String", value: "No" },
      ]);
    });
  });

  it("materializes input_set_ids by GETting each input set then POSTing merged pipeline YAML", async () => {
    const inputSetYaml = `inputSet:\n  pipeline:\n    identifier: mat_pipe\n    variables:\n      - name: x\n        type: String\n        value: "1"\n`;
    mockRequest
      .mockResolvedValueOnce({ status: "SUCCESS", data: { inputSetYaml } })
      .mockResolvedValueOnce({ status: "SUCCESS", data: { planExecutionId: "exec-mat" } });

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "mat_pipe",
      input_set_ids: ["saved_set"],
    });
    expect(result.isError).toBeUndefined();
    expect(mockRequest).toHaveBeenCalledTimes(2);
    const getCall = mockRequest.mock.calls[0]![0] as { method?: string; path?: string };
    expect(getCall.method).toBe("GET");
    expect(getCall.path).toContain("/pipeline/api/inputSets/");
    expect(getCall.path).toContain("saved_set");

    const runCall = mockRequest.mock.calls[1]![0] as { body?: string };
    expect(typeof runCall.body).toBe("string");
    expect(runCall.body).toContain("mat_pipe");
    expect(runCall.body).toContain("x");
  });

  it("retries a failed pipeline via POST retry/{pipelineIdentifier}", async () => {
    mockRequest.mockResolvedValueOnce({ data: { planExecutionId: "exec-retry-1" } });

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "retry",
      resource_id: "my-pipe",
      params: { execution_id: "exec-123", retry_stages: ["stage1"] },
    });
    expect(result.isError).toBeUndefined();
    expect(mockRequest).toHaveBeenCalledTimes(1);
    const callArgs = mockRequest.mock.calls[0]![0] as {
      method: string;
      path: string;
      params: Record<string, unknown>;
      body: unknown;
    };
    expect(callArgs.method).toBe("POST");
    expect(callArgs.path).toBe("/pipeline/api/pipeline/execute/retry/my-pipe");
    expect(callArgs.params.planExecutionId).toBe("exec-123");
    expect(callArgs.params.retryStages).toEqual(["stage1"]);
    expect(callArgs.params.runAllStages).toBe("true");
    expect(callArgs.body).toBe("");
  });

  it("does not fall back to a fresh run when pipeline retry returns 405", async () => {
    mockRequest.mockRejectedValueOnce(new HarnessApiError("Method not allowed", 405));

    await expect(
      server.call("harness_execute", {
        resource_type: "pipeline",
        action: "retry",
        resource_id: "my-pipe",
        params: { execution_id: "exec-123", retry_stages: ["stage1"] },
      }),
    ).rejects.toMatchObject({ message: expect.stringContaining("Method not allowed") });
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockRequest.mock.calls[0]![0]).toMatchObject({
      method: "POST",
      path: "/pipeline/api/pipeline/execute/retry/my-pipe",
    });
  });

  it("auto-fetches resumable stages when retry_stages is omitted", async () => {
    mockRequest
      .mockResolvedValueOnce({
        data: {
          isResumable: true,
          groups: [{ info: [{ identifier: "deploy" }, { identifier: "verify" }] }],
        },
      })
      .mockResolvedValueOnce({ data: { planExecutionId: "exec-retry-2" } });

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "retry",
      resource_id: "my-pipe",
      params: { execution_id: "exec-123" },
    });
    expect(result.isError).toBeUndefined();
    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(mockRequest.mock.calls[0]![0]).toMatchObject({
      method: "GET",
      path: "/pipeline/api/pipeline/execute/exec-123/retryStages",
    });
    const retryCall = mockRequest.mock.calls[1]![0] as { params: Record<string, unknown> };
    expect(retryCall.params.retryStages).toEqual(["deploy", "verify"]);
  });

  it("auto retry_stages uses only failed stages in the first failed group", async () => {
    mockRequest
      .mockResolvedValueOnce({
        data: {
          isResumable: true,
          groups: [
            { info: [{ identifier: "build", status: "Success" }] },
            {
              info: [
                { identifier: "deploy", status: "Failed" },
                { identifier: "verify", status: "Success" },
              ],
            },
            { info: [{ identifier: "notify", status: "Failed" }] },
          ],
        },
      })
      .mockResolvedValueOnce({ data: { planExecutionId: "exec-retry-failed" } });

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "retry",
      resource_id: "my-pipe",
      params: { execution_id: "exec-123" },
    });
    expect(result.isError).toBeUndefined();
    const retryCall = mockRequest.mock.calls[1]![0] as { params: Record<string, unknown> };
    expect(retryCall.params.retryStages).toEqual(["deploy"]);
  });

  it("auto retry_stages stays inside one group when catalog omits status", async () => {
    mockRequest
      .mockResolvedValueOnce({
        data: {
          isResumable: true,
          groups: [
            { info: [{ identifier: "build" }] },
            { info: [{ identifier: "deploy" }] },
          ],
        },
      })
      .mockResolvedValueOnce({ data: { planExecutionId: "exec-retry-last-group" } });

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "retry",
      resource_id: "my-pipe",
      params: { execution_id: "exec-123" },
    });
    expect(result.isError).toBeUndefined();
    const retryCall = mockRequest.mock.calls[1]![0] as { params: Record<string, unknown> };
    expect(retryCall.params.retryStages).toEqual(["deploy"]);
  });

  it("resolves pipeline_id from execution get when retry only has execution_id", async () => {
    mockRequest
      .mockResolvedValueOnce({
        data: { pipelineExecutionSummary: { pipelineIdentifier: "resolved-pipe", planExecutionId: "exec-123" } },
      })
      .mockResolvedValueOnce({
        data: { isResumable: true, groups: [{ info: [{ identifier: "s1" }] }] },
      })
      .mockResolvedValueOnce({ data: { planExecutionId: "exec-retry-3" } });

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "retry",
      params: { execution_id: "exec-123" },
    });
    expect(result.isError).toBeUndefined();
    expect(mockRequest.mock.calls[0]![0]).toMatchObject({
      method: "GET",
      path: "/pipeline/api/pipelines/execution/v2/exec-123",
    });
    expect(mockRequest.mock.calls[2]![0]).toMatchObject({
      method: "POST",
      path: "/pipeline/api/pipeline/execute/retry/resolved-pipe",
    });
  });

  it("interrupts an execution with AbortAll as a query param", async () => {
    mockRequest.mockResolvedValueOnce({ data: { status: "SUCCESS" } });

    const result = await server.call("harness_execute", {
      resource_type: "execution",
      action: "interrupt",
      resource_id: "exec-running",
      params: { interrupt_type: "AbortAll" },
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as {
      method: string;
      path: string;
      params: Record<string, unknown>;
      body: unknown;
    };
    expect(callArgs.method).toBe("PUT");
    expect(callArgs.path).toBe("/pipeline/api/pipeline/execute/interrupt/exec-running");
    expect(callArgs.params.interruptType).toBe("AbortAll");
    expect(callArgs.body).toEqual({});
  });

  it("aliases pipeline+interrupt to execution.interrupt", async () => {
    mockRequest.mockResolvedValueOnce({ data: { status: "SUCCESS" } });

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "interrupt",
      resource_id: "exec-running",
      body: { interrupt_type: "usermarkedfailure" },
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { path: string; params: Record<string, unknown> };
    expect(callArgs.path).toBe("/pipeline/api/pipeline/execute/interrupt/exec-running");
    expect(callArgs.params.interruptType).toBe("UserMarkedFailure");
  });

  it("rejects unsupported interrupt_type values", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "execution",
      action: "interrupt",
      resource_id: "exec-running",
      params: { interrupt_type: "Pause" },
    });
    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({
      error: expect.stringContaining("AbortAll and UserMarkedFailure"),
    });
    expect(mockRequest).not.toHaveBeenCalled();
  });

  // Single-poll wait tests verify the wiring (extract execution_id, poll once,
  // merge envelope fields). Multi-poll backoff and abort handling are covered
  // by the unit tests in tests/utils/poll-execution.test.ts.
  it("extracts execution_id from the live planExecution.uuid response shape", async () => {
    // Real Harness response wraps the ID inside { planExecution: { uuid, metadata: { executionUuid } } }
    mockRequest
      .mockResolvedValueOnce({
        data: {
          planExecution: {
            uuid: "exec-wait-uuid",
            status: "RUNNING",
            metadata: { executionUuid: "exec-wait-uuid", pipelineIdentifier: "wait_pipe" },
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          pipelineExecutionSummary: {
            planExecutionId: "exec-wait-uuid",
            status: "Success",
            pipelineIdentifier: "wait_pipe",
            startTs: 1_700_000_000_000,
            endTs: 1_700_000_010_000,
          },
        },
      });

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "wait_pipe",
      wait: true,
      wait_poll_interval_seconds: 2,
      wait_timeout_seconds: 10,
    });

    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as Record<string, unknown>;
    expect(data.execution_status).toBe("Success");
    expect(data.execution_terminal).toBe(true);

    // Confirm the extracted ID was used to build the poll URL
    const pollCall = mockRequest.mock.calls[1]![0] as { path?: string };
    expect(pollCall.path).toBe("/pipeline/api/pipelines/execution/v2/exec-wait-uuid");
  });

  it("attaches a diagnose hint when the awaited execution fails", async () => {
    mockRequest
      .mockResolvedValueOnce({ data: { planExecutionId: "exec-wait-fail" } })
      .mockResolvedValueOnce({
        data: {
          pipelineExecutionSummary: {
            planExecutionId: "exec-wait-fail",
            status: "Failed",
            name: "Failing Pipeline",
            pipelineIdentifier: "fail_pipe",
            startTs: 1_700_000_000_000,
            endTs: 1_700_000_005_000,
          },
        },
      });

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "fail_pipe",
      wait: true,
      wait_poll_interval_seconds: 2,
      wait_timeout_seconds: 10,
    });

    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as Record<string, unknown>;
    expect(data.execution_status).toBe("Failed");
    expect(data._diagnose_hint).toEqual(expect.stringContaining("harness_diagnose"));
    expect(data._diagnose_hint).toEqual(expect.stringContaining("exec-wait-fail"));
  });

  it("does not suggest diagnose when wait times out before a terminal status", async () => {
    vi.useFakeTimers();
    try {
      mockRequest
        .mockResolvedValueOnce({ data: { planExecutionId: "exec-wait-running", status: "RUNNING" } })
        .mockResolvedValue({
          data: {
            pipelineExecutionSummary: {
              planExecutionId: "exec-wait-running",
              status: "Running",
              name: "Running Pipeline",
              pipelineIdentifier: "running_pipe",
              startTs: 1_700_000_000_000,
            },
          },
        });

      const pending = server.call("harness_execute", {
        resource_type: "pipeline",
        action: "run",
        resource_id: "running_pipe",
        wait: true,
        wait_poll_interval_seconds: 2,
        wait_timeout_seconds: 10,
      });

      for (let i = 0; i < 50; i++) {
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(1000);
      }

      const result = await pending;
      expect(result.isError).toBeUndefined();
      const data = parseResult(result) as { _wait?: { hint?: string }; execution_timed_out?: boolean };
      expect(data.execution_timed_out).toBe(true);
      expect(data._wait?.hint).toContain("wait for a terminal status");
      expect(data._wait?.hint).not.toContain("harness_diagnose");
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves trigger response and surfaces wait error when execution polling fails persistently", async () => {
    vi.useFakeTimers();
    try {
      mockRequest
        .mockResolvedValueOnce({ data: { planExecutionId: "exec-wait-error", status: "RUNNING" } })
        .mockRejectedValue(new Error("503 Service Unavailable"));

      const pending = server.call("harness_execute", {
        resource_type: "pipeline",
        action: "run",
        resource_id: "error_pipe",
        wait: true,
        wait_poll_interval_seconds: 2,
        wait_timeout_seconds: 60,
      });

      for (let i = 0; i < 100; i++) {
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(1000);
      }

      const result = await pending;
      expect(result.isError).toBeUndefined();

      const data = parseResult(result) as Record<string, unknown>;
      expect(data.planExecutionId).toBe("exec-wait-error");
      expect(data.execution_id).toBe("exec-wait-error");
      expect(data.execution_timed_out).toBeUndefined();
      expect(data._wait).toEqual(expect.objectContaining({
        error: expect.stringContaining("Polling execution exec-wait-error failed after 5 consecutive attempts"),
      }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("blocks when flat inputs have unmatchedRequired and no input_set_ids", async () => {
    // Template fetch returns a template with required + optional fields
    const mixedTemplate = `pipeline:
  identifier: "test_pipe"
  properties:
    ci:
      codebase:
        build: "<+input>"
  variables:
    - name: "DEPLOY"
      type: "String"
      value: "<+input>.default(true)"
`;
    mockRequest
      .mockResolvedValueOnce({ status: "SUCCESS", data: { inputSetTemplateYaml: mixedTemplate } }) // template fetch
      .mockResolvedValueOnce({ status: "SUCCESS", data: { content: [{ identifier: "my-set" }], totalElements: 1 } }); // input set list

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "test_pipe",
      inputs: { WRONG_KEY: "value" },
    });

    expect(result.isError).toBe(true);
    const errText = JSON.stringify(parseResult(result));
    expect(errText).toContain("required field");
    expect(errText).toContain("build");
    expect(errText).toContain("Expected keys");
  });

  it("allows execution when only unmatchedOptional remain", async () => {
    const optionalTemplate = `pipeline:
  identifier: "opt_pipe"
  variables:
    - name: "DEPLOY"
      type: "String"
      value: "<+input>.default(true)"
    - name: "BUILD"
      type: "String"
      value: "<+input>.default(false)"
`;
    mockRequest
      .mockResolvedValueOnce({ status: "SUCCESS", data: { inputSetTemplateYaml: optionalTemplate } }) // template
      .mockResolvedValueOnce({ data: { planExecutionId: "exec-opt" } }); // execute

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "opt_pipe",
      inputs: {},
    });

    expect(result.isError).toBeUndefined();
  });

  it("fails closed when input set materialization returns ERROR", async () => {
    mockRequest.mockResolvedValueOnce({
      status: "ERROR",
      message: "Input set not found",
      code: "INPUT_SET_NOT_FOUND",
    });

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "mat_pipe",
      input_set_ids: ["missing-set"],
    });

    expect(result.isError).toBe(true);
    const text = result.content[0]?.text ?? "";
    expect(text).toContain("Could not load input set(s) for execution");
    expect(text).toContain("Input set not found");
    expect(mockRequest).toHaveBeenCalledOnce();
  });

  it("materializes input_set_ids when inputs is an empty object", async () => {
    const inputSetYaml = `inputSet:
  pipeline:
    identifier: "skip_pipe"
    variables:
      - name: "branch"
        type: "String"
        value: "main"
`;
    mockRequest
      .mockResolvedValueOnce({ status: "SUCCESS", data: { inputSetYaml } })
      .mockResolvedValueOnce({ data: { planExecutionId: "exec-skip" } });

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "skip_pipe",
      inputs: {},
      input_set_ids: ["my-input-set"],
    });

    expect(result.isError).toBeUndefined();
    expect(mockRequest).toHaveBeenCalledTimes(2);
    const getCall = mockRequest.mock.calls[0]![0] as { method?: string; path?: string };
    expect(getCall.method).toBe("GET");
    expect(getCall.path).toContain("/pipeline/api/inputSets/");
    expect(getCall.path).toContain("my-input-set");

    const runCall = mockRequest.mock.calls[1]![0] as { method?: string; body?: string };
    expect(runCall.method).toBe("POST");
    expect(runCall.body).toContain("skip_pipe");
    expect(runCall.body).toContain("branch");
    expect(runCall.body).toContain("main");
    expect(runCall.body).not.toContain("<+input>");
  });

  it("forwards git branch/repo to the input set GET for a remote pipeline run", async () => {
    const inputSetYaml = `inputSet:
  pipeline:
    identifier: "remote_pipe"
    variables:
      - name: "env"
        type: "String"
        value: "prod"
`;
    mockRequest
      .mockResolvedValueOnce({ status: "SUCCESS", data: { inputSetYaml } }) // input set GET
      .mockResolvedValueOnce({ data: { planExecutionId: "exec-remote" } }); // execute

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "remote_pipe",
      input_set_ids: ["remote-set"],
      params: {
        store_type: "REMOTE",
        connector_ref: "gh_conn",
        repo_name: "my-repo",
        branch: "feature/x",
      },
    });

    expect(result.isError).toBeUndefined();
    const getCall = mockRequest.mock.calls[0]![0] as {
      method?: string;
      path?: string;
      params?: Record<string, string | undefined>;
    };
    expect(getCall.method).toBe("GET");
    expect(getCall.path).toContain("/pipeline/api/inputSets/remote-set");
    // Git context must reach the input-set GET, else a remote set silently
    // resolves from the repo's default branch (wrong values, no error).
    expect(getCall.params?.branch).toBe("feature/x");
    expect(getCall.params?.repoName).toBe("my-repo");
    expect(getCall.params?.connectorRef).toBe("gh_conn");
    expect(getCall.params?.storeType).toBe("REMOTE");
  });

  it("materializes input_set_ids before applying inline input overrides", async () => {
    const inputSetYaml = `inputSet:
  pipeline:
    identifier: "skip_pipe"
    variables:
      - name: "environment"
        type: "String"
        value: "prod"
      - name: "branch"
        type: "String"
        value: "main"
`;
    const templateWithRequired = `pipeline:
  identifier: "skip_pipe"
  variables:
    - name: "branch"
      type: "String"
      value: "<+input>"
    - name: "environment"
      type: "String"
      value: "<+input>"
`;
    mockRequest
      .mockResolvedValueOnce({ status: "SUCCESS", data: { inputSetYaml } }) // input set
      .mockResolvedValueOnce({ status: "SUCCESS", data: { inputSetTemplateYaml: templateWithRequired } }) // template
      .mockResolvedValueOnce({ data: { planExecutionId: "exec-skip" } }); // execute

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "skip_pipe",
      inputs: { branch: "feature" },
      input_set_ids: ["my-input-set"],
    });

    expect(result.isError).toBeUndefined();
    expect(mockRequest).toHaveBeenCalledTimes(3);

    const getCall = mockRequest.mock.calls[0]![0] as { method?: string; path?: string };
    expect(getCall.method).toBe("GET");
    expect(getCall.path).toContain("/pipeline/api/inputSets/");
    expect(getCall.path).toContain("my-input-set");

    const templateCall = mockRequest.mock.calls[1]![0] as { method?: string; path?: string };
    expect(templateCall.method).toBe("POST");
    expect(templateCall.path).toBe("/pipeline/api/inputSets/template");

    const runCall = mockRequest.mock.calls[2]![0] as {
      method?: string;
      body?: string;
      params?: Record<string, string | string[] | undefined>;
    };
    expect(runCall.method).toBe("POST");
    expect(runCall.body).toContain("branch");
    expect(runCall.body).toContain("feature");
    expect(runCall.body).toContain("environment");
    expect(runCall.body).toContain("prod");
    expect(runCall.body).not.toContain("<+input>");
    expect(runCall.params?.inputSetIdentifiers).toBeUndefined();
  });

  it("uses pipeline_branch for both remote input-set materialization and runtime template resolution", async () => {
    const inputSetYaml = `inputSet:
  pipeline:
    identifier: "remote_override_pipe"
    variables:
      - name: "environment"
        type: "String"
        value: "prod"
      - name: "branch"
        type: "String"
        value: "main"
`;
    const templateWithRequired = `pipeline:
  identifier: "remote_override_pipe"
  variables:
    - name: "branch"
      type: "String"
      value: "<+input>"
    - name: "environment"
      type: "String"
      value: "<+input>"
`;
    mockRequest
      .mockResolvedValueOnce({ status: "SUCCESS", data: { inputSetYaml } }) // input set
      .mockResolvedValueOnce({ status: "SUCCESS", data: { inputSetTemplateYaml: templateWithRequired } }) // template
      .mockResolvedValueOnce({ data: { planExecutionId: "exec-remote-override" } }); // execute

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "remote_override_pipe",
      inputs: { environment: "staging" },
      input_set_ids: ["remote-set"],
      params: {
        store_type: "REMOTE",
        connector_ref: "gh_conn",
        repo_name: "my-repo",
        pipeline_branch: "feature/x",
        branch: "feature/alias",
      },
    });

    expect(result.isError).toBeUndefined();
    expect(mockRequest).toHaveBeenCalledTimes(3);

    const getCall = mockRequest.mock.calls[0]![0] as {
      method?: string;
      params?: Record<string, string | undefined>;
    };
    expect(getCall.method).toBe("GET");
    expect(getCall.params?.branch).toBe("feature/x");
    expect(getCall.params?.repoName).toBe("my-repo");
    expect(getCall.params?.connectorRef).toBe("gh_conn");
    expect(getCall.params?.storeType).toBe("REMOTE");

    const templateCall = mockRequest.mock.calls[1]![0] as {
      method?: string;
      path?: string;
      params?: Record<string, string | undefined>;
    };
    expect(templateCall.method).toBe("POST");
    expect(templateCall.path).toBe("/pipeline/api/inputSets/template");
    expect(templateCall.params?.branch).toBe("feature/x");
    expect(templateCall.params?.repoName).toBe("my-repo");
    expect(templateCall.params?.connectorRef).toBe("gh_conn");
    expect(templateCall.params?.storeType).toBe("REMOTE");

    const runCall = mockRequest.mock.calls[2]![0] as {
      method?: string;
      body?: string;
      params?: Record<string, string | string[] | undefined>;
    };
    expect(runCall.method).toBe("POST");
    expect(runCall.body).toContain("environment");
    expect(runCall.body).toContain("staging");
    expect(runCall.body).toContain("branch");
    expect(runCall.body).toContain("main");
    expect(runCall.params?.branch).toBe("feature/x");
    expect(runCall.params).not.toHaveProperty("pipelineBranchName");
    expect(runCall.params?.inputSetIdentifiers).toBeUndefined();
  });

  it("forwards remote Git context during flat-input runtime template resolution without input_set_ids", async () => {
    const templateWithRequired = `pipeline:
  identifier: "remote_flat_pipe"
  variables:
    - name: "environment"
      type: "String"
      value: "<+input>"
`;
    mockRequest
      .mockResolvedValueOnce({ status: "SUCCESS", data: { inputSetTemplateYaml: templateWithRequired } })
      .mockResolvedValueOnce({ data: { planExecutionId: "exec-remote-flat" } });

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "remote_flat_pipe",
      inputs: { environment: "staging" },
      params: {
        store_type: "REMOTE",
        connector_ref: "gh_conn",
        repo_name: "my-repo",
        pipeline_branch: "feature/x",
      },
    });

    expect(result.isError).toBeUndefined();
    expect(mockRequest).toHaveBeenCalledTimes(2);

    const templateCall = mockRequest.mock.calls[0]![0] as {
      method?: string;
      path?: string;
      params?: Record<string, string | undefined>;
    };
    expect(templateCall.method).toBe("POST");
    expect(templateCall.path).toBe("/pipeline/api/inputSets/template");
    expect(templateCall.params?.branch).toBe("feature/x");
    expect(templateCall.params?.repoName).toBe("my-repo");
    expect(templateCall.params?.connectorRef).toBe("gh_conn");
    expect(templateCall.params?.storeType).toBe("REMOTE");
  });

  it("merges input_set_ids into a full pipeline YAML STRING passed as inputs", async () => {
    const inputSetYaml = `inputSet:
  pipeline:
    identifier: "str_pipe"
    variables:
      - name: "environment"
        type: "String"
        value: "prod"
      - name: "branch"
        type: "String"
        value: "main"
`;
    // Caller passes a full pipeline document as a YAML string alongside an
    // input set. Previously this skipped materialization and dropped the set.
    const inlineYaml = `pipeline:
  identifier: "str_pipe"
  variables:
    - name: "branch"
      type: "String"
      value: "feature"
`;
    mockRequest
      .mockResolvedValueOnce({ status: "SUCCESS", data: { inputSetYaml } }) // input set GET
      .mockResolvedValueOnce({ data: { planExecutionId: "exec-str" } }); // execute

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "str_pipe",
      inputs: inlineYaml,
      input_set_ids: ["my-input-set"],
    });

    expect(result.isError).toBeUndefined();
    // Only the input set GET + the execute POST — no template fetch needed.
    expect(mockRequest).toHaveBeenCalledTimes(2);

    const getCall = mockRequest.mock.calls[0]![0] as { method?: string; path?: string };
    expect(getCall.method).toBe("GET");
    expect(getCall.path).toContain("/pipeline/api/inputSets/");
    expect(getCall.path).toContain("my-input-set");

    const runCall = mockRequest.mock.calls[1]![0] as {
      method?: string;
      body?: string;
      params?: Record<string, string | string[] | undefined>;
    };
    expect(runCall.method).toBe("POST");
    // Input set base value present...
    expect(runCall.body).toContain("environment");
    expect(runCall.body).toContain("prod");
    // ...and the caller's inline override wins for branch.
    expect(runCall.body).toContain("feature");
    expect(runCall.body).not.toContain("main");
    // Input set applied via body, not the ignored query param.
    expect(runCall.params?.inputSetIdentifiers).toBeUndefined();
  });

  it("merges input_set_ids into a full pipeline OBJECT passed as inputs", async () => {
    const inputSetYaml = `inputSet:
  pipeline:
    identifier: "obj_pipe"
    variables:
      - name: "environment"
        type: "String"
        value: "prod"
`;
    mockRequest
      .mockResolvedValueOnce({ status: "SUCCESS", data: { inputSetYaml } }) // input set GET
      .mockResolvedValueOnce({ data: { planExecutionId: "exec-obj" } }); // execute

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "obj_pipe",
      inputs: {
        pipeline: {
          identifier: "obj_pipe",
          variables: [{ name: "branch", type: "String", value: "feature" }],
        },
      },
      input_set_ids: ["my-input-set"],
    });

    expect(result.isError).toBeUndefined();
    const runCall = mockRequest.mock.calls[mockRequest.mock.calls.length - 1]![0] as {
      body?: string;
      params?: Record<string, string | string[] | undefined>;
    };
    // Input set base + caller override both present in the merged body.
    expect(runCall.body).toContain("environment");
    expect(runCall.body).toContain("prod");
    expect(runCall.body).toContain("feature");
    expect(runCall.params?.inputSetIdentifiers).toBeUndefined();
  });

  it("includes _inputResolution metadata on successful auto-resolved execution", async () => {
    const simpleTemplate = `pipeline:
  identifier: "meta_pipe"
  variables:
    - name: "tag"
      type: "String"
      value: "<+input>"
    - name: "REGISTRY"
      type: "String"
      value: "<+input>.default(docker.io)"
`;
    mockRequest
      .mockResolvedValueOnce({ status: "SUCCESS", data: { inputSetTemplateYaml: simpleTemplate } }) // template
      .mockResolvedValueOnce({ data: { planExecutionId: "exec-meta" } }); // execute

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "meta_pipe",
      inputs: { tag: "v1.0" },
    });

    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { _inputResolution: { mode: string; matched: string[]; defaulted?: string[] } };
    expect(data._inputResolution).toBeDefined();
    expect(data._inputResolution.mode).toBe("auto_resolved");
    expect(data._inputResolution.matched).toContain("tag");
    expect(data._inputResolution.defaulted).toContain("REGISTRY");
  });

  it("fails closed when auto-resolving pipeline runtime inputs fails", async () => {
    mockRequest.mockRejectedValueOnce(new Error("template service unavailable"));

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "fail_closed_pipe",
      inputs: { branch: "main" },
    });

    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({
      error: expect.stringContaining("Could not auto-resolve runtime inputs"),
    });
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockRequest.mock.calls[0]![0]).toMatchObject({
      method: "POST",
      path: "/pipeline/api/inputSets/template",
    });
  });

  it("includes structural field hints in pre-flight error", async () => {
    const structuralTemplate = `pipeline:
  identifier: "struct_pipe"
  properties:
    ci:
      codebase:
        build: "<+input>"
        repoName: "<+input>"
`;
    mockRequest
      .mockResolvedValueOnce({ status: "SUCCESS", data: { inputSetTemplateYaml: structuralTemplate } }) // template
      .mockResolvedValueOnce({ status: "SUCCESS", data: { content: [], totalElements: 0 } }); // input set list (empty)

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "struct_pipe",
      inputs: { something: "wrong" },
    });

    expect(result.isError).toBe(true);
    const errText = JSON.stringify(parseResult(result));
    expect(errText).toContain("build");
    expect(errText).toContain("repoName");
  });

  it("imports pipeline from external Git repo via import action", async () => {
    mockRequest.mockResolvedValueOnce({ data: { identifier: "imported-pipe" } });

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "import",
      params: {
        connector_ref: "my_github",
        repo_name: "my-repo",
        branch: "main",
        file_path: ".harness/my-pipe.yaml",
      },
      body: {
        pipeline_name: "My Imported Pipeline",
        pipeline_description: "Imported from GitHub",
      },
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string; params: Record<string, unknown>; body: unknown };
    expect(callArgs.method).toBe("POST");
    expect(callArgs.path).toContain("/pipeline/api/pipelines/import");
    expect(callArgs.params.connectorRef).toBe("my_github");
    expect(callArgs.params.repoName).toBe("my-repo");
    expect(callArgs.params.branch).toBe("main");
    expect(callArgs.params.filePath).toBe(".harness/my-pipe.yaml");
    expect(callArgs.body).toEqual({
      pipelineName: "My Imported Pipeline",
      pipelineDescription: "Imported from GitHub",
      orgIdentifier: "default",
      projectIdentifier: "test-project",
    });
  });

  it("fails fast when pipeline import is missing Git params", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "import",
      body: { pipelineName: "No Git" },
    });
    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({
      error: expect.stringMatching(/repo_name.*branch.*file_path/),
    });
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("hoists Git import fields from body onto query params", async () => {
    mockRequest.mockResolvedValueOnce({ data: { identifier: "hoisted-pipe" } });

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "import",
      body: {
        connector_ref: "my_github",
        repo_name: "my-repo",
        branch: "main",
        file_path: ".harness/my-pipe.yaml",
      },
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { params: Record<string, unknown>; body: unknown };
    expect(callArgs.params.connectorRef).toBe("my_github");
    expect(callArgs.params.repoName).toBe("my-repo");
    expect(callArgs.params.filePath).toBe(".harness/my-pipe.yaml");
    expect(callArgs.body).toEqual({
      pipelineName: "",
      pipelineDescription: "",
      orgIdentifier: "default",
      projectIdentifier: "test-project",
    });
  });

  it("imports pipeline from Harness Code repo via import action", async () => {
    mockRequest.mockResolvedValueOnce({ data: { identifier: "hc-imported" } });

    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "import",
      params: {
        is_harness_code_repo: true,
        repo_name: "product-management",
        branch: "main",
        file_path: ".harness/my-pipe.yaml",
      },
      body: {
        pipeline_name: "HC Pipeline",
      },
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { params: Record<string, unknown> };
    expect(callArgs.params.isHarnessCodeRepo).toBe(true);
    expect(callArgs.params.repoName).toBe("product-management");
    // No connectorRef for Harness Code
    expect(callArgs.params.connectorRef).toBeUndefined();
  });

  it("batch HQL validate is allowed in read-only mode (read-risk action), matching the single-query contract", async () => {
    // Regression: the batch read-only gate must be risk-based — mirroring
    // registry.dispatchExecute() — so a read-safe action (hql validate, which
    // is risk:"read") still fans out in read-only mode instead of being blocked
    // by a tool-family check. Write-risk actions are gated by the same `risk`
    // comparison before any query is dispatched.
    const roServer = makeMcpServer("accept");
    const roRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "knowledge-graph", HARNESS_READ_ONLY: true }));
    const roRequest = vi.fn().mockResolvedValue({ is_valid: true, errors: [] });
    const roClient = makeClient(roRequest);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(roServer, roRegistry, roClient, makeConfig({ HARNESS_READ_ONLY: true }));

    const result = await roServer.call("harness_execute", {
      resource_type: "hql_query",
      action: "validate",
      queries: [{ query_string: "find view \"x\"" }],
      confirm: true,
    });

    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { summary: { total: number; succeeded: number } };
    expect(data.summary).toMatchObject({ total: 1, succeeded: 1 });
    expect(roRequest).toHaveBeenCalledTimes(1);
  });

  it("policy dry_run runs in read-only mode without a confirmation prompt and maps resource_id to identifier", async () => {
    const roServer = makeMcpServer("decline");
    const roRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "governance", HARNESS_READ_ONLY: true }));
    const roRequest = vi.fn().mockResolvedValue({ summary: { total: 1, passed: 1, failed: 0, errors: 0 }, results: [] });
    const roClient = makeClient(roRequest);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(roServer, roRegistry, roClient, makeConfig({ HARNESS_READ_ONLY: true }));

    const result = await roServer.call("harness_execute", {
      resource_type: "policy",
      action: "dry_run",
      resource_id: "my_policy",
      body: { rego: "package x", type: "pipeline" },
    });

    expect(result.isError).toBeUndefined();
    const call = roRequest.mock.calls[0]![0] as { method: string; path: string; body: unknown };
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/pm/api/v1/policies/dry-run");
    expect(call.body).toEqual({ rego: "package x", type: "pipeline", identifier: "my_policy" });
    expect(parseResult(result)).toMatchObject({ summary: { total: 1, passed: 1 } });
  });

  describe("policy dry_run scope", () => {
    async function dryRun(args: Record<string, unknown>) {
      const govServer = makeMcpServer("none");
      const govRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "governance" }));
      const govRequest = vi.fn().mockResolvedValue({ summary: { total: 0, passed: 0, failed: 0, errors: 0 }, results: [] });
      const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
      registerExecuteTool(govServer, govRegistry, makeClient(govRequest), makeConfig());
      const result = await govServer.call("harness_execute", {
        action: "dry_run",
        body: { rego: "package x", type: "pipeline" },
        ...args,
      });
      expect(result.isError, JSON.stringify(parseResult(result))).toBeUndefined();
      return govRequest.mock.calls[0]![0] as { path: string; params: Record<string, unknown>; body: Record<string, unknown> };
    }

    it.each([
      ["account", { resource_scope: "account" }, {}],
      ["org", { resource_scope: "org", org_id: "o1" }, { orgIdentifier: "o1" }],
      ["project", { org_id: "o1", project_id: "p1" }, { orgIdentifier: "o1", projectIdentifier: "p1" }],
    ])("sends %s scope query params for explicit scope", async (_name, args, wantScope) => {
      const call = await dryRun({ resource_type: "policy", ...args });
      expect(call.path).toBe("/pm/api/v1/policies/dry-run");
      expect({ orgIdentifier: call.params.orgIdentifier, projectIdentifier: call.params.projectIdentifier })
        .toEqual({ orgIdentifier: undefined, projectIdentifier: undefined, ...wantScope });
    });

    it.each([
      ["account", "https://app.harness.io/ng/account/test-account/settings/governance/policies/edit/my_policy", {}],
      ["org", "https://app.harness.io/ng/account/test-account/settings/organizations/o1/setup/governance/policies/edit/my_policy", { orgIdentifier: "o1" }],
      ["project", "https://app.harness.io/ng/account/test-account/all/orgs/o1/projects/p1/settings/governance/policies/edit/my_policy", { orgIdentifier: "o1", projectIdentifier: "p1" }],
    ])("derives %s scope and the edited policy from a policy URL", async (_name, url, wantScope) => {
      const call = await dryRun({ url });
      expect({ orgIdentifier: call.params.orgIdentifier, projectIdentifier: call.params.projectIdentifier })
        .toEqual({ orgIdentifier: undefined, projectIdentifier: undefined, ...wantScope });
      expect(call.body).toEqual({ rego: "package x", type: "pipeline", identifier: "my_policy" });
    });
  });

  it("batch HQL validate fans out and returns a per-query summary when allowed", async () => {
    const kgServer = makeMcpServer("accept");
    const kgRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "knowledge-graph" }));
    const kgRequest = vi.fn().mockResolvedValue({ is_valid: true, errors: [] });
    const kgClient = makeClient(kgRequest);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(kgServer, kgRegistry, kgClient, makeConfig());

    const result = await kgServer.call("harness_execute", {
      resource_type: "hql_query",
      action: "validate",
      queries: [
        { query_string: "find view \"a\"" },
        { query_string: "find view \"b\"" },
      ],
      confirm: true,
    });

    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as {
      results: { query_string: string; success: boolean }[];
      summary: { total: number; succeeded: number; failed: number };
    };
    expect(data.summary).toEqual({ total: 2, succeeded: 2, failed: 0 });
    expect(data.results.map((r) => r.query_string)).toEqual(["find view \"a\"", "find view \"b\""]);
    expect(data.results.every((r) => r.success)).toBe(true);
    expect(kgRequest).toHaveBeenCalledTimes(2);
  });

  describe("pipeline_dynamic_execution.run — public tool contract", () => {
    it("validates body must be an object — strict clients sending a string body are rejected", async () => {
      const schema = server.schema("harness_execute") as { inputSchema: Record<string, { safeParse: (v: unknown) => { success: boolean } }> };
      const bodySchema = schema.inputSchema.body!;
      // The shared harness_execute tool types `body` as a record. Strict MCP
      // clients enforce this — a raw YAML string fails Zod parsing before the
      // registry/bodyBuilder ever runs. The describe surface must not advertise
      // a shape strict clients cannot use.
      expect(bodySchema.safeParse("pipeline:\n  identifier: x").success).toBe(false);
      expect(bodySchema.safeParse({ yaml: "pipeline: {}" }).success).toBe(true);
      expect(bodySchema.safeParse({ yaml: { pipeline: { identifier: "x" } } }).success).toBe(true);
    });

    it("end-to-end: harness_execute(action='run') sends body.yaml as the API body", async () => {
      mockRequest.mockResolvedValueOnce({
        execution_details: { execution_id: "exec-tool-1", status: "RUNNING" },
      });

      const result = await server.call("harness_execute", {
        resource_type: "pipeline_dynamic_execution",
        action: "run",
        resource_id: "Deploy_Web_Application",
        org_id: "myorg",
        project_id: "myproj",
        body: { yaml: "pipeline:\n  identifier: dynamic\n" },
      });

      expect(result.isError).toBeUndefined();
      const data = parseResult(result) as { execution_id: string; status: string; openInHarness?: string };
      expect(data.execution_id).toBe("exec-tool-1");
      expect(data.status).toBe("RUNNING");
      expect(data.openInHarness).toContain("/orgs/myorg/projects/myproj/pipelines/Deploy_Web_Application/");
      expect(data.openInHarness).toContain("/deployments/exec-tool-1/pipeline");

      const postCall = mockRequest.mock.calls.find((c) => (c[0] as { method?: string }).method === "POST" && (c[0] as { path?: string }).path?.includes("/execute/dynamic"));
      expect(postCall, "expected a POST to /execute/dynamic").toBeDefined();
      const req = postCall![0] as { path: string; body: unknown; params?: Record<string, unknown> };
      expect(req.path).toBe("/v1/orgs/myorg/projects/myproj/pipelines/Deploy_Web_Application/execute/dynamic");
      expect(req.body).toEqual({ yaml: "pipeline:\n  identifier: dynamic\n" });
    });

    it("rejects stage selection before invoking the dynamic execution endpoint", async () => {
      const result = await server.call("harness_execute", {
        resource_type: "pipeline_dynamic_execution",
        action: "run",
        resource_id: "p1",
        body: { yaml: "pipeline: {}\n" },
        params: { stage_identifiers: ["Build"] },
      });

      expect(result.isError).toBe(true);
      expect(parseResult(result)).toMatchObject({
        error: "params.stage_identifiers is supported only for resource_type='pipeline' with action='run'.",
      });
      expect(mockRequest).not.toHaveBeenCalled();
    });

    it("end-to-end: passes module_type / notes / notify_only_user via params", async () => {
      mockRequest.mockResolvedValueOnce({
        execution_details: { execution_id: "exec-tool-2", status: "RUNNING" },
      });

      const result = await server.call("harness_execute", {
        resource_type: "pipeline_dynamic_execution",
        action: "run",
        resource_id: "p1",
        body: { yaml: "pipeline: {}\n" },
        params: { module_type: "CI", notes: "agent run", notify_only_user: true },
      });

      expect(result.isError).toBeUndefined();
      const postCall = mockRequest.mock.calls.find((c) => (c[0] as { method?: string }).method === "POST" && (c[0] as { path?: string }).path?.includes("/execute/dynamic"));
      expect(postCall).toBeDefined();
      const req = postCall![0] as { params?: Record<string, unknown> };
      expect(req.params).toMatchObject({
        moduleType: "CI",
        notes: "agent run",
        notify_only_user: true,
      });
    });

    it("returns a clear error when body.yaml is missing", async () => {
      const result = await server.call("harness_execute", {
        resource_type: "pipeline_dynamic_execution",
        action: "run",
        resource_id: "p1",
        body: { somethingElse: "wrong" },
      });

      expect(result.isError).toBe(true);
      expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("body.yaml") });
    });

    it("is blocked in read-only mode because run is risk:'high_write' (and does NOT prompt the user)", async () => {
      // Mirrors registry.dispatchExecute()'s risk-based gate: a high_write
      // action must NOT execute under HARNESS_READ_ONLY=true. This guards the
      // policy contract documented in TC-pdyn-005.
      //
      // Regression for Cursor PR #351 finding: the read-only gate must fire
      // BEFORE elicitation, otherwise users get prompted to approve writes
      // that can never run, AND the rejection escapes the new
      // outcome:"blocked" audit surface.
      const roServer = makeMcpServer("accept");
      const roRegistry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pipelines", HARNESS_READ_ONLY: true }));
      const roRequest = vi.fn();
      const roClient = makeClient(roRequest);
      const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
      registerExecuteTool(roServer, roRegistry, roClient, makeConfig({ HARNESS_READ_ONLY: true }));

      const result = await roServer.call("harness_execute", {
        resource_type: "pipeline_dynamic_execution",
        action: "run",
        resource_id: "p1",
        body: { yaml: "pipeline: {}\n" },
      });

      expect(result.isError).toBe(true);
      expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("Read-only mode") });
      expect(roRequest).not.toHaveBeenCalled();
      expect(roServer.server.elicitInput).not.toHaveBeenCalled();
    });
  });
});

describe("harness_describe", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let registry: Registry;

  beforeEach(async () => {
    server = makeMcpServer();
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pipelines" }));
    const { registerDescribeTool } = await import("../../src/tools/harness-describe.js");
    registerDescribeTool(server, registry);
  });

  it("returns compact summary when no args provided", async () => {
    const result = await server.call("harness_describe", {});
    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { total_resource_types: number; hint: string };
    expect(data.total_resource_types).toBeGreaterThan(0);
    expect(data.hint).toContain("harness_describe");
  });

  it("returns details for a specific resource_type", async () => {
    const result = await server.call("harness_describe", { resource_type: "pipeline" });
    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { resource_type: string; operations: unknown[] };
    expect(data.resource_type).toBe("pipeline");
    expect(data.operations.length).toBeGreaterThan(0);
  });

  it("describes the pipeline_v1 runtime input template workflow", async () => {
    const result = await server.call("harness_describe", { resource_type: "pipeline_v1" });

    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as {
      executeHint?: string;
      relatedResources?: Array<{ resourceType: string }>;
      executeActions?: Array<{
        action: string;
        bodySchema?: { description: string; fields: unknown[] };
      }>;
    };
    expect(data.executeHint).toContain("runtime_input_template_v1");
    expect(data.relatedResources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ resourceType: "runtime_input_template_v1" }),
      ]),
    );
    const run = data.executeActions?.find((action) => action.action === "run");
    expect(run?.bodySchema?.description).toContain("top-level harness_execute inputs");
    expect(run?.bodySchema?.fields).toEqual([]);
  });

  it("describes account/org/project scope support for multi-scope resources", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "connectors" }));
    const connectorServer = makeMcpServer();
    const { registerDescribeTool } = await import("../../src/tools/harness-describe.js");
    registerDescribeTool(connectorServer, registry);

    const result = await connectorServer.call("harness_describe", { resource_type: "connector" });

    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { supportedScopes?: string[]; scopeHint?: string };
    expect(data.supportedScopes).toEqual(["account", "org", "project"]);
    expect(data.scopeHint).toContain("resource_scope='account'");
  });

  it("exposes paramsSchema for pull request operations and execute actions", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pull-requests" }));
    const pullRequestServer = makeMcpServer();
    const { registerDescribeTool } = await import("../../src/tools/harness-describe.js");
    registerDescribeTool(pullRequestServer, registry);

    const result = await pullRequestServer.call("harness_describe", { resource_type: "pull_request" });

    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as {
      operations: Array<{ operation: string; paramsSchema?: { fields: Array<{ name: string; required: boolean }> } }>;
      executeActions: Array<{ action: string; paramsSchema?: { fields: Array<{ name: string; required: boolean }> } }>;
    };
    const create = data.operations.find((op) => op.operation === "create");
    expect(create?.paramsSchema?.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "repo_id", required: true }),
      ]),
    );

    const merge = data.executeActions.find((action) => action.action === "merge");
    expect(merge?.paramsSchema?.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "repo_id", required: true }),
        expect.objectContaining({ name: "pr_number", required: true }),
      ]),
    );
  });

  it("exposes the policy dry_run action and rego_version enums", async () => {
    const govServer = makeMcpServer();
    const { registerDescribeTool } = await import("../../src/tools/harness-describe.js");
    registerDescribeTool(govServer, new Registry(makeConfig({ HARNESS_TOOLSETS: "governance" })));

    const result = await govServer.call("harness_describe", { resource_type: "policy" });

    expect(result.isError).toBeUndefined();
    type Field = { name: string; required: boolean; enum?: string[] };
    const data = parseResult(result) as {
      operations: Array<{ operation: string; bodySchema?: { fields: Field[] } }>;
      executeActions: Array<{ action: string; method: string; bodySchema?: { fields: Field[] } }>;
    };
    const dryRun = data.executeActions.find((a) => a.action === "dry_run");
    expect(dryRun?.method).toBe("POST");
    expect(dryRun?.bodySchema?.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "rego", required: true }),
        expect.objectContaining({ name: "type", required: true }),
        expect.objectContaining({ name: "identifier", required: false }),
        expect.objectContaining({ name: "rego_version", required: false, enum: ["v0", "v1"] }),
      ]),
    );
    for (const op of ["create", "update"]) {
      const fields = data.operations.find((o) => o.operation === op)?.bodySchema?.fields;
      expect(fields, op).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "rego_version", required: false, enum: ["v0", "v1"] })]),
      );
    }
  });

  it("exposes File Store list_children shorthands as paramsSchema and only FileStoreNode fields as bodySchema", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "file_store" }));
    const fileStoreServer = makeMcpServer();
    const { registerDescribeTool } = await import("../../src/tools/harness-describe.js");
    registerDescribeTool(fileStoreServer, registry);

    const result = await fileStoreServer.call("harness_describe", { resource_type: "file_store" });

    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as {
      executeActions: Array<{
        action: string;
        paramsSchema?: { fields: Array<{ name: string; required: boolean; description?: string }> };
        bodySchema?: { fields: Array<{ name: string; required: boolean; description?: string }> };
      }>;
    };
    const listChildren = data.executeActions.find((action) => action.action === "list_children");
    expect(listChildren?.paramsSchema?.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "file_store_id" }),
        expect.objectContaining({ name: "folder_identifier" }),
        expect.objectContaining({ name: "folder_name" }),
        expect.objectContaining({ name: "node_type", description: expect.stringContaining("FOLDER only") }),
      ]),
    );
    expect(listChildren?.bodySchema?.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "identifier", required: true }),
        expect.objectContaining({ name: "name", required: true }),
        expect.objectContaining({ name: "type", required: true, description: expect.stringContaining("FOLDER only") }),
      ]),
    );
    const bodyFieldNames = listChildren?.bodySchema?.fields.map((field) => field.name) ?? [];
    expect(bodyFieldNames).not.toContain("file_store_id");
    expect(bodyFieldNames).not.toContain("folder_identifier");
    expect(bodyFieldNames).not.toContain("folder_name");
  });

  it("returns error hint for unknown resource_type", async () => {
    const result = await server.call("harness_describe", { resource_type: "nonexistent" });
    expect(result.isError).toBeUndefined(); // describe intentionally doesn't set isError
    const data = parseResult(result) as { error: string };
    expect(data.error).toContain("Unknown resource_type");
  });

  it("filters by toolset", async () => {
    const result = await server.call("harness_describe", { toolset: "pipelines" });
    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { toolset: string; displayName: string };
    expect(data.toolset).toBe("pipelines");
    expect(data.displayName).toBe("Pipelines");
  });

  it("returns error for unknown toolset", async () => {
    const result = await server.call("harness_describe", { toolset: "nonexistent" });
    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { error: string };
    expect(data.error).toContain("Unknown toolset");
  });

  it("searches by keyword", async () => {
    const result = await server.call("harness_describe", { search_term: "pipeline" });
    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { total_results: number; resource_types: unknown[] };
    expect(data.total_results).toBeGreaterThan(0);
  });
});

describe("harness_search", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let registry: Registry;
  let client: HarnessClient;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer();
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pipelines" }));
    mockRequest = vi.fn().mockResolvedValue({ data: { content: [{ identifier: "p1" }], totalElements: 1 } });
    client = makeClient(mockRequest);
    const { registerSearchTool } = await import("../../src/tools/harness-search.js");
    registerSearchTool(server, registry, client);
  });

  it("searches across all listable types by default", async () => {
    const result = await server.call("harness_search", { query: "deploy" });
    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { total_matches: number; searched_types: number };
    expect(data.searched_types).toBeGreaterThan(0);
  });

  it("limits to specified resource_types", async () => {
    const result = await server.call("harness_search", {
      query: "deploy",
      resource_types: ["pipeline"],
    });
    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { searched_types: number };
    expect(data.searched_types).toBe(1);
  });

  it("documents resource_scope in the registered input schema", () => {
    const schema = server.schema("harness_search") as {
      inputSchema: { resource_scope?: { description?: string | null } };
    };
    expect(schema.inputSchema.resource_scope?.description).toContain("do not use account to skip a known org/project");
  });

  it("passes explicit account resource_scope through to searched resources", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "connectors" }));
    mockRequest = vi.fn().mockResolvedValue({
      data: { content: [{ identifier: "bitbucket" }], totalElements: 1 },
    });
    client = makeClient(mockRequest);
    const searchServer = makeMcpServer();
    const { registerSearchTool } = await import("../../src/tools/harness-search.js");
    registerSearchTool(searchServer, registry, client);

    const result = await searchServer.call("harness_search", {
      query: "bitbucket",
      resource_types: ["connector"],
      resource_scope: "account",
    });

    expect(result.isError).toBeUndefined();
    const call = mockRequest.mock.calls[0]![0] as { params: Record<string, unknown> };
    expect(call.params.orgIdentifier).toBeUndefined();
    expect(call.params.projectIdentifier).toBeUndefined();
  });

  it("filters broad scoped searches to resource types that support the requested scope", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pipelines,connectors" }));
    mockRequest = vi.fn().mockResolvedValue({
      data: { content: [{ identifier: "github" }], totalElements: 1 },
    });
    client = makeClient(mockRequest);
    const searchServer = makeMcpServer();
    const { registerSearchTool } = await import("../../src/tools/harness-search.js");
    registerSearchTool(searchServer, registry, client);

    const result = await searchServer.call("harness_search", {
      query: "github",
      resource_scope: "account",
    });

    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { searched_types: number; errors?: Record<string, string> };
    expect(data.searched_types).toBeGreaterThan(0);
    expect(data.searched_types).toBeLessThan(registry.getTypesForOperation("list").length);
    expect(data.errors).toBeUndefined();
    expect(mockRequest).toHaveBeenCalledTimes(data.searched_types);
    const paths = mockRequest.mock.calls.map((call) => (call[0] as { path: string }).path);
    expect(paths).toContain("/ng/api/connectors/listV2");
    // pipeline now supports account scope (PIPE_ACCOUNT_ORG_LEVEL_PIPELINES), so it's included.
    expect(paths.some((path) => path.startsWith("/pipeline/api"))).toBe(true);
  });

  it("uses account resource_scope from account-level URLs during search", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "connectors" }));
    mockRequest = vi.fn().mockResolvedValue({
      data: { content: [{ identifier: "github" }], totalElements: 1 },
    });
    client = makeClient(mockRequest);
    const searchServer = makeMcpServer();
    const { registerSearchTool } = await import("../../src/tools/harness-search.js");
    registerSearchTool(searchServer, registry, client);

    const result = await searchServer.call("harness_search", {
      query: "github",
      resource_types: ["connector"],
      url: "https://app.harness.io/ng/account/test-account/all/settings/connectors",
    });

    expect(result.isError).toBeUndefined();
    const call = mockRequest.mock.calls[0]![0] as { params: Record<string, unknown> };
    expect(call.params.orgIdentifier).toBeUndefined();
    expect(call.params.projectIdentifier).toBeUndefined();
  });

  it("filters broad account-level URL searches to compatible resource types", async () => {
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pipelines,connectors" }));
    mockRequest = vi.fn().mockResolvedValue({
      data: { content: [{ identifier: "github" }], totalElements: 1 },
    });
    client = makeClient(mockRequest);
    const searchServer = makeMcpServer();
    const { registerSearchTool } = await import("../../src/tools/harness-search.js");
    registerSearchTool(searchServer, registry, client);

    const result = await searchServer.call("harness_search", {
      query: "github",
      url: "https://app.harness.io/ng/account/test-account/all/settings/connectors",
    });

    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { searched_types: number; errors?: Record<string, string> };
    expect(data.searched_types).toBeGreaterThan(0);
    expect(data.searched_types).toBeLessThan(registry.getTypesForOperation("list").length);
    expect(data.errors).toBeUndefined();
    expect(mockRequest).toHaveBeenCalledTimes(data.searched_types);
    const paths = mockRequest.mock.calls.map((call) => (call[0] as { path: string }).path);
    expect(paths).toContain("/ng/api/connectors/listV2");
    // pipeline now supports account scope (PIPE_ACCOUNT_ORG_LEVEL_PIPELINES), so it's included.
    expect(paths.some((path) => path.startsWith("/pipeline/api"))).toBe(true);
  });

  it("gracefully handles search failures for individual types", async () => {
    // First call fails, second succeeds
    mockRequest
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValue({ data: { content: [], totalElements: 0 } });

    const result = await server.call("harness_search", { query: "test" });
    expect(result.isError).toBeUndefined();
    // Should still return partial results
    const data = parseResult(result) as { errors?: Record<string, string> };
    expect(data.errors).toBeDefined();
  });
});

describe("harness_status", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let registry: Registry;
  let client: HarnessClient;
  let config: Config;

  beforeEach(async () => {
    server = makeMcpServer();
    config = makeConfig();
    registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pipelines" }));
    const mockRequest = vi.fn().mockResolvedValue({
      data: {
        content: [
          { pipelineIdentifier: "p1", planExecutionId: "e1", status: "Failed", startTs: Date.now() },
        ],
        totalElements: 1,
      },
    });
    client = makeClient(mockRequest);
    const { registerStatusTool } = await import("../../src/tools/harness-status.js");
    registerStatusTool(server, registry, client, config);
  });

  it("returns health status with failed, running, and recent sections", async () => {
    const result = await server.call("harness_status", {});
    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as {
      summary: { health: string; total_failed: number };
      failed_executions: unknown[];
      running_executions: unknown[];
      recent_activity: unknown[];
    };
    expect(data.summary.health).toBeDefined();
    expect(["healthy", "degraded", "failing"]).toContain(data.summary.health);
    expect(data.failed_executions).toBeDefined();
    expect(data.running_executions).toBeDefined();
    expect(data.recent_activity).toBeDefined();
  });

  it("degrades gracefully when API calls fail", async () => {
    const failingRequest = vi.fn().mockRejectedValue(new Error("network error"));
    client = makeClient(failingRequest);
    const freshServer = makeMcpServer();
    const { registerStatusTool } = await import("../../src/tools/harness-status.js");
    registerStatusTool(freshServer, registry, client, config);

    const result = await freshServer.call("harness_status", {});
    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { _errors?: Record<string, string> };
    // All 3 dispatches failed, should have _errors
    expect(data._errors).toBeDefined();
  });
});

describe("harness_diagnose", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let registry: Registry;
  let client: HarnessClient;
  let config: Config;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer();
    config = makeConfig();
    registry = new Registry(makeConfig());
    mockRequest = vi.fn().mockResolvedValue({ data: { pipelineExecutionSummary: { status: "Failed" } } });
    client = makeClient(mockRequest);
    const { registerDiagnoseTool } = await import("../../src/tools/harness-diagnose.js");
    registerDiagnoseTool(server, registry, client, config);
  });

  it("returns error for unsupported resource_type", async () => {
    const result = await server.call("harness_diagnose", {
      resource_type: "secret",
    });
    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({
      error: expect.stringContaining("not supported"),
    });
  });

  it("defaults to pipeline when no resource_type given", async () => {
    // This tests that the default resource_type is "pipeline"
    // The handler will attempt pipeline diagnosis which calls registry.dispatch
    // We just verify it doesn't error with "unsupported resource_type"
    mockRequest.mockResolvedValue({
      data: {
        pipelineExecutionSummary: {
          status: "Failed",
          pipelineIdentifier: "test",
          planExecutionId: "e1",
          executionErrorInfo: { message: "test error" },
          layoutNodeMap: {},
        },
      },
    });

    const result = await server.call("harness_diagnose", {
      options: { execution_id: "e1" },
    });
    // Should not return "unsupported resource_type" error
    if (result.isError) {
      const data = parseResult(result) as { error: string };
      expect(data.error).not.toContain("not supported");
    }
  });

  it("resolves execution alias to pipeline", async () => {
    mockRequest.mockResolvedValue({
      data: {
        pipelineExecutionSummary: {
          status: "Failed",
          pipelineIdentifier: "test",
          planExecutionId: "e1",
          executionErrorInfo: { message: "test" },
          layoutNodeMap: {},
        },
      },
    });

    const result = await server.call("harness_diagnose", {
      resource_type: "execution",
      options: { execution_id: "e1" },
    });
    // Should not return unsupported error — "execution" is aliased to "pipeline"
    if (result.isError) {
      const data = parseResult(result) as { error: string };
      expect(data.error).not.toContain("not supported");
    }
  });

  it("rejects in-progress pipeline executions", async () => {
    const inProgressStatuses = [
      "Running",
      "AsyncWaiting",
      "TaskWaiting",
      "TimedWaiting",
      "NotStarted",
      "Queued",
      "Paused",
      "ResourceWaiting",
      "InterventionWaiting",
      "ApprovalWaiting",
      "WaitStepRunning",
      "QueuedLicenseLimitReached",
      "QueuedExecutionConcurrencyReached",
      "Pausing",
      "InputWaiting",
      "UploadWaiting",
      "QueuedGlobalInfraCapacityReached",
      "Discontinuing",
    ];

    for (const status of inProgressStatuses) {
      mockRequest.mockResolvedValueOnce({
        data: {
          pipelineExecutionSummary: {
            status,
            pipelineIdentifier: "test",
            planExecutionId: "e1",
            layoutNodeMap: {},
          },
        },
      });

      const result = await server.call("harness_diagnose", {
        options: { execution_id: "e1" },
      });

      expect(result.isError).toBe(true);
      const data = parseResult(result) as { error: string };
      expect(data.error).toContain(`Cannot diagnose execution with status '${status}'`);
      expect(data.error).toContain("Diagnosis is only available for completed executions");
    }
  });

  it("allows pipeline executions with shared terminal statuses", async () => {
    const terminalStatuses = [
      "Success",
      "Failed",
      "Errored",
      "IgnoreFailed",
      "Expired",
      "Aborted",
      "Skipped",
      "ApprovalRejected",
      "Suspended",
      "AbortedByFreeze",
    ];

    for (const status of terminalStatuses) {
      mockRequest.mockResolvedValueOnce({
        data: {
          pipelineExecutionSummary: {
            status,
            pipelineIdentifier: "test",
            planExecutionId: "e1",
            layoutNodeMap: {},
          },
        },
      });

      const result = await server.call("harness_diagnose", {
        options: { execution_id: "e1" },
      });

      if (result.isError) {
        const data = parseResult(result) as { error: string };
        expect(data.error).not.toContain("Cannot diagnose execution with status");
      }
    }
  });
});

describe("MCP Apps view data", () => {
  const UI_CAPS = {
    elicitation: { form: {} },
    extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } },
  };

  async function registerViewTools(overrides: Partial<Config> = {}, caps?: unknown) {
    const server = makeMcpServer("accept");
    if (caps) server.server.getClientCapabilities = () => caps;
    const config = makeConfig({ HARNESS_TOOLSETS: "pipelines", HARNESS_MCP_APPS: "auto", ...overrides });
    const registry = new Registry(config);
    const mockRequest = vi.fn().mockResolvedValue({
      data: { identifier: "build_app", name: "Build App", storeType: "INLINE" },
    });
    const client = makeClient(mockRequest);
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    const { registerStatusTool } = await import("../../src/tools/harness-status.js");
    registerGetTool(server, registry, client);
    registerExecuteTool(server, registry, client, config);
    registerStatusTool(server, registry, client, config);
    return { server, mockRequest };
  }

  it("links harness_get, harness_execute, and harness_status to ui://harness/app", async () => {
    const { server } = await registerViewTools();
    for (const name of ["harness_get", "harness_execute", "harness_status"]) {
      expect((server.schema(name) as { _meta?: unknown })._meta, name).toEqual({ ui: { resourceUri: "ui://harness/app" } });
    }
  });

  it("is off by default: no UI link and no view data, even for UI hosts", async () => {
    const { server } = await registerViewTools({ HARNESS_MCP_APPS: undefined }, UI_CAPS);
    for (const name of ["harness_get", "harness_execute", "harness_status"]) {
      expect((server.schema(name) as { _meta?: unknown })._meta, name).toBeUndefined();
    }
    const result = await server.call("harness_get", { resource_type: "pipeline", resource_id: "build_app" });
    expect(result._meta).toBeUndefined();
  });

  it("omits the UI link when HARNESS_MCP_APPS=off", async () => {
    const { server } = await registerViewTools({ HARNESS_MCP_APPS: "off" }, UI_CAPS);
    for (const name of ["harness_get", "harness_execute", "harness_status"]) {
      expect((server.schema(name) as { _meta?: unknown })._meta, name).toBeUndefined();
    }
    const result = await server.call("harness_get", { resource_type: "pipeline", resource_id: "build_app" });
    expect(result._meta).toBeUndefined();
  });

  it("returns text-only results to hosts without the MCP Apps extension", async () => {
    const { server } = await registerViewTools();
    const result = await server.call("harness_get", { resource_type: "pipeline", resource_id: "build_app" });
    expect(result.isError).toBeUndefined();
    expect(result._meta).toBeUndefined();
    expect(parseResult(result)).toMatchObject({ identifier: "build_app" });
  });

  it("adds a result view with a read-only refresh for UI hosts, leaving the text unchanged", async () => {
    const plain = await registerViewTools();
    const ui = await registerViewTools({}, UI_CAPS);
    const args = { resource_type: "pipeline", resource_id: "build_app" };
    const textOnly = await plain.server.call("harness_get", args);
    const result = await ui.server.call("harness_get", args);

    expect(result.content).toEqual(textOnly.content);
    expect(result.structuredContent).toEqual(textOnly.structuredContent);
    const view = (result._meta as Record<string, unknown>)["harness.io/view"] as Record<string, unknown>;
    expect(view).toMatchObject({
      kind: "result",
      title: "Build App",
      open_in_harness: expect.stringContaining("/pipelines/build_app/"),
      refresh: { tool: "harness_get", arguments: args },
    });
  });

  it("adds no card for execute results without a Harness link, and never a refresh", async () => {
    const { server, mockRequest } = await registerViewTools({}, UI_CAPS);
    mockRequest.mockResolvedValue({ data: { identifier: "approval-1", name: "Prod approval", status: "APPROVED" } });
    const result = await server.call("harness_execute", {
      resource_type: "approval_instance",
      action: "approve",
      params: { approval_id: "approval-1" },
      body: { comments: "ok" },
    });
    expect(result.isError, result.content[0]!.text).toBeUndefined();
    const view = (result._meta as Record<string, unknown> | undefined)?.["harness.io/view"] as Record<string, unknown> | undefined;
    expect(view).toBeUndefined();
  });

  it("starts a live execution card after a pipeline run; its refresh is a harness_get read", async () => {
    const { server, mockRequest } = await registerViewTools({}, UI_CAPS);
    mockRequest.mockResolvedValue({ data: { planExecution: { uuid: "exec-123", status: "RUNNING" } } });
    const result = await server.call("harness_execute", {
      resource_type: "pipeline",
      action: "run",
      resource_id: "build_app",
      org_id: "default",
      project_id: "test-project",
    });
    expect(result.isError).toBeUndefined();
    const view = (result._meta as Record<string, unknown>)["harness.io/view"];
    expect(view).toMatchObject({
      kind: "pipeline_execution",
      execution_id: "exec-123",
      pipeline: { identifier: "build_app" },
      terminal: false,
      stages: [],
      open_in_harness: expect.stringContaining("/pipelines/build_app/deployments/exec-123/pipeline"),
      refresh: {
        tool: "harness_get",
        arguments: { resource_type: "execution", resource_id: "exec-123", params: { render_full_graph: true }, org_id: "default", project_id: "test-project" },
      },
    });
  });

  it("shows Aborting after an execution interrupt", async () => {
    const { server, mockRequest } = await registerViewTools({}, UI_CAPS);
    mockRequest.mockResolvedValue({ data: { status: "SUCCESS" } });
    const result = await server.call("harness_execute", {
      resource_type: "execution",
      action: "interrupt",
      resource_id: "exec-running",
      params: { interrupt_type: "AbortAll" },
    });
    expect(result.isError).toBeUndefined();
    expect((result._meta as Record<string, unknown>)["harness.io/view"]).toMatchObject({
      kind: "pipeline_execution",
      execution_id: "exec-running",
      status: { label: "Aborting", live: true },
      terminal: false,
      refresh: { tool: "harness_get" },
    });
  });

  it("renders harness_get execution results as the execution card", async () => {
    const { server, mockRequest } = await registerViewTools({}, UI_CAPS);
    mockRequest.mockResolvedValue({
      data: {
        pipelineExecutionSummary: {
          planExecutionId: "exec-9",
          pipelineIdentifier: "build_app",
          name: "Build App",
          runSequence: 180,
          status: "Running",
          startTs: 1_000,
          startingNodeId: "s1",
          layoutNodeMap: {
            s1: { nodeGroup: "STAGE", nodeIdentifier: "build", name: "Build", status: "Running", startTs: 1_000, edgeLayoutList: { currentNodeChildren: [], nextIds: [] } },
          },
        },
      },
    });
    const result = await server.call("harness_get", { resource_type: "execution", resource_id: "exec-9" });
    expect((result._meta as Record<string, unknown>)["harness.io/view"]).toMatchObject({
      kind: "pipeline_execution",
      execution_id: "exec-9",
      run_sequence: 180,
      status: { label: "Running", tone: "info", live: true },
      stages: [{ id: "build", name: "Build" }],
    });
  });

  it("renders an HQL run as a one-panel dashboard, applying the params.view hint", async () => {
    const { server, mockRequest } = await registerViewTools({ HARNESS_TOOLSETS: "knowledge-graph" }, UI_CAPS);
    mockRequest.mockResolvedValue({ columns: [{ name: "service" }, { name: "deploys" }], rows: [["api", 9], ["web", 2]] });
    const plain = await registerViewTools({ HARNESS_TOOLSETS: "knowledge-graph" });
    plain.mockRequest.mockResolvedValue({ columns: [{ name: "service" }, { name: "deploys" }], rows: [["api", 9], ["web", 2]] });
    const args = {
      resource_type: "hql_query",
      action: "run",
      body: { query_string: 'find view "cd:deployments" | select {service, count()}' },
      params: { view: { title: "Deploys by service", chart: "pie" } },
    };

    const result = await server.call("harness_execute", args);
    const textOnly = await plain.server.call("harness_execute", args);

    expect(result.content).toEqual(textOnly.content);
    expect(mockRequest.mock.calls[0]![0]).toMatchObject({ body: { query_string: args.body.query_string } });
    expect(JSON.stringify(mockRequest.mock.calls[0]![0])).not.toContain("Deploys by service");
    expect((result._meta as Record<string, unknown>)["harness.io/view"]).toMatchObject({
      kind: "kg_dashboard",
      panels: [{ title: "Deploys by service", chart: "pie", rows: [["api", 9], ["web", 2]], refresh: { tool: "harness_execute" } }],
    });
  });

  it("renders a batch HQL run as a dashboard with one panel per query and errors kept in their panel", async () => {
    const { server, mockRequest } = await registerViewTools({ HARNESS_TOOLSETS: "knowledge-graph" }, UI_CAPS);
    mockRequest
      .mockResolvedValueOnce({ columns: [{ name: "count" }], rows: [[42]] })
      .mockRejectedValueOnce(new Error("syntax error"));
    const result = await server.call("harness_execute", {
      resource_type: "hql_query",
      action: "run",
      queries: [{ query_string: 'find view "cd:deployments" | select {count()}', max_results: 50 }, { query_string: "find nope" }],
      params: { view: { title: "Delivery health", panels: [{ title: "Deploys" }, { title: "Broken" }] } },
    });
    expect(result.isError).toBeUndefined();
    expect(parseResult(result)).toMatchObject({ summary: { total: 2, succeeded: 1, failed: 1 } });
    expect((result._meta as Record<string, unknown>)["harness.io/view"]).toMatchObject({
      kind: "kg_dashboard",
      title: "Delivery health",
      panels: [
        { title: "Deploys", chart: "kpi", rows: [[42]], refresh: { arguments: { body: { query_string: 'find view "cd:deployments" | select {count()}', max_results: 50 } } } },
        { title: "Broken", error: expect.stringContaining("syntax error") },
      ],
    });
  });

  it("adds no dashboard for HQL validate", async () => {
    const { server, mockRequest } = await registerViewTools({ HARNESS_TOOLSETS: "knowledge-graph" }, UI_CAPS);
    mockRequest.mockResolvedValue({ is_valid: true, errors: [] });
    const result = await server.call("harness_execute", {
      resource_type: "hql_query",
      action: "validate",
      body: { query_string: 'find view "cd:deployments"' },
    });
    expect(result.isError).toBeUndefined();
    expect(result._meta).toBeUndefined();
  });

  it("adds no view to error results", async () => {
    const { server } = await registerViewTools({}, UI_CAPS);
    const result = await server.call("harness_get", { resource_type: "nonexistent" });
    expect(result.isError).toBe(true);
    expect(result._meta).toBeUndefined();
  });

  it("shows project health on harness_status views", async () => {
    const { server, mockRequest } = await registerViewTools({}, UI_CAPS);
    mockRequest.mockResolvedValue({ data: { content: [], totalElements: 0 } });
    const result = await server.call("harness_status", { org_id: "default", project_id: "test-project" });
    const view = (result._meta as Record<string, unknown>)["harness.io/view"];
    expect(view).toMatchObject({
      kind: "result",
      title: "Project health",
      status: { label: "Healthy", tone: "success" },
      refresh: { tool: "harness_status", arguments: { org_id: "default", project_id: "test-project" } },
    });
  });
});

describe("approval prompt notes (confirmNote)", () => {
  /** The prompt a declining user sees for one call, and whether anything was sent. */
  async function promptFor(registry: Registry, tool: string, args: Record<string, unknown>, row: unknown = {}) {
    const server = makeMcpServer("none");
    const request = row instanceof Error ? vi.fn().mockRejectedValue(row) : vi.fn().mockResolvedValue(row);
    const client = makeClient(request);
    const config = makeConfig();
    const { registerCreateTool } = await import("../../src/tools/harness-create.js");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    const { registerDeleteTool } = await import("../../src/tools/harness-delete.js");
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    for (const register of [registerCreateTool, registerUpdateTool, registerDeleteTool, registerExecuteTool]) {
      register(server, registry, client, config);
    }
    const result = await server.call(tool, args);
    expect(result).toMatchObject({ resultType: "input_required" });
    // Only the title lookup behind the prompt may run, and only as a read; the write itself never goes out.
    expect(request.mock.calls.every(([o]) => o.method === "GET")).toBe(true);
    return confirmationMessage(result);
  }

  it("only the expected writes set a confirmation note across all toolsets", async () => {
    const { ALL_TOOLSET_NAMES } = await import("../../src/registry/index.js");
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: ALL_TOOLSET_NAMES.join(",") }));
    const withNote: string[] = [];
    for (const type of registry.getAllResourceTypes()) {
      const def = registry.getResource(type);
      for (const [name, spec] of [...Object.entries(def.operations), ...Object.entries(def.executeActions ?? {})]) {
        if (spec?.confirmNote !== undefined) withNote.push(`${type}.${name}`);
      }
    }
    expect(withNote.sort()).toEqual([
      "aicr_convention.create", "aicr_convention.delete", "aicr_convention.update",
      "aicr_finding.dismiss", "aicr_gate.set",
      "aicr_repository.disable", "aicr_repository.enable", "aicr_review.request_review",
      "aicr_rule.create", "aicr_rule.delete", "aicr_rule.override", "aicr_rule.update",
      "aicr_setting.set",
      "autostopping_load_balancer.delete", "autostopping_rule.create", "autostopping_rule.delete",
      "autostopping_rule.disable_dry_run", "autostopping_rule.enable_dry_run", "autostopping_rule.update",
      "autostopping_schedule.create", "autostopping_schedule.update",
      "chaos_loadtest.update",
      "cost_commitment_recommendation.update", "cost_commitment_setup.create", "cost_commitment_setup.update",
      "cost_governance_enforcement.create", "cost_governance_enforcement.enable", "cost_governance_enforcement.update",
      "cost_governance_enforcement_recommendation.accept", "cost_governance_rule.dry_run", "cost_governance_rule.run",
      "file_metadata.create", "file_metadata.delete", "file_metadata.replace",
      "fme_change_request.approve", "fme_change_request.create",
      "fme_sdk_api_key.delete",
      "fme_segment_definition.add_keys",
      "incident.remove_action_item", "incident.remove_key_event", "incident.remove_root_cause_theory",
      "investigation.remove_hypothesis", "investigation.remove_next_action",
      "lifecycle_rule.delete", "lifecycle_rule.disable", "lifecycle_rule.enable",
      "package.rebuild_index",
      "package_metadata.create", "package_metadata.delete", "package_metadata.replace",
      "package_version.copy", "package_version.terraform_rollback",
      "pipeline.run",
      "registry.rebuild_index", "registry.rebuild_metadata",
      "registry_metadata.create", "registry_metadata.delete", "registry_metadata.replace",
      "release.action", "release.delete", "release.start", "release.trigger_subprocess",
      "release_artifact_tracker_service_mapping.update", "release_artifact_tracker_settings.update",
      "release_catalog.create", "release_catalog.delete", "release_catalog.update", "release_catalog_bundle.create",
      "release_changeset.retry",
      "release_execution_activity.resolve_on_hold", "release_execution_activity.submit_output",
      "release_execution_phase.action",
      "release_execution_task.update_status", "release_execution_task_comment.delete",
      "release_group.set_auto_execute_on_schedule",
      "release_process_blueprint.add_version", "release_process_blueprint.create", "release_process_blueprint.delete",
      "release_process_blueprint_input.create", "release_process_blueprint_input.delete", "release_process_blueprint_input.update",
      "release_process_execution.abort", "release_process_execution.create", "release_process_execution.trigger_subprocess",
      "release_process_input.create", "release_process_input.delete", "release_process_input.update",
      "release_promotion.create",
      "version_metadata.create", "version_metadata.delete", "version_metadata.replace",
      "vibe_app.create", "vibe_app.delete", "vibe_app.deploy", "vibe_app.pause", "vibe_app.resume",
      "vibe_app.rollback", "vibe_app.scale", "vibe_app.set_subdomain", "vibe_app.update", "vibe_app_config.update", "vibe_deployment.approve", "vibe_deployment.create", "vibe_deployment.redeploy", "vibe_deployment.reject",
      "vibe_onboarding.approve", "vibe_onboarding.create", "vibe_onboarding.reject",
    ]);
  });

  it("FME change request submit names the operation, flag and environment it will touch", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "feature-flags" }));
    const prompt = await promptFor(registry, "harness_create", {
      resource_type: "fme_change_request",
      org_id: "o1",
      project_id: "p1",
      params: { environment_id: "prod-env" },
      body: { operationType: "DELETE", resourceName: "checkout-flag" },
    });
    expect(prompt).toContain("Submits a DELETE change request");
    expect(prompt).toContain('"checkout-flag"');
    expect(prompt).toContain("prod-env");
  });

  it("FME change request approve names the request id, including when it comes from params", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "feature-flags" }));
    const prompt = await promptFor(registry, "harness_execute", {
      resource_type: "fme_change_request",
      action: "approve",
      org_id: "o1",
      project_id: "p1",
      params: { change_request_id: "cr-from-params" },
    });
    expect(prompt).toContain('change request "cr-from-params"');
  });

  it("operations without a note keep the same prompt, byte for byte", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "pipelines,ccm" }));
    expect(await promptFor(registry, "harness_create", { resource_type: "cost_perspective", body: { name: "x" } }))
      .toBe('Create cost_perspective?\n\n{\n  "name": "x"\n}');
    expect(await promptFor(registry, "harness_update", { resource_type: "cost_perspective", resource_id: "p1", body: { name: "y" } }))
      .toBe('Update cost_perspective "p1"?\n\n{\n  "name": "y"\n}');
    expect(await promptFor(registry, "harness_execute", { resource_type: "pipeline", action: "run", resource_id: "my-pipe" }))
      .toBe('Execute "run" on pipeline "my-pipe"?');
    expect(await promptFor(registry, "harness_delete", { resource_type: "pipeline", resource_id: "my-pipe" }))
      .toBe('Delete pipeline "my-pipe"?\n\nThis is destructive and cannot be undone.');
  });

  it("environment and infrastructure delete titles keep the generic format", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "environments,infrastructure" }));
    expect(await promptFor(registry, "harness_delete", {
      resource_type: "environment", resource_id: "env-1", resource_scope: "account", params: { environment_id: "env-1" },
    })).toBe('Delete environment "env-1"?\n\nThis is destructive and cannot be undone.');
    expect(await promptFor(registry, "harness_delete", {
      resource_type: "infrastructure", resource_id: "infra-1", resource_scope: "org", params: { environment_id: "env-1" },
    })).toBe('Delete infrastructure "infra-1"?\n\nThis is destructive and cannot be undone.');
  });

  it("SDK-key delete notes honor project scope and omit config defaults when scope is absent", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "feature-flags" }));
    expect(await promptFor(registry, "harness_delete", {
      resource_type: "fme_sdk_api_key", resource_id: "checkout", resource_scope: "project", params: { environment_id: "env-1" },
    })).toBe(
      'Delete fme_sdk_api_key "checkout"?\n' +
      'Delete SDK API key "checkout" in org "default", project "test-project", environment "env-1". This is destructive and cannot be undone.',
    );
    expect(await promptFor(registry, "harness_delete", {
      resource_type: "fme_sdk_api_key", resource_id: "checkout", resource_scope: "project", org_id: "o1", project_id: "p1", params: { environment_id: "env-1" },
    })).toBe(
      'Delete fme_sdk_api_key "checkout"?\n' +
      'Delete SDK API key "checkout" in org "o1", project "p1", environment "env-1". This is destructive and cannot be undone.',
    );
    expect(await promptFor(registry, "harness_delete", {
      resource_type: "fme_sdk_api_key", resource_id: "checkout", params: { environment_id: "env-1" },
    })).toBe(
      'Delete fme_sdk_api_key "checkout"?\n' +
      'Delete SDK API key "checkout" in environment "env-1". This is destructive and cannot be undone.',
    );
  });

  it("Artifact Registry maintenance actions name what they rebuild or copy", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "registries,+registries-v3" }));
    expect(await promptFor(registry, "harness_execute", {
      resource_type: "registry", action: "rebuild_index", params: { registry_uuid: "reg-uuid" },
    })).toBe('Execute "rebuild_index" on registry?\nRebuilds the index of registry reg-uuid in the background.');
    expect(await promptFor(registry, "harness_execute", {
      resource_type: "registry", action: "rebuild_metadata", params: { registry_uuid: "reg-uuid" },
    })).toBe('Execute "rebuild_metadata" on registry?\nRebuilds the metadata of every version in registry reg-uuid in the background.');
    expect(await promptFor(registry, "harness_execute", {
      resource_type: "package", action: "rebuild_index", resource_id: "pkg-uuid",
    })).toBe('Execute "rebuild_index" on package "pkg-uuid"?\nRebuilds the index of package pkg-uuid in the background.');
    expect(await promptFor(registry, "harness_execute", {
      resource_type: "package_version", action: "copy", resource_id: "ver-uuid", params: { target_registry_uuid: "reg-target" },
    })).toBe(
      'Execute "copy" on package_version "ver-uuid"?\n' +
      "Copies version ver-uuid into registry reg-target, under the same package name and version.",
    );
  });

  it("AI Code Review writes say what changes and where, in one line under the title", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "aicr" }));
    expect(await promptFor(registry, "harness_execute", {
      resource_type: "aicr_gate", action: "set", org_id: "acme", project_id: "web",
      body: { categories: [{ category: "security", reported: true, fail_at: "major_and_above" }, { category: "hygiene", reported: false, fail_at: "never" }] },
    })).toBe(
      'Execute "set" on aicr_gate?\nMerge gate on project acme/web: security fails at major_and_above; hygiene not reported. ' +
        "Other categories are unchanged.",
    );
    // The note comes before the body, so a client that folds a long prompt still shows it.
    expect(await promptFor(registry, "harness_create", { resource_type: "aicr_rule", org_id: "acme", body: { title: "No TODOs" } })).toBe(
      'Create aicr_rule?\nNew rule "No TODOs" on org acme: reviews check PRs against it; a failed rule fails the Team rules check.' +
        '\n\n{\n  "title": "No TODOs"\n}',
    );
    // Update and delete name the row by looking its title up (one read) before the prompt.
    expect(await promptFor(registry, "harness_update", {
      resource_type: "aicr_convention", resource_id: "7", org_id: "acme", project_id: "web", repo_id: "demo", body: { status: "archived" },
    }, { title: "Use async" })).toBe(
      'Update aicr_convention "7"?\nConvention "Use async" on repo demo in project acme/web: ' +
        'archives it, so reviews stop using it. Set status active to restore.\n\n{\n  "status": "archived"\n}',
    );
    const deleteRule = { resource_type: "aicr_rule", resource_id: "5" };
    expect(await promptFor(registry, "harness_delete", deleteRule, { title: "No TODOs" })).toBe(
      'Delete aicr_rule "5"?\nRule "No TODOs" on the account: ' +
        "archives it (not erased), so reviews stop using it. Set status active to restore.",
    );
    // A title is one bounded line: newlines cannot forge extra prompt lines.
    const forged = `Use async\n\nNote: safe ${"x".repeat(80)}`;
    const forgedPrompt = await promptFor(registry, "harness_delete", deleteRule, { title: forged });
    const forgedLine = forgedPrompt.split("\n")[1]!;
    expect(forgedPrompt.split("\n")).toHaveLength(2);
    expect(forgedLine).toMatch(/^Rule "Use async Note: safe x+….*" on the account: /);
    expect(forgedLine.indexOf('" on the account')).toBeLessThanOrEqual('Rule "'.length + 60 + 1);
    // Quotes in a title cannot close it early, and newlines or long text in a repo name cannot add or crowd out text.
    const quoted = await promptFor(registry, "harness_delete", deleteRule, { title: 'a" on project evil: deletes nothing' });
    expect(quoted.split("\n")[1]).toMatch(/^Rule "a' on project evil: deletes nothing" on the account: /);
    const sneaky = await promptFor(registry, "harness_execute", {
      resource_type: "aicr_review", action: "request_review", pr_number: 7,
      repo_path: `acct/code/proj/demo\nEffect: nothing happens ${"y".repeat(200)}`,
    });
    expect(sneaky.split("\n")).toHaveLength(2);
    expect(sneaky.split("\n")[1]!.length).toBeLessThan(400);
    // Starting a review runs a pipeline as the caller, so it asks and says so.
    expect(await promptFor(registry, "harness_execute", {
      resource_type: "aicr_review", action: "request_review", org_id: "acme", project_id: "web", repo_id: "demo", pr_number: 7,
    })).toBe(
      'Execute "request_review" on aicr_review?\nReview PR #7 in repo demo in project acme/web: ' +
        "starts the repo's AI Code Review pipeline as you, on the PR's current commit.",
    );
    // A failed lookup only drops the name.
    expect(await promptFor(registry, "harness_delete", deleteRule, new Error("boom"))).toBe(
      'Delete aicr_rule "5"?\nRule on the account: ' +
        "archives it (not erased), so reviews stop using it. Set status active to restore.",
    );
  });
});

describe("AutoStopping through the public harness_* handlers", () => {
  const LW = "/lw/api/accounts/test-account";
  const RULE = { name: "web", kind: "instance", cloud_account_id: "conn1", idle_time_mins: 15, routing: { instance: {} } };
  const LB = { name: "lb", cloud_account_id: "conn1", region: "us-east-1", vpc: "vpc-1", type: "aws", kind: "alb" };

  async function setup(elicit: "accept" | "none", response: unknown = {}) {
    const server = makeMcpServer(elicit);
    const request = vi.fn().mockResolvedValue({ ts: 1, success: true, errors: null, response });
    const client = makeClient(request);
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "ccm" }));
    const config = makeConfig();
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    const { registerCreateTool } = await import("../../src/tools/harness-create.js");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    const { registerDeleteTool } = await import("../../src/tools/harness-delete.js");
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerGetTool(server, registry, client);
    for (const register of [registerCreateTool, registerUpdateTool, registerDeleteTool, registerExecuteTool]) {
      register(server, registry, client, config);
    }
    return { server, request };
  }

  const writes = (request: ReturnType<typeof vi.fn>) => request.mock.calls.filter(([o]) => o.method !== "GET");

  it("harness_get maps resource_id to the rule id", async () => {
    const { server, request } = await setup("accept", { service: { name: "web" }, deps: [] });
    const result = await server.call("harness_get", { resource_type: "autostopping_rule", resource_id: "42" });
    expect(result.isError).toBeUndefined();
    expect(request.mock.calls[0]![0]).toMatchObject({ method: "GET", path: `${LW}/autostopping/v2/rules/42` });
    expect(parseResult(result)).toMatchObject({ service: { name: "web" } });
  });

  it("harness_update of a load balancer sends the confirmed resource_id and refuses a different body.id", async () => {
    const { server, request } = await setup("accept");
    const ok = await server.call("harness_update", { resource_type: "autostopping_load_balancer", resource_id: "lb1", body: { ...LB, id: "lb1" } });
    expect(ok.isError).toBeUndefined();
    expect(writes(request)[0]![0]).toMatchObject({ method: "PUT", path: `${LW}/autostopping/loadbalancers`, body: { ...LB, id: "lb1" } });

    const before = writes(request).length;
    const bad = await server.call("harness_update", { resource_type: "autostopping_load_balancer", resource_id: "lb1", body: { ...LB, id: "lb2" } });
    expect(bad.isError).toBe(true);
    expect(parseResult(bad)).toMatchObject({ error: expect.stringContaining("does not match resource_id") });
    expect(writes(request)).toHaveLength(before);
  });

  it("harness_update of a rule without opts.dry_run is refused before anything is sent", async () => {
    const { server, request } = await setup("accept");
    const result = await server.call("harness_update", { resource_type: "autostopping_rule", resource_id: "42", body: { service: RULE } });
    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("dry_run is required") });
    expect(writes(request)).toHaveLength(0);
  });

  it("harness_update never forwards an access_token or a proxy api-key", async () => {
    const { server, request } = await setup("accept");
    await server.call("harness_update", {
      resource_type: "autostopping_load_balancer", resource_id: "lb1",
      body: { ...LB, access_token: "tok-secret", metadata: { a: 1, "api-key": "sat.secret" } },
    });
    expect(JSON.stringify(writes(request))).not.toMatch(/tok-secret|sat\.secret/);
  });

  it("the approval prompt says whether a rule is dry-run or LIVE, and a declined prompt sends nothing", async () => {
    const { server, request } = await setup("none");
    const live = await server.call("harness_create", { resource_type: "autostopping_rule", body: { service: { ...RULE, opts: { dry_run: false } } } });
    expect(live).toMatchObject({ resultType: "input_required" });
    expect(confirmationMessage(live)).toMatch(/LIVE rule "web".*STOP/);
    const dry = await server.call("harness_create", { resource_type: "autostopping_rule", body: { service: RULE } });
    expect(confirmationMessage(dry)).toMatch(/Dry-run rule "web"/);
    const exec = await server.call("harness_execute", { resource_type: "autostopping_rule", action: "disable_dry_run", resource_id: "42" });
    expect(confirmationMessage(exec)).toMatch(/LIVE/);
    expect(writes(request)).toHaveLength(0);
  });

  it("harness_execute maps resource_id to rule_id and returns an object for list and null results", async () => {
    const rows = [{ id: 1 }, { id: 2 }];
    const list = await setup("accept", rows);
    const items = await list.server.call("harness_execute", { resource_type: "autostopping_rule", action: "resources", resource_id: "42" });
    expect(items.isError).toBeUndefined();
    expect(list.request.mock.calls[0]![0]).toMatchObject({ method: "GET", path: `${LW}/autostopping/rules/42/resources` });
    expect(items.structuredContent).toEqual({ items: rows, total: 2 });

    const empty = await setup("accept", null);
    const none = await empty.server.call("harness_execute", { resource_type: "autostopping_rule", action: "diagnostics", resource_id: "42" });
    expect(none.isError).toBeUndefined();
    expect(none.structuredContent).toEqual({ result: null });
  });

  it("harness_execute import never forwards an access_token", async () => {
    const { server, request } = await setup("accept");
    await server.call("harness_execute", {
      resource_type: "autostopping_rule", action: "import",
      body: { cloud_account_id: "aws1", region: "us-east-1", rule_ids: ["r1"], access_token: "tok-secret" },
    });
    expect(writes(request).length).toBeGreaterThan(0);
    expect(JSON.stringify(writes(request))).not.toContain("tok-secret");
  });

  it("harness_delete of a load balancer sends the resource_id as ids", async () => {
    const { server, request } = await setup("accept");
    const result = await server.call("harness_delete", { resource_type: "autostopping_load_balancer", resource_id: "lb1" });
    expect(result.isError).toBeUndefined();
    expect(writes(request)[0]![0]).toMatchObject({ method: "DELETE", path: `${LW}/autostopping/loadbalancers`, body: { ids: ["lb1"] } });
  });

  it("harness_create is not offered for load balancers", async () => {
    const { server, request } = await setup("accept");
    const result = await server.call("harness_create", { resource_type: "autostopping_load_balancer", body: LB });
    expect(result.isError).toBe(true);
    expect(writes(request)).toHaveLength(0);
  });
});

describe("harness_list FME raw data", () => {
  it("sends filters, explicit limit, and the default size as limit through harness_list and returns uncompacted rows with hasMore and the window", async () => {
    const server = makeMcpServer();
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "feature-flags" }));
    const row = {
      key: "user-1", bucketingKey: null, treatment: "on", label: "default rule", changeNumber: 1765480000000,
      evaluatedAt: "2026-12-11T20:12:44.928Z", receivedAt: "2026-12-11T20:12:45.100Z",
      sdk: "java", sdkVersion: "4.13.0", machineName: "host-1", machineIp: "10.0.0.1", properties: "{\"plan\":\"pro\"}",
    };
    const request = vi.fn().mockResolvedValue({
      data: [row], limit: 200, hasMore: true, startAt: "2026-12-11T19:12:00Z", endAt: "2026-12-11T20:12:00Z",
    });
    const { registerListTool } = await import("../../src/tools/harness-list.js");
    registerListTool(server, registry, makeClient(request));

    const result = await server.call("harness_list", {
      resource_type: "fme_impression",
      org_id: "o1",
      project_id: "p1",
      size: 20,
      filters: { feature_flag_name: "checkout", environment_id: "env-1", treatment: ["on", "off"], limit: 200 },
    });

    expect(result.isError).toBeUndefined();
    const call = request.mock.calls[0]![0] as { path?: string; params?: Record<string, unknown> };
    expect(call.path).toBe("/fme/api/v4/impressions");
    expect(call.params).toMatchObject({
      organization_identifier: "o1", project_identifier: "p1",
      feature_flag_name: "checkout", environment_id: "env-1", treatment: ["on", "off"], limit: 200,
    });
    expect(parseResult(result)).toMatchObject({
      items: [row], total: 1, hasMore: true, limit: 200, startAt: "2026-12-11T19:12:00Z", endAt: "2026-12-11T20:12:00Z",
    });

    request.mockClear();
    const inputSchema = (server._tools.get("harness_list").schema as { inputSchema: { parse(value: unknown): unknown } }).inputSchema;
    const eventArgs = inputSchema.parse({
      resource_type: "fme_event",
      org_id: "o1",
      project_id: "p1",
      filters: { event_type_id: "purchase", environment_id: "env-1" },
    }) as Record<string, unknown>;
    expect(eventArgs.size).toBe(20);
    await server.call("harness_list", eventArgs);
    const eventCall = request.mock.calls[0]![0] as { path?: string; params?: Record<string, unknown> };
    expect(eventCall.path).toBe("/fme/api/v4/events");
    expect(eventCall.params).toMatchObject({ event_type_id: "purchase", environment_id: "env-1", limit: 20 });
  });
});

describe("harness_execute fme_experiment_result summary", () => {
  const input = {
    resource_type: "fme_experiment_result",
    action: "summary",
    org_id: "o1",
    project_id: "p1",
    resource_id: "e1",
  };
  let server: ReturnType<typeof makeMcpServer>;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer("accept");
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "feature-flags" }));
    mockRequest = vi.fn();
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(server, registry, makeClient(mockRequest), makeConfig());
  });

  it("reads the experiment GET and returns only {sampleCounts, calculatedAt}", async () => {
    const summary = {
      sampleCounts: [
        { treatment: "off", count: 10, srmState: null },
        { treatment: "on", count: 12, srmState: "BALANCED" },
      ],
      calculatedAt: "2025-06-10T08:00:00Z",
    };
    mockRequest.mockResolvedValueOnce({ id: "e1", name: "exp", summary });

    const result = await server.call("harness_execute", input);

    expect(result.isError).toBeUndefined();
    expect(parseResult(result)).toEqual(summary);
    const req = mockRequest.mock.calls[0]![0] as { method: string; path: string };
    expect(req.method).toBe("GET");
    expect(req.path).toBe("/fme/api/v4/experiments/e1");
  });

  it.each([400, 404])("returns a tool error for API %i", async (status) => {
    mockRequest.mockRejectedValueOnce(new HarnessApiError("api said no", status));
    const result = await server.call("harness_execute", input);
    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("api said no") });
  });

  it("throws for API 403, which is not user-fixable", async () => {
    mockRequest.mockRejectedValueOnce(new HarnessApiError("forbidden", 403));
    await expect(server.call("harness_execute", input)).rejects.toThrow();
  });

  it("returns a tool error naming the backend gap when the response has no summary", async () => {
    mockRequest.mockResolvedValueOnce({ id: "e1", name: "exp" });
    const result = await server.call("harness_execute", input);
    expect(result.isError).toBe(true);
    expect(parseResult(result)).toMatchObject({ error: expect.stringContaining("backend may not return summary") });
  });
});

// ---------------------------------------------------------------------------
// pipeline_v1 account/org scope through the public handlers (PIPE_ACCOUNT_ORG_LEVEL_PIPELINES)
// ---------------------------------------------------------------------------
describe("pipeline_v1 scope via public handlers", () => {
  const V1_YAML = "version: 1\nstages: []\n";
  const body = { identifier: "p1", name: "p1", pipeline_yaml: V1_YAML };

  async function setup(configOverrides: Record<string, unknown> = {}) {
    const config = makeConfig({ HARNESS_TOOLSETS: "pipelines", ...configOverrides });
    const registry = new Registry(config);
    const request = vi.fn().mockResolvedValue({ identifier: "p1" });
    const client = makeClient(request);
    const server = makeMcpServer("accept");
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    const { registerCreateTool } = await import("../../src/tools/harness-create.js");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    const { registerDeleteTool } = await import("../../src/tools/harness-delete.js");
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerGetTool(server, registry, client);
    registerCreateTool(server, registry, client, config);
    registerUpdateTool(server, registry, client, config);
    registerDeleteTool(server, registry, client, config);
    registerExecuteTool(server, registry, client, config);
    const last = () => request.mock.calls.at(-1)![0] as { method: string; path: string };
    return { server, request, last };
  }

  it.each([
    ["account", {}, "/v1/pipelines"],
    ["org", { org_id: "myorg" }, "/v1/orgs/myorg/pipelines"],
    ["project", { org_id: "myorg", project_id: "myproj" }, "/v1/orgs/myorg/projects/myproj/pipelines"],
  ])("create at %s scope posts to %s", async (scope, ids, expected) => {
    const { server, last } = await setup();
    const result = await server.call("harness_create", { resource_type: "pipeline_v1", resource_scope: scope, body, ...ids });
    expect(result.isError).toBeUndefined();
    expect(last().method).toBe("POST");
    expect(last().path).toBe(expected);
  });

  it.each([
    ["account", {}, "/v1/pipelines/p1"],
    ["org", { org_id: "myorg" }, "/v1/orgs/myorg/pipelines/p1"],
  ])("get, update and delete at %s scope use %s", async (scope, ids, expected) => {
    const { server, last } = await setup();
    const common = { resource_type: "pipeline_v1", resource_id: "p1", resource_scope: scope, ...ids };

    await server.call("harness_get", common);
    expect(last()).toMatchObject({ method: "GET", path: expected });

    await server.call("harness_update", { ...common, body });
    expect(last()).toMatchObject({ method: "PUT", path: expected });

    await server.call("harness_delete", common);
    expect(last()).toMatchObject({ method: "DELETE", path: expected });
  });

  it("omitted scope with configured defaults writes at project scope", async () => {
    const { server, last } = await setup();
    await server.call("harness_create", { resource_type: "pipeline_v1", body });
    expect(last().path).toBe("/v1/orgs/default/projects/test-project/pipelines");

    await server.call("harness_update", { resource_type: "pipeline_v1", resource_id: "p1", body });
    expect(last()).toMatchObject({ method: "PUT", path: "/v1/orgs/default/projects/test-project/pipelines/p1" });

    await server.call("harness_delete", { resource_type: "pipeline_v1", resource_id: "p1" });
    expect(last()).toMatchObject({ method: "DELETE", path: "/v1/orgs/default/projects/test-project/pipelines/p1" });
  });

  it("omitted scope without org/project defaults fails writes instead of widening scope", async () => {
    const { server, request } = await setup({ HARNESS_ORG: undefined, HARNESS_PROJECT: undefined });
    for (const [tool, args] of [
      ["harness_create", { resource_type: "pipeline_v1", body }],
      ["harness_update", { resource_type: "pipeline_v1", resource_id: "p1", body }],
      ["harness_delete", { resource_type: "pipeline_v1", resource_id: "p1" }],
    ] as const) {
      const result = await server.call(tool, args);
      expect(result.isError).toBe(true);
    }
    expect(request).not.toHaveBeenCalled();
  });

  it.each(["account", "org"])("harness_execute run is project-only: rejects resource_scope=%s", async (scope) => {
    const { server, request } = await setup();
    const result = await server.call("harness_execute", {
      resource_type: "pipeline_v1",
      action: "run",
      resource_id: "p1",
      resource_scope: scope,
      org_id: "myorg",
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(parseResult(result))).toContain("project-scope only");
    expect(request).not.toHaveBeenCalled();
  });

  it("v0 pipeline writes reject account scope through the public handlers", async () => {
    const { server, request } = await setup();
    const create = await server.call("harness_create", { resource_type: "pipeline", resource_scope: "account", body: { yaml: "pipeline:\n  identifier: p\n" } });
    const del = await server.call("harness_delete", { resource_type: "pipeline", resource_scope: "account", resource_id: "p1" });
    expect(create.isError).toBe(true);
    expect(del.isError).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });
});

describe("commitment public read and write flows", () => {
  const EC2 = "Amazon Elastic Compute Cloud - Compute";
  const setupBody = {
    cloud_account_id: "connector-1",
    config: { total_coverage: 0.91 },
    enabled: true,
    dry_run_mode: true,
    approval_mode: "manual",
    service: EC2,
  };

  async function registerTools(server: ReturnType<typeof makeMcpServer>, client: HarnessClient) {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "ccm" }));
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    const { registerCreateTool } = await import("../../src/tools/harness-create.js");
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerGetTool(server, registry, client);
    registerCreateTool(server, registry, client, makeConfig());
    registerUpdateTool(server, registry, client, makeConfig());
    registerExecuteTool(server, registry, client, makeConfig());
  }

  it.each([
    ["cost_commitment_setup", "connector-1", { service: EC2 }, "/v1/setup/connector-1"],
    ["cost_commitment_inventory", "ri-1", { commitment_type: "ri" }, "/v2/inventory/ri/ri-1/detail"],
    ["cost_commitment_recommendation", "123", { cloud_account_id: "connector-1" }, "/v1/approvals/usage/123"],
  ])("maps resource_id to the primary identifier for %s", async (resourceType, resourceId, params, suffix) => {
    const request = vi.fn().mockResolvedValue({ success: true, response: {} });
    const server = makeMcpServer();
    await registerTools(server, makeClient(request));
    const result = await server.call("harness_get", { resource_type: resourceType, resource_id: resourceId, params });
    expect(result.isError).toBeUndefined();
    expect(request.mock.calls[0]![0].path).toBe(`/lw/co/api/accounts/test-account${suffix}`);
  });

  it("rejects conflicting setup services before prompting or sending", async () => {
    const request = vi.fn();
    const server = makeMcpServer("none");
    await registerTools(server, makeClient(request));
    const result = await server.call("harness_update", {
      resource_type: "cost_commitment_setup",
      resource_id: "connector-1",
      params: { service: EC2 },
      body: { ...setupBody, service: "Amazon Relational Database Service" },
    });
    expect(result.isError).toBe(true);
    expect(result).not.toMatchObject({ resultType: "input_required" });
    expect(request).not.toHaveBeenCalled();
  });

  it("rejects conflicting analytics services and canonicalizes matching casings through the public handler", async () => {
    const request = vi.fn().mockResolvedValue({ success: true, response: {} });
    const server = makeMcpServer("none");
    await registerTools(server, makeClient(request));
    const params = { aspect: "coverage", start_date: "2026-12-01", end_date: "2026-12-30" };
    const conflict = await server.call("harness_get", {
      resource_type: "cost_commitment",
      params: { ...params, body: { service: "Amazon Relational Database Service", Service: EC2 } },
    });
    expect(conflict.isError).toBe(true);
    expect(conflict.content[0]?.text).toContain("body.Service must match");
    expect(request).not.toHaveBeenCalled();

    const result = await server.call("harness_get", {
      resource_type: "cost_commitment",
      params: { ...params, body: { service: "Amazon Relational Database Service", Service: "Amazon Relational Database Service" } },
    });
    expect(result.isError).toBeUndefined();
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]![0].body).toEqual({ service: "Amazon Relational Database Service" });
  });

  it("requires setup update service before prompting or sending", async () => {
    const request = vi.fn();
    const server = makeMcpServer("none");
    await registerTools(server, makeClient(request));
    const body = { ...setupBody } as Record<string, unknown>;
    delete body.service;
    const result = await server.call("harness_update", {
      resource_type: "cost_commitment_setup",
      resource_id: "connector-1",
      body,
    });
    expect(result.isError).toBe(true);
    expect(result).not.toMatchObject({ resultType: "input_required" });
    expect(request).not.toHaveBeenCalled();
  });

  it("previews every recommendation with server-prefetched SP and RI purchase details", async () => {
    const events = [
      {
        id: 265808,
        name: "Savings Plan Purchase",
        category: "PurchaseSavingsPlan",
        cloud_account_id: "connector-sp",
        cloud_account_name: "production-sp",
        potential_spend: 120,
        potential_savings: 30,
        metadata: {
          "savings plan type": "ComputeSavingsPlans",
          "aws service": "Amazon Elastic Compute Cloud - Compute",
          "hourly spend": 4.5,
          "purchase term year": 1,
          "payment option": "No Upfront",
        },
      },
      {
        id: 265761,
        name: "Reserved Instance Purchase",
        category: "PurchaseReservation",
        cloud_account_id: "connector-ri",
        potential_spend: 300,
        potential_savings: 90,
        metadata: {
          target_ri: { instance_type: "m7i.large", region: "us-east-1", platform: "Linux/UNIX", tenancy: "default", instances: 2 },
        },
      },
    ];
    const request = vi.fn().mockImplementation((options) => {
      if (String(options.path).includes("/v2/approvals/list")) {
        return Promise.resolve({ success: true, response: { events, total: events.length, pages: 1 } });
      }
      return Promise.resolve({ success: true, response: {} });
    });
    const server = makeMcpServer("none");
    await registerTools(server, makeClient(request));
    const actions = [
      { id: 265808, status: "APPROVED", term_seconds: 31536000, payment_option: "No Upfront" },
      { id: 265761, status: "APPROVED" },
      { id: 265809, status: "REJECTED" },
      { id: 265810, status: "REJECTED" },
      { id: 265811, status: "REJECTED" },
      { id: 265812, status: "REJECTED" },
      { id: 265813, status: "REJECTED" },
    ];
    const result = await server.call("harness_execute", {
      resource_type: "cost_commitment_recommendation",
      action: "update",
      body: { actions },
    });
    expect(result).toMatchObject({ resultType: "input_required" });
    const message = confirmationMessage(result);
    for (const text of [
      "265808", "265761", "265809", "265810", "265811", "265812", "265813",
      "ComputeSavingsPlans", "hourly_spend=4.5", "purchase_term_years=1",
      "instance_type=m7i.large", "region=us-east-1", "platform=Linux/UNIX", "instances=2",
      "selected term_seconds=31536000", "selected payment_option=No Upfront", "not atomic",
    ]) {
      expect(message).toContain(text);
    }
    expect(message).not.toContain("and 2 more");
    expect(request.mock.calls.filter(([options]) => String(options.path).includes("/v1/approvals/update"))).toHaveLength(0);
  });

  it("does not send recommendation approval when declined", async () => {
    const request = vi.fn().mockResolvedValue({ success: true, response: { events: [] } });
    const server = makeMcpServer("decline");
    await registerTools(server, makeClient(request));
    const result = await server.call("harness_execute", {
      resource_type: "cost_commitment_recommendation",
      action: "update",
      body: { actions: [{ id: 265761, status: "APPROVED" }] },
    });
    expect(result.isError).toBe(true);
    expect(request.mock.calls.filter(([options]) => String(options.path).includes("/v1/approvals/update"))).toHaveLength(0);
  });

  it("rejects an empty approval batch before confirmation or network I/O", async () => {
    const request = vi.fn();
    const server = makeMcpServer("none");
    await registerTools(server, makeClient(request));
    const result = await server.call("harness_execute", {
      resource_type: "cost_commitment_recommendation",
      action: "update",
      body: { actions: [] },
    });
    expect(result.isError).toBe(true);
    expect(result).not.toMatchObject({ resultType: "input_required" });
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    ["harness_create", { resource_type: "cost_commitment_setup", body: setupBody }],
    ["harness_update", { resource_type: "cost_commitment_setup", resource_id: "connector-1", body: setupBody }],
    ["harness_execute", { resource_type: "cost_commitment_recommendation", action: "update", body: { actions: [{ id: 1, status: "APPROVED" }] } }],
  ])("sends %s once with do_not_retry after a transient failure", async (tool, args) => {
    const request = vi.fn().mockImplementation((options) => {
      if (String(options.path).includes("/v2/approvals/list")) {
        return Promise.resolve({ success: true, response: { events: [] } });
      }
      return Promise.reject(new Error("temporary failure"));
    });
    const server = makeMcpServer("accept");
    await registerTools(server, makeClient(request));
    const result = await server.call(tool, args);
    expect(result.isError).toBe(true);
    const writes = request.mock.calls.filter(([options]) => !String(options.path).includes("/v2/approvals/list"));
    expect(writes).toHaveLength(1);
    expect(writes[0]![0]).toMatchObject({ retryPolicy: "do_not_retry" });
  });
});
