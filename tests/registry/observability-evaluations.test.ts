import { describe, expect, it, vi } from "vitest";

import type { HarnessClient } from "../../src/client/harness-client.js";
import type { Config } from "../../src/config.js";
import { Registry } from "../../src/registry/index.js";
import type { ResourceDefinition } from "../../src/registry/types.js";
import { observabilityEvaluationsToolset } from "../../src/registry/toolsets/observability-evaluations.js";

const EVAL_ID = "11111111-1111-4111-8111-111111111111";
const METRIC_SET_ID = "22222222-2222-4222-8222-222222222222";
const METRIC_ID = "33333333-3333-4333-8333-333333333333";
const TARGET_ID = "44444444-4444-4444-8444-444444444444";
const BASE = "/gateway/ai-evals/api/v1/orgs/default/projects/test-project";

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    HARNESS_MCP_MODE: "single-user",
    HARNESS_API_KEY: "pat.test",
    HARNESS_ACCOUNT_ID: "test-account",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_ORG: "default",
    HARNESS_PROJECT: "test-project",
    HARNESS_API_TIMEOUT_MS: 30000,
    HARNESS_MAX_RETRIES: 3,
    LOG_LEVEL: "info",
    HARNESS_TOOLSETS: "+observability-evaluations",
    HARNESS_MAX_BODY_SIZE_MB: 10,
    HARNESS_RATE_LIMIT_RPS: 10,
    HARNESS_READ_ONLY: false,
    HARNESS_SKIP_ELICITATION: false,
    HARNESS_AUTO_APPROVE_RISK: "none",
    HARNESS_ALLOW_HTTP: false,
    HARNESS_MCP_ALLOWED_HOSTS: undefined,
    HARNESS_MCP_AUTH_TOKEN: undefined,
    HARNESS_MCP_ALLOW_UNAUTHENTICATED_HTTP: false,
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

function makeClient(request = vi.fn().mockResolvedValue({}), stubTarget = true): HarnessClient {
  return {
    request: stubTarget
      ? (options: { method: string; path: string }) =>
        options.method === "GET" && options.path === `${BASE}/targets/${TARGET_ID}`
          ? Promise.resolve({ id: TARGET_ID })
          : request(options)
      : request,
    account: "test-account",
  } as unknown as HarnessClient;
}

function resource(): ResourceDefinition {
  const definition = observabilityEvaluationsToolset.resources.find(item => item.resourceType === "observability_eval");
  if (!definition) throw new Error("observability_eval must be registered");
  return definition;
}

function validBody() {
  return {
    name: "Production quality",
    scope: "trace",
    metric_set_id: METRIC_SET_ID,
    target_id: TARGET_ID,
    selector_filters: [{ field: "service_name", op: "eq", value: "support-agent" }],
    sampling_percentage: 25,
    enabled: true,
  };
}

function validPreflightResponses() {
  return [
    {
      entries: [{
        metric_id: METRIC_ID,
        config: { llm_config: { connector_ref: "account.openai", model: "gpt-4.1-mini" } },
      }],
    },
    { name: "Answer quality", type: "llm", kind: "geval", config: { criteria: "Helpful and correct" } },
    {
      data: {
        connector: {
          type: "OpenAI",
          harnessManaged: false,
          spec: { apiKeyRef: "account.openai-key", model: "gpt-4.1-mini" },
        },
      },
    },
  ];
}

describe("Observability Evaluations toolset", () => {
  it("is separate from the offline AI Evals toolset", () => {
    expect(observabilityEvaluationsToolset.name).toBe("observability-evaluations");
    expect(resource().toolset).toBe("observability-evaluations");
    expect(observabilityEvaluationsToolset.optIn).toBe(true);
  });

  it("exposes only configuration CRUD", () => {
    expect(Object.keys(resource().operations)).toEqual(["list", "get", "create", "update", "delete"]);
    expect(resource().executeActions).toBeUndefined();
  });

  it("routes list and get to scheduled config endpoints", () => {
    const definition = resource();
    expect(definition.identifierFields).toEqual(["eval_id"]);
    expect(definition.searchAliases).toContain("observability_evals");
    expect(definition.operations.list!.queryParams).toEqual({ page: "page", size: "limit", limit: "limit" });
    expect(definition.operations.list!.pathBuilder!({}, { HARNESS_ORG: "org", HARNESS_PROJECT: "project" }))
      .toBe("/gateway/ai-evals/api/v1/orgs/org/projects/project/online-eval-configs");
    expect(definition.operations.get!.pathBuilder!(
      { eval_id: EVAL_ID },
      { HARNESS_ORG: "org", HARNESS_PROJECT: "project" },
    )).toBe(`/gateway/ai-evals/api/v1/orgs/org/projects/project/online-eval-configs/${EVAL_ID}`);
  });

  it("discovers the public observability_eval resource through its plural alias", () => {
    const registry = new Registry(makeConfig());

    expect(registry.searchResources("observability_evals")).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: "observability_eval",
        toolset: "observability-evaluations",
      }),
    ]));
  });

  it("documents list-ID and undeployed-route recovery for reads", () => {
    const hint = resource().diagnosticHint!;

    expect(hint).toContain("harness_list");
    expect(hint).toContain("nginx 404");
  });

  it("returns eval_id instead of the backend config_id field", () => {
    const definition = resource();
    const response = { config_id: EVAL_ID, name: "Production quality" };

    expect(definition.operations.get!.responseExtractor!(response)).toEqual({
      eval_id: EVAL_ID,
      name: "Production quality",
    });
    expect(definition.operations.list!.responseExtractor!({
      data: [response],
      total_elements: 1,
    })).toEqual({
      items: [{ eval_id: EVAL_ID, name: "Production quality" }],
      total: 1,
    });
  });

  it("dispatches list, get, and delete using public eval IDs", async () => {
    const request = vi.fn().mockResolvedValue({ data: [] });
    const registry = new Registry(makeConfig());

    await registry.dispatch(makeClient(request), "observability_eval", "list", { page: 2, size: 25 });
    await registry.dispatch(makeClient(request), "observability_eval", "get", { eval_id: EVAL_ID });
    await registry.dispatch(makeClient(request), "observability_eval", "delete", { eval_id: EVAL_ID });

    expect(request).toHaveBeenNthCalledWith(1, expect.objectContaining({
      method: "GET",
      path: "/gateway/ai-evals/api/v1/orgs/default/projects/test-project/online-eval-configs",
      params: { page: 2, limit: 25 },
    }));
    for (const call of [2, 3]) {
      expect(request).toHaveBeenNthCalledWith(call, expect.objectContaining({
        path: `/gateway/ai-evals/api/v1/orgs/default/projects/test-project/online-eval-configs/${EVAL_ID}`,
      }));
    }
    expect(request).toHaveBeenNthCalledWith(2, expect.objectContaining({ method: "GET" }));
    expect(request).toHaveBeenNthCalledWith(3, expect.objectContaining({ method: "DELETE" }));
  });

  it("marks disable as an update and deletion as destructive", () => {
    expect(resource().operations.update!.operationPolicy).toMatchObject({ risk: "low_write", retryPolicy: "do_not_retry" });
    expect(resource().operations.delete!.operationPolicy).toMatchObject({ risk: "destructive", retryPolicy: "do_not_retry" });
    expect(resource().operations.update!.bodySchema!.fields.find(field => field.name === "enabled")?.description)
      .toContain("Set false to disable");
  });

  it("validates a direct LLM judge before creating a config", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(validPreflightResponses()[0])
      .mockResolvedValueOnce(validPreflightResponses()[1])
      .mockResolvedValueOnce(validPreflightResponses()[2])
      .mockResolvedValueOnce({ eval_id: EVAL_ID });
    const registry = new Registry(makeConfig());

    await registry.dispatch(makeClient(request), "observability_eval", "create", { body: validBody() });

    expect(request).toHaveBeenNthCalledWith(1, expect.objectContaining({
      method: "GET",
      path: `/gateway/ai-evals/api/v1/orgs/default/projects/test-project/metric-sets/${METRIC_SET_ID}`,
      headerBasedScoping: true,
    }));
    expect(request).toHaveBeenNthCalledWith(2, expect.objectContaining({
      method: "GET",
      path: `/gateway/ai-evals/api/v1/orgs/default/projects/test-project/metrics/${METRIC_ID}`,
      headerBasedScoping: true,
    }));
    expect(request).toHaveBeenNthCalledWith(3, expect.objectContaining({
      method: "GET",
      path: "/ng/api/connectors/account.openai",
      params: {},
    }));
    expect(request).toHaveBeenNthCalledWith(4, expect.objectContaining({
      method: "POST",
      path: "/gateway/ai-evals/api/v1/orgs/default/projects/test-project/online-eval-configs",
      body: validBody(),
    }));
  });

  it("validates direct judges with an explicit observability-only allowlist", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(validPreflightResponses()[0])
      .mockResolvedValueOnce(validPreflightResponses()[1])
      .mockResolvedValueOnce(validPreflightResponses()[2])
      .mockResolvedValueOnce({ eval_id: EVAL_ID });
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "observability-evaluations" }));

    await registry.dispatch(makeClient(request), "observability_eval", "create", { body: validBody() });

    expect(request).toHaveBeenCalledTimes(4);
    expect(request).toHaveBeenNthCalledWith(3, expect.objectContaining({
      path: "/ng/api/connectors/account.openai",
      params: {},
    }));
  });

  it("accepts a metric-set judge_llm_connector_ref", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({
        judge_llm_connector_ref: "account.openai",
        entries: [{ metric_id: METRIC_ID }],
      })
      .mockResolvedValueOnce({ name: "Answer quality", type: "llm", kind: "geval", config: { criteria: "Helpful and correct" } })
      .mockResolvedValueOnce(validPreflightResponses()[2])
      .mockResolvedValueOnce({ eval_id: EVAL_ID });
    const registry = new Registry(makeConfig());

    await registry.dispatch(makeClient(request), "observability_eval", "create", { body: validBody() });

    expect(request).toHaveBeenNthCalledWith(3, expect.objectContaining({
      method: "GET",
      path: "/ng/api/connectors/account.openai",
      params: {},
    }));
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ method: "POST" }));
  });

  it("rejects an incomplete entry judge instead of falling back to the metric-set connector", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({
        judge_llm_connector_ref: "account.openai",
        entries: [{ metric_id: METRIC_ID, config: { llm_config: { model: "gpt-4.1-mini" } } }],
      })
      .mockResolvedValueOnce({ name: "Answer quality", type: "llm", kind: "geval", config: { criteria: "Helpful and correct" } });
    const registry = new Registry(makeConfig());

    await expect(registry.dispatch(makeClient(request), "observability_eval", "create", {
      body: validBody(),
    })).rejects.toThrow(/requires judge_llm_config.connector_ref/);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("preserves an org-scoped judge connector reference", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({
        judge_llm_connector_ref: "org.openai",
        entries: [{ metric_id: METRIC_ID }],
      })
      .mockResolvedValueOnce({ name: "Answer quality", type: "llm", kind: "geval", config: { criteria: "Helpful and correct" } })
      .mockResolvedValueOnce(validPreflightResponses()[2])
      .mockResolvedValueOnce({ eval_id: EVAL_ID });
    const registry = new Registry(makeConfig());

    await registry.dispatch(makeClient(request), "observability_eval", "create", { body: validBody() });

    expect(request).toHaveBeenNthCalledWith(3, expect.objectContaining({
      method: "GET",
      path: "/ng/api/connectors/org.openai",
      params: { orgIdentifier: "default" },
    }));
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ method: "POST" }));
  });

  it("preserves a project-scoped judge connector reference", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({
        judge_llm_connector_ref: "project.openai",
        entries: [{ metric_id: METRIC_ID }],
      })
      .mockResolvedValueOnce({ name: "Answer quality", type: "llm", kind: "geval", config: { criteria: "Helpful and correct" } })
      .mockResolvedValueOnce(validPreflightResponses()[2])
      .mockResolvedValueOnce({ eval_id: EVAL_ID });
    const registry = new Registry(makeConfig());

    await registry.dispatch(makeClient(request), "observability_eval", "create", { body: validBody() });

    expect(request).toHaveBeenNthCalledWith(3, expect.objectContaining({
      method: "GET",
      path: "/ng/api/connectors/project.openai",
      params: { orgIdentifier: "default", projectIdentifier: "test-project" },
    }));
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ method: "POST" }));
  });

  it("allows omitted selector and sampling fields to use their documented defaults", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(validPreflightResponses()[0])
      .mockResolvedValueOnce(validPreflightResponses()[1])
      .mockResolvedValueOnce(validPreflightResponses()[2])
      .mockResolvedValueOnce({ eval_id: EVAL_ID });
    const registry = new Registry(makeConfig());
    const { selector_filters: _selectors, sampling_percentage: _sampling, ...body } = validBody();

    await registry.dispatch(makeClient(request), "observability_eval", "create", { body });

    expect(request).toHaveBeenCalledTimes(4);
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "POST",
      body,
    }));
  });

  it("allows a config to be disabled even if it was created before strict validation", async () => {
    const request = vi.fn().mockResolvedValue({ message: "disabled" });
    const registry = new Registry(makeConfig());

    await registry.dispatch(makeClient(request), "observability_eval", "update", {
      eval_id: EVAL_ID,
      body: { enabled: false },
    });

    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "PATCH",
      path: `/gateway/ai-evals/api/v1/orgs/default/projects/test-project/online-eval-configs/${EVAL_ID}`,
      body: { enabled: false },
    }));
  });

  it("validates the merged rule before a material update", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({
        ...validBody(),
        eval_id: EVAL_ID,
        active_version: 1,
      })
      .mockResolvedValueOnce(validPreflightResponses()[0])
      .mockResolvedValueOnce(validPreflightResponses()[1])
      .mockResolvedValueOnce(validPreflightResponses()[2])
      .mockResolvedValueOnce({ eval_id: EVAL_ID, active_version: 2 });
    const registry = new Registry(makeConfig());

    await registry.dispatch(makeClient(request), "observability_eval", "update", {
      eval_id: EVAL_ID,
      body: { sampling_percentage: 50 },
    });

    expect(request).toHaveBeenNthCalledWith(1, expect.objectContaining({
      method: "GET",
      path: `/gateway/ai-evals/api/v1/orgs/default/projects/test-project/online-eval-configs/${EVAL_ID}`,
    }));
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "PATCH",
      path: `/gateway/ai-evals/api/v1/orgs/default/projects/test-project/online-eval-configs/${EVAL_ID}`,
      body: { sampling_percentage: 50 },
      retryPolicy: "do_not_retry",
    }));
  });

  it("preserves zero sampling and zero budget on Trace and validates the target", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({ id: TARGET_ID })
      .mockResolvedValueOnce({ entries: [{ metric_id: METRIC_ID }] })
      .mockResolvedValueOnce({ name: "Latency", type: "heuristic", kind: "latency" })
      .mockResolvedValueOnce({ config_id: EVAL_ID });
    const registry = new Registry(makeConfig());
    const body = { ...validBody(), sampling_percentage: 0, cost_limit_usd: 0 };

    await registry.dispatch(makeClient(request, false), "observability_eval", "create", { body });

    expect(request).toHaveBeenNthCalledWith(1, expect.objectContaining({ method: "GET", path: `${BASE}/targets/${TARGET_ID}` }));
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ method: "POST", body }));
  });

  it("persists Group policy and clears a Trace budget without dropping false or null", async () => {
    const metricSet = { entries: [{ metric_id: METRIC_ID }] };
    const groupMetric = { name: "Turn latency", type: "heuristic", kind: "turn_latency" };
    const traceMetric = { name: "Latency", type: "heuristic", kind: "latency" };
    const request = vi.fn()
      .mockResolvedValueOnce(metricSet).mockResolvedValueOnce(groupMetric).mockResolvedValueOnce({ config_id: EVAL_ID })
      .mockResolvedValueOnce({ ...validBody(), cost_limit_usd: 0 })
      .mockResolvedValueOnce(metricSet).mockResolvedValueOnce(traceMetric).mockResolvedValueOnce({ config_id: EVAL_ID });
    const registry = new Registry(makeConfig());
    const client = makeClient(request);
    const body = { ...validBody(), scope: "group", group_selector: "attributes.session.id", min_traces: 2, max_traces: 8, idle_timeout_seconds: 60, rescore_on_new_activity: false };
    await registry.dispatch(client, "observability_eval", "create", { body });
    await registry.dispatch(client, "observability_eval", "update", { eval_id: EVAL_ID, body: { cost_limit_usd: null } });
    expect(request).toHaveBeenNthCalledWith(3, expect.objectContaining({ method: "POST", body }));
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ method: "PATCH", body: { cost_limit_usd: null } }));
  });

  it.each([
    [{ scope: "group" }, /group_selector is required/],
    [{ scope: "group", group_selector: "session_id", cost_limit_usd: 0 }, /only supported for Trace/],
    [{ group_selector: "session_id" }, /Group policy fields require/],
    [{ target_id: undefined }, /target_id must be/],
    [{ sampling_percentage: -1 }, /sampling_percentage must be/],
  ] as const)("rejects invalid config fields %j before a request", async (overrides, error) => {
    const request = vi.fn();
    await expect(new Registry(makeConfig()).dispatch(makeClient(request), "observability_eval", "create", {
      body: { ...validBody(), ...overrides },
    })).rejects.toThrow(error);
    expect(request).not.toHaveBeenCalled();
  });

  it("does not resolve an LLM judge for a Group config", async () => {
    const [set, metric] = validPreflightResponses();
    const request = vi.fn().mockResolvedValueOnce(set).mockResolvedValueOnce(metric);
    await expect(new Registry(makeConfig()).dispatch(makeClient(request), "observability_eval", "create", {
      body: { ...validBody(), scope: "group", group_selector: "attributes.session.id" },
    })).rejects.toThrow(/scheduled scorer does not support for Group/);
    expect(request.mock.calls.map(([options]) => options.method)).toEqual(["GET", "GET"]);
  });

  it("rejects immutable scope and target changes and directs Git-owned changes to Git", async () => {
    const request = vi.fn().mockResolvedValueOnce(validBody()).mockResolvedValueOnce({ ...validBody(), source_kind: "git" });
    const registry = new Registry(makeConfig());
    const client = makeClient(request);
    for (const [body, error] of [
      [{ scope: "group" }, /scope is immutable/],
      [{ target_id: METRIC_ID }, /target_id is immutable/],
      [{ name: "new name" }, /Git-owned/],
    ] as const) {
      await expect(registry.dispatch(client, "observability_eval", "update", { eval_id: EVAL_ID, body })).rejects.toThrow(error);
    }
    expect(request.mock.calls.map(([options]) => options.method)).toEqual(["GET", "GET"]);
  });

  it("lists and gets scoring runs without exposing worker reporting or recovery", async () => {
    const run = { run_id: "job-1:trace", status: "MERGED", message: "worker detail" };
    const request = vi.fn().mockResolvedValueOnce({ data: [run], total_elements: 6 }).mockResolvedValueOnce(run);
    const registry = new Registry(makeConfig());
    const client = makeClient(request);
    const type = "observability_eval_run";
    const path = "/gateway/ai-evals/api/v1/accounts/test-account/orgs/default/projects/test-project/online-eval-runs";
    const list = await registry.dispatch(client, type, "list", { page: 1, size: 3, deployment_scope: "prod", account_id: "other" });
    expect(list).toEqual({ items: [{ id: run.run_id, run_id: run.run_id, status: "MERGED" }], total: 6 });
    expect(await registry.dispatch(client, type, "get", { run_id: run.run_id })).toEqual({ run_id: run.run_id, status: "MERGED" });
    await expect(registry.dispatch(client, type, "get", { run_id: "watermark" })).rejects.toThrow(/watermark is not a run/);
    expect(Object.keys(registry.getResource(type).operations)).toEqual(["list", "get"]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenNthCalledWith(1, expect.objectContaining({ method: "GET", path, params: { page: 1, limit: 3, scope: "prod" } }));
    expect(request).toHaveBeenNthCalledWith(2, expect.objectContaining({ method: "GET", path: `${path}/job-1%3Atrace` }));
  });

  it("rejects span scope before a create request", async () => {
    const request = vi.fn();
    const registry = new Registry(makeConfig());

    await expect(registry.dispatch(makeClient(request), "observability_eval", "create", {
      body: { ...validBody(), scope: "span" },
    })).rejects.toThrow(/scope must be 'trace' or 'group'/);
    expect(request).not.toHaveBeenCalled();
  });

  it("rejects an unsupported metric type before writing the config", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({ entries: [{ metric_id: METRIC_ID }] })
      .mockResolvedValueOnce({ name: "Embedding similarity", type: "embedding", kind: "embedding_similarity" });
    const registry = new Registry(makeConfig());

    await expect(registry.dispatch(makeClient(request), "observability_eval", "create", {
      body: validBody(),
    })).rejects.toThrow(/cannot be positively validated/);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("rejects a Harness-managed LLM judge that the scheduled snapshot omits", async () => {
    const responses = validPreflightResponses();
    const request = vi.fn()
      .mockResolvedValueOnce(responses[0])
      .mockResolvedValueOnce(responses[1])
      .mockResolvedValueOnce({ data: { connector: { type: "OpenAI", harnessManaged: true } } });
    const registry = new Registry(makeConfig());

    await expect(registry.dispatch(makeClient(request), "observability_eval", "create", {
      body: validBody(),
    })).rejects.toThrow(/scheduled scorer does not resolve/);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("rejects a direct LLM judge without a secret reference", async () => {
    const responses = validPreflightResponses();
    const request = vi.fn()
      .mockResolvedValueOnce(responses[0])
      .mockResolvedValueOnce(responses[1])
      .mockResolvedValueOnce({ data: { connector: { type: "OpenAI", harnessManaged: false, spec: { model: "gpt-4.1-mini" } } } });
    const registry = new Registry(makeConfig());

    await expect(registry.dispatch(makeClient(request), "observability_eval", "create", {
      body: validBody(),
    })).rejects.toThrow(/no supported API-key secret reference/);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("rejects a direct LLM judge without an effective model", async () => {
    const responses = validPreflightResponses();
    const request = vi.fn()
      .mockResolvedValueOnce({
        entries: [{ metric_id: METRIC_ID, config: { llm_config: { connector_ref: "account.openai" } } }],
      })
      .mockResolvedValueOnce(responses[1])
      .mockResolvedValueOnce({ data: { connector: { type: "OpenAI", harnessManaged: false, spec: { apiKeyRef: "account.openai-key" } } } });
    const registry = new Registry(makeConfig());

    await expect(registry.dispatch(makeClient(request), "observability_eval", "create", {
      body: validBody(),
    })).rejects.toThrow(/requires a non-empty model/);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("rejects invalid public eval_id values before building read or delete paths", async () => {
    const request = vi.fn();
    const registry = new Registry(makeConfig());

    await expect(registry.dispatch(makeClient(request), "observability_eval", "get", {
      eval_id: "../metric-sets",
    })).rejects.toThrow(
      "eval_id must be the id or uuid from harness_list for this AI Evals resource, not its identifier or name.",
    );
    await expect(registry.dispatch(makeClient(request), "observability_eval", "delete", {
      eval_id: "../metric-sets",
    })).rejects.toThrow(
      "eval_id must be the id or uuid from harness_list for this AI Evals resource, not its identifier or name.",
    );

    expect(request).not.toHaveBeenCalled();
  });

  it.each(["get", "update", "delete"] as const)(
    "rejects invalid eval_id values while constructing %s paths",
    (operation) => {
      const pathBuilder = resource().operations[operation]!.pathBuilder!;

      expect(() => pathBuilder(
        { eval_id: "display-name" },
        { HARNESS_ORG: "org", HARNESS_PROJECT: "project" },
      )).toThrow(
        "eval_id must be the id or uuid from harness_list for this AI Evals resource, not its identifier or name.",
      );
    },
  );
});
