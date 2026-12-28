/**
 * Integration tests with a mock Harness API.
 *
 * Tests the full request flow from Registry dispatch through HarnessClient
 * to mocked fetch responses, validating URL construction, auth headers,
 * query params, body building, response extraction, and error handling.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { HarnessClient } from "../../src/client/harness-client.js";
import { Registry } from "../../src/registry/index.js";
import type { Config } from "../../src/config.js";
import { HarnessApiError } from "../../src/utils/errors.js";

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    HARNESS_API_KEY: "pat.testaccount.tokenid.secret",
    HARNESS_ACCOUNT_ID: "testaccount",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_ORG: "default",
    HARNESS_PROJECT: "test-project",
    HARNESS_API_TIMEOUT_MS: 5000,
    HARNESS_MAX_RETRIES: 0, // No retries for tests
    LOG_LEVEL: "error",
    ...overrides,
  };
}

function mockFetchResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Integration: Registry → HarnessClient → fetch", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch");
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  describe("pipeline list", () => {
    it("sends correct URL, headers, and body for pipeline list", async () => {
      fetchSpy.mockResolvedValueOnce(
        mockFetchResponse({
          status: "SUCCESS",
          data: {
            content: [
              { identifier: "deploy-prod", name: "Deploy to Production" },
              { identifier: "build-test", name: "Build and Test" },
            ],
            totalElements: 2,
            totalPages: 1,
          },
        }),
      );

      const config = makeConfig();
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      const result = (await registry.dispatch(client, "pipeline", "list", {
        org_id: "default",
        project_id: "test-project",
        search_term: "deploy",
        page: 0,
        size: 10,
      })) as { items: unknown[]; total: number };

      // Verify fetch was called
      expect(fetchSpy).toHaveBeenCalledOnce();
      const [url, options] = fetchSpy.mock.calls[0]!;
      const urlStr = url instanceof URL ? url.toString() : String(url);

      // Verify URL structure
      expect(urlStr).toContain("app.harness.io");
      expect(urlStr).toContain("/pipeline/api/pipelines/list");
      expect(urlStr).toContain("orgIdentifier=default");
      expect(urlStr).toContain("projectIdentifier=test-project");
      expect(urlStr).toContain("searchTerm=deploy");
      expect(urlStr).toContain("page=0");
      expect(urlStr).toContain("size=10");

      // Verify auth header
      const headers = (options as RequestInit)?.headers as Record<string, string>;
      expect(headers["x-api-key"]).toBe("pat.testaccount.tokenid.secret");

      // Verify method
      expect((options as RequestInit)?.method).toBe("POST");

      // Verify response extraction
      expect(result.items).toHaveLength(2);
      expect(result.total).toBe(2);
    });
  });

  describe("pipeline get", () => {
    it("resolves path params and extracts response", async () => {
      fetchSpy.mockResolvedValueOnce(
        mockFetchResponse({
          status: "SUCCESS",
          data: {
            identifier: "my-pipeline",
            name: "My Pipeline",
            yamlPipeline: "pipeline:\n  name: My Pipeline",
          },
        }),
      );

      const config = makeConfig();
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      const result = (await registry.dispatch(client, "pipeline", "get", {
        org_id: "default",
        project_id: "test-project",
        pipeline_id: "my-pipeline",
      })) as Record<string, unknown>;

      const [url] = fetchSpy.mock.calls[0]!;
      const urlStr = String(url);

      // Path param substitution
      expect(urlStr).toContain("/pipeline/api/pipelines/my-pipeline");
      // Scope params present
      expect(urlStr).toContain("orgIdentifier=default");

      // Response extracted from data wrapper
      expect(result.identifier).toBe("my-pipeline");
      expect(result.yamlPipeline).toBeDefined();
    });
  });

  describe("error handling", () => {
    it("throws HarnessApiError for 401 unauthorized", async () => {
      const mock401Body = {
        status: "ERROR",
        code: "INVALID_TOKEN",
        message: "Token is invalid or expired",
        correlationId: "corr-123",
      };
      fetchSpy.mockResolvedValueOnce(mockFetchResponse(mock401Body, 401));
      fetchSpy.mockResolvedValueOnce(mockFetchResponse(mock401Body, 401));

      const config = makeConfig();
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      await expect(
        registry.dispatch(client, "pipeline", "list", {}),
      ).rejects.toThrow(HarnessApiError);

      try {
        await registry.dispatch(client, "pipeline", "list", {});
      } catch (err) {
        // The first call already threw — this will too, but let's catch for assertion
        if (err instanceof HarnessApiError) {
          expect(err.statusCode).toBe(401);
        }
      }
    });

    it("throws HarnessApiError for 404 not found", async () => {
      fetchSpy.mockResolvedValueOnce(
        mockFetchResponse(
          {
            status: "ERROR",
            code: "RESOURCE_NOT_FOUND",
            message: "Pipeline not found",
          },
          404,
        ),
      );

      const config = makeConfig();
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      try {
        await registry.dispatch(client, "pipeline", "get", { pipeline_id: "missing" });
        expect.unreachable();
      } catch (err) {
        expect(err).toBeInstanceOf(HarnessApiError);
        expect((err as HarnessApiError).statusCode).toBe(404);
      }
    });

    it("throws HarnessApiError for 500 server error", async () => {
      fetchSpy.mockResolvedValueOnce(
        mockFetchResponse({ status: "ERROR", message: "Internal server error" }, 500),
      );

      const config = makeConfig();
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      try {
        await registry.dispatch(client, "pipeline", "list", {});
        expect.unreachable();
      } catch (err) {
        expect(err).toBeInstanceOf(HarnessApiError);
        expect((err as HarnessApiError).statusCode).toBe(500);
      }
    });
  });

  describe("scope injection", () => {
    it("injects org and project for project-scoped resources when provided in input", async () => {
      fetchSpy.mockResolvedValueOnce(
        mockFetchResponse({ status: "SUCCESS", data: { content: [], totalElements: 0 } }),
      );

      const config = makeConfig({
        HARNESS_ORG: "my-org",
        HARNESS_PROJECT: "my-project",
      });
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      await registry.dispatch(client, "pipeline", "list", {
        org_id: "my-org",
        project_id: "my-project",
      });

      const [url] = fetchSpy.mock.calls[0]!;
      const urlStr = String(url);
      expect(urlStr).toContain("orgIdentifier=my-org");
      expect(urlStr).toContain("projectIdentifier=my-project");
    });

    it("allows overriding org and project via input", async () => {
      fetchSpy.mockResolvedValueOnce(
        mockFetchResponse({ status: "SUCCESS", data: { content: [], totalElements: 0 } }),
      );

      const config = makeConfig();
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      await registry.dispatch(client, "pipeline", "list", {
        org_id: "custom-org",
        project_id: "custom-project",
      });

      const [url] = fetchSpy.mock.calls[0]!;
      const urlStr = String(url);
      expect(urlStr).toContain("orgIdentifier=custom-org");
      expect(urlStr).toContain("projectIdentifier=custom-project");
    });

    it("injects org and project inside bodyWrapperKey wrapper on connector create", async () => {
      fetchSpy.mockResolvedValueOnce(
        mockFetchResponse({ status: "SUCCESS", data: { connector: { identifier: "k8s" } } }),
      );

      const config = makeConfig();
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      await registry.dispatch(client, "connector", "create", {
        org_id: "scoped-org",
        project_id: "scoped-project",
        body: {
          connector: {
            identifier: "k8s",
            name: "K8s",
            type: "K8sCluster",
            spec: { credential: { type: "InheritFromDelegate" } },
          },
        },
      });

      const [, options] = fetchSpy.mock.calls[0]!;
      const body = JSON.parse((options as RequestInit).body as string) as {
        connector: Record<string, unknown>;
        orgIdentifier?: string;
        projectIdentifier?: string;
      };

      expect(body.connector.orgIdentifier).toBe("scoped-org");
      expect(body.connector.projectIdentifier).toBe("scoped-project");
      expect(body.orgIdentifier).toBeUndefined();
      expect(body.projectIdentifier).toBeUndefined();
    });

    it("validates bodySchema required fields inside bodyWrapperKey wrapper", async () => {
      const config = makeConfig();
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      await expect(
        registry.dispatch(client, "connector", "create", {
          body: {
            connector: {
              name: "Missing required fields",
            },
          },
        }),
      ).rejects.toThrow(/Missing required fields for connector: identifier, type, spec/);

      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe("body building", () => {
    it("pipeline create sends YAML body with correct Content-Type", async () => {
      fetchSpy.mockResolvedValueOnce(
        mockFetchResponse({ status: "SUCCESS", data: { identifier: "new-pipe" } }),
      );

      const config = makeConfig();
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      const yaml = "pipeline:\n  name: New Pipeline\n  identifier: new-pipe";
      await registry.dispatch(client, "pipeline", "create", {
        body: { yamlPipeline: yaml },
      });

      const [, options] = fetchSpy.mock.calls[0]!;
      const init = options as RequestInit;
      const headers = init.headers as Record<string, string>;
      expect(headers["Content-Type"]).toBe("application/yaml");
      // Body is the raw YAML string
      expect(init.body).toBe(yaml);
    });

    it("connector create converts raw YAML string bodies to JSON", async () => {
      fetchSpy.mockResolvedValueOnce(
        mockFetchResponse({ status: "SUCCESS", data: { connector: { identifier: "k8s" } } }),
      );

      const config = makeConfig();
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      await registry.dispatch(client, "connector", "create", {
        body: [
          "connector:",
          "  name: K8s",
          "  identifier: k8s",
          "  type: K8sCluster",
          "  spec:",
          "    credential:",
          "      type: InheritFromDelegate",
        ].join("\n"),
      });

      const [, options] = fetchSpy.mock.calls[0]!;
      const init = options as RequestInit;
      const headers = init.headers as Record<string, string>;
      expect(headers["Content-Type"]).toBe("application/json");
      expect(JSON.parse(init.body as string)).toMatchObject({
        connector: {
          name: "K8s",
          identifier: "k8s",
          type: "K8sCluster",
          spec: {
            credential: {
              type: "InheritFromDelegate",
            },
          },
        },
      });
    });

    it.each(["- just\n- a\n- list", "", "null", "~", "---", "   "])(
      "connector create rejects invalid raw YAML string bodies (%j)",
      async (yamlBody) => {
        const config = makeConfig();
        const client = new HarnessClient(config);
        const registry = new Registry(config);

        await expect(
          registry.dispatch(client, "connector", "create", {
            body: yamlBody,
          }),
        ).rejects.toThrow(/body must be a JSON object or YAML object/);

        expect(fetchSpy).not.toHaveBeenCalled();
      },
    );
  });

  describe("execution lifecycle", () => {
    it("list → get flow works end-to-end", async () => {
      // List executions
      fetchSpy.mockResolvedValueOnce(
        mockFetchResponse({
          status: "SUCCESS",
          data: {
            content: [
              { planExecutionId: "exec-1", status: "Failed", pipelineIdentifier: "deploy" },
            ],
            totalElements: 1,
          },
        }),
      );

      const config = makeConfig();
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      const listResult = (await registry.dispatch(client, "execution", "list", {
        status: "Failed",
      })) as { items: Array<{ planExecutionId: string }> };

      expect(listResult.items).toHaveLength(1);
      const execId = listResult.items[0]!.planExecutionId;

      // Get execution details
      fetchSpy.mockResolvedValueOnce(
        mockFetchResponse({
          status: "SUCCESS",
          data: {
            pipelineExecutionSummary: {
              planExecutionId: execId,
              status: "Failed",
              pipelineIdentifier: "deploy",
              executionErrorInfo: { message: "Step 3 failed" },
            },
          },
        }),
      );

      const getResult = (await registry.dispatch(client, "execution", "get", {
        execution_id: execId,
      })) as Record<string, unknown>;

      expect(getResult).toBeDefined();
    });
  });

  describe("iacm workspace writes", () => {
    const workspaceBody = {
      identifier: "payments-prod",
      name: "Payments Production",
      provider_connector: "account.aws",
      provisioner: "terraform",
      terraform_variables: {},
      environment_variables: {},
    };

    it("create posts JSON body to IaCM path and projects policy_evaluation", async () => {
      fetchSpy.mockResolvedValueOnce(
        mockFetchResponse({
          policy_evaluation: { status: "success" },
          identifier: "payments-prod",
          extra: "dropped",
        }),
      );

      const config = makeConfig({ HARNESS_TOOLSETS: "iacm" });
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      const result = await registry.dispatch(client, "iacm_workspace", "create", {
        org_id: "default",
        project_id: "test-project",
        body: workspaceBody,
      });

      expect(fetchSpy).toHaveBeenCalledOnce();
      const [url, options] = fetchSpy.mock.calls[0]!;
      const urlStr = url instanceof URL ? url.toString() : String(url);
      const init = options as RequestInit;
      const headers = init.headers as Record<string, string>;

      expect(urlStr).toContain("/iacm/api/orgs/default/projects/test-project/workspaces");
      expect(urlStr).toContain("accountIdentifier=testaccount");
      expect((init.method ?? "GET").toUpperCase()).toBe("POST");
      expect(headers["x-api-key"]).toBe("pat.testaccount.tokenid.secret");
      expect(headers["Content-Type"]).toBe("application/json");
      const sentBody = JSON.parse(init.body as string);
      expect(sentBody).toEqual(workspaceBody);
      expect(sentBody).not.toHaveProperty("orgIdentifier");
      expect(sentBody).not.toHaveProperty("projectIdentifier");
      expect(result).toEqual({ policy_evaluation: { status: "success" } });
    });

    it("update puts JSON body by workspace identifier and projects policy_evaluation", async () => {
      fetchSpy.mockResolvedValueOnce(
        mockFetchResponse({
          policy_evaluation: { status: "success" },
          name: "Payments Production",
        }),
      );

      const config = makeConfig({ HARNESS_TOOLSETS: "iacm" });
      const client = new HarnessClient(config);
      const registry = new Registry(config);
      const updateBody = {
        name: "Payments Production",
        provider_connector: "account.aws",
        provisioner: "terraform",
        terraform_variables: {},
        environment_variables: {},
      };

      const result = await registry.dispatch(client, "iacm_workspace", "update", {
        org_id: "default",
        project_id: "test-project",
        workspace_id: "payments-prod",
        body: updateBody,
      });

      expect(fetchSpy).toHaveBeenCalledOnce();
      const [url, options] = fetchSpy.mock.calls[0]!;
      const urlStr = url instanceof URL ? url.toString() : String(url);
      const init = options as RequestInit;

      expect(urlStr).toContain(
        "/iacm/api/orgs/default/projects/test-project/workspaces/payments-prod",
      );
      expect((init.method ?? "GET").toUpperCase()).toBe("PUT");
      expect(JSON.parse(init.body as string)).toEqual(updateBody);
      expect(result).toEqual({ policy_evaluation: { status: "success" } });
    });

    it("rejects invalid create bodies before calling fetch", async () => {
      const config = makeConfig({ HARNESS_TOOLSETS: "iacm" });
      const client = new HarnessClient(config);
      const registry = new Registry(config);
      const invalidBody = { ...workspaceBody };
      delete (invalidBody as { provisioner?: string }).provisioner;

      await expect(
        registry.dispatch(client, "iacm_workspace", "create", {
          org_id: "default",
          project_id: "test-project",
          body: invalidBody,
        }),
      ).rejects.toThrow("provisioner");

      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe("iacm variable set writes", () => {
    it("create posts JSON body through pathBuilder and returns the VariableSet", async () => {
      fetchSpy.mockResolvedValueOnce(
        mockFetchResponse({
          identifier: "shared-env",
          name: "Shared Env",
          terraform_variables: {},
          environment_variables: {},
        }),
      );

      const config = makeConfig({ HARNESS_TOOLSETS: "iacm" });
      const client = new HarnessClient(config);
      const registry = new Registry(config);
      const body = {
        identifier: "shared-env",
        name: "Shared Env",
        terraform_variables: {},
        environment_variables: {},
      };

      const result = await registry.dispatch(client, "iacm_variable_set", "create", {
        org_id: "default",
        project_id: "test-project",
        body,
      });

      expect(fetchSpy).toHaveBeenCalledOnce();
      const [url, options] = fetchSpy.mock.calls[0]!;
      const urlStr = url instanceof URL ? url.toString() : String(url);
      const init = options as RequestInit;
      expect(urlStr).toContain("/iacm/api/orgs/default/projects/test-project/variable-set");
      expect((init.method ?? "GET").toUpperCase()).toBe("POST");
      expect(JSON.parse(init.body as string)).toEqual(body);
      expect(result).toEqual(body);
    });

    it("update puts by variable_set_id at org scope", async () => {
      fetchSpy.mockResolvedValueOnce(
        mockFetchResponse({ identifier: "shared-env", name: "Shared Env Updated" }),
      );

      const config = makeConfig({ HARNESS_TOOLSETS: "iacm" });
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      const result = await registry.dispatch(client, "iacm_variable_set", "update", {
        resource_scope: "org",
        org_id: "default",
        variable_set_id: "shared-env",
        body: {
          name: "Shared Env Updated",
          terraform_variables: {},
          environment_variables: {},
        },
      });

      const [url, options] = fetchSpy.mock.calls[0]!;
      const urlStr = url instanceof URL ? url.toString() : String(url);
      expect(urlStr).toContain("/iacm/api/orgs/default/variable-set/shared-env");
      expect((options as RequestInit).method?.toUpperCase()).toBe("PUT");
      expect(JSON.parse((options as RequestInit).body as string)).toEqual({
        name: "Shared Env Updated",
        terraform_variables: {},
        environment_variables: {},
      });
      expect(result).toEqual({ identifier: "shared-env", name: "Shared Env Updated" });
    });
  });

  describe("iacm module registry writes", () => {
    it("create posts JSON body with scope query params and returns the module", async () => {
      const module = { id: "4640", name: "vpc", system: "aws" };
      fetchSpy.mockResolvedValueOnce(mockFetchResponse(module));

      const config = makeConfig({ HARNESS_TOOLSETS: "iacm" });
      const client = new HarnessClient(config);
      const registry = new Registry(config);
      const body = {
        name: "vpc",
        system: "aws",
        repository: "terraform-modules",
        repository_connector: "account.github",
      };

      const result = await registry.dispatch(client, "iacm_module", "create", {
        org_id: "default",
        project_id: "test-project",
        body,
      });

      expect(fetchSpy).toHaveBeenCalledOnce();
      const [url, options] = fetchSpy.mock.calls[0]!;
      const urlStr = url instanceof URL ? url.toString() : String(url);
      const init = options as RequestInit;
      expect(urlStr).toContain("/iacm/api/modules");
      expect(urlStr).toContain("scope_org=default");
      expect(urlStr).toContain("scope_project=test-project");
      expect((init.method ?? "GET").toUpperCase()).toBe("POST");
      expect(JSON.parse(init.body as string)).toEqual(body);
      expect(result).toEqual(module);
    });

    it("update puts by module id and maps resource_id", async () => {
      const updated = { id: "4640", name: "vpc", system: "aws", description: "updated" };
      fetchSpy.mockResolvedValueOnce(mockFetchResponse(updated));

      const config = makeConfig({ HARNESS_TOOLSETS: "iacm" });
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      const result = await registry.dispatch(client, "iacm_module", "update", {
        id: "4640",
        org_id: "default",
        body: {
          name: "vpc",
          system: "aws",
          description: "updated",
        },
      });

      const [url, options] = fetchSpy.mock.calls[0]!;
      const urlStr = url instanceof URL ? url.toString() : String(url);
      expect(urlStr).toContain("/iacm/api/modules/4640");
      expect(urlStr).toContain("scope_org=default");
      expect((options as RequestInit).method?.toUpperCase()).toBe("PUT");
      expect(JSON.parse((options as RequestInit).body as string)).toEqual({
        name: "vpc",
        system: "aws",
        description: "updated",
      });
      expect(result).toEqual(updated);
    });

    it("create omits scope params when org/project come only from config defaults", async () => {
      fetchSpy.mockResolvedValueOnce(mockFetchResponse({ id: "4641", name: "vpc", system: "aws" }));

      // HARNESS_ORG=default and HARNESS_PROJECT=test-project are set in makeConfig.
      const config = makeConfig({ HARNESS_TOOLSETS: "iacm" });
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      await registry.dispatch(client, "iacm_module", "create", {
        body: { name: "vpc", system: "aws" },
      });

      const [url] = fetchSpy.mock.calls[0]!;
      const urlStr = url instanceof URL ? url.toString() : String(url);
      expect(urlStr).not.toContain("scope_org");
      expect(urlStr).not.toContain("scope_project");
      expect(urlStr).not.toContain("orgIdentifier");
      expect(urlStr).not.toContain("projectIdentifier");
    });

    it("create with resource_scope=org sends scope_org only, resolving org from config", async () => {
      fetchSpy.mockResolvedValueOnce(mockFetchResponse({ id: "4642", name: "vpc", system: "aws" }));

      const config = makeConfig({ HARNESS_TOOLSETS: "iacm" });
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      await registry.dispatch(client, "iacm_module", "create", {
        resource_scope: "org",
        body: { name: "vpc", system: "aws" },
      });

      const [url] = fetchSpy.mock.calls[0]!;
      const urlStr = url instanceof URL ? url.toString() : String(url);
      expect(urlStr).toContain("scope_org=default");
      expect(urlStr).not.toContain("scope_project");
    });

    it("list and get accept the same scope params as create/update", async () => {
      fetchSpy.mockResolvedValueOnce(mockFetchResponse([{ id: "4640", name: "vpc" }]));

      const config = makeConfig({ HARNESS_TOOLSETS: "iacm" });
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      await registry.dispatch(client, "iacm_module", "list", {
        resource_scope: "project",
        org_id: "default",
        project_id: "test-project",
      });

      const [listUrl] = fetchSpy.mock.calls[0]!;
      const listUrlStr = listUrl instanceof URL ? listUrl.toString() : String(listUrl);
      expect(listUrlStr).toContain("/iacm/api/modules");
      expect(listUrlStr).toContain("scope_org=default");
      expect(listUrlStr).toContain("scope_project=test-project");
      expect(listUrlStr).not.toContain("orgIdentifier");

      fetchSpy.mockResolvedValueOnce(mockFetchResponse({ id: "4640", name: "vpc" }));
      await registry.dispatch(client, "iacm_module", "get", {
        id: "4640",
        org_id: "default",
        project_id: "test-project",
      });

      const [getUrl] = fetchSpy.mock.calls[1]!;
      const getUrlStr = getUrl instanceof URL ? getUrl.toString() : String(getUrl);
      expect(getUrlStr).toContain("/iacm/api/modules/4640");
      expect(getUrlStr).toContain("scope_org=default");
      expect(getUrlStr).toContain("scope_project=test-project");
    });
  });

  describe("iacm provider registry writes", () => {
    it("create posts type in path and returns { id } only", async () => {
      const created = { id: "1" };
      fetchSpy.mockResolvedValueOnce(mockFetchResponse(created, 201));

      const config = makeConfig({ HARNESS_TOOLSETS: "iacm" });
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      const result = await registry.dispatch(client, "iacm_provider", "create", {
        body: { type: "aws", description: "AWS provider" },
      });

      expect(fetchSpy).toHaveBeenCalledOnce();
      const [url, options] = fetchSpy.mock.calls[0]!;
      const urlStr = url instanceof URL ? url.toString() : String(url);
      expect(urlStr).toContain("/iacm/api/providers/aws");
      expect(urlStr).not.toContain("scope_org");
      expect(urlStr).not.toContain("scope_project");
      expect(urlStr).not.toContain("orgIdentifier");
      expect((options as RequestInit).method?.toUpperCase()).toBe("POST");
      expect(JSON.parse((options as RequestInit).body as string)).toEqual({
        description: "AWS provider",
      });
      expect(result).toEqual(created);
    });

    it("create/list/get ignore ambient org/project (account-only API)", async () => {
      fetchSpy
        .mockResolvedValueOnce(mockFetchResponse({ id: "1" }, 201))
        .mockResolvedValueOnce(mockFetchResponse([{ id: "1", type: "aws" }]))
        .mockResolvedValueOnce(mockFetchResponse({ id: "1", type: "aws" }));

      // makeConfig sets HARNESS_ORG/HARNESS_PROJECT — must not leak onto provider URLs.
      const config = makeConfig({ HARNESS_TOOLSETS: "iacm" });
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      await registry.dispatch(client, "iacm_provider", "create", {
        org_id: "default",
        project_id: "test-project",
        body: { type: "aws" },
      });
      await registry.dispatch(client, "iacm_provider", "list", {
        org_id: "default",
        project_id: "test-project",
      });
      await registry.dispatch(client, "iacm_provider", "get", {
        id: "1",
        org_id: "default",
        project_id: "test-project",
      });

      for (const call of fetchSpy.mock.calls) {
        const urlStr = call[0] instanceof URL ? call[0].toString() : String(call[0]);
        expect(urlStr).not.toContain("scope_org");
        expect(urlStr).not.toContain("scope_project");
        expect(urlStr).not.toContain("orgIdentifier");
        expect(urlStr).not.toContain("projectIdentifier");
      }
    });

    it("update posts a new version and accepts empty 201 bodies", async () => {
      fetchSpy.mockResolvedValueOnce(new Response("", { status: 201 }));

      const config = makeConfig({ HARNESS_TOOLSETS: "iacm" });
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      const result = await registry.dispatch(client, "iacm_provider", "update", {
        id: "1",
        body: { version: "1.0.0", protocol: ["5.0"], gpg_key_id: "key-1" },
      });

      const [url, options] = fetchSpy.mock.calls[0]!;
      const urlStr = url instanceof URL ? url.toString() : String(url);
      expect(urlStr).toContain("/iacm/api/providers/1/version");
      expect((options as RequestInit).method?.toUpperCase()).toBe("POST");
      expect(JSON.parse((options as RequestInit).body as string)).toEqual({
        version: "1.0.0",
        protocol: ["5.0"],
        gpg_key_id: "key-1",
      });
      expect(result).toEqual({ status: "SUCCESS", message: "No content" });
    });

    it("update puts an existing version by params.version", async () => {
      fetchSpy.mockResolvedValueOnce(new Response("", { status: 201 }));

      const config = makeConfig({ HARNESS_TOOLSETS: "iacm" });
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      const result = await registry.dispatch(client, "iacm_provider", "update", {
        id: "1",
        version: "1.0.0",
        body: { protocol: ["5.0"], gpg_key_id: "key-1" },
      });

      const [url, options] = fetchSpy.mock.calls[0]!;
      const urlStr = url instanceof URL ? url.toString() : String(url);
      expect(urlStr).toContain("/iacm/api/providers/1/version/1.0.0");
      expect((options as RequestInit).method?.toUpperCase()).toBe("PUT");
      expect(JSON.parse((options as RequestInit).body as string)).toEqual({
        protocol: ["5.0"],
        gpg_key_id: "key-1",
      });
      expect(result).toEqual({ status: "SUCCESS", message: "No content" });
    });
  });

  describe("fme_feature_flag_definition prerequisites wire", () => {
    it("native update sends a merge-patch PATCH with prerequisites forwarded byte-for-byte", async () => {
      fetchSpy.mockResolvedValueOnce(
        mockFetchResponse({ id: "d1", treatments: [{ name: "on" }], prerequisites: { featureFlags: [] } }),
      );

      const config = makeConfig();
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      await registry.dispatch(client, "fme_feature_flag_definition", "update", {
        org_id: "o1",
        project_id: "p1",
        feature_flag_name: "child",
        environment_id: "e1",
        body: { prerequisites: { featureFlags: [] } },
      });

      expect(fetchSpy).toHaveBeenCalledOnce();
      const [url, options] = fetchSpy.mock.calls[0]!;
      const urlStr = url instanceof URL ? url.toString() : String(url);
      const init = options as RequestInit;
      const headers = init.headers as Record<string, string>;

      expect(urlStr).toContain("/fme/api/v4/feature-flag-definitions/child");
      expect(urlStr).toContain("environment_id=e1");
      expect(init.method?.toUpperCase()).toBe("PATCH");
      expect(headers["Content-Type"]).toBe("application/merge-patch+json");
      expect(init.body).toBe(JSON.stringify({ prerequisites: { featureFlags: [] } }));
    });

    it.each([
      {
        detail: "One or more fields failed validation",
        errors: [{
          errorType: "requiredField",
          title: "Required field missing",
          detail: "Field 'flagName' is required",
          field: "flagName",
        }],
        flagName: "",
        expected: "One or more fields failed validation — Required field missing: Field 'flagName' is required",
      },
      {
        detail: "Prerequisite feature flag 'parent_a' does not exist in environment: production",
        errors: undefined,
        flagName: "parent_a",
        expected: "Prerequisite feature flag 'parent_a' does not exist in environment: production",
      },
    ])("preserves v4 validation detail for prerequisite '$flagName'", async ({ detail, errors, flagName, expected }) => {
      const problem = {
        type: "https://developer.harness.io/docs/api-reference/errors#validation-error",
        status: 400,
        title: "Validation Error",
        errorType: "validationError",
        detail,
        errors,
      };
      fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify(problem), {
        status: 400,
        headers: { "Content-Type": "application/problem+json" },
      }));

      const config = makeConfig();
      const registry = new Registry(config);
      await expect(registry.dispatch(new HarnessClient(config), "fme_feature_flag_definition", "update", {
        org_id: "o1",
        project_id: "p1",
        feature_flag_name: "child",
        environment_id: "production",
        body: { prerequisites: { featureFlags: [{ flagName, acceptedTreatments: ["on"] }] } },
      })).rejects.toMatchObject({ statusCode: 400, message: expected });
    });
  });
  describe("fme_attribute native v4 wire", () => {
    const scope = { org_id: "o1", project_id: "p1" };
    const attribute = {
      id: "plan_tier",
      trafficType: { id: "tt-1", name: "user" },
      displayName: "Plan tier",
      description: "",
      dataType: null,
      isSearchable: false,
      suggestedValues: ["free", "pro"],
      modifiedAt: "2026-12-01T10:15:30.000Z",
    };
    const governance = { status: "NONE", details: [] };

    function problem(status: number, errorType: string, title: string, detail: string, errors?: unknown[]): Response {
      return new Response(JSON.stringify({
        type: "https://developer.harness.io/docs/api-reference/errors",
        status,
        title,
        errorType,
        detail,
        ...(errors ? { errors } : {}),
      }), { status, headers: { "Content-Type": "application/problem+json" } });
    }

    function request(index = 0) {
      const [url, options] = fetchSpy.mock.calls[index]!;
      const init = options as RequestInit;
      return {
        url: new URL(url instanceof URL ? url.toString() : String(url)),
        init,
        headers: init.headers as Record<string, string>,
        body: typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : init.body,
      };
    }

    function expectNativeScope(index = 0) {
      const { url, headers, body } = request(index);
      expect(url.origin).toBe("https://app.harness.io");
      expect(url.searchParams.get("account_id")).toBe("testaccount");
      expect(url.searchParams.get("organization_identifier")).toBe("o1");
      expect(url.searchParams.get("project_identifier")).toBe("p1");
      for (const key of ["workspace_id", "orgIdentifier", "projectIdentifier"]) {
        expect(url.searchParams.has(key)).toBe(false);
        if (body && typeof body === "object") expect(body).not.toHaveProperty(key);
      }
      expect(Object.keys(headers).some((key) => key.toLowerCase() === "authorization")).toBe(false);
      expect(headers["x-api-key"] === makeConfig().HARNESS_API_KEY).toBe(true);
    }

    async function dispatch(operation: string, input: Record<string, unknown>, overrides: Partial<Config> = {}) {
      const config = makeConfig(overrides);
      return new Registry(config).dispatch(new HarnessClient(config), "fme_attribute", operation, { ...scope, ...input });
    }

    it("lists with FME scope, traffic_type, name prefix, offset, and limit, and extracts items and the exact total", async () => {
      fetchSpy.mockResolvedValueOnce(mockFetchResponse({ data: [attribute], limit: 1, offset: 2, totalCount: 7 }));

      const result = await dispatch("list", { traffic_type: "user", name: "plan", offset: 2, size: 1 });

      expect(fetchSpy).toHaveBeenCalledOnce();
      const { url, init } = request();
      expect(init.method).toBe("GET");
      expect(url.pathname).toBe("/fme/api/v4/attributes");
      expect(url.searchParams.get("traffic_type")).toBe("user");
      expect(url.searchParams.get("name")).toBe("plan");
      expect(url.searchParams.get("offset")).toBe("2");
      expect(url.searchParams.get("limit")).toBe("1");
      expect(init.body).toBeUndefined();
      expectNativeScope();
      expect(result).toEqual({ items: [attribute], total: 7 });
    });

    it("returns an empty page with the real total when offset is beyond the total", async () => {
      fetchSpy.mockResolvedValueOnce(mockFetchResponse({ data: [], limit: 100, offset: 500, totalCount: 3 }));

      const result = await dispatch("list", { traffic_type: "tt-1", offset: 500 });

      expect(request().url.searchParams.get("offset")).toBe("500");
      expect(result).toEqual({ items: [], total: 3 });
    });

    it("gets one attribute with an encoded path and traffic_type query and returns the bare attribute", async () => {
      fetchSpy.mockResolvedValueOnce(mockFetchResponse(attribute));

      const result = await dispatch("get", { attribute_id: "a/b?c", traffic_type: "user" });

      const { url, init } = request();
      expect(init.method).toBe("GET");
      expect(url.pathname).toBe("/fme/api/v4/attributes/a%2Fb%3Fc");
      expect(url.searchParams.get("traffic_type")).toBe("user");
      expectNativeScope();
      expect(result).toEqual(attribute);
    });

    it("creates with trafficType in the JSON body (not the query) and flattens the 201 entity", async () => {
      fetchSpy.mockResolvedValueOnce(mockFetchResponse({ entity: attribute, governance }, 201));

      const result = await dispatch("create", {
        body: {
          id: "plan_tier",
          trafficType: "user",
          displayName: "Plan tier",
          description: "",
          dataType: null,
          isSearchable: false,
          suggestedValues: ["free", "pro"],
          title: "t",
          comment: "c",
          workspace_id: "ws-should-drop",
        },
      });

      const { url, init, headers, body } = request();
      expect(init.method).toBe("POST");
      expect(url.pathname).toBe("/fme/api/v4/attributes");
      expect(url.searchParams.has("traffic_type")).toBe(false);
      expect(url.searchParams.has("trafficType")).toBe(false);
      expect(headers["Content-Type"]).toBe("application/json");
      expect(body).toEqual({
        id: "plan_tier",
        trafficType: "user",
        displayName: "Plan tier",
        description: "",
        dataType: null,
        isSearchable: false,
        suggestedValues: ["free", "pro"],
        title: "t",
        comment: "c",
      });
      expectNativeScope();
      expect(result).toEqual({ ...attribute, governance });
    });

    it("updates with a merge-patch body sent unchanged and flattens the entity", async () => {
      fetchSpy.mockResolvedValueOnce(mockFetchResponse({ entity: { ...attribute, displayName: "plan_tier" }, governance }));
      const patch = { displayName: null, isSearchable: false, suggestedValues: [], id: "renamed", foo: 1, title: "t" };

      const result = await dispatch("update", { attribute_id: "plan_tier", traffic_type: "tt-1", body: patch });

      const { url, init, headers } = request();
      expect(init.method).toBe("PATCH");
      expect(url.pathname).toBe("/fme/api/v4/attributes/plan_tier");
      expect(url.searchParams.get("traffic_type")).toBe("tt-1");
      expect(headers["Content-Type"]).toBe("application/merge-patch+json");
      expect(init.body).toBe(JSON.stringify(patch));
      expectNativeScope();
      expect(result).toEqual({ ...attribute, displayName: "plan_tier", governance });
    });

    it("deletes with optional params.body metadata and passes the governance response through", async () => {
      fetchSpy
        .mockResolvedValueOnce(mockFetchResponse({ governance }))
        .mockResolvedValueOnce(mockFetchResponse({ governance }));

      const withMetadata = await dispatch("delete", {
        attribute_id: "plan_tier",
        traffic_type: "user",
        body: { title: "cleanup", comment: "unused" },
      });
      await dispatch("delete", { attribute_id: "plan_tier", traffic_type: "user" });

      const first = request(0);
      expect(first.init.method).toBe("DELETE");
      expect(first.url.pathname).toBe("/fme/api/v4/attributes/plan_tier");
      expect(first.url.searchParams.get("traffic_type")).toBe("user");
      expect(first.headers["Content-Type"]).toBe("application/json");
      expect(first.body).toEqual({ title: "cleanup", comment: "unused" });
      expectNativeScope(0);
      expect(withMetadata).toEqual({ governance });

      const second = request(1);
      expect(second.init.body).toBeUndefined();
      expect(second.headers["Content-Type"]).toBeUndefined();
      expectNativeScope(1);
    });

    it("uses x-api-key and no Bearer even when a legacy FME key is configured", async () => {
      fetchSpy.mockResolvedValueOnce(mockFetchResponse(attribute));

      await dispatch("get", { attribute_id: "plan_tier", traffic_type: "user" }, { HARNESS_FME_API_KEY: "legacy-split-admin-key" });

      expectNativeScope();
    });

    it.each([
      { operation: "create", status: 500, input: { body: { id: "plan_tier", trafficType: "user" } } },
      { operation: "create", status: 503, input: { body: { id: "plan_tier", trafficType: "user" } } },
      { operation: "delete", status: 500, input: { attribute_id: "plan_tier", traffic_type: "user" } },
      { operation: "delete", status: 503, input: { attribute_id: "plan_tier", traffic_type: "user" } },
    ])("does not retry $operation on $status", async ({ operation, status, input }) => {
      fetchSpy.mockResolvedValue(mockFetchResponse({ message: "unavailable" }, status));

      await expect(dispatch(operation, input, { HARNESS_MAX_RETRIES: 2 })).rejects.toMatchObject({ statusCode: status });
      expect(fetchSpy).toHaveBeenCalledOnce();
    });

    it.each([
      {
        name: "validation 400",
        operation: "create",
        input: { body: { id: "1bad", trafficType: "user" } },
        response: () => problem(400, "validationError", "Validation Error", "One or more fields failed validation", [
          { errorType: "invalidFormat", title: "Invalid format", detail: "must match ^[A-Za-z][-_A-Za-z0-9]*$", field: "id" },
        ]),
        status: 400,
        message: "HTTP 400 validationError: One or more fields failed validation — id: Invalid format: must match ^[A-Za-z][-_A-Za-z0-9]*$",
      },
      {
        name: "collection 403",
        operation: "list",
        input: { traffic_type: "user" },
        response: () => problem(403, "forbidden", "Forbidden", "Missing VIEW permission on traffic type"),
        status: 403,
        message: "HTTP 403 forbidden: Missing VIEW permission on traffic type",
      },
      {
        name: "named no-VIEW 404",
        operation: "get",
        input: { attribute_id: "plan_tier", traffic_type: "user" },
        response: () => problem(404, "notFound", "Not Found", "Attribute not found"),
        status: 404,
        message: "HTTP 404 notFound: Attribute not found",
      },
      {
        name: "gate-off 404",
        operation: "list",
        input: { traffic_type: "user" },
        response: () => problem(404, "notFound", "Not Found", "Not Found"),
        status: 404,
        message: "HTTP 404 notFound: Not Found",
      },
      {
        name: "D0 402",
        operation: "update",
        input: { attribute_id: "plan_tier", traffic_type: "user", body: { description: "x" } },
        response: () => problem(402, "paymentRequired", "Payment Required", "Account is in read-only mode"),
        status: 402,
        message: "HTTP 402 paymentRequired: Account is in read-only mode",
      },
      {
        name: "wrong PATCH media type 415",
        operation: "update",
        input: { attribute_id: "plan_tier", traffic_type: "user", body: { description: "x" } },
        response: () => problem(415, "unsupportedMediaType", "Unsupported Media Type", "Content-Type 'application/json' is not supported"),
        status: 415,
        message: "HTTP 415 unsupportedMediaType: Content-Type 'application/json' is not supported",
      },
      {
        name: "duplicate 409",
        operation: "create",
        input: { body: { id: "plan_tier", trafficType: "user" } },
        response: () => problem(409, "resourceAlreadyExists", "Resource Already Exists", "Resource already exists"),
        status: 409,
        message: "HTTP 409 resourceAlreadyExists: Resource already exists",
        userFixable: true,
      },
      {
        name: "repeat-DELETE 404",
        operation: "delete",
        input: { attribute_id: "plan_tier", traffic_type: "user" },
        response: () => problem(404, "notFound", "Not Found", "Attribute 'plan_tier' not found"),
        status: 404,
        message: "HTTP 404 notFound: Attribute 'plan_tier' not found",
      },
    ])("surfaces the $name problem payload", async ({ operation, input, response, status, message, userFixable }) => {
      fetchSpy.mockResolvedValueOnce(response());

      const error = await dispatch(operation, input).then(() => expect.unreachable(), (err: unknown) => err as Error);
      // create declares userFixableStatuses [409]: the registry rethrows a plain Error wrapping the API error.
      expect(error instanceof HarnessApiError).toBe(!userFixable);
      const apiError = (userFixable ? error.cause : error) as HarnessApiError;
      expect(apiError).toBeInstanceOf(HarnessApiError);
      expect(apiError).toMatchObject({ statusCode: status, message });
      expect(error.message).toBe(message);
      expect(fetchSpy).toHaveBeenCalledOnce();
    });

    it("returns 404 on a repeated DELETE after a successful one", async () => {
      fetchSpy
        .mockResolvedValueOnce(mockFetchResponse({ governance }))
        .mockResolvedValueOnce(problem(404, "notFound", "Not Found", "Attribute 'plan_tier' not found"));
      const input = { attribute_id: "plan_tier", traffic_type: "user" };

      await expect(dispatch("delete", input)).resolves.toEqual({ governance });
      await expect(dispatch("delete", input)).rejects.toMatchObject({
        statusCode: 404,
        message: "HTTP 404 notFound: Attribute 'plan_tier' not found",
      });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
  });
});
