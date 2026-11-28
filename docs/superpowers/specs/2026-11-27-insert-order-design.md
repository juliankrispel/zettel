# Concurrent inserts at the same place converge in the insert itself

Status: direction approved by Julian on 2026-11-27 ("Go ahead and implement it"). The four
open decisions at the end use the recommended answers unless he says otherwise.

## Intent

Two peers who insert at the same place must end up with the same document, and each
insert must stay where its author put it. Today that is true only in tests.

- A sequence insert places its content directly after its anchor and has no rule for a
  second insert at the same anchor (`spliceRunsWith`, `packages/model/src/ops.ts`). The
  result depends on which insert is applied first.
- The mount's engine (`createTxnLoop`) applies peers in arrival order. Two engines given the
  same two transactions in different orders end with different documents. This was run, not
  inferred: see "Evidence".
- Three mechanisms were meant to cover this: `rebase`, the replay store
  (`packages/editor-core/src/store.ts`) and the table's `insertOrdered`. None is reachable
  from the mount. `createStore` has no caller outside tests.

This is needed before the islands redesign (rows and columns become ordinary inserts) and
before the sync client (step 5).

## Goals

- Plain `apply`, in any causally valid order, gives every peer the same document.
- An insert lands next to its anchor for every peer, including the peer that made it.
- No new stored state per position, and typed text packs into runs as it does today.
- The replay store stops being the thing convergence depends on, so it can be removed.

## Non-goals

- Proving the rule. It rests on a prototype run over random histories and on the published
  argument for this family of rules (RGA).
- Preventing interleaving when two peers each type backwards (each repeatedly inserting
  before their own last character) at one spot. The rule gives `B3A3B2A2B1A1` there. The
  replay store gives the same. Forward typing does not interleave.
- The islands redesign, and the table's `insertOrdered`. That function is deleted by the
  islands work, not here.
- Transport, storage, or anything else the sync client owns.

## Anti-goals

- A total order over all transactions baked into core. That is the replay-store route: it
  needs the whole log kept, and a peer returning from offline replays most of it.
- A rule that converges but moves text. A bare id comparison does this: in the prototype's
  control run every history converged and 5,187 inserts landed away from their anchors.

## Constraints

- `@zettel/model` imports no other `@zettel/*` package.
- Stored documents written before this change need not load.
- Less code is better. Every removal below is part of this work, not a follow-up.

## Approaches

1. **Skip rule in the insert, ids that rank causally (chosen by Julian, 2026-11-27).**
   When inserting after an anchor, step past any content already there whose id outranks
   the new content's id. Correct only if an insert's id outranks every id its author had
   seen. So a peer's counter starts above every counter it has seen, from any peer.
   Nothing new is stored. Cost: the counter becomes a rank, where today it is only a name.
2. **Skip rule, with a clock stored on every inserted run.** Works with today's ids. A run
   can then hold only one transaction's content: 500 typed characters became 501 runs in
   the prototype, where today they are 2. It also adds stored state per position.
3. **Remember each insert's anchor (YATA or Fugue style).** Would also stop backward-typing
   interleaving. Not prototyped. Estimated 120 to 200 code lines and a new field on every
   run kind, in the stored form and in every place runs are merged or split.
4. **Make the replay store the real mechanism.** 60 to 150 lines of glue between two engines
   that each own a history and an allocator, the whole log kept forever, and replay cost
   that grows with how far back a late transaction sorts (301 applies for a log of 300).

## How it works

### The ordering rule

- A new comparator, counter first and then peer name, is used only for ordering inserts.
  `pidCompare` (peer first) keeps its current uses.
- Inserting content after anchor `X`: starting at the position after `X`, step right over
  every atom whose id outranks the first id of the new content. Insert at the first atom
  that does not outrank it, or at the end. Deleted atoms count: they are never removed, so
  the anchor and everything stepped over are always present.
- The same rule applies at `doc-start`, for block markers, and inside slots.
- The rule resolves an effective anchor in `applyOp` and then calls the existing splice
  unchanged. It cannot live inside `spliceRunsWith`: the fast path hands that function a
  window of one leaf, and a concurrent sibling's content can be longer than the window.
- Typing cost: appending looks at no atoms; typing in the middle of text looks at one.

### Ids that rank

- An allocator observes every id it sees, from every peer, and its next counter is above
  all of them. Today `observe` ignores other peers' ids.
- `createTxnLoop` observes every id in the document it starts on, into whichever allocator
  it holds, the default one or one handed in. That covers `createEditor`, which builds its
  own allocator and hands it in. Today neither reads the document.
- The ids within one insert ascend. `alloc(n)` already mints them that way.
- **Inserted content comes from one allocator per peer name.** Two allocators under one
  name that have both seen counter `M` would both mint `M + 1`. Sibling editors that share
  a name share one allocator object, as `createEditor`'s `alloc` option already allows. A
  host that wants two independent sessions gives them two names. `fallbackAlloc` in
  `mark-invert.ts` is a second same-name allocator, reached whenever `invert` gets no
  allocator. It mints mark, liveness, island retirement and facet ids, but never sequence
  content (`invertSplice` never inserts), so it is left alone.

### What `apply` refuses

- **Insert content whose ids do not ascend.** The whole op is skipped, its deletes
  included, and reported through the existing skip sink, as other skips are today: per op,
  not per transaction. The check reads only the op, so every peer refuses the same ops.

Two more cases trim an op rather than refuse it, and are reported the same way:

- **`anchor-absent`**: the insert's anchor is not in the doc. The insert is dropped; the
  op's deletes and revives still apply.
- **`target-absent`**: some delete or revive ids are not in the doc. The ids that are
  present apply; the skip reports how many were absent.

An earlier draft had two more refusals. Both are dropped:

- "An insert that does not outrank its own anchor." It cannot fire at `doc-start`, and it
  misses an id that outranks its anchor but not the siblings its author had seen. It
  would look like a guarantee and not be one.
- "A counter far above anything the receiver has seen." It depended on what the receiver
  had seen, so two honest peers could disagree about the same transaction. It also did
  not protect the allocator, which observes ids whether or not the op was applied.

### What catches a badly seeded id

Nothing does, and the rule for hosts is: **take inserted ids from the loop's allocator.**
`createTxnLoop` observes its starting doc and every transaction it applies, so ids from
`loop.alloc` outrank everything the loop has seen.

A peer whose ids do not outrank what it has seen gets its own insert moved away from its
anchor. An earlier draft leaned towards throwing when a local commit's insert is moved.
That is dropped, because a correct host can be moved too: it takes an id from the
allocator, a concurrent insert at the same anchor arrives with an id that ties or outranks
it, and then it commits. Its insert lands after the peer's, which is the right order, and
`apply` cannot tell that from a badly seeded id. `txn-loop.commit-refusal.test.ts` pins
this case.

What a local commit does catch is a transaction `apply` refuses or trims: ids that do not
ascend, an anchor not in the doc, delete or revive targets not in the doc. The author has
the whole doc in hand, so each of these is a bug in the caller. `commit` throws before the
doc, the history or the allocator change. Undo and redo do not go through `commit` and are
not covered.

Measured in the suite before this was decided, by making every moved insert throw: 150
tests were classified. 59 had ids written by hand in tests or test helpers and were
corrected, 50 are about concurrent inserts, and 41 belong to code this work deletes. None
came from library code.

### For hosts

- A local commit (`dispatch`, `insertText`, any command) can throw `commit refused`; it is all or nothing.
- Inserted ids come from the loop's allocator. A hand-written `Allocator` must observe every peer's ids.
- To load a different doc, destroy the editor and mount again; `setDoc` is gone.
- A lower-ranked concurrent typist's text can land inside another peer's newly typed block: placement, not divergence.
- Delivery buffering and duplicate suppression belong to the sync client.

### The counter ceiling: an accepted limit

Counters now rise together across peers, so one id near the largest counter, from any
peer with write access, leaves every peer's allocator with no ids left. Core does not
defend against this. The clock has the same exposure today. A host that admits writers it
does not trust checks counters before it hands a transaction to `applyExternal`.

### Delivery

After this change plain `apply` converges for any order in which each transaction arrives
after the things it names. Two gaps remain, and both were run:

- A transaction that arrives before its anchor, its delete target or its island is
  dropped. For inserts and deletes nothing is reported.
- The same transaction applied twice inserts twice.

This design makes the first one visible: `apply` reports a skip for an insert whose anchor
is absent and a delete whose target is absent.

The fix for both, a buffer that holds a transaction until what it names has arrived and a
record of which transactions were already applied, goes in the sync client (step 5), not
in core. Core stays a pure function of the transactions it is given, and
`applyExternal` does not change. The convergence tests in this work generate valid orders
with the fuzz package's existing delivery helper.

### History

Nothing about history is given up.

- Undo and redo behave as before. `reconcileOverLive` is removed from `history.ts`; it
  never changed a result.
- Deleted text stays in the document, with the stamp of the peer that deleted it.
- A document at an earlier point is plain `apply` over a subset of the transactions. A
  point in history is a set of transactions closed under "arrived after what it names",
  not a position in one global order.

This design pins that as a test: applying any such subset, in any valid order, gives one
document. It does not add an exported function for it, because nothing would call it yet.
The store's `docAt`, `logKeys` and `logTxnAt` go with the store. If Julian wants a
history function in the library now, it is a fold of `apply` over the chosen
transactions and can be added here.

## What is removed

Code lines, comments excluded.

| What | Code lines | Notes |
|---|---|---|
| `packages/editor-core/src/store.ts` | 264 | and its five test files, 599 lines |
| `packages/model/src/rebase.ts` | 52 | and `rebase.test.ts`; `reconcileOverLive` in `history.ts` is its only caller and is dormant by its own comment |
| `setDoc` on the txn loop and mount | not counted | only if nothing else needs it once the store is gone; to be checked |
| Fuzz tests of the store | 95 lines of tests | `store-scaling.test.ts`, `order-free.test.ts` |
| Other users of `createStore` | to be rewritten or removed | `view-dom/src/setdoc-scaling.test.ts`, `editor-core/src/clock-ceiling.test.ts`, `txn-loop.schema.test.ts`, three fuzz tests, the export in `editor-core/src/index.ts`, a comment in `model/src/island-registry.ts` |

Added: an estimated 45 to 80 code lines for the rule, the comparator, allocator seeding
and the refusals. `packages/fuzz/src/properties.ts` (273 code lines) is written against
`rebase` and is rewritten as "apply in every valid order, compare".

An earlier summary to Julian gave "about 745 source lines removable". That counted whole
files including comments. In code lines it is about 316.

**No net figure is promised until the suite impact is measured.** Tests, fixtures and
builders across the repo use hand-written ids and allocators that start at 1. Under this
design some of those inserts will be refused or will land differently. How many is
unknown. Measuring it is the plan's first task, before any other.

## Recorded positions this reverses

- `2026-11-25-causal-clock-design.md` lists as a non-goal: "Changing how concurrent
  inserts at the same spot are ordered. That is already decided by replay order." This
  design changes it. That document gets an amendment pointing here.
- Counters have been names, not ranks. They become ranks. The clock on a stamp and the
  counter on an id are then two numbers doing related jobs. Merging them is not part of
  this design.

## Evidence

Scripts run against the library source on 2026-11-27, outside the repo. Report:
`tiebreak-investigation.md` in the session scratchpad.

- Plain `apply` in both orders diverges for: single characters, block markers, a run
  against a character, two typed chains, inserts after a deleted anchor, and inside a slot.
- Two `createTxnLoop`s given the same transactions in different orders diverge.
- A prototype of the rule over 3,000 random histories (2 to 4 peers, 55,198 transactions,
  text and block inserts, deletes, revives): today's engine diverged in 2,624; the rule
  with ranking ids diverged in none and misplaced no insert; the rule with today's ids
  diverged in none and misplaced 5,187.
- The prototype ran in front of the real fast store and stepped over a 3,000-atom sibling
  without falling back to a rebuild.

Not established: a proof; whether every builder (paste, markdown import, block insertion)
emits ascending ids; behaviour in `mount.ts` itself as opposed to its engine.

Since the build: still no proof. The builders were read in the final review and none emits
non-ascending ids or names an absent id, and the suite runs them through a `commit` that
throws if one did.

## Left to the builder

- Where exactly the effective anchor is resolved in `applyOp`, and the comparator's name.
- How an allocator finds the highest counter in a document (a walk at creation, or a
  value the document already tracks).
- The wording of the new skip reasons.
- Whether `setDoc` goes.
- Test order after the first two: (1) measure suite impact with the seeding and refusals
  in place; (2) turn the fuzz test "regression: raw delivery diverges on two concurrent
  same-anchor inserts (coincident-insert minimal case)" from asserting divergence to
  asserting convergence.

## Decisions taken on Julian's go-ahead

Julian said "Go ahead and implement it" before reading these, so each uses the
recommended answer and can still be changed.

1. The delivery buffer and duplicate suppression go in the sync client, not core.
2. History is pinned as a test. No exported history function yet.
3. The counter ceiling is an accepted limit (above). The earlier 2^40 refusal is dropped.
4. Inserted content comes from one allocator per peer name.

## Stop point

If the first task finds that more than a small share of the existing tests change
behaviour under ranked counters, work stops there and the number goes to Julian before
anything else is built.

## What was built

Measured with `git diff main` over `packages/*/src`, before the final review's fixes. Those
added about 100 test lines and changed a handful of library lines (`runExclusive` got shorter),
so the line figures below are close, not exact; the test counts are from after them. Each added or
removed line is classed by its trimmed text: blank, comment (starts with `//`, `/*`, `*` or
`*/`), or code (everything else, including code with a trailing comment).

| Non-test source, whole branch | Code added | Code removed | Comment added | Comment removed |
|---|---|---|---|---|
| Library packages | 79 | 370 | 73 | 578 |
| `@zettel/fuzz` helpers (test infrastructure, ships nothing) | 50 | 91 | 29 | 47 |

- Library net: 291 code lines fewer. Of the 79 added, 48 are in `ops.ts` (the rule, the
  comparator and the refusals), 20 in `txn-loop.ts` (seeding the allocator and the commit
  refusal), 4 in `skip.ts`, 2 in `ids.ts`, and 5 are rewrites in `history.ts` and `mount.ts`.
  This sits at the top of the 45 to 80 estimated above.
- Removed whole: `store.ts` (264 code lines) and `rebase.ts` (52), as estimated. Also removed:
  `reconcileOverLive` and its helper in `history.ts`, and `setDoc` on the txn loop, the mount
  and `@zettel/editor`.
- Tests: 1,286 code lines removed and 574 added across the branch. The suite went from
  1,981 tests on `main` to 258 files and 1,968 tests after the final fix wave, 6 of them skipped.
- `setDoc` went. Its only purpose was showing the Store's doc, and nothing outside its own
  tests called it.

What turned out different from the text above:

- `rebase` had more users than the table lists. Nine test files, the fuzz playground and the
  table demo used it as their convergence harness. They now apply both transactions in both
  orders.
- Removing `setDoc` reached further than its two test files. It was public on `MountHandle`
  and `Editor`, and six tests in four other files used it.
- The mount's host-gone guard (`hostDocOr` in `mount.ts`) was tested through `setDoc`. Its
  tests now make a nested island vanish with a peer island change that drops the slot
  holding it.
