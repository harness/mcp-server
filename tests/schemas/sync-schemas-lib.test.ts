import { describe, it, expect } from "vitest";
import {
  PINNED_PIPELINE_SCHEMA_PROVENANCE,
  computeBundledSchemaDigest,
  rewriteDefinitionKeys,
  schemaKey,
  validatePipelineV1SchemaInvariants,
} from "../../scripts/sync-schemas-lib.js";
import pipelineV0 from "../../src/data/schemas/v0/pipeline.js";
import pipelineV1 from "../../src/data/schemas/v1/pipeline.js";

describe("schemaKey", () => {
  it("returns bare name for v0 schemas", () => {
    expect(schemaKey("v0", "pipeline")).toBe("pipeline");
  });

  it("appends _v1 suffix for v1 schemas", () => {
    expect(schemaKey("v1", "pipeline")).toBe("pipeline_v1");
  });
});

describe("rewriteDefinitionKeys", () => {
  it("returns the input unchanged when namespaces match", () => {
    const input = {
      definitions: { pipeline_v1: { type: "object" } },
      $ref: "#/definitions/pipeline_v1/Foo",
    };
    expect(rewriteDefinitionKeys(input, "pipeline", "pipeline_v1")).toEqual(input);
  });

  it("returns the input unchanged when originalNamespace is null", () => {
    const input = { definitions: { inputSet: { type: "object" } } };
    expect(rewriteDefinitionKeys(input, null, "inputSet_v1")).toBe(input);
  });

  it("renames the definitions namespace and rewrites $ref pointers", () => {
    const input = {
      title: "pipeline",
      definitions: {
        pipeline: {
          Pipeline: {
            type: "object",
            properties: {
              stage: { $ref: "#/definitions/pipeline/Stage" },
            },
          },
          Stage: { type: "object" },
        },
      },
      $ref: "#/definitions/pipeline",
    };

    const result = rewriteDefinitionKeys(input, "pipeline", "pipeline_v1");

    expect(result.definitions).toHaveProperty("pipeline_v1");
    expect(result.definitions).not.toHaveProperty("pipeline");
    expect(result.definitions.pipeline_v1.Pipeline.properties.stage.$ref).toBe(
      "#/definitions/pipeline_v1/Stage",
    );
    expect(result.$ref).toBe("#/definitions/pipeline_v1");
  });
});

describe("pipeline schema provenance & v1 shape drift guards", () => {
  it("pins bundled v0 and v1 pipeline scoring digests and upstream v1 provenance without a sibling checkout", () => {
    expect(PINNED_PIPELINE_SCHEMA_PROVENANCE.v1PipelineUpstreamCommit).toBe(
      "d5121f5c90571798c04f394d375ff2b9e194f135",
    );
    expect(computeBundledSchemaDigest(pipelineV0)).toBe(
      PINNED_PIPELINE_SCHEMA_PROVENANCE.scoringDigests.v0,
    );
    expect(computeBundledSchemaDigest(pipelineV1)).toBe(
      PINNED_PIPELINE_SCHEMA_PROVENANCE.scoringDigests.v1,
    );

    const mutated = structuredClone(pipelineV1);
    mutated.title = "pipeline_v1_drifted";
    expect(computeBundledSchemaDigest(mutated)).not.toBe(
      PINNED_PIPELINE_SCHEMA_PROVENANCE.scoringDigests.v1,
    );
  });

  it("verifies ServiceV1.items and EnvironmentV1.items invariants and fails on deliberate shape mismatches", () => {
    expect(validatePipelineV1SchemaInvariants(pipelineV1)).toEqual({
      valid: true,
      errors: [],
    });

    const staleServiceString = structuredClone(pipelineV1);
    staleServiceString.definitions.pipeline_v1.stages.unified.ServiceV1 = {
      oneOf: [{ type: "string" }, { type: "object", properties: { id: { type: "string" } } }],
    };
    const svcCheck = validatePipelineV1SchemaInvariants(staleServiceString);
    expect(svcCheck.valid).toBe(false);
    expect(svcCheck.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining("ServiceV1 must be a single object schema"),
        expect.stringContaining("ServiceV1 must require 'items'"),
      ]),
    );

    const staleEnvId = structuredClone(pipelineV1);
    staleEnvId.definitions.pipeline_v1.stages.unified.EnvironmentV1.oneOf.push({
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" } },
    });
    const envCheck = validatePipelineV1SchemaInvariants(staleEnvId);
    expect(envCheck.valid).toBe(false);
    expect(envCheck.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining("EnvironmentV1 branch has unexpected required keys"),
        expect.stringContaining("EnvironmentV1 branch must not expose top-level 'id'"),
      ]),
    );

    const staleNotesCheck = validatePipelineV1SchemaInvariants(pipelineV1, [
      "CD stages: use service: { id: my_svc } and environment: { id: prod }.",
    ]);
    expect(staleNotesCheck.valid).toBe(false);
    expect(staleNotesCheck.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining("must document service: { items: ... }"),
        expect.stringContaining("must not suggest stale top-level { id }"),
      ]),
    );
  });
});
