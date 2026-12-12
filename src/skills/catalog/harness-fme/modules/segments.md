# Segments

Resolve exact name and type; names can collide. List one type at a time, e.g. `harness_list(resource_type="fme_segment", filters={"segment_type":"STANDARD"})`. Use `fme_segment_definition` key actions for STANDARD only. Never use legacy workspace routes for RULE_BASED rules.

## Before membership changes or deletion

1. Scan all active flags and their definitions across environments. Ask before scanning over 50 flags; never narrow the scan. Disclose that archived flags may reference this segment on reactivation.
2. Check matchers, negations, treatment segment lists and indirect RULE_BASED chains. Check ACTIVE and PAUSED `fme_experiment` entries for each dependent flag (`parent_type=FEATURE_FLAG`). Stop if coverage is incomplete or rules cannot be inspected, even with user consent.
3. Before deletion also inventory definitions across environments. Stop if any dependency remains. Only then clear STANDARD keys via separately reviewed `remove_keys`, delete definitions, then metadata.

## Replacement

Page through all `list_keys` results first. Preview removal count and confirm the full replacement. Submit one `add_keys` with `params.replace=true` (empty clears all); never chunk or remove then add. Verify exact membership by reading all pages again. Report counts and redacted samples only.
