/**
 * Pure helpers used by scripts/sync-schemas.js and unit tests.
 */

import { createHash } from "node:crypto";

export const PINNED_PIPELINE_SCHEMA_PROVENANCE = Object.freeze({
  upstreamRepo: "https://github.com/harness/harness-schema",
  v1PipelineUpstreamCommit: "d5121f5c90571798c04f394d375ff2b9e194f135",
  scoringDigests: Object.freeze({
    v0: "c0a3011004a89b608a41f6abe841e40c1ba00b19c508b9e77aedeaaf857ebe0d",
    v1: "dd1d5f549e3f822f6b5cd2c9a5e14e544abc9f5dedd8aaad7e693b26ebf2a4e0",
  }),
});

export function computeBundledSchemaDigest(schema) {
  return createHash("sha256").update(JSON.stringify(schema)).digest("hex");
}

export function validatePipelineV1SchemaInvariants(schema, authoringNotes = []) {
  const errors = [];
  const unified = schema?.definitions?.pipeline_v1?.stages?.unified;
  if (!unified || typeof unified !== "object") {
    return { valid: false, errors: ["Missing definitions.pipeline_v1.stages.unified"] };
  }

  const serviceV1 = unified.ServiceV1;
  if (!serviceV1 || typeof serviceV1 !== "object") {
    errors.push("Missing ServiceV1 definition");
  } else {
    if (serviceV1.type !== "object" || Array.isArray(serviceV1.oneOf) || Array.isArray(serviceV1.anyOf)) {
      errors.push("ServiceV1 must be a single object schema (never scalar string or oneOf/anyOf)");
    }
    const req = Array.isArray(serviceV1.required) ? serviceV1.required : [];
    if (!req.includes("items")) {
      errors.push("ServiceV1 must require 'items'");
    }
    if (!serviceV1.properties?.items || "id" in (serviceV1.properties ?? {})) {
      errors.push("ServiceV1.properties must define 'items' and never top-level 'id'");
    }
  }

  const envV1 = unified.EnvironmentV1;
  if (!envV1 || typeof envV1 !== "object" || !Array.isArray(envV1.oneOf)) {
    errors.push("EnvironmentV1 must define a oneOf array");
  } else {
    const branchSelectors = [];
    for (const branch of envV1.oneOf) {
      if (!branch || typeof branch !== "object" || branch.type !== "object") {
        errors.push("EnvironmentV1 oneOf branches must all be type: 'object' (never bare string)");
        continue;
      }
      const req = Array.isArray(branch.required) ? branch.required : [];
      if (req.length !== 1 || !["items", "group", "filters"].includes(req[0])) {
        errors.push(`EnvironmentV1 branch has unexpected required keys: ${JSON.stringify(req)}`);
      } else {
        branchSelectors.push(req[0]);
      }
      if (branch.properties && "id" in branch.properties) {
        errors.push("EnvironmentV1 branch must not expose top-level 'id' without 'items'");
      }
    }
    for (const expected of ["items", "group", "filters"]) {
      if (!branchSelectors.includes(expected)) {
        errors.push(`EnvironmentV1 missing '${expected}' oneOf branch`);
      }
    }
  }

  if (Array.isArray(authoringNotes) && authoringNotes.length > 0) {
    const joined = authoringNotes.join("\n");
    if (!joined.includes("service: { items:") || !joined.includes("environment: { items:")) {
      errors.push("pipeline_v1 authoring_notes must document service: { items: ... } and environment: { items: ... }");
    }
    if (/service:\s*\{\s*id\b/.test(joined) || /environment:\s*\{\s*id\b/.test(joined)) {
      errors.push("pipeline_v1 authoring_notes must not suggest stale top-level { id } on service or environment");
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Rewrite a v1 schema's `definitions` keys and all `$ref` pointers so the
 * harness_schema tool can navigate via `definitions[schemaKey]`.
 */
export function rewriteDefinitionKeys(json, originalNamespace, targetNamespace) {
  if (!originalNamespace || originalNamespace === targetNamespace) return json;

  const text = JSON.stringify(json);
  const rewritten = text
    .replaceAll(
      `"#/definitions/${originalNamespace}/`,
      `"#/definitions/${targetNamespace}/`,
    )
    .replaceAll(
      `"#/definitions/${originalNamespace}"`,
      `"#/definitions/${targetNamespace}"`,
    );

  const parsed = JSON.parse(rewritten);

  if (parsed.definitions?.[originalNamespace]) {
    parsed.definitions[targetNamespace] = parsed.definitions[originalNamespace];
    delete parsed.definitions[originalNamespace];
  }

  return parsed;
}

export function schemaKey(version, name) {
  return version === "v0" ? name : `${name}_v1`;
}
