import { describe, expect, it, vi } from "vitest";
import { releaseManagementToolset } from "../../../src/registry/toolsets/release-management.js";
import { Registry } from "../../../src/registry/index.js";
import type { Config } from "../../../src/config.js";
import type { HarnessClient } from "../../../src/client/harness-client.js";
import type { ToolResult } from "../../../src/utils/response-formatter.js";
import { registerListTool } from "../../../src/tools/harness-list.js";
import { registerDescribeTool } from "../../../src/tools/harness-describe.js";
import { registerCreateTool } from "../../../src/tools/harness-create.js";
import { registerUpdateTool } from "../../../src/tools/harness-update.js";
import { registerDeleteTool } from "../../../src/tools/harness-delete.js";
import { registerExecuteTool } from "../../../src/tools/harness-execute.js";
import { ACCEPTED_CONFIRMATION, toolHandlerContext } from "../../helpers/request-context.js";
import {
  releaseGetExtract,
  rmgYamlEntityExtract,
  rmgYamlEntityDeleteExtract,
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

function makePublicServer(elicitAction: "accept" | "prompt" = "accept") {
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

function confirmationMessage(result: ToolResult): string {
  return (result as unknown as { inputRequests?: { confirm?: { params?: { message?: string } } } })
    .inputRequests?.confirm?.params?.message ?? "";
}

function resource(type: string) {
  const r = releaseManagementToolset.resources.find((x) => x.resourceType === type);
  if (!r) throw new Error(`${type} missing from release-management toolset`);
  return r;
}

const releaseResource = resource("release");
const releaseProcessResource = resource("release_process");
const releaseProcessInputResource = resource("release_process_input");
const releaseDefinitionActivityResource = resource("release_activity");
const releasePhaseResource = resource("release_execution_phase");
const releaseTaskResource = resource("release_execution_task");
const releaseActivityResource = resource("release_execution_activity");
const phaseOutputResource = resource("release_execution_phase_output");
const phaseInputResource = resource("release_execution_phase_input");
const activityOutputResource = resource("release_execution_activity_output");
const releaseInputResource = resource("release_input");
const activityInputResource = resource("release_execution_activity_input");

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
    const server = makePublicServer();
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
    const server = makePublicServer("prompt");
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
    const server = makePublicServer();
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
    const server = makePublicServer();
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
    const server = makePublicServer();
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

describe("release-management execution resources", () => {
  it("registers definition and execution resource types", () => {
    expect(releaseManagementToolset.resources.map((r) => r.resourceType)).toEqual(
      expect.arrayContaining([
        "release_process",
        "release_process_input",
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
