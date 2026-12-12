---
name: harness-fme
description: >-
  Use when coordinating Harness FME flag targeting, promotion or stale audits,
  segment membership changes, metric selection or experiment analysis.
  Do NOT use for simple lookups or lists.
license: Apache-2.0
compatibility: Requires harness-mcp-server (>= 3.2.0)
metadata:
  author: Harness
  version: 1.0.0
  mcp-server: harness-mcp-server
  summary: FME flag, segment and experiment workflows
  toolsets: feature-flags
  owns-resources: fme_feature_flag,fme_feature_flag_definition,fme_segment,fme_segment_definition,fme_metric,fme_experiment,fme_experiment_result
  requires-write: "true"
---

# Harness FME

Choose one module:

- [Flags](modules/flags.md): safe defaults, targeting, restore, audits and retirement.
- [Segments](modules/segments.md): dependency checks and membership changes.
- [Metrics and experiments](modules/metrics-experiments.md): design and verdicts.

Use `org_id` and `project_id`. Resolve environment and traffic type only as needed. Check `harness_describe` for operation inputs. Paginate lists completely (`compact=false` for details); partial reads cannot establish absence. Verify writes before dependent steps. Configuration is not proof of SDK delivery.
