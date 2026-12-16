import { describe, expect, it, vi } from "vitest";
import type { Config } from "../../src/config.js";
import type { HarnessClient } from "../../src/client/harness-client.js";
import type { ToolResult } from "../../src/utils/response-formatter.js";
import { Registry } from "../../src/registry/index.js";
import { assertPipelineDialectMatch } from "../../src/utils/pipeline-dialect-guard.js";
import { registerCreateTool } from "../../src/tools/harness-create.js";
import { registerUpdateTool } from "../../src/tools/harness-update.js";
import { ACCEPTED_CONFIRMATION, toolHandlerContext } from "../helpers/request-context.js";

function makeMcpServer() {
  const tools = new Map<string, { handler: (...args: unknown[]) => Promise<ToolResult> }>();
  const elicitInput = vi.fn().mockResolvedValue({ action: "accept", content: { confirm: true } });
  return {
    elicitInput,
    server: {
      getClientCapabilities: () => ({ elicitation: { form: {} } }),
      elicitInput,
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

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    HARNESS_API_KEY: "pat.test",
    HARNESS_ACCOUNT_ID: "test-account",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_ORG: "default",
    HARNESS_PROJECT: "test-project",
    HARNESS_API_TIMEOUT_MS: 30_000,
    HARNESS_MAX_RETRIES: 3,
    HARNESS_MAX_BODY_SIZE_MB: 10,
    HARNESS_RATE_LIMIT_RPS: 10,
    HARNESS_READ_ONLY: false,
    HARNESS_AUTO_APPROVE_RISK: "none",
    HARNESS_SKIP_ELICITATION: false,
    HARNESS_ALLOW_HTTP: false,
    HARNESS_FME_BASE_URL: "https://api.split.io",
    LOG_LEVEL: "error",
    ...overrides,
  };
}

function makeClient(requestFn: (...args: unknown[]) => unknown): HarnessClient {
  return {
    request: requestFn,
    account: "test-account",
  } as unknown as HarnessClient;
}

const VALID_V0_YAML = [
  "pipeline:",
  "  name: Build and Deploy",
  "  identifier: build_and_deploy",
  "  orgIdentifier: default",
  "  projectIdentifier: test_project",
  "  properties:",
  "    ci:",
  "      codebase:",
  "        connectorRef: account.gh",
  "        repoName: demo",
  "        build: <+input>",
  "  stages:",
  "    - stage:",
  "        name: Build",
  "        identifier: build",
  "        type: CI",
  "        spec:",
  "          cloneCodebase: true",
  "          platform:",
  "            os: Linux",
  "            arch: Amd64",
  "          runtime:",
  "            type: Cloud",
  "            spec: {}",
  "          execution:",
  "            steps:",
  "              - step:",
  "                  type: Run",
  "                  name: Test",
  "                  identifier: test",
  "                  spec:",
  "                    shell: Sh",
  "                    command: npm test",
].join("\n");

const VALID_V1_YAML = [
  "version: 1",
  "pipeline:",
  "  id: build_and_deploy",
  "  name: Build and Deploy",
  "  clone:",
  "    connector: account.gh",
  "    repo: demo",
  "  inputs:",
  "    env:",
  "      type: string",
  "      default: dev",
  "  stages:",
  "    - id: build",
  "      name: Build",
  "      runtime: cloud",
  "      steps:",
  "        - id: test",
  "          name: Test",
  "          run:",
  "            script: echo ${{ inputs.env }}",
].join("\n");

describe("assertPipelineDialectMatch — v0 vs v1 pipeline dialect guard", () => {
  it("accepts valid v0 YAML, parallel stages, stepGroup, and insert nodes on pipeline", () => {
    expect(() => assertPipelineDialectMatch("pipeline", VALID_V0_YAML)).not.toThrow();
    expect(() =>
      assertPipelineDialectMatch("pipeline", {
        yamlPipeline: [
          "pipeline:",
          "  name: Template Insert",
          "  identifier: tmpl_insert",
          "  stages:",
          "    - insert:",
          "        id: ins_stage",
          "    - parallel:",
          "        - stage:",
          "            name: S1",
          "            identifier: s1",
          "            type: Custom",
          "            spec:",
          "              execution:",
          "                steps:",
          "                  - stepGroup:",
          "                      name: G1",
          "                      identifier: g1",
          "                      steps: []",
        ].join("\n"),
      }),
    ).not.toThrow();
  });

  it("accepts valid v1 YAML and JSON envelopes on pipeline_v1", () => {
    expect(() => assertPipelineDialectMatch("pipeline_v1", VALID_V1_YAML)).not.toThrow();
    expect(() =>
      assertPipelineDialectMatch("pipeline_v1", {
        pipeline_yaml: VALID_V1_YAML,
        identifier: "build_and_deploy",
        name: "Build and Deploy",
      }),
    ).not.toThrow();
  });

  it("rejects v1 YAML and v1 pipeline_yaml envelopes sent to v0 pipeline", () => {
    expect(() => assertPipelineDialectMatch("pipeline", VALID_V1_YAML)).toThrow(
      /Pipeline dialect mismatch: resource_type="pipeline" expects Harness v0 YAML.*pipeline_v1/,
    );
    expect(() =>
      assertPipelineDialectMatch("pipeline", {
        pipeline_yaml: "pipeline:\n  id: my_v1\n  name: My V1\n  stages: []\n",
      }),
    ).toThrow(/body\.pipeline_yaml is a pipeline_v1 envelope field.*pipeline\.id/);
  });

  it("rejects hallucinated hybrid v1-in-v0 YAML (lowercase stage.type, spec.steps without execution, bare steps)", () => {
    const hybrid = [
      "pipeline:",
      "  name: Bad Migration",
      "  identifier: bad_migration",
      "  stages:",
      "    - stage:",
      "        name: Build",
      "        identifier: build",
      "        type: ci",
      "        spec:",
      "          steps:",
      "            - run: npm test",
    ].join("\n");

    expect(() => assertPipelineDialectMatch("pipeline", hybrid)).toThrow(
      /stage\.type="ci".*stage\.spec\.steps/,
    );

    const bareStepInExecution = [
      "pipeline:",
      "  name: Bare Step",
      "  identifier: bare_step",
      "  stages:",
      "    - stage:",
      "        name: Build",
      "        identifier: build",
      "        type: CI",
      "        spec:",
      "          execution:",
      "            steps:",
      "              - id: test",
      "                run:",
      "                  script: npm test",
    ].join("\n");

    expect(() => assertPipelineDialectMatch("pipeline", bareStepInExecution)).toThrow(
      /missing v0 "step:" wrapper/,
    );
  });

  it("rejects v0 YAML and JSON objects sent to pipeline_v1", () => {
    expect(() => assertPipelineDialectMatch("pipeline_v1", VALID_V0_YAML)).toThrow(
      /Pipeline dialect mismatch: resource_type="pipeline_v1" expects Harness v1 YAML.*pipeline\.identifier.*pipeline\.orgIdentifier/,
    );
    expect(() =>
      assertPipelineDialectMatch("pipeline_v1", {
        pipeline: {
          identifier: "v0_obj",
          name: "V0 Obj",
          stages: [{ stage: { identifier: "s1", name: "S1", type: "Custom" } }],
        },
      }),
    ).toThrow(/pipeline\.identifier.*pipeline\.stages\[0\]\.stage wrapper/);
    expect(() =>
      assertPipelineDialectMatch("pipeline_v1", {
        identifier: "unrooted_v0",
        name: "Unrooted",
        stages: [],
      }),
    ).toThrow(/pipeline\.identifier/);
    // pipeline_yaml takes precedence over legacy yamlPipeline on pipeline_v1
    expect(() =>
      assertPipelineDialectMatch("pipeline_v1", {
        pipeline_yaml: VALID_V1_YAML,
        yamlPipeline: VALID_V0_YAML,
      }),
    ).not.toThrow();
    expect(() =>
      assertPipelineDialectMatch("pipeline_v1", {
        pipeline_yaml: VALID_V0_YAML,
        yamlPipeline: VALID_V1_YAML,
      }),
    ).toThrow(/pipeline\.identifier/);
  });

  it("blocks remote update preflight GET and tool-handler elicitation when dialect mismatches", async () => {
    const config = makeConfig({ HARNESS_TOOLSETS: "pipelines" });
    const registry = new Registry(config);
    const mockRequest = vi.fn();
    const client = makeClient(mockRequest);

    await expect(registry.dispatch(client, "pipeline", "create", { body: VALID_V1_YAML })).rejects.toThrow(/Pipeline dialect mismatch/);
    await expect(registry.dispatch(client, "pipeline_v1", "create", { body: VALID_V0_YAML })).rejects.toThrow(/Pipeline dialect mismatch/);
    // Direct Registry dispatch on update must fail BEFORE remoteGitUpdatePreflight issues GET
    await expect(
      registry.dispatch(client, "pipeline", "update", {
        pipeline_id: "existing_v0",
        body: VALID_V1_YAML,
      }),
    ).rejects.toThrow(/Pipeline dialect mismatch/);
    expect(mockRequest).not.toHaveBeenCalled();

    await expect(
      registry.dispatch(client, "pipeline_v1", "update", {
        pipeline_id: "existing_v1",
        body: VALID_V0_YAML,
      }),
    ).rejects.toThrow(/Pipeline dialect mismatch/);
    expect(mockRequest).not.toHaveBeenCalled();

    // Attach confirmNote spies to prove tool handlers reject BEFORE elicitation preparation
    const createNoteSpy = vi.fn(() => "note");
    const updateNoteSpy = vi.fn(() => "note");
    registry.getResource("pipeline").operations.create!.confirmNote = createNoteSpy;
    registry.getResource("pipeline_v1").operations.update!.confirmNote = updateNoteSpy;

    // Tool-handler entry path returns actionable errorResult with zero elicitation or network calls
    const mcpServer = makeMcpServer();
    registerCreateTool(mcpServer, registry, client, config);
    registerUpdateTool(mcpServer, registry, client, config);

    const createRes = await mcpServer.call("harness_create", {
      resource_type: "pipeline",
      body: VALID_V0_YAML,
      params: { body: VALID_V1_YAML },
    });
    expect(createRes.isError).toBe(true);
    expect((JSON.parse(createRes.content[0]!.text) as { error: string }).error).toContain(
      'Use resource_type="pipeline_v1"',
    );

    const updateRes = await mcpServer.call("harness_update", {
      resource_type: "pipeline_v1",
      resource_id: "existing_v1",
      body: VALID_V0_YAML,
    });
    expect(updateRes.isError).toBe(true);
    expect((JSON.parse(updateRes.content[0]!.text) as { error: string }).error).toContain(
      'Use resource_type="pipeline"',
    );
    expect(createNoteSpy).not.toHaveBeenCalled();
    expect(updateNoteSpy).not.toHaveBeenCalled();
    expect(mcpServer.elicitInput).not.toHaveBeenCalled();
    expect(mockRequest).not.toHaveBeenCalled();
  });
});
