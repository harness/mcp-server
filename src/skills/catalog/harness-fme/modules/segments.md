# Segments

Resolve exact name and type; names can collide. List one type at a time, e.g. `harness_list(resource_type="fme_segment", filters={"segment_type":"STANDARD"})`. Use `fme_segment_definition` key actions for STANDARD only. Never use legacy workspace routes for RULE_BASED rules.

## Before membership changes or deletion

1. FME v4 enforces `400 hasDependents` on `delete` only and provides no reverse-dependency query endpoint for membership edits. Scan all active flags (`harness_list(resource_type="fme_feature_flag")`) and full definitions (`compact=false`) across pages. Ask before scanning over 50 flags; never narrow the scan. Disclose that archived flags may reference this segment on reactivation.
2. Check matchers, negations and treatment segment lists. Check `ACTIVE` and `PAUSED` `fme_experiment` entries for each dependent flag (`parent_type=FEATURE_FLAG`). For `RULE_BASED` segments in scope, read each definition with `fme_segment_definition` `get` and `params.segment_type=RULE_BASED`, and check `rules` and `excludedSegments` for references to this segment. If any page/read is incomplete, treat transitive dependencies as uninspectable and stop, even with user consent.
3. Before deletion also inventory definitions across environments. Stop if any dependency remains. Only then clear STANDARD keys via separately reviewed `remove_keys`, delete definitions, then metadata.

## Replacement

Page through all `list_keys` results first. Preview removal count and confirm the full replacement. Submit one `add_keys` with `params.replace=true` (empty clears all); never chunk or remove then add. Verify exact membership by reading all pages again. Report counts and redacted samples only.
