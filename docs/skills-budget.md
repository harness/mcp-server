# MCP Skills Budget and Evaluation

`io.modelcontextprotocol/skills` (SEP-2640) ships minimal, eval-earned domain-router skills alongside the 11 consolidated MCP tools. Like `tools/list` (`docs/schema-budget.md`), `skills/list` is strictly budgeted so skill discovery never degrades routing or inflates baseline context.

## Budgets (`src/skills/types.ts`)

| Dimension | Limit | Enforced By |
|---|---:|---|
| Discoverable `SKILL.md` routers | `<= 20` | `tests/coding-standards/skills-contract.test.ts` (`L1_BUDGET`) |
| Total `skills/list` serialized frontmatter | `<= 8,192 B` | `tests/coding-standards/skills-contract.test.ts` (`L1_BUDGET`) |
| Single file inside a skill | `<= 100,000 B` | `tests/coding-standards/skills-contract.test.ts` (`L1_BUDGET`) |
| Total bytes across one skill | `<= 350,000 B` | `tests/coding-standards/skills-contract.test.ts` (`L1_BUDGET`) |
| Files per skill manifest | `<= 50` | `tests/coding-standards/skills-contract.test.ts` (`L1_BUDGET`) |
| `tools/list` compact schema overhead | `0 B` | `tests/tools/schema-profile.test.ts` |

Run `pnpm build && pnpm skills:baseline` to inspect current counts and byte totals.

## Full-Suite A/B Benchmark (`harness-pipelines`)

### 1. Pipeline Authoring (`evals/pipeline-authoring/run_eval.py`, `mode=compact`, `--repeats 2`)

| Suite & Model | Skills | `n` | `all_pass` | `schema_calls/task` | `schema_bytes/task` | `skill_reads/task` | `dual_version_read` | `input_tokens/task` |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| `v0` (`claude-haiku-5-5`, hard baseline) | `off` | `48` | `79.2%` | `3.62` | `428,080 B` | `0.00` | `0.0%` | `319,015` |
| `v0` (`claude-haiku-5-5`, synced baseline) | `off` | `48` | `75.0%` | `2.96` | `244,984 B` | `0.00` | `0.0%` | `208,733` |
| **`v0` (`claude-haiku-5-5`, with `harness-pipelines`)** | **`on`** | **`48`** | **`97.9%`** | **`2.42`** | **`132,569 B` (`-45.9%`)** | **`1.54`** | **`0.0%`** | **`94,657` (`-54.7%`)** |
| `v1` (`claude-sonnet-5-5`, hard baseline) | `off` | `44` | `90.9%` | `5.30` | `62,088 B` | `0.00` | `0.0%` | `49,650` |
| `v1` (`claude-sonnet-5-5`, synced baseline) | `off` | `44` | `100.0%` | `5.57` | `57,728 B` | `0.00` | `0.0%` | `62,998` |
| **`v1` (`claude-sonnet-5-5`, with `harness-pipelines`)** | **`on`** | **`44`** | **`100.0%`** | **`2.50` (`-55.1%`)** | **`22,489 B` (`-61.0%`)** | **`2.00`** | **`0.0%`** | **`23,707` (`-62.4%`)** |

### 2. General 60-Task Routing (`evals/schema-profile/run_eval.py`, `claude-haiku-5-5`, `mode=compact`)

| Skills | `cases` | `any_call_correct` | `first_call_correct` | `false_skill_activation` | `unknown_type_error` | `wrong_scope` |
|---|---:|---:|---:|---:|---:|---:|
| `off` (`2025` clients) | `60` | `98.3%` | `88.3%` | `0.0%` | `0.0%` | `0.0%` |
| `on` (`2026` SEP-2640 clients) | `60` | `98.3%` | `91.7%` | **`0.0%`** (`0/60`) | `0.0%` | `0.0%` |
