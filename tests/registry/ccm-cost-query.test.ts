/**
 * cost_query posts one read-only CCM GraphQL document. The scanner rejects
 * anything whose root fields cannot be named before the client is called.
 */
import { describe, it, expect, vi } from "vitest";
import { Registry } from "../../src/registry/index.js";
import { requiresConfirmation } from "../../src/registry/types.js";
import { COST_QUERY_MAX_RESPONSE_BYTES } from "../../src/registry/extractors.js";
import { assertSafeCostQuery } from "../../src/registry/toolsets/ccm-cost-query.js";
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

function makeClient(response: unknown = { data: { perspectiveGrid: { data: [] } } }) {
  const request = vi.fn().mockResolvedValue(response);
  return { client: { request, account: "test-account" } as unknown as HarnessClient, request };
}

const READ = "{ perspectiveGrid(filters: []) { data { name } } }";

describe("cost_query", () => {
  const registry = new Registry(makeConfig());

  it("is an account-scoped read that does not ask for confirmation", () => {
    const def = registry.getResource("cost_query");
    expect(def.toolset).toBe("ccm");
    expect(def.scope).toBe("account");
    expect(def.description.length).toBeLessThanOrEqual(500);
    const run = def.executeActions!.run!;
    expect(run.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
    expect(requiresConfirmation(run.operationPolicy!.risk)).toBe(false);
    expect(run.skipScopeBodyInjection).toBe(true);
    expect(run.skipDeepLink).toBe(true);
  });

  it("posts the document and drops an account id supplied in variables", async () => {
    const { client, request } = makeClient();
    const result = await registry.dispatchExecute(client, "cost_query", "run", {
      body: {
        query: READ,
        variables: { accountIdentifier: "someone-else", filters: [{ viewId: "v1" }] },
      },
    });

    expect(request).toHaveBeenCalledTimes(1);
    const call = request.mock.calls[0]![0];
    expect(call).toMatchObject({ method: "POST", path: "/ccm/api/graphql" });
    expect(call.body).toEqual({ query: READ, variables: { filters: [{ viewId: "v1" }] } });
    expect(JSON.stringify(call.body)).not.toContain("someone-else");
    expect(call.params?.accountIdentifier).toBeUndefined();
    expect(result).toEqual({ data: { perspectiveGrid: { data: [] } } });
    expect(result).not.toHaveProperty("openInHarness");
  });

  it("runs in read-only mode", async () => {
    const readOnly = new Registry(makeConfig({ HARNESS_READ_ONLY: true }));
    const { client, request } = makeClient();
    await readOnly.dispatchExecute(client, "cost_query", "run", { body: { query: READ } });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["mutation", "mutation { changeRecommendationState(recommendationId: \"1\") { id } }"],
    ["subscription", "subscription { perspectiveGrid { data { name } } }"],
    ["aliased write", "{ saved: changeRecommendationState(recommendationId: \"1\") { id } }"],
    ["introspection", "{ __schema { queryType { name } } }"],
    ["two operations", "{ perspectiveGrid { data { name } } } { ccmMetaData { version } }"],
    ["root fragment", "query { ...Fields } fragment Fields on Query { perspectiveGrid { data { name } } }"],
    ["commented mutation", "# query\nmutation { perspectiveGrid { data { name } } }"],
    [
      "write after a carriage return",
      "{ perspectiveGrid { data { name } } #\rchangeRecommendationState(recommendationId: \"1\", newState: APPLIED)\n}",
    ],
  ])("rejects %s before any request", async (_label, query) => {
    const { client, request } = makeClient();
    await expect(registry.dispatchExecute(client, "cost_query", "run", { body: { query } })).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it("points the write at the recommendation action", () => {
    expect(() => assertSafeCostQuery("{ saved: changeRecommendationState(recommendationId: \"1\") { id } }")).toThrow(
      /cost_recommendation/,
    );
    expect(() =>
      assertSafeCostQuery(
        "{ perspectiveGrid { data { name } } #\rchangeRecommendationState(recommendationId: \"1\", newState: APPLIED)\n}",
      ),
    ).toThrow(/cost_recommendation/);
  });

  it("allows a write mentioned inside a comment that ends at a carriage return", () => {
    expect(() =>
      assertSafeCostQuery("{ perspectiveGrid { data { name } } # changeRecommendationState\r\n}"),
    ).not.toThrow();
  });

  it("allows the word mutation inside a string argument", () => {
    expect(() => assertSafeCostQuery('{ perspectiveGrid(filters: [{ field: "mutation" }]) { data { name } } }')).not.toThrow();
  });

  it("allows a nested fragment under a named root field", () => {
    expect(() =>
      assertSafeCostQuery("fragment F on Row { name } query Q($id: String) { perspectiveGrid { data { ...F } } }"),
    ).not.toThrow();
  });

  it("turns an HTTP 200 GraphQL error into a tool error", async () => {
    const { client, request } = makeClient({
      data: { perspectiveGrid: null },
      errors: [{ message: "Validation error of type FieldUndefined" }],
    });
    await expect(registry.dispatchExecute(client, "cost_query", "run", { body: { query: READ } })).rejects.toThrow(
      /GraphQL query failed: Validation error/,
    );
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("rejects an oversized payload instead of returning a partial row set", async () => {
    const row = { name: "x".repeat(1000) };
    const data = { perspectiveGrid: { data: Array.from({ length: 200 }, () => row) } };
    expect(JSON.stringify({ data }).length).toBeGreaterThan(COST_QUERY_MAX_RESPONSE_BYTES);
    const { client } = makeClient({ data });
    await expect(registry.dispatchExecute(client, "cost_query", "run", { body: { query: READ } })).rejects.toThrow(
      /byte cap/,
    );
  });

  it("keeps curated cost tools ahead of cost_query for ordinary questions", () => {
    for (const [query, expected] of [
      ["breakdown", "cost_breakdown"],
      ["timeseries", "cost_timeseries"],
      ["anomaly", "cost_anomaly"],
      ["commitment", "cost_commitment"],
    ] as const) {
      const results = registry.searchResources(query).map((r) => r.type);
      expect(results[0], query).toBe(expected);
      const composed = results.indexOf("cost_query");
      if (composed !== -1) expect(results.indexOf(expected), query).toBeLessThan(composed);
    }
    expect(registry.searchResources("graphql").map((r) => r.type)[0]).toBe("cost_query");
  });
});
