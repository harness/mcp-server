---
name: harness-platform-conventions
description: >-
  Enforce Harness YAML naming patterns, scope prefixes, prerequisite reference
  resolution, secret reference rules, and schema validation before creating or
  updating Harness entities. Use when authoring or modifying YAML for pipelines,
  templates, triggers, services, environments, infrastructure definitions,
  connectors, secrets, or governance policies. Do NOT use for read-only listing,
  health checks, or failure forensics when no entity creation or update is
  requested.
license: Apache-2.0
compatibility: Requires harness-mcp-server (>= 3.2.0)
metadata:
  author: Harness
  version: 1.0.0
  mcp-server: harness-mcp-server
  summary: Naming, scope, reference, secret, and schema rules for Harness YAML authoring
  toolsets-mode: any
  toolsets: pipelines,templates,services,environments,infrastructure,connectors,secrets,governance
  requires-write: "true"
---

# Harness Platform Conventions

Apply these cross-entity gates before calling `harness_create` or `harness_update` on any YAML-backed Harness entity. Read [references/scope-resolution.md](references/scope-resolution.md) for scope/prefix rules and [references/schema-validation-loop.md](references/schema-validation-loop.md) for the schema drill-down workflow.

## 1. Identifier and Display-Name Rules

- **`identifier`:** must match `^[a-zA-Z_][0-9a-zA-Z_]{0,127}$` (letters, digits, and underscores only; never hyphens or spaces).
- **`name` (stages, steps, entities):** must match `^[a-zA-Z_0-9-.][-0-9a-zA-Z_\s.]{0,127}$` — commas are rejected by the API (write `Build Test and Push`, not `Build, Test, and Push`).
- **`description`:** include a concise one-sentence `description` whenever the schema defines that field.

## 2. Scope and Cross-Scope Reference Prefixes

Follow [references/scope-resolution.md](references/scope-resolution.md) to establish `org_id` and `project_id` and look up referenced entities (`project` -> `org` -> `account`):

| Target Entity Scope | Reference Syntax in YAML | Scope Fields Inside YAML Definition |
|---|---|---|
| Project | `my_connector` | `orgIdentifier` + `projectIdentifier` |
| Organization | `org.my_connector` | `orgIdentifier` only |
| Account | `account.my_connector` | Omit both `orgIdentifier` and `projectIdentifier` |

## 3. Secret References (Never Hardcode Values)

Never place secret values or tokens in YAML or tool arguments:

- **Inside pipeline/stage/step expressions and environment variables:** `<+secrets.getValue("my_secret")>` (or `"org.my_secret"` / `"account.my_secret"` for higher-scope secrets).
- **Inside connector credential `*Ref` fields (`passwordRef`, `tokenRef`, `secretKeyRef`):** pass the bare scoped identifier (`my_secret`, `org.my_secret`, or `account.my_secret`) with **no** `<+secrets.getValue(...)>` wrapper. Verify exact field names via `harness_schema(resource_type="connector")`.

## 4. Schema-First Authoring Checklist

Before calling `harness_create` or `harness_update`, complete [references/schema-validation-loop.md](references/schema-validation-loop.md):

1. Inspect operation metadata with `harness_describe(resource_type="<type>", operation="create")`.
2. Fetch and drill into the JSON Schema with `harness_schema(resource_type="<type>", path="...")`.
3. Verify every referenced entity exists (`harness_get` or `harness_list`) and collect any missing user inputs in a single concise question before mutating state.
4. For `HarnessApproval` steps on v0 pipelines, always set `disallowPipelineExecutor: true` (omitting it fails API validation).

## 5. Worked Validated Example (Project Environment YAML)

```yaml validate=environment.project
environment:
  name: Production Cluster Env
  identifier: production_cluster_env
  description: Production deployment target environment
  orgIdentifier: default
  projectIdentifier: platform_core
  type: Production
```

```yaml validate=invalid:environment.project
environment:
  name: Invalid, Comma Name
  identifier: invalid-hyphen-id
```
