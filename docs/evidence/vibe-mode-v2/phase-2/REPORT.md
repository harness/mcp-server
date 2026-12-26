feat: add Vibe Mode first-onboarding workflow

## Description

Adds first-onboarding writes to the Vibe Mode v2 toolset: ZIP app creation, upload preparation/resumption/completion, framework detection and polling, onboarding with initial environment configuration, and publish/security approval decisions. Writes use the existing consolidated MCP tools, operation-specific confirmation, actionable errors, and no-retry policies.

An agent can now create a disposable ZIP app, upload its source, detect the framework, start onboarding with preview/production configuration, follow the run to a gate, and act only after the user approves or rejects. For example:

```text
harness_create(resource_type="vibe_onboarding", params={space_id: "<space_id>", app_id: "<app_id>", source_version_id: "<source_version_id>"}, body={framework: "nextjs", configs: {default: {runtimeConfigs: {LOG_LEVEL: "info"}}}})
```

Verified independently at commit `ddf9005b`: every local check passed, all 13 first-onboarding QA cases passed, and the complete read-only phase-1 regression passed 10/10. The run app and a separate screenshot app were deleted and confirmed absent with HTTP 404.

Review follow-up at commit `aaeede8b`: audit-path resolution is now best-effort, so failed gate space lookups preserve the real error and emit the failed gate audit event instead of returning a misleading `space_id` format error. Confirmation-name lookup retries with `include_all_owners` only after a 404. All 418 focused tests passed, and fixed-mode QA returned the real `scope_not_found` with its hint and request id.

Minor review follow-up at commit `d859fd7c`: onboarding schema and README now state that initial configs are stored only on the first onboarding. Later changes, including corrections after a failed run, must use `vibe_app_config.update` rather than another onboarding create. Public `harness_describe` regression coverage and 145 focused tests passed.

Publication verification at reviewed head `abd63770`: 6,513 tests in 234 files, 111 standards tests, server and MCP Apps typecheck, build, docs check, and diff check all passed. Independent phase review passed; all review findings were addressed.

Full hosted QA report and screenshots: [phase 2 evidence](https://github.com/harness/mcp-server/blob/sd-vibe-v2-qa-evidence/docs/evidence/vibe-mode-v2/phase-2/REPORT.md).

### Latest independent review fixes

Database options remain available for onboarding, config validation is utility-owned, guidance is phase-correct, and invalid sizing examples are removed.

## Type of Change

- [ ] Bug fix
- [x] New feature
- [ ] Refactor
- [ ] Documentation
- [ ] Other

## Breaking changes

No additional breaking change is introduced in this phase. The PR below made the `vibe` toolset opt-in until GA; enable it with `+vibe` in `HARNESS_TOOLSETS`, or use `HARNESS_TOOLSETS=vibe` to load only this toolset. PR 1 contains the full opt-in migration explanation.

## Stack

**2 of 5 — first onboarding.** The PR below provides the scoped Vibe read model, compact responses, diagnostics, log access, and opt-in behavior. This PR adds creation through the first approved publication. Next comes redeploy, rollback, app operations, and removal of the legacy Vibe resources.

## Tests performed

### Local checks

All checks ran independently on a clean tree and in plan order; Vitest pools did not overlap.

| Check | Result |
|---|---|
| `pnpm typecheck` | Pass: server and MCP Apps |
| Focused Vibe Vitest | Pass: 140 tests in 2 files |
| `pnpm test` | Pass: 6,405 tests in 232 files |
| `pnpm standards:check` | Pass: 111 tests in 12 files |
| `pnpm build` | Pass: apps, TypeScript, 3 skills and 15 skill files |
| `pnpm docs:check` | Pass: README up to date; product tree clean |
| QA runner tests | Pass: 10 tests |
| `git diff --check` | Pass |

The focused tests include the review regressions for GET-only framework polling and rejection of unsafe nested integers before any request.

### Live first-onboarding QA

Run `20261223-0515-ddf9005b`, QA environment, commit `ddf9005b`. Every case used the public MCP stdio entry point. CLI, direct API, and credential-free health calls supplied independent comparisons where applicable.

| Case | What was tested | Expected | Actual | Result |
|---|---|---|---|---|
| P2-Q01 | Declined app creation | Zero writes; no new app | Prompt recorded; request guard measured zero writes; CLI app list unchanged | Pass |
| P2-Q02 | App creation | Pending app with initial IDs and exact upload projection | One POST; direct GET and CLI confirmed `PENDING_ONBOARDING`; upload fields matched | Pass |
| P2-Q03 | Unknown `default.swaroop` config block | Local error, zero writes, no onboarding | Exact field error; zero guarded writes; CLI onboarding list unchanged | Pass |
| P2-Q04 | Framework detection before upload | `upload_not_received` with hint; no prompt | One guarded POST returned the expected error and hint without a prompt | Pass |
| P2-Q05 | Prepare while receiving, then resume | One conflict; resume returns the original version | `version_in_progress` once, then one prompted resume for the original `RECEIVING` version | Pass |
| P2-Q06 | Upload, complete, detect and poll | Upload 200; one detection POST; unprompted low writes/polls; `nextjs` | Upload 200; complete/detect each sent one unprompted POST; two unprompted polls; direct summary detected `nextjs` | Pass |
| P2-Q07 | Onboarding with initial configs | Accepted run; config readable per environment | One POST; CLI reads matched default, preview and production values and HPA | Pass |
| P2-Q08 | Second onboarding while active | One immediate 409 and no new run | One 409 in 1.5 seconds; CLI onboarding IDs unchanged | Pass |
| P2-Q09 | Preview and waiting-gate parity | Preview values; get/list/status and CLI agree on `publish` | Preview health matched; all four read paths reported `publish` | Pass |
| P2-Q10 | Decline, then approve publish gate | Decline leaves WAITING; approval reaches SUCCESS | Zero-write decline stayed at `publish`; one approval reached SUCCESS after 15 polls; CLI PUBLISH was SUCCESS | Pass |
| P2-Q11 | Production health | Initial production value and content version 1 | Credential-free health returned `production-initial`, `hello-production`, and content version 1 | Pass |
| P2-Q12 | Repeated and opposite gate decisions | Repeat accepted; opposite returns `approval_already_decided` | Repeated approval succeeded; reject conflicted once; status remained SUCCESS | Pass |
| P2-Q13 | Delete and get | CLI delete followed by 404 | CLI delete completed; bounded direct GET returned 404 | Pass |

The phase-1 regression run `20261223-0526-ddf9005b` also passed all 10 read-only cases on the same commit.

### Assertion negative controls

Temporary QA-script mutations were restored byte-for-byte after proving the assertions and failure cleanup can fail.

| Control | Intended failed assertion | Result |
|---|---|---|
| Compact schema budget | `compact tools/list stays within 22500 bytes` | Pass: failed as intended |
| Declined-create zero-write guard | `write request count is 1` after changing the expectation | Pass: failed as intended |
| Create one-write guard and cleanup | `write request count is 2` after changing the expectation | Pass: failed as intended; created app still deleted and verified 404 |

### Independent evidence-audit notes

Both earlier evidence gaps are closed: guard-level assertions cover exact summary POST/GET counts, and independent source/version reads verify RECEIVING and READY states after resume and complete. The committed unit tests also cover GET-only framework polling and unsafe-integer rejection.

## Screenshots

<details>
<summary>P2-Q02 — App-create confirmation names the app and next steps</summary>

![P2-Q02-1](screens/P2-Q02-1.jpg)
</details>

<details>
<summary>P2-Q02 — Created app, initial IDs and masked upload target</summary>

![P2-Q02-2](screens/P2-Q02-2.jpg)
</details>

<details>
<summary>P2-Q03 — Unknown config block fails locally with an actionable field error</summary>

![P2-Q03](screens/P2-Q03.jpg)
</details>

<details>
<summary>P2-Q04 — Detection before upload returns code, hint and request correlation</summary>

![P2-Q04](screens/P2-Q04.jpg)
</details>

## Checklist

- [x] `pnpm test` passes
- [x] `pnpm typecheck` passes
- [x] `pnpm build` passes
- [x] `pnpm standards:check` passes (architecture guardrails — see `docs/coding-standards.md`)
- [x] `pnpm docs:check` passes
- [x] Agent context cost and discovery (§15): existing compact projections remained within budget; onboarding actions stay on their parent resources
- [x] Auth/credential handling follows §16: signed upload values stay out of prompts and saved evidence; uploads use no Harness credentials
- [x] New code paths checked against §17: scope, no-retry writes, confirmation, falsy values, strict config validation, request/response shapes, and readback exercised

## Coding Standards (registry-driven MCP model)

- [x] No new `server.registerTool()` calls — declarative toolset definitions only
- [x] Cohesive resource taxonomy (§13): writes and gate actions remain on their parent resources
- [x] Toolset registration, `ToolsetName` union, and README filtering table validated by build/docs checks
- [x] `operationPolicy` coverage checked by focused and standards suites; writes do not retry and polling is read-safe
- [x] Shared response extractors used; standards checks passed
- [x] Existing compact projections remain valid; no new list resource was added
- [x] Resource identifiers and scope behavior covered by focused tests and live QA
- [x] No `console.log()` added to `src/`; stdio checks passed
