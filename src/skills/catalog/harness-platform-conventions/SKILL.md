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

Before YAML writes, follow [scope resolution](references/scope-resolution.md) and [schema validation](references/schema-validation-loop.md).

- Identifiers: `^[a-zA-Z_][0-9a-zA-Z_]{0,127}$`. Display names: `^[a-zA-Z_0-9-.][-0-9a-zA-Z_\s.]{0,127}$` (no commas). Give a short description where supported.
- Never put secret values in YAML or tool arguments. In v0 expressions use `<+secrets.getValue("my_secret")>` with the appropriate scope prefix. Connector credential references like `passwordRef` take a bare scoped ID such as `org.my_secret`, not an expression. Check `harness_schema(resource_type="connector")`.
- Explicitly set `disallowPipelineExecutor: true` on v0 HarnessApproval approvers.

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
