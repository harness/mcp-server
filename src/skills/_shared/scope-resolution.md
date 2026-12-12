# Scope and references

Use a supplied Harness URL on tools accepting `url`. For project calls resolve `org_id` and `project_id` from the URL, explicit IDs or defaults. Ask for missing IDs before writes.

Honor explicit prefixes. For unqualified references, use `harness_get` or `harness_list` at supported scopes in order: project (bare ID), org (`org.id`), account (`account.id`). Use `resource_scope` for lookups. An empty result never changes the write scope.

Where YAML supports scope fields, use actual `orgIdentifier` and `projectIdentifier` at project level, only the former at org level, neither at account level. For `pipeline_v1`, scope belongs in tool arguments only.
