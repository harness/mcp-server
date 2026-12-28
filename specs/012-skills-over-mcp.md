# Spec 012: Domain-Router Agent Skills over MCP (`io.modelcontextprotocol/skills`)

**Status:** Implemented — platform conventions, pipelines and FME
**Updated:** 2026-12-12
**Extension:** `io.modelcontextprotocol/skills` (SEP-2640)

---

## Problem

The server exposes hundreds of resources through 11 tools. A schema can describe a flag definition, but it cannot tell an agent which dependent flags and experiments to inspect before changing a segment. Putting every workflow in tool descriptions would make even a one-call lookup pay for guidance it never uses.

## Decision: code first, then schemas, then skills

Product services own business decisions such as experiment statistics and dependency resolution. MCP owns request validation, policy and discovery. Disabling all skills must not change those guarantees.

1. **Enforce what the server can observe.** For example, reject a v1 pipeline sent to the v0 endpoint before asking for confirmation. Report the offending field and the correct resource type. This works even when the client never reads a skill.
2. **Keep single-resource facts discoverable.** Required filters, scope, field shapes and error recovery belong in `harness_describe`, `harness_schema` and corrective errors. A 2025 client, or a newer host with discovery disabled, must not lose essential API guidance. Do not move these facts into Markdown just to reduce description length.
3. **Load only the remaining workflow.** Platform conventions connect naming, scope and references. Pipelines selects one dialect or execution module. FME coordinates flags, segments and experiments. The host selects a router from its description, reads `SKILL.md`, then opens only the relevant files. The server does not inject the entire catalog into instructions.

A separate tool per workflow would increase `tools/list`; a router per resource would increase discovery cost and compete with direct calls. Copying an IDE plugin wholesale would also bring in assumptions about local files, shell access and UI actions. Keep those in the host. The server owns portable workflows and exports a machine-readable registry contract for downstream checks. A valid tool name is not evidence that a workflow succeeds.

## Admission and removal

Before adding a domain skill, reproduce a multi-resource or cross-field failure that code and schema guidance cannot resolve. Compare the same tasks, model, build and schema with skills off and on. Require a gain of at least 10 percentage points on hard tasks, or at least 30% lower schema bytes, input tokens or wasted calls without reducing accuracy. Check routing accuracy (at least 98%), false activation on simple requests (at most 2%) and dialect isolation. Report regressions by model rather than averaging them away. Re-evaluate after changes to server behavior; remove guidance when it no longer improves results. See [budgets and evidence](../docs/skills-budget.md).

## Design & Core Invariants (`INV-01`..`INV-10`)

See `docs/coding-standards.md` §18 for the full normative rules:

1. **Zero new tool handlers (`INV-01`):** Skills attach via `@modelcontextprotocol/server/ext/skills` (`skills/list`, `skills/get`, `resources/read` on `skill://<name>/...`), costing `0` bytes in `tools/list`.
2. **Coarse domain-router topology (`INV-03`):** Bundle at most `6` routers (`20` hard ceiling), under `30,000 B` materialized, with `<= 8,192 B` total `skills/list` frontmatter and `<= 3,000 B` per module. Capability leaves (`modules/*.md`) and variant templates (`references/*.md`) have no YAML frontmatter and load progressively on demand.
3. **Build-time bundling & static SHA-256 manifests (`INV-04`, `INV-05`):** `scripts/build-skills.mjs` materializes `src/skills/_shared/*.md` into `build/skills/catalog/<skill>/references/` during `pnpm build` (LF + trailing `\n`, `<= 100` KB/file, `<= 350` KB/skill, zero symlinks or `..` links) and validates strict `SkillCatalog.load(..., { strict: true })` manifests. `"resources": "dynamic"` is forbidden.
4. **Session-scoped `RegistryFilteredSkillSource` (`INV-08`):** `src/skills/index.ts` filters `skills/list`, `skills/get`, `resources/directory/read` and `resources/read` against active `Registry` toolsets (`HARNESS_TOOLSETS`) and `HARNESS_READ_ONLY`, advertising `cacheScope: "private"` (`ttlMs: 60_000`) and omitting `listResources` so skill files do not clutter general `@` resource listings.
5. **Six-layer deterministic linter (`INV-06`, `INV-07`):** `tests/coding-standards/skills-contract.test.ts` (backed by `tests/helpers/skill-linter.ts` and negative-control selftests in `tests/skills/skills-linter-negative.test.ts`) validates structure/budgets, live `Registry` toolset/resource/action/schema references, fenced YAML/JSON syntax + annotated bundled JSON Schema validation, ownership/dialect isolation, contradictory runtime directives, and trigger handoff targets on every `pnpm standards:check` run.

## Configuration

```text
HARNESS_MCP_SKILLS=auto   # default: serve io.modelcontextprotocol/skills filtered by Registry
HARNESS_MCP_SKILLS=off    # disable skill discovery and skill:// resource reads
```
