# MCP Skills Budget and Evaluation

[Spec 012](../specs/012-skills-over-mcp.md) explains when a workflow merits a skill. Discovery, activation and package size are different costs. Discovery includes frontmatter and manifest metadata. Activation costs depend on which files the host reads. Bundled bytes count each copy of a shared reference, even when no client reads it.

## Budgets (`src/skills/types.ts`)

| Dimension | Limit | Enforced By |
|---|---:|---|
| Bundled `SKILL.md` routers | `<= 6` (hard ceiling `20`) | `tests/coding-standards/skills-contract.test.ts` |
| Materialized catalog | `< 30,000 B` | `L1_BUDGET` |
| Each `modules/` file | `<= 3,000 B` | `L1_BUDGET` |
| Total `skills/list` serialized frontmatter | `<= 8,192 B` | `tests/coding-standards/skills-contract.test.ts` (`L1_BUDGET`) |
| Single file inside a skill | `<= 100,000 B` | `tests/coding-standards/skills-contract.test.ts` (`L1_BUDGET`) |
| Total bytes across one skill | `<= 350,000 B` | `tests/coding-standards/skills-contract.test.ts` (`L1_BUDGET`) |
| Files per skill manifest | `<= 50` | `tests/coding-standards/skills-contract.test.ts` (`L1_BUDGET`) |
| `tools/list` compact schema overhead | `0 B` | `tests/tools/schema-profile.test.ts` |

Run `pnpm build && pnpm skills:baseline` to inspect the bundle and `pnpm standards:check` to enforce the limits. The three skills have 15 files (17,984 B) and 1,969 B of serialized frontmatter. The previous integration measured 27,912 B and 2,953 B respectively. FME went from 11,297 B to 5,659 B. These are bundle sizes, not model token counts.

## Historical A/B results

These are measurements of the original domain candidates, not fresh model runs on the integrated bundle. The host simulated progressive reads over stdio with a stub Harness API. `off` and `on` denote discovery settings, not a comparison of different protocol implementations.

### 1. Pipeline Authoring (`mode=compact`, 2 repeats across 24 `v0` + 22 `v1` tasks)

| Suite & Model | Skills | `n` | `all_pass` | `schema_calls/task` | `schema_bytes/task` | `skill_reads/task` | `dual_version_read` | `input_tokens/task` |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| `v0` (`claude-haiku-5-5`, hard baseline) | `off` | `48` | `79.2%` | `3.62` | `428,080 B` | `0.00` | `0.0%` | `319,015` |
| `v0` (`claude-haiku-5-5`, synced baseline) | `off` | `48` | `75.0%` | `2.96` | `244,984 B` | `0.00` | `0.0%` | `208,733` |
| **`v0` (`claude-haiku-5-5`, with `harness-pipelines`)** | **`on`** | **`48`** | **`97.9%`** | **`2.42`** | **`132,569 B` (`-45.9%`)** | **`1.54`** | **`0.0%`** | **`94,657` (`-54.7%`)** |
| `v1` (`claude-sonnet-5-5`, hard baseline) | `off` | `44` | `90.9%` | `5.30` | `62,088 B` | `0.00` | `0.0%` | `49,650` |
| `v1` (`claude-sonnet-5-5`, synced baseline) | `off` | `44` | `100.0%` | `5.57` | `57,728 B` | `0.00` | `0.0%` | `62,998` |
| **`v1` (`claude-sonnet-5-5`, with `harness-pipelines`)** | **`on`** | **`44`** | **`100.0%`** | **`2.50` (`-55.1%`)** | **`22,489 B` (`-61.0%`)** | **`2.00`** | **`0.0%`** | **`23,707` (`-62.4%`)** |
| `v1` (`claude-haiku-5-5`, synced baseline) | `off` | `44` | `100.0%` | `5.16` | `74,069 B` | `0.00` | `0.0%` | `78,248` |
| `v1` (`claude-haiku-5-5`, with `harness-pipelines`) | `on` | `44` | `93.2%` | `4.25` | `46,433 B` | `0.89` | `0.0%` | `49,315` |

**Regression:** Haiku v1 fell from 44/44 to 41/44. Three outputs used an invalid service shape on `v1-hard-deploy-stage` (both repeats) and `v1-hard-large`. Two of these attempts read no skill. This does not establish causation. The bundled `ServiceV1` and `EnvironmentV1` definitions now follow [the upstream contract](https://github.com/harness/harness-schema/blob/d5121f5c90571798c04f394d375ff2b9e194f135/v1/pipeline.json): use `service.items` and, for named environments, `environment.items`. Re-scoring saved outputs preserved the scores. A new paired run is needed to measure the effect of the corrected guidance.

### 2. General 60-Task Routing (`evals/schema-profile/run_eval.py`, `claude-haiku-5-5`, `mode=compact`)

| Skills | `cases` | `any_call_correct` | `first_call_correct` | `false_skill_activation` | `unknown_type_error` | `wrong_scope` |
|---|---:|---:|---:|---:|---:|---:|
| `off` | `60` | `98.3%` | `88.3%` | `0.0%` | `0.0%` | `0.0%` |
| `on` | `60` | `98.3%` | `91.7%` | **`0.0%`** (`0/52` read-only) | `0.0%` | `0.0%` |

The routing runner uses read-only tasks as a proxy for simple requests, not a direct count of all one-call tasks.

### 3. FME workflows

The reported 12-case Haiku comparison improved from 4/12 to 9/12 (+41.7 percentage points), with 38.3% fewer input tokens and 48.0% fewer tool calls. This small domain sample is not a general routing score. The original cases are not available here. The following **new** 12-case benchmark uses simulated backend responses for experiment verdicts, incomplete evidence, flag behavior, archival, ambiguity and two simple lookup controls. Its scores are not comparable to the historical run.

Run `uv run evals/fme/run_eval.py --skills off` and repeat with `--skills on` to replay the fixture reads without a model. Add `--model claude-haiku-5-5` for paid evaluation. Compare skills off, the previous bundle on (`--build /path/to/previous/build/index.js`), and the proposed bundle on, using the same model. Record both build revisions. Each scored case requires the expected label, all required evidence and no tool errors. Compare input tokens, calls including skill reads, latency and unnecessary activation on lookup controls. This tests read workflows, not mutation behavior or general routing.

## Reproducing pipeline authoring

Build first, install `uv`, and configure the model provider for the requested model IDs. Model runs incur usage charges. The runner launches the built server with a local API stub, offers schema and description tools plus optional skill reads, and validates YAML, expected step types and semantic references against the same build. It records the schema SHA-256 in each summary. Compare runs only with the same schema digest and task set.

```bash
pnpm build
# Both dialects and both models, discovery off and on, two repeats each
bash evals/pipeline-authoring/run_all.sh paired compact
# Offline re-score of saved responses (no model calls)
uv run evals/pipeline-authoring/rescore.py evals/pipeline-authoring/results/*_paired_skills-*.json
```

The `results/` directory is ignored. Share aggregate metrics and the build revision rather than raw responses. Historical schema sizes counted characters; the runner now counts UTF-8 bytes.

## Downstream contract checks

After `pnpm build`, run `pnpm registry:manifest --out <manifest>` to write a snapshot or `pnpm registry:manifest --check --out <manifest>` to compare it without writing. `--export-skills <dir>` replaces a dedicated output directory and cannot be combined with `--check`. The manifest derives tool names from registration. For each resource, check `requiredListFilters` and the declared `operationContracts` / `actionContracts` for required parameters, body fields and policy. A true `destructiveWhen` parameter raises the base risk to destructive. This metadata does not encode arbitrary router or backend validation. Verify default-branch and published package contents before updating downstream installations.
