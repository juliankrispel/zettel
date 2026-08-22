# Unplaced islands — threads leave the sequence

**Date:** 2026-08-18 · **Status:** design, for advisor review — no plan, no implementation until
this comes back approved · **Surfaces:** `packages/model`, `packages/marginalia`,
`packages/island-comment`, `packages/editor-core`, `tools/zettel-cli`, `tools/collab-proto`,
`tools/newsprint`; compile-only ripple into every project that constructs a `Doc`.

Sources: the record `docs/threads-leave-the-sequence.zettel` (the decision, the liveness
argument, the sorting rule) and the probe report `docs/threads-unplaced-probe-report.md` at
`48d7245e` on `cc/threads-unplaced-probe` (§8 rulings, §5 scope calls, the retirement
correction). The probe's code is quarried as evidence throughout; none of it is inherited as an
obligation.

**Rename (2026-08-19, Julian):** the op kind `unplaced-add` is named `island-file` (pairs with
`island-retire`); §13's older mentions read accordingly.

**Settled, not re-litigated here:** the anchor carries margin placement and orphan handling.
Measured in both directions — two records differing only in storage produce byte-identical
`Thread` rows before an edit, after an anchor-moving edit, and after the anchored prose dies
(report §2). Any plan step that re-derives this is wasted work; any plan step that contradicts
it is wrong.

---

## 1 · The model change: one field, one op, zero new registers

### 1.1 `Doc` gains `unplaced` — non-optional

```ts
// packages/model/src/doc.ts
export interface Doc {
  readonly store: RunStore;
  readonly markOps: readonly MarkOp[];
  readonly unplaced: ReadonlyMap<string, IslandRun>; // keyed by serializePositionId(island.id)
}
```

- **Current state, not an op log** (report §4, measured): an island is mutable — a reply appends
  to its `body` slot, `setResolved`/`react` write its props — so the map holds the island's
  current value, exactly the relationship `store` has to the transaction log. Convergence comes
  from replaying the append-only txn log, as it already does for the store.
- **Non-optional is the point** (ruling 2). The probe measured that `applyOp` rebuilds
  `{ store, markOps }` from parts at three sites (`ops.ts:60`, `:73`, `:79`) and every rebuild
  silently drops an optional collection — the house law inverted. With the field required, every
  `Doc` construction site in the repo **fails to compile until migrated**. The probe counted 29
  non-test construction sites; the plan enumerates them exactly. `packages/model` exports one
  `emptyDoc()` (today a local helper in `islands.ts`) so the many `{ store: arrayStore([]),
  markOps: [] }` one-liners migrate by routing through it — but each site is still touched
  consciously, once.
- Because `Doc` is recursive, **island slot docs carry the field too**. In this slice a slot's
  `unplaced` is always empty — no writer targets a nested collection — but it is structurally
  present, which is why the serializer's emission rule (§6) is written to keep slot bodies
  byte-identical.
- An unplaced `IslandRun` is an ordinary `IslandRun`. It never carries `deleted`/`livenessId`:
  those are liveness-register fields, and exiting that register is the change's founding
  argument. Writers never set them on unplaced islands; readers never consult them there.

### 1.2 One new op kind: `island-file`

```ts
// packages/model/src/ops.ts
export interface IslandFile {
  readonly op: "island-file";
  readonly island: IslandRun;
}
export type Op = Splice | MarkChange | IslandChange | IslandFile;
```

- No position, no path, no offsets, no `livenessId`. Applying it sets
  `unplaced[key(island.id)] = island`.
- A duplicate add (id already present) is skipped with a **named receipt**
  (`skip("island-file-duplicate", …)` through the existing `SkipSink`). Differing-content
  duplicates are unconstructible via the allocator (an id is minted once — a post-retirement
  second life mints a *fresh* id, §5); hostile duplicates are the quarantine layer's problem, as
  they already are for every other op.
- Widening the `Op` union is itself a migration tripwire: every exhaustive narrowing over
  `op.op` (e.g. `rebase.ts`'s fallthrough into `rebaseSplice`, `invert`'s `opInvertible`) stops
  compiling until it grows an arm. The sites that switch on op shape **untyped** — over parsed
  JSON — cannot be caught by the compiler, which is exactly why `activity.ts:76` is a mandatory
  named task (§9) and the wire twin is a named task (§6).

### 1.3 Retirement is not stored, and it is not a new op kind either

Ruling: *retirement folds from the op log at read time, exactly as `retiredSet` in `marks.ts`
already does.* Two constraints pin the mechanism completely:

1. The fold runs inside `readThreads`, which sees only a `Doc`. The only op log a `Doc` carries
   is `markOps`.
2. Ruling 2 grants exactly **one** new field, and it is the map.

Therefore the retiring op **rides the log that already exists**: an ADR 019 **id-form `remove`**
whose `target` is the **island id**.

```ts
// packages/model — new helper beside retireMark (marks.ts:104)
export const retireIsland = (
  islandId: PositionId, opId: MarkOpId, span?: { start: Anchor; end: Anchor },
): MarkChange;
// mints { id: opId, type: "island-retire", action: "remove", start, end, target: islandId }
```

- `retiredSet(doc.markOps)` picks it up **unchanged** — the fold is literally the shipped
  function. `isLiveClaim` is unaffected (an id-form remove is never a claim, and no mark add can
  share an island's id — the allocator is one counter space per agent). This is ADR 019's own
  closing clause executing: *other registers inherit the pattern — retire-by-name, then claim —
  register by register.* This is the island-existence register's adoption.
- A `MarkOp` requires `start`/`end`. The retract builder passes the retired thread's
  anchor-mark span (it is retiring that mark in the same transaction anyway, §5); with no
  anchor, collapsed `doc-start` anchors. The reserved type `"island-retire"` makes the op
  self-describing in a raw log without resolving its target. These anchors are provenance, not
  machinery — no reader resolves them.
- **Wire and serialization cost of retirement: zero.** The op shape shipped with ADR 019.

**Retirement's author is the retiring op's own id** (ruling 3) — `(agent, counter)` already
names it, no new field. `deletedBy` derives at read time from the remove ops naming the island;
when several agents retire the same thread concurrently, **all retirements are effective** and
`pidCompare` over the retiring op ids selects only **whose name prints**. Carrying the ruling's
sentence verbatim, because it is the reason this tiebreak can never become another liveness
register: **a fold over a grow-only log has nothing to gate reachability with.**

---

## 2 · The resolution seam — one function, absence refuses

All island-lookup sites collapse onto a single seam in `packages/model`:

```ts
// packages/model/src/resolve-island.ts (new)
export interface IslandHit { readonly island: IslandRun; readonly placement: "placed" | "unplaced" }
export const findIsland = (doc: Doc, id: PositionId): IslandHit | undefined;
export class IslandAbsentError extends Error {} // names the id it failed to resolve
export const requireIsland = (doc: Doc, id: PositionId): IslandHit; // throws IslandAbsentError
```

Lookup order: `unplaced` map first (`Map.get`, O(1)), then the store scan. An id can never be in
both (one allocator, one mint), so the order is unobservable; map-first is just cheaper.

**The contract, which is the house law:** absence **refuses loudly** — never an empty doc, never
a skipped op without a named receipt. `findIsland` may return `undefined`, but **no caller may
convert that `undefined` into a substitute value**. Every caller lands on a named outcome:

| site (census, report §3.1) | today on a miss | after migration |
|---|---|---|
| `packages/model/src/ops.ts:51` — `applyOp` path step | skip `island-absent` | seam; hit in `unplaced` **folds the op into the map** (the probe's `writeIntoUnplaced`); miss keeps the `island-absent` receipt |
| `packages/model/src/ops.ts:67` — `applyOp` island change | skip `island-absent` | same as above; facet dispatch unchanged |
| `packages/model/src/islands.ts:27` — `docAtPath` island hop | **empty doc — the substitution** | seam; miss **throws `IslandAbsentError`**. A missing *slot* on a found island still yields an empty doc — that is a legitimate lazily-created state, not an absence |
| `packages/model/src/transaction.ts:44` — `invert`'s `findIslandRun` | `undefined` → graceful barrier | seam via `findIsland`; barrier stays — it is a named outcome |
| `packages/editor-core/src/txn-loop.ts:211` — `islandTypeAt` | `undefined` → nothing observed | seam; `undefined` stays legal **because `applyOp` will skip that op with a receipt** — the observation layer has nothing to observe, and says so in its comment |
| `packages/marginalia/src/comments.ts` `bodyDocOf` — **builder** | **empty doc → reply lands at top, silently** | `requireIsland` — a builder aimed at a missing thread **throws**, before any op is minted |
| `packages/marginalia/src/comments.ts` `applyToSlot` — **builder** | stale pre-splice slot → wrong mark offsets | routes through the migrated `apply`/`applyOp`, then the refusing `bodyDocOf`; the post-splice slot it derives now includes unplaced islands |

Two callers of `docAtPath` outside the census inherit the throw and must land on named states,
not substitutes — enumerated here so the plan cannot discover them: `packages/view-dom/src/
mount.ts:4094/:4116` (nested-host `getDoc`; an island gone mid-flight is *host-gone* — the mount
layer may not throw on a keypress, so it catches `IslandAbsentError` at the host boundary and
treats it as the unmount it is, announced, per the browser-surface rule) and
`packages/model/src/mark-invert.ts:94–95` (an internal hypothetical over islands the walk
already confirmed exist; a throw there is a real bug surfacing, which is the desired behavior).

Allocator observation is part of the seam's blast radius even though it is not a lookup:
`idsInOp` (`txn-loop.ts`) gains an `island-file` arm reusing `idsInRun` (which already walks
island slots recursively). Without it, a live session receiving an unplaced filing **fails to
observe the island's ids and can double-allocate**. Gated (§10, G12).

**The acceptance gate for the seam is ruling 1 verbatim: a second reply carrying an inline
mark.** A one-plain-reply gate is green against **both** known defects — `bodyDocOf`'s
empty-doc substitution needs a second reply before reply *order* is observable, and
`applyToSlot`'s stale slot needs an inline mark before mark *offsets* are observable (report
§3.1: mutations 6 and 8, both of which **survived** the probe's first suite). A one-plain-reply
gate does not count, in this slice or any follow-up.

---

## 3 · Reading — `readThreads` folds both forms through one row builder

The probe's reader refactor is the design (quarried from `comments.ts` on the probe branch, to
be rewritten cleanly, not cherry-picked):

- The row builder (`rowFor`) is extracted once; **both** folds call it. The placed fold is
  byte-for-byte today's loop. The unplaced fold iterates `doc.unplaced`, filters
  `islandType === "comment-thread"`, and differs in exactly three row fields, every one a
  subtraction:
  - `deleted` — from `retiredSet(doc.markOps).has(key)` instead of the island tombstone;
  - `deletedBy` — from the `pidCompare`-max retiring op's `id.agent` (§1.3), instead of
    `livenessId.agent`;
  - `removedWithText` — **always `false`, and not "false because unchecked"**: an unplaced
    island holds no position, no splice can name it, so the state this field describes is
    unconstructible. This is the weird-machines sweep dissolving, and it is gated in both
    directions (§10, G4).
- Anchor linkage stays the shipped convention the probe measured: the anchor mark's `value` is
  the thread handle; `markByHandle` serves both folds. (The record's "anchored by reference to a
  mark" is this — the reference relation, not a new field.)
- Anchor, anchorText, replies, reactions, resolved: read identically. That identity is the
  probe's central result and becomes a permanent gate (G1).
- The whole-record fence stays untouched: the unplaced fold is bounded by the number of
  *threads*, not the size of the record — the fence accepted it on the probe branch from the
  first run. Read-side, this change makes the margin **cheaper** (a map read replaces a
  whole-record island scan).

**Row order.** The record's spec-time presumption — *`read --comments` output unchanged,
derivation only* — is honored: placed rows keep today's document order, so every pre-ship
record's reading is **byte-identical** (G2 pins this against a vendored frozen fixture, per the
don't-pin-to-live-data rule). Unplaced rows follow, ordered by `(anchor.from, pidCompare(handle))`.
Ruling 4 binds every surface that orders by anchor (the rail, newsprint): **two threads on one
span tie-break by `pidCompare` on the handle — name-order — and no surface may present it as
arrival order** (no "first", no "earlier", no timestamp inferred from position). Filed-time
remains separately derivable from the op's transaction for any surface that honestly wants time.

---

## 4 · Writers — filing, replying, resolving

- **`buildComment`** (`comments.ts:111`, the repo's one thread minter — `commentThreadIsland`
  has exactly one caller) stops splicing. New form: one transaction of
  `[island-file(island), anchor mark add]`. **No marginalia region marker is minted for new
  filings**; `findMarginalia`/`bodyEndOffset` and the whole 0.23.0 guard set stay, permanently,
  for the records that already have regions. After ship there is **no code path that can file a
  placed thread** — G3 asserts no `buildComment` transaction contains an island inside a splice.
- **Replies** (`buildReply`/`buildReplyRich`): unchanged shape — path-scoped splices into the
  thread's `body` slot — with both builder lookups going through the seam (§2). A reply to an
  old placed thread still resolves through the store arm; per-thread born-under means the reply
  *op* is identical either way, only the lookup answers differently.
- **`setResolved` / `react`**: unchanged `island` ops; `applyOp`'s island-change arm reaches
  unplaced islands through the seam.
- **Retract** (`buildRetractThread`, `comments.ts:768`) gains an unplaced arm: when the seam
  resolves the handle to an unplaced island, the transaction is
  `[retireIsland(islandId, span=anchor add's anchors), retireMark(anchorAdd)]` — no splice, no
  tombstone, no `livenessId`. Note what this exits: the placed arm's tombstone splice is a
  **bid** in the liveness register (an agent seat can permanently lose it to `julian`'s stamp —
  the delete-is-a-bid rule). A retirement **cannot lose**; it names what it retires. The
  agents-can't-repair asymmetry does not apply to unplaced threads, and G5 proves retirement is
  idempotent, order-free, and seat-symmetric.

---

## 5 · Undo — ADR 019 §5, applied to islands

Ruling: *invert of an island-file; retirement inverts per ADR 019 §5 — a fresh re-add, never a
resurrection.*

- **`invert(island-file)`** → `retireIsland(island.id, alloc'd id)`. The filing transaction's
  anchor-mark add inverts through the existing mark machinery. Undoing a filing is a retract.
- **`invert(retire)`** → a **re-mint**: a fresh `island-file` under a **new island id**, deep-
  copying the retired island's slots and props from `before.unplaced` (the map still holds it —
  retirement is a reading), plus a fresh anchor-mark add copying the retired anchor's type and
  span with `value` = the **new** handle. The old id stays in the retired set forever — the
  grow-only set is never mutated, the verbatim sentence of §1.3 is the guarantee. The thread
  returns with its full conversation, its anchor, and a new handle: a second life, not a
  resurrection. G6 asserts all three clauses, including that the old handle never reappears in
  the default reading.
- **Mechanism** — the anchor re-point is thread semantics, which the model must not know.
  `invert`'s handling of an id-form remove whose target resolves (via the seam) to an unplaced
  island dispatches to the island's model facet, the pattern `invertChange` already uses:
  `facet.reMint?(doc, island, alloc) → { island: IslandRun; ops: readonly Op[] }`; a type
  without the hook degrades to the existing graceful barrier. `@zettel/island-comment`
  implements it.
- **Hazard, named for the plan rather than discovered by it:** the retract transaction also
  retired the anchor add, and `diffMarks`'s base-diff will want to restore *that* mark (old
  handle) while `reMint` adds the new one. Exactly one anchor add may land, and it carries the
  new handle. The plan must decide which layer owns the anchor inverse and gate the cardinality
  — one anchor mark, correct value — not just the happy path. (The unobservable-failure-modes
  lesson: assert the count, not the presence.)

---

## 6 · Serialization, and the wire twin

**Doc format** (`packages/model/src/serialize.ts`): `FORMAT_VERSION` becomes 2; `DocBody` gains
one key, `unplaced` — a `Record<serializedId, serialized IslandRun>` (slot docs recurse through
`docBody` as island runs already do; `canonicalJson` sorts the keys, so the map serializes
canonically with no order machinery).

**Emission rule — version follows content:** a doc whose `unplaced` is empty serializes exactly
as today (`v: 1`, no key); a doc carrying unplaced islands serializes as `v: 2` with the key.
`deserialize` accepts both versions forever (v1 ⇒ empty map; v2 without the key ⇒ empty map) and
keeps refusing unknown versions loudly. Rationale, both halves precedent: ADR 019 shipped under
"the digest of any existing doc is unchanged", and this rule keeps **every existing record and
every slot body byte-identical** — no golden gate, digest quote, or vendored fixture anywhere in
the repo moves; and a stale installed binary keeps reading every record that carries no unplaced
island, refusing loudly only when the new construct is actually present — refusal, never
substitution, and never a gratuitous refusal either. Emission stays canonical: one doc state,
one byte form (v2-with-empty-map is never emitted). The compaction freeze is untouched — nothing
here re-serializes any live record.

**Wire twin** (`tools/collab-proto/src/txn-io.ts`): `opToPlain`/`plainToOp` learn
`island-file` — the op's `IslandRun` converts its slot `Doc`s through the existing
`docToBody`/`bodyToDoc`, i.e. `runToPlain`'s island arm applied to the op's island.
`bodyToDoc`'s hard-coded `{ v: 1, ...body }` becomes version-by-key-presence to match the
emission rule. Retirement needs nothing: it is a `MarkOp`, already on the wire. Envelope stays
`tv: 0`. G7 round-trips a new-form filing (add + anchor + reply with inline mark + retire)
through serialize/deserialize and through the wire twin to byte-identical re-serialization.

---

## 7 · Rebase — a real gate, not an inspection

`rebase.ts:80`'s narrowing (`mark`/`island` return early, everything else falls into
`rebaseSplice`) stops compiling when the union widens — the compiler forces the arm. The arm is
trivial (`island-file` carries no offsets; retirement is a mark op, already trivial) and
**trivial is exactly what "fine by inspection" said, which is not inheritable** (ruling on §5).
G8 is executable: an unplaced filing rebased over a concurrent body splice is returned
unchanged *and* both application orders of the two transactions converge to identical docs —
store, markOps, and `unplaced` map all compared. Placed with the fuzz regressions
(`packages/fuzz`), where the convergence harness already lives.

---

## 8 · Compatibility — per-thread born-under, forever

- **No migration.** Nothing rewrites any record. Old threads stay placed for the life of their
  records; the record's own supersession recipe (retire by name, re-mint unplaced) exists for a
  *living* record's author to invoke deliberately, later — it is not built, scheduled, or run in
  this slice, and per the standing freeze nothing is ever run against `site/homepage.zettel`.
- **Both-forms reader is permanent.** `readThreads` (§3), the seam (§2), `deserialize` v1 (§6),
  and the 0.23.0 sweep guards (`bodyEndOffset`, `carveDeleteSpans`, the removed-with-
  surrounding-text reading) all live forever, because placed threads exist forever in untouched
  records. G2 (byte-identical old-record reading) and G9 (a **mixed** record: placed and
  unplaced threads coexisting in one fixture, both read, both writable) pin the two directions.
- **After ship, no new placed thread in any record, old or new** — enforced at the single
  minter (§4, G3), not by policing call sites.
- **`tools/zettel-cli`**: minor version bump + changelog entry in the landing commit — txn files
  gain an op shape a script would have to learn, which is new surface by the novelty test.

## 9 · The changes pane — `tools/newsprint/web/activity.ts:76`

`threadFromInsert` scans splice content for a `comment-thread` island; an island-file is not a
splice, so without this task the pane **goes blind to every new thread the day the new form
ships** — the "resurrection is unannounced" family: a noticing seam must learn a new op shape
the day that op ships. Mandatory in this slice (scope ruling), not a follow-up: a
`threadFromIslandFile` twin over the parsed op (`op.op === "island-file"`,
`island.islandType === "comment-thread"` → handle). This code reads *parsed JSON*, so the
compiler cannot force it — the gate (G10) is the only tripwire: a new-form filing fixture must
produce the same activity row a placed filing produces today.

---

## 10 · Gates and verification

Fixtures only — **no live record is written by anything in this slice**. Records-in-git rules
apply to any fixture `.zettel` directories (own commit, explicit paths).

| # | gate | kills |
|---|---|---|
| G1 | Two fixture records differing only in storage → identical `Thread` rows: fresh, after an anchor-moving edit, after anchored-prose death (orphan collapses to a point, `to === from`, never `null`) | the anchor-carries-placement regression class; probe mutations 1–2 |
| G2 | Vendored frozen pre-ship fixture record → `readThreads` and `read --comments` output **byte-identical** to today | reader-order drift; the born-under promise, read side |
| G3 | Every `buildComment` transaction post-ship contains no island inside any splice; filing = `island-file` + anchor mark | a placed thread sneaking back in |
| G4 | SWEEP: whole-body prose delete cannot touch an unplaced thread (no id for `deleteIds` to name) — **paired control**: same gesture on the placed fixture tombstones it with `removedWithText: true` | the gate passing for the wrong reason; the weird-machines class |
| G5 | Retirement: idempotent, order-free, seat-symmetric (`advisor/claude` retiring `julian`'s thread ≡ the reverse); `deletedBy` = `pidCompare`-max retirer, both retirements effective | retirement becoming a liveness register; ruling 3 |
| G6 | Undo: file→undo retracts; retract→undo re-mints (new handle, same conversation, same anchor span, **exactly one** live anchor mark valued with the new handle); old handle never returns to the default reading; redo retires again | resurrection; the §5 diffMarks/reMint cardinality hazard |
| G7 | Serialize: v1 emission for unplaced-free docs is byte-identical to today; v2 round-trips; wire twin round-trips a full new-form filing to byte-identical re-serialization; unknown version still refuses | digest drift; wire blindness |
| G8 | Rebase convergence: unplaced filing × concurrent splice, both orders, identical docs including the map | "fine by inspection" |
| G9 | Mixed record: placed + unplaced threads in one fixture — both read, both reply-able, both retractable | born-under, write side |
| G10 | Activity: new-form filing fixture produces the same changes-pane row as a placed filing | the blind noticing seam |
| G11 | **The seam gate, ruling 1 verbatim:** a **second** reply carrying an **inline mark** into an unplaced thread — order preserved, mark offsets correct | probe mutations 6 & 8, the two that survived |
| G12 | Allocator observation: a session applying an external unplaced filing observes the island's ids (no double-allocation) | the `idsInOp` gap |
| G13 | Skip receipts: an op naming an absent island still skips with `island-absent`; a duplicate add skips with `island-file-duplicate`; a builder aimed at an absent island throws `IslandAbsentError` | silent absence, all three costumes |

**Mutation pass, required in fix rounds, not only branch-end** (the prove-the-gate-red-first
discipline, at gate granularity): re-run the probe's mutations 6 (slot replaced instead of
folded) and 8 (`applyToSlot` reverted) against the final suite — both must red G11; delete the
unplaced fold (must red G1); ignore retirement (must red G5); drop the `activity.ts` arm (must
red G10). Every mutation's anchor asserted before substitution; every revert from a pristine
copy.

**Typecheck verification is per-project, by name** (ruling 2 — `tsc -b` covers 13 projects and
silently skips six; a gate that skips six projects reads exactly like a gate that passed them):

| project | command |
|---|---|
| root graph (model, text-diff, projection, fuzz, editor-core, view-dom, island-table, island-figure, island-comment, marginalia, markdown, editor, newsprint) | `tsc -b` |
| `tools/zettel-cli` (package name `zettel` — never `--filter @zettel/zettel-cli`) | `pnpm -C tools/zettel-cli typecheck` |
| `tools/collab-proto` *(the `(+ web)` half retired with the surface — row 74, 2026-08-23)* | `pnpm -C tools/collab-proto typecheck` |
| `tools/homepage` (+ web) | `pnpm -C tools/homepage typecheck` · `typecheck:web` |
| `tools/butler` (no script today — the plan adds one or runs `tsc --noEmit -p tools/butler/tsconfig.json`) | direct `tsc` |
| `packages/island-gloss` | direct `tsc --noEmit -p` |
| `packages/test-islands` | direct `tsc --noEmit -p` |

Suites: full vitest (baseline 2574 pass / 312 files on the probe branch), `tools/zettel-cli`'s
node-native runner **with a counted result** (958 baseline; `vitest run tools/zettel-cli`
collects zero files and exits 0 — decorative), whole-record fence, the original control
experiment `mount.hidden-region-delete.test.ts` (6/6, untouched), newsprint e2e with
`ZETTEL_NO_BROWSER=1` (3 known pre-existing reds at 8 workers, board row 70).

---

## 11 · Decisions this spec adds beyond the rulings — the review targets

Everything above implements a ruling; these four are where this spec exercised judgment, so they
are where review should press:

1. **Retirement rides `markOps`** as an id-form remove targeting the island id (§1.3), rather
   than a second new op kind. Forced, in this spec's reading, by ruling 2's one-field bound plus
   the fold-at-read ruling — a dedicated op kind would need a log on `Doc` to fold from, and
   there is exactly one. Cost: a `MarkOp` carries synthesized-but-honest anchors for an island
   retirement.
2. **Serialize version follows content** (§6): v1 emission for unplaced-free docs, v2 only when
   the key is non-empty. Alternative — always v2 — is simpler but moves every digest and breaks
   stale binaries on records the new construct never touched.
3. **The re-mint facet hook** (§5): `reMint` on the island model facet, so the model inverts a
   retirement without learning thread semantics. Alternative — graceful barrier on retire —
   is forbidden by the scope ruling.
4. **Row order** (§3): placed rows keep document order (byte-stable old readings), unplaced rows
   append in `(anchor.from, pidCompare)` order. Alternative — one fully sorted list — is
   cleaner but breaks the record's "output unchanged" presumption for pre-ship records.

## 12 · Out of scope, named

Glosses stay museum-only. The other tenants of the primitive (suggested edits, footnotes,
record metadata, wrapped-key material) are why the model change is generic and are **not**
built here. Branches and structured-writes slice two wait for this slice, not inside it. The
supersession migration for living records: available in principle, built never in this slice.
Homepage: retires at Revision 4, frozen, untouched. Sequencing: next major, after record-links
clears.

---

## 13 · Approval ruling (PR #147) — appended, supersedes §5's open hazard and §11 where they differ

Approved 2026-08-18. All four §11 judgment calls accepted. Four pins, carried into the plan as
named tasks or gate clauses, never prose:

1. **Retirement on `markOps`, accepted, with the raw-surface clause.** "No reader resolves them"
   is true only of the resolving readers — the *listing* readers are type-agnostic. The plan
   enumerates every surface that walks `markOps` by shape and decides, deliberately and gated,
   what each shows for an `island-retire` op (showing it honestly is probably correct — it *is*
   provenance).
2. **§5's hazard is ruled, not planned: `reMint` owns the anchor add; the base-diff is scoped to
   exclude the retired anchor.** Only the facet knows the new handle; the base-diff structurally
   cannot mint a correct anchor — the only value it can restore is the *old* handle, which is the
   resurrection ADR 019 §5 forbids arriving through the diff layer. G6's cardinality clause is
   proven red-first against the naive both-layers version, which will mint two.
3. **Row order accepted, honesty rider extended to the CLI.** The default `read --comments` order
   for a mixed record is storage-form first, anchor second — *not* document order — and no
   surface, including the CLI's own listing, may present list position as document order. A
   global order, if ever wanted, is a flag; never a re-sort of the default.
4. **G3 carries its positive control in the same gate**: the absence assertion (no island inside
   any splice) shares a gate with value-level positive clauses (the `unplaced-add` and anchor
   mark the filing *does* mint), so an empty or misread transaction cannot go green.
