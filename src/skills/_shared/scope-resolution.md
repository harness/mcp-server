# Cross-scope references

Honor explicit `org.` / `account.` prefixes. Resolve unqualified references across supported scopes in order: project (bare ID), org (`org.id`), account (`account.id`) via `resource_scope` without changing the target write scope.

In YAML entities with scope fields, set `orgIdentifier` and `projectIdentifier` at project level, only `orgIdentifier` at org level, and neither at account level. For `pipeline_v1`, keep scope in tool arguments only.
