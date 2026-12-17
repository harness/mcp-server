/**
 * Tests for the `adhoc_investigation` resource type (adhoc_investigations toolset).
 *
 * Verifies paths, scope params, filter mapping, body validation, response projection and
 * risk gating for every operation and execute action, with a mocked client.request.
 */
import { ACCEPTED_CONFIRMATION, toolHandlerContext } from "../helpers/request-context.js";
import { describe, it, expect, vi } from "vitest";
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
    HARNESS_TOOLSETS: "adhoc_investigations",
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

const BASE = "/gateway/ir/tp/api/v1/mc/adhoc-investigations";

const detail = {
  publicId: "INV_proj-12",
  projectId: "test-project",
  url: "https://app.harness.io/inv/INV_proj-12",
  title: "Checkout latency",
  question: "Why did checkout latency spike?",
  status: "open",
  findings: "p99 doubled at 14:02",
  slackThread: { teamId: "T1", channelId: "C1", threadTs: "1.2", permalink: "https://slack/x", internal: 1 },
  cosmosSessionId: "sess-1",
  hypotheses: [{ id: "th-1", message: "pool", status: "INVESTIGATING", confidence: 70, aiGenerated: true, extra: 1 }],
  hypothesesSha: "sha-1",
  nextActions: [{ id: "na-1", value: "Roll back", complete: false, aiGenerated: true, extra: 1 }],
  hypothesisCount: 1,
  nextActionCount: 1,
  createdAt: 1781776808000,
  __internalMeta: { trace: "abc" },
};

async function setup() {
  const mockRequest = vi.fn().mockResolvedValue(detail);
  const server = makeMcpServer("accept");
  const registry = new Registry(makeConfig());
  const client = makeClient(mockRequest);
  const tools = await Promise.all([
    import("../../src/tools/harness-list.js"),
    import("../../src/tools/harness-get.js"),
    import("../../src/tools/harness-create.js"),
    import("../../src/tools/harness-update.js"),
    import("../../src/tools/harness-execute.js"),
  ]);
  tools[0].registerListTool(server, registry, client);
  tools[1].registerGetTool(server, registry, client);
  tools[2].registerCreateTool(server, registry, client, makeConfig());
  tools[3].registerUpdateTool(server, registry, client, makeConfig());
  tools[4].registerExecuteTool(server, registry, client, makeConfig());
  return { server, mockRequest };
}

type Call = { method: string; path: string; params: Record<string, unknown>; body: unknown };
const firstCall = (m: ReturnType<typeof vi.fn>) => m.mock.calls[0]![0] as Call;

describe("adhoc_investigation resource definition", () => {
  it("is in its own toolset and the sre group", async () => {
    const { TOOLSET_GROUP_ALIASES } = await import("../../src/registry/index.js");
    expect(TOOLSET_GROUP_ALIASES.sre).toContain("adhoc_investigations");
    expect(new Registry(makeConfig()).getResource("adhoc_investigation").toolset).toBe("adhoc_investigations");
  });

  it.each([
    ["add_hypothesis", "low_write"],
    ["update_hypothesis", "low_write"],
    ["remove_hypothesis", "destructive"],
    ["confirm_hypothesis", "low_write"],
    ["rule_out_hypothesis", "low_write"],
    ["undo_hypothesis_status", "low_write"],
    ["add_next_action", "low_write"],
    ["update_next_action", "low_write"],
    ["remove_next_action", "destructive"],
    ["post_slack_reply", "medium_write"],
    ["get_session_subscription", "read"],
  ])("%s is %s", (action, risk) => {
    const spec = new Registry(makeConfig()).getResource("adhoc_investigation").executeActions?.[action];
    expect(spec?.operationPolicy.risk).toBe(risk);
  });

  it("keeps its diagnostic hint to recovery facts, since it is appended to 404 errors", () => {
    const hint = new Registry(makeConfig()).getResource("adhoc_investigation").diagnosticHint ?? "";
    expect(hint).toContain("filters.cosmos_session_id");
    expect(hint).toContain("hypothesesSha");
    expect(hint.length).toBeLessThanOrEqual(500);
  });

  it("is opt-in: absent from the default toolsets, loaded with +adhoc_investigations", () => {
    const types = (toolsets: string) =>
      new Registry(makeConfig({ HARNESS_TOOLSETS: toolsets })).getAllResourceTypes();
    expect(types("")).not.toContain("adhoc_investigation");
    expect(types("+adhoc_investigations")).toContain("adhoc_investigation");
  });

  it("gates create at medium_write, since it can start the project's Cosmos agent", () => {
    const def = new Registry(makeConfig()).getResource("adhoc_investigation");
    expect(def.operations.create?.operationPolicy.risk).toBe("medium_write");
  });

  it("links incidents declared from an investigation through sourceActivityId", () => {
    const def = new Registry(makeConfig()).getResource("adhoc_investigation");
    const incident = def.relatedResources?.find((r) => r.resourceType === "incident");
    expect(incident?.description).toContain("sourceActivityId");
  });

  it("does not outrank incident in a search for incident investigations", () => {
    const registry = new Registry(makeConfig());
    const rank = (q: string, type: string) => registry.searchResources(q).findIndex((r) => r.type === type);
    expect(rank("incident investigation", "adhoc_investigation")).toBe(-1);
    expect(rank("investigation", "adhoc_investigation")).toBe(0);
  });
});

describe("adhoc_investigation — list", () => {
  it("hits the list path with scope params and maps filters", async () => {
    const { server, mockRequest } = await setup();
    mockRequest.mockResolvedValueOnce({ entities: [], totalCount: 0 });
    const result = await server.call("harness_list", {
      resource_type: "adhoc_investigation",
      filters: { status: ["OPEN"], cosmos_session_id: "sess-1", text: "checkout", sort_direction: "asc" },
      page: 2,
      size: 5,
    });
    expect(result.isError).toBeUndefined();
    const call = firstCall(mockRequest);
    expect(call.path).toBe(BASE);
    expect(call.params).toMatchObject({
      accountId: "test-account",
      orgId: "default",
      projectId: "test-project",
      status: ["open"],
      cosmosSessionId: "sess-1",
      text: "checkout",
      sortDirection: "ASC",
      page: 2,
      pageSize: 5,
    });
  });

  it("maps search_term to text", async () => {
    const { server, mockRequest } = await setup();
    mockRequest.mockResolvedValueOnce({ entities: [], totalCount: 0 });
    await server.call("harness_list", { resource_type: "adhoc_investigation", search_term: "latency" });
    expect(firstCall(mockRequest).params.text).toBe("latency");
  });

  it("compacts items: keeps the id, title and counts, drops detail fields and truncates a long summary", async () => {
    const { server, mockRequest } = await setup();
    mockRequest.mockResolvedValueOnce({ entities: [{ ...detail, summary: "q".repeat(500) }], totalCount: 1 });
    const data = parseResult(await server.call("harness_list", { resource_type: "adhoc_investigation" })) as {
      items: Array<Record<string, unknown>>;
      total: number;
    };
    expect(data.total).toBe(1);
    const item = data.items[0]!;
    expect(item).toMatchObject({
      publicId: "INV_proj-12",
      title: "Checkout latency",
      status: "open",
      hypothesisCount: 1,
      nextActionCount: 1,
      cosmosSessionId: "sess-1",
    });
    for (const key of ["question", "findings", "slackThread", "hypotheses", "hypothesesSha", "nextActions"]) {
      expect(item).not.toHaveProperty(key);
    }
    expect(item.summary).toMatch(/^q{400}… \[truncated — use harness_get for the full summary\]$/);
    expect(item).not.toHaveProperty("__internalMeta");
  });
});

describe("adhoc_investigation — get", () => {
  it("substitutes the publicId and projects the full record", async () => {
    const { server, mockRequest } = await setup();
    const data = parseResult(
      await server.call("harness_get", { resource_type: "adhoc_investigation", resource_id: "INV_proj-12" }),
    ) as Record<string, unknown>;
    expect(firstCall(mockRequest).path).toBe(`${BASE}/INV_proj-12`);
    expect(data.question).toBe("Why did checkout latency spike?");
    expect(data.findings).toBe("p99 doubled at 14:02");
    expect(data.hypothesesSha).toBe("sha-1");
    expect(data.slackThread).toEqual({ teamId: "T1", channelId: "C1", threadTs: "1.2", permalink: "https://slack/x" });
    expect(data.hypotheses).toEqual([{ id: "th-1", message: "pool", status: "INVESTIGATING", confidence: 70, aiGenerated: true }]);
    expect(data.nextActions).toEqual([{ id: "na-1", value: "Roll back", complete: false, aiGenerated: true }]);
    expect(data).not.toHaveProperty("__internalMeta");
  });
});

describe("adhoc_investigation — create (start)", () => {
  it("posts the question and Slack thread and passes created through", async () => {
    const { server, mockRequest } = await setup();
    mockRequest.mockResolvedValueOnce({ ...detail, created: false });
    const body = {
      question: "Why did checkout latency spike?",
      cosmosSessionId: "sess-1",
      slackThread: { teamId: "T1", channelId: "C1", threadTs: "1.2" },
    };
    const result = await server.call("harness_create", { resource_type: "adhoc_investigation", body });
    expect(result.isError).toBeUndefined();
    const call = firstCall(mockRequest);
    expect(call.method).toBe("POST");
    expect(call.path).toBe(BASE);
    expect(call.params.projectId).toBe("test-project");
    expect(call.body).toEqual(body);
    expect((parseResult(result) as Record<string, unknown>).created).toBe(false);
  });

  it("rejects a start without a question before calling the API", async () => {
    const { server, mockRequest } = await setup();
    const result = await server.call("harness_create", { resource_type: "adhoc_investigation", body: { startCosmosSession: false } });
    expect(result.isError).toBe(true);
    expect((parseResult(result) as { error: string }).error).toContain("question");
    expect(mockRequest).not.toHaveBeenCalled();
  });
});

describe("adhoc_investigation — update", () => {
  it("patches the investigation path", async () => {
    const { server, mockRequest } = await setup();
    const body = { summary: "The pool change caused it", status: "concluded" };
    const result = await server.call("harness_update", { resource_type: "adhoc_investigation", resource_id: "INV_proj-12", body });
    expect(result.isError).toBeUndefined();
    const call = firstCall(mockRequest);
    expect(call.method).toBe("PATCH");
    expect(call.path).toBe(`${BASE}/INV_proj-12`);
    expect(call.body).toEqual(body);
  });
});

describe("adhoc_investigation — execute", () => {
  it.each([
    ["add_hypothesis", {}, "POST", "/hypotheses", { message: "pool", confidence: 70, relatedActivities: [{ type: "LINK", id: "https://x" }] }],
    ["update_hypothesis", { theory_id: "th-1" }, "PATCH", "/hypotheses/th-1", { confidence: 85, reason: "metric lines up" }],
    ["remove_hypothesis", { theory_id: "th-1" }, "POST", "/hypotheses/th-1/remove", { reason: "superseded" }],
    ["confirm_hypothesis", { theory_id: "th-1" }, "POST", "/hypotheses/th-1/confirm", { expectedOldRcaSha: "sha-1" }],
    ["rule_out_hypothesis", { theory_id: "th-1" }, "POST", "/hypotheses/th-1/rule-out", { expectedOldRcaSha: "sha-1" }],
    ["undo_hypothesis_status", { theory_id: "th-1" }, "POST", "/hypotheses/th-1/undo", { expectedOldRcaSha: "sha-1" }],
    ["add_next_action", {}, "POST", "/next-actions", { value: "Roll back DEPL-12", details: "only change in window" }],
    ["update_next_action", { next_action_id: "na-1" }, "PATCH", "/next-actions/na-1", { complete: true }],
    ["remove_next_action", { next_action_id: "na-1" }, "POST", "/next-actions/na-1/remove", { reason: "duplicate" }],
    ["post_slack_reply", {}, "POST", "/slack-thread/replies", { text: "Found it" }],
  ])("%s sends %s to %s", async (action, params, method, suffix, body) => {
    const { server, mockRequest } = await setup();
    const result = await server.call("harness_execute", {
      resource_type: "adhoc_investigation",
      action,
      resource_id: "INV_proj-12",
      params,
      body,
      confirm: true,
    });
    expect(result.isError).toBeUndefined();
    const call = firstCall(mockRequest);
    expect(call.method).toBe(method);
    expect(call.path).toBe(`${BASE}/INV_proj-12${suffix}`);
    expect(call.params.projectId).toBe("test-project");
    expect(call.body).toEqual(body);
  });

  it("status changes return the updated investigation with the new hypothesesSha", async () => {
    const { server, mockRequest } = await setup();
    mockRequest.mockResolvedValueOnce({ ...detail, hypothesesSha: "sha-2" });
    const data = parseResult(await server.call("harness_execute", {
      resource_type: "adhoc_investigation",
      action: "confirm_hypothesis",
      resource_id: "INV_proj-12",
      params: { theory_id: "th-1" },
      body: { expectedOldRcaSha: "sha-1" },
    })) as Record<string, unknown>;
    expect(data.hypothesesSha).toBe("sha-2");
  });

  it("add_hypothesis returns the projected theory and created flag", async () => {
    const { server, mockRequest } = await setup();
    mockRequest.mockResolvedValueOnce({
      theory: { id: "th-2", message: "pool", status: "INVESTIGATING", confidence: 80, aiGenerated: true, x: 1 },
      created: true,
      notLinked: [{ reference: { type: "DEPLOY", id: "DEPL-404" }, reason: "not found" }],
      unverified: [],
    });
    const data = parseResult(await server.call("harness_execute", {
      resource_type: "adhoc_investigation",
      action: "add_hypothesis",
      resource_id: "INV_proj-12",
      body: { message: "pool" },
    }));
    expect(data).toEqual({
      theory: { id: "th-2", message: "pool", status: "INVESTIGATING", confidence: 80, aiGenerated: true },
      created: true,
      notLinked: [{ reference: { type: "DEPLOY", id: "DEPL-404" }, reason: "not found" }],
    });
  });

  it("update_next_action sends an explicit null to unassign and clear the due date", async () => {
    const { server, mockRequest } = await setup();
    await server.call("harness_execute", {
      resource_type: "adhoc_investigation",
      action: "update_next_action",
      resource_id: "INV_proj-12",
      params: { next_action_id: "na-1" },
      body: { assigneeHarnessUserId: null, dueDate: null },
    });
    expect(firstCall(mockRequest).body).toEqual({ assigneeHarnessUserId: null, dueDate: null });
  });

  it("post_slack_reply returns ts, permalink and truncated", async () => {
    const { server, mockRequest } = await setup();
    mockRequest.mockResolvedValueOnce({ ts: "1.3", permalink: "https://slack/r", truncated: true, extra: 1 });
    const data = parseResult(await server.call("harness_execute", {
      resource_type: "adhoc_investigation",
      action: "post_slack_reply",
      resource_id: "INV_proj-12",
      body: { text: "Found it" },
      confirm: true,
    }));
    expect(data).toEqual({ ts: "1.3", permalink: "https://slack/r", truncated: true });
  });

  it.each([
    ["post_slack_reply", {}, { text: "Found it" }],
    ["remove_hypothesis", { theory_id: "th-1" }, { reason: "wrong" }],
    ["remove_next_action", { next_action_id: "na-1" }, { reason: "wrong" }],
  ])("%s asks for confirmation before calling the API", async (action, params, body) => {
    const { server, mockRequest } = await setup();
    const result = await server.call("harness_execute", {
      resource_type: "adhoc_investigation",
      action,
      resource_id: "INV_proj-12",
      params,
      body,
    }, toolHandlerContext() as Record<string, unknown>);
    expect(result).toMatchObject({ resultType: "input_required" });
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it.each([
    ["add_hypothesis", {}, {}, "message"],
    ["update_hypothesis", {}, { confidence: 1 }, "theory_id"],
    ["confirm_hypothesis", { theory_id: "th-1" }, {}, "expectedOldRcaSha"],
    ["add_next_action", {}, {}, "value"],
    ["update_next_action", {}, { complete: true }, "next_action_id"],
    ["remove_next_action", { next_action_id: "na-1" }, {}, "reason"],
    ["post_slack_reply", {}, {}, "text"],
  ])("%s rejects a missing %s before calling the API", async (action, params, body, missing) => {
    const { server, mockRequest } = await setup();
    const result = await server.call("harness_execute", {
      resource_type: "adhoc_investigation",
      action,
      resource_id: "INV_proj-12",
      params,
      body,
      confirm: true,
    });
    expect(result.isError).toBe(true);
    expect((parseResult(result) as { error: string }).error).toContain(missing);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("get_session_subscription sends the session id as a query param", async () => {
    const { server, mockRequest } = await setup();
    mockRequest.mockResolvedValueOnce({ webhookId: "wh-1", filter: { "==": [{ var: "session" }, "sess-1"] }, extra: 1 });
    const result = await server.call("harness_execute", {
      resource_type: "adhoc_investigation",
      action: "get_session_subscription",
      params: { cosmos_session_id: "sess-1" },
    });
    expect(result.isError).toBeUndefined();
    const call = firstCall(mockRequest);
    expect(call.method).toBe("GET");
    expect(call.path).toBe(`${BASE}/session-subscription`);
    expect(call.params).toMatchObject({ cosmosSessionId: "sess-1", projectId: "test-project" });
    expect(parseResult(result)).toEqual({ webhookId: "wh-1", filter: { "==": [{ var: "session" }, "sess-1"] } });
  });

  it("get_session_subscription works in read-only mode", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ webhookId: "wh-1", filter: {} });
    const server = makeMcpServer();
    const config = makeConfig({ HARNESS_READ_ONLY: true } as Partial<Config>);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    registerExecuteTool(server, new Registry(config), makeClient(mockRequest), config);
    const result = await server.call("harness_execute", {
      resource_type: "adhoc_investigation",
      action: "get_session_subscription",
      params: { cosmos_session_id: "sess-1" },
    });
    expect(result.isError).toBeUndefined();
    expect(mockRequest).toHaveBeenCalledOnce();
  });

  it("get_session_subscription requires cosmos_session_id", async () => {
    const { server, mockRequest } = await setup();
    const result = await server.call("harness_execute", {
      resource_type: "adhoc_investigation",
      action: "get_session_subscription",
    });
    expect(result.isError).toBe(true);
    expect((parseResult(result) as { error: string }).error).toContain("cosmos_session_id");
    expect(mockRequest).not.toHaveBeenCalled();
  });
});
