# Flags

Get the flag by name with `harness_get(resource_type="fme_feature_flag", resource_id="<flag>")`, then list its definitions with `harness_list(resource_type="fme_feature_flag_definition", filters={"feature_flag_name":"<flag>"}, compact=false)`. After SDK refresh, killed flags serve `defaultTreatment`, not `defaultRule`; missing definitions return `control`.

- **Promotion:** Require confirmed environment order (at least two), intended treatment and exceptions first; if unconfirmed, return `CLARIFY` before querying flags or environments. Otherwise report differences only. Compare default-rule shares only for live, fully allocated flags without rules or targets.
- **Stale:** Default to 30 days. Null `lastImpressionAt` means never evaluated; absent means unknown.
- **Create:** Check traffic type, owners and name collisions. Create definitions sequentially at 100% safe default without rules, only in non-production or the single requested environment.
- **Targeting:** Check referenced segments and `IN_SPLIT` parents in the target environment. Read full arrays before replacing them. Edit killed flags while killed; disclose changes affecting default traffic. Verify before separately confirming restore. Reallocation changes bucketing, not shares; never reallocate while killed.

Before targeting, reallocation or retirement, inspect affected experiments via `harness_list(resource_type="fme_experiment", filters={"parent_type":"FEATURE_FLAG","parent_name":"<flag>","status":["ACTIVE","PAUSED"]})`. Active experiments hard-block archive and deletion (`BLOCKED`; never auto-pause). For actual retirement also check production definitions and dependents; prefer archive first and confirm deletion separately.
