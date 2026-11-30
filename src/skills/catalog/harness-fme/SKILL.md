---
name: harness-fme
description: >-
  Orchestrate multi-step Harness FME (Feature Management & Experimentation)
  workflows. Use when creating safe-default flags, updating targeting or killed
  definitions, auditing stale or cross-environment promotion state, gating
  archive or segment writes against active experiments and dependencies,
  choosing or creating metrics, or reconciling experiment statistical verdicts.
  Do NOT use for simple single-call listing/lookup of feature flags,
  environments, or segments, and do NOT use for CI/CD pipelines, CCM, or Chaos.
license: Apache-2.0
compatibility: Requires harness-mcp-server (>= 3.2.0)
metadata:
  author: Harness
  version: 1.0.0
  mcp-server: harness-mcp-server
  summary: Multi-step FME flag targeting, lifecycle, segment, metric, and experiment workflows
  toolsets: feature-flags
  owns-resources: fme_feature_flag,fme_feature_flag_definition,fme_segment,fme_segment_definition,fme_metric,fme_experiment,fme_experiment_result
  requires-write: "true"
---

# Harness FME (Feature Management & Experimentation) Router

Read **exactly one** capability module below before drafting FME plans or invoking FME mutation tools. Always use Harness-native `org_id` + `project_id` scope (never invent legacy Split `workspace_id` values) and resolve `fme_environment` and `fme_traffic_type` IDs via `harness_list` first.

## Decision Table

| Workflow | Module to Read |
|---|---|
| Create flags + safe-default definitions, update targeting/kill/restore, explain one flag across environments, run stale/promotion audits, or archive/delete flags | [modules/flags.md](modules/flags.md) |
| Manage `STANDARD`, `LARGE`, or `RULE_BASED` segments and enforce pre-write flag/experiment dependency gates | [modules/segments.md](modules/segments.md) |
| Select or create FME metrics, manage `FEATURE_FLAG` or `AI_CONFIG` experiments, or reconcile experiment statistical verdicts | [modules/metrics-experiments.md](modules/metrics-experiments.md) |

## Cross-Workflow FME Invariants

1. **Complete pagination (`compact=false`):** Partial pages cannot establish absence, staleness, or experiment/segment safety; never waive incomplete coverage via user acknowledgement.
2. **Configured state vs. live SDK delivery:** Flag definitions and `fme_event_type` `200` responses prove configured state or 30-day project-wide visibility only — never claim live SDK propagation or per-environment event delivery without runtime evidence.
3. **Readback after every write:** Re-fetch mutated `fme_feature_flag`, `fme_feature_flag_definition`, `fme_segment`, `fme_metric`, or `fme_experiment` resources via `harness_get` to verify persisted state before chaining dependent steps.
