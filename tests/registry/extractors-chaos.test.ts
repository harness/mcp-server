import { describe, expect, it } from "vitest";
import {
  chaosActionExtract,
  chaosApmComparatorExtract,
  chaosApmCreateExtract,
  chaosApmQueriesExtract,
  chaosApmRecommendationsExtract,
  chaosDashboardListExtract,
  chaosDRTestListExtract,
  chaosExperimentListExtract,
  chaosHarConvertExtract,
  chaosGuardConditionListExtract,
  chaosGuardRuleListExtract,
  chaosInputSetListExtract,
  chaosOnboardingListExtract,
  chaosPipelineOnboardingListExtract,
} from "../../src/registry/extractors.js";

describe("chaosHarConvertExtract", () => {
  it("decodes scriptContent into a plain-text script and drops the base64 field", () => {
    const script = "print('héllo')\n";
    expect(
      chaosHarConvertExtract({
        toolType: "Locust",
        scriptContent: Buffer.from(script, "utf8").toString("base64"),
        fileName: "recorded-flow.py",
      }),
    ).toEqual({ toolType: "Locust", fileName: "recorded-flow.py", script });
  });

  it("passes through payloads without scriptContent (e.g. error bodies)", () => {
    const err = { error: "bad har" };
    expect(chaosHarConvertExtract(err)).toBe(err);
    expect(chaosHarConvertExtract(null)).toBeNull();
  });
});

describe("chaosInputSetListExtract", () => {
  it("injects experimentId from input into each item", () => {
    const raw = { data: [{ identity: "is-1", name: "Set A" }], pagination: { totalItems: 1 } };
    expect(chaosInputSetListExtract(raw, { experiment_id: "exp-uuid" })).toEqual({
      items: [{ identity: "is-1", name: "Set A", experimentId: "exp-uuid" }],
      total: 1,
    });
  });

  it("does not overwrite an existing experimentId", () => {
    const raw = { data: [{ identity: "is-1", experimentId: "kept" }] };
    expect(chaosInputSetListExtract(raw, { experiment_id: "exp-uuid" }).items[0]).toEqual({
      identity: "is-1",
      experimentId: "kept",
    });
  });

  it("returns the page unchanged when experiment_id is absent", () => {
    const raw = { data: [{ identity: "is-1" }], pagination: { totalItems: 1 } };
    expect(chaosInputSetListExtract(raw, {})).toEqual({ items: [{ identity: "is-1" }], total: 1 });
  });

  it("handles the empty envelope", () => {
    expect(chaosInputSetListExtract({}, { experiment_id: "exp-uuid" })).toEqual({ items: [], total: 0 });
  });
});

describe("chaosExperimentListExtract", () => {
  it("mirrors experimentID to experimentId and preserves other fields", () => {
    const raw = { data: [{ experimentID: "uuid-1", name: "exp-a" }], pagination: { totalItems: 5 } };
    expect(chaosExperimentListExtract(raw)).toEqual({
      items: [{ experimentID: "uuid-1", name: "exp-a", experimentId: "uuid-1" }],
      total: 5,
    });
  });

  it("does not overwrite an existing experimentId", () => {
    const raw = { data: [{ experimentID: "uuid-1", experimentId: "kept" }] };
    expect(chaosExperimentListExtract(raw).items[0]).toEqual({ experimentID: "uuid-1", experimentId: "kept" });
  });

  it("leaves items without experimentID untouched", () => {
    const raw = { data: [{ name: "no-id" }], pagination: { totalItems: 1 } };
    expect(chaosExperimentListExtract(raw)).toEqual({ items: [{ name: "no-id" }], total: 1 });
  });

  it("handles the empty envelope", () => {
    expect(chaosExperimentListExtract({})).toEqual({ items: [], total: 0 });
    expect(chaosExperimentListExtract({ data: [] })).toEqual({ items: [], total: 0 });
  });
});

describe("chaosDRTestListExtract", () => {
  it("extracts items and total from the new {items, pagination.totalItems} envelope", () => {
    const raw = {
      items: [
        { id: "dr-1", name: "Region-A failover" },
        { id: "dr-2", name: "DB fence drill" },
      ],
      pagination: { totalItems: 27 },
    };

    expect(chaosDRTestListExtract(raw)).toEqual({
      items: [
        { id: "dr-1", name: "Region-A failover" },
        { id: "dr-2", name: "DB fence drill" },
      ],
      total: 27,
    });
  });

  it("falls back to items.length when pagination.totalItems is missing", () => {
    const raw = {
      items: [{ id: "dr-only" }],
    };
    expect(chaosDRTestListExtract(raw)).toEqual({
      items: [{ id: "dr-only" }],
      total: 1,
    });
  });

  it("returns empty items and total=0 when the envelope is empty", () => {
    expect(chaosDRTestListExtract({})).toEqual({ items: [], total: 0 });
    expect(chaosDRTestListExtract({ items: [] })).toEqual({ items: [], total: 0 });
    expect(chaosDRTestListExtract({ items: [], pagination: { totalItems: 0 } })).toEqual({
      items: [],
      total: 0,
    });
  });

  it("prefers pagination.totalItems over items.length when both are present", () => {
    const raw = {
      items: [{ id: "dr-1" }, { id: "dr-2" }],
      pagination: { totalItems: 50 },
    };
    expect(chaosDRTestListExtract(raw)).toEqual({
      items: [{ id: "dr-1" }, { id: "dr-2" }],
      total: 50,
    });
  });
});

describe("chaosGuard list extractors", () => {
  it("reads conditions and ignores a data array", () => {
    expect(chaosGuardConditionListExtract({
      data: [{ conditionId: "from-data" }],
      conditions: [{ conditionId: "c1" }],
      pagination: { totalItems: 4 },
    })).toEqual({ items: [{ conditionId: "c1" }], total: 4 });
  });

  it("reads rules", () => {
    expect(chaosGuardRuleListExtract({
      rules: [{ ruleId: "r1" }],
      pagination: { totalItems: 1 },
    })).toEqual({ items: [{ ruleId: "r1" }], total: 1 });
  });

  it("returns an empty list when the named array is missing", () => {
    expect(chaosGuardConditionListExtract({ pagination: { totalItems: 3 } })).toEqual({ items: [], total: 3 });
    expect(chaosGuardRuleListExtract({})).toEqual({ items: [], total: 0 });
  });
});

describe("chaos onboarding list extractors", () => {
  it("reads onboarding rows and total from data and page", () => {
    expect(chaosOnboardingListExtract({
      data: [{ onboardingID: "ob-1", environmentRef: "org.env" }],
      page: { totalItems: 3 },
    })).toEqual({
      items: [{ onboardingID: "ob-1", environmentRef: "org.env" }],
      total: 3,
    });
  });

  it("reads pipelineOnboardings without a data envelope", () => {
    expect(chaosPipelineOnboardingListExtract({
      data: [{ pipelineIdentity: "wrong" }],
      pipelineOnboardings: [{ pipelineIdentity: "pipe-1" }],
    })).toEqual({
      items: [{ pipelineIdentity: "pipe-1" }],
      total: 1,
    });
  });
});

describe("chaos v3 list extractors", () => {
  it("preserves dashboard counts outside the data array", () => {
    expect(chaosDashboardListExtract({
      data: [{ identity: "coverage" }],
      pagination: { totalItems: 4 },
      counts: { all: 4, favourites: 1 },
    })).toEqual({
      items: [{ identity: "coverage" }],
      total: 4,
      counts: { all: 4, favourites: 1 },
    });
  });
});

describe("chaosApmRecommendationsExtract", () => {
  it("keeps rankable fields and drops apmProbe plus label catalogues", () => {
    expect(
      chaosApmRecommendationsExtract({
        prompt: "checkout errors",
        succeeded: 1,
        failed: 0,
        results: [
          {
            index: 0,
            connectorRef: "prom",
            status: 200,
            connector: { ref: "prom", name: "Prom", type: "Prometheus", probeType: "Prometheus", url: "http://p", secret: "x" },
            probeType: "Prometheus",
            totalQueries: 80,
            rankedQueries: 3,
            recommendations: [
              {
                rank: 1,
                expression: "sum(rate(http_requests_total{code=~\"5..\"}[5m]))",
                direction: "upper",
                reason: "5xx rate",
                source: "llm",
                score: 0.9,
                apmProbe: { type: "Prometheus", prometheusProbeInputs: { query: "x" } },
                query: {
                  id: "http_requests_total",
                  name: "http_requests_total",
                  kind: "counter",
                  labels: { code: ["200", "500"] },
                  expression: "http_requests_total",
                },
              },
            ],
          },
        ],
      }),
    ).toEqual({
      prompt: "checkout errors",
      succeeded: 1,
      failed: 0,
      results: [
        {
          index: 0,
          connectorRef: "prom",
          status: 200,
          connector: { ref: "prom", name: "Prom", type: "Prometheus", probeType: "Prometheus", url: "http://p" },
          probeType: "Prometheus",
          totalQueries: 80,
          rankedQueries: 3,
          recommendations: [
            {
              rank: 1,
              expression: "sum(rate(http_requests_total{code=~\"5..\"}[5m]))",
              direction: "upper",
              score: 0.9,
              reason: "5xx rate",
              source: "llm",
              query: {
                id: "http_requests_total",
                name: "http_requests_total",
                kind: "counter",
                expression: "http_requests_total",
              },
            },
          ],
        },
      ],
    });
  });
});

describe("chaosApmQueriesExtract", () => {
  it("caps queries per connector and reports truncation", () => {
    const queries = Array.from({ length: 3 }, (_, i) => ({
      id: `m${i}`,
      name: `m${i}`,
      expression: `m${i}`,
      labels: { job: ["a"] },
    }));
    const out = chaosApmQueriesExtract(
      {
        succeeded: 1,
        failed: 0,
        results: [
          {
            index: 0,
            connectorRef: "prom",
            status: 200,
            probeType: "Prometheus",
            totalQueries: 3,
            queries,
          },
        ],
      },
      { limit: 2 },
    ) as { results: Array<{ truncated: boolean; shown: number; totalQueries: number; nextOffset?: number; queries: unknown[] }> };
    expect(out.results[0]).toMatchObject({ truncated: true, shown: 2, totalQueries: 3, nextOffset: 2 });
    expect(out.results[0]!.queries).toHaveLength(2);
    expect(out.results[0]!.queries[0]).toEqual({ id: "m0", name: "m0", expression: "m0" });
  });

  it("pages the bounded provider result without claiming catalogue completeness", () => {
    const raw = {
      succeeded: 1,
      failed: 0,
      results: [{
        index: 0,
        connectorRef: "prom",
        status: 200,
        totalQueries: 450,
        queries: Array.from({ length: 450 }, (_, i) => ({ id: `m${i}` })),
      }],
    };
    type Page = { offset: number; shown: number; truncated: boolean; nextOffset?: number; queries: Array<{ id: string }> };
    const page = (input: Record<string, unknown>): Page =>
      (chaosApmQueriesExtract(raw, input) as { results: Page[] }).results[0]!;

    const first = page({ limit: 200 });
    expect(first).toMatchObject({ offset: 0, shown: 200, truncated: true, nextOffset: 200 });
    const second = page({ body: { limit: 200, offset: first.nextOffset } });
    expect(second).toMatchObject({ offset: 200, shown: 200, truncated: true, nextOffset: 400 });
    const last = page({ body: { limit: 200, offset: second.nextOffset } });
    expect(last).toMatchObject({ totalQueries: 450, offset: 400, shown: 50, truncated: false });
    expect(last).not.toHaveProperty("nextOffset");
    expect([...first.queries, ...second.queries, ...last.queries].map((query) => query.id))
      .toEqual(Array.from({ length: 450 }, (_, i) => `m${i}`));
  });

  it("rejects negative, fractional, and non-numeric offsets", () => {
    const raw = { results: [] };
    for (const offset of [-1, 1.5, "nope", true, false, [], [1], {}]) {
      expect(() => chaosApmQueriesExtract(raw, { offset })).toThrow(/offset must be a non-negative integer/);
    }
  });
});

describe("chaosApmComparatorExtract", () => {
  it("keeps the baseline threshold and evidence without unrelated fields", () => {
    expect(chaosApmComparatorExtract({
      probeId: "checkout-availability",
      source: "baseline",
      direction: "lower",
      comparator: { type: "float", criteria: ">=", value: "0", internal: "metadata" },
      baseline: { typical: 1, envelope: 0, typicalStat: "mean", envelopeStat: "min", samples: [0, 1, 2] },
      stats: { count: 3, min: 0, max: 2, mean: 1, stdDev: 1, p1: 0, p50: 1, p99: 2, samples: [0, 1, 2] },
      fallback: "The LLM recommendation was unavailable.",
      rawResponse: { internal: "metadata" },
    })).toEqual({
      probeId: "checkout-availability",
      source: "baseline",
      direction: "lower",
      comparator: { type: "float", criteria: ">=", value: "0" },
      baseline: { typical: 1, envelope: 0, typicalStat: "mean", envelopeStat: "min" },
      stats: { count: 3, min: 0, max: 2, mean: 1, stdDev: 1, p1: 0, p50: 1, p99: 2 },
      fallback: "The LLM recommendation was unavailable.",
    });
  });

  it("does not invent comparator evidence for empty results", () => {
    expect(chaosApmComparatorExtract({})).toEqual({});
    expect(chaosApmComparatorExtract(null)).toBeNull();
  });
});

describe("chaosApmCreateExtract", () => {
  it("keeps actionable outcomes and drops bulky backend details", () => {
    const comparator = { type: "float", criteria: "<=", value: "0" };
    expect(chaosApmCreateExtract({
      created: 1,
      failed: 1,
      results: [{
        index: 0,
        status: 201,
        probe: {
          probeType: "Prometheus",
          probe: {
            probeId: "checkout-errors", name: "checkout-errors", revisionId: "rev1",
            apmProperties: { comparator, prometheusProbeInputs: { query: "up" } },
          },
          probeRequest: { probeProperties: { apmProbe: { comparator, type: "Prometheus" } } },
          comparatorSuggestion: { source: "baseline", stats: { count: 3, max: 0 }, fallback: "Advisor unavailable" },
        },
      }, { index: 1, status: 400, error: "invalid query" }],
    })).toEqual({
      created: 1,
      failed: 1,
      results: [{
        index: 0, status: 201, probeId: "checkout-errors", name: "checkout-errors", revisionId: "rev1",
        comparator,
        comparatorSuggestion: { source: "baseline", stats: { count: 3, max: 0 }, fallback: "Advisor unavailable" },
      }, { index: 1, status: 400, error: "invalid query" }],
    });

    expect(chaosApmCreateExtract({ created: 0, failed: 0, results: [] }))
      .toEqual({ created: 0, failed: 0, results: [] });
  });
});

describe("chaosActionExtract", () => {
  it("projects documented fields, drops unknown envelope keys", () => {
    const out = chaosActionExtract({
      identity: "a1", name: "A1", type: "delay", infrastructureType: "Kubernetes",
      actionProperties: { delayAction: { duration: "5s" } }, variables: [], inputs: [],
      audit: { createdBy: "x" }, isRemoved: false, recentExecutions: [],
    }) as Record<string, unknown>;
    expect(out.identity).toBe("a1");
    expect(out.actionProperties).toEqual({ delayAction: { duration: "5s" } });
    expect(out).not.toHaveProperty("audit");
    expect(out).not.toHaveProperty("isRemoved");
    expect(out).not.toHaveProperty("recentExecutions");
  });
});
