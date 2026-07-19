# Zettel Slice 5 — Model Exit (tombstones + 100k fuzz) — Design Spec

*Date: 2026-07-19. Builds on Slices 0–4 (merged). Delivers the handover's M0 exit criteria: 100k fuzz iterations clean + a written human-sampled verdict that corrections produce reasonable results. The empirical question — does the model converge under genuine cross-agent concurrency — was answered up front: it does NOT. This slice fixes that.*

## The confirmed bug (the reason this slice exists)

A hand-constructed cross-agent case diverges (reproduced in code before this spec):

```
base "BA":  B = b:0 @ offset 0,  A = a:0 @ offset 1   (a doc built from two agents)
t1 (agent x): delete b:0
t2 (agent y): insert "Y" after b:0
apply(apply(base,t1), rebase(t2,t1))  ->  "AY"   (LEFT)
apply(apply(base,t2), rebase(t1,t2))  ->  "YA"   (RIGHT)   ← divergence
```

Root cause: `anchor.ts`'s `survivorsBefore` re-anchors a deleted insert-anchor by counting surviving positions "before" it, but for a **different-agent** atom it counts wholesale regardless of the atom's actual document position (the documented M0 first cut). `a:0` sits *after* `b:0` in document order, yet is counted as before it, so `Y` re-anchors to the wrong side. The model has no cross-agent total order to recover a deleted position's location.

## The fix (decided — confirmed correct by hand)

**Tombstones.** Deleted positions are retained in the sequence, marked dead. Live-facing operations (materialize, projection, live offsets, positionCount) skip them; anchor resolution and insert-after can still find them. Re-anchoring an insert whose `after` is deleted becomes exact: the tombstone is still there, so you insert immediately after it — no heuristic. This eliminates `survivorsBefore` entirely.

Verified: with tombstones the "BA" case converges to `"YA"` in both orders (t2 inserts after the b:0 tombstone; t1 tombstones b:0; both end `[b:0†, Y, A]` → `"YA"`).

## Decisions (2026-07-19, approved: "fix genuine convergence bugs properly, even if it means a rewrite; the slice may expand")

1. **Retain tombstones for deleted positions.** `applyOp`'s splice-delete marks positions dead instead of removing them. The handover flagged tombstone retention as a "CRDT-backend concern for later" — Slice 5 brings it forward because correctness requires it.
2. **Two coordinate systems.** *Live offset* = index among live positions (what users/projection see, unchanged externally). *Full order* = all positions including tombstones (for anchor resolution / insert placement). `offsetOf(id)` returns the live offset (or the collapse-point live offset for a deleted id — now exact). `positionCount`/`materialize`/`project` count/render live only.
3. **`survivorsBefore` is removed.** Re-anchoring is exact via the retained tombstone. `resolveAnchor` and `applyOp` insert placement find the (possibly-dead) `after` position directly.
4. **Unbounded tombstones are acceptable for correctness.** Compaction (GC of tombstones not referenced by any live anchor/op) is an M1 store concern — logged, not built. Note it as a known limitation.
5. **The fuzz distribution is broadened and the run count raised to 100k.** Multi-agent (≥3) bases built from interleaved cross-agent inserts, deletion-heavy transactions that force re-anchoring, all op families co-generated. Staged 2k → 10k → 100k in a separate `fuzz:exhaustive` script so default `pnpm test` stays fast.
6. **Id-list convergence (table rows/cols) is verified and fixed if it diverges.** `insertOrdered`'s same-list heuristic is stress-tested by the broadened structural fuzz; if it diverges, apply the same tombstone principle to the row/col id-lists (retain removed ids as dead entries). (Hypothesis: it may need the same fix; confirm empirically.)
7. **Correction-reasonableness verdict.** Generate a sample of weird/concurrent documents, project them, and write a verdict on whether the corrected output is *reasonable* (not merely non-throwing). Notable samples surfaced to Julian for the human judgment the handover requires.

## Model changes (`@zettel/model`)

- `Run`s gain a tombstone marking: a text run is either fully live or fully dead (deletes split runs at boundaries; a dead run keeps its `startId`/`text` for order + resurrection but is skipped live). Markers/islands/inline-objects gain a `deleted` flag. Shape TBD in the plan — likely `deleted?: boolean` on each run variant, or a wrapper — chosen for minimal ripple.
- `doc.ts`: `positionCount` (live), `positionIdAt` (live offset → id, skipping tombstones), `offsetOf` (id → live offset, exact for dead ids), `materialize` (skip dead). Add internal full-order helpers as needed.
- `ops.ts` `applyOp`: splice-delete marks positions dead (retain, split runs), insert finds `after` among all positions (live or dead) and places after it; `recompress` never merges across a live/dead boundary. Remove the `survivorsBefore` call path.
- `anchor.ts`: `resolveAnchor` resolves a dead ref to its exact collapse live-offset; delete `survivorsBefore`.
- `rebase.ts`: re-anchoring is now exact, so the coincident-insert tiebreak stays but the deleted-anchor path simplifies. Verify the four M0 convergence cases + all slice convergence still hold.
- `island.ts` (if 6 requires it): retain removed row/col ids as dead entries in `props` for exact concurrent-insert ordering.

## Fuzz (`@zettel/fuzz`)

- New broadened generators: multi-agent interleaved-insert bases; deletion-heavy op pairs/triples across ≥3 agents; combined splice + mark + island + block-property ops.
- Raise the primary convergence properties to run under the broadened generators; a `fuzz:exhaustive` script runs 100k. Default `pnpm test` keeps 2k.
- The confirmed "BA" divergence becomes a committed named regression test.

## Slice roadmap (tracer → thicken)

- **5a** — commit the "BA" cross-agent divergence as a RED regression test; broaden the fuzz generators (multi-agent, deletion-heavy) so the divergence class is reachable at scale. (RED.)
- **5b** — tombstones: retain deleted positions; exact re-anchoring; remove `survivorsBefore`; `applyOp`/`doc`/`anchor` tombstone-aware; recompress boundary rule. The regression + broadened fuzz go GREEN at 2k.
- **5c** — id-list (table) convergence: stress structural concurrency; apply the tombstone principle to row/col id-lists if it diverges.
- **5d** — stage run counts to 100k via a `fuzz:exhaustive` script; confirm clean; benchmark that it completes in tolerable time on the naive store.
- **5e** — the correction-reasonableness verdict (`docs/correction-verdict.md`): sampled weird docs + projected output + written assessment; surface notable samples to Julian.

## Known limitations (out of scope, log for later)

- Tombstone compaction/GC is deferred to the M1 sum-tree store; Slice 5 retains tombstones unboundedly (correctness over memory).
- `invert`/undo across tombstones (resurrection semantics) — undo slice.
- If 100k on the naive store is too slow, cap at the highest tolerable count and document, rather than optimizing the store (M1's job).

## Open questions carried forward

- Tombstone representation (flag vs wrapper vs dead-run kind) — decide in the plan for minimal ripple.
- Whether the coincident-insert tiebreak needs any change once re-anchoring is exact (expect not; confirm via the four M0 cases).
- Relocation (ADR 003, out-of-band): tombstones make resurrection-based move cleaner, but relocation semantics remain a separate decision.
