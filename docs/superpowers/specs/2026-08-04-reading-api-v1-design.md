# The Reading API v1 — safe reads by construction

- **Date:** 2026-08-04
- **Status:** Design, approved in brainstorming. Not yet planned, not yet built.
- **Milestone:** *The Reading API* (`docs/roadmap.zettel`), whose slot opened when
  `agent/fallback-observability` merged (`454ea10`).
- **Governing constraint:** [ADR 022](../../decisions/022-keypress-derived-state-locality.md) —
  nothing downstream of a keypress may be O(record).
- **Input:** [the keypress fallback audit](../audits/2026-08-03-keypress-fallback-audit.md),
  whose 14 rows are this milestone's backlog. **Rows 3 and 5 are this slice's scope.**

## The thesis, and the proof that it is already true underneath

The milestone's goal is to convert the O(record)-read class from *detected* (sinks, gates —
what the fallback-observability branch shipped) to *unwritable*.

The audit's worst finding is the demonstration. `hasChildBlocks`
([mount.ts:740](../../../packages/view-dom/src/mount.ts)) walks every run and calls
`infoForMarker` per live marker; `blockInfoForMarker` in turn does
`[...doc.store.runs()].find(...)` to fetch the run for a marker id **it was already given**.
Meanwhile `blockInfo(caretOffset)` — one frame up the same call chain — already calls the
bounded `doc.store.blockAt(caretOffset)`, gets a `markerId`, and then throws that bound away.

The bounded implementation is not missing. `sumtree.ts` carries `idIndex: IdMap<Leaf>`, a
persistent HAMT giving O(log n) id → leaf, and its `blockAt` is summary-guided O(log n). The
record scan exists because **the interface offers the unbounded method and does not offer the
bounded one.** That is the whole thesis, and v1 is its smallest honest proof.

## Scope

**In:** audit rows 3 and 5 — `input-rule-ops.ts`'s `blockSpanAt`, and `mount.ts`'s
`blockInfoForMarker` / `hasChildBlocks` / `isBlockEmpty`.

**Out:** everything else in the audit table. The table is the backlog, not the v1 spec.

### One in-scope function is not in the audit, and that is a finding

`mount.ts`'s `onEmptyLastLine` walks `doc.store.runs()` on the Enter path and **appears nowhere
in the audit** — not in row 5, not anywhere in the table. It was found by this design's own
reading of mount.ts, not by the survey that was supposed to have enumerated exactly this.

It is included in v1 because the `blockSpan` query row 5 already demands covers it with **no new
method** — so it costs nothing under the no-anticipation rule — but it is labelled here rather
than folded silently into "row 5", because the two facts it carries are worth more than the
function is:

- **The audit's row-5 sweep is incomplete.** It missed a record walk in a file it read in full,
  on a keypress path. The audit is this milestone's query catalog, so a gap in it propagates.
- **Therefore the catalog is a starting point, not an inventory.** Later slices reading rows off
  the table should re-walk the file rather than trust the row's function list.

### Two shapers, and the count is honest

v1 is shaped by two clients, not three. The roadmap's seed said *"the attention panel consumes
only the Reading API from its first line"* — **that premise is wrong and is corrected here
rather than routed around.** `tools/newsprint/web/attention.ts` is on main, 254 lines, and
contains zero record reads: no `Doc`, no `store.`, no `materialize`. `buildAttention(events,
opts)` is a pure fold over an arrival-event log, and `entrySummary` renders
`"cc/codex · 9 revisions · 2m"` — seat, count, noun, claimed span, no record text. The panel is
built and record-blind by design. It cannot be the greenfield client that keeps a *query*
catalog honest; it is closer to being the reference instance of the other primitive.

The seed was early, not wrong about the destination — see the named follow-up list.

## Decisions

Each was taken deliberately in brainstorming; the rationale is recorded because the reasoning
is the reusable part.

1. **Slice 1 proves the interface on real clients rather than designing it on paper.** An
   interface shaped by nobody is a function wearing an API's name.
2. **Two clients, not one.** Rows 3 and 5 demand genuinely different reads — run-by-id and
   block-span-with-text — and two different needs is the minimum for an interface to have a
   shape at all. Row 5's mount.ts half dominates the work either way, so row 3's marginal cost
   is small and buys the difference.
3. **The narrow index, not the general fold.** Frameworks are extracted from working instances,
   not delivered to their first caller. The index is written *in fold shape* so that the later
   extraction — once this index and the attribution envelope index both exist — is a mechanical
   unification of things that already share a signature, not a migration.
4. **Lineage-memoized with the fallback reported, not a long-lived owned index.** The deciding
   argument is the failure-mode inversion: a missed memo returns slow answers; a desynced
   long-lived index returns *wrong* ones. This architecture's whole verdict is that its failures
   are bad readings over an intact record, never silent corruption, and a second stateful thing
   tracking the document is the two-authorities pattern that
   [ADR 023](../../decisions/023-editor-derives-from-store.md) just spent a branch eliminating
   one layer up. We do not rehire it at smaller scale for a milestone sentence.
5. **Enforcement by type, within migrated layers; the door and its ratchet are their own slice.**
   A `Reading` that structurally lacks `runs()` makes *"not an option the type system offers"*
   literally the compiler's sentence for the scope it covers, which beats any lint rule there.
6. **The txn hint is taken in v1, and is verified rather than trusted.** A `(state, txn) => state`
   that never receives a txn is a fold in name only, and input rules fire on Space — the miss is
   a known recompute on the headline keypress path, not a hypothesis worth measuring first.

**Revisit condition:** the option rejected in (4) as a layering change — maintaining the index
inside the sumtree's `Built`, path-copied alongside `idIndex` — becomes the right answer if
mark ops ever migrate into the store. Today `markOps` lives on `Doc`, so the store would have
to learn mark space to maintain it, and that is a change to the repo's cleanest boundary in a
backend that has just finished stabilizing. If marks move, this decision is reopened.

## Architecture

A new module `packages/model/src/reading.ts` exporting the `Reading` interface and
`readingOf(doc, hint?)`. `@zettel/model` is the home because both proving clients
(`packages/editor`, `packages/view-dom`) already depend on it and the index needs `markOps` and
store internals.

`Reading` **structurally lacks `runs()`, `chunks()` and `markOps`**, and there is no path from a
`Reading` back to the `Doc` it was made from. A layer holding a `Reading` cannot write an
unbounded read — not a rule it might break, a method that does not exist.

### The narrowing must survive the return values

**Every value a `Reading` returns is plain data**: ids, offsets, strings, and small frozen
structs. Never an iterator, never a live reference to the store or the doc, never an object with
a `.store` three fields deep. A single leaked reference restores the path back to the `Doc` and
the compiler-enforcement claim quietly dies. This is stated in the module header and proven by
the types: `BlockInfo` is `{ markerId, off, type, parent }` and `BlockSpan` is
~~`{ key, type, text, contentStart }`~~, both frozen, both closed.

> **Struck 2026-08-05 (final review). `BlockSpan`'s field list is three fields wrong as written.**
> It shipped as `{ key, structuralType, effectiveType, text, contentStart }` — five fields, and
> critically **no field named `type` at all**. That is not drift: it is the fix a reverted
> regression earned. A migration that read the structural type where the old code was mark-resolved
> minted a second list nested inside the first, so neither meaning is allowed to hold the short
> name any more, and a migrator who "just uses `.type`" now gets a compile error instead of a
> nested list. `BlockInfo`'s list is correct as written — its `type` IS the mark-resolved one,
> because a `BlockInfo` has no structural half to confuse it with.

`readingOf(doc)` is cheap and callable per keypress — a memo lookup, never a build. If it ever
becomes a build, every migrated call site is worse than what it replaced (gate 4).

## The v1 surface

Five methods, each traceable to a row that demands it. Nothing added on anticipation. Cost class
lives in each signature's doc comment.

| method | cost class | demanded by |
|---|---|---|
| `blockAt(offset): PositionId \| null` | O(log n), summary-guided | mount.ts's `blockInfo(caretOffset)`, which already calls it |
| `blockInfo(markerId): BlockInfo \| null` | ~~O(log n) + O(1) index~~ | row 5's `blockInfoForMarker` — the whole row |
| `blockSpan(markerId): BlockSpan \| null` | ~~O(block length)~~ | row 5's `isBlockEmpty`, and `onEmptyLastLine` (not an audit row — see Scope) |
| `blockSpanAt(offset): BlockSpan \| null` | ~~O(log n) + O(block length)~~ | row 3's `blockSpanAt` |
| `hasChildren(parentId): boolean` | **O(1)**, parent-keyed index | row 5's `hasChildBlocks` |

> **Struck 2026-08-05 (final review). Three rows of this table are missing a term the shipped
> signatures carry.** Task 7 forced an `O(claims standing on THIS marker)` term into `blockInfo`,
> `blockSpan` and `blockSpanAt`: resolving a block's EFFECTIVE type means ranking that marker's own
> `blockType`/`parent` claim sets, and that is **not** dominated by the other terms — claims on a
> marker are not bounded by its block's length, so a one-character block carrying many `blockType`
> claims inverts the two. The shipped costs are:
>
> | method | shipped cost class |
> |---|---|
> | `blockInfo(markerId)` | O(log n) `offsetOf` + O(1) index lookup + **O(claims on this marker)** |
> | `blockSpan(markerId)` | O(block length) via `runsFrom` + **O(claims on this marker)** |
> | `blockSpanAt(offset)` | O(log n) + O(block length) + **O(claims on this marker)** |
>
> Each method's own doc comment states it; only this table was left behind. `hasChildren`'s `O(1)`
> stands and is the one row measured rather than reasoned — it deliberately does **not** rank
> claims (liveness is not mark-resolved), which is what keeps it free of every loop including the
> bounded ones.
>
> **A fourth cost this table never had a column for**, added here because the whole point of the
> table is that a caller can price a read from it: on a memo MISS with a verifiable hint, the
> `Reading`'s construction folds each hinted transaction in **O(markers)** (`foldTxn` copies
> `byMarker` and re-derives `childCounts`). That is per-`readingOf`, not per-method, and it is why
> the acceptance sentence below no longer says the hint path is "bounded".

### The boundary hazard — REFUTED as stated, and re-pointed at the real one

**Struck, 2026-08-04, by measurement taken before Task 1 was dispatched.** This section originally
justified `blockSpanAt` as a method by claiming that `store.blockAt`'s **strictly preceding**
contract diverges from row 3's **at or before** semantics, so that composing them naively "returns
the block *before* the right one" at a block's `contentStart`. **That is false.** The existing
`blockSpanAt` was run against `store.blockAt` at every offset of a two-block doc:

```
off=0 blockAt=null  spanAt=null   off=4 blockAt=a:0   spanAt=0.YQ  ("one")
off=1 blockAt=a:0   spanAt=0.YQ   off=5 blockAt=a:10  spanAt=10.YQ ("two")
off=2 blockAt=a:0   spanAt=0.YQ   off=6 blockAt=a:10  spanAt=10.YQ
off=3 blockAt=a:0   spanAt=0.YQ   off=7,8 blockAt=a:10 spanAt=10.YQ
```

They agree at **every** caret offset, `contentStart` included, because a block's `contentStart`
is its marker's offset + 1 — the two definitions are one statement shifted by the marker itself.
The correct composition is plainly `blockSpan(blockAt(offset))`, with no adjustment.

The refutation is kept rather than edited away, because the paragraph it replaces was the stated
reason for a method and for a pinned gate, and a rationale that was wrong is content.

**`blockSpanAt` still stands**, on the only leg it ever needed: row 3 demands exactly that shape,
so it is a demanded read, not an anticipated one.

**The real hazard is one composition over.** `mount.ts:740` warns about `blockAt(offsetOf(markerId))`
— asking `blockAt` about a **marker's own offset**, which does return the preceding block (at
off=4 above, `blockAt` gives `a:0`, not `a:10`). That is marker→block, not offset→block; the two
were conflated. `Reading` defuses it by construction: `blockInfo(markerId)` answers that question
directly, so no caller composes it by hand.

So, re-pointed:

- **Both doc comments state the real asymmetry:** `blockAt` is strictly preceding and must never
  be asked about a marker's own offset — `blockInfo(markerId)` is that question's answer — and
  both methods say so.
- **The boundary gate pins marker-offset versus caret-offset behaviour**, still probing a block's
  `contentStart`, one before, and one after.
- **The refuted equivalence becomes a guarded one.** `blockAt` and `blockSpanAt` agreeing at every
  caret offset is a real invariant that fell out of the measurement, and it earns a property row
  in the same gate: if they ever diverge at a caret offset, a contract changed and the gate says
  so. Nothing measured gets thrown away.

## The index

### State

Per live marker, the **live claim sets** for `blockType` and `parent` — not just the winners.
This is forced by [ADR 019](../../decisions/019-retirement-by-name.md): a retirement names an op
id, and retiring the current winner must promote the runner-up, which is impossible from a
winner-only state. Claim sets are bounded by the claims on that marker, never by the record.

Alongside it, a **`parent → children` index**, which is what makes `hasChildren` O(1) rather
than "arguably linear".

### Update

A pure `(state, txn) => state`, folding the txn's ops in order: splice ops that add, remove or
revive markers; mark ops claiming `blockType` / `parent`; and `remove` ops retiring a claim by
name. Mark claims attribute to a marker **by position id, not by resolved offset** — `blockType`
and `parent` are both non-expanding in `markConfig`, so their anchors are ids and attribution
needs no offset resolution.

The update function takes no other inputs, its invalidation is driven only by observed txns, and
a one-line comment names it a future `derive()` instance. When the primitive is eventually
extracted — at the point where two hand-built folds exist, this one and the attribution envelope
index — the memo wrapper below is the framework and this index is its proof.

### The wrapper

Memo keyed on `(store.lineage, markOps identity)`. A hit returns. A miss tries the hint; failing
that, it recomputes and reports through the `FallbackSink` under layer `"reading"`.

**Memo capacity, decided before the probe chain demonstrates it.** The memo is **not** a single
slot. `mount.ts:1731` builds synthetic probe docs in a loop, and a one-slot memo keyed on
`(lineage, markOps)` would have every probe evict the live document's entry — so the next real
keypress pays `foreign-lineage` for the crime of having probed.

**The memo is a `WeakMap`, and an LRU is rejected.** Eviction-by-reachability is exactly the
semantics wanted: any doc someone still holds stays fast *by construction*, probe docs' entries
die with the docs, and there is no capacity number to tune — which matters, because any fixed
LRU capacity merely re-admits probe-thrash under a bigger storm.

**Keyed on the `RunStore` object, not on its `lineage` symbol** — the mechanism is corrected
here, the reasoning above is unchanged. Symbols as `WeakMap` keys are ES2023, and while the
repo's Node floor clears it (`engines.node >= 22.18`, running v22.22.2), **`tsconfig.base.json`
and `tsconfig.json` both pin `"lib": ["ES2022"]`**, under which it does not compile. Measured,
not assumed:

```
lib ES2022 → error TS2344: Type 'symbol' does not satisfy the constraint 'object'
lib ES2023 → clean
```

Raising `lib` repo-wide is an ambient-type change to every package and does not belong inside
this slice. The store object is the better key regardless: it is what the symbol was standing in
for, its reachability is exactly the doc's, and it needs no language-level change. Lineage
symbols keep their separate role as the hint chain's joint identity below — symbols as *values*
are unaffected. The entry holds the `markOps` reference alongside the state, so `markOps`
identity is checked on a hit.

### The hint, and its verification

A hint is **a chain** — `readonly Txn[]` — not a single txn. One txn is the wrong unit for the
scenario this milestone serves: a local dispatch and a peer arrival in the same frame is the
routine case under co-typing, not the exotic one, and a single-txn hint would miss its
before-endpoint on the second and recompute the whole frame. A foreseeable recompute storm on
the duel path is not something to meet in production.

**A hint is verified, never trusted — and the endpoints are data, not prose.**

> ### CORRECTED 2026-08-04 — the triple named the wrong referent
>
> **Struck:** a link was specified as `{ txn, beforeLineage, afterLineage }`, verified by `lineage`
> **symbol identity** at every joint, on the argument that a process-unique unforgeable symbol
> cannot decay into a length check.
>
> The unforgeability was never in doubt. **The referent was wrong.** `lineage` names the *store*;
> `IndexState` is a function of the pair *(store, markOps)* — which the memo's own hit condition
> already knew, checking `cached.markOps === doc.markOps` alongside store identity. The
> verification rule checked only half of that, so the two halves of one cache disagreed about what
> identity means. A **mark-only txn reuses the store object** (`ops.ts:63`), so two docs share a
> lineage and differ in mark log, and an *honest* chain could verify against state that does not
> describe the presented doc — then be memoized under it.
>
> Measured, not argued: read `base`, read `marked` (same store, `turnInto` applied), present
> `spliced = apply(base, splice)` with an honest single-link chain from `base`. The chain verified,
> and the folded state carried blockType-claim counts `[1,0,…]` against the oracle's `[0,…]`.
>
> **The war-story sentence:** *a verified token proves you hold what it names — it cannot prove its
> name was the right question.*
>
> **And carrying the store object alone re-creates the defect one field over**: a first joint
> comparing `S === S` still verifies when the divergence was only ever in the mark log.

**A link carries its endpoints as the PAIR.** `Doc` is the canonical holder of `(store, markOps)`,
so a link carries the doc references themselves — `{ txn, before, after }` — recorded by the seam
**at the moment it applies**, the only moment both docs are in hand. Every joint compares **both**
identities:

```
chain[0].before.store === cached.store  &&  chain[0].before.markOps === cached.markOps
link.after            ≡  next link's before      (both fields, every joint)
last.after            ≡  presentedDoc            (both fields)
```

Two `===` per joint, zero new concepts: **index identity is doc identity.** Retention is not a
concern — links are ephemeral read-time arguments; only the `WeakMap` persists.

**Any broken link rejects the whole chain**, and the read recomputes, counted, with reason
`hint-rejected`. **Each of the four verification conditions earns its own mutation**: in the task
whose thesis is that decay is impossible, catching only a total collapse is not enough.

This is what keeps the whole structure fail-slow. A missed memo is slow and correct; folding a
txn the doc did not actually absorb would be silently *wrong*, which is the exact failure-mode
inversion decision (4) rejected. Seams that know their txns — `dispatch`, `applyExternal` — know
them in order and will always pass verification. A future caller that guesses is loudly
recomputed rather than quietly believed.

### Reasons

Layer `"reading"` emits: `cold-start`, `foreign-lineage`, `hint-rejected`, `mark-log-changed`.
Each gets a positive control, and the reason table lives beside the sink in the shape
`threads.ts` / `projector.ts` / `sumtree.ts` already use.

### Where hints come from, and the honest boundary

`dispatch` and `applyExternal` both know their txns, so ordinary typing, input-rule conversions,
undo/redo and peer arrivals are hinted and stay fast. The one unhinted caller in scope is the
probe chain at ~~`mount.ts:1731`~~ — but it builds each doc as `probe = apply(probe, tx(...))`, so
it *has* the txs and passes them, which is within row 5's call-site surgery.

> **Struck 2026-08-05 (final review): the coordinate, not the claim.** There is no single probe
> site. Four commands build probe docs (`setBlockType`, `toggleList`, `indentItem`, `outdentItem`)
> and Task 9 routed all four through **one** helper, `advanceProbe`, which is the only place a
> probe doc advances and the only place a probe hint is recorded. Cite the symbol. This branch
> measured that re-deriving the same three sites' line numbers produced a **third distinct set**,
> i.e. the coordinate named a hypothetical file state that never existed in the repo — a symbol
> fails loudly, a coordinate fails silently, and this one was already silently wrong when the
> report quoted it.

**Any caller that neither hits the memo nor offers a verifiable hint recomputes.** That is the
boundary, stated plainly, and it is the sentence the acceptance criterion inherits.

## Migration — call-site surgery only

`blockInfoForMarker`, `hasChildBlocks`, `isBlockEmpty` and `onEmptyLastLine` (the last not an
audit row — see Scope) in mount.ts; `blockSpanAt` in input-rule-ops.ts. Signatures take
`Reading`; call sites construct it from the doc they already hold.

~~**Nothing else in mount.ts changes.**~~ Its ~2900 lines and DOM-weld debt are their own future
slice. A migrator who also refactors produces a diff in which the API change and the cleanup are
indistinguishable — the same one-intent-per-diff rule as repair-vs-groom.

> **Struck 2026-08-05 (final review). Task 9 changed more of mount.ts than this sentence allows,
> and it was right to.** Threading the hint chain added `readingFor` (the mount's own memo-aware
> read, with a terminal-identity check), `advanceProbe` (the one place a probe doc advances and
> records), the `pendingHints` buffer they share, and rewrote the four probe sites from bare
> `apply` to `advanceProbe`. The intent behind the sentence — no opportunistic cleanup rides along
> — held: every one of those is hint-chain surgery, and the DOM-weld debt is untouched. But the
> sentence as written is false at HEAD, and a reader auditing the diff against it would find the
> spec accusing the implementation. State the rule as *no change outside this milestone's own
> subject*, which is what was actually enforced.

~~**One comment is replaced, not left standing:** mount.ts's warning about `blockAt`'s
strictly-preceding contract becomes a pointer to `blockSpanAt`. A warning describing a hazard
that no longer exists is marker-archaeology in miniature; comments must postdate their reality.~~

> **Struck 2026-08-05 (final review): the hazard did not go away, so the comment was KEPT and
> re-pointed instead.** This paragraph assumed `blockSpanAt` dissolved the strictly-preceding trap.
> It does not: `blockSpanAt` takes a **caret** offset, and the trap is asking `blockAt` about a
> **marker's own** offset, which still answers with the block BEFORE it. The answer to that
> question is `blockInfo(markerId)` (Task 7), not `blockSpanAt`. So mount.ts's warning stands, now
> pointing at `blockInfo`, and it is joined by two more in `reading.ts`. All three cite the
> BOUNDARY test in `reading.test.ts` — which asserted only half the claim until the final review,
> and now asserts both. The doctrine in the struck sentence is still right; it was applied to the
> wrong fact.

## Gates

1. **Differential gate.** The incremental step equals a **frozen** recompute oracle across the
   shared op corpus, including mark-heavy shapes: LWW supersession, ADR 019 retirement by name,
   and retirement-promotes-runner-up specifically. Frozen-oracle rule applies to the recompute
   side. Its role is stated precisely in the test's own header: it proves the update function
   **correct**, not that it is the wall between us and corruption — under this design a miss is
   merely slow.
2. **Compound-member gate.** The corpus's input-rule and indent-batch members assert the hinted
   path stays fast *and* byte-equal to the oracle, and so does **the two-txns-one-read shape**
   (a local dispatch and a peer arrival between two `readingOf` calls). **Two red-proof
   mutations, both of which must go red through verification rejecting the chain and never
   through a wrong answer reaching the assertion** — that proves the guard rather than the happy
   path: (a) corrupt the hint outright; (b) **a chain of the correct length with one swapped
   ~~lineage symbol~~**, which is the mutation that would survive any check that had decayed into
   counting links.

   > **Struck 2026-08-05 (final review): there are no lineage symbols on a `HintLink`.** This is
   > correction-ledger item 2 reaching the gate list. A link was first specified as
   > `{ txn, beforeLineage, afterLineage }` and verified by `lineage` symbol identity; `lineage`
   > names the **store**, while the index's identity is the **pair** `(store, markOps)`, so a
   > mark-only transaction (which reuses the store object) let an honest chain verify against a
   > memo entry that did not describe the doc being read. Links carry `Doc` endpoints and are
   > verified with `sameDoc` on **both** fields. The mutation this gate actually runs is the
   > equivalent one in the shipped shape — one swapped `before`/`after` **doc** — plus, per the
   > identity-predicate rule this branch earned, a per-FIELD mutation of `sameDoc` itself, because
   > dropping `store` alone left 14/14 green until someone tried it.
3. **Boundary gate.** `blockAt` and `blockSpanAt` pinned at a block's `contentStart`, one before,
   one after.
4. **Call-count gate.** `hasChildBlocks` at O(1) index lookups; no `runs()` materialization on
   the migrated path; `readingOf` proven to look up rather than build. Plus **the eviction test**,
   which the `WeakMap` choice makes deterministic rather than probabilistic: hold the live doc,
   run N probe docs through, then assert the live doc's next read is a memo hit — **zero
   recomputes, counted through the sink**. Counted, never timed — this repo has no wall-clock
   assertions and does not gain one here.
5. **Fallback-reason gate.** One positive control per reason, asserting exact reason lists rather
   than counts, matching the three instrumented layers.

## Acceptance

**The headline the slice report leads with:** `hasChildBlocks` goes from quadratic to linear —
in fact to O(1) — because a bound that was already computed stops being thrown away. That is the
Reading API's whole thesis in one before/after.

**The milestone sentence, honestly amended** (edited here rather than after a reviewer catches
it): ~~*bounded on the memo-hit and verified-hint paths; every other read recomputes, counted,
reasoned, and pinned*~~ — **corrected 2026-08-05, by a reviewer who did catch it:**

> ***Bounded on the memo-hit path; the verified-hint path folds in O(markers) instead of
> recomputing in O(record) — counted, reasoned, and pinned*** — converging to
> bounded-by-construction as the reconcile-axis debt is paid.

**Why the first version is false and not merely loose.** `foldTxn` copies the whole `byMarker` Map
and re-derives `childCounts` over it, both O(markers), **once per folded transaction**
(`reading-index.ts`). "Bounded" names a cost that does not grow with the document; this one does.
The hint path is a large, real win — O(markers) beats O(record) by the positions-per-block factor,
64 on a leaf-aligned record — and saying so exactly costs nothing that saying "bounded" was
buying. It matters more than usual here because this sentence is destined for an **append-only**
record, where a wrong sentence is permanent with a correction beside it forever.

**No gate can catch this class**, which is the second reason it is written down: the migration gate
counts `runs()` calls and `runsFrom()` yields, and a Map copy touches neither door, so the gate is
green at every record size while the term grows. That is this branch's own gate-physics law landing
on its own headline. Named at `indexFor`'s header and in the migration gate's exception paragraph;
optimising it (maintaining `children` inside `applyOne`) is a later slice, not this one.

One debt, not two: the residual ties to audit row 6's straggler/multi-entry pin through
the sink's reason field, so when the synchronous-local-writes slice lands the exception rate
goes to zero and the sink proves it. The promise is delivered by paying a debt already carried,
not by owning a new lifetime.

## Named risks

- **The claim-set state is the correctness surface.** Retirement-promotes-runner-up is the edge
  an incremental fold gets wrong first. It gets its own corpus member if one does not exist.
- **`readingOf` must stay cheap.** Guarded by gate 4.
- **Two lookalike boundary methods.** Guarded by gate 3.

## The named follow-up list

One list, one place. A fourth member requires the same demanded-read proof these five methods
gave — a real caller with a real read, not an anticipated need.

1. **Row 2 — `editor.ts`'s `effectiveBlockTypes`.** The same mark-space read as row 5; the
   obvious second migration.
2. **The attention panel's anchor-snippet read.** Its shape is written down here so it is a
   scheduled test rather than a wish: *the text of the span an arrival points at, plus a bounded
   neighbourhood* — expressible as `spanOf(id)` + context, or it is not, and **either outcome is
   the test's result**. If v1 cannot express it without a breaking change, that is a v1 finding
   to bring back, not a failure to route around. When the panel gains the snippet it consumes
   the Reading API exclusively, enforced by the door slice's import gate — the panel's
   record-blindness ends only through the front entrance, and that is the moment it retroactively
   becomes the greenfield client the roadmap seed wanted.

   **ANSWERED, 2026-08-05 (Task 10), by construction against the shipped interface rather than by
   reading the types. `Reading` as shipped CANNOT express it — and the closures are ADDITIVE, so
   no breaking change is required.** Two gaps, both measured:

   - **id → block.** The panel's anchor is an `agent:counter` key naming a *body position*
     (`attention.ts:44-45`), and its real consumer `main.ts:193`'s `blockIdContaining` expands
     **every character id of every text run** when matching (`:199-201`) — so the anchor is
     routinely an **interior character of a text run, not a block marker**. Measured against that
     shape: `blockSpan(interior) → null`, `blockInfo(interior) → null`,
     `hasChildren(interior) → false`. `blockAt` is the only method that can reach a block from a
     position and it takes a **number**; `Reading` exposes **no id→offset method at all**. Given
     the offset out of band everything works, so the missing step is exactly and only `id → offset`.
     ~~expressible as `spanOf(id)`~~ — **the spec's own shorthand contained the error**: `spanOf`
     reads as though one `id` were meant throughout, but `blockSpan` takes a **marker** id and the
     anchor is not one. Same family as the correction ledger's other entries — internally coherent,
     wrong about a **referent**.
   - **The bounded neighbourhood, forward only.** Measured on a block holding an inline object:
     `{ text: "ab", contentStart: 1 }`, so `contentStart + text.length = 3` — and `blockSpanAt(3)`
     answers `"ab"`, the **same block**; the true next block is at offset 5. `text` omits islands
     and inline objects, which **occupy an offset and contribute no text** (`reading.ts:464`), so a
     block's **end** offset is not derivable from a `BlockSpan`. Backward works:
     `blockSpanAt(contentStart - 2)` correctly returns the previous block.

   **The shape of the closure, so the next slice does not reinvent it.** The obvious composition
   `blockSpanAt(offsetOf(id))` sits one step from `blockAt(offsetOf(id))`, which is
   strictly-preceding and answers with the block **before** the one asked about — this interface's
   documented footgun, pinned by the BOUNDARY test. So exposing a bare `offsetOf` on `Reading` is
   the wrong closure: **one method, `blockSpanContaining(id)`, is the shape that cannot be composed
   wrong.** Its bounded implementation already exists (`blockAt` is O(log n) summary-guided on the
   sumtree; `offsetOf` is a store primitive). Gap 2 wants a **`contentEnd` field on `BlockSpan`**,
   not a method — a number is plain data and does not reopen the no-leaked-reference rule.

   **This is a good result for v1's shape, not an indictment of it.** Under the no-anticipation
   rule those two members **correctly did not ship**: no real caller demanded them, and a method
   admitted on a hunch is exactly the "function wearing an API's name" this slice exists to refuse.
   The door slice must still land first, as stated below.
3. **`enumerateHostBindings`** (row 5's fourth function). ~~It needs a summary-guided island walk —
   a different mechanism — and it is on the commit path, not the keypress path.~~ **The second half
   of that is STRUCK, 2026-08-04: it is false, and it was settled by construction rather than by
   re-reading call sites.** An instrumented trace captures
   `onInput → runExclusive → syncDom → ctx.onCommitted → refreshCellLayer → ensureCells →
   enumerateHostBindings` — one call per gesture, **inside the `beforeinput` dispatch**, for plain
   text, for Enter, and for typing in a table cell. Measured at `2 × blocks`: 16 / 128 / **1024**
   runs visited at 8 / 64 / 512 blocks, **and it pays that full cost with zero islands in the
   document** — there is no early-exit gate. "Commit path" and "keypress path" are only different
   things if the commit happens outside the keystroke's synchronous dispatch; here it does not.

   **The deferral survives on its first ground alone, which was always the real one:** it needs a
   summary-guided island walk, a genuinely different mechanism from the marker index, and grafting
   a new mechanism into the last task of a run is how a clean run rots at the finish line. What
   changes is the honesty of the filing — it is now recorded as **an ungated, keypress-reachable
   O(record) read, ranked at or above row 2 by frequency**, in the audit's erratum (c), rather than
   excused by a false claim about which path it sits on. A deferral on true grounds with a rank is
   a plan; the struck sentence was a hiding place.

## The door slice — seeded here so it is not reinvented

Roadmap task 3 is **split**, and the dependency is stated: v1 delivers enforcement-by-type within
migrated layers; the scan module plus import ratchet is its own slice, and **it must land before
the attention panel's anchor-snippet migration**. The door slice's deadline is the panel's start
date, not v1's.

Two things that slice inherits:

- **The grandfather list gets a ratchet gate**: its length asserted non-increasing in CI. A
  shrink-only list that cannot quietly grow is the difference between a migration and an amnesty.
- **No bare module ships in the interim.** A freely importable module named "unbounded" is a
  naming convention wearing enforcement's clothes — the half-measure the silence doctrine exists
  to refuse.
- **The ratchet must cover two doors v1 itself opened, added 2026-08-05 by the final review.**
  Neither is a new capability and neither is a defect — both are new **uncounted** doors on the
  public surface of the slice whose whole thesis is closing them, which is precisely the kind of
  thing an import gate exists to notice:
  - **`recomputeIndex`** is exported from `packages/model/src/index.ts`. It is the frozen oracle:
    an unbounded `doc.store.runs()` walk plus a full `markOps` pass, importable as
    `@zettel/model` by any layer, and — unlike every other recompute in this design — it reports
    **nothing** through the fallback sink, because the sink is `indexFor`'s and this bypasses it.
    A migrated layer that reached for it would pay the exact cost the milestone claims to have
    removed, silently. It is on the barrel because the differential gates live in another package
    (`@zettel/fuzz`); the ratchet's job is to make "test packages only" enforced rather than
    intended.
  - **`TxnLoop.takeHints()`** returns `HintLink`s, and a `HintLink` carries **two live `Doc`
    references** (`before`, `after`) — by design, since index identity is doc identity. That is
    not a hole in `Reading`'s no-leaked-reference rule, which is about what `Reading`'s METHODS
    return; it is a second, adjacent surface with the opposite property, sitting one import away
    from every layer the rule narrows. The ratchet should require that a `HintLink` is only ever
    passed to `readingOf`, never destructured for its docs.
