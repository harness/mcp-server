import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../../src/config.js";
import type { HarnessClient } from "../../src/client/harness-client.js";
import type { RequestOptions } from "../../src/client/types.js";
import { Registry } from "../../src/registry/index.js";
import { featureFlagsToolset } from "../../src/registry/toolsets/feature-flags.js";
import type { EndpointSpec, ResourceDefinition } from "../../src/registry/types.js";
import { compactItems } from "../../src/utils/compact.js";
import { registerCreateTool } from "../../src/tools/harness-create.js";
import { registerUpdateTool } from "../../src/tools/harness-update.js";
import { registerDeleteTool } from "../../src/tools/harness-delete.js";
import { registerGetTool } from "../../src/tools/harness-get.js";
import { resolveConfirmNote } from "../../src/utils/confirm-note.js";
import { fmeRawDataListExtract } from "../../src/registry/extractors.js";
import { HarnessApiError } from "../../src/utils/errors.js";
import { ACCEPTED_CONFIRMATION, toolHandlerContext, type ConfirmationAnswer } from "../helpers/request-context.js";

type ToolHandler = (args: Record<string, unknown>, extra: unknown) => Promise<{ content: { type: string; text?: string }[]; isError?: boolean }>;

/** Registers one public tool against a stub MCP server and returns its handler. */
function publicTool(
  register: (server: never) => void,
): (args: Record<string, unknown>, confirmation?: ConfirmationAnswer) => ReturnType<ToolHandler> {
  let handler: ToolHandler | undefined;
  const server = {
    server: { getClientCapabilities: () => ({ elicitation: { form: {} } }) },
    registerTool: (_name: string, _schema: unknown, fn: ToolHandler) => { handler = fn; },
  };
  register(server as never);
  return (args, confirmation = ACCEPTED_CONFIRMATION) =>
    handler!(args, toolHandlerContext(new AbortController().signal, confirmation));
}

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
    HARNESS_TOOLSETS: "feature-flags",
    HARNESS_MAX_BODY_SIZE_MB: 10,
    HARNESS_RATE_LIMIT_RPS: 10,
    HARNESS_READ_ONLY: false,
    HARNESS_SKIP_ELICITATION: false,
    HARNESS_AUTO_APPROVE_RISK: "none",
    HARNESS_ALLOW_HTTP: false,
    HARNESS_MCP_ALLOWED_HOSTS: undefined,
    HARNESS_MCP_AUTH_TOKEN: undefined,
    HARNESS_MCP_ALLOW_UNAUTHENTICATED_HTTP: false,
    HARNESS_FME_API_KEY: undefined,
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

function makeClient(requestFn?: (options: RequestOptions) => Promise<unknown>): HarnessClient {
  return {
    request: requestFn ?? vi.fn().mockResolvedValue({}),
    account: "test-account",
  } as unknown as HarnessClient;
}

function findResource(resourceType: string): ResourceDefinition {
  const resource = featureFlagsToolset.resources.find((r) => r.resourceType === resourceType);
  if (!resource) throw new Error(`Resource type "${resourceType}" not found`);
  return resource;
}

function getOperation(resourceType: string, operation: string): EndpointSpec {
  const resource = findResource(resourceType);
  const spec = resource.operations[operation as keyof typeof resource.operations];
  if (!spec) throw new Error(`Operation "${operation}" not found on "${resourceType}"`);
  return spec;
}

function firstRequest(mockRequest: ReturnType<typeof vi.fn>): RequestOptions {
  return mockRequest.mock.calls[0][0] as RequestOptions;
}

describe("FME registry metadata", () => {
  it("documents fme_workspace as list-only", () => {
    const resource = findResource("fme_workspace");

    expect(resource.description).toContain("Supports list with pagination");
    expect(resource.description).not.toContain("get by workspace_id");
    expect(resource.operations.list).toBeDefined();
    expect(resource.operations.get).toBeUndefined();
  });

  it("points feature flag create callers at fme_traffic_type for traffic_type_id discovery", () => {
    const createSpec = getOperation("fme_feature_flag", "create");

    expect(createSpec.description).toContain("traffic_type_id (get from fme_traffic_type)");
    expect(createSpec.description).not.toContain("traffic_type_id (get from fme_workspace)");
  });

  it("documents fme_traffic_type list workspace_id as a deprecated (non-required) filter", () => {
    const resource = findResource("fme_traffic_type");

    expect(resource.listFilterFields).toContainEqual({
      name: "workspace_id",
      description: "FME workspace ID (get from fme_workspace). Deprecated — omit and pass org_id+project_id instead for Harness-native scoping.",
    });
  });

  it("documents every required FME list path parameter as a list filter", () => {
    const missing: string[] = [];

    for (const resource of featureFlagsToolset.resources.filter((candidate) => candidate.resourceType.startsWith("fme_"))) {
      const listPathParamKeys = Object.keys(resource.operations.list?.pathParams ?? {});
      if (listPathParamKeys.length === 0) continue;

      const listFilterNames = new Set((resource.listFilterFields ?? []).map((field) => field.name));
      for (const paramKey of listPathParamKeys) {
        if (!listFilterNames.has(paramKey)) {
          missing.push(`${resource.resourceType}.${paramKey}`);
        }
      }
    }

    expect(missing).toEqual([]);
  });

  it("documents segment key updates as add-only", () => {
    const resource = findResource("fme_segment_keys");

    expect(resource.description).toContain("update to add members");
    expect(resource.description).toContain("Removal is not supported by this endpoint");
    expect(resource.description).not.toContain("add/remove");
  });

  it("marks raw-array write canonical bodies as required in structured schema", () => {
    const identityItemsField = getOperation("fme_identity", "create").bodySchema?.fields.find((field) => field.name === "items");
    const segmentAddField = getOperation("fme_segment_keys", "update").bodySchema?.fields.find((field) => field.name === "add");

    expect(identityItemsField?.required).toBe(true);
    expect(segmentAddField?.required).toBe(true);
  });
});

describe("FME request routing", () => {
  it("marks FME requests for product-specific client auth and base URL handling", async () => {
    const registry = new Registry(makeConfig());
    const mockRequest = vi.fn().mockResolvedValue({ objects: [], totalCount: 0, offset: 0, limit: 20 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_workspace", "list", {});

    const call = firstRequest(mockRequest);
    expect(call.product).toBe("fme");
    expect(call.baseUrl).toBe("https://api.split.io");
    expect(call.headers).toBeUndefined();
  });

  it("passes static FME headers through to the client without adding auth", async () => {
    const registry = new Registry(makeConfig({
      HARNESS_API_KEY: "pat.internal.internal.dummy",
      HARNESS_FME_API_KEY: undefined,
    }));
    const mockRequest = vi.fn().mockResolvedValue({ objects: [], totalCount: 0, offset: 0, limit: 20 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_workspace", "list", {});

    const call = firstRequest(mockRequest);
    expect(call.product).toBe("fme");
    expect(call.baseUrl).toBe("https://api.split.io");
    expect(call.headers).toBeUndefined();
  });
});

describe("FME execute action response projection", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it.each([
    { action: "kill", response: true },
    { action: "restore", response: false },
    { action: "archive", response: true },
  ])("wraps primitive $action API responses in { success, result }", async ({ action, response }) => {
    const mockRequest = vi.fn().mockResolvedValue(response);
    const client = makeClient(mockRequest);

    const result = await registry.dispatchExecute(client, "fme_feature_flag", action, {
      workspace_id: "ws-1",
      feature_flag_name: "my-flag",
      environment_id: "env-prod",
    });

    expect(result).toMatchObject({ success: true, result: response });
  });

  it("passes through object responses unchanged", async () => {
    const apiResponse = { id: "flag-1", status: "killed" };
    const mockRequest = vi.fn().mockResolvedValue(apiResponse);
    const client = makeClient(mockRequest);

    const result = await registry.dispatchExecute(client, "fme_feature_flag", "kill", {
      workspace_id: "ws-1",
      feature_flag_name: "my-flag",
      environment_id: "env-prod",
    });

    expect(result).toEqual(apiResponse);
  });
});

describe("fme_feature_flag dual-mode routing", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("legacy mode: workspace_id routes to Split.io unchanged", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_feature_flag", "list", { workspace_id: "ws1" });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/internal/api/v2/splits/ws/ws1");
    expect(req.product).toBe("fme");
    expect(req.params?.orgIdentifier).toBeUndefined();
  });

  it("sets errorPath to the dispatched path for legacy Split.io requests", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_feature_flag", "list", { workspace_id: "ws1" });

    const req = firstRequest(mockRequest);
    expect(req.errorPath).toBe(req.path);
  });

  it("sets errorPath to the original /fme/ path for native FME requests", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_feature_flag", "list", { org_id: "o1", project_id: "p1" });

    expect(firstRequest(mockRequest).errorPath).toBe("/fme/api/v4/feature-flags");
  });

  it("new mode: org_id+project_id routes to the Harness-native feature-flags path", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_feature_flag", "list", { org_id: "o1", project_id: "p1" });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/feature-flags");
    expect(req.product).toBeUndefined();
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
    });
    expect(req.params?.orgIdentifier).toBeUndefined();
    expect(req.params?.projectIdentifier).toBeUndefined();
  });

  it("new mode: get routes to the Harness-native path with the flag name in the URL", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_feature_flag", "get", {
      org_id: "o1",
      project_id: "p1",
      feature_flag_name: "my_flag",
    });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/feature-flags/my_flag");
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
    });
  });

  it("new mode: delete routes to the Harness-native path with the flag name in the URL", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_feature_flag", "delete", {
      org_id: "o1",
      project_id: "p1",
      feature_flag_name: "my_flag",
    });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/feature-flags/my_flag");
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
    });
  });

  it("new mode: create routes to the Harness-native feature-flags path with the confirmed v4 body shape", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_feature_flag", "create", {
      org_id: "o1",
      project_id: "p1",
      body: {
        name: "x",
        trafficType: "user",
        description: "desc",
        tags: ["a", { name: "b" }],
        owners: [{ type: "USER", id: "u1" }],
      },
    });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/feature-flags");
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
    });
    expect(req.body).toEqual({
      name: "x",
      trafficType: "user",
      description: "desc",
      tags: [{ name: "a" }, { name: "b" }],
      owners: [{ type: "USER", id: "u1" }],
    });
  });

  it("new mode: create requires trafficType in the body", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_feature_flag", "create", {
        org_id: "o1",
        project_id: "p1",
        body: { name: "x" },
      }),
    ).rejects.toThrow(/trafficType.*required/i);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("new mode: create accepts traffic_type_id at top level when body.trafficType is omitted", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_feature_flag", "create", {
      org_id: "o1",
      project_id: "p1",
      traffic_type_id: "tt1",
      body: { name: "my_flag" },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/fme/api/v4/feature-flags");
    expect(req.path).not.toContain("trafficTypes");
    expect(req.body).toMatchObject({ name: "my_flag", trafficType: "tt1" });
  });

  it("new mode: create without name throws a clear error", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_feature_flag", "create", {
        org_id: "o1",
        project_id: "p1",
        body: { trafficType: "user" },
      }),
    ).rejects.toThrow(/"name" is required/i);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("mixed params throws the shared error", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_feature_flag", "list", { workspace_id: "ws1", org_id: "o1" }),
    ).rejects.toThrow("fme_feature_flag: pass either workspace_id (deprecated) OR org_id+project_id, not both.");
  });

  it.each([
    { offset: 0, size: 10, expectedCount: 10 },
    { offset: 10, size: 10, expectedCount: 10 },
    { offset: 0, size: 5, expectedCount: 5 },
    { offset: 30, size: 10, expectedCount: 3 },
    { offset: 33, size: 10, expectedCount: 0 },
  ])("native list promotes data to items and preserves totalCount=33 across offset=$offset size=$size", async ({ offset, size, expectedCount }) => {
    const allFlags = Array.from({ length: 33 }, (_, idx) => ({
      id: `00000000-0000-0000-0000-${String(idx).padStart(12, "0")}`,
      name: `flag_${idx}`,
      trafficType: { id: `tt-${idx}`, name: "user" },
    }));
    const pageData = allFlags.slice(offset, offset + size);
    const mockRequest = vi.fn().mockResolvedValue({
      data: pageData,
      totalCount: 33,
      offset,
      limit: size,
    });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "fme_feature_flag", "list", {
      org_id: "o1",
      project_id: "p1",
      offset,
      size,
    })) as { items: Array<Record<string, unknown>>; total: number; data?: unknown };

    expect(result.total).toBe(33);
    expect(result.items).toHaveLength(expectedCount);
    expect(result.data).toBeUndefined();
    if (expectedCount > 0) {
      expect(result.items[0]!.name).toBe(`flag_${offset}`);
      expect(result.items[0]!.trafficTypeId).toBe(`tt-${offset}`);
    }
  });

  it("native list respects explicit zero totalCount, explicit total, and absent total metadata", async () => {
    const zeroTotalClient = makeClient(
      vi.fn().mockResolvedValue({ data: [], totalCount: 0, offset: 0, limit: 10 }),
    );
    expect(
      await registry.dispatch(zeroTotalClient, "fme_feature_flag", "list", { org_id: "o1", project_id: "p1" }),
    ).toEqual({ items: [], total: 0 });

    const explicitTotalClient = makeClient(
      vi.fn().mockResolvedValue({
        data: [{ id: "id-1", name: "flag_1", trafficType: "user" }],
        total: 19,
      }),
    );
    const explicitResult = (await registry.dispatch(explicitTotalClient, "fme_feature_flag", "list", {
      org_id: "o1",
      project_id: "p1",
    })) as { items: Array<Record<string, unknown>>; total: number };
    expect(explicitResult.total).toBe(19);
    expect(explicitResult.items).toHaveLength(1);

    const absentTotalClient = makeClient(
      vi.fn().mockResolvedValue({
        data: [
          { id: "id-1", name: "flag_1" },
          { id: "id-2", name: "flag_2" },
        ],
      }),
    );
    const absentResult = (await registry.dispatch(absentTotalClient, "fme_feature_flag", "list", {
      org_id: "o1",
      project_id: "p1",
    })) as { items: Array<Record<string, unknown>>; total: number };
    expect(absentResult.total).toBe(2);
    expect(absentResult.items).toHaveLength(2);
  });

  it("legacy list preserves Split objects envelope and flattens trafficType.id", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      objects: [{ id: "legacy-1", name: "legacy_flag", trafficType: { id: "tt-legacy", name: "user" } }],
      offset: 0,
      limit: 20,
      totalCount: 14,
    });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "fme_feature_flag", "list", {
      workspace_id: "ws1",
    })) as { objects: Array<Record<string, unknown>>; offset: number; limit: number; totalCount: number; items?: unknown };

    expect(result.items).toBeUndefined();
    expect(result.totalCount).toBe(14);
    expect(result.objects).toHaveLength(1);
    expect(result.objects[0]!.trafficTypeId).toBe("tt-legacy");
  });
});

describe("fme_feature_flag kill/restore/reallocate/archive/unarchive dual-mode", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("legacy mode: kill uses PUT against the Split.io path and forwards comment/title", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatchExecute(client, "fme_feature_flag", "kill", {
      workspace_id: "ws1",
      feature_flag_name: "my_flag",
      environment_id: "e1",
      body: { comment: "rolling back", title: "Incident 123" },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("PUT");
    expect(req.path).toBe("/internal/api/v2/splits/ws/ws1/my_flag/environments/e1/kill");
    expect(req.body).toEqual({ comment: "rolling back", title: "Incident 123" });
  });

  it("new mode: kill routes to the Harness-native feature-flag-definitions path via POST", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatchExecute(client, "fme_feature_flag", "kill", {
      org_id: "o1",
      project_id: "p1",
      feature_flag_name: "my_flag",
      environment_id: "e1",
      body: { comment: "rolling back" },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/fme/api/v4/feature-flag-definitions/my_flag/kill");
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
      environment_id: "e1",
    });
    expect(req.body).toEqual({ comment: "rolling back" });
  });

  it("new mode: restore routes to the Harness-native feature-flag-definitions path via POST", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatchExecute(client, "fme_feature_flag", "restore", {
      org_id: "o1",
      project_id: "p1",
      feature_flag_name: "my_flag",
      environment_id: "e1",
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/fme/api/v4/feature-flag-definitions/my_flag/restore");
    expect(req.body).toEqual({});
  });

  it("legacy mode: reallocate posts to the Split.io environments path", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatchExecute(client, "fme_feature_flag", "reallocate", {
      workspace_id: "ws1",
      feature_flag_name: "my_flag",
      environment_id: "e1",
      body: { comment: "shifting traffic" },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/internal/api/v2/splits/ws/ws1/my_flag/environments/e1/reallocate");
    expect(req.body).toEqual({ comment: "shifting traffic" });
  });

  it("new mode: reallocate routes to the Harness-native feature-flag-definitions path", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatchExecute(client, "fme_feature_flag", "reallocate", {
      org_id: "o1",
      project_id: "p1",
      feature_flag_name: "my_flag",
      environment_id: "e1",
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/fme/api/v4/feature-flag-definitions/my_flag/reallocate");
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
      environment_id: "e1",
    });
  });

  it("new mode: archive routes to the Harness-native feature-flags path and forwards comment/title", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatchExecute(client, "fme_feature_flag", "archive", {
      org_id: "o1",
      project_id: "p1",
      feature_flag_name: "my_flag",
      body: { comment: "no longer needed", title: "cleanup" },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/fme/api/v4/feature-flags/my_flag/archive");
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
    });
    expect(req.body).toEqual({ comment: "no longer needed", title: "cleanup" });
  });

  it("new mode: unarchive routes to the Harness-native feature-flags path", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatchExecute(client, "fme_feature_flag", "unarchive", {
      org_id: "o1",
      project_id: "p1",
      feature_flag_name: "my_flag",
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/fme/api/v4/feature-flags/my_flag/unarchive");
    expect(req.body).toEqual({});
  });

  it("legacy mode: archive still posts to the Split.io path and forwards comment/title", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatchExecute(client, "fme_feature_flag", "archive", {
      workspace_id: "ws1",
      feature_flag_name: "my_flag",
      body: { comment: "no longer needed", title: "cleanup" },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/internal/api/v2/splits/ws/ws1/my_flag/archive");
    expect(req.body).toEqual({ comment: "no longer needed", title: "cleanup" });
  });
});

describe("fme_feature_flag_definition", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("list: promotes v4 data/totalCount to items/total, drops raw data, and maps size to limit (overridable by limit)", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      data: [{ id: "def-1", environment: { id: "env-prod", name: "Prod" }, isKilled: false, defaultTreatment: "off" }],
      totalCount: 64,
      offset: 10,
      limit: 1,
    });
    const client = makeClient(mockRequest);

    const out = (await registry.dispatch(client, "fme_feature_flag_definition", "list", {
      org_id: "o1",
      project_id: "p1",
      feature_flag_name: "my_flag",
      offset: 10,
      size: 20,
      limit: 50,
    })) as { items: Array<Record<string, unknown>>; total: number; data?: unknown };

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/feature-flag-definitions");
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
      feature_flag_name: "my_flag",
      offset: 10,
      limit: 50,
    });
    expect(out.total).toBe(64);
    expect(out.items).toHaveLength(1);
    expect(out.data).toBeUndefined();
  });

  it("legacy mode: get routes to the Split.io path with environment_id in the URL", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_feature_flag_definition", "get", {
      workspace_id: "ws1",
      feature_flag_name: "my_flag",
      environment_id: "e1",
    });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/internal/api/v2/splits/ws/ws1/my_flag/environments/e1");
    expect(req.product).toBe("fme");
  });

  it("new mode: get routes to the Harness-native feature-flag-definitions path with environment_id as a query param", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_feature_flag_definition", "get", {
      org_id: "o1",
      project_id: "p1",
      feature_flag_name: "my_flag",
      environment_id: "e1",
    });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/feature-flag-definitions/my_flag");
    expect(req.product).toBeUndefined();
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
      environment_id: "e1",
    });
  });

  it("new mode: create routes to the Harness-native feature-flag-definitions path with the same body shape as legacy, plus optional title", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    const body = {
      treatments: [{ name: "on" }, { name: "off" }],
      defaultTreatment: "off",
      defaultRule: [{ treatment: "off", size: 100 }],
      title: "My Definition",
    };

    await registry.dispatch(client, "fme_feature_flag_definition", "create", {
      org_id: "o1",
      project_id: "p1",
      feature_flag_name: "my_flag",
      environment_id: "e1",
      body,
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/fme/api/v4/feature-flag-definitions/my_flag");
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
      environment_id: "e1",
    });
    expect(req.body).toEqual(body);
  });

  it("new mode: update routes to the Harness-native feature-flag-definitions path via PATCH with merge-patch content type", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    const body = { treatments: [{ name: "on" }], trafficAllocation: 50 };

    await registry.dispatch(client, "fme_feature_flag_definition", "update", {
      org_id: "o1",
      project_id: "p1",
      feature_flag_name: "my_flag",
      environment_id: "e1",
      body,
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("PATCH");
    expect(req.path).toBe("/fme/api/v4/feature-flag-definitions/my_flag");
    expect(req.headers).toMatchObject({ "Content-Type": "application/merge-patch+json" });
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
      environment_id: "e1",
    });
    expect(req.body).toEqual(body);
  });

  it("legacy mode: update still uses PUT (no merge-patch header) against the Split.io API", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_feature_flag_definition", "update", {
      workspace_id: "ws1",
      feature_flag_name: "my_flag",
      environment_id: "e1",
      body: { trafficAllocation: 50 },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("PUT");
    expect(req.path).toBe("/internal/api/v2/splits/ws/ws1/my_flag/environments/e1");
    expect(req.headers).toBeUndefined();
  });

  it("mixed params throws the shared error", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_feature_flag_definition", "get", {
        workspace_id: "ws1",
        org_id: "o1",
        feature_flag_name: "my_flag",
        environment_id: "e1",
      }),
    ).rejects.toThrow(
      "fme_feature_flag_definition: pass either workspace_id (deprecated) OR org_id+project_id, not both.",
    );
  });
});

describe("fme_feature_flag_definition prerequisites", () => {
  let registry: Registry;

  const nativeIds = { org_id: "o1", project_id: "p1", feature_flag_name: "child", environment_id: "e1" };
  const prerequisites = {
    featureFlags: [
      { flagName: "parent_a", acceptedTreatments: ["on", "treatment_b"] },
      { flagName: "parent_b", acceptedTreatments: ["v2"] },
    ],
  };

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("declares prerequisites metadata on create and update bodySchema", () => {
    for (const op of ["create", "update"] as const) {
      const spec = getOperation("fme_feature_flag_definition", op);
      const field = spec.bodySchema?.fields.find((f) => f.name === "prerequisites");
      expect(field).toBeDefined();
      expect(field?.type).toBe("object");
      expect(field?.required).toBe(false);
      expect(field?.description).toContain("Harness-native mode only");
      expect(field?.fields?.[0]).toMatchObject({ name: "featureFlags", type: "array", itemType: "object", required: true });
    }

    const updateField = getOperation("fme_feature_flag_definition", "update").bodySchema?.fields.find(
      (f) => f.name === "prerequisites",
    );
    expect(updateField?.description).toContain("{featureFlags: []}");
    expect(updateField?.description).toContain("Omit to keep");
  });

  it("native create forwards prerequisites byte-for-byte, including order and multiple treatments", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    const body = {
      treatments: [{ name: "on" }, { name: "off" }],
      defaultTreatment: "off",
      defaultRule: [{ treatment: "off", size: 100 }],
      prerequisites,
    };

    await registry.dispatch(client, "fme_feature_flag_definition", "create", { ...nativeIds, body });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/fme/api/v4/feature-flag-definitions/child");
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
      environment_id: "e1",
    });
    expect(req.body).toEqual(body);
    const sentBody = req.body as Record<string, unknown>;
    expect(sentBody.prerequisites).toEqual(prerequisites);
    expect((sentBody.prerequisites as typeof prerequisites).featureFlags[0]?.acceptedTreatments).toEqual([
      "on",
      "treatment_b",
    ]);
  });

  it("native update replaces/removes-one by forwarding the remaining entries", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    const body = { prerequisites: { featureFlags: [{ flagName: "parent_a", acceptedTreatments: ["on"] }] } };

    await registry.dispatch(client, "fme_feature_flag_definition", "update", { ...nativeIds, body });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("PATCH");
    expect(req.headers).toMatchObject({ "Content-Type": "application/merge-patch+json" });
    expect(req.body).toEqual(body);
  });

  it("native update without prerequisites omits the key entirely (omit-preserves)", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    const body = { trafficAllocation: 50 };

    await registry.dispatch(client, "fme_feature_flag_definition", "update", { ...nativeIds, body });

    const req = firstRequest(mockRequest);
    expect(req.body).not.toHaveProperty("prerequisites");
    expect(req.body).toEqual(body);
  });

  it.each(["create", "update"] as const)("%s forwards the canonical empty wrapper {featureFlags: []} to clear", async (op) => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    const body =
      op === "create"
        ? {
            treatments: [{ name: "on" }, { name: "off" }],
            defaultTreatment: "off",
            defaultRule: [{ treatment: "off", size: 100 }],
            prerequisites: { featureFlags: [] },
          }
        : { prerequisites: { featureFlags: [] } };

    await registry.dispatch(client, "fme_feature_flag_definition", op, { ...nativeIds, body });

    const req = firstRequest(mockRequest);
    expect(req.body).toEqual(body);
  });

  it.each([
    null,
    {},
    { featureFlags: null },
    { featureFlags: [null] },
    { featureFlags: [{ flagName: "p" }] },
    { featureFlags: [{ flagName: "p", acceptedTreatments: [] }] },
  ])("invalid shape %j passes through unmodified — MCP neither strips nor normalizes it", async (value) => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_feature_flag_definition", "update", {
      ...nativeIds,
      body: { prerequisites: value },
    });

    const req = firstRequest(mockRequest);
    expect(req.body).toEqual({ prerequisites: value });
  });

  it("native get returns prerequisites unchanged, including the empty-wrapper case", async () => {
    const withPrereqs = { id: "d1", treatments: [{ name: "on" }], prerequisites };
    const client1 = makeClient(vi.fn().mockResolvedValue(withPrereqs));
    const result1 = await registry.dispatch(client1, "fme_feature_flag_definition", "get", nativeIds);
    expect(result1).toMatchObject({ prerequisites });

    const withoutPrereqs = { id: "d1", treatments: [{ name: "on" }], prerequisites: { featureFlags: [] } };
    const client2 = makeClient(vi.fn().mockResolvedValue(withoutPrereqs));
    const result2 = await registry.dispatch(client2, "fme_feature_flag_definition", "get", nativeIds);
    expect(result2).toMatchObject({ prerequisites: { featureFlags: [] } });
  });

  it("lists definitions with empty prerequisites and no duplicate data envelope", async () => {
    const item = { id: "d1", prerequisites: { featureFlags: [] }, isKilled: false, rules: [{ condition: {} }] };
    const client = makeClient(vi.fn().mockResolvedValue({ data: [item], totalCount: 3, limit: 1, offset: 0 }));
    const result = await registry.dispatch(client, "fme_feature_flag_definition", "list", {
      org_id: "o1", project_id: "p1", feature_flag_name: "child", limit: 1,
    });
    expect(result).toEqual({ items: [item], total: 3 });
    expect(compactItems([item], findResource("fme_feature_flag_definition").compactItem)).toEqual([
      { id: "d1", prerequisites: { featureFlags: [] }, isKilled: false },
    ]);
  });

  it.each(["create", "update"] as const)(
    "legacy mode (%s) rejects any prerequisites value before sending a request",
    async (op) => {
      for (const value of [prerequisites, { featureFlags: [] }, null, {}]) {
        const mockRequest = vi.fn().mockResolvedValue({});
        const client = makeClient(mockRequest);

        await expect(
          registry.dispatch(client, "fme_feature_flag_definition", op, {
            workspace_id: "ws1",
            feature_flag_name: "child",
            environment_id: "e1",
            body: { trafficAllocation: 50, prerequisites: value },
          }),
        ).rejects.toThrow(
          `fme_feature_flag_definition.${op}: prerequisites requires org_id+project_id (not supported with deprecated workspace_id).`,
        );
        expect(mockRequest).not.toHaveBeenCalled();
      }
    },
  );

  it("legacy update without prerequisites still sends a plain PUT (unaffected by the guard)", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_feature_flag_definition", "update", {
      workspace_id: "ws1",
      feature_flag_name: "child",
      environment_id: "e1",
      body: { trafficAllocation: 50 },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("PUT");
    expect(req.body).toEqual({ trafficAllocation: 50 });
  });

  it("harness_create: native mode forwards prerequisites and scope params to the mock request", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const harnessCreate = publicTool((server) => registerCreateTool(server, registry, makeClient(mockRequest), makeConfig()));

    const body = {
      treatments: [{ name: "on" }, { name: "off" }],
      defaultTreatment: "off",
      defaultRule: [{ treatment: "off", size: 100 }],
      prerequisites,
    };

    const result = await harnessCreate({
      resource_type: "fme_feature_flag_definition",
      ...nativeIds,
      body,
    });

    expect(result.isError).toBeUndefined();
    const request = firstRequest(mockRequest);
    expect(request.method).toBe("POST");
    expect(request.path).toBe("/fme/api/v4/feature-flag-definitions/child");
    expect(request.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
      environment_id: "e1",
    });
    expect(request.body).toEqual(body);
  });

  it("harness_update: native mode sends a merge-patch with prerequisites and scope params", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const harnessUpdate = publicTool((server) => registerUpdateTool(server, registry, makeClient(mockRequest), makeConfig()));

    const body = { prerequisites: { featureFlags: [{ flagName: "parent_a", acceptedTreatments: ["on"] }] } };

    const result = await harnessUpdate({
      resource_type: "fme_feature_flag_definition",
      resource_id: "child",
      org_id: "o1",
      project_id: "p1",
      environment_id: "e1",
      body,
    });

    expect(result.isError).toBeUndefined();
    const request = firstRequest(mockRequest);
    expect(request.method).toBe("PATCH");
    expect(request.path).toBe("/fme/api/v4/feature-flag-definitions/child");
    expect(request.headers).toMatchObject({ "Content-Type": "application/merge-patch+json" });
    expect(request.body).toEqual(body);
  });

  it.each(["harness_create", "harness_update"] as const)(
    "%s: legacy workspace_id mode with prerequisites returns a user-facing error, never sends a request",
    async (toolName) => {
      const mockRequest = vi.fn().mockResolvedValue({});
      const register = toolName === "harness_create" ? registerCreateTool : registerUpdateTool;
      const write = publicTool((server) => register(server, registry, makeClient(mockRequest), makeConfig()));
      const body =
        toolName === "harness_create"
          ? {
              treatments: [{ name: "on" }, { name: "off" }],
              defaultTreatment: "off",
              defaultRule: [{ treatment: "off", size: 100 }],
              prerequisites,
            }
          : { prerequisites };

      const args: Record<string, unknown> = {
        resource_type: "fme_feature_flag_definition",
        workspace_id: "ws1",
        feature_flag_name: "child",
        environment_id: "e1",
        body,
      };
      if (toolName === "harness_update") args.resource_id = "child";

      const result = await write(args);

      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toMatch(/prerequisites requires org_id\+project_id/);
      expect(mockRequest).not.toHaveBeenCalled();
    },
  );
});

describe("fme_identity create", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("transforms body.items into a raw API array without generic NG scope fields", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ ok: true });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_identity", "create", {
      traffic_type_id: "tt-user",
      environment_id: "env-prod",
      body: {
        items: [
          { key: "user-1", values: { name: "Ada", company: "Acme" } },
          { key: "user-2", values: { name: "Grace" } },
        ],
      },
    });

    const call = firstRequest(mockRequest);
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/internal/api/v2/trafficTypes/tt-user/environments/env-prod/identities");
    expect(call.baseUrl).toBe("https://api.split.io");
    expect(call.product).toBe("fme");
    expect(call.headers).toBeUndefined();
    expect(call.body).toEqual([
      { key: "user-1", values: { name: "Ada", company: "Acme" } },
      { key: "user-2", values: { name: "Grace" } },
    ]);
    expect(call.body).not.toHaveProperty("orgIdentifier");
    expect(call.body).not.toHaveProperty("projectIdentifier");
  });

  it("rejects raw identity array bodies outside the public object contract", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ ok: true });
    const client = makeClient(mockRequest);
    const body = [{ key: "user-1", values: { name: "Ada" } }];

    await expect(
      registry.dispatch(client, "fme_identity", "create", {
        traffic_type_id: "tt-user",
        environment_id: "env-prod",
        body,
      }),
    ).rejects.toThrow("fme_identity create requires body.items with at least one identity");

    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("fails before request construction when no identities are provided", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ ok: true });
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_identity", "create", {
        traffic_type_id: "tt-user",
        environment_id: "env-prod",
        body: { items: [] },
      }),
    ).rejects.toThrow("fme_identity create requires body.items with at least one identity");

    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("opts out of body scope injection", () => {
    expect(getOperation("fme_identity", "create").skipScopeBodyInjection).toBe(true);
  });
});

describe("fme_segment_keys update", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("uploads a raw key array and omits metadata-only comment", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ ok: true });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment_keys", "update", {
      environment_id: "env-prod",
      segment_name: "beta_users",
      body: {
        add: ["user-1", "user-2"],
        comment: "metadata only",
      },
    });

    const call = firstRequest(mockRequest);
    expect(call.method).toBe("PUT");
    expect(call.path).toBe("/internal/api/v2/segments/env-prod/beta_users/upload");
    expect(call.body).toEqual(["user-1", "user-2"]);
    expect(call.body).not.toHaveProperty("comment");
    expect(call.body).not.toHaveProperty("orgIdentifier");
    expect(call.body).not.toHaveProperty("projectIdentifier");
  });

  it("fails before request construction when no keys are provided", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ ok: true });
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment_keys", "update", {
        environment_id: "env-prod",
        segment_name: "beta_users",
        body: { add: [] },
      }),
    ).rejects.toThrow("fme_segment_keys update requires body.add with at least one key");

    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("rejects undocumented body.keys alias", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ ok: true });
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment_keys", "update", {
        environment_id: "env-prod",
        segment_name: "beta_users",
        body: { keys: ["user-1"] },
      }),
    ).rejects.toThrow("fme_segment_keys update requires body.add with at least one key");

    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("fails before request construction when body is omitted", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ ok: true });
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment_keys", "update", {
        environment_id: "env-prod",
        segment_name: "beta_users",
      }),
    ).rejects.toThrow("fme_segment_keys update requires body.add with at least one key");

    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("opts out of body scope injection", () => {
    expect(getOperation("fme_segment_keys", "update").skipScopeBodyInjection).toBe(true);
  });
});

describe("fme_environment dual-mode routing", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("new mode: list routes to /fme/api/v4/environments", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_environment", "list", {
      org_id: "o1",
      project_id: "p1",
    });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/environments");
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
    });
    expect(req.params?.orgIdentifier).toBeUndefined();
    expect(req.params?.projectIdentifier).toBeUndefined();
  });

  it("legacy mode: list routes to /internal/api/v2/environments/ws/{wsId}", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_environment", "list", {
      workspace_id: "ws1",
    });

    expect(firstRequest(mockRequest).path).toBe("/internal/api/v2/environments/ws/ws1");
  });

  it("native list forwards offset and limit as query params", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_environment", "list", {
      org_id: "o1",
      project_id: "p1",
      offset: 10,
      limit: 25,
    });

    expect(firstRequest(mockRequest).params).toMatchObject({ offset: 10, limit: 25 });
  });

  it("native list maps harness_list size onto Java limit", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_environment", "list", {
      org_id: "o1",
      project_id: "p1",
      size: 20,
    });

    expect(firstRequest(mockRequest).params).toMatchObject({ limit: 20 });
  });

  it("native list promotes totalCount to total and data to items", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      data: [{ id: "env1", name: "prod" }],
      limit: 100,
      offset: 0,
      totalCount: 3,
    });
    const client = makeClient(mockRequest);

    const result = await registry.dispatch(client, "fme_environment", "list", {
      org_id: "o1",
      project_id: "p1",
    });

    expect(result).toEqual({
      items: [{ id: "env1", name: "prod" }],
      total: 3,
    });
  });

  it("legacy list leaves objects envelopes unchanged", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      objects: [{ id: "env1", name: "prod" }],
      offset: 0,
      limit: 20,
    });
    const client = makeClient(mockRequest);

    const result = await registry.dispatch(client, "fme_environment", "list", {
      workspace_id: "ws1",
    });

    expect(result).toEqual({
      objects: [{ id: "env1", name: "prod" }],
      offset: 0,
      limit: 20,
    });
  });
});

describe("fme_traffic_type and fme_rollout_status dual-mode list", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it.each(["fme_traffic_type", "fme_rollout_status"] as const)(
    "%s descriptions stay tool-facing (no HTTP paths or list-only restatement)",
    (resourceType) => {
      const resource = findResource(resourceType);
      const listDescription = resource.operations.list?.description ?? "";

      expect(resource.description).not.toMatch(/\/fme\/api\//);
      expect(resource.description).not.toMatch(/\/internal\/api\//);
      expect(resource.description).not.toMatch(/List-only/i);
      expect(resource.description).not.toMatch(/Native items/i);
      expect(resource.description).not.toMatch(/Native results/i);
      expect(resource.description).not.toMatch(/displayAttributeId/);
      expect(listDescription).not.toMatch(/\/fme\/api\//);
      expect(listDescription).not.toMatch(/\/internal\/api\//);
      expect(listDescription).not.toMatch(/Native results/i);
      expect(resource.description).toMatch(/org_id\+project_id/);
      expect(resource.description).toMatch(/workspace_id/);
    },
  );

  it.each([
    ["fme_traffic_type", "/fme/api/v4/traffic-types", "/internal/api/v2/trafficTypes/ws/ws1"],
    ["fme_rollout_status", "/fme/api/v4/rollout-statuses", "/internal/api/v2/rolloutStatuses/ws/ws1"],
  ] as const)("%s: native list uses v4 path and FME scope params", async (resourceType, nativePath, _legacyPath) => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, resourceType, "list", { org_id: "o1", project_id: "p1" });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe(nativePath);
    expect(req.product).toBeUndefined();
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
    });
    expect(req.params?.orgIdentifier).toBeUndefined();
    expect(req.params?.projectIdentifier).toBeUndefined();
  });

  it.each([
    ["fme_traffic_type", "/internal/api/v2/trafficTypes/ws/ws1"],
    ["fme_rollout_status", "/internal/api/v2/rolloutStatuses/ws/ws1"],
  ] as const)("%s: legacy list keeps Split Admin path", async (resourceType, legacyPath) => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, resourceType, "list", { workspace_id: "ws1" });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe(legacyPath);
    expect(req.product).toBe("fme");
  });

  it("native list forwards offset and limit as query params", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_traffic_type", "list", {
      org_id: "o1",
      project_id: "p1",
      offset: 10,
      limit: 25,
    });

    expect(firstRequest(mockRequest).params).toMatchObject({ offset: 10, limit: 25 });
  });

  it("native list maps harness_list size onto Java limit", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_rollout_status", "list", {
      org_id: "o1",
      project_id: "p1",
      size: 20,
    });

    expect(firstRequest(mockRequest).params).toMatchObject({ limit: 20 });
  });

  it("native list prefers explicit limit over size", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_traffic_type", "list", {
      org_id: "o1",
      project_id: "p1",
      size: 20,
      limit: 5,
    });

    expect(firstRequest(mockRequest).params?.limit).toBe(5);
  });

  it("native list promotes totalCount to total and data to items", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      data: [{ type: "TRAFFIC_TYPE", id: "tt1", name: "user" }],
      limit: 100,
      offset: 0,
      totalCount: 3,
    });
    const client = makeClient(mockRequest);

    const result = await registry.dispatch(client, "fme_traffic_type", "list", {
      org_id: "o1",
      project_id: "p1",
    });

    expect(result).toEqual({
      items: [{ type: "TRAFFIC_TYPE", id: "tt1", name: "user" }],
      total: 3,
    });
  });

  it("rejects mixed workspace_id and org/project", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_rollout_status", "list", {
        workspace_id: "ws1",
        org_id: "o1",
        project_id: "p1",
      }),
    ).rejects.toThrow("fme_rollout_status: pass either workspace_id (deprecated) OR org_id+project_id, not both.");
    expect(mockRequest).not.toHaveBeenCalled();
  });
});

describe("fme_standard_segment — legacy only, Harness-native rejected in favor of fme_segment", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it.each(["list", "get"])("new mode: %s is rejected — use fme_segment instead", async (operation) => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_standard_segment", operation as any, {
        org_id: "o1",
        project_id: "p1",
        segment_name: "seg1",
      }),
    ).rejects.toThrow(/Harness-native.*not supported.*use fme_segment instead/i);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("legacy mode: list routes to /internal/api/v2/segments/ws/{wsId}", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_standard_segment", "list", {
      workspace_id: "ws1",
    });

    expect(firstRequest(mockRequest).path).toBe("/internal/api/v2/segments/ws/ws1");
  });

  it("legacy mode: get routes to /internal/api/v2/segments/ws/{wsId}/{segment_name}", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_standard_segment", "get", {
      workspace_id: "ws1",
      segment_name: "seg1",
    });

    expect(firstRequest(mockRequest).path).toBe("/internal/api/v2/segments/ws/ws1/seg1");
  });
});

describe("fme_rule_based_segment — legacy only, Harness-native rejected in favor of fme_segment", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it.each(["list", "get", "delete", "create"])("new mode: %s is rejected — use fme_segment instead", async (operation) => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_rule_based_segment", operation as any, {
        org_id: "o1",
        project_id: "p1",
        segment_name: "seg1",
        traffic_type_id: "tt1",
        body: { name: "x" },
      }),
    ).rejects.toThrow(/Harness-native.*not supported.*use fme_segment instead/i);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("legacy mode: list routes to /internal/api/v2/rule-based-segments/ws/{wsId}", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_rule_based_segment", "list", {
      workspace_id: "ws1",
    });

    expect(firstRequest(mockRequest).path).toBe("/internal/api/v2/rule-based-segments/ws/ws1");
  });

  it("legacy mode: get routes to /internal/api/v2/rule-based-segments/ws/{wsId}/{segment_name}", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_rule_based_segment", "get", {
      workspace_id: "ws1",
      segment_name: "seg1",
    });

    expect(firstRequest(mockRequest).path).toBe("/internal/api/v2/rule-based-segments/ws/ws1/seg1");
  });

  it("legacy mode: delete routes to /internal/api/v2/rule-based-segments/ws/{wsId}/{segment_name}", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_rule_based_segment", "delete", {
      workspace_id: "ws1",
      segment_name: "seg1",
    });

    expect(firstRequest(mockRequest).path).toBe("/internal/api/v2/rule-based-segments/ws/ws1/seg1");
  });
});

describe("fme_segment", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("list: routes /fme/api/v4/segments org_id+project_id with segment_type", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment", "list", {
      org_id: "o1",
      project_id: "p1",
      segment_type: "STANDARD",
    });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/segments");
    expect(req.product).toBeUndefined();
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
      segment_type: "STANDARD",
    });
    expect(req.params?.orgIdentifier).toBeUndefined();
    expect(req.params?.projectIdentifier).toBeUndefined();
  });

  it("list: promotes v4 data/totalCount to items/total and maps size to limit", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      data: [{ id: "seg-1", name: "beta", segmentType: "STANDARD", trafficType: { id: "tt-user", name: "user" } }],
      totalCount: 25,
      offset: 0,
      limit: 10,
    });
    const client = makeClient(mockRequest);

    const out = (await registry.dispatch(client, "fme_segment", "list", {
      org_id: "o1",
      project_id: "p1",
      segment_type: "STANDARD",
      size: 10,
    })) as { items: Array<Record<string, unknown>>; total: number; data?: unknown };

    expect(firstRequest(mockRequest).params).toMatchObject({ limit: 10 });
    expect(out.total).toBe(25);
    expect(out.items).toHaveLength(1);
    expect(out.data).toBeUndefined();
  });

  it("list: canonicalizes lowercase segment_type to STANDARD", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment", "list", {
      org_id: "o1",
      project_id: "p1",
      segment_type: "standard",
    });

    expect(firstRequest(mockRequest).params).toMatchObject({ segment_type: "STANDARD" });
  });

  it("list: canonicalizes lowercase status to ACTIVE", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment", "list", {
      org_id: "o1",
      project_id: "p1",
      segment_type: "STANDARD",
      status: "active",
    });

    expect(firstRequest(mockRequest).params).toMatchObject({ status: "ACTIVE" });
  });

  it("list: rejects an invalid status without HTTP", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment", "list", {
        org_id: "o1",
        project_id: "p1",
        segment_type: "STANDARD",
        status: "not_a_status",
      }),
    ).rejects.toThrow(/invalid status 'not_a_status'/i);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("list: rejects an invalid segment_type without HTTP", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment", "list", {
        org_id: "o1",
        project_id: "p1",
        segment_type: "not_a_kind",
      }),
    ).rejects.toThrow(/invalid segment_type 'not_a_kind'/i);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("list: throws when segment_type is missing and does not call the API", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment", "list", {
        org_id: "o1",
        project_id: "p1",
      }),
    ).rejects.toThrow(/Missing required filter.*segment_type/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("list: throws when org_id missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment", "list", {
        project_id: "p1",
        segment_type: "STANDARD",
      }),
    ).rejects.toThrow("fme_segment: org_id and project_id are required (account is taken from config).");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("get: routes to /fme/api/v4/segments/{segment_name} with segment_type", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment", "get", {
      org_id: "o1",
      project_id: "p1",
      segment_name: "seg1",
      segment_type: "STANDARD",
    });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/segments/seg1");
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
      segment_type: "STANDARD",
    });
  });

  it.each(["get", "update", "delete"] as const)(
    "%s: rejects an invalid segment_type without HTTP",
    async (operation) => {
      const mockRequest = vi.fn().mockResolvedValue({});
      const client = makeClient(mockRequest);

      await expect(
        registry.dispatch(client, "fme_segment", operation, {
          org_id: "o1",
          project_id: "p1",
          segment_name: "seg1",
          segment_type: "not_a_kind",
          body: operation === "update" ? { description: "x" } : undefined,
        }),
      ).rejects.toThrow(/invalid segment_type 'not_a_kind'/i);
      expect(mockRequest).not.toHaveBeenCalled();
    },
  );

  it("get: throws when segment_type is missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment", "get", {
        org_id: "o1",
        project_id: "p1",
        segment_name: "seg1",
      }),
    ).rejects.toThrow(/segment_type/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("get: throws when segment_name missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment", "get", {
        org_id: "o1",
        project_id: "p1",
        segment_type: "STANDARD",
      }),
    ).rejects.toThrow(/segment_name/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("delete: routes to /fme/api/v4/segments/{segment_name} with segment_type", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment", "delete", {
      org_id: "o1",
      project_id: "p1",
      segment_name: "seg1",
      segment_type: "STANDARD",
    });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/segments/seg1");
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
      segment_type: "STANDARD",
    });
  });

  it("delete: throws when segment_type is missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment", "delete", {
        org_id: "o1",
        project_id: "p1",
        segment_name: "seg1",
      }),
    ).rejects.toThrow(/segment_type/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("delete: throws when segment_name missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment", "delete", {
        org_id: "o1",
        project_id: "p1",
        segment_type: "STANDARD",
      }),
    ).rejects.toThrow(/segment_name/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("create: routes to the Harness-native segments path with the confirmed v4 body shape", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment", "create", {
      org_id: "o1",
      project_id: "p1",
      body: { name: "x", segmentType: "STANDARD", trafficType: "user", tags: ["a"] },
    });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/segments");
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
    });
    expect(req.body).toEqual({
      name: "x",
      trafficType: "user",
      segmentType: "STANDARD",
      tags: [{ name: "a" }],
    });
    expect(req.body).not.toHaveProperty("type");
  });

  it("create: primary path sends segmentType STANDARD and omits type", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment", "create", {
      org_id: "o1",
      project_id: "p1",
      body: { name: "x", trafficType: "user", segmentType: "STANDARD", tags: ["a"] },
    });

    const body = firstRequest(mockRequest).body as Record<string, unknown>;
    expect(body).toEqual({
      name: "x",
      trafficType: "user",
      segmentType: "STANDARD",
      tags: [{ name: "a" }],
    });
    expect(body).not.toHaveProperty("type");
  });

  it("create: body.type alone is not accepted — segmentType is required", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment", "create", {
        org_id: "o1",
        project_id: "p1",
        body: { name: "x", type: "bogus", trafficType: "user" },
      }),
    ).rejects.toThrow(/segmentType is required/i);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("create: case-canonicalizes lowercase segmentType to STANDARD", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment", "create", {
      org_id: "o1",
      project_id: "p1",
      body: { name: "x", trafficType: "user", segmentType: "standard" },
    });

    expect(firstRequest(mockRequest).body).toMatchObject({ segmentType: "STANDARD" });
  });

  it("create: rejects an invalid segmentType value without HTTP", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment", "create", {
        org_id: "o1",
        project_id: "p1",
        body: { name: "x", trafficType: "user", segmentType: "bogus" },
      }),
    ).rejects.toThrow(/invalid segmentType 'bogus'/i);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("create: missing segmentType throws before HTTP", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment", "create", {
        org_id: "o1",
        project_id: "p1",
        body: { name: "x", trafficType: "user" },
      }),
    ).rejects.toThrow(/segmentType/i);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("create: body.traffic_type alone is not accepted — trafficType is required", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment", "create", {
        org_id: "o1",
        project_id: "p1",
        body: { name: "x", traffic_type: "user", segmentType: "STANDARD" },
      }),
    ).rejects.toThrow(/trafficType/i);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("create: extra body.type is omitted from the wire body", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment", "create", {
      org_id: "o1",
      project_id: "p1",
      body: { name: "x", trafficType: "user", segmentType: "STANDARD", type: "standard" },
    });

    const body = firstRequest(mockRequest).body as Record<string, unknown>;
    expect(body).toEqual({ name: "x", trafficType: "user", segmentType: "STANDARD" });
    expect(body).not.toHaveProperty("type");
  });

  it("create: missing trafficType surfaces as a missing-required-field error", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment", "create", {
        org_id: "o1",
        project_id: "p1",
        body: { name: "x", segmentType: "STANDARD" },
      }),
    ).rejects.toThrow(/trafficType/i);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("create: rejects missing org_id/project_id before making a request", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment", "create", {
        body: { name: "x", trafficType: "user", segmentType: "STANDARD" },
      }),
    ).rejects.toThrow(/org_id and project_id are required/i);
    expect(mockRequest).not.toHaveBeenCalled();
  });
});

describe("FME new-mode (NYI) resources", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it.each([
    ["list", { workspace_id: "ws1", environment_id: "e1" }],
    ["update", { workspace_id: "ws1", segment_name: "seg1", environment_id: "e1", body: {} }],
  ] as [string, Record<string, unknown>][])(
    "fme_rule_based_segment_definition.%s: legacy mode still works, new mode rejected — use fme_segment_definition instead",
    async (operation, legacyInput) => {
      const mockRequest = vi.fn().mockResolvedValue({});
      const client = makeClient(mockRequest);

      await registry.dispatch(client, "fme_rule_based_segment_definition", operation as any, legacyInput);
      expect(mockRequest).toHaveBeenCalledTimes(1);

      const newModeInput = { ...legacyInput, workspace_id: undefined, org_id: "o1", project_id: "p1" };
      await expect(
        registry.dispatch(client, "fme_rule_based_segment_definition", operation as any, newModeInput),
      ).rejects.toThrow(/Harness-native.*not supported on this deprecated resource/i);
    },
  );

  it.each([
    ["enable", { workspace_id: "ws1", environment_id: "e1", segment_name: "seg1" }],
    ["disable", { workspace_id: "ws1", environment_id: "e1", segment_name: "seg1" }],
    [
      "change_request",
      {
        workspace_id: "ws1",
        environment_id: "e1",
        title: "t",
        operationType: "UPDATE",
        ruleBasedSegment: { title: "seg" },
      },
    ],
  ] as [string, Record<string, unknown>][])(
    "fme_rule_based_segment_definition.%s action: legacy mode still works, new mode rejected — use fme_segment_definition instead",
    async (action, legacyInput) => {
      const mockRequest = vi.fn().mockResolvedValue({});
      const client = makeClient(mockRequest);

      await registry.dispatchExecute(client, "fme_rule_based_segment_definition", action, legacyInput);
      expect(mockRequest).toHaveBeenCalledTimes(1);

      const newModeInput = { ...legacyInput, workspace_id: undefined, org_id: "o1", project_id: "p1" };
      await expect(
        registry.dispatchExecute(client, "fme_rule_based_segment_definition", action, newModeInput),
      ).rejects.toThrow(/Harness-native.*not supported on this deprecated resource/i);
    },
  );
});

describe("fme_workspace permissive resolver", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("legacy mode: list with zero identifiers still works and logs a deprecation warning", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_workspace", "list", {});

    expect(firstRequest(mockRequest).path).toBe("/internal/api/v2/workspaces");
    expect(spy).toHaveBeenCalledWith(expect.stringContaining("[DEPRECATION] fme_workspace"));
    spy.mockRestore();
  });

  it("org_id+project_id throws a dedicated no-equivalent error, not the generic NYI message", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_workspace", "list", { org_id: "o1", project_id: "p1" }),
    ).rejects.toThrow(/no Harness-native equivalent/i);
  });
});

describe("fme_identity permissive mode-selector", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("legacy mode (current traffic_type_id/environment_id contract) still works for create", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ ok: true });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_identity", "create", {
      traffic_type_id: "tt-user",
      environment_id: "env-prod",
      body: { items: [{ key: "user-1", values: { name: "Ada" } }] },
    });

    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(firstRequest(mockRequest).path).toBe("/internal/api/v2/trafficTypes/tt-user/environments/env-prod/identities");
  });

  it("org_id+project_id throws not-yet-implemented for create", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_identity", "create", {
        traffic_type_id: "tt-user",
        environment_id: "env-prod",
        org_id: "o1",
        project_id: "p1",
        body: { items: [{ key: "user-1", values: { name: "Ada" } }] },
      }),
    ).rejects.toThrow(/not yet implemented/i);
  });

  it("legacy mode still works for update", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ ok: true });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_identity", "update", {
      traffic_type_id: "tt-user",
      environment_id: "env-prod",
      key: "user-1",
      body: { values: { name: "Ada" } },
    });

    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(firstRequest(mockRequest).path).toBe(
      "/internal/api/v2/trafficTypes/tt-user/environments/env-prod/identities/user-1",
    );
  });

  it("org_id+project_id throws not-yet-implemented for update", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_identity", "update", {
        traffic_type_id: "tt-user",
        environment_id: "env-prod",
        key: "user-1",
        org_id: "o1",
        project_id: "p1",
        body: { values: { name: "Ada" } },
      }),
    ).rejects.toThrow(/not yet implemented/i);
  });
});

describe("fme_segment_keys permissive mode-selector", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("legacy mode (current environment_id/segment_name contract) still works for list", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment_keys", "list", {
      environment_id: "env-prod",
      segment_name: "beta_users",
    });

    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(firstRequest(mockRequest).path).toBe("/internal/api/v2/segments/env-prod/beta_users/keys");
  });

  it("org_id+project_id throws error pointing to fme_segment_definition for list", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment_keys", "list", {
        environment_id: "env-prod",
        segment_name: "beta_users",
        org_id: "o1",
        project_id: "p1",
      }),
    ).rejects.toThrow(/not supported.*fme_segment_definition.*list_keys/i);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("legacy mode still works for update", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment_keys", "update", {
      environment_id: "env-prod",
      segment_name: "beta_users",
      body: { add: ["user-1"] },
    });

    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(firstRequest(mockRequest).path).toBe("/internal/api/v2/segments/env-prod/beta_users/upload");
  });

  it("org_id+project_id throws error pointing to fme_segment_definition for update", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment_keys", "update", {
        environment_id: "env-prod",
        segment_name: "beta_users",
        org_id: "o1",
        project_id: "p1",
        body: { add: ["user-1"] },
      }),
    ).rejects.toThrow(/not supported.*fme_segment_definition.*add_keys.*remove_keys/i);
    expect(mockRequest).not.toHaveBeenCalled();
  });
});

describe("FME required identifier validation", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("fme_feature_flag get rejects a missing feature_flag_name before any request", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_feature_flag", "get", { workspace_id: "ws1" }),
    ).rejects.toThrow('fme_feature_flag: "feature_flag_name" is required.');
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("fme_feature_flag delete rejects a missing feature_flag_name instead of sending a trailing-slash path", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_feature_flag", "delete", { workspace_id: "ws1" }),
    ).rejects.toThrow('fme_feature_flag: "feature_flag_name" is required.');
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("fme_feature_flag get rejects a missing feature_flag_name in Harness-native mode too", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_feature_flag", "get", { org_id: "o1", project_id: "p1" }),
    ).rejects.toThrow('fme_feature_flag: "feature_flag_name" is required.');
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("fme_rule_based_segment get rejects a missing segment_name", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_rule_based_segment", "get", { workspace_id: "ws1" }),
    ).rejects.toThrow('fme_rule_based_segment: "segment_name" is required.');
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("fme_rule_based_segment delete rejects an empty segment_name", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_rule_based_segment", "delete", { workspace_id: "ws1", segment_name: "" }),
    ).rejects.toThrow('fme_rule_based_segment: "segment_name" is required.');
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("fme_standard_segment get rejects a missing segment_name", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_standard_segment", "get", { workspace_id: "ws1" }),
    ).rejects.toThrow('fme_standard_segment: "segment_name" is required.');
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("fme_feature_flag kill rejects a missing environment_id", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatchExecute(client, "fme_feature_flag", "kill", { workspace_id: "ws1", feature_flag_name: "my_flag" }),
    ).rejects.toThrow('fme_feature_flag: "environment_id" is required.');
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("fme_identity update rejects a missing key", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_identity", "update", {
        traffic_type_id: "tt-user",
        environment_id: "env-prod",
        body: { values: { name: "Ada" } },
      }),
    ).rejects.toThrow('fme_identity: "key" is required.');
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("fme_segment_keys update rejects a missing segment_name", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment_keys", "update", {
        environment_id: "env-prod",
        body: { add: ["user-1"] },
      }),
    ).rejects.toThrow('fme_segment_keys: "segment_name" is required.');
    expect(mockRequest).not.toHaveBeenCalled();
  });
});

describe("FME permissive mode-selector partial scope pairs", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("fme_identity create rejects a lone org_id instead of leaking orgIdentifier onto the legacy call", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_identity", "create", {
        traffic_type_id: "tt-user",
        environment_id: "env-prod",
        org_id: "o1",
        body: { items: [{ key: "user-1", values: { name: "Ada" } }] },
      }),
    ).rejects.toThrow("fme_identity.create: project_id is required when org_id is provided.");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("fme_identity create rejects a lone project_id", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_identity", "create", {
        traffic_type_id: "tt-user",
        environment_id: "env-prod",
        project_id: "p1",
        body: { items: [{ key: "user-1", values: { name: "Ada" } }] },
      }),
    ).rejects.toThrow("fme_identity.create: org_id is required when project_id is provided.");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("fme_segment_keys list rejects a lone org_id", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment_keys", "list", {
        environment_id: "env-prod",
        segment_name: "beta_users",
        org_id: "o1",
      }),
    ).rejects.toThrow("fme_segment_keys.list: project_id is required when org_id is provided.");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("fme_rule_based_segment_definition enable rejects a lone org_id", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatchExecute(client, "fme_rule_based_segment_definition", "enable", {
        environment_id: "env-prod",
        segment_name: "beta_users",
        org_id: "o1",
      }),
    ).rejects.toThrow("fme_rule_based_segment_definition.enable: project_id is required when org_id is provided.");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("fme_workspace list rejects a lone org_id", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_workspace", "list", { org_id: "o1" }),
    ).rejects.toThrow("fme_workspace.list: project_id is required when org_id is provided.");
    expect(mockRequest).not.toHaveBeenCalled();
  });
});

describe("fme_segment_definition", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("list: routes to /fme/api/v4/segment-definitions with account_id/organization_identifier/project_identifier/environment_id params", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment_definition", "list", {
      org_id: "o1",
      project_id: "p1",
      environment_id: "e1",
    });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/segment-definitions");
    expect(req.product).toBeUndefined();
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
      environment_id: "e1",
    });
  });

  it("list: promotes v4 data/totalCount to items/total and maps size to limit", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      data: [{ id: "sd-1", segment: { name: "beta" }, environment: { id: "e1", name: "Prod" }, status: "ACTIVE" }],
      totalCount: 18,
      offset: 5,
      limit: 5,
    });
    const client = makeClient(mockRequest);

    const out = (await registry.dispatch(client, "fme_segment_definition", "list", {
      org_id: "o1",
      project_id: "p1",
      environment_id: "e1",
      offset: 5,
      size: 5,
    })) as { items: Array<Record<string, unknown>>; total: number; data?: unknown };

    expect(firstRequest(mockRequest).params).toMatchObject({ offset: 5, limit: 5 });
    expect(out.total).toBe(18);
    expect(out.items).toHaveLength(1);
    expect(out.data).toBeUndefined();
  });

  it("list: rejects an invalid status without HTTP", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment_definition", "list", {
        org_id: "o1",
        project_id: "p1",
        environment_id: "e1",
        status: "bogus",
      }),
    ).rejects.toThrow(/invalid status 'bogus'/i);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("list: throws when org_id/project_id missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment_definition", "list", { environment_id: "e1" }),
    ).rejects.toThrow("fme_segment_definition: org_id and project_id are required (account is taken from config).");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("get: routes to /fme/api/v4/segment-definitions/{segment_name}", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment_definition", "get", {
      org_id: "o1",
      project_id: "p1",
      environment_id: "e1",
      segment_name: "seg1",
    });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/segment-definitions/seg1");
    expect(req.params).toMatchObject({ environment_id: "e1" });
  });

  it("get: throws when segment_name missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_segment_definition", "get", { org_id: "o1", project_id: "p1", environment_id: "e1" }),
    ).rejects.toThrow(/segment_name/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("create: POSTs to /fme/api/v4/segment-definitions/{segment_name} with description body", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment_definition", "create", {
      org_id: "o1",
      project_id: "p1",
      environment_id: "e1",
      segment_name: "seg1",
      body: { description: "beta users" },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/fme/api/v4/segment-definitions/seg1");
    expect(req.body).toEqual({ description: "beta users" });
  });

  it("update: PATCHes with merge-patch content type and only the description field", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment_definition", "update", {
      org_id: "o1",
      project_id: "p1",
      environment_id: "e1",
      segment_name: "seg1",
      body: { description: null },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("PATCH");
    expect(req.path).toBe("/fme/api/v4/segment-definitions/seg1");
    expect(req.headers).toMatchObject({ "Content-Type": "application/merge-patch+json" });
    expect(req.body).toEqual({ description: null });
  });

  it("delete: routes to /fme/api/v4/segment-definitions/{segment_name}", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment_definition", "delete", {
      org_id: "o1",
      project_id: "p1",
      environment_id: "e1",
      segment_name: "seg1",
    });

    expect(firstRequest(mockRequest).path).toBe("/fme/api/v4/segment-definitions/seg1");
  });

  it("has no enable/disable/change_request execute actions", () => {
    const resource = findResource("fme_segment_definition");
    expect(resource.executeActions).not.toHaveProperty("enable");
    expect(resource.executeActions).not.toHaveProperty("disable");
    expect(resource.executeActions).not.toHaveProperty("change_request");
    expect(resource.executeActions).toHaveProperty("list_keys");
    expect(resource.executeActions).toHaveProperty("add_keys");
    expect(resource.executeActions).toHaveProperty("remove_keys");
  });

  describe("segment_type (RULE_BASED)", () => {
    const base = { org_id: "o1", project_id: "p1", environment_id: "e1", segment_name: "seg1" };

    async function run(op: "get" | "create" | "update" | "delete", extra: Record<string, unknown> = {}) {
      const mockRequest = vi.fn().mockResolvedValue({});
      await registry.dispatch(makeClient(mockRequest), "fme_segment_definition", op, { ...base, ...extra });
      return firstRequest(mockRequest);
    }

    it("omits segment_type from the query when not provided", async () => {
      for (const op of ["get", "create", "update", "delete"] as const) {
        const req = await run(op);
        expect(req.params).not.toHaveProperty("segment_type");
      }
    });

    it.each(["get", "create", "update", "delete"] as const)("%s sends segment_type=RULE_BASED (case-insensitive)", async (op) => {
      const req = await run(op, { segment_type: "rule_based" });
      expect(req.path).toBe("/fme/api/v4/segment-definitions/seg1");
      expect(req.params).toMatchObject({ segment_type: "RULE_BASED", environment_id: "e1" });
    });

    it("update passes rules, excludedKeys, excludedSegments, title and comment as merge-patch", async () => {
      const rules = [{ combiner: "AND", matchers: [{ type: "IN_SEGMENT", string: "eligible" }] }];
      const excludedSegments = [{ name: "holdout", type: "STANDARD" }];
      const req = await run("update", {
        segment_type: "RULE_BASED",
        body: { rules, excludedKeys: ["k1"], excludedSegments, title: "t", comment: "c" },
      });
      expect(req.method).toBe("PATCH");
      expect(req.headers).toMatchObject({ "Content-Type": "application/merge-patch+json" });
      expect(req.body).toEqual({ rules, excludedKeys: ["k1"], excludedSegments, title: "t", comment: "c" });
    });

    it("update forwards [] to clear a list and omits unset fields", async () => {
      const req = await run("update", { segment_type: "RULE_BASED", body: { excludedKeys: [] } });
      expect(req.body).toEqual({ excludedKeys: [] });
    });

    it("update on STANDARD still sends description plus title/comment", async () => {
      const req = await run("update", { body: { description: null, title: "t", comment: "c" } });
      expect(req.body).toEqual({ description: null, title: "t", comment: "c" });
    });

    it("create RULE_BASED sends only title/comment", async () => {
      const req = await run("create", { segment_type: "RULE_BASED", body: { title: "t", comment: "c" } });
      expect(req.body).toEqual({ title: "t", comment: "c" });
    });

    it("delete RULE_BASED still sends title/comment", async () => {
      const req = await run("delete", { segment_type: "RULE_BASED", body: { title: "t", comment: "c" } });
      expect(req.body).toEqual({ title: "t", comment: "c" });
    });

    it.each(["LARGE", "bogus"])("rejects segment_type %s", async (segment_type) => {
      await expect(run("get", { segment_type })).rejects.toThrow(/invalid segment_type/);
    });

    it("rejects null arrays", async () => {
      await expect(run("update", { segment_type: "RULE_BASED", body: { rules: null } })).rejects.toThrow(/must be an array/);
    });

    it("rejects an IN_SPLIT matcher", async () => {
      await expect(
        run("update", {
          segment_type: "RULE_BASED",
          body: { rules: [{ matchers: [{ type: "IN_SPLIT", string: "f", treatments: ["on"] }] }] },
        }),
      ).rejects.toThrow(/IN_SPLIT/);
    });

    it("rejects a rule without matchers", async () => {
      await expect(
        run("update", { segment_type: "RULE_BASED", body: { rules: [{ combiner: "AND" }] } }),
      ).rejects.toThrow(/matchers/);
    });

    it("rejects a malformed excludedSegments entry", async () => {
      await expect(
        run("update", { segment_type: "RULE_BASED", body: { excludedSegments: [{ name: "x" }] } }),
      ).rejects.toThrow(/excludedSegments/);
    });

    it("normalizes excludedSegments type to uppercase", async () => {
      const req = await run("update", {
        segment_type: "RULE_BASED",
        body: { excludedSegments: [{ name: "holdout", type: "standard" }] },
      });
      expect(req.body).toEqual({ excludedSegments: [{ name: "holdout", type: "STANDARD" }] });
    });

    it("rejects rule-based fields on a STANDARD update", async () => {
      await expect(run("update", { body: { rules: [] } })).rejects.toThrow(/segment_type=RULE_BASED/);
      await expect(run("update", { segment_type: "STANDARD", body: { excludedKeys: ["k"] } })).rejects.toThrow(/segment_type=RULE_BASED/);
    });

    it("rejects description on RULE_BASED update and create", async () => {
      await expect(run("update", { segment_type: "RULE_BASED", body: { description: "x" } })).rejects.toThrow(/description is not supported/);
      await expect(run("create", { segment_type: "RULE_BASED", body: { description: "x" } })).rejects.toThrow(/description is not supported/);
    });

    it.each([
      ["rules", [{ matchers: [{ type: "IN_SEGMENT", string: "eligible" }] }]],
      ["excludedKeys", ["k1"]],
      ["excludedSegments", [{ name: "holdout", type: "STANDARD" }]],
    ])("create rejects body.%s instead of dropping it", async (field, value) => {
      await expect(run("create", { segment_type: "RULE_BASED", body: { [field]: value } })).rejects.toThrow(
        new RegExp(`${field} cannot be set on create`),
      );
      await expect(run("create", { body: { [field]: value } })).rejects.toThrow(/cannot be set on create/);
    });

    it("create's error for a STANDARD request does not tell the caller to switch kinds", async () => {
      await expect(run("create", { body: { rules: [] } })).rejects.toThrow(/only apply to params\.segment_type=RULE_BASED/);
      await expect(run("create", { body: { rules: [] } })).rejects.not.toThrow(/then call update/);
      await expect(run("create", { segment_type: "RULE_BASED", body: { rules: [] } })).rejects.toThrow(/then call update/);
    });

    it("update and create are medium_write: update can replace or clear a whole list, create enables a live RULE_BASED definition", () => {
      const ops = findResource("fme_segment_definition").operations;
      expect(ops.update?.operationPolicy.risk).toBe("medium_write");
      expect(ops.create?.operationPolicy.risk).toBe("medium_write");
    });

    describe("approval prompt notes", () => {
      const op = (name: "create" | "update" | "delete") => findResource("fme_segment_definition").operations[name];
      const target = { segment_name: "seg1", environment_id: "e1" };

      it("delete names the segment, environment and type, and says RULE_BASED archives", () => {
        expect(resolveConfirmNote(op("delete"), { ...target, segment_type: "rule_based" })).toBe(
          'Archives the definition of RULE_BASED segment "seg1" in environment e1.',
        );
        expect(resolveConfirmNote(op("delete"), target)).toBe(
          'Deletes the definition of STANDARD segment "seg1" in environment e1. This cannot be undone.',
        );
      });

      it("update says which lists it replaces", () => {
        expect(
          resolveConfirmNote(op("update"), {
            ...target,
            segment_type: "RULE_BASED",
            body: { rules: [], excludedKeys: ["k"], title: "t" },
          }),
        ).toBe('Updates RULE_BASED segment "seg1" in environment e1. Replaces the entire existing rules, excludedKeys list (an empty array clears it).');
        expect(resolveConfirmNote(op("update"), { ...target, body: { description: "d" } })).toBe(
          'Updates STANDARD segment "seg1" in environment e1.',
        );
      });

      it("create names the target", () => {
        expect(resolveConfirmNote(op("create"), { ...target, segment_type: "RULE_BASED" })).toBe(
          'Creates the definition of RULE_BASED segment "seg1" in environment e1.',
        );
      });
    });

    describe("through the public harness_* tools", () => {
      const definition = {
        name: "seg1",
        type: "RULE_BASED",
        rules: [{ combiner: "AND", matchers: [{ type: "IN_SEGMENT", string: "eligible" }] }],
        excludedKeys: ["k1"],
        excludedSegments: [{ name: "holdout", type: "STANDARD" }],
      };
      const scope = { org_id: "o1", project_id: "p1" };

      it("harness_get with segment_type=RULE_BASED returns rules and exclusions", async () => {
        const mockRequest = vi.fn().mockResolvedValue(definition);
        const harnessGet = publicTool((server) => registerGetTool(server, registry, makeClient(mockRequest)));

        const result = await harnessGet({
          resource_type: "fme_segment_definition",
          resource_id: "e1",
          ...scope,
          params: { segment_name: "seg1", segment_type: "RULE_BASED" },
        });

        expect(result.isError).toBeUndefined();
        const req = firstRequest(mockRequest);
        expect(req.method).toBe("GET");
        expect(req.path).toBe("/fme/api/v4/segment-definitions/seg1");
        expect(req.params).toMatchObject({ segment_type: "RULE_BASED", environment_id: "e1" });
        expect(JSON.parse(result.content[0]!.text!)).toMatchObject({
          type: "RULE_BASED",
          rules: definition.rules,
          excludedKeys: ["k1"],
          excludedSegments: [{ name: "holdout", type: "STANDARD" }],
        });
      });

      it("harness_update sends the merge-patch with segment_type and returns the definition", async () => {
        const mockRequest = vi.fn().mockResolvedValue(definition);
        const harnessUpdate = publicTool((server) => registerUpdateTool(server, registry, makeClient(mockRequest), makeConfig()));
        const body = { rules: definition.rules, excludedKeys: ["k1"], title: "t", comment: "c" };

        const result = await harnessUpdate({
          resource_type: "fme_segment_definition",
          resource_id: "e1",
          ...scope,
          params: { segment_name: "seg1", segment_type: "RULE_BASED" },
          body,
        });

        expect(result.isError).toBeUndefined();
        const req = firstRequest(mockRequest);
        expect(req.method).toBe("PATCH");
        expect(req.path).toBe("/fme/api/v4/segment-definitions/seg1");
        expect(req.params).toMatchObject({ segment_type: "RULE_BASED", environment_id: "e1" });
        expect(req.headers).toMatchObject({ "Content-Type": "application/merge-patch+json" });
        expect(req.body).toEqual(body);
        expect(result.content[0]?.text).toContain("holdout");
      });

      it("harness_create for RULE_BASED sends only title/comment and a rejected rules body sends nothing", async () => {
        const mockRequest = vi.fn().mockResolvedValue({ name: "seg1", type: "RULE_BASED", rules: [], excludedKeys: [], excludedSegments: [] });
        const harnessCreate = publicTool((server) => registerCreateTool(server, registry, makeClient(mockRequest), makeConfig()));
        const args = {
          resource_type: "fme_segment_definition",
          ...scope,
          params: { segment_name: "seg1", environment_id: "e1", segment_type: "RULE_BASED" },
        };

        const ok = await harnessCreate({ ...args, body: { title: "t", comment: "c" } });
        expect(ok.isError).toBeUndefined();
        expect(firstRequest(mockRequest).body).toEqual({ title: "t", comment: "c" });
        expect(firstRequest(mockRequest).params).toMatchObject({ segment_type: "RULE_BASED" });

        mockRequest.mockClear();
        const rejected = await harnessCreate({ ...args, body: { excludedKeys: ["k1"] } });
        expect(rejected.isError).toBe(true);
        expect(rejected.content[0]?.text).toMatch(/excludedKeys cannot be set on create/);
        expect(mockRequest).not.toHaveBeenCalled();
      });

      it("harness_delete archives a RULE_BASED definition with segment_type on the query", async () => {
        const mockRequest = vi.fn().mockResolvedValue({});
        const harnessDelete = publicTool((server) => registerDeleteTool(server, registry, makeClient(mockRequest), makeConfig()));

        const result = await harnessDelete({
          resource_type: "fme_segment_definition",
          resource_id: "e1",
          ...scope,
          params: { segment_name: "seg1", segment_type: "RULE_BASED" },
          body: { title: "t" },
        });

        expect(result.isError).toBeUndefined();
        const req = firstRequest(mockRequest);
        expect(req.method).toBe("DELETE");
        expect(req.path).toBe("/fme/api/v4/segment-definitions/seg1");
        expect(req.params).toMatchObject({ segment_type: "RULE_BASED", environment_id: "e1" });
        expect(req.body).toEqual({ title: "t" });
      });
    });
  });
});

describe("FME title/comment on v4 writes", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  const deletes = [
    { resourceType: "fme_feature_flag", path: "/fme/api/v4/feature-flags/my_flag", ids: { feature_flag_name: "my_flag" } },
    {
      resourceType: "fme_feature_flag_definition",
      path: "/fme/api/v4/feature-flag-definitions/my_flag",
      ids: { feature_flag_name: "my_flag", environment_id: "e1" },
    },
    {
      resourceType: "fme_segment_definition",
      path: "/fme/api/v4/segment-definitions/seg1",
      ids: { segment_name: "seg1", environment_id: "e1" },
    },
    { resourceType: "fme_segment", path: "/fme/api/v4/segments/seg1", ids: { segment_name: "seg1", segment_type: "STANDARD" } },
    { resourceType: "fme_environment", path: "/fme/api/v4/environments/e1", ids: { environment_id: "e1" } },
  ];

  it.each(deletes)("$resourceType delete: declares title/comment in its bodySchema", ({ resourceType }) => {
    const fields = findResource(resourceType).operations.delete?.bodySchema?.fields.map((f) => f.name);
    expect(fields).toEqual(["comment", "title"]);
  });

  it.each(deletes)("$resourceType delete: sends params.body title/comment as the DELETE body", async ({ resourceType, path, ids }) => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, resourceType, "delete", {
      org_id: "o1",
      project_id: "p1",
      ...ids,
      body: { title: "Cleanup", comment: "Flag fully rolled out" },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("DELETE");
    expect(req.path).toBe(path);
    expect(req.body).toEqual({ title: "Cleanup", comment: "Flag fully rolled out" });
  });

  it.each(deletes)("$resourceType delete: sends only the fields provided", async ({ resourceType, ids }) => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, resourceType, "delete", { org_id: "o1", project_id: "p1", ...ids, body: { title: "Cleanup" } });

    expect(firstRequest(mockRequest).body).toEqual({ title: "Cleanup" });
  });

  it.each(deletes)("$resourceType delete: sends empty-string title/comment instead of dropping them", async ({ resourceType, ids }) => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, resourceType, "delete", { org_id: "o1", project_id: "p1", ...ids, body: { title: "", comment: "" } });

    expect(firstRequest(mockRequest).body).toEqual({ title: "", comment: "" });
  });

  it.each(deletes)("$resourceType delete: sends no body when none is given", async ({ resourceType, ids }) => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, resourceType, "delete", { org_id: "o1", project_id: "p1", ...ids });

    expect(firstRequest(mockRequest).body).toBeUndefined();
  });

  it.each(deletes)("$resourceType delete: ignores flat title/comment params", async ({ resourceType, ids }) => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, resourceType, "delete", {
      org_id: "o1",
      project_id: "p1",
      ...ids,
      title: "Cleanup",
      comment: "Flag fully rolled out",
    });

    expect(firstRequest(mockRequest).body).toBeUndefined();
  });

  it("fme_feature_flag legacy delete does not send a body", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_feature_flag", "delete", {
      workspace_id: "ws1",
      feature_flag_name: "my_flag",
      body: { title: "Cleanup", comment: "Flag fully rolled out" },
    });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/internal/api/v2/splits/ws/ws1/my_flag");
    expect(req.body).toBeUndefined();
  });

  it.each([
    ["fme_feature_flag", "update"],
    ["fme_segment_definition", "create"],
  ])("%s %s: declares title/comment in its bodySchema", (resourceType, operation) => {
    const op = findResource(resourceType).operations[operation as "update" | "create"];
    const fields = op?.bodySchema?.fields.map((f) => f.name);
    expect(fields).toContain("title");
    expect(fields).toContain("comment");
  });

  it("fme_feature_flag native update sends title/comment in the merge patch", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_feature_flag", "update", {
      org_id: "o1",
      project_id: "p1",
      feature_flag_name: "my_flag",
      body: { description: "new", title: "Retitle", comment: "why" },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("PATCH");
    expect(req.body).toEqual({ description: "new", comment: "why", title: "Retitle" });
  });

  it("fme_feature_flag native update omits title/comment when not provided", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_feature_flag", "update", {
      org_id: "o1",
      project_id: "p1",
      feature_flag_name: "my_flag",
      body: { description: "new" },
    });

    expect(firstRequest(mockRequest).body).toEqual({ description: "new" });
  });

  it("fme_feature_flag native update sends empty-string title/comment instead of dropping them", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_feature_flag", "update", {
      org_id: "o1",
      project_id: "p1",
      feature_flag_name: "my_flag",
      body: { description: "new", title: "", comment: "" },
    });

    expect(firstRequest(mockRequest).body).toEqual({ description: "new", comment: "", title: "" });
  });

  it("fme_feature_flag legacy update does not send title/comment", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_feature_flag", "update", {
      workspace_id: "ws1",
      feature_flag_name: "my_flag",
      body: { description: "new", title: "Retitle", comment: "why" },
    });

    expect(firstRequest(mockRequest).body).toEqual([{ op: "replace", path: "/description", value: "new" }]);
  });

  it("fme_segment_definition create sends title/comment with the description", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment_definition", "create", {
      org_id: "o1",
      project_id: "p1",
      environment_id: "e1",
      segment_name: "seg1",
      body: { description: "d", title: "Create", comment: "why" },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("POST");
    expect(req.body).toEqual({ description: "d", comment: "why", title: "Create" });
  });

  it("fme_segment_definition create sends empty-string title/comment instead of dropping them", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment_definition", "create", {
      org_id: "o1",
      project_id: "p1",
      environment_id: "e1",
      segment_name: "seg1",
      body: { title: "", comment: "" },
    });

    expect(firstRequest(mockRequest).body).toEqual({ comment: "", title: "" });
  });

  it("fme_segment_definition create still sends an empty body when none is given", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_segment_definition", "create", {
      org_id: "o1",
      project_id: "p1",
      environment_id: "e1",
      segment_name: "seg1",
    });

    expect(firstRequest(mockRequest).body).toEqual({});
  });
});

describe("fme_feature_flag deep link", () => {
  // A v4 FeatureFlag response: `id` is the flag UUID the UI's :splitId param expects.
  const flagPayload = {
    type: "FEATURE_FLAG",
    id: "0ab78cc0-5e72-11f1-a78d-62a1a48ed05e",
    name: "my_flag",
    trafficType: { id: "64bf1ba0-6e15-11f0-9751-56ca2eed5650", type: "TRAFFIC_TYPE", name: "user" },
  };

  const expectedLink =
    "https://app.harness.io/ng/account/test-account/module/fme/orgs/anotherorg/projects/projectA" +
    "/feature-flags/0ab78cc0-5e72-11f1-a78d-62a1a48ed05e";

  it("get: builds the flag detail URL from the flag UUID and the request scope", async () => {
    const registry = new Registry(makeConfig());
    const client = makeClient(vi.fn().mockResolvedValue({ ...flagPayload }));

    const result = (await registry.dispatch(client, "fme_feature_flag", "get", {
      org_id: "anotherorg",
      project_id: "projectA",
      feature_flag_name: "my_flag",
    })) as Record<string, unknown>;

    expect(result.openInHarness).toBe(expectedLink);
  });

  it("get: never emits the old settings-bound route or unresolved placeholders", async () => {
    const registry = new Registry(makeConfig());
    const client = makeClient(vi.fn().mockResolvedValue({ ...flagPayload }));

    const result = (await registry.dispatch(client, "fme_feature_flag", "get", {
      org_id: "anotherorg",
      project_id: "projectA",
      feature_flag_name: "my_flag",
    })) as Record<string, unknown>;

    const link = result.openInHarness as string;
    expect(link).not.toContain("setup/resources");
    expect(link).not.toContain("/splits/");
    expect(link).not.toMatch(/\{\w+\}/);
    // Scope must survive: FME sends snake_case scope params, so {orgIdentifier} never resolved.
    expect(link).not.toContain("/orgs//");
    expect(link).toContain("/orgs/anotherorg/projects/projectA/");
  });

  it("list: builds a per-item flag detail URL from each item's UUID", async () => {
    const registry = new Registry(makeConfig());
    const client = makeClient(
      vi.fn().mockResolvedValue({
        data: [
          { ...flagPayload },
          { ...flagPayload, id: "aaaaaaaa-5e72-11f1-a78d-62a1a48ed05e", name: "other_flag" },
        ],
      }),
    );

    const result = (await registry.dispatch(client, "fme_feature_flag", "list", {
      org_id: "anotherorg",
      project_id: "projectA",
    })) as { items: Record<string, unknown>[]; total: number; data?: unknown };

    expect(result.data).toBeUndefined();
    expect(result.total).toBe(2);
    expect(result.items[0]!.openInHarness).toBe(expectedLink);
    expect(result.items[0]!.trafficTypeId).toBe("64bf1ba0-6e15-11f0-9751-56ca2eed5650");
    expect(result.items[1]!.openInHarness).toBe(
      "https://app.harness.io/ng/account/test-account/module/fme/orgs/anotherorg/projects/projectA" +
        "/feature-flags/aaaaaaaa-5e72-11f1-a78d-62a1a48ed05e",
    );
  });
});

describe("fme_metric", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("list: routes to /fme/api/v4/metrics with account_id/organization_identifier/project_identifier params", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 100, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_metric", "list", {
      org_id: "o1",
      project_id: "p1",
    });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/metrics");
    expect(req.product).toBeUndefined();
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
    });
  });

  it("list: throws when org_id/project_id missing (no silent fallback to ambient config)", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(registry.dispatch(client, "fme_metric", "list", {})).rejects.toThrow(
      "fme_metric: org_id and project_id are required (account is taken from config).",
    );
    expect(mockRequest).not.toHaveBeenCalled();

    await expect(registry.dispatch(client, "fme_metric", "list", { org_id: "o1" })).rejects.toThrow(
      "fme_metric: org_id and project_id are required (account is taken from config).",
    );
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("list: maps each documented filter to the correct query param", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 100, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_metric", "list", {
      org_id: "o1",
      project_id: "p1",
      name: "revenue",
      traffic_type_id: "tt1",
      event_type_ids: ["purchase"],
      tags: ["billing"],
      ids: ["m1", "m2"],
      categories: ["Guardrail metrics"],
      sort_order: "ASCENDING",
      offset: 10,
      limit: 20,
    });

    const req = firstRequest(mockRequest);
    expect(req.params).toMatchObject({
      name: "revenue",
      traffic_type_id: "tt1",
      event_type_ids: ["purchase"],
      tags: ["billing"],
      ids: ["m1", "m2"],
      categories: ["Guardrail metrics"],
      sort_order: "ASCENDING",
      offset: 10,
      limit: 20,
    });
  });

  it("list: extractor maps {data, totalCount} to {items, total}", async () => {
    const metrics = [{ id: "m1", name: "revenue" }];
    const mockRequest = vi.fn().mockResolvedValue({ data: metrics, limit: 100, offset: 0, totalCount: 1 });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "fme_metric", "list", {
      org_id: "o1",
      project_id: "p1",
    })) as { items: unknown[]; total: number };

    expect(result.items).toEqual(metrics);
    expect(result.total).toBe(1);
  });

  it("list: harness_list size maps to limit", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 5, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_metric", "list", {
      org_id: "o1",
      project_id: "p1",
      size: 5,
    });

    const req = firstRequest(mockRequest);
    expect(req.params).toMatchObject({ limit: 5 });
  });

  it("get: routes to /fme/api/v4/metrics/{metric_id} and URL-encodes the id", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ id: "m1/with slash", name: "revenue" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_metric", "get", {
      org_id: "o1",
      project_id: "p1",
      metric_id: "m1/with slash",
    });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/metrics/m1%2Fwith%20slash");
  });

  it("get: throws when metric_id missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_metric", "get", { org_id: "o1", project_id: "p1" }),
    ).rejects.toThrow(/metric_id/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("get: throws when org_id/project_id missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_metric", "get", { metric_id: "m1" }),
    ).rejects.toThrow("fme_metric: org_id and project_id are required (account is taken from config).");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("create: POSTs to /fme/api/v4/metrics with the full body", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ id: "m1" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_metric", "create", {
      org_id: "o1",
      project_id: "p1",
      body: {
        name: "checkout-conversion",
        trafficType: "user",
        format: "PERCENTAGE",
        aggregation: "COUNT",
        isPositive: true,
        baseEventTypes: [{ eventTypeId: "e1" }],
        triggerEventType: { eventTypeId: "e0" },
        tags: ["checkout"],
        categories: ["Guardrail metrics", { name: "Revenue" }],
        owners: [{ type: "USER", id: "u1" }],
      },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/fme/api/v4/metrics");
    expect(req.body).toEqual({
      name: "checkout-conversion",
      trafficType: "user",
      format: "PERCENTAGE",
      aggregation: "COUNT",
      isPositive: true,
      baseEventTypes: [{ eventTypeId: "e1", propertyFilters: [], propertyForValue: null }],
      triggerEventType: { eventTypeId: "e0" },
      tags: [{ name: "checkout" }],
      categories: [{ name: "Guardrail metrics" }, { name: "Revenue" }],
      owners: [{ type: "USER", id: "u1" }],
    });
  });

  it("create: drops spread even if the caller passes it (ACROSS has no create path)", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ id: "m1" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_metric", "create", {
      org_id: "o1",
      project_id: "p1",
      body: {
        name: "checkout-conversion",
        trafficType: "user",
        format: "PERCENTAGE",
        aggregation: "COUNT",
        isPositive: true,
        spread: "ACROSS",
        baseEventTypes: [{ eventTypeId: "e1" }],
      },
    });

    const req = firstRequest(mockRequest);
    expect(req.body).not.toHaveProperty("spread");
  });

  it("update: PATCHes with merge-patch content type and only the fields present in body", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_metric", "update", {
      org_id: "o1",
      project_id: "p1",
      metric_id: "m1",
      body: { description: null, tags: ["billing"], categories: ["Guardrail metrics"] },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("PATCH");
    expect(req.path).toBe("/fme/api/v4/metrics/m1");
    expect(req.headers).toMatchObject({ "Content-Type": "application/merge-patch+json" });
    expect(req.body).toEqual({
      description: null,
      tags: [{ name: "billing" }],
      categories: [{ name: "Guardrail metrics" }],
    });
  });

  it("update: omits fields not present in body (does not send name/trafficType)", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_metric", "update", {
      org_id: "o1",
      project_id: "p1",
      metric_id: "m1",
      body: { name: "should-be-ignored", trafficType: "should-be-ignored", spread: "ACROSS" },
    });

    const req = firstRequest(mockRequest);
    expect(req.body).toEqual({ spread: "ACROSS" });
  });

  it("update: null clears filterEventType/triggerEventType/tags/categories/owners/cap", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_metric", "update", {
      org_id: "o1",
      project_id: "p1",
      metric_id: "m1",
      body: { filterEventType: null, triggerEventType: null, tags: null, categories: null, owners: null, cap: null },
    });

    const req = firstRequest(mockRequest);
    expect(req.body).toEqual({
      filterEventType: null,
      triggerEventType: null,
      tags: null,
      categories: null,
      owners: null,
      cap: null,
    });
  });

  it("update: sets triggerEventType", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_metric", "update", {
      org_id: "o1",
      project_id: "p1",
      metric_id: "m1",
      body: { triggerEventType: { eventTypeId: "e0" } },
    });

    const req = firstRequest(mockRequest);
    expect(req.body).toEqual({ triggerEventType: { eventTypeId: "e0" } });
  });

  it("update: does not crash when body is a non-object (e.g. a raw string)", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_metric", "update", {
      org_id: "o1",
      project_id: "p1",
      metric_id: "m1",
      body: "not-an-object",
    });

    const req = firstRequest(mockRequest);
    expect(req.body).toEqual({});
  });

  it("delete: DELETEs to /fme/api/v4/metrics/{metric_id} and URL-encodes the id", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_metric", "delete", {
      org_id: "o1",
      project_id: "p1",
      metric_id: "m1/with slash",
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("DELETE");
    expect(req.path).toBe("/fme/api/v4/metrics/m1%2Fwith%20slash");
  });

  it("delete: is classified as destructive risk", () => {
    const resource = findResource("fme_metric");
    expect(resource.operations.list).toBeDefined();
    expect(resource.operations.get).toBeDefined();
    expect(resource.operations.create).toBeDefined();
    expect(resource.operations.update).toBeDefined();
    expect(resource.operations.delete).toBeDefined();
    expect(resource.operations.delete?.operationPolicy?.risk).toBe("destructive");
  });
});

describe("fme_experiment", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("list: routes to /fme/api/v4/experiments with account_id/organization_identifier/project_identifier params", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 100, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment", "list", {
      org_id: "o1",
      project_id: "p1",
      parent_type: "FEATURE_FLAG",
    });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/experiments");
    expect(req.product).toBeUndefined();
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
      parent_type: "FEATURE_FLAG",
    });
  });

  it("list: throws when org_id/project_id missing (no silent fallback to ambient config)", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(registry.dispatch(client, "fme_experiment", "list", { parent_type: "FEATURE_FLAG" })).rejects.toThrow(
      "fme_experiment: org_id and project_id are required (account is taken from config).",
    );
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("list: maps each documented filter to the correct query param", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 100, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment", "list", {
      org_id: "o1",
      project_id: "p1",
      parent_type: "FEATURE_FLAG",
      environment_id: "env1",
      parent_name: "checkout-flag",
      name: "checkout",
      match_type: "contains",
      status: ["ACTIVE"],
      offset: 10,
      limit: 20,
    });

    const req = firstRequest(mockRequest);
    expect(req.params).toMatchObject({
      parent_type: "FEATURE_FLAG",
      environment_id: "env1",
      parent_name: "checkout-flag",
      name: "checkout",
      match_type: "contains",
      status: ["ACTIVE"],
      offset: 10,
      limit: 20,
    });
  });

  it("list: forwards the tags filter as a repeated array query param", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 100, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment", "list", {
      org_id: "o1",
      project_id: "p1",
      parent_type: "FEATURE_FLAG",
      tags: ["backend", "Team A"],
    });

    const req = firstRequest(mockRequest);
    expect(req.params).toMatchObject({ tags: ["backend", "Team A"] });
  });

  it("list: omits tags param when the filter is absent or empty", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 100, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment", "list", {
      org_id: "o1",
      project_id: "p1",
      parent_type: "FEATURE_FLAG",
      tags: [],
    });

    const req = firstRequest(mockRequest);
    expect(req.params).not.toHaveProperty("tags");
  });

  it("list: canonicalizes lowercase status array entries", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 100, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment", "list", {
      org_id: "o1",
      project_id: "p1",
      parent_type: "FEATURE_FLAG",
      status: ["active", "paused"],
    });

    const req = firstRequest(mockRequest);
    expect(req.params).toMatchObject({ status: ["ACTIVE", "PAUSED"] });
  });

  it("list: rejects an empty parent_type without HTTP", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_experiment", "list", { org_id: "o1", project_id: "p1", parent_type: "" }),
    ).rejects.toThrow(/Missing required filter.*parent_type/i);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("list: rejects an invalid parent_type without HTTP", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_experiment", "list", { org_id: "o1", project_id: "p1", parent_type: "WIDGET" }),
    ).rejects.toThrow(/invalid parent_type 'WIDGET'/i);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("list: extractor maps {data, totalCount} to {items, total}", async () => {
    const experiments = [{ id: "e1", name: "checkout-experiment" }];
    const mockRequest = vi.fn().mockResolvedValue({ data: experiments, limit: 100, offset: 0, totalCount: 1 });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "fme_experiment", "list", {
      org_id: "o1",
      project_id: "p1",
      parent_type: "FEATURE_FLAG",
    })) as { items: unknown[]; total: number };

    expect(result.items).toEqual(experiments);
    expect(result.total).toBe(1);
  });

  it("list: result is a closed {items, total} — no raw data/limit/offset/totalCount envelope survives", async () => {
    const experiments = [{ id: "e1", name: "checkout-experiment" }];
    const mockRequest = vi.fn().mockResolvedValue({ data: experiments, limit: 100, offset: 0, totalCount: 1 });
    const client = makeClient(mockRequest);

    const result = await registry.dispatch(client, "fme_experiment", "list", {
      org_id: "o1",
      project_id: "p1",
      parent_type: "FEATURE_FLAG",
    });

    expect(result).toEqual({ items: experiments, total: 1 });
  });

  it("list: compactItem keeps parent/environmentId/treatments/owners/status that the generic whitelist would drop", async () => {
    const resource = findResource("fme_experiment");
    const item = {
      id: "e1",
      name: "checkout-experiment",
      description: "d",
      hypothesis: "h",
      status: "ACTIVE",
      parent: { type: "FEATURE_FLAG", name: "checkout-flag" },
      environmentId: "env1",
      startAt: "2025-06-01T12:00:00Z",
      endAt: "2025-07-01T12:00:00Z",
      baselineTreatment: "off",
      comparisonTreatments: ["on"],
      keyMetrics: ["m1"],
      supportingMetrics: ["m2"],
      owners: [{ type: "USER", id: "u1" }],
      tags: [{ type: "TAG", id: "t1", name: "backend" }],
      rule: "default rule",
    };

    const [compacted] = compactItems([item], resource.compactItem) as Record<string, unknown>[];

    expect(compacted).toEqual({
      id: "e1",
      name: "checkout-experiment",
      description: "d",
      status: "ACTIVE",
      parent: { type: "FEATURE_FLAG", name: "checkout-flag" },
      environmentId: "env1",
      startAt: "2025-06-01T12:00:00Z",
      endAt: "2025-07-01T12:00:00Z",
      baselineTreatment: "off",
      comparisonTreatments: ["on"],
      owners: [{ type: "USER", id: "u1" }],
      tags: [{ type: "TAG", id: "t1", name: "backend" }],
      rule: "default rule",
    });
  });

  it("list: compactItem keeps a null rule and an empty tags list", async () => {
    const resource = findResource("fme_experiment");
    const [compacted] = compactItems([{ id: "e1", name: "x", rule: null, tags: [] }], resource.compactItem) as Record<string, unknown>[];

    expect(compacted).toEqual({ id: "e1", name: "x", rule: null, tags: [] });
  });

  it("list: without compactItem the generic whitelist would drop parent/treatments/owners (documents why it's needed)", async () => {
    const item = {
      id: "e1",
      name: "checkout-experiment",
      status: "ACTIVE",
      parent: { type: "FEATURE_FLAG", name: "checkout-flag" },
      baselineTreatment: "off",
      comparisonTreatments: ["on"],
      owners: [{ type: "USER", id: "u1" }],
    };

    const [stripped] = compactItems([item]) as Record<string, unknown>[];

    expect(stripped).not.toHaveProperty("parent");
    expect(stripped).not.toHaveProperty("baselineTreatment");
    expect(stripped).not.toHaveProperty("comparisonTreatments");
    expect(stripped).not.toHaveProperty("owners");
  });

  it("list: harness_list size maps to limit", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 5, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment", "list", {
      org_id: "o1",
      project_id: "p1",
      parent_type: "FEATURE_FLAG",
      size: 5,
    });

    const req = firstRequest(mockRequest);
    expect(req.params).toMatchObject({ limit: 5 });
  });

  it("get: routes to /fme/api/v4/experiments/{experiment_id} and URL-encodes the id", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ id: "e1/with slash", name: "checkout-experiment" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment", "get", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1/with slash",
    });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/experiments/e1%2Fwith%20slash");
  });

  it("get: throws when experiment_id missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_experiment", "get", { org_id: "o1", project_id: "p1" }),
    ).rejects.toThrow(/experiment_id/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("create: POSTs to /fme/api/v4/experiments with environment_id as a query param and the full body", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      entity: { id: "e1", name: "checkout-experiment" },
      governance: { status: "NONE", details: [] },
    });
    const client = makeClient(mockRequest);

    const result = await registry.dispatch(client, "fme_experiment", "create", {
      org_id: "o1",
      project_id: "p1",
      environment_id: "env1",
      body: {
        parent: { type: "FEATURE_FLAG", name: "checkout-flag" },
        name: "checkout-experiment",
        startAt: "2025-06-01T12:00:00Z",
        endAt: "2025-07-01T12:00:00Z",
        baselineTreatment: "off",
        comparisonTreatments: ["on"],
        keyMetrics: ["m1"],
      },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/fme/api/v4/experiments");
    expect(req.params).toMatchObject({ environment_id: "env1" });
    expect(req.body).toEqual({
      parent: { type: "FEATURE_FLAG", name: "checkout-flag" },
      name: "checkout-experiment",
      startAt: "2025-06-01T12:00:00Z",
      endAt: "2025-07-01T12:00:00Z",
      baselineTreatment: "off",
      comparisonTreatments: ["on"],
      keyMetrics: ["m1"],
      rule: "default",
    });
    // fmeV4EntityExtract flattens {entity, governance} to the entity's own fields + governance
    expect(result).toEqual({ id: "e1", name: "checkout-experiment", governance: { status: "NONE", details: [] } });
  });

  it("create: forwards owners when present in body", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      entity: { id: "e1", name: "checkout-experiment" },
      governance: { status: "NONE", details: [] },
    });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment", "create", {
      org_id: "o1",
      project_id: "p1",
      environment_id: "env1",
      body: {
        parent: { type: "FEATURE_FLAG", name: "checkout-flag" },
        name: "checkout-experiment",
        startAt: "2025-06-01T12:00:00Z",
        endAt: "2025-07-01T12:00:00Z",
        baselineTreatment: "off",
        comparisonTreatments: ["on"],
        owners: [{ type: "USER", id: "u1" }],
      },
    });

    const req = firstRequest(mockRequest);
    expect(req.body).toMatchObject({ owners: [{ type: "USER", id: "u1" }] });
  });

  it("create: omits the owners key entirely (not owners: undefined) when absent from body", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      entity: { id: "e1", name: "checkout-experiment" },
      governance: { status: "NONE", details: [] },
    });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment", "create", {
      org_id: "o1",
      project_id: "p1",
      environment_id: "env1",
      body: {
        parent: { type: "FEATURE_FLAG", name: "checkout-flag" },
        name: "checkout-experiment",
        startAt: "2025-06-01T12:00:00Z",
        endAt: "2025-07-01T12:00:00Z",
        baselineTreatment: "off",
        comparisonTreatments: ["on"],
      },
    });

    const req = firstRequest(mockRequest);
    expect(req.body).not.toHaveProperty("owners");
  });

  const createBase = {
    parent: { type: "FEATURE_FLAG", name: "checkout-flag" },
    name: "checkout-experiment",
    startAt: "2025-06-01T12:00:00Z",
    endAt: "2025-07-01T12:00:00Z",
    baselineTreatment: "off",
    comparisonTreatments: ["on"],
  };

  async function createWithBody(extra: Record<string, unknown>) {
    const mockRequest = vi.fn().mockResolvedValue({
      entity: { id: "e1", name: "checkout-experiment" },
      governance: { status: "NONE", details: [] },
    });
    await registry.dispatch(makeClient(mockRequest), "fme_experiment", "create", {
      org_id: "o1",
      project_id: "p1",
      environment_id: "env1",
      body: { ...createBase, ...extra },
    });
    return firstRequest(mockRequest);
  }

  it("create: forwards rule and tags when present in body", async () => {
    const req = await createWithBody({ rule: "beta users", tags: [{ name: "backend" }, { name: "growth" }] });
    expect(req.body).toMatchObject({ rule: "beta users", tags: [{ name: "backend" }, { name: "growth" }] });
  });

  it("create: defaults rule to \"default\" when omitted and omits tags", async () => {
    const req = await createWithBody({});
    expect(req.body).toMatchObject({ rule: "default" });
    expect(req.body).not.toHaveProperty("tags");
  });

  it("create: defaults rule to \"default\" when rule is null", async () => {
    const req = await createWithBody({ rule: null });
    expect(req.body).toMatchObject({ rule: "default" });
  });

  it("create: forwards tags: [] as-is", async () => {
    const req = await createWithBody({ tags: [] });
    expect(req.body).toMatchObject({ tags: [] });
  });

  it("create: throws when environment_id missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_experiment", "create", {
        org_id: "o1",
        project_id: "p1",
        body: { parent: { type: "FEATURE_FLAG", name: "checkout-flag" }, name: "checkout-experiment" },
      }),
    ).rejects.toThrow(/environment_id/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("update: PATCHes with merge-patch content type and only the fields present in body", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ entity: { id: "e1", status: "PAUSED" }, governance: { status: "NONE", details: [] } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment", "update", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
      body: { status: "PAUSED", description: null },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("PATCH");
    expect(req.path).toBe("/fme/api/v4/experiments/e1");
    expect(req.headers).toMatchObject({ "Content-Type": "application/merge-patch+json" });
    expect(req.body).toEqual({ status: "PAUSED", description: null });
  });

  it("update: omits fields not present in body", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ entity: {}, governance: { status: "NONE", details: [] } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment", "update", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
      body: { endAt: "2025-08-01T12:00:00Z" },
    });

    const req = firstRequest(mockRequest);
    expect(req.body).toEqual({ endAt: "2025-08-01T12:00:00Z" });
  });

  it("update: replaces owners when present in body", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ entity: { id: "e1" }, governance: { status: "NONE", details: [] } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment", "update", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
      body: { owners: [{ type: "GROUP", identifier: "g1" }] },
    });

    const req = firstRequest(mockRequest);
    expect(req.body).toEqual({ owners: [{ type: "GROUP", identifier: "g1" }] });
  });

  it("update: sends owners: null through as a clear", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ entity: { id: "e1" }, governance: { status: "NONE", details: [] } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment", "update", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
      body: { owners: null },
    });

    const req = firstRequest(mockRequest);
    expect(req.body).toEqual({ owners: null });
  });

  it("update: sends owners: [] through as a clear", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ entity: { id: "e1" }, governance: { status: "NONE", details: [] } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment", "update", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
      body: { owners: [] },
    });

    const req = firstRequest(mockRequest);
    expect(req.body).toEqual({ owners: [] });
  });

  it("update: forwards rule and replacement tags", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ entity: { id: "e1" }, governance: { status: "NONE", details: [] } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment", "update", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
      body: { rule: "beta users", tags: [{ name: "backend" }] },
    });

    const req = firstRequest(mockRequest);
    expect(req.body).toEqual({ rule: "beta users", tags: [{ name: "backend" }] });
  });

  it("update: sends rule: null and tags: null through as clears", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ entity: { id: "e1" }, governance: { status: "NONE", details: [] } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment", "update", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
      body: { rule: null, tags: null },
    });

    const req = firstRequest(mockRequest);
    expect(req.body).toEqual({ rule: null, tags: null });
  });

  it("update: sends tags: [] through as a clear and does not inject a default rule", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ entity: { id: "e1" }, governance: { status: "NONE", details: [] } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment", "update", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
      body: { tags: [] },
    });

    const req = firstRequest(mockRequest);
    expect(req.body).toEqual({ tags: [] });
  });

  it("delete: DELETEs to /fme/api/v4/experiments/{experiment_id}, is classified as destructive risk, and flattens an entity/governance envelope", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      entity: { id: "e1", name: "checkout-experiment", status: "ARCHIVED" },
      governance: { status: "NONE", details: [] },
    });
    const client = makeClient(mockRequest);

    const result = await registry.dispatch(client, "fme_experiment", "delete", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1/with slash",
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("DELETE");
    expect(req.path).toBe("/fme/api/v4/experiments/e1%2Fwith%20slash");
    // fmeV4EntityExtract flattens {entity, governance} to the entity's own fields + governance,
    // matching every other FME v4 mutation (create/update/fme_experiment_settings.delete) — a bare
    // passthrough here would leak the {entity, governance} wrapper if the live response has one.
    expect(result).toEqual({ id: "e1", name: "checkout-experiment", status: "ARCHIVED", governance: { status: "NONE", details: [] } });

    const resource = findResource("fme_experiment");
    expect(resource.operations.list).toBeDefined();
    expect(resource.operations.get).toBeDefined();
    expect(resource.operations.create).toBeDefined();
    expect(resource.operations.update).toBeDefined();
    expect(resource.operations.delete).toBeDefined();
    expect(resource.operations.delete?.operationPolicy?.risk).toBe("destructive");
  });

  it("delete: returns a governance-only response unchanged when the live API has no entity to flatten", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ governance: { status: "NONE", details: [] } });
    const client = makeClient(mockRequest);

    const result = await registry.dispatch(client, "fme_experiment", "delete", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
    });

    expect(result).toEqual({ governance: { status: "NONE", details: [] } });
  });
});

describe("fme_experiment_settings", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("get: routes to /fme/api/v4/experiments/{experiment_id}/settings and URL-encodes the id", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      id: "e1",
      source: "DEFAULT",
      statisticalTestType: "SEQUENTIAL",
      significanceThreshold: 0.05,
      multipleComparisonCorrection: "GROUPWISE_HOCHBERG",
      minimumSampleSize: 355,
      reviewPeriod: "PT336H",
      varianceReduction: { method: "NONE" },
    });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment_settings", "get", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1/with slash",
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("GET");
    expect(req.path).toBe("/fme/api/v4/experiments/e1%2Fwith%20slash/settings");
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
    });
  });

  it("get: throws when experiment_id missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_experiment_settings", "get", { org_id: "o1", project_id: "p1" }),
    ).rejects.toThrow(/experiment_id/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("get: throws when org_id/project_id missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_experiment_settings", "get", { experiment_id: "e1" }),
    ).rejects.toThrow("fme_experiment_settings: org_id and project_id are required (account is taken from config).");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("update: PATCHes with merge-patch content type, only the fields present in body, and flattens the entity/governance envelope", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      entity: { id: "e1", source: "EXPERIMENT_OVERRIDE", significanceThreshold: 0.01 },
      governance: { status: "NONE", details: [] },
    });
    const client = makeClient(mockRequest);

    const result = await registry.dispatch(client, "fme_experiment_settings", "update", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
      body: { significanceThreshold: 0.01, varianceReduction: null },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("PATCH");
    expect(req.path).toBe("/fme/api/v4/experiments/e1/settings");
    expect(req.headers).toMatchObject({ "Content-Type": "application/merge-patch+json" });
    expect(req.body).toEqual({ significanceThreshold: 0.01, varianceReduction: null });
    expect(result).toEqual({
      id: "e1",
      source: "EXPERIMENT_OVERRIDE",
      significanceThreshold: 0.01,
      governance: { status: "NONE", details: [] },
    });
  });

  it("update: omits fields not present in body", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ entity: {}, governance: { status: "NONE", details: [] } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment_settings", "update", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
      body: { minimumSampleSize: 500 },
    });

    const req = firstRequest(mockRequest);
    expect(req.body).toEqual({ minimumSampleSize: 500 });
  });

  it("delete: DELETEs to /fme/api/v4/experiments/{experiment_id}/settings, is classified as destructive risk, and flattens the envelope", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      entity: { id: "e1", source: "ORGANIZATION_DEFAULT" },
      governance: { status: "NONE", details: [] },
    });
    const client = makeClient(mockRequest);

    const result = await registry.dispatch(client, "fme_experiment_settings", "delete", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("DELETE");
    expect(req.path).toBe("/fme/api/v4/experiments/e1/settings");
    expect(result).toEqual({ id: "e1", source: "ORGANIZATION_DEFAULT", governance: { status: "NONE", details: [] } });

    const resource = findResource("fme_experiment_settings");
    expect(resource.operations.list).toBeUndefined();
    expect(resource.operations.get).toBeDefined();
    expect(resource.operations.update).toBeDefined();
    expect(resource.operations.delete).toBeDefined();
    expect(resource.operations.delete?.operationPolicy?.risk).toBe("destructive");
  });
});

describe("fme_experiment_alerting", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("get: routes to /fme/api/v4/experiments/{experiment_id}/alerting and URL-encodes the id", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ id: "e1", isEnabled: false });
    const client = makeClient(mockRequest);

    const result = await registry.dispatch(client, "fme_experiment_alerting", "get", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1/with slash",
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("GET");
    expect(req.path).toBe("/fme/api/v4/experiments/e1%2Fwith%20slash/alerting");
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
    });
    expect(result).toEqual({ id: "e1", isEnabled: false });
  });

  it("get: throws when experiment_id missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_experiment_alerting", "get", { org_id: "o1", project_id: "p1" }),
    ).rejects.toThrow(/experiment_id/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("get: throws when org_id/project_id missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_experiment_alerting", "get", { experiment_id: "e1" }),
    ).rejects.toThrow("fme_experiment_alerting: org_id and project_id are required (account is taken from config).");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("update: PATCHes with merge-patch content type and flattens the entity/governance envelope", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      entity: { id: "e1", isEnabled: true },
      governance: { status: "NONE", details: [] },
    });
    const client = makeClient(mockRequest);

    const result = await registry.dispatch(client, "fme_experiment_alerting", "update", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
      body: { isEnabled: true },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("PATCH");
    expect(req.path).toBe("/fme/api/v4/experiments/e1/alerting");
    expect(req.headers).toMatchObject({ "Content-Type": "application/merge-patch+json" });
    expect(req.body).toEqual({ isEnabled: true });
    expect(result).toEqual({ id: "e1", isEnabled: true, governance: { status: "NONE", details: [] } });
  });

  it("update: forwards isEnabled: false (not dropped as falsy)", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ entity: {}, governance: { status: "NONE", details: [] } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment_alerting", "update", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
      body: { isEnabled: false },
    });

    expect(firstRequest(mockRequest).body).toEqual({ isEnabled: false });
  });

  it("update: strips body keys other than isEnabled", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ entity: {}, governance: { status: "NONE", details: [] } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment_alerting", "update", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
      body: { isEnabled: true, id: "other", threshold: 0.5 },
    });

    expect(firstRequest(mockRequest).body).toEqual({ isEnabled: true });
  });

  it("update: throws when experiment_id or org_id/project_id missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_experiment_alerting", "update", {
        org_id: "o1",
        project_id: "p1",
        body: { isEnabled: true },
      }),
    ).rejects.toThrow(/experiment_id/);
    await expect(
      registry.dispatch(client, "fme_experiment_alerting", "update", { experiment_id: "e1", body: { isEnabled: true } }),
    ).rejects.toThrow("fme_experiment_alerting: org_id and project_id are required (account is taken from config).");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("exposes only get and update, and declares isEnabled as the required update field", () => {
    const resource = findResource("fme_experiment_alerting");
    expect(resource.operations.list).toBeUndefined();
    expect(resource.operations.create).toBeUndefined();
    expect(resource.operations.delete).toBeUndefined();
    expect(resource.operations.get).toBeDefined();
    expect(resource.operations.update?.operationPolicy?.risk).toBe("low_write");
    expect(resource.operations.update?.bodySchema?.fields).toEqual([
      expect.objectContaining({ name: "isEnabled", type: "boolean", required: true }),
    ]);
  });
});

describe("fme_change_request", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("list: routes to /fme/api/v4/change-requests with account_id/organization_identifier/project_identifier params", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 100, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_change_request", "list", { org_id: "o1", project_id: "p1" });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("GET");
    expect(req.path).toBe("/fme/api/v4/change-requests");
    expect(req.product).toBeUndefined();
    expect(req.params).toEqual({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
    });
  });

  it("list: resource_scope='account' omits organization_identifier/project_identifier (account-wide)", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 100, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_change_request", "list", { resource_scope: "account" });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/change-requests");
    expect(req.params).toEqual({ account_id: "test-account" });
  });

  it("list: falls back to HARNESS_ORG/HARNESS_PROJECT when org_id/project_id are omitted", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 100, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_change_request", "list", {});

    expect(firstRequest(mockRequest).params).toEqual({
      account_id: "test-account",
      organization_identifier: "default",
      project_identifier: "test-project",
    });
  });

  it("list: throws when org_id/project_id are missing and not configured", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);
    const unconfigured = new Registry(makeConfig({ HARNESS_ORG: undefined, HARNESS_PROJECT: undefined }));

    await expect(unconfigured.dispatch(client, "fme_change_request", "list", {})).rejects.toThrow(
      /fme_change_request: listing requires project scope/,
    );
    await expect(unconfigured.dispatch(client, "fme_change_request", "list", { org_id: "o1" })).rejects.toThrow(
      /fme_change_request: listing requires project scope/,
    );
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("list: rejects legacy workspace_id", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_change_request", "list", { workspace_id: "ws1", org_id: "o1", project_id: "p1" }),
    ).rejects.toThrow(/Harness-native \(org_id\/project_id\) only/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("list: maps each documented filter to the correct query param", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 20, offset: 10, totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_change_request", "list", {
      org_id: "o1",
      project_id: "p1",
      status: ["REQUESTED", "PUBLISHED"],
      filter: "APPROVALS",
      environment_id: ["env1", "env2"],
      entity_type: "SEGMENT",
      segment_type: "LARGE",
      offset: 10,
      limit: 20,
    });

    const req = firstRequest(mockRequest);
    expect(req.params).toMatchObject({
      status: ["REQUESTED", "PUBLISHED"],
      filter: "APPROVALS",
      environment_id: ["env1", "env2"],
      resource_type: "SEGMENT",
      segment_type: "LARGE",
      offset: 10,
      limit: 20,
    });
  });

  it("list: splits comma-separated status/environment_id into repeated params and canonicalizes case", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 100, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_change_request", "list", {
      org_id: "o1",
      project_id: "p1",
      status: "requested, scheduled",
      environment_id: "env1,env2",
      filter: "submissions",
      entity_type: "feature_flag",
    });

    const req = firstRequest(mockRequest);
    expect(req.params).toMatchObject({
      status: ["REQUESTED", "SCHEDULED"],
      environment_id: ["env1", "env2"],
      filter: "SUBMISSIONS",
      resource_type: "FEATURE_FLAG",
    });
  });

  it("list: harness_list size maps to limit", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 5, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_change_request", "list", { org_id: "o1", project_id: "p1", size: 5 });

    expect(firstRequest(mockRequest).params).toMatchObject({ limit: 5 });
  });

  it("list: passes values outside the documented enums through to the API", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 100, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_change_request", "list", {
      org_id: "o1",
      project_id: "p1",
      status: ["requested", "ARCHIVED"],
      filter: "MINE",
      entity_type: "EXPERIMENT",
    });

    expect(firstRequest(mockRequest).params).toMatchObject({
      status: ["REQUESTED", "ARCHIVED"],
      filter: "MINE",
      resource_type: "EXPERIMENT",
    });
  });

  it("list: harness_list entity_type filter keeps dispatching to fme_change_request", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 100, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);
    const { registerListTool } = await import("../../src/tools/harness-list.js");
    const harnessList = publicTool((server) => registerListTool(server, registry, client));

    const result = await harnessList({
      resource_type: "fme_change_request",
      org_id: "o1",
      project_id: "p1",
      filters: { entity_type: "SEGMENT", segment_type: "LARGE" },
    });

    expect(result.isError).toBeFalsy();
    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/change-requests");
    expect(req.params).toMatchObject({ resource_type: "SEGMENT", segment_type: "LARGE" });
  });

  it("list: requires segment_type iff entity_type=SEGMENT", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);
    const scope = { org_id: "o1", project_id: "p1" };

    await expect(
      registry.dispatch(client, "fme_change_request", "list", { ...scope, entity_type: "SEGMENT" }),
    ).rejects.toThrow(/segment_type is required when entity_type is SEGMENT/);
    await expect(
      registry.dispatch(client, "fme_change_request", "list", { ...scope, entity_type: "FEATURE_FLAG", segment_type: "STANDARD" }),
    ).rejects.toThrow(/segment_type is only allowed together with entity_type=SEGMENT/);
    await expect(
      registry.dispatch(client, "fme_change_request", "list", { ...scope, segment_type: "STANDARD" }),
    ).rejects.toThrow(/segment_type is only allowed together with entity_type=SEGMENT/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("list: extractor maps {data, totalCount} to a closed {items, total}", async () => {
    const changeRequests = [
      {
        id: "cr1",
        status: "REQUESTED",
        resourceType: "FEATURE_FLAG",
        resourceName: "checkout-flag",
        environment: { id: "env1", name: "Production" },
        approvalConfig: { approvers: [{ id: "g1", type: "GROUP", name: "platform-team" }] },
        createdBy: { id: "u1", type: "USER", name: "Alice", email: "alice@example.com" },
        organizationIdentifier: "o1",
        projectIdentifier: "p1",
        createdAt: "2026-09-01T10:00:00.000Z",
      },
    ];
    const mockRequest = vi.fn().mockResolvedValue({ data: changeRequests, limit: 100, offset: 0, totalCount: 7 });
    const client = makeClient(mockRequest);

    const result = await registry.dispatch(client, "fme_change_request", "list", { org_id: "o1", project_id: "p1" });

    expect(result).toEqual({ items: changeRequests, total: 7 });
  });

  it("list: skips compaction so resourceName/environment/approvalConfig/createdBy survive", () => {
    expect(getOperation("fme_change_request", "list").skipCompact).toBe(true);
  });

  it("exposes list, get, create and approve/reject/withdraw only, and supports project and account scope", () => {
    const resource = findResource("fme_change_request");
    expect(resource.operations.list).toBeDefined();
    expect(resource.operations.get).toBeDefined();
    expect(resource.operations.create).toBeDefined();
    expect(resource.operations.update).toBeUndefined();
    expect(resource.operations.delete).toBeUndefined();
    expect(Object.keys(resource.executeActions ?? {}).sort()).toEqual(["approve", "reject", "withdraw"]);
    expect(resource.identifierFields).toEqual(["change_request_id"]);
    expect(resource.scope).toBe("project");
    expect(resource.supportedScopes).toEqual(["account", "project"]);
  });

  it("get: routes to /fme/api/v4/change-requests/{id} with project scope and URL-encodes the id", async () => {
    const changeRequest = { id: "cr1", status: "PUBLISHED", approvalConfig: { approvers: [] } };
    const mockRequest = vi.fn().mockResolvedValue(changeRequest);
    const client = makeClient(mockRequest);

    const result = await registry.dispatch(client, "fme_change_request", "get", {
      org_id: "o1",
      project_id: "p1",
      change_request_id: "cr 1/x",
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("GET");
    expect(req.path).toBe("/fme/api/v4/change-requests/cr%201%2Fx");
    expect(req.product).toBeUndefined();
    expect(req.params).toEqual({ account_id: "test-account", organization_identifier: "o1", project_identifier: "p1" });
    expect(result).toEqual(changeRequest);
  });

  it("get: throws without change_request_id or org_id/project_id", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_change_request", "get", { org_id: "o1", project_id: "p1" }),
    ).rejects.toThrow(/change_request_id/);
    const unconfigured = new Registry(makeConfig({ HARNESS_ORG: undefined, HARNESS_PROJECT: undefined }));
    await expect(
      unconfigured.dispatch(client, "fme_change_request", "get", { change_request_id: "cr1", resource_scope: "account" }),
    ).rejects.toThrow("fme_change_request: org_id and project_id are required (account is taken from config).");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("get and actions: fall back to HARNESS_ORG/HARNESS_PROJECT when org_id/project_id are omitted", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ id: "cr1" });
    const client = makeClient(mockRequest);
    const configured = { account_id: "test-account", organization_identifier: "default", project_identifier: "test-project" };

    await registry.dispatch(client, "fme_change_request", "get", { change_request_id: "cr1" });
    await registry.dispatchExecute(client, "fme_change_request", "withdraw", { change_request_id: "cr1" });

    expect(mockRequest.mock.calls[0]![0].params).toEqual(configured);
    expect(mockRequest.mock.calls[1]![0].params).toEqual(configured);
  });

  it.each([
    { action: "approve", risk: "destructive" },
    { action: "reject", risk: "high_write" },
    { action: "withdraw", risk: "medium_write" },
  ])("$action: POSTs to /fme/api/v4/change-requests/{id}/$action with only the comment", async ({ action, risk }) => {
    const changeRequest = { id: "cr1", status: "REQUESTED" };
    const mockRequest = vi.fn().mockResolvedValue(changeRequest);
    const client = makeClient(mockRequest);

    const result = await registry.dispatchExecute(client, "fme_change_request", action, {
      org_id: "o1",
      project_id: "p1",
      change_request_id: "cr1",
      body: { comment: "Looks good.", title: "ignored", status: "PUBLISHED" },
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("POST");
    expect(req.path).toBe(`/fme/api/v4/change-requests/cr1/${action}`);
    expect(req.product).toBeUndefined();
    expect(req.params).toEqual({ account_id: "test-account", organization_identifier: "o1", project_identifier: "p1" });
    expect(req.body).toEqual({ comment: "Looks good." });
    expect(result).toEqual(changeRequest);

    const spec = findResource("fme_change_request").executeActions?.[action];
    expect(spec?.operationPolicy).toEqual({ risk, retryPolicy: "do_not_retry" });
    expect(spec?.bodySchema?.fields.map((f) => f.name)).toEqual(["comment"]);
  });

  it("approve: sends an empty body when no comment is given and keeps an empty-string comment", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ id: "cr1" });
    const client = makeClient(mockRequest);
    const input = { org_id: "o1", project_id: "p1", change_request_id: "cr1" };

    await registry.dispatchExecute(client, "fme_change_request", "approve", input);
    await registry.dispatchExecute(client, "fme_change_request", "approve", { ...input, body: { comment: "" } });
    await registry.dispatchExecute(client, "fme_change_request", "approve", { ...input, body: { comment: null } });

    expect(mockRequest.mock.calls[0]![0].body).toEqual({});
    expect(mockRequest.mock.calls[1]![0].body).toEqual({ comment: "" });
    expect(mockRequest.mock.calls[2]![0].body).toEqual({});
  });

  it("actions: keep project scope when resource_scope='account' is passed", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ id: "cr1" });
    const client = makeClient(mockRequest);

    await registry.dispatchExecute(client, "fme_change_request", "reject", {
      org_id: "o1",
      project_id: "p1",
      change_request_id: "cr1",
      resource_scope: "account",
    });

    expect(firstRequest(mockRequest).params).toEqual({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
    });
  });

  it("actions: reject legacy workspace_id and a missing id or scope without HTTP", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatchExecute(client, "fme_change_request", "approve", { workspace_id: "ws1", change_request_id: "cr1" }),
    ).rejects.toThrow(/Harness-native \(org_id\/project_id\) only/);
    const unconfigured = new Registry(makeConfig({ HARNESS_ORG: undefined, HARNESS_PROJECT: undefined }));
    await expect(
      unconfigured.dispatchExecute(client, "fme_change_request", "withdraw", { change_request_id: "cr1" }),
    ).rejects.toThrow("fme_change_request: org_id and project_id are required (account is taken from config).");
    await expect(
      registry.dispatchExecute(client, "fme_change_request", "reject", { org_id: "o1", project_id: "p1" }),
    ).rejects.toThrow(/change_request_id/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("harness_execute: maps resource_id to change_request_id and posts the action", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ id: "cr1", status: "PUBLISHED" });
    const client = makeClient(mockRequest);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    const harnessExecute = publicTool((server) => registerExecuteTool(server, registry, client, makeConfig()));

    const result = await harnessExecute({
      resource_type: "fme_change_request",
      action: "approve",
      resource_id: "cr1",
      org_id: "o1",
      project_id: "p1",
      body: { comment: "ok" },
    });

    expect(result.isError).toBeFalsy();
    const req = firstRequest(mockRequest);
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/fme/api/v4/change-requests/cr1/approve");
    expect(req.body).toEqual({ comment: "ok" });
  });

  it("harness_execute: a declined confirmation sends no request", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ id: "cr1" });
    const client = makeClient(mockRequest);
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    const harnessExecute = publicTool((server) => registerExecuteTool(server, registry, client, makeConfig()));

    for (const action of ["approve", "reject", "withdraw"]) {
      await harnessExecute(
        { resource_type: "fme_change_request", action, resource_id: "cr1", org_id: "o1", project_id: "p1" },
        { action: "decline" },
      );
    }

    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("harness_execute: HARNESS_READ_ONLY blocks every action without HTTP", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ id: "cr1" });
    const client = makeClient(mockRequest);
    const readOnly = makeConfig({ HARNESS_READ_ONLY: true });
    const { registerExecuteTool } = await import("../../src/tools/harness-execute.js");
    const harnessExecute = publicTool((server) => registerExecuteTool(server, new Registry(readOnly), client, readOnly));

    for (const action of ["approve", "reject", "withdraw"]) {
      const result = await harnessExecute({
        resource_type: "fme_change_request",
        action,
        resource_id: "cr1",
        org_id: "o1",
        project_id: "p1",
      });
      expect(result.isError).toBe(true);
    }

    expect(mockRequest).not.toHaveBeenCalled();
  });

  it.each(["approve", "reject", "withdraw"])("%s: returns documented 403/409/422 as a plain Error the tool layer reports as a tool error", async (action) => {
    const input = { org_id: "o1", project_id: "p1", change_request_id: "cr1" };
    for (const status of [403, 409, 422]) {
      const client = makeClient(vi.fn().mockRejectedValue(new HarnessApiError(`HTTP ${status} problem`, status)));
      const err = await registry.dispatchExecute(client, "fme_change_request", action, input).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(HarnessApiError);
      expect((err as Error).message).toBe(`HTTP ${status} problem`);
    }
  });

  it("actions: still propagate undocumented API errors such as 500 as API errors", async () => {
    const client = makeClient(vi.fn().mockRejectedValue(new HarnessApiError("HTTP 500 boom", 500)));

    await expect(
      registry.dispatchExecute(client, "fme_change_request", "approve", { org_id: "o1", project_id: "p1", change_request_id: "cr1" }),
    ).rejects.toMatchObject({ statusCode: 500, message: "HTTP 500 boom" });
  });

  it.each([
    { name: "blank", value: "   " },
    { name: "numeric", value: 123 },
    { name: "object", value: { id: "cr1" } },
  ])("actions and get: reject a $name change_request_id without HTTP", async ({ value }) => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);
    const input = { org_id: "o1", project_id: "p1", change_request_id: value };

    await expect(registry.dispatch(client, "fme_change_request", "get", input)).rejects.toThrow(/change_request_id.*non-empty string/);
    await expect(registry.dispatchExecute(client, "fme_change_request", "approve", { ...input })).rejects.toThrow(
      /change_request_id.*non-empty string/,
    );
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("actions and get: trim a padded change_request_id before building the path", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ id: "cr1" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_change_request", "get", { org_id: "o1", project_id: "p1", change_request_id: " cr1 " });

    expect(firstRequest(mockRequest).path).toBe("/fme/api/v4/change-requests/cr1");
  });

  it("list: turns page and size into an offset, and an explicit offset wins", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 20, offset: 40, totalCount: 100 });
    const client = makeClient(mockRequest);
    const scope = { org_id: "o1", project_id: "p1" };

    await registry.dispatch(client, "fme_change_request", "list", { ...scope, page: 2, size: 20 });
    await registry.dispatch(client, "fme_change_request", "list", { ...scope, page: 0, size: 20 });
    await registry.dispatch(client, "fme_change_request", "list", { ...scope, page: 2, size: 20, offset: 5 });

    expect(mockRequest.mock.calls[0]![0].params).toMatchObject({ offset: 40, limit: 20 });
    expect(mockRequest.mock.calls[1]![0].params).not.toHaveProperty("offset");
    expect(mockRequest.mock.calls[2]![0].params).toMatchObject({ offset: 5 });
  });

  it("list: an explicit limit sets the page size the offset is computed from", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 5, offset: 5, totalCount: 100 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_change_request", "list", { org_id: "o1", project_id: "p1", page: 1, size: 20, limit: 5 });

    expect(mockRequest.mock.calls[0]![0].params).toMatchObject({ offset: 5, limit: 5 });
  });

  it("list: an empty limit does not shadow size", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 20, offset: 20, totalCount: 100 });
    const client = makeClient(mockRequest);
    const scope = { org_id: "o1", project_id: "p1" };

    await registry.dispatch(client, "fme_change_request", "list", { ...scope, page: 1, size: 20, limit: "" });
    await registry.dispatch(client, "fme_change_request", "list", { ...scope, page: 0, size: 20, limit: "" });

    expect(mockRequest.mock.calls[0]![0].params).toMatchObject({ offset: 20, limit: 20 });
    expect(mockRequest.mock.calls[1]![0].params).toMatchObject({ limit: 20 });
  });

  it("list: rejects page without a page size instead of returning the first page again", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_change_request", "list", { org_id: "o1", project_id: "p1", page: 1 }),
    ).rejects.toThrow(/pass size/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("approve: is destructive and its confirmation note says the change is applied", () => {
    const spec = findResource("fme_change_request").executeActions?.approve;
    expect(spec?.operationPolicy.risk).toBe("destructive");
    const note = spec?.confirmNote;
    expect(typeof note).toBe("function");
    expect((note as (i: Record<string, unknown>) => string)({ change_request_id: " cr-9 " })).toMatch(/change request "cr-9" applies it/);
    expect((note as (i: Record<string, unknown>) => string)({})).toMatch(/applies it/);
  });

  it("list: include_diff=true is sent, false or absent is dropped", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 100, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);
    const scope = { org_id: "o1", project_id: "p1" };

    await registry.dispatch(client, "fme_change_request", "list", { ...scope, include_diff: "true" });
    await registry.dispatch(client, "fme_change_request", "list", { ...scope, include_diff: false });
    await registry.dispatch(client, "fme_change_request", "list", scope);

    expect(mockRequest.mock.calls[0]![0].params.include_diff).toBe(true);
    expect(mockRequest.mock.calls[1]![0].params).not.toHaveProperty("include_diff");
    expect(mockRequest.mock.calls[2]![0].params).not.toHaveProperty("include_diff");
  });

  it("withdraw: documents that SCHEDULED can be withdrawn too", () => {
    expect(findResource("fme_change_request").executeActions?.withdraw?.actionDescription).toMatch(/REQUESTED or SCHEDULED/);
  });

  describe("create (submit)", () => {
    const scope = { org_id: "o1", project_id: "p1", environment_id: "env1" };
    const kill = { operationType: "KILL", resourceName: "my-flag" };

    it("POSTs to /fme/api/v4/change-requests with project scope and environment_id as a query param", async () => {
      const created = { id: "cr1", status: "REQUESTED", diff: {}, governance: { status: "NONE" } };
      const mockRequest = vi.fn().mockResolvedValue(created);
      const client = makeClient(mockRequest);

      const result = await registry.dispatch(client, "fme_change_request", "create", {
        ...scope,
        body: {
          ...kill,
          approvers: [{ type: "USER", email: "a@example.com" }],
          title: "Kill it",
          comment: "",
          unknownField: "dropped",
        },
      });

      const req = firstRequest(mockRequest);
      expect(req.method).toBe("POST");
      expect(req.path).toBe("/fme/api/v4/change-requests");
      expect(req.product).toBeUndefined();
      expect(req.params).toEqual({
        account_id: "test-account",
        organization_identifier: "o1",
        project_identifier: "p1",
        environment_id: "env1",
      });
      expect(req.body).toEqual({
        resourceType: "FEATURE_FLAG",
        operationType: "KILL",
        resourceName: "my-flag",
        approvers: [{ type: "USER", email: "a@example.com" }],
        title: "Kill it",
        comment: "",
      });
      expect(result).toEqual(created);
    });

    it("forwards change for CREATE and UPDATE", async () => {
      const mockRequest = vi.fn().mockResolvedValue({ id: "cr1" });
      const client = makeClient(mockRequest);
      const change = { trafficAllocation: 50 };

      await registry.dispatch(client, "fme_change_request", "create", {
        ...scope,
        body: { operationType: "UPDATE", resourceName: "my-flag", change },
      });

      expect(firstRequest(mockRequest).body).toMatchObject({ operationType: "UPDATE", change });
    });

    it("accepts RESTORE and an explicit FEATURE_FLAG resourceType, and drops null title/comment/approvers/change", async () => {
      const mockRequest = vi.fn().mockResolvedValue({ id: "cr1" });
      const client = makeClient(mockRequest);

      await registry.dispatch(client, "fme_change_request", "create", {
        ...scope,
        body: {
          operationType: "RESTORE",
          resourceName: "my-flag",
          resourceType: "FEATURE_FLAG",
          title: null,
          comment: null,
          approvers: null,
          change: null,
        },
      });

      expect(firstRequest(mockRequest).body).toEqual({
        resourceType: "FEATURE_FLAG",
        operationType: "RESTORE",
        resourceName: "my-flag",
      });
    });

    it("rejects workspace_id (Harness-native only)", async () => {
      const mockRequest = vi.fn().mockResolvedValue({});
      const client = makeClient(mockRequest);

      await expect(
        registry.dispatch(client, "fme_change_request", "create", { ...scope, workspace_id: "ws1", body: kill }),
      ).rejects.toThrow();
      expect(mockRequest).not.toHaveBeenCalled();
    });

    it("is destructive (a DELETE can apply at once), never retried, and exposes the body schema", () => {
      const spec = getOperation("fme_change_request", "create");
      expect(spec.operationPolicy).toEqual({ risk: "destructive", retryPolicy: "do_not_retry" });
      expect(spec.bodySchema?.fields.map((f) => f.name)).toEqual([
        "operationType",
        "resourceName",
        "resourceType",
        "change",
        "approvers",
        "title",
        "comment",
      ]);
    });

    it.each([
      { name: "a missing operationType", body: { resourceName: "f" }, error: /operationType is required/ },
      { name: "an unknown operationType", body: { operationType: "ARCHIVE", resourceName: "f" }, error: /operationType is required/ },
      { name: "a missing resourceName", body: { operationType: "KILL" }, error: /resourceName/ },
      { name: "a SEGMENT resourceType", body: { ...kill, resourceType: "SEGMENT" }, error: /only resourceType FEATURE_FLAG/ },
      { name: "CREATE without change", body: { operationType: "CREATE", resourceName: "f" }, error: /change is required for operationType CREATE/ },
      { name: "UPDATE without change", body: { operationType: "UPDATE", resourceName: "f" }, error: /change is required for operationType UPDATE/ },
      { name: "KILL with change", body: { ...kill, change: {} }, error: /change must not be sent for operationType KILL/ },
      { name: "DELETE with change", body: { operationType: "DELETE", resourceName: "f", change: {} }, error: /must not be sent for operationType DELETE/ },
      { name: "title inside change", body: { operationType: "UPDATE", resourceName: "f", change: { title: "t" } }, error: /not inside body.change/ },
      { name: "comment inside change", body: { operationType: "CREATE", resourceName: "f", change: { comment: "c" } }, error: /not inside body.change/ },
      { name: "an empty resourceName", body: { operationType: "KILL", resourceName: "" }, error: /resourceName/ },
      { name: "a non-string resourceName", body: { operationType: "KILL", resourceName: 7 }, error: /resourceName/ },
      { name: "a string change", body: { operationType: "UPDATE", resourceName: "f", change: "x" }, error: /change must be an object/ },
      { name: "an array change", body: { operationType: "CREATE", resourceName: "f", change: [] }, error: /change must be an object/ },
      { name: "an empty UPDATE change", body: { operationType: "UPDATE", resourceName: "f", change: {} }, error: /at least one property/ },
      { name: "non-array approvers", body: { ...kill, approvers: "a@example.com" }, error: /approvers must be an array/ },
    ])("rejects $name without HTTP", async ({ body, error }) => {
      const mockRequest = vi.fn().mockResolvedValue({});
      const client = makeClient(mockRequest);

      await expect(registry.dispatch(client, "fme_change_request", "create", { ...scope, body })).rejects.toThrow(error);
      expect(mockRequest).not.toHaveBeenCalled();
    });

    it("confirmNote names the operation, flag and environment from the effective input", () => {
      const note = getOperation("fme_change_request", "create").confirmNote;
      expect(typeof note).toBe("function");
      const text = (note as (i: Record<string, unknown>) => string | undefined)({
        environment_id: "prod-env",
        body: { operationType: "DELETE", resourceName: "my-flag" },
      });
      expect(text).toContain("DELETE");
      expect(text).toContain('"my-flag"');
      expect(text).toContain("prod-env");
      expect((note as (i: Record<string, unknown>) => string | undefined)({ body: {} })).toBeUndefined();
    });

    it("returns documented 403/409/422 as a plain Error the tool layer reports as a tool error", async () => {
      for (const status of [403, 409, 422]) {
        const client = makeClient(vi.fn().mockRejectedValue(new HarnessApiError(`HTTP ${status} problem`, status)));
        const err = await registry.dispatch(client, "fme_change_request", "create", { ...scope, body: kill }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(HarnessApiError);
      }
    });

    it.each([
      { name: "blank", value: "  " },
      { name: "numeric", value: 5 },
    ])("rejects a $name environment_id without HTTP", async ({ value }) => {
      const mockRequest = vi.fn().mockResolvedValue({});
      const client = makeClient(mockRequest);

      await expect(
        registry.dispatch(client, "fme_change_request", "create", { org_id: "o1", project_id: "p1", environment_id: value, body: kill }),
      ).rejects.toThrow(/environment_id.*non-empty string/);
      expect(mockRequest).not.toHaveBeenCalled();
    });

    it("requires environment_id and project scope", async () => {
      const mockRequest = vi.fn().mockResolvedValue({});
      const client = makeClient(mockRequest);
      const unconfigured = new Registry(makeConfig({ HARNESS_ORG: undefined, HARNESS_PROJECT: undefined }));

      await expect(
        registry.dispatch(client, "fme_change_request", "create", { org_id: "o1", project_id: "p1", body: kill }),
      ).rejects.toThrow(/environment_id/);
      await expect(
        unconfigured.dispatch(client, "fme_change_request", "create", { environment_id: "env1", body: kill }),
      ).rejects.toThrow("fme_change_request: org_id and project_id are required (account is taken from config).");
      expect(mockRequest).not.toHaveBeenCalled();
    });

    it("falls back to HARNESS_ORG/HARNESS_PROJECT and keeps project scope with resource_scope='account'", async () => {
      const mockRequest = vi.fn().mockResolvedValue({ id: "cr1" });
      const client = makeClient(mockRequest);

      await registry.dispatch(client, "fme_change_request", "create", {
        environment_id: "env1",
        resource_scope: "account",
        body: kill,
      });

      const params = firstRequest(mockRequest).params as Record<string, unknown>;
      expect(params.organization_identifier).toBeDefined();
      expect(params.project_identifier).toBeDefined();
      expect(params.environment_id).toBe("env1");
    });

    it("harness_create: posts the change request; HARNESS_READ_ONLY blocks it", async () => {
      const mockRequest = vi.fn().mockResolvedValue({ id: "cr1", status: "PUBLISHED" });
      const client = makeClient(mockRequest);
      const { registerCreateTool } = await import("../../src/tools/harness-create.js");
      const harnessCreate = publicTool((server) => registerCreateTool(server, registry, client, makeConfig()));

      const result = await harnessCreate({
        resource_type: "fme_change_request",
        org_id: "o1",
        project_id: "p1",
        params: { environment_id: "env1" },
        body: kill,
      });
      expect(result.isError).toBeFalsy();
      expect(firstRequest(mockRequest).path).toBe("/fme/api/v4/change-requests");
      expect(firstRequest(mockRequest).params).toMatchObject({ environment_id: "env1" });

      mockRequest.mockClear();
      const readOnly = makeConfig({ HARNESS_READ_ONLY: true });
      const blocked = publicTool((server) => registerCreateTool(server, new Registry(readOnly), client, readOnly));
      const blockedResult = await blocked({
        resource_type: "fme_change_request",
        org_id: "o1",
        project_id: "p1",
        params: { environment_id: "env1" },
        body: kill,
      });
      expect(blockedResult.isError).toBe(true);
      expect(mockRequest).not.toHaveBeenCalled();
    });
  });
});

describe("fme_experiment_result", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("list: routes to /fme/api/v4/experiments/{experiment_id}/metric-results with account_id/organization_identifier/project_identifier params", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], calculatedAt: null });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment_result", "list", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1/with slash",
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("GET");
    expect(req.path).toBe("/fme/api/v4/experiments/e1%2Fwith%20slash/metric-results");
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
    });
    // No environment_id param — the experiment already has exactly one environment.
    expect(req.params).not.toHaveProperty("environment_id");
  });

  it("list: throws when experiment_id missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_experiment_result", "list", { org_id: "o1", project_id: "p1" }),
    ).rejects.toThrow(/experiment_id/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("list: maps metric_ids/comparisons filters to query params", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], calculatedAt: null });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_experiment_result", "list", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
      metric_ids: ["m1", "m2"],
      comparisons: ["on"],
    });

    const req = firstRequest(mockRequest);
    expect(req.params).toMatchObject({ metric_ids: ["m1", "m2"], comparisons: ["on"] });
  });

  it("list: extractor maps {data, calculatedAt} to {items, total, calculatedAt}", async () => {
    const results = [
      {
        metricId: { id: "m1", name: null },
        category: "KEY",
        comparison: "off",
        positive: true,
        value: 0.0,
        errorMargin: 0.0,
        pvalue: null,
        metricResultState: null,
        impactLower: 0.0,
        impactUpper: 0.0,
        baselineMean: 1.0,
        baselineSampleSize: 16,
        comparisonSampleSize: 14,
        varianceReduction: { status: "NOT_APPLIED", method: "NONE" },
      },
    ];
    const mockRequest = vi.fn().mockResolvedValue({ data: results, calculatedAt: null });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "fme_experiment_result", "list", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
    })) as { items: unknown[]; total: number; calculatedAt: string | null };

    expect(result.items).toEqual(results);
    expect(result.total).toBe(1);
    expect(result.calculatedAt).toBeNull();
  });

  it("list: result is a closed {items, total, calculatedAt} — no raw data envelope survives", async () => {
    const results = [{ metricId: { id: "m1", name: null }, category: "KEY", value: 0.5 }];
    const mockRequest = vi.fn().mockResolvedValue({ data: results, calculatedAt: "2025-06-01T12:00:00Z" });
    const client = makeClient(mockRequest);

    const result = await registry.dispatch(client, "fme_experiment_result", "list", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
    });

    expect(result).toEqual({ items: results, total: 1, calculatedAt: "2025-06-01T12:00:00Z" });
  });

  it("list: skips compaction so stat fields (value, pvalue, impact, sample sizes) survive harness_list's default compact", async () => {
    const resource = findResource("fme_experiment_result");
    expect(resource.operations.list?.skipCompact).toBe(true);

    // Documents why: the generic compact whitelist would strip everything but metricId/category.
    const row = {
      metricId: { id: "m1", name: null },
      category: "KEY",
      comparison: "off",
      value: 0.12,
      pvalue: 0.03,
      impactLower: 0.01,
      impactUpper: 0.2,
      baselineSampleSize: 16,
      comparisonSampleSize: 14,
    };
    const [stripped] = compactItems([row]) as Record<string, unknown>[];
    expect(stripped).not.toHaveProperty("value");
    expect(stripped).not.toHaveProperty("pvalue");
  });

  it("execute summary: routes to GET /fme/api/v4/experiments/{experiment_id} with account_id/organization_identifier/project_identifier params", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ id: "e1", summary: { sampleCounts: [], calculatedAt: null } });
    const client = makeClient(mockRequest);

    await registry.dispatchExecute(client, "fme_experiment_result", "summary", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1/with slash",
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("GET");
    expect(req.path).toBe("/fme/api/v4/experiments/e1%2Fwith%20slash");
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
    });
    expect(req.params).not.toHaveProperty("environment_id");
    expect(req.body).toBeUndefined();
  });

  it("execute summary: throws when experiment_id missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatchExecute(client, "fme_experiment_result", "summary", { org_id: "o1", project_id: "p1" }),
    ).rejects.toThrow(/experiment_id/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("execute summary: throws when org_id/project_id missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatchExecute(client, "fme_experiment_result", "summary", { experiment_id: "e1" }),
    ).rejects.toThrow("fme_experiment_result: org_id and project_id are required (account is taken from config).");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("execute summary: extracts only {sampleCounts, calculatedAt} from the experiment's summary field", async () => {
    const summary = {
      sampleCounts: [
        { treatment: "off", count: 48213, srmState: null },
        { treatment: "on", count: 48097, srmState: "BALANCED" },
      ],
      calculatedAt: "2025-06-10T08:00:00Z",
    };
    const mockRequest = vi.fn().mockResolvedValue({
      id: "e1",
      name: "checkout test",
      status: "RUNNING",
      comparisonTreatments: ["on"],
      summary,
    });
    const client = makeClient(mockRequest);

    const result = await registry.dispatchExecute(client, "fme_experiment_result", "summary", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
    });

    expect(result).toEqual(summary);
    expect(result).not.toHaveProperty("id");
    expect(result).not.toHaveProperty("summary");
  });

  it("execute summary: never-calculated experiment keeps zero counts, INSUFFICIENT_DATA and calculatedAt null", async () => {
    const summary = {
      sampleCounts: [
        { treatment: "off", count: 0, srmState: null },
        { treatment: "on", count: 0, srmState: "INSUFFICIENT_DATA" },
      ],
      calculatedAt: null,
    };
    const mockRequest = vi.fn().mockResolvedValue({ id: "e1", summary });
    const client = makeClient(mockRequest);

    const result = await registry.dispatchExecute(client, "fme_experiment_result", "summary", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
    });

    expect(result).toEqual(summary);
  });

  it("execute summary: omitted calculatedAt is normalized to null", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ id: "e1", summary: { sampleCounts: [] } });
    const client = makeClient(mockRequest);

    const result = await registry.dispatchExecute(client, "fme_experiment_result", "summary", {
      org_id: "o1",
      project_id: "p1",
      experiment_id: "e1",
    });

    expect(result).toEqual({ sampleCounts: [], calculatedAt: null });
  });

  it.each([
    ["missing", { id: "e1" }],
    ["null", { id: "e1", summary: null }],
    ["an array", { id: "e1", summary: [] }],
    ["missing sampleCounts", { id: "e1", summary: { calculatedAt: null } }],
    ["a non-object response", "not an experiment"],
    ["a null response", null],
  ])("execute summary: throws when the experiment response's summary is %s", async (_label, response) => {
    const mockRequest = vi.fn().mockResolvedValue(response);
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatchExecute(client, "fme_experiment_result", "summary", {
        org_id: "o1",
        project_id: "p1",
        experiment_id: "e1",
      }),
    ).rejects.toThrow("Experiment response did not include a summary with sampleCounts.");
  });

  it.each([
    [400, "validation error"],
    [403, "forbidden"],
    [404, "experiment not found"],
  ])("execute summary: propagates HarnessApiError %i unchanged", async (status, message) => {
    const apiError = new HarnessApiError(message, status);
    const mockRequest = vi.fn().mockRejectedValue(apiError);
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatchExecute(client, "fme_experiment_result", "summary", {
        org_id: "o1",
        project_id: "p1",
        experiment_id: "e1",
      }),
    ).rejects.toBe(apiError);
  });

  it("summary action is read/safe", () => {
    const action = findResource("fme_experiment_result").executeActions?.summary;
    expect(action?.operationPolicy).toEqual({ risk: "read", retryPolicy: "safe" });
  });

  it("is list-only plus the read-only summary action: no get, create, update, or delete", () => {
    const resource = findResource("fme_experiment_result");
    expect(resource.operations.list).toBeDefined();
    expect(Object.keys(resource.executeActions ?? {})).toEqual(["summary"]);
    expect(resource.operations.get).toBeUndefined();
    expect(resource.operations.create).toBeUndefined();
    expect(resource.operations.update).toBeUndefined();
    expect(resource.operations.delete).toBeUndefined();
  });
});

describe("fme_event_type", () => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  it("list: routes to /fme/api/v4/event-types with account_id/organization_identifier/project_identifier params", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 100, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_event_type", "list", {
      org_id: "o1",
      project_id: "p1",
    });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/event-types");
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
    });
  });

  it("list: throws when org_id/project_id missing (no silent fallback to ambient config)", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(registry.dispatch(client, "fme_event_type", "list", {})).rejects.toThrow(
      "fme_event_type: org_id and project_id are required (account is taken from config).",
    );
    expect(mockRequest).not.toHaveBeenCalled();

    await expect(registry.dispatch(client, "fme_event_type", "list", { org_id: "o1" })).rejects.toThrow(
      "fme_event_type: org_id and project_id are required (account is taken from config).",
    );
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("list: maps each documented filter to the correct query param", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 100, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_event_type", "list", {
      org_id: "o1",
      project_id: "p1",
      name: "page_view",
      traffic_type: "tt1",
      offset: 10,
      limit: 20,
    });

    const req = firstRequest(mockRequest);
    expect(req.params).toMatchObject({
      name: "page_view",
      traffic_type: "tt1",
      offset: 10,
      limit: 20,
    });
  });

  it("list: extractor maps {data, totalCount} to {items, total}", async () => {
    const eventTypes = [{ id: "e1", name: "page_view" }];
    const mockRequest = vi.fn().mockResolvedValue({ data: eventTypes, limit: 100, offset: 0, totalCount: 1 });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "fme_event_type", "list", {
      org_id: "o1",
      project_id: "p1",
    })) as { items: unknown[]; total: number };

    expect(result.items).toEqual(eventTypes);
    expect(result.total).toBe(1);
  });

  it("list: harness_list size maps to limit", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ data: [], limit: 5, offset: 0, totalCount: 0 });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_event_type", "list", {
      org_id: "o1",
      project_id: "p1",
      size: 5,
    });

    const req = firstRequest(mockRequest);
    expect(req.params).toMatchObject({ limit: 5 });
  });

  it("get: routes to /fme/api/v4/event-types/{event_type_id} and URL-encodes the id", async () => {
    const mockRequest = vi.fn().mockResolvedValue({ id: "e1/with slash", name: "page_view" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "fme_event_type", "get", {
      org_id: "o1",
      project_id: "p1",
      event_type_id: "e1/with slash",
    });

    const req = firstRequest(mockRequest);
    expect(req.path).toBe("/fme/api/v4/event-types/e1%2Fwith%20slash");
  });

  it("get: throws when event_type_id missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_event_type", "get", { org_id: "o1", project_id: "p1" }),
    ).rejects.toThrow(/event_type_id/);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("get: throws when org_id/project_id missing", async () => {
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    await expect(
      registry.dispatch(client, "fme_event_type", "get", { event_type_id: "e1" }),
    ).rejects.toThrow("fme_event_type: org_id and project_id are required (account is taken from config).");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("has no create/update/delete operations (read-only)", () => {
    const resource = findResource("fme_event_type");
    expect(resource.operations.list).toBeDefined();
    expect(resource.operations.get).toBeDefined();
    expect(resource.operations.create).toBeUndefined();
    expect(resource.operations.update).toBeUndefined();
    expect(resource.operations.delete).toBeUndefined();
  });
});

describe.each([
  {
    resourceType: "fme_impression",
    path: "/fme/api/v4/impressions",
    required: { feature_flag_name: "my_flag", environment_id: "env1" },
    filters: { treatment: ["on", "off"], key: "user-1" },
    expectedFilterParams: { treatment: ["on", "off"], key: "user-1" },
    row: { key: "user-1", treatment: "on", label: "default rule", evaluatedAt: "2026-12-11T20:12:44.928Z" },
  },
  {
    resourceType: "fme_event",
    path: "/fme/api/v4/events",
    required: { event_type_id: "checkout", environment_id: "env1" },
    filters: { traffic_type: "user", key: "user-1" },
    expectedFilterParams: { traffic_type: "user", key: "user-1" },
    row: { key: "user-1", eventTypeId: "checkout", value: 3, properties: { plan: "pro" }, trackedAt: "2026-12-11T20:12:44.928Z" },
  },
])("$resourceType", ({ resourceType, path, required, filters, expectedFilterParams, row }) => {
  let registry: Registry;

  beforeEach(() => {
    registry = new Registry(makeConfig());
  });

  const page = {
    data: [row],
    limit: 50,
    hasMore: true,
    startAt: "2026-12-11T19:12:00Z",
    endAt: "2026-12-11T20:12:00Z",
  };

  it("list: routes to the v4 endpoint with scope, required and optional filters", async () => {
    const mockRequest = vi.fn().mockResolvedValue(page);
    const client = makeClient(mockRequest);

    await registry.dispatch(client, resourceType, "list", {
      org_id: "o1",
      project_id: "p1",
      ...required,
      ...filters,
      start_time: "2026-12-11T19:00:00Z",
      end_time: "2026-12-11T20:00:00Z",
      limit: 500,
    });

    const req = firstRequest(mockRequest);
    expect(req.method).toBe("GET");
    expect(req.path).toBe(path);
    expect(req.params).toMatchObject({
      account_id: "test-account",
      organization_identifier: "o1",
      project_identifier: "p1",
      ...required,
      ...expectedFilterParams,
      start_time: "2026-12-11T19:00:00Z",
      end_time: "2026-12-11T20:00:00Z",
      limit: 500,
    });
  });

  it("list: an explicit limit wins over harness_list size", async () => {
    const mockRequest = vi.fn().mockResolvedValue(page);
    const client = makeClient(mockRequest);

    await registry.dispatch(client, resourceType, "list", { org_id: "o1", project_id: "p1", ...required, size: 20, limit: 300 });
    expect(firstRequest(mockRequest).params).toMatchObject({ limit: 300 });

    mockRequest.mockClear();
    await registry.dispatch(client, resourceType, "list", { org_id: "o1", project_id: "p1", ...required, size: 20 });
    expect(firstRequest(mockRequest).params).toMatchObject({ limit: 20 });
  });

  it("list: keeps hasMore and the effective window next to the rows", async () => {
    const client = makeClient(vi.fn().mockResolvedValue(page));

    const result = await registry.dispatch(client, resourceType, "list", { org_id: "o1", project_id: "p1", ...required });

    expect(result).toEqual({
      items: [row],
      total: 1,
      hasMore: true,
      limit: 50,
      startAt: "2026-12-11T19:12:00Z",
      endAt: "2026-12-11T20:12:00Z",
    });
  });

  it.each(Object.keys(required))("list: requires %s before any HTTP call", async (field) => {
    const mockRequest = vi.fn();
    const client = makeClient(mockRequest);
    const input: Record<string, unknown> = { org_id: "o1", project_id: "p1", ...required };
    delete input[field];

    await expect(registry.dispatch(client, resourceType, "list", input)).rejects.toThrow(
      `Missing required filter(s) for listing ${resourceType}: ${field}.`,
    );
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("list: throws when org_id/project_id missing (no legacy workspace_id mode)", async () => {
    const mockRequest = vi.fn();
    const client = makeClient(mockRequest);

    await expect(registry.dispatch(client, resourceType, "list", { ...required })).rejects.toThrow(
      `${resourceType}: org_id and project_id are required (account is taken from config).`,
    );
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("is read-only and list-only, with rows left uncompacted", () => {
    const resource = findResource(resourceType);

    expect(Object.keys(resource.operations)).toEqual(["list"]);
    expect(resource.operations.list?.operationPolicy?.risk).toBe("read");
    expect(resource.operations.list?.skipCompact).toBe(true);
    expect(resource.executeActions).toBeUndefined();
  });
});

describe("fmeRawDataListExtract", () => {
  it("returns an empty page with hasMore false when the API omits hasMore", () => {
    expect(fmeRawDataListExtract({ data: [], limit: 50, startAt: "s", endAt: "e" })).toEqual({
      items: [], total: 0, hasMore: false, limit: 50, startAt: "s", endAt: "e",
    });
  });

  it("keeps an explicit hasMore false", () => {
    expect(fmeRawDataListExtract({ data: [{ key: "k" }], hasMore: false })).toMatchObject({ total: 1, hasMore: false });
  });

  it.each([null, "text", [{ key: "k" }], {}, { data: "not-an-array" }])("passes a non-envelope response through: %j", (raw) => {
    expect(fmeRawDataListExtract(raw)).toEqual(raw);
  });
});
