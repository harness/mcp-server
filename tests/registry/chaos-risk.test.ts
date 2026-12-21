/**
 * Verifies scanned_risk, chaos_risk_rule, and chaos_risk_scan resource types:
 * request shape, scope params, query-param mapping, response extraction,
 * body builders (create/update for risk_scan), and execute actions.
 *
 * All three resources use the v3 chaos-manager API under /chaos/manager/api/v3/
 * with organizationIdentifier (not orgIdentifier) scope params and
 * identity-based path parameters.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ACCEPTED_CONFIRMATION, toolHandlerContext } from "../helpers/request-context.js";
import { Registry } from "../../src/registry/index.js";
import type { Config } from "../../src/config.js";
import type { HarnessClient } from "../../src/client/harness-client.js";
import type { ToolResult } from "../../src/utils/response-formatter.js";
import { registerListTool } from "../../src/tools/harness-list.js";
import { registerCreateTool } from "../../src/tools/harness-create.js";
import { registerUpdateTool } from "../../src/tools/harness-update.js";
import { registerExecuteTool } from "../../src/tools/harness-execute.js";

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
    ...overrides,
  };
}

function makeClient(requestFn?: (...args: unknown[]) => unknown): HarnessClient {
  return {
    request: requestFn ?? vi.fn().mockResolvedValue({}),
    account: "test-account",
  } as unknown as HarnessClient;
}

function makeMcpServer() {
  const tools = new Map<string, { handler: (...args: unknown[]) => Promise<ToolResult> }>();
  return {
    server: {
      getClientCapabilities: () => ({ elicitation: { form: {} } }),
      elicitInput: vi.fn().mockResolvedValue({ action: "accept" }),
    },
    registerTool: vi.fn((name: string, _schema: unknown, handler: (...args: unknown[]) => Promise<ToolResult>) => {
      tools.set(name, { handler });
    }),
    async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
      const tool = tools.get(name);
      if (!tool) throw new Error(`Tool "${name}" not registered`);
      return tool.handler(args, toolHandlerContext(new AbortController().signal, ACCEPTED_CONFIRMATION));
    },
  } as any;
}

function errorText(result: ToolResult): string {
  const item = result.content[0];
  if (!item || item.type !== "text") return "";
  return item.text;
}

// ─── scanned_risk ──────────────────────────────────────────────────────────────

describe("scanned_risk list/get", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("list: builds correct path and chaos scope params", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      data: [
        { identity: "sr-1", name: "Missing resource limits", severity: "HIGH" },
      ],
      pagination: { totalItems: 1 },
    });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "scanned_risk", "list", {
      org_id: "default",
      project_id: "chaos-proj",
    })) as { items: unknown[]; total: number };

    expect(mockRequest).toHaveBeenCalledOnce();
    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("GET");
    expect(call.path).toBe("/chaos/manager/api/v3/scanned-risks");
    expect(call.params).toMatchObject({
      organizationIdentifier: "default",
      projectIdentifier: "chaos-proj",
      page: "0",
      limit: "15",
    });
    expect(result.items).toHaveLength(1);
    expect(result.total).toBe(1);
  });

  it("list: maps all filter fields to correct query param names", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], pagination: { totalItems: 0 } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "scanned_risk", "list", {
      org_id: "org1",
      project_id: "proj1",
      search: "limits",
      sort_field: "severity",
      sort_ascending: true,
      severity: "HIGH",
      risk_rule_id: "rule-abc",
      validation_type: "Confirmed",
      service_identity: "svc-1",
      environment_identity: "env-1",
      agent_identity: "agent-1",
      start_time: 1700000000,
      end_time: 1700100000,
      include_all_scope: true,
      tags: "team:platform",
    });

    const params = mockRequest.mock.calls[0][0].params;
    expect(params.search).toBe("limits");
    expect(params.sortField).toBe("severity");
    expect(params.sortAscending).toBe(true);
    expect(params.severity).toBe("HIGH");
    expect(params.riskRuleId).toBe("rule-abc");
    expect(params.validationType).toBe("Confirmed");
    expect(params.serviceIdentity).toBe("svc-1");
    expect(params.environmentIdentity).toBe("env-1");
    expect(params.agentIdentity).toBe("agent-1");
    expect(params.startTime).toBe(1700000000);
    expect(params.endTime).toBe(1700100000);
    expect(params.includeAllScope).toBe(true);
    expect(params.tags).toBe("team:platform");
  });

  it("get: builds correct path with identity param and unwraps scannedRisk envelope", async () => {
    // Backend returns { scannedRisk: ScannedRisk } — extractor must unwrap so
    // callers see the entity at the root like every other *.get op.
    const mockRequest = vi.fn().mockResolvedValue({
      scannedRisk: {
        identity: "sr-1",
        name: "Missing resource limits",
        severity: "HIGH",
        riskRuleId: "rule-abc",
      },
    });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "scanned_risk", "get", {
      identity: "sr-1",
      org_id: "default",
      project_id: "chaos-proj",
    })) as Record<string, unknown>;

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("GET");
    expect(call.path).toBe("/chaos/manager/api/v3/scanned-risks/sr-1");
    expect(result.identity).toBe("sr-1");
    expect(result.severity).toBe("HIGH");
    expect(result.riskRuleId).toBe("rule-abc");
    expect(result.scannedRisk).toBeUndefined();
  });

  it("get: leaves already-unwrapped responses untouched (defensive)", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      identity: "sr-2",
      severity: "MEDIUM",
    });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "scanned_risk", "get", {
      identity: "sr-2",
      org_id: "default",
      project_id: "chaos-proj",
    })) as Record<string, unknown>;

    expect(result.identity).toBe("sr-2");
    expect(result.severity).toBe("MEDIUM");
  });
});

describe("scanned_risk execute actions", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("occurrences: GETs occurrences sub-resource with query params and extracts paginated response", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      data: [{ scanId: "scan-1", timestamp: 1700000000 }],
      pagination: { totalItems: 3 },
    });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatchExecute(client, "scanned_risk", "occurrences", {
      identity: "sr-1",
      org_id: "default",
      project_id: "chaos-proj",
      page: 0,
      limit: 10,
      scan_type: "PipelineExecution",
      start_time: 1700000000,
      end_time: 1700100000,
    })) as { items: unknown[]; total: number };

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("GET");
    expect(call.path).toBe("/chaos/manager/api/v3/scanned-risks/sr-1/occurrences");
    expect(call.params.scanType).toBe("PipelineExecution");
    expect(call.params.startTime).toBe(1700000000);
    expect(call.params.endTime).toBe(1700100000);
    // chaosPageExtract unwraps { data, pagination } into { items, total }
    expect(result.items).toHaveLength(1);
    expect(result.total).toBe(3);
    expect((result.items[0] as Record<string, unknown>).scanId).toBe("scan-1");
  });

  it("summary_by_service: POSTs to summary endpoint with query params and extracts paginated response", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      data: [{ serviceIdentity: "svc-1", totalRisks: 5 }],
      pagination: { totalItems: 2 },
    });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatchExecute(client, "scanned_risk", "summary_by_service", {
      org_id: "default",
      project_id: "chaos-proj",
      service_type: "Kubernetes",
      environment_identity: "env-1",
      start_time: 1700000000,
      end_time: 1700100000,
    })) as { items: unknown[]; total: number };

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/chaos/manager/api/v3/scanned-risks/summary");
    expect(call.params.serviceType).toBe("Kubernetes");
    expect(call.params.environmentIdentity).toBe("env-1");
    // bodyBuilder returns {}, but the registry injects scope params into POST bodies
    expect(call.body).toMatchObject({});
    // chaosPageExtract unwraps { data, pagination } into { items, total }
    expect(result.items).toHaveLength(1);
    expect(result.total).toBe(2);
    expect((result.items[0] as Record<string, unknown>).serviceIdentity).toBe("svc-1");
  });
});

// ─── chaos_risk_rule ───────────────────────────────────────────────────────────

describe("chaos_risk_rule list/get", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("list: builds correct path and chaos scope params", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      data: [
        { identity: "rule-1", name: "No CPU limits", isSystem: true },
      ],
      pagination: { totalItems: 1 },
    });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "chaos_risk_rule", "list", {
      org_id: "default",
      project_id: "chaos-proj",
    })) as { items: unknown[]; total: number };

    expect(mockRequest).toHaveBeenCalledOnce();
    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("GET");
    expect(call.path).toBe("/chaos/manager/api/v3/risk-rules");
    expect(call.params).toMatchObject({
      page: "0",
      limit: "15",
    });
    expect(call.params.organizationIdentifier).toBeUndefined();
    expect(call.params.projectIdentifier).toBeUndefined();
    expect(result.items).toHaveLength(1);
    expect(result.total).toBe(1);
  });

  it("list: maps all filter fields to correct query param names", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], pagination: { totalItems: 0 } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_rule", "list", {
      org_id: "org1",
      project_id: "proj1",
      search: "cpu",
      sort_field: "name",
      sort_ascending: false,
      tags: "category:resource",
      is_system: true,
      data_source: "manifest",
      include_all_scope: true,
    });

    const params = mockRequest.mock.calls[0][0].params;
    expect(params.search).toBe("cpu");
    expect(params.sortField).toBe("name");
    expect(params.sortAscending).toBe(false);
    expect(params.tags).toBe("category:resource");
    expect(params.isSystem).toBe(true);
    expect(params.dataSource).toBe("manifest");
    expect(params.includeAllScope).toBeUndefined();
    expect(params.organizationIdentifier).toBeUndefined();
    expect(params.projectIdentifier).toBeUndefined();
  });

  it("get: builds correct path with identity param", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      identity: "rule-1",
      name: "No CPU limits",
      severity: "MEDIUM",
      isSystem: true,
    });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "chaos_risk_rule", "get", {
      identity: "rule-1",
      org_id: "default",
      project_id: "chaos-proj",
    })) as Record<string, unknown>;

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("GET");
    expect(call.path).toBe("/chaos/manager/api/v3/risk-rules/rule-1");
    expect(call.params.organizationIdentifier).toBeUndefined();
    expect(call.params.projectIdentifier).toBeUndefined();
    expect(result.identity).toBe("rule-1");
    expect(result.isSystem).toBe(true);
  });
});

// ─── chaos_risk_scan ───────────────────────────────────────────────────────────

describe("chaos_risk_scan list/get", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("list: builds correct path and chaos scope params with defaults", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      data: [
        { identity: "scan-1", name: "nightly-scan", status: "COMPLETED", scanType: "PipelineExecution" },
      ],
      pagination: { totalItems: 1 },
    });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "chaos_risk_scan", "list", {
      org_id: "default",
      project_id: "chaos-proj",
    })) as { items: unknown[]; total: number };

    expect(mockRequest).toHaveBeenCalledOnce();
    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("GET");
    expect(call.path).toBe("/chaos/manager/api/v3/risk-scans");
    expect(call.params).toMatchObject({
      organizationIdentifier: "default",
      projectIdentifier: "chaos-proj",
      page: "0",
      limit: "15",
    });
    expect(result.items).toHaveLength(1);
    expect(result.total).toBe(1);
  });

  it("list: maps all filter fields to correct query param names", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], pagination: { totalItems: 0 } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_scan", "list", {
      org_id: "org1",
      project_id: "proj1",
      search: "nightly",
      sort_field: "createdAt",
      sort_ascending: true,
      tags: "env:prod",
      scan_type: "PipelineExecution",
      status: "COMPLETED",
      pipeline_identity: "deploy-pipeline",
      agent_identity: "agent-1",
      environment_identity: "env-prod",
      repo_url: "github.com/acme/payments",
      start_time: 1700000000,
      end_time: 1700100000,
    });

    const params = mockRequest.mock.calls[0][0].params;
    expect(params.search).toBe("nightly");
    expect(params.sortField).toBe("createdAt");
    expect(params.sortAscending).toBe(true);
    expect(params.tags).toBe("env:prod");
    expect(params.scanType).toBe("PipelineExecution");
    expect(params.status).toBe("COMPLETED");
    expect(params.pipelineIdentity).toBe("deploy-pipeline");
    expect(params.agentIdentity).toBe("agent-1");
    expect(params.environmentIdentity).toBe("env-prod");
    expect(params.repoURL).toBe("github.com/acme/payments");
    expect(params.startTime).toBe(1700000000);
    expect(params.endTime).toBe(1700100000);
  });

  it("list: canonicalizes a CodeRepository scan_type filter", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], pagination: { totalItems: 0 } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_scan", "list", {
      org_id: "org1",
      project_id: "proj1",
      scan_type: "coderepository",
    });

    expect(mockRequest.mock.calls[0][0].params.scanType).toBe("CodeRepository");
  });

  it("get: builds correct path with identity param", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      identity: "scan-1",
      name: "nightly-scan",
      status: "COMPLETED",
      scanType: "PipelineExecution",
    });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "chaos_risk_scan", "get", {
      identity: "scan-1",
      org_id: "default",
      project_id: "chaos-proj",
    })) as Record<string, unknown>;

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("GET");
    expect(call.path).toBe("/chaos/manager/api/v3/risk-scans/scan-1");
    expect(result.identity).toBe("scan-1");
    expect(result.status).toBe("COMPLETED");
  });
});

describe("chaos_risk_scan create", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("create: POSTs to /v3/risk-scans with correct body shape", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ identity: "new-scan", name: "New Scan" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_scan", "create", {
      org_id: "default",
      project_id: "chaos-proj",
      body: {
        identity: "new-scan",
        name: "New Scan",
        description: "Weekly risk scan",
        tags: ["env:prod", "team:platform"],
        scanType: "DiscoveryAgent",
        source: { agentIdentity: "agent-1" },
      },
    });

    expect(mockRequest).toHaveBeenCalledOnce();
    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/chaos/manager/api/v3/risk-scans");
    expect(call.params).toMatchObject({
      organizationIdentifier: "default",
      projectIdentifier: "chaos-proj",
    });
    expect(call.body).toMatchObject({
      identity: "new-scan",
      name: "New Scan",
      description: "Weekly risk scan",
      tags: ["env:prod", "team:platform"],
      scanType: "DiscoveryAgent",
      source: { agentIdentity: "agent-1" },
    });
  });

  it("create: accepts scan_type snake_case alias", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ identity: "scan-2" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_scan", "create", {
      org_id: "org1",
      project_id: "proj1",
      body: {
        identity: "scan-2",
        name: "Scan 2",
        scan_type: "PipelineExecution",
        source: { pipeline: { pipelineIdentity: "deploy" } },
      },
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.body.scanType).toBe("PipelineExecution");
  });

  it("create: omits optional fields when not provided", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ identity: "scan-3" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_scan", "create", {
      org_id: "org1",
      project_id: "proj1",
      body: {
        identity: "scan-3",
        name: "Scan 3",
        scanType: "DiscoveryAgent",
        source: { discoveryAgent: { agentIdentity: "agent-1" } },
      },
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.body.identity).toBe("scan-3");
    expect(call.body.name).toBe("Scan 3");
    expect(call.body.description).toBeUndefined();
    expect(call.body.tags).toBeUndefined();
  });

  it("create: throws locally when required fields are missing", async () => {
    const mockRequest = vi.fn();
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "chaos_risk_scan", "create", {
        org_id: "org1",
        project_id: "proj1",
        body: { name: "incomplete" },
      }),
    ).rejects.toThrow(/Missing required field\(s\).*identity.*scanType.*source/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("create: throws when identity is missing", async () => {
    const mockRequest = vi.fn();
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "chaos_risk_scan", "create", {
        org_id: "org1",
        project_id: "proj1",
        body: {
          name: "scan",
          scanType: "DiscoveryAgent",
          source: { discoveryAgent: { agentIdentity: "a" } },
        },
      }),
    ).rejects.toThrow(/Missing required field\(s\).*identity/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("create: preserves explicit empty description and empty tags array (not dropped by truthiness)", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ identity: "scan-empty" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_scan", "create", {
      org_id: "org1",
      project_id: "proj1",
      body: {
        identity: "scan-empty",
        name: "Scan Empty",
        description: "",
        tags: [],
        scanType: "DiscoveryAgent",
        source: { discoveryAgent: { agentIdentity: "a" } },
      },
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.body.description).toBe("");
    expect(call.body.tags).toEqual([]);
  });
});

describe("chaos_risk_scan update", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("update: PUTs to /v3/risk-scans/{identity} with partial body", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ identity: "scan-1", name: "Updated Scan" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_scan", "update", {
      identity: "scan-1",
      org_id: "default",
      project_id: "chaos-proj",
      body: {
        name: "Updated Scan",
        description: "Updated description",
        tags: ["updated"],
      },
    });

    expect(mockRequest).toHaveBeenCalledOnce();
    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("PUT");
    expect(call.path).toBe("/chaos/manager/api/v3/risk-scans/scan-1");
    expect(call.body).toMatchObject({
      name: "Updated Scan",
      description: "Updated description",
      tags: ["updated"],
    });
  });

  it("update: omits fields not provided in body", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ identity: "scan-1" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_scan", "update", {
      identity: "scan-1",
      org_id: "org1",
      project_id: "proj1",
      body: { name: "Only Name" },
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.body.name).toBe("Only Name");
    expect(call.body.description).toBeUndefined();
    expect(call.body.tags).toBeUndefined();
    expect(call.body.source).toBeUndefined();
    expect(call.body.status).toBeUndefined();
    expect(call.body.errorMessage).toBeUndefined();
  });

  it("update: passes source, status, and errorMessage through", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ identity: "scan-1" });
    const client = makeClient(mockRequest);
    const source = {
      codeRepository: { repoURL: "github.com/acme/payments", commitSHA: "abc", scope: "branch", branch: "main" },
    };

    await registry.dispatch(client, "chaos_risk_scan", "update", {
      identity: "scan-1",
      org_id: "org1",
      project_id: "proj1",
      body: { source, status: "ANALYSING" },
    });

    expect(mockRequest.mock.calls[0][0].body).toMatchObject({ source, status: "ANALYSING" });

    await registry.dispatch(client, "chaos_risk_scan", "update", {
      identity: "scan-1",
      org_id: "org1",
      project_id: "proj1",
      body: { status: "ERRORED", errorMessage: "clone failed" },
    });

    expect(mockRequest.mock.calls[1][0].body).toMatchObject({ status: "ERRORED", errorMessage: "clone failed" });
  });
});

describe("chaos_risk_scan public handlers", () => {
  const scope = { org_id: "org1", project_id: "proj1" };
  const ciSource = {
    codeRepository: {
      repoURL: "github.com/acme/payments",
      scope: "pullRequest",
      pullRequestNumber: "42",
      targetBranch: "main",
      baseSHA: "def456",
    },
  };

  function handlers(mockRequest: ReturnType<typeof vi.fn>) {
    const registry = new Registry(makeConfig());
    const client = makeClient(mockRequest);
    const server = makeMcpServer();
    const config = makeConfig();
    registerListTool(server, registry, client);
    registerCreateTool(server, registry, client, config);
    registerUpdateTool(server, registry, client, config);
    registerExecuteTool(server, registry, client, config);
    return server;
  }

  it("advertises repo_url and QUEUED on the list contract", () => {
    const def = new Registry(makeConfig()).getResource("chaos_risk_scan");
    const status = def.listFilterFields?.find((field) => field.name === "status");
    const repo = def.listFilterFields?.find((field) => field.name === "repo_url");
    expect(status?.enum).toContain("QUEUED");
    expect(status?.description).toContain("QUEUED");
    expect(repo?.name).toBe("repo_url");
    expect(def.operations.list?.description).toContain("repo_url");
    expect(def.operations.list?.description).not.toMatch(/\brepoURL\b/);
  });

  it("harness_list sends repo_url and canonicalizes queued and ciriskscan", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], pagination: { totalItems: 0 } });
    const server = handlers(mockRequest);

    const result = await server.call("harness_list", {
      resource_type: "chaos_risk_scan",
      ...scope,
      filters: { repo_url: "github.com/acme/payments", status: "queued", scan_type: "ciriskscan" },
    });

    expect(result.isError).toBeUndefined();
    const params = mockRequest.mock.calls[0][0].params;
    expect(params.repoURL).toBe("github.com/acme/payments");
    expect(params.status).toBe("QUEUED");
    expect(params.scanType).toBe("CIRiskScan");
  });

  it("harness_create defaults CIRiskScan to External and keeps the pull request source", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ identity: "ci-scan-1" });
    const server = handlers(mockRequest);

    const result = await server.call("harness_create", {
      resource_type: "chaos_risk_scan",
      ...scope,
      confirm: true,
      body: { identity: "ci-scan-1", name: "CI scan", scanType: "CIRiskScan", source: ciSource },
    });

    expect(result.isError).toBeUndefined();
    expect(mockRequest.mock.calls[0][0].method).toBe("POST");
    expect(mockRequest.mock.calls[0][0].path).toBe("/chaos/manager/api/v3/risk-scans");
    expect(mockRequest.mock.calls[0][0].body).toMatchObject({
      scanType: "CIRiskScan",
      detectionMethod: "External",
      source: ciSource,
    });
  });

  it("harness_update forwards source, status, and errorMessage", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ identity: "scan-1" });
    const server = handlers(mockRequest);
    const source = {
      codeRepository: { repoURL: "github.com/acme/payments", commitSHA: "abc", scope: "branch", branch: "main" },
    };

    const analysing = await server.call("harness_update", {
      resource_type: "chaos_risk_scan",
      resource_id: "scan-1",
      ...scope,
      confirm: true,
      body: { source, status: "ANALYSING" },
    });
    expect(analysing.isError).toBeUndefined();
    expect(mockRequest.mock.calls[0][0].method).toBe("PUT");
    expect(mockRequest.mock.calls[0][0].path).toBe("/chaos/manager/api/v3/risk-scans/scan-1");
    expect(mockRequest.mock.calls[0][0].body).toMatchObject({ source, status: "ANALYSING" });

    const errored = await server.call("harness_update", {
      resource_type: "chaos_risk_scan",
      resource_id: "scan-1",
      ...scope,
      confirm: true,
      body: { status: "ERRORED", errorMessage: "clone failed" },
    });
    expect(errored.isError).toBeUndefined();
    expect(mockRequest.mock.calls[1][0].body).toMatchObject({ status: "ERRORED", errorMessage: "clone failed" });
  });

  it("harness_execute submit_findings forwards commitSHA and rejects blank or non-string values", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ accepted: 0 });
    const server = handlers(mockRequest);
    const commitSHA = "abc123def456abc123def456abc123def456abc1";

    const ok = await server.call("harness_execute", {
      resource_type: "chaos_risk_scan",
      action: "submit_findings",
      resource_id: "ci-scan-1",
      ...scope,
      confirm: true,
      body: { findings: [], commitSHA },
    });
    expect(ok.isError).toBeUndefined();
    expect(mockRequest.mock.calls[0][0].method).toBe("POST");
    expect(mockRequest.mock.calls[0][0].path).toBe("/chaos/manager/api/v3/risk-scans/ci-scan-1/findings");
    expect(mockRequest.mock.calls[0][0].body).toMatchObject({ findings: [], commitSHA });

    for (const bad of ["", "   ", 123]) {
      mockRequest.mockClear();
      const rejected = await server.call("harness_execute", {
        resource_type: "chaos_risk_scan",
        action: "submit_findings",
        resource_id: "ci-scan-1",
        ...scope,
        confirm: true,
        body: { findings: [], commitSHA: bad },
      });
      expect(rejected.isError).toBe(true);
      expect(errorText(rejected)).toMatch(/commitSHA must be a non-empty string/);
      expect(mockRequest).not.toHaveBeenCalled();
    }
  });
});

describe("chaos_risk_scan delete", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("delete: DELETEs /v3/risk-scans/{identity}", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_scan", "delete", {
      identity: "scan-1",
      org_id: "default",
      project_id: "chaos-proj",
    });

    expect(mockRequest).toHaveBeenCalledOnce();
    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("DELETE");
    expect(call.path).toBe("/chaos/manager/api/v3/risk-scans/scan-1");
    expect(call.params).toMatchObject({
      organizationIdentifier: "default",
      projectIdentifier: "chaos-proj",
    });
  });
});

describe("chaos_risk_scan execute actions", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("retry: POSTs to /v3/risk-scans/{identity}/retry with empty body", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ identity: "scan-1", status: "PENDING" });
    const client = makeClient(mockRequest);

    await registry.dispatchExecute(client, "chaos_risk_scan", "retry", {
      identity: "scan-1",
      org_id: "default",
      project_id: "chaos-proj",
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/chaos/manager/api/v3/risk-scans/scan-1/retry");
    // bodyBuilder returns {}, but the registry injects scope params into POST bodies
    expect(call.body).toMatchObject({});
  });

  it("abort: POSTs to /v3/risk-scans/{identity}/abort with empty body", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ identity: "scan-1", status: "ABORTED" });
    const client = makeClient(mockRequest);

    await registry.dispatchExecute(client, "chaos_risk_scan", "abort", {
      identity: "scan-1",
      org_id: "default",
      project_id: "chaos-proj",
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/chaos/manager/api/v3/risk-scans/scan-1/abort");
    // bodyBuilder returns {}, but the registry injects scope params into POST bodies
    expect(call.body).toMatchObject({});
  });

  it("report: GETs /v3/risk-scans/{identity}/report", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ findings: [], totalFindings: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatchExecute(client, "chaos_risk_scan", "report", {
      identity: "scan-1",
      org_id: "default",
      project_id: "chaos-proj",
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("GET");
    expect(call.path).toBe("/chaos/manager/api/v3/risk-scans/scan-1/report");
  });

  it("report_download: GETs /v3/risk-scans/{identity}/report/download", async () => {
    const mockRequest = vi.fn().mockResolvedValue("csv-content");
    const client = makeClient(mockRequest);

    await registry.dispatchExecute(client, "chaos_risk_scan", "report_download", {
      identity: "scan-1",
      org_id: "default",
      project_id: "chaos-proj",
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("GET");
    expect(call.path).toBe("/chaos/manager/api/v3/risk-scans/scan-1/report/download");
  });

  it("heatmap: GETs /v3/risk-scans/{identity}/heatmap with pagination and extracts heatmap rows", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      summary: { score: 333, totalRisks: 15 },
      riskRules: [{ identity: "r1", name: "Missing probes" }],
      rows: [{ serviceIdentity: "svc-1", serviceName: "nginx-deployment", cells: [] }],
      pagination: { totalItems: 5 },
    });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatchExecute(client, "chaos_risk_scan", "heatmap", {
      identity: "scan-1",
      org_id: "default",
      project_id: "chaos-proj",
      page: 0,
      limit: 20,
      search: "svc",
    })) as {
      summary?: unknown;
      riskRules?: unknown[];
      items: unknown[];
      total: number;
    };

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("GET");
    expect(call.path).toBe("/chaos/manager/api/v3/risk-scans/scan-1/heatmap");
    expect(call.params.page).toBe(0);
    expect(call.params.limit).toBe(20);
    expect(call.params.search).toBe("svc");
    // chaosHeatmapExtract unwraps { rows, riskRules, summary, pagination }
    expect(result.items).toHaveLength(1);
    expect(result.total).toBe(5);
    expect(result.riskRules).toHaveLength(1);
    expect(result.summary).toEqual({ score: 333, totalRisks: 15 });
  });

  it("submit_findings: POSTs findings to /v3/risk-scans/{identity}/findings", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ accepted: 1 });
    const client = makeClient(mockRequest);
    const findings = [{ riskRuleId: "code-outbound-call-without-timeout", riskName: "No timeout" }];

    await registry.dispatchExecute(client, "chaos_risk_scan", "submit_findings", {
      identity: "code-scan-1",
      org_id: "default",
      project_id: "chaos-proj",
      body: { findings },
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/chaos/manager/api/v3/risk-scans/code-scan-1/findings");
    expect(call.body).toMatchObject({ findings });
  });

  it("submit_findings: includes commitSHA in the body when provided", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ accepted: 0 });
    const client = makeClient(mockRequest);
    const findings: unknown[] = [];

    await registry.dispatchExecute(client, "chaos_risk_scan", "submit_findings", {
      identity: "ci-scan-1",
      org_id: "default",
      project_id: "chaos-proj",
      body: { findings, commitSHA: "abc123def456abc123def456abc123def456abc1" },
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.body).toMatchObject({
      findings,
      commitSHA: "abc123def456abc123def456abc123def456abc1",
    });
  });

  it("submit_findings: rejects a missing findings array and more than 100 findings", async () => {
    const mockRequest = vi.fn();
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatchExecute(client, "chaos_risk_scan", "submit_findings", {
        identity: "code-scan-1", org_id: "o", project_id: "p", body: {},
      }),
    ).rejects.toThrow(/findings/);
    await expect(
      registry.dispatchExecute(client, "chaos_risk_scan", "submit_findings", {
        identity: "code-scan-1", org_id: "o", project_id: "p",
        body: { findings: Array.from({ length: 101 }, () => ({})) },
      }),
    ).rejects.toThrow(/At most 100 findings/);
    expect(mockRequest).not.toHaveBeenCalled();
  });
});

describe("chaos_risk_scan create (CodeRepository)", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("defaults detectionMethod to External for CodeRepository scans", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ identity: "code-scan-1" });
    const client = makeClient(mockRequest);
    const source = { codeRepository: { repoURL: "github.com/acme/payments", commitSHA: "abc123" } };

    await registry.dispatch(client, "chaos_risk_scan", "create", {
      org_id: "o",
      project_id: "p",
      body: { identity: "code-scan-1", name: "Code scan", scanType: "CodeRepository", source },
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.body).toMatchObject({ scanType: "CodeRepository", detectionMethod: "External", source });
  });

  it("defaults detectionMethod to External for CIRiskScan and keeps the pull request source", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ identity: "ci-scan-1" });
    const client = makeClient(mockRequest);
    const source = {
      codeRepository: {
        repoURL: "github.com/acme/payments",
        commitSHA: "abc123",
        scope: "pullRequest",
        pullRequestNumber: "42",
        targetBranch: "main",
        baseSHA: "def456",
      },
    };

    await registry.dispatch(client, "chaos_risk_scan", "create", {
      org_id: "o",
      project_id: "p",
      body: { identity: "ci-scan-1", name: "CI scan", scanType: "CIRiskScan", source },
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.body).toMatchObject({ scanType: "CIRiskScan", detectionMethod: "External", source });
  });

  it("passes an explicit detectionMethod through and omits it when absent for other types", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_scan", "create", {
      org_id: "o", project_id: "p",
      body: { identity: "s1", name: "S1", scanType: "DiscoveryAgent", detectionMethod: "RiskAnalyzer", source: { discoveryAgent: {} } },
    });
    await registry.dispatch(client, "chaos_risk_scan", "create", {
      org_id: "o", project_id: "p",
      body: { identity: "s2", name: "S2", scanType: "DiscoveryAgent", source: { discoveryAgent: {} } },
    });

    expect(mockRequest.mock.calls[0][0].body.detectionMethod).toBe("RiskAnalyzer");
    expect(mockRequest.mock.calls[1][0].body.detectionMethod).toBeUndefined();
  });
});

describe("chaos_risk_rule create/update/delete", () => {
  let registry: Registry;
  const ruleBody = {
    identity: "code-outbound-call-without-timeout",
    name: "Outbound call without timeout",
    severity: "High",
    category: "Dependency",
    spec: {
      faults: ["pod-network-latency"],
      prompt: { do: ["http.Client{} without Timeout"], outcome: ["p99 stays bounded under pod-network-latency"] },
    },
  };

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("create: POSTs to /v3/risk-rules and defaults spec.dataSource to SourceCode", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ identity: ruleBody.identity });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_rule", "create", {
      org_id: "default", project_id: "chaos-proj", body: ruleBody,
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/chaos/manager/api/v3/risk-rules");
    expect(call.params.organizationIdentifier).toBeUndefined();
    expect(call.params.projectIdentifier).toBeUndefined();
    expect(call.body).toMatchObject({
      identity: ruleBody.identity,
      severity: "High",
      category: "Dependency",
      spec: { dataSource: ["SourceCode"], faults: ["pod-network-latency"] },
    });
  });

  it("create: throws locally without identity or faults", async () => {
    const mockRequest = vi.fn();
    const client = makeClient(mockRequest);
    const { identity: _identity, ...noIdentity } = ruleBody;

    await expect(
      registry.dispatch(client, "chaos_risk_rule", "create", { org_id: "o", project_id: "p", body: noIdentity }),
    ).rejects.toThrow(/identity/);
    await expect(
      registry.dispatch(client, "chaos_risk_rule", "create", {
        org_id: "o", project_id: "p", body: { ...ruleBody, spec: { ...ruleBody.spec, faults: [] } },
      }),
    ).rejects.toThrow(/spec.faults/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("create: accepts a slug identity with no prefix", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_rule", "create", {
      org_id: "o", project_id: "p",
      body: { ...ruleBody, identity: "retry-without-backoff" },
    });

    expect(mockRequest.mock.calls[0][0].body.identity).toBe("retry-without-backoff");
    expect(mockRequest.mock.calls[0][0].body.confirmNewRule).toBeUndefined();
  });

  it("create: accepts the shortest and longest identities the API accepts", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    for (const identity of ["a", "a".repeat(64)]) {
      await registry.dispatch(client, "chaos_risk_rule", "create", {
        org_id: "o", project_id: "p", body: { ...ruleBody, identity },
      });
    }

    expect(mockRequest.mock.calls.map((c) => c[0].body.identity)).toEqual(["a", "a".repeat(64)]);
  });

  it("create: sends confirmNewRule only when the user accepts a new rule", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_rule", "create", {
      org_id: "o", project_id: "p",
      body: { ...ruleBody, identity: "retry-without-backoff", confirmNewRule: true },
    });

    expect(mockRequest.mock.calls[0][0].body.confirmNewRule).toBe(true);
  });

  it("create: rejects an identity that is not a lowercase slug", async () => {
    const mockRequest = vi.fn();
    const client = makeClient(mockRequest);

    for (const identity of ["code-Outbound_Call", "has space", "a".repeat(65), "-", "-retry", "retry-"]) {
      await expect(
        registry.dispatch(client, "chaos_risk_rule", "create", {
          org_id: "o", project_id: "p", body: { ...ruleBody, identity },
        }),
      ).rejects.toThrow(/identity must match/);
    }
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("update: PUTs to /v3/risk-rules/{identity} without identity in the body", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);
    const { identity, ...body } = ruleBody;
    const updateBody = { ...body, spec: { ...ruleBody.spec, dataSource: ["SourceCode"] } };

    await registry.dispatch(client, "chaos_risk_rule", "update", {
      identity, org_id: "o", project_id: "p", body: updateBody,
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("PUT");
    expect(call.path).toBe(`/chaos/manager/api/v3/risk-rules/${identity}`);
    expect(call.params.organizationIdentifier).toBeUndefined();
    expect(call.params.projectIdentifier).toBeUndefined();
    expect(call.body.identity).toBeUndefined();
    expect(call.body).toMatchObject({ name: ruleBody.name, spec: { dataSource: ["SourceCode"] } });
  });

  it("delete: DELETEs /v3/risk-rules/{identity}", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ success: true });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_rule", "delete", {
      identity: "code-x-rule", org_id: "o", project_id: "p",
    });

    const call = mockRequest.mock.calls[0][0];
    expect(call.method).toBe("DELETE");
    expect(call.path).toBe("/chaos/manager/api/v3/risk-rules/code-x-rule");
    expect(call.params.organizationIdentifier).toBeUndefined();
    expect(call.params.projectIdentifier).toBeUndefined();
  });

  it("update: an ApplicationManifest body that omits spec.dataSource fails locally", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);
    const { identity, ...body } = ruleBody;
    const manifestSpec = {
      includeInPassiveScan: true,
      faults: ["pod-delete"],
      prompt: {
        do: ["Deployment has no matching PodDisruptionBudget"],
        outcome: ["pod-delete stays within the disruption budget"],
      },
    };

    await expect(
      registry.dispatch(client, "chaos_risk_rule", "update", {
        identity,
        org_id: "o",
        project_id: "p",
        body: {
          ...body,
          description: "A deployment has no PodDisruptionBudget.",
          tags: ["manifest"],
          spec: manifestSpec,
        },
      }),
    ).rejects.toThrow(/spec\.dataSource/);
    expect(mockRequest).not.toHaveBeenCalled();

    await registry.dispatch(client, "chaos_risk_rule", "update", {
      identity,
      org_id: "o",
      project_id: "p",
      body: {
        ...body,
        description: "A deployment has no PodDisruptionBudget.",
        tags: ["manifest"],
        spec: { ...manifestSpec, dataSource: ["ApplicationManifest"] },
      },
    });
    expect(mockRequest.mock.calls[0][0].body.spec.dataSource).toEqual(["ApplicationManifest"]);

    const rule = registry.getResource("chaos_risk_rule");
    expect(rule.description).toContain(
      "the chaos faults (spec.faults) that prove the risk for SourceCode and ApplicationManifest rules",
    );
    const update = rule.operations.update!;
    expect(update.description).toContain(
      "resupply the current description, tags, spec.dataSource and spec.includeInPassiveScan",
    );
    expect(update.bodySchema?.description).toContain(
      "resupply the current spec.dataSource and spec.includeInPassiveScan",
    );
  });

  it("update: throws locally when a required field or a fault is missing", async () => {
    const mockRequest = vi.fn();
    const client = makeClient(mockRequest);
    const { identity, severity: _severity, ...noSeverity } = ruleBody;

    await expect(
      registry.dispatch(client, "chaos_risk_rule", "update", { identity, org_id: "o", project_id: "p", body: noSeverity }),
    ).rejects.toThrow(/severity/);
    await expect(
      registry.dispatch(client, "chaos_risk_rule", "update", {
        identity, org_id: "o", project_id: "p",
        body: { ...ruleBody, spec: { ...ruleBody.spec, dataSource: ["SourceCode"], faults: [] } },
      }),
    ).rejects.toThrow(/spec.faults/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("create: accepts an ApplicationManifest identity with no prefix", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_rule", "create", {
      org_id: "o", project_id: "p",
      body: {
        ...ruleBody,
        identity: "missing-pdb",
        spec: { ...ruleBody.spec, dataSource: ["ApplicationManifest"] },
      },
    });

    const body = mockRequest.mock.calls[0][0].body;
    expect(body.identity).toBe("missing-pdb");
    expect(body.spec.dataSource).toEqual(["ApplicationManifest"]);
  });

  it("create: rejects an unknown dataSource and a prompt missing do or outcome", async () => {
    const mockRequest = vi.fn();
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "chaos_risk_rule", "create", {
        org_id: "o", project_id: "p",
        body: { ...ruleBody, spec: { ...ruleBody.spec, dataSource: ["Logs"] } },
      }),
    ).rejects.toThrow(/spec\.dataSource/);
    await expect(
      registry.dispatch(client, "chaos_risk_rule", "create", {
        org_id: "o", project_id: "p",
        body: { ...ruleBody, spec: { ...ruleBody.spec, dataSource: ["SourceCode", "ApplicationManifest"] } },
      }),
    ).rejects.toThrow(/spec\.dataSource/);
    await expect(
      registry.dispatch(client, "chaos_risk_rule", "create", {
        org_id: "o", project_id: "p",
        body: { ...ruleBody, spec: { faults: ["pod-delete"], prompt: { outcome: ["hypothesis"] } } },
      }),
    ).rejects.toThrow(/spec\.prompt\.do/);
    await expect(
      registry.dispatch(client, "chaos_risk_rule", "create", {
        org_id: "o", project_id: "p",
        body: { ...ruleBody, spec: { faults: ["pod-delete"], prompt: { do: [""], outcome: ["hypothesis"] } } },
      }),
    ).rejects.toThrow(/spec\.prompt\.do/);
    await expect(
      registry.dispatch(client, "chaos_risk_rule", "create", {
        org_id: "o", project_id: "p",
        body: { ...ruleBody, spec: { faults: ["pod-delete"], prompt: { do: ["signal"] } } },
      }),
    ).rejects.toThrow(/spec\.prompt\.outcome/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("create: keeps a caller-supplied dataSource and an empty description", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_rule", "create", {
      org_id: "o", project_id: "p",
      body: { ...ruleBody, description: "", spec: { ...ruleBody.spec, dataSource: ["SourceCode"] } },
    });

    const body = mockRequest.mock.calls[0][0].body;
    expect(body.description).toBe("");
    expect(body.spec.dataSource).toEqual(["SourceCode"]);
  });

  it("list: maps custom_only to customOnly", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], pagination: { totalItems: 0 } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_rule", "list", {
      org_id: "o", project_id: "p", custom_only: true,
    });

    const params = mockRequest.mock.calls[0][0].params;
    expect(params.customOnly).toBe(true);
    expect(params.organizationIdentifier).toBeUndefined();
    expect(params.projectIdentifier).toBeUndefined();
  });

  it("list: maps include_in_passive_scan to includeInPassiveScan", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], pagination: { totalItems: 0 } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_rule", "list", {
      org_id: "o", project_id: "p", include_in_passive_scan: true, data_source: "SourceCode",
    });

    const params = mockRequest.mock.calls[0][0].params;
    expect(params.includeInPassiveScan).toBe(true);
    expect(params.dataSource).toBe("SourceCode");
    expect(params.isSystem).toBeUndefined();
    expect(params.customOnly).toBeUndefined();
  });

  it("list: the description names the filters by their input keys, not the API names", () => {
    const list = registry.getResource("chaos_risk_rule").operations.list!;
    const queryParams = list.queryParams as Record<string, string>;

    for (const [input, api] of Object.entries(queryParams)) {
      if (input === api) continue;
      expect(list.description).not.toMatch(new RegExp(`\\b${api}\\b`));
    }
    for (const filter of ["data_source", "is_system", "custom_only", "include_in_passive_scan"]) {
      expect(list.description).toContain(filter);
    }
  });

  it("create: keeps spec.includeInPassiveScan and rejects a non-boolean", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "chaos_risk_rule", "create", {
      org_id: "o", project_id: "p",
      body: { ...ruleBody, spec: { ...ruleBody.spec, includeInPassiveScan: true } },
    });
    expect(mockRequest.mock.calls[0][0].body.spec.includeInPassiveScan).toBe(true);

    await expect(
      registry.dispatch(client, "chaos_risk_rule", "create", {
        org_id: "o", project_id: "p",
        body: { ...ruleBody, spec: { ...ruleBody.spec, includeInPassiveScan: "yes" } },
      }),
    ).rejects.toThrow(/includeInPassiveScan/);

    await expect(
      registry.dispatch(client, "chaos_risk_rule", "create", {
        org_id: "o", project_id: "p",
        body: { ...ruleBody, spec: { ...ruleBody.spec, includeInPassiveScan: null } },
      }),
    ).rejects.toThrow(/includeInPassiveScan/);

    await registry.dispatch(client, "chaos_risk_rule", "create", {
      org_id: "o", project_id: "p",
      body: { ...ruleBody, spec: { ...ruleBody.spec, include_in_passive_scan: true } },
    });
    const mapped = mockRequest.mock.calls[1][0].body.spec;
    expect(mapped.includeInPassiveScan).toBe(true);
    expect(mapped.include_in_passive_scan).toBeUndefined();
  });

  it("keeps configured org and project off every operation", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], pagination: { totalItems: 0 } });
    const client = makeClient(mockRequest);
    const { identity, ...body } = ruleBody;

    await registry.dispatch(client, "chaos_risk_rule", "list", {});
    await registry.dispatch(client, "chaos_risk_rule", "get", { identity });
    await registry.dispatch(client, "chaos_risk_rule", "create", { body: ruleBody });
    await registry.dispatch(client, "chaos_risk_rule", "update", {
      identity,
      body: { ...body, spec: { ...body.spec, dataSource: ["SourceCode"] } },
    });
    await registry.dispatch(client, "chaos_risk_rule", "delete", { identity });

    for (const call of mockRequest.mock.calls) {
      expect(call[0].params.organizationIdentifier).toBeUndefined();
      expect(call[0].params.projectIdentifier).toBeUndefined();
    }
  });

  it("declares write risk levels: create and update low_write, delete destructive", () => {
    const def = registry.getResource("chaos_risk_rule");
    expect(def?.scope).toBe("account");
    expect(def.operations.create?.operationPolicy?.risk).toBe("low_write");
    expect(def.operations.update?.operationPolicy?.risk).toBe("low_write");
    expect(def.operations.delete?.operationPolicy?.risk).toBe("destructive");
  });
});
