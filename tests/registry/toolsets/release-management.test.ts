import { describe, expect, it, vi } from "vitest";
import { releaseManagementToolset } from "../../../src/registry/toolsets/release-management.js";
import { Registry } from "../../../src/registry/index.js";
import type { Config } from "../../../src/config.js";
import type { HarnessClient } from "../../../src/client/harness-client.js";
import { compactItems } from "../../../src/utils/compact.js";
import type { ToolResult } from "../../../src/utils/response-formatter.js";
import { ACCEPTED_CONFIRMATION, toolHandlerContext } from "../../helpers/request-context.js";
import {
  releaseFreezeListExtract,
  releaseGetExtract,
  releaseGroupDeleteExtract,
  rmgYamlEntityExtract,
  rmgYamlEntityDeleteExtract,
  springPageExtract,
  yamlWriteBody,
} from "../../../src/registry/extractors.js";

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
    ...overrides,
  } as Config;
}

function resource(type: string) {
  const r = releaseManagementToolset.resources.find((x) => x.resourceType === type);
  if (!r) throw new Error(`${type} missing from release-management toolset`);
  return r;
}

const releaseResource = resource("release");
const releaseProcessResource = resource("release_process");
const releaseDefinitionActivityResource = resource("release_activity");
const releasePhaseResource = resource("release_execution_phase");
const releaseTaskResource = resource("release_execution_task");
const releaseActivityResource = resource("release_execution_activity");
const phaseOutputResource = resource("release_execution_phase_output");
const phaseInputResource = resource("release_execution_phase_input");
const activityOutputResource = resource("release_execution_activity_output");
const releaseInputResource = resource("release_input");
const activityInputResource = resource("release_execution_activity_input");
const releaseGroupResource = resource("release_group");
const releaseConflictResource = resource("release_conflict");
const releaseFreezeResource = resource("release_freeze");

function governanceSetup(response: unknown = {}) {
  const request = vi.fn().mockResolvedValue(response);
  const client = { account: "test-account", request } as unknown as HarnessClient;
  const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "release-management" }));
  return { request, client, registry };
}

function publicToolServer(elicitAction: "accept" | "none" = "accept") {
  const tools = new Map<string, {
    inputSchema: { parse: (args: unknown) => Record<string, unknown> };
    handler: (...args: unknown[]) => Promise<ToolResult>;
  }>();
  return {
    server: {
      getClientCapabilities: () => ({ elicitation: { form: {} } }),
      elicitInput: vi.fn(),
    },
    registerTool: vi.fn((name: string, def: {
      inputSchema: { parse: (args: unknown) => Record<string, unknown> };
    }, handler: (...args: unknown[]) => Promise<ToolResult>) => {
      tools.set(name, { inputSchema: def.inputSchema, handler });
    }),
    async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
      const tool = tools.get(name);
      if (!tool) throw new Error(`Tool "${name}" not registered`);
      const confirmation = elicitAction === "accept" ? ACCEPTED_CONFIRMATION : undefined;
      return tool.handler(tool.inputSchema.parse(args), {
        ...toolHandlerContext(new AbortController().signal, confirmation),
      });
    },
  } as any;
}

function parseToolResult(result: ToolResult): any {
  return JSON.parse(result.content[0]!.text);
}

function confirmationMessage(result: ToolResult): string {
  return (result as { inputRequests?: { confirm?: { params?: { message?: string } } } })
    .inputRequests?.confirm?.params?.message ?? "";
}

const buildReleaseListBody = releaseResource.operations.list!.bodyBuilder!;
const releaseListPreflight = releaseResource.operations.list!.preflight!;
const fillScopeFromConfig = releaseProcessResource.operations.list!.preflight!;
const extractReleaseList = releaseResource.operations.list!.responseExtractor!;
const extractPhases = releasePhaseResource.operations.list!.responseExtractor!;
const extractTasks = releaseTaskResource.operations.list!.responseExtractor!;
const buildPhaseOutputPath = phaseOutputResource.operations.get!.pathBuilder!;
const buildPhaseInputPath = phaseInputResource.operations.get!.pathBuilder!;
const buildActivityOutputPath = activityOutputResource.operations.get!.pathBuilder!;
const extractPhaseOutput = phaseOutputResource.operations.get!.responseExtractor!;
const extractPhaseInput = phaseInputResource.operations.get!.responseExtractor!;
const extractActivityOutput = activityOutputResource.operations.get!.responseExtractor!;
const extractReleaseInput = releaseInputResource.operations.get!.responseExtractor!;
const extractActivityInput = activityInputResource.operations.get!.responseExtractor!;
const normalizeActivityPreflight = releaseActivityResource.operations.list!.preflight!;
const normalizeTaskPreflight = releaseTaskResource.operations.list!.preflight!;

describe("release-management toolset", () => {
  it("is loaded by default (not opt-in)", () => {
    expect(releaseManagementToolset.optIn).toBe(false);
  });

  it("is present when HARNESS_TOOLSETS is unset (all defaults)", () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: undefined }));
    expect(registry.getAllResourceTypes()).toContain("release_process");
    expect(registry.getAllResourceTypes()).toContain("release");
  });

  it("dispatches release_process create through the gateway without a baseUrl override", async () => {
    const request = vi.fn().mockResolvedValue({
      identifier: "rmg-smoke",
      yaml: "process:\n  id: rmg-smoke\n",
    });
    const client = {
      account: "test-account",
      request,
    } as unknown as HarnessClient;
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "release-management" }));

    await registry.dispatch(client, "release_process", "create", {
      org_id: "default",
      project_id: "test-project",
      body: { yaml: "process:\n  id: rmg-smoke\n" },
    });

    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        path: "/gateway/rmg/api/orchestration/process",
      }),
    );
    expect(request.mock.calls[0]?.[0]).not.toHaveProperty("baseUrl");
  });
});

describe("release-management execution resources", () => {
  it("registers definition and execution resource types", () => {
    expect(releaseManagementToolset.resources.map((r) => r.resourceType)).toEqual(
      expect.arrayContaining([
        "release_process",
        "release_activity",
        "release_execution_phase",
        "release_execution_task",
        "release_execution_activity",
        "release_execution_phase_output",
        "release_execution_phase_input",
        "release_execution_activity_output",
        "release_input",
        "release_execution_activity_input",
      ]),
    );
  });

  it("definition resources preflight fills org/project from registry defaults", async () => {
    const input: Record<string, unknown> = {};
    await fillScopeFromConfig({
      client: {} as never,
      input,
      registry: { orgId: "cfgOrg", projectId: "cfgProject" } as never,
    });
    expect(input.org_id).toBe("cfgOrg");
    expect(input.project_id).toBe("cfgProject");
  });

  it("release_process and release_activity use gateway paths and header scoping", () => {
    expect(releaseProcessResource.headerBasedScoping).toBe(true);
    expect(releaseDefinitionActivityResource.headerBasedScoping).toBe(true);
    expect(releaseProcessResource.operations.create?.path).toBe(
      "/gateway/rmg/api/orchestration/process",
    );
  });

  it("release_process has no execute action", () => {
    expect(releaseProcessResource.executeActions).toBeUndefined();
    expect(releaseProcessResource.executeHint).toBeUndefined();
  });

  it("definition resources use rmgYamlEntityExtract instead of passthrough", () => {
    for (const op of ["get", "create", "update"] as const) {
      expect(releaseProcessResource.operations[op]?.responseExtractor).toBe(rmgYamlEntityExtract);
      expect(releaseDefinitionActivityResource.operations[op]?.responseExtractor).toBe(rmgYamlEntityExtract);
    }
    expect(releaseProcessResource.operations.delete?.responseExtractor).toBe(rmgYamlEntityDeleteExtract);
    expect(releaseDefinitionActivityResource.operations.delete?.responseExtractor).toBe(rmgYamlEntityDeleteExtract);
  });

  it("release_execution_phase is list-only with empty identifierFields", () => {
    expect(releasePhaseResource.operations.get).toBeUndefined();
    expect(releasePhaseResource.identifierFields).toEqual([]);
    expect(releasePhaseResource.listFilterFields).toContainEqual(
      expect.objectContaining({ name: "release_id", required: true }),
    );
  });

  it("release_execution_phase list uses the RMG gateway path", () => {
    expect(releasePhaseResource.operations.list?.method).toBe("GET");
    expect(releasePhaseResource.operations.list?.path).toBe(
      "/gateway/rmg/api/orchestration/execution/{releaseId}/phases",
    );
  });

  it("release_execution_activity list hits paginated activities path", () => {
    expect(releaseActivityResource.operations.list?.method).toBe("GET");
    expect(releaseActivityResource.operations.list?.path).toBe(
      "/gateway/rmg/api/release/{releaseId}/execution/activities",
    );
  });

  it("release list hits the RMG gateway with the Orchestration type param", () => {
    expect(releaseResource.operations.list?.method).toBe("POST");
    expect(releaseResource.operations.list?.path).toBe("/gateway/rmg/api/release/list");
    expect(releaseResource.operations.list?.staticQueryParams).toEqual({ type: "Orchestration" });
    expect(releaseResource.operations.list?.queryParams).toMatchObject({
      search_term: "searchTerm",
      start_ts: "expectedStartTs",
      end_ts: "expectedEndTs",
    });
  });

  it("release list body carries scope in scopes, not query params", () => {
    expect(
      buildReleaseListBody({ org_id: "org1", project_id: "proj1" }),
    ).toEqual({ scopes: [{ orgIdentifier: "org1", projectIdentifier: "proj1" }] });
  });

  it("release list preflight fills scope from config defaults and builds the time window", async () => {
    const input: Record<string, unknown> = { days_back: 90 };
    await releaseListPreflight({
      client: {} as never,
      input,
      registry: { orgId: "cfgOrg", projectId: "cfgProject" } as never,
    });
    expect(input.org_id).toBe("cfgOrg");
    expect(input.project_id).toBe("cfgProject");
    expect(Number(input.end_ts) - Number(input.start_ts)).toBe(97 * 86_400_000);
  });

  it("release list preflight keeps explicit start_ts/end_ts", async () => {
    const input: Record<string, unknown> = { start_ts: 1, end_ts: 2, days_back: 90 };
    await releaseListPreflight({ client: {} as never, input, registry: {} as never });
    expect(input.start_ts).toBe(1);
    expect(input.end_ts).toBe(2);
  });

  it("release list extractor reads Spring page and legacy releases payloads", () => {
    expect(
      (extractReleaseList({ content: [{ id: "r1" }], totalElements: 7 }) as { items: unknown[]; total: number }),
    ).toEqual({ items: [{ id: "r1" }], total: 7 });
    expect(
      (extractReleaseList({ data: { releases: [{ id: "r2" }] } }) as { items: unknown[] }).items,
    ).toEqual([{ id: "r2" }]);
  });

  it("release list extractor returns everything when no status filter is passed", () => {
    const out = extractReleaseList(
      { content: [{ id: "r1", status: "FAILED" }, { id: "r2", status: "Running" }] },
      {},
    ) as { items: unknown[] };
    expect(out.items).toHaveLength(2);
  });

  it("release list extractor matches an explicit status case-insensitively", () => {
    const out = extractReleaseList(
      { content: [{ id: "r1", status: "RUNNING" }, { id: "r2", status: "Failed" }], totalElements: 40 },
      { status: "Running" },
    ) as { items: Array<{ id: string }>; status_filter: string; total: number; _hint: string };
    expect(out.items.map((r) => r.id)).toEqual(["r1"]);
    expect(out.status_filter).toBe("Running");
    expect(out.total).toBe(1);
    expect(out._hint).toContain("client-side on this page only");
    expect(out._hint).toContain("2 unfiltered items");
  });

  it("release_execution_phase list extractor maps phases to items", () => {
    const out = extractPhases({
      release_id: "slug-1",
      phases: [{ identifier: "deploy", status: "Running" }],
    }) as { items: unknown[] };
    expect(out.items).toHaveLength(1);
  });

  it("release_execution_task preflight maps size to limit", async () => {
    const input: Record<string, unknown> = { release_id: "gfgfgffg-1.0.0-27d6a", size: 25 };
    await normalizeTaskPreflight({ client: {} as never, input, registry: {} as never });
    expect(input.limit).toBe(25);
  });

  it("release_execution_task list forwards cursor pagination metadata", () => {
    const out = extractTasks(
      { tasks: [{ identifier: "task-1" }], nextRequest: { cursor: "abc" }, last: false },
      { limit: 50 },
    ) as { pagination: { next_cursor?: string; last?: boolean } };
    expect(out.pagination.next_cursor).toBe("abc");
    expect(out.pagination.last).toBe(false);
  });

  it("release_execution_activity preflight builds sort array", async () => {
    const input: Record<string, unknown> = {
      release_id: "gfgfgffg-1.0.0-27d6a",
      status: "RUNNING, FAILED",
      sort_field: "name",
      sort_direction: "asc",
    };
    await normalizeActivityPreflight({ client: {} as never, input, registry: {} as never });
    expect(input.sort).toEqual(["name", "asc"]);
    expect(input.status).toEqual(["RUNNING", "FAILED"]);
  });

  it("phase input pathBuilder hits /input endpoint", () => {
    const path = buildPhaseInputPath(
      {
        release_id: "rel-slug",
        phase_identifier: "deploy",
      },
      {},
    );
    expect(path).toBe(
      "/gateway/rmg/api/orchestration/execution/release/rel-slug/phase/deploy/input",
    );
  });

  it("release_execution_phase_input get hits phase execution input endpoint", () => {
    expect(phaseInputResource.operations.get?.path).toBe(
      "/gateway/rmg/api/orchestration/execution/release/{releaseId}/phase/{phaseIdentifier}/input",
    );
    expect(phaseInputResource.operations.get?.queryParams).toEqual({ phase_execution_id: "phaseExecutionId" });
    expect(phaseInputResource.identifierFields).toEqual(["release_id"]);
  });

  it("phase input extractor returns inputs array", () => {
    const out = extractPhaseInput(
      { inputs: [{ name: "env", value: "qa", type: "string" }] },
      { phase_identifier: "deploy" },
    ) as { inputs: unknown[]; total_inputs: number; phase_identifier: string };
    expect(out.inputs).toHaveLength(1);
    expect(out.total_inputs).toBe(1);
    expect(out.phase_identifier).toBe("deploy");
  });

  it("phase output pathBuilder hits /output endpoint", () => {
    const path = buildPhaseOutputPath(
      {
        release_id: "rel-slug",
        phase_identifier: "deploy",
      },
      {},
    );
    expect(path).toBe(
      "/gateway/rmg/api/orchestration/execution/release/rel-slug/phase/deploy/output",
    );
  });

  it("activity output pathBuilder hits activity /output endpoint", () => {
    const path = buildActivityOutputPath(
      {
        release_id: "rel-slug",
        phase_identifier: "deploy",
        activity_identifier: "run-pipeline",
      },
      {},
    );
    expect(path).toBe(
      "/gateway/rmg/api/orchestration/execution/release/rel-slug/phase/deploy/activity/run-pipeline/output",
    );
  });

  it("release_input get hits releaseInput endpoint", () => {
    expect(releaseInputResource.operations.get?.path).toBe(
      "/gateway/rmg/api/orchestration/execution/releaseInput/{releaseId}",
    );
  });

  it("release_execution_activity_input get hits activity execution input endpoint", () => {
    expect(activityInputResource.operations.get?.path).toBe(
      "/gateway/rmg/api/orchestration/execution/activity/{activityExecutionId}/input",
    );
    expect(activityInputResource.identifierFields).toEqual(["activity_execution_id"]);
  });

  it("phase output extractor returns outputs array", () => {
    const out = extractPhaseOutput(
      { outputs: [{ name: "version", value: "1.0" }] },
      { phase_identifier: "deploy" },
    ) as { outputs: unknown[]; total_outputs: number };
    expect(out.outputs).toHaveLength(1);
    expect(out.total_outputs).toBe(1);
  });

  it("release_input extractor returns yaml payload", () => {
    const out = extractReleaseInput({
      release_id: "rel-1",
      process_execution_id: "proc-1",
      yaml: "inputs:\n  env: qa",
    }) as { yaml?: string };
    expect(out.yaml).toContain("env: qa");
  });

  it("activity input extractor returns inputs array", () => {
    const out = extractActivityInput({ inputs: [{ name: "env", value: "qa", type: "string" }] }) as {
      inputs: unknown[];
      total_inputs: number;
    };
    expect(out.inputs).toHaveLength(1);
    expect(out.total_inputs).toBe(1);
  });

  it("activity output extractor includes activity_identifier", () => {
    const out = extractActivityOutput(
      { outputs: [] },
      { phase_identifier: "deploy", activity_identifier: "run-pipeline" },
    ) as { activity_identifier: string };
    expect(out.activity_identifier).toBe("run-pipeline");
  });
});

describe("release-management governance resources", () => {
  it("registers release groups, conflicts, and freezes with explicit risk and retry policies", () => {
    expect(releaseGroupResource.operations.list?.responseExtractor).toBe(springPageExtract);
    expect(releaseConflictResource.operations.list?.responseExtractor).toBe(springPageExtract);
    expect(releaseGroupResource.operations.delete?.responseExtractor).toBe(releaseGroupDeleteExtract);
    expect(releaseConflictResource.supportedScopes).toEqual(["account"]);
    expect(releaseGroupResource.codeSpec?.writeShape).toMatchObject({
      carryFields: ["processIdentifier", "processInputIdentifier"],
    });
    expect(releaseGroupResource.operations.create?.operationPolicy).toEqual({
      risk: "medium_write",
      retryPolicy: "do_not_retry",
    });
    expect(releaseGroupResource.operations.update?.operationPolicy).toEqual({
      risk: "high_write",
      retryPolicy: "do_not_retry",
    });
    expect(releaseGroupResource.operations.delete?.operationPolicy).toEqual({
      risk: "destructive",
      retryPolicy: "do_not_retry",
    });
    expect(releaseGroupResource.executeActions?.set_auto_execute_on_schedule.operationPolicy).toEqual({
      risk: "high_write",
      retryPolicy: "do_not_retry",
    });
    expect(releaseConflictResource.operations.update?.operationPolicy).toEqual({
      risk: "medium_write",
      retryPolicy: "do_not_retry",
    });
    expect(releaseGroupResource.executeActions?.list_components.operationPolicy).toEqual({
      risk: "read",
      retryPolicy: "safe",
    });
  });

  it("rejects org/project scope metadata for account-only conflicts before dispatch", async () => {
    const { request, client, registry } = governanceSetup();
    await expect(registry.dispatch(client, "release_conflict", "list", {
      release_group_id: "rg-1",
      resource_scope: "project",
      org_id: "org1",
      project_id: "proj1",
    })).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it("dispatches release_group list with exact filters, repeated arrays, pagination, and header scoping", async () => {
    const { request, client, registry } = governanceSetup({
      content: [{ id: "rg-1", autoExecuteOnSchedule: false }],
      totalElements: 8,
    });

    const result = await registry.dispatch(client, "release_group", "list", {
      org_id: "org1",
      project_id: "proj1",
      search_term: "weekly",
      status: ["Running", "Scheduled"],
      type: "Orchestration",
      page: 2,
      size: 25,
      sort: ["name", "asc"],
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/releaseGroup/summary",
      params: {
        orgIdentifier: "org1",
        projectIdentifier: "proj1",
        searchTerm: "weekly",
        status: ["Running", "Scheduled"],
        type: "Orchestration",
        page: 2,
        size: 25,
        sort: ["name", "asc"],
      },
      body: undefined,
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
    expect(result).toEqual({ items: [{ id: "rg-1", autoExecuteOnSchedule: false }], total: 8 });
  });

  it("dispatches release_group get with an encoded ID and scoped query", async () => {
    const response = {
      yaml: "releaseGroup:\n  identifier: weekly",
      processIdentifier: "deploy",
      processInputIdentifier: "prod",
      processGitBranch: "release/1",
      autoExecuteOnSchedule: false,
    };
    const { request, client, registry } = governanceSetup(response);

    await expect(registry.dispatch(client, "release_group", "get", {
      release_group_id: "group/1",
      org_id: "org1",
      project_id: "proj1",
    })).resolves.toEqual(response);

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/releaseGroup/group%2F1",
      params: { orgIdentifier: "org1", projectIdentifier: "proj1" },
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
  });

  it("dispatches release_group create with all process references including the remote Git branch", async () => {
    const { request, client, registry } = governanceSetup({ id: "rg-1", yaml: "group: yaml" });
    const body = {
      yaml: "group: yaml",
      processIdentifier: "deploy",
      processInputIdentifier: "prod-input",
      processGitBranch: "release/1",
    };

    await registry.dispatch(client, "release_group", "create", {
      org_id: "org1",
      project_id: "proj1",
      body,
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/releaseGroup",
      params: { orgIdentifier: "org1", projectIdentifier: "proj1" },
      body,
      headerBasedScoping: true,
      retryPolicy: "do_not_retry",
    }));
    const branch = releaseGroupResource.operations.create?.bodySchema?.fields.find(
      (field) => field.name === "processGitBranch",
    );
    expect(branch?.description).toContain("required when that process is stored in Git");
  });

  it("dispatches full PUT update without inventing processGitBranch when it is omitted", async () => {
    const { request, client, registry } = governanceSetup({ id: "rg-1", yaml: "group: updated" });
    const body = {
      yaml: "group: updated",
      processIdentifier: "deploy",
      processInputIdentifier: "prod-input",
    };

    await registry.dispatch(client, "release_group", "update", {
      release_group_id: "rg-1",
      org_id: "org1",
      project_id: "proj1",
      body,
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "PUT",
      path: "/gateway/rmg/api/releaseGroup/rg-1",
      params: { orgIdentifier: "org1", projectIdentifier: "proj1" },
      body,
      headerBasedScoping: true,
      retryPolicy: "do_not_retry",
    }));
    expect(request.mock.calls[0]?.[0].body).not.toHaveProperty("processGitBranch");
    expect(releaseGroupResource.operations.update?.bodySchema?.description).toContain("preserve its current branch");
  });

  it("rejects empty release group YAML before issuing a write", async () => {
    const { request, client, registry } = governanceSetup();
    await expect(registry.dispatch(client, "release_group", "create", { body: { yaml: "" } }))
      .rejects.toThrow("body.yaml is required");
    expect(request).not.toHaveBeenCalled();
  });

  it("rejects non-string process references before issuing release-group writes", async () => {
    const { request, client, registry } = governanceSetup();
    for (const field of ["processIdentifier", "processInputIdentifier", "processGitBranch"]) {
      await expect(registry.dispatch(client, "release_group", "create", {
        body: { yaml: "group: yaml", [field]: 42 },
      })).rejects.toThrow(`body.${field} must be a string`);
    }
    expect(request).not.toHaveBeenCalled();
  });

  it("dispatches release_group delete through the shared RMG delete helper", async () => {
    const { request, client, registry } = governanceSetup({ data: true });

    await expect(registry.dispatch(client, "release_group", "delete", {
      release_group_id: "rg-1",
      org_id: "org1",
      project_id: "proj1",
    })).resolves.toEqual({ deleted: true });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "DELETE",
      path: "/gateway/rmg/api/releaseGroup/rg-1",
      params: { orgIdentifier: "org1", projectIdentifier: "proj1" },
      body: undefined,
      headerBasedScoping: true,
      retryPolicy: "do_not_retry",
    }));
  });

  it("dispatches the partial auto-execution PATCH with false preserved and rejects missing or non-boolean values", async () => {
    const { request, client, registry } = governanceSetup({ id: "rg-1", autoExecuteOnSchedule: false });
    const input = {
      release_group_id: "rg-1",
      org_id: "org1",
      project_id: "proj1",
      body: { autoExecuteOnSchedule: false },
    };

    await registry.dispatchExecute(client, "release_group", "set_auto_execute_on_schedule", input);

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "PATCH",
      path: "/gateway/rmg/api/releaseGroup/rg-1",
      params: { orgIdentifier: "org1", projectIdentifier: "proj1" },
      body: { autoExecuteOnSchedule: false },
      headerBasedScoping: true,
      retryPolicy: "do_not_retry",
    }));
    await expect(registry.dispatchExecute(client, "release_group", "set_auto_execute_on_schedule", {
      ...input,
      body: {},
    })).rejects.toThrow("body.autoExecuteOnSchedule is required");
    await expect(registry.dispatchExecute(client, "release_group", "set_auto_execute_on_schedule", {
      ...input,
      body: { autoExecuteOnSchedule: "false" },
    })).rejects.toThrow("must be a boolean");
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("dispatches list_components with account-only scope even when org and project are supplied", async () => {
    const response = { components: [{ orgIdentifier: "org1", projectIdentifier: "proj1", services: { filterType: "All" } }] };
    const { request, client, registry } = governanceSetup(response);

    await expect(registry.dispatchExecute(client, "release_group", "list_components", {
      release_group_id: "rg-1",
      org_id: "org1",
      project_id: "proj1",
    })).resolves.toEqual(response);

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/releaseGroup/rg-1/components",
      params: {},
      body: undefined,
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
  });

  it("dispatches account-only conflict list with arrays and page parameters while preserving release arrays", async () => {
    const conflict = {
      planExecutionId: "exec-1",
      status: "Conflict",
      releaseInfoList: [{ releaseId: "rel-1", recommended: false }],
    };
    const { request, client, registry } = governanceSetup({ content: [conflict], totalElements: 4, last: false });

    const result = await registry.dispatch(client, "release_conflict", "list", {
      release_group_id: "rg-1",
      conflict_status: ["Conflict", "None"],
      page: 1,
      size: 2,
      sort: ["createdAt", "desc"],
      org_id: "must-not-leak",
      project_id: "must-not-leak",
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/releaseGroup/rg-1/conflicts",
      params: {
        conflictStatus: ["Conflict", "None"],
        page: 1,
        size: 2,
        sort: ["createdAt", "desc"],
      },
      body: undefined,
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
    expect(result).toEqual({ items: [conflict], total: 4 });
    expect((result as { items: Array<typeof conflict> }).items[0]?.releaseInfoList[0]?.recommended).toBe(false);
  });

  it("dispatches account-only conflict update with required fields and preserves empty comments", async () => {
    const { request, client, registry } = governanceSetup({ success: true, executionId: "exec-1" });
    const input = {
      execution_id: "exec-1",
      org_id: "must-not-leak",
      project_id: "must-not-leak",
      body: { releaseId: "rel-1", type: "Hotfix", comments: "" },
    };

    await registry.dispatch(client, "release_conflict", "update", input);

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "PUT",
      path: "/gateway/rmg/api/conflicts/exec-1",
      params: {},
      body: { releaseId: "rel-1", type: "Hotfix", comments: "" },
      headerBasedScoping: true,
      retryPolicy: "do_not_retry",
    }));
    await expect(registry.dispatch(client, "release_conflict", "update", {
      ...input,
      body: { releaseId: "rel-1" },
    })).rejects.toThrow("body.type is required");
    await expect(registry.dispatch(client, "release_conflict", "update", {
      ...input,
      body: { releaseId: "rel-1", type: "Orchestration" },
    })).rejects.toThrow("must be one of");
    await expect(registry.dispatch(client, "release_conflict", "update", {
      ...input,
      body: { releaseId: "rel-1", type: "Hotfix", comments: 0 },
    })).rejects.toThrow("body.comments must be a string");
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("dispatches freeze list with a zero epoch range, validated limit, and cursor propagation", async () => {
    const { request, client, registry } = governanceSetup({
      freezes: [{ identifier: "freeze-1", expectedStartTs: 0, expectedEndTs: 0 }],
      nextRequest: { cursor: "next-cursor", limit: 1 },
      last: false,
    });

    const result = await registry.dispatch(client, "release_freeze", "list", {
      org_id: "org1",
      project_id: "proj1",
      start_time: 0,
      end_time: 0,
      limit: 1,
      cursor: "current-cursor",
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/freeze/list",
      params: {
        orgIdentifier: "org1",
        projectIdentifier: "proj1",
        startTime: 0,
        endTime: 0,
        limit: 1,
        cursor: "current-cursor",
      },
      body: undefined,
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
    expect(result).toEqual({
      items: [{ identifier: "freeze-1", expectedStartTs: 0, expectedEndTs: 0 }],
      total: undefined,
      pagination: { cursor: "current-cursor", next_cursor: "next-cursor", last: false },
    });
  });

  it("rejects missing or inverted freeze ranges and invalid limits including zero", async () => {
    const { request, client, registry } = governanceSetup();
    const invalidInputs = [
      { end_time: 10 },
      { start_time: 11, end_time: 10 },
      { start_time: 0, end_time: 10, limit: 0 },
      { start_time: 0, end_time: 10, limit: 501 },
      { start_time: 0, end_time: 10, limit: 1.5 },
    ];

    for (const input of invalidInputs) {
      await expect(registry.dispatch(client, "release_freeze", "list", input)).rejects.toThrow();
    }
    expect(request).not.toHaveBeenCalled();
  });

  it("dispatches freeze get with its identifier and scope", async () => {
    const response = {
      freeze_identifier: "freeze/1",
      entities: { services: ["__ALL__"], environments: [], pipelines: ["deploy"] },
      expectedStartTs: 0,
    };
    const { request, client, registry } = governanceSetup(response);

    await expect(registry.dispatch(client, "release_freeze", "get", {
      freeze_identifier: "freeze/1",
      org_id: "org1",
      project_id: "proj1",
    })).resolves.toEqual(response);

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/freeze/details/freeze%2F1",
      params: { orgIdentifier: "org1", projectIdentifier: "proj1" },
      body: undefined,
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
  });

  it("handles empty freeze responses and compacts governance items without dropping false or zero values", () => {
    expect(releaseFreezeListExtract({})).toEqual({
      items: [],
      total: undefined,
      pagination: { cursor: undefined, next_cursor: undefined, last: undefined },
    });
    expect(releaseFreezeListExtract({
      freezes: [{ identifier: "freeze-1" }],
      nextRequest: { cursor: "ignore-on-terminal-page" },
      last: true,
    })).toEqual({
      items: [{ identifier: "freeze-1" }],
      total: 1,
      pagination: { cursor: undefined, next_cursor: undefined, last: true },
    });

    const group = compactItems([{
      id: "rg-1",
      identifier: "weekly",
      name: "Weekly",
      autoExecuteOnSchedule: false,
      cadence: { frequency: "Weekly" },
      components: [{ services: ["large-list"] }],
    }], releaseGroupResource.compactItem)[0];
    expect(group).toMatchObject({ autoExecuteOnSchedule: false, cadence: { frequency: "Weekly" } });
    expect(group).not.toHaveProperty("components");

    const conflict = compactItems([{
      planExecutionId: "exec-1",
      status: "Conflict",
      releaseInfoList: [{ releaseId: "rel-1", recommended: false }],
      executionStatus: "FAILED",
      internalDetail: "drop",
    }], releaseConflictResource.compactItem)[0];
    expect(conflict).toMatchObject({ executionStatus: "FAILED" });
    expect(conflict).not.toHaveProperty("internalDetail");

    const freeze = compactItems([{
      identifier: "freeze-1",
      name: "Freeze",
      expectedStartTs: 0,
      expectedEndTs: 0,
      internalDetail: "drop",
    }], releaseFreezeResource.compactItem)[0];
    expect(freeze).toMatchObject({ expectedStartTs: 0, expectedEndTs: 0 });
    expect(freeze).not.toHaveProperty("internalDetail");
  });
});

describe("release-management governance public tools", () => {
  it("applies public list defaults and compaction without ambient scope or invented cursor totals", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({
        content: [{ id: "rg-1", autoExecuteOnSchedule: false, components: [{ services: ["large-list"] }] }],
        totalElements: 1,
      })
      .mockResolvedValueOnce({
        freezes: [{ identifier: "freeze-1", expectedStartTs: 0, expectedEndTs: 0 }],
        nextRequest: { cursor: "next-cursor" },
        last: false,
      });
    const client = { account: "test-account", request } as unknown as HarnessClient;
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "release-management" }));
    const server = publicToolServer();
    const { registerListTool } = await import("../../../src/tools/harness-list.js");
    registerListTool(server, registry, client);

    const groups = parseToolResult(await server.call("harness_list", { resource_type: "release_group" }));
    expect(groups.total).toBe(1);
    expect(groups.items[0]).toMatchObject({ id: "rg-1", autoExecuteOnSchedule: false });
    expect(groups.items[0]).not.toHaveProperty("components");
    expect(request.mock.calls[0]?.[0]).toMatchObject({
      path: "/gateway/rmg/api/releaseGroup/summary",
      params: { page: 0, size: 20 },
    });
    expect(request.mock.calls[0]?.[0].params).not.toHaveProperty("orgIdentifier");
    expect(request.mock.calls[0]?.[0].params).not.toHaveProperty("projectIdentifier");

    const freezes = parseToolResult(await server.call("harness_list", {
      resource_type: "release_freeze",
      filters: { start_time: 0, end_time: 0 },
    }));
    expect(freezes).not.toHaveProperty("total");
    expect(freezes.pagination).toMatchObject({ next_cursor: "next-cursor", last: false });
    expect(request.mock.calls[1]?.[0]).toMatchObject({
      path: "/gateway/rmg/api/freeze/list",
      params: { startTime: 0, endTime: 0, limit: 20 },
    });
    expect(request.mock.calls[1]?.[0].params).not.toHaveProperty("orgIdentifier");
    expect(request.mock.calls[1]?.[0].params).not.toHaveProperty("projectIdentifier");
  });

  it("shows the requested auto-execution value in each public approval prompt", async () => {
    const request = vi.fn();
    const client = { account: "test-account", request } as unknown as HarnessClient;
    const config = makeConfig({ HARNESS_TOOLSETS: "release-management" });
    const registry = new Registry(config);
    const server = publicToolServer("none");
    const { registerExecuteTool } = await import("../../../src/tools/harness-execute.js");
    registerExecuteTool(server, registry, client, config);

    for (const value of [false, true]) {
      const prompt = await server.call("harness_execute", {
        resource_type: "release_group",
        action: "set_auto_execute_on_schedule",
        resource_id: "rg-1",
        body: { autoExecuteOnSchedule: value },
      });
      expect(confirmationMessage(prompt)).toContain(`autoExecuteOnSchedule=${value}`);
    }
    expect(request).not.toHaveBeenCalled();
  });

  it("preserves process references during public YAML patches and keeps org-only writes at org scope", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({
        yaml: "releaseGroup:\n  identifier: weekly\n  name: Weekly\n",
        processIdentifier: "deploy",
        processInputIdentifier: "prod-input",
        processGitBranch: "release/1",
      })
      .mockResolvedValueOnce({ id: "rg-1" });
    const client = { account: "test-account", request } as unknown as HarnessClient;
    const config = makeConfig({ HARNESS_TOOLSETS: "release-management" });
    const registry = new Registry(config);
    const server = publicToolServer();
    const { registerUpdateTool } = await import("../../../src/tools/harness-update.js");
    registerUpdateTool(server, registry, client, config);

    const result = await server.call("harness_update", {
      resource_type: "release_group",
      resource_id: "rg-1",
      org_id: "org1",
      confirm: true,
      patches: [{ op: "set", target: "root", field: "name", value: "Renamed" }],
    });
    expect(result.isError, result.content[0]?.text).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(2);
    for (const call of request.mock.calls) {
      expect(call[0].params).toEqual({ orgIdentifier: "org1" });
    }
    const update = request.mock.calls[1]?.[0];
    expect(update.method).toBe("PUT");
    expect(update.path).toBe("/gateway/rmg/api/releaseGroup/rg-1");
    expect(update.body.yaml).toContain("name: Renamed");
    expect(update.body).toMatchObject({
      processIdentifier: "deploy",
      processInputIdentifier: "prod-input",
    });
    expect(update.body).not.toHaveProperty("processGitBranch");
  });

  it("returns a public tool error instead of deleted=true when release-group deletion returns false", async () => {
    const request = vi.fn().mockResolvedValue({ data: false });
    const client = { account: "test-account", request } as unknown as HarnessClient;
    const config = makeConfig({ HARNESS_TOOLSETS: "release-management" });
    const registry = new Registry(config);
    const server = publicToolServer();
    const { registerDeleteTool } = await import("../../../src/tools/harness-delete.js");
    registerDeleteTool(server, registry, client, config);

    const result = await server.call("harness_delete", {
      resource_type: "release_group",
      resource_id: "rg-1",
      confirm: true,
    });
    expect(result.isError).toBe(true);
    expect(parseToolResult(result).error).toContain("data=false");
    expect(result.content[0]?.text).not.toContain('"deleted":true');
    expect(request.mock.calls[0]?.[0].path).toBe("/gateway/rmg/api/releaseGroup/rg-1");
  });
});

describe("release-management extractors", () => {
  it("releaseGetExtract flattens releaseInfo envelope", () => {
    expect(releaseGetExtract({ releaseInfo: { id: "rel-1", status: "Running" } })).toEqual({
      release: { id: "rel-1", status: "Running" },
    });
    expect(releaseGetExtract({ id: "rel-2", status: "Failed" })).toEqual({
      id: "rel-2",
      status: "Failed",
    });
  });

  it("rmgYamlEntityExtract projects stable YAML entity fields", () => {
    expect(
      rmgYamlEntityExtract({
        identifier: "deploy-proc",
        name: "Deploy",
        yaml: "process:\n  identifier: deploy-proc",
        orgIdentifier: "org1",
        projectIdentifier: "proj1",
        gitDetails: { branch: "main" },
        extraInternalField: "ignored",
      }),
    ).toEqual({
      identifier: "deploy-proc",
      name: "Deploy",
      yaml: "process:\n  identifier: deploy-proc",
      orgIdentifier: "org1",
      projectIdentifier: "proj1",
      git_details: { branch: "main" },
    });
  });

  it("yamlWriteBody validates required body and yaml", () => {
    expect(yamlWriteBody({ body: { yaml: "process:\n  identifier: p1" } })).toEqual({
      yaml: "process:\n  identifier: p1",
    });
    expect(
      yamlWriteBody({
        body: { yaml: "activity:\n  identifier: a1", git_details: { branch: "main" } },
      }),
    ).toEqual({
      yaml: "activity:\n  identifier: a1",
      git_details: { branch: "main" },
    });
    expect(() => yamlWriteBody({})).toThrow("body is required");
    expect(() => yamlWriteBody({ body: { yaml: "" } })).toThrow("body.yaml is required");
    expect(() => yamlWriteBody({ body: { yaml: 0 } })).toThrow("body.yaml is required");
    expect(() => yamlWriteBody({ body: null })).toThrow("body is required");
  });
});
