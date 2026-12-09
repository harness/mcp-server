import { describe, expect, it, vi } from "vitest";
import { pipelineGetExtract } from "../../src/registry/extractors.js";
import { detectPipelineYamlDialect } from "../../src/utils/pipeline-dialect.js";
import { Registry } from "../../src/registry/index.js";
import type { Config } from "../../src/config.js";
import type { HarnessClient } from "../../src/client/harness-client.js";

function makeConfig(): Config {
  return {
    HARNESS_API_KEY: "pat.test",
    HARNESS_ACCOUNT_ID: "test-account",
    HARNESS_BASE_URL: "https://app.harness.io",
    HARNESS_ORG: "default",
    HARNESS_PROJECT: "demo",
    HARNESS_TOOLSETS: "pipelines",
    HARNESS_API_TIMEOUT_MS: 30000,
    HARNESS_MAX_RETRIES: 3,
    LOG_LEVEL: "info",
  };
}

function makeClient(request: ReturnType<typeof vi.fn>): HarnessClient {
  return { request, account: "test-account" } as unknown as HarnessClient;
}

const V0_YAML = `pipeline:
  name: Build
  identifier: build_app
  orgIdentifier: default
  projectIdentifier: demo
  stages: []
`;

// Covers the legacy GET response shape for v1 pipelines: the YAML is returned
// unchanged under yamlPipeline, without a version field.
const V1_YAML = `pipeline:
  id: v1_example
  name: V1 Example
  clone:
    enabled: true
    repo: example-repo
  stages:
    - id: build
      steps:
        - run:
            script: echo hello
`;

describe("detectPipelineYamlDialect", () => {
  it("detects v0 identity keys", () => {
    expect(detectPipelineYamlDialect(V0_YAML)).toBe("0");
    expect(detectPipelineYamlDialect("pipeline:\n  orgIdentifier: default\n")).toBe("0");
    expect(detectPipelineYamlDialect("pipeline:\n  projectIdentifier: demo\n")).toBe("0");
  });

  it("detects flat v1 YAML returned by the legacy pipeline GET", () => {
    expect(detectPipelineYamlDialect(V1_YAML)).toBe("1");
  });

  it("detects v1 even when id and root version are absent", () => {
    expect(detectPipelineYamlDialect("pipeline:\n  name: V1 Example\n  stages: []\n")).toBe("1");
  });

  it("honors an explicit root version over identity markers", () => {
    expect(detectPipelineYamlDialect("version: 1\npipeline:\n  identifier: build\n")).toBe("1");
    expect(detectPipelineYamlDialect("version: '0'\npipeline:\n  id: build\n")).toBe("0");
  });

  it("supports an unwrapped pipeline mapping", () => {
    expect(detectPipelineYamlDialect("identifier: build\nname: Build\n")).toBe("0");
  });

  it("leaves malformed or unrecognized YAML unknown", () => {
    expect(detectPipelineYamlDialect("pipeline:\n  [")).toBeUndefined();
    expect(detectPipelineYamlDialect("service:\n  identifier: example\n")).toBeUndefined();
    expect(detectPipelineYamlDialect("")).toBeUndefined();
    expect(detectPipelineYamlDialect(undefined)).toBeUndefined();
  });
});

describe("pipelineGetExtract", () => {
  it("adds v0 version to an NG-enveloped legacy response", () => {
    const result = pipelineGetExtract({ status: "SUCCESS", data: { yamlPipeline: V0_YAML } });

    expect(result).toMatchObject({ version: "0", yamlPipeline: V0_YAML });
  });

  it("adds v1 version without changing the returned YAML or other metadata", () => {
    const result = pipelineGetExtract({
      data: {
        yamlPipeline: V1_YAML,
        entityValidityDetails: { valid: true },
        storeType: "INLINE",
      },
    }) as Record<string, unknown>;

    expect(result.version).toBe("1");
    expect(result.yamlPipeline).toBe(V1_YAML);
    expect(result.storeType).toBe("INLINE");
    expect(result.entityValidityDetails).toEqual({ valid: true });
  });

  it("puts derived version before YAML in serialized responses", () => {
    const result = pipelineGetExtract({ data: { yamlPipeline: V1_YAML } }) as Record<string, unknown>;

    expect(Object.keys(result)[0]).toBe("version");
    expect(JSON.stringify(result).startsWith('{"version":"1","yamlPipeline":')).toBe(true);
  });

  it("never overwrites an authoritative API version", () => {
    const result = pipelineGetExtract({ data: { version: "server-version", yamlPipeline: V0_YAML } });

    expect(result).toMatchObject({ version: "server-version", yamlPipeline: V0_YAML });
  });

  it("replaces null or empty version metadata with a derived dialect", () => {
    expect(pipelineGetExtract({ data: { version: null, yamlPipeline: V1_YAML } })).toMatchObject({ version: "1" });
    expect(pipelineGetExtract({ data: { version: "", yamlPipeline: V0_YAML } })).toMatchObject({ version: "0" });
  });

  it("does not invent a version for malformed or missing YAML", () => {
    expect(pipelineGetExtract({ data: { yamlPipeline: "pipeline:\n  [" } })).toEqual({ yamlPipeline: "pipeline:\n  [" });
    expect(pipelineGetExtract({ data: { name: "example" } })).toEqual({ name: "example" });
  });

  it("passes through non-object responses", () => {
    expect(pipelineGetExtract({ data: null })).toEqual({ data: null });
    expect(pipelineGetExtract({ data: "not-an-object" })).toBe("not-an-object");
  });
});

describe("pipeline.get Registry.dispatch", () => {
  it("uses the enriching extractor and preserves version-first output", async () => {
    const registry = new Registry(makeConfig());
    const request = vi.fn().mockResolvedValue({
      status: "SUCCESS",
      data: { yamlPipeline: V1_YAML, storeType: "INLINE" },
    });
    const client = makeClient(request);

    const result = await registry.dispatch(client, "pipeline", "get", {
      pipeline_id: "v1_example",
      org_id: "default",
      project_id: "demo",
    }) as Record<string, unknown>;

    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      method: "GET",
      path: "/pipeline/api/pipelines/v1_example",
    }));
    expect(result.version).toBe("1");
    expect(result.yamlPipeline).toBe(V1_YAML);
    expect(result.storeType).toBe("INLINE");
    expect(Object.keys(result)[0]).toBe("version");
    expect(result.openInHarness).toContain("/pipelines/v1_example/pipeline-studio");
  });
});
