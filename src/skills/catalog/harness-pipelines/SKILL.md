---
name: harness-pipelines
description: >-
  Use when authoring, editing or migrating Harness v0/v1 pipeline YAML,
  onboarding delivery dependencies or resolving complex runtime inputs.
  Do NOT use for simple reads, schema inspection, failure diagnosis, direct runs or retries.
license: Apache-2.0
compatibility: Requires harness-mcp-server (>= 3.2.0)
metadata:
  author: Harness
  version: 1.0.0
  mcp-server: harness-mcp-server
  summary: Author, update, and orchestrate Harness v0 and v1 CI/CD pipelines
  toolsets: pipelines
  optional-toolsets: templates,services,environments,infrastructure,connectors,secrets,registries,freeze
  owns-resources: pipeline,pipeline_v1,trigger,input_set
  requires-write: "true"
---

# Pipelines

Read one module. Never combine dialects. For existing YAML of unknown version, inspect `harness_get(resource_type="pipeline_v1", resource_id="<pipeline_id>")` first.

- [v1](modules/v1.md): version 1, simplified or agent pipelines.
- [v0](modules/v0.md): version 0. For new pipelines follow the requested dialect, otherwise the server’s configured version.
- [Execution](modules/execute.md): runtime inputs, dynamic runs and approvals.

Before writes check [scope](references/scope-resolution.md) and [schema](references/schema-validation-loop.md). Resolve prerequisites in order: secret, connector, service, environment, infrastructure, pipeline. See [registry choice](references/har-vs-docker.md) or [remote storage](references/remote-git-storage.md) only when applicable.
