import YAML from "yaml";

/**
 * Put a trigger YAML string into the `trigger: { ... }` shape, with a root-level
 * `pipelineIdentifier` moved inside unless the trigger already has one.
 *
 * Edits the caller's YAML in place: writing it again from parsed values would lose the quotes
 * that tell "No" (a string) from No (false).
 */
export function wrapTriggerYaml(yaml: string): string {
  const doc: YAML.Document = YAML.parseDocument(yaml);
  if (YAML.isCollection(doc.get("trigger"))) {
    const sibling = doc.get("pipelineIdentifier", true);
    if (sibling && doc.getIn(["trigger", "pipelineIdentifier"]) == null) {
      doc.setIn(["trigger", "pipelineIdentifier"], sibling);
    }
    doc.delete("pipelineIdentifier");
  } else {
    doc.contents = doc.createNode({ trigger: doc.contents });
  }
  return doc.toString();
}
