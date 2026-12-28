import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../../src/config.js";
import { HarnessClient } from "../../src/client/harness-client.js";
import type { RequestOptions } from "../../src/client/types.js";
import { PREFERRED_RESOURCE_TYPE_NAMES, Registry } from "../../src/registry/index.js";
import { featureFlagsToolset } from "../../src/registry/toolsets/feature-flags.js";
import { registerAllTools } from "../../src/tools/index.js";
import { compactItems } from "../../src/utils/compact.js";
import type { ToolResult } from "../../src/utils/response-formatter.js";
import type { SearchManager } from "../../src/search/index.js";
import { ACCEPTED_CONFIRMATION, toolHandlerContext, type ConfirmationAnswer } from "../helpers/request-context.js";

const TEST_API_KEY = "pat.test-account.fake.value";

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    HARNESS_MCP_MODE: "single-user",
    HARNESS_API_KEY: TEST_API_KEY,
    HARNESS_ACCOUNT_ID: "test-account",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_ORG: "default",
    HARNESS_PROJECT: "test-project",
    HARNESS_API_TIMEOUT_MS: 30000,
    HARNESS_MAX_RETRIES: 0,
    LOG_LEVEL: "info",
    HARNESS_TOOLSETS: "feature-flags",
    HARNESS_MAX_BODY_SIZE_MB: 10,
    HARNESS_RATE_LIMIT_RPS: 1000,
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
const TT_ID = "bd3fc9a1-0d4b-12fe-984d-f345bcbbe430";
const GOVERNANCE = { status: "NONE", details: [] };

// Shapes follow dtos-public Attribute / NamedReferenceObject / AttributeResponse / AttributeListResponse / DeleteResponse.
const PLAN_ATTRIBUTE = {
  id: "plan",
  trafficType: { id: TT_ID, name: "user" },
  displayName: "Plan",
  description: "Subscription plan tier",
  dataType: "STRING",
  isSearchable: true,
  suggestedValues: ["free", "pro", "enterprise"],
  modifiedAt: "2026-12-01T10:15:30.123Z",
};
const UNTYPED_ATTRIBUTE = {
  id: "platform",
  trafficType: { id: TT_ID, name: "user" },
  displayName: "platform",
  description: "",
  dataType: null,
  isSearchable: false,
  suggestedValues: [],
  modifiedAt: "2026-12-02T08:00:00Z",
};
const LIST_RESPONSE = { data: [PLAN_ATTRIBUTE, UNTYPED_ATTRIBUTE], limit: 2, offset: 0, totalCount: 7 };
const ENTITY_RESPONSE = { entity: PLAN_ATTRIBUTE, governance: GOVERNANCE };
const DELETE_RESPONSE = { governance: GOVERNANCE };
const CONFLICT_PROBLEM = {
  type: "about:blank",
  status: 409,
  title: "Resource Already Exists",
  errorType: "resourceAlreadyExists",
  detail: "Resource already exists",
};

const OPERATIONS = ["list", "get", "create", "update", "delete"] as const;
const ITEM_OPERATIONS = ["get", "update", "delete"] as const;
type Operation = (typeof OPERATIONS)[number];

const CONSOLIDATED_TOOLS = [
  "harness_create",
  "harness_delete",
  "harness_describe",
  "harness_diagnose",
  "harness_execute",
  "harness_get",
  "harness_list",
  "harness_schema",
  "harness_search",
  "harness_status",
  "harness_update",
];

function findResource() {
  const resource = featureFlagsToolset.resources.find((r) => r.resourceType === "fme_attribute");
  if (!resource) throw new Error("fme_attribute is not registered");
  return resource;
}

function responseFor(operation: Operation): unknown {
  if (operation === "list") return LIST_RESPONSE;
  if (operation === "get") return PLAN_ATTRIBUTE;
  if (operation === "delete") return DELETE_RESPONSE;
  return ENTITY_RESPONSE;
}

/** Registry-level input that satisfies every local check for one operation. */
function validInput(operation: Operation, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const input: Record<string, unknown> = { ...nativeScope, traffic_type: "user" };
  if (operation !== "list" && operation !== "create") input.attribute_id = "plan";
  if (operation === "create") {
    delete input.traffic_type;
    input.body = { id: "plan", trafficType: "user" };
  }
  if (operation === "update") input.body = { description: "x" };
  return { ...input, ...overrides };
}

type Elicit = "accept" | "decline" | "prompt" | "unavailable";

function makeMcpServer(elicit: Elicit = "accept") {
  const tools = new Map<string, { schema: { inputSchema: { safeParse: (v: unknown) => { success: boolean; data?: unknown } } }; handler: (...args: unknown[]) => Promise<ToolResult> }>();
  const elicitInput = vi.fn().mockResolvedValue({ action: "accept", content: { confirm: true } });
  return {
    elicitInput,
    server: {
      getClientCapabilities: () => (elicit === "unavailable" ? {} : { elicitation: { form: {} } }),
      elicitInput,
    },
    registerTool: vi.fn((name: string, schema: never, handler: (...args: unknown[]) => Promise<ToolResult>) => {
      tools.set(name, { schema, handler });
    }),
    toolNames(): string[] {
      return [...tools.keys()].sort();
    },
    tool(name: string) {
      const tool = tools.get(name);
      if (!tool) throw new Error(`Tool "${name}" not registered`);
      return tool;
    },
    accepts(name: string, args: Record<string, unknown>): boolean {
      return this.tool(name).schema.inputSchema.safeParse(args).success;
    },
    async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
      const parsed = this.tool(name).schema.inputSchema.safeParse(args) as { success: boolean; data: Record<string, unknown> };
      expect(parsed.success).toBe(true);
      const confirmation: ConfirmationAnswer | undefined =
        elicit === "accept" ? ACCEPTED_CONFIRMATION : elicit === "decline" ? { action: "decline" } : undefined;
      return this.tool(name).handler(parsed.data, toolHandlerContext(new AbortController().signal, confirmation));
    },
  };
}

function setupTools(options: { config?: Partial<Config>; elicit?: Elicit; client?: HarnessClient; request?: ReturnType<typeof vi.fn>; searchManager?: SearchManager } = {}) {
  const config = makeConfig(options.config);
  const registry = new Registry(config);
  const request = options.request ?? vi.fn().mockResolvedValue({});
  const client = options.client ?? makeClient(request);
  const server = makeMcpServer(options.elicit);
  registerAllTools(server as never, registry, client, config, undefined, options.searchManager);
  return { server, registry, request, config };
}

function resultText(result: ToolResult): string {
  const item = result.content[0]!;
  return item.type === "text" ? item.text : "";
}

function errorText(result: ToolResult): string {
  return (JSON.parse(resultText(result)) as { error: string }).error;
}

function resultJson(result: ToolResult): Record<string, unknown> {
  return JSON.parse(resultText(result)) as Record<string, unknown>;
}

/** Public tool arguments for one operation, using the given resource_type name. */
function toolArgs(operation: Operation, resourceType: string): { tool: string; args: Record<string, unknown> } {
  const base = { resource_type: resourceType, ...nativeScope };
  switch (operation) {
    case "list":
      return { tool: "harness_list", args: { ...base, filters: { traffic_type: "user" } } };
    case "get":
      return { tool: "harness_get", args: { ...base, resource_id: "plan", params: { traffic_type: "user" } } };
    case "create":
      return { tool: "harness_create", args: { ...base, body: { id: "plan", trafficType: "user" } } };
    case "update":
      return { tool: "harness_update", args: { ...base, resource_id: "plan", params: { traffic_type: "user" }, body: { description: "x" } } };
    case "delete":
      return { tool: "harness_delete", args: { ...base, resource_id: "plan", params: { traffic_type: "user" } } };
  }
}

const EXPECTED_ROUTES: Record<Operation, { method: string; path: string }> = {
  list: { method: "GET", path: "/fme/api/v4/attributes" },
  get: { method: "GET", path: "/fme/api/v4/attributes/plan" },
  create: { method: "POST", path: "/fme/api/v4/attributes" },
  update: { method: "PATCH", path: "/fme/api/v4/attributes/plan" },
  delete: { method: "DELETE", path: "/fme/api/v4/attributes/plan" },
};

function jsonResponse(value: unknown, status = 200, contentType = "application/json"): Response {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": contentType } });
}

// ── A. Registration, metadata, alias, and schema modes ───────────────────

describe("fme_attribute registration and metadata", () => {
  it("registers exactly one canonical resource with five CRUD operations and no execute actions", () => {
    const matches = featureFlagsToolset.resources.filter((r) => r.resourceType === "fme_attribute");
    expect(matches).toHaveLength(1);
    const resource = findResource();
    expect(Object.keys(resource.operations)).toEqual([...OPERATIONS]);
    expect(resource.executeActions).toBeUndefined();
  });

  it("declares the planned metadata: native project scope, identifier, compact projection, list filters", () => {
    const resource = findResource();
    expect(resource.displayName).toBe("FME Attribute");
    expect(resource.toolset).toBe("feature-flags");
    expect(resource.scope).toBe("project");
    expect(resource.scopeParams).toEqual({ account: "account_id", org: "organization_identifier", project: "project_identifier" });
    expect(resource.identifierFields).toEqual(["attribute_id"]);
    expect(resource.compactItem).toBeTypeOf("function");
    expect(resource.product).toBeUndefined();
    expect(resource.supportedScopes).toBeUndefined();
    expect(resource.deepLinkTemplate).toBeUndefined();
    expect(resource.listFilterFields?.map((f) => f.name)).toEqual(["traffic_type", "name", "offset", "limit"]);
    expect(resource.listFilterFields?.find((f) => f.name === "traffic_type")?.required).toBe(true);
    expect(resource.listFilterFields?.find((f) => f.name === "name")?.description).toMatch(/case-insensitive prefix on attribute ID/);
    expect(resource.listFilterFields?.find((f) => f.name === "offset")?.description).toMatch(/page maps to page × limit.*explicit offset wins/);
    expect(resource.listFilterFields?.find((f) => f.name === "limit")?.description).toMatch(/default 20, max 100.*size maps here.*explicit limit wins/);
    for (const op of ITEM_OPERATIONS) {
      expect(resource.operations[op]?.paramsSchema?.fields).toEqual([
        expect.objectContaining({ name: "traffic_type", required: true, description: expect.stringMatching(/name or ID/) }),
      ]);
    }
    expect(resource.operations.list?.paramsSchema).toBeUndefined();
    expect(resource.operations.create?.paramsSchema).toBeUndefined();
  });

  it("keeps the description to 1-2 sentences within 500 characters and puts recovery guidance in diagnosticHint", () => {
    const resource = findResource();
    expect(resource.description.length).toBeLessThanOrEqual(500);
    expect(resource.description.match(/[.!?](?:\s|$)/g)?.length ?? 0).toBeLessThanOrEqual(2);
    expect(resource.description).toMatch(/Harness-native only/);
    expect(resource.description).toMatch(/list, get, create, update.*delete/);
    expect(resource.description).toMatch(/traffic_type/);
    expect(resource.diagnosticHint).toMatch(/workspace_id is rejected/);
    expect(resource.diagnosticHint).toMatch(/404/);
    expect(resource.diagnosticHint).toMatch(/does not exist.*traffic type/);
    expect(resource.diagnosticHint).toMatch(/lacks VIEW.*hide it as 404.*list\/create return 403/);
    expect(resource.diagnosticHint).toMatch(/FME public v4 API is not enabled/);
    expect(resource.diagnosticHint).toMatch(/not deployed/);
    expect(resource.diagnosticHint).toMatch(/no MCP setting changes this/);
  });

  it("resolves the preferred alias and canonical name to the same definition", () => {
    const registry = new Registry(makeConfig());
    expect(PREFERRED_RESOURCE_TYPE_NAMES.fme_attribute).toBe("attribute");
    expect(registry.getResource("attribute")).toBe(registry.getResource("fme_attribute"));
    expect(registry.getResource("attribute")).toBe(findResource());
    expect(registry.canonicalResourceType("attribute")).toBe("fme_attribute");
  });

  it.each(["full", "compact"] as const)("%s schema mode: the same 11 public tools accept and dispatch both names", async (mode) => {
    const request = vi.fn(async (options: RequestOptions) => {
      if (options.method === "DELETE") return DELETE_RESPONSE;
      if (options.method === "GET" && options.path.endsWith("/attributes")) return LIST_RESPONSE;
      if (options.method === "GET") return PLAN_ATTRIBUTE;
      return ENTITY_RESPONSE;
    });
    const { server } = setupTools({ config: { HARNESS_SCHEMA_MODE: mode }, request });
    expect(server.toolNames()).toEqual(CONSOLIDATED_TOOLS);

    const unknownType = { resource_type: "not_a_real_resource_type", ...nativeScope };
    expect(server.accepts("harness_list", unknownType)).toBe(mode === "compact");

    for (const name of ["attribute", "fme_attribute"]) {
      for (const operation of OPERATIONS) {
        const { tool, args } = toolArgs(operation, name);
        expect(server.accepts(tool, args)).toBe(true);
        request.mockClear();
        const result = await server.call(tool, args);
        expect(result.isError, `${mode} ${name} ${operation}: ${resultText(result)}`).not.toBe(true);
        expect(request).toHaveBeenCalledTimes(1);
        expect(firstRequest(request)).toMatchObject(EXPECTED_ROUTES[operation]);
      }
    }

    for (const name of ["attribute", "fme_attribute"]) {
      expect(server.accepts("harness_describe", { resource_type: name })).toBe(true);
      const described = resultJson(await server.call("harness_describe", { resource_type: name }));
      expect(described.resource_type).toBe("fme_attribute");
      expect(described.preferred_alias).toBe("attribute");
      expect(described.scope).toBe("project");
      expect(described).not.toHaveProperty("product");
      expect((described.operations as Array<{ operation: string }>).map((o) => o.operation)).toEqual([...OPERATIONS]);
      expect(described.executeActions).toBeUndefined();
    }
  });
});

// ── B. Scope and all five routes ─────────────────────────────────────────

describe("fme_attribute routes and scope", () => {
  const pagingErrors = {
    offset: "fme_attribute.list: offset must be a non-negative integer.",
    limit: "fme_attribute.list: size/limit must be an integer from 1 through 100.",
    page: "fme_attribute.list: page must be a non-negative integer.",
  } as const;
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("list sends the exact method, path, and query", async () => {
    const mockRequest = vi.fn().mockResolvedValue(LIST_RESPONSE);
    await registry.dispatch(makeClient(mockRequest), "attribute", "list", {
      ...nativeScope,
      traffic_type: "user",
      name: "PL",
      offset: 0,
      limit: 2,
    });

    const request = firstRequest(mockRequest);
    expect(request.method).toBe("GET");
    expect(request.path).toBe("/fme/api/v4/attributes");
    expect(request.params).toEqual({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
      traffic_type: "user",
      name: "PL",
      offset: 0,
      limit: 2,
    });
    expect(request.body).toBeUndefined();
  });

  it.each([
    ["search_term maps to name", { search_term: "pl" }, { name: "pl" }],
    ["explicit name wins over search_term", { search_term: "pl", name: "plan" }, { name: "plan" }],
    ["size maps to limit", { size: 10 }, { limit: 10 }],
    ["explicit limit wins over size", { size: 10, limit: 25 }, { limit: 25 }],
  ] as const)("list query: %s", async (_label, extra, expected) => {
    const mockRequest = vi.fn().mockResolvedValue(LIST_RESPONSE);
    await registry.dispatch(makeClient(mockRequest), "fme_attribute", "list", { ...nativeScope, traffic_type: "user", ...extra });
    expect(firstRequest(mockRequest).params).toMatchObject(expected);
    expect(firstRequest(mockRequest).params).not.toHaveProperty("search_term");
    expect(firstRequest(mockRequest).params).not.toHaveProperty("size");
  });

  it("list translates page and size into offset without leaking page or size", async () => {
    const mockRequest = vi.fn().mockResolvedValue(LIST_RESPONSE);
    await registry.dispatch(makeClient(mockRequest), "fme_attribute", "list", { ...nativeScope, traffic_type: "user", page: 3, size: 10 });
    const params = firstRequest(mockRequest).params as Record<string, unknown>;
    expect(params.offset).toBe(30);
    expect(params.limit).toBe(10);
    expect(params).not.toHaveProperty("page");
    expect(params).not.toHaveProperty("size");
  });

  it("list translates page with explicit limit taking precedence over size", async () => {
    const mockRequest = vi.fn().mockResolvedValue(LIST_RESPONSE);
    await registry.dispatch(makeClient(mockRequest), "fme_attribute", "list", { ...nativeScope, traffic_type: "user", page: 2, size: 10, limit: 25 });
    const params = firstRequest(mockRequest).params as Record<string, unknown>;
    expect(params.offset).toBe(50);
    expect(params.limit).toBe(25);
    expect(params).not.toHaveProperty("page");
    expect(params).not.toHaveProperty("size");
  });

  it("list preserves an explicit offset instead of translating page", async () => {
    const mockRequest = vi.fn().mockResolvedValue(LIST_RESPONSE);
    await registry.dispatch(makeClient(mockRequest), "fme_attribute", "list", { ...nativeScope, traffic_type: "user", page: 3, size: 10, offset: 7 });
    expect(firstRequest(mockRequest).params).toMatchObject({ offset: 7, limit: 10 });
  });

  it.each([
    [{ page: -1, size: 10 }, pagingErrors.page],
    [{ page: 1.5, size: 10 }, pagingErrors.page],
    [{ page: 0, size: 0 }, pagingErrors.limit],
    [{ page: 0, limit: -1 }, pagingErrors.limit],
    [{ page: 0, limit: 1.5 }, pagingErrors.limit],
  ])("list rejects invalid paging %j before HTTP", async (paging, message) => {
    const mockRequest = vi.fn().mockResolvedValue(LIST_RESPONSE);
    await expect(
      registry.dispatch(makeClient(mockRequest), "fme_attribute", "list", { ...nativeScope, traffic_type: "user", ...paging }),
    ).rejects.toThrow(message);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it.each([
    [{ offset: -1 }, pagingErrors.offset],
    [{ offset: 1.5 }, pagingErrors.offset],
    [{ offset: "0" }, pagingErrors.offset],
    [{ offset: Number.NaN }, pagingErrors.offset],
    [{ offset: Number.POSITIVE_INFINITY }, pagingErrors.offset],
    [{ offset: Number.MAX_SAFE_INTEGER + 1 }, pagingErrors.offset],
    [{ page: "0" }, pagingErrors.page],
    [{ page: Number.NaN }, pagingErrors.page],
    [{ page: Number.POSITIVE_INFINITY }, pagingErrors.page],
    [{ page: Number.MAX_SAFE_INTEGER + 1 }, pagingErrors.page],
    [{ page: 1e308, limit: 100 }, pagingErrors.page],
    [{ page: 1e308, size: 100 }, pagingErrors.page],
    [{ page: Math.floor(Number.MAX_SAFE_INTEGER / 100) + 1, limit: 100 }, pagingErrors.offset],
    [{ limit: 0 }, pagingErrors.limit],
    [{ limit: 101 }, pagingErrors.limit],
    [{ limit: 1.5 }, pagingErrors.limit],
    [{ limit: "20" }, pagingErrors.limit],
    [{ limit: Number.NaN }, pagingErrors.limit],
    [{ limit: Number.POSITIVE_INFINITY }, pagingErrors.limit],
    [{ offset: 7, limit: 0 }, pagingErrors.limit],
    [{ offset: 7, limit: 101 }, pagingErrors.limit],
    [{ offset: 7, limit: 1.5 }, pagingErrors.limit],
  ])("public list rejects invalid paging %j before HTTP", async (paging, message) => {
    const request = vi.fn().mockResolvedValue(LIST_RESPONSE);
    const { server } = setupTools({ request });

    const result = await server.call("harness_list", {
      resource_type: "attribute",
      ...nativeScope,
      filters: { traffic_type: "user", ...paging },
    });

    expect(result.isError).toBe(true);
    expect(errorText(result)).toBe(message);
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    ["explicit offset=0 and limit=100 win without validating page", { page: -1, size: 10 }, { offset: 0, limit: 100 }, 0],
    ["maximum safe explicit offset wins without multiplying page", { page: 1e308 }, { offset: Number.MAX_SAFE_INTEGER, limit: 100 }, Number.MAX_SAFE_INTEGER],
    ["page uses explicit limit=100 over size", { page: 2, size: 10 }, { limit: 100 }, 200],
    ["largest page at size=100 produces a safe offset", { page: Math.floor(Number.MAX_SAFE_INTEGER / 100), size: 100 }, {}, Math.floor(Number.MAX_SAFE_INTEGER / 100) * 100],
  ])("public list paging boundary: %s", async (_label, topLevel, filters, expectedOffset) => {
    const request = vi.fn().mockResolvedValue(LIST_RESPONSE);
    const { server } = setupTools({ request });

    const result = await server.call("harness_list", {
      resource_type: "attribute",
      ...nativeScope,
      ...topLevel,
      filters: { traffic_type: "user", ...filters },
    });

    expect(result.isError, resultText(result)).not.toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    const params = firstRequest(request).params as Record<string, unknown>;
    expect(params).toMatchObject({ offset: expectedOffset, limit: 100 });
    expect(params).not.toHaveProperty("page");
    expect(params).not.toHaveProperty("size");
  });

  it.each(ITEM_OPERATIONS)("%s without traffic_type fails the registry required-param check before HTTP", async (operation) => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const input = validInput(operation);
    delete input.traffic_type;
    await expect(registry.dispatch(makeClient(mockRequest), "fme_attribute", operation, input)).rejects.toThrow(
      `Missing required param(s) for fme_attribute.${operation}: traffic_type.`,
    );
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it.each(ITEM_OPERATIONS.flatMap((op) => [[op, ""], [op, "  "], [op, null]] as const))(
    "%s with traffic_type=%j fails the route guard before HTTP",
    async (operation, value) => {
      const mockRequest = vi.fn().mockResolvedValue({});
      await expect(
        registry.dispatch(makeClient(mockRequest), "fme_attribute", operation, validInput(operation, { traffic_type: value })),
      ).rejects.toThrow(
        `fme_attribute.${operation}: traffic_type is required (traffic type name or ID; pass it in params, discover with fme_traffic_type).`,
      );
      expect(mockRequest).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, "", "  ", null])("list with traffic_type=%j fails the required-filter check before HTTP", async (value) => {
    const mockRequest = vi.fn().mockResolvedValue({});
    await expect(
      registry.dispatch(makeClient(mockRequest), "fme_attribute", "list", { ...nativeScope, traffic_type: value }),
    ).rejects.toThrow("Missing required filter(s) for listing fme_attribute: traffic_type.");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it.each(["list", "get"] as const)("%s rejects every non-string traffic_type through the public parsed input before HTTP", async (operation) => {
    for (const value of [42, true, { id: TT_ID }, ["user"]]) {
      const request = vi.fn().mockResolvedValue(operation === "list" ? LIST_RESPONSE : PLAN_ATTRIBUTE);
      const { server } = setupTools({ request });
      const { tool, args } = toolArgs(operation, "attribute");
      const container = operation === "list" ? "filters" : "params";
      const result = await server.call(tool, { ...args, [container]: { traffic_type: value } });
      expect(result.isError).toBe(true);
      expect(errorText(result)).toBe(`fme_attribute.${operation}: traffic_type is required (traffic type name or ID; pass it in params, discover with fme_traffic_type).`);
      expect(request).not.toHaveBeenCalled();
    }
  });

  it.each(ITEM_OPERATIONS)("%s uses the exact item path with traffic_type query", async (operation) => {
    const mockRequest = vi.fn().mockResolvedValue(responseFor(operation));
    await registry.dispatch(makeClient(mockRequest), "fme_attribute", operation, validInput(operation));
    const request = firstRequest(mockRequest);
    expect(request).toMatchObject(EXPECTED_ROUTES[operation]);
    expect(request.params).toEqual({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
      traffic_type: "user",
    });
  });

  it.each(ITEM_OPERATIONS)("%s encodes a delimiter/traversal-like attribute ID exactly once", async (operation) => {
    const mockRequest = vi.fn().mockResolvedValue(responseFor(operation));
    await registry.dispatch(makeClient(mockRequest), "fme_attribute", operation, validInput(operation, { attribute_id: "../a/b?c#d%2F e" }));
    expect(firstRequest(mockRequest).path).toBe("/fme/api/v4/attributes/..%2Fa%2Fb%3Fc%23d%252F%20e");
  });

  it.each(ITEM_OPERATIONS.flatMap((op) => [[op, "."], [op, ".."]] as const))(
    "%s rejects the exact dot segment %j before HTTP",
    async (operation, id) => {
      const mockRequest = vi.fn().mockResolvedValue({});
      await expect(
        registry.dispatch(makeClient(mockRequest), "fme_attribute", operation, validInput(operation, { attribute_id: id })),
      ).rejects.toThrow("Path segment must not be '.' or '..'.");
      expect(mockRequest).not.toHaveBeenCalled();
    },
  );

  it.each(ITEM_OPERATIONS)("%s without attribute_id fails before HTTP", async (operation) => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const input = validInput(operation);
    delete input.attribute_id;
    await expect(registry.dispatch(makeClient(mockRequest), "fme_attribute", operation, input)).rejects.toThrow(
      'fme_attribute: "attribute_id" is required.',
    );
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("create posts to the collection route without a content-type override (client default JSON)", async () => {
    const mockRequest = vi.fn().mockResolvedValue(ENTITY_RESPONSE);
    await registry.dispatch(makeClient(mockRequest), "fme_attribute", "create", validInput("create"));
    const request = firstRequest(mockRequest);
    expect(request).toMatchObject(EXPECTED_ROUTES.create);
    expect(request.headers).toBeUndefined();
    expect(request.params).toEqual({ account_id: "test-account", organization_identifier: "o1", project_identifier: "p1" });
  });

  it.each(OPERATIONS)("%s sends FME scope params and no legacy workspace or NG scope keys", async (operation) => {
    const mockRequest = vi.fn().mockResolvedValue(responseFor(operation));
    await registry.dispatch(makeClient(mockRequest), "fme_attribute", operation, validInput(operation));
    const request = firstRequest(mockRequest);
    expect(request.params).toMatchObject({ account_id: "test-account", organization_identifier: "o1", project_identifier: "p1" });
    for (const key of ["workspace_id", "orgIdentifier", "projectIdentifier"]) {
      expect(request.params).not.toHaveProperty(key);
      if (request.body && typeof request.body === "object") expect(request.body).not.toHaveProperty(key);
    }
    expect(request.baseUrl).toBeUndefined();
    expect(request.product).toBeUndefined();
  });

  it("uses the Harness base URL and x-api-key auth with JSON create bodies through the real HTTP client", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => jsonResponse(ENTITY_RESPONSE, 201));
    try {
      const config = makeConfig();
      const client = new HarnessClient(config);
      await new Registry(config).dispatch(client, "attribute", "create", validInput("create"));
      await new Registry(config).dispatch(client, "attribute", "update", validInput("update"));

      const [createUrl, createInit] = fetchSpy.mock.calls[0]!;
      const url = new URL(String(createUrl));
      expect(url.origin).toBe("https://app.harness.io");
      expect(url.pathname).toBe("/fme/api/v4/attributes");
      expect(url.searchParams.get("account_id")).toBe("test-account");
      expect(url.searchParams.get("organization_identifier")).toBe("o1");
      expect(url.searchParams.get("project_identifier")).toBe("p1");
      for (const key of ["workspace_id", "orgIdentifier", "projectIdentifier", "traffic_type"]) {
        expect(url.searchParams.has(key)).toBe(false);
      }
      expect(createInit?.method).toBe("POST");
      expect(createInit?.headers).toMatchObject({ "x-api-key": TEST_API_KEY, "Content-Type": "application/json" });
      expect(createInit?.body).toBe(JSON.stringify({ id: "plan", trafficType: "user" }));

      const [updateUrl, updateInit] = fetchSpy.mock.calls[1]!;
      expect(new URL(String(updateUrl)).pathname).toBe("/fme/api/v4/attributes/plan");
      expect(new URL(String(updateUrl)).searchParams.get("traffic_type")).toBe("user");
      expect(updateInit?.method).toBe("PATCH");
      expect(updateInit?.headers).toMatchObject({ "x-api-key": TEST_API_KEY, "Content-Type": "application/merge-patch+json" });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  const SCOPE_FAILURES = [
    ["no org_id or project_id", {}, "fme_attribute: org_id and project_id are required (account is taken from config)."],
    ["org_id only", { org_id: "o1" }, "fme_attribute: org_id and project_id are required (account is taken from config)."],
    ["project_id only", { project_id: "p1" }, "fme_attribute: org_id and project_id are required (account is taken from config)."],
    ["workspace_id", { workspace_id: "ws1" }, "fme_attribute: Harness-native (org_id/project_id) only — pass org_id+project_id instead of workspace_id."],
    ["workspace_id with native scope", { ...nativeScope, workspace_id: "ws1" }, "fme_attribute: Harness-native (org_id/project_id) only — pass org_id+project_id instead of workspace_id."],
  ] as const;

  it.each(OPERATIONS.flatMap((op) => SCOPE_FAILURES.map(([label, scope, message]) => [op, label, scope, message] as const)))(
    "%s rejects %s before HTTP",
    async (operation, _label, scope, message) => {
      const mockRequest = vi.fn().mockResolvedValue({});
      const input = validInput(operation);
      delete input.org_id;
      delete input.project_id;
      await expect(
        registry.dispatch(makeClient(mockRequest), "fme_attribute", operation, { ...input, ...scope }),
      ).rejects.toThrow(message);
      expect(mockRequest).not.toHaveBeenCalled();
    },
  );

  it.each(OPERATIONS)("public %s uses configured org/project defaults for explicit project scope", async (operation) => {
    const request = vi.fn(async (options: RequestOptions) => {
      if (options.method === "DELETE") return DELETE_RESPONSE;
      if (options.method === "GET" && options.path.endsWith("/attributes")) return LIST_RESPONSE;
      if (options.method === "GET") return PLAN_ATTRIBUTE;
      return ENTITY_RESPONSE;
    });
    const { server } = setupTools({ config: { HARNESS_ORG: "configured-org", HARNESS_PROJECT: "configured-project" }, request });
    const { tool, args } = toolArgs(operation, "attribute");
    delete args.org_id;
    delete args.project_id;

    const result = await server.call(tool, { ...args, resource_scope: "project" });

    expect(result.isError, resultText(result)).not.toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(firstRequest(request).params).toMatchObject({ organization_identifier: "configured-org", project_identifier: "configured-project" });
  });

  it.each(OPERATIONS)("public %s preserves explicit org/project over configured defaults", async (operation) => {
    const request = vi.fn(async (options: RequestOptions) => {
      if (options.method === "DELETE") return DELETE_RESPONSE;
      if (options.method === "GET" && options.path.endsWith("/attributes")) return LIST_RESPONSE;
      if (options.method === "GET") return PLAN_ATTRIBUTE;
      return ENTITY_RESPONSE;
    });
    const { server } = setupTools({ config: { HARNESS_ORG: "configured-org", HARNESS_PROJECT: "configured-project" }, request });
    const { tool, args } = toolArgs(operation, "attribute");

    const result = await server.call(tool, { ...args, resource_scope: "project" });

    expect(result.isError, resultText(result)).not.toBe(true);
    expect(firstRequest(request).params).toMatchObject({ organization_identifier: "o1", project_identifier: "p1" });
  });

  it.each(OPERATIONS)("public %s rejects missing configured defaults before HTTP", async (operation) => {
    const request = vi.fn().mockResolvedValue({});
    const { server } = setupTools({ config: { HARNESS_ORG: undefined, HARNESS_PROJECT: undefined }, request });
    const { tool, args } = toolArgs(operation, "attribute");
    delete args.org_id;
    delete args.project_id;

    const result = await server.call(tool, { ...args, resource_scope: "project" });

    expect(result.isError).toBe(true);
    expect(errorText(result)).toBe('resource_scope "project" requires org_id or HARNESS_ORG.');
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    ["id", { trafficType: "user" }],
    ["trafficType", { id: "plan" }],
    ["id, trafficType", {}],
  ] as const)("create missing %s fails body-schema validation before HTTP", async (missing, body) => {
    const mockRequest = vi.fn().mockResolvedValue({});
    await expect(
      registry.dispatch(makeClient(mockRequest), "fme_attribute", "create", { ...nativeScope, body }),
    ).rejects.toThrow(`Missing required fields for fme_attribute: ${missing}.`);
    expect(mockRequest).not.toHaveBeenCalled();
  });
});

// ── C. Request bodies and falsy values ───────────────────────────────────

describe("fme_attribute request bodies", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("create forwards every declared field with exact falsy values and drops undeclared fields", async () => {
    const mockRequest = vi.fn().mockResolvedValue(ENTITY_RESPONSE);
    await registry.dispatch(makeClient(mockRequest), "fme_attribute", "create", {
      ...nativeScope,
      body: {
        id: "name",
        trafficType: "user",
        displayName: null,
        description: "",
        dataType: null,
        isSearchable: false,
        suggestedValues: [],
        title: "",
        comment: null,
        notACreateField: "discard at the MCP create whitelist",
      },
    });
    expect(firstRequest(mockRequest).body).toEqual({
      id: "name",
      trafficType: "user",
      displayName: null,
      description: "",
      dataType: null,
      isSearchable: false,
      suggestedValues: [],
      title: "",
      comment: null,
    });
    expect(findResource().operations.create?.skipScopeBodyInjection).toBe(true);
  });

  it("create does not apply backend defaults for omitted optional fields", async () => {
    const mockRequest = vi.fn().mockResolvedValue(ENTITY_RESPONSE);
    await registry.dispatch(makeClient(mockRequest), "fme_attribute", "create", { ...nativeScope, body: { id: "name", trafficType: TT_ID } });
    expect(firstRequest(mockRequest).body).toEqual({ id: "name", trafficType: TT_ID });
  });

  it.each(["STRING", "NUMBER", "DATETIME", "BOOLEAN", "SET", "SEMVER"])("create forwards dataType %s", async (dataType) => {
    const mockRequest = vi.fn().mockResolvedValue(ENTITY_RESPONSE);
    await registry.dispatch(makeClient(mockRequest), "fme_attribute", "create", {
      ...nativeScope,
      body: { id: "plan", trafficType: "user", dataType, suggestedValues: ["1.0.0"] },
    });
    expect(firstRequest(mockRequest).body).toEqual({ id: "plan", trafficType: "user", dataType, suggestedValues: ["1.0.0"] });
    expect(findResource().operations.create?.bodySchema?.fields.find((f) => f.name === "dataType")?.enum).toContain(dataType);
  });

  it("update sends the caller merge-patch object unchanged, including unknown and immutable keys", async () => {
    const mockRequest = vi.fn().mockResolvedValue(ENTITY_RESPONSE);
    const patch = {
      description: null,
      displayName: null,
      dataType: null,
      suggestedValues: [],
      isSearchable: false,
      unknown: "keep",
      foo: "",
      id: "plan",
      trafficType: "user",
      title: "",
      comment: "Why",
    };
    const snapshot = structuredClone(patch);
    await registry.dispatch(makeClient(mockRequest), "fme_attribute", "update", validInput("update", { body: patch }));

    const request = firstRequest(mockRequest);
    expect(request.body).toBe(patch);
    expect(request.body).toEqual(snapshot);
    expect(request.headers).toEqual({ "Content-Type": "application/merge-patch+json" });
  });

  it("update forwards an empty merge patch as {}", async () => {
    const mockRequest = vi.fn().mockResolvedValue(ENTITY_RESPONSE);
    await registry.dispatch(makeClient(mockRequest), "fme_attribute", "update", validInput("update", { body: {} }));
    expect(firstRequest(mockRequest).body).toEqual({});
  });

  it.each([
    ["title only", { body: { title: "Cleanup" } }, { title: "Cleanup" }],
    ["comment only", { body: { comment: "Unused" } }, { comment: "Unused" }],
    ["title and comment", { body: { title: "Cleanup", comment: "Unused" } }, { title: "Cleanup", comment: "Unused" }],
    ["empty strings", { body: { title: "Cleanup", comment: "" } }, { title: "Cleanup", comment: "" }],
    ["no body", {}, undefined],
    ["empty body", { body: {} }, undefined],
    ["unrelated body keys", { body: { foo: "bar", id: "plan" } }, undefined],
    ["unrelated keys beside metadata", { body: { title: "t", foo: "bar" } }, { title: "t" }],
    ["flat params metadata", { title: "Flat", comment: "Ignored" }, undefined],
  ] as const)("delete metadata body: %s", async (_label, extra, expected) => {
    const mockRequest = vi.fn().mockResolvedValue(DELETE_RESPONSE);
    await registry.dispatch(makeClient(mockRequest), "fme_attribute", "delete", validInput("delete", extra));
    expect(firstRequest(mockRequest).body).toEqual(expected);
  });
});

// ── D. Extractors and response shapes ────────────────────────────────────

describe("fme_attribute response shapes", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("list promotes data and the exact totalCount, dropping raw pagination keys", async () => {
    const result = await registry.dispatch(makeClient(vi.fn().mockResolvedValue(LIST_RESPONSE)), "fme_attribute", "list", validInput("list"));
    expect(result).toEqual({ items: [PLAN_ATTRIBUTE, UNTYPED_ATTRIBUTE], total: 7 });
    for (const key of ["data", "limit", "offset", "totalCount"]) expect(result).not.toHaveProperty(key);
  });

  it("get returns the bare attribute including suggestedValues", async () => {
    const result = await registry.dispatch(makeClient(vi.fn().mockResolvedValue(PLAN_ATTRIBUTE)), "fme_attribute", "get", validInput("get"));
    expect(result).toEqual(PLAN_ATTRIBUTE);
  });

  it.each(["create", "update"] as const)("%s flattens {entity, governance} preserving null, false, and suggested values", async (operation) => {
    const raw = { entity: UNTYPED_ATTRIBUTE, governance: GOVERNANCE };
    const result = await registry.dispatch(makeClient(vi.fn().mockResolvedValue(raw)), "fme_attribute", operation, validInput(operation));
    expect(result).toEqual({ ...UNTYPED_ATTRIBUTE, governance: GOVERNANCE });
    const withValues = await registry.dispatch(makeClient(vi.fn().mockResolvedValue(ENTITY_RESPONSE)), "fme_attribute", operation, validInput(operation));
    expect(withValues).toEqual({ ...PLAN_ATTRIBUTE, governance: GOVERNANCE });
  });

  it("delete passes the governance-only response through", async () => {
    const result = await registry.dispatch(makeClient(vi.fn().mockResolvedValue(DELETE_RESPONSE)), "fme_attribute", "delete", validInput("delete"));
    expect(result).toEqual({ governance: { status: "NONE", details: [] } });
  });
});

// ── E. Compaction and discovery flow ─────────────────────────────────────

describe("fme_attribute compaction and discovery", () => {
  it("compactFmeAttribute keeps required keys including null and false and omits suggestedValues", () => {
    const compacted = compactItems([PLAN_ATTRIBUTE, UNTYPED_ATTRIBUTE], findResource().compactItem);
    expect(compacted).toEqual([
      {
        id: "plan",
        trafficType: { id: TT_ID, name: "user" },
        displayName: "Plan",
        description: "Subscription plan tier",
        dataType: "STRING",
        isSearchable: true,
        modifiedAt: "2026-12-01T10:15:30.123Z",
      },
      {
        id: "platform",
        trafficType: { id: TT_ID, name: "user" },
        displayName: "platform",
        description: "",
        dataType: null,
        isSearchable: false,
        modifiedAt: "2026-12-02T08:00:00Z",
      },
    ]);
    for (const item of compacted as Array<Record<string, unknown>>) {
      expect(item).not.toHaveProperty("suggestedValues");
      expect(item).not.toHaveProperty("openInHarness");
    }
  });

  it("compactFmeAttribute preserves openInHarness on a synthetic item", () => {
    const synthetic = { ...PLAN_ATTRIBUTE, openInHarness: "https://app.harness.io/example" };
    const [compacted] = compactItems([synthetic], findResource().compactItem) as Array<Record<string, unknown>>;
    expect(compacted?.openInHarness).toBe("https://app.harness.io/example");
    expect(compacted).not.toHaveProperty("suggestedValues");
  });

  it("harness_list compact=true uses the projection and exact total; compact=false keeps suggestedValues", async () => {
    const request = vi.fn().mockResolvedValue(LIST_RESPONSE);
    const { server } = setupTools({ request });
    const args = { resource_type: "attribute", ...nativeScope, filters: { traffic_type: "user", name: "PL", offset: 0, limit: 2 } };

    const compact = resultJson(await server.call("harness_list", { ...args, compact: true }));
    expect(compact.total).toBe(7);
    expect(compact.items).toEqual(compactItems(LIST_RESPONSE.data, findResource().compactItem));
    expect(firstRequest(request).params).toMatchObject({ traffic_type: "user", name: "PL", offset: 0, limit: 2 });

    const full = resultJson(await server.call("harness_list", { ...args, compact: false }));
    expect(full.total).toBe(7);
    expect(full.items).toEqual([PLAN_ATTRIBUTE, UNTYPED_ATTRIBUTE]);
  });

  it("supports the agent flow list by traffic type and prefix, then get by compact ID with params.traffic_type", async () => {
    const request = vi.fn(async (options: RequestOptions) => (options.path.endsWith("/attributes") ? LIST_RESPONSE : PLAN_ATTRIBUTE));
    const { server } = setupTools({ request });

    const listed = resultJson(await server.call("harness_list", {
      resource_type: "attribute",
      ...nativeScope,
      search_term: "pl",
      filters: { traffic_type: "user" },
    }));
    const first = (listed.items as Array<Record<string, unknown>>)[0]!;
    expect(first).not.toHaveProperty("suggestedValues");
    expect(firstRequest(request).params).toMatchObject({ traffic_type: "user", name: "pl" });

    const got = await server.call("harness_get", {
      resource_type: "fme_attribute",
      resource_id: String(first.id),
      ...nativeScope,
      params: { traffic_type: (first.trafficType as { name: string }).name },
    });
    expect(got.isError).not.toBe(true);
    const getRequest = request.mock.calls[1]![0] as RequestOptions;
    expect(getRequest.path).toBe("/fme/api/v4/attributes/plan");
    expect(getRequest.params).toMatchObject({ traffic_type: "user" });
    expect(resultJson(got)).toEqual(PLAN_ATTRIBUTE);
  });

  it.each(["create", "update"] as const)("harness_%s responses retain suggestedValues", async (operation) => {
    const request = vi.fn().mockResolvedValue(ENTITY_RESPONSE);
    const { server } = setupTools({ request });
    const { tool, args } = toolArgs(operation, "attribute");
    const result = resultJson(await server.call(tool, args));
    expect(result.suggestedValues).toEqual(["free", "pro", "enterprise"]);
    expect(result.governance).toEqual(GOVERNANCE);
  });
});

// ── F. Search and entity indexing ────────────────────────────────────────

describe("fme_attribute search and entity indexing", () => {
  it("rejects an explicit compact search with an actionable required-filter error and zero HTTP", async () => {
    const request = vi.fn().mockResolvedValue({});
    const { server } = setupTools({ config: { HARNESS_SCHEMA_MODE: "compact" }, request });

    const result = await server.call("harness_search", { query: "plan", resource_types: ["attribute"] });

    expect(result.isError).toBe(true);
    expect(errorText(result)).toContain("fme_attribute (traffic_type)");
    expect(errorText(result)).toContain("Use harness_list with the required filters instead");
    expect(request).not.toHaveBeenCalled();
  });

  it("list and get index the same attribute ID distinctly across traffic types", async () => {
    const other = { ...PLAN_ATTRIBUTE, trafficType: { id: "tt-account", name: "account" } };
    const request = vi.fn(async (options: RequestOptions) => {
      const attribute = options.params?.traffic_type === "account" ? other : PLAN_ATTRIBUTE;
      return options.path.endsWith("/attributes") ? { data: [attribute], limit: 1, offset: 0, totalCount: 1 } : attribute;
    });
    const indexItem = vi.fn().mockResolvedValue(undefined);
    const { server } = setupTools({ request, searchManager: { indexItem } as unknown as SearchManager });

    for (const trafficType of ["user", "account"]) {
      const listed = await server.call("harness_list", { resource_type: "attribute", ...nativeScope, filters: { traffic_type: trafficType } });
      expect(listed.isError).not.toBe(true);
      const got = await server.call("harness_get", { resource_type: "attribute", ...nativeScope, resource_id: "plan", params: { traffic_type: trafficType } });
      expect(got.isError).not.toBe(true);
    }

    const ids = indexItem.mock.calls.map(([value]) => (value as { id: string }).id);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(2);
    expect(ids).toContain(`entity:test-account:project:o1:p1:fme_attribute:plan:${TT_ID}`);
    expect(ids).toContain("entity:test-account:project:o1:p1:fme_attribute:plan:tt-account");
    for (const [value] of indexItem.mock.calls) {
      expect((value as { metadata: { identifier: string } }).metadata.identifier).toBe("plan");
    }
  });

  it("canonical traffic type IDs make name-based and ID-based get index keys identical", async () => {
    const request = vi.fn().mockResolvedValue(PLAN_ATTRIBUTE);
    const indexItem = vi.fn().mockResolvedValue(undefined);
    const { server } = setupTools({ request, searchManager: { indexItem } as unknown as SearchManager });

    for (const trafficType of ["user", TT_ID]) {
      const result = await server.call("harness_get", { resource_type: "attribute", ...nativeScope, resource_id: "plan", params: { traffic_type: trafficType } });
      expect(result.isError).not.toBe(true);
    }

    const ids = indexItem.mock.calls.map(([value]) => (value as { id: string }).id);
    expect(ids).toEqual([
      `entity:test-account:project:o1:p1:fme_attribute:plan:${TT_ID}`,
      `entity:test-account:project:o1:p1:fme_attribute:plan:${TT_ID}`,
    ]);
    expect(findResource().identifierFields).toEqual(["attribute_id"]);
  });
});

// ── G. Policies, read-only, confirmations, and fixable conflict ──────────

describe("fme_attribute policies and confirmations", () => {
  const POLICIES = {
    list: { risk: "read", retryPolicy: "safe" },
    get: { risk: "read", retryPolicy: "safe" },
    create: { risk: "low_write", retryPolicy: "do_not_retry" },
    update: { risk: "low_write", retryPolicy: "safe" },
    delete: { risk: "destructive", retryPolicy: "do_not_retry" },
  } as const;

  it.each(OPERATIONS)("%s has the planned policy and propagates retryPolicy into RequestOptions", async (operation) => {
    expect(findResource().operations[operation]?.operationPolicy).toEqual(POLICIES[operation]);
    const mockRequest = vi.fn().mockResolvedValue(responseFor(operation));
    await new Registry(makeConfig()).dispatch(makeClient(mockRequest), "fme_attribute", operation, validInput(operation));
    expect(firstRequest(mockRequest).retryPolicy).toBe(POLICIES[operation].retryPolicy);
  });

  it("only create declares 409 as user-fixable", () => {
    const resource = findResource();
    expect(resource.operations.create?.userFixableStatuses).toEqual([409]);
    for (const op of ["list", "get", "update", "delete"] as const) {
      expect(resource.operations[op]?.userFixableStatuses).toBeUndefined();
    }
  });

  it("a duplicate create surfaces resourceAlreadyExists as an actionable tool error", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      jsonResponse(CONFLICT_PROBLEM, 409, "application/problem+json"),
    );
    try {
      const config = makeConfig();
      const { server } = setupTools({ client: new HarnessClient(config) });
      const result = await server.call("harness_create", { resource_type: "attribute", ...nativeScope, body: { id: "plan", trafficType: "user" } });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(result.isError).toBe(true);
      expect(errorText(result)).toContain("HTTP 409 resourceAlreadyExists: Resource already exists");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("read-only mode allows list/get and blocks create/update/delete without HTTP or confirmation", async () => {
    const request = vi.fn(async (options: RequestOptions) => (options.path.endsWith("/attributes") ? LIST_RESPONSE : PLAN_ATTRIBUTE));
    const { server } = setupTools({ config: { HARNESS_READ_ONLY: true }, elicit: "prompt", request });

    for (const operation of ["list", "get"] as const) {
      const { tool, args } = toolArgs(operation, "attribute");
      const result = await server.call(tool, args);
      expect(result.isError).not.toBe(true);
    }
    expect(request).toHaveBeenCalledTimes(2);
    request.mockClear();

    for (const operation of ["create", "update", "delete"] as const) {
      const { tool, args } = toolArgs(operation, "attribute");
      const result = await server.call(tool, args);
      expect(result.isError).toBe(true);
      expect(errorText(result)).toBe(`Read-only mode is enabled (HARNESS_READ_ONLY=true). "${operation}" operations are not allowed.`);
      expect(result).not.toHaveProperty("inputRequests");
    }
    expect(request).not.toHaveBeenCalled();
    expect(server.elicitInput).not.toHaveBeenCalled();
  });

  it("delete dispatches once after an accepted confirmation", async () => {
    const request = vi.fn().mockResolvedValue(DELETE_RESPONSE);
    const { server } = setupTools({ elicit: "accept", request });
    const { tool, args } = toolArgs("delete", "attribute");
    const result = await server.call(tool, { ...args, params: { traffic_type: "user", body: { title: "Cleanup", comment: "" } } });
    expect(result.isError).not.toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(firstRequest(request).body).toEqual({ title: "Cleanup", comment: "" });
    expect(resultJson(result)).toEqual({ deleted: true, resource_type: "fme_attribute", resource_id: "plan", details: DELETE_RESPONSE });
  });

  it("delete asks for confirmation naming the attribute and traffic type before any HTTP", async () => {
    const request = vi.fn().mockResolvedValue(DELETE_RESPONSE);
    const { server } = setupTools({ elicit: "prompt", request });
    const { tool, args } = toolArgs("delete", "attribute");
    const result = await server.call(tool, args);
    const message = (result as unknown as { inputRequests?: { confirm?: { params?: { message?: string } } } })
      .inputRequests?.confirm?.params?.message;
    expect(message).toContain('Delete fme_attribute "plan"?');
    expect(message).toContain('Delete attribute "plan" for traffic type "user"');
    expect(message).toContain("stored identity values");
    expect(message).toContain("This is destructive and cannot be undone");
    expect(request).not.toHaveBeenCalled();
  });

  it.each(["decline", "unavailable"] as const)("delete sends no HTTP when confirmation is %s", async (elicit) => {
    const request = vi.fn().mockResolvedValue(DELETE_RESPONSE);
    const { server } = setupTools({ elicit, request });
    const { tool, args } = toolArgs("delete", "attribute");
    const result = await server.call(tool, args);
    expect(result.isError).toBe(true);
    expect(resultText(result)).toMatch(elicit === "decline" ? /declined/ : /blocked/);
    expect(request).not.toHaveBeenCalled();
  });

  it("describe advertises inspection but not generic code patches", async () => {
    const request = vi.fn().mockResolvedValue({});
    const { server } = setupTools({ request });

    const described = resultJson(await server.call("harness_describe", { resource_type: "attribute" }));

    expect(described.codeEditing).toMatchObject({ supportsInspect: true, supportsPatch: false });
    expect(request).not.toHaveBeenCalled();
  });

  it.each([true, false])("generic patches with dry_run=%s fail before GET or PATCH", async (dryRun) => {
    const request = vi.fn().mockResolvedValue({});
    const { server } = setupTools({ request });
    const { args } = toolArgs("update", "attribute");
    delete args.body;

    const result = await server.call("harness_update", {
      ...args,
      dry_run: dryRun,
      patches: [{ op: "set", target: "description", value: "changed" }],
    });

    expect(result.isError).toBe(true);
    expect(resultJson(result)).toMatchObject({ code: "UNSUPPORTED_CODE_RESOURCE" });
    expect(resultText(result)).toContain("pass an explicit update body instead");
    expect(request).not.toHaveBeenCalled();
  });

  it.each(["create", "update"] as const)("low-write %s proceeds without a confirmation prompt", async (operation) => {
    for (const elicit of ["prompt", "decline", "unavailable"] as const) {
      const request = vi.fn().mockResolvedValue(ENTITY_RESPONSE);
      const { server } = setupTools({ elicit, request });
      const { tool, args } = toolArgs(operation, "attribute");
      const result = await server.call(tool, args);
      expect(result.isError, `${elicit}: ${resultText(result)}`).not.toBe(true);
      expect(result).not.toHaveProperty("inputRequests");
      expect(request).toHaveBeenCalledTimes(1);
      expect(server.elicitInput).not.toHaveBeenCalled();
    }
  });
});

// ── G. 404 diagnostic and no MCP gate ────────────────────────────────────

describe("fme_attribute 404 diagnostics", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      jsonResponse({ type: "about:blank", status: 404, title: "Not Found", errorType: "notFound", detail: "Attribute not found" }, 404, "application/problem+json"),
    );
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it.each(["get", "list"] as const)("harness_%s surfaces the backend 404 with the resource diagnostic hint", async (operation) => {
    const config = makeConfig();
    const { server } = setupTools({ client: new HarnessClient(config) });
    const { tool, args } = toolArgs(operation, "attribute");

    const result = await server.call(tool, args);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toBe(EXPECTED_ROUTES[operation].path);
    expect(new URL(String(url)).searchParams.get("traffic_type")).toBe("user");
    expect(init?.headers).toMatchObject({ "x-api-key": TEST_API_KEY });
    expect(result.isError).toBe(true);
    const text = errorText(result);
    expect(text).toContain("HTTP 404 notFound: Attribute not found");
    expect(text).toContain(`Recovery hint: ${findResource().diagnosticHint}`);
    expect(text).toMatch(/traffic type does not exist/);
    expect(text).toMatch(/lacks VIEW/);
    expect(text).toMatch(/FME public v4 API is not enabled/);
    expect(text).toMatch(/route is not deployed/);
    expect(text).not.toMatch(/"items"/);
  });

  it("sends the request with no MCP-specific feature flag or FME config", async () => {
    const config = makeConfig({ HARNESS_FME_API_KEY: undefined, HARNESS_FME_BASE_URL: undefined });
    const { server } = setupTools({ config, client: new HarnessClient(config) });
    const { tool, args } = toolArgs("get", "fme_attribute");

    const result = await server.call(tool, args);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]![0])).toMatch(/^https:\/\/app\.harness\.io\/fme\/api\/v4\/attributes\/plan\?/);
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("HTTP 404 notFound");
    expect(resultText(result)).not.toMatch(/HARNESS_[A-Z_]+=/);
  });
});
