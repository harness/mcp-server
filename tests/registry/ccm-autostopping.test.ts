/**
 * CCM AutoStopping (autostopping_*): request shapes, server-owned field stripping and the
 * safety rules around live rules.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Registry } from "../../src/registry/index.js";
import { requiresConfirmation } from "../../src/registry/types.js";
import { resolveConfirmNote } from "../../src/utils/confirm-note.js";
import type { Config } from "../../src/config.js";
import type { HarnessClient } from "../../src/client/harness-client.js";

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
    HARNESS_TOOLSETS: "ccm",
    ...overrides,
  };
}

/** Lightwing wraps every payload in `{ success, response }`. */
function makeClient(response: unknown = {}) {
  const request = vi.fn().mockResolvedValue({ ts: 1, success: true, errors: null, response });
  return { client: { request, account: "test-account" } as unknown as HarnessClient, request };
}

const LW = "/lw/api/accounts/test-account";
const RULE = { name: "web", kind: "instance", cloud_account_id: "conn1", idle_time_mins: 15, routing: { instance: {} } };
const SERVER_OWNED = { id: 7, account_identifier: "x", created_by: "u", metadata: { version: "v2" }, status: "active", created_at: "t", updated_at: "t" };

describe("autostopping registration", () => {
  const registry = new Registry(makeConfig());
  const types = ["autostopping_rule", "autostopping_load_balancer", "autostopping_schedule"];

  it("registers the three types in the ccm toolset, account scoped, with no list operation", () => {
    for (const t of types) {
      const def = registry.getResource(t);
      expect(def.toolset, t).toBe("ccm");
      expect(def.scope, t).toBe("account");
      expect(def.operations.list, t).toBeUndefined();
    }
  });

  it("classifies risk: dry run off and enable high, dry run on and disable medium, reads read, deletes destructive", () => {
    const rule = registry.getResource("autostopping_rule");
    const risk = (name: string) => rule.executeActions![name]!.operationPolicy.risk;
    expect(risk("disable_dry_run")).toBe("high_write");
    expect(risk("enable")).toBe("high_write");
    expect(risk("import")).toBe("high_write");
    expect(risk("enable_dry_run")).toBe("medium_write");
    expect(risk("disable")).toBe("medium_write");
    for (const read of ["health", "diagnostics", "resources", "stats", "logs", "recent_requests", "validate_custom_domain", "import_validate", "regions", "resource_search"]) {
      expect(risk(read), read).toBe("read");
    }
    expect(rule.operations.create!.operationPolicy.risk).toBe("high_write");
    expect(rule.operations.update!.operationPolicy.risk).toBe("high_write");
    for (const t of types) expect(registry.getResource(t).operations.delete!.operationPolicy.risk, t).toBe("destructive");
    const lb = registry.getResource("autostopping_load_balancer");
    expect(lb.operations.update!.operationPolicy.risk).toBe("high_write");
    expect(lb.executeActions!.map_dns!.operationPolicy.risk).toBe("medium_write");
    const schedule = registry.getResource("autostopping_schedule");
    expect(schedule.operations.create!.operationPolicy.risk).toBe("high_write");
    expect(schedule.executeActions!.update!.operationPolicy.risk).toBe("high_write");
    expect(requiresConfirmation("high_write")).toBe(true);
  });

  it("keeps every pointer to analytics at the knowledge-graph toolset", () => {
    for (const t of types) expect(registry.getResource(t).description, t).toContain("knowledge-graph");
  });
});

describe("autostopping_rule", () => {
  let registry: Registry;
  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("get reads the v2 rule and unwraps the lightwing envelope to { service, deps }", async () => {
    const { client, request } = makeClient({ service: RULE, deps: [] });
    const result = await registry.dispatch(client, "autostopping_rule", "get", { rule_id: "42" });
    expect(request.mock.calls[0][0]).toMatchObject({ method: "GET", path: `${LW}/autostopping/v2/rules/42` });
    expect(result).toEqual({ service: RULE, deps: [] });
  });

  it("rejects an id that is not a number before sending anything", async () => {
    const { client, request } = makeClient();
    await expect(registry.dispatch(client, "autostopping_rule", "get", { rule_id: "../x" })).rejects.toThrow(/rule_id must be a number/);
    await expect(registry.dispatch(client, "autostopping_rule", "get", {})).rejects.toThrow(/rule_id is required/);
    expect(request).not.toHaveBeenCalled();
  });

  it("create strips server-owned fields and defaults to dry run", async () => {
    const { client, request } = makeClient();
    await registry.dispatch(client, "autostopping_rule", "create", {
      body: { service: { ...RULE, ...SERVER_OWNED, opts: { hide_progress_page: true } }, deps: [{ dep_id: 3, delay_secs: 5 }] },
    });
    const call = request.mock.calls[0][0];
    expect(call).toMatchObject({ method: "POST", path: `${LW}/autostopping/v2/rules` });
    expect(call.body).toEqual({
      service: { ...RULE, opts: { hide_progress_page: true, dry_run: true } },
      deps: [{ dep_id: 3, delay_secs: 5 }],
    });
  });

  it("create only goes live when dry_run is explicitly false", async () => {
    const { client, request } = makeClient();
    await registry.dispatch(client, "autostopping_rule", "create", { body: { service: { ...RULE, opts: { dry_run: false } } } });
    expect(request.mock.calls[0][0].body).toEqual({ service: { ...RULE, opts: { dry_run: false } } });
    await registry.dispatch(client, "autostopping_rule", "create", { body: { service: { ...RULE, opts: { dry_run: "false" } } } });
    expect(request.mock.calls[1][0].body.service.opts.dry_run).toBe(true);
  });

  it("create and update require body.service", async () => {
    const { client, request } = makeClient();
    await expect(registry.dispatch(client, "autostopping_rule", "create", { body: RULE })).rejects.toThrow(/body\.service is required/);
    await expect(registry.dispatch(client, "autostopping_rule", "update", { rule_id: "42", body: {} })).rejects.toThrow(/service/);
    expect(request).not.toHaveBeenCalled();
  });

  it("update puts to the rule and keeps opts untouched", async () => {
    const { client, request } = makeClient();
    await registry.dispatch(client, "autostopping_rule", "update", {
      rule_id: "42",
      body: { service: { ...RULE, ...SERVER_OWNED, opts: { dry_run: false } } },
    });
    const call = request.mock.calls[0][0];
    expect(call).toMatchObject({ method: "PUT", path: `${LW}/autostopping/v2/rules/42` });
    expect(call.body).toEqual({ service: { ...RULE, opts: { dry_run: false } } });
  });

  it("update rejects a missing or non-boolean dry_run instead of sending it as LIVE", async () => {
    const { client, request } = makeClient();
    await expect(
      registry.dispatch(client, "autostopping_rule", "update", { rule_id: "42", body: { service: RULE } }),
    ).rejects.toThrow(/opts\.dry_run is required/);
    await expect(
      registry.dispatch(client, "autostopping_rule", "update", {
        rule_id: "42",
        body: { service: { ...RULE, opts: { dry_run: "true" } } },
      }),
    ).rejects.toThrow(/opts\.dry_run is required/);
    expect(request).not.toHaveBeenCalled();
  });

  it("update sends dry_run true as given", async () => {
    const { client, request } = makeClient();
    await registry.dispatch(client, "autostopping_rule", "update", {
      rule_id: "42",
      body: { service: { ...RULE, opts: { dry_run: true } } },
    });
    expect(request.mock.calls[0][0].body).toEqual({ service: { ...RULE, opts: { dry_run: true } } });
  });

  it("delete uses the rule endpoint", async () => {
    const { client, request } = makeClient();
    await registry.dispatch(client, "autostopping_rule", "delete", { rule_id: "42" });
    expect(request.mock.calls[0][0]).toMatchObject({ method: "DELETE", path: `${LW}/autostopping/rules/42` });
  });

  it("notes say dry run or LIVE, and what a missing dry_run means on update", () => {
    const def = registry.getResource("autostopping_rule");
    const note = (op: "create" | "update", opts?: Record<string, unknown>) =>
      resolveConfirmNote(def.operations[op], { body: { service: { ...RULE, opts } } });
    expect(note("create")).toMatch(/^Dry-run rule "web"/);
    expect(note("create", { dry_run: false })).toMatch(/LIVE rule "web".*after 15 idle minutes.*STOP/);
    expect(note("update")).toMatch(/LIVE rule "web"/);
    expect(note("update", { dry_run: true })).toMatch(/^Dry-run rule/);
    expect(resolveConfirmNote(def.operations.delete, {})).toMatch(/delete_cloud_resources/);
    expect(resolveConfirmNote(def.executeActions!.disable_dry_run, {})).toMatch(/LIVE/);
    expect(resolveConfirmNote(def.executeActions!.enable_dry_run, {})).toMatch(/dry run ON/);
  });

  it("action results are always objects, since structured content cannot be an array or null", async () => {
    const rows = [{ id: 1 }, { id: 2 }];
    await expect(
      registry.dispatchExecute(makeClient(rows).client, "autostopping_rule", "resources", { rule_id: "42" }),
    ).resolves.toEqual({ items: rows, total: 2 });
    await expect(
      registry.dispatchExecute(makeClient(null).client, "autostopping_rule", "diagnostics", { rule_id: "42" }),
    ).resolves.toEqual({ result: null });
    await expect(
      registry.dispatchExecute(makeClient({ state: "down" }).client, "autostopping_rule", "health", { rule_id: "42" }),
    ).resolves.toEqual({ state: "down" });
  });

  it("enable and disable set the disable query on toggle_state", async () => {
    const { client, request } = makeClient();
    await registry.dispatchExecute(client, "autostopping_rule", "enable", { rule_id: "42" });
    await registry.dispatchExecute(client, "autostopping_rule", "disable", { rule_id: "42" });
    expect(request.mock.calls[0][0]).toMatchObject({ method: "PUT", path: `${LW}/autostopping/rules/42/toggle_state`, params: { disable: "false" } });
    expect(request.mock.calls[1][0]).toMatchObject({ method: "PUT", params: { disable: "true" } });
  });

  it("dry run actions set the action query", async () => {
    const { client, request } = makeClient();
    await registry.dispatchExecute(client, "autostopping_rule", "enable_dry_run", { rule_id: "42" });
    await registry.dispatchExecute(client, "autostopping_rule", "disable_dry_run", { rule_id: "42" });
    expect(request.mock.calls[0][0]).toMatchObject({ method: "POST", path: `${LW}/autostopping/rules/42/dry_run`, params: { action: "enable" } });
    expect(request.mock.calls[1][0].params).toMatchObject({ action: "disable" });
  });

  it("observability actions read the matching endpoints", async () => {
    const { client, request } = makeClient();
    for (const [action, suffix] of [
      ["health", "health"],
      ["diagnostics", "diagnostics"],
      ["resources", "resources"],
      ["stats", "stats"],
      ["recent_requests", "requests"],
    ] as const) {
      await registry.dispatchExecute(client, "autostopping_rule", action, { rule_id: "42" });
      expect(request.mock.calls.at(-1)![0], action).toMatchObject({ method: "GET", path: `${LW}/autostopping/rules/42/${suffix}` });
    }
  });

  it("logs posts a bounded page and limit, and rejects values out of range", async () => {
    const { client, request } = makeClient({ items: [], total: 0 });
    await registry.dispatchExecute(client, "autostopping_rule", "logs", { rule_id: "42", page: "2", limit: 25 });
    expect(request.mock.calls[0][0]).toMatchObject({ method: "POST", path: `${LW}/autostopping/rules/42/logs/v2`, body: { page: 2, limit: 25 } });
    await registry.dispatchExecute(client, "autostopping_rule", "logs", { rule_id: "42" });
    expect(request.mock.calls[1][0].body).toEqual({});
    await expect(registry.dispatchExecute(client, "autostopping_rule", "logs", { rule_id: "42", limit: 500 })).rejects.toThrow(/limit must be between 1 and 100/);
    await expect(registry.dispatchExecute(client, "autostopping_rule", "logs", { rule_id: "42", page: 0 })).rejects.toThrow(/page must be between 1 and 100/);
  });

  it("validate_custom_domain, import_validate and import pass the body through", async () => {
    const { client, request } = makeClient();
    const dns = { custom_domains: ["a.example.com"] };
    const imp = { cloud_account_id: "conn1", region: "us-east-1", rule_ids: ["r1"] };
    await registry.dispatchExecute(client, "autostopping_rule", "validate_custom_domain", { body: dns });
    await registry.dispatchExecute(client, "autostopping_rule", "import_validate", { body: imp });
    await registry.dispatchExecute(client, "autostopping_rule", "import", { body: { ...imp, name: "n", idle_time_mins: 10 } });
    expect(request.mock.calls[0][0]).toMatchObject({ method: "POST", path: `${LW}/autostopping/rules/validate_custom_domain`, body: dns });
    expect(request.mock.calls[1][0]).toMatchObject({ path: `${LW}/autostopping/v2/rules/import/validate`, body: imp });
    expect(request.mock.calls[2][0]).toMatchObject({ path: `${LW}/autostopping/v2/rules/import`, body: { ...imp, name: "n", idle_time_mins: 10 } });
  });

  it("pickers send their query to the account-root routes", async () => {
    const { client, request } = makeClient([]);
    await registry.dispatchExecute(client, "autostopping_rule", "regions", { cloud_account_id: "conn1" });
    expect(request.mock.calls[0][0]).toMatchObject({ method: "GET", path: `${LW}/regions`, params: { cloud_account_id: "conn1" } });
    await registry.dispatchExecute(client, "autostopping_rule", "subnets", { cloud_account_id: "conn1", region: "r", vpc: "v" });
    expect(request.mock.calls[1][0]).toMatchObject({ path: `${LW}/subnets`, params: { cloud_account_id: "conn1", region: "r", vpc: "v" } });
    await registry.dispatchExecute(client, "autostopping_rule", "container_service", { cloud_account_id: "conn1", region: "r", cluster_name: "c/1", service_name: "s" });
    expect(request.mock.calls[2][0].path).toBe(`${LW}/container_services/clusters/c%2F1/services/s`);
    await expect(registry.dispatchExecute(client, "autostopping_rule", "container_services", { cloud_account_id: "conn1", region: "r" })).rejects.toThrow(/Missing required param\(s\).*cluster_name/);
  });

  it("resource_search and scaling_groups post the optional text filter as { Text }", async () => {
    const { client, request } = makeClient([]);
    await registry.dispatchExecute(client, "autostopping_rule", "resource_search", { cloud_account_id: "conn1", type: "instance", text: ' name = "web" ' });
    expect(request.mock.calls[0][0]).toMatchObject({
      method: "POST",
      path: `${LW}/resources`,
      params: { cloud_account_id: "conn1", type: "instance" },
      body: { Text: 'name = "web"' },
    });
    await registry.dispatchExecute(client, "autostopping_rule", "scaling_groups", { cloud_account_id: "conn1" });
    expect(request.mock.calls[1][0]).toMatchObject({ method: "POST", path: `${LW}/scaling_groups`, body: { Text: "" } });
  });

  it("documents required picker params and flags the path ones", () => {
    const action = registry.getResource("autostopping_rule").executeActions!.container_service!;
    const fields = Object.fromEntries(action.paramsSchema!.fields.map((f) => [f.name, f.required]));
    expect(fields).toEqual({ cluster_name: true, service_name: true, cloud_account_id: true, region: true });
  });

  it("requires an account id", async () => {
    const reg = new Registry(makeConfig({ HARNESS_ACCOUNT_ID: "" }));
    const { client } = makeClient();
    await expect(reg.dispatchExecute(client, "autostopping_rule", "regions", { cloud_account_id: "c" })).rejects.toThrow(/account ID is required/i);
  });
});

describe("autostopping_load_balancer", () => {
  let registry: Registry;
  beforeEach(() => {
    registry = new Registry(makeConfig());
  });
  const LB = { name: "lb", cloud_account_id: "conn1", region: "us-east-1", vpc: "vpc-1", type: "aws", kind: "alb", metadata: { a: 1 } };
  const LB_SERVER_OWNED = { account_id: "a", status: "active", status_msg: "ok", created_at: "t", updated_at: "t" };

  it("get reads the load balancer by id", async () => {
    const { client, request } = makeClient({ id: "lb1" });
    const result = await registry.dispatch(client, "autostopping_load_balancer", "get", { load_balancer_id: "lb1" });
    expect(request.mock.calls[0][0]).toMatchObject({ method: "GET", path: `${LW}/autostopping/loadbalancers/lb1` });
    expect(result).toEqual({ id: "lb1" });
  });

  it("has no create: load balancers need a Harness API key, so they are created in the UI", () => {
    expect(registry.getResource("autostopping_load_balancer").operations.create).toBeUndefined();
  });

  it("update drops a metadata api-key but keeps the other metadata", async () => {
    const { client, request } = makeClient();
    const lb = { ...LB, kind: "autostopping_proxy", metadata: { a: 1, "api-key": "sat.secret" } };
    await registry.dispatch(client, "autostopping_load_balancer", "update", { load_balancer_id: "lb1", body: lb });
    expect(request.mock.calls[0][0].body.metadata).toEqual({ a: 1 });
    expect(JSON.stringify(request.mock.calls)).not.toContain("sat.secret");
  });

  it("update and import never forward an access_token and do not advertise one", async () => {
    const { client, request } = makeClient();
    await registry.dispatch(client, "autostopping_load_balancer", "update", { load_balancer_id: "lb1", body: { ...LB, access_token: "tok" } });
    expect(request.mock.calls[0][0].body).toEqual({ ...LB, id: "lb1" });
    const importBody = { cloud_account_id: "aws1", region: "us-east-1", rule_ids: ["r1"] };
    await registry.dispatchExecute(client, "autostopping_rule", "import", { body: { ...importBody, access_token: "tok" } });
    await registry.dispatchExecute(client, "autostopping_rule", "import_validate", { body: { ...importBody, access_token: "tok" } });
    expect(request.mock.calls[1][0].body).toEqual(importBody);
    expect(request.mock.calls[2][0].body).toEqual(importBody);

    const schemaFields = [
      registry.getResource("autostopping_load_balancer").operations.update!.bodySchema,
      registry.getResource("autostopping_rule").executeActions!.import!.bodySchema,
      registry.getResource("autostopping_rule").executeActions!.import_validate!.bodySchema,
    ].flatMap((schema) => schema!.fields.map((f) => f.name));
    expect(schemaFields).not.toContain("access_token");
  });

  it("update takes the id from resource_id and rejects a different body.id", async () => {
    const { client, request } = makeClient();
    await registry.dispatch(client, "autostopping_load_balancer", "update", { load_balancer_id: "lb1", body: { ...LB, ...LB_SERVER_OWNED } });
    expect(request.mock.calls[0][0]).toMatchObject({ method: "PUT", path: `${LW}/autostopping/loadbalancers`, body: { ...LB, id: "lb1" } });
    await registry.dispatch(client, "autostopping_load_balancer", "update", { load_balancer_id: "lb1", body: { ...LB, id: "lb1" } });
    expect(request.mock.calls[1][0].body.id).toBe("lb1");
    await expect(
      registry.dispatch(client, "autostopping_load_balancer", "update", { load_balancer_id: "lb1", body: { ...LB, id: "lb2" } }),
    ).rejects.toThrow(/does not match resource_id/);
    expect(request).toHaveBeenCalledTimes(2);
    await expect(registry.dispatch(client, "autostopping_load_balancer", "update", { body: LB })).rejects.toThrow(/load_balancer_id is required/);
  });

  it("delete sends ids and with_resources in the body, defaulting to false", async () => {
    const { client, request } = makeClient();
    await registry.dispatch(client, "autostopping_load_balancer", "delete", { load_balancer_id: "lb1" });
    expect(request.mock.calls[0][0]).toMatchObject({ method: "DELETE", path: `${LW}/autostopping/loadbalancers`, body: { ids: ["lb1"], with_resources: false } });
    await registry.dispatch(client, "autostopping_load_balancer", "delete", { load_balancer_id: "lb1", with_resources: "true" });
    expect(request.mock.calls[1][0].body).toEqual({ ids: ["lb1"], with_resources: true });
    await expect(registry.dispatch(client, "autostopping_load_balancer", "delete", {})).rejects.toThrow(/load_balancer_id is required/);
  });

  it("delete note states whether cloud resources go too", () => {
    const del = registry.getResource("autostopping_load_balancer").operations.delete;
    expect(resolveConfirmNote(del, { with_resources: true })).toMatch(/removes its cloud resources/);
    expect(resolveConfirmNote(del, {})).toMatch(/Harness-owned components only/);
  });

  it("rules, map_dns and supported_resources use the load balancer routes", async () => {
    const { client, request } = makeClient([]);
    await registry.dispatchExecute(client, "autostopping_load_balancer", "rules", { load_balancer_id: "lb1" });
    expect(request.mock.calls[0][0]).toMatchObject({ method: "GET", path: `${LW}/autostopping/loadbalancers/lb1/rules` });
    const dns = { dns_provider: "route53", details: { zone: "z" } };
    await registry.dispatchExecute(client, "autostopping_load_balancer", "map_dns", { load_balancer_id: "lb1", body: dns });
    expect(request.mock.calls[1][0]).toMatchObject({ method: "POST", path: `${LW}/autostopping/loadbalancers/lb1/map_dns`, body: dns });
    await registry.dispatchExecute(client, "autostopping_load_balancer", "supported_resources", { cloud_account_id: "conn1", kind: "alb" });
    expect(request.mock.calls[2][0]).toMatchObject({ path: `${LW}/autostopping/loadbalancers/supported_resources`, params: { cloud_account_id: "conn1", kind: "alb" } });
  });

  it("cloud pickers use the account-root routes", async () => {
    const { client, request } = makeClient([]);
    for (const [action, input, path] of [
      ["certificates", { cloud_account_id: "c", region: "r" }, "/certificates"],
      ["hosted_zones", { cloud_account_id: "c", region: "r" }, "/hosted_zones"],
      ["resource_groups", { cloud_account_id: "c" }, "/resource_groups"],
      ["lb", { cloud_account_id: "c", lb_id: "l" }, "/lb"],
      ["lb_listeners", { cloud_account_id: "c", lb_id: "l" }, "/lb_listeners"],
      ["lb_rules", { cloud_account_id: "c", listener_id: "x" }, "/lb_rules"],
      ["target_group", { cloud_account_id: "c", tg_id: "t" }, "/target_group"],
    ] as const) {
      await registry.dispatchExecute(client, "autostopping_load_balancer", action, input);
      expect(request.mock.calls.at(-1)![0], action).toMatchObject({ method: "GET", path: `${LW}${path}`, params: input });
    }
  });
});

describe("autostopping_schedule", () => {
  let registry: Registry;
  beforeEach(() => {
    registry = new Registry(makeConfig());
  });
  const SCHEDULE = {
    name: "nights",
    details: { timezone: "UTC", downtime: { days: { days: [1], all_day: true } } },
    resources: [{ id: "42", type: "autostop_rule" }],
    priority: 1,
  };
  const SCHEDULE_SERVER_OWNED = { id: 9, account_id: "a", created_by: "u", created_at: "t", updated_at: "t", synced_with_cron_provider_at: "t" };

  it("get and delete address the schedule by numeric id", async () => {
    const { client, request } = makeClient({ id: 9 });
    await registry.dispatch(client, "autostopping_schedule", "get", { schedule_id: "9" });
    await registry.dispatch(client, "autostopping_schedule", "delete", { schedule_id: "9" });
    expect(request.mock.calls[0][0]).toMatchObject({ method: "GET", path: `${LW}/schedules/9` });
    expect(request.mock.calls[1][0]).toMatchObject({ method: "DELETE", path: `${LW}/schedules/9` });
    await expect(registry.dispatch(client, "autostopping_schedule", "get", { schedule_id: "x" })).rejects.toThrow(/schedule_id must be a number/);
  });

  it("create wraps the schedule, strips server-owned fields including the id", async () => {
    const { client, request } = makeClient();
    await registry.dispatch(client, "autostopping_schedule", "create", { body: { ...SCHEDULE, ...SCHEDULE_SERVER_OWNED } });
    expect(request.mock.calls[0][0]).toMatchObject({ method: "POST", path: `${LW}/schedules`, body: { schedule: SCHEDULE } });
  });

  it("create also accepts an already wrapped { schedule }", async () => {
    const { client, request } = makeClient();
    await registry.dispatch(client, "autostopping_schedule", "create", { body: { schedule: SCHEDULE } });
    expect(request.mock.calls[0][0].body).toEqual({ schedule: SCHEDULE });
  });

  it("update is an action that posts the schedule with the id from resource_id", async () => {
    const { client, request } = makeClient();
    expect(registry.getResource("autostopping_schedule").operations.update).toBeUndefined();
    await registry.dispatchExecute(client, "autostopping_schedule", "update", { schedule_id: "9", body: { ...SCHEDULE, ...SCHEDULE_SERVER_OWNED, id: 1 } });
    expect(request.mock.calls[0][0]).toMatchObject({ method: "POST", path: `${LW}/schedules`, body: { schedule: { ...SCHEDULE, id: 9 } } });
    await expect(registry.dispatchExecute(client, "autostopping_schedule", "update", { body: SCHEDULE })).rejects.toThrow(/schedule_id is required/);
  });

  it("only accepts a non-empty list of autostop_rule resources", async () => {
    const { client, request } = makeClient();
    const create = (resources: unknown) => registry.dispatch(client, "autostopping_schedule", "create", { body: { ...SCHEDULE, resources } });
    await expect(create(undefined)).rejects.toThrow(/non-empty list/);
    await expect(create([])).rejects.toThrow(/non-empty list/);
    await expect(create([{ id: "1", type: "vm" }])).rejects.toThrow(/autostop_rule/);
    await expect(create([{ type: "autostop_rule" }])).rejects.toThrow(/autostop_rule/);
    await expect(create(["42"])).rejects.toThrow(/autostop_rule/);
    expect(request).not.toHaveBeenCalled();
    await create([{ ID: 42, Type: "AutoStop_Rule" }]);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("note names the window kind, timezone and rules", () => {
    const create = registry.getResource("autostopping_schedule").operations.create;
    expect(resolveConfirmNote(create, { body: SCHEDULE })).toBe(
      'Schedule "nights" sets downtime (timezone UTC) for AutoStopping rule(s) 42: AutoStopping will start and stop their resources on this schedule.',
    );
    const uptime = { ...SCHEDULE, details: { timezone: "UTC", uptime: { period: {} } } };
    expect(resolveConfirmNote(create, { body: { schedule: uptime } })).toMatch(/sets uptime/);
    expect(resolveConfirmNote(create, { body: { name: "x", details: {}, resources: [{ ID: 5 }, "y"] } })).toMatch(/sets uptime\/downtime \(timezone \?\) for AutoStopping rule\(s\) 5, \?/);
  });

  it("for_rule lists schedules of a rule", async () => {
    const { client, request } = makeClient([]);
    await registry.dispatchExecute(client, "autostopping_schedule", "for_rule", { rule_id: "42" });
    expect(request.mock.calls[0][0]).toMatchObject({ method: "GET", path: `${LW}/schedules`, params: { res_id: "42", res_type: "autostop_rule" } });
  });
});
