import { describe, expect, it, vi } from "vitest";
import { ACCEPTED_CONFIRMATION, toolHandlerContext } from "../../helpers/request-context.js";
import { releaseManagementToolset } from "../../../src/registry/toolsets/release-management.js";
import { Registry } from "../../../src/registry/index.js";
import type { Config } from "../../../src/config.js";
import { HarnessClient } from "../../../src/client/harness-client.js";
import { HarnessApiError } from "../../../src/utils/errors.js";
import { registerListTool } from "../../../src/tools/harness-list.js";
import type { ToolResult } from "../../../src/utils/response-formatter.js";
import { compactItems } from "../../../src/utils/compact.js";
import { registerAllTools } from "../../../src/tools/index.js";
import { registerDescribeTool } from "../../../src/tools/harness-describe.js";
import { registerCreateTool } from "../../../src/tools/harness-create.js";
import { registerUpdateTool } from "../../../src/tools/harness-update.js";
import { registerDeleteTool } from "../../../src/tools/harness-delete.js";
import { registerExecuteTool } from "../../../src/tools/harness-execute.js";
import {
  releaseArtifactServiceGroupListExtract,
  releaseEnvironmentListExtract,
  releaseExecutionActivityListExtract,
  releaseFreezeListExtract,
  releaseGetExtract,
  releaseGroupedOutputExtract,
  releaseGroupDeleteExtract,
  rmgYamlEntityExtract,
  rmgYamlEntityDeleteExtract,
  passthrough,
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

function makePublicToolServer() {
  const tools = new Map<string, { handler: (...args: unknown[]) => Promise<ToolResult> }>();
  return {
    registerTool: vi.fn((name: string, _schema: unknown, handler: (...args: unknown[]) => Promise<ToolResult>) => {
      tools.set(name, { handler });
    }),
    async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
      const tool = tools.get(name);
      if (!tool) throw new Error(`Tool "${name}" not registered`);
      return tool.handler(args, toolHandlerContext()) as Promise<ToolResult>;
    },
  } as any;
}

function parseToolResult(result: ToolResult): any {
  return JSON.parse(result.content[0]!.text);
}

function makeDefinitionPublicServer(elicitAction: "accept" | "prompt" = "accept") {
  const tools = new Map<string, {
    schema: { inputSchema: { safeParse: (value: unknown) => { success: boolean; data: Record<string, unknown> } } };
    handler: (...args: unknown[]) => Promise<ToolResult>;
  }>();
  return {
    server: {
      getClientCapabilities: () => ({ elicitation: { form: {} } }),
      elicitInput: vi.fn().mockResolvedValue({ action: "accept" }),
    },
    registerTool: vi.fn((name: string, schema: never, handler: (...args: unknown[]) => Promise<ToolResult>) => {
      tools.set(name, { schema, handler });
    }),
    tool(name: string) {
      const tool = tools.get(name);
      if (!tool) throw new Error(`Tool "${name}" not registered`);
      return tool;
    },
    async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
      const context = toolHandlerContext(
        new AbortController().signal,
        elicitAction === "accept" ? ACCEPTED_CONFIRMATION : undefined,
      );
      return this.tool(name).handler(args, context);
    },
    async callParsed(name: string, args: Record<string, unknown>): Promise<ToolResult> {
      const parsed = this.tool(name).schema.inputSchema.safeParse(args);
      expect(parsed.success).toBe(true);
      const context = toolHandlerContext(
        new AbortController().signal,
        elicitAction === "accept" ? ACCEPTED_CONFIRMATION : undefined,
      );
      return this.tool(name).handler(parsed.data, context);
    },
  } as any;
}

function resultText(result: ToolResult): string {
  const item = result.content[0]!;
  return item.type === "text" ? item.text : "";
}

function resultJson(result: ToolResult): any {
  return JSON.parse(resultText(result));
}

function resource(type: string) {
  const r = releaseManagementToolset.resources.find((x) => x.resourceType === type);
  if (!r) throw new Error(`${type} missing from release-management toolset`);
  return r;
}

const releaseResource = resource("release");
const releaseApprovalResource = resource("release_approval");
const releaseReportResource = resource("release_report");
const releaseEnvironmentResource = resource("release_environment");
const releaseProcessResource = resource("release_process");
const releaseProcessBlueprintResource = resource("release_process_blueprint");
const releaseProcessBlueprintInputResource = resource("release_process_blueprint_input");
const releaseProcessExecutionResource = resource("release_process_execution");
const releasePromotionResource = resource("release_promotion");
const releasePromotionEnvironmentResource = resource("release_promotion_environment");
const releaseProcessInputResource = resource("release_process_input");
const releaseDefinitionActivityResource = resource("release_activity");
const releasePhaseResource = resource("release_execution_phase");
const releaseTaskResource = resource("release_execution_task");
const releaseTaskCommentResource = resource("release_execution_task_comment");
const releaseExecutionEventResource = resource("release_execution_event");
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

function makeClient(response: unknown = {}) {
  const request = vi.fn().mockResolvedValue(response);
  const client = { account: "test-account", request } as unknown as HarnessClient;
  return { client, request };
}

function makeRegistry(overrides: Partial<Config> = {}) {
  return new Registry(makeConfig({ HARNESS_TOOLSETS: "release-management", ...overrides }));
}

function makePublicServer(overrides: Partial<Config> = {}) {
  const tools = new Map<string, { handler: (args: unknown, extra: unknown) => Promise<ToolResult> }>();
  const server = {
    server: {
      getClientCapabilities: () => ({ elicitation: { form: {} } }),
      elicitInput: vi.fn().mockResolvedValue({ action: "accept", content: { confirm: true } }),
    },
    registerTool: vi.fn((name: string, _schema: unknown, handler: (args: unknown, extra: unknown) => Promise<ToolResult>) => {
      tools.set(name, { handler });
    }),
  };
  const config = makeConfig({
    HARNESS_TOOLSETS: "release-management",
    HARNESS_SEARCH_PROVIDER: "none",
    ...overrides,
  });
  const registry = new Registry(config);
  const { client, request } = makeClient();
  registerAllTools(server as never, registry, client, config);
  return {
    request,
    call: async (name: string, args: Record<string, unknown>, confirmed = true) => {
      const tool = tools.get(name);
      if (!tool) throw new Error(`Tool "${name}" not registered`);
      return tool.handler(
        args,
        toolHandlerContext(new AbortController().signal, confirmed ? ACCEPTED_CONFIRMATION : undefined),
      );
    },
  };
}

function confirmationMessage(result: ToolResult): string {
  return (result as any).inputRequests?.confirm?.params?.message ?? "";
}

describe("release-management toolset", () => {
  it("is loaded by default (not opt-in)", () => {
    expect(releaseManagementToolset.optIn).toBe(false);
  });

  it("is present when HARNESS_TOOLSETS is unset (all defaults)", () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: undefined }));
    expect(registry.getAllResourceTypes()).toContain("release_process");
    expect(registry.getAllResourceTypes()).toContain("release_process_input");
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

describe("release-management orchestration inputs and definition relationships", () => {
  function setup(response: unknown) {
    const request = vi.fn().mockResolvedValue(response);
    const client = { account: "test-account", request } as unknown as HarnessClient;
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "release-management" }));
    return { request, client, registry };
  }

  const scope = { org_id: "org1", project_id: "proj1" };
  const scopeQuery = { orgIdentifier: "org1", projectIdentifier: "proj1" };

  it("dispatches expanded-process reads with remote git_branch and preserves activity YAML Git pins", async () => {
    const yaml = [
      "process:",
      "  identifier: proc1",
      "  phases:",
      "    - id: deploy",
      "      activities:",
      "        - id: deploy-app",
      "          activity: shared.deploy",
      "          gitBranch: activity-pin",
      "          origin: blueprint",
      "          with:",
      "            enabled: false",
      "            retries: 0",
      "            optional: \"\"",
      "",
    ].join("\n");
    const { request, client, registry } = setup({ identifier: "proc1", yaml, cache_response: { ttl_left: 0 } });

    const result = await registry.dispatchExecute(client, "release_process", "get_expanded", {
      ...scope,
      process_id: "proc1",
      git_branch: "process-branch",
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/process/proc1/expanded",
      params: { ...scopeQuery, git_branch: "process-branch" },
      body: undefined,
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
    expect(result).toEqual({ identifier: "proc1", yaml });
    expect((result as { yaml: string }).yaml).toContain("gitBranch: activity-pin");
    expect(releaseProcessResource.executeActions?.get_expanded.paramsSchema).toBe(
      releaseProcessResource.operations.get?.paramsSchema,
    );
  });

  it("keeps attached-group filters in the POST body and resource scope in the query", async () => {
    const { request, client, registry } = setup({
      content: [{ id: "group-id", identifier: "group1", name: "Group 1" }],
      totalElements: 1,
    });

    const result = await registry.dispatchExecute(client, "release_process", "list_attached_release_groups", {
      ...scope,
      process_id: "proc1",
      page: 0,
      size: 25,
      sort: ["name", "asc"],
      search_term: "",
      body: { filterOrgIdentifier: "", filterProjectIdentifier: "filter-project" },
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/orchestration/process/proc1/attachedReleaseGroups",
      params: { ...scopeQuery, page: 0, size: 25, sort: ["name", "asc"] },
      body: { filterOrgIdentifier: "", filterProjectIdentifier: "filter-project" },
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
    expect(result).toEqual({
      items: [{ id: "group-id", identifier: "group1", name: "Group 1" }],
      total: 1,
    });
  });

  it("lists process inputs through the version-less nested summary path", async () => {
    const { request, client, registry } = setup({
      content: [{ identifier: "input1", name: "Input 1", status: "Configured" }],
      totalElements: 4,
    });

    const result = await registry.dispatch(client, "release_process_input", "list", {
      ...scope,
      process_id: "proc1",
      page: 0,
      size: 20,
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/process/proc1/input/summary",
      params: { ...scopeQuery, page: 0, size: 20 },
      body: undefined,
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
    expect(result).toEqual({
      items: [{ identifier: "input1", name: "Input 1", status: "Configured" }],
      total: 4,
    });
    expect(releaseProcessInputResource.operations.list?.path).not.toContain("/v1/");
  });

  it("gets a composite process input with remote git_branch", async () => {
    const yaml = "processInput:\n  identifier: input1\n";
    const { request, client, registry } = setup({ identifier: "input1", processIdentifier: "proc1", yaml });

    const result = await registry.dispatch(client, "release_process_input", "get", {
      ...scope,
      process_id: "proc1",
      input_id: "input1",
      git_branch: "input-branch",
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/process/proc1/input/input1",
      params: { ...scopeQuery, git_branch: "input-branch" },
      body: undefined,
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
    expect(result).toEqual({ identifier: "input1", yaml });
    expect(releaseProcessInputResource.operations.get?.paramsSchema).toBe(
      releaseProcessResource.operations.get?.paramsSchema,
    );
  });

  it("passes every git_details field on process-input create and update, including false and base_branch", async () => {
    const { request, client, registry } = setup({ identifier: "input1", yaml: "processInput: {}" });
    const gitDetails = {
      store_type: "REMOTE",
      repo: "https://example.com/org/repo.git",
      path: ".harness/inputs/input1.yaml",
      connector_ref: "account.gitConnector",
      branch: "feature/input",
      commit_msg: "Update process input",
      is_new_branch: false,
      base_branch: "main",
    };
    const body = { yaml: "processInput:\n  identifier: input1\n", git_details: gitDetails };

    await registry.dispatch(client, "release_process_input", "create", {
      ...scope,
      process_id: "proc1",
      body,
    });
    await registry.dispatch(client, "release_process_input", "update", {
      ...scope,
      process_id: "proc1",
      input_id: "input1",
      body,
    });

    expect(request).toHaveBeenNthCalledWith(1, expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/orchestration/process/proc1/input",
      params: scopeQuery,
      body,
      headerBasedScoping: true,
      retryPolicy: "do_not_retry",
    }));
    expect(request).toHaveBeenNthCalledWith(2, expect.objectContaining({
      method: "PUT",
      path: "/gateway/rmg/api/orchestration/process/proc1/input/input1",
      params: scopeQuery,
      body,
      headerBasedScoping: true,
      retryPolicy: "do_not_retry",
    }));
    expect(releaseProcessInputResource.operations.create?.bodyBuilder).toBe(yamlWriteBody);
    expect(releaseProcessInputResource.operations.update?.bodySchema).toBe(
      releaseProcessResource.operations.update?.bodySchema,
    );
  });

  it("deletes a composite process input without a request body", async () => {
    const { request, client, registry } = setup(undefined);

    const result = await registry.dispatch(client, "release_process_input", "delete", {
      ...scope,
      process_id: "proc1",
      input_id: "input1",
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "DELETE",
      path: "/gateway/rmg/api/orchestration/process/proc1/input/input1",
      params: scopeQuery,
      body: undefined,
      headerBasedScoping: true,
      retryPolicy: "do_not_retry",
    }));
    expect(result).toEqual({ deleted: true });
    expect(releaseProcessInputResource.operations.delete?.operationPolicy).toEqual({
      risk: "destructive",
      retryPolicy: "do_not_retry",
    });
  });

  it("returns HTTP 200 validation warnings and errors as a report rather than dropping either", async () => {
    const report = {
      errors: ["Required activity input 'environment' is not covered"],
      warnings: ["Unknown activity input 'retries'"],
    };
    const { request, client, registry } = setup(report);

    const result = await registry.dispatchExecute(client, "release_process_input", "validate", {
      ...scope,
      process_id: "proc1",
      input_id: "input1",
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/orchestration/process/proc1/input/input1/validate",
      params: scopeQuery,
      body: undefined,
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
    expect(result).toEqual(report);
  });

  it("dispatches activity input and process relationship reads with phase and cursor filters", async () => {
    const activityInputs = { activityInput: "activity:\n  inputs:\n    enabled: false\n    retries: 0\n    empty: \"\"\n" };
    const activityPage = {
      activities: [{ identifier: "activity1", yaml: "activity:\n  identifier: activity1\n" }],
      nextRequest: { cursor: "next-cursor" },
      last: false,
    };
    const { request, client, registry } = setup(activityInputs);

    const inputsResult = await registry.dispatchExecute(client, "release_activity", "get_inputs", {
      ...scope,
      activity_id: "activity1",
    });
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/activity/activity1/inputs",
      params: scopeQuery,
      body: undefined,
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
    expect(inputsResult).toEqual(activityInputs);

    request.mockResolvedValueOnce(activityPage);
    const listResult = await registry.dispatchExecute(client, "release_activity", "list_for_process", {
      ...scope,
      process_id: "proc1",
      phase_identifier: "deploy",
      cursor: "current-cursor",
      limit: 0,
    });
    expect(request).toHaveBeenNthCalledWith(2, expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/activity/processIdentifier/proc1",
      params: { ...scopeQuery, phaseIdentifier: "deploy", cursor: "current-cursor", limit: 0 },
      body: undefined,
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
    expect(listResult).toEqual(activityPage);
  });

  it("applies process-input compaction through the public harness_list handler", async () => {
    const config = makeConfig({ HARNESS_TOOLSETS: "release-management" });
    const registry = new Registry(config);
    const server = makeDefinitionPublicServer();
    const request = vi.fn().mockResolvedValue({
      content: [{
        identifier: "input1",
        name: "Input 1",
        description: "",
        status: "Incomplete",
        createdAt: 0,
        lastUpdatedAt: 10,
        lastUpdatedBy: { name: "Last Editor" },
        createdBy: { name: "Creator" },
        git_details: { is_new_branch: false, base_branch: "main" },
        yaml: "large input YAML",
        internalField: "drop me",
      }],
      totalElements: 1,
    });
    const client = { account: "test-account", request } as unknown as HarnessClient;
    registerListTool(server, registry, client);

    const result = await server.callParsed("harness_list", {
      resource_type: "release_process_input",
      params: { process_id: "proc1" },
      compact: true,
    });

    expect(result.isError).not.toBe(true);
    expect(resultJson(result).items).toEqual([{
      identifier: "input1",
      name: "Input 1",
      description: "",
      status: "Incomplete",
      createdAt: 0,
      lastUpdatedAt: 10,
      lastUpdatedBy: { name: "Last Editor" },
      createdBy: { name: "Creator" },
      git_details: { is_new_branch: false, base_branch: "main" },
    }]);
  });

  it("honors scopeOptional for process inputs and uses configured scope only when explicitly requested", async () => {
    const { request, client, registry } = setup({ identifier: "input1", yaml: "processInput: {}" });
    const target = { process_id: "proc1", input_id: "input1" };

    await registry.dispatch(client, "release_process_input", "update", {
      ...target,
      body: { yaml: "processInput: {}" },
    });
    await registry.dispatch(client, "release_process_input", "delete", target);
    await registry.dispatchExecute(client, "release_process_input", "validate", target);

    expect(request).toHaveBeenCalledTimes(3);
    for (const [call] of request.mock.calls) expect(call.params).toEqual({});

    request.mockClear();
    await registry.dispatch(client, "release_process_input", "create", {
      resource_scope: "project",
      process_id: "proc1",
      body: { yaml: "processInput: {}" },
    });
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      params: { orgIdentifier: "default", projectIdentifier: "test-project" },
    }));
  });

  it("honors scopeOptional on every new definition relationship action", async () => {
    const { request, client, registry } = setup({ identifier: "proc1", yaml: "process: {}" });

    await registry.dispatchExecute(client, "release_process", "get_expanded", { process_id: "proc1" });
    await registry.dispatchExecute(client, "release_process", "list_attached_release_groups", {
      process_id: "proc1",
      body: {},
    });
    await registry.dispatchExecute(client, "release_activity", "get_inputs", { activity_id: "activity1" });
    await registry.dispatchExecute(client, "release_activity", "list_for_process", { process_id: "proc1" });

    expect(request).toHaveBeenCalledTimes(4);
    for (const [call] of request.mock.calls) expect(call.params).toEqual({});
  });

  it("names the process, input, and effective scope in public write approval prompts", async () => {
    const config = makeConfig({ HARNESS_TOOLSETS: "release-management" });
    const registry = new Registry(config);
    const server = makeDefinitionPublicServer("prompt");
    const request = vi.fn();
    const client = { account: "test-account", request } as unknown as HarnessClient;
    registerCreateTool(server, registry, client, config);
    registerUpdateTool(server, registry, client, config);
    registerDeleteTool(server, registry, client, config);

    const created = await server.call("harness_create", {
      resource_type: "release_process_input",
      resource_scope: "project",
      params: { process_id: "proc1" },
      body: { yaml: "processInput: {}" },
    });
    expect(confirmationMessage(created)).toContain(
      'Create input configuration in process "proc1" in org "default", project "test-project".',
    );

    const orgScoped = await server.call("harness_create", {
      resource_type: "release_process_input",
      resource_scope: "org",
      org_id: "org1",
      project_id: "unused-project",
      params: { process_id: "proc1" },
      body: { yaml: "processInput: {}" },
    });
    expect(confirmationMessage(orgScoped)).toContain('process "proc1" in org "org1".');
    expect(confirmationMessage(orgScoped)).not.toContain("unused-project");

    const updated = await server.call("harness_update", {
      resource_type: "release_process_input",
      resource_id: "input1",
      org_id: "org1",
      project_id: "proj1",
      params: { process_id: "proc1" },
      body: { yaml: "processInput: {}" },
    });
    expect(confirmationMessage(updated)).toContain(
      'Replace input configuration "input1" in process "proc1" in org "org1", project "proj1".',
    );

    const deleted = await server.call("harness_delete", {
      resource_type: "release_process_input",
      resource_id: "input1",
      params: { process_id: "proc1" },
    });
    expect(confirmationMessage(deleted)).toBe(
      'Delete release_process_input "input1"?\n' +
      'Delete input configuration "input1" from process "proc1" at account scope. This is destructive and cannot be undone.',
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("maps equal parent and child identifiers through public harness_execute validation", async () => {
    const config = makeConfig({ HARNESS_TOOLSETS: "release-management" });
    const registry = new Registry(config);
    const server = makeDefinitionPublicServer();
    const request = vi.fn().mockResolvedValue({ warnings: [] });
    const client = { account: "test-account", request } as unknown as HarnessClient;
    registerExecuteTool(server, registry, client, config);

    const result = await server.callParsed("harness_execute", {
      resource_type: "release_process_input",
      action: "validate",
      resource_id: "same-id",
      params: { process_id: "same-id" },
    });

    expect(result.isError, resultText(result)).not.toBe(true);
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/orchestration/process/same-id/input/same-id/validate",
    }));
  });

  it("exposes attached-group pagination and the expanded-process blueprint prerequisite through harness_describe", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "release-management" }));
    const server = makeDefinitionPublicServer();
    registerDescribeTool(server, registry);

    const result = await server.callParsed("harness_describe", { resource_type: "release_process" });
    const described = resultJson(result);
    const attached = described.executeActions.find((action: any) => action.action === "list_attached_release_groups");
    expect(attached.paramsSchema.fields.map((field: any) => field.name)).toEqual([
      "search_term", "sort", "page", "size",
    ]);
    const expanded = described.executeActions.find((action: any) => action.action === "get_expanded");
    expect(expanded.description).toContain("blueprint-backed");
    expect(expanded.description).toContain("Non-blueprint processes return HTTP 400");
  });

  it("preserves Git metadata when a branch-pinned process input is patched through harness_update", async () => {
    const config = makeConfig({ HARNESS_TOOLSETS: "release-management" });
    const registry = new Registry(config);
    const server = makeDefinitionPublicServer();
    const gitDetails = {
      store_type: "REMOTE",
      repo: "https://example.com/org/repo.git",
      path: ".harness/inputs/input1.yaml",
      connector_ref: "account.gitConnector",
      branch: "input-branch",
      commit_msg: "Update process input",
      is_new_branch: false,
      base_branch: "main",
    };
    const request = vi.fn()
      .mockResolvedValueOnce({
        identifier: "input1",
        yaml: "processInput:\n  identifier: input1\n  description: old\n",
        git_details: gitDetails,
      })
      .mockResolvedValueOnce({ identifier: "input1", yaml: "processInput: {}" });
    const client = { account: "test-account", request } as unknown as HarnessClient;
    registerUpdateTool(server, registry, client, config);

    const result = await server.callParsed("harness_update", {
      resource_type: "release_process_input",
      resource_id: "input1",
      params: { process_id: "proc1", git_branch: "input-branch" },
      patches: [{ op: "set", target: "root", field: "description", value: "new" }],
    });

    expect(result.isError, resultText(result)).not.toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0]?.[0]).toMatchObject({
      method: "GET",
      params: { git_branch: "input-branch" },
    });
    expect(request.mock.calls[1]?.[0]).toMatchObject({
      method: "PUT",
      path: "/gateway/rmg/api/orchestration/process/proc1/input/input1",
      body: { git_details: gitDetails },
    });
    expect(request.mock.calls[1]?.[0].body.yaml).toContain("description: new");
  });

  it("declares symmetric read/write risk and retry policies for process-input CRUD", () => {
    for (const operation of ["list", "get"] as const) {
      expect(releaseProcessInputResource.operations[operation]?.operationPolicy).toEqual({
        risk: "read",
        retryPolicy: "safe",
      });
    }
    for (const operation of ["create", "update"] as const) {
      expect(releaseProcessInputResource.operations[operation]?.operationPolicy).toEqual({
        risk: "medium_write",
        retryPolicy: "do_not_retry",
      });
    }
  });
});

describe("release-management process blueprints and immutable inputs", () => {
  const projectScope = {
    resource_scope: "project",
    org_id: "org1",
    project_id: "proj1",
  };
  const scopeQuery = { orgIdentifier: "org1", projectIdentifier: "proj1" };
  const blueprintYaml = (id: string, version: string) => [
    "processBlueprint:",
    `  id: ${id}`,
    `  version: ${version}`,
    "  enabled: false",
    "  retries: 0",
    "  empty: \"\"",
    "",
  ].join("\n");
  const inputYaml = (id: string) => [
    "processInput:",
    `  id: ${id}`,
    "  global:",
    "    inputs:",
    "      enabled: false",
    "      retries: 0",
    "      empty: \"\"",
    "  phases: []",
    "",
  ].join("\n");

  it("registers cohesive blueprint resources with exact immutable operation policies", () => {
    expect(Object.keys(releaseProcessBlueprintResource.operations)).toEqual(["list", "get", "create", "delete"]);
    expect(releaseProcessBlueprintResource.operations.update).toBeUndefined();
    expect(Object.keys(releaseProcessBlueprintResource.executeActions ?? {})).toEqual(["list_versions", "add_version"]);
    expect(Object.keys(releaseProcessBlueprintInputResource.operations)).toEqual([
      "list", "get", "create", "update", "delete",
    ]);
    expect(releaseProcessBlueprintInputResource.executeActions).toBeUndefined();

    for (const definition of [releaseProcessBlueprintResource, releaseProcessBlueprintInputResource]) {
      expect(definition.supportedScopes).toEqual(["account", "org", "project"]);
      expect(definition.scopeOptional).toBe(true);
      expect(definition.headerBasedScoping).toBe(true);
      for (const operation of ["list", "get"] as const) {
        expect(definition.operations[operation]?.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
      }
      for (const operation of ["create", "update"] as const) {
        if (!definition.operations[operation]) continue;
        expect(definition.operations[operation]?.operationPolicy).toEqual({
          risk: "medium_write",
          retryPolicy: "do_not_retry",
        });
      }
      expect(definition.operations.delete?.operationPolicy).toEqual({
        risk: "destructive",
        retryPolicy: "do_not_retry",
      });
    }
    expect(releaseProcessBlueprintResource.executeActions?.list_versions.operationPolicy).toEqual({
      risk: "read",
      retryPolicy: "safe",
    });
    expect(releaseProcessBlueprintResource.executeActions?.add_version.operationPolicy).toEqual({
      risk: "medium_write",
      retryPolicy: "do_not_retry",
    });
  });

  it("lists compact blueprint summaries and gets a required version through public tools", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValueOnce({
      content: [{
        identifier: "blue1",
        name: "Blueprint 1",
        description: "",
        version: "v1",
        createdAt: 0,
        lastUpdatedAt: 0,
        createdBy: { name: "Creator" },
        lastUpdatedBy: { name: "Editor" },
        yaml: "large YAML must not be in summary rows",
        internalField: "drop me",
      }],
      totalElements: 1,
    });

    const listed = await server.call("harness_list", {
      resource_type: "release_process_blueprint",
      ...projectScope,
      filters: { search_term: "blue", page: 0, size: 20, sort: ["name", "asc"] },
      compact: true,
    });
    expect(listed.isError, resultText(listed)).not.toBe(true);
    expect(resultJson(listed)).toEqual({
      items: [{
        identifier: "blue1",
        name: "Blueprint 1",
        description: "",
        version: "v1",
        createdAt: 0,
        lastUpdatedAt: 0,
        createdBy: { name: "Creator" },
        lastUpdatedBy: { name: "Editor" },
      }],
      total: 1,
    });
    expect(server.request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/process-blueprint/summary",
      params: { ...scopeQuery, searchTerm: "blue", page: 0, size: 20, sort: ["name", "asc"] },
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));

    const yaml = blueprintYaml("blue/parent", "v1");
    server.request.mockResolvedValueOnce({
      identifier: "blue/parent",
      name: "Blueprint parent",
      version: "v1",
      yaml,
    });
    const got = await server.call("harness_get", {
      resource_type: "release_process_blueprint",
      resource_id: "blue/parent",
      ...projectScope,
      params: { version: "v1/blue" },
    });
    expect(got.isError, resultText(got)).not.toBe(true);
    expect(resultJson(got)).toEqual({ identifier: "blue/parent", name: "Blueprint parent", yaml });
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/process-blueprint/blue%2Fparent",
      params: { ...scopeQuery, version: "v1/blue" },
    }));

    server.request.mockClear();
    for (const version of [undefined, ""]) {
      const missing = await server.call("harness_get", {
        resource_type: "release_process_blueprint",
        resource_id: "blue1",
        params: version === undefined ? {} : { version },
      });
      expect(missing.isError).toBe(true);
      expect(resultText(missing)).toContain("version");
    }
    expect(server.request).not.toHaveBeenCalled();
  });

  it("creates the first version and appends immutable versions without rewriting YAML values", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValue({ identifier: "blue1", name: "Blueprint 1", yaml: blueprintYaml("blue1", "v1") });
    const createYaml = blueprintYaml("blue1", "v1");
    const created = await server.call("harness_create", {
      resource_type: "release_process_blueprint",
      ...projectScope,
      body: { yaml: createYaml },
    });
    expect(created.isError, resultText(created)).not.toBe(true);
    expect(server.request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/orchestration/process-blueprint",
      params: scopeQuery,
      body: { yaml: createYaml },
      retryPolicy: "do_not_retry",
    }));

    const addYaml = blueprintYaml("blue1", "v2");
    const added = await server.call("harness_execute", {
      resource_type: "release_process_blueprint",
      action: "add_version",
      resource_id: "blue1",
      ...projectScope,
      body: { yaml: addYaml },
    });
    expect(added.isError, resultText(added)).not.toBe(true);
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/orchestration/process-blueprint/blue1/versions",
      params: scopeQuery,
      body: { yaml: addYaml },
      retryPolicy: "do_not_retry",
    }));
    expect(server.request.mock.calls[1]?.[0].body.yaml).toContain("enabled: false");
    expect(server.request.mock.calls[1]?.[0].body.yaml).toContain("retries: 0");
    expect(server.request.mock.calls[1]?.[0].body.yaml).toContain('empty: ""');

    server.request.mockClear();
    const mismatch = await server.call("harness_execute", {
      resource_type: "release_process_blueprint",
      action: "add_version",
      resource_id: "blue1",
      body: { yaml: blueprintYaml("different-blueprint", "v2") },
    });
    expect(mismatch.isError).toBe(true);
    expect(resultText(mismatch)).toContain("processBlueprint.id must match blueprint_id");
    expect(server.request).not.toHaveBeenCalled();
  });

  it("lists version metadata without YAML and preserves empty version lists", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValueOnce({
      content: [{
        identifier: "blue/parent",
        name: "Blueprint",
        description: "",
        version: "v1",
        createdAt: 0,
        lastUpdatedAt: 10,
        yaml: blueprintYaml("blue/parent", "v1"),
        internalField: "drop me",
      }],
    });
    const listed = await server.call("harness_execute", {
      resource_type: "release_process_blueprint",
      action: "list_versions",
      resource_id: "blue/parent",
      ...projectScope,
    });
    expect(listed.isError, resultText(listed)).not.toBe(true);
    expect(resultJson(listed)).toEqual({
      items: [{
        identifier: "blue/parent",
        name: "Blueprint",
        description: "",
        version: "v1",
        createdAt: 0,
        lastUpdatedAt: 10,
      }],
      total: 1,
    });
    expect(server.request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/process-blueprint/blue%2Fparent/versions",
      params: scopeQuery,
    }));

    server.request.mockResolvedValueOnce({ content: [] });
    const empty = await server.call("harness_execute", {
      resource_type: "release_process_blueprint",
      action: "list_versions",
      resource_id: "blue1",
    });
    expect(resultJson(empty)).toEqual({ items: [], total: 0 });
  });

  it("lists, gets, and deletes composite INLINE inputs with encoded path segments", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValueOnce({
      content: [{
        identifier: "input/child",
        name: "Input",
        description: "",
        status: "Incomplete",
        createdAt: 0,
        lastUpdatedAt: 0,
        createdBy: { name: "Creator" },
        lastUpdatedBy: { name: "Editor" },
        yaml: "not returned by list",
        internalField: "drop me",
      }],
    });
    const target = { blueprint_id: "blue/parent", version: "v1/blue" };
    const listed = await server.call("harness_list", {
      resource_type: "release_process_blueprint_input",
      ...projectScope,
      filters: target,
      compact: true,
    });
    expect(listed.isError, resultText(listed)).not.toBe(true);
    expect(resultJson(listed)).toEqual({
      items: [{
        identifier: "input/child",
        name: "Input",
        description: "",
        status: "Incomplete",
        createdAt: 0,
        lastUpdatedAt: 0,
        createdBy: { name: "Creator" },
        lastUpdatedBy: { name: "Editor" },
      }],
      total: 1,
    });
    expect(server.request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/process-blueprint/blue%2Fparent/versions/v1%2Fblue/input",
      params: scopeQuery,
    }));

    server.request.mockResolvedValueOnce({ content: [] });
    const empty = await server.call("harness_list", {
      resource_type: "release_process_blueprint_input",
      filters: target,
    });
    expect(resultJson(empty)).toEqual({ items: [], total: 0 });

    const yaml = inputYaml("input/child");
    server.request.mockResolvedValueOnce({ identifier: "input/child", name: "Input", yaml });
    const got = await server.call("harness_get", {
      resource_type: "release_process_blueprint_input",
      resource_id: "input/child",
      ...projectScope,
      params: target,
    });
    expect(got.isError, resultText(got)).not.toBe(true);
    expect(resultJson(got)).toEqual({ identifier: "input/child", name: "Input", yaml });
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/process-blueprint/blue%2Fparent/versions/v1%2Fblue/input/input%2Fchild",
      params: scopeQuery,
    }));

    server.request.mockResolvedValueOnce(undefined);
    const deleted = await server.call("harness_delete", {
      resource_type: "release_process_blueprint_input",
      resource_id: "input/child",
      ...projectScope,
      params: target,
    });
    expect(deleted.isError, resultText(deleted)).not.toBe(true);
    expect(resultJson(deleted)).toEqual({
      resource_type: "release_process_blueprint_input",
      resource_id: "input/child",
      deleted: true,
      details: { deleted: true },
    });
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "DELETE",
      path: "/gateway/rmg/api/orchestration/process-blueprint/blue%2Fparent/versions/v1%2Fblue/input/input%2Fchild",
      params: scopeQuery,
      body: undefined,
      retryPolicy: "do_not_retry",
    }));
  });

  it("creates and replaces INLINE inputs while preserving false, zero, and empty YAML values", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValue({ identifier: "input1", name: "Input", yaml: inputYaml("input1") });
    const target = { blueprint_id: "blue1", version: "v1" };
    const yaml = inputYaml("input1");
    const created = await server.call("harness_create", {
      resource_type: "release_process_blueprint_input",
      ...projectScope,
      params: target,
      body: { yaml },
    });
    expect(created.isError, resultText(created)).not.toBe(true);
    expect(server.request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/orchestration/process-blueprint/blue1/versions/v1/input",
      params: scopeQuery,
      body: { yaml },
      retryPolicy: "do_not_retry",
    }));

    const updated = await server.call("harness_update", {
      resource_type: "release_process_blueprint_input",
      resource_id: "input1",
      ...projectScope,
      params: target,
      body: { yaml },
    });
    expect(updated.isError, resultText(updated)).not.toBe(true);
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "PUT",
      path: "/gateway/rmg/api/orchestration/process-blueprint/blue1/versions/v1/input/input1",
      params: scopeQuery,
      body: { yaml },
      retryPolicy: "do_not_retry",
    }));
    expect(server.request.mock.calls[1]?.[0].body.yaml).toContain("enabled: false");
    expect(server.request.mock.calls[1]?.[0].body.yaml).toContain("retries: 0");
    expect(server.request.mock.calls[1]?.[0].body.yaml).toContain('empty: ""');
  });

  it("rejects Git request fields and input identifier mismatches before any write", async () => {
    const server = makePublicServer();
    const target = { blueprint_id: "blue1", version: "v1" };
    const cases = [
      {
        tool: "harness_create",
        args: {
          resource_type: "release_process_blueprint",
          body: { yaml: blueprintYaml("blue1", "v1"), git_details: { store_type: "REMOTE" } },
        },
      },
      {
        tool: "harness_execute",
        args: {
          resource_type: "release_process_blueprint",
          action: "add_version",
          resource_id: "blue1",
          body: { yaml: blueprintYaml("blue1", "v2"), git_details: { store_type: "REMOTE" } },
        },
      },
      {
        tool: "harness_create",
        args: {
          resource_type: "release_process_blueprint_input",
          params: target,
          body: { yaml: inputYaml("input1"), git_details: { store_type: "REMOTE" } },
        },
      },
      {
        tool: "harness_update",
        args: {
          resource_type: "release_process_blueprint_input",
          resource_id: "input1",
          params: target,
          body: { yaml: inputYaml("input1"), git_details: { store_type: "REMOTE" } },
        },
      },
    ];
    for (const testCase of cases) {
      const result = await server.call(testCase.tool, testCase.args);
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("body.git_details is not supported");
    }

    const mismatch = await server.call("harness_update", {
      resource_type: "release_process_blueprint_input",
      resource_id: "input1",
      params: target,
      body: { yaml: inputYaml("different-input") },
    });
    expect(mismatch.isError).toBe(true);
    expect(resultText(mismatch)).toContain("processInput.id must match input_id");
    expect(server.request).not.toHaveBeenCalled();
  });

  it("requires version on nested input calls and does not leak ambient scope", async () => {
    const server = makePublicServer();
    const missingVersion = await server.call("harness_list", {
      resource_type: "release_process_blueprint_input",
      filters: { blueprint_id: "blue1" },
    });
    expect(missingVersion.isError).toBe(true);
    expect(resultText(missingVersion)).toContain("version");

    server.request.mockResolvedValue({ content: [] });
    const accountList = await server.call("harness_list", {
      resource_type: "release_process_blueprint",
    });
    expect(accountList.isError, resultText(accountList)).not.toBe(true);
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({ params: {} }));

    server.request.mockResolvedValue({ identifier: "blue1", yaml: blueprintYaml("blue1", "v1") });
    const accountCreate = await server.call("harness_create", {
      resource_type: "release_process_blueprint",
      body: { yaml: blueprintYaml("blue1", "v1") },
    });
    expect(accountCreate.isError, resultText(accountCreate)).not.toBe(true);
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({ params: {} }));
  });

  it("rejects create param/YAML identity conflicts before approval and keeps add-version notes YAML-authoritative", async () => {
    const server = makePublicServer();
    const cases = [
      {
        args: {
          resource_type: "release_process_blueprint",
          params: { blueprint_id: "param-blueprint" },
          body: { yaml: blueprintYaml("blue1", "v1") },
        },
        expected: "params.blueprint_id must match body.yaml processBlueprint.id for create",
      },
      {
        args: {
          resource_type: "release_process_blueprint",
          params: { version: "param-version" },
          body: { yaml: blueprintYaml("blue1", "v1") },
        },
        expected: "params.version must match body.yaml processBlueprint.version for create",
      },
      {
        args: {
          resource_type: "release_process_blueprint_input",
          params: { blueprint_id: "blue1", version: "v1", input_id: "param-input" },
          body: { yaml: inputYaml("input1") },
        },
        expected: "params.input_id must match body.yaml processInput.id for create",
      },
    ];
    for (const testCase of cases) {
      const result = await server.call("harness_create", testCase.args, false);
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain(testCase.expected);
    }

    const added = await server.call("harness_execute", {
      resource_type: "release_process_blueprint",
      action: "add_version",
      resource_id: "blue1",
      params: { version: "param-version" },
      body: { yaml: blueprintYaml("blue1", "v2") },
    }, false);
    const message = confirmationMessage(added);
    expect(message).toContain('process blueprint "blue1" version "v2"');
    expect(message).not.toContain("param-version");
    expect(server.request).not.toHaveBeenCalled();
  });

  it("gates every mutation with its effective target, scope, and stored YAML values", async () => {
    const server = makePublicServer();
    const target = { blueprint_id: "blue1", version: "v1" };
    const prompts = [
      {
        tool: "harness_create",
        args: {
          resource_type: "release_process_blueprint",
          ...projectScope,
          body: { yaml: blueprintYaml("blue1", "v1") },
        },
        expected: ["process blueprint \"blue1\"", "version \"v1\"", "first immutable version"],
        preview: true,
      },
      {
        tool: "harness_execute",
        args: {
          resource_type: "release_process_blueprint",
          action: "add_version",
          resource_id: "blue1",
          ...projectScope,
          body: { yaml: blueprintYaml("blue1", "v2") },
        },
        expected: ["process blueprint \"blue1\"", "version \"v2\"", "Existing versions cannot be updated"],
        preview: true,
      },
      {
        tool: "harness_delete",
        args: {
          resource_type: "release_process_blueprint",
          resource_id: "blue1",
          ...projectScope,
          params: { version: "v1" },
        },
        expected: ["Delete immutable process blueprint \"blue1\" version \"v1\"", "This cannot be undone"],
        preview: false,
      },
      {
        tool: "harness_create",
        args: {
          resource_type: "release_process_blueprint_input",
          ...projectScope,
          params: target,
          body: { yaml: inputYaml("input1") },
        },
        expected: ["Create INLINE input \"input1\"", "process blueprint \"blue1\"", "version \"v1\""],
        preview: true,
      },
      {
        tool: "harness_update",
        args: {
          resource_type: "release_process_blueprint_input",
          resource_id: "input1",
          ...projectScope,
          params: target,
          body: { yaml: inputYaml("input1") },
        },
        expected: ["Replace INLINE input \"input1\"", "process blueprint \"blue1\"", "version \"v1\""],
        preview: true,
      },
      {
        tool: "harness_delete",
        args: {
          resource_type: "release_process_blueprint_input",
          resource_id: "input1",
          ...projectScope,
          params: target,
        },
        expected: ["Delete INLINE input \"input1\"", "process blueprint \"blue1\"", "version \"v1\""],
        preview: false,
      },
    ];
    for (const prompt of prompts) {
      const result = await server.call(prompt.tool, prompt.args, false);
      const message = confirmationMessage(result);
      for (const expected of [...prompt.expected, 'org "org1"', 'project "proj1"']) {
        expect(message).toContain(expected);
      }
      if (prompt.preview) {
        expect(message).toContain("YAML preview:");
        expect(message).toContain("enabled: false");
        expect(message).toContain("retries: 0");
        expect(message).toContain('empty: ""');
      }
    }
    expect(server.request).not.toHaveBeenCalled();

    server.request.mockResolvedValue(undefined);
    const confirmed = await server.call("harness_delete", {
      resource_type: "release_process_blueprint",
      resource_id: "blue/parent",
      ...projectScope,
      params: { version: "v1/blue" },
    });
    expect(confirmed.isError, resultText(confirmed)).not.toBe(true);
    expect(server.request).toHaveBeenCalledWith(expect.objectContaining({
      method: "DELETE",
      path: "/gateway/rmg/api/orchestration/process-blueprint/blue%2Fparent/versions/v1%2Fblue",
      params: scopeQuery,
      body: undefined,
      retryPolicy: "do_not_retry",
    }));
  });

  it("publishes required version and INLINE-only discovery metadata through harness_describe", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "release-management" }));
    const server = makeDefinitionPublicServer();
    registerDescribeTool(server, registry);

    const blueprintResult = await server.callParsed("harness_describe", {
      resource_type: "release_process_blueprint",
    });
    const blueprint = resultJson(blueprintResult);
    expect(blueprint.operations.find((op: any) => op.operation === "get").paramsSchema.fields)
      .toEqual(expect.arrayContaining([expect.objectContaining({ name: "version", required: true })]));
    expect(blueprint.operations.some((op: any) => op.operation === "update")).toBe(false);
    const addVersion = blueprint.executeActions.find((action: any) => action.action === "add_version");
    expect(addVersion.bodySchema.fields.map((field: any) => field.name)).toEqual(["yaml"]);
    expect(addVersion.description).toContain("immutable");

    const inputResult = await server.callParsed("harness_describe", {
      resource_type: "release_process_blueprint_input",
    });
    const input = resultJson(inputResult);
    for (const operation of input.operations) {
      expect(operation.paramsSchema.fields).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "blueprint_id", required: true }),
        expect.objectContaining({ name: "version", required: true }),
      ]));
    }
    const update = input.operations.find((op: any) => op.operation === "update");
    expect(update.bodySchema.description).toContain("INLINE");
    expect(update.bodySchema.fields.map((field: any) => field.name)).toEqual(["yaml"]);
  });
});

describe("release-management direct process executions", () => {
  const scope = { org_id: "org1", project_id: "proj1" };
  const scopeQuery = { orgIdentifier: "org1", projectIdentifier: "proj1" };

  function setup(response: unknown = {}) {
    const request = vi.fn().mockResolvedValue(response);
    const client = { account: "test-account", request } as unknown as HarnessClient;
    const registry = makeRegistry();
    return { request, client, registry };
  }

  it("registers one cohesive execution resource with exact risk and retry policies", () => {
    expect(Object.keys(releaseProcessExecutionResource.operations)).toEqual(["list", "get", "create"]);
    expect(Object.keys(releaseProcessExecutionResource.executeActions ?? {})).toEqual(["abort", "trigger_subprocess"]);
    expect(releaseManagementToolset.resources.map((entry) => entry.resourceType)).not.toContain("release_process_execution_detail");
    expect(releaseProcessExecutionResource.supportedScopes).toEqual(["account", "org", "project"]);
    expect(releaseProcessExecutionResource.scopeOptional).toBe(true);
    expect(releaseProcessExecutionResource.headerBasedScoping).toBe(true);
    expect(releaseProcessExecutionResource.identifierFields).toEqual(["process_execution_id"]);
    for (const operation of ["list", "get"] as const) {
      expect(releaseProcessExecutionResource.operations[operation]?.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
    }
    expect(releaseProcessExecutionResource.operations.create?.operationPolicy).toEqual({ risk: "high_write", retryPolicy: "do_not_retry" });
    for (const action of Object.values(releaseProcessExecutionResource.executeActions ?? {})) {
      expect(action.operationPolicy).toEqual({ risk: "high_write", retryPolicy: "do_not_retry" });
    }
    expect(releaseActivityResource.executeActions?.list_for_process_phase.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
  });

  it("creates a direct execution with exact input fields and camelCase gitBranch", async () => {
    const response = { identifier: "proc1", executionId: "exec-1", yaml: "inputs: {}" };
    const { request, client, registry } = setup(response);

    const result = await registry.dispatch(client, "release_process_execution", "create", {
      ...scope,
      resource_scope: "project",
      process_id: "proc1",
      body: {
        inputIdentifier: "input1",
        inputYaml: "global:\n  with:\n    enabled: false\n    retries: 0\n",
        gitBranch: "feature/process",
        git_branch: "wrong-casing",
        ignored: true,
      },
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/orchestration/process/proc1/execute",
      params: scopeQuery,
      body: {
        inputIdentifier: "input1",
        inputYaml: "global:\n  with:\n    enabled: false\n    retries: 0\n",
        gitBranch: "feature/process",
      },
      headerBasedScoping: true,
      retryPolicy: "do_not_retry",
    }));
    expect(result).toEqual(response);
  });

  it("omits gitBranch for default-branch execution and requires both input fields", async () => {
    const { request, client, registry } = setup({ identifier: "proc1", executionId: "exec-1", yaml: "" });

    await registry.dispatch(client, "release_process_execution", "create", {
      process_id: "proc1",
      body: { inputIdentifier: "input1", inputYaml: "", git_branch: "must-not-be-sent" },
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      params: {},
      body: { inputIdentifier: "input1", inputYaml: "" },
    }));
    expect(request.mock.calls[0]?.[0].body).not.toHaveProperty("gitBranch");
    expect(request.mock.calls[0]?.[0].body).not.toHaveProperty("git_branch");

    for (const body of [{ inputYaml: "inputs: {}" }, { inputIdentifier: "input1" }]) {
      await expect(registry.dispatch(client, "release_process_execution", "create", {
        process_id: "proc1",
        body,
      })).rejects.toThrow(/Missing required fields for release_process_execution/);
    }
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("lists history with exact execution, status, time, sort, and snake_case Git filters", async () => {
    const item = {
      executionId: "exec-1",
      processName: "Deploy",
      processIdentifier: "proc1",
      processInputIdentifier: "input1",
      status: "Running",
      executionType: "PROCESS",
      createdAt: 0,
      startedAt: 0,
    };
    const { request, client, registry } = setup({
      content: {
        content: [item],
        totalElements: 1,
        totalPages: 1,
        size: 25,
        number: 0,
        last: false,
      },
    });

    const result = await registry.dispatch(client, "release_process_execution", "list", {
      ...scope,
      process_id: "proc1",
      execution_type: "process",
      status: "running, output_waiting",
      time_range: " custom ",
      start_ts: 0,
      end_ts: 0,
      git_branch: "feature/history",
      sort: ["created_at", "desc"],
      page: 0,
      size: 25,
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/process/proc1/executions",
      params: {
        ...scopeQuery,
        executionType: "PROCESS",
        statuses: ["RUNNING", "OUTPUT_WAITING"],
        timeRange: "CUSTOM",
        startTs: 0,
        endTs: 0,
        git_branch: "feature/history",
        sort: ["created_at", "desc"],
        page: 0,
        size: 25,
      },
      body: undefined,
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
    expect(result).toEqual({
      items: [item],
      total: 1,
      pagination: { page: 0, size: 25, total_pages: 1, total_elements: 1, last: false },
    });
  });

  it("omits timestamps for predefined ranges, rejects incomplete CUSTOM ranges, and preserves empty pages", async () => {
    const { request, client, registry } = setup({ content: { content: [] } });

    await registry.dispatch(client, "release_process_execution", "list", {
      process_id: "proc1",
      time_range: "THIS_MONTH",
      start_ts: 1,
      end_ts: 2,
    });
    expect(request.mock.calls[0]?.[0].params).toEqual({ timeRange: "THIS_MONTH" });

    for (const filters of [
      { time_range: "CUSTOM", end_ts: 0 },
      { time_range: "CUSTOM", start_ts: 0 },
      { time_range: "CUSTOM", start_ts: null, end_ts: 0 },
      { time_range: "CUSTOM", start_ts: 0, end_ts: "" },
    ]) {
      await expect(registry.dispatch(client, "release_process_execution", "list", {
        process_id: "proc1",
        ...filters,
      })).rejects.toThrow("start_ts and end_ts are required when time_range is CUSTOM");
    }
    expect(request).toHaveBeenCalledTimes(1);

    const extract = releaseProcessExecutionResource.operations.list!.responseExtractor!;
    expect(extract({
      content: {
        content: [],
        totalElements: 0,
        totalPages: 0,
        size: 0,
        number: 0,
        last: false,
      },
    })).toEqual({
      items: [],
      total: 0,
      pagination: { page: 0, size: 0, total_pages: 0, total_elements: 0, last: false },
    });
  });

  it("compacts history rows to actionable navigation fields without dropping zero timestamps", () => {
    const item = {
      executionId: "exec-1",
      processName: "Deploy",
      processIdentifier: "proc1",
      processInputIdentifier: "input1",
      status: "Running",
      executionType: "PROCESS",
      createdAt: 0,
      updatedAt: 0,
      startedAt: 0,
      endedAt: 0,
      releaseInfo: { identifier: "release1", version: "1.0.0" },
      triggeredBy: { name: "User", email: "<REDACTED_EMAIL>", avatar: "large-image-url" },
      bulkyYaml: "x".repeat(2_000),
    };
    const expected = {
      executionId: "exec-1",
      processName: "Deploy",
      processIdentifier: "proc1",
      processInputIdentifier: "input1",
      status: "Running",
      executionType: "PROCESS",
      createdAt: 0,
      updatedAt: 0,
      startedAt: 0,
      endedAt: 0,
      releaseInfo: { identifier: "release1", version: "1.0.0" },
    };

    const compact = compactItems([item], releaseProcessExecutionResource.compactItem)[0];
    expect(compact).toEqual(expected);
    expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify(item).length / 2);
  });

  it("gets execution metadata and its YAML snapshot by process_execution_id", async () => {
    const response = {
      executionInfo: { executionId: "exec-1", processIdentifier: "proc1", status: "Running", executionType: "PROCESS" },
      yaml: "process:\n  identifier: proc1\n",
    };
    const { request, client, registry } = setup(response);

    const result = await registry.dispatch(client, "release_process_execution", "get", {
      ...scope,
      resource_scope: "project",
      process_execution_id: "exec-1",
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/process/execution/exec-1",
      params: scopeQuery,
      body: undefined,
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
    expect(result).toEqual(response);
  });

  it("aborts with high-write/no-retry policy and preserves an empty required message", async () => {
    const response = { status: "SUCCESS" };
    const { request, client, registry } = setup(response);

    const result = await registry.dispatchExecute(client, "release_process_execution", "abort", {
      ...scope,
      resource_scope: "project",
      process_execution_id: "exec-1",
      body: { action: "Abort", message: "", ignored: true },
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/orchestration/process/execution/exec-1/action",
      params: scopeQuery,
      body: { action: "Abort", message: "" },
      headerBasedScoping: true,
      retryPolicy: "do_not_retry",
    }));
    expect(result).toEqual(response);

    await expect(registry.dispatchExecute(client, "release_process_execution", "abort", {
      process_execution_id: "exec-1",
      body: { action: "Abort" },
    })).rejects.toThrow(/message/);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("requires task_id and triggers a subprocess with the exact nested body", async () => {
    const response = { activityExecutionId: "activity-exec-1" };
    const { request, client, registry } = setup(response);
    const subprocessInfo = {
      processIdentifier: "child-process",
      processInputIdentifier: "child-input",
      releaseInput: "",
      output: {},
    };

    await expect(registry.dispatchExecute(client, "release_process_execution", "trigger_subprocess", {
      process_execution_id: "exec-1",
      body: { subprocessInfo },
    })).rejects.toThrow(/task_id/);
    expect(request).not.toHaveBeenCalled();

    const result = await registry.dispatchExecute(client, "release_process_execution", "trigger_subprocess", {
      ...scope,
      resource_scope: "project",
      process_execution_id: "exec-1",
      task_id: "task-ref-1",
      body: { subprocessInfo, ignored: true },
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/orchestration/process/execution/exec-1/subprocess/trigger",
      params: { ...scopeQuery, task_id: "task-ref-1" },
      body: { subprocessInfo },
      headerBasedScoping: true,
      retryPolicy: "do_not_retry",
    }));
    expect(result).toEqual(response);
  });

  it("lists process phases with loop-parent and status filters and preserves zero counts", async () => {
    const { request, client, registry } = setup({
      process_execution_id: "exec-1",
      phases: [],
      total_running_phases: 0,
    });

    const result = await registry.dispatch(client, "release_execution_phase", "list", {
      ...scope,
      process_execution_id: "  exec-1  ",
      parent_execution_id: "parent-phase-exec-1",
      status: "RUNNING,PAUSED",
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/process/execution/exec-1/phases",
      params: {
        ...scopeQuery,
        parentExecutionId: "parent-phase-exec-1",
        status: ["RUNNING", "PAUSED"],
      },
      body: undefined,
      retryPolicy: "safe",
    }));
    expect(result).toEqual({
      items: [],
      total: 0,
      process_execution_id: "exec-1",
      total_running_phases: 0,
    });
  });

  it("lists paginated process activities with phaseExecutionId, search, status, and falsy pagination", async () => {
    const { request, client, registry } = setup({
      content: [],
      totalElements: 0,
      totalPages: 0,
      number: 0,
      size: 25,
      numberOfElements: 0,
      first: false,
      last: false,
    });

    const result = await registry.dispatch(client, "release_execution_activity", "list", {
      ...scope,
      process_execution_id: "exec-1",
      search_term: "deploy",
      phase_execution_id: "phase-exec-1",
      status: "running, pipeline_waiting_for_user_action",
      sort_direction: "asc",
      page: 0,
      size: 25,
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/process/execution/exec-1/activity/list",
      params: {
        ...scopeQuery,
        searchTerm: "deploy",
        phaseExecutionId: "phase-exec-1",
        status: ["RUNNING", "PIPELINE_WAITING_FOR_USER_ACTION"],
        sort: ["start_ts", "asc"],
        page: 0,
        size: 25,
      },
      body: undefined,
      retryPolicy: "safe",
    }));
    expect(result).toEqual({
      items: [],
      total: 0,
      pagination: {
        page: 0,
        size: 25,
        total_pages: 0,
        total_elements: 0,
        number_of_elements: 0,
        first: false,
        last: false,
      },
    });
  });

  it("rejects filters belonging to the other activity parent before request I/O", async () => {
    const { request, client, registry } = setup();

    await expect(registry.dispatch(client, "release_execution_activity", "list", {
      process_execution_id: "exec-1",
      activity_type: "MANUAL",
    })).rejects.toThrow("activity_type not supported with process_execution_id");
    await expect(registry.dispatch(client, "release_execution_activity", "list", {
      release_id: "release-1",
      phase_execution_id: "phase-exec-1",
    })).rejects.toThrow("phase_execution_id not supported with release_id");
    expect(request).not.toHaveBeenCalled();
  });

  it("lists process-phase graph activities with loop, phase execution, and status filters", async () => {
    const { request, client, registry } = setup({
      process_execution_id: "exec-1",
      phase_execution_id: "phase-exec-1",
      activities: [],
      total_running_activities: 0,
    });

    const result = await registry.dispatchExecute(client, "release_execution_activity", "list_for_process_phase", {
      ...scope,
      process_execution_id: "exec-1",
      phase_identifier: "deploy",
      phase_execution_id: "phase-exec-1",
      parent_execution_id: "parent-activity-exec-1",
      status: "RUNNING,FAILED",
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/process/execution/exec-1/phase/deploy/activities",
      params: {
        ...scopeQuery,
        phaseExecutionId: "phase-exec-1",
        parentExecutionId: "parent-activity-exec-1",
        status: ["RUNNING", "FAILED"],
      },
      body: undefined,
      retryPolicy: "safe",
    }));
    expect(result).toEqual({
      items: [],
      total: 0,
      process_execution_id: "exec-1",
      phase_execution_id: "phase-exec-1",
      total_running_activities: 0,
    });

    await expect(registry.dispatchExecute(client, "release_execution_activity", "list_for_process_phase", {
      process_execution_id: "exec-1",
    })).rejects.toThrow(/phase_identifier/);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("gets release or process input through the parent-specific paths", async () => {
    const { request, client, registry } = setup({ process_execution_id: "exec-1", yaml: "inputs: {}" });

    await registry.dispatch(client, "release_input", "get", {
      ...scope,
      process_execution_id: "exec-1",
    });
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({
      path: "/gateway/rmg/api/orchestration/process/execution/exec-1/Input",
      params: scopeQuery,
      retryPolicy: "safe",
    }));

    await registry.dispatch(client, "release_input", "get", {
      ...scope,
      release_id: "release-1",
    });
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({
      path: "/gateway/rmg/api/orchestration/execution/releaseInput/release-1",
      params: scopeQuery,
    }));
  });

  it.each([
    ["release_execution_phase", "list"],
    ["release_execution_activity", "list"],
    ["release_input", "get"],
  ] as const)("requires exactly one parent for %s.%s", async (resourceType, operation) => {
    const { request, client, registry } = setup();

    await expect(registry.dispatch(client, resourceType, operation, {}))
      .rejects.toThrow("Exactly one of release_id or process_execution_id is required");
    await expect(registry.dispatch(client, resourceType, operation, {
      release_id: "release-1",
      process_execution_id: "exec-1",
    })).rejects.toThrow("Exactly one of release_id or process_execution_id is required");
    for (const field of ["release_id", "process_execution_id"]) {
      await expect(registry.dispatch(client, resourceType, operation, { [field]: "   " }))
        .rejects.toThrow(`${field} must be a non-empty string`);
    }
    expect(request).not.toHaveBeenCalled();
  });

  it("advertises required create and process-phase parameters through harness_describe", async () => {
    const server = makePublicToolServer();
    registerDescribeTool(server, makeRegistry());

    const executionDescription = parseToolResult(await server.call("harness_describe", {
      resource_type: "release_process_execution",
    }));
    const create = executionDescription.operations.find((entry: { operation: string }) => entry.operation === "create");
    expect(create.paramsSchema.fields).toContainEqual({
      name: "process_id",
      required: true,
      description: "Orchestration process identifier to execute",
    });

    const activityDescription = parseToolResult(await server.call("harness_describe", {
      resource_type: "release_execution_activity",
    }));
    const action = activityDescription.executeActions.find((entry: { action: string }) => entry.action === "list_for_process_phase");
    expect(action.paramsSchema.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "phase_identifier", required: true }),
      expect.objectContaining({ name: "phase_execution_id", required: false }),
      expect.objectContaining({ name: "parent_execution_id", required: false }),
    ]));
  });

  it("merges params.process_id through public harness_create", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValue({ identifier: "proc1", executionId: "exec-1", yaml: "inputs: {}" });

    const result = await server.call("harness_create", {
      resource_type: "release_process_execution",
      resource_scope: "project",
      org_id: "org1",
      project_id: "proj1",
      params: { process_id: "proc1" },
      body: { inputIdentifier: "input1", inputYaml: "inputs: {}", gitBranch: "feature/create" },
    });

    expect(result.isError, resultText(result)).not.toBe(true);
    expect(server.request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/orchestration/process/proc1/execute",
      params: scopeQuery,
      body: { inputIdentifier: "input1", inputYaml: "inputs: {}", gitBranch: "feature/create" },
      retryPolicy: "do_not_retry",
    }));
  });

  it("maps resource_id through public harness_get", async () => {
    const server = makePublicServer();
    const response = {
      executionInfo: { executionId: "exec-1", processIdentifier: "proc1", status: "Running", executionType: "PROCESS" },
      yaml: "process: {}",
    };
    server.request.mockResolvedValue(response);

    const result = await server.call("harness_get", {
      resource_type: "release_process_execution",
      resource_id: "exec-1",
      resource_scope: "project",
      org_id: "org1",
      project_id: "proj1",
    });

    expect(result.isError, resultText(result)).not.toBe(true);
    expect(server.request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/process/execution/exec-1",
      params: scopeQuery,
      retryPolicy: "safe",
    }));
    expect(resultJson(result)).toEqual(response);
  });

  it("applies default history compaction through public harness_list", async () => {
    const server = makePublicServer();
    const item = {
      executionId: "exec-1",
      processName: "Deploy",
      processIdentifier: "proc1",
      processInputIdentifier: "input1",
      status: "Running",
      executionType: "PROCESS",
      startedAt: 0,
      triggeredBy: { name: "User", avatar: "large-image-url" },
      bulkyYaml: "x".repeat(2_000),
    };
    server.request.mockResolvedValue({
      content: {
        content: [item],
        totalElements: 1,
        totalPages: 1,
        size: 20,
        number: 0,
        last: true,
      },
    });

    const result = await server.call("harness_list", {
      resource_type: "release_process_execution",
      filters: { process_id: "proc1" },
    });

    expect(result.isError, resultText(result)).not.toBe(true);
    const payload = resultJson(result);
    expect(payload.total).toBe(1);
    expect(payload.items).toEqual([{
      executionId: "exec-1",
      processName: "Deploy",
      processIdentifier: "proc1",
      processInputIdentifier: "input1",
      status: "Running",
      executionType: "PROCESS",
      startedAt: 0,
    }]);
    expect(server.request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/process/proc1/executions",
      params: {},
      retryPolicy: "safe",
    }));
  });

  it("allows list_for_process_phase through public harness_execute in read-only mode", async () => {
    const server = makePublicServer({ HARNESS_READ_ONLY: true });
    server.request.mockResolvedValue({
      process_execution_id: "exec-1",
      phase_execution_id: "phase-exec-1",
      activities: [],
      total_running_activities: 0,
    });

    const result = await server.call("harness_execute", {
      resource_type: "release_execution_activity",
      action: "list_for_process_phase",
      resource_id: "exec-1",
      resource_scope: "project",
      org_id: "org1",
      project_id: "proj1",
      params: { phase_identifier: "deploy", phase_execution_id: "phase-exec-1" },
    });

    expect(result.isError, resultText(result)).not.toBe(true);
    expect(server.request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/process/execution/exec-1/phase/deploy/activities",
      params: { ...scopeQuery, phaseExecutionId: "phase-exec-1" },
      retryPolicy: "safe",
    }));
    expect(resultJson(result)).toEqual({
      items: [],
      total: 0,
      process_execution_id: "exec-1",
      phase_execution_id: "phase-exec-1",
      total_running_activities: 0,
    });
  });
});

describe("release-management execution resources", () => {
  it("registers definition and execution resource types", () => {
    expect(releaseManagementToolset.resources.map((r) => r.resourceType)).toEqual(
      expect.arrayContaining([
        "release_process",
        "release_process_execution",
        "release_process_input",
        "release_activity",
        "release_execution_phase",
        "release_execution_task",
        "release_execution_task_comment",
        "release_execution_event",
        "release_execution_activity",
        "release_execution_phase_output",
        "release_execution_phase_input",
        "release_execution_activity_output",
        "release_input",
        "release_execution_activity_input",
        "release_environment",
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

  it("definition resources use gateway paths and header scoping", () => {
    expect(releaseProcessResource.headerBasedScoping).toBe(true);
    expect(releaseProcessInputResource.headerBasedScoping).toBe(true);
    expect(releaseDefinitionActivityResource.headerBasedScoping).toBe(true);
    expect(releaseProcessResource.operations.create?.path).toBe(
      "/gateway/rmg/api/orchestration/process",
    );
  });

  it("definition resources expose only the scoped read-only relationship actions", () => {
    expect(Object.keys(releaseProcessResource.executeActions ?? {})).toEqual([
      "get_expanded",
      "list_attached_release_groups",
    ]);
    expect(Object.keys(releaseProcessInputResource.executeActions ?? {})).toEqual(["validate"]);
    expect(Object.keys(releaseDefinitionActivityResource.executeActions ?? {})).toEqual([
      "get_inputs",
      "list_for_process",
    ]);
    for (const definition of [releaseProcessResource, releaseProcessInputResource, releaseDefinitionActivityResource]) {
      for (const action of Object.values(definition.executeActions ?? {})) {
        expect(action.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
      }
    }
    expect(releaseProcessResource.executeHint).toBeUndefined();
  });

  it("definition resources use rmgYamlEntityExtract instead of passthrough", () => {
    for (const op of ["get", "create", "update"] as const) {
      expect(releaseProcessResource.operations[op]?.responseExtractor).toBe(rmgYamlEntityExtract);
      expect(releaseProcessInputResource.operations[op]?.responseExtractor).toBe(rmgYamlEntityExtract);
      expect(releaseDefinitionActivityResource.operations[op]?.responseExtractor).toBe(rmgYamlEntityExtract);
    }
    expect(releaseProcessResource.operations.delete?.responseExtractor).toBe(rmgYamlEntityDeleteExtract);
    expect(releaseProcessInputResource.operations.delete?.responseExtractor).toBe(rmgYamlEntityDeleteExtract);
    expect(releaseDefinitionActivityResource.operations.delete?.responseExtractor).toBe(rmgYamlEntityDeleteExtract);
  });

  it("release_execution_phase supports alternative parents and release retry targeting", () => {
    expect(releasePhaseResource.operations.get).toBeUndefined();
    expect(releasePhaseResource.identifierFields).toEqual(["release_id"]);
    expect(releasePhaseResource.listFilterFields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "release_id" }),
        expect.objectContaining({ name: "process_execution_id" }),
      ]),
    );
    expect(releasePhaseResource.listFilterFields?.find((field) => field.name === "release_id")?.required).not.toBe(true);
    expect(releasePhaseResource.listFilterFields?.find((field) => field.name === "process_execution_id")?.required).not.toBe(true);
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
      time_range: "timeRange",
      start_ts: "startTs",
      end_ts: "endTs",
      status: "status",
      source: "source",
      release_group_ids: "releaseGroupIds",
      type: "type",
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

  it("release list preflight omits timestamps for predefined ranges", async () => {
    const input: Record<string, unknown> = { time_range: "THIS_MONTH", start_ts: 1, end_ts: 2 };
    await releaseListPreflight({ client: {} as never, input, registry: {} as never });
    expect(input).not.toHaveProperty("start_ts");
    expect(input).not.toHaveProperty("end_ts");
  });

  it("release list preflight requires both CUSTOM timestamps and preserves zero", async () => {
    const input: Record<string, unknown> = { time_range: " CUSTOM ", start_ts: 0, end_ts: 2 };
    await releaseListPreflight({ client: {} as never, input, registry: {} as never });
    expect(input.time_range).toBe("CUSTOM");
    expect(input.start_ts).toBe(0);
    expect(input.end_ts).toBe(2);

    for (const invalid of [
      { time_range: "CUSTOM", end_ts: 2 },
      { time_range: "CUSTOM", start_ts: 0 },
      { time_range: "CUSTOM", start_ts: "", end_ts: 2 },
      { time_range: "CUSTOM", start_ts: null, end_ts: 2 },
      { time_range: "CUSTOM", start_ts: 0, end_ts: null },
    ]) {
      await expect(releaseListPreflight({ client: {} as never, input: invalid, registry: {} as never }))
        .rejects.toThrow("start_ts and end_ts are required when time_range is CUSTOM");
    }
  });

  it("release list extractor reads Spring page and legacy releases payloads", () => {
    expect(
      (extractReleaseList({ content: [{ id: "r1" }], totalElements: 7 }) as { items: unknown[]; total: number }),
    ).toEqual({ items: [{ id: "r1" }], total: 7 });
    expect(
      (extractReleaseList({ data: { releases: [{ id: "r2" }] } }) as { items: unknown[] }).items,
    ).toEqual([{ id: "r2" }]);
  });

  it("release list extractor preserves every server item and total", () => {
    const out = extractReleaseList({
      content: [{ id: "r1", status: "RUNNING" }, { id: "r2", status: "Failed" }],
      totalElements: 40,
    }) as { items: unknown[]; total: number; status_filter?: string; _hint?: string };
    expect(out.items).toHaveLength(2);
    expect(out.total).toBe(40);
    expect(out.status_filter).toBeUndefined();
    expect(out._hint).toBeUndefined();
    expect(extractReleaseList({ content: [], totalElements: 0 })).toEqual({ items: [], total: 0 });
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

describe("release-management execution actions and grouped outputs", () => {
  const scope = {
    org_id: "org-1",
    project_id: "project-1",
  };
  const scopeQuery = { orgIdentifier: "org-1", projectIdentifier: "project-1" };

  it("gets activity detail through harness_get with retryIndex=0 and encoded identifiers", async () => {
    const detail = {
      identifier: "activity/one",
      status: "FAILED",
      retry_index: 0,
      yaml: "activity: {}",
    };
    const server = makePublicServer();
    server.request.mockResolvedValue(detail);

    const result = await server.call("harness_get", {
      resource_type: "release_execution_activity",
      resource_id: "release/one",
      ...scope,
      params: {
        phase_identifier: "phase/one",
        activity_identifier: "activity/one",
        activity_execution_id: "activity-exec/0",
        retry_index: 0,
      },
    });

    expect(result.isError, resultText(result)).not.toBe(true);
    expect(server.request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/release/release%2Fone/phase/phase%2Fone/activity/activity%2Fone",
      params: {
        ...scopeQuery,
        activityExecutionId: "activity-exec/0",
        retryIndex: 0,
      },
      body: undefined,
      retryPolicy: "safe",
    }));
    expect(resultJson(result)).toEqual(detail);
  });

  it("lists phase activities with phaseExecutionId, status, and loop-parent filters", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValue({
      release_id: "release-1",
      process_execution_id: "",
      phase_execution_id: "phase-exec-1",
      total_running_activities: 0,
      activities: [{ identifier: "iteration-0", retry_index: 0, yaml: "large yaml" }],
    });

    const result = await server.call("harness_execute", {
      resource_type: "release_execution_activity",
      action: "list_for_phase",
      resource_id: "release-1",
      ...scope,
      params: {
        phase_identifier: "deploy",
        phase_execution_id: "phase-exec-1",
        status: "RUNNING,PAUSED",
        parent_execution_id: "loop-parent-1",
      },
    });

    expect(result.isError, resultText(result)).not.toBe(true);
    expect(server.request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/execution/release-1/phase/deploy/activities",
      params: {
        ...scopeQuery,
        phaseExecutionId: "phase-exec-1",
        status: ["RUNNING", "PAUSED"],
        parentExecutionId: "loop-parent-1",
      },
      retryPolicy: "safe",
    }));
    expect(resultJson(result)).toEqual({
      items: [{ identifier: "iteration-0", retry_index: 0 }],
      total: 1,
      release_id: "release-1",
      process_execution_id: "",
      phase_execution_id: "phase-exec-1",
      total_running_activities: 0,
    });
    expect(releaseActivityResource.executeActions?.list_for_phase.responseExtractor).toBe(
      releaseExecutionActivityListExtract,
    );
  });

  it("reads activity and phase retry histories with zero maxRetryIndex and execution pins", async () => {
    const server = makePublicServer();
    server.request
      .mockResolvedValueOnce({ retries: [{ activityExecutionId: "activity-exec-0", retryIndex: 0 }], last: true })
      .mockResolvedValueOnce({ retries: [{ phaseExecutionId: "phase-exec-0", retryIndex: 0 }], last: true });

    const activity = await server.call("harness_execute", {
      resource_type: "release_execution_activity",
      action: "retry_history",
      resource_id: "release-1",
      ...scope,
      params: {
        phase_identifier: "deploy",
        activity_identifier: "manual",
        activity_execution_id: "activity-exec-0",
        max_retry_index: 0,
        cursor: "activity-cursor",
        limit: 0,
      },
    });
    const phase = await server.call("harness_execute", {
      resource_type: "release_execution_phase",
      action: "retry_history",
      resource_id: "release-1",
      ...scope,
      params: { phase_identifier: "deploy", cursor: "next-cursor", limit: 0 },
    });

    expect(activity.isError, resultText(activity)).not.toBe(true);
    expect(phase.isError, resultText(phase)).not.toBe(true);
    expect(server.request).toHaveBeenNthCalledWith(1, expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/execution/release/release-1/phase/deploy/activity/manual/retry-history",
      params: {
        ...scopeQuery,
        activityExecutionId: "activity-exec-0",
        maxRetryIndex: 0,
        cursor: "activity-cursor",
        limit: 0,
      },
      retryPolicy: "safe",
    }));
    expect(server.request).toHaveBeenNthCalledWith(2, expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/execution/release/release-1/phase/deploy/retry-history",
      params: { ...scopeQuery, cursor: "next-cursor", limit: 0 },
      retryPolicy: "safe",
    }));
    expect(resultJson(activity).retries[0].retryIndex).toBe(0);
    expect(resultJson(phase).retries[0].retryIndex).toBe(0);
  });

  it("submits empty and nonempty output arrays without dropping false, zero, or empty values", async () => {
    const server = makePublicServer();
    const outputs = [
      { name: "enabled", value: false, type: "boolean" },
      { name: "count", value: 0, type: "number" },
      { name: "empty", value: "", type: "string" },
    ];

    for (const body of [{ outputs: [] }, { outputs }]) {
      const result = await server.call("harness_execute", {
        resource_type: "release_execution_activity",
        action: "submit_output",
        ...scope,
        params: { activity_execution_id: "activity-exec-1" },
        body,
      });
      expect(result.isError, resultText(result)).not.toBe(true);
    }

    expect(server.request).toHaveBeenNthCalledWith(1, expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/orchestration/execution/activity/activity-exec-1/output",
      params: scopeQuery,
      body: { outputs: [] },
      retryPolicy: "do_not_retry",
    }));
    expect(server.request).toHaveBeenNthCalledWith(2, expect.objectContaining({
      body: { outputs },
      retryPolicy: "do_not_retry",
    }));
    const invalid = await server.call("harness_execute", {
      resource_type: "release_execution_activity",
      action: "submit_output",
      params: { activity_execution_id: "activity-exec-1" },
      body: {},
    });
    expect(invalid.isError).toBe(true);
    expect(resultText(invalid)).toContain("body.outputs is required");
    expect(server.request).toHaveBeenCalledTimes(2);
    expect(releaseActivityResource.executeActions?.submit_output.operationPolicy).toEqual({
      risk: "medium_write",
      retryPolicy: "do_not_retry",
    });
  });

  it("resumes without inputs and restarts with exact falsy input values", async () => {
    const server = makePublicServer();
    const inputs = [
      { name: "enabled", type: "boolean", value: false },
      { name: "count", type: "number", value: 0 },
      { name: "empty", type: "string", value: "" },
    ];

    const resumed = await server.call("harness_execute", {
      resource_type: "release_execution_phase",
      action: "action",
      ...scope,
      params: { phase_execution_id: "phase-exec-1" },
      body: { action: "resume", ignored: true },
    });
    const restarted = await server.call("harness_execute", {
      resource_type: "release_execution_phase",
      action: "action",
      ...scope,
      params: { phase_execution_id: "phase-exec-1" },
      body: { action: "restart", inputs },
    });
    const invalid = await server.call("harness_execute", {
      resource_type: "release_execution_phase",
      action: "action",
      params: { phase_execution_id: "phase-exec-1" },
      body: { action: "resume", inputs: [] },
    });

    expect(resumed.isError, resultText(resumed)).not.toBe(true);
    expect(restarted.isError, resultText(restarted)).not.toBe(true);
    expect(invalid.isError).toBe(true);
    expect(resultText(invalid)).toContain("only valid when body.action is restart");
    expect(server.request).toHaveBeenCalledTimes(2);
    expect(server.request).toHaveBeenNthCalledWith(1, expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/orchestration/execution/phase/phase-exec-1/action",
      params: scopeQuery,
      body: { action: "resume" },
      retryPolicy: "do_not_retry",
    }));
    expect(server.request).toHaveBeenNthCalledWith(2, expect.objectContaining({
      body: { action: "restart", inputs },
      retryPolicy: "do_not_retry",
    }));
    expect(releasePhaseResource.executeActions?.action.operationPolicy).toEqual({
      risk: "high_write",
      retryPolicy: "do_not_retry",
    });
  });

  it("retries and ignores on-hold activities with high-risk no-retry policies", async () => {
    const server = makePublicServer();
    const subprocessInfo = {
      processIdentifier: "child-process",
      processInputIdentifier: "child-input",
      releaseInput: "",
      output: {},
    };

    const retried = await server.call("harness_execute", {
      resource_type: "release_execution_activity",
      action: "resolve_on_hold",
      ...scope,
      params: { activity_execution_id: "activity-exec-1" },
      body: {
        action: "retry",
        retryWith: "SUBPROCESS",
        subprocessInfo,
        inputs: [{ name: "enabled", type: "boolean", value: false }],
      },
    });
    const ignored = await server.call("harness_execute", {
      resource_type: "release_execution_activity",
      action: "resolve_on_hold",
      ...scope,
      params: { activity_execution_id: "activity-exec-1" },
      body: { action: "ignore", outputs: [{ name: "count", value: 0 }] },
    });

    expect(retried.isError, resultText(retried)).not.toBe(true);
    expect(ignored.isError, resultText(ignored)).not.toBe(true);
    expect(server.request).toHaveBeenNthCalledWith(1, expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/orchestration/activity/activity-exec-1/onhold/action",
      body: {
        action: "retry",
        retryWith: "SUBPROCESS",
        subprocessInfo,
        inputs: [{ name: "enabled", type: "boolean", value: false }],
      },
      retryPolicy: "do_not_retry",
    }));
    expect(server.request).toHaveBeenNthCalledWith(2, expect.objectContaining({
      body: { action: "ignore", outputs: [{ name: "count", value: 0 }] },
      retryPolicy: "do_not_retry",
    }));
    const invalid = await server.call("harness_execute", {
      resource_type: "release_execution_activity",
      action: "resolve_on_hold",
      params: { activity_execution_id: "activity-exec-1" },
      body: { action: "retry", retryWith: "SUBPROCESS" },
    });
    expect(invalid.isError).toBe(true);
    expect(resultText(invalid)).toContain("body.subprocessInfo is required");
    expect(server.request).toHaveBeenCalledTimes(2);
    expect(releaseActivityResource.executeActions?.resolve_on_hold.operationPolicy).toEqual({
      risk: "high_write",
      retryPolicy: "do_not_retry",
    });
  });

  it("reads grouped phase and activity outputs with empty groups, pins, and encoded paths", async () => {
    const server = makePublicServer();
    server.request
      .mockResolvedValueOnce({ values: [] })
      .mockResolvedValueOnce({
        values: [{
          metadata: { signal: "", approved: false, count: 0 },
          output: [{ name: "result", value: "" }],
        }],
      });

    const phase = await server.call("harness_execute", {
      resource_type: "release_execution_phase_output",
      action: "grouped",
      resource_id: "release/one",
      ...scope,
      params: { phase_identifier: "phase/one", phase_execution_id: "phase-exec/0" },
    });
    const activity = await server.call("harness_execute", {
      resource_type: "release_execution_activity_output",
      action: "grouped",
      resource_id: "release/one",
      ...scope,
      params: {
        phase_identifier: "phase/one",
        activity_identifier: "activity/one",
        activity_execution_id: "activity-exec/0",
      },
    });

    expect(phase.isError, resultText(phase)).not.toBe(true);
    expect(activity.isError, resultText(activity)).not.toBe(true);
    expect(server.request).toHaveBeenNthCalledWith(1, expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/execution/release/release%2Fone/phase/phase%2Fone/output/v2",
      params: { ...scopeQuery, phaseExecutionId: "phase-exec/0" },
      retryPolicy: "safe",
    }));
    expect(server.request).toHaveBeenNthCalledWith(2, expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/execution/release/release%2Fone/phase/phase%2Fone/activity/activity%2Fone/output/v2",
      params: { ...scopeQuery, activityExecutionId: "activity-exec/0" },
      retryPolicy: "safe",
    }));
    expect(resultJson(phase)).toEqual({ values: [], phase_identifier: "phase/one", total_values: 0 });
    expect(resultJson(activity)).toEqual({
      values: [{
        metadata: { signal: "", approved: false, count: 0 },
        output: [{ name: "result", value: "" }],
      }],
      phase_identifier: "phase/one",
      activity_identifier: "activity/one",
      total_values: 1,
    });
    expect(phaseOutputResource.executeActions?.grouped.responseExtractor).toBe(releaseGroupedOutputExtract);
    expect(activityOutputResource.executeActions?.grouped.responseExtractor).toBe(releaseGroupedOutputExtract);
  });

  it("lists paused-phase artifact updates with a phaseExecutionId pin and read-safe policy", async () => {
    const response = {
      hasUpdates: false,
      updates: [{ inputName: "artifact", currentTag: "", latestTag: "2.0.0" }],
    };
    const server = makePublicServer();
    server.request.mockResolvedValue(response);

    const result = await server.call("harness_execute", {
      resource_type: "release_execution_phase",
      action: "list_artifact_updates",
      ...scope,
      params: { phase_execution_id: "phase-exec-1" },
    });

    expect(result.isError, resultText(result)).not.toBe(true);
    expect(server.request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/execution/phase/phase-exec-1/artifact-updates",
      params: scopeQuery,
      retryPolicy: "safe",
    }));
    expect(resultJson(result)).toEqual(response);
    expect(releasePhaseResource.executeActions?.list_artifact_updates.operationPolicy).toEqual({
      risk: "read",
      retryPolicy: "safe",
    });
  });

  it("compacts execution list items without dropping action IDs, false, zero, or empty values", async () => {
    const server = makePublicServer();
    server.request
      .mockResolvedValueOnce({
        content: [{
          identifier: "activity-1",
          description: "",
          status: "FAILED",
          activityExecutionId: "activity-exec-0",
          phaseExecutionId: "phase-exec-0",
          retryIndex: 0,
          startTs: 0,
          manual: { taskCount: 0 },
          yaml: "bulky yaml",
          internalField: "drop",
        }],
        totalElements: 1,
        number: 0,
        size: 20,
      })
      .mockResolvedValueOnce({
        release_id: "release-1",
        total_running_phases: 0,
        phases: [{
          identifier: "deploy",
          description: "",
          phase_execution_id: "phase-exec-0",
          retry_index: 0,
          is_restartable: false,
          completed_activities: 0,
          yaml: "not in the phase schema",
          internalField: "drop",
        }],
      });

    const activities = await server.call("harness_list", {
      resource_type: "release_execution_activity",
      filters: { release_id: "release-1" },
    });
    const phases = await server.call("harness_list", {
      resource_type: "release_execution_phase",
      filters: { release_id: "release-1" },
    });

    expect(resultJson(activities).items[0]).toMatchObject({
      identifier: "activity-1",
      description: "",
      activityExecutionId: "activity-exec-0",
      phaseExecutionId: "phase-exec-0",
      retryIndex: 0,
      startTs: 0,
      manual: { taskCount: 0 },
    });
    expect(resultJson(activities).items[0]).not.toHaveProperty("yaml");
    expect(resultJson(activities).items[0]).not.toHaveProperty("internalField");
    expect(resultJson(phases).items[0]).toMatchObject({
      identifier: "deploy",
      description: "",
      phase_execution_id: "phase-exec-0",
      retry_index: 0,
      is_restartable: false,
      completed_activities: 0,
    });
    expect(resultJson(phases).items[0]).not.toHaveProperty("internalField");

    const graphItem = compactItems([{
      identifier: "iteration-0",
      activity_execution_id: "activity-exec-0",
      retry_index: 0,
      start_ts: 0,
      depends_on: [],
      yaml: "bulky yaml",
    }], releaseActivityResource.compactItem)[0];
    expect(graphItem).toMatchObject({
      activity_execution_id: "activity-exec-0",
      retry_index: 0,
      start_ts: 0,
      depends_on: [],
    });
    expect(graphItem).not.toHaveProperty("yaml");
  });

  it("shows effective values and targets in every new transition approval prompt", async () => {
    const config = makeConfig({ HARNESS_TOOLSETS: "release-management" });
    const registry = new Registry(config);
    const request = vi.fn();
    const client = { account: "test-account", request } as unknown as HarnessClient;
    const server = publicToolServer("none");
    registerExecuteTool(server, registry, client, config);

    async function prompt(resourceType: string, action: string, body: Record<string, unknown>) {
      const result = await server.call("harness_execute", {
        resource_type: resourceType,
        action,
        params: resourceType === "release_execution_phase"
          ? { phase_execution_id: "phase-exec-1" }
          : { activity_execution_id: "activity-exec-1" },
        body,
      });
      return confirmationMessage(result);
    }

    const emptySubmission = await prompt("release_execution_activity", "submit_output", { outputs: [] });
    expect(emptySubmission).toContain("Submits outputs []");
    expect(emptySubmission).toContain("with no output values");
    expect(emptySubmission).toContain('"activity-exec-1"');

    const submission = await prompt("release_execution_activity", "submit_output", {
      outputs: [{ name: "enabled", value: false }, { name: "count", value: 0 }, { name: "empty", value: "" }],
    });
    expect(submission).toContain('{"name":"enabled","value":false}');
    expect(submission).toContain('{"name":"count","value":0}');
    expect(submission).toContain('{"name":"empty","value":""}');

    const resumed = await prompt("release_execution_phase", "action", { action: "resume" });
    expect(resumed).toContain("Resumes paused phase execution");
    expect(resumed).toContain("with no changed inputs");

    const restarted = await prompt("release_execution_phase", "action", {
      action: "restart",
      inputs: [{ name: "enabled", type: "boolean", value: false }],
    });
    expect(restarted).toContain("Restarts paused phase execution");
    expect(restarted).toContain('"value":false');

    const retried = await prompt("release_execution_activity", "resolve_on_hold", {
      action: "retry",
      retryWith: "SUBPROCESS",
      subprocessInfo: {
        processIdentifier: "child-process",
        processInputIdentifier: "child-input",
        releaseInput: "",
        output: {},
      },
      inputs: [{ name: "count", type: "number", value: 0 }],
    });
    expect(retried).toContain("Retries on-hold activity execution");
    expect(retried).toContain('processIdentifier="child-process"');
    expect(retried).toContain('processInputIdentifier="child-input"');
    expect(retried).toContain('"value":0');

    const ignored = await prompt("release_execution_activity", "resolve_on_hold", {
      action: "ignore",
      outputs: [{ name: "empty", value: "" }],
    });
    expect(ignored).toContain("Ignores on-hold activity execution");
    expect(ignored).toContain('{"name":"empty","value":""}');
    expect(request).not.toHaveBeenCalled();
  });

  it("advertises activity detail and execution actions in toolset discovery", () => {
    expect(releaseManagementToolset.description).toContain("output submission");
    expect(releaseManagementToolset.description).toContain("on-hold retry/ignore");
    expect(releaseManagementToolset.description).toContain(
      "harness_get release|release_execution_activity by release ID",
    );
    expect(releaseManagementToolset.description).toContain("release_input accepts either parent ID");
    expect(releaseActivityResource.identifierFields).toEqual(["release_id", "process_execution_id"]);
  });

  it("keeps every new read safe and all transitions explicitly no-retry", () => {
    for (const [definition, actions] of [
      [releaseActivityResource, ["list_for_phase", "retry_history"]],
      [releasePhaseResource, ["retry_history", "list_artifact_updates"]],
      [phaseOutputResource, ["grouped"]],
      [activityOutputResource, ["grouped"]],
    ] as const) {
      for (const action of actions) {
        expect(definition.executeActions?.[action]?.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
      }
    }
    expect(releaseActivityResource.operations.get?.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
  });
});

describe("release-management public read dispatch contracts", () => {
  function makeClient(response: unknown) {
    const request = vi.fn().mockResolvedValue(response);
    return {
      request,
      client: { account: "test-account", request } as unknown as HarnessClient,
    };
  }

  function makeRegistry() {
    return new Registry(makeConfig({ HARNESS_TOOLSETS: "release-management" }));
  }

  it("release.list sends CUSTOM timestamps and all server-side filters and preserves totals", async () => {
    const { request, client } = makeClient({
      content: [{ id: "r1", status: "Running" }, { id: "r2", status: "InputWaiting" }],
      totalElements: 42,
    });

    const result = await makeRegistry().dispatch(client, "release", "list", {
      org_id: "org1",
      project_id: "proj1",
      page: 0,
      size: 25,
      search_term: "",
      time_range: "custom",
      start_ts: 0,
      end_ts: 2_000,
      status: "running, InputWaiting",
      source: "adhoc",
      release_group_ids: "group-a,group-b",
      type: "orchestration",
    }) as { items: unknown[]; total: number; status_filter?: string; _hint?: string };

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/release/list",
      headerBasedScoping: true,
      retryPolicy: "safe",
      params: {
        orgIdentifier: "org1",
        projectIdentifier: "proj1",
        type: "Orchestration",
        page: 0,
        size: 25,
        timeRange: "CUSTOM",
        startTs: 0,
        endTs: 2_000,
        status: ["Running", "InputWaiting"],
        source: "ADHOC",
        releaseGroupIds: ["group-a", "group-b"],
      },
      body: { scopes: [{ orgIdentifier: "org1", projectIdentifier: "proj1" }] },
    }));
    expect(result.items).toHaveLength(2);
    expect(result.total).toBe(42);
    expect(result.status_filter).toBeUndefined();
    expect(result._hint).toBeUndefined();
  });

  it("release.list sends predefined ranges without timestamps and rejects incomplete CUSTOM ranges", async () => {
    const { request, client } = makeClient({ content: [], totalElements: 0 });
    const registry = makeRegistry();

    const result = await registry.dispatch(client, "release", "list", {
      org_id: "org1",
      project_id: "proj1",
      time_range: "THIS_MONTH",
      start_ts: 0,
      end_ts: 2_000,
      page: 0,
      size: 20,
    }) as { items: unknown[]; total: number };

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/release/list",
      params: {
        orgIdentifier: "org1",
        projectIdentifier: "proj1",
        type: "Orchestration",
        timeRange: "THIS_MONTH",
        page: 0,
        size: 20,
      },
      body: { scopes: [{ orgIdentifier: "org1", projectIdentifier: "proj1" }] },
    }));
    expect(result).toEqual({ items: [], total: 0 });

    await expect(registry.dispatch(client, "release", "list", {
      time_range: "CUSTOM",
      start_ts: 0,
    })).rejects.toThrow("start_ts and end_ts are required when time_range is CUSTOM");
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("release.list keeps days_back compatibility while emitting startTs/endTs", async () => {
    const now = 1_700_000_000_000;
    const dateNow = vi.spyOn(Date, "now").mockReturnValue(now);
    const { request, client } = makeClient({ content: [], totalElements: 0 });

    try {
      await makeRegistry().dispatch(client, "release", "list", {
        org_id: "org1",
        project_id: "proj1",
        time_range: "",
        days_back: 90,
        page: 0,
        size: 20,
      });
    } finally {
      dateNow.mockRestore();
    }

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/release/list",
      params: {
        orgIdentifier: "org1",
        projectIdentifier: "proj1",
        type: "Orchestration",
        page: 0,
        size: 20,
        startTs: now - 90 * 86_400_000,
        endTs: now + 7 * 86_400_000,
      },
      body: { scopes: [{ orgIdentifier: "org1", projectIdentifier: "proj1" }] },
    }));
  });

  it("release_process.list repeats processIdentifiers and preserves zero-based pagination", async () => {
    const { request, client } = makeClient({ content: [], totalElements: 0, totalPages: 0, size: 2, number: 0 });

    await makeRegistry().dispatch(client, "release_process", "list", {
      org_id: "org1",
      project_id: "proj1",
      process_identifiers: "account.proc-a,org.proc-b",
      search_term: "",
      page: 0,
      size: 2,
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/process/summary",
      headerBasedScoping: true,
      retryPolicy: "safe",
      params: {
        orgIdentifier: "org1",
        projectIdentifier: "proj1",
        processIdentifiers: ["account.proc-a", "org.proc-b"],
        page: 0,
        size: 2,
      },
      body: undefined,
    }));
  });

  it("release_execution_phase.list normalizes status arrays and forwards parentExecutionId", async () => {
    const { request, client } = makeClient({ release_id: "rel-1", phases: [], total_running_phases: 0 });

    await makeRegistry().dispatch(client, "release_execution_phase", "list", {
      org_id: "org1",
      project_id: "proj1",
      release_id: "rel-1",
      status: "RUNNING,PAUSED",
      parent_execution_id: "parent-exec-1",
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/execution/rel-1/phases",
      headerBasedScoping: true,
      retryPolicy: "safe",
      params: {
        orgIdentifier: "org1",
        projectIdentifier: "proj1",
        status: ["RUNNING", "PAUSED"],
        parentExecutionId: "parent-exec-1",
      },
      body: undefined,
    }));
  });

  it("release_execution_activity.list forwards task filters, new statuses, and falsy timestamps", async () => {
    const { request, client } = makeClient({ content: [], totalElements: 0, number: 0, size: 25 });

    await makeRegistry().dispatch(client, "release_execution_activity", "list", {
      org_id: "org1",
      project_id: "proj1",
      release_id: "rel-1",
      page: 0,
      size: 25,
      status: "paused,pipeline_waiting_for_user_action",
      activity_type: "pipeline,manual",
      phase_identifier: "",
      task_user_reference_id: "task-ref-1",
      start_ts: 0,
      end_ts: 0,
      sort_direction: "asc",
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/release/rel-1/execution/activities",
      headerBasedScoping: true,
      retryPolicy: "safe",
      params: {
        orgIdentifier: "org1",
        projectIdentifier: "proj1",
        page: 0,
        size: 25,
        sort: ["start_ts", "asc"],
        status: ["PAUSED", "PIPELINE_WAITING_FOR_USER_ACTION"],
        type: ["PIPELINE", "MANUAL"],
        taskUserReferenceId: "task-ref-1",
        startTs: 0,
        endTs: 0,
      },
      body: undefined,
    }));
  });

  it("keeps all changed list operations read-risk and safely retryable", () => {
    for (const resource of [releaseResource, releaseProcessResource, releasePhaseResource, releaseActivityResource]) {
      expect(resource.operations.list?.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
    }
  });
});

describe("release-management harness_list public contracts", () => {
  function makePublicListServer() {
    const config = makeConfig({
      HARNESS_TOOLSETS: "release-management",
      HARNESS_API_TIMEOUT_MS: 1000,
      HARNESS_MAX_RETRIES: 0,
    });
    const server = makePublicToolServer();
    registerListTool(server, new Registry(config), new HarnessClient(config));
    return server;
  }

  it("maps release filters to the wire and preserves the total with default compaction", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      status: "SUCCESS",
      data: {
        content: [{ id: "r1", status: "Running", bulkyDefinition: { phases: [] } }],
        totalElements: 42,
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));

    try {
      const server = makePublicListServer();
      const result = await server.call("harness_list", {
        resource_type: "release",
        org_id: "org1",
        project_id: "proj1",
        page: 0,
        size: 25,
        filters: {
          time_range: " custom ",
          start_ts: 0,
          end_ts: 2_000,
          status: "running, InputWaiting",
          source: "adhoc",
          release_group_ids: "group-a,group-b",
          type: "orchestration",
        },
      });

      expect(result.isError).toBeUndefined();
      expect(parseToolResult(result)).toEqual({
        items: [{ id: "r1", status: "Running" }],
        total: 42,
      });
      const [requestUrl, init] = fetchSpy.mock.calls[0]!;
      const url = new URL(String(requestUrl));
      expect(url.pathname).toBe("/gateway/rmg/api/release/list");
      expect(url.searchParams.get("timeRange")).toBe("CUSTOM");
      expect(url.searchParams.get("startTs")).toBe("0");
      expect(url.searchParams.get("endTs")).toBe("2000");
      expect(url.searchParams.getAll("status")).toEqual(["Running", "InputWaiting"]);
      expect(url.searchParams.getAll("releaseGroupIds")).toEqual(["group-a", "group-b"]);
      expect(url.searchParams.get("source")).toBe("ADHOC");
      expect(url.searchParams.get("type")).toBe("Orchestration");
      expect(JSON.parse(String(init?.body))).toEqual({
        scopes: [{ orgIdentifier: "org1", projectIdentifier: "proj1" }],
      });

      for (const filters of [
        { time_range: "CUSTOM", start_ts: null, end_ts: 2_000 },
        { time_range: "CUSTOM", start_ts: 0, end_ts: null },
      ]) {
        const invalid = await server.call("harness_list", { resource_type: "release", filters });
        expect(invalid.isError).toBe(true);
        expect(invalid.content[0]!.text).toContain("start_ts and end_ts are required when time_range is CUSTOM");
      }
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("passes process_identifiers through harness_list as repeated wire keys", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      content: [{ identifier: "proc-a", name: "Process A", yaml: "process: {}" }],
      totalElements: 1,
    }), { status: 200, headers: { "Content-Type": "application/json" } }));

    try {
      const result = await makePublicListServer().call("harness_list", {
        resource_type: "release_process",
        org_id: "org1",
        project_id: "proj1",
        page: 0,
        size: 2,
        filters: { process_identifiers: "account.proc-a,org.proc-b" },
      });

      expect(result.isError).toBeUndefined();
      expect(parseToolResult(result)).toEqual({
        items: [{ identifier: "proc-a", name: "Process A" }],
        total: 1,
      });
      const url = new URL(String(fetchSpy.mock.calls[0]![0]));
      expect(url.pathname).toBe("/gateway/rmg/api/orchestration/process/summary");
      expect(url.searchParams.getAll("processIdentifiers")).toEqual(["account.proc-a", "org.proc-b"]);
      expect(url.searchParams.get("page")).toBe("0");
      expect(url.searchParams.get("size")).toBe("2");
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("release lifecycle and environment monitoring", () => {
  it("creates an ad hoc release with exact Git, falsy, and project-scope serialization", async () => {
    const response = { id: "release-uuid", identifier: "release-1" };
    const { client, request } = makeClient(response);
    const body = {
      processIdentifier: "process-1",
      processInputIdentifier: "input-1",
      processGitBranch: "release-branch",
      name: "Release 1",
      version: "1.0.0",
      identifier: "release-1",
      description: "",
      expectedStartTs: 0,
      expectedEndTs: 1000,
      autoExecuteOnSchedule: false,
      color: "",
      tags: {},
      ignored: "not-in-openapi",
    };

    const result = await makeRegistry().dispatch(client, "release", "create", {
      resource_scope: "project",
      org_id: "org-1",
      project_id: "project-1",
      body,
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/release/adhoc",
      params: { orgIdentifier: "org-1", projectIdentifier: "project-1" },
      body: {
        processIdentifier: "process-1",
        processInputIdentifier: "input-1",
        processGitBranch: "release-branch",
        name: "Release 1",
        version: "1.0.0",
        identifier: "release-1",
        description: "",
        expectedStartTs: 0,
        expectedEndTs: 1000,
        autoExecuteOnSchedule: false,
        color: "",
        tags: {},
      },
      headerBasedScoping: true,
      retryPolicy: "do_not_retry",
    }));
    expect(result).toEqual(response);
  });

  it("omits processGitBranch for inline creation and applies configured scope defaults", async () => {
    const { client, request } = makeClient();
    const body = {
      processIdentifier: "inline-process",
      name: "Inline release",
      version: "2.0.0",
      identifier: "inline-release",
      expectedStartTs: 100,
      expectedEndTs: 200,
    };

    await makeRegistry().dispatch(client, "release", "create", { body });

    expect(request.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      params: { orgIdentifier: "default", projectIdentifier: "test-project" },
      body,
      headerBasedScoping: true,
    }));
    expect(request.mock.calls[0]?.[0].body).not.toHaveProperty("processGitBranch");
  });

  it("updates at account scope and never emits immutable processGitBranch", async () => {
    const response = { id: "release-uuid", yaml: "release: {}" };
    const { client, request } = makeClient(response);

    const result = await makeRegistry().dispatch(client, "release", "update", {
      release_id: "release-1-2.0.0-slug",
      resource_scope: "project",
      org_id: "must-not-be-sent",
      project_id: "must-not-be-sent",
      body: {
        yaml: "release: {}",
        startTs: 0,
        duration: "",
        processIdentifier: "",
        processInputIdentifier: "input-2",
        processGitBranch: "must-not-be-sent",
        ignored: true,
      },
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "PUT",
      path: "/gateway/rmg/api/release/release-1-2.0.0-slug",
      params: {},
      body: {
        yaml: "release: {}",
        startTs: 0,
        duration: "",
        processIdentifier: "",
        processInputIdentifier: "input-2",
      },
      headerBasedScoping: true,
      retryPolicy: "do_not_retry",
    }));
    expect(request.mock.calls[0]?.[0].body).not.toHaveProperty("processGitBranch");
    expect(result).toEqual(response);
  });

  it("keeps release GET account-only even when org/project are supplied", async () => {
    const { client, request } = makeClient({ releaseInfo: { id: "release-uuid" }, yaml: "release: {}" });

    await makeRegistry().dispatch(client, "release", "get", {
      release_id: "release-uuid",
      resource_scope: "project",
      org_id: "must-not-be-sent",
      project_id: "must-not-be-sent",
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/release/release-uuid",
      params: {},
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
  });

  it("deletes only with destructive/no-retry policy and documents state restrictions", async () => {
    const { client, request } = makeClient(null);
    const spec = releaseResource.operations.delete!;

    const result = await makeRegistry().dispatch(client, "release", "delete", {
      release_id: "release-uuid",
      resource_scope: "project",
      org_id: "org-1",
      project_id: "project-1",
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "DELETE",
      path: "/gateway/rmg/api/release/release-uuid",
      params: { orgIdentifier: "org-1", projectIdentifier: "project-1" },
      headerBasedScoping: true,
      retryPolicy: "do_not_retry",
    }));
    expect(spec.operationPolicy).toEqual({ risk: "destructive", retryPolicy: "do_not_retry" });
    expect(spec.description).toContain("Scheduled or InputWaiting");
    expect(spec.description).toContain("Running or Paused");
    expect(spec.description).toContain("stub release group");
    expect(result).toEqual({ deleted: true });
  });

  it("starts a release with exact releaseInputYaml and a raw response", async () => {
    const response = { identifier: "release-1", yaml: "global: {}", executionId: "execution-1" };
    const { client, request } = makeClient(response);

    const result = await makeRegistry().dispatchExecute(client, "release", "start", {
      release_id: "release-1",
      resource_scope: "project",
      org_id: "org-1",
      project_id: "project-1",
      body: { releaseInputYaml: "global:\n  with:\n    env: qa\n", ignored: true },
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/orchestration/execution/startRelease/release-1",
      params: { orgIdentifier: "org-1", projectIdentifier: "project-1" },
      body: { releaseInputYaml: "global:\n  with:\n    env: qa\n" },
      headerBasedScoping: true,
      retryPolicy: "do_not_retry",
    }));
    expect(result).toEqual(response);
  });

  it("aborts through the release action with an empty reason preserved", async () => {
    const response = { id: "release-1", status: "Aborted", interruptedExecutionId: "execution-1" };
    const { client, request } = makeClient(response);

    const result = await makeRegistry().dispatchExecute(client, "release", "action", {
      release_id: "release-1",
      org_id: "org-1",
      project_id: "project-1",
      body: { action: "Abort", message: "", ignored: true },
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/release/release-1/action",
      params: { orgIdentifier: "org-1", projectIdentifier: "project-1" },
      body: { action: "Abort", message: "" },
      headerBasedScoping: true,
      retryPolicy: "do_not_retry",
    }));
    expect(result).toEqual(response);
  });

  it("requires task_id before triggering a subprocess", async () => {
    const { client, request } = makeClient();

    await expect(makeRegistry().dispatchExecute(client, "release", "trigger_subprocess", {
      release_id: "release-1",
      body: {
        subprocessInfo: {
          processIdentifier: "child-process",
          processInputIdentifier: "child-input",
          releaseInput: "",
          output: {},
        },
      },
    })).rejects.toThrow(/task_id/);
    expect(request).not.toHaveBeenCalled();
  });

  it("triggers a subprocess with required task_id and exact body", async () => {
    const response = { activityExecutionId: "activity-execution-1" };
    const { client, request } = makeClient(response);
    const subprocessInfo = {
      processIdentifier: "child-process",
      processInputIdentifier: "child-input",
      releaseInput: "",
      output: {},
    };

    const result = await makeRegistry().dispatchExecute(client, "release", "trigger_subprocess", {
      release_id: "release-1",
      resource_scope: "project",
      org_id: "org-1",
      project_id: "project-1",
      task_id: "task-reference-1",
      body: { subprocessInfo, ignored: true },
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/release/release-1/subprocess/trigger",
      params: {
        orgIdentifier: "org-1",
        projectIdentifier: "project-1",
        task_id: "task-reference-1",
      },
      body: { subprocessInfo },
      headerBasedScoping: true,
      retryPolicy: "do_not_retry",
    }));
    expect(result).toEqual(response);
  });

  it("requires activity time bounds and preserves zero bounds, zero limit, filters, and cursor", async () => {
    const response = { activities: [], nextRequest: { cursor: "next" }, last: false };
    const { client, request } = makeClient(response);
    const registry = makeRegistry();

    await expect(registry.dispatchExecute(client, "release", "list_activities", {
      release_id: "release-1",
    })).rejects.toThrow(/start_ts, end_ts/);
    expect(request).not.toHaveBeenCalled();

    const result = await registry.dispatchExecute(client, "release", "list_activities", {
      release_id: "release-1",
      resource_scope: "project",
      org_id: "org-1",
      project_id: "project-1",
      start_ts: 0,
      end_ts: 0,
      limit: 0,
      cursor: "cursor-1",
      status: ["RUNNING", "FAILED"],
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/release/release-1/activities",
      params: {
        orgIdentifier: "org-1",
        projectIdentifier: "project-1",
        startTs: 0,
        endTs: 0,
        limit: 0,
        cursor: "cursor-1",
        status: ["RUNNING", "FAILED"],
      },
      body: undefined,
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
    expect(result).toEqual(response);
  });

  it("gets the account-only environment dashboard with exact filters", async () => {
    const response = { environments: [{ identifier: "prod", infrastructures: [], clusters: [] }] };
    const { client, request } = makeClient(response);

    const result = await makeRegistry().dispatchExecute(client, "release", "environment_dashboard", {
      release_id: "release-1",
      resource_scope: "project",
      org_id: "must-not-be-sent",
      project_id: "must-not-be-sent",
      search_term: "prod",
      environment_identifiers: ["prod", "qa"],
      infrastructure_identifiers: ["infra-1"],
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/release/release-1/environmentDashboard",
      params: {
        searchTerm: "prod",
        environmentIdentifiers: ["prod", "qa"],
        infrastructureIdentifiers: ["infra-1"],
      },
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
    expect(result).toEqual(response);
  });

  it("lists release environments at account scope with cursor/search and compact items", async () => {
    const { client, request } = makeClient({
      environments: [{ identifier: "prod", orgIdentifier: "", projectIdentifier: "project-1", extra: "drop" }],
      nextRequest: { cursor: "cursor-2" },
      last: false,
    });

    const result = await makeRegistry().dispatch(client, "release_environment", "list", {
      release_id: "release-1",
      resource_scope: "project",
      org_id: "must-not-be-sent",
      project_id: "must-not-be-sent",
      cursor: "cursor-1",
      limit: 0,
      search_term: "prod",
    });

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/release/release-1/environments",
      params: { cursor: "cursor-1", limit: 0, searchTerm: "prod" },
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
    expect(result).toEqual({
      items: [{ identifier: "prod", orgIdentifier: "", projectIdentifier: "project-1", extra: "drop" }],
      total: 1,
      total_scope: "current_page",
      _hint: expect.stringContaining("does not return a release-wide total"),
      pagination: { cursor: "cursor-1", next_cursor: "cursor-2", last: false },
    });
    expect(releaseEnvironmentResource.compactItem?.({
      identifier: "prod",
      orgIdentifier: "",
      projectIdentifier: "project-1",
      extra: "drop",
    })).toEqual({ identifier: "prod", orgIdentifier: "", projectIdentifier: "project-1" });
  });

  it("normalizes an empty environment cursor page", () => {
    expect(releaseEnvironmentListExtract({ environments: [], last: true }, {})).toEqual({
      items: [],
      total: 0,
      total_scope: "current_page",
      _hint: expect.stringContaining("does not return a release-wide total"),
      pagination: { cursor: undefined, next_cursor: undefined, last: true },
    });
  });

  it("pins lifecycle risk and retry policies", () => {
    expect(releaseResource.operations.create?.operationPolicy).toEqual({ risk: "high_write", retryPolicy: "do_not_retry" });
    expect(releaseResource.operations.update?.operationPolicy).toEqual({ risk: "medium_write", retryPolicy: "do_not_retry" });
    for (const action of ["start", "action", "trigger_subprocess"] as const) {
      expect(releaseResource.executeActions?.[action]?.operationPolicy).toEqual({
        risk: "high_write",
        retryPolicy: "do_not_retry",
      });
    }
    for (const action of ["list_activities", "environment_dashboard"] as const) {
      expect(releaseResource.executeActions?.[action]?.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
    }
    expect(releaseEnvironmentResource.operations.list?.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
  });
});

describe("release lifecycle public tool paths", () => {
  const createBody = {
    processIdentifier: "process-1",
    name: "Release 1",
    version: "1.0.0",
    identifier: "release-1",
    expectedStartTs: 100,
    expectedEndTs: 200,
    autoExecuteOnSchedule: false,
  };

  it("harness_create applies configured scope defaults", async () => {
    const server = makePublicServer();
    const result = await server.call("harness_create", { resource_type: "release", body: createBody });
    expect(result.isError).toBeUndefined();
    expect(server.request.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/release/adhoc",
      params: { orgIdentifier: "default", projectIdentifier: "test-project" },
    }));
  });

  it("harness_create does not auto-approve scheduling-capable creation as a medium write", async () => {
    const server = makePublicServer({ HARNESS_AUTO_APPROVE_RISK: "medium_write" });
    const result = await server.call("harness_create", { resource_type: "release", body: createBody }, false);
    expect(confirmationMessage(result)).toContain("Create release?");
    expect(server.request).not.toHaveBeenCalled();
  });

  it("public approval prompts identify lifecycle targets and the delete cascade", async () => {
    const server = makePublicServer();
    const cases = [
      {
        tool: "harness_execute",
        args: {
          resource_type: "release",
          action: "start",
          params: { release_id: "release-1" },
          body: { releaseInputYaml: "global: {}\n" },
        },
        expected: "Starts execution for release \"release-1\"",
      },
      {
        tool: "harness_execute",
        args: {
          resource_type: "release",
          action: "action",
          params: { release_id: "release-1" },
          body: { action: "Abort", message: "stop" },
        },
        expected: "Aborts release \"release-1\"",
      },
      {
        tool: "harness_execute",
        args: {
          resource_type: "release",
          action: "trigger_subprocess",
          params: { release_id: "release-1", task_id: "task-1" },
          body: {
            subprocessInfo: {
              processIdentifier: "child-process",
              processInputIdentifier: "child-input",
              releaseInput: "global: {}\n",
              output: {},
            },
          },
        },
        expected: "Triggers a subprocess for release \"release-1\" from task \"task-1\"",
      },
      {
        tool: "harness_delete",
        args: { resource_type: "release", params: { release_id: "release-1" } },
        expected: "ADHOC also deletes its stub release group",
      },
    ];

    for (const testCase of cases) {
      const result = await server.call(testCase.tool, testCase.args, false);
      expect(confirmationMessage(result)).toContain(testCase.expected);
      expect(confirmationMessage(result)).toContain("release-1");
    }
    expect(server.request).not.toHaveBeenCalled();
  });

  it("harness_list applies environment compaction and preserves cursor semantics", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValue({
      environments: [{ identifier: "prod", orgIdentifier: "org-1", projectIdentifier: "project-1", extra: "drop" }],
      nextRequest: { cursor: "cursor-2" },
      last: false,
    });
    const result = await server.call("harness_list", {
      resource_type: "release_environment",
      filters: { release_id: "release-1", limit: 1 },
    });
    expect(result.isError).toBeUndefined();
    expect(parseToolResult(result)).toEqual({
      items: [{ identifier: "prod", orgIdentifier: "org-1", projectIdentifier: "project-1" }],
      total: 1,
      total_scope: "current_page",
      _hint: expect.stringContaining("does not return a release-wide total"),
      pagination: { next_cursor: "cursor-2", last: false },
    });
  });

  it("harness_update previews and applies YAML patches with all required PUT fields", async () => {
    const server = makePublicServer();
    server.request.mockImplementation(async (options: { method: string }) => {
      if (options.method === "GET") {
        return {
          releaseInfo: {
            id: "release-1",
            expectedStartTs: 1234,
            processIdentifier: "process-1",
            processInputIdentifier: "input-1",
            processGitBranch: "immutable-branch",
          },
          yaml: "identifier: release-1\ndescription: old\ncadence:\n  duration: 2h\n",
        };
      }
      return { id: "release-1" };
    });
    const patches = [{ op: "set", target: "root", field: "description", value: "new" }];

    const preview = await server.call("harness_update", {
      resource_type: "release",
      resource_id: "release-1",
      dry_run: true,
      patches,
    });
    expect(preview.isError).toBeUndefined();
    expect(parseToolResult(preview).status).toBe("ready");
    expect(server.request).toHaveBeenCalledTimes(1);

    const applied = await server.call("harness_update", {
      resource_type: "release",
      resource_id: "release-1",
      patches,
    });
    expect(applied.isError).toBeUndefined();
    expect(server.request).toHaveBeenCalledTimes(3);
    const put = server.request.mock.calls[2]?.[0];
    expect(put).toEqual(expect.objectContaining({ method: "PUT", path: "/gateway/rmg/api/release/release-1", params: {} }));
    expect(put.body).toEqual({
      yaml: "identifier: release-1\ndescription: new\ncadence:\n  duration: 2h\n",
      startTs: 1234,
      duration: "2h",
      processIdentifier: "process-1",
      processInputIdentifier: "input-1",
    });
    expect(put.body).not.toHaveProperty("processGitBranch");
  });
});

describe("release-management artifact tracker resources", () => {
  const settingsResource = resource("release_artifact_tracker_settings");
  const mappingResource = resource("release_artifact_tracker_service_mapping");
  const changesetResource = resource("release_changeset");
  const artifactResource = resource("release_artifact");
  const scope = { org_id: "org1", project_id: "proj1" };
  const scopeQuery = { orgIdentifier: "org1", projectIdentifier: "proj1" };

  it("registers exactly the packet's four resources and 17 operations with explicit policies", () => {
    expect(Object.keys(settingsResource.operations)).toEqual(["list", "get", "create", "update", "delete"]);
    expect(Object.keys(mappingResource.operations)).toEqual(["list", "get", "create", "update", "delete"]);
    expect(Object.keys(mappingResource.executeActions ?? {})).toEqual(["list_tags"]);
    expect(Object.keys(changesetResource.operations)).toEqual(["list", "update"]);
    expect(Object.keys(changesetResource.executeActions ?? {})).toEqual(["retry", "list_commits"]);
    expect(Object.keys(artifactResource.operations)).toEqual(["list"]);
    expect(Object.keys(artifactResource.executeActions ?? {})).toEqual(["latest_per_service"]);

    for (const definition of [settingsResource, mappingResource, changesetResource, artifactResource]) {
      expect(definition.supportedScopes).toEqual(["account", "org", "project"]);
      expect(definition.scopeOptional).toBe(true);
      expect(definition.headerBasedScoping).toBe(true);
    }
    expect(settingsResource.operations.update?.method).toBe("PUT");
    expect(settingsResource.operations.update?.bodySchema?.description).toContain("Create or replace");
    expect(settingsResource.operations.delete?.operationPolicy).toEqual({ risk: "destructive", retryPolicy: "do_not_retry" });
    expect(mappingResource.operations.delete?.operationPolicy).toEqual({ risk: "destructive", retryPolicy: "do_not_retry" });
    expect(changesetResource.executeActions?.retry.operationPolicy).toEqual({ risk: "high_write", retryPolicy: "do_not_retry" });
    expect(changesetResource.executeActions?.retry.userFixableStatuses).toContain(409);
    expect(changesetResource.operations.list?.queryParams?.sha).toBe("sha");
    expect(artifactResource.operations.list?.queryParams?.commit_sha).toBe("commitSha");
    expect(settingsResource.operations.list?.responseExtractor).toBe(springPageExtract);
    expect(mappingResource.executeActions?.list_tags.responseExtractor).toBe(springPageExtract);
    expect(changesetResource.executeActions?.list_commits.responseExtractor).toBe(springPageExtract);
    expect(artifactResource.executeActions?.latest_per_service.responseExtractor).toBe(releaseArtifactServiceGroupListExtract);
  });

  it("dispatches settings CRUD with exact Git serialization and PUT upsert semantics", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValue({});

    const harnessCodeBody = {
      identifier: "tracker-hc",
      name: "Harness Code tracker",
      defaultGitProviderType: "HARNESS_CODE",
      defaultUseSemanticVersion: false,
      unexpected: "drop",
    };
    expect((await server.call("harness_create", {
      resource_type: "release_artifact_tracker_settings",
      ...scope,
      body: harnessCodeBody,
    })).isError).not.toBe(true);
    expect(server.request.mock.calls[0]?.[0]).toMatchObject({
      method: "POST",
      path: "/gateway/rmg/api/v1/artifact-tracker/settings",
      params: scopeQuery,
      body: {
        identifier: "tracker-hc",
        name: "Harness Code tracker",
        defaultGitProviderType: "HARNESS_CODE",
        defaultUseSemanticVersion: false,
      },
      retryPolicy: "do_not_retry",
      headerBasedScoping: true,
    });
    expect(server.request.mock.calls[0]?.[0].body).not.toHaveProperty("defaultGitConnectorRef");

    const thirdPartyBody = {
      name: "Third-party tracker",
      defaultGitProviderType: "THIRD_PARTY",
      defaultGitConnectorRef: "account.git-connector",
      defaultTicketConnectorRef: "org.tickets",
      defaultTicketRegex: "[A-Z]+-[0-9]+",
      defaultK8sConnectorRef: "project.k8s",
      defaultDockerConnectorRef: "project.docker",
      defaultK8sNamespace: "release-tracking",
      defaultUseSemanticVersion: false,
      identifier: "tracker-third-party",
    };
    expect((await server.call("harness_update", {
      resource_type: "release_artifact_tracker_settings",
      resource_id: "tracker-third-party",
      ...scope,
      body: thirdPartyBody,
    })).isError).not.toBe(true);
    expect(server.request.mock.calls[2]?.[0]).toMatchObject({
      method: "PUT",
      path: "/gateway/rmg/api/v1/artifact-tracker/settings/tracker-third-party",
      params: scopeQuery,
      body: {
        name: "Third-party tracker",
        defaultGitProviderType: "THIRD_PARTY",
        defaultGitConnectorRef: "account.git-connector",
        defaultTicketConnectorRef: "org.tickets",
        defaultTicketRegex: "[A-Z]+-[0-9]+",
        defaultK8sConnectorRef: "project.k8s",
        defaultDockerConnectorRef: "project.docker",
        defaultK8sNamespace: "release-tracking",
        defaultUseSemanticVersion: false,
      },
      retryPolicy: "do_not_retry",
    });

    await server.call("harness_get", {
      resource_type: "release_artifact_tracker_settings",
      resource_id: "tracker/third-party",
      ...scope,
    });
    expect(server.request.mock.calls[3]?.[0]).toMatchObject({
      method: "GET",
      path: "/gateway/rmg/api/v1/artifact-tracker/settings/tracker%2Fthird-party",
      params: scopeQuery,
      retryPolicy: "safe",
    });

    await server.call("harness_list", {
      resource_type: "release_artifact_tracker_settings",
      ...scope,
      filters: { page: 2, size: 25 },
    });
    expect(server.request.mock.calls[4]?.[0]).toMatchObject({
      method: "GET",
      path: "/gateway/rmg/api/v1/artifact-tracker/settings",
      params: { ...scopeQuery, page: 2, size: 25 },
      retryPolicy: "safe",
    });

    await server.call("harness_delete", {
      resource_type: "release_artifact_tracker_settings",
      resource_id: "tracker-third-party",
      ...scope,
    });
    expect(server.request.mock.calls[5]?.[0]).toMatchObject({
      method: "DELETE",
      path: "/gateway/rmg/api/v1/artifact-tracker/settings/tracker-third-party",
      params: scopeQuery,
      retryPolicy: "do_not_retry",
    });
  });

  it("dispatches mapping CRUD with provider overrides and false booleans intact", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValue({});

    await server.call("harness_create", {
      resource_type: "release_artifact_tracker_service_mapping",
      ...scope,
      body: {
        identifier: "payments-mapping",
        artifactPath: "harness/payments",
        serviceRef: "payments",
        serviceOrgIdentifier: "service-org",
        serviceProjectIdentifier: "service-project",
        artifactRegistry: "dockerhub",
        settingsIdentifier: "tracker-third-party",
        gitProviderTypeOverride: "THIRD_PARTY",
        gitConnectorRefOverride: "account.mapping-git",
        ticketConnectorRefOverride: "account.mapping-tickets",
        ticketRegexOverride: "PAY-[0-9]+",
        k8sConnectorRefOverride: "project.mapping-k8s",
        dockerConnectorRefOverride: "project.mapping-docker",
        k8sNamespaceOverride: "payments",
        useSemanticVersionOverride: false,
      },
    });
    expect(server.request.mock.calls[0]?.[0]).toMatchObject({
      method: "POST",
      path: "/gateway/rmg/api/v1/artifact-tracker/service-mappings",
      params: scopeQuery,
      body: {
        identifier: "payments-mapping",
        artifactPath: "harness/payments",
        serviceRef: "payments",
        serviceOrgIdentifier: "service-org",
        serviceProjectIdentifier: "service-project",
        artifactRegistry: "dockerhub",
        settingsIdentifier: "tracker-third-party",
        gitProviderTypeOverride: "THIRD_PARTY",
        gitConnectorRefOverride: "account.mapping-git",
        ticketConnectorRefOverride: "account.mapping-tickets",
        ticketRegexOverride: "PAY-[0-9]+",
        k8sConnectorRefOverride: "project.mapping-k8s",
        dockerConnectorRefOverride: "project.mapping-docker",
        k8sNamespaceOverride: "payments",
        useSemanticVersionOverride: false,
      },
      retryPolicy: "do_not_retry",
    });

    await server.call("harness_update", {
      resource_type: "release_artifact_tracker_service_mapping",
      resource_id: "payments-mapping",
      ...scope,
      body: {
        settingsIdentifier: "tracker-hc",
        gitProviderTypeOverride: "HARNESS_CODE",
        useSemanticVersionOverride: false,
      },
    });
    expect(server.request.mock.calls[2]?.[0]).toMatchObject({
      method: "PUT",
      path: "/gateway/rmg/api/v1/artifact-tracker/service-mappings/payments-mapping",
      params: scopeQuery,
      body: {
        settingsIdentifier: "tracker-hc",
        gitProviderTypeOverride: "HARNESS_CODE",
        useSemanticVersionOverride: false,
      },
      retryPolicy: "do_not_retry",
    });
    expect(server.request.mock.calls[2]?.[0].body).not.toHaveProperty("gitConnectorRefOverride");

    await server.call("harness_get", {
      resource_type: "release_artifact_tracker_service_mapping",
      resource_id: "payments-mapping",
      ...scope,
    });
    expect(server.request.mock.calls[3]?.[0]).toMatchObject({
      method: "GET",
      path: "/gateway/rmg/api/v1/artifact-tracker/service-mappings/payments-mapping",
      params: scopeQuery,
    });

    await server.call("harness_list", {
      resource_type: "release_artifact_tracker_service_mapping",
      ...scope,
      filters: { settings_identifier: "tracker-hc", page: 1, size: 10 },
    });
    expect(server.request.mock.calls[4]?.[0]).toMatchObject({
      method: "GET",
      path: "/gateway/rmg/api/v1/artifact-tracker/service-mappings",
      params: { ...scopeQuery, settingsIdentifier: "tracker-hc", page: 1, size: 10 },
    });

    await server.call("harness_delete", {
      resource_type: "release_artifact_tracker_service_mapping",
      resource_id: "payments-mapping",
      ...scope,
    });
    expect(server.request.mock.calls[5]?.[0]).toMatchObject({
      method: "DELETE",
      path: "/gateway/rmg/api/v1/artifact-tracker/service-mappings/payments-mapping",
      params: scopeQuery,
      retryPolicy: "do_not_retry",
    });
  });

  it("applies writable JSON patches and rejects identifier edits without silently dropping changes", async () => {
    const settingsServer = makePublicServer();
    const currentSettings = {
      identifier: "tracker-hc",
      name: "Before",
      defaultGitProviderType: "HARNESS_CODE",
      defaultUseSemanticVersion: false,
      builtInDefaultDockerConnectorRef: "account.builtin",
      createdAt: 10,
      lastUpdatedAt: 20,
    };
    settingsServer.request
      .mockResolvedValueOnce(currentSettings)
      .mockResolvedValueOnce(currentSettings)
      .mockResolvedValueOnce({ ...currentSettings, name: "After" })
      .mockResolvedValueOnce(currentSettings);

    const applied = await settingsServer.call("harness_update", {
      resource_type: "release_artifact_tracker_settings",
      resource_id: "tracker-hc",
      ...scope,
      patches: [{ op: "set", target: "root", field: "name", value: "After" }],
    });
    expect(applied.isError, resultText(applied)).not.toBe(true);
    expect(resultJson(applied).status).toBe("applied");
    expect(settingsServer.request.mock.calls[0]?.[0]).toMatchObject({
      method: "GET",
      path: "/gateway/rmg/api/v1/artifact-tracker/settings/tracker-hc",
    });
    expect(settingsServer.request.mock.calls[2]?.[0]).toMatchObject({
      method: "PUT",
      path: "/gateway/rmg/api/v1/artifact-tracker/settings/tracker-hc",
      body: {
        name: "After",
        defaultGitProviderType: "HARNESS_CODE",
        defaultUseSemanticVersion: false,
      },
    });
    expect(settingsServer.request.mock.calls[2]?.[0].body).not.toHaveProperty("identifier");
    expect(settingsServer.request.mock.calls[2]?.[0].body).not.toHaveProperty("builtInDefaultDockerConnectorRef");
    expect(settingsServer.request.mock.calls[2]?.[0].body).not.toHaveProperty("createdAt");

    const identifierEdit = await settingsServer.call("harness_update", {
      resource_type: "release_artifact_tracker_settings",
      resource_id: "tracker-hc",
      ...scope,
      patches: [{ op: "set", target: "root", field: "identifier", value: "renamed" }],
    });
    expect(identifierEdit.isError).toBe(true);
    expect(resultText(identifierEdit)).toContain("artifact tracker identifiers cannot be changed");
    expect(settingsServer.request).toHaveBeenCalledTimes(4);
    expect(settingsServer.request.mock.calls[3]?.[0].method).toBe("GET");

    const mappingServer = makePublicServer();
    const currentMapping = {
      identifier: "mapping-1",
      artifactPath: "harness/payments",
      settingsIdentifier: "tracker-hc",
      useSemanticVersionOverride: true,
      createdAt: 10,
      lastUpdatedAt: 20,
    };
    mappingServer.request
      .mockResolvedValueOnce(currentMapping)
      .mockResolvedValueOnce(currentMapping)
      .mockResolvedValueOnce({ ...currentMapping, useSemanticVersionOverride: false })
      .mockResolvedValueOnce(currentMapping);
    const mappingApplied = await mappingServer.call("harness_update", {
      resource_type: "release_artifact_tracker_service_mapping",
      resource_id: "mapping-1",
      ...scope,
      patches: [{ op: "set", target: "root", field: "useSemanticVersionOverride", value: false }],
    });
    expect(mappingApplied.isError, resultText(mappingApplied)).not.toBe(true);
    expect(mappingServer.request.mock.calls[2]?.[0]).toMatchObject({
      method: "PUT",
      path: "/gateway/rmg/api/v1/artifact-tracker/service-mappings/mapping-1",
      body: {
        artifactPath: "harness/payments",
        settingsIdentifier: "tracker-hc",
        useSemanticVersionOverride: false,
      },
    });
    expect(mappingServer.request.mock.calls[2]?.[0].body).not.toHaveProperty("identifier");
    expect(mappingServer.request.mock.calls[2]?.[0].body).not.toHaveProperty("createdAt");

    const mappingIdentifierEdit = await mappingServer.call("harness_update", {
      resource_type: "release_artifact_tracker_service_mapping",
      resource_id: "mapping-1",
      ...scope,
      patches: [{ op: "set", target: "root", field: "identifier", value: "renamed" }],
    });
    expect(mappingIdentifierEdit.isError).toBe(true);
    expect(resultText(mappingIdentifierEdit)).toContain("artifact tracker identifiers cannot be changed");
    expect(mappingServer.request).toHaveBeenCalledTimes(4);
    expect(mappingServer.request.mock.calls[3]?.[0].method).toBe("GET");
  });

  it("previews stored values replaced or cleared by settings and mapping PUTs", async () => {
    const server = makePublicServer();
    server.request
      .mockResolvedValueOnce({
        identifier: "tracker-hc",
        name: "Before",
        defaultGitConnectorRef: "account.git",
        defaultUseSemanticVersion: false,
      })
      .mockResolvedValueOnce({
        identifier: "mapping-1",
        settingsIdentifier: "old-settings",
        gitConnectorRefOverride: "account.old-git",
        useSemanticVersionOverride: false,
      })
      .mockRejectedValueOnce(new HarnessApiError("Not found", 404));

    const settingsPrompt = await server.call("harness_update", {
      resource_type: "release_artifact_tracker_settings",
      resource_id: "tracker-hc",
      ...scope,
      body: { name: "Name only" },
    }, false);
    expect(confirmationMessage(settingsPrompt)).toContain("Create or fully replace settings");
    expect(confirmationMessage(settingsPrompt)).toContain('"name":{"from":"Before","to":"Name only"}');
    expect(confirmationMessage(settingsPrompt)).toContain('"defaultGitConnectorRef":"account.git"');
    expect(confirmationMessage(settingsPrompt)).toContain('"defaultUseSemanticVersion":false');
    expect(confirmationMessage(settingsPrompt)).toContain("are cleared");
    expect(confirmationMessage(settingsPrompt)).toContain("harness_get");

    const mappingPrompt = await server.call("harness_update", {
      resource_type: "release_artifact_tracker_service_mapping",
      resource_id: "mapping-1",
      ...scope,
      body: { settingsIdentifier: "tracker-hc" },
    }, false);
    expect(confirmationMessage(mappingPrompt)).toContain("Fully replace service mapping");
    expect(confirmationMessage(mappingPrompt)).toContain('"settingsIdentifier":{"from":"old-settings","to":"tracker-hc"}');
    expect(confirmationMessage(mappingPrompt)).toContain('"gitConnectorRefOverride":"account.old-git"');
    expect(confirmationMessage(mappingPrompt)).toContain('"useSemanticVersionOverride":false');
    expect(confirmationMessage(mappingPrompt)).toContain("are cleared");

    const createPrompt = await server.call("harness_update", {
      resource_type: "release_artifact_tracker_settings",
      resource_id: "new-settings",
      ...scope,
      params: {
        _artifactTrackerCurrentValue: {
          name: "Spoofed stored name",
          defaultGitConnectorRef: "account.spoofed-git",
        },
      },
      body: { name: "New settings" },
    }, false);
    expect(confirmationMessage(createPrompt)).toContain("Create or fully replace settings");
    expect(confirmationMessage(createPrompt)).toContain("No stored-value diff is available");
    expect(confirmationMessage(createPrompt)).not.toContain("Spoofed stored name");
    expect(confirmationMessage(createPrompt)).not.toContain("account.spoofed-git");
    expect(server.request.mock.calls.map(([request]) => request.method)).toEqual(["GET", "GET", "GET"]);
  });

  it("forwards every changeset and artifact list filter without ambient scope leakage", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValue({ content: [], totalElements: 0 });

    await server.call("harness_list", {
      resource_type: "release_artifact_tracker_settings",
      filters: { page: 0, size: 5 },
    });
    expect(server.request.mock.calls[0]?.[0].params).toEqual({ page: 0, size: 5 });

    await server.call("harness_list", {
      resource_type: "release_changeset",
      ...scope,
      filters: {
        release_id: "release-1",
        artifact_path: "harness/payments",
        artifact_registry: "dockerhub",
        sha: "abc123",
        ticket_key: "PAY-42",
        service: "payments",
        tag: "1.2.3",
        page: 3,
        size: 15,
      },
    });
    expect(server.request.mock.calls[1]?.[0]).toMatchObject({
      method: "GET",
      path: "/gateway/rmg/api/v1/changesets",
      params: {
        ...scopeQuery,
        releaseId: "release-1",
        artifactPath: "harness/payments",
        artifactRegistry: "dockerhub",
        sha: "abc123",
        ticketKey: "PAY-42",
        service: "payments",
        tag: "1.2.3",
        page: 3,
        size: 15,
      },
      retryPolicy: "safe",
    });

    await server.call("harness_list", {
      resource_type: "release_artifact",
      ...scope,
      filters: {
        registry: "dockerhub",
        artifact_path: "harness/payments",
        tag: "1.2.3",
        service: "payments",
        commit_sha: "def456",
        service_mapping_id: "mapping-uuid",
        page: 4,
        size: 30,
      },
    });
    expect(server.request.mock.calls[2]?.[0]).toMatchObject({
      method: "GET",
      path: "/gateway/rmg/api/v1/artifacts",
      params: {
        ...scopeQuery,
        registry: "dockerhub",
        artifactPath: "harness/payments",
        tag: "1.2.3",
        service: "payments",
        commitSha: "def456",
        serviceMappingId: "mapping-uuid",
        page: 4,
        size: 30,
      },
      retryPolicy: "safe",
    });

    await server.call("harness_list", {
      resource_type: "release_artifact_tracker_service_mapping",
      ...scope,
      filters: { settings_identifier: "tracker-hc", page: 0, size: 20 },
    });
    expect(server.request.mock.calls[3]?.[0].params).toEqual({
      ...scopeQuery,
      settingsIdentifier: "tracker-hc",
      page: 0,
      size: 20,
    });
  });

  it("reads tags, parent-scope commits, and latest-per-service including empty latestArtifact", async () => {
    const server = makePublicServer();
    const tag = {
      tag: "1.2.3",
      commitSha: "abc123",
      repoName: "harness/payments",
      branch: "main",
      registry: "dockerhub",
      artifactPath: "harness/payments",
    };
    const commit = {
      id: "commit-1",
      sha: "abc123",
      message: "Fix payments",
      authorName: "Developer",
      authorEmail: "developer@example.com",
      authorDate: 0,
      committerName: "Developer",
      committerEmail: "developer@example.com",
      committerDate: 0,
      url: "https://example.com/commit/abc123",
      repoName: "harness/payments",
      parentShas: ["parent-1", "parent-2"],
      tickets: [{ key: "PAY-42", url: "https://example.com/PAY-42", type: "JIRA", source: "commit" }],
    };
    const latestArtifact = {
      id: "artifact-1",
      registry: "dockerhub",
      artifactPath: "harness/payments",
      tag: "1.2.3",
      buildPipeline: {
        commitSha: "abc123",
        repoName: "harness/payments",
        branch: "main",
        pipelineIdentifier: "build-payments",
        orgId: "org1",
        projectId: "proj1",
        buildPlanExecutionId: "execution-1",
      },
    };
    server.request
      .mockResolvedValueOnce({ content: [tag], totalElements: 1 })
      .mockResolvedValueOnce({ content: [commit], totalElements: 1 })
      .mockResolvedValueOnce({
        content: [
          {
            serviceMappingId: "mapping-1",
            serviceRef: "payments",
            artifactPath: "harness/payments",
            artifactRegistry: "dockerhub",
            latestArtifact: {
              ...latestArtifact,
              releases: [{ id: "release-1", name: "Bulky release relationship" }],
              changesets: [{ id: "changeset-1", fromArtifactTag: "1.2.2", toArtifactTag: "1.2.3" }],
              internalDetail: "drop",
            },
          },
          {
            serviceMappingId: "mapping-2",
            artifactPath: "harness/empty",
            artifactRegistry: "dockerhub",
          },
        ],
        totalElements: 2,
      });

    const tags = resultJson(await server.call("harness_execute", {
      resource_type: "release_artifact_tracker_service_mapping",
      action: "list_tags",
      resource_id: "payments-mapping",
      ...scope,
      params: { page: 0, size: 10 },
    }));
    expect(tags).toEqual({ items: [tag], total: 1 });
    expect(tags.items[0]).toMatchObject({ commitSha: "abc123", repoName: "harness/payments", branch: "main" });
    expect(server.request.mock.calls[0]?.[0]).toMatchObject({
      method: "GET",
      path: "/gateway/rmg/api/v1/artifact-tracker/service-mappings/payments-mapping/tags",
      params: { ...scopeQuery, page: 0, size: 10 },
      retryPolicy: "safe",
    });

    const commits = resultJson(await server.call("harness_execute", {
      resource_type: "release_changeset",
      action: "list_commits",
      resource_id: "changeset-1",
      ...scope,
      params: { release_id: "release-1", page: 1, size: 20 },
    }));
    expect(commits).toEqual({ items: [commit], total: 1 });
    expect(commits.items[0]).toMatchObject({
      sha: "abc123",
      repoName: "harness/payments",
      parentShas: ["parent-1", "parent-2"],
      url: "https://example.com/commit/abc123",
    });
    expect(server.request.mock.calls[1]?.[0]).toMatchObject({
      method: "GET",
      path: "/gateway/rmg/api/v1/changesets/changeset-1/commits",
      params: { ...scopeQuery, releaseId: "release-1", page: 1, size: 20 },
      retryPolicy: "safe",
    });

    const latest = resultJson(await server.call("harness_execute", {
      resource_type: "release_artifact",
      action: "latest_per_service",
      ...scope,
      params: {
        service_ref: "payments",
        artifact_registry: "dockerhub",
        artifact_path: "harness/payments",
        settings_identifier: "tracker-hc",
        page: 0,
        size: 50,
      },
    }));
    expect(latest.items[0].latestArtifact).toEqual(latestArtifact);
    expect(latest.items[1]).toEqual({
      serviceMappingId: "mapping-2",
      artifactPath: "harness/empty",
      artifactRegistry: "dockerhub",
    });
    expect(latest.items[1]).not.toHaveProperty("latestArtifact");
    expect(server.request.mock.calls[2]?.[0]).toMatchObject({
      method: "GET",
      path: "/gateway/rmg/api/v1/artifacts/latest-per-service",
      params: {
        ...scopeQuery,
        serviceRef: "payments",
        artifactRegistry: "dockerhub",
        artifactPath: "harness/payments",
        settingsIdentifier: "tracker-hc",
        page: 0,
        size: 50,
      },
      retryPolicy: "safe",
    });
  });

  it("updates changeset tags and gates the high-side-effect 202 retry with conflict handling", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValue({ id: "changeset-1", status: "PENDING" });
    const retryArgs = {
      resource_type: "release_changeset",
      action: "retry",
      resource_id: "changeset-1",
      ...scope,
      params: { release_id: "release-1" },
    };

    const prompt = await server.call("harness_execute", retryArgs, false);
    expect(confirmationMessage(prompt)).toContain("202");
    expect(confirmationMessage(prompt)).toContain("409");
    expect(server.request).not.toHaveBeenCalled();

    await server.call("harness_update", {
      resource_type: "release_changeset",
      resource_id: "changeset-1",
      ...scope,
      body: { fromArtifactTag: "1.2.2", toArtifactTag: "1.2.3", unexpected: "drop" },
    });
    expect(server.request.mock.calls[0]?.[0]).toMatchObject({
      method: "PATCH",
      path: "/gateway/rmg/api/v1/changesets/changeset-1",
      params: scopeQuery,
      body: { fromArtifactTag: "1.2.2", toArtifactTag: "1.2.3" },
      retryPolicy: "do_not_retry",
    });

    const retry = resultJson(await server.call("harness_execute", retryArgs));
    expect(retry).toMatchObject({ id: "changeset-1", status: "PENDING" });
    expect(server.request.mock.calls[1]?.[0]).toMatchObject({
      method: "POST",
      path: "/gateway/rmg/api/v1/changesets/changeset-1/retry",
      params: { ...scopeQuery, releaseId: "release-1" },
      body: undefined,
      retryPolicy: "do_not_retry",
      headerBasedScoping: true,
    });

    const invalidBody = await server.call("harness_execute", {
      ...retryArgs,
      body: { unexpected: "reject" },
    });
    expect(invalidBody.isError).toBe(true);
    expect(resultText(invalidBody)).toContain("does not accept a request body");
    expect(server.request).toHaveBeenCalledTimes(2);

    server.request.mockRejectedValueOnce(new HarnessApiError("Changeset pipeline is already running", 409));
    const conflict = await server.call("harness_execute", retryArgs);
    expect(conflict.isError).toBe(true);
    expect(resultText(conflict)).toContain("Changeset pipeline is already running");
    expect(server.request).toHaveBeenCalledTimes(3);
  });

  it("compacts bulky artifact relationships while preserving exact Git build provenance", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValue({
      content: [{
        id: "artifact-1",
        registry: "dockerhub",
        artifactPath: "harness/payments",
        tag: "1.2.3",
        serviceRef: "payments",
        serviceMappingId: "mapping-uuid",
        createdAt: 0,
        buildPipeline: {
          commitSha: "abc123",
          repoName: "harness/payments",
          branch: "main",
          pipelineIdentifier: "build-payments",
          orgId: "org1",
          projectId: "proj1",
          buildPlanExecutionId: "execution-1",
          internalDetail: "drop",
        },
        releases: [{ id: "release-1", name: "Large release relationship" }],
        changesets: [{ id: "changeset-1", fromArtifactTag: "1.2.2", toArtifactTag: "1.2.3" }],
        internalDetail: "drop",
      }],
      totalElements: 1,
    });

    const result = parseToolResult(await server.call("harness_list", {
      resource_type: "release_artifact",
      ...scope,
      filters: { page: 0, size: 20 },
    }));
    expect(result.items).toEqual([{
      id: "artifact-1",
      registry: "dockerhub",
      artifactPath: "harness/payments",
      tag: "1.2.3",
      serviceRef: "payments",
      serviceMappingId: "mapping-uuid",
      createdAt: 0,
      buildPipeline: {
        commitSha: "abc123",
        repoName: "harness/payments",
        branch: "main",
        pipelineIdentifier: "build-payments",
        orgId: "org1",
        projectId: "proj1",
        buildPlanExecutionId: "execution-1",
      },
    }]);
  });

  it("preserves a changeset's parent release ID through compaction", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValue({
      content: [{
        id: "changeset-1",
        releaseId: "release-1",
        artifactPath: "harness/payments",
        registry: "dockerhub",
        serviceRef: "payments",
        fromArtifactTag: "1.2.2",
        toArtifactTag: "1.2.3",
        commitCount: 2,
        status: "FAILED",
        pipelineExecutionId: "execution-1",
        createdAt: 0,
        lastUpdatedAt: 0,
        internalDetail: "drop",
      }],
      totalElements: 1,
    });

    const result = parseToolResult(await server.call("harness_list", {
      resource_type: "release_changeset",
      ...scope,
    }));
    expect(result.items[0]).toMatchObject({
      id: "changeset-1",
      releaseId: "release-1",
      pipelineExecutionId: "execution-1",
    });
    expect(result.items[0]).not.toHaveProperty("internalDetail");
  });

  it("retains false configuration values in compacted settings and mapping lists", async () => {
    const server = makePublicServer();
    server.request
      .mockResolvedValueOnce({
        content: [{ identifier: "tracker-hc", name: "Harness Code", defaultUseSemanticVersion: false, internalDetail: "drop" }],
        totalElements: 1,
      })
      .mockResolvedValueOnce({
        content: [{
          identifier: "mapping-1",
          artifactPath: "harness/payments",
          settingsIdentifier: "tracker-hc",
          useSemanticVersionOverride: false,
          internalDetail: "drop",
        }],
        totalElements: 1,
      });

    const settings = parseToolResult(await server.call("harness_list", {
      resource_type: "release_artifact_tracker_settings",
      ...scope,
    }));
    expect(settings.items[0]).toMatchObject({ identifier: "tracker-hc", defaultUseSemanticVersion: false });
    expect(settings.items[0]).not.toHaveProperty("internalDetail");

    const mappings = parseToolResult(await server.call("harness_list", {
      resource_type: "release_artifact_tracker_service_mapping",
      ...scope,
    }));
    expect(mappings.items[0]).toMatchObject({ identifier: "mapping-1", useSemanticVersionOverride: false });
    expect(mappings.items[0]).not.toHaveProperty("internalDetail");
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

  it("advertises each release group status once through harness_describe", async () => {
    const server = makePublicServer();
    const definition = parseToolResult(await server.call("harness_describe", { resource_type: "release_group" }));
    const statuses = definition.listFilterFields.find((field: { name: string }) => field.name === "status").enum;

    expect(statuses).toEqual(["Running", "Success", "Failed", "Scheduled", "Paused", "Aborted", "InputWaiting"]);
    expect(new Set(statuses).size).toBe(statuses.length);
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

describe("release-management pending work queues and report jobs", () => {
  const projectScope = { resource_scope: "project", org_id: "org1", project_id: "proj1" };
  const projectQuery = { orgIdentifier: "org1", projectIdentifier: "proj1" };

  it("registers only the packet endpoints with explicit read/generation policies", () => {
    expect(releaseApprovalResource.operations.list?.path).toBe("/gateway/rmg/api/release/{releaseId}/approvals");
    expect(releaseApprovalResource.operations.list?.responseExtractor).toBe(springPageExtract);
    expect(releaseApprovalResource.executeActions?.pending.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
    expect(releaseTaskResource.executeActions?.pending.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
    expect(releaseReportResource.operations.get?.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
    expect(Object.keys(releaseReportResource.executeActions ?? {})).toEqual([
      "generate_release",
      "generate_release_group",
      "generate_pending_actions",
    ]);
    for (const action of Object.values(releaseReportResource.executeActions ?? {})) {
      expect(action.operationPolicy).toEqual({ risk: "low_write", retryPolicy: "do_not_retry" });
    }
    for (const definition of [releaseApprovalResource, releaseTaskResource, releaseReportResource]) {
      expect(definition.supportedScopes).toEqual(["account", "org", "project"]);
      expect(definition.scopeOptional).toBe(true);
      expect(definition.headerBasedScoping).toBe(true);
      for (const endpoint of [...Object.values(definition.operations), ...Object.values(definition.executeActions ?? {})]) {
        expect(endpoint.path).not.toContain("/download");
      }
    }
  });

  it("dispatches pending approvals through public execute with false filters and both cursor directions", async () => {
    const server = makePublicServer({ HARNESS_READ_ONLY: true });
    server.request
      .mockResolvedValueOnce({
        content: [{
          approvalId: "approval-1",
          type: "HARNESS_APPROVAL",
          status: "WAITING",
          deadline: 0,
          approvalMessage: "",
          planExecutionId: "plan-1",
          executionContext: { releaseId: "release-1", activityExecutionId: "activity-1" },
          bulkyPipelineGraph: { steps: ["drop"] },
        }],
        currentSize: 1,
        nextCursor: "approvals-next",
        prevCursor: "",
        hasMore: true,
      })
      .mockResolvedValueOnce({ content: [], currentSize: 0, prevCursor: "approvals-prev", hasMore: false });

    const forward = await server.call("harness_execute", {
      resource_type: "release_approval",
      action: "pending",
      params: {
        my_approvals: false,
        pending_on_me: false,
        pending_on_others: false,
        requested_by: "requester-1",
        pending_on_user_id: "approver-1",
        next_cursor: "approvals-current",
        size: 1,
      },
    });
    expect(forward.isError, resultText(forward)).not.toBe(true);
    expect(resultJson(forward)).toEqual({
      items: [{
        approvalId: "approval-1",
        type: "HARNESS_APPROVAL",
        status: "WAITING",
        deadline: 0,
        approvalMessage: "",
        planExecutionId: "plan-1",
        executionContext: { releaseId: "release-1", activityExecutionId: "activity-1" },
      }],
      total: 1,
      total_scope: "current_page",
      pagination: {
        cursor: "approvals-current",
        next_cursor: "approvals-next",
        previous_cursor: "",
        has_more: true,
      },
    });
    expect(server.request.mock.calls[0]?.[0]).toMatchObject({
      method: "GET",
      path: "/gateway/rmg/api/approvals/pending",
      params: {
        myApprovals: false,
        pendingOnMe: false,
        pendingOnOthers: false,
        requestedBy: "requester-1",
        pendingOnUserId: "approver-1",
        nextCursor: "approvals-current",
        size: 1,
      },
      body: undefined,
      headerBasedScoping: true,
      retryPolicy: "safe",
    });
    expect(server.request.mock.calls[0]?.[0].params).not.toHaveProperty("orgIdentifier");
    expect(server.request.mock.calls[0]?.[0].params).not.toHaveProperty("projectIdentifier");

    const backward = await server.call("harness_execute", {
      resource_type: "release_approval",
      action: "pending",
      resource_scope: "org",
      org_id: "org1",
      project_id: "must-not-leak",
      params: { next_cursor: "", previous_cursor: "approvals-current", my_approvals: false },
    });
    expect(backward.isError, resultText(backward)).not.toBe(true);
    expect(resultJson(backward)).toEqual({
      items: [],
      total: 0,
      total_scope: "current_page",
      pagination: { cursor: "approvals-current", previous_cursor: "approvals-prev", has_more: false },
    });
    expect(server.request.mock.calls[1]?.[0].params).toEqual({
      orgIdentifier: "org1",
      previousCursor: "approvals-current",
      myApprovals: false,
    });
  });

  it("dispatches pending tasks at exact project scope and compacts without dropping falsy values", async () => {
    const server = makePublicServer({ HARNESS_READ_ONLY: true });
    server.request.mockResolvedValue({
      content: [{
        identifier: "task-1",
        name: "Manual task",
        description: "",
        status: "TODO",
        required: false,
        userGroups: [],
        createdAt: 0,
        taskExecutionId: "task-execution-1",
        userReferenceId: "assignee-1",
        executionContext: { releaseId: "release-1", activityExecutionId: "activity-1" },
        bulkyTaskConfiguration: { script: "drop" },
      }],
      currentSize: 1,
      nextCursor: "tasks-next",
      hasMore: false,
    });

    const result = await server.call("harness_execute", {
      resource_type: "release_execution_task",
      action: "pending",
      ...projectScope,
      params: {
        my_tasks: false,
        pending_on_me: false,
        pending_on_others: false,
        requested_by: "requester-1",
        pending_on_user_id: "assignee-1",
        next_cursor: "tasks-current",
        sort: "CREATED_AT,ASC",
      },
    });
    expect(result.isError, resultText(result)).not.toBe(true);
    expect(resultJson(result)).toEqual({
      items: [{
        identifier: "task-1",
        name: "Manual task",
        description: "",
        status: "TODO",
        required: false,
        userGroups: [],
        createdAt: 0,
        taskExecutionId: "task-execution-1",
        userReferenceId: "assignee-1",
        executionContext: { releaseId: "release-1", activityExecutionId: "activity-1" },
      }],
      total: 1,
      total_scope: "current_page",
      pagination: { cursor: "tasks-current", has_more: false },
    });
    expect(server.request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/tasks/pending",
      params: {
        ...projectQuery,
        myTasks: false,
        pendingOnMe: false,
        pendingOnOthers: false,
        requestedBy: "requester-1",
        pendingOnUserId: "assignee-1",
        nextCursor: "tasks-current",
        sort: "CREATED_AT,ASC",
      },
      retryPolicy: "safe",
    }));
  });

  it("lists compact release approval history through public list with Spring pagination", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValue({
      content: [{
        name: "",
        orgIdentifier: "org1",
        projectIdentifier: "proj1",
        pipelineIdentifier: "pipeline-1",
        planExecutionId: "plan-1",
        runSequenceId: 0,
        status: "WAITING",
        type: "HARNESS_APPROVAL",
        approvalInfo: {},
        bulkyApprovalGraph: { drop: true },
      }],
      totalElements: 4,
    });

    const result = await server.call("harness_list", {
      resource_type: "release_approval",
      ...projectScope,
      filters: { release_id: "release/1", status: ["WAITING"], sort: ["created_at", "desc"] },
      page: 0,
      size: 1,
      search_term: "",
    });
    expect(result.isError, resultText(result)).not.toBe(true);
    expect(resultJson(result)).toEqual({
      items: [{
        name: "",
        orgIdentifier: "org1",
        projectIdentifier: "proj1",
        pipelineIdentifier: "pipeline-1",
        planExecutionId: "plan-1",
        runSequenceId: 0,
        status: "WAITING",
        type: "HARNESS_APPROVAL",
        approvalInfo: {},
      }],
      total: 4,
    });
    expect(server.request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/release/release%2F1/approvals",
      params: {
        ...projectQuery,
        page: 0,
        size: 1,
        status: ["WAITING"],
        sort: ["created_at", "desc"],
      },
      retryPolicy: "safe",
    }));
  });

  it("generates all report variants without retry and passes through completed/failed statuses", async () => {
    const server = makePublicServer();
    server.request
      .mockResolvedValueOnce({ reportId: "report-release", status: "PENDING" })
      .mockResolvedValueOnce({ reportId: "report-group", status: "IN_PROGRESS" })
      .mockResolvedValueOnce({ reportId: "report-actions", status: "PENDING" })
      .mockResolvedValueOnce({ reportId: "report-complete", status: "COMPLETED", createdAt: 0, completedAt: 0, totalReleases: 0 })
      .mockResolvedValueOnce({ reportId: "report-failed", status: "FAILED", errorMessage: "" });

    const release = await server.call("harness_execute", {
      resource_type: "release_report",
      action: "generate_release",
      resource_id: "  release/1  ",
      ...projectScope,
      body: { startTs: 0, endTs: 0 },
    }, false);
    expect(release.isError, resultText(release)).not.toBe(true);
    expect(resultJson(release)).toEqual({ reportId: "report-release", status: "PENDING" });
    expect(server.request.mock.calls[0]?.[0]).toMatchObject({
      method: "POST",
      path: "/gateway/rmg/api/release/release%2F1/report/generate",
      params: projectQuery,
      body: { startTs: 0, endTs: 0 },
      retryPolicy: "do_not_retry",
    });

    const group = await server.call("harness_execute", {
      resource_type: "release_report",
      action: "generate_release_group",
      resource_id: "  group-1  ",
      resource_scope: "org",
      org_id: "org1",
      project_id: "must-not-leak",
      body: { startTs: 0, endTs: 1000 },
    }, false);
    expect(group.isError, resultText(group)).not.toBe(true);
    expect(server.request.mock.calls[1]?.[0]).toMatchObject({
      method: "POST",
      path: "/gateway/rmg/api/releaseGroup/group-1/report/generate",
      params: { orgIdentifier: "org1" },
      body: { startTs: 0, endTs: 1000 },
      retryPolicy: "do_not_retry",
    });

    const actions = await server.call("harness_execute", {
      resource_type: "release_report",
      action: "generate_pending_actions",
      params: {
        my_actions: false,
        pending_on_me: false,
        pending_on_others: false,
        requested_by: "requester-1",
        pending_on_user_id: "assignee-1",
      },
    }, false);
    expect(actions.isError, resultText(actions)).not.toBe(true);
    expect(server.request.mock.calls[2]?.[0]).toMatchObject({
      method: "POST",
      path: "/gateway/rmg/api/report/pending-actions/generate",
      params: {
        myActions: false,
        pendingOnMe: false,
        pendingOnOthers: false,
        requestedBy: "requester-1",
        pendingOnUserId: "assignee-1",
      },
      body: undefined,
      retryPolicy: "do_not_retry",
    });

    for (const [index, reportId, expected] of [
      [3, "report-complete", { reportId: "report-complete", status: "COMPLETED", createdAt: 0, completedAt: 0, totalReleases: 0 }],
      [4, "report-failed", { reportId: "report-failed", status: "FAILED", errorMessage: "" }],
    ] as const) {
      const status = await server.call("harness_get", { resource_type: "release_report", resource_id: reportId });
      expect(status.isError, resultText(status)).not.toBe(true);
      expect(resultJson(status)).toEqual(expected);
      expect(server.request.mock.calls[index]?.[0]).toMatchObject({
        method: "GET",
        path: `/gateway/rmg/api/release/report/${reportId}/status`,
        params: {},
        retryPolicy: "safe",
      });
    }
  });

  it("publishes actionable discovery metadata through harness_describe", async () => {
    const server = makePublicToolServer();
    registerDescribeTool(server, makeRegistry());

    const approval = parseToolResult(await server.call("harness_describe", { resource_type: "release_approval" }));
    const approvalPending = approval.executeActions.find((entry: { action: string }) => entry.action === "pending");
    expect(approvalPending.paramsSchema.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "next_cursor" }),
      expect.objectContaining({ name: "previous_cursor" }),
      expect.objectContaining({ name: "size" }),
    ]));

    const task = parseToolResult(await server.call("harness_describe", { resource_type: "release_execution_task" }));
    expect(task.executeActions.find((entry: { action: string }) => entry.action === "pending").paramsSchema.fields)
      .toEqual(expect.arrayContaining([expect.objectContaining({ name: "my_tasks" })]));

    const report = parseToolResult(await server.call("harness_describe", { resource_type: "release_report" }));
    expect(report.description).toContain("reportId");
    expect(report.executeActions.map((entry: { action: string }) => entry.action)).toEqual([
      "generate_release",
      "generate_release_group",
      "generate_pending_actions",
    ]);
    for (const action of report.executeActions) {
      expect(action.description).toContain("reportId");
    }
    expect(JSON.stringify(report)).not.toContain("/download");
  });

  it("rejects invalid queue filters and report epoch ranges before request I/O", async () => {
    const server = makePublicServer();
    const invalidCalls = [
      {
        resource_type: "release_approval",
        action: "pending",
        params: { my_approvals: "false" },
      },
      {
        resource_type: "release_approval",
        action: "pending",
        params: { size: 0 },
      },
      {
        resource_type: "release_execution_task",
        action: "pending",
        params: { pending_on_me: 0 },
      },
      {
        resource_type: "release_execution_task",
        action: "pending",
        params: { size: 1.5 },
      },
      {
        resource_type: "release_report",
        action: "generate_pending_actions",
        params: { my_actions: true, requested_by: "requester-1" },
      },
      {
        resource_type: "release_report",
        action: "generate_pending_actions",
        params: { pending_on_user_id: "" },
      },
      {
        resource_type: "release_report",
        action: "generate_release",
        resource_id: "release-1",
        body: { startTs: 0 },
      },
      {
        resource_type: "release_report",
        action: "generate_release",
        resource_id: "release-1",
        body: { startTs: 1.5, endTs: 2 },
      },
      {
        resource_type: "release_report",
        action: "generate_release_group",
        resource_id: "group-1",
        body: { startTs: 2, endTs: 1 },
      },
      {
        resource_type: "release_report",
        action: "generate_release",
        body: { startTs: 0, endTs: 1 },
      },
      {
        resource_type: "release_report",
        action: "generate_release_group",
        body: { startTs: 0, endTs: 1 },
      },
    ];
    for (const args of invalidCalls) {
      const result = await server.call("harness_execute", args);
      expect(result.isError, resultText(result)).toBe(true);
    }
    expect(server.request).not.toHaveBeenCalled();
  });
});

describe("release-management task collaboration public tools", () => {
  const scope = { org_id: "org1", project_id: "proj1" };
  const scopeQuery = { orgIdentifier: "org1", projectIdentifier: "proj1" };

  it("declares explicit risk and retry policies for task collaboration and audit reads", () => {
    expect(releaseTaskResource.operations.list?.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
    expect(releaseTaskResource.executeActions?.list_for_activity.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
    expect(releaseTaskResource.executeActions?.update_status.operationPolicy).toEqual({
      risk: "high_write",
      retryPolicy: "do_not_retry",
    });
    expect(releaseTaskResource.executeActions?.update_metadata.operationPolicy).toEqual({
      risk: "medium_write",
      retryPolicy: "do_not_retry",
    });
    expect(releaseTaskCommentResource.operations.list?.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
    for (const operation of ["create", "update"] as const) {
      expect(releaseTaskCommentResource.operations[operation]?.operationPolicy).toEqual({
        risk: "low_write",
        retryPolicy: "do_not_retry",
      });
    }
    expect(releaseTaskCommentResource.operations.delete?.operationPolicy).toEqual({
      risk: "destructive",
      retryPolicy: "do_not_retry",
    });
    expect(releaseExecutionEventResource.operations.list?.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
  });

  it("dispatches activity task reads and every supported status transition through harness_execute", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValueOnce({
      tasks: [{
        identifier: "activity-task",
        taskExecutionId: "task-execution-1",
        required: false,
        userGroups: [],
        execute: { script: "bulky-task-configuration" },
        internalDetail: "drop",
      }],
    });
    const activityResult = await server.call("harness_execute", {
      resource_type: "release_execution_task",
      action: "list_for_activity",
      ...scope,
      params: {
        release_id: "release-1",
        phase_identifier: "phase-1",
        activity_identifier: "activity-1",
        activity_execution_id: "activity-execution-1",
      },
    });
    expect(activityResult.isError, resultText(activityResult)).not.toBe(true);
    expect(parseToolResult(activityResult)).toEqual({
      items: [{ identifier: "activity-task", taskExecutionId: "task-execution-1", required: false, userGroups: [] }],
      total: 1,
    });
    expect(server.request.mock.calls[0]?.[0]).toMatchObject({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/execution/release-1/phase/phase-1/activity/activity-1/tasks",
      params: { ...scopeQuery, activityExecutionId: "activity-execution-1" },
      body: undefined,
      headerBasedScoping: true,
      retryPolicy: "safe",
    });

    for (const [index, status] of TASK_STATUSES_FOR_TEST.entries()) {
      const result = await server.call("harness_execute", {
        resource_type: "release_execution_task",
        action: "update_status",
        resource_id: "task-execution-1",
        ...scope,
        body: { status },
      });
      expect(result.isError, resultText(result)).not.toBe(true);
      expect(server.request.mock.calls[index + 1]?.[0]).toMatchObject({
        method: "PUT",
        path: "/gateway/rmg/api/orchestration/execution/task/task-execution-1/status",
        params: scopeQuery,
        body: { status },
        headerBasedScoping: true,
        retryPolicy: "do_not_retry",
      });
    }

    const invalid = await server.call("harness_execute", {
      resource_type: "release_execution_task",
      action: "update_status",
      resource_id: "task-execution-1",
      body: { status: "RUNNING" },
    });
    expect(invalid.isError).toBe(true);
    expect(resultText(invalid)).toContain("body.status must be one of");
    expect(server.request).toHaveBeenCalledTimes(1 + TASK_STATUSES_FOR_TEST.length);
  });

  it("requires a non-empty metadata field and preserves an empty description alongside a name", async () => {
    const server = makePublicServer();
    for (const body of [{ description: "Updated description" }, { name: "Renamed task", description: "" }]) {
      const result = await server.call("harness_execute", {
        resource_type: "release_execution_task",
        action: "update_metadata",
        resource_id: "task-execution-1",
        ...scope,
        body,
      });
      expect(result.isError, resultText(result)).not.toBe(true);
    }
    expect(server.request.mock.calls[0]?.[0]).toMatchObject({
      method: "PUT",
      path: "/gateway/rmg/api/orchestration/execution/task/task-execution-1/metadata",
      params: scopeQuery,
      body: { description: "Updated description" },
      retryPolicy: "do_not_retry",
    });
    expect(server.request.mock.calls[1]?.[0].body).toEqual({ name: "Renamed task", description: "" });

    for (const body of [{}, { description: "" }, { name: "" }, { name: 0 }]) {
      const invalid = await server.call("harness_execute", {
        resource_type: "release_execution_task",
        action: "update_metadata",
        resource_id: "task-execution-1",
        body,
      });
      expect(invalid.isError).toBe(true);
    }
    expect(server.request).toHaveBeenCalledTimes(2);
  });

  it("enforces the 1024-character comment boundary and rejects empty create/update text", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValue({ commentId: "comment-1" });
    const comment = "x".repeat(1024);
    const validCalls = [
      {
        tool: "harness_create",
        args: {
          resource_type: "release_execution_task_comment",
          ...scope,
          params: { task_execution_id: "task-execution-1" },
          body: { comment },
        },
        path: "/gateway/rmg/api/orchestration/execution/task/task-execution-1/comment",
        method: "POST",
      },
      {
        tool: "harness_update",
        args: {
          resource_type: "release_execution_task_comment",
          resource_id: "comment-1",
          ...scope,
          body: { comment },
        },
        path: "/gateway/rmg/api/orchestration/execution/task/comment/comment-1",
        method: "PUT",
      },
    ];
    for (const [index, testCase] of validCalls.entries()) {
      const result = await server.call(testCase.tool, testCase.args);
      expect(result.isError, resultText(result)).not.toBe(true);
      expect(server.request.mock.calls[index]?.[0]).toMatchObject({
        method: testCase.method,
        path: testCase.path,
        params: scopeQuery,
        body: { comment },
        retryPolicy: "do_not_retry",
      });
    }

    const invalidCalls = [
      { ...validCalls[0]!, args: { ...validCalls[0]!.args, body: { comment: "x".repeat(1025) } } },
      { ...validCalls[1]!, args: { ...validCalls[1]!.args, body: { comment: "x".repeat(1025) } } },
      { ...validCalls[0]!, args: { ...validCalls[0]!.args, body: { comment: "" } } },
      { ...validCalls[1]!, args: { ...validCalls[1]!.args, body: { comment: "   " } } },
    ];
    for (const testCase of invalidCalls) {
      const result = await server.call(testCase.tool, testCase.args);
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("body.comment");
    }
    expect(server.request).toHaveBeenCalledTimes(2);
  });

  it("forwards comment/event cursors and filters, handles falsy and empty pages, and compacts items", async () => {
    const server = makePublicServer();
    server.request
      .mockResolvedValueOnce({
        comments: [{
          commentId: "comment-1",
          comment: "Needs review",
          commentedBy: { name: "Reviewer", email: "reviewer@example.com" },
          createdAt: 0,
          lastUpdatedAt: 0,
          isEdited: false,
          internalDetail: "drop",
        }],
        nextRequest: { cursor: "comments-next" },
        last: false,
      })
      .mockResolvedValueOnce({ comments: [], nextRequest: { cursor: "ignored-on-last-page" }, last: true })
      .mockResolvedValueOnce({
        events: [{
          entityId: "task-execution-1",
          entityType: "Task",
          type: "Status",
          eventMetadata: { from: "", to: "IN_PROGRESS" },
          createdBy: { name: "Actor", email: "actor@example.com" },
          createdAt: 0,
          internalDetail: "drop",
        }],
        nextRequest: { cursor: "events-next" },
        last: false,
      });

    const invalidLimit = await server.call("harness_list", {
      resource_type: "release_execution_task_comment",
      filters: { task_execution_id: "task-execution-1", limit: 0 },
    });
    expect(invalidLimit.isError).toBe(true);
    expect(resultText(invalidLimit)).toContain("limit must be an integer between 1 and 500");
    expect(server.request).not.toHaveBeenCalled();

    const comments = parseToolResult(await server.call("harness_list", {
      resource_type: "release_execution_task_comment",
      ...scope,
      filters: { task_execution_id: "task-execution-1", cursor: "comments-current", limit: 1 },
    }));
    expect(comments).toEqual({
      items: [{
        commentId: "comment-1",
        comment: "Needs review",
        commentedBy: { name: "Reviewer", email: "reviewer@example.com" },
        createdAt: 0,
        lastUpdatedAt: 0,
        isEdited: false,
      }],
      pagination: { cursor: "comments-current", next_cursor: "comments-next", last: false },
    });
    expect(server.request.mock.calls[0]?.[0]).toMatchObject({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/execution/task/task-execution-1/comment/summary",
      params: { ...scopeQuery, cursor: "comments-current", limit: 1 },
      retryPolicy: "safe",
    });

    const emptyComments = parseToolResult(await server.call("harness_list", {
      resource_type: "release_execution_task_comment",
      filters: { task_execution_id: "task-execution-1" },
    }));
    expect(emptyComments).toEqual({ items: [], total: 0, pagination: { last: true } });
    expect(server.request.mock.calls[1]?.[0].params).toMatchObject({ limit: 20 });

    const events = parseToolResult(await server.call("harness_list", {
      resource_type: "release_execution_event",
      ...scope,
      filters: {
        entity_type: "Task",
        entity_id: "task-execution-1",
        event_type: "Status",
        cursor: "events-current",
        limit: 2,
      },
    }));
    expect(events).toEqual({
      items: [{
        entityId: "task-execution-1",
        entityType: "Task",
        type: "Status",
        eventMetadata: { from: "", to: "IN_PROGRESS" },
        createdBy: { name: "Actor", email: "actor@example.com" },
        createdAt: 0,
      }],
      pagination: { cursor: "events-current", next_cursor: "events-next", last: false },
    });
    expect(server.request.mock.calls[2]?.[0]).toMatchObject({
      method: "GET",
      path: "/gateway/rmg/api/orchestration/Task/events/task-execution-1",
      params: { ...scopeQuery, eventType: "Status", cursor: "events-current", limit: 2 },
      retryPolicy: "safe",
    });
  });

  it("compacts release tasks without dropping action IDs or false values", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValue({
      tasks: [{
        identifier: "task-1",
        name: "Manual approval",
        status: "TODO",
        required: false,
        userGroups: [],
        expectedDuration: "1h",
        taskExecutionId: "task-execution-1",
        execute: { large: "configuration" },
        internalDetail: "drop",
      }],
      last: true,
    });
    const result = parseToolResult(await server.call("harness_list", {
      resource_type: "release_execution_task",
      filters: { release_id: "release-1" },
    }));
    expect(result.items[0]).toMatchObject({
      identifier: "task-1",
      required: false,
      userGroups: [],
      taskExecutionId: "task-execution-1",
    });
    expect(result.items[0]).not.toHaveProperty("execute");
    expect(result.items[0]).not.toHaveProperty("internalDetail");
  });

  it("requires destructive confirmation and deletes the selected comment", async () => {
    const server = makePublicServer();
    const args = {
      resource_type: "release_execution_task_comment",
      resource_id: "comment-1",
      ...scope,
    };
    const prompt = await server.call("harness_delete", args, false);
    expect(confirmationMessage(prompt)).toContain("This is destructive and cannot be undone");
    expect(server.request).not.toHaveBeenCalled();

    const result = await server.call("harness_delete", args);
    expect(result.isError, resultText(result)).not.toBe(true);
    expect(parseToolResult(result)).toMatchObject({ deleted: true, resource_id: "comment-1" });
    expect(server.request).toHaveBeenCalledWith(expect.objectContaining({
      method: "DELETE",
      path: "/gateway/rmg/api/orchestration/execution/task/comment/comment-1",
      params: scopeQuery,
      body: undefined,
      retryPolicy: "do_not_retry",
    }));
  });
});

describe("release-management promotion execution and history", () => {
  const scope = { resource_scope: "project", org_id: "org1", project_id: "proj1" };
  const scopeQuery = { orgIdentifier: "org1", projectIdentifier: "proj1" };
  const target = { process_execution_id: "exec/1", phase_identifier: "phase/1" };

  it("registers cohesive resources with exact operation risk and retry policies", () => {
    expect(Object.keys(releasePromotionResource.operations)).toEqual(["list", "get", "create"]);
    expect(Object.keys(releasePromotionResource.executeActions ?? {})).toEqual([
      "preview", "process_candidates", "phase_candidates",
    ]);
    expect(Object.keys(releasePromotionEnvironmentResource.operations)).toEqual(["get"]);
    expect(releasePromotionResource.operations.list?.responseExtractor).toBe(springPageExtract);
    for (const definition of [releasePromotionResource, releasePromotionEnvironmentResource]) {
      expect(definition.supportedScopes).toEqual(["account", "org", "project"]);
      expect(definition.scopeOptional).toBe(true);
      expect(definition.headerBasedScoping).toBe(true);
    }
    for (const operation of ["list", "get"] as const) {
      expect(releasePromotionResource.operations[operation]?.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
    }
    expect(releasePromotionEnvironmentResource.operations.get?.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
    expect(releasePromotionResource.operations.create?.operationPolicy).toEqual({
      risk: "high_write",
      retryPolicy: "do_not_retry",
    });
    for (const action of Object.values(releasePromotionResource.executeActions ?? {})) {
      expect(action.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
      expect(action.responseExtractor).toBe(passthrough);
    }
    expect(releasePromotionResource.operations.create?.bodySchema?.fields.map((field) => field.name)).toEqual([
      "catalogIdentifier", "bundleNumber",
    ]);
    expect(JSON.stringify(releasePromotionResource.operations.create?.bodySchema)).not.toContain("git");
  });

  it("dispatches every list filter and compacts history rows without dropping falsy values", async () => {
    const server = makePublicServer();
    const item = {
      id: "promotion/1",
      catalog: "catalog1",
      bundle: 2,
      environment: { id: "env1", type: "HarnessEnvironment", ref: "staging", name: "" },
      processExecutionId: "exec1",
      phaseIdentifier: "phase1",
      phaseExecutionId: "phase-exec1",
      releaseId: "",
      status: "RUNNING",
      deploymentStatus: "",
      createdBy: { name: "", email: "<REDACTED_EMAIL>", identifier: "" },
      createdAt: 0,
      finishedAt: 0,
      components: [{ identifier: "bulky-detail", snapshot: "x".repeat(2_000) }],
      internalDetail: "drop",
    };
    server.request.mockResolvedValueOnce({ content: [item], totalElements: 1 }).mockResolvedValueOnce({
      content: [],
      totalElements: 0,
    });

    const result = await server.call("harness_list", {
      resource_type: "release_promotion",
      ...scope,
      filters: {
        process_execution_id: "exec1",
        release_id: "release1",
        phase_identifier: "phase1",
        catalog_identifier: "catalog1",
        bundle_number: 2,
        environment_id: "env1",
        status: "RUNNING",
      },
      page: 0,
      size: 1,
      compact: true,
    });

    expect(result.isError, resultText(result)).not.toBe(true);
    expect(server.request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/v1/promotions",
      params: {
        ...scopeQuery,
        processExecutionId: "exec1",
        releaseId: "release1",
        phaseIdentifier: "phase1",
        catalogIdentifier: "catalog1",
        bundleNumber: 2,
        environmentId: "env1",
        status: "RUNNING",
        page: 0,
        size: 1,
      },
      body: undefined,
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
    const payload = resultJson(result);
    expect(payload).toEqual({
      items: [{
        id: "promotion/1",
        catalog: "catalog1",
        bundle: 2,
        environment: { id: "env1", type: "HarnessEnvironment", ref: "staging", name: "" },
        processExecutionId: "exec1",
        phaseIdentifier: "phase1",
        phaseExecutionId: "phase-exec1",
        releaseId: "",
        status: "RUNNING",
        deploymentStatus: "",
        createdBy: { name: "", email: "<REDACTED_EMAIL>", identifier: "" },
        createdAt: 0,
        finishedAt: 0,
      }],
      total: 1,
    });
    expect(JSON.stringify(payload.items[0]).length).toBeLessThan(JSON.stringify(item).length / 2);

    const empty = await server.call("harness_list", { resource_type: "release_promotion", page: 0, size: 20 });
    expect(resultJson(empty)).toEqual({ items: [], total: 0 });
    expect(server.request.mock.calls[1]?.[0].params).toEqual({ page: 0, size: 20 });
  });

  it("rejects bundle_number zero, invalid numbers, and a missing catalog before list I/O", async () => {
    const server = makePublicServer();
    const invalidFilters = [
      { catalog_identifier: "catalog1", bundle_number: 0 },
      { catalog_identifier: "catalog1", bundle_number: -1 },
      { catalog_identifier: "catalog1", bundle_number: 1.5 },
      { bundle_number: 1 },
      { catalog_identifier: "", bundle_number: 1 },
    ];

    for (const filters of invalidFilters) {
      const result = await server.call("harness_list", { resource_type: "release_promotion", filters });
      expect(result.isError).toBe(true);
      expect(resultText(result)).toMatch(/bundle_number|catalog_identifier/);
    }
    expect(server.request).not.toHaveBeenCalled();
  });

  it("gets promotion and environment snapshots through public IDs with exact passthrough shapes", async () => {
    const server = makePublicServer();
    const promotion = {
      id: "promotion/1",
      catalog: "catalog1",
      bundle: 2,
      processExecutionId: "exec1",
      phaseIdentifier: "phase1",
      status: "SUCCEEDED",
      createdAt: 0,
      bundleDetail: { createdAt: 0, automatic: false },
      componentsChanged: 0,
      components: [{ identifier: "component1", version: "", previousVersion: "", change: "UNCHANGED" }],
      infrastructures: [],
    };
    const environment = {
      id: "environment/1",
      type: "HarnessEnvironment",
      identifier: "staging",
      orgIdentifier: "",
      projectIdentifier: "",
      name: "",
      catalogs: [{ catalog: "catalog1", bundle: 0, promotionId: "", promotedAt: 0 }],
      components: [{ catalog: "catalog1", component: "component1", version: "", promotionId: "", promotedAt: 0 }],
    };
    server.request.mockResolvedValueOnce(promotion).mockResolvedValueOnce(environment);

    const gotPromotion = await server.call("harness_get", {
      resource_type: "release_promotion",
      resource_id: "promotion/1",
      ...scope,
      params: { process_execution_id: "exec-context-is-not-the-promotion-id" },
    });
    expect(gotPromotion.isError, resultText(gotPromotion)).not.toBe(true);
    expect(resultJson(gotPromotion)).toEqual(promotion);
    expect(server.request).toHaveBeenNthCalledWith(1, expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/v1/promotions/promotion%2F1",
      params: scopeQuery,
      retryPolicy: "safe",
    }));

    const gotEnvironment = await server.call("harness_get", {
      resource_type: "release_promotion_environment",
      resource_id: "environment/1",
    });
    expect(gotEnvironment.isError, resultText(gotEnvironment)).not.toBe(true);
    expect(resultJson(gotEnvironment)).toEqual(environment);
    expect(server.request).toHaveBeenNthCalledWith(2, expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/v1/promotion-environments/environment%2F1",
      params: {},
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
  });

  it("disambiguates process and phase candidate paths and preserves complete component versions", async () => {
    const server = makePublicServer({ HARNESS_READ_ONLY: true });
    const version = {
      id: "version/1",
      kind: "GIT",
      location: "https://example.com/repository",
      name: "",
      key: "commit-key",
      repoRef: "account.repository",
      commitSha: "abc123",
      metadata: { enabled: false, retries: 0, empty: "" },
      discoveredAt: 0,
    };
    const processCandidates = {
      catalogs: [{
        catalogIdentifier: "catalog1",
        name: "Catalog",
        phases: ["phase1"],
        bundles: [{
          bundleNumber: 0,
          createdAt: 0,
          createdBy: { name: "", email: "" },
          promotedTo: [],
          items: [{ componentIdentifier: "component1", version }],
        }],
        totalBundles: 0,
      }],
    };
    const phaseCandidates = {
      phaseIdentifier: "phase1",
      environment: { type: "HarnessEnvironment", ref: "staging", name: "" },
      catalogs: [{ catalogIdentifier: "catalog1", name: "", runningBundleNumber: 0, bundles: [], totalBundles: 0 }],
      allowed: false,
      problems: ["Another promotion is running"],
    };
    server.request.mockResolvedValueOnce(processCandidates).mockResolvedValueOnce(phaseCandidates);

    const processResult = await server.call("harness_execute", {
      resource_type: "release_promotion",
      action: "process_candidates",
      resource_id: "exec/1",
      ...scope,
    });
    expect(processResult.isError, resultText(processResult)).not.toBe(true);
    expect(resultJson(processResult)).toEqual(processCandidates);
    expect(resultJson(processResult).catalogs[0].bundles[0].items[0].version).toMatchObject({
      kind: "GIT",
      location: "https://example.com/repository",
      key: "commit-key",
      repoRef: "account.repository",
      commitSha: "abc123",
    });
    expect(server.request).toHaveBeenNthCalledWith(1, expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/v1/process-executions/exec%2F1/promotion-candidates",
      params: scopeQuery,
      retryPolicy: "safe",
    }));

    const phaseResult = await server.call("harness_execute", {
      resource_type: "release_promotion",
      action: "phase_candidates",
      resource_id: "exec/1",
      ...scope,
      params: { phase_identifier: "phase/1" },
    });
    expect(phaseResult.isError, resultText(phaseResult)).not.toBe(true);
    expect(resultJson(phaseResult)).toEqual(phaseCandidates);
    expect(server.request).toHaveBeenNthCalledWith(2, expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/v1/process-executions/exec%2F1/phases/phase%2F1/promotion-candidates",
      params: scopeQuery,
      retryPolicy: "safe",
    }));

    const missingPhase = await server.call("harness_execute", {
      resource_type: "release_promotion",
      action: "phase_candidates",
      resource_id: "exec1",
    });
    expect(missingPhase.isError).toBe(true);
    expect(resultText(missingPhase)).toContain("phase_identifier");
    expect(server.request).toHaveBeenCalledTimes(2);
  });

  it("returns allowed=false with problems as a successful read-only preview", async () => {
    const server = makePublicServer({ HARNESS_READ_ONLY: true });
    const preview = {
      allowed: false,
      problems: ["The phase is not paused"],
      environment: { type: "HarnessEnvironment", ref: "staging", name: "" },
      components: [{ component: "component1", type: "HarnessCDService", kind: "ARTIFACT", current: "", promoting: "", state: "UNCHANGED" }],
      componentsChanged: 0,
    };
    server.request.mockResolvedValue(preview);

    const result = await server.call("harness_execute", {
      resource_type: "release_promotion",
      action: "preview",
      resource_id: "exec/1",
      ...scope,
      params: { phase_identifier: "phase/1" },
      body: { catalogIdentifier: "catalog1", bundleNumber: 2, ignored: true },
    });

    expect(result.isError, resultText(result)).not.toBe(true);
    expect(resultJson(result)).toEqual(preview);
    expect(server.request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/v1/process-executions/exec%2F1/phases/phase%2F1/promotions/preview",
      params: scopeQuery,
      body: { catalogIdentifier: "catalog1", bundleNumber: 2 },
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));
    expect(server.request.mock.calls[0]?.[0].path).not.toMatch(/promotions$/);

    for (const body of [{ catalogIdentifier: "catalog1" }, { catalogIdentifier: "catalog1", bundleNumber: 0 }]) {
      const invalid = await server.call("harness_execute", {
        resource_type: "release_promotion",
        action: "preview",
        params: target,
        body,
      });
      expect(invalid.isError).toBe(true);
      expect(resultText(invalid)).toContain("body.");
    }
    expect(server.request).toHaveBeenCalledTimes(1);
  });

  it("requires both body fields and high-write confirmation for creation without retry", async () => {
    const server = makePublicServer();
    const invalidBodies = [
      {},
      { catalogIdentifier: "catalog1" },
      { bundleNumber: 1 },
      { catalogIdentifier: "", bundleNumber: 1 },
      { catalogIdentifier: "catalog1", bundleNumber: 0 },
      { catalogIdentifier: "catalog1", bundleNumber: -1 },
      { catalogIdentifier: "catalog1", bundleNumber: 1.5 },
    ];
    for (const body of invalidBodies) {
      const invalid = await server.call("harness_create", {
        resource_type: "release_promotion",
        params: target,
        body,
      });
      expect(invalid.isError).toBe(true);
      expect(resultText(invalid)).toContain("body.");
    }
    expect(server.request).not.toHaveBeenCalled();

    for (const params of [{ process_execution_id: "exec1" }, { phase_identifier: "phase1" }]) {
      const missingTarget = await server.call("harness_create", {
        resource_type: "release_promotion",
        params,
        body: { catalogIdentifier: "catalog1", bundleNumber: 2 },
      }, false);
      expect(missingTarget.isError).toBe(true);
      expect(resultText(missingTarget)).toMatch(/process_execution_id|phase_identifier/);
      expect(confirmationMessage(missingTarget)).toBe("");
    }
    expect(server.request).not.toHaveBeenCalled();

    const args = {
      resource_type: "release_promotion",
      ...scope,
      params: target,
      body: { catalogIdentifier: "catalog1", bundleNumber: 2, git_details: { repo: "not-supported" } },
    };
    const prompt = await server.call("harness_create", args, false);
    expect(confirmationMessage(prompt)).toContain("bundle 2");
    expect(confirmationMessage(prompt)).toContain("paused in a running execution");
    expect(confirmationMessage(prompt)).toContain('org "org1", project "proj1"');
    expect(confirmationMessage(prompt)).not.toContain("undefined");

    const configuredScopePrompt = await server.call("harness_create", {
      ...args,
      org_id: undefined,
      project_id: undefined,
    }, false);
    expect(confirmationMessage(configuredScopePrompt)).toContain('org "default", project "test-project"');
    expect(server.request).not.toHaveBeenCalled();

    const response = { id: "promotion1", catalog: "catalog1", bundle: 2, status: "RUNNING", createdAt: 0 };
    server.request.mockResolvedValue(response);
    const created = await server.call("harness_create", args);
    expect(created.isError, resultText(created)).not.toBe(true);
    expect(resultJson(created)).toEqual(response);
    expect(server.request).toHaveBeenCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/v1/process-executions/exec%2F1/phases/phase%2F1/promotions",
      params: scopeQuery,
      body: { catalogIdentifier: "catalog1", bundleNumber: 2 },
      headerBasedScoping: true,
      retryPolicy: "do_not_retry",
    }));
    expect(server.request.mock.calls[0]?.[0].path).not.toContain("preview");

    const readOnly = makePublicServer({ HARNESS_READ_ONLY: true });
    const blocked = await readOnly.call("harness_create", args);
    expect(blocked.isError).toBe(true);
    expect(resultText(blocked)).toContain("Read-only mode");
    expect(readOnly.request).not.toHaveBeenCalled();
  });

  it("documents required target/body fields and the paused running-phase prerequisite", async () => {
    const server = makePublicToolServer();
    registerDescribeTool(server, makeRegistry());
    const described = parseToolResult(await server.call("harness_describe", { resource_type: "release_promotion" }));
    const create = described.operations.find((entry: any) => entry.operation === "create");
    const preview = described.executeActions.find((entry: any) => entry.action === "preview");

    for (const operation of [create, preview]) {
      expect(operation.paramsSchema.fields).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "process_execution_id", required: true }),
        expect.objectContaining({ name: "phase_identifier", required: true }),
      ]));
      expect(operation.bodySchema.fields).toEqual([
        expect.objectContaining({ name: "catalogIdentifier", required: true }),
        expect.objectContaining({ name: "bundleNumber", required: true }),
      ]);
    }
    expect(create.description).toContain("paused Promote phase");
    expect(preview.description).toContain("paused in a running execution");
    expect(preview.description).toContain("allowed=false and problems are a successful preview result");
  });
});

const TASK_STATUSES_FOR_TEST = ["TODO", "IN_PROGRESS", "SUCCEEDED", "FAILED", "BLOCKED"] as const;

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

  it("releaseGetExtract retains YAML and derives full-update metadata", () => {
    expect(releaseGetExtract({
      releaseInfo: {
        id: "rel-1",
        expectedStartTs: 1234,
        processIdentifier: "process-1",
        processInputIdentifier: "input-1",
        processGitBranch: "must-not-be-carried",
      },
      yaml: "identifier: rel-1\ncadence:\n  duration: 2h\n",
      parentReleases: [{ id: "parent-not-needed-for-update" }],
    })).toEqual({
      release: {
        id: "rel-1",
        expectedStartTs: 1234,
        processIdentifier: "process-1",
        processInputIdentifier: "input-1",
        processGitBranch: "must-not-be-carried",
      },
      yaml: "identifier: rel-1\ncadence:\n  duration: 2h\n",
      startTs: 1234,
      duration: "2h",
      processIdentifier: "process-1",
      processInputIdentifier: "input-1",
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

describe("release-management promotion catalogs and bundles", () => {
  const catalog = resource("release_catalog");
  const bundle = resource("release_catalog_bundle");
  const projectScope = { resource_scope: "project", org_id: "org1", project_id: "proj1" };
  const scopeQuery = { orgIdentifier: "org1", projectIdentifier: "proj1" };
  const catalogYaml = (id: string, componentId = "app") => [
    "catalog:",
    `  id: ${id}`,
    "  name: Promotion catalog",
    "  description: \"\"",
    "  tags:",
    "    zero: \"0\"",
    "    false: \"false\"",
    "  components:",
    `    - id: ${componentId}`,
    "      type: HarnessCDService",
    "      service:",
    "        identifier: payments",
    "        orgIdentifier: org1",
    "        projectIdentifier: proj1",
    "      artifact:",
    "        source: primary",
    "        selection:",
    "          strategy: semver",
    "          constraint: \"\"",
    "",
  ].join("\n");
  const promotionVersion = {
    id: "version-id",
    kind: "ARTIFACT",
    location: "docker.io",
    name: "payments",
    key: "1.4.0",
    repoRef: "",
    commitSha: "",
    discoveredAt: 0,
    metadata: { bulky: "not compacted" },
  };
  const bundleRow = {
    id: "bundle-id",
    version: 3,
    fingerprint: "",
    automatic: false,
    createdByUserName: "Creator",
    createdByEmail: "creator@example.com",
    items: [{ componentIdentifier: "app", version: promotionVersion }],
    createdAt: 0,
    catalog: { identifier: "cat1", name: "Catalog 1", internal: "drop me" },
    internal: "drop me",
  };

  it("registers exactly the thirteen OpenAPI operations on two cohesive resources", () => {
    expect(Object.keys(catalog.operations)).toEqual(["list", "get", "create", "update", "delete"]);
    expect(Object.keys(catalog.executeActions ?? {})).toEqual([
      "list_components", "list_component_versions", "list_service_artifact_sources",
    ]);
    expect(Object.keys(bundle.operations)).toEqual(["list", "create", "get"]);
    expect(Object.keys(bundle.executeActions ?? {})).toEqual(["list_for_catalog", "compare"]);

    const specs = [
      ...Object.values(catalog.operations),
      ...Object.values(catalog.executeActions ?? {}),
      ...Object.values(bundle.operations),
      ...Object.values(bundle.executeActions ?? {}),
    ];
    expect(specs).toHaveLength(13);
    expect(new Set(specs.map((spec) => `${spec?.method} ${spec?.path}`))).toEqual(new Set([
      "POST /gateway/rmg/api/v1/catalogs",
      "GET /gateway/rmg/api/v1/catalogs",
      "GET /gateway/rmg/api/v1/catalogs/{identifier}",
      "PUT /gateway/rmg/api/v1/catalogs/{identifier}",
      "DELETE /gateway/rmg/api/v1/catalogs/{identifier}",
      "GET /gateway/rmg/api/v1/catalogs/{identifier}/components",
      "GET /gateway/rmg/api/v1/catalogs/{identifier}/components/{componentIdentifier}/versions",
      "GET /gateway/rmg/api/v1/services/{serviceRef}/artifact-sources",
      "GET /gateway/rmg/api/v1/bundles",
      "POST /gateway/rmg/api/v1/catalogs/{identifier}/bundles",
      "GET /gateway/rmg/api/v1/catalogs/{identifier}/bundles/{version}",
      "GET /gateway/rmg/api/v1/catalogs/{identifier}/bundles",
      "GET /gateway/rmg/api/v1/catalogs/{identifier}/bundles/{version}/compare",
    ]));

    for (const definition of [catalog, bundle]) {
      expect(definition.supportedScopes).toEqual(["account", "org", "project"]);
      expect(definition.scopeOptional).toBe(true);
      expect(definition.headerBasedScoping).toBe(true);
    }
    for (const operation of ["list", "get"] as const) {
      expect(catalog.operations[operation]?.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
    }
    expect(catalog.operations.create?.operationPolicy).toEqual({ risk: "medium_write", retryPolicy: "do_not_retry" });
    expect(catalog.operations.create?.userFixableStatuses).toEqual([409]);
    expect(catalog.codeSpec).toBeUndefined();
    expect(catalog.operations.update?.operationPolicy).toEqual({ risk: "high_write", retryPolicy: "do_not_retry" });
    expect(catalog.operations.delete?.operationPolicy).toEqual({ risk: "destructive", retryPolicy: "do_not_retry" });
    expect(catalog.operations.delete?.responseExtractor).toBe(rmgYamlEntityDeleteExtract);
    expect(bundle.operations.create?.operationPolicy).toEqual({ risk: "low_write", retryPolicy: "do_not_retry" });
    expect(bundle.operations.list?.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
    expect(bundle.operations.get?.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
    for (const spec of [
      ...Object.values(catalog.executeActions ?? {}),
      ...Object.values(bundle.executeActions ?? {}),
    ]) {
      expect(spec.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
    }

    expect(catalog.description).toContain("Git components are not supported yet");
    expect(catalog.operations.create?.description).toContain("PENDING/FAILED");
    expect(catalog.operations.update?.description).toContain("omitted components are removed");
    expect(catalog.operations.create?.bodySchema?.fields.map((field) => field.name)).toEqual(["yaml"]);
    expect(catalog.operations.create?.bodySchema?.description).toContain("opaque YAML only");
    expect(Object.keys(catalog.executeActions ?? {}).some((action) => action.includes("git"))).toBe(false);
    expect(bundle.operations.create?.description).toContain("200 with created:false");
    expect(bundle.operations.create?.description).toContain("201 returns created:true");
    expect(bundle.executeActions?.compare.paramsSchema?.fields).toContainEqual(
      expect.objectContaining({ name: "environment_id", required: true }),
    );
  });

  it("lists compact catalog summaries and preserves singleton catalog reads", async () => {
    const server = makePublicServer();
    const summary = {
      id: "catalog-uuid",
      identifier: "cat/parent",
      name: "Catalog parent",
      componentCount: 0,
      componentCountByKind: { ARTIFACT: 0, GIT: 0 },
      latestBundleVersion: 0,
      lastUpdatedByUserName: "Editor",
      lastUpdatedByEmail: "editor@example.com",
      createdAt: 0,
      lastUpdatedAt: 0,
      yaml: "large YAML is not returned by compact list",
      internal: "drop me",
    };
    server.request.mockResolvedValueOnce({ content: [summary], totalElements: 1 });

    const listed = await server.call("harness_list", {
      resource_type: "release_catalog",
      ...projectScope,
      page: 0,
      size: 20,
      compact: true,
    });
    expect(listed.isError, resultText(listed)).not.toBe(true);
    const { yaml: _yaml, internal: _internal, ...compactSummary } = summary;
    expect(resultJson(listed)).toEqual({ items: [compactSummary], total: 1 });
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/v1/catalogs",
      params: { ...scopeQuery, page: 0, size: 20 },
      headerBasedScoping: true,
      retryPolicy: "safe",
    }));

    const singleton = {
      ...summary,
      yaml: catalogYaml("cat/parent"),
      components: [{ identifier: "app", subscribeState: "PENDING" }],
    };
    server.request.mockResolvedValueOnce(singleton);
    const got = await server.call("harness_get", {
      resource_type: "release_catalog",
      resource_id: "cat/parent",
      ...projectScope,
    });
    expect(got.isError, resultText(got)).not.toBe(true);
    expect(resultJson(got)).toEqual(singleton);
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/v1/catalogs/cat%2Fparent",
      params: scopeQuery,
    }));
  });

  it("creates and fully replaces catalogs while preserving component status and YAML values", async () => {
    const server = makePublicServer();
    const createYaml = catalogYaml("cat1");
    const createResponse = {
      identifier: "cat1",
      name: "Promotion catalog",
      yaml: createYaml,
      componentCount: 1,
      components: [{ identifier: "app", subscribeState: "PENDING" }],
      createdAt: 0,
    };
    server.request.mockResolvedValueOnce(createResponse);
    const created = await server.call("harness_create", {
      resource_type: "release_catalog",
      ...projectScope,
      body: { yaml: createYaml },
    });
    expect(created.isError, resultText(created)).not.toBe(true);
    expect(resultJson(created)).toEqual(createResponse);
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/v1/catalogs",
      params: scopeQuery,
      body: { yaml: createYaml },
      retryPolicy: "do_not_retry",
    }));

    const updateYaml = catalogYaml("cat1", "remaining");
    const updateResponse = {
      identifier: "cat1",
      yaml: updateYaml,
      components: [
        { identifier: "remaining", subscribeState: "PENDING" },
        { identifier: "broken", subscribeState: "FAILED", lastError: "fix connector" },
      ],
    };
    server.request.mockResolvedValueOnce(updateResponse);
    const updated = await server.call("harness_update", {
      resource_type: "release_catalog",
      resource_id: "cat1",
      ...projectScope,
      body: { yaml: updateYaml },
    });
    expect(updated.isError, resultText(updated)).not.toBe(true);
    expect(resultJson(updated)).toEqual(updateResponse);
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "PUT",
      path: "/gateway/rmg/api/v1/catalogs/cat1",
      params: scopeQuery,
      body: { yaml: updateYaml },
      retryPolicy: "do_not_retry",
    }));
    expect(server.request.mock.calls[1]?.[0].body.yaml).toContain("zero: \"0\"");
    expect(server.request.mock.calls[1]?.[0].body.yaml).toContain("false: \"false\"");
    expect(server.request.mock.calls[1]?.[0].body.yaml).toContain("description: \"\"");
    expect(server.request.mock.calls[1]?.[0].body.yaml).toContain("constraint: \"\"");
  });

  it("rejects catalog identifier mismatches and custom Git request fields before dispatch", async () => {
    const server = makePublicServer();
    const cases = [
      {
        tool: "harness_update",
        args: {
          resource_type: "release_catalog",
          resource_id: "cat1",
          body: { yaml: catalogYaml("different") },
        },
        expected: "catalog.id must match catalog_id",
      },
      {
        tool: "harness_create",
        args: {
          resource_type: "release_catalog",
          params: { catalog_id: "cat1" },
          body: { yaml: catalogYaml("different") },
        },
        expected: "catalog.id must match catalog_id",
      },
      {
        tool: "harness_create",
        args: {
          resource_type: "release_catalog",
          body: { yaml: catalogYaml("cat1"), git_details: { branch: "main" } },
        },
        expected: "body.git_details is not supported",
      },
      {
        tool: "harness_create",
        args: { resource_type: "release_catalog", body: { yaml: "catalog: [" } },
        expected: "body.yaml must be valid YAML",
      },
      {
        tool: "harness_create",
        args: { resource_type: "release_catalog", body: { yaml: "catalog:\n  name: Missing id\n" } },
        expected: "catalog.id is required",
      },
      {
        tool: "harness_create",
        args: { resource_type: "release_catalog", body: { yaml: "catalog:\n  id: \"\"\n  name: Empty id\n" } },
        expected: "catalog.id is required",
      },
    ];
    for (const testCase of cases) {
      const result = await server.call(testCase.tool, testCase.args);
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain(testCase.expected);
    }
    expect(server.request).not.toHaveBeenCalled();

    const gitYaml = [
      "catalog:",
      "  id: cat1",
      "  name: Unsupported Git example",
      "  components:",
      "    - id: repository",
      "      type: GitOpsApplication",
      "      service: { identifier: payments }",
      "      git:",
      "        provider: third-party",
      "        connector: account.git",
      "        repo: org/repo",
      "        branch: main",
      "        include-paths: [deploy/**]",
      "        exclude-paths: []",
      "",
    ].join("\n");
    expect(catalog.operations.create?.bodyBuilder?.({ body: { yaml: gitYaml } }, {})).toEqual({ yaml: gitYaml });
  });

  it("returns catalog create conflicts as caller-correctable public tool errors", async () => {
    const server = makePublicServer();
    server.request.mockRejectedValueOnce(new HarnessApiError("Catalog already exists", 409));
    const result = await server.call("harness_create", {
      resource_type: "release_catalog",
      ...projectScope,
      body: { yaml: catalogYaml("cat1") },
    });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("Catalog already exists");
  });

  it("names effective catalog scope in public write prompts and bundle create notes", async () => {
    const config = makeConfig({ HARNESS_TOOLSETS: "release-management" });
    const registry = new Registry(config);
    const server = makeDefinitionPublicServer("prompt");
    const request = vi.fn();
    const client = { account: "test-account", request } as unknown as HarnessClient;
    registerCreateTool(server, registry, client, config);
    registerUpdateTool(server, registry, client, config);
    registerDeleteTool(server, registry, client, config);

    const created = await server.call("harness_create", {
      resource_type: "release_catalog",
      resource_scope: "project",
      body: { yaml: catalogYaml("cat1") },
    });
    expect(confirmationMessage(created)).toContain(
      'Create catalog "cat1" in org "default", project "test-project".',
    );

    const updated = await server.call("harness_update", {
      resource_type: "release_catalog",
      resource_id: "cat1",
      ...projectScope,
      body: { yaml: catalogYaml("cat1") },
    });
    expect(confirmationMessage(updated)).toContain(
      'Fully replace catalog "cat1" in org "org1", project "proj1";',
    );

    const deleted = await server.call("harness_delete", {
      resource_type: "release_catalog",
      resource_id: "cat1",
      resource_scope: "org",
      org_id: "org1",
      project_id: "unused-project",
    });
    expect(confirmationMessage(deleted)).toContain(
      'Delete catalog "cat1" in org "org1" together with its components and bundles.',
    );
    expect(confirmationMessage(deleted)).not.toContain("unused-project");
    expect(request).not.toHaveBeenCalled();

    const bundleNote = bundle.operations.create?.confirmNote;
    expect(typeof bundleNote).toBe("function");
    expect((bundleNote as (input: Record<string, unknown>) => string)({
      catalog_id: "cat1",
      resource_scope: "project",
      org_id: "org1",
      project_id: "proj1",
    })).toBe(
      'Create an immutable bundle in catalog "cat1" in org "org1", project "proj1"; ' +
      "an identical existing bundle is returned without creating a duplicate.",
    );
  });

  it("exposes execute pagination inputs and continuation metadata", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValueOnce({
      content: [{ version: promotionVersion }],
      totalElements: 3,
      pageNumber: 0,
      pageSize: 1,
      totalPages: 3,
    });
    const result = await server.call("harness_execute", {
      resource_type: "release_catalog",
      action: "list_component_versions",
      resource_id: "cat1",
      ...projectScope,
      params: { component_id: "app", page: 0, size: 1 },
    });
    expect(result.isError, resultText(result)).not.toBe(true);
    expect(resultJson(result)).toEqual({
      items: [{ version: promotionVersion }],
      total: 3,
      page: 0,
      pageSize: 1,
      totalPages: 3,
      hasMore: true,
      nextPage: 1,
    });
    for (const spec of [
      catalog.executeActions?.list_components,
      catalog.executeActions?.list_component_versions,
      bundle.executeActions?.list_for_catalog,
    ]) {
      expect(spec?.paramsSchema?.fields).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "page", required: false }),
        expect.objectContaining({ name: "size", required: false }),
      ]));
    }
  });

  it("serializes an own __proto__ component pick without dropping it", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValueOnce({ created: false, bundle: bundleRow });
    const body = JSON.parse('{"items":{"__proto__":{"versionId":"version-id"}}}') as Record<string, unknown>;
    const result = await server.call("harness_create", {
      resource_type: "release_catalog_bundle",
      ...projectScope,
      params: { catalog_id: "cat1" },
      body,
    });
    expect(result.isError, resultText(result)).not.toBe(true);
    const sentBody = server.request.mock.calls[0]?.[0].body;
    expect(Object.prototype.hasOwnProperty.call(sentBody.items, "__proto__")).toBe(true);
    expect(JSON.stringify(sentBody)).toBe(JSON.stringify(body));
  });

  it("normalizes destructive catalog deletion and names the component/bundle cascade", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValueOnce(undefined);
    const deleted = await server.call("harness_delete", {
      resource_type: "release_catalog",
      resource_id: "cat1",
      ...projectScope,
    });
    expect(deleted.isError, resultText(deleted)).not.toBe(true);
    expect(resultJson(deleted)).toEqual({
      resource_type: "release_catalog",
      resource_id: "cat1",
      deleted: true,
      details: { deleted: true },
    });
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "DELETE",
      path: "/gateway/rmg/api/v1/catalogs/cat1",
      params: scopeQuery,
      body: undefined,
      retryPolicy: "do_not_retry",
    }));
    const note = catalog.operations.delete?.confirmNote;
    expect(typeof note).toBe("function");
    expect((note as (input: Record<string, unknown>) => string)({ catalog_id: "cat1" })).toContain(
      "components and bundles",
    );
  });

  it("dispatches catalog component, version, and artifact-source discovery with response-only Git data", async () => {
    const server = makePublicServer();
    const components = [
      {
        identifier: "app",
        subscribeState: "PENDING",
        lastError: "",
        currentVersion: promotionVersion,
      },
      {
        identifier: "repository",
        subscribeState: "FAILED",
        lastError: "Git components are not supported yet",
        git: {
          provider: "third-party",
          connectorRef: "account.git",
          repoName: "org/repo",
          branch: "main",
          includePaths: ["deploy/**"],
          excludePaths: [],
        },
      },
    ];
    server.request.mockResolvedValueOnce({ content: components, totalElements: 2 });
    const listed = await server.call("harness_execute", {
      resource_type: "release_catalog",
      action: "list_components",
      resource_id: "cat1",
      ...projectScope,
      params: { page: 0, size: 20 },
    });
    expect(listed.isError, resultText(listed)).not.toBe(true);
    expect(resultJson(listed)).toEqual({ items: components, total: 2 });
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/v1/catalogs/cat1/components",
      params: { ...scopeQuery, page: 0, size: 20 },
    }));

    server.request.mockResolvedValueOnce({ content: [{ version: promotionVersion }], totalElements: 1 });
    const versions = await server.call("harness_execute", {
      resource_type: "release_catalog",
      action: "list_component_versions",
      resource_id: "cat1",
      ...projectScope,
      params: { component_id: "app/service", page: 0, size: 20 },
    });
    expect(versions.isError, resultText(versions)).not.toBe(true);
    expect(resultJson(versions)).toEqual({ items: [{ version: promotionVersion }], total: 1 });
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/v1/catalogs/cat1/components/app%2Fservice/versions",
      params: { ...scopeQuery, page: 0, size: 20 },
    }));

    const sources = {
      content: [
        {
          identifier: "primary",
          type: "DockerRegistry",
          connectorRef: "account.docker",
          imagePath: "payments",
          discoverable: true,
        },
        {
          identifier: "runtime",
          type: "DockerRegistry",
          connectorRef: "<+input>",
          imagePath: "",
          discoverable: false,
          reason: "connectorRef must be fixed",
        },
      ],
    };
    server.request.mockResolvedValueOnce(sources);
    const artifactSources = await server.call("harness_execute", {
      resource_type: "release_catalog",
      action: "list_service_artifact_sources",
      ...projectScope,
      params: { service_ref: "org.payments" },
    });
    expect(artifactSources.isError, resultText(artifactSources)).not.toBe(true);
    expect(resultJson(artifactSources)).toEqual(sources);
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/v1/services/org.payments/artifact-sources",
      params: scopeQuery,
      body: undefined,
    }));
  });

  it("compacts cross-catalog bundles without dropping version provenance or falsy values", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValueOnce({ content: [bundleRow], totalElements: 1 });
    const listed = await server.call("harness_list", {
      resource_type: "release_catalog_bundle",
      ...projectScope,
      filters: { catalog_id: ["cat1", "cat2"] },
      page: 0,
      size: 20,
      compact: true,
    });
    expect(listed.isError, resultText(listed)).not.toBe(true);
    const { metadata: _metadata, ...compactVersion } = promotionVersion;
    expect(resultJson(listed)).toEqual({
      items: [{
        id: "bundle-id",
        version: 3,
        fingerprint: "",
        automatic: false,
        createdByUserName: "Creator",
        createdByEmail: "creator@example.com",
        items: [{ componentIdentifier: "app", version: compactVersion }],
        createdAt: 0,
        catalog: { identifier: "cat1", name: "Catalog 1" },
      }],
      total: 1,
    });
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/v1/bundles",
      params: { ...scopeQuery, catalogIdentifier: ["cat1", "cat2"], page: 0, size: 20 },
    }));
  });

  it("preserves existing versus created bundle responses and singleton bundle reads", async () => {
    const server = makePublicServer();
    const body = { items: { app: { versionId: "version-id" } } };
    server.request.mockResolvedValueOnce({ created: false, bundle: bundleRow });
    const existing = await server.call("harness_create", {
      resource_type: "release_catalog_bundle",
      ...projectScope,
      params: { catalog_id: "cat1" },
      body,
    });
    expect(existing.isError, resultText(existing)).not.toBe(true);
    expect(resultJson(existing)).toEqual({ created: false, bundle: bundleRow });
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "POST",
      path: "/gateway/rmg/api/v1/catalogs/cat1/bundles",
      params: scopeQuery,
      body,
      retryPolicy: "do_not_retry",
    }));

    server.request.mockResolvedValueOnce({ created: true, bundle: { ...bundleRow, version: 4 } });
    const created = await server.call("harness_create", {
      resource_type: "release_catalog_bundle",
      ...projectScope,
      params: { catalog_id: "cat1" },
      body,
    });
    expect(created.isError, resultText(created)).not.toBe(true);
    expect(resultJson(created)).toEqual({ created: true, bundle: { ...bundleRow, version: 4 } });

    server.request.mockResolvedValueOnce(bundleRow);
    const got = await server.call("harness_get", {
      resource_type: "release_catalog_bundle",
      resource_id: "3",
      ...projectScope,
      params: { catalog_id: "cat1" },
    });
    expect(got.isError, resultText(got)).not.toBe(true);
    expect(resultJson(got)).toEqual(bundleRow);
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/v1/catalogs/cat1/bundles/3",
      params: scopeQuery,
    }));
  });

  it("lists bundles for one catalog and compares with a required environment", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValueOnce({ content: [bundleRow], totalElements: 1 });
    const listed = await server.call("harness_execute", {
      resource_type: "release_catalog_bundle",
      action: "list_for_catalog",
      resource_id: "cat1",
      ...projectScope,
      params: { page: 0, size: 20 },
    });
    expect(listed.isError, resultText(listed)).not.toBe(true);
    expect(resultJson(listed)).toEqual({ items: [bundleRow], total: 1 });
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/v1/catalogs/cat1/bundles",
      params: { ...scopeQuery, page: 0, size: 20 },
    }));

    const comparison = {
      rows: [
        { component: "app", type: "HarnessCDService", kind: "ARTIFACT", current: "", promoting: "1.4.0", state: "CHANGED" },
        { component: "removed", type: "HarnessCDService", kind: "ARTIFACT", current: "1.0.0", state: "MISSING_FROM_BUNDLE" },
      ],
    };
    server.request.mockResolvedValueOnce(comparison);
    const compared = await server.call("harness_execute", {
      resource_type: "release_catalog_bundle",
      action: "compare",
      resource_id: "cat1",
      ...projectScope,
      params: { version: 3, environment_id: "staging" },
    });
    expect(compared.isError, resultText(compared)).not.toBe(true);
    expect(resultJson(compared)).toEqual(comparison);
    expect(server.request).toHaveBeenLastCalledWith(expect.objectContaining({
      method: "GET",
      path: "/gateway/rmg/api/v1/catalogs/cat1/bundles/3/compare",
      params: { ...scopeQuery, environmentId: "staging" },
    }));
  });

  it("rejects zero versions, missing compare environments, and invalid bundle picks before requests", async () => {
    const server = makePublicServer();
    for (const version of [0, "0", -1, 1.5, "1.5", ""]) {
      const result = await server.call("harness_get", {
        resource_type: "release_catalog_bundle",
        params: { catalog_id: "cat1", version },
      });
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("version must be a positive integer");
    }

    const zeroCompare = await server.call("harness_execute", {
      resource_type: "release_catalog_bundle",
      action: "compare",
      resource_id: "cat1",
      params: { version: 0, environment_id: "staging" },
    });
    expect(zeroCompare.isError).toBe(true);
    expect(resultText(zeroCompare)).toContain("version must be a positive integer");

    for (const params of [{ version: 1 }, { version: 1, environment_id: "" }, { version: 1, environment_id: "   " }]) {
      const result = await server.call("harness_execute", {
        resource_type: "release_catalog_bundle",
        action: "compare",
        resource_id: "cat1",
        params,
      });
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("environment_id is required");
    }

    for (const versionId of [false, 0, ""]) {
      const result = await server.call("harness_create", {
        resource_type: "release_catalog_bundle",
        params: { catalog_id: "cat1" },
        body: { items: { app: { versionId } } },
      });
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain("versionId must be a non-empty string");
    }
    expect(server.request).not.toHaveBeenCalled();
  });

  it("does not leak configured org/project scope into account-scope catalog or bundle calls", async () => {
    const server = makePublicServer();
    server.request.mockResolvedValue({ content: [], totalElements: 0 });
    await server.call("harness_list", { resource_type: "release_catalog" });
    await server.call("harness_list", { resource_type: "release_catalog_bundle" });
    await server.call("harness_create", {
      resource_type: "release_catalog",
      body: { yaml: catalogYaml("cat1") },
    });
    await server.call("harness_create", {
      resource_type: "release_catalog_bundle",
      params: { catalog_id: "cat1" },
      body: { items: {} },
    });

    expect(server.request).toHaveBeenCalledTimes(4);
    for (const [call] of server.request.mock.calls) {
      expect(call.params).not.toHaveProperty("orgIdentifier");
      expect(call.params).not.toHaveProperty("projectIdentifier");
    }
    const sharedPreflight = catalog.operations.list?.preflight;
    for (const spec of [
      ...Object.values(catalog.operations),
      ...Object.values(catalog.executeActions ?? {}),
      ...Object.values(bundle.operations),
      ...Object.values(bundle.executeActions ?? {}),
    ]) {
      expect(spec?.preflight).toBe(sharedPreflight);
    }
  });
});
