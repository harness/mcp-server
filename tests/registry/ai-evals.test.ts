/**
 * Unit tests for AI Evals toolset:
 * - Pagination mapping (size → limit)
 * - Resource presence and removed internal ops
 * - New online_eval resource
 * - Filter queryParams correctness
 * - diagnosticHint presence on key entities
 */
import { describe, it, expect, vi } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import type { Config } from "../../src/config.js";
import { createHarnessServer } from "../../src/index.js";
import type { HarnessClient } from "../../src/client/harness-client.js";
import { Registry } from "../../src/registry/index.js";
import { aiEvalsToolset } from "../../src/registry/toolsets/ai-evals.js";
import { aiEvalsDataArrayExtract, aiEvalsListExtract, aiEvalsArrayExtract, aiEvalsRedactedExtract, aiEvalsTraceExtract } from "../../src/registry/extractors.js";
import type { ResourceDefinition } from "../../src/registry/types.js";
import { compactItems } from "../../src/utils/compact.js";

const DATASET_ID = "11111111-1111-4111-8111-111111111111";
const EVAL_ID = "22222222-2222-4222-8222-222222222222";
const METRIC_ID = "33333333-3333-4333-8333-333333333333";
const ANNOTATION_ID = "44444444-4444-4444-8444-444444444444";
const RUN_ID = "55555555-5555-4555-8555-555555555555";
const SUITE_RUN_ID = "66666666-6666-4666-8666-666666666666";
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
    HARNESS_TOOLSETS: "+ai-evals",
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

function makeClient(requestFn?: (...args: unknown[]) => unknown): HarnessClient {
  return {
    request: requestFn ?? vi.fn().mockResolvedValue({}),
    account: "test-account",
  } as unknown as HarnessClient;
}

/** Helper: find a resource definition by resourceType */
function findResource(type: string): ResourceDefinition {
  const res = aiEvalsToolset.resources.find((r) => r.resourceType === type);
  if (!res) throw new Error(`Resource type "${type}" not found in aiEvalsToolset`);
  return res;
}

function fieldNames(fields: { name: string }[]): string[] {
  return fields.map((field) => field.name);
}

describe("AI Evals routing through MCP", () => {
  it.each([
    ...[
      "qa.harness.io", "harness0.harness.io", "app.harness.io", "app3.harness.io", "accounts.harness.io",
      ...Array.from({ length: 11 }, (_, n) => `prod${n}.harness.io`),
    ].map(host => [`https://${host}`, `https://${host}/gateway`] as const),
    ["https://qa.harness.io/prod1", "https://qa.harness.io/prod1"],
    ["https://app.harness.io/gratis", "https://app.harness.io/gratis"],
    ["https://harness0.harness.io/gateway/", "https://harness0.harness.io/gateway"],
  ])("uses the configured base URL %s for both toolsets and preflight reads", async (baseUrl, apiBase) => {
    const config = makeConfig({
      HARNESS_BASE_URL: baseUrl,
      HARNESS_TOOLSETS: "ai-evals,observability-evaluations",
      HARNESS_AUTO_APPROVE_RISK: "destructive",
      HARNESS_RATE_LIMIT_RPS: 100,
    });
    const setId = DATASET_ID;
    const entryId = EVAL_ID;
    const entry = { id: entryId, metric_set_id: setId, metric_id: METRIC_ID };
    const root = `${apiBase}/ai-evals/api/v1/orgs/explicit-org/projects/explicit-project`;
    const setUrl = `${root}/metric-sets/${setId}`;
    const entryUrl = `${setUrl}/entries/${entryId}`;
    const scope = { org_id: "explicit-org", project_id: "explicit-project" };
    const aiConfig = { id: RUN_ID, name: "Production", stale: false };
    const scoringRun = { run_id: "scoring-1", status: "MERGED" };
    const runsPath = `${apiBase}/ai-evals/api/v1/accounts/test-account/orgs/explicit-org/projects/explicit-project/online-eval-runs`;
    const configPath = `${root}/targets/${EVAL_ID}/ai-configs`;
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(Response.json([entry]))
      .mockResolvedValueOnce(Response.json({ data: [], total_elements: 0 }))
      .mockResolvedValueOnce(Response.json({ fme_reachable: false, data: [aiConfig] }))
      .mockResolvedValueOnce(Response.json(aiConfig))
      .mockResolvedValueOnce(Response.json({ data: [scoringRun], total_elements: 1 }))
      .mockResolvedValueOnce(Response.json(scoringRun))
      .mockResolvedValueOnce(Response.json({ entries: [entry] }))
      .mockResolvedValueOnce(Response.json({ type: "heuristic" }))
      .mockResolvedValueOnce(Response.json({ ...entry, threshold: 0.5 }))
      .mockResolvedValueOnce(Response.json({ message: "Metric removed from set successfully" }))
      .mockResolvedValueOnce(Response.json(aiConfig));
    vi.stubGlobal("fetch", fetchMock);
    const { server } = createHarnessServer(config);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "ai-evals-routes-test", version: "1.0.0" });

    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const list = await client.callTool({ name: "harness_list", arguments: {
        ...scope, resource_type: "eval_metric_set_entry", filters: { set_id: setId },
      } });
      expect(list.isError).not.toBe(true);
      expect(list.structuredContent).toMatchObject({ items: [entry] });
      const listedEntry = (list.structuredContent as { items: typeof entry[] }).items[0]!;
      const observability = await client.callTool({ name: "harness_list", arguments: {
        ...scope, resource_type: "observability_eval",
      } });
      expect(observability.isError).not.toBe(true);
      const callsBeforeActive = fetchMock.mock.calls.length;
      const active = await client.callTool({ name: "harness_get", arguments: {
        ...scope, resource_type: "observability_eval", resource_id: "active",
      } });
      expect(active.isError).toBe(true);
      expect(active.content).toContainEqual(expect.objectContaining({ text: expect.stringContaining("eval_id must be the id or uuid") }));
      expect(fetchMock).toHaveBeenCalledTimes(callsBeforeActive);
      const configs = await client.callTool({ name: "harness_list", arguments: {
        ...scope, resource_type: "eval_target_ai_config", filters: { target_id: EVAL_ID },
      } });
      expect(configs.structuredContent).toMatchObject({ fme_reachable: false, items: [aiConfig] });
      const configId = (configs.structuredContent as { items: typeof aiConfig[] }).items[0]!.id;
      const configResult = await client.callTool({ name: "harness_get", arguments: {
        ...scope, resource_type: "eval_target_ai_config", resource_id: configId, params: { target_id: EVAL_ID },
      } });
      expect(configResult.structuredContent).toMatchObject(aiConfig);
      const runs = await client.callTool({ name: "harness_list", arguments: { ...scope, resource_type: "observability_eval_run" } });
      expect(runs.structuredContent).toMatchObject({ items: [{ ...scoringRun, id: scoringRun.run_id }] });
      const runId = (runs.structuredContent as { items: { id: string }[] }).items[0]!.id;
      const runResult = await client.callTool({ name: "harness_get", arguments: {
        ...scope, resource_type: "observability_eval_run", resource_id: runId,
      } });
      expect(runResult.structuredContent).toMatchObject(scoringRun);

      const args = { ...scope, resource_type: "eval_metric_set_entry", resource_id: listedEntry.id, params: { set_id: setId } };
      const update = await client.callTool({ name: "harness_update", arguments: { ...args, body: { threshold: 0.5 } } });
      expect(update.isError).not.toBe(true);
      const deletion = await client.callTool({ name: "harness_delete", arguments: args });
      expect(deletion.isError).not.toBe(true);
      const variation = await client.callTool({ name: "harness_execute", arguments: {
        ...scope, resource_type: "eval_target_ai_config", resource_id: configId, action: "set_default_variation",
        params: { target_id: EVAL_ID }, body: { variation_name: "control" },
      } });
      expect(variation.structuredContent).toMatchObject(aiConfig);

      expect(fetchMock.mock.calls.map(([url, init]) => {
        const { origin, pathname } = new URL(url);
        return [init.method, origin + pathname];
      })).toEqual([
        ["GET", `${setUrl}/metrics`],
        ["GET", `${root}/online-eval-configs`],
        ["GET", configPath],
        ["GET", `${configPath}/${RUN_ID}`],
        ["GET", runsPath],
        ["GET", `${runsPath}/${scoringRun.run_id}`],
        ["GET", setUrl],
        ["GET", `${root}/metrics/${METRIC_ID}`],
        ["PATCH", entryUrl],
        ["DELETE", entryUrl],
        ["PUT", `${configPath}/${RUN_ID}/default-variation`],
      ]);
      for (const [url, init] of fetchMock.mock.calls) {
        expect(new Headers(init.headers).get("Harness-Account")).toBe("test-account");
        expect(new URL(url).searchParams.has("accountIdentifier")).toBe(false);
      }
    } finally {
      await client.close();
      await server.close();
      vi.unstubAllGlobals();
    }
  });
});

// ─── Pagination mapping ─────────────────────────────────────────────────────

describe("AI Evals pagination mapping", () => {
  it("dataset list sends size as limit query param", () => {
    const res = findResource("eval_dataset");
    const listOp = res.operations.list!;
    expect(listOp.queryParams).toHaveProperty("size", "limit");
    expect(listOp.queryParams).toHaveProperty("page", "page");
  });

  it("eval_run list sends size as limit query param", () => {
    const res = findResource("eval_run");
    const listOp = res.operations.list!;
    expect(listOp.queryParams).toHaveProperty("size", "limit");
  });
});

// ─── Path-scoped writes ─────────────────────────────────────────────────────

describe("AI Evals path-scoped write bodies", () => {
  it("keeps project-owned AI Evals resources project-scoped and avoids redundant body scope injection flags", () => {
    const redundant: string[] = [];

    // This toolset owns project resources: configuration, scores, failures, and
    // the ad-hoc trace-evaluation write. Prompt Registry stays project-scoped.
    // Account-only trace viewing/querying must be a separate resource/toolset.
    for (const resource of aiEvalsToolset.resources) {
      expect(resource.scope).toBe("project");
      expect(resource.scopeOptional).toBe(true);
      expect(resource.headerBasedScoping).toBe(true);
      for (const [operation, spec] of Object.entries(resource.operations)) {
        if (spec?.skipScopeBodyInjection) {
          redundant.push(`${resource.resourceType}.${operation}`);
        }
      }
      for (const [action, spec] of Object.entries(resource.executeActions ?? {})) {
        if (spec.skipScopeBodyInjection) {
          redundant.push(`${resource.resourceType}.${action}`);
        }
      }
    }

    expect(redundant).toEqual([]);
  });

  it.each([
    { HARNESS_ORG: undefined },
    { HARNESS_PROJECT: undefined },
  ])("fails before requesting a project resource when either scope component is unavailable", async overrides => {
    const registry = new Registry(makeConfig(overrides));
    const request = vi.fn();

    await expect(registry.dispatch(makeClient(request), "eval_prompt", "list", {})).rejects.toThrow(
      "AI Evals requires org and project",
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("uses only the explicit project scope in Prompt Registry routes", async () => {
    const registry = new Registry(makeConfig());
    const request = vi.fn().mockResolvedValue({ data: [], total_elements: 0 });

    await registry.dispatch(makeClient(request), "eval_prompt", "list", {
      org_id: "isolated-org",
      project_id: "isolated-project",
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/gateway/ai-evals/api/v1/orgs/isolated-org/projects/isolated-project/registry/prompts",
      headerBasedScoping: true,
    }));
  });

  it("dataset create does not inject NG scope fields into the API body", async () => {
    const registry = new Registry(makeConfig());
    const mockRequest = vi.fn().mockResolvedValue({ id: "dataset-1" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "eval_dataset", "create", {
      org_id: "myorg",
      project_id: "myproj",
      body: {
        name: "Golden Dataset",
        identifier: "golden_dataset",
      },
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/gateway/ai-evals/api/v1/orgs/myorg/projects/myproj/dataset");
    expect(call.body).toEqual({
      name: "Golden Dataset",
      identifier: "golden_dataset",
    });
    expect(call.body).not.toHaveProperty("orgIdentifier");
    expect(call.body).not.toHaveProperty("projectIdentifier");
  });
});

// ─── Internal ops removed ───────────────────────────────────────────────────

describe("AI Evals internal ops removed", () => {
  it("eval_run has no create operation", () => {
    const res = findResource("eval_run");
    expect(res.operations.create).toBeUndefined();
  });

  it("eval_run has no update operation", () => {
    const res = findResource("eval_run");
    expect(res.operations.update).toBeUndefined();
  });

  it("eval_run has no post_scores execute action", () => {
    const res = findResource("eval_run");
    expect(res.executeActions?.post_scores).toBeUndefined();
  });

  it("eval_run_item has no append_items execute action", () => {
    const res = findResource("eval_run_item");
    expect(res.executeActions).toBeUndefined();
  });

  it("eval_run retains list, get, compare, rescore", () => {
    const res = findResource("eval_run");
    expect(res.operations.list).toBeDefined();
    expect(res.operations.get).toBeDefined();
    expect(res.executeActions?.compare).toBeDefined();
    expect(res.executeActions?.rescore).toBeDefined();
  });
});

// ─── online_eval resource ───────────────────────────────────────────────────

describe("AI Evals online_eval resource", () => {
  it("exists in the toolset", () => {
    expect(() => findResource("online_eval")).not.toThrow();
  });

  it("has evaluate execute action with POST method", () => {
    const res = findResource("online_eval");
    const action = res.executeActions?.evaluate;
    expect(action).toBeDefined();
    expect(action!.method).toBe("POST");
  });

  it("evaluate path includes trace_id", () => {
    const res = findResource("online_eval");
    const action = res.executeActions!.evaluate;
    const path = action.pathBuilder!(
      { trace_id: "abc123", org_id: "myorg", project_id: "myproj" },
      { HARNESS_ORG: "", HARNESS_PROJECT: "" },
    );
    expect(path).toContain("/traces/abc123/evaluate");
  });

  it("has diagnosticHint", () => {
    const res = findResource("online_eval");
    expect(res.diagnosticHint).toBeDefined();
    expect(res.diagnosticHint).toContain("trace");
  });

  it("evaluate schema prefers judge_llm_config and retains its deprecated connector alias", () => {
    const res = findResource("online_eval");
    const action = res.executeActions!.evaluate;
    const fields = action.bodySchema!.fields;
    const fieldNames = fields.map((field) => field.name);

    expect(fieldNames).toContain("metric_set_id");
    expect(fieldNames).toContain("judge_llm_config");
    expect(fieldNames).toContain("judge_model_id");
    expect(fieldNames).toContain("judge_llm_connector_ref");
    expect(fieldNames).not.toContain("metric_ids");
    expect(fields.find((field) => field.name === "judge_llm_config")).toMatchObject({ type: "object" });
    expect(fields.find((field) => field.name === "judge_model_id")?.description).toContain("DEPRECATED");
    expect(fields.find((field) => field.name === "judge_llm_connector_ref")?.description).toContain("DEPRECATED");
  });

  it("evaluate metadata no longer references metric_ids", () => {
    const res = findResource("online_eval");
    const action = res.executeActions!.evaluate;
    const metadataText = JSON.stringify({
      diagnosticHint: res.diagnosticHint,
      relatedResources: res.relatedResources,
      actionDescription: action.actionDescription,
      bodySchema: action.bodySchema,
    });

    expect(metadataText).toContain("metric_set_id");
    expect(metadataText).toContain("eval_metric_set");
    expect(metadataText).not.toContain("metric_ids");
  });

  it("preserves key/value pairs in redacted and trace responses", () => {
    const input = { key: "customer_id", value: "user-123", nested: [{ key: "plan", value: "pro" }] };
    expect(aiEvalsRedactedExtract(input)).toEqual(input);
    expect(aiEvalsTraceExtract(input)).toEqual(input);
  });

  it("redacts credentials and bounds large trace values", () => {
    const extract = findResource("online_eval").executeActions!.evaluate.responseExtractor!;
    const signedUrl = "https://storage.example/trace.zip?X-Goog-Signature=signed-secret&X-Goog-Expires=300";
    const result = extract({
      trace_metadata: {
        authorization: "Bearer credential",
        signed_url: signedUrl,
        trajectory: "x".repeat(4_001),
        spans: Array.from({ length: 101 }, (_, index) => ({ index })),
        deep: {
          nested: {
            nested: {
              nested: {
                nested: {
                  nested: {
                    nested: { payload: "y".repeat(4_001) },
                  },
                },
              },
            },
          },
        },
      },
    }) as {
      trace_metadata: {
        authorization: string;
        signed_url: string;
        trajectory: string;
        spans: Array<{ index: number } | { mcp_truncated: boolean; mcp_original_count: number }>;
        deep: { nested: { nested: { nested: { nested: { nested: { nested: { payload: string } } } } } } };
      };
    };

    expect(result.trace_metadata.authorization).toBe("[REDACTED]");
    expect(result.trace_metadata.signed_url).toBe(signedUrl);
    expect(result.trace_metadata.trajectory).toHaveLength(4_000);
    expect(result.trace_metadata.trajectory.endsWith("… [TRUNCATED]")).toBe(true);
    expect(result.trace_metadata.spans.at(-1)).toEqual({ mcp_truncated: true, mcp_original_count: 101 });
    expect(result.trace_metadata.deep.nested.nested.nested.nested.nested.nested.payload
      .endsWith("… [TRUNCATED]")).toBe(true);
  });

  it("evaluate dispatch sends metric_set_id and judge_llm_connector_ref in the API body", async () => {
    const registry = new Registry(makeConfig());
    const mockRequest = vi.fn().mockResolvedValue({ id: "annotation-1" });
    const client = makeClient(mockRequest);

    await registry.dispatchExecute(client, "online_eval", "evaluate", {
      org_id: "myorg",
      project_id: "myproj",
      trace_id: "trace-123",
      body: {
        span_id: "span-456",
        metric_set_id: "metric-set-1",
        judge_llm_connector_ref: "account.openai",
        options: { include_trajectory: false },
      },
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/gateway/ai-evals/api/v1/orgs/myorg/projects/myproj/traces/trace-123/evaluate");
    expect(call.body).toEqual({
      span_id: "span-456",
      metric_set_id: "metric-set-1",
      judge_llm_connector_ref: "account.openai",
      options: { include_trajectory: false },
    });
    expect(call.body).not.toHaveProperty("metric_ids");
  });
});

// ─── Filter queryParams ─────────────────────────────────────────────────────

describe("AI Evals filter queryParams", () => {
  it("dataset list has target_id filter", () => {
    const res = findResource("eval_dataset");
    expect(res.operations.list!.queryParams).toHaveProperty("target_id", "target_id");
  });

  it("metric list has search and target_id filters", () => {
    const res = findResource("eval_metric");
    const qp = res.operations.list!.queryParams!;
    expect(qp).toHaveProperty("search", "search");
    expect(qp).toHaveProperty("target_id", "target_id");
  });

  it("metric set list has target_id filter", () => {
    const res = findResource("eval_metric_set");
    expect(res.operations.list!.queryParams).toHaveProperty("target_id", "target_id");
  });
});

// ─── diagnosticHint presence ────────────────────────────────────────────────

describe("AI Evals diagnosticHint on key entities", () => {
  const entitiesWithHints = [
    "eval_dataset",
    "evaluation",
    "eval_target",
    "eval_metric",
    "eval_metric_set",
    "eval_suite",
    "eval_run",
    "eval_suite_run",
    "eval_annotation",
    "online_eval",
  ];

  for (const type of entitiesWithHints) {
    it(`${type} has a diagnosticHint`, () => {
      const res = findResource(type);
      expect(res.diagnosticHint).toBeDefined();
      expect(res.diagnosticHint!.length).toBeGreaterThan(20);
    });
  }

  it("explains UUID recovery and undeployed routes", () => {
    for (const type of [
      "eval_dataset",
      "evaluation",
      "eval_target",
      "eval_metric",
      "eval_metric_set",
      "eval_suite",
      "eval_run",
      "eval_suite_run",
      "eval_annotation",
    ]) {
      const hint = findResource(type).diagnosticHint!;
      expect(hint).toContain("harness_list");
      expect(hint).toContain("HTML 404");
      expect(hint).not.toContain("nginx");
    }
  });

  it.each([
    ["eval_dataset", [
      "Dataset items require 'input' as a JSON object",
      "'expected_output' for correctness metrics",
      "'context' (string array) for RAG/groundedness metrics",
      "'expected_tools' for agent tool-use metrics",
      "Items can be added inline on create or managed separately via eval_dataset_item.",
    ]],
    ["evaluation", [
      "An eval requires three components: dataset_id, target_id, and metric_set_id.",
      "Before creating an eval, list existing resources with harness_list for eval_dataset, eval_target, and eval_metric_set.",
      "Managed evaluations cannot be created until all three are set.",
      "When storage_type='git', omit dataset_id/target_id/metric_set_id",
    ]],
    ["eval_metric", [
      "Use the 'suggestions' execute action to discover appropriate metrics for a given target type and dataset shape.",
      "Metrics are added to metric sets (eval_metric_set) via eval_metric_set_entry",
      "Each metric response includes a 'config_schema' field",
    ]],
    ["eval_metric_set", [
      "Before creating a metric set, list available metrics with harness_list(resource_type='eval_metric').",
      "Use harness_execute(resource_type='eval_metric', action='suggestions') to discover metrics appropriate for a target type.",
      "If using LLM metrics (llm-as-judge), set judge_llm_config to a structured provider configuration.",
      "judge_llm_connector_ref remains accepted but is DEPRECATED.",
    ]],
    ["eval_suite", [
      "A suite groups evaluations together. First create evaluations (each with dataset + target + metric set),",
      "then create the suite and add evaluations via eval_suite_evaluation or the replace_evaluations execute action.",
      "List existing evaluations with harness_list(resource_type='evaluation').",
    ]],
    ["eval_target", [
      "When creating a prompt target, use an LLM connector reference (config.llm_connector_ref)",
      "List connectors via harness_list(resource_type='connector', filters={type:'OpenAI'}) (also type:'Anthropic').",
    ]],
  ])("preserves all existing %s workflow guidance", (resourceType, guidance) => {
    const hint = findResource(resourceType).diagnosticHint!;
    for (const fragment of guidance) {
      expect(hint).toContain(fragment);
    }
  });
});

// ─── UUID path identifiers ──────────────────────────────────────────────────

describe("AI Evals UUID path identifiers", () => {
  it("gets a dataset by its identifier through the backend's dedicated endpoint", async () => {
    const request = vi.fn().mockResolvedValue({});
    const registry = new Registry(makeConfig());

    await registry.dispatch(makeClient(request), "eval_dataset", "get", {
      dataset_id: "golden-dataset",
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/gateway/ai-evals/api/v1/orgs/default/projects/test-project/dataset/by-identifier/golden-dataset",
    }));
  });

  it("encodes a dataset identifier before using its dedicated endpoint", async () => {
    const request = vi.fn().mockResolvedValue({});
    const registry = new Registry(makeConfig());

    await registry.dispatch(makeClient(request), "eval_dataset", "get", {
      dataset_id: "golden/dataset ?version=1",
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/gateway/ai-evals/api/v1/orgs/default/projects/test-project/dataset/by-identifier/golden%2Fdataset%20%3Fversion%3D1",
    }));
  });

  it.each([
    ["evaluation", "eval_id"],
    ["eval_dataset_item", "dataset_id"],
    ["eval_run", "run_id"],
    ["eval_metric", "metric_id"],
    ["eval_metric_set", "set_id"],
    ["eval_suite", "suite_id"],
    ["eval_suite_run", "suite_run_id"],
    ["eval_target", "target_id"],
    ["eval_annotation", "annotation_id"],
  ])("rejects a non-UUID %s path identifier before a request", async (resourceType, field) => {
    const request = vi.fn();
    const registry = new Registry(makeConfig());

    await expect(registry.dispatch(makeClient(request), resourceType, "get", {
      [field]: "display-name",
      ...(resourceType === "eval_dataset_item" ? { item_id: METRIC_ID } : {}),
    })).rejects.toThrow(
      `${field} must be the id or uuid from harness_list for this AI Evals resource, not its identifier or name.`,
    );

    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    ["eval_dataset", "update", { dataset_id: "display-name" }, "dataset_id"],
    ["eval_dataset", "delete", { dataset_id: "display-name" }, "dataset_id"],
    ["eval_dataset_item", "list", { dataset_id: "display-name" }, "dataset_id"],
    ["eval_dataset_item", "get", { dataset_id: DATASET_ID, item_id: "display-name" }, "item_id"],
    ["eval_dataset_item", "create", { dataset_id: "display-name" }, "dataset_id"],
    ["eval_dataset_item", "update", { dataset_id: "display-name", item_id: METRIC_ID }, "dataset_id"],
    ["eval_dataset_item", "delete", { dataset_id: DATASET_ID, item_id: "display-name" }, "item_id"],
    ["evaluation", "update", { eval_id: "display-name" }, "eval_id"],
    ["evaluation", "delete", { eval_id: "display-name" }, "eval_id"],
    ["eval_metric", "update", { metric_id: "display-name" }, "metric_id"],
    ["eval_metric", "delete", { metric_id: "display-name" }, "metric_id"],
    ["eval_metric_set", "update", { set_id: "display-name" }, "set_id"],
    ["eval_metric_set", "delete", { set_id: "display-name" }, "set_id"],
    ["eval_metric_set_entry", "list", { set_id: "display-name" }, "set_id"],
    ["eval_metric_set_entry", "create", { set_id: "display-name" }, "set_id"],
    ["eval_metric_set_entry", "update", { set_id: "display-name", entry_id: METRIC_ID }, "set_id"],
    ["eval_metric_set_entry", "update", { set_id: DATASET_ID, entry_id: "display-name" }, "entry_id"],
    ["eval_metric_set_entry", "delete", { set_id: METRIC_ID, entry_id: "display-name" }, "entry_id"],
    ["eval_suite", "update", { suite_id: "display-name" }, "suite_id"],
    ["eval_suite", "delete", { suite_id: "display-name" }, "suite_id"],
    ["eval_suite_evaluation", "list", { suite_id: "display-name" }, "suite_id"],
    ["eval_suite_evaluation", "create", { suite_id: "display-name" }, "suite_id"],
    ["eval_suite_evaluation", "delete", { suite_id: DATASET_ID, evaluation_id: "display-name" }, "evaluation_id"],
    ["eval_target", "update", { target_id: "display-name" }, "target_id"],
    ["eval_target", "delete", { target_id: "display-name" }, "target_id"],
    ["eval_annotation", "update", { annotation_id: "display-name" }, "annotation_id"],
    ["eval_annotation", "delete", { annotation_id: "display-name" }, "annotation_id"],
  ] as const)(
    "rejects invalid UUIDs while constructing %s.%s",
    (resourceType, operation, input, field) => {
      const pathBuilder = findResource(resourceType).operations[operation]!.pathBuilder!;

      expect(() => pathBuilder(input, { HARNESS_ORG: "org", HARNESS_PROJECT: "project" })).toThrow(
        `${field} must be the id or uuid from harness_list for this AI Evals resource, not its identifier or name.`,
      );
    },
  );

  it("uses UUIDs returned by list results for detail paths", async () => {
    const request = vi.fn().mockResolvedValue({});
    const registry = new Registry(makeConfig());

    await registry.dispatch(makeClient(request), "evaluation", "get", { eval_id: EVAL_ID });
    await registry.dispatch(makeClient(request), "eval_metric", "get", { metric_id: METRIC_ID });

    expect(request).toHaveBeenNthCalledWith(1, expect.objectContaining({
      path: `/gateway/ai-evals/api/v1/orgs/default/projects/test-project/evals/${EVAL_ID}`,
    }));
    expect(request).toHaveBeenNthCalledWith(2, expect.objectContaining({
      path: `/gateway/ai-evals/api/v1/orgs/default/projects/test-project/metrics/${METRIC_ID}`,
    }));
  });

  it("encodes opaque trace path segments", async () => {
    const request = vi.fn().mockResolvedValue({});
    const registry = new Registry(makeConfig());

    await registry.dispatchExecute(makeClient(request), "online_eval", "evaluate", {
      trace_id: "trace/a?version=1",
      body: {},
    });
    expect(request).toHaveBeenNthCalledWith(1, expect.objectContaining({
      path: "/gateway/ai-evals/api/v1/orgs/default/projects/test-project/traces/trace%2Fa%3Fversion%3D1/evaluate",
    }));
  });
});

// ─── eval_model removed ────────────────────────────────────────────────────

describe("AI Evals eval_model removed", () => {
  it("eval_model resource does not exist in the toolset", () => {
    const res = aiEvalsToolset.resources.find((r) => r.resourceType === "eval_model");
    expect(res).toBeUndefined();
  });

  it("no resource references eval_model in relatedResources", () => {
    for (const resource of aiEvalsToolset.resources) {
      const related = resource.relatedResources ?? [];
      expect(related).not.toContain("eval_model");
    }
  });
});

// ─── eval_git_registration resource ────────────────────────────────────────

describe("AI Evals eval_git_registration resource", () => {
  it("exists in the toolset", () => {
    expect(() => findResource("eval_git_registration")).not.toThrow();
  });

  it("has register execute action with POST method", () => {
    const res = findResource("eval_git_registration");
    const action = res.executeActions?.register;
    expect(action).toBeDefined();
    expect(action!.method).toBe("POST");
  });

  it("register action has low_write risk policy", () => {
    const res = findResource("eval_git_registration");
    const action = res.executeActions!.register;
    expect(action.operationPolicy?.risk).toBe("low_write");
  });

  it("has diagnosticHint mentioning manifest", () => {
    const res = findResource("eval_git_registration");
    expect(res.diagnosticHint).toBeDefined();
    expect(res.diagnosticHint).toContain("manifest");
  });
});

// ─── eval_target test action risk level ────────────────────────────────────

describe("AI Evals eval_target test action", () => {
  it("test action has medium_write risk because it contacts the target", () => {
    const res = findResource("eval_target");
    const action = res.executeActions?.test;
    expect(action).toBeDefined();
    expect(action!.operationPolicy?.risk).toBe("medium_write");
  });

  it("test action has do_not_retry policy", () => {
    const res = findResource("eval_target");
    const action = res.executeActions!.test;
    expect(action.operationPolicy?.retryPolicy).toBe("do_not_retry");
  });

  it("accepts the deployed agent target shape and a whole-placeholder request template", async () => {
    const registry = new Registry(makeConfig());
    const request = vi.fn().mockResolvedValue({ id: "agent-target" });

    await registry.dispatch(makeClient(request), "eval_target", "create", {
      body: {
        name: "Agent target",
        type: "agent",
        config: {
          endpoint: "https://agent.example.com/v1/chat",
          method: "post",
          response_path: "choices.0.message.content",
          request_template: "{{ input.input }}",
        },
      },
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/ai-evals/api/v1/orgs/default/projects/test-project/targets",
    }));
  });

  it.each([
    ["root input", "Answer: {{input}}"],
    ["nested input", "Answer: {{ input.text }}"],
  ])("accepts %s references in an inline prompt target", async (_name, userMessageTemplate) => {
    const registry = new Registry(makeConfig());
    const request = vi.fn()
      .mockResolvedValueOnce({ type: "OpenAI" })
      .mockResolvedValueOnce({ id: "prompt-target" });

    await registry.dispatch(makeClient(request), "eval_target", "create", {
      body: {
        name: "Inline prompt target",
        type: "prompt",
        config: {
          llm_connector_ref: "account.openai",
          system_message: "Answer only from the provided input.",
          user_message_template: userMessageTemplate,
        },
      },
    });

    expect(request).toHaveBeenNthCalledWith(2, expect.objectContaining({
      method: "POST",
      path: "/gateway/ai-evals/api/v1/orgs/default/projects/test-project/targets",
      body: expect.objectContaining({
        config: expect.objectContaining({ user_message_template: userMessageTemplate }),
      }),
    }));
  });

  it("rejects inline prompt templates that do not reference input", async () => {
    const registry = new Registry(makeConfig());
    const request = vi.fn().mockResolvedValueOnce({ type: "OpenAI" });

    await expect(registry.dispatch(makeClient(request), "eval_target", "create", {
      body: {
        name: "Invalid inline prompt target",
        type: "prompt",
        config: {
          llm_connector_ref: "account.openai",
          system_message: "Answer only from the provided input.",
          user_message_template: "Answer from the context.",
        },
      },
    })).rejects.toThrow(/must reference \{\{input\}\} or a dotted input path/);

    expect(request).toHaveBeenCalledTimes(1);
  });

  it("does not expose downstream connector errors in target validation", async () => {
    const registry = new Registry(makeConfig());
    const request = vi.fn().mockRejectedValue(new Error("private connector endpoint failed"));

    const error = await registry.dispatch(makeClient(request), "eval_target", "create", {
      body: {
        name: "Prompt target",
        type: "prompt",
        config: {
          llm_connector_ref: "account.openai",
          system_message: "Answer only from the provided input.",
          user_message_template: "{{input}}",
        },
      },
    }).catch(error => error as Error);

    const message = (error as Error).message;
    expect(message).toContain("not a readable Harness connector");
    expect(message).not.toContain("private connector endpoint failed");
  });

  it("does not invent a response_path requirement for legacy app targets", async () => {
    const registry = new Registry(makeConfig());
    const request = vi.fn().mockResolvedValue({ id: "legacy-agent-target" });

    await registry.dispatch(makeClient(request), "eval_target", "create", {
      body: {
        name: "Legacy app target",
        type: "app",
        config: { endpoint: "https://agent.example.com/v1/chat" },
      },
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      body: {
        name: "Legacy app target",
        type: "app",
        config: { endpoint: "https://agent.example.com/v1/chat" },
      },
    }));
  });
});

// ─── Prompt Registry ─────────────────────────────────────────────────────────

describe("AI Evals Prompt Registry", () => {
  it("uses the versioned Prompt Registry for writes and keeps the generic registry read-only", () => {
    const prompt = findResource("eval_prompt");

    expect(prompt.operations).toMatchObject({
      list: { method: "GET" },
      get: { method: "GET" },
      create: { method: "POST", operationPolicy: { risk: "low_write", retryPolicy: "do_not_retry" } },
      update: { method: "PATCH", operationPolicy: { retryPolicy: "do_not_retry" } },
      delete: { method: "DELETE", operationPolicy: { risk: "destructive" } },
    });
    expect(prompt.executeActions).toMatchObject({
      get_by_identifier: { method: "GET" },
      list_versions: { method: "GET" },
      get_version: { method: "GET" },
      replace_version_labels: { method: "PATCH" },
      restore_version: { method: "POST" },
      list_tags: { method: "GET" },
      set_tag: { method: "PUT" },
      delete_tag: { method: "DELETE" },
    });
    expect(Object.keys(findResource("eval_registry_item").operations)).toEqual(["list", "get"]);
    expect(prompt.description).toContain("browse-only");
    expect(prompt.diagnosticHint).toContain("default library='custom'");
  });

  it("maps Prompt Registry list filters to its real API query keys", () => {
    const filters = findResource("eval_prompt").operations.list!.queryParams!;

    expect(filters).toMatchObject({
      page: "page",
      size: "limit",
      search: "search",
      labels: "labels",
      category: "category",
      sort: "sort",
      order: "order",
      library: "library",
    });
  });

  it("reports the tag count from the API's unpaginated data wrapper", () => {
    expect(aiEvalsDataArrayExtract({
      data: [{ tag_name: "production", version: 3 }, { tag_name: "staging", version: 2 }],
    })).toEqual({
      items: [{ tag_name: "production", version: 3 }, { tag_name: "staging", version: 2 }],
      total: 2,
    });
    expect(findResource("eval_prompt").executeActions!.list_tags.responseExtractor).toBe(aiEvalsDataArrayExtract);
  });

  it("routes prompt identifier, version, and tag reads without treating the identifier as a UUID", async () => {
    const registry = new Registry(makeConfig());
    const request = vi.fn().mockResolvedValue({});
    const client = makeClient(request);

    await registry.dispatchExecute(client, "eval_prompt", "get_by_identifier", {
      identifier: "claude-bugrepro-003",
      version: "production",
    });
    await registry.dispatchExecute(client, "eval_prompt", "get_version", {
      prompt_id: DATASET_ID,
      version: 3,
    });
    await registry.dispatchExecute(client, "eval_prompt", "set_tag", {
      prompt_id: DATASET_ID,
      tag_name: "production",
      body: { version: 3 },
    });

    expect(request).toHaveBeenNthCalledWith(1, expect.objectContaining({
      method: "GET",
      path: "/gateway/ai-evals/api/v1/orgs/default/projects/test-project/registry/prompts/by-identifier/claude-bugrepro-003",
      params: expect.objectContaining({ version: "production" }),
    }));
    expect(request).toHaveBeenNthCalledWith(2, expect.objectContaining({
      method: "GET",
      path: `/gateway/ai-evals/api/v1/orgs/default/projects/test-project/registry/prompts/${DATASET_ID}/versions/3`,
    }));
    expect(request).toHaveBeenNthCalledWith(3, expect.objectContaining({
      method: "PUT",
      path: `/gateway/ai-evals/api/v1/orgs/default/projects/test-project/registry/prompts/${DATASET_ID}/tags/production`,
      body: { version: 3 },
    }));
  });

  it("rejects invalid prompt config and identifiers before issuing a write", async () => {
    const registry = new Registry(makeConfig());
    const request = vi.fn();
    const client = makeClient(request);

    await expect(registry.dispatch(client, "eval_prompt", "create", {
      body: {
        name: "Bad prompt",
        identifier: "Not A Slug",
        config: { system_message: "Hello" },
      },
    })).rejects.toThrow(/lowercase slug/);
    await expect(registry.dispatch(client, "eval_prompt", "create", {
      body: {
        name: "Bad variable",
        identifier: "bad-variable",
        config: { system_message: "Hello", variables: [{ name: "input" }] },
      },
    })).rejects.toThrow(/reserved "input"/);

    expect(request).not.toHaveBeenCalled();
  });

  it("resolves a registry prompt in scope and permits omitting prompt_version for latest", async () => {
    const registry = new Registry(makeConfig());
    const targetId = "77777777-7777-4777-8777-777777777777";
    const promptId = "88888888-8888-4888-8888-888888888888";
    const request = vi
      .fn()
      .mockResolvedValueOnce({ type: "OpenAI" })
      .mockResolvedValueOnce({ id: promptId, version: "v3" })
      .mockResolvedValueOnce({ id: targetId });
    const client = makeClient(request);

    await registry.dispatch(client, "eval_target", "create", {
      body: {
        name: "Registry prompt target",
        type: "prompt",
        config: {
          llm_connector_ref: "account.openai",
          prompt_source: "registry",
          prompt_id: promptId,
        },
      },
    });

    expect(request).toHaveBeenNthCalledWith(2, expect.objectContaining({
      method: "GET",
      path: `/gateway/ai-evals/api/v1/orgs/default/projects/test-project/registry/prompts/${promptId}`,
    }));
    expect(request).toHaveBeenNthCalledWith(3, expect.objectContaining({
      method: "POST",
      path: "/gateway/ai-evals/api/v1/orgs/default/projects/test-project/targets",
    }));
  });

  it("checks a named registry prompt tag before creating a target", async () => {
    const registry = new Registry(makeConfig());
    const promptId = "99999999-9999-4999-8999-999999999999";
    const request = vi
      .fn()
      .mockResolvedValueOnce({ type: "OpenAI" })
      .mockResolvedValueOnce({ version: "v3" })
      .mockResolvedValueOnce({});

    await registry.dispatch(makeClient(request), "eval_target", "create", {
      body: {
        name: "Tagged registry prompt target",
        type: "prompt",
        config: {
          llm_connector_ref: "account.openai",
          prompt_source: "registry",
          prompt_id: promptId,
          prompt_version: "production",
        },
      },
    });

    expect(request).toHaveBeenNthCalledWith(2, expect.objectContaining({
      path: `/gateway/ai-evals/api/v1/orgs/default/projects/test-project/registry/prompts/${promptId}/versions/production`,
      headerBasedScoping: true,
    }));
  });

  it("checks a numeric registry prompt version before creating a target", async () => {
    const registry = new Registry(makeConfig());
    const promptId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const request = vi
      .fn()
      .mockResolvedValueOnce({ type: "OpenAI" })
      .mockResolvedValueOnce({ version: 3 })
      .mockResolvedValueOnce({});

    await registry.dispatch(makeClient(request), "eval_target", "create", {
      body: {
        name: "Versioned registry prompt target",
        type: "prompt",
        config: {
          llm_connector_ref: "account.openai",
          prompt_source: "registry",
          prompt_id: promptId,
          prompt_version: 3,
        },
      },
    });

    expect(request).toHaveBeenNthCalledWith(2, expect.objectContaining({
      path: `/gateway/ai-evals/api/v1/orgs/default/projects/test-project/registry/prompts/${promptId}/versions/3`,
      headerBasedScoping: true,
    }));
  });
});

// ─── Managed offline evaluation safety ──────────────────────────────────────

describe("managed offline evaluation safety", () => {
  it("requires all real composition IDs before creating a managed evaluation", async () => {
    const registry = new Registry(makeConfig());
    const client = makeClient();

    await expect(
      registry.dispatch(client, "evaluation", "create", {
        body: { name: "Incomplete", storage_type: "managed" },
      }),
    ).rejects.toThrow(/requires dataset_id, target_id, metric_set_id/);
  });

  it("documents the conditional managed-evaluation creation requirements", () => {
    const res = findResource("evaluation");
    const createSchema = res.operations.create!.bodySchema!;

    expect(createSchema.description).toContain("Managed evaluations");
    expect(createSchema.description).toContain("git-backed");
    for (const field of ["dataset_id", "target_id", "metric_set_id"]) {
      expect(createSchema.fields.find(candidate => candidate.name === field)?.description).toContain(
        "Required for managed storage",
      );
    }
  });

  it("does not apply managed composition preflight to a git-backed evaluation run", async () => {
    const registry = new Registry(makeConfig());
    const mockRequest = vi.fn()
      .mockResolvedValueOnce({ storage_type: "git" })
      .mockResolvedValueOnce({ id: "run-1" });
    const client = makeClient(mockRequest);
    const evalId = "11111111-1111-4111-8111-111111111111";

    await registry.dispatchExecute(client, "evaluation", "run", { eval_id: evalId });

    expect(mockRequest).toHaveBeenNthCalledWith(2, expect.objectContaining({
      method: "POST",
      path: `/gateway/ai-evals/api/v1/orgs/default/projects/test-project/evals/${evalId}/run`,
      body: {},
    }));
  });

  it("rejects a dataset-generation request without structured LLM configuration", async () => {
    const registry = new Registry(makeConfig());
    const client = makeClient();

    await expect(
      registry.dispatchExecute(client, "eval_dataset", "generate", {
        dataset_id: "11111111-1111-4111-8111-111111111111",
        body: { strategy: "use_case", count: 2, description: "Real customer-support questions" },
      }),
    ).rejects.toThrow(/llm_config must be/);
  });

  it("exposes clone, item-history, bulk-delete, and recommendations actions", () => {
    expect(findResource("evaluation").executeActions).toMatchObject({
      clone: { method: "POST", operationPolicy: { risk: "low_write" } },
      item_history: { method: "POST", operationPolicy: { risk: "read" } },
    });
    expect(findResource("eval_dataset_item").executeActions).toMatchObject({
      bulk_delete: { method: "POST", operationPolicy: { risk: "destructive" } },
    });
    expect(findResource("eval_run").executeActions).toMatchObject({
      recommendations: { method: "POST", operationPolicy: { risk: "medium_write" } },
    });
  });

  it("routes a dataset-item bulk delete to the scoped bulk-delete endpoint", async () => {
    const registry = new Registry(makeConfig());
    const request = vi.fn().mockResolvedValue({ deleted: 1 });
    const client = makeClient(request);

    await registry.dispatchExecute(client, "eval_dataset_item", "bulk_delete", {
      org_id: "myorg",
      project_id: "myproj",
      dataset_id: "11111111-1111-4111-8111-111111111111",
      body: { item_ids: ["22222222-2222-4222-8222-222222222222"] },
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/ai-evals/api/v1/orgs/myorg/projects/myproj/dataset/11111111-1111-4111-8111-111111111111/items/bulk-delete",
      body: { item_ids: ["22222222-2222-4222-8222-222222222222"] },
    }));
  });

  it("marks all external or costly offline actions medium_write", () => {
    expect(findResource("eval_dataset").executeActions?.generate.operationPolicy.risk).toBe("medium_write");
    expect(findResource("evaluation").executeActions?.run.operationPolicy.risk).toBe("medium_write");
    expect(findResource("eval_run").executeActions?.rescore.operationPolicy.risk).toBe("medium_write");
    expect(findResource("eval_suite").executeActions?.run.operationPolicy.risk).toBe("medium_write");
    expect(findResource("evaluation").executeActions?.import_yaml.operationPolicy.risk).toBe("medium_write");
  });

  it("accepts legacy static targets for output uploads", async () => {
    const registry = new Registry(makeConfig());
    const targetId = "55555555-5555-4555-8555-555555555555";
    const datasetId = "66666666-6666-4666-8666-666666666666";
    const request = vi
      .fn()
      .mockResolvedValueOnce({ uuid: targetId, type: "static", config: { dataset_id: datasetId } })
      .mockResolvedValueOnce({ uuid: datasetId })
      .mockResolvedValueOnce({ data: [{ item_identifier: "real-case" }], total_elements: 1 })
      .mockResolvedValueOnce({});

    await registry.dispatchExecute(makeClient(request), "eval_target", "upload_outputs", {
      target_id: targetId,
      body: { items: [{ item_identifier: "real-case", output: { answer: "42" } }] },
    });

    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "POST",
      path: `/gateway/ai-evals/api/v1/orgs/default/projects/test-project/targets/${targetId}/outputs`,
    }));
  });

  it("checks the existing dataset when an eval is updated to a legacy static target", async () => {
    const registry = new Registry(makeConfig());
    const request = vi
      .fn()
      .mockResolvedValueOnce({
        uuid: "11111111-1111-4111-8111-111111111111",
        storage_type: "managed",
        dataset_id: "22222222-2222-4222-8222-222222222222",
        target_id: "33333333-3333-4333-8333-333333333333",
        metric_set_id: "44444444-4444-4444-8444-444444444444",
      })
      .mockResolvedValueOnce({ uuid: "22222222-2222-4222-8222-222222222222" })
      .mockResolvedValueOnce({
        uuid: "55555555-5555-4555-8555-555555555555",
        type: "static",
        config: { dataset_id: "66666666-6666-4666-8666-666666666666" },
      })
      .mockResolvedValueOnce({ uuid: "66666666-6666-4666-8666-666666666666" })
      .mockResolvedValueOnce({ entries: [] })
      .mockResolvedValueOnce({
        data: [{ item_identifier: "real-case", input: { question: "What is my balance?" } }],
        total_elements: 1,
      });
    const client = makeClient(request);

    await expect(
      registry.dispatch(client, "evaluation", "update", {
        eval_id: "11111111-1111-4111-8111-111111111111",
        body: { target_id: "55555555-5555-4555-8555-555555555555" },
      }),
    ).rejects.toThrow(/configured for dataset_id/);
  });

  it("preflights externally costly actions with scoped resource lookups", () => {
    expect(findResource("eval_target").executeActions?.test.preflight).toBeDefined();
    expect(findResource("eval_run").executeActions?.recommendations.preflight).toBeDefined();
    expect(findResource("eval_suite").executeActions?.run.preflight).toBeDefined();
  });

  it("rejects an ai_judge metric-set entry without judge configuration before the write", async () => {
    const registry = new Registry(makeConfig());
    const request = vi
      .fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ type: "ai_judge", name: "Legacy judge" });
    const client = makeClient(request);

    await expect(
      registry.dispatch(client, "eval_metric_set_entry", "create", {
        set_id: "11111111-1111-4111-8111-111111111111",
        body: { metric_id: "22222222-2222-4222-8222-222222222222" },
      }),
    ).rejects.toThrow(/requires a metric-set judge_llm_config/);

    expect(request).toHaveBeenCalledTimes(2);
  });

  it("rejects updating by metric ID instead of entry ID before sending the patch", async () => {
    const registry = new Registry(makeConfig());
    const request = vi.fn().mockResolvedValue({ entries: [{ id: EVAL_ID, metric_id: METRIC_ID }] });

    await expect(registry.dispatch(makeClient(request), "eval_metric_set_entry", "update", {
      set_id: DATASET_ID,
      entry_id: METRIC_ID,
      body: { threshold: 0.5 },
    })).rejects.toThrow("not its metric_id");
    expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: "GET",
      path: `/gateway/ai-evals/api/v1/orgs/default/projects/test-project/metric-sets/${DATASET_ID}`,
    }));
  });

  it("uses the selected entry's existing judge for a threshold-only patch", async () => {
    const entryId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const registry = new Registry(makeConfig());
    const request = vi.fn()
      .mockResolvedValueOnce({ entries: [
        { id: RUN_ID, metric_id: METRIC_ID },
        { id: entryId, metric_id: METRIC_ID, config: { llm_config: { connector_ref: "account.openai" } } },
      ] })
      .mockResolvedValueOnce({ type: "llm" })
      .mockResolvedValueOnce({ type: "OpenAI" })
      .mockResolvedValueOnce({ id: entryId });

    await registry.dispatch(makeClient(request), "eval_metric_set_entry", "update", {
      set_id: DATASET_ID,
      entry_id: entryId.toUpperCase(),
      body: { threshold: 0 },
    });

    expect(request).toHaveBeenNthCalledWith(3, expect.objectContaining({ path: "/ng/api/connectors/account.openai" }));
    expect(request).toHaveBeenNthCalledWith(4, expect.objectContaining({
      method: "PATCH",
      path: `/gateway/ai-evals/api/v1/orgs/default/projects/test-project/metric-sets/${DATASET_ID}/entries/${entryId.toUpperCase()}`,
      body: { threshold: 0 },
    }));
  });

  it("rejects replacing metric-set entries with an ai_judge metric without a judge", async () => {
    const registry = new Registry(makeConfig());
    const request = vi
      .fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ type: "ai_judge", name: "Legacy judge" });
    const client = makeClient(request);

    await expect(
      registry.dispatchExecute(client, "eval_metric_set", "replace_metrics", {
        set_id: "11111111-1111-4111-8111-111111111111",
        body: [{ metric_id: "22222222-2222-4222-8222-222222222222", threshold: 0.8 }],
      }),
    ).rejects.toThrow(/has no judge configuration/);

    expect(request).toHaveBeenCalledTimes(2);
  });

  it("preserves a valid ai_judge entry when sending the final write", async () => {
    const registry = new Registry(makeConfig());
    const entry = {
      metric_id: "22222222-2222-4222-8222-222222222222",
      threshold: 0.8,
      weight: 0.5,
    };
    const request = vi
      .fn()
      .mockResolvedValueOnce({
        judge_llm_config: { connector_ref: "account.openai", model: "gpt-4.1-mini" },
      })
      .mockResolvedValueOnce({ type: "ai_judge", name: "Legacy judge" })
      .mockResolvedValueOnce({ type: "OpenAI" })
      .mockResolvedValueOnce({ metric_id: entry.metric_id });
    const client = makeClient(request);

    await registry.dispatch(client, "eval_metric_set_entry", "create", {
      set_id: "11111111-1111-4111-8111-111111111111",
      body: entry,
    });

    expect(request).toHaveBeenNthCalledWith(4, expect.objectContaining({
      method: "POST",
      body: entry,
    }));
  });

  it("runs a managed prompt evaluation with a legacy metric-set judge model ID", async () => {
    const registry = new Registry(makeConfig());
    const evalId = "11111111-1111-4111-8111-111111111111";
    const request = vi
      .fn()
      .mockResolvedValueOnce({
        storage_type: "managed",
        dataset_id: "22222222-2222-4222-8222-222222222222",
        target_id: "33333333-3333-4333-8333-333333333333",
        metric_set_id: "44444444-4444-4444-8444-444444444444",
      })
      .mockResolvedValueOnce({ uuid: "22222222-2222-4222-8222-222222222222" })
      .mockResolvedValueOnce({
        judge_model_id: "55555555-5555-4555-8555-555555555555",
        entries: [{ metric_id: "66666666-6666-4666-8666-666666666666" }],
      })
      .mockResolvedValueOnce({
        type: "prompt",
        config: {
          llm_connector_ref: "account.openai",
          model: "gpt-4.1-mini",
          system_message: "Answer the question.",
          user_message_template: "{{input}}",
        },
      })
      .mockResolvedValueOnce({ type: "OpenAI" })
      .mockResolvedValueOnce({ type: "llm", name: "Correctness" })
      .mockResolvedValueOnce({ run_id: "run-1" });
    const client = makeClient(request);

    await registry.dispatchExecute(client, "evaluation", "run", { eval_id: evalId });

    expect(request).toHaveBeenNthCalledWith(7, expect.objectContaining({
      method: "POST",
      path: `/gateway/ai-evals/api/v1/orgs/default/projects/test-project/evals/${evalId}/run`,
      body: {},
    }));
  });

  it("preserves a legacy judge model ID when replacing ai_judge metric-set entries", async () => {
    const registry = new Registry(makeConfig());
    const entries = [{ metric_id: "22222222-2222-4222-8222-222222222222", threshold: 0.8 }];
    const request = vi
      .fn()
      .mockResolvedValueOnce({ judge_model_id: "33333333-3333-4333-8333-333333333333" })
      .mockResolvedValueOnce({ type: "ai_judge", name: "Legacy judge" })
      .mockResolvedValueOnce({ items: entries });
    const client = makeClient(request);

    await registry.dispatchExecute(client, "eval_metric_set", "replace_metrics", {
      set_id: "11111111-1111-4111-8111-111111111111",
      body: entries,
    });

    expect(request).toHaveBeenNthCalledWith(3, expect.objectContaining({
      method: "PUT",
      body: entries,
    }));
  });
});

// ─── LLM connector ref in body schemas ─────────────────────────────────────

describe("AI Evals structured LLM config migration", () => {
  it("metric set schemas prefer judge_llm_config and retain connector aliases as deprecated", () => {
    const res = findResource("eval_metric_set");
    for (const operation of [res.operations.create!, res.operations.update!]) {
      const fields = operation.bodySchema!.fields;
      expect(fields.find((field) => field.name === "judge_llm_config")).toMatchObject({ type: "object" });
      expect(fields.find((field) => field.name === "judge_model_id")?.description).toContain("DEPRECATED");
      expect(fields.find((field) => field.name === "judge_llm_connector_ref")?.description).toContain("DEPRECATED");
    }
  });

  it("dataset generation prefers llm_config and retains connector alias as deprecated", () => {
    const res = findResource("eval_dataset");
    const action = res.executeActions?.generate;
    expect(action).toBeDefined();
    const fields = action!.bodySchema!.fields;
    expect(fields.find((field) => field.name === "llm_config")).toMatchObject({ type: "object" });
    expect(fields.find((field) => field.name === "model_id")?.description).toContain("DEPRECATED");
    expect(fields.find((field) => field.name === "llm_connector_ref")?.description).toContain("DEPRECATED");
  });
});

// ─── Control-plane API drift ────────────────────────────────────────────────

describe("AI Evals control-plane API drift", () => {
  it("metric create body schema requires dimension", () => {
    const res = findResource("eval_metric");
    const createOp = res.operations.create!;
    const dimensionField = createOp.bodySchema!.fields.find((field) => field.name === "dimension");

    expect(dimensionField).toMatchObject({
      name: "dimension",
      type: "string",
      required: true,
    });
  });

  it("metric update body schema exposes optional dimension", () => {
    const res = findResource("eval_metric");
    const dimensionField = res.operations.update!.bodySchema!.fields.find((field) => field.name === "dimension");

    expect(dimensionField).toMatchObject({
      name: "dimension",
      type: "string",
      required: false,
    });
  });

  it("metric update dispatch preserves dimension in the API body", async () => {
    const registry = new Registry(makeConfig());
    const mockRequest = vi.fn().mockResolvedValue({ id: "metric-1" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "eval_metric", "update", {
      org_id: "myorg",
      project_id: "myproj",
      metric_id: METRIC_ID,
      body: { dimension: "safety" },
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("PATCH");
    expect(call.path).toBe(`/gateway/ai-evals/api/v1/orgs/myorg/projects/myproj/metrics/${METRIC_ID}`);
    expect(call.body).toEqual({ dimension: "safety" });
  });

  it("metric create dispatch preserves dimension in the API body", async () => {
    const registry = new Registry(makeConfig());
    const mockRequest = vi.fn().mockResolvedValue({ id: "metric-1" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "eval_metric", "create", {
      org_id: "myorg",
      project_id: "myproj",
      body: {
        name: "Correctness Judge",
        type: "llm",
        dimension: "correctness",
        kind: "rubric_judge",
      },
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/gateway/ai-evals/api/v1/orgs/myorg/projects/myproj/metrics");
    expect(call.body).toEqual({
      name: "Correctness Judge",
      type: "llm",
      dimension: "correctness",
      kind: "rubric_judge",
    });
  });

  it("annotation create and update body schemas expose thumbs_up", () => {
    const res = findResource("eval_annotation");
    const createFields = fieldNames(res.operations.create!.bodySchema!.fields);
    const updateFields = fieldNames(res.operations.update!.bodySchema!.fields);

    expect(createFields).toContain("thumbs_up");
    expect(updateFields).toContain("thumbs_up");
  });

  it("annotation create dispatch preserves thumbs_up false in the API body", async () => {
    const registry = new Registry(makeConfig());
    const mockRequest = vi.fn().mockResolvedValue({ id: "annotation-1" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "eval_annotation", "create", {
      org_id: "myorg",
      project_id: "myproj",
      body: {
        trace_id: "trace-123",
        label: "human-feedback",
        thumbs_up: false,
        comment: "Incorrect answer",
      },
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/gateway/ai-evals/api/v1/orgs/myorg/projects/myproj/observe/annotations");
    expect(call.body).toEqual({
      trace_id: "trace-123",
      label: "human-feedback",
      thumbs_up: false,
      comment: "Incorrect answer",
    });
  });

  it("annotation update dispatch preserves thumbs_up true in the API body", async () => {
    const registry = new Registry(makeConfig());
    const mockRequest = vi.fn().mockResolvedValue({ id: "annotation-1" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "eval_annotation", "update", {
      org_id: "myorg",
      project_id: "myproj",
      annotation_id: ANNOTATION_ID,
      body: {
        thumbs_up: true,
        comment: "Resolved after review",
      },
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("PATCH");
    expect(call.path).toBe(`/gateway/ai-evals/api/v1/orgs/myorg/projects/myproj/observe/annotations/${ANNOTATION_ID}`);
    expect(call.body).toEqual({
      thumbs_up: true,
      comment: "Resolved after review",
    });
  });
});

describe("AI Evals public API audit", () => {
  const root = "/gateway/ai-evals/api/v1/orgs/default/projects/test-project";
  const source = { type: "inline", text: "Reference text" };
  const git_source = { connector_ref: "git", repo: "evals", file_path: "agent.yaml" };
  const aiConfigPath = `/targets/${EVAL_ID}/ai-configs/${RUN_ID}`;

  it.each([
    ["eval_spec", "create", "POST", "/specs", { body: { name: "Spec", identifier: "spec", source } }],
    ["eval_spec", "update", "PATCH", `/specs/${EVAL_ID}`, { spec_id: EVAL_ID, body: { tags: [] } }],
    ["eval_spec", "delete", "DELETE", `/specs/${EVAL_ID}`, { spec_id: EVAL_ID }],
    ["eval_spec", "execute:preview", "POST", "/specs/preview", { body: { source } }],
    ["eval_spec", "execute:refresh", "POST", `/specs/${EVAL_ID}/refresh`, { spec_id: EVAL_ID }],
    ["eval_spec", "execute:list_versions", "GET", `/specs/${EVAL_ID}/versions`, { spec_id: EVAL_ID }],
    ["eval_spec", "execute:get_version_content", "GET", `/specs/${EVAL_ID}/versions/2/content`, { spec_id: EVAL_ID, version: 2 }],
    ["eval_git_registration", "execute:preview_eval", "POST", "/git/preview-eval", { body: { git_source } }],
    ["eval_git_registration", "execute:preview_suite", "POST", "/git/preview-suite", { body: { git_source } }],
    ["eval_git_registration", "execute:preview_agent", "POST", "/git/preview-agent", { body: { git_source } }],
    ["eval_git_registration", "execute:register_agent", "POST", "/git/register-agent", { body: { git_source, register_monitors: false } }],
    ["evaluation", "execute:run_ephemeral", "POST", "/evaluate", { body: {
      dataset_items: [{ input: { text: "hello" } }], target: { llm_connector_ref: "account.openai" },
      metrics: [{ type: "heuristic", kind: "exact_match" }],
    } }],
    ["evaluation", "execute:import_run_report", "POST", `/evals/${EVAL_ID}/runs/import-report`, { eval_id: EVAL_ID, body: {
      schema_version: "onboarding/v1", idempotency_key: "external-run-test", eval: { id: EVAL_ID, identifier: "eval" },
      report: { schema_version: "onboarding/v1", status: "completed", items: [{ external_key: "case", status: "success" }] },
    } }],
    ["eval_target_ai_config", "create", "POST", `/targets/${EVAL_ID}/ai-configs`, { target_id: EVAL_ID, body: {
      name: "Config", identifier: "config", variations: [{ name: "control", definition: {} }], live_variation_name: "control",
    } }],
    ["eval_target_ai_config", "delete", "DELETE", aiConfigPath, { target_id: EVAL_ID, config_id: RUN_ID }],
    ["eval_target_ai_config", "execute:add_variations", "POST", `${aiConfigPath}/variations`, {
      target_id: EVAL_ID, config_id: RUN_ID, body: { variations: [{ name: "variant", definition: {} }] },
    }],
    ["eval_target_ai_config", "execute:update_variation", "PUT", `${aiConfigPath}/variations/with%20space`, {
      target_id: EVAL_ID, config_id: RUN_ID, variation_name: "with space", body: { definition: { temperature: 0 } },
    }],
    ["eval_target_ai_config", "execute:delete_variation", "DELETE", `${aiConfigPath}/variations/variant`, {
      target_id: EVAL_ID, config_id: RUN_ID, variation_name: "variant",
    }],
    ["eval_target_ai_config", "execute:set_default_variation", "PUT", `${aiConfigPath}/default-variation`, {
      target_id: EVAL_ID, config_id: RUN_ID, body: { variation_name: "variant" },
    }],
  ] as const)("dispatches %s %s via %s %s", async (resource, operation, method, path, input) => {
    const request = vi.fn().mockResolvedValue({});
    const registry = new Registry(makeConfig());
    if (operation.startsWith("execute:")) {
      await registry.dispatchExecute(makeClient(request), resource, operation.slice("execute:".length), input);
    } else {
      await registry.dispatch(makeClient(request), resource, operation as "create" | "update" | "delete", input);
    }
    expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method, path: root + path, headerBasedScoping: true,
      ...("body" in input ? { body: input.body } : {}),
    }));
  });

  it.each([
    ["eval_summary", "list", "/evaluation-summaries", { page: 2, size: 5, search_term: "agent", unified: false }, { page: 2, limit: 5, search: "agent", unified: false }],
    ["eval_registry_item", "list", "/registry", { type: "skill" }, { type: "skill" }],
    ["eval_registry_item", "get", `/registry/${EVAL_ID}`, { item_id: EVAL_ID, type: "skill" }, { type: "skill" }],
    ["eval_spec", "list", "/specs", { size: 5 }, { limit: 5 }],
    ["eval_spec", "get", `/specs/${EVAL_ID}`, { spec_id: EVAL_ID, include_versions: false }, { include_versions: false }],
    ["eval_target_ai_config", "list", `/targets/${EVAL_ID}/ai-configs`, { target_id: EVAL_ID }, {}],
    ["eval_target_ai_config", "get", aiConfigPath, { target_id: EVAL_ID, config_id: RUN_ID }, {}],
    ["eval_dataset", "list", "/dataset", { storage_type: "git" }, { storage_type: "git" }],
    ["eval_metric", "list", "/metrics", { source: "custom" }, { source: "custom" }],
    ["eval_metric_set", "list", "/metric-sets", { storage_type: "managed" }, { storage_type: "managed" }],
    ["eval_target", "list", "/targets", { storage_type: "git" }, { storage_type: "git" }],
    ["eval_run_by_eval", "list", `/evals/${EVAL_ID}/runs`, { eval_id: EVAL_ID, search: "run" }, { search: "run" }],
    ["eval_annotation", "list", "/observe/annotations", { online_eval_config_id: EVAL_ID }, { online_eval_config_id: EVAL_ID }],
  ] as const)("maps %s %s to %s with the backend query keys", async (resource, operation, path, input, params) => {
    const request = vi.fn().mockResolvedValue({ data: [], total_elements: 0 });
    await new Registry(makeConfig()).dispatch(makeClient(request), resource, operation, input);
    expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: "GET", path: root + path, params }));
  });

  it("gets a registry item using the untrimmed ID from compact harness_list output", async () => {
    const item = { id: " skill:team checklist?rev=2 ", identifier: "team-checklist", name: "Team checklist", type: "skill" };
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(Response.json({ data: [{ ...item, config: { steps: ["check"] } }], total_elements: 1 }))
      .mockResolvedValueOnce(Response.json(item));
    vi.stubGlobal("fetch", fetchMock);
    const { server } = createHarnessServer(makeConfig());
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "ai-evals-registry-test", version: "1.0.0" });

    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const resource_type = "eval_registry_item";
      const list = await client.callTool({ name: "harness_list", arguments: { resource_type, filters: { type: "skill" } } });
      expect(list.isError).not.toBe(true);
      expect(list.structuredContent).toMatchObject({ items: [item], total: 1 });
      const [listed] = (list.structuredContent as { items: typeof item[] }).items;
      expect(listed).not.toHaveProperty("config");

      const get = await client.callTool({ name: "harness_get", arguments: {
        resource_type, resource_id: listed!.id, params: { type: listed!.type },
      } });
      expect(get.isError).not.toBe(true);
      expect(get.structuredContent).toMatchObject(item);
      for (const resource_id of [" ", ".", ".."]) {
        const invalid = await client.callTool({ name: "harness_get", arguments: { resource_type, resource_id } });
        expect(invalid.isError).toBe(true);
      }
      expect(fetchMock.mock.calls.map(([url, init]) => {
        const { pathname, searchParams } = new URL(url);
        return [init.method, pathname, searchParams.get("type")];
      })).toEqual([
        ["GET", `${root}/registry`, "skill"],
        ["GET", `${root}/registry/%20skill%3Ateam%20checklist%3Frev%3D2%20`, "skill"],
      ]);
    } finally {
      await client.close();
      await server.close();
      vi.unstubAllGlobals();
    }
  });

  it("imports multipart and exports bounded JSONL through harness_execute", async () => {
    const jsonl = '{"input":"hello"}\n';
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(Response.json({ uuid: DATASET_ID }))
      .mockResolvedValueOnce(Response.json({ data: [{ item_identifier: "case-1" }], total_elements: 1 }))
      .mockResolvedValueOnce(new Response(jsonl, { headers: { "Content-Type": "application/x-ndjson" } }))
      .mockResolvedValueOnce(new Response(jsonl.repeat(7000), { headers: { "Content-Type": "application/x-ndjson" } }));
    vi.stubGlobal("fetch", fetchMock);
    const { server } = createHarnessServer(makeConfig({ HARNESS_AUTO_APPROVE_RISK: "medium_write" }));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "ai-evals-jsonl-test", version: "1.0.0" });

    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const execute = (args: Record<string, unknown>) => client.callTool({ name: "harness_execute", arguments: args });
      expect((await execute({ resource_type: "eval_dataset", action: "import_jsonl", body: { name: "Greetings", identifier: "greetings", jsonl } })).isError).not.toBe(true);
      const outputs = await execute({ resource_type: "eval_target", resource_id: EVAL_ID, action: "import_outputs_jsonl", body: { jsonl } });
      expect(outputs.structuredContent).toMatchObject({ items: [{ item_identifier: "case-1" }], total: 1 });
      const exportArgs = { resource_type: "eval_dataset", action: "export_jsonl", resource_id: DATASET_ID };
      expect((await execute(exportArgs)).structuredContent).toMatchObject({ format: "jsonl", content: jsonl });
      expect((await execute(exportArgs)).isError).toBe(true);

      expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
        `${root}/dataset/import`, `${root}/targets/${EVAL_ID}/outputs/import`,
        `${root}/dataset/${DATASET_ID}/export`, `${root}/dataset/${DATASET_ID}/export`,
      ]);
      for (const [, init] of fetchMock.mock.calls.slice(0, 2)) {
        expect(init.body).toBeInstanceOf(FormData);
        expect(await ((init.body as FormData).get("file") as Blob).text()).toBe(jsonl);
        expect(new Headers(init.headers).has("Content-Type")).toBe(false);
      }
      expect((fetchMock.mock.calls[0]![1].body as FormData).get("identifier")).toBe("greetings");
    } finally {
      await client.close();
      await server.close();
      vi.unstubAllGlobals();
    }
  });
});

// ─── Extractors ─────────────────────────────────────────────────────────────

describe("AI Evals extractors", () => {
  it("returns a run list whose generic id is usable for the next get call", async () => {
    const registry = new Registry(makeConfig());
    const mockRequest = vi.fn()
      .mockResolvedValueOnce({
        data: [{ run_id: RUN_ID, eval_id: EVAL_ID, name: "Run" }],
        total_elements: 1,
      })
      .mockResolvedValueOnce({ run_id: RUN_ID, eval_id: EVAL_ID, name: "Run" });

    const result = await registry.dispatch(makeClient(mockRequest), "eval_run", "list", {}) as {
      items: Array<Record<string, unknown>>;
      total: number;
    };

    expect(result).toEqual({
      items: [{ id: RUN_ID, run_id: RUN_ID, eval_id: EVAL_ID, name: "Run" }],
      total: 1,
    });
    await registry.dispatch(makeClient(mockRequest), "eval_run", "get", { run_id: result.items[0]!.id });
    expect(mockRequest.mock.calls[1][0].path).toMatch(new RegExp(`/runs/${RUN_ID}$`));
  });

  it("aiEvalsListExtract handles standard paginated response", () => {
    const result = aiEvalsListExtract({ data: [{ id: "1" }, { id: "2" }], total_elements: 5 });
    expect(result).toEqual({ items: [{ id: "1" }, { id: "2" }], total: 5 });
  });

  it("preserves id and uuid fields through compact list results", () => {
    const extracted = aiEvalsListExtract({
      data: [{ id: EVAL_ID, name: "Eval" }, { uuid: DATASET_ID, name: "Dataset" }],
      total_elements: 2,
    });

    expect(compactItems(extracted.items)).toEqual([
      { id: EVAL_ID, name: "Eval" },
      { uuid: DATASET_ID, name: "Dataset" },
    ]);
  });

  it.each([
    ["eval_dataset", { uuid: DATASET_ID, name: "Dataset" }, DATASET_ID],
    ["eval_dataset_item", { uuid: DATASET_ID, item_identifier: "row-1" }, DATASET_ID],
    ["eval_run", { run_id: RUN_ID, suite_run_id: SUITE_RUN_ID, eval_id: EVAL_ID }, RUN_ID],
    ["eval_run_by_eval", { run_id: RUN_ID, eval_id: EVAL_ID }, RUN_ID],
    ["eval_suite", { suite_id: EVAL_ID, name: "Suite" }, EVAL_ID],
    ["eval_suite_run", { suite_run_id: SUITE_RUN_ID, suite_id: EVAL_ID }, SUITE_RUN_ID],
  ])("%s list mirrors its declared primary key into id", (resourceType, row, expectedId) => {
    const extract = findResource(resourceType).operations.list!.responseExtractor!;
    const extracted = extract({ data: [row], total_elements: 1 }) as { items: unknown[] };

    expect(extracted.items).toEqual([{ id: expectedId, ...row }]);
  });

  it("keeps an existing id instead of overwriting it with a foreign key", () => {
    const extract = findResource("eval_run_item").operations.list!.responseExtractor!;
    const row = { id: METRIC_ID, run_id: RUN_ID, dataset_item_id: "row-1" };

    expect((extract({ data: [row], total_elements: 1 }) as { items: unknown[] }).items).toEqual([row]);
  });

  it("aiEvalsListExtract handles empty response", () => {
    const result = aiEvalsListExtract({});
    expect(result).toEqual({ items: [], total: 0 });
  });

  it("aiEvalsArrayExtract handles bare array", () => {
    const result = aiEvalsArrayExtract([{ id: "a" }, { id: "b" }]);
    expect(result).toEqual({ items: [{ id: "a" }, { id: "b" }], total: 2 });
  });

  it("aiEvalsArrayExtract handles non-array", () => {
    const result = aiEvalsArrayExtract("unexpected");
    expect(result).toEqual({ items: [], total: 0 });
  });
});
