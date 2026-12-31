import { describe, expect, it, vi } from "vitest";
import type { Config } from "../../src/config.js";
import type { HarnessClient } from "../../src/client/harness-client.js";
import { Registry } from "../../src/registry/index.js";

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    HARNESS_API_KEY: "pat.test",
    HARNESS_ACCOUNT_ID: "test-account",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_ORG: "default",
    HARNESS_PROJECT: "test-project",
    HARNESS_API_TIMEOUT_MS: 30000,
    HARNESS_MAX_RETRIES: 3,
    HARNESS_MAX_BODY_SIZE_MB: 10,
    HARNESS_RATE_LIMIT_RPS: 10,
    HARNESS_READ_ONLY: false,
    HARNESS_SKIP_ELICITATION: false,
    HARNESS_ALLOW_HTTP: false,
    HARNESS_FME_BASE_URL: "https://api.split.io",
    LOG_LEVEL: "info",
    ...overrides,
  };
}

function makeClient(requestFn: (...args: unknown[]) => unknown): HarnessClient {
  return {
    request: requestFn,
    account: "test-account",
  } as unknown as HarnessClient;
}

describe("v0 template git query-param mapping", () => {
  // Regression: remote (git-backed) v0 template update previously dropped all git
  // query params, so the Harness API rejected the write with
  // "No branch provided for modifying the file." The update op must map the same
  // git params as pipelines.ts (branch/store_type/last_object_id/...).
  it("maps git params on update so branch reaches the API", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue({ data: { identifier: "tmpl" } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "template", "update", {
      template_id: "steptemplateremote",
      version_label: "steptemplate",
      org_id: "default",
      project_id: "revanthcstesting",
      store_type: "REMOTE",
      branch: "main",
      connector_ref: "gitconn",
      repo_name: "revanth-cr",
      file_path: ".harness/template.yaml",
      commit_msg: "update via mcp",
      last_object_id: "d88858596768b6c4717b067e885302ba50b99aa7",
      last_commit_id: "44de290e4b7c1990cb0f6f3f0e65551d3242cbe2",
      body: "template:\n  identifier: steptemplateremote\n  versionLabel: steptemplate\n",
    });

    expect(mockRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "PUT",
        path: "/template/api/templates/update/steptemplateremote/steptemplate",
        params: expect.objectContaining({
          storeType: "REMOTE",
          branch: "main",
          connectorRef: "gitconn",
          repoName: "revanth-cr",
          filePath: ".harness/template.yaml",
          commitMsg: "update via mcp",
          lastObjectId: "d88858596768b6c4717b067e885302ba50b99aa7",
          lastCommitId: "44de290e4b7c1990cb0f6f3f0e65551d3242cbe2",
        }),
      }),
    );
  });

  it("maps git read params on get so a specific branch can be fetched", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue({ data: { identifier: "tmpl" } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "template", "get", {
      template_id: "steptemplateremote",
      version_label: "steptemplate",
      org_id: "default",
      project_id: "revanthcstesting",
      branch: "feature/x",
      store_type: "REMOTE",
    });

    expect(mockRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GET",
        path: "/template/api/templates/steptemplateremote",
        params: expect.objectContaining({
          versionLabel: "steptemplate",
          branch: "feature/x",
          storeType: "REMOTE",
        }),
      }),
    );
  });

  it("maps git write params on create for remote templates", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue({ data: { identifier: "tmpl" } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "template", "create", {
      org_id: "default",
      project_id: "revanthcstesting",
      store_type: "REMOTE",
      branch: "main",
      connector_ref: "gitconn",
      repo_name: "revanth-cr",
      file_path: ".harness/template.yaml",
      is_new_branch: true,
      commit_msg: "create via mcp",
      body: "template:\n  identifier: newtmpl\n  versionLabel: v1\n",
    });

    expect(mockRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        path: "/template/api/templates",
        params: expect.objectContaining({
          storeType: "REMOTE",
          branch: "main",
          connectorRef: "gitconn",
          repoName: "revanth-cr",
          filePath: ".harness/template.yaml",
          isNewBranch: true,
          commitMsg: "create via mcp",
        }),
      }),
    );
  });
});

describe("remote template update hydration", () => {
  it("loads v0 git query params from the current template when the update sends only YAML", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn()
      .mockResolvedValueOnce({
        data: {
          identifier: "Yarn_Install_Build_Test_GitHub_Auth",
          storeType: "REMOTE",
          gitDetails: {
            branch: "main",
            repoName: "harness-ci-templates",
            filePath: ".harness/templates/Yarn_Install_Build_Test_GitHub_Auth/v1.yaml",
            connectorRef: "account.GitHub",
            objectId: "abc111",
            commitId: "def222",
          },
        },
      })
      .mockResolvedValueOnce({ data: { identifier: "Yarn_Install_Build_Test_GitHub_Auth" } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "template", "update", {
      template_id: "Yarn_Install_Build_Test_GitHub_Auth",
      version_label: "v1",
      resource_scope: "account",
      body: "template:\n  identifier: Yarn_Install_Build_Test_GitHub_Auth\n  versionLabel: v1\n",
    });

    expect(mockRequest.mock.calls[0]![0]).toEqual(expect.objectContaining({
      method: "GET",
      path: "/template/api/templates/Yarn_Install_Build_Test_GitHub_Auth",
    }));
    expect(mockRequest.mock.calls[1]![0]).toEqual(expect.objectContaining({
      method: "PUT",
      path: "/template/api/templates/update/Yarn_Install_Build_Test_GitHub_Auth/v1",
      params: expect.objectContaining({
        storeType: "REMOTE",
        branch: "main",
        repoName: "harness-ci-templates",
        filePath: ".harness/templates/Yarn_Install_Build_Test_GitHub_Auth/v1.yaml",
        connectorRef: "account.GitHub",
        lastObjectId: "abc111",
        lastCommitId: "def222",
      }),
    }));
  });

  it("loads v1 git_details from the current template when the update sends only YAML", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn()
      .mockResolvedValueOnce({
        template: {
          identifier: "template_c0c1",
          name: "template_c0c1",
          store_type: "REMOTE",
          connector_ref: "account.git_connector",
          git_details: {
            object_id: "2fcd2561f9d1e35df08a5f46d8bd7f54b4257b05",
            branch_name: "main",
            file_path: ".harness/orgs/test_org_madhav/projects/test_project_madhav/templates/template_c0c1/v1.yaml",
            repo_name: "test-repo",
            commit_id: "df4117c46bd5cf9c2742797c8c49d1764c03e035",
            is_harness_code_repo: null,
          },
        },
      })
      .mockResolvedValueOnce({ identifier: "template_c0c1" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "template_v1", "update", {
      template_id: "template_c0c1",
      version_label: "v1",
      org_id: "test_org_madhav",
      project_id: "test_project_madhav",
      body: {
        template_yaml: "version: 1\ntemplate:\n  identifier: template_c0c1\n  step:\n    run:\n      script: echo 1\n",
      },
    });

    expect(mockRequest.mock.calls[0]![0]).toEqual(expect.objectContaining({
      method: "GET",
      path: "/v1/orgs/test_org_madhav/projects/test_project_madhav/templates/template_c0c1/versions/v1",
      params: expect.objectContaining({
        include_yaml: true,
        parent_entity_account_id: "test-account",
        parent_entity_org_id: "test_org_madhav",
        parent_entity_project_id: "test_project_madhav",
      }),
    }));
    expect(mockRequest.mock.calls[1]![0]).toEqual(expect.objectContaining({
      method: "PUT",
      body: expect.objectContaining({
        name: "template_c0c1",
        git_details: {
          store_type: "REMOTE",
          branch_name: "main",
          repo_name: "test-repo",
          file_path: ".harness/orgs/test_org_madhav/projects/test_project_madhav/templates/template_c0c1/v1.yaml",
          connector_ref: "account.git_connector",
          last_object_id: "2fcd2561f9d1e35df08a5f46d8bd7f54b4257b05",
          last_commit_id: "df4117c46bd5cf9c2742797c8c49d1764c03e035",
        },
      }),
    }));
  });

  it("maps v1 Git read context to the template API parent-entity query names", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue({ template: { identifier: "template_c0c1" } });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "template_v1", "get", {
      template_id: "template_c0c1",
      version_label: "v1",
      org_id: "test_org_madhav",
      project_id: "test_project_madhav",
      repo_name: "test-repo",
      connector_ref: "account.git_connector",
    });

    expect(mockRequest).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      params: expect.objectContaining({
        parent_entity_org_id: "test_org_madhav",
        parent_entity_project_id: "test_project_madhav",
        parent_entity_repo_name: "test-repo",
        parent_entity_connector_ref: "account.git_connector",
      }),
    }));
  });
});

describe("template_v1 global template catalog", () => {
  it("list with global=true hits /v1/templates and passes global_template=true", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue([]);
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "template_v1", "list", {
      global: true,
    });

    expect(mockRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GET",
        path: "/v1/templates",
        params: expect.objectContaining({ global_template: true }),
      }),
    );
  });

  it("list with global=true and entity_type=Step passes entity_types filter", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue([]);
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "template_v1", "list", {
      global: true,
      entity_type: "Step",
    });

    expect(mockRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GET",
        path: "/v1/templates",
        params: expect.objectContaining({
          global_template: true,
          entity_types: "Step",
        }),
      }),
    );
  });

  it("list without global uses scoped path and does not pass global_template", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue([]);
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "template_v1", "list", {
      org_id: "default",
      project_id: "my-project",
    });

    expect(mockRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GET",
        path: "/v1/orgs/default/projects/my-project/templates",
      }),
    );
    const call = mockRequest.mock.calls[0][0] as { params?: Record<string, unknown> };
    expect(call.params?.global_template).toBeUndefined();
  });

  it("get with global=true routes to /v1/templates and passes global_template=true", async () => {
    const registry = new Registry(makeConfig({
      HARNESS_TOOLSETS: "templates",
      HARNESS_ORG: "default",
      HARNESS_PROJECT: "test-project",
    }));
    const mockRequest = vi.fn().mockResolvedValue({ identifier: "k8sRollingDeployStep" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "template_v1", "get", {
      template_id: "k8sRollingDeployStep",
      version_label: "1.0.7",
      global: true,
      org_id: "default",
      project_id: "my-project",
    });

    expect(mockRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GET",
        path: "/v1/templates/k8sRollingDeployStep/versions/1.0.7",
        params: expect.objectContaining({ global_template: true }),
      }),
    );
  });

  it("get with global=true and no version_label routes to stable global template path", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue({ identifier: "k8sRollingDeployStep" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "template_v1", "get", {
      template_id: "k8sRollingDeployStep",
      global: true,
    });

    expect(mockRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GET",
        path: "/v1/templates/k8sRollingDeployStep",
        params: expect.objectContaining({ global_template: true }),
      }),
    );
  });
});

describe("template_v1 list filter metadata", () => {
  it("exposes global and entity_type filters for built-in catalog discovery", () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const def = registry.getResource("template_v1");
    const names = def.listFilterFields!.map((f) => f.name);

    expect(names).toContain("global");
    expect(names).toContain("entity_type");

    const entityType = def.listFilterFields!.find((f) => f.name === "entity_type");
    expect(entityType?.enum).toEqual(expect.arrayContaining(["Step", "Stage", "Agent"]));
  });
});

describe("template paramsSchema for harness_describe", () => {
  const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));

  it("template_v1 get documents global and version_label via params", () => {
    const get = registry.getResource("template_v1").operations.get!;
    const names = get.paramsSchema!.fields.map((f) => f.name);
    expect(names).toEqual(expect.arrayContaining(["global", "version_label"]));
    expect(get.paramsSchema!.fields.find((f) => f.name === "version_label")?.required).toBe(false);
    expect(get.paramsSchema!.fields.find((f) => f.name === "global")?.required).toBe(false);
  });

  it("template_v1 update and delete require version_label via params", () => {
    const def = registry.getResource("template_v1");
    for (const op of ["update", "delete"] as const) {
      const field = def.operations[op]!.paramsSchema!.fields.find((f) => f.name === "version_label");
      expect(field?.required).toBe(true);
    }
  });

  it("template (v0) get documents global, version_label, and git fields via params", () => {
    const get = registry.getResource("template").operations.get!;
    const names = get.paramsSchema!.fields.map((f) => f.name);
    expect(names).toEqual(
      expect.arrayContaining(["global", "version_label", "branch", "store_type", "connector_ref", "repo_name"]),
    );
    expect(get.paramsSchema!.fields.find((f) => f.name === "global")?.required).toBe(false);
  });

  it("template (v0) update documents version_label and git-backed params", () => {
    const update = registry.getResource("template").operations.update!;
    const names = update.paramsSchema!.fields.map((f) => f.name);
    expect(update.paramsSchema!.fields.find((f) => f.name === "version_label")?.required).toBe(true);
    expect(names).toEqual(
      expect.arrayContaining([
        "version_label",
        "store_type",
        "branch",
        "connector_ref",
        "repo_name",
        "file_path",
        "is_harness_code_repo",
        "last_object_id",
        "last_commit_id",
        "is_new_branch",
        "base_branch",
        "comments",
      ]),
    );
  });

  it("template (v0) delete documents version_label, force_delete, and comments", () => {
    const del = registry.getResource("template").operations.delete!;
    const names = del.paramsSchema!.fields.map((f) => f.name);
    expect(names).toEqual(expect.arrayContaining(["version_label", "force_delete", "comments"]));
  });
});

describe("template paramsSchema dispatch validation", () => {
  const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
  const client = makeClient(vi.fn());

  it("rejects template_v1 update without version_label", async () => {
    await expect(
      registry.dispatch(client, "template_v1", "update", {
        template_id: "my_tpl",
        org_id: "default",
        project_id: "proj",
        body: {
          template_yaml:
            "version: 1\ntemplate:\n  identifier: my_tpl\n  name: My\n  step:\n    run:\n      script: echo hi\n",
        },
      }),
    ).rejects.toThrow(/Missing required param\(s\) for template_v1\.update: version_label/);
  });

  it("rejects template_v1 delete without version_label", async () => {
    await expect(
      registry.dispatch(client, "template_v1", "delete", {
        template_id: "my_tpl",
        org_id: "default",
        project_id: "proj",
      }),
    ).rejects.toThrow(/Missing required param\(s\) for template_v1\.delete: version_label/);
  });

  it("rejects template (v0) update without version_label", async () => {
    await expect(
      registry.dispatch(client, "template", "update", {
        template_id: "my_tpl",
        org_id: "default",
        project_id: "proj",
        body: {
          template_yaml:
            "template:\n  identifier: my_tpl\n  name: My\n  versionLabel: v2\n  type: Step\n  spec: {}\n",
        },
      }),
    ).rejects.toThrow(/Missing required param\(s\) for template\.update: version_label/);
  });
});

describe("template_v1 create body builder", () => {
  it("preserves is_stable=false instead of dropping it via truthiness", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue({ identifier: "draft_step" });
    const client = makeClient(mockRequest);

    await registry.dispatch(client, "template_v1", "create", {
      org_id: "default",
      project_id: "my-project",
      body: {
        template_yaml: "version: 1\ntemplate:\n  identifier: draft_step\n  name: Draft\n  step:\n    run:\n      script: echo hi\n",
        is_stable: false,
      },
    });

    const call = mockRequest.mock.calls[0][0] as { body: Record<string, unknown> };
    expect(call.body.is_stable).toBe(false);
  });

  it("throws when identifier cannot be resolved from body or template_id", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const client = makeClient(vi.fn());

    await expect(
      registry.dispatch(client, "template_v1", "create", {
        org_id: "default",
        project_id: "my-project",
        body: {
          template_yaml: "version: 1\ntemplate:\n  name: Missing Id\n  step:\n    run:\n      script: echo hi\n",
        },
      }),
    ).rejects.toThrow(/identifier is required/i);
  });
});

describe("template openInHarness deep links", () => {
  it("get builds the Template Studio link from the response entity type", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue({
      data: { identifier: "Setup_Uv", name: "Setup Uv", templateEntityType: "Step", storeType: "INLINE" },
    });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "template", "get", {
      org_id: "PROD",
      project_id: "Traceable",
      template_id: "Setup_Uv",
    })) as Record<string, unknown>;

    expect(result.openInHarness).toBe(
      "https://app.harness.io/ng/account/test-account/all/orgs/PROD/projects/Traceable/settings/templates/Setup_Uv/template-studio/Step/?storeType=INLINE",
    );
    expect(String(result.openInHarness)).not.toContain("setup/resources");
  });

  it("template (v0) create resolves the entity type from templateResponseDTO", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue({
      data: { templateResponseDTO: { identifier: "New_Step", templateEntityType: "Step" } },
    });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "template", "create", {
      org_id: "PROD",
      project_id: "Traceable",
      store_type: "INLINE",
      body: "template:\n  identifier: New_Step\n  versionLabel: v1\n  type: Step\n",
    })) as Record<string, unknown>;

    expect(result.openInHarness).toBe(
      "https://app.harness.io/ng/account/test-account/all/orgs/PROD/projects/Traceable/settings/templates/New_Step/template-studio/Step/?storeType=INLINE",
    );
  });

  it("template (v0) create omits the link when the response has no identifier", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue({
      data: { templateResponseDTO: { templateEntityType: "Step" } },
    });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "template", "create", {
      org_id: "PROD",
      project_id: "Traceable",
      store_type: "INLINE",
      body: "template:\n  identifier: New_Step\n  versionLabel: v1\n  type: Step\n",
    })) as Record<string, unknown>;

    expect(result.openInHarness).toBeUndefined();
  });

  it("template (v0) update resolves the entity type from templateResponseDTO", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue({
      data: { templateResponseDTO: { identifier: "Setup_Uv", templateEntityType: "Step" } },
    });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "template", "update", {
      org_id: "PROD",
      project_id: "Traceable",
      template_id: "Setup_Uv",
      version_label: "v1",
      store_type: "INLINE",
      body: "template:\n  identifier: Setup_Uv\n  versionLabel: v1\n  type: Step\n",
    })) as Record<string, unknown>;

    expect(result.openInHarness).toBe(
      "https://app.harness.io/ng/account/test-account/all/orgs/PROD/projects/Traceable/settings/templates/Setup_Uv/template-studio/Step/?storeType=INLINE",
    );
  });

  // template_v1 builds every path with pathBuilder, so a deep link template
  // keyed on the v0 {templateIdentifier} path param was emitted verbatim.
  it("template_v1 get resolves the identifier instead of emitting a placeholder", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue({ identifier: "Setup_Uv", name: "Setup Uv" });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "template_v1", "get", {
      org_id: "PROD",
      project_id: "Traceable",
      template_id: "Setup_Uv",
    })) as Record<string, unknown>;

    expect(result.openInHarness).toBe(
      "https://app.harness.io/ng/account/test-account/all/orgs/PROD/projects/Traceable/settings/templates/Setup_Uv",
    );
    expect(String(result.openInHarness)).not.toContain("{templateIdentifier}");
    expect(String(result.openInHarness)).not.toContain("{template_id}");
  });

  it("template_v1 update resolves the identifier from the input (pathBuilder ops)", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue({ identifier: "Setup_Uv" });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "template_v1", "update", {
      org_id: "PROD",
      project_id: "Traceable",
      template_id: "Setup_Uv",
      version_label: "v1",
      body: {
        template_yaml: "version: 1\ntemplate:\n  step: {}\n",
      },
    })) as Record<string, unknown>;

    expect(result.openInHarness).toBe(
      "https://app.harness.io/ng/account/test-account/all/orgs/PROD/projects/Traceable/settings/templates/Setup_Uv",
    );
    expect(String(result.openInHarness)).not.toContain("{templateIdentifier}");
  });

  it("template_v1 list builds a per-item link from each item identifier", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue([{ identifier: "A" }, { identifier: "B" }]);
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "template_v1", "list", {
      org_id: "PROD",
      project_id: "Traceable",
    })) as { items: Array<Record<string, unknown>> };

    expect(result.items.map((item) => item.openInHarness)).toEqual([
      "https://app.harness.io/ng/account/test-account/all/orgs/PROD/projects/Traceable/settings/templates/A",
      "https://app.harness.io/ng/account/test-account/all/orgs/PROD/projects/Traceable/settings/templates/B",
    ]);
    for (const item of result.items) {
      expect(String(item.openInHarness)).not.toContain("{templateIdentifier}");
    }
  });

  it("template_v1 create resolves the identifier from the response body", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue({ template: { identifier: "New_T" } });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "template_v1", "create", {
      org_id: "PROD",
      project_id: "Traceable",
      body: {
        identifier: "New_T",
        name: "New T",
        template_yaml: "version: 1\ntemplate:\n  step: {}\n",
      },
    })) as Record<string, unknown>;

    expect(result.openInHarness).toBe(
      "https://app.harness.io/ng/account/test-account/all/orgs/PROD/projects/Traceable/settings/templates/New_T",
    );
  });

  it("template_v1 delete resolves the identifier from the input (pathBuilder op)", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "template_v1", "delete", {
      org_id: "PROD",
      project_id: "Traceable",
      template_id: "Setup_Uv",
      version_label: "v1",
    })) as Record<string, unknown>;

    expect(result.openInHarness).toBe(
      "https://app.harness.io/ng/account/test-account/all/orgs/PROD/projects/Traceable/settings/templates/Setup_Uv",
    );
    expect(String(result.openInHarness)).not.toContain("{template_id}");
  });

  it("template (v0) list builds per-item Template Studio links from identifier and entity type", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue({
      data: {
        content: [
          { identifier: "Step_A", templateEntityType: "Step" },
          { identifier: "Step_B", templateEntityType: "Step" },
        ],
        totalElements: 2,
      },
    });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "template", "list", {
      org_id: "PROD",
      project_id: "Traceable",
    })) as { items: Array<Record<string, unknown>> };

    expect(result.items.map((item) => item.openInHarness)).toEqual([
      "https://app.harness.io/ng/account/test-account/all/orgs/PROD/projects/Traceable/settings/templates/Step_A/template-studio/Step/",
      "https://app.harness.io/ng/account/test-account/all/orgs/PROD/projects/Traceable/settings/templates/Step_B/template-studio/Step/",
    ]);
    for (const item of result.items) {
      expect(String(item.openInHarness)).not.toContain("setup/resources");
    }
  });

  it("template (v0) delete omits the link when the response has no entity type", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue({});
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "template", "delete", {
      org_id: "PROD",
      project_id: "Traceable",
      template_id: "Setup_Uv",
      version_label: "v1",
    })) as Record<string, unknown>;

    expect(result.openInHarness).toBeUndefined();
  });

  it("template (v0) list omits links when any item has no entity type", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue({
      data: {
        content: [{ identifier: "Step_A", templateEntityType: "Step" }, { identifier: "Step_B" }],
        totalElements: 2,
      },
    });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "template", "list", {
      org_id: "PROD",
      project_id: "Traceable",
    })) as { items: Array<Record<string, unknown>> };

    expect(result.items.map((item) => item.openInHarness)).toEqual([undefined, undefined]);
  });

  it("template (v0) list omits links when any item has no identifier", async () => {
    const registry = new Registry(makeConfig({ HARNESS_TOOLSETS: "templates" }));
    const mockRequest = vi.fn().mockResolvedValue({
      data: {
        content: [{ identifier: "Step_A", templateEntityType: "Step" }, { templateEntityType: "Step" }],
        totalElements: 2,
      },
    });
    const client = makeClient(mockRequest);

    const result = (await registry.dispatch(client, "template", "list", {
      org_id: "PROD",
      project_id: "Traceable",
    })) as { items: Array<Record<string, unknown>> };

    expect(result.items.map((item) => item.openInHarness)).toEqual([undefined, undefined]);
  });
});
