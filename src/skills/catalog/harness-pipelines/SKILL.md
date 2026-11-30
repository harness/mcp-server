---
name: harness-pipelines
description: >-
  Author, modify, or migrate Harness v0 and v1 CI/CD pipeline YAML, onboard
  end-to-end service delivery pipelines across secrets, connectors, services,
  environments, and infrastructures, or resolve runtime input templates before
  complex runs. Use when asked to generate or edit pipeline YAML, pick v0 vs v1
  pipeline syntax, or wire multi-entity CI/CD workflows. Do NOT use for
  single-call listing, fetching, schema inspection, project status, execution
  failure diagnosis, or direct pipeline run and retry requests.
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

# Harness Pipelines Router

Open **only one** module below. Never draft YAML directly from this router, and **never** read both `modules/v0.md` and `modules/v1.md` in one task.

For live writes, apply [references/scope-resolution.md](references/scope-resolution.md) (for `pipeline_v1`, pass `org_id`/`project_id` as tool arguments only and omit `orgIdentifier`/`projectIdentifier` inside YAML) and [references/schema-validation-loop.md](references/schema-validation-loop.md).

## 1. Dialect & Workflow Routing

| User Intent | Module |
|---|---|
| Author/edit **v1** (`simplified` / `agent pipeline`) YAML, or server `PIPELINES` instruction defaults to `v1` | [modules/v1.md](modules/v1.md) |
| Author/edit **v0** pipeline YAML (default unless user requests `v1`) | [modules/v0.md](modules/v0.md) |
| Update existing pipeline of unknown version | Call `harness_get(resource_type="pipeline_v1")`: `version: "1"` -> [modules/v1.md](modules/v1.md); `"0"` -> `harness_get(resource_type="pipeline")` + [modules/v0.md](modules/v0.md) |
| Multi-step runtime-input resolution, dynamic YAML execution, or approval/input-set flows | [modules/execute.md](modules/execute.md) |

## 2. Specialist References (Load Only When Applicable)

- **HAR vs Docker registries:** [references/har-vs-docker.md](references/har-vs-docker.md)
- **Git Experience (`store_type="REMOTE"`):** [references/remote-git-storage.md](references/remote-git-storage.md)
- **Onboarding order:** `secret` -> `connector` -> `service` -> `environment` -> `infrastructure` -> `pipeline` / `pipeline_v1`.
