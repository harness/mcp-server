# Vibe Mode v2 QA evidence

This branch hosts the review evidence for the four Vibe Mode v2 pull requests. It is evidence-only and is not part of the product stack.

## Publication verification

All branches were rebased onto `origin/main` at `701b2ad5` and checked independently on 2026-12-26. Every row passed server and MCP Apps typecheck, the full test suite, standards checks, build, generated-docs check, and `git diff --check`.

| Phase | Rebased head | Full tests | Standards tests | Live QA evidence |
|---|---|---:|---:|---|
| 1 — reads | `f31982d8` | 6,462 in 234 files | 111 in 12 files | 10/10 read-only cases passed |
| 2 — first onboarding | `d859fd7c` | 6,508 in 234 files | 111 in 12 files | 13/13 cases passed |
| 3 — operations | `98c327f5` | 6,523 in 234 files | 111 in 12 files | 15/17 passed; the backend deployment-ID fix is assumed merged, with no fresh recheck claimed |
| 4 — environment config | `af228cc4` | 6,546 in 234 files | 111 in 12 files | 10/10 cases passed |

The reports contain the original QA runs and their exact historical commits. The publication verification above applies to the reviewed PR heads. All four phases also passed independent read-only subagent review; the phase 4 fail-closed confirmation re-review passed.

## Evidence layout

- [Phase 1 report](phase-1/REPORT.md) and 19 screenshots.
- [Phase 2 report](phase-2/REPORT.md) and 4 screenshots.
- [Phase 3 report](phase-3/REPORT.md) and 31 screenshots, including the retained rollback failure.
- [Phase 4 report](phase-4/REPORT.md) and 20 screenshots.
- [Machine-readable verification summary](verification.json).

Resource IDs and QA URLs remain visible by request. Email addresses and signed URL query values are masked. No authentication material is intentionally published.
