import YAML from "yaml";

/**
 * Harness reads unquoted Yes/No/on/off and similar strings as YAML 1.1 does,
 * so quote them on output. `merge` keeps `<<` keys plain.
 */
const RUNTIME_YAML_OPTIONS = { compat: "yaml-1.1", merge: true } as const;

/** Serialize runtime inputs and request bodies so that strings stay strings for the Harness API. */
export function stringifyRuntimeYaml(value: unknown): string {
  if (YAML.isDocument(value)) {
    value.setSchema("1.2", RUNTIME_YAML_OPTIONS);
    return value.toString();
  }
  return YAML.stringify(value, RUNTIME_YAML_OPTIONS);
}
