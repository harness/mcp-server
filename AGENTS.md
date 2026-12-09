# AGENTS.md — Harness.io MCP Server

Registry-based MCP server: 11 consolidated tools (`harness_list`, `harness_get`, `harness_create`, `harness_update`, `harness_delete`, `harness_execute`, `harness_search`, `harness_describe`, `harness_diagnose`, `harness_status`, `harness_schema`) dispatching across 274+ default (318+ total) resource types in 50 toolsets. TypeScript (Node.js 20+), ESM, pnpm, Zod v4.

---

## Commands

```bash
pnpm install           # install deps
pnpm build             # build MCP Apps UI + tsc → build/
pnpm dev               # tsc --watch
pnpm typecheck         # tsc --noEmit (server + apps/harness-app)
pnpm test              # vitest run
pnpm standards:check   # run coding-standards and structural validation tests
pnpm start             # stdio transport (requires HARNESS_API_KEY)
pnpm start:http        # HTTP transport (node build/index.js http)
pnpm inspect           # MCP Inspector against stdio build
pnpm docs:generate     # generate docs from build/ — run pnpm build first
pnpm docs:check        # CI check (reads build/); validates counts + README toolset table
```

---

## Project Structure

```
src/
├── index.ts            # Entrypoint — stdio/HTTP transport setup
├── config.ts           # Env var validation (Zod); see .env.example for all vars
├── registry/
│   ├── index.ts        # Core dispatch (~50K) — ResourceDefinition, EndpointSpec
│   ├── types.ts        # Registry types: ResourceDefinition, EndpointSpec, OperationPolicy
│   ├── extractors.ts   # Response shape extractors for all resource types
│   ├── scope-utils.ts  # Scope resolution utilities
│   └── toolsets/       # 50 declarative toolset definition files (pure data — add new resources here)
├── tools/              # 11 consolidated tool handlers
├── skills/             # Domain-router MCP skills (io.modelcontextprotocol/skills — see docs/coding-standards.md §18)
├── apps/               # MCP Apps UI views (pipeline execution card, KG dashboard)
├── prompts/            # 36 prompt templates (one per workflow)
├── resources/          # MCP resources (pipeline YAML, execution summary)
├── client/
│   └── harness-client.ts  # HTTP client — auth, retry, pagination
├── data/               # Example data and JSON schemas for entity validation
├── search/             # Cross-resource keyword/semantic search
├── audit/              # Audit manager
└── utils/              # Errors, logger, elicitation, deep-links, body normalizer
```

---

## Non-Obvious Patterns

### Logging — stdout is the JSON-RPC wire

Stdio transport uses stdin/stdout for JSON-RPC. A single `console.log()` corrupts the protocol silently.

```typescript
// ❌ NEVER — corrupts JSON-RPC
console.log("anything");

// ✅ ALWAYS — stderr is safe
import { createLogger } from "./utils/logger.js";
const log = createLogger("component-name");
log.info("message", { field: "value" });
```

### Zod v4 — .describe() must be LAST

```typescript
import * as z from "zod/v4";   // always explicit subpath — never import { z } from "zod"

z.string().min(1).optional().describe("Org ID")  // ✅ description survives
z.string().describe("Org ID").min(1).optional()  // ❌ description lost — each call creates a new instance
```

### Adding a new Harness resource

Add or extend a declarative toolset file in `src/registry/toolsets/` — no new tool registration, no handler changes needed. The 11 tools stay fixed; dispatch is data-driven. Do NOT add per-endpoint tool handlers, and **do NOT create 1 `resource_type` per REST endpoint** (`docs/coding-standards.md` §13, enforced by `tests/coding-standards/registry-contract.test.ts`):

- **Cohesive domain entities**: Keep `list` and `get` on the same `resourceType`. Never create `*_detail` resource types; if `get` is account-scoped while `list` is project-scoped, set `scope: "account"` on the `get` `EndpointSpec`.
- **Actions & stats on parent**: Attach RPCs, evaluations, and `stats`/`count` endpoints to the parent resource's `executeActions` (use `operationPolicy: { risk: "read", retryPolicy: "safe" }` for read-only stats/queries). Never add single-action `execute`-only resource types or standalone `*_stats` / `*_count` resource types.
- **No route-version suffixes**: Never suffix `resourceType` with `_v1` / `_v2` / `_v3` unless an older resource with the exact same `resourceType` name coexists (`pipeline_v1`, `template_v1`, `runtime_input_template_v1`).
- **List compaction (`compactItem`)**: `harness_list` runs `compactItems()` by default (`src/utils/compact.ts`). Define `compactItem` on the `ResourceDefinition` whenever list items contain domain-specific fields outside the generic whitelist.
- **Shared extractors only**: Import `responseExtractor` functions from `src/registry/extractors.ts` — never define inline or toolset-local extractor functions in `src/registry/toolsets/*.ts`.

When adding **writes** (create/update/delete), also check the agent user flow and the owning service's OpenAPI — not just the write endpoint:

1. **Scope symmetry** — list/get/create/update must send the same scope params. Prefer resource-level `supportedScopes` + `scopeParams` (+ `scopeOptional` when ambient `HARNESS_ORG`/`HARNESS_PROJECT` must not leak) over per-operation `queryParams` remaps.
2. **Cross-repo contract** — verify every CRUD op on the backend OpenAPI (e.g. `iac-server` for IaCM), not only POST/PUT.
3. **Sibling pattern** — match an existing multi-scope resource in the same toolset (e.g. `iacm_variable_set`) before inventing a new shape.
4. **User flow** — an agent that creates at org/project scope must be able to list/get/update at that same scope. Document visibility scope vs body fields that mean something else (e.g. connector location).
5. **Regressions** — assert shared scope params across ops; for `scopeOptional`, assert config-only org/project produces no scope query params.

### Tool schema size is budgeted

`tools/list` is paid on every request by eager-loading clients. The default is `HARNESS_SCHEMA_MODE=compact`; set `full` to inline every resource type. `tests/tools/schema-profile.test.ts` enforces a compact byte budget and pins full mode. Put long field copy in `src/tools/field-copy.ts`, never inline the resource-type list, and read `docs/schema-budget.md` before touching schema descriptions.

### docs:generate requires a fresh build

`pnpm docs:generate` reads from `build/`. Running it against a stale build produces wrong resource counts and fails `docs:check` in CI.

```bash
pnpm build && pnpm docs:generate   # always pair them
```

Its count rewrites are regex-based, so two README strings are **not** covered and must be
updated by hand when the toolset count changes — `docs:check` will not catch them:

- `N resource types organized across N registered toolset definitions; N are default-enabled`
  ("toolset definitions" doesn't match the `N toolsets` pattern)
- the architecture diagram's `| N Toolsets (N default) |` (the parenthetical breaks the
  `| N Toolsets |` pattern)

### HARNESS_API_KEY is optional in multi-user mode

Single-user mode: `HARNESS_API_KEY` required, used for every session.
Multi-user mode (`HARNESS_MCP_MODE=multi-user`): `HARNESS_API_KEY` must NOT be set; sessions supply credentials via `x-harness-api-key` header.
OAuth mode (`HARNESS_MCP_MODE=oauth`): `HARNESS_API_KEY` must NOT be set; HTTP clients authenticate with HarnessID access tokens, and each session's token is forwarded to the Harness API as `Authorization: Bearer`.

PAT/SAT tokens embed the account ID (`pat.<accountId>.<tokenId>.<secret>`), so `HARNESS_ACCOUNT_ID` is only needed when the key lacks an embedded segment.

---

## Pre-Push Architecture-Review Pass

Run this before pushing a new or changed resource, auth path, or public contract. Rules live in `docs/coding-standards.md`; this is the checklist of where to look. Design concerns are cheapest to fix before merge.

1. **Verify yourself**: `pnpm typecheck`, `pnpm test`, `pnpm standards:check`, `pnpm build && pnpm docs:check`. Do not rely on the PR description.
2. **Taxonomy** (§13).
3. **Agent context cost and discovery** (§15): state the default `list` item size, drop bulky fields, say how an agent finds the right item.
4. **Auth, tokens, redirects, secrets** (§16): closed-by-default allowlists, pinned endpoints, verified identity, no token contents in logs.
5. **Every code path** (§17): scope, units, falsy values, risk gating, request and response tests, public surface in sync.
6. **Skills, Tasks, and Elicitation** (§18): domain-router skills (`<= 20` skills, `<= 8` KB catalog frontmatter, static SHA-256 manifests, host-neutral, `Registry`-verified, filtered by `HARNESS_TOOLSETS` / `HARNESS_READ_ONLY`), stateless principal-bound `taskId` / `requestState` (`INV-01`..`INV-10`).
7. **PR hygiene**: no internal ticket IDs, rebase before review, call out breaking removals.

---

## Lessons

- `tasks/lessons.md` — append a lesson after any correction or mistake; read it at the start of a session if working on a known problem area

---

## Protocol eras

The server speaks both MCP eras. Stdio uses `serveStdio`, which serves 2026-07-28 requests and the 2025 `initialize` handshake on one pipe. HTTP routes `POST /mcp` with `isLegacyRequest`: session `initialize`, `mcp-session-id`, `GET` SSE, and `DELETE` stay on the session map; requests carrying the 2026-07-28 `_meta` envelope go to `createMcpHandler` with `legacy: "reject"`. Write confirmations are written once as `inputRequired`. The SDK shim turns that into `elicitation/create` for 2025 clients.

## Key Environment Variables

See `.env.example` for the full list. Non-obvious ones:

| Var | Purpose |
|-----|---------|
| `HARNESS_MCP_MODE` | `single-user` (default), `multi-user`, or HTTP-only `oauth` / `oauth-proxy` |
| `HARNESS_TOOLSETS` | Comma-separated toolset names to restrict exposed tools |
| `HARNESS_READ_ONLY` | Block all write operations (`true`/`false`). Process-wide floor; embedders can add per-call restriction via `RegistryOptions.readOnlyResolver` (see below) |
| `HARNESS_AUTO_APPROVE_RISK` | Auto-approve operations at or below this risk level (`none` \| `read` \| `low_write` \| `medium_write` \| `high_write` \| `destructive` \| `all`; default `none`) |
| `HARNESS_FME_API_KEY` | Feature Management Engine (Split.io) key; falls back to `HARNESS_API_KEY` if unset |
| `HARNESS_MCP_ALLOW_UNAUTHENTICATED_HTTP` | Set `true` for local HTTP dev without auth token |
| `HARNESS_MCP_ALLOWED_HOSTS` | Comma-separated allowed hostnames for HTTP Host-header validation |
| `HARNESS_MCP_TRUST_PROXY` | Number of proxy hops to trust for client IP (`trust proxy`); set behind an LB so rate limiting keys on the real client (default `0`) |
| `HARNESS_MCP_REQUEST_STATE_KEY` | HMAC key (≥32 bytes) for write-confirmation `requestState`. Required on multi-replica HTTP so a confirmation started on one process verifies on another. Unset uses a random per-process key |
| `HARNESS_MCP_SKILLS` | `auto` (default) serves session-filtered SEP-2640 skills (`io.modelcontextprotocol/skills`); `off` disables skills |
| `HARNESS_ALLOW_HTTP` | Allow non-HTTPS base URL (default `false`) |

Deprecated aliases (still work, emit deprecation warning to stderr):
- `HARNESS_DEFAULT_ORG_ID` → use `HARNESS_ORG`
- `HARNESS_DEFAULT_PROJECT_ID` → use `HARNESS_PROJECT`

### Per-call read-only (`readOnlyResolver`)

`Registry` accepts `readOnlyResolver?: () => boolean`, evaluated on every gate check, like `accountIdResolver`. An embedder that serves many requests from one registry (for example from request-scoped state) uses it to make individual calls read-only without changing `tools/list`.

- Always gate on `registry.isReadOnly()`, never on `config.HARNESS_READ_ONLY` directly. `HARNESS_READ_ONLY=true` is a floor the resolver cannot lift; a throwing resolver fails closed.
- Rejections come from `src/utils/read-only.ts` (`ReadOnlyModeError`, `readOnlyMessage`, `readOnlyResult`) and are tool-level errors (`isError: true`) whose JSON body carries `code: "READ_ONLY_MODE"`. Write handlers map a registry-thrown `ReadOnlyModeError` with `readOnlyResult` so the code survives; `errorResult` is unchanged and carries no code.

---

## Key Files

- `src/config.ts` — Full Zod schema with all env vars, validation rules, and deprecation handling
- `src/registry/index.ts` — Registry dispatch; read before modifying any resource definition
- `src/registry/types.ts` — `ResourceDefinition`, `EndpointSpec`, `OperationPolicy` types
- `src/tools/index.ts` — The 11 tool registrations
- `src/skills/index.ts` — MCP Skills extension (`io.modelcontextprotocol/skills`) and `RegistryFilteredSkillSource`
- `.env.example` — All supported env vars with documentation

---

## Boundaries

### ✅ Safe to run without asking
- `pnpm build`, `pnpm typecheck`, `pnpm test`, `pnpm inspect`
- `pnpm docs:generate` (after `pnpm build`)

### ⚠️ Ask first
- Add or remove npm packages
- Change public tool contract (tool names, input/output schema) in `src/tools/`
- Add new tool handlers (vs. adding a declarative toolset in `src/registry/toolsets/`)

### 🚫 Never
- Use `console.log()` — stdout is the JSON-RPC transport
- Use `import { z } from "zod"` — always `import * as z from "zod/v4"`
- Put `HARNESS_API_KEY` in multi-user mode deployment
- Put internal Jira ticket IDs in PR titles, descriptions, or commit messages — describe the user-facing change
- Run `pnpm docs:generate` without `pnpm build` first
