import YAML from "yaml";
import { asRecord } from "./type-guards.js";

const V0_IDENTITY_KEYS = ["identifier", "orgIdentifier", "projectIdentifier"] as const;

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
 * Uses the shared pipeline identity markers. Unknown or malformed documents
 * stay unknown instead of defaulting to v0.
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
