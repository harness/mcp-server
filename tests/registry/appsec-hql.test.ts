import assert from "node:assert/strict";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../../src/config.js";
import { registerListTool } from "../../src/tools/harness-list.js";
import { mergeConfigWithSessionHeaders } from "../../src/utils/session-headers.js";
import { HarnessClient } from "../../src/client/harness-client.js";
import { HQL_EXECUTE_PATH } from "../../src/registry/query-service.js";
import { Registry } from "../../src/registry/index.js";

const config = {
  HARNESS_MCP_MODE: "single-user",
  HARNESS_API_KEY: "harness-key",
  HARNESS_ACCOUNT_ID: "acct",
  HARNESS_BASE_URL: "https://harness.test",
  HARNESS_APPSEC_BASE_URL: "https://traceable.test",
  HARNESS_APPSEC_UI_URL: "https://app.traceable.ai",
  HARNESS_APPSEC_API_KEY: "traceable-key",
  HARNESS_TOOLSETS: "+appsec",
  HARNESS_API_TIMEOUT_MS: 30_000,
  HARNESS_MAX_RETRIES: 0,
  HARNESS_RATE_LIMIT_RPS: 100,
} as Config;

const WINDOW = { start_time: "2026-12-01T00:00:00Z", end_time: "2026-12-02T00:00:00Z" };
const START = Date.parse(WINDOW.start_time);
const END = Date.parse(WINDOW.end_time);

interface Call {
  url: URL;
  headers: Headers;
  body: { query_string?: string; query?: string };
}

/** Dispatch through the real registry and client; only fetch is faked. */
async function dispatch(
  resource: string,
  operation: "list" | "get",
  input: Record<string, unknown>,
  respond: (call: Call) => unknown = () => ({ result: { rows: [] } }),
): Promise<{ result: Record<string, unknown>; calls: Call[]; hql: string }> {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const call = {
      url: new URL(String(url)),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as Call["body"],
    };
    calls.push(call);
    return new Response(JSON.stringify(respond(call)), { headers: { "content-type": "application/json" } });
  });
  const result = (await new Registry(config).dispatch(
    new HarnessClient(config),
    resource,
    operation,
    input,
  )) as Record<string, unknown>;
  return { result, calls, hql: calls.at(-1)?.body.query_string ?? "" };
}

const rows = (...values: unknown[][]) => ({ result: { rows: values.map((row) => ({ values: row })) } });

function assertIncludes(text: string, ...parts: string[]): void {
  for (const part of parts) expect(text).toContain(part);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AppSec tools over HQL", () => {
  describe("backends", () => {
    const inputs: Array<[string, "list" | "get", Record<string, unknown>, boolean]> = [
      ["appsec_api", "list", {}, true],
      ["appsec_api", "get", { api_id: "x" }, true],
      ["appsec_api_spec", "get", { api_id: "x" }, true],
      ["appsec_api_span", "list", { api_id: "x" }, true],
      ["appsec_entity", "list", {}, true],
      ["appsec_entity", "get", { entity_id: "x" }, true],
      ["appsec_threat_activity", "list", {}, true],
      ["appsec_threat_activity", "get", { threat_activity_id: "x" }, true],
      ["appsec_security_event", "list", {}, true],
      ["appsec_inventory_trend", "list", { trend_type: "apis" }, true],
      ["appsec_vulnerability", "list", {}, false],
      ["appsec_ast_scan", "list", {}, false],
      ["appsec_datatype", "list", {}, false],
    ];

    it.each(inputs)("sends %s %s to its one backend and never crosses credentials", async (resource, operation, input, isHql) => {
      const calls: Call[] = [];
      const respond = (call: Call) => {
        calls.push(call);
        return isHql ? { result: { rows: [] } } : { data: {} };
      };
      await dispatch(resource, operation, input, respond).catch((err: Error) =>
        expect(err.message).toMatch(/not found|No OpenAPI/),
      );
      expect(calls.length).toBeGreaterThan(0);
      for (const { url, headers } of calls) {
        if (isHql) {
          expect(url.origin + url.pathname).toBe(`https://harness.test${HQL_EXECUTE_PATH}`);
          expect(headers.get("x-api-key")).toBe("harness-key");
          expect(headers.get("x-tenant-id")).toBe("acct");
          expect(headers.get("authorization")).toBeNull();
        } else {
          expect(url.origin + url.pathname).toBe("https://traceable.test/graphql");
          expect(headers.get("authorization")).toBe("traceable-key");
          expect(headers.get("x-api-key")).toBeNull();
        }
      }
    });
  });

  describe("appsec_api", () => {
    it("translates every filter and joins traffic for the window", async () => {
      const { hql } = await dispatch("appsec_api", "list", {
        ...WINDOW,
        name_regex: ".*pay\\d+.*",
        service_name: "a,b",
        environment: "prod",
        has_pii: false,
        datatype_ids: "d1,d2",
        risk_score_category: "high",
        application_group_ids: "g1",
        size: 5,
        page: 2,
      });
      assertIncludes(
        hql,
        `with traffic as (find event "traceable:raw_service_view" | filter start_time_millis >= ${START}, start_time_millis < ${END}, api_id is not null | select {api_id, sum(num_calls) as num_calls, sum(error_count) as error_count} | group_by api_id) find entity "traceable:api" a | left join traffic t on t.api_id = a.id`,
        "a.attributes_is_learnt = true",
        "a.attributes_api_discovery_state in ['DISCOVERED', 'UNDER_DISCOVERY']",
        "a.attributes_name =~ '(?i).*pay\\d+.*'",
        "a.attributes_service_name in ['a', 'b']",
        "a.attributes_environment in ['prod']",
        "a.attributes_has_pii = false",
        "(array_contains(a.attributes_data_type_ids, 'd1') or array_contains(a.attributes_data_type_ids, 'd2'))",
        "a.attributes_risk_score_category in ['HIGH']",
        "(array_contains(a.attributes_application_group_ids, 'g1'))",
        "order_by coalesce(t.num_calls, 0) desc, a.id asc | limit 5 | offset 10",
      );
    });

    it("maps rows back to the existing result shape", async () => {
      const { result, hql } = await dispatch("appsec_api", "list", WINDOW, () =>
        rows([
          "api-1",
          "api-1",
          "GET /pay",
          "svc-1",
          "NA",
          "prod",
          "HTTP",
          true,
          ["JWT"],
          false,
          true,
          ["d1", null],
          null,
          7.5,
          "HIGH",
          0,
          1700000000000,
          true,
          42,
          3,
          81,
        ]),
      );
      assertIncludes(hql, "order_by a.attributes_risk_score desc, a.id asc");
      assert.equal(result.total, 81);
      assert.deepEqual((result.items as unknown[])[0], {
        entityId: "api-1",
        id: "api-1",
        name: "GET /pay",
        serviceId: "svc-1",
        serviceName: null,
        environment: "prod",
        apiType: "HTTP",
        isAuthenticated: true,
        authTypes: ["JWT"],
        isExternal: false,
        hasPii: true,
        dataTypeIds: ["d1"],
        piiTypes: null,
        riskScore: 7.5,
        riskScoreCategory: "HIGH",
        lastCalledTime: null,
        createdTime: 1700000000000,
        isLearnt: true,
        numCalls: 42,
        errorCount: 3,
        url: "https://traceable.test/inventory/endpoint/api-1",
      });
    });

    it("gets one API and reports a missing one", async () => {
      const { hql } = await dispatch(
        "appsec_api",
        "get",
        { api_id: "api-1" },
        () => rows(["api-1"]),
      );
      assertIncludes(
        hql,
        "filter a.id = 'api-1'",
        "a.attributes_entire_url_paths",
        "limit 1 | offset 0",
      );
      await assert.rejects(
        dispatch("appsec_api", "get", { api_id: "nope" }),
        /not found/,
      );
    });

    it("truncates fractional paging, links to the filtered UI page and does not mutate the input", async () => {
      const input = { limit: 2.7, offset: 4.9, environment: "prod" };
      const { result, hql } = await dispatch("appsec_api", "list", input);
      expect(hql.endsWith("| limit 2 | offset 4")).toBe(true);
      expect(result.filter_url).toContain("/inventory/api-endpoints?");
      expect(result.filter_url).toContain("filter=environment_in_prod");
      expect(input).toEqual({ limit: 2.7, offset: 4.9, environment: "prod" });
    });

    it("does not report zero matches for a page past the end", async () => {
      const first = await dispatch("appsec_api", "list", {});
      expect(first.result.total).toBe(0);
      const later = await dispatch("appsec_api", "list", { page: 5 });
      expect(later.result.items).toEqual([]);
      expect(later.result.total).toBeUndefined();
    });

    it("reads the same response envelopes as hql_query", async () => {
      for (const wrap of [(rows: unknown) => ({ rows }), (rows: unknown) => ({ data: { rows } })]) {
        const { result } = await dispatch("appsec_api_spec", "get", { api_id: "x" }, () => wrap([["openapi: 3.0.0"]]));
        expect(result.definition).toBe("openapi: 3.0.0");
      }
    });

    it("rejects attribute keys that are not plain identifiers", async () => {
      await assert.rejects(
        dispatch("appsec_api", "list", { attributes: "id | limit 1" }),
        /Invalid AppSec attribute key/,
      );
    });

    it("flags an incomplete result through the public list tool", async () => {
      for (const truncated of [true, false]) {
        const server = { registerTool: vi.fn() };
        vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
          Response.json({
            result: {
            truncated,
            // Same column layout as a real appsec_api row: the total is last.
            rows: [{ values: ["api-1", "api-1", ...Array(18).fill(null), 81] }],
          },
          }),
        );
        registerListTool(server as never, new Registry(config), new HarnessClient(config));
        const handler = server.registerTool.mock.calls[0]![2] as (
          args: unknown,
        ) => Promise<{ content: Array<{ text: string }> }>;
        const { content } = await handler({ resource_type: "appsec_api" });
        const result = JSON.parse(content[0]!.text) as {
          total: number;
          warning?: string;
        };
        expect(result.total).toBe(81);
        if (truncated) expect(result.warning).toMatch(/only part of the results/);
        else expect(result.warning).toBeUndefined();
      }
    });

    it("fails a trend rather than compute it from incomplete changes", async () => {
      await assert.rejects(
        dispatch(
          "appsec_inventory_trend",
          "list",
          { trend_type: "apis" },
          ({ body }) =>
            body.query_string!.includes("activity_change_event")
              ? { result: { truncated: true, rows: [] } }
              : rows([...Array(20).fill("x"), 100]),
        ),
        /only part of the results/,
      );
    });

    it("uses the session account and credentials", async () => {
      const base = {
        ...config,
        HARNESS_MCP_MODE: "multi-user",
        HARNESS_API_KEY: "",
        HARNESS_ACCOUNT_ID: "",
      } as Config;
      const calls: Headers[] = [];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        calls.push(new Headers(init?.headers));
        return Response.json({ result: { rows: [] } });
      });
      const session = mergeConfigWithSessionHeaders(base, {
        "x-harness-api-key": "session-test-api-key",
        "x-harness-appsec-api-key": "traceable-session-key",
        "x-harness-account-id": "session",
      });
      const client = new HarnessClient(session);
      const registry = new Registry(session);
      const server = { registerTool: vi.fn() };
      registerListTool(server as never, registry, client);
      const list = server.registerTool.mock.calls[0]![2] as (
        args: unknown,
      ) => Promise<unknown>;
      await list({ resource_type: "appsec_api" });
      await registry.dispatch(client, "appsec_vulnerability", "list", {});
      expect(calls[0]!.get("x-api-key")).toBe("session-test-api-key");
      expect(calls[0]!.get("x-tenant-id")).toBe("session");
      expect(calls[1]!.get("authorization")).toBe("traceable-session-key");
      expect(calls[1]!.get("x-api-key")).toBeNull();
    });

    it("keeps values inside their string literal", async () => {
      const { hql } = await dispatch("appsec_api", "list", {
        service_name: "bob's | limit 1",
      });
      assertIncludes(hql, `a.attributes_service_name in ["bob's | limit 1"]`);
      for (const name of [`a'b"c`, "a\\"]) {
        await assert.rejects(
          dispatch("appsec_api", "list", { service_name: name }),
          /Filter value must not/,
        );
      }
    });
  });

  describe("appsec_entity", () => {
    for (const [scope, type, name] of [
      ["SERVICE", "service", "a.name"],
      ["BACKEND", "backend", "a.name"],
      ["BACKEND_API", "backend_api", "a.attributes_api_name"],
      ["DOMAIN", "domain", "a.name"],
      ["ACTOR", "actor", "a.entity_name"],
      ["APPLICATION_ASSET", "application_asset", "a.name"],
      ["APPLICATION_GROUP", "application_group", "a.name"],
      ["MCP_SERVER", "mcp_server", "a.attributes_name"],
      ["MCP_TOOL", "mcp_tool", "a.name"],
      ["MCP_PROMPT", "mcp_prompt", "a.name"],
      ["MCP_RESOURCE", "mcp_resource", "a.name"],
    ] as const) {
      it(`lists and gets ${scope}`, async () => {
        const list = await dispatch("appsec_entity", "list", {
          scope,
          names: "x",
        });
        assertIncludes(
          list.hql,
          `find entity "traceable:${type}" a |`,
          `${name} =~ '(?i)x'`,
        );
        const get = await dispatch(
          "appsec_entity",
          "get",
          { scope, entity_id: "e1" },
          () => rows(["e1"]),
        );
        assertIncludes(get.hql, "filter a.id = 'e1' |");
        assert.equal(get.result.entityId, "e1");
      });
    }

    it("only lists actors that were active in the window", async () => {
      const { hql } = await dispatch("appsec_entity", "list", {
        ...WINDOW,
        scope: "ACTOR",
        actor_status: "threat_actor",
      });
      assertIncludes(
        hql,
        "a.attributes_status in ['THREAT_ACTOR']",
        `a.attributes_last_activity >= ${START}, a.attributes_last_activity < ${END}`,
        "order_by a.created_time desc",
      );
    });

    it("finds sensitive backends through their APIs", async () => {
      const { hql } = await dispatch("appsec_entity", "list", {
        scope: "BACKEND",
        has_sensitive_data: true,
      });
      assertIncludes(
        hql,
        `with sensitive_backends as (find entity "traceable:backend_api" | filter attributes_sensitivity > 0 | select {attributes_backend_id})`,
        "a.id is not null",
        "a.id in sensitive_backends",
      );
    });

    it("keeps bulky schemas and URL lists out of entity lists, but not out of get", async () => {
      const full = Array(15).fill(null) as unknown[];
      full[0] = "mcp-1";
      full[1] = "tool";
      full[11] = "schema text";
      full[14] = 1;
      const list = await dispatch("appsec_entity", "list", { scope: "MCP_TOOL" }, () => rows(full));
      expect(JSON.stringify(list.result)).not.toContain("schema text");
      const get = await dispatch(
        "appsec_entity",
        "get",
        { scope: "MCP_TOOL", entity_id: "mcp-1" },
        () => rows(full),
      );
      expect(get.result.schema).toBe("schema text");
      const fullList = await dispatch(
        "appsec_entity",
        "list",
        { scope: "MCP_TOOL", compact: false },
        () => rows(full),
      );
      expect(JSON.stringify(fullList.result)).toContain("schema text");
    });

    it("rejects an unknown scope", async () => {
      await assert.rejects(
        dispatch("appsec_entity", "list", { scope: "NOPE" }),
        /Unknown AppSec entity scope "NOPE"/,
      );
    });
  });

  it("appsec_api_spec returns the stored definition", async () => {
    const { result, hql } = await dispatch(
      "appsec_api_spec",
      "get",
      { api_id: "api-1" },
      () => rows(["openapi: 3.0.0"]),
    );
    assert.equal(
      hql,
      `find entity "traceable:api" | filter id = 'api-1' | select {attributes_api_definition} | limit 1`,
    );
    assert.equal(result.definition, "openapi: 3.0.0");
    await assert.rejects(
      dispatch("appsec_api_spec", "get", { api_id: "api-1" }, () =>
        rows(["NA"]),
      ),
      /No OpenAPI specification found/,
    );
  });

  it("appsec_api_span keeps redaction, body limits and the row cap", async () => {
    const { result, hql } = await dispatch(
      "appsec_api_span",
      "list",
      { api_id: "api-1", limit: 50 },
      () =>
        rows([
          "ab12",
          "cd34",
          "api-1",
          "GET /pay",
          "svc",
          "200",
          "1.2.3.4",
          "NA",
          "session-secret",
          '{"authorization":"Bearer abc","accept":"*/*"}',
          "x".repeat(3000),
          '{"sid":"cookie-secret"}',
          "{}",
          '{"password":"hunter2","ok":1}',
          "NA",
          '{"http.request.header.cookie":"c=1","region":"us"}',
          "NA",
        ]),
    );
    assertIncludes(
      hql,
      `find event "traceable:span_event_view"`,
      "start_time_millis_ts >= cast('",
      "' as timestamp)",
      "api_id = 'api-1'",
      "lower(hex(span_id)) as f0",
      "cast(request_headers as json)",
    );
    assert.ok(hql.endsWith("| limit 10"));
    const span = (result.items as Array<Record<string, unknown>>)[0]!;
    assert.equal(span.span_id, "ab12");
    assert.deepEqual(span.request_headers, {
      authorization: "[REDACTED]",
      accept: "*/*",
    });
    assert.deepEqual(span.request_cookies, { sid: "[REDACTED]" });
    assert.equal(span.session_id, "[REDACTED]");
    assert.match(String(span.request_body), /^x{2000}\.\.\.\[truncated\]$/);
    assert.ok(!JSON.stringify(span).includes("hunter2"));
    assert.deepEqual(span.attributes, {
      "http.request.header.cookie": "[REDACTED]",
      region: "us",
    });
  });

  describe("appsec_threat_activity", () => {
    it("groups domain events into activities", async () => {
      const { result, hql } = await dispatch(
        "appsec_threat_activity",
        "list",
        { ...WINDOW, severity: "high", behaviour: "SQL Injection" },
        () =>
          rows([
            "t1",
            "SQL Injection",
            "API Protection",
            "HIGH",
            "OPEN",
            ["actor-1"],
            ["api-1", "api-2"],
            ["GET /a", "GET /b"],
            ["svc-1"],
            ["svc"],
            ["dom-1"],
            ["example.com"],
            ["NA"],
            START,
            END - 1,
            12,
            1,
          ]),
      );
      assertIncludes(
        hql,
        `find event "traceable:domain_event_view" | filter event_time_millis >= ${START}, event_time_millis < ${END}`,
        "(event_status is null or event_status !in ['INTERNAL', 'TAGGED', 'EXCLUDED'])",
        "upper(security_event_score_category) in ['HIGH']",
        "event_name in ['SQL Injection']",
        "min(event_time_millis) as start_time_millis",
        "max(event_time_millis) as last_seen_millis",
        "count() as events_count",
        "group_by threat_activity_id | order_by last_seen_millis desc",
      );
      const item = (result.items as Array<Record<string, unknown>>)[0]!;
      assert.equal(item.id, "t1");
      assert.equal(item.EVENTS_COUNT, 12);
      assert.deepEqual(item.API_IDS, ["api-1", "api-2"]);
      assert.deepEqual(item.ANOMALOUS_ATTRIBUTES, []);
      assert.match(String(item.url), /threat-activity-v2-detail/);
      assert.equal(result.total, 1);
    });

    it("matches filters on different events and still counts all events of the activity", async () => {
      const { hql } = await dispatch("appsec_threat_activity", "list", { api_ids: "api-1", actor_ids: "actor-1" });
      const [matching, main] = hql.split(") find event");
      assertIncludes(
        matching!,
        "with matching as (",
        "group_by threat_activity_id | having sum(case when api_id in ['api-1'] then 1 else 0 end) > 0, sum(case when actor_entity_id in ['actor-1'] then 1 else 0 end) > 0",
      );
      assertIncludes(main!, "threat_activity_id in matching");
      expect(main).not.toContain("'api-1'");
    });

    it("groups by a dimension and gets by ID", async () => {
      const grouped = await dispatch(
        "appsec_threat_activity",
        "list",
        { group_by: "API_NAMES" },
        () => rows(["GET /a", 4, 1]),
      );
      assertIncludes(
        grouped.hql,
        "select {api_name, distinct_count(threat_activity_id) as threat_count",
        "group_by api_name | order_by threat_count desc",
      );
      assert.deepEqual(grouped.result.items, [
        { API_NAMES: "GET /a", THREAT_COUNT: 4 },
      ]);
      const get = await dispatch(
        "appsec_threat_activity",
        "get",
        { threat_activity_id: "t1" },
        () => rows(["t1"]),
      );
      assertIncludes(get.hql, "threat_activity_id = 't1'");
      await assert.rejects(
        dispatch("appsec_threat_activity", "list", { group_by: "NOPE" }),
        /Unsupported threat activity group_by: NOPE/,
      );
    });
  });

  describe("appsec_security_event", () => {
    it("explores domain events with mapped columns", async () => {
      const { result, hql } = await dispatch(
        "appsec_security_event",
        "list",
        { ...WINDOW, actor_id: "u1", ip_address: "1.2.3.4" },
        () => rows(["api-1", "GET /a", "SQLi", "OPEN", 9, 2]),
      );
      assertIncludes(
        hql,
        `find event "traceable:domain_event_view" | filter event_time_millis >= ${START}`,
        "user_id in ['u1']",
        "user_ip_address in ['1.2.3.4']",
        "group_by api_id, api_name, threat_category, event_status | order_by count_id desc",
      );
      assert.deepEqual(result.items, [
        {
          apiId: "api-1",
          apiName: "GET /a",
          threatCategory: "SQLi",
          eventStatus: "OPEN",
          count_id: 9,
        },
      ]);
      assert.equal(result.total, 2);
    });

    it("uses the type that matches each scope", async () => {
      const protection = await dispatch("appsec_security_event", "list", {
        scope: "PROTECTION_SPAN",
      });
      assertIncludes(protection.hql, `"traceable:domain_event_span_view"`);
      const traffic = await dispatch("appsec_security_event", "list", {
        ...WINDOW,
        mode: "ai_traffic",
      });
      assertIncludes(
        traffic.hql,
        `"traceable:span_event_view" | filter start_time_millis_ts >= cast('2026-12-01 00:00:00.000' as timestamp), start_time_millis_ts < cast('2026-12-02 00:00:00.000' as timestamp), is_gen_ai = true`,
        "group_by span_kind",
      );
      const assets = await dispatch("appsec_security_event", "list", {
        mode: "ai_assets",
      });
      assertIncludes(
        assets.hql,
        `find entity "traceable:application_asset" | filter attributes_is_learnt = true, attributes_is_ai_asset = true | select {attributes_asset_type as f0`,
      );
      await assert.rejects(
        dispatch("appsec_security_event", "list", { scope: "NOPE" }),
        /Unknown AppSec explorer scope/,
      );
    });
  });

  describe("appsec_inventory_trend", () => {
    const today = Math.floor(Date.now() / 86_400_000);

    it("computes API history from the current count and daily changes", async () => {
      const { result, calls, hql } = await dispatch(
        "appsec_inventory_trend",
        "list",
        { trend_type: "apis", period_days: 3, application_group_ids: "g1" },
        ({ body }) =>
          body.query_string!.includes("activity_change_event")
            ? rows([today, 5, 1], [today - 1, 2, 0])
            : rows([...Array(20).fill("x"), 100]),
      );
      assert.equal(calls.length, 2);
      assertIncludes(
        hql,
        `find event "traceable:activity_change_event" | filter event_time_millis_ts >= cast('`,
        "array_contains(application_group_ids, 'g1')",
        "api_current_state = 'API_STATE_LEARNT'",
        "api_change_type = 'REMOVE'",
        "group_by event_time_millis / 86400000",
      );
      assert.equal(result.current_count, 100);
      assert.equal(result.count_n_days_ago, 94);
      assert.equal(result.total_opened_or_discovered, 7);
      assert.equal(result.total_closed_or_deleted, 1);
      assert.equal((result.items as unknown[]).length, 3);
    });

    it("keeps the vulnerability current count on GraphQL", async () => {
      const { result, calls, hql } = await dispatch(
        "appsec_inventory_trend",
        "list",
        { trend_type: "vulnerabilities", severity: "critical,HIGH" },
        ({ url }) =>
          url.pathname === "/graphql"
            ? { data: { vulnerabilitiesV3: { results: [], total: 40 } } }
            : rows([today, 3, 4]),
      );
      assert.deepEqual(
        calls.map((call) => call.url.origin),
        ["https://traceable.test", "https://harness.test"],
      );
      assertIncludes(
        hql,
        "activity_event_type = 'VULNERABILITY_CHANGE'",
        "vulnerability_severity in ['CRITICAL', 'HIGH']",
      );
      assert.equal(result.count_n_days_ago, 41);
    });
  });
});
