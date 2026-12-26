feat: add Vibe environment config get, update, and apply

## Description

Adds environment configuration for an app's primary workload: get one environment or all three, merge and save changes with revision handling, and apply saved config through the live workload version. Update performs its read/merge/PUT cycle inside preflight and re-reads and re-merges only once on `stale_version`; update and apply require separate confirmations.

Agents can now manage `default`, `preview`, and `production` runtime variables, secret references, and app configs with deep-merge, replacement, and unset semantics. For example:

```text
harness_update(resource_type="vibe_app_config", resource_id="<app_id>", params={space_id: "<space_id>", env: "production"}, body={runtimeConfigs: {LOG_LEVEL: "debug"}, unset: ["REMOVE_ME"]})
harness_execute(resource_type="vibe_app_config", action="apply", resource_id="<app_id>", params={space_id: "<space_id>"})
```

Verified at final commit `6460e8ae`: all local checks passed and manual QA passed all 10 cases, including a correctly gated fresh-app security approval. The get-all output-envelope fix was separately committed and verified through real MCP output validation.

Review follow-up at commit `af228cc4`: config-update prompts, response guidance, resource text, and README now explain that apply is not the only release path—deploy and rollback use saved config with gates, while scale, pause, and resume apply it without an approval gate. The earlier fixed stack passed 450 focused tests and live QA confirmed the warning is shown while the backend's intended scale behavior remains unchanged.

Publication verification at reviewed head `b6537966`: 6,561 tests in 234 files, 111 standards tests, server and MCP Apps typecheck, build, docs check, and diff check all passed. Independent phase review passed; all review findings were addressed.

Full hosted QA report and screenshots: [phase 4 evidence](https://github.com/harness/mcp-server/blob/sd-vibe-v2-qa-evidence/docs/evidence/vibe-mode-v2/phase-4/REPORT.md).

### Latest independent review fixes

Secret unset, null rejection, legacy-size migration and config patches are fixed; confirmations show stored evidence and fail closed when it cannot be loaded.

## Type of Change

- [ ] Bug fix
- [x] New feature
- [ ] Refactor
- [ ] Documentation
- [ ] Other

## Breaking changes

No additional breaking change is introduced in this phase. The PR below removes the legacy Vibe resource types; enable the current `vibe` toolset with `+vibe` in `HARNESS_TOOLSETS`, or use `HARNESS_TOOLSETS=vibe` to load only this toolset.

## Stack

**4 of 5 — environment config.** The PR below provides redeploy, deployment decisions, and app operations. This phase adds saved environment config and separate apply behavior. Agent guidance and its evaluation remain a separate future task.

## Tests performed

### Local checks

| Check | Result |
|---|---|
| `pnpm typecheck` | Pass: server and MCP Apps |
| Affected tests | Pass: 450 tests in 3 files |
| `pnpm test` | Pass: 6,445 tests in 232 files |
| `pnpm standards:check` | Pass: 111 tests in 12 files |
| `pnpm build` | Pass: apps, TypeScript, 3 skills and 15 skill files |
| `pnpm docs:check` | Pass: README up to date |
| `git diff --check` | Pass |

Focused coverage includes deep merge and unset behavior, local validation, unsafe integers in input and stored config, one `stale_version` retry and second-failure behavior, exactly one PUT on 503, live-version pagination, no-live-version rejection, and separate update/apply confirmations.

### Live manual QA

Main run `20261224-0118-manual` and corrected security recheck `20261226-0941-security-gate-correct`, QA environment, final commit `6460e8ae`. Individual MCP calls, CLI readbacks, and direct API checks were used instead of the phase E2E runner.

| Case | What was tested | Expected | Actual | Result |
|---|---|---|---|---|
| P4-Q01 | Get all and one environment | Initial values and revisions | All three and default returned mappings, revisions, and workload ID | Pass |
| P4-Q02 | Unknown block and appConfig key | Local errors; revision unchanged | Both failed locally; revision stayed 0 | Pass |
| P4-Q03 | Missing secret reference | `secret_not_found`; revision unchanged | Expected error; revision stayed 0 | Pass |
| P4-Q04 | Default variables and one HPA field | Revision +1; other keys unchanged | Revision 1; keys and `VIBE_SAT_SECRET` preserved; CLI matched | Pass |
| P4-Q05 | Health before apply | Old values still served | Production returned original values | Pass |
| P4-Q06 | Apply decline and accept | No deployment, then one `DEPLOY_VERSION` | Decline created none; accept created one | Pass |
| P4-Q07 | Approve and production health | New inherited values | Apply approved and inherited `LOG_LEVEL` became debug; production overrides stayed unchanged | Pass |
| P4-Q08 | Unset production, apply, approve | Unset in production, present in preview | Production returned `unset`; preview returned `present` | Pass |
| P4-Q09 | Security gate | Wrong gate rejected; right gate continues | Corrected run waited for PREVIEW SUCCESS and PUBLISH_GATE WAITING; security and publish approvals reached SUCCESS | Pass |
| P4-Q10 | Delete and get | 404 | Delete returned direct 404; repository cleanup and final scans passed | Pass |

The first P4-Q09 attempt approved while PREVIEW was still ACTIVE and correctly returned `approval_not_pending`; it was not classified as a backend defect. The corrected fresh-app sequence passed after the engine gate opened.

## Screenshots

Supplementary MCP Inspector run `20261226-1200-screens`. The images below are QA captures; identifiers, URLs, and request arguments remain visible for review, while email addresses and signed query values are masked. The [complete 20-image evidence index](screens/) also covers the initial read, default merge, unset, update/apply confirmations, publish gate, and cleanup.

### Default configuration merged and saved

![Vibe default runtime configuration updated](screens/P4-Q02-default-updated.jpg)

### Preview-only override and unset

![Vibe preview configuration override and unset](screens/P4-Q04-preview-result.jpg)

### Apply started

![Vibe saved configuration apply started](screens/P4-Q07-apply-started.jpg)

### Publish approval and deployment success

![Vibe configuration publish approval](screens/P4-Q08-approve-confirm.jpg)

![Vibe configuration deployment succeeded](screens/P4-Q08-apply-success.jpg)

### Applied configuration readback

![Vibe deployed configuration verified](screens/P4-Q09-final-config.jpg)

The fresh-app update, apply, approval, deployment, readback, and deletion sequence passed. The reused-app apply conflict remains visible in the full evidence set and is not presented as a passing result.

## Checklist

- [x] `pnpm test` passes
- [x] `pnpm typecheck` passes
- [x] `pnpm build` passes
- [x] `pnpm standards:check` passes (architecture guardrails — see `docs/coding-standards.md`)
- [x] `pnpm docs:check` passes
- [x] Agent context cost and discovery (§15): config responses project only useful fields, and get-all uses a schema-compatible object envelope
- [x] Auth/credential handling follows §16: secret references, never secret values, are accepted and returned
- [x] New code paths checked against §17: scope, revisions, falsy/null values, confirmation, no-retry writes, and request/response shapes covered

## Coding Standards (registry-driven MCP model)

- [x] No new `server.registerTool()` calls — declarative toolset definitions only
- [x] Cohesive resource taxonomy (§13): config is a cohesive app resource; apply reuses the deployment action path without duplicate static registration
- [x] Toolset registration, `ToolsetName` union, and README filtering table validated by build/docs checks
- [x] `operationPolicy` coverage checked by focused and standards suites; update PUT explicitly uses `do_not_retry`
- [x] Shared response extractors used; standards checks passed
- [x] No new list resource was added; existing compact projections remain valid
- [x] Resource identifiers and scope behavior covered by focused tests and live QA
- [x] No `console.log()` added to `src/`; stdio checks passed
