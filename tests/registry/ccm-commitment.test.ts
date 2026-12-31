import { describe, expect, it, vi } from "vitest";
import type { McpServer } from "@modelcontextprotocol/server";
import { Registry } from "../../src/registry/index.js";
import { requiresConfirmation } from "../../src/registry/types.js";
import type { Config } from "../../src/config.js";
import type { HarnessClient } from "../../src/client/harness-client.js";
import { lwEventListExtract } from "../../src/registry/extractors.js";
import { registerDescribeTool } from "../../src/tools/harness-describe.js";
import type { ToolResult } from "../../src/utils/response-formatter.js";

const ACCOUNT = "resolved-account";
const BASE = `/lw/co/api/accounts/${ACCOUNT}`;

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    HARNESS_API_KEY: "[redacted]]",
    HARNESS_ACCOUNT_ID: ACCOUNT,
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
    HARNESS_TOOLSETS: "ccm",
    ...overrides,
  } as Config;
}

function makeClient(response: unknown = { success: true, response: {} }) {
  const request = vi.fn().mockResolvedValue(response);
  return { client: { request, account: ACCOUNT } as unknown as HarnessClient, request };
}

function makeRegistry() {
  return new Registry(makeConfig(), { accountIdResolver: () => ACCOUNT });
}

type Call = {
  resource: string;
  operation?: "list" | "get" | "create" | "update";
  action?: string;
  input?: Record<string, unknown>;
  method: string;
  path: string;
  body?: unknown;
  query?: Record<string, unknown>;
};

async function dispatch(call: Call) {
  const registry = makeRegistry();
  const { client, request } = makeClient();
  if (call.action) {
    await registry.dispatchExecute(client, call.resource, call.action, call.input ?? {});
  } else {
    await registry.dispatch(client, call.resource, call.operation!, call.input ?? {});
  }
  expect(request).toHaveBeenCalledOnce();
  return request.mock.calls[0]![0] as {
    method: string;
    path: string;
    body?: unknown;
    params?: Record<string, unknown>;
  };
}

function expectCall(actual: Awaited<ReturnType<typeof dispatch>>, expected: Call) {
  expect(actual.method).toBe(expected.method);
  expect(actual.path).toBe(expected.path);
  if (expected.body !== undefined) expect(actual.body).toEqual(expected.body);
  if (expected.query) expect(actual.params).toMatchObject(expected.query);
}

type InvalidCall = {
  resource: string;
  operation?: "list" | "get" | "create" | "update";
  action?: string;
  input: Record<string, unknown>;
};

async function expectInvalid(call: InvalidCall, expected: RegExp) {
  const registry = makeRegistry();
  const { client, request } = makeClient();
  const result = call.action
    ? registry.dispatchExecute(client, call.resource, call.action, call.input)
    : registry.dispatch(client, call.resource, call.operation!, call.input);
  await expect(result).rejects.toThrow(expected);
  expect(request).not.toHaveBeenCalled();
}

describe("commitment orchestrator registration and safety", () => {
  const registry = makeRegistry();
  const types = [
    "cost_commitment",
    "cost_commitment_setup",
    "cost_commitment_inventory",
    "cost_commitment_recommendation",
    "cost_commitment_event",
  ];

  it("registers five cohesive account-scoped resources", () => {
    for (const type of types) {
      expect(registry.getResource(type)).toMatchObject({ resourceType: type, toolset: "ccm", scope: "account" });
    }
  });

  it("requires confirmation and no automatic retry for exactly the three writes", () => {
    const writes = [
      registry.getResource("cost_commitment_setup").operations.create!,
      registry.getResource("cost_commitment_setup").operations.update!,
      registry.getResource("cost_commitment_recommendation").executeActions!.update!,
    ];
    for (const spec of writes) {
      expect(spec.operationPolicy).toEqual({ risk: "high_write", retryPolicy: "do_not_retry" });
      expect(requiresConfirmation(spec.operationPolicy.risk)).toBe(true);
    }

    for (const type of types) {
      const def = registry.getResource(type);
      for (const [name, spec] of Object.entries(def.operations)) {
        if (type === "cost_commitment_setup" && (name === "create" || name === "update")) continue;
        expect(spec.operationPolicy, `${type}.${name}`).toEqual({ risk: "read", retryPolicy: "safe" });
      }
      for (const [name, spec] of Object.entries(def.executeActions ?? {})) {
        if (type === "cost_commitment_recommendation" && name === "update") continue;
        expect(spec.operationPolicy, `${type}.${name}`).toEqual({ risk: "read", retryPolicy: "safe" });
      }
    }
  });
});

describe("cost_commitment analytics routes", () => {
  it.each([
    ["coverage_overview", "/v2/coverage/overview"],
    ["coverage_detail", "/v2/coverage/detail"],
    ["coverage_savingsplans", "/v2/coverage/details/savingsplans"],
    ["coverage_reservedinstances", "/v2/coverage/details/reservedinstances"],
    ["savings_overview", "/v2/savings/overview"],
    ["savings_detail", "/v2/savings/detail"],
    ["spend_overview", "/v2/spend/overview"],
    ["utilisation_overview", "/v2/utilisation/overview"],
  ])("maps aspect=%s with the AutoCudAPIFilter body", async (aspect, suffix) => {
    const expected: Call = {
      resource: "cost_commitment",
      operation: "get",
      input: {
        aspect,
        start_date: "2026-12-01",
        end_date: "2026-12-30",
        body: { regions: ["us-east-1"], is_harness_managed: false, is_hour: false },
      },
      method: "POST",
      path: `${BASE}${suffix}`,
      body: {
        regions: ["us-east-1"],
        is_harness_managed: false,
        is_hour: false,
        service: "Amazon Elastic Compute Cloud - Compute",
      },
      query: { start_date: "2026-12-01", end_date: "2026-12-30" },
    };
    expectCall(await dispatch(expected), expected);
  });

  it.each([
    { name: "legacy Service only", body: { Service: "Amazon Relational Database Service" } },
    { name: "matching service and Service", body: { service: "Amazon Relational Database Service", Service: "Amazon Relational Database Service" } },
  ])("canonicalizes $name to one service field", async ({ body }) => {
    const actual = await dispatch({
      resource: "cost_commitment",
      operation: "get",
      input: { aspect: "coverage", start_date: "2026-12-01", end_date: "2026-12-30", body },
      method: "POST",
      path: `${BASE}/v1/detail/compute_coverage`,
    });
    expect(actual.body).toEqual({ service: "Amazon Relational Database Service" });
    expect(actual.body).not.toHaveProperty("Service");
  });

  it("rejects an unknown aspect instead of silently returning compute coverage", async () => {
    const registry = makeRegistry();
    const { client, request } = makeClient();
    await expect(registry.dispatch(client, "cost_commitment", "get", {
      aspect: "unknown",
      start_date: "2026-12-01",
      end_date: "2026-12-30",
    })).rejects.toThrow(/Unsupported aspect/);
    expect(request).not.toHaveBeenCalled();
  });

  it("gets the landing summary without a request body", async () => {
    const expected: Call = {
      resource: "cost_commitment",
      action: "landing",
      method: "GET",
      path: `${BASE}/v2/landing`,
    };
    const actual = await dispatch(expected);
    expectCall(actual, expected);
    expect(actual.body).toBeUndefined();
  });
});

describe("cost_commitment_setup routes and payloads", () => {
  it("gets availability and connector configuration", async () => {
    const expected: Call = { resource: "cost_commitment_setup", action: "config", method: "GET", path: `${BASE}/v1/setup/config` };
    expectCall(await dispatch(expected), expected);
  });

  it("lists master accounts with an empty JSON body", async () => {
    const expected: Call = {
      resource: "cost_commitment_setup", action: "list_master_accounts", method: "POST", path: `${BASE}/v1/setup/listMasterAccounts`, body: {},
    };
    expectCall(await dispatch(expected), expected);
  });

  it("gets instance types with required dates and exclusion filters", async () => {
    const expected: Call = {
      resource: "cost_commitment_setup",
      action: "instance_types",
      input: {
        cloud_account_id: "cloud/account",
        start_date: "2026-12-01",
        end_date: "2026-12-30",
        body: { regions: ["us-east-1"], instance_families: ["m7i"], excluded_cloud_accounts: [], service: "Amazon ElastiCache" },
      },
      method: "POST",
      path: `${BASE}/v1/setup/cloud%2Faccount/instance_types`,
      body: { regions: ["us-east-1"], instance_families: ["m7i"], excluded_cloud_accounts: [], service: "Amazon ElastiCache" },
      query: { start_date: "2026-12-01", end_date: "2026-12-30" },
    };
    expectCall(await dispatch(expected), expected);
  });

  it("gets setup filters with optional date and service query parameters", async () => {
    const expected: Call = {
      resource: "cost_commitment_setup",
      action: "filters",
      input: { service: "VirtualMachines", start_date: "2026-12-01", end_date: "2026-12-30" },
      method: "POST",
      path: `${BASE}/v1/filters`,
      body: {},
      query: { service: "VirtualMachines", start_date: "2026-12-01", end_date: "2026-12-30" },
    };
    expectCall(await dispatch(expected), expected);
  });

  it("calculates setup cost coverage with its dedicated payload", async () => {
    const expected: Call = {
      resource: "cost_commitment_setup",
      action: "cost_coverage",
      input: {
        cloud_account_id: "connector-1",
        body: { instance_types: ["m7i.large"], linked_accounts: ["123"], regions: [], service: "Amazon Relational Database Service" },
      },
      method: "POST",
      path: `${BASE}/v2/setup/connector-1/cost_coverage`,
      body: { instance_types: ["m7i.large"], linked_accounts: ["123"], regions: [], service: "Amazon Relational Database Service" },
    };
    expectCall(await dispatch(expected), expected);
  });

  it("gets setup by cloud connector and required service", async () => {
    const expected: Call = {
      resource: "cost_commitment_setup",
      operation: "get",
      input: { cloud_account_id: "connector-1", service: "VirtualMachines" },
      method: "GET",
      path: `${BASE}/v1/setup/connector-1`,
      query: { service: "VirtualMachines" },
    };
    expectCall(await dispatch(expected), expected);
  });

  const setupBody = {
    cloud_account_id: "connector-1",
    account_id: "untrusted-account",
    id: 99,
    created_at: "2026-01-01",
    config: {
      billing_data_connector_id: "billing-1",
      total_coverage: 0.8,
      savings_plan_renewal_rate: 0,
      max_sp_hourly_commitment: 0,
      seed_config: { start_with: "seed_auto_discovery", monthly_purchase_enabled: false },
      savings_plan_layering: { enabled: false, aggressiveness: "slow" },
    },
    enabled: false,
    dry_run_mode: true,
    approval_mode: "manual",
    service: "Amazon Elastic Compute Cloud - Compute",
    notification: {
      email_list: ["owner@example.com"],
      timezone: "UTC",
      sp_notif_range: 0,
      schedule_time: "09:30",
      purchase_notifications_enabled: false,
      recommendations_notifications_enabled: false,
    },
  };

  it("creates setup with the AutoCUDSetup payload and strips server-owned fields without dropping falsy values", async () => {
    const expected: Call = {
      resource: "cost_commitment_setup",
      operation: "create",
      input: { body: setupBody },
      method: "POST",
      path: `${BASE}/v1/setup`,
      body: {
        cloud_account_id: "connector-1",
        config: setupBody.config,
        enabled: false,
        dry_run_mode: true,
        approval_mode: "manual",
        service: setupBody.service,
        notification: setupBody.notification,
      },
    };
    expectCall(await dispatch(expected), expected);
  });

  it("updates setup at the encoded cloud-account path and injects the matching body ID", async () => {
    const { account_id: _account, id: _id, created_at: _created, cloud_account_id: _cloud, ...body } = setupBody;
    const expected: Call = {
      resource: "cost_commitment_setup",
      operation: "update",
      input: { cloud_account_id: "connector/1", body },
      method: "PUT",
      path: `${BASE}/v1/setup/connector%2F1`,
      body: { ...body, cloud_account_id: "connector/1" },
    };
    expectCall(await dispatch(expected), expected);
  });

  it("rejects mismatched setup IDs before network I/O", async () => {
    const registry = makeRegistry();
    const { client, request } = makeClient();
    await expect(registry.dispatch(client, "cost_commitment_setup", "update", {
      cloud_account_id: "connector-1",
      body: { cloud_account_id: "connector-2", config: { total_coverage: 0.5 } },
    })).rejects.toThrow(/must match/);
    expect(request).not.toHaveBeenCalled();
  });

  it("rejects mismatched setup services before network I/O", async () => {
    const registry = makeRegistry();
    const { client, request } = makeClient();
    await expect(registry.dispatch(client, "cost_commitment_setup", "update", {
      cloud_account_id: "connector-1",
      service: "Amazon Elastic Compute Cloud - Compute",
      body: { cloud_account_id: "connector-1", service: "Amazon Relational Database Service", config: { total_coverage: 0.5 } },
    })).rejects.toThrow(/body.Service must match/);
    expect(request).not.toHaveBeenCalled();
  });

  it("requires an explicit service for setup updates", async () => {
    const registry = makeRegistry();
    const { client, request } = makeClient();
    await expect(registry.dispatch(client, "cost_commitment_setup", "update", {
      cloud_account_id: "connector-1",
      body: { cloud_account_id: "connector-1", config: { total_coverage: 0.5 } },
    })).rejects.toThrow(/service is required for setup update/);
    expect(request).not.toHaveBeenCalled();
  });
});

describe("cost_commitment_inventory routes and payloads", () => {
  it.each(["ri", "sp"] as const)("gets %s inventory overview with optional dates and filters", async (type) => {
    const expected: Call = {
      resource: "cost_commitment_inventory",
      action: "overview",
      input: {
        commitment_type: type,
        start_date: "2026-12-01",
        end_date: "2026-12-30",
        is_harness_managed: false,
        body: { regions: ["us-east-1"] },
      },
      method: "POST",
      path: `${BASE}/v2/inventory/${type}/overview`,
      body: { regions: ["us-east-1"], is_harness_managed: false },
      query: { start_date: "2026-12-01", end_date: "2026-12-30" },
    };
    expectCall(await dispatch(expected), expected);
  });

  it.each(["ri", "sp"] as const)("lists %s inventory with nested filters and 1-based backend pagination", async (type) => {
    const expected: Call = {
      resource: "cost_commitment_inventory",
      operation: "list",
      input: {
        commitment_type: type,
        page: 1,
        size: 25,
        search_term: "production",
        status: ["active"],
        is_harness_managed: false,
        sort_by: "start_date",
        sort_order: "asc",
      },
      method: "POST",
      path: `${BASE}/v2/inventory/${type}/list`,
      body: {
        filters: { query: "production", status: ["active"], is_harness_managed: false },
        pagination: { page: 2, limit: 25 },
        sort_by: "start_date",
        sort_order: "asc",
      },
    };
    expectCall(await dispatch(expected), expected);
  });

  it.each([
    ["ri", "ri/id"],
    ["sp", "sp/id"],
  ])("gets one %s inventory item with encoded ID", async (type, id) => {
    const expected: Call = {
      resource: "cost_commitment_inventory",
      operation: "get",
      input: { commitment_type: type, commitment_id: id },
      method: "GET",
      path: `${BASE}/v2/inventory/${type}/${encodeURIComponent(id)}/detail`,
    };
    expectCall(await dispatch(expected), expected);
  });

  it.each(["ri", "sp"] as const)("gets %s filter choices", async (type) => {
    const expected: Call = {
      resource: "cost_commitment_inventory",
      action: "filters",
      input: { commitment_type: type, service: "Amazon OpenSearch Service" },
      method: "GET",
      path: `${BASE}/v2/filters/${type}`,
      query: { service: "Amazon OpenSearch Service" },
    };
    expectCall(await dispatch(expected), expected);
  });

  it("rejects an unsupported commitment type before network I/O", async () => {
    const registry = makeRegistry();
    const { client, request } = makeClient();
    await expect(registry.dispatch(client, "cost_commitment_inventory", "list", { commitment_type: "other" })).rejects.toThrow(/ri or sp/);
    expect(request).not.toHaveBeenCalled();
  });
});

describe("cost_commitment_recommendation routes and payloads", () => {
  it("gets approval overview with AutoCudAPIFilter", async () => {
    const expected: Call = {
      resource: "cost_commitment_recommendation",
      action: "overview",
      input: { start_date: "2026-12-01", end_date: "2026-12-30", body: { service: "VirtualMachines", is_hour: false } },
      method: "POST",
      path: `${BASE}/v2/approvals/overview`,
      body: { service: "VirtualMachines", is_hour: false },
      query: { start_date: "2026-12-01", end_date: "2026-12-30" },
    };
    expectCall(await dispatch(expected), expected);
  });

  it("lists recommendations with ApprovalsListRequestV2 and preserves empty filters", async () => {
    const expected: Call = {
      resource: "cost_commitment_recommendation",
      operation: "list",
      input: {
        page: 0,
        size: 50,
        start_date: "2026-12-01",
        end_date: "2026-12-30",
        statuses: ["APPROVAL_PENDING"],
        cloud_account_ids: [],
        event_types: ["RI Event"],
        regions: [],
        service: "Amazon Relational Database Service",
      },
      method: "POST",
      path: `${BASE}/v2/approvals/list`,
      body: {
        pagination: { page: 1, limit: 50 },
        statuses: ["APPROVAL_PENDING"],
        cloud_account_ids: [],
        event_types: ["RI Event"],
        regions: [],
        service: "Amazon Relational Database Service",
      },
      query: { start_date: "2026-12-01", end_date: "2026-12-30" },
    };
    expectCall(await dispatch(expected), expected);
  });

  it("canonicalizes legacy service casing in recommendation lists", async () => {
    const actual = await dispatch({
      resource: "cost_commitment_recommendation",
      operation: "list",
      input: { service: "Amazon Relational Database Service", body: { Service: "Amazon Relational Database Service" } },
      method: "POST",
      path: `${BASE}/v2/approvals/list`,
    });
    expect(actual.body).toEqual({ pagination: { page: 1, limit: 20 }, service: "Amazon Relational Database Service" });
    expect(actual.body).not.toHaveProperty("Service");
  });

  it("gets recommendation usage by event and cloud account", async () => {
    const expected: Call = {
      resource: "cost_commitment_recommendation",
      operation: "get",
      input: { event_id: 12345, cloud_account_id: "connector-1" },
      method: "GET",
      path: `${BASE}/v1/approvals/usage/12345`,
      query: { cloud_account_id: "connector-1" },
    };
    expectCall(await dispatch(expected), expected);
  });

  it("sends batch approval decisions including optional term and payment selection", async () => {
    const actions = [
      { id: 1, status: "APPROVED", term_seconds: 31536000, payment_option: "No Upfront" },
      { id: 2, status: "REJECTED" },
    ];
    const expected: Call = {
      resource: "cost_commitment_recommendation",
      action: "update",
      input: { body: { actions } },
      method: "POST",
      path: `${BASE}/v1/approvals/update`,
      body: { actions },
    };
    expectCall(await dispatch(expected), expected);
  });
});

describe("cost_commitment_event routes and payloads", () => {
  it("gets RI recommendation schedule with optional service", async () => {
    const expected: Call = {
      resource: "cost_commitment_event",
      action: "ri_recommendation_schedule",
      input: { service: "Amazon ElastiCache" },
      method: "GET",
      path: `${BASE}/v1/events/ri_recommendation_schedule`,
      query: { service: "Amazon ElastiCache" },
    };
    expectCall(await dispatch(expected), expected);
  });

  it("lists event logs with root pagination and independent query filters", async () => {
    const expected: Call = {
      resource: "cost_commitment_event",
      operation: "list",
      input: {
        page: 2,
        size: 40,
        cloud_account_id: "connector-1",
        start_date: "2026-12-01",
        end_date: "2026-12-30",
        event_type: "RI Event",
        service: "VirtualMachines",
      },
      method: "POST",
      path: `${BASE}/v1/events/logs`,
      body: { page: 3, limit: 40 },
      query: {
        cloud_account_id: "connector-1",
        start_date: "2026-12-01",
        end_date: "2026-12-30",
        event_type: "RI Event",
        service: "VirtualMachines",
      },
    };
    expectCall(await dispatch(expected), expected);
  });

  it("gets renewal events with dates inside the request body", async () => {
    const body = { cloud_account_ids: [], start_date: "2026-12-01", end_date: "2026-12-30", regions: [], service: "VirtualMachines" };
    const expected: Call = {
      resource: "cost_commitment_event",
      action: "renewal_events",
      input: { body },
      method: "POST",
      path: `${BASE}/v1/events/renewal_events`,
      body,
    };
    const actual = await dispatch(expected);
    expectCall(actual, expected);
    expect(actual.params?.start_date).toBeUndefined();
    expect(actual.params?.end_date).toBeUndefined();
  });
});

describe("commitment pagination validation", () => {
  it.each([
    ["cost_commitment_inventory", { commitment_type: "ri", page: -1 }, /non-negative integer/],
    ["cost_commitment_inventory", { commitment_type: "ri", size: 0.5 }, /positive integer/],
    ["cost_commitment_recommendation", { page: -1 }, /non-negative integer/],
    ["cost_commitment_recommendation", { size: 1.5 }, /positive integer/],
    ["cost_commitment_event", { page: -1 }, /non-negative integer/],
    ["cost_commitment_event", { size: 0.5 }, /positive integer/],
  ])("rejects invalid pagination for %s before network I/O", async (resourceType, input, message) => {
    const registry = makeRegistry();
    const { client, request } = makeClient();
    await expect(registry.dispatch(client, resourceType, "list", input)).rejects.toThrow(message);
    expect(request).not.toHaveBeenCalled();
  });
});

describe("commitment response extraction and account isolation", () => {
  it("unwraps event lists and preserves pagination and event-type metadata", () => {
    expect(lwEventListExtract({
      success: true,
      response: { events: [{ id: 1 }], total: 11, pages: 6, event_types: ["RI Event"] },
    })).toEqual({ items: [{ id: 1 }], total: 11, pages: 6, event_types: ["RI Event"] });
    expect(lwEventListExtract({ success: true, response: { events: [] } })).toEqual({ items: [], total: 0 });
    expect(lwEventListExtract({ success: true, response: null })).toEqual({ items: [], total: 0 });
  });

  it("keeps default list rows actionable while dropping bulky metadata", () => {
    const registry = makeRegistry();
    expect(registry.getResource("cost_commitment_inventory").compactItem!({
      id: "ri-1", status: "active", is_harness_managed: false, metadata: { large: true },
    })).toEqual({ id: "ri-1", status: "active", is_harness_managed: false });
    expect(registry.getResource("cost_commitment_recommendation").compactItem!({
      id: 7, cloud_account_id: "connector-1", status: "APPROVAL_PENDING", potential_savings: 0, metadata: { large: true },
    })).toEqual({ id: 7, cloud_account_id: "connector-1", status: "APPROVAL_PENDING", potential_savings: 0 });
    expect(registry.getResource("cost_commitment_event").compactItem!({
      id: 8, event_type: "RI Event", description: "purchase", metadata: { large: true },
    })).toEqual({ id: 8, event_type: "RI Event", description: "purchase" });
  });

  it("uses the registry-resolved tenant rather than caller account_id", async () => {
    const expected: Call = {
      resource: "cost_commitment_setup",
      action: "config",
      input: { account_id: "other-tenant" },
      method: "GET",
      path: `${BASE}/v1/setup/config`,
    };
    expectCall(await dispatch(expected), expected);
  });
});

describe("commitment input validation", () => {
  const EC2 = "Amazon Elastic Compute Cloud - Compute";
  const validSetup = {
    cloud_account_id: "connector-1",
    service: EC2,
    approval_mode: "manual",
    config: { total_coverage: 0.75 },
  };
  const cases: Array<{ name: string; call: InvalidCall; error: RegExp }> = [
    {
      name: "rejects impossible analytics dates",
      call: { resource: "cost_commitment", operation: "get", input: { aspect: "coverage_overview", start_date: "2026-02-30", end_date: "2026-03-01" } },
      error: /real calendar date/,
    },
    {
      name: "rejects reversed analytics dates",
      call: { resource: "cost_commitment", operation: "get", input: { aspect: "coverage_overview", start_date: "2026-12-30", end_date: "2026-12-01" } },
      error: /on or before/,
    },
    {
      name: "rejects unsupported analytics services",
      call: { resource: "cost_commitment", operation: "get", input: { aspect: "coverage_overview", start_date: "2026-12-01", end_date: "2026-12-30", body: { service: "invalid" } } },
      error: /Invalid service/,
    },
    {
      name: "rejects conflicting analytics service casings",
      call: { resource: "cost_commitment", operation: "get", input: { aspect: "coverage", start_date: "2026-12-01", end_date: "2026-12-30", body: { service: "Amazon Relational Database Service", Service: EC2 } } },
      error: /service in params, body.service, and body.Service must match/,
    },
    {
      name: "rejects conflicting recommendation service locations",
      call: { resource: "cost_commitment_recommendation", operation: "list", input: { service: EC2, body: { Service: "Amazon Relational Database Service" } } },
      error: /service in params, body.service, and body.Service must match/,
    },
    {
      name: "rejects conflicting setup service casings",
      call: { resource: "cost_commitment_setup", operation: "create", input: { body: { ...validSetup, Service: "Amazon Relational Database Service" } } },
      error: /body.Service must match/,
    },
    {
      name: "rejects conflicting notification service casings",
      call: { resource: "cost_commitment_setup", operation: "create", input: { body: { ...validSetup, notification: { service: EC2, Service: "Amazon Relational Database Service" } } } },
      error: /body.Service must match/,
    },
    {
      name: "rejects conflicting instance-type service casings",
      call: { resource: "cost_commitment_setup", action: "instance_types", input: { cloud_account_id: "connector-1", start_date: "2026-12-01", end_date: "2026-12-30", body: { service: EC2, Service: "Amazon Relational Database Service" } } },
      error: /body.Service must match/,
    },
    {
      name: "rejects conflicting cost-coverage service casings",
      call: { resource: "cost_commitment_setup", action: "cost_coverage", input: { cloud_account_id: "connector-1", body: { service: EC2, Service: "Amazon Relational Database Service" } } },
      error: /body.Service must match/,
    },
    {
      name: "rejects conflicting inventory service casings",
      call: { resource: "cost_commitment_inventory", operation: "list", input: { commitment_type: "ri", body: { filters: { service: EC2, Service: "Amazon Relational Database Service" } } } },
      error: /body.Service must match/,
    },
    {
      name: "rejects conflicting inventory params and nested services",
      call: { resource: "cost_commitment_inventory", operation: "list", input: { commitment_type: "ri", service: EC2, body: { filters: { service: "Amazon Relational Database Service" } } } },
      error: /body.Service must match/,
    },
    {
      name: "rejects conflicting renewal-event service casings",
      call: { resource: "cost_commitment_event", action: "renewal_events", input: { body: { service: EC2, Service: "Amazon Relational Database Service" } } },
      error: /body.Service must match/,
    },
    {
      name: "rejects hourly mode on incompatible aspects",
      call: { resource: "cost_commitment", operation: "get", input: { aspect: "savings_overview", start_date: "2026-12-01", end_date: "2026-12-30", body: { is_hour: true } } },
      error: /only to coverage_overview/,
    },
    {
      name: "rejects invalid SP coverage sort fields",
      call: { resource: "cost_commitment", operation: "get", input: { aspect: "coverage_savingsplans", start_date: "2026-12-01", end_date: "2026-12-30", body: { sort_by: "invalid" } } },
      error: /Invalid sort_by/,
    },
    {
      name: "keeps estimated savings removed",
      call: { resource: "cost_commitment", operation: "get", input: { aspect: "estimated_savings", start_date: "2026-12-01", end_date: "2026-12-30" } },
      error: /Unsupported aspect/,
    },
    {
      name: "rejects percentage values in the setup coverage fraction",
      call: { resource: "cost_commitment_setup", operation: "create", input: { body: { ...validSetup, config: { total_coverage: 75 } } } },
      error: /total_coverage/,
    },
    {
      name: "rejects unsupported Azure config",
      call: { resource: "cost_commitment_setup", operation: "create", input: { body: { ...validSetup, config: { total_coverage: 0.75, azure: {} } } } },
      error: /config\.azure/,
    },
    {
      name: "requires terms for monthly seed purchases",
      call: { resource: "cost_commitment_setup", operation: "create", input: { body: { ...validSetup, config: { total_coverage: 0.75, seed_config: { monthly_purchase_enabled: true } } } } },
      error: /purchase_terms/,
    },
    {
      name: "requires notification recipients and schedule settings",
      call: { resource: "cost_commitment_setup", operation: "create", input: { body: { ...validSetup, notification: { purchase_notifications_enabled: true } } } },
      error: /email_list/,
    },
    {
      name: "requires approval mode for setup updates",
      call: { resource: "cost_commitment_setup", operation: "update", input: { cloud_account_id: "connector-1", body: { cloud_account_id: "connector-1", service: EC2, config: { total_coverage: 0.75 } } } },
      error: /approval_mode is required/,
    },
    {
      name: "rejects Azure for AWS cost coverage discovery",
      call: { resource: "cost_commitment_setup", action: "cost_coverage", input: { cloud_account_id: "connector-1", body: { service: "VirtualMachines" } } },
      error: /Invalid service/,
    },
    {
      name: "rejects RI-only filters for SP inventory",
      call: { resource: "cost_commitment_inventory", operation: "list", input: { commitment_type: "sp", body: { filters: { instance_types: ["m7i.large"] } } } },
      error: /only for RI inventory/,
    },
    {
      name: "rejects SP plan types for RI inventory",
      call: { resource: "cost_commitment_inventory", operation: "list", input: { commitment_type: "ri", plan_types: ["ComputeSavingsPlans"] } },
      error: /plan_types/,
    },
    {
      name: "rejects invalid inventory terms and sort order",
      call: { resource: "cost_commitment_inventory", operation: "list", input: { commitment_type: "sp", terms: [2] } },
      error: /numeric 1 or 3/,
    },
    {
      name: "rejects unknown inventory sort fields",
      call: { resource: "cost_commitment_inventory", operation: "list", input: { commitment_type: "sp", sort_by: "unknown" } },
      error: /Invalid SP sort_by/,
    },
    {
      name: "rejects empty approval batches",
      call: { resource: "cost_commitment_recommendation", action: "update", input: { body: { actions: [] } } },
      error: /non-empty array/,
    },
    {
      name: "rejects duplicate approval IDs",
      call: { resource: "cost_commitment_recommendation", action: "update", input: { body: { actions: [{ id: 1, status: "APPROVED" }, { id: 1, status: "REJECTED" }] } } },
      error: /Duplicate approval action id/,
    },
    {
      name: "rejects purchase options on rejection",
      call: { resource: "cost_commitment_recommendation", action: "update", input: { body: { actions: [{ id: 1, status: "REJECTED", term_seconds: 31536000 }] } } },
      error: /only for APPROVED/,
    },
    {
      name: "rejects approval limits above the backend maximum",
      call: { resource: "cost_commitment_recommendation", operation: "list", input: { body: { pagination: { page: 1, limit: 501 } } } },
      error: /at most 500/,
    },
    {
      name: "rejects nonnumeric recommendation usage IDs",
      call: { resource: "cost_commitment_recommendation", operation: "get", input: { event_id: "event-one", cloud_account_id: "connector-1" } },
      error: /positive integer/,
    },
    {
      name: "requires event log dates together",
      call: { resource: "cost_commitment_event", operation: "list", input: { start_date: "2026-12-01" } },
      error: /supplied together/,
    },
    {
      name: "rejects unknown event types",
      call: { resource: "cost_commitment_event", operation: "list", input: { event_type: "unknown" } },
      error: /event_type must be/,
    },
    {
      name: "rejects reversed renewal dates",
      call: { resource: "cost_commitment_event", action: "renewal_events", input: { body: { start_date: "2026-12-30", end_date: "2026-12-01" } } },
      error: /on or before/,
    },
    {
      name: "rejects Azure for RI recommendation schedules",
      call: { resource: "cost_commitment_event", action: "ri_recommendation_schedule", input: { service: "VirtualMachines" } },
      error: /Invalid service/,
    },
  ];

  it.each(cases)("$name before network I/O", async ({ call, error }) => {
    await expectInvalid(call, error);
  });

  it("canonicalizes legacy service fields across commitment request bodies", async () => {
    const service = "Amazon Relational Database Service";
    const { service: _service, ...setupWithoutService } = validSetup;
    const setup = await dispatch({
      resource: "cost_commitment_setup",
      operation: "create",
      input: { body: { ...setupWithoutService, Service: service, notification: { Service: service } } },
      method: "POST",
      path: `${BASE}/v1/setup`,
    });
    const setupRequest = setup.body as Record<string, unknown>;
    expect(setupRequest.service).toBe(service);
    expect(setupRequest).not.toHaveProperty("Service");
    expect(setupRequest.notification).toEqual({ service });

    for (const action of ["instance_types", "cost_coverage"] as const) {
      const input: Record<string, unknown> = { cloud_account_id: "connector-1", body: { Service: service } };
      if (action === "instance_types") Object.assign(input, { start_date: "2026-12-01", end_date: "2026-12-30" });
      const result = await dispatch({
        resource: "cost_commitment_setup",
        action,
        input,
        method: "POST",
        path: `${BASE}/${action === "instance_types" ? "v1" : "v2"}/setup/connector-1/${action}`,
      });
      expect(result.body).toEqual({ service });
    }

    const inventoryList = await dispatch({
      resource: "cost_commitment_inventory",
      operation: "list",
      input: { commitment_type: "ri", body: { filters: { Service: service } } },
      method: "POST",
      path: `${BASE}/v2/inventory/ri/list`,
    });
    expect(inventoryList.body).toMatchObject({ filters: { service } });
    expect(inventoryList.body).not.toHaveProperty("Service");
    expect((inventoryList.body as Record<string, unknown>).filters).not.toHaveProperty("Service");

    const inventoryOverview = await dispatch({
      resource: "cost_commitment_inventory",
      action: "overview",
      input: { commitment_type: "ri", body: { Service: service } },
      method: "POST",
      path: `${BASE}/v2/inventory/ri/overview`,
    });
    expect(inventoryOverview.body).toEqual({ service });

    const renewal = await dispatch({
      resource: "cost_commitment_event",
      action: "renewal_events",
      input: { body: { Service: service } },
      method: "POST",
      path: `${BASE}/v1/events/renewal_events`,
    });
    expect(renewal.body).toEqual({ service });
  });

  it("passes full inventory identifiers through without server-side ARN normalization", async () => {
    const arn = "arn:aws:savingsplans:us-east-1:123456789012:savingsplan/01234567-89ab-cdef-0123-456789abcdef";
    const actual = await dispatch({
      resource: "cost_commitment_inventory",
      operation: "get",
      input: { commitment_type: "sp", commitment_id: arn },
      method: "GET",
      path: `${BASE}/v2/inventory/sp/${encodeURIComponent(arn)}/detail`,
    });
    expect(actual.path).toBe(`${BASE}/v2/inventory/sp/${encodeURIComponent(arn)}/detail`);
  });
});

describe("public commitment metadata discovery", () => {
  function makeServer(registry: Registry) {
    const tools = new Map<string, (args: Record<string, unknown>) => Promise<ToolResult>>();
    return {
      registerTool: vi.fn((name: string, _schema: unknown, handler: (args: Record<string, unknown>) => Promise<ToolResult>) => {
        tools.set(name, handler);
      }),
      call(name: string, args: Record<string, unknown>) {
        const handler = tools.get(name);
        if (!handler) throw new Error(`Tool ${name} not registered`);
        return handler(args);
      },
    };
  }

  it("describes all five resources with their payload schemas and actions", async () => {
    const registry = makeRegistry();
    const server = makeServer(registry);
    registerDescribeTool(server as unknown as McpServer, registry);
    for (const resource_type of [
      "cost_commitment",
      "cost_commitment_setup",
      "cost_commitment_inventory",
      "cost_commitment_recommendation",
      "cost_commitment_event",
    ]) {
      const result = await server.call("harness_describe", { resource_type });
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0]!.text) as Record<string, unknown>;
      expect(data.resource_type).toBe(resource_type);
      expect(data.operations).toBeDefined();
    }

    const setupResult = await server.call("harness_describe", { resource_type: "cost_commitment_setup" });
    const setup = JSON.parse(setupResult.content[0]!.text) as {
      operations: Array<{ operation: string; bodySchema?: { fields: Array<{ name: string }> } }>;
      executeActions: Array<{ action: string }>;
    };
    const create = setup.operations.find((operation) => operation.operation === "create");
    expect(create?.bodySchema?.fields.map((field) => field.name)).toEqual(expect.arrayContaining(["cloud_account_id", "config", "approval_mode", "notification"]));
    expect(setup.executeActions.map((action) => action.action).sort()).toEqual(["config", "cost_coverage", "filters", "instance_types", "list_master_accounts"]);
  });

  it("describes the setup update service requirement without advertising a default", async () => {
    const registry = makeRegistry();
    const server = makeServer(registry);
    registerDescribeTool(server as unknown as McpServer, registry);

    const result = await server.call("harness_describe", { resource_type: "cost_commitment_setup" });
    const setup = JSON.parse(result.content[0]!.text) as {
      operations: Array<{
        operation: string;
        bodySchema?: { description: string; fields: Array<{ name: string; required: boolean; description: string }> };
        paramsSchema?: { fields: Array<{ name: string; required: boolean; description: string }> };
      }>;
    };
    const create = setup.operations.find((operation) => operation.operation === "create");
    const update = setup.operations.find((operation) => operation.operation === "update");
    const createService = create?.bodySchema?.fields.find((field) => field.name === "service");
    const updateService = update?.bodySchema?.fields.find((field) => field.name === "service");
    const updateParamService = update?.paramsSchema?.fields.find((field) => field.name === "service");

    expect(createService?.description).toContain("defaults to EC2");
    expect(updateService?.required).toBe(false);
    expect(updateService?.description).toBe("Service to update; required in body.service or params.service, with no update default; must match when both are provided");
    expect(updateParamService?.description).toBe("Service to update; required in params.service or body.service, with no update default; must match when both are provided");
    expect(update?.bodySchema?.description).toContain("service is required in body.service or params.service");
  });
});
