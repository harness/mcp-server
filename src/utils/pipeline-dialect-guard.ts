import YAML from "yaml";
import { asRecord } from "./type-guards.js";

const V1_ONLY_PIPELINE_KEYS = [
  "id",
  "clone",
  "inputs",
  "allow-stage-executions",
  "fixed-inputs-on-rerun",
  "delegate",
  "env",
  "repo",
  "barriers",
  "if",
  "on",
  "notifications",
] as const;

const V0_IDENTITY_KEYS = ["identifier", "orgIdentifier", "projectIdentifier"] as const;

const V0_ONLY_PIPELINE_KEYS = [
  ...V0_IDENTITY_KEYS,
  "properties",
  "variables",
  "allowStageExecutions",
  "fixedInputsOnRerun",
  "delegateSelectors",
  "flowControl",
  "notificationRules",
  "runtimeInputConfig",
  "identities",
] as const;

const V0_STAGE_WRAPPER_KEYS = new Set(["stage", "parallel", "insert"]);
const V0_STEP_WRAPPER_KEYS = new Set(["step", "parallel", "stepGroup", "insert"]);
const LOWERCASE_V0_STAGE_TYPES = new Set([
  "ci",
  "cd",
  "deployment",
  "custom",
  "approval",
  "security",
  "iacm",
  "idp",
]);

function tryParseYamlRecord(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed = YAML.parse(raw);
    return asRecord(parsed);
  } catch {
    return undefined;
  }
}

/**
 * Detect the dialect of a complete server-returned pipeline YAML document.
 * Uses the same markers as the write guard and NGYamlHelper's identity rule.
 * Unknown or malformed documents stay unknown instead of defaulting to v0.
 */
export function detectPipelineYamlDialect(yamlContent: unknown): "0" | "1" | undefined {
  if (typeof yamlContent !== "string" || !yamlContent.trim()) return undefined;
  const doc = tryParseYamlRecord(yamlContent);
  if (!doc) return undefined;

  const rootVersion = doc.version;
  if (rootVersion !== undefined && rootVersion !== null && typeof rootVersion !== "boolean") {
    const normalized = String(rootVersion).trim();
    if (normalized === "0" || normalized === "1") return normalized;
  }

  const wrappedPipeline = asRecord(doc.pipeline);
  const pipeline = wrappedPipeline ?? (
    [...V0_IDENTITY_KEYS, "id", "stages"].some((key) => key in doc) ? doc : undefined
  );
  if (!pipeline) return undefined;

  return V0_IDENTITY_KEYS.some((key) => key in pipeline) ? "0" : "1";
}

/**
 * Deterministic v0/v1 pipeline dialect mismatch guard (`pipeline` vs `pipeline_v1`).
 * Catches v1 YAML/envelopes sent to `resource_type="pipeline"` and v0 YAML/objects
 * sent to `resource_type="pipeline_v1"` before elicitation, preflight GETs, or writes.
 */
export function assertPipelineDialectMatch(resourceType: string, body: unknown): void {
  if (resourceType !== "pipeline" && resourceType !== "pipeline_v1") return;

  const b = asRecord(body);
  let doc: Record<string, unknown> | undefined;
  const envelopeReasons: string[] = [];

  if (typeof body === "string") {
    doc = tryParseYamlRecord(body);
  } else if (b) {
    if (resourceType === "pipeline") {
      if (typeof b.pipeline_yaml === "string" && b.yamlPipeline === undefined) {
        envelopeReasons.push(
          "body.pipeline_yaml is a pipeline_v1 envelope field (v0 expects raw YAML, body.yamlPipeline, or body.pipeline)",
        );
        doc = tryParseYamlRecord(b.pipeline_yaml);
      } else if (typeof b.yamlPipeline === "string") {
        doc = tryParseYamlRecord(b.yamlPipeline);
      } else if (asRecord(b.pipeline)) {
        doc = b;
      }
    } else {
      // Match buildV1PipelineBody precedence: pipeline_yaml > yamlPipeline > pipeline > unrooted object
      if (typeof b.pipeline_yaml === "string") {
        doc = tryParseYamlRecord(b.pipeline_yaml);
      } else if (typeof b.yamlPipeline === "string") {
        doc = tryParseYamlRecord(b.yamlPipeline);
      } else if (asRecord(b.pipeline)) {
        doc = b;
      } else {
        doc = b;
      }
    }
  }

  if (resourceType === "pipeline") {
    const v1Reasons = [...envelopeReasons];
    if (doc) {
      if ("version" in doc && "pipeline" in doc) {
        v1Reasons.push('root "version" key');
      }
      const p = asRecord(doc.pipeline);
      if (p) {
        for (const k of V1_ONLY_PIPELINE_KEYS) {
          if (k in p) v1Reasons.push(`pipeline.${k}`);
        }
        if (Array.isArray(p.stages)) {
          for (const [idx, item] of p.stages.entries()) {
            const stItem = asRecord(item);
            if (!stItem) continue;
            const keys = Object.keys(stItem);
            if (keys.length > 0 && !keys.some((k) => V0_STAGE_WRAPPER_KEYS.has(k))) {
              v1Reasons.push(
                `pipeline.stages[${idx}] missing v0 "stage:" wrapper (found: ${keys.slice(0, 4).join(", ")})`,
              );
              continue;
            }
            if (Array.isArray(stItem.parallel)) {
              const bareParallel = stItem.parallel.some((el) => {
                const rec = asRecord(el);
                if (!rec) return false;
                const elKeys = Object.keys(rec);
                return elKeys.length > 0 && !elKeys.some((k) => V0_STAGE_WRAPPER_KEYS.has(k));
              });
              if (bareParallel) {
                v1Reasons.push(`pipeline.stages[${idx}].parallel item missing v0 "stage:" wrapper`);
              }
            }
            const st = asRecord(stItem.stage);
            if (st) {
              if (typeof st.type === "string" && LOWERCASE_V0_STAGE_TYPES.has(st.type)) {
                v1Reasons.push(
                  `pipeline.stages[${idx}].stage.type="${st.type}" (v0 stage types are PascalCase: CI, Deployment, Custom, Approval, SecurityTests, IACM, IDP)`,
                );
              }
              const spec = asRecord(st.spec);
              if (spec && Array.isArray(spec.steps) && spec.execution === undefined) {
                v1Reasons.push(
                  `pipeline.stages[${idx}].stage.spec.steps (v0 nests steps under stage.spec.execution.steps)`,
                );
              }
              const execSteps = asRecord(spec?.execution)?.steps;
              if (Array.isArray(execSteps)) {
                const bareStep = execSteps.some((el) => {
                  const rec = asRecord(el);
                  if (!rec) return false;
                  const elKeys = Object.keys(rec);
                  return elKeys.length > 0 && !elKeys.some((k) => V0_STEP_WRAPPER_KEYS.has(k));
                });
                if (bareStep) {
                  v1Reasons.push(
                    `pipeline.stages[${idx}].stage.spec.execution.steps item missing v0 "step:" wrapper`,
                  );
                }
              }
            }
          }
        }
      }
    }
    if (v1Reasons.length > 0) {
      throw new Error(
        `Pipeline dialect mismatch: resource_type="pipeline" expects Harness v0 YAML, but detected v1 syntax (${v1Reasons.slice(0, 4).join("; ")}). ` +
          `Use resource_type="pipeline_v1" (and validate with harness_schema(resource_type="pipeline_v1")) for v1 pipelines, ` +
          `or rewrite in v0 format (pipeline.identifier, stages[].stage with PascalCase type and spec.execution.steps[].step, <+...> expressions).`,
      );
    }
    return;
  }

  // resourceType === "pipeline_v1"
  if (!doc) return;
  const v0Reasons: string[] = [];
  const p = asRecord(doc.pipeline) ?? doc;

  for (const k of V0_ONLY_PIPELINE_KEYS) {
    if (k in p) v0Reasons.push(`pipeline.${k}`);
  }
  if (Array.isArray(p.stages)) {
    for (const [idx, item] of p.stages.entries()) {
      const stItem = asRecord(item);
      if (!stItem) continue;
      if ("stage" in stItem) {
        v0Reasons.push(`pipeline.stages[${idx}].stage wrapper (v1 stages are flat objects without "stage:")`);
      } else if (
        Array.isArray(stItem.parallel) &&
        stItem.parallel.some((el) => {
          const rec = asRecord(el);
          return rec !== undefined && "stage" in rec;
        })
      ) {
        v0Reasons.push(`pipeline.stages[${idx}].parallel[].stage wrapper`);
      }
    }
  }
  if (v0Reasons.length > 0) {
    throw new Error(
      `Pipeline dialect mismatch: resource_type="pipeline_v1" expects Harness v1 YAML, but detected v0 syntax (${v0Reasons.slice(0, 4).join("; ")}). ` +
        `Use resource_type="pipeline" (and validate with harness_schema(resource_type="pipeline")) for v0 pipelines, ` +
        `or rewrite in v1 format (pipeline.id instead of identifier, omit orgIdentifier/projectIdentifier, clone instead of properties.ci.codebase, inputs instead of variables, flat stages[] without stage: wrapper, \${{ ... }} expressions).`,
    );
  }
}
