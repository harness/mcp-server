# Harness Scope and Reference Resolution

Apply these rules whenever resolving or authoring `org_id`, `project_id`, `resource_scope`, or entity reference fields (`connectorRef`, `serviceRef`, `environmentRef`, `infrastructureDefinitions`, `templateRef`, secret references).

## 1. Establish Active Scope First

1. If the user supplies a Harness UI URL, pass it via `url` on any `harness_*` tool — `org_id`, `project_id`, `resource_type`, and `resource_id` are extracted automatically.
2. Project-scoped resources require `org_id` and `project_id` on the first call unless a configured default is already active. Ask once for missing scope values before issuing writes.
3. `resource_scope` values mean:
   - `"project"`: scoped to `org_id` + `project_id`
   - `"org"`: scoped to `org_id` only
   - `"account"`: account-level only
4. Never set `resource_scope` to `"account"` to bypass a known `org_id`/`project_id`, and never switch scope automatically just because a project-scoped lookup returned empty.

## 2. Reference Lookup Order (`project` -> `org` -> `account`)

When resolving a named prerequisite entity (connector, secret, service, environment, template) whose scope was not explicitly prefixed by the user:

1. Query project scope first (`harness_list` or `harness_get` with `org_id` and `project_id`).
2. If absent at project scope, check org scope (`resource_scope="org"` with `org_id`).
3. If absent at org scope, check account scope (`resource_scope="account"`).
4. Write the exact identifier returned by the lookup with the matching scope prefix:
   - Project-scoped target: `<identifier>` (no prefix)
   - Org-scoped target: `org.<identifier>`
   - Account-scoped target: `account.<identifier>`

## 3. Scope Fields Inside YAML Bodies

- **Project-level YAML entity:** set both `orgIdentifier` and `projectIdentifier` to real identifiers (never runtime input placeholders).
- **Org-level YAML entity:** set `orgIdentifier` only; omit `projectIdentifier`.
- **Account-level YAML entity:** omit both `orgIdentifier` and `projectIdentifier`.
