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
  existing rebase composition. The delivery-order survey (400 concurrent-splice/mark / 300
  marker-block / 300 cross-agent-splice / 200 coincident-insert-triple, `pnpm -s test
  packages/fuzz/src/delivery-order.test.ts`) found divergences ONLY where transactions
  shared an insert anchor. `marker-block` (turnInto/indent, LWW-by-id, no positional anchor
  dependency) was fully order-free across all 300 draws.
- Zettel counterpart: `deliveryOrderFree` / `rawDeliver`, `packages/fuzz/src/delivery-order.ts`;
  pinned by the regression `"regression: raw delivery diverges on two concurrent same-anchor
  inserts (coincident-insert minimal case)"` in `packages/fuzz/src/delivery-order.test.ts`.
- Routes to: **outcome 2** — undo reconciliation (Task 4) may rebase a transaction over its
  own subsequent local transactions (safe, no cross-agent raw delivery involved) without
  needing full rebase-over-everything; the remote coincident-anchor case remains a documented
  v1 edge (two remote agents' concurrent inserts at the same anchor can still interleave
  differently under raw delivery — out of scope for this slice, tracked separately).
- Status: regression committed

### Zettel (self) — cross-agent liveness LWW race is agent-name-ordered, not causally-ordered (does NOT diverge)
- Trigger: agent Z deletes position p, then undoes (revives p in place — real engine, same ids);
  a DIFFERENT agent A, whose name sorts BEFORE Z's, then deletes p again, causally AFTER the
  revive (built against the post-revive doc). Minimal instance: base `"p"`; agent "z" deletes,
  undoes; agent "a" deletes the revived `p` afterward.
- Root cause family: not one of the table's families exactly — a comparator-semantics gap.
  `pidCompare` (`packages/model/src/ids.ts`) is AGENT-FIRST then counter, so the liveness
  register's LWW winner is decided by agent name, not by causal recency. A same-agent chain is
  exact (monotonic counters), but a causally-later CROSS-agent write is only guaranteed to win
  when its agent name also outranks the earlier op's agent name. In the adversarial pairing
  above, "a" < "z" by pidCompare, so agent A's causally-later delete silently LOSES the race —
  `p` stays live, contrary to naive "last write wins" intuition.
- Delivery-order impact: re-ran the Task 1 survey (`packages/fuzz/src/delivery-order.test.ts`)
  with two new revive-family generators (`arbSameAgentDeleteReviveDelete`,
  `arbCrossAgentReviveThenDelete` in `packages/fuzz/src/arbitraries.ts`; 300 draws each,
  covering BOTH agent-name orderings) — **zero divergences**, run repeatedly. The asymmetry does
  NOT bite as a raw-vs-raw or raw-vs-rebase divergence: because the register's winner is the
  pidCompare-max over ALL ops that ever touch an atom (`spliceRuns`,
  `packages/model/src/ops.ts`), and max is commutative/idempotent, every causal delivery order
  agrees on the same (surprising-but-consistent) outcome regardless of interleaving. Pinned by
  `"regression: revive-family cross-agent race is order-free even in the adversarial agent-name
  pairing (asymmetry does not bite as a divergence)"` in `delivery-order.test.ts`.
- Zettel counterpart: `arbSameAgentDeleteReviveDelete` / `arbCrossAgentReviveThenDelete`,
  `packages/fuzz/src/arbitraries.ts`; the regression above, `delivery-order.test.ts`.
- Routes to: **outcome 2 stands** (Task 1's Bucket-2 classification is unchanged — divergences
  are still only at coincident-insert anchors). Task 8's escalation criterion (a genuine
  order-dependent divergence) was NOT triggered, so the counter-first Lamport-seeded comparator
  switch was intentionally NOT implemented in this slice. Flagged here so Task 10's ADR 012 can
  document the asymmetry itself as a known semantic caveat of the current agent-first
  comparator — a real "wrong-looking but convergent" edge, independent of whether it ever
  becomes a delivery-order bug.
- Status: property exists (regression committed); comparator switch not implemented (capture,
  not fix — time-boxed per the Task 8 brief).

### (add entries as they are remembered — one incident per entry, no matter how small)
