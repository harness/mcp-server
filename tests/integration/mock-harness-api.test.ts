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

    it("a 400 problem+json error surfaces the full detail and errors[] line, not a truncated raw body", async () => {
      const problem = {
        type: "https://developer.harness.io/docs/api-reference/errors#validation-error",
        status: 400,
        title: "Bad Request",
        errorType: "validationError",
        detail: "Prerequisite validation failed: parent flag 'parent_a' does not exist in this project — this message is intentionally longer than sixty characters to prove it is not truncated",
        errors: [
          {
            errorType: "FIELD",
            title: "prerequisites.featureFlags[0].flagName",
            detail: "Unknown feature flag 'parent_a'",
            field: "prerequisites.featureFlags[0].flagName",
          },
        ],
      };
      expect(problem.detail.length).toBeGreaterThan(60);

      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify(problem), {
          status: 400,
          headers: { "Content-Type": "application/problem+json" },
        }),
      );

      const config = makeConfig();
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      try {
        await registry.dispatch(client, "fme_feature_flag_definition", "create", {
          org_id: "o1",
          project_id: "p1",
          feature_flag_name: "child",
          environment_id: "e1",
          body: {
            treatments: [{ name: "on" }, { name: "off" }],
            defaultTreatment: "off",
            defaultRule: [{ treatment: "off", size: 100 }],
            prerequisites: { featureFlags: [{ flagName: "parent_a", acceptedTreatments: ["on"] }] },
          },
        });
        expect.unreachable();
      } catch (err) {
        expect(err).toBeInstanceOf(HarnessApiError);
        const apiErr = err as HarnessApiError;
        expect(apiErr.statusCode).toBe(400);
        expect(apiErr.message).toContain(problem.detail);
        expect(apiErr.message).toContain("prerequisites.featureFlags[0].flagName: Unknown feature flag 'parent_a'");
      }
    });

    it("a 400 without errors[] also surfaces its full detail", async () => {
      const problem = {
        type: "https://developer.harness.io/docs/api-reference/errors#validation-error",
        status: 400,
        title: "Bad Request",
        errorType: "validationError",
        detail: "Prerequisites are not enabled for this account; contact support to enable them before sending prerequisites",
      };
      expect(problem.detail.length).toBeGreaterThan(60);

      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify(problem), {
          status: 400,
          headers: { "Content-Type": "application/problem+json" },
        }),
      );

      const config = makeConfig();
      const client = new HarnessClient(config);
      const registry = new Registry(config);

      try {
        await registry.dispatch(client, "fme_feature_flag_definition", "update", {
          org_id: "o1",
          project_id: "p1",
          feature_flag_name: "child",
          environment_id: "e1",
          body: { prerequisites: { featureFlags: [] } },
        });
        expect.unreachable();
      } catch (err) {
        expect(err).toBeInstanceOf(HarnessApiError);
        const apiErr = err as HarnessApiError;
        expect(apiErr.statusCode).toBe(400);
        expect(apiErr.message).toContain(problem.detail);
      }
    });
  });
});
