# 013 — Reserve `resolveAnchor`'s `{ position, exact }` shape (paper only)

- **Status:** Proposed — reserved for a future (M3+) archival-epoch slice. No implementation
  in this slice; this ADR exists solely to reserve the call-site contract ahead of the need,
  so consumers written against today's signature don't have to be retrofitted later.
- **Date:** 2026-07-20
- **Relates to:** `packages/model/src/anchor.ts` (`resolveAnchor`), `packages/model/src/marks.ts`
  (`attributesAt`), `packages/model/src/mark-invert.ts`, `packages/projection/src/mark-index.ts`,
  `packages/projection/src/projector.ts`, [ADR 006](006-tombstones-cross-agent-convergence.md)
  (the live/full-space distinction `resolveAnchor` already straddles).

## Context

`resolveAnchor(doc, anchor)` (`packages/model/src/anchor.ts:16`) resolves an `Anchor`
(`{ ref: PositionId | "doc-start" | "doc-end"; bias: "before" | "after" }`) to a **live-space
offset** (`number`), per ADR 006's live/full-space split:

```ts
export const resolveAnchor = (doc: Doc, a: Anchor): number => {
  if (a.ref === "doc-start") return 0;
  if (a.ref === "doc-end") return positionCount(doc);
  const at = offsetOf(doc, a.ref);
  if (at === null) return positionCount(doc); // foreign ref -> end (defensive, unreachable for in-doc anchors)
  if (isDeleted(doc, a.ref)) return at;        // dead ref: exact collapse point, bias has no live width
  return a.bias === "after" ? at + 1 : at;     // live ref
};
```

Today, every in-doc anchor resolves **exactly**: tombstones (ADR 006) mean every ref that was
ever in the doc is still present, dead or alive, so `offsetOf` never returns `null` for a
genuine in-doc anchor, and the returned offset is always the precisely correct live-space
position. The `at === null` branch is defensive/unreachable dead code for that reason — it
only fires for a truly foreign ref (one from a different document lineage), not for anything
this slice's tombstone model can produce.

That exactness guarantee is expected to change once **archival epochs** land (a future, later
milestone: tombstones beyond some retention/compaction horizon get garbage-collected per ADR
006's deferred GC policy, once version-vector consensus machinery exists in the sync layer).
Once GC can remove a tombstone, `resolveAnchor` may be asked to resolve a ref whose exact
position has been forgotten — the anchor can then only report an **approximate** position
(e.g., the collapse point of the epoch boundary) rather than the exact live offset. Consumers
need a way to distinguish "this offset is exact" from "this offset is the best available
approximation" so they can decide whether to trust it for precise operations (e.g., mark
range edges) versus fall back to coarser behavior (e.g., a mark that silently extends to a
epoch-approximate boundary rather than corrupting adjacent unrelated content).

## Decision

**Reserve, do not implement**, a future return-type change:

```ts
resolveAnchor(doc: Doc, a: Anchor): { position: number; exact: boolean }
```

`exact` is **always `true`** under every signature this slice ships — there is no code path
today that can produce `exact: false`, because archival epochs do not exist yet. This ADR
records the *intended* shape and rationale now, specifically so that a future epoch-aware
change does not have to retrofit every M3-and-earlier consumer that was written against the
current bare-`number` signature — those consumers can be written (or reviewed) with the
eventual `{ position, exact }` destructuring already in mind, even while the function still
returns a bare number.

**No implementation this slice.** `resolveAnchor`'s signature, body, and return type are
**unchanged** by this ADR. This is a paper reservation only — the next slice that actually
introduces archival epochs is responsible for the real signature change, the `exact: false`
path, and updating every call site below.

### Call sites a future change would touch

`resolveAnchor` is defined once, in `packages/model/src/anchor.ts`. Its production call
sites — all of which currently treat the return value as a bare `number` and would need to
destructure `.position` (and decide what to do with `.exact`) once the signature changes —
are:

- `packages/model/src/marks.ts` — `attributesAt` (the primary reader named in this ADR's
  scope: resolves both `op.start` and `op.end` for every mark op to decide whether an offset
  falls inside `[s, e)`).
- `packages/model/src/mark-invert.ts` — `invertMarkOp` (resolves `markOp.start`/`markOp.end`
  before walking the range to invert).
- `packages/projection/src/mark-index.ts` — the mark-index build/update path (resolves mark
  boundaries when constructing or refreshing the projector's mark index).
- `packages/projection/src/projector.ts` — resolves `op.start`/`op.end` during projection.

None of these are touched by this ADR. They are listed so the future implementing slice has
a ready-made checklist instead of having to re-derive it via search.

## Consequences

- No code changes in this slice; `resolveAnchor`'s type is unchanged and `exact` does not
  exist yet anywhere in the codebase.
- The eventual archival-epoch slice must: change `resolveAnchor`'s return type, thread
  `exact` through the four call sites above (and any new ones introduced between now and
  then), and decide — per call site — what "approximate" means for that consumer (e.g.,
  should an inexact mark boundary still apply the mark, log a warning, or refuse and fall
  back to a coarser range?). Those decisions are explicitly deferred, not pre-answered here.
- Because this is a paper-only ADR, there is no test gate, no fuzz property, and no
  regression tied to it — the only artifact is this document. It should be revisited (and
  either promoted to "Accepted" with an implementation, or superseded) when the archival-epoch
  milestone is actually scoped.
