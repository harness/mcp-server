import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../../src/config.js";
import { registerPipelineYamlResource } from "../../src/resources/pipeline-yaml.js";

type ResourceListResult = {
  resources: Array<{
    uri: string;
    name: string;
  }>;
};

type FakeResourceTemplateInstance = {
  uriTemplate: string;
  list: () => Promise<ResourceListResult>;
};

type ResourceReadResult = {
  contents: Array<{
    uri: string;
    mimeType: string;
    text: string;
  }>;
};

const resourceTemplates = vi.hoisted((): FakeResourceTemplateInstance[] => []);

vi.mock("@modelcontextprotocol/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@modelcontextprotocol/server")>();

  class FakeResourceTemplate {
    uriTemplate: string;
    list: () => Promise<ResourceListResult>;

    constructor(uriTemplate: string, options: { list: () => Promise<ResourceListResult> }) {
      this.uriTemplate = uriTemplate;
      this.list = options.list;
      resourceTemplates.push(this);
    }
  }

  return {
    ...actual,
    ResourceTemplate: FakeResourceTemplate,
  };
});

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    HARNESS_API_KEY: "pat.account.token.secret",
    HARNESS_ACCOUNT_ID: "account",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_ORG: "default",
    HARNESS_PROJECT: "project",
    HARNESS_API_TIMEOUT_MS: 30000,
    HARNESS_MAX_RETRIES: 3,
    LOG_LEVEL: "info",
    HARNESS_TOOLSETS: undefined,
    HARNESS_MAX_BODY_SIZE_MB: 10,
    HARNESS_RATE_LIMIT_RPS: 10,
    HARNESS_READ_ONLY: false,
    HARNESS_SKIP_ELICITATION: false,
    HARNESS_AUTO_APPROVE_RISK: "none",
    HARNESS_ALLOW_HTTP: false,
    HARNESS_MCP_ALLOWED_HOSTS: undefined,
    HARNESS_FME_BASE_URL: "https://api.split.io",
    HARNESS_LOG_UNSAFE_BODIES: false,
    HARNESS_AUDIT_FILE: undefined,
    HARNESS_AUDIT_WEBHOOK_URL: undefined,
    HARNESS_AUDIT_WEBHOOK_TOKEN: undefined,
    HARNESS_AUDIT_WEBHOOK_BATCH_SIZE: 10,
    HARNESS_AUDIT_WEBHOOK_FLUSH_MS: 5000,
    ...overrides,
  };
}

function setupResource(configOverrides: Partial<Config> = {}) {
  const server = {
    registerResource: vi.fn(),
  };
  const registry = {
    getResource: vi.fn(() => ({ scope: "project", scopeOptional: false })),
    dispatch: vi.fn(),
  };
  const client = {};

  registerPipelineYamlResource(
    server as never,
    registry as never,
    client as never,
    makeConfig(configOverrides),
  );

  const template = resourceTemplates.at(-2);
  const v1Template = resourceTemplates.at(-1);
  if (!template || !v1Template) {
    throw new Error("Expected v0 and v1 pipeline YAML resource templates to be registered");
  }

  const readHandler = server.registerResource.mock.calls[0][3] as (uri: URL) => Promise<ResourceReadResult>;
  const v1ReadHandler = server.registerResource.mock.calls[1][3] as (uri: URL) => Promise<ResourceReadResult>;

  return { client, registry, server, template, v1Template, readHandler, v1ReadHandler };
}

describe("pipeline-yaml resource", () => {
  beforeEach(() => {
    resourceTemplates.length = 0;
    vi.clearAllMocks();
  });

  it("registers explicit v0 and v1 resource templates", () => {
    const { server, template, v1Template } = setupResource();

    expect(server.registerResource.mock.calls.map((call) => call[0])).toEqual([
      "pipeline-yaml",
      "pipeline-v1-yaml",
    ]);
    expect(template.uriTemplate).toBe("pipeline:///{pipelineId}");
    expect(v1Template.uriTemplate).toBe("pipeline-v1:///{pipelineId}");
  });

  it("skips project-scoped discovery when default project is missing", async () => {
    const { registry, template } = setupResource({ HARNESS_PROJECT: undefined });

    const result = await template.list();

    expect(result).toEqual({ resources: [] });
    expect(registry.getResource).toHaveBeenCalledWith("pipeline");
    expect(registry.dispatch).not.toHaveBeenCalled();
  });

  it("skips project-scoped discovery when default org is empty", async () => {
    const { registry, template } = setupResource({ HARNESS_ORG: "   " });

    const result = await template.list();

    expect(result).toEqual({ resources: [] });
    expect(registry.getResource).toHaveBeenCalledWith("pipeline");
    expect(registry.dispatch).not.toHaveBeenCalled();
  });

  it("skips discovery when the pipeline toolset is disabled", async () => {
    const { registry, template } = setupResource();
    registry.getResource.mockImplementation(() => {
      throw new Error("Unknown resource_type: pipeline");
    });

    const result = await template.list();

    expect(result).toEqual({ resources: [] });
    expect(registry.dispatch).not.toHaveBeenCalled();
  });

  it("returns unavailable content when direct reads target a disabled pipeline toolset", async () => {
    const { registry, readHandler } = setupResource();
    registry.getResource.mockImplementation(() => {
      throw new Error("Unknown resource_type: pipeline");
    });
    registry.dispatch.mockImplementation(() => {
      throw new Error("Unknown resource_type: pipeline");
    });

    const result = await readHandler(new URL("pipeline:///pipeline_one"));

    expect(result.contents[0]).toMatchObject({
      uri: "pipeline:///pipeline_one",
      mimeType: "application/x-yaml",
    });
    expect(result.contents[0].text).toContain("resource unavailable");
    expect(registry.dispatch).not.toHaveBeenCalled();
  });

  it("lists pipeline resources when org and project defaults are available", async () => {
    const { client, registry, template } = setupResource({
      HARNESS_ORG: "org",
      HARNESS_PROJECT: "project",
    });
    registry.dispatch.mockResolvedValue({
      items: [
        { identifier: "pipeline_one", name: "Pipeline One" },
        { identifier: "pipeline_two" },
        { name: "Missing Identifier" },
      ],
    });

    const result = await template.list();

    expect(registry.dispatch).toHaveBeenCalledWith(
      client,
      "pipeline",
      "list",
      {
        org_id: "org",
        project_id: "project",
        size: 20,
        page: 0,
      },
      { tool: "pipeline_yaml_resource" },
    );
    expect(result).toEqual({
      resources: [
        { uri: "pipeline:///pipeline_one", name: "Pipeline One" },
        { uri: "pipeline:///pipeline_two", name: "pipeline_two" },
      ],
    });
  });

  it("proceeds with discovery when resource is scopeOptional despite missing project", async () => {
    const { registry, template } = setupResource({ HARNESS_PROJECT: undefined });
    registry.getResource.mockReturnValue({ scope: "project", scopeOptional: true });
    registry.dispatch.mockResolvedValue({ items: [] });

    const result = await template.list();

    expect(result).toEqual({ resources: [] });
    expect(registry.dispatch).toHaveBeenCalled();
  });

  it("lists v1 pipelines through the explicit v1 resource", async () => {
    const { registry, v1Template } = setupResource();
    registry.dispatch.mockResolvedValue({ items: [{ id: "v1-pipe", name: "V1 Pipe" }] });

    const result = await v1Template.list();

    expect(registry.getResource).toHaveBeenCalledWith("pipeline_v1");
    expect(registry.dispatch).toHaveBeenCalledWith(
      expect.anything(),
      "pipeline_v1",
      "list",
      expect.objectContaining({ size: 20, page: 0 }),
      { tool: "pipeline_yaml_resource" },
    );
    expect(result.resources).toEqual([{ uri: "pipeline-v1:///v1-pipe", name: "V1 Pipe" }]);
  });

  it("reads pipeline_yaml from the explicit v1 resource", async () => {
    const { client, registry, v1ReadHandler } = setupResource();
    const yaml = "pipeline:\n  id: v1-pipe\n  name: V1 Pipe\n  stages: []\n";
    registry.dispatch.mockResolvedValue({ pipeline_yaml: yaml });

    const result = await v1ReadHandler(new URL("pipeline-v1:///org/project/v1-pipe"));

    expect(registry.dispatch).toHaveBeenCalledWith(
      client,
      "pipeline_v1",
      "get",
      { pipeline_id: "v1-pipe", org_id: "org", project_id: "project" },
      { tool: "pipeline_yaml_resource" },
    );
    expect(result.contents[0]).toMatchObject({
      uri: "pipeline-v1:///org/project/v1-pipe",
      mimeType: "application/x-yaml",
      text: yaml,
    });
  });
});
