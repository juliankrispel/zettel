# Tree-editor war stories → Zettel test obligations

Production incidents from tree-as-truth editors (Slate, ProseMirror, Draft.js, Lexical),
recorded so each becomes a **named regression test, fuzz property, or correction rule**
(mostly Slice 4+). The claim "this failure family is structurally impossible in Zettel"
is only worth making if there is a CI artifact per family that proves it.

Format per entry — keep them terse:

```
### <editor> — <one-line symptom>
- Trigger: <user action / concurrent pair / content shape>
- Root cause family: <see families below>
- Zettel counterpart: <test/property/correction name, package>
- Status: todo | property exists | regression committed
```

## Failure families (from the 2026-07-19 review)

| Family | Tree-editor mechanism | Zettel structural answer | CI artifact (planned) |
|---|---|---|---|
| Normalization loop / cascade | write-time normalize re-triggering itself | corrections are read-time pure; repairs are ordinary txs | correction determinism + convergence property |
| Silent content loss | schema fitting / normalize deleting "invalid" children | loss only via ops naming deleteIds | fuzz invariant: no position vanishes without a delete op |
| Duplication | positional identity + re-entrancy / collab bootstrap race | (agent,counter) identity; idempotent merges | convergence + id-uniqueness invariant |
| Crashing render | render throws on schema-impossible state | projection totality | projectionTotality (exists; gains teeth in Slice 4) |
| Position / comment drift | stored offsets + step mapping | anchors only; offsets ephemeral | anchorStability oracle (Slice 2+) |
| Undo corruption | normalization injects un-undoable mutations | undo = invert of a value; history is only real txs | invert round-trip property |
| Sync divergence | binding between tree truth and CRDT shadow | single truth; convergence is a model property | convergence (exists, CI since Slice 1) |

## Entries

### Slate — (fill in: the normalization incidents mentioned 2026-07-19 — loss, duplication, crashing editor)
- Trigger:
- Root cause family:
- Zettel counterpart:
- Status: todo

### Zettel (self) — raw causal delivery diverges on coincident-anchor concurrent inserts
- Trigger: two (or three) concurrent transactions from distinct agents whose splice
  `insert.after` anchors are the SAME position id (or both "doc-start") — e.g. two agents
  typing at the same offset, or three-way coincident inserts (`arbCoincidentInsertTriple`).
  Minimal instance: base doc `"x"`; agent a inserts "A" after doc-start; agent b inserts "B"
  after doc-start. Delivering raw (no rebase) in order [a,b] yields "BAx"; in order [b,a]
  yields "ABx" — order-dependent, with no tie-break rule to make it commute.
- Root cause family: Sync divergence — but scoped narrowly. `rawDeliver` (buffer-until-
  causally-integrable, Yjs-style raw apply with no rebase) has no total-order tie-break at a
  shared anchor, unlike `rebase`/`apply` which do resolve this deterministically via the
  existing rebase composition. The delivery-order survey (500 base draws x concurrent-pair /
  1000 marker-block / 1000 cross-agent-pair / 1000 coincident-triple, `pnpm -s test
  packages/fuzz/src/delivery-order.test.ts`) found divergences ONLY where transactions
  shared an insert anchor — verified by an independent 10,500-draw anchor-coincidence check
  (see task-1-report.md) that found zero non-coincident divergences. `marker-block`
  (turnInto/indent, LWW-by-id, no positional anchor dependency) was fully order-free across
  5,000 draws.
- Zettel counterpart: `deliveryOrderFree` / `rawDeliver`, `packages/fuzz/src/delivery-order.ts`;
  pinned by the regression `"regression: raw delivery diverges on two concurrent same-anchor
  inserts (coincident-insert minimal case)"` in `packages/fuzz/src/delivery-order.test.ts`.
- Routes to: **outcome 2** — undo reconciliation (Task 4) may rebase a transaction over its
  own subsequent local transactions (safe, no cross-agent raw delivery involved) without
  needing full rebase-over-everything; the remote coincident-anchor case remains a documented
  v1 edge (two remote agents' concurrent inserts at the same anchor can still interleave
  differently under raw delivery — out of scope for this slice, tracked separately).
- Status: regression committed

### (add entries as they are remembered — one incident per entry, no matter how small)
