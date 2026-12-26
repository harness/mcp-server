feat: add Vibe redeploy, deployment gates, and app operations

## Description

Adds Vibe Mode v2 redeploy and app operations: new-version and chosen-version deployment, rollback, deployment approval/rejection, pause/resume, scale, subdomain changes, display metadata updates, and deletion. It also removes the legacy `vibe_project` and `vibe_app_lifecycle` resources, their extractors, and the legacy error branch.

An agent can now deploy a source version, choose an existing built version, follow and decide deployment gates, and operate the app through the consolidated MCP tools. For example:

```text
harness_execute(resource_type="vibe_deployment", action="approve", resource_id="<deployment_id>", params={space_id: "<space_id>", app_id: "<app_id>", gate: "publish"})
```

Verified at commit `6ba03316`: all local checks passed. Manual QA passed 15 of 17 cases, including Git-backed deployment and all app operations. Rollback and chosen-version creation returned the documented Vibe deployment-ID conflict. The backend fix is assumed merged for this review; no fresh-app recheck is claimed here, and the retained cases remain the verification path for that fix.

Review follow-up at commit `76ea2dd5`: onboarding and deployment gate paths now close over their own resource type and ID, so supplying both IDs cannot approve the other run's gate. Scale, pause, resume, deploy, and rollback prompts disclose how saved config is consumed, including the ungated scale/pause/resume path. All 427 focused tests passed. Fixed-mode QA proved both gate routes with both IDs present: the deployment stayed waiting until its own approval.

Minor review follow-up at commit `98c327f5`: pause, resume, and scale now disclose their immediate runtime effect; deletion is described as archiving, including omission from version lists; and scale exposes its four-value enum in both body and params discovery. Public `harness_describe` and confirmation-prompt regressions cover the changes.

Publication verification at reviewed head `7b9b99b1`: 6,531 tests in 234 files, 111 standards tests, server and MCP Apps typecheck, build, docs check, and diff check all passed. Independent phase review passed; all review findings were addressed.

Full hosted QA report and screenshots: [phase 3 evidence](https://github.com/harness/mcp-server/blob/sd-vibe-v2-qa-evidence/docs/evidence/vibe-mode-v2/phase-3/REPORT.md).

### Latest independent review fixes

Body-only chosen-version deployment and app patches work, mutation prompts name effective IDs, pause/resume disclose scaling resets, and deployment gates are documented.

## Type of Change

- [ ] Bug fix
- [x] New feature
- [ ] Refactor
- [ ] Documentation
- [ ] Other

## Breaking changes

Removes the legacy `vibe_project` and `vibe_app_lifecycle` resource types and the `/vibe/v1/` error branch. Use `vibe_app`, `vibe_onboarding`, and `vibe_deployment` for current Vibe Mode resources. The 11 consolidated MCP tools and their schemas are unchanged.

## Stack

**3 of 5 — redeploy and app operations.** The PR below provides first onboarding. This phase adds deployment decisions, chosen-version and app lifecycle operations, and legacy removal. Next is environment config; agent guidance remains a separate future task.

## Tests performed

### Local checks

| Check | Result |
|---|---|
| `pnpm typecheck` | Pass: server and MCP Apps |
| Focused Vibe Vitest | Pass: 149 tests in 2 files |
| `pnpm test` | Pass: 6,419 tests in 232 files |
| `pnpm standards:check` | Pass: 111 tests in 12 files |
| `pnpm build` | Pass: apps, TypeScript, 3 skills and 15 skill files |
| `pnpm docs:check` | Pass: README up to date |
| `git diff --check` | Pass |

### Live manual QA

Run `20261223-2218-manual`, QA environment, commit `6ba03316`. Individual MCP JSON-RPC calls and CLI/API readbacks were used instead of the phase E2E runner. Every created app and repository was deleted and final scans were clean.

| Case | What was tested | Expected | Actual | Result |
|---|---|---|---|---|
| P3-LEGACY | Legacy registration, describe, and search | Legacy types absent | Neither legacy type was registered, described, or searchable | Pass |
| P3-Q01 | Initial onboarding and v2 deployment | READY v2 and `NEW_VERSION` gate | v2 uploaded READY and one deployment reached its gate | Pass |
| P3-Q02 | Duplicate deploy while waiting | One immediate 409; no new deployment | `deploy_in_progress`; deployment IDs unchanged | Pass |
| P3-Q03 | Reject v2 | FAILED; production stays v1 | v2 rejected and production health stayed v1 | Pass |
| P3-Q04 | Deploy and approve v3 | Production v3 | v3 reached SUCCESS and served content version 3 | Pass |
| P3-Q05 | Redeploy latest | `started:false`; no new deployment | Existing successful v3 deployment returned | Pass |
| P3-Q06 | Rollback and approve | Production restored to v1 | One rollback call returned HTTP 409 `conflict`; no retry | **Fail — recheck required** |
| P3-Q07 | Chosen-version create and approve | Chosen built version deploys | Explicit create returned the same generic conflict | **Fail — recheck required** |
| P3-Q08 | Pause and repeated pause | STOPPED; `app_already_in_state` | Pause completed; repeated pause returned the expected conflict | Pass |
| P3-Q09 | Deploy while paused | `app_paused`; no deployment | Expected error; deployment IDs unchanged | Pass |
| P3-Q10 | Resume and health | ACTIVE and healthy v3 | Resume completed and production v3 health passed | Pass |
| P3-Q11 | Scale SMALL and XLARGE | SMALL succeeds; XLARGE rejected | SMALL succeeded; XLARGE returned `size_exceeds_max` | Pass |
| P3-Q12 | Rename and clear description | MCP and CLI readback | Both fields matched through MCP and CLI | Pass |
| P3-Q13 | Valid and invalid subdomain | New URLs serve; invalid input local | New URLs served v3; `Bad` rejected locally | Pass |
| P3-Q14 | Delete decline and accept | App remains, then 404 | Decline preserved the app; accepted delete returned 404 | Pass |
| P3-Q15 | Git HEAD commit deploy | New commit served with matching SHA | Git-2 served with the verified live commit SHA | Pass |
| P3-Q16 | Git ZIP and explicit-version mismatch | `source_type_mismatch` for both | Both calls returned the expected error and added no deployment | Pass |

### Backend verification note

The two failures use `DEPLOY_VERSION` and are consistent with the documented Vibe backend deployment-ID collision. A later environment-config apply succeeded as `DEPLOY_VERSION`, but that is not direct proof for rollback or chosen-version creation. The backend fix is assumed merged for this review; the retained P3-Q06 and P3-Q07 cases should be rerun to verify it rather than treating this text as a new live-QA result.

## Screenshots

Supplementary MCP Inspector run `20261226-1131-screens`. The images below are QA captures; identifiers, URLs, and request arguments remain visible for review, while email addresses and signed query values are masked. The [complete 31-image evidence index](screens/) also covers upload, framework detection, approvals, pause/resume, subdomain changes, metadata updates, and legacy-resource removal.

### Create confirmation

![Vibe app create confirmation](screens/P3-Q01-create-confirm.jpg)

### Redeploy completed successfully

![Vibe v2 redeploy completed successfully](screens/P3-Q02-live.jpg)

### Publish gate rejection

![Vibe publish gate rejected the deployment](screens/P3-Q05-rejected.jpg)

### Scale operation

![Vibe app scaled to MEDIUM](screens/P3-Q10-scale-result.jpg)

### Delete confirmation and result

![Vibe app delete confirmation](screens/P3-Q13-delete-confirm.jpg)

![Vibe app deleted](screens/P3-Q13-delete-result.jpg)

The known rollback failure is retained in the QA evidence set as `P3-Q06-rollback-result.jpg`; it is not presented as a passing result.

## Checklist

- [x] `pnpm test` passes
- [x] `pnpm typecheck` passes
- [x] `pnpm build` passes
- [x] `pnpm standards:check` passes (architecture guardrails — see `docs/coding-standards.md`)
- [x] `pnpm docs:check` passes
- [x] Agent context cost and discovery (§15): compact projections remain in place and operations stay on parent resources
- [x] Auth/credential handling follows §16: signed links stay out of audit and debug output
- [x] New code paths checked against §17: scope, no-retry writes, confirmations, falsy values, and request/response shapes covered

## Coding Standards (registry-driven MCP model)

- [x] No new `server.registerTool()` calls — declarative toolset definitions only
- [x] Cohesive resource taxonomy (§13): actions remain on their parent resources
- [x] Toolset registration, `ToolsetName` union, and README filtering table validated by build/docs checks
- [x] `operationPolicy` coverage checked by focused and standards suites; writes do not retry
- [x] Shared response extractors used; standards checks passed
- [x] Existing compact projections remain valid; no new list resource was added
- [x] Resource identifiers and scope behavior covered by focused tests and live QA
- [x] No `console.log()` added to `src/`; stdio checks passed
