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

Run `pnpm build && pnpm skills:baseline` to inspect the bundle and `pnpm standards:check` to enforce the limits. The three skills have 15 files (`18,691 B`) and `2,062 B` of serialized frontmatter (`harness-platform-conventions` `2,084 B`, `harness-pipelines` `10,241 B`, `harness-fme` `6,366 B`). The previous integration measured `27,912 B` and `2,953 B` respectively (`harness-fme` `11,297 B`). These are bundle sizes, not model token counts.

## Paired A/B Evaluation Results

Measured over stdio with a local stub Harness API (`off` = discovery disabled, `prev` = `27,912 B` bundle at `727330a5`, `on` = current `18,691 B` bundle). Pipeline runs share pinned schema SHA-256 digests (`v0`: `c0a30110...`, `v1`: `dd1d5f54...`).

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
| **`claude-sonnet-5-5`** | **`on` (`6,366 B`)** | **`10 / 12` (`83.3%`, `+41.7 pp`)** | **`0.0%` (`0/2`)** | **`77`** | **`278,988` (`-10.6%`)** | **`27,899` (`-55.3%`)** |
| `claude-haiku-5-5` | `off` | `0 / 12` (`0.0%`) | `0.0%` (`0/2`) | `68` | `314,049` | — |
| `claude-haiku-5-5` | `prev` (`727330a5`) | `0 / 12` (`0.0%`) | `0.0%` (`0/2`) | `84` | `454,251` | — |
| **`claude-haiku-5-5`** | **`on` (`6,366 B`)** | **`4 / 12` (`33.3%`, `+33.3 pp`)** | **`0.0%` (`0/2`)** | **`87`** | **`392,040`** | **`98,010`** |

This 12-case suite uses simulated backend responses for experiment verdicts, incomplete/stale/duplicate evidence, SRM, killed flag behavior, archival blocking, promotion ambiguity, and two lookup controls. Its scores are not comparable to the unavailable historical 12-case run. Run `uv run evals/fme/run_eval.py --skills off` and `--skills on` to replay fixture reads without a model; add `--model <model>` for paid evaluation. This tests read workflows, not mutation behavior or general routing.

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
