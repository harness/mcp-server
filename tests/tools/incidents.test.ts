/**
 * Tests for the `incident` resource type (incidents toolset).
 *
 * Verifies the offset-paginated list extractor, path-param substitution,
 * required-field validation on create, and the close execute action — all
 * with a mocked client.request so no real API is hit.
 */
import { ACCEPTED_CONFIRMATION, toolHandlerContext } from "../helpers/request-context.js";
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Config } from "../../src/config.js";
import type { HarnessClient } from "../../src/client/harness-client.js";
import type { ToolResult } from "../../src/utils/response-formatter.js";
import { Registry } from "../../src/registry/index.js";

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
    HARNESS_AUTO_APPROVE_RISK: "none",
    HARNESS_TOOLSETS: "incidents",
    ...overrides,
  } as Config;
}

function makeClient(requestFn?: (...args: unknown[]) => unknown): HarnessClient {
  return {
    request: requestFn ?? vi.fn().mockResolvedValue({}),
    account: "test-account",
  } as unknown as HarnessClient;
}

function makeMcpServer(elicitAction: "accept" | "decline" | "cancel" = "accept") {
  const tools = new Map<string, { handler: (...args: unknown[]) => Promise<ToolResult> }>();
  return {
    server: {
      getClientCapabilities: () => ({ elicitation: { form: {} } }),
      elicitInput: vi.fn().mockResolvedValue({ action: elicitAction }),
    },
    registerTool: vi.fn((name: string, _schema: unknown, handler: (...args: unknown[]) => Promise<ToolResult>) => {
      tools.set(name, { handler });
    }),
    async call(name: string, args: Record<string, unknown>, extra?: Record<string, unknown>): Promise<ToolResult> {
      const tool = tools.get(name);
      if (!tool) throw new Error(`Tool "${name}" not registered`);
      const defaultExtra = toolHandlerContext(new AbortController().signal, ACCEPTED_CONFIRMATION);
      return tool.handler(args, { ...defaultExtra, ...extra }) as Promise<ToolResult>;
    },
  } as any;
}

function parseResult(result: ToolResult): unknown {
  const item = result.content[0]!;
  if (item.type !== "text") throw new Error(`Expected text content, got "${item.type}"`);
  return JSON.parse(item.text);
}

/** The write requests sent; a remove action's approval prompt first GETs the incident to name the entry. */
function writeCalls(mockRequest: ReturnType<typeof vi.fn>): Array<{ method: string; path: string; body: unknown }> {
  return mockRequest.mock.calls
    .map((call) => call[0] as { method: string; path: string; body: unknown })
    .filter((req) => req.method !== "GET");
}

describe("incident resource definition", () => {
  it("constrains the severity filter to the known option ids", () => {
    const registry = new Registry(makeConfig());
    const def = registry.getResource("incident");
    const severityFilter = def.listFilterFields?.find((f) => f.name === "severity");
    expect(severityFilter?.enum).toEqual(["0", "1", "2", "3", "4"]);
  });

  it("tells agents to re-read the incident before changing a theory they just added", () => {
    const def = new Registry(makeConfig()).getResource("incident");
    const description = def.executeActions?.add_root_cause_theory?.actionDescription;
    expect(description).toContain("rootCauseTheoriesSha");
    expect(description).toContain("call harness_get before confirming");
    expect(description).toContain("bound Agent Account service account");
    expect(description).toContain("not a body field");
    expect(description).toContain("RULED_OUT");
    expect(description).toContain("rule_out_root_cause_theory");
    expect(description).toContain("status and confidence left unchanged");
  });

  it.each(["create", "update"] as const)("advertises cosmosSessionId through harness_describe on %s", async (op) => {
    const describeServer = makeMcpServer();
    const { registerDescribeTool } = await import("../../src/tools/harness-describe.js");
    registerDescribeTool(describeServer, new Registry(makeConfig()));

    const result = await describeServer.call("harness_describe", { resource_type: "incident" });

    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as {
      operations: Array<{ operation: string; bodySchema?: { fields: Array<{ name: string; description?: string }> } }>;
    };
    const field = data.operations.find((o) => o.operation === op)?.bodySchema?.fields.find((f) => f.name === "cosmosSessionId");
    expect(field).toBeDefined();
    // Update takes an AI SRE-offered incident; create declares one. The wording must not be swapped.
    expect(field?.description).toContain(op === "update" ? "offered your session" : "declares the incident");
  });

  it.each(["create", "update"] as const)("names the severity option ids in the %s body schema", (op) => {
    const registry = new Registry(makeConfig());
    const def = registry.getResource("incident");
    const severityField = def.operations[op]?.bodySchema?.fields.find((f) => f.name === "severity");
    // BodyFieldSpec has no enum support, so the values must live in the description.
    // SEV0 is Critical, not the lowest severity — spelled out to prevent the off-by-one read.
    for (const label of ["0 (SEV0: Critical)", "1 (SEV1: Major)", "2 (SEV2: Moderate)", "3 (SEV3: Minor)", "4 (SEV4: Cosmetic)"]) {
      expect(severityField?.description).toContain(label);
    }
  });
});

describe("incident — harness_list", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let registry: Registry;
  let client: HarnessClient;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer();
    registry = new Registry(makeConfig());
    mockRequest = vi.fn().mockResolvedValue({
      entities: [{ prettyId: "INC-1" }, { prettyId: "INC-2" }],
      totalCount: 2,
    });
    client = makeClient(mockRequest);
    const { registerListTool } = await import("../../src/tools/harness-list.js");
    registerListTool(server, registry, client);
  });

  it("maps entities/totalCount to items/total via offsetListExtract", async () => {
    const result = await server.call("harness_list", { resource_type: "incident" });
    expect(result.isError).toBeUndefined();
    const data = parseResult(result) as { items: unknown[]; total: number };
    expect(data.items).toHaveLength(2);
    expect(data.total).toBe(2);
  });

  it("hits the incidents list path with scope params", async () => {
    await server.call("harness_list", { resource_type: "incident" });
    const callArgs = mockRequest.mock.calls[0]![0] as { path: string; params: Record<string, unknown> };
    expect(callArgs.path).toBe("/gateway/ir/tp/api/v1/mc/incidents");
    expect(callArgs.params.accountId).toBe("test-account");
    expect(callArgs.params.orgId).toBe("default");
    expect(callArgs.params.projectId).toBe("test-project");
  });

  it("maps snake_case filters to API query param names", async () => {
    await server.call("harness_list", {
      resource_type: "incident",
      filters: { status: ["new"], impacted_service: ["svc-a"], sort_field: "REPORTED_AT" },
    });
    const callArgs = mockRequest.mock.calls[0]![0] as { params: Record<string, unknown> };
    expect(callArgs.params.status).toEqual(["new"]);
    expect(callArgs.params.impactedService).toEqual(["svc-a"]);
    expect(callArgs.params.sortField).toBe("REPORTED_AT");
  });

  // harness_search dispatches list with search_term set to the query. Without a
  // mapping the term was dropped and the caller got an unfiltered page back,
  // which reads as "these are your matches".
  it("maps the top-level search_term to the text query param", async () => {
    await server.call("harness_list", { resource_type: "incident", search_term: "iacm rollback" });
    const callArgs = mockRequest.mock.calls[0]![0] as { params: Record<string, unknown> };
    expect(callArgs.params.text).toBe("iacm rollback");
  });

  it("lets an explicit text filter win over search_term", async () => {
    await server.call("harness_list", {
      resource_type: "incident",
      search_term: "from-search",
      filters: { text: "from-filter" },
    });
    const callArgs = mockRequest.mock.calls[0]![0] as { params: Record<string, unknown> };
    expect(callArgs.params.text).toBe("from-filter");
  });

  it("compacts list items: keeps prettyId/severity, replaces heavy timelines with counts", async () => {
    mockRequest.mockResolvedValueOnce({
      entities: [{
        prettyId: "INC-1",
        title: "Outage",
        severity: { id: "1", label: "SEV1" },
        impactedServices: ["svc-a"],
        summary: "short",
        keyEvents: [{ timestamp: 1, details: "x" }, { timestamp: 2, details: "y" }],
        rootCauseTheories: [{ message: "db", status: "CONFIRMED", confidence: 90, aiGenerated: true }],
        rootCauseTheoriesSha: "sha-1",
        __internalMeta: { trace: "abc" },
      }],
      totalCount: 1,
    });
    const result = await server.call("harness_list", { resource_type: "incident" });
    const data = parseResult(result) as { items: Array<Record<string, unknown>> };
    const item = data.items[0]!;
    expect(item).not.toHaveProperty("rootCauseTheoriesSha");
    expect(item.prettyId).toBe("INC-1");
    expect(item.severity).toEqual({ id: "1", label: "SEV1" });
    expect(item.impactedServices).toEqual(["svc-a"]);
    // Heavy timelines become counts in the list view
    expect(item.keyEvents).toBe(2);
    expect(item.rootCauseTheories).toBe(1);
    // Internal/meta fields are dropped
    expect(item).not.toHaveProperty("__internalMeta");
    // Short summaries survive verbatim
    expect(item.summary).toBe("short");
  });

  it("keeps the incident template in list view, including when the name is unresolved", async () => {
    mockRequest.mockResolvedValueOnce({
      entities: [
        { prettyId: "INC-1", template: { shortId: "INC", name: "Incident" } },
        { prettyId: "INC-2", template: { shortId: "OLD" } },
      ],
      totalCount: 2,
    });
    const result = await server.call("harness_list", { resource_type: "incident" });
    const data = parseResult(result) as { items: Array<Record<string, unknown>> };
    expect(data.items[0]!.template).toEqual({ shortId: "INC", name: "Incident" });
    expect(data.items[1]!.template).toEqual({ shortId: "OLD" });
  });

  // Incident summaries are multi-paragraph narratives (~1KB), which dominate the
  // payload once multiplied by the page size.
  it("truncates a long summary in list view and points at harness_get", async () => {
    const long = "x".repeat(1500);
    mockRequest.mockResolvedValueOnce({
      entities: [{ prettyId: "INC-1", summary: long }],
      totalCount: 1,
    });
    const result = await server.call("harness_list", { resource_type: "incident" });
    const data = parseResult(result) as { items: Array<Record<string, unknown>> };
    const summary = data.items[0]!.summary as string;
    expect(summary.length).toBeLessThan(long.length);
    expect(summary).toContain("harness_get");
    expect(summary.startsWith("x".repeat(400))).toBe(true);
  });

  it("keeps the linked type and relationship verb in list view, dropping globalId", async () => {
    mockRequest.mockResolvedValueOnce({
      entities: [{
        prettyId: "INC-1",
        relatedActivities: [{
          name: "relates to",
          templateTypeName: "ALERT",
          prettyId: "ALERT-9",
          globalId: "global-abc",
          title: "CPU spike",
        }],
      }],
      totalCount: 1,
    });
    const result = await server.call("harness_list", { resource_type: "incident" });
    const data = parseResult(result) as { items: Array<Record<string, unknown>> };
    expect(data.items[0]!.relatedActivities).toEqual([
      { prettyId: "ALERT-9", resource_type: "alert", title: "CPU spike", name: "relates to" },
    ]);
  });

  it("translates a DEPLOY edge to the deploy resource_type", async () => {
    mockRequest.mockResolvedValueOnce({
      entities: [{
        prettyId: "INC-1",
        relatedActivities: [{
          name: "is caused by",
          templateTypeName: "DEPLOY",
          prettyId: "DEPLIR1-56",
          globalId: "global-abc",
          title: "release 1.2.3",
        }],
      }],
      totalCount: 1,
    });
    const result = await server.call("harness_list", { resource_type: "incident" });
    const data = parseResult(result) as { items: Array<Record<string, unknown>> };
    expect(data.items[0]!.relatedActivities).toEqual([
      { prettyId: "DEPLIR1-56", resource_type: "deploy", title: "release 1.2.3", name: "is caused by" },
    ]);
  });

  // A null templateTypeName must not surface as `resource_type: null` — the
  // field is the caller's routing key, so an unclassified edge should read as
  // absent rather than as a type that is explicitly nothing. An empty title is
  // dropped for the same reason: it is noise, not a title.
  it("omits resource_type and an empty title when the backend leaves them blank", async () => {
    mockRequest.mockResolvedValueOnce({
      entities: [{
        prettyId: "INC-1",
        relatedActivities: [{
          name: "is caused by",
          templateTypeName: null,
          prettyId: "DEPLIR1-56",
          globalId: "global-abc",
          title: "",
        }],
      }],
      totalCount: 1,
    });
    const result = await server.call("harness_list", { resource_type: "incident" });
    const data = parseResult(result) as { items: Array<Record<string, unknown>> };
    expect(data.items[0]!.relatedActivities).toEqual([
      { prettyId: "DEPLIR1-56", name: "is caused by" },
    ]);
  });

  // CHANGE is a real backend templateTypeName with no registered resource type,
  // so the edge must not claim a resource_type harness_get would reject.
  it("omits resource_type for a CHANGE edge this server cannot fetch", async () => {
    mockRequest.mockResolvedValueOnce({
      entities: [{
        prettyId: "INC-1",
        relatedActivities: [{
          name: "relates to",
          templateTypeName: "CHANGE",
          prettyId: "CHG-3",
          globalId: "global-abc",
          title: "Feature flag flip",
        }],
      }],
      totalCount: 1,
    });
    const result = await server.call("harness_list", { resource_type: "incident" });
    const data = parseResult(result) as { items: Array<Record<string, unknown>> };
    expect(data.items[0]!.relatedActivities).toEqual([
      { prettyId: "CHG-3", title: "Feature flag flip", name: "relates to" },
    ]);
  });

  it("omits relatedActivities when the incident has none", async () => {
    mockRequest.mockResolvedValueOnce({
      entities: [{ prettyId: "INC-1", relatedActivities: [] }],
      totalCount: 1,
    });
    const result = await server.call("harness_list", { resource_type: "incident" });
    const data = parseResult(result) as { items: Array<Record<string, unknown>> };
    expect(data.items[0]!).not.toHaveProperty("relatedActivities");
  });
});

describe("incident — harness_get", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let registry: Registry;
  let client: HarnessClient;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer();
    registry = new Registry(makeConfig());
    mockRequest = vi.fn().mockResolvedValue({
      prettyId: "INC-42",
      title: "Outage",
      severity: { id: "1", label: "SEV1" },
      reportedAtTimestamp: 1781776808000,
      keyEvents: [{ timestamp: 1, details: "looking" }],
      rootCauseTheories: [{ message: "db", status: "CONFIRMED", confidence: 90, aiGenerated: true }],
      customFields: { tier: { id: "t2", label: "Tier 2" }, customer: "acme" },
      // Backend envelope/internal fields that must NOT cross the tool boundary
      __internalMeta: { trace: "abc" },
      correlationId: "xyz",
    });
    client = makeClient(mockRequest);
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    registerGetTool(server, registry, client);
  });

  it("keeps custom field values keyed by field id", async () => {
    const data = parseResult(
      await server.call("harness_get", { resource_type: "incident", resource_id: "INC-42" }),
    ) as Record<string, unknown>;
    expect(data.customFields).toEqual({ tier: { id: "t2", label: "Tier 2" }, customer: "acme" });
  });

  it("substitutes incident_id into the path", async () => {
    const result = await server.call("harness_get", { resource_type: "incident", resource_id: "INC-42" });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { path: string };
    expect(callArgs.path).toBe("/gateway/ir/tp/api/v1/mc/incidents/INC-42");
  });

  it("projects a stable shape and drops backend envelope/meta fields", async () => {
    const result = await server.call("harness_get", { resource_type: "incident", resource_id: "INC-42" });
    const data = parseResult(result) as Record<string, unknown>;
    // Documented fields survive, with severity kept as the {id,label} object
    expect(data.prettyId).toBe("INC-42");
    expect(data.title).toBe("Outage");
    expect(data.severity).toEqual({ id: "1", label: "SEV1" });
    expect(data.reportedAtTimestamp).toBe(1781776808000);
    // Detail view keeps the full timelines (projected to their stable fields)
    expect(data.keyEvents).toEqual([{ timestamp: 1, details: "looking" }]);
    expect(data.rootCauseTheories).toEqual([
      { message: "db", status: "CONFIRMED", confidence: 90, aiGenerated: true },
    ]);
    // Backend envelope/meta must not leak across the tool boundary
    expect(data).not.toHaveProperty("__internalMeta");
    expect(data).not.toHaveProperty("correlationId");
  });

  it("keeps the Cosmos session that runs the incident", async () => {
    mockRequest.mockResolvedValueOnce({ prettyId: "INC-42", cosmosSessionId: "sess-1" });
    const result = await server.call("harness_get", { resource_type: "incident", resource_id: "INC-42" });
    const data = parseResult(result) as Record<string, unknown>;
    expect(data.cosmosSessionId).toBe("sess-1");
  });

  it("projects related activities the same way as the list view", async () => {
    mockRequest.mockResolvedValueOnce({
      prettyId: "INC-42",
      relatedActivities: [{
        name: "relates to",
        templateTypeName: "ALERT",
        prettyId: "ALERT-9",
        globalId: "global-abc",
        title: "CPU spike",
        __internalMeta: { trace: "abc" },
      }],
    });
    const result = await server.call("harness_get", { resource_type: "incident", resource_id: "INC-42" });
    const data = parseResult(result) as Record<string, unknown>;
    expect(data.relatedActivities).toEqual([{
      prettyId: "ALERT-9",
      resource_type: "alert",
      title: "CPU spike",
      name: "relates to",
    }]);
  });

  it("keeps theory ids and the RCA fingerprint needed to confirm, rule out, or undo a theory", async () => {
    mockRequest.mockResolvedValueOnce({
      prettyId: "INC-42",
      rootCauseTheories: [{ id: "theory-1", message: "db", status: "INVESTIGATING", confidence: 50, aiGenerated: false }],
      rootCauseTheoriesSha: "sha-1",
    });
    const result = await server.call("harness_get", { resource_type: "incident", resource_id: "INC-42" });
    const data = parseResult(result) as Record<string, unknown>;
    expect(data.rootCauseTheories).toEqual([
      { id: "theory-1", message: "db", status: "INVESTIGATING", confidence: 50, aiGenerated: false },
    ]);
    expect(data.rootCauseTheoriesSha).toBe("sha-1");
  });

  it("keeps the evidence cited on a root-cause theory", async () => {
    mockRequest.mockResolvedValueOnce({
      prettyId: "INC-42",
      rootCauseTheories: [{
        id: "theory-1",
        message: "bad deploy",
        status: "CONFIRMED",
        confidence: 90,
        aiGenerated: true,
        relatedActivities: [{ type: "DEPLOY", displayId: "DEP-7", url: "https://example.com/dep-7", internal: "x" }],
      }],
    });
    const result = await server.call("harness_get", { resource_type: "incident", resource_id: "INC-42" });
    const data = parseResult(result) as Record<string, unknown>;
    expect(data.rootCauseTheories).toEqual([{
      id: "theory-1",
      message: "bad deploy",
      status: "CONFIRMED",
      confidence: 90,
      aiGenerated: true,
      relatedActivities: [{ type: "DEPLOY", displayId: "DEP-7", url: "https://example.com/dep-7" }],
    }]);
  });

  it("keeps the incident template so an assistant can see which type was used", async () => {
    mockRequest.mockResolvedValueOnce({
      prettyId: "INC-42",
      template: { shortId: "INC", name: "Incident" },
    });
    const result = await server.call("harness_get", { resource_type: "incident", resource_id: "INC-42" });
    const data = parseResult(result) as Record<string, unknown>;
    expect(data.template).toEqual({ shortId: "INC", name: "Incident" });
  });

  it("keeps the full summary in the detail view", async () => {
    const long = "x".repeat(1500);
    mockRequest.mockResolvedValueOnce({ prettyId: "INC-42", summary: long });
    const result = await server.call("harness_get", { resource_type: "incident", resource_id: "INC-42" });
    const data = parseResult(result) as Record<string, unknown>;
    expect(data.summary).toBe(long);
  });
});

describe("incident — harness_create", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let registry: Registry;
  let client: HarnessClient;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer("accept");
    registry = new Registry(makeConfig());
    mockRequest = vi.fn().mockResolvedValue({ prettyId: "INC-99" });
    client = makeClient(mockRequest);
    const { registerCreateTool } = await import("../../src/tools/harness-create.js");
    registerCreateTool(server, registry, client, makeConfig());
  });

  it("errors when required fields (templateShortId/title) are missing", async () => {
    const result = await server.call("harness_create", {
      resource_type: "incident",
      body: { summary: "no template or title" },
    });
    expect(result.isError).toBe(true);
    const data = parseResult(result) as { error: string };
    expect(data.error).toContain("templateShortId");
    expect(data.error).toContain("title");
  });

  it("creates an incident when required fields are present", async () => {
    const result = await server.call("harness_create", {
      resource_type: "incident",
      body: { templateShortId: "tmpl-1", title: "DB down", impactedServices: ["svc-a"] },
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string; body: Record<string, unknown> };
    expect(callArgs.method).toBe("POST");
    expect(callArgs.path).toBe("/gateway/ir/tp/api/v1/mc/incidents");
    expect(callArgs.body).toMatchObject({ templateShortId: "tmpl-1", title: "DB down" });
  });
});

describe("incident — harness_update", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let registry: Registry;
  let client: HarnessClient;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer("accept");
    registry = new Registry(makeConfig());
    mockRequest = vi.fn().mockResolvedValue({ prettyId: "INC-42" });
    client = makeClient(mockRequest);
    const { registerUpdateTool } = await import("../../src/tools/harness-update.js");
    registerUpdateTool(server, registry, client, makeConfig());
  });

  it("issues a PATCH to the incident path with the merge-patch body", async () => {
    const result = await server.call("harness_update", {
      resource_type: "incident",
      resource_id: "INC-42",
      body: { status: "monitoring" },
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string; body: Record<string, unknown> };
    expect(callArgs.method).toBe("PATCH");
    expect(callArgs.path).toBe("/gateway/ir/tp/api/v1/mc/incidents/INC-42");
    expect(callArgs.body).toMatchObject({ status: "monitoring" });
  });

  it("sends null custom field values so the merge patch clears them", async () => {
    await server.call("harness_update", {
      resource_type: "incident",
      resource_id: "INC-42",
      body: { customFields: { severity_reason: null, region: "us-east" } },
    });
    const callArgs = mockRequest.mock.calls[0]![0] as { body: Record<string, unknown> };
    expect(callArgs.body).toEqual({ customFields: { severity_reason: null, region: "us-east" } });
  });

  it("sends top-level nulls so the merge patch clears or rejects them", async () => {
    await server.call("harness_update", {
      resource_type: "incident",
      resource_id: "INC-42",
      body: { summary: null, commanderHarnessUserId: null, title: "Renamed", cosmosSessionId: null },
    });
    const callArgs = mockRequest.mock.calls[0]![0] as { body: Record<string, unknown> };
    expect(callArgs.body).toEqual({ summary: null, commanderHarnessUserId: null, title: "Renamed" });
  });

  it("sends a null slackChannelUrl so the merge patch clears the channel", async () => {
    await server.call("harness_update", {
      resource_type: "incident",
      resource_id: "INC-42",
      body: { slackChannelUrl: null },
    });
    const callArgs = mockRequest.mock.calls[0]![0] as { body: Record<string, unknown> };
    expect(callArgs.body).toEqual({ slackChannelUrl: null });
  });

  it("sends cosmosSessionId so a Cosmos session can take an offered incident", async () => {
    const result = await server.call("harness_update", {
      resource_type: "incident",
      resource_id: "INC-42",
      body: { cosmosSessionId: "sess-1" },
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; body: Record<string, unknown> };
    expect(callArgs.method).toBe("PATCH");
    expect(callArgs.body).toEqual({ cosmosSessionId: "sess-1" });
  });
});

describe("incident — harness_execute (close)", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let registry: Registry;
  let client: HarnessClient;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer("accept");
    registry = new Registry(makeConfig());
    mockRequest = vi.fn().mockResolvedValue({ prettyId: "INC-42", status: "CLOSED" });
    client = makeClient(mockRequest);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(server, registry, client, makeConfig());
  });

  it("posts to the /close path with no body", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "close",
      resource_id: "INC-42",
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string; body: unknown };
    expect(callArgs.method).toBe("POST");
    expect(callArgs.path).toBe("/gateway/ir/tp/api/v1/mc/incidents/INC-42/close");
    expect(callArgs.body).toBeUndefined();
  });

  it("projects a stable close response and drops backend envelope/meta fields", async () => {
    mockRequest.mockResolvedValueOnce({
      prettyId: "INC-42",
      status: "CLOSED",
      keyEvents: [{ timestamp: 1, details: "resolved" }],
      rootCauseTheories: [{ message: "db", status: "CONFIRMED", confidence: 90, aiGenerated: true }],
      __internalMeta: { trace: "abc" },
      correlationId: "xyz",
    });

    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "close",
      resource_id: "INC-42",
    });
    expect(result.isError).toBeUndefined();

    const data = parseResult(result) as Record<string, unknown>;
    expect(data.prettyId).toBe("INC-42");
    expect(data.status).toBe("CLOSED");
    expect(data.keyEvents).toEqual([{ timestamp: 1, details: "resolved" }]);
    expect(data.rootCauseTheories).toEqual([
      { message: "db", status: "CONFIRMED", confidence: 90, aiGenerated: true },
    ]);
    expect(data).not.toHaveProperty("__internalMeta");
    expect(data).not.toHaveProperty("correlationId");
  });
});

describe("incident — harness_execute (add_root_cause_theory)", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer("accept");
    mockRequest = vi.fn().mockResolvedValue({
      theory: { id: "theory-1", message: "db", status: "INVESTIGATING", confidence: 0, aiGenerated: false },
      created: true,
    });
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(server, new Registry(makeConfig()), makeClient(mockRequest), makeConfig());
  });

  it("posts the theory to the incident's root-cause-theories path", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "add_root_cause_theory",
      resource_id: "INC-42",
      body: { message: "db", status: "CONFIRMED" },
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string; body: unknown };
    expect(callArgs.method).toBe("POST");
    expect(callArgs.path).toBe("/gateway/ir/tp/api/v1/mc/incidents/INC-42/root-cause-theories");
    expect(callArgs.body).toEqual({ message: "db", status: "CONFIRMED" });
  });

  it("returns the projected theory and whether it was created", async () => {
    mockRequest.mockResolvedValueOnce({
      theory: { id: "theory-1", message: "db", status: "CONFIRMED", confidence: 0, aiGenerated: false, internal: "x" },
      created: false,
    });
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "add_root_cause_theory",
      resource_id: "INC-42",
      body: { message: "db" },
    });
    expect(parseResult(result)).toEqual({
      theory: { id: "theory-1", message: "db", status: "CONFIRMED", confidence: 0, aiGenerated: false },
      created: false,
    });
  });

  it("rejects a body without a message before calling the API", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "add_root_cause_theory",
      resource_id: "INC-42",
      body: { status: "CONFIRMED" },
    });
    expect(result.isError).toBe(true);
    expect((parseResult(result) as { error: string }).error).toContain("message");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("posts confidence, RULED_OUT status, and relatedActivities straight through", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "add_root_cause_theory",
      resource_id: "INC-42",
      body: {
        message: "bad deploy",
        status: "RULED_OUT",
        confidence: 80,
        relatedActivities: [
          { type: "DEPLOY", id: "DEP-7" },
          { type: "PR", id: "checkout-service#42" },
        ],
      },
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string; body: unknown };
    expect(callArgs.body).toEqual({
      message: "bad deploy",
      status: "RULED_OUT",
      confidence: 80,
      relatedActivities: [
        { type: "DEPLOY", id: "DEP-7" },
        { type: "PR", id: "checkout-service#42" },
      ],
    });
  });

  it("projects relatedActivities on the returned theory and drops backend-internal keys", async () => {
    mockRequest.mockResolvedValueOnce({
      theory: {
        id: "theory-1",
        message: "bad deploy",
        status: "INVESTIGATING",
        confidence: 80,
        aiGenerated: true,
        relatedActivities: [{ type: "DEPLOY", displayId: "DEP-7", url: "https://example.com/dep-7", internal: "x" }],
      },
      created: true,
    });
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "add_root_cause_theory",
      resource_id: "INC-42",
      body: { message: "bad deploy" },
    });
    expect(parseResult(result)).toEqual({
      theory: {
        id: "theory-1",
        message: "bad deploy",
        status: "INVESTIGATING",
        confidence: 80,
        aiGenerated: true,
        relatedActivities: [{ type: "DEPLOY", displayId: "DEP-7", url: "https://example.com/dep-7" }],
      },
      created: true,
    });
  });

  it("keeps notLinked and unverified citations and drops backend-internal keys", async () => {
    mockRequest.mockResolvedValueOnce({
      theory: { id: "theory-1", message: "bad deploy", status: "INVESTIGATING", confidence: 80, aiGenerated: true },
      created: false,
      notLinked: [{ reference: { type: "DEPLOY", id: "DEP-404", internal: "x" }, reason: "not found", code: 1 }],
      unverified: [{ reference: { type: "PR", id: "https://github.com/acme/app/pull/9" }, reason: "no activity" }],
    });
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "add_root_cause_theory",
      resource_id: "INC-42",
      body: { message: "bad deploy" },
    });
    const data = parseResult(result) as Record<string, unknown>;
    expect(data.created).toBe(false);
    expect(data.notLinked).toEqual([{ reference: { type: "DEPLOY", id: "DEP-404" }, reason: "not found" }]);
    expect(data.unverified).toEqual([
      { reference: { type: "PR", id: "https://github.com/acme/app/pull/9" }, reason: "no activity" },
    ]);
  });

  it("omits relatedActivities, notLinked, and unverified when the backend returns none", async () => {
    mockRequest.mockResolvedValueOnce({
      theory: { id: "theory-1", message: "db", status: "INVESTIGATING", confidence: 0, aiGenerated: false },
      created: true,
      notLinked: [],
      unverified: [],
    });
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "add_root_cause_theory",
      resource_id: "INC-42",
      body: { message: "db" },
    });
    const data = parseResult(result) as { theory: Record<string, unknown> };
    expect(data.theory).not.toHaveProperty("relatedActivities");
    expect(data).not.toHaveProperty("notLinked");
    expect(data).not.toHaveProperty("unverified");
  });
});

describe("incident — harness_execute (confirm_root_cause_theory)", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer("accept");
    mockRequest = vi.fn().mockResolvedValue({
      prettyId: "INC-42",
      rootCauseTheories: [{ id: "theory-1", message: "db", status: "CONFIRMED", confidence: 50, aiGenerated: false }],
      rootCauseTheoriesSha: "sha-2",
      __internalMeta: { trace: "abc" },
    });
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(server, new Registry(makeConfig()), makeClient(mockRequest), makeConfig());
  });

  it("posts the fingerprint to the theory's confirm path", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "confirm_root_cause_theory",
      resource_id: "INC-42",
      params: { theory_id: "theory-1" },
      body: { expectedOldRcaSha: "sha-1" },
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string; body: unknown };
    expect(callArgs.method).toBe("POST");
    expect(callArgs.path).toBe("/gateway/ir/tp/api/v1/mc/incidents/INC-42/root-cause-theories/theory-1/confirm");
    expect(callArgs.body).toEqual({ expectedOldRcaSha: "sha-1" });
  });

  it("returns the updated incident with the new fingerprint", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "confirm_root_cause_theory",
      resource_id: "INC-42",
      params: { theory_id: "theory-1" },
      body: { expectedOldRcaSha: "sha-1" },
    });
    const data = parseResult(result) as Record<string, unknown>;
    expect(data.rootCauseTheories).toEqual([
      { id: "theory-1", message: "db", status: "CONFIRMED", confidence: 50, aiGenerated: false },
    ]);
    expect(data.rootCauseTheoriesSha).toBe("sha-2");
    expect(data).not.toHaveProperty("__internalMeta");
  });

  it("errors without calling the API when theory_id is missing", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "confirm_root_cause_theory",
      resource_id: "INC-42",
      body: { expectedOldRcaSha: "sha-1" },
    });
    expect(result.isError).toBe(true);
    expect((parseResult(result) as { error: string }).error).toContain("theory_id");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("errors without calling the API when the fingerprint is missing", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "confirm_root_cause_theory",
      resource_id: "INC-42",
      params: { theory_id: "theory-1" },
      body: {},
    });
    expect(result.isError).toBe(true);
    expect((parseResult(result) as { error: string }).error).toContain("expectedOldRcaSha");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("surfaces a stale-fingerprint conflict from the backend as an error", async () => {
    mockRequest.mockRejectedValueOnce(
      new Error("The root cause theory has changed since it was last loaded. Please refresh and try again."),
    );
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "confirm_root_cause_theory",
      resource_id: "INC-42",
      params: { theory_id: "theory-1" },
      body: { expectedOldRcaSha: "stale" },
    });
    expect(result.isError).toBe(true);
    expect((parseResult(result) as { error: string }).error).toContain("has changed since it was last loaded");
  });
});

describe("incident — harness_execute (root-cause theory status actions)", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer("accept");
    mockRequest = vi.fn().mockResolvedValue({ prettyId: "INC-42", rootCauseTheoriesSha: "sha-2" });
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(server, new Registry(makeConfig()), makeClient(mockRequest), makeConfig());
  });

  it.each([
    ["confirm_root_cause_theory", "confirm"],
    ["rule_out_root_cause_theory", "rule-out"],
    ["undo_root_cause_theory_status", "undo"],
  ])("%s posts the fingerprint to the theory's %s path", async (action, suffix) => {
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action,
      resource_id: "INC-42",
      params: { theory_id: "theory-1" },
      body: { expectedOldRcaSha: "sha-1" },
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string; body: unknown };
    expect(callArgs.method).toBe("POST");
    expect(callArgs.path).toBe(`/gateway/ir/tp/api/v1/mc/incidents/INC-42/root-cause-theories/theory-1/${suffix}`);
    expect(callArgs.body).toEqual({ expectedOldRcaSha: "sha-1" });
    expect((parseResult(result) as Record<string, unknown>).rootCauseTheoriesSha).toBe("sha-2");
  });

  it("update_root_cause_theory patches citation changes and projects the changed theory", async () => {
    mockRequest.mockResolvedValueOnce({
      theory: {
        id: "theory-1",
        message: "db",
        status: "INVESTIGATING",
        confidence: 80,
        aiGenerated: true,
        relatedActivities: [{ type: "DEPLOY", id: "DEP-9", displayId: "DEP-9", url: "", internal: "x" }],
      },
      notLinked: [],
      unverified: [],
      notRemoved: [{ reference: { type: "PR", id: "checkout-service#7" }, reason: "The theory doesn't cite this item." }],
    });
    const body = {
      addRelatedActivities: [{ type: "DEPLOY", id: "DEP-9" }],
      removeRelatedActivities: [{ type: "DEPLOY", id: "DEP-7" }, { type: "PR", id: "checkout-service#7" }],
      reason: "DEP-9 is the deploy that broke it",
    };
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "update_root_cause_theory",
      resource_id: "INC-42",
      params: { theory_id: "theory-1" },
      body,
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string; body: unknown };
    expect(callArgs.method).toBe("PATCH");
    expect(callArgs.path).toBe("/gateway/ir/tp/api/v1/mc/incidents/INC-42/root-cause-theories/theory-1");
    expect(callArgs.body).toEqual(body);
    expect(parseResult(result)).toEqual({
      theory: {
        id: "theory-1",
        message: "db",
        status: "INVESTIGATING",
        confidence: 80,
        aiGenerated: true,
        relatedActivities: [{ type: "DEPLOY", id: "DEP-9", displayId: "DEP-9", url: "" }],
      },
      notRemoved: [{ reference: { type: "PR", id: "checkout-service#7" }, reason: "The theory doesn't cite this item." }],
    });
  });

  it("update_root_cause_theory documents citation deltas and no status", () => {
    const spec = new Registry(makeConfig()).getResource("incident").executeActions?.update_root_cause_theory;
    const names = spec?.bodySchema?.fields.map((f) => f.name);
    expect(names).toEqual(
      expect.arrayContaining(["addRelatedActivities", "removeRelatedActivities", "clearRelatedActivities"]),
    );
    expect(names).not.toContain("status");
    expect(names).not.toContain("relatedActivities");
  });

  it("remove_root_cause_theory posts the reason to the theory's remove path", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "remove_root_cause_theory",
      resource_id: "INC-42",
      params: { theory_id: "theory-1" },
      body: { reason: "superseded" },
      confirm: true,
    });
    expect(result.isError).toBeUndefined();
    const callArgs = writeCalls(mockRequest)[0]!;
    expect(callArgs.method).toBe("POST");
    expect(callArgs.path).toBe("/gateway/ir/tp/api/v1/mc/incidents/INC-42/root-cause-theories/theory-1/remove");
    expect(callArgs.body).toEqual({ reason: "superseded" });
  });

  it("remove_root_cause_theory asks for confirmation before calling the API", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "remove_root_cause_theory",
      resource_id: "INC-42",
      params: { theory_id: "theory-1" },
      body: { reason: "superseded" },
    }, toolHandlerContext() as Record<string, unknown>);
    expect(result).toMatchObject({ resultType: "input_required" });
    expect(writeCalls(mockRequest)).toEqual([]);
  });

  it("remove_root_cause_theory requires a reason before calling the API", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "remove_root_cause_theory",
      resource_id: "INC-42",
      params: { theory_id: "theory-1" },
      body: {},
    });
    expect(result.isError).toBe(true);
    expect(writeCalls(mockRequest)).toEqual([]);
  });

  it.each([
    ["update_root_cause_theory", "low_write"],
    ["remove_root_cause_theory", "destructive"],
  ])("%s requires theory_id and is a non-retried %s", (action, risk) => {
    const spec = new Registry(makeConfig()).getResource("incident").executeActions?.[action];
    expect(spec?.operationPolicy).toEqual({ risk, retryPolicy: "do_not_retry" });
    expect(spec?.paramsSchema?.fields.find((f) => f.name === "theory_id")?.required).toBe(true);
  });

  it.each(["confirm_root_cause_theory", "rule_out_root_cause_theory", "undo_root_cause_theory_status"])(
    "%s requires theory_id and expectedOldRcaSha and is a non-retried low_write",
    (action) => {
      const spec = new Registry(makeConfig()).getResource("incident").executeActions?.[action];
      expect(spec?.operationPolicy).toEqual({ risk: "low_write", retryPolicy: "do_not_retry" });
      expect(spec?.paramsSchema?.fields.find((f) => f.name === "theory_id")?.required).toBe(true);
      expect(spec?.bodySchema?.fields.find((f) => f.name === "expectedOldRcaSha")?.required).toBe(true);
    },
  );
});

describe("incident — harness_execute (key event and action item actions)", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer("accept");
    mockRequest = vi.fn().mockResolvedValue({});
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(server, new Registry(makeConfig()), makeClient(mockRequest), makeConfig());
  });

  it("add_key_event posts the key event and returns it with its id", async () => {
    mockRequest.mockResolvedValueOnce({
      id: "ke-1", timestamp: 5, details: "rolled back", aiGenerated: true, internal: "x",
    });
    const body = { details: "rolled back", timestamp: 1762954200000 };
    const result = await server.call("harness_execute", {
      resource_type: "incident", action: "add_key_event", resource_id: "INC-42", body,
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string; body: unknown };
    expect(callArgs.method).toBe("POST");
    expect(callArgs.path).toBe("/gateway/ir/tp/api/v1/mc/incidents/INC-42/key-events");
    expect(callArgs.body).toEqual(body);
    expect(parseResult(result)).toEqual({
      id: "ke-1", timestamp: 5, details: "rolled back", aiGenerated: true,
    });
  });

  it("add_key_event requires details before calling the API", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "incident", action: "add_key_event", resource_id: "INC-42", body: { timestamp: 1762954200000 },
    });
    expect(result.isError).toBe(true);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it.each([
    ["add_key_event", {}, "details"],
    ["remove_key_event", { key_event_id: "ke-1" }, "reason"],
    ["add_action_item", {}, "value"],
    ["remove_action_item", { action_item_id: "ai-1" }, "reason"],
  ])("%s with no body reports the missing field before calling the API", async (action, params, field) => {
    const result = await server.call("harness_execute", {
      resource_type: "incident", action, resource_id: "INC-42", params, confirm: true,
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain(`Missing required fields for incident: ${field}`);
    expect(writeCalls(mockRequest)).toEqual([]);
  });

  it("update_key_event patches the key event's path", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "update_key_event",
      resource_id: "INC-42",
      params: { key_event_id: "ke-1" },
      body: { details: "rolled back" },
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string; body: unknown };
    expect(callArgs.method).toBe("PATCH");
    expect(callArgs.path).toBe("/gateway/ir/tp/api/v1/mc/incidents/INC-42/key-events/ke-1");
    expect(callArgs.body).toEqual({ details: "rolled back" });
  });

  it("remove_key_event posts the reason and asks for confirmation first", async () => {
    const args = {
      resource_type: "incident",
      action: "remove_key_event",
      resource_id: "INC-42",
      params: { key_event_id: "ke-1" },
      body: { reason: "duplicate" },
    };
    const unconfirmed = await server.call("harness_execute", args, toolHandlerContext() as Record<string, unknown>);
    expect(unconfirmed).toMatchObject({ resultType: "input_required" });
    expect(writeCalls(mockRequest)).toEqual([]);

    const result = await server.call("harness_execute", { ...args, confirm: true });
    expect(result.isError).toBeUndefined();
    const callArgs = writeCalls(mockRequest)[0]!;
    expect(callArgs.method).toBe("POST");
    expect(callArgs.path).toBe("/gateway/ir/tp/api/v1/mc/incidents/INC-42/key-events/ke-1/remove");
    expect(callArgs.body).toEqual({ reason: "duplicate" });
  });

  it.each([
    ["remove_key_event", "key_event_id", "ke-1", "key event \"rolled back the deploy\""],
    ["remove_action_item", "action_item_id", "ai-1", "action item \"Add an alert\""],
    ["remove_root_cause_theory", "theory_id", "theory-1", "root-cause theory \"bad deploy\""],
  ])("%s names the entry and the reason in its approval prompt", async (action, param, id, named) => {
    mockRequest.mockResolvedValueOnce({
      prettyId: "INC-42",
      keyEvents: [{ id: "ke-0", details: "paged" }, { id: "ke-1", details: "rolled back the deploy" }],
      actionItems: [{ id: "ai-1", value: "Add an alert" }],
      rootCauseTheories: [{ id: "theory-1", message: "bad deploy" }],
    });
    const prompt = await server.call(
      "harness_execute",
      { resource_type: "incident", action, resource_id: "INC-42", params: { [param]: id }, body: { reason: "duplicate" } },
      toolHandlerContext() as Record<string, unknown>,
    );
    expect(prompt).toMatchObject({ resultType: "input_required" });
    expect(JSON.stringify(prompt)).toContain(`Removes ${named} from incident INC-42. Reason: duplicate`.replace(/"/g, '\\"'));
    const lookup = mockRequest.mock.calls[0]![0] as { method: string; path: string };
    expect(lookup.method).toBe("GET");
    expect(lookup.path).toBe("/gateway/ir/tp/api/v1/mc/incidents/INC-42");
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["update_key_event", "key_event_id", { details: "x" }],
    ["remove_key_event", "key_event_id", { reason: "x" }],
    ["update_action_item", "action_item_id", { complete: true }],
    ["remove_action_item", "action_item_id", { reason: "x" }],
    ["update_root_cause_theory", "theory_id", { confidence: 1 }],
    ["remove_root_cause_theory", "theory_id", { reason: "x" }],
    ["confirm_root_cause_theory", "theory_id", { expectedOldRcaSha: "sha-1" }],
  ])("%s rejects a blank or non-string %s before calling the API", async (action, param, body) => {
    for (const bad of ["", "   ", 7, { id: "x" }]) {
      const result = await server.call("harness_execute", {
        resource_type: "incident", action, resource_id: "INC-42", params: { [param]: bad }, body, confirm: true,
      });
      expect(result.isError).toBe(true);
      expect((parseResult(result) as { error: string }).error).toContain(param);
    }
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("trims a path id before it reaches the path", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "incident", action: "remove_key_event", resource_id: "INC-42",
      params: { key_event_id: " ke-1  " }, body: { reason: "duplicate" }, confirm: true,
    });
    expect(result.isError).toBeUndefined();
    expect(writeCalls(mockRequest)[0]!.path).toBe("/gateway/ir/tp/api/v1/mc/incidents/INC-42/key-events/ke-1/remove");
  });

  it("add_action_item posts the action item and returns it with its id", async () => {
    mockRequest.mockResolvedValueOnce({
      id: "ai-1", value: "Add an alert", complete: false, aiGenerated: true, internal: "x",
    });
    const result = await server.call("harness_execute", {
      resource_type: "incident", action: "add_action_item", resource_id: "INC-42", body: { value: "Add an alert" },
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string; body: unknown };
    expect(callArgs.path).toBe("/gateway/ir/tp/api/v1/mc/incidents/INC-42/action-items");
    expect(parseResult(result)).toEqual({
      id: "ai-1", value: "Add an alert", complete: false, aiGenerated: true,
    });
  });

  it("update_action_item patches completion on the action item's path", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "update_action_item",
      resource_id: "INC-42",
      params: { action_item_id: "ai-1" },
      body: { complete: true },
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string; body: unknown };
    expect(callArgs.method).toBe("PATCH");
    expect(callArgs.path).toBe("/gateway/ir/tp/api/v1/mc/incidents/INC-42/action-items/ai-1");
    expect(callArgs.body).toEqual({ complete: true });
  });

  it("update_action_item sends complete: false and an empty details string, which reopen and clear", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "update_action_item",
      resource_id: "INC-42",
      params: { action_item_id: "ai-1" },
      body: { complete: false, details: "" },
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { body: unknown };
    expect(callArgs.body).toEqual({ complete: false, details: "" });
  });

  it("update_action_item sends an assignee and a null due date, which clears it", async () => {
    const result = await server.call("harness_execute", {
      resource_type: "incident",
      action: "update_action_item",
      resource_id: "INC-42",
      params: { action_item_id: "ai-1" },
      body: { assigneeHarnessUserId: "hu-beth", dueDate: null, details: null },
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { body: unknown };
    expect(callArgs.body).toEqual({ assigneeHarnessUserId: "hu-beth", dueDate: null });
  });

  it("remove_action_item posts the reason and asks for confirmation first", async () => {
    const args = {
      resource_type: "incident",
      action: "remove_action_item",
      resource_id: "INC-42",
      params: { action_item_id: "ai-1" },
      body: { reason: "duplicate" },
    };
    const unconfirmed = await server.call("harness_execute", args, toolHandlerContext() as Record<string, unknown>);
    expect(unconfirmed).toMatchObject({ resultType: "input_required" });
    expect(writeCalls(mockRequest)).toEqual([]);

    const result = await server.call("harness_execute", { ...args, confirm: true });
    expect(result.isError).toBeUndefined();
    const callArgs = writeCalls(mockRequest)[0]!;
    expect(callArgs.method).toBe("POST");
    expect(callArgs.path).toBe("/gateway/ir/tp/api/v1/mc/incidents/INC-42/action-items/ai-1/remove");
    expect(callArgs.body).toEqual({ reason: "duplicate" });
  });

  it.each([
    ["update_key_event", "key_event_id", "low_write"],
    ["remove_key_event", "key_event_id", "destructive"],
    ["update_action_item", "action_item_id", "low_write"],
    ["remove_action_item", "action_item_id", "destructive"],
  ])("%s requires %s and is a non-retried %s", (action, param, risk) => {
    const spec = new Registry(makeConfig()).getResource("incident").executeActions?.[action];
    expect(spec?.operationPolicy).toEqual({ risk, retryPolicy: "do_not_retry" });
    expect(spec?.paramsSchema?.fields.find((f) => f.name === param)?.required).toBe(true);
  });
});

describe("incident — key event and action item projections", () => {
  it("keeps key event and action item ids and authorship in the detail view", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      prettyId: "INC-42",
      keyEvents: [{ id: "ke-1", timestamp: 1, details: "paged", aiGenerated: false, status: "ACTIVE" }],
      actionItems: [
        {
          id: "ai-1", value: "Add an alert", details: null, complete: true,
          assignee: { userId: "hu-beth", displayName: "Beth", email: "beth@example.com" }, dueDate: 1763000000000,
          aiGenerated: true,
        },
      ],
    });
    const server = makeMcpServer();
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    registerGetTool(server, new Registry(makeConfig()), makeClient(mockRequest));
    const data = parseResult(
      await server.call("harness_get", { resource_type: "incident", resource_id: "INC-42" }),
    ) as Record<string, unknown>;
    expect(data.keyEvents).toEqual([{ id: "ke-1", timestamp: 1, details: "paged", aiGenerated: false }]);
    expect(data.actionItems).toEqual([
      {
        id: "ai-1", value: "Add an alert", complete: true,
        assignee: { userId: "hu-beth", displayName: "Beth", email: "beth@example.com" }, dueDate: 1763000000000,
        aiGenerated: true,
      },
    ]);
  });

  it("previews the latest key event and counts action items in the list view", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      entities: [
        {
          prettyId: "INC-1",
          keyEvents: [
            { id: "ke-2", timestamp: 20, details: "rolling back", status: "ACTIVE" },
            { id: "ke-1", timestamp: 10, details: "paged" },
          ],
          actionItems: [{ id: "ai-1", value: "x" }],
        },
      ],
      totalCount: 1,
    });
    const server = makeMcpServer();
    const { registerListTool } = await import("../../src/tools/harness-list.js");
    registerListTool(server, new Registry(makeConfig()), makeClient(mockRequest));
    const data = parseResult(await server.call("harness_list", { resource_type: "incident" })) as {
      items: Record<string, unknown>[];
    };
    const item = data.items[0]!;
    expect(item.keyEvents).toBe(2);
    expect(item.latestKeyEvent).toEqual({ id: "ke-2", timestamp: 20, details: "rolling back" });
    expect(item.actionItems).toBe(1);
  });

  it("truncates the latest key event's details in the list view", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      entities: [{ prettyId: "INC-1", keyEvents: [{ id: "ke-1", timestamp: 10, details: "x".repeat(500) }] }],
      totalCount: 1,
    });
    const server = makeMcpServer();
    const { registerListTool } = await import("../../src/tools/harness-list.js");
    registerListTool(server, new Registry(makeConfig()), makeClient(mockRequest));
    const data = parseResult(await server.call("harness_list", { resource_type: "incident" })) as {
      items: Array<{ latestKeyEvent: { details: string } }>;
    };
    expect(data.items[0]!.latestKeyEvent.details).toBe(
      `${"x".repeat(200)}… [truncated — use harness_get for the full key event]`,
    );
  });
});

describe("incident_type — harness_list", () => {
  let server: ReturnType<typeof makeMcpServer>;
  let mockRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    server = makeMcpServer();
    mockRequest = vi.fn().mockResolvedValue({
      entities: [{ shortId: "default-incident", title: "Incident", description: "The default template" }],
      totalCount: 1,
    });
    const { registerListTool } = await import("../../src/tools/harness-list.js");
    registerListTool(server, new Registry(makeConfig()), makeClient(mockRequest));
  });

  it("hits the incident-types path with scope params and maps paging to page/pageSize", async () => {
    await server.call("harness_list", { resource_type: "incident_type", page: 2, size: 5 });
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string; params: Record<string, unknown> };
    expect(callArgs.method).toBe("GET");
    expect(callArgs.path).toBe("/gateway/ir/tp/api/v1/mc/incident-types");
    expect(callArgs.params).toMatchObject({
      accountId: "test-account",
      orgId: "default",
      projectId: "test-project",
      page: 2,
      pageSize: 5,
    });
  });

  it("keeps each type's shortId, the create's templateShortId", async () => {
    const data = parseResult(await server.call("harness_list", { resource_type: "incident_type" })) as {
      items: Array<Record<string, unknown>>;
      total: number;
    };
    expect(data.total).toBe(1);
    expect(data.items[0]).toMatchObject({ shortId: "default-incident", title: "Incident" });
  });
});

describe("incident_type — harness_get", () => {
  it("substitutes the shortId into the path and returns the field schema", async () => {
    const server = makeMcpServer();
    const typeSchema = {
      shortId: "default-incident",
      title: "Incident",
      fields: [
        {
          id: "severity",
          name: "Severity",
          type: "SELECT",
          required: true,
          readOnly: false,
          options: [{ id: "0", label: "SEV0: Critical", disabled: false }],
        },
      ],
    };
    const mockRequest = vi.fn().mockResolvedValue(typeSchema);
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    registerGetTool(server, new Registry(makeConfig()), makeClient(mockRequest));

    const result = await server.call("harness_get", { resource_type: "incident_type", resource_id: "default-incident" });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { method: string; path: string };
    expect(callArgs.method).toBe("GET");
    expect(callArgs.path).toBe("/gateway/ir/tp/api/v1/mc/incident-types/default-incident");
    expect(parseResult(result)).toMatchObject(typeSchema);
  });
});

describe("incident_type resource definition", () => {
  it("is read-only and points incident creates at it", () => {
    const registry = new Registry(makeConfig());
    const def = registry.getResource("incident_type");
    expect(Object.keys(def.operations).sort()).toEqual(["get", "list"]);
    for (const op of Object.values(def.operations)) {
      expect(op?.operationPolicy?.risk).toBe("read");
    }
    const incident = registry.getResource("incident");
    expect(incident.relatedResources?.map((r) => r.resourceType)).toContain("incident_type");
  });
});

describe("incident_transcript", () => {
  const summary = {
    meetingId: "m-1", incidentId: "INC-7", meetingUrl: "https://zoom.example/j/1", provider: "ZOOM",
    state: "DONE", createdAt: 1000, updatedAt: 2000, itemCount: 120, internal: "x",
  };
  let server: ReturnType<typeof makeMcpServer>;
  let registry: Registry;

  beforeEach(() => {
    server = makeMcpServer();
    registry = new Registry(makeConfig());
  });

  it("lists a page of metadata only for an incident and forwards page/size", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ entities: [summary], totalCount: 7 });
    const { registerListTool } = await import("../../src/tools/harness-list.js");
    registerListTool(server, registry, makeClient(mockRequest));

    const result = await server.call("harness_list", {
      resource_type: "incident_transcript",
      filters: { incident_id: "INC-7" },
      page: 1,
      size: 5,
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { path: string; params: Record<string, unknown> };
    expect(callArgs.path).toBe("/gateway/ir/tp/api/v1/mc/incidents/INC-7/transcripts");
    expect(callArgs.params.page).toBe(1);
    expect(callArgs.params.pageSize).toBe(5);
    const data = parseResult(result) as { items: Array<Record<string, unknown>>; total: number };
    expect(data.total).toBe(7);
    expect(data.items[0]).toMatchObject({ meetingId: "m-1", incidentId: "INC-7", provider: "ZOOM", itemCount: 120 });
    expect(data.items[0]).not.toHaveProperty("internal");
  });

  it("gets a page of sentences using resource_id as the meeting id and forwards cursor/size", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      transcript: summary,
      sentences: [{ speaker: "Alex", sentence: "Rollback done.", startTime: 842.4, endTime: 846.1, extra: 1 }],
      nextPageCursor: "846.1",
      hasMoreResults: true,
    });
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    registerGetTool(server, registry, makeClient(mockRequest));

    const result = await server.call("harness_get", {
      resource_type: "incident_transcript",
      resource_id: "m-1",
      params: { incident_id: "INC-7", cursor: "100.5", size: 50 },
    });
    expect(result.isError).toBeUndefined();
    const callArgs = mockRequest.mock.calls[0]![0] as { path: string; params: Record<string, unknown> };
    expect(callArgs.path).toBe("/gateway/ir/tp/api/v1/mc/incidents/INC-7/transcripts/m-1");
    expect(callArgs.params.cursor).toBe("100.5");
    expect(callArgs.params.pageSize).toBe(50);
    const data = parseResult(result) as {
      transcript: Record<string, unknown>;
      sentences: Array<Record<string, unknown>>;
      pagination: Record<string, unknown>;
    };
    expect(data.transcript.meetingId).toBe("m-1");
    expect(data.sentences[0]).toEqual({ speaker: "Alex", sentence: "Rollback done.", startTime: 842.4, endTime: 846.1 });
    expect(data.pagination).toMatchObject({ cursor: "100.5", next_cursor: "846.1", has_more: true });
  });

  it("omits next_cursor on the last page so a paging loop terminates", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      transcript: summary, sentences: [], nextPageCursor: "9.0", hasMoreResults: false,
    });
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    registerGetTool(server, registry, makeClient(mockRequest));

    const result = await server.call("harness_get", {
      resource_type: "incident_transcript", resource_id: "m-1", params: { incident_id: "INC-7" },
    });
    const data = parseResult(result) as { pagination: Record<string, unknown> };
    expect(data.pagination.has_more).toBe(false);
    expect(data.pagination.next_cursor).toBeUndefined();
  });

  it("includes projected transcript descriptors in the incident detail view", async () => {
    const raw = { prettyId: "INC-7", title: "Outage", transcripts: [summary], transcriptCount: 101 };
    const mockRequest = vi.fn().mockResolvedValue(raw);
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    registerGetTool(server, registry, makeClient(mockRequest));
    const result = await server.call("harness_get", { resource_type: "incident", resource_id: "INC-7" });
    const data = parseResult(result) as { transcripts: Array<Record<string, unknown>>; transcriptCount: number };
    expect(data.transcripts[0]).toMatchObject({ meetingId: "m-1", itemCount: 120 });
    expect(data.transcriptCount).toBe(101);
    expect(data.transcripts[0]).not.toHaveProperty("internal");
  });

  it("keeps an empty transcripts list distinct from a missing one in the incident detail view", async () => {
    const mockRequest = vi.fn()
      .mockResolvedValueOnce({ prettyId: "INC-7", title: "No calls", transcripts: [] })
      .mockResolvedValueOnce({ prettyId: "INC-7", title: "Lookup failed", transcripts: null });
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    registerGetTool(server, registry, makeClient(mockRequest));

    const none = parseResult(await server.call("harness_get", { resource_type: "incident", resource_id: "INC-7" }));
    expect(none).toHaveProperty("transcripts", []);
    const unknown = parseResult(await server.call("harness_get", { resource_type: "incident", resource_id: "INC-7" }));
    expect(unknown).not.toHaveProperty("transcripts");
  });

  it("fails loudly when the list response has no entities array", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const { registerListTool } = await import("../../src/tools/harness-list.js");
    registerListTool(server, registry, makeClient(mockRequest));

    const result = await server.call("harness_list", {
      resource_type: "incident_transcript",
      filters: { incident_id: "INC-7" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(parseResult(result))).toContain("unexpected payload");
  });

  it("fails loudly when the list response has a non-numeric totalCount", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ entities: [summary], totalCount: "1" });
    const { registerListTool } = await import("../../src/tools/harness-list.js");
    registerListTool(server, registry, makeClient(mockRequest));

    const result = await server.call("harness_list", {
      resource_type: "incident_transcript",
      filters: { incident_id: "INC-7" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(parseResult(result))).toContain("unexpected payload");
  });

  it("lists an incident with no meetings as an empty page", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ entities: [], totalCount: 0 });
    const { registerListTool } = await import("../../src/tools/harness-list.js");
    registerListTool(server, registry, makeClient(mockRequest));

    const result = await server.call("harness_list", {
      resource_type: "incident_transcript",
      filters: { incident_id: "INC-7" },
    });
    expect(result.isError).toBeUndefined();
    expect(parseResult(result)).toEqual({ items: [], total: 0 });
  });

  it("fails loudly when the get response has no sentences array", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ transcript: summary });
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    registerGetTool(server, registry, makeClient(mockRequest));

    const result = await server.call("harness_get", {
      resource_type: "incident_transcript", resource_id: "m-1", params: { incident_id: "INC-7" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(parseResult(result))).toContain("unexpected payload");
  });

  it("rejects get without incident_id before calling the backend", async () => {
    const mockRequest = vi.fn();
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    registerGetTool(server, registry, makeClient(mockRequest));

    const result = await server.call("harness_get", { resource_type: "incident_transcript", resource_id: "m-1" });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(parseResult(result))).toContain("incident_id");
    expect(mockRequest).not.toHaveBeenCalled();
  });
});

describe("incident — key events and action items", () => {
  let mockRequest: ReturnType<typeof vi.fn>;
  let getServer: ReturnType<typeof makeMcpServer>;
  let execServer: ReturnType<typeof makeMcpServer>;

  beforeEach(async () => {
    mockRequest = vi.fn().mockResolvedValue({});
    getServer = makeMcpServer();
    execServer = makeMcpServer("accept");
    const { registerGetTool } = await import("../../src/tools/harness-get.js");
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerGetTool(getServer, new Registry(makeConfig()), makeClient(mockRequest));
    registerExecuteTool(execServer, new Registry(makeConfig()), makeClient(mockRequest), makeConfig());
  });

  it("incident get keeps key event and action item ids and authorship", async () => {
    mockRequest.mockResolvedValueOnce({
      prettyId: "INC-42",
      keyEvents: [{ id: "ke-1", timestamp: 5, details: "deploy rolled back", aiGenerated: true, internal: "x" }],
      actionItems: [{
        id: "ai-1",
        value: "Add a pool size alert",
        details: "page at 90%",
        complete: false,
        assignee: { userId: "u1", displayName: "Pat", email: "pat@example.com", extra: 1 },
        dueDate: 1798761600000,
        aiGenerated: false,
        internal: "x",
      }],
    });
    const data = parseResult(
      await getServer.call("harness_get", { resource_type: "incident", resource_id: "INC-42" }),
    ) as Record<string, unknown>;
    expect(data.keyEvents).toEqual([{ id: "ke-1", timestamp: 5, details: "deploy rolled back", aiGenerated: true }]);
    expect(data.actionItems).toEqual([{
      id: "ai-1",
      value: "Add a pool size alert",
      details: "page at 90%",
      complete: false,
      assignee: { userId: "u1", displayName: "Pat", email: "pat@example.com" },
      dueDate: 1798761600000,
      aiGenerated: false,
    }]);
  });

  it("incident list reports action items as a count", async () => {
    const listServer = makeMcpServer();
    const { registerListTool } = await import("../../src/tools/harness-list.js");
    registerListTool(listServer, new Registry(makeConfig()), makeClient(mockRequest));
    mockRequest.mockResolvedValueOnce({ entities: [{ prettyId: "INC-1", actionItems: [{ id: "a" }, { id: "b" }] }], totalCount: 1 });
    const data = parseResult(await listServer.call("harness_list", { resource_type: "incident" })) as {
      items: Array<Record<string, unknown>>;
    };
    expect(data.items[0]!.actionItems).toBe(2);
  });

  it.each([
    ["add_key_event", {}, "POST", "/key-events", { details: "rolled back", timestamp: 5 }],
    ["update_key_event", { key_event_id: "ke-1" }, "PATCH", "/key-events/ke-1", { details: "rolled back at 14:05" }],
    ["remove_key_event", { key_event_id: "ke-1" }, "POST", "/key-events/ke-1/remove", { reason: "duplicate" }],
    ["add_action_item", {}, "POST", "/action-items", { value: "Add an alert", dueDate: 1798761600000 }],
    ["update_action_item", { action_item_id: "ai-1" }, "PATCH", "/action-items/ai-1", { complete: true }],
    ["remove_action_item", { action_item_id: "ai-1" }, "POST", "/action-items/ai-1/remove", { reason: "wrong" }],
  ])("%s sends %s to the incident's %s path", async (action, params, method, suffix, body) => {
    const result = await execServer.call("harness_execute", {
      resource_type: "incident",
      action,
      resource_id: "INC-42",
      params,
      body,
      confirm: true,
    });
    expect(result.isError).toBeUndefined();
    const callArgs = writeCalls(mockRequest)[0]!;
    expect(callArgs.method).toBe(method);
    expect(callArgs.path).toBe(`/gateway/ir/tp/api/v1/mc/incidents/INC-42${suffix}`);
    expect(callArgs.body).toEqual(body);
  });

  it("update_action_item sends an explicit null to unassign and clear the due date", async () => {
    await execServer.call("harness_execute", {
      resource_type: "incident",
      action: "update_action_item",
      resource_id: "INC-42",
      params: { action_item_id: "ai-1" },
      body: { assigneeHarnessUserId: null, dueDate: null, details: null },
    });
    const callArgs = mockRequest.mock.calls[0]![0] as { body: unknown };
    // Only the clearable fields keep their null; others are still stripped.
    expect(callArgs.body).toEqual({ assigneeHarnessUserId: null, dueDate: null });
  });

  it("returns the projected key event and action item from add", async () => {
    mockRequest.mockResolvedValueOnce({ id: "ke-9", timestamp: 7, details: "x", aiGenerated: true, internal: 1 });
    const data = parseResult(await execServer.call("harness_execute", {
      resource_type: "incident",
      action: "add_key_event",
      resource_id: "INC-42",
      body: { details: "x" },
    }));
    expect(data).toEqual({ id: "ke-9", timestamp: 7, details: "x", aiGenerated: true });
  });

  it.each([
    ["remove_key_event", { key_event_id: "ke-1" }],
    ["remove_action_item", { action_item_id: "ai-1" }],
  ])("%s asks for confirmation before calling the API", async (action, params) => {
    const result = await execServer.call("harness_execute", {
      resource_type: "incident",
      action,
      resource_id: "INC-42",
      params,
      body: { reason: "wrong" },
    }, toolHandlerContext() as Record<string, unknown>);
    expect(result).toMatchObject({ resultType: "input_required" });
    expect(writeCalls(mockRequest)).toEqual([]);
  });

  it.each([
    ["add_key_event", {}, "details"],
    ["update_key_event", {}, "key_event_id"],
    ["add_action_item", {}, "value"],
    ["update_action_item", {}, "action_item_id"],
  ])("%s rejects missing %s before calling the API", async (action, params, missing) => {
    const result = await execServer.call("harness_execute", {
      resource_type: "incident",
      action,
      resource_id: "INC-42",
      params,
      body: {},
    });
    expect(result.isError).toBe(true);
    expect((parseResult(result) as { error: string }).error).toContain(missing);
    expect(mockRequest).not.toHaveBeenCalled();
  });
});
