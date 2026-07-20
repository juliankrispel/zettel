# Undo slice — design spec

- **Status:** Approved for planning (Julian), 2026-07-20. Branch `undo-slice` off `main`.
- **Relates to:** `transaction.ts` (`invert`/`compose`/`rebase`, `TxMeta.undoGroup` already reserved),
  ADR 002 (anchor bias / mark expansion), ADR 006 (tombstones / cross-agent convergence), ADR 009
  (structural-sharing stable leaf versioning — the "cheap history" this slice cashes in), the Piece D
  lineage machinery (`lineage`/`prevLineage`/`epoch()`), the route-C verdict (named cheap history as
  future work). Last model-level milestone before M3.

## Purpose

Selective, mark-aware, barrier-bounded undo/redo — **undo-in-company**: undo *my* transaction while
keeping everyone else's edits. This is the last model-level slice before the M3 UI, and it is where a
family of already-load-bearing properties (correction-locality, mark expansion, delivery-order) either
gets pinned down with tests and ADRs or silently rots. The slice is designed so those properties are
**named and asserted**, not assumed.

Undo builds directly on machinery that already exists: `invert`/`rebase`/`compose` in `transaction.ts`
and `rebase.ts`, and `TxMeta.undoGroup`. Two gaps close here: `invert` currently **throws** on
`mark`/`island`/path-scoped ops, and there is no history/undo engine.

## Scope

**In:** `invert` becomes total (splice + mark real; island/path → barrier); a pure `History` value with
`commit`/`undo`/`redo`; caller-driven coalescing via `undoGroup`; the delivery-order experiment (run
FIRST — it is load-bearing, see §G); the correction-locality property family + named regressions; an
undo/redo fuzz op family; a deferral ADR (barrier semantics) and a paper-only anchor-contract ADR.

**Out (deferred, with ADR):** inverting island (table row/col) and path-scoped interior ops — these
become **undo barriers** this slice; the island-undo slice lifts the barrier. No time-based coalescing
in the model (the model has no clock; the UI owns burst detection).

---

## A. `invert` becomes total — never throws

`invert(t, before)` returns a **discriminated union**, barrier and tx mutually exclusive so "apply the
barrier's tx" is *unrepresentable*, not merely discouraged:

```ts
export type Inverted =
  | { readonly barrier: false; readonly tx: Transaction }
  | { readonly barrier: true };                 // NO tx field — mutually exclusive
```

- Splice and mark ops invert to a real `tx`.
- A transaction containing **any** island or path-scoped op returns `{ barrier: true }`. A *mixed*
  transaction (some invertible ops + one island/path op) is a **whole-transaction barrier** — we do not
  partially invert.
- `invert` itself throws for nothing. The undo **engine** (§C) — not `invert` — enforces that a barrier
  entry is uncrossable.

## B. Mark inversion by base-diff (the crux)

Marks are append-only CRDT ops (`doc.markOps` grows; `attributesAt` is last-writer-wins by
`pidCompare(op.id)`). So undoing a mark is **not** removing it from the list — it is appending a
neutralizing counter-op with a fresher id (mechanism), computed by **diffing against `before`**
(semantics):

`invert(markOp, before)`: over the op's range, for the op's **single key** (`markOp.type`), read
`attributesAt` segment-by-segment; emit **fresh-id** counter-ops **only over the sub-ranges the op
actually changed**, each restoring that segment's prior value **and boundary expansion** from `before`.
Append-only — never remove from `markOps`; LWW makes the counter-op win. Cost O(prior segments in range),
one key per op.

Why not blanket negation: `add bold [s,e)` over text that was *already partially bold* — a blanket
`remove bold [s,e)` would strip the older bold too. The base-diff restores only the segment the op
actually changed.

- **Correctness gate — solo `invert∘apply ≡ identity`, by projection:**
  `project(apply(before, inv(T))) === project(before)`, byte-for-byte.
  **This gate is projection equality *by design*, not store equality.** The store is deliberately **not**
  equal after undo — the op log grew (we appended counter-ops; ADR 006's tombstone-growth tradeoff, again).
  Undo restores the **reading**, not the **record**.
- **RED-first regression:** bold applied over already-partially-bold text; undo restores only the
  newly-bolded segment. Blanket negation fails the gate here — that is the discriminator.
- **ADR caveat (v1 semantic — precise, asymmetric rule).** `pidCompare` is **agent-first** (`ids.ts:9`),
  and counter-ops carry the **real undoing agent's** id (a synthetic highest-sorting agent is rejected on
  **attribution** grounds — the op log must not lie about authorship). So:
  - **Same-agent** (solo undo): the fresh higher counter always wins → exactness holds.
  - **Cross-agent** (undo-in-company): standard agent-first LWW — a concurrent peer's overlapping same-key
    mark with a **higher** agent id **survives** the undo; a **lower** one is **masked**.
  This is undo removing only *my* contribution where a higher peer overlaps — documented, and **pinned by
  characterization regressions in both directions** (not prose-pinned). Not "fixed" in v1; it is the semantic.

## C. `History` — pure, local-only, bounded

An immutable `History` value the **caller threads** alongside `Doc` (Doc stays clean — it is the
projection source and the differential oracle input; editor session state must not pollute it).

```ts
type EntryKind = "edit" | "undo";
interface HistoryEntry {
  readonly tx: Transaction;
  readonly base: Doc;          // snapshot the tx was applied to — near-free via structural sharing
  readonly undoGroup?: string;
  readonly kind: EntryKind;
  readonly invertible: boolean; // false ⇒ barrier entry
}
interface History { /* append-only log + redo eligibility marker; bounded depth */ }

commit(history: History, tx: Transaction, doc: Doc): History
undo(history: History, doc: Doc):  { doc: Doc; history: History }
redo(history: History, doc: Doc):  { doc: Doc; history: History }
```

- **Local-agent only.** Remote transactions **never enter** the log. This is what makes undo selective
  *by construction*: intervening remote edits live only in the current `doc` state, not the log; undoing
  `T` inverts against `T`'s stored `base` snapshot and reconciles against current `doc`.
- **The reconciliation strategy is chosen by §G, not pre-committed here.** §G's experiment has three
  possible good outcomes, and the spec must let it pick:
  1. **No rebase at all** — stable ids + tombstones make `inv(T)` directly applicable against the current
     doc regardless of intervening remote edits (the strongest, cleanest result).
  2. **Rebase over own subsequent local txns only** — the log has exactly these.
  3. **Rebase over everything** — if delivery is *not* order-free, the log design gains an explicit
     rebase-over-remote fallback (and pin (a)'s "selective by construction" is qualified accordingly).
  The plan implements the branch §G's measured outcome selects. Until §G runs, treat the strategy as
  **open**.
- **Bounded depth**, with **measured bytes/entry** recorded in the verdict. `base` snapshots are cheap
  via persistent structural sharing (ADR 009) but *cheap ≠ free* — profile the incremental retained
  bytes per entry; do not assume.
- **Eviction drops from the tail only** (the oldest entries), releasing their `base` snapshots for GC,
  and **never disturbs redo eligibility at the head**. The redo marker lives at the head; tail eviction
  is independent of it.

## D. Coalescing & barriers

Caller-driven via `meta.undoGroup` — **the model has no clock**; the UI owns keystroke-burst detection
and supplies the group label.

- Consecutive committed txns with **equal, defined** `undoGroup` pop as **one** undo unit.
- `undoGroup === undefined` ⇒ its own unit.
- A **barrier** entry (`invertible: false`) is its own unit and is **uncrossable**: `undo` stops at it
  and is a deterministic no-op (does not throw, does not skip past it).
- **Group-undo construction:** undoing a coalesced group `[t1 … tN]` (each with its own stored `base`)
  builds `U = compose(inv(tN, baseN), …, inv(t1, base1))` — **reverse order, each op inverted against its
  own base** (never a single blanket base for the group). The solo-exactness gate (§B) gains a
  **coalesced-group case**: `project(apply(base1, U)) === project(base1)`.

## E. Redo — standard entry-inversion one level up

Redo does **not** invert the undo-txn "against the current state" — that would break `invert`'s contract
the moment anything landed after the undo. Instead:

- `undo` computes `U` (the reconciled inverse), applies it, and **commits an ordinary History entry**
  `{ tx: U, base: <doc-before-undo>, kind: "undo" }`.
- `redo` is then the *same* operation one level up: `invert(U, U.base)` — same code path, same gates.
- A fresh **edit** commit clears redo eligibility (standard linear redo semantics).
- **Regression:** undo → remote edit → redo → deterministic result, projection sane (the reason `U.base`
  is stored rather than re-deriving against a moved current state).

## F. Gates & properties

- **Correction-locality — promoted to a *named property family*** in `@zettel/fuzz`: an edit outside
  block B changes B's corrected parent **only if** B's parent chain intersects the edit. Already
  load-bearing (it is what makes route-C's local-patch valve sound); this slice makes it explicit and
  asserts it over the marker corpus.
- **Adoption-flip regression:** an edit creates an orphan that correction adopts; a concurrent edit lands
  nearby; undo the first edit → the projection diff is **confined to the undone edit's neighbourhood** —
  no spooky movement elsewhere.
- **Mark-expansion regression:** undo of an insert at a mark boundary restores the mark's expansion state
  **bit-for-bit** (ADR 002 makes this exactly checkable).
- **Remote-delete-then-undo:** my insert; a concurrent remote delete removes its content; I undo my
  insert → **deterministic no-op** (the inverse delete targets an already-tombstoned id) — no
  resurrection, no throw.
- **turnInto round-trip regression (welds undo to route-C at their seam):** paragraph → heading → undo.
  The blockType is restored by §B's counter-op; **route-C's fast path is taken in both directions**
  (`parentMapChanged === false` twice, `forestVisits ≤ dirty + depth`); no cache residue. This is the
  route-C A→B→A toggle reborn as an *undo* test — the undo's counter-op must present to the projector
  identically to a hand-authored reversal.
- **Undo/redo fuzz op family:** extend the differential/fuzz corpus with random undo depths interleaved
  with concurrent edits, in both orders.

## G. Delivery-order experiment — runs FIRST (load-bearing, not a rider)

Pin (a) of §C — local-only History being *selective by construction* — **depends** on op delivery being
order-free. So this runs first and gates §C's reconciliation strategy.

Assert across the corpus (existing concurrent-pair families + the new undo/redo family):
**`apply ops in any causal-order-respecting delivery ≡ rebase-delivery`.**

**"Any order" means causal-order-respecting delivery, NOT arbitrary permutation.** An arbitrary shuffle
can deliver an op before the op that created its anchor/target — a counterexample **no real transport can
produce**, which would falsely push §C to outcome 3. The property, and the shuffle generator, are pinned:

- **per-agent order preserved** (an agent's ops arrive in the order it issued them);
- **cross-agent concurrent ops in any interleaving**;
- **ops with missing dependencies buffer until integrable** (Yjs-style) — never applied against a state
  lacking their anchor/target.

The ADR states the property **with this qualifier**.

- **Holds →** write the ADR: *transport is order-free op delivery; rebase is a purely local instrument*
  (undo, staging, composition). This settles the sync open question's hardest fork. §C picks outcome 1
  or 2.
- **Fails →** the **minimal counterexample** is the deliverable — captured as a regression **and** a
  `docs/war-stories.md` entry; §C takes outcome 3 (rebase-over-everything fallback). **Time-boxed: we
  capture the counterexample; we do NOT fix the delivery model in this slice.** Prime suspects:
  island-replace racing a path-scoped interior edit; composed multi-op transactions under raw delivery.

## H. Anchor-contract ADR — paper only

An ADR reserving `resolveAnchor → { position: number; exact: boolean }`, with `exact` **always `true`
today**, so archival epochs can land later without retrofitting every M3 consumer written against the
current `number`-returning signature. **No implementation this slice** — the ADR is a pre-commitment.

---

## Correctness invariants (the acceptance spine)

1. **Solo undo is exact (projection):** `project(apply(before, inv(T))) === project(before)` for every
   invertible `T` in the corpus — including mark ops (§B).
2. **Undo-in-company is local:** undoing `T` with intervening remote edits leaves those edits intact and
   confines the projection diff to `T`'s neighbourhood (§F adoption-flip).
3. **Barriers are uncrossable and total:** an island/path txn in history stops undo deterministically;
   nothing throws (§A, §D).
4. **Redo round-trips:** `edit → undo → redo` restores the pre-undo projection; `undo → remote → redo` is
   deterministic (§E).
5. **No resurrection:** undo of an edit whose content was concurrently deleted is a no-op (§F).
6. **Delivery order-freeness** (over *causal-order-respecting* deliveries, §G) holds over the corpus, or
   its failure is a captured counterexample.

## Testing strategy

- **Differential/fuzz** (`@zettel/fuzz`): the undo/redo op family, correction-locality property family,
  delivery-order property, all against the pure-`project` oracle.
- **Unit regressions** (`packages/model`): partial-bold overlap (§B RED-first), remote-delete-then-undo,
  redo-after-remote, barrier-uncrossable, mark-expansion-boundary, coalescing-by-undoGroup.
- Every RED-first regression demonstrated RED before its fix; non-vacuity where a gate could pass
  vacuously.

## Rough file map (finalized in the plan)

- `packages/model/src/transaction.ts` — `invert` total (barrier union); mark inversion by base-diff;
  `compose` unchanged.
- `packages/model/src/history.ts` *(new)* — the pure `History` value + `commit`/`undo`/`redo`.
- `packages/model/src/history.test.ts` *(new)* — unit regressions.
- `packages/fuzz/src/arbitraries.ts` / `properties.ts` — undo/redo op family; correction-locality +
  delivery-order property families.
- `packages/fuzz/src/*differential*.test.ts` — wire the new families.
- `docs/decisions/012-undo-barriers-and-delivery-order.md` *(new)* — barrier deferral + delivery-order
  outcome (ADR or, on failure, a `war-stories.md` entry).
- `docs/decisions/013-anchor-resolve-exactness.md` *(new)* — paper-only `{position, exact}` reservation.

## Addendum (2026-07-20, mid-execution) — Revive-in-place: liveness becomes a convergent register

**Why:** Task 5's fuzz surfaced a Critical correctness bug. `invertSplice` undoes a delete by
**re-inserting** the deleted content **reusing its original position ids**. Because tombstones retain
those ids forever (ADR 006), the resurrected content collides with its own tombstone — one `PositionId`
now appears twice — and `spliceRuns` (which anchors inserts after *every* atom matching an id) then
double-applies anything anchored there. Confirmed in **pure local use**: type `"ajvea"`, delete `"vea"`,
undo, insert `"X"` at the revived `v` → `"ajvXeaX"` (the `X` duplicated). `materialize`/`project` show
the correct *reading*, so every prior gate missed it — the corruption is in the **id-space**.

**Decision (ADR 006-consistent): undo restores identity, not a lookalike.** Undo of a delete does NOT
re-insert; it **revives the tombstones in place**. This makes deletion **non-monotone**, so per-position
liveness becomes a **convergent LWW register**.

**Mechanism (forced by the sumtree's perf model — liveness must stay materialized on the run, not in an
external log, or O(log n) queries die):**
- Each `Run` gains `livenessId?: PositionId` — the id of the highest delete/revive op that set this
  span's liveness (absent ⇒ never explicitly touched ⇒ lowest priority). `recompress` merges spans only
  when `livenessId` matches too (alongside `deleted`/`attrs`/contiguity).
- **Delete and revive both carry a liveness op-id, REQUIRED at construction** (symmetric — pin (a) needs
  both race directions). A position's liveness = the action (`delete`→dead / `revive`→live) of the
  **`pidCompare`-max** op that has targeted it. `applySplice` overrides a span's `deleted`+`livenessId`
  only when the incoming op-id wins `pidCompare`. The id is threaded through delete construction from the
  acting agent's allocator (like mark counter-ops). **Required, not optional:** optional would re-ship this
  very bug class — `delete → undo → delete` where the second (id-less) delete loses to the revive
  permanently, making undone content undeletable in ordinary solo editing. Requiredness also makes the
  ripple *safe*: the compiler enumerates every delete-constructing call site, so no legacy path survives
  silently, and it closes the model's last anonymous op (attributed deletes also feed the future
  agent-withdrawal story).
  - **Required-on-ops ≠ rewrite-old-state:** a legacy deleted run with **no** `livenessId` compares as
    **−∞** — any id-carrying op overrides it. We do not retrofit existing tombstones; only new delete/
    revive *construction* must carry an id.
- Revive is carried as an extension of `Splice` (`reviveIds?: PositionId[]` + the op's `livenessId`),
  reusing the `applySplice` path — not a new op type. A pure revive is `{op:"splice", deleteIds:[],
  reviveIds:[…], livenessId}`.

**How each pin is satisfied:**
- **(a) resolution rule:** `pidCompare` LWW over delete/revive ids per position; **both race directions**
  (delete-newer→dead, revive-newer→live) as characterization tests. **Plus the cross-agent edge:**
  `pidCompare` is agent-first, so a *causally-later cross-agent* delete does **not** automatically win
  over a lower-agent revive — same-agent chains stay exact via `max+1` seeding, but a causally-later
  cross-agent delete case is a required characterization test (documenting, not fixing, the asymmetry).
  **Pre-committed escalation:** if R3's survey shows this edge actually biting, the liveness-op family
  switches to **counter-first compare with Lamport-seeded counters** — a comparator-local change for the
  liveness ops only, NOT a `pidCompare` rewrite.
- **(b) re-measure delivery:** re-run Task 1's delivery-order survey with revive ops in the generator —
  the Bucket-2 classification was measured on a corpus without them, and Task 4 builds on it. The survey
  must include a **same-agent `delete→revive→delete` chain AND a causally-later-cross-agent-delete chain**
  (the edge from pin (a)).
- **(c) store integration:** revive flows through `liveLength`/`epoch`/`changedChunks` (a revived span
  changes its chunk). Non-vacuity RED: suppress revive's leaf-touch reporting → the projection
  differential must fail.
- **(d) no-growth + id-uniqueness:** `delete→undo→redo` cycles keep `positionCount` constant (revive
  flips liveness, never inserts); the **id-uniqueness invariant** (no `PositionId` appears twice in the
  sequence, live or dead) is **the gate that should have existed since M0** — assert it **corpus-wide**
  (add it to the existing differential/convergence harness, not only the new revive tests).
- **(e) payoff:** bolded-then-deleted-then-undone text comes back with its marks covering it
  bit-for-bit (revive restores the exact ids the marks anchor to — impossible with re-insert).

**Scope:** three tasks inserted before the current Task 6 — **R1** liveness register + revive op
(runs/ops/spliceRuns + store integration + the corpus-wide id-uniqueness invariant, pins a/c/d), **R2**
`invertSplice` emits revive for the delete case (pins d/e; updates Task 5's dup-regression to assert NO
duplication; solo-exactness still holds), **R3** re-run the delivery survey with revive (incl. the
same-agent and cross-agent chains) + reclassify (pin b). ADR 012 records the register + the symmetric-LWW
rule + the pre-committed counter-first-Lamport escalation. **Task 8** discloses span-merge fragmentation
(merge now also requires matching `livenessId`, so tombstone-adjacent spans fragment more) in the memory
bytes/entry numbers.

## Sequencing

1. **§G delivery-order experiment first** — its measured outcome selects §C's reconciliation strategy.
2. §A `invert` total + §B mark base-diff (with the solo-exactness gate).
3. §C `History` + §D coalescing + §E redo.
4. §F gates & fuzz families.
5. §H anchor ADR (paper).
6. Verdict — including measured bytes/entry (§C) and the delivery-order result (§G).
