import assert from "node:assert/strict";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../../src/config.js";
import { HarnessClient } from "../../src/client/harness-client.js";
import { HQL_EXECUTE_PATH } from "../../src/registry/query-service.js";
import { Registry } from "../../src/registry/index.js";

const config = {
  HARNESS_MCP_MODE: "single-user",
  HARNESS_API_KEY: "dummy-harness-token",
  HARNESS_ACCOUNT_ID: "acct",
  HARNESS_BASE_URL: "https://harness.test",
  HARNESS_APPSEC_BASE_URL: "https://traceable.test",
  HARNESS_APPSEC_API_KEY: "dummy-traceable-token",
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

async function dispatch(
  scope: string | undefined,
  input: Record<string, unknown>,
  respond: (call: Call) => unknown,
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
    "appsec_security_event",
    "list",
    scope === undefined ? input : { ...input, scope },
  )) as Record<string, unknown>;
  return { result, calls, hql: calls.at(-1)?.body.query_string ?? "" };
}

const rows = (...values: unknown[][]) => ({ result: { rows: values.map((row) => ({ values: row })) } });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("appsec_security_event DETECTION_EVENT", () => {
  it("queries fraud detections through HQL without crossing credentials", async () => {
    const { result, calls, hql } = await dispatch(
      "DETECTION_EVENT",
      { ...WINDOW, api_id: "api-1" },
      () => rows(["policy-1", "Credential Stuffing", "CREDENTIAL_STUFFING", "prod", 7, 2]),
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.origin + calls[0]!.url.pathname).toBe(`https://harness.test${HQL_EXECUTE_PATH}`);
    expect(calls[0]!.headers.get("x-api-key")).toBe("dummy-harness-token");
    expect(calls[0]!.headers.get("x-tenant-id")).toBe("acct");
    expect(calls[0]!.headers.get("authorization")).toBeNull();
    expect(hql).toContain(`find event "traceable:fraud_detection_events"`);
    expect(hql).toContain(`detection_time_ms >= ${START}`);
    expect(hql).toContain(`detection_time_ms < ${END}`);
    expect(hql).toContain("target in ['api-1']");
    expect(hql).toContain("target_type = 'API'");
    expect(hql).toContain("group_by fraud_policy_id, fraud_policy_name, fraud_category, environment");
    expect(result.items).toEqual([
      {
        fraudPolicyId: "policy-1",
        fraudPolicyName: "Credential Stuffing",
        fraudCategory: "CREDENTIAL_STUFFING",
        environment: "prod",
        count_id: 7,
      },
    ]);
    expect(result.scope).toBe("DETECTION_EVENT");
    expect(result.total).toBe(2);
  });

  it("accepts the data response envelope", async () => {
    const { result } = await dispatch("DETECTION_EVENT", {}, () => ({
      data: { rows: [{ values: ["policy-1", "Policy", "BOT", "prod", 1, 1] }] },
    }));
    expect(result.total).toBe(1);
  });

  it("rejects filters that detection events do not have", async () => {
    await assert.rejects(
      dispatch("DETECTION_EVENT", { service_name: "svc" }, () => ({})),
      /service_name is not supported for DETECTION_EVENT scope/,
    );
  });

  it("keeps existing domain-event requests on Traceable GraphQL", async () => {
    const { result, calls } = await dispatch(undefined, {}, () => ({
      data: { explore: { results: [], total: 0 } },
    }));

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.origin + calls[0]!.url.pathname).toBe("https://traceable.test/graphql");
    expect(calls[0]!.headers.get("authorization")).toBe("dummy-traceable-token");
    expect(calls[0]!.headers.get("x-api-key")).toBeNull();
    expect(result.scope).toBe("DOMAIN_EVENT");
  });
});
