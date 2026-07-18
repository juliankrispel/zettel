# 002 — Anchor bias is carried but not yet semantically active (deferred to Slice 2)

- **Status:** Accepted
- **Date:** 2026-07-18
- **Relates to:** HANDOVER.md §5 open question ("Anchor representation details — bias semantics at run boundaries and marker adjacency; interaction with mark expansion. Expect fuzz-harness findings to shape this"); M0 tracer-bullet final review.

## Context

The anchor type is `{ ref: PositionId | "doc-start"; bias: "before" | "after" }`. In the M0 tracer bullet, `bias` is **stored but never consulted**:

- `anchorAt(doc, offset, bias)` always binds `ref` to `positionIdAt(offset - 1)` regardless of `bias`.
- `resolveAnchor` never reads `a.bias`.
- Insert anchors (`Splice.insert.after: AnchorRef`) carry no bias; the coincident-insert tiebreak in `rebase.ts` is pure `agentId` via `pidCompare`.

So `anchorAt(d, o, "before")` and `anchorAt(d, o, "after")` currently resolve identically. The final whole-branch review flagged this as "claimed-but-inert" and asked that the gap be either implemented or recorded.

## Decision

**Defer bias semantics to Slice 2.** The `bias` field stays in the anchor type (the shape is committed) but is intentionally inert at M0. We do not implement bias-dependent resolution in the tracer bullet.

Rationale:
- Bias only earns its keep where a *side* matters: mark expansion at run boundaries, selection stickiness, and marker adjacency — none of which exist until Slice 2 (marks) and beyond. Implementing bias before there is a behavior that depends on it would be speculative.
- The handover explicitly lists bias semantics as an open question expected to be *shaped by fuzz-harness findings*. The M0 fuzz harness (single base agent + inserters a/b, `bias: "after"` only) does not yet exercise a case where bias changes the outcome.
- The convergence property the tracer bullet actually verifies (materialization + anchor-offset consistency across both rebase orders) does not depend on bias, and holds.

## Consequences

- Any code or test that assumes bias is functional before Slice 2 is wrong; treat `bias` as reserved-but-unwired until then.
- **Slice 2 must:** implement bias in `anchorAt`/`resolveAnchor` (leaning: `"before"` binds to the position at `offset`, `"after"` to `offset - 1`), thread bias through insert anchors and the coincident tiebreak, and strengthen `@zettel/fuzz`'s `anchorStability` from a *consistency* check to an *oracle-based correctness* check parametrized over both biases (currently it only asserts `resolveAnchor(L) === resolveAnchor(R)` for `bias: "after"`, which would pass even if a re-anchor landed at a wrong-but-consistent offset).
- This ADR supersedes any implication in the design spec that `(positionId, bias)` is fully active at M0.
