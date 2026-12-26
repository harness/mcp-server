feat: add Vibe Mode v2 read resources and make the vibe toolset opt-in

## Description

Adds the opt-in Vibe read model: scoped space resolution, app, onboarding and deployment reads, compact list projections, run status/log actions, actionable service errors, and signed-link redaction in debug logs. The existing consolidated MCP tool surface remains in place.

An agent can now find a Vibe app, read its versions, environments, onboardings and deployments, follow a run's stages, see when one waits for approval, and read its logs. For example:

```text
harness_execute(resource_type="vibe_onboarding", action="status", resource_id="<onboarding_id>", params={space_id: "<space_id>", app_id: "<app_id>"})
```

Verified independently at commit `94c8be24`: all local checks passed, all 10 read-only QA cases passed against the QA environment, and every case was illustrated through MCP Inspector. No QA resource was created, updated or deleted.

Review follow-up at commit `2f6bbb7f`: `vibe_app.get` now maps `include_all_owners` to the backend's `includeOwnedByAll` parameter and exposes it through `harness_describe`, so all-owner list and get use the same visibility contract. The exact-query regression and all 373 focused tests passed. A differently owned live QA app was unavailable because the only QA identity owns every listed app, so this specific cross-owner scenario is unit-verified rather than claimed as live-verified.

Minor review follow-up at commit `f6b6642c`: `PENDING_ONBOARDING` is no longer advertised as a supported app-list status filter, and the list description explains that un-onboarded apps can be omitted so callers retain the ID returned by create. Public `harness_describe` regressions cover both changes.

Publication verification at reviewed head `a1855aed`: 6,466 tests in 234 files, 111 standards tests, server and MCP Apps typecheck, build, docs check, and diff check all passed. Independent phase review passed; all review findings were addressed.

Full hosted QA report and screenshots: [phase 1 evidence](https://github.com/harness/mcp-server/blob/sd-vibe-v2-qa-evidence/docs/evidence/vibe-mode-v2/phase-1/REPORT.md).

### Latest independent review fixes

Compact space lists retain project/scope, app get omits placeholder version metadata, and log archive limits are covered through public handlers.

## Type of Change

- [ ] Bug fix
- [x] New feature
- [ ] Refactor
- [ ] Documentation
- [ ] Other

## Breaking changes

The `vibe` toolset was enabled by default and is now opt-in. To keep using it, including the existing `vibe_project` and `vibe_app_lifecycle` resources, add `+vibe` to `HARNESS_TOOLSETS`, or use `HARNESS_TOOLSETS=vibe` to load only this toolset. The 11 consolidated tool names remain unchanged; full-mode schema metadata and generated resource counts reflect the new opt-in Vibe resources.

## Stack

**1 of 5 — read model.** This phase provides the scoped read foundation, compact responses, onboarding/deployment observability, log access, diagnostics and read-only safety. Next is first onboarding: create/upload, framework detection, configuration and approval gates.

## Tests performed

### Local checks

| Check | Result |
|---|---|
| `pnpm typecheck` | Pass: server and MCP Apps |
| Focused Vibe Vitest | Pass: 98 tests in 2 files |
| `pnpm test` | Pass: 6,363 tests in 232 files |
| `pnpm standards:check` | Pass: 111 tests in 12 files |
| `pnpm build` | Pass: apps, TypeScript and 3 skills |
| `pnpm docs:generate` | Pass: README already up to date |
| `pnpm docs:check` | Pass: README up to date; product tree clean |
| QA runner tests | Pass: 9 of 9 after the final evidence-helper edit |

### Live read-only QA

Run `20261223-0309-94c8be24`, QA environment, commit `94c8be24`. Each case used the public MCP stdio entry point and independent CLI or direct-API comparisons where applicable.

| Case | What was tested | Expected | Actual | Result |
|---|---|---|---|---|
| P1-Q01 | Compact tool schema with Vibe enabled | At most 22,500 B total and 3,800 B per tool | 22,375 B total; 23,860 B on wire; largest 3,561 B | Pass |
| P1-Q02 | Space list and scope resolution | One ACTIVE configured space with the same ID both ways | One ACTIVE space; explicit and resolved IDs matched | Pass |
| P1-Q03 | Missing scope | Actionable local error; no arbitrary space selected | Org/project and space guidance returned; no space selected | Pass |
| P1-Q04 | Paginated app list and app get | CLI parity; protected apps readable; compact item below 1,024 B | 3 apps over 3 one-item pages; maximum compact item 493 B | Pass |
| P1-Q05 | Versions and environments | CLI field parity; PREVIEW and PRODUCTION present | 3 versions and 2 environments matched over one-item pages | Pass |
| P1-Q06 | Deployment list/get/status | CLI parity; empty list remains `[]`; get/list omit gate-only status | 3-row and empty lists matched; all parity checks passed | Pass |
| P1-Q07 | Onboarding list/get/status | CLI parity and five ordered stages | All reads matched; stage order remained correct | Pass |
| P1-Q08 | BUILD logs and log download | Last 200 lines; working signed link; signed query absent from evidence | 694 lines truncated to 200; download returned HTTP 206; query redacted | Pass |
| P1-Q09 | Malformed and unknown inputs | Local malformed-ID error; rich 404 tool errors with diagnostics | Local failure and both rich 404s verified | Pass |
| P1-Q10 | Write attempt in read-only mode | Blocked with zero HTTP requests and no resource change | Zero requests; independent before/after GETs identical | Pass |

### Assertion negative controls

Temporary mutations were restored exactly after proving the assertions can fail.

| Control | Intended failed assertion | Result |
|---|---|---|
| Compact schema budget | `compact tools/list stays within 22500 bytes` | Pass: failed as intended |
| Version ID list parity | `versions id lists match` | Pass: failed as intended |
| BUILD log truncation | `MCP truncates to exactly 200 lines` | Pass: failed as intended |
| Read-only zero-request guard | `read-only write emitted no HTTP request` | Pass: failed as intended |

No product failure or blocked case was found. No live waiting deployment was available, so waiting-gate variants remain unit-tested rather than live-observed.

## Screenshots

<details>
<summary>P1-Q01 — Compact tools/list response</summary>

![P1-Q01](screens/P1-Q01.jpg)
</details>

<details>
<summary>P1-Q02 — ACTIVE space discovery</summary>

![P1-Q02-1](screens/P1-Q02-1.jpg)
</details>

<details>
<summary>P1-Q02 — Apps discovered through the resolved space</summary>

![P1-Q02-2](screens/P1-Q02-2.jpg)
</details>

<details>
<summary>P1-Q03 — Actionable missing-scope error</summary>

![P1-Q03](screens/P1-Q03.jpg)
</details>

<details>
<summary>P1-Q04 — Compact app list</summary>

![P1-Q04-1](screens/P1-Q04-1.jpg)
</details>

<details>
<summary>P1-Q04 — Full app get</summary>

![P1-Q04-2](screens/P1-Q04-2.jpg)
</details>

<details>
<summary>P1-Q05 — App versions</summary>

![P1-Q05-1](screens/P1-Q05-1.jpg)
</details>

<details>
<summary>P1-Q05 — Preview and production environments</summary>

![P1-Q05-2](screens/P1-Q05-2.jpg)
</details>

<details>
<summary>P1-Q06 — Non-empty deployment list</summary>

![P1-Q06-1](screens/P1-Q06-1.jpg)
</details>

<details>
<summary>P1-Q06 — Empty deployment list</summary>

![P1-Q06-2](screens/P1-Q06-2.jpg)
</details>

<details>
<summary>P1-Q07 — Onboarding list</summary>

![P1-Q07-1](screens/P1-Q07-1.jpg)
</details>

<details>
<summary>P1-Q07 — Onboarding get</summary>

![P1-Q07-2](screens/P1-Q07-2.jpg)
</details>

<details>
<summary>P1-Q07 — Five ordered onboarding stages</summary>

![P1-Q07-3](screens/P1-Q07-3.jpg)
</details>

<details>
<summary>P1-Q08 — Truncated BUILD logs</summary>

![P1-Q08-1](screens/P1-Q08-1.jpg)
</details>

<details>
<summary>P1-Q08 — Redacted log-download response</summary>

![P1-Q08-2](screens/P1-Q08-2.jpg)
</details>

<details>
<summary>P1-Q09 — Local malformed-ID failure</summary>

![P1-Q09-1](screens/P1-Q09-1.jpg)
</details>

<details>
<summary>P1-Q09 — Unknown app diagnostic</summary>

![P1-Q09-2](screens/P1-Q09-2.jpg)
</details>

<details>
<summary>P1-Q09 — Unknown-stage diagnostic</summary>

![P1-Q09-3](screens/P1-Q09-3.jpg)
</details>

<details>
<summary>P1-Q10 — Read-only write rejection</summary>

![P1-Q10](screens/P1-Q10.jpg)
</details>

## Checklist

- [x] `pnpm test` passes
- [x] `pnpm typecheck` passes
- [x] `pnpm build` passes
- [x] `pnpm standards:check` passes (architecture guardrails — see `docs/coding-standards.md`)
- [x] `pnpm docs:check` passes
- [x] Agent context cost and discovery (§15): compact app items were at most 493 B in live QA; pagination, filters, summary and get operations provide discovery without bulky list fields
- [x] Auth/credential changes follow §16: credential and signed-query redaction exercised; no token contents saved in evidence
- [x] New code paths checked against §17: scope, pagination, falsy values, error shapes, read-only gating and request/response parity exercised

## Coding Standards (registry-driven MCP model)

- [x] No new `server.registerTool()` calls — declarative toolset definitions only
- [x] Cohesive resource taxonomy (§13): reads and actions remain on their parent resources
- [x] Toolset registered in `ALL_TOOLSETS`, `ToolsetName` union, and the README toolset table; docs generation/check passed
- [x] `operationPolicy` coverage checked by the standards suite
- [x] Shared response extractors used; standards checks passed
- [x] Compact projections defined for domain-specific list items and exercised live
- [x] Resource identifiers and scope behavior covered by focused tests and live QA
- [x] No `console.log()` added to `src/`; stdio checks passed
