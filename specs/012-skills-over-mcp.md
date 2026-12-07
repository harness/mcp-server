# Spec 012: Domain-Router Agent Skills over MCP (`io.modelcontextprotocol/skills`)

**Status:** Implemented (Foundation — Wave M0)
**Date:** 2026-11-28
**Extension:** `io.modelcontextprotocol/skills` (SEP-2640)

---

## Problem

`harness/mcp-server` exposes 328 resource types across 52 toolsets behind 11 consolidated tools. JSON Schema (`harness_schema`) and operation metadata (`harness_describe`) tell an agent what payloads are syntactically valid, not semantic workflow rules (prerequisite creation order, `registryRef` vs `connectorRef` step variants, scope prefixing, or `pipeline_v1` probe-before-update). Without lazy-loaded workflow guidance, contributors either expand `ResourceDefinition.description` past 500 characters or rely on external IDE skill plugins that drift out of sync with the server's `Registry`.

## Design & Core Invariants (`INV-01`..`INV-10`)

See `docs/coding-standards.md` §18 for the full normative rules:

1. **Zero new tool handlers (`INV-01`):** Skills attach via `@modelcontextprotocol/server/ext/skills` (`skills/list`, `skills/get`, `resources/read` on `skill://<name>/...`), costing `0` bytes in `tools/list`.
2. **Coarse domain-router topology (`INV-03`):** Expose at most `20` discoverable `SKILL.md` routers across the server (`<= 8,192 B` total `skills/list` frontmatter). Capability leaves (`modules/*.md`) and variant templates (`references/*.md`) have no YAML frontmatter and load progressively on demand.
3. **Build-time bundling & static SHA-256 manifests (`INV-04`, `INV-05`):** `scripts/build-skills.mjs` materializes `src/skills/_shared/*.md` into `build/skills/catalog/<skill>/references/` during `pnpm build` (LF + trailing `\n`, `<= 100` KB/file, `<= 350` KB/skill, zero symlinks or `..` links) and validates strict `SkillCatalog.load(..., { strict: true })` manifests. `"resources": "dynamic"` is forbidden.
4. **Session-scoped `RegistryFilteredSkillSource` (`INV-08`):** `src/skills/index.ts` filters `skills/list`, `skills/get`, and `resources/read` against active `Registry` toolsets (`HARNESS_TOOLSETS`) and `HARNESS_READ_ONLY`, advertising `cacheScope: "private"` (`ttlMs: 60_000`) and omitting `listResources` so skill files do not clutter general `@` resource listings.
5. **Six-layer deterministic linter (`INV-06`, `INV-07`):** `tests/coding-standards/skills-contract.test.ts` (backed by `tests/helpers/skill-linter.ts` and negative-control selftests in `tests/skills/skills-linter-negative.test.ts`) validates structure/budgets, live `Registry` toolset/resource/action/schema references, fenced YAML/JSON syntax + annotated bundled JSON Schema validation, ownership/dialect isolation, contradictory runtime directives, and trigger handoff targets on every `pnpm standards:check` run.

## Configuration

```text
HARNESS_MCP_SKILLS=auto   # default: serve io.modelcontextprotocol/skills filtered by Registry
HARNESS_MCP_SKILLS=off    # disable skill discovery and skill:// resource reads
```
