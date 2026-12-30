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

Run `pnpm build && pnpm skills:baseline` to inspect the bundle and `pnpm standards:check` to enforce the limits. The current four skills have 17 files (`21,207 B`) and `2,580 B` of serialized frontmatter (`harness-platform-conventions` `1,646 B`, `harness-pipelines` `9,803 B`, `harness-fme` `6,671 B`, `harness-chaos` `3,087 B`). The previous integration measured `27,912 B` and `2,953 B` respectively (`harness-fme` `11,297 B`). These are bundle sizes, not model token counts.

## Paired A/B Evaluation Results

Measured over stdio with a local stub Harness API (`off` = discovery disabled, `prev` = `27,912 B` bundle at `727330a5`, `on` = `18,691 B` bundle at `ce3144dc` before trimming `571 B` from unactivated `_shared/*.md` files to the `18,120 B` pre-Chaos bundle used for these historical results; `skills/list` frontmatter was `2,062 B` and all activated `SKILL.md` / `modules/*.md` files were unchanged between the compared revisions). Pipeline runs share pinned schema SHA-256 digests (`v0`: `c0a30110...`, `v1`: `dd1d5f54...`).

### 1. Pipeline Authoring (`mode=compact`, 2 repeats across 24 `v0` + 22 `v1` tasks)

| Suite & Model | Skills | `n` | `all_pass` | `schema_calls/task` | `schema_bytes/task` | `skill_reads/task` | `dual_version_read` | `input_tokens/task` |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| `v0` (`claude-haiku-5-5`) | `off` | `48` | `70.8%` | `2.54` | `277,991 B` | `0.00` | `0.0%` | `185,821` |
| `v0` (`claude-haiku-5-5`) | `prev` | `48` | `81.2%` | `3.44` | `204,362 B` | `0.19` | `0.0%` | `173,504` |
| **`v0` (`claude-haiku-5-5`)** | **`on`** | **`48`** | **`89.6%` (`+18.8 pp`)** | **`3.23`** | **`239,895 B` (`-13.7%`)** | **`0.31`** | **`0.0%`** | **`169,647` (`-8.7%`)** |
| `v0` (`claude-sonnet-5-5`) | `off` | `48` | `97.9%` | `2.92` | `165,854 B` | `0.00` | `0.0%` | `89,831` |
| `v0` (`claude-sonnet-5-5`) | `prev` | `48` | `95.8%` | `0.88` | `59,648 B` | `0.98` | `0.0%` | `37,821` |
| **`v0` (`claude-sonnet-5-5`)** | **`on`** | **`48`** | **`95.8%`** | **`1.12` (`-61.6%`)** | **`89,987 B` (`-45.7%`)** | **`1.38`** | **`0.0%`** | **`53,141` (`-40.8%`)** |
| `v1` (`claude-haiku-5-5`) | `off` | `44` | `100.0%` | `4.80` | `65,493 B` | `0.00` | `0.0%` | `60,021` |
| `v1` (`claude-haiku-5-5`) | `prev` | `44` | `93.2%` | `4.36` | `63,263 B` | `0.18` | `0.0%` | `52,492` |
| **`v1` (`claude-haiku-5-5`)** | **`on`** | **`44`** | **`97.7%`** | **`3.89` (`-19.0%`)** | **`42,230 B` (`-35.5%`)** | **`1.23`** | **`0.0%`** | **`51,120` (`-14.8%`)** |
| `v1` (`claude-sonnet-5-5`) | `off` | `44` | `100.0%` | `5.25` | `56,001 B` | `0.00` | `0.0%` | `49,351` |
| `v1` (`claude-sonnet-5-5`) | `prev` | `44` | `100.0%` | `3.70` | `39,933 B` | `1.27` | `0.0%` | `34,042` |
| **`v1` (`claude-sonnet-5-5`)** | **`on`** | **`44`** | **`100.0%`** | **`2.89` (`-45.0%`)** | **`30,377 B` (`-45.8%`)** | **`1.95`** | **`0.0%`** | **`26,938` (`-45.4%`)** |

**Failure attribution:** Across all 184 `on` runs, `0` failures occurred when a task read `harness-pipelines` (`100.0%` pass rate when activated, `0.0%` dual-dialect reads). All `v1-hard-deploy-stage` and `v1-hard-large` `ServiceV1`/`EnvironmentV1` `items` cases passed (`4/4`); the single Haiku `v1` miss (`v1-group#1`), five Haiku `v0` misses, and two Sonnet `v0` misses (`hard-variables` unquoted `: ` YAML scalar) all had `skill_reads=0`.

### 2. General 60-Task Routing (`evals/schema-profile/run_eval.py`, `claude-haiku-5-5`, `mode=compact`)

| Skills | `cases` | `any_call_correct` | `first_call_correct` | `read_only` false activation | `simple_request` false activation | `unknown_type_error` | `wrong_scope` |
|---|---:|---:|---:|---:|---:|---:|---:|
| `off` | `60` | `98.3%` | `90.0%` | `0.0%` (`0/52`) | `0.0%` (`0/57`) | `0.0%` | `0.0%` |
| `on` | `60` | `98.3%` | `91.7%` | **`0.0%`** (`0/52`) | **`0.0%`** (`0/57`) | `0.0%` | `0.0%` |

`simple_request` (`57/60`) counts all one-call routing tasks outside pipeline execution workflows (`0/60` across the entire suite).

### 3. FME 12-Case Read & Verdict Benchmark (`evals/fme/run_eval.py`)

| Model | Skills | `passed` (`n=12`) | Lookup false activation | Total calls | Total input tokens | Input tokens / pass |
|---|---|---:|---:|---:|---:|---:|
| `claude-sonnet-5-5` | `off` | `5 / 12` (`41.7%`) | `0.0%` (`0/2`) | `78` | `312,188` | `62,438` |
| `claude-sonnet-5-5` | `prev` (`727330a5`) | `10 / 12` (`83.3%`) | `0.0%` (`0/2`) | `74` | `325,610` | `32,561` |
| **`claude-sonnet-5-5`** | **`on` (`6,671 B`)** | **`10 / 12` (`83.3%`, `+41.7 pp`)** | **`0.0%` (`0/2`)** | **`77`** | **`278,988` (`-10.6%`)** | **`27,899` (`-55.3%`)** |
| `claude-haiku-5-5` | `off` | `0 / 12` (`0.0%`) | `0.0%` (`0/2`) | `68` | `314,049` | — |
| `claude-haiku-5-5` | `prev` (`727330a5`) | `0 / 12` (`0.0%`) | `0.0%` (`0/2`) | `84` | `454,251` | — |
| **`claude-haiku-5-5`** | **`on` (`6,671 B`)** | **`4 / 12` (`33.3%`, `+33.3 pp`)** | **`0.0%` (`0/2`)** | **`87`** | **`392,040`** | **`98,010`** |

This 12-case suite uses simulated backend responses for experiment verdicts, incomplete/stale/duplicate evidence, SRM, killed flag behavior, archival blocking, promotion ambiguity, and two lookup controls. Its scores are not comparable to the unavailable historical 12-case run. The `ce3144dc` run above accepted a matching leading verdict token on line 1; `evals/fme/run_eval.py` now enforces exact single-label matching on the first non-empty line. Run `uv run evals/fme/run_eval.py --skills off` and `--skills on` to replay fixture reads without a model; add `--model <model>` for paid evaluation. This tests read workflows, not mutation behavior or general routing.

### 4. Cost per Successful Task & Router Retention

Evaluating by **cost per successful task** (accounting for `skills/list` discovery frontmatter, activated `skill://` bytes, tool/schema calls, input tokens, and wall-clock latency):

| Suite & Model | Skills | Passed | Activated skill bytes/task | Tool calls / pass | Input tokens / pass | Latency / pass |
|---|---|---:|---:|---:|---:|---:|
| `v0` (`claude-haiku-5-5`) | `off` | `34 / 48` | `0 B` | `3.59` | `262,336` | `3.56s` |
| **`v0` (`claude-haiku-5-5`)** | **`on`** | **`43 / 48`** | **`655 B`** | **`3.95`** | **`189,373` (`-27.8%`)** | **`2.91s` (`-18.3%`)** |
| `v0` (`claude-sonnet-5-5`) | `off` | `47 / 48` | `0 B` | `2.98` | `91,742` | `2.06s` |
| **`v0` (`claude-sonnet-5-5`)** | **`on`** | **`46 / 48`** | **`2,995 B`** | **`2.61` (`-12.4%`)** | **`55,451` (`-39.6%`)** | **`1.80s` (`-12.6%`)** |
| `v1` (`claude-haiku-5-5`) | `off` | `44 / 44` | `0 B` | `4.80` | `60,021` | `1.75s` |
| **`v1` (`claude-haiku-5-5`)** | **`on`** | **`43 / 44`** | **`2,735 B`** | **`5.23`** | **`52,309` (`-12.8%`)** | **`1.60s` (`-8.6%`)** |
| `v1` (`claude-sonnet-5-5`) | `off` | `44 / 44` | `0 B` | `5.25` | `49,351` | `2.09s` |
| **`v1` (`claude-sonnet-5-5`)** | **`on`** | **`44 / 44`** | **`4,356 B`** | **`4.84` (`-7.8%`)** | **`26,938` (`-45.4%`)** | **`1.55s` (`-25.8%`)** |
| `FME` (`claude-sonnet-5-5`) | `off` | `5 / 12` | `0 B` | `15.60` | `62,438` | — |
| **`FME` (`claude-sonnet-5-5`)** | **`on`** | **`10 / 12`** | **`~3,900 B`** | **`7.70` (`-50.6%`)** | **`27,899` (`-55.3%`)** | — |

- **Router retention & deduplication:** Across the `184` pipeline `on` runs and `60` general routing runs, `harness-pipelines` activated on `112 / 184` pipeline tasks (`0.0%` false activation on routing), while `harness-platform-conventions` activated on `2 / 184` pipeline tasks (`0 / 60` on routing) and `_shared/{scope-resolution,schema-validation-loop}.md` were opened `0 / 184` times. Single-resource URL/scope/discovery sentences already covered by `server.instructions` were removed from `_shared/*.md`, and bare scoped secret-ID rules for `connector.spec` were added to `harness_describe(resource_type="connector")` so `2025` and `skills=off` clients retain full single-resource fidelity. `MAX_BUNDLED_SKILLS = 6` is a hard ceiling, not a quota; additional domain routers remain gated on measured A/B lift.

### 5. Chaos APM Probe Authoring (`mode=compact`, instructions on, 3 repeats)

Measured over stdio with the local stub Harness API at the working tree based on `3314b48`, using `claude-haiku-5-5` and the selected `create-apm-probe` and `get-chaos-probe` goldens. Each row has 6 runs (2 tasks × 3 repeats).

| Skills | `n` | `any_call_correct` | `create_apm` correct | Calls/task | Input tokens/task | Skill activation | Skill reads/task | Read-only false activation |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `off` | `6` | `66.7%` | `1 / 3` (`33.3%`) | `5.67` | `106,446` | `0.0%` | `0.00` | `0.0%` (`0 / 3`) |
| **`on`** | **`6`** | **`100.0%` (`+33.3 pp`)** | **`3 / 3` (`100.0%`, `+66.7 pp`)** | **`4.00` (`-29.4%`)** | **`86,140` (`-19.1%`)** | **`50.0%` (`3 / 6`)** | **`1.00`** | **`0.0%` (`0 / 3`)** |

Both modes passed all 3 `get-chaos-probe` controls. Every skills-on create run successfully read `harness-chaos/SKILL.md` and `modules/apm-probes.md`; there were no read errors and no skill reads on the lookup controls. The raw `simple_request_false_activation_rate` is `50.0%` only because the generic classifier treats the non-pipeline `create-apm-probe` write task as a simple request. Those 3 activations are the intended APM authoring workflow, not unrelated activation; actual unrelated activation is `0 / 6`.

## Service Ownership, Read-Only Visibility & FME Boundaries

1. **Experiment statistics stay in the FME backend:** `fme_experiment_result` (`list` + `summary`) exposes the service's multiple-comparison-adjusted `metricResultState` (`SUCCESS`, `FAILURE`, `INSUFFICIENT_SAMPLE`, `WAITING_NORMALITY`, `NO_DATA_*`, `FAILED_METRIC`), per-treatment `sampleCounts` / `srmState` (`BALANCED`, `IMBALANCED`, `INSUFFICIENT_DATA`), and `calculatedAt` timestamps. Because FME v4 does not expose a single rolled-up experiment verdict field and `metric-results` / `summary` are fetched separately, agents verify `calculatedAt` parity, `(keyMetrics ∪ supportingMetrics) × comparisons` completeness, `srmState`, and `reviewPeriod` maturity to explain service evidence without recomputing p-values or thresholds.
2. **Read-only sessions (`HARNESS_READ_ONLY=true`):** `requires-write: "true"` intentionally hides write-capable routers (`harness-pipelines`, `harness-fme`, `harness-platform-conventions`, `harness-chaos`) across `skills/list`, `skills/get`, `resources/directory/read`, and `resources/read` (`cacheScope: "private"`), rather than advertising unreachable write steps or adding duplicate read-only routers. Single-resource FME read semantics — killed definitions serving `defaultTreatment`, missing definitions returning `'control'`, active `fme_experiment` runs blocking archival, and `metricResultState`/`srmState`/`calculatedAt` contracts — live directly in `harness_describe` for both read-only and `2025` (`skills=off`) clients.
3. **Segment dependency coverage (service gap, no second engine):** FME v4 enforces `400 hasDependents` on `DELETE /fme/api/v4/segments/{name}` only; it provides no read-only reverse-dependency endpoint for membership edits (`ceil(F/100) + F * ceil(E_def/100)` calls - `1,010+` calls at `1,000` flags before experiments or archived flags). `RULE_BASED` rules and exclusions are readable per definition through `fme_segment_definition` `get` with `params.segment_type=RULE_BASED`, but there is still no cross-definition lookup, so each `RULE_BASED` definition must be read to find references. MCP preserves collection `totalCount` on `fme_feature_flag`, `fme_feature_flag_definition`, `fme_segment`, and `fme_segment_definition` lists and requires stopping when pagination or `RULE_BASED` transitive inspection is incomplete rather than maintaining a client-side dependency engine.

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
