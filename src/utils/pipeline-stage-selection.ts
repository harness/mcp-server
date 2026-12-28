import YAML from "yaml";
import { asRecord, asString } from "./type-guards.js";
import { stringifyRuntimeYaml } from "./runtime-yaml.js";

export function readStageSelection(input: Record<string, unknown>): string[] | undefined {
  const ids = input.stage_identifiers;
  if (ids === undefined) return undefined;
  if (!Array.isArray(ids) || ids.length === 0 || ids.some(id => typeof id !== "string" || !id.trim())) {
    throw new Error("params.stage_identifiers must be a non-empty array of stage identifiers.");
  }
  if (new Set(ids).size !== ids.length) {
    throw new Error("params.stage_identifiers must contain unique stage identifiers.");
  }
  return ids;
}

function selectEntries(entries: unknown[], select: (id: string) => boolean): unknown[] {
  return entries.flatMap(rawEntry => {
    const entry = asRecord(rawEntry);
    if (!entry) return [];

    const parallel = asRecord(entry.parallel);
    const parallelEntries = Array.isArray(entry.parallel) ? entry.parallel : parallel?.stages;
    if (Array.isArray(parallelEntries)) {
      const stages = selectEntries(parallelEntries, select);
      return stages.length ? [{ ...entry, parallel: parallel ? { ...parallel, stages } : stages }] : [];
    }

    const wrappedStage = asRecord(entry.stage);
    const stage = wrappedStage ?? entry;
    const id = asString(stage.identifier);
    if (id && select(id)) return [entry];
    if (!Array.isArray(stage.stages)) return [];
    const stages = selectEntries(stage.stages, select);
    if (stages.length === 0) return [];
    return [wrappedStage ? { ...entry, stage: { ...stage, stages } } : { ...stage, stages }];
  });
}

export function validateSelectedStages(yaml: string | undefined, ids: readonly string[], pipelineId: string): void {
  const pipeline = asRecord(asRecord(yaml ? YAML.parse(yaml) : undefined)?.pipeline);
  if (!Array.isArray(pipeline?.stages)) {
    throw new Error(`Could not verify stage identifiers for pipeline "${pipelineId}" from its YAML definition.`);
  }
  const available = new Set<string>();
  selectEntries(pipeline.stages, id => {
    available.add(id);
    return false;
  });
  const missing = ids.filter(id => !available.has(id));
  if (missing.length > 0) {
    throw new Error(`Unknown stage identifiers for pipeline "${pipelineId}": ${missing.join(", ")}.`);
  }
}

/** Keep pipeline-wide inputs and the original nesting of selected stage inputs. */
export function selectRuntimeStageInputs(yaml: string, ids: readonly string[]): string {
  const root = asRecord(YAML.parse(yaml));
  const pipeline = asRecord(root?.pipeline);
  if (!Array.isArray(pipeline?.stages)) return yaml;
  const { stages, ...shared } = pipeline;
  const selected = selectEntries(stages, id => ids.includes(id));
  return stringifyRuntimeYaml({
    ...root,
    pipeline: { ...shared, ...(selected.length ? { stages: selected } : {}) },
  });
}

/** Match input-set stages by identifier before applying template paths by index. */
export function alignRuntimeInputSetStages(templateYaml: string, baseYaml: string): string {
  const template = asRecord(asRecord(YAML.parse(templateYaml))?.pipeline);
  const base = asRecord(YAML.parse(baseYaml));
  const pipeline = asRecord(base?.pipeline);
  if (!Array.isArray(template?.stages) || !pipeline) return baseYaml;

  const savedById = new Map<string, Record<string, unknown>>();
  function mapStages(
    entries: unknown[],
    mapStage: (stage: Record<string, unknown>) => Record<string, unknown>,
  ): unknown[] {
    return entries.map(rawEntry => {
      const entry = asRecord(rawEntry);
      if (!entry) return rawEntry;
      if (Array.isArray(entry.parallel)) return { ...entry, parallel: mapStages(entry.parallel, mapStage) };
      const parallel = asRecord(entry.parallel);
      if (Array.isArray(parallel?.stages)) {
        return { ...entry, parallel: { ...parallel, stages: mapStages(parallel.stages, mapStage) } };
      }
      const wrapped = asRecord(entry.stage);
      const stage = wrapped ?? entry;
      const mapped = mapStage(stage);
      const result = Array.isArray(stage.stages)
        ? { ...mapped, stages: mapStages(stage.stages, mapStage) }
        : mapped;
      return wrapped ? { ...entry, stage: result } : result;
    });
  }

  if (Array.isArray(pipeline.stages)) {
    mapStages(pipeline.stages, stage => {
      const id = asString(stage.identifier);
      if (id) savedById.set(id, stage);
      return stage;
    });
  }

  const templateIds = new Set<string>();
  const stages = mapStages(template.stages, stage => {
    const id = asString(stage.identifier);
    const saved = id ? savedById.get(id) : undefined;
    if (id) templateIds.add(id);
    return {
      identifier: id,
      ...(typeof stage.type === "string" ? { type: stage.type } : {}),
      ...saved,
    };
  });
  if (Array.isArray(pipeline.stages)) {
    stages.push(...selectEntries(pipeline.stages, id => !templateIds.has(id)));
  }
  return stringifyRuntimeYaml({ ...base, pipeline: { ...pipeline, stages } });
}
