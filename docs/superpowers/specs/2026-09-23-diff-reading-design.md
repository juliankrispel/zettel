# Diff reading — what a named set of writes changed

**Date:** 2026-09-23
**Status:** design approved (owner, 2026-09-23), not yet planned
**Branch:** `cc/diff-reading`, off `main`, merged independently of `cc/change-awareness`

## The five-line contract

1. A diff reading is a **reading**: it writes nothing, mints nothing, and an empty change
   set reads byte-identically to the live reading.
2. It is scoped to a **named set of writes** — agent plus counter range, the identity a txn
   file already carries. Never a wall clock, never "since Tuesday".
3. Deletions from writes **outside** the set stay invisible. A reader asked about three
   writes is not shown the record's whole history of removals.
4. It is **read-only**. It never backs an editing mount.
5. **One definition, two consumers.** The CLI and the browser read "what changed" from the
   same function, or they will drift.

## Why

The change-awareness walk (`cc/change-awareness`) shows a passage's previous wording in a
bubble beside it. Four iterations on that quote failed on screen, each in a different way:
struck-whole read as confetti; plain-whole asked the reader to read two versions of the same
sentence; removals-only produced gibberish ("was the", "was on day one … are asked to");
removals-in-context is legible but still a second reading of the same words, in a card, next
to the thing it is about. And it is only sound for a single write per passage — two
overlapping character-granularity revises cannot be unwound from tombstones, which produced
garbled text on screen and is now guarded off.

The failure is structural, not cosmetic. The bubble reconstructs *outside* the record what
the record can express *inside* it. Owner ruling, 2026-09-23: put the diff in the reading.

## What already exists

`project(doc, decorations, { showDeleted: true })` (packages/projection/src/segment.ts:110)
already emits every deleted text run at its document position as `{deleted: true,
deletedBy}` text nodes, one node per character, coalesced by `mergeInline`. A tombstone
advances **no live offset**, so live offsets, marks and decorations still resolve over a
`showDeleted` projection — `show-deleted.test.ts` pins all three properties.

Two things are missing:

- **Scope.** `showDeleted` is all-or-nothing across the record's whole history. On any real
  record that is a page of strikethrough nobody asked for.
- **Insertions.** Nothing flags live text as newly arrived, so a reading can say what went
  but not what came.

## What the slice adds

### The change set

A write's identity is `{agent, range}` — exactly what a txn filename encodes
(`julian.695-705.json`) and what the envelope carries (packages/collaboration/src/txn-io.ts:43).
`rangeStart`/`rangeEnd` in that module are the authoritative ends of a range token, and the
range covers **every counter the batch spent** — runs, markOps, livenessIds, island seats
alike (txn-io.ts:140-144). So membership of a `PositionId` in a write is a pair of integer
comparisons, and a change set is a list of them:

```ts
export interface WriteRange { readonly agent: string; readonly from: number; readonly to: number }
export interface ChangeSet { readonly writes: readonly WriteRange[] }
```

Structural, so `packages/projection` defines it without importing `@zettel/collaboration`
(projection depends on `@zettel/model` alone, and must keep doing so). The CLI and butler
build change sets from filenames with the existing `rangeStart`/`rangeEnd`.

Membership is a per-agent sorted interval list built once per change set, binary-searched per
run: O(log k) per run, k = writes in the set.

### The reading

```ts
export const diffReading = (doc: Doc, changes: ChangeSet, decorations?: readonly Decoration[]): ProjTree
```

in `packages/projection`, memoized on `(doc, serialized change set)` beside the existing
projection memos. Node attributes:

| run | attrs |
|---|---|
| deleted, `livenessId` in the set | `{ deleted: true, deletedBy }` — as today |
| deleted, `livenessId` outside the set | not emitted (invisible, as in the live reading) |
| live, `id` in the set | `{ inserted: true, insertedBy }` — new |
| live, `id` outside the set | `{}` — unchanged |

`showDeleted` stays as the unscoped special case it is today; `diffReading` does not replace
it, and the demo track-changes panel keeps working unchanged.

**Insertion attribution belongs in the reading, not in caller-supplied decorations.**
Decorations would serve the browser and leave `zettel read --since` unable to say what was
added, which puts the two consumers back on separate definitions of the same word — the
thing line 5 of the contract exists to prevent.

### Born and buried inside the same set

A run inserted by a write in the set and deleted by a write in the set is **invisible**. The
reader never saw that text live; showing it struck through reports a keystroke, not a change.
This is the one rule a reader could not guess, so it gets its own gate.

### Cost

One pass over `doc.store.runs()`, the same walk `segment` already makes, plus O(log k) per
run. No new whole-record scans, and nothing added to the live path: with no change set the
function is not called at all. Gated by a scaling test in the shape of
`segment-scaling.test.ts` — a count of interval probes, not a duration.

## The boundary this slice must not cross

packages/view-dom/src/block-text.ts:98-121 already writes it down, and it is binding here:
`mount()` has no `showDeleted` option, so no caret-mapped, composable surface can produce a
DOM containing text that occupies no model position. `blockTextOf` (DOM) and
`blockModelTextOf` (model) would disagree by construction over such a DOM, and an inverter
diffing them would read the disagreement as a real edit.

Therefore: **a diff reading backs a `render()`, never a `mount()`.** The browser consumes it
as a read-only view swapped in for the duration of a walk and swapped out when the walk
closes. Anyone who later wants to edit while deletions are shown must resolve that
divergence first, in its own slice, with that note as the starting point.

## The first consumer: `zettel read <dir> --since`

`readRecord(dir)` already returns `{ baseJson, txns, doc }`, and each txn carries `{agent,
range}` — so the change set is one `map` away. The flag takes txn identities, repeatable:

```
zettel read <dir> --since alex.12-19 --since nik.4
```

Output is the existing body reading with the diff marked in plain text — removals as
`[-…-]`, insertions as `{+…+}` — so the shape a script sees is the shape it already parses,
with two unambiguous delimiters added. `--json` carries the spans per block rather than the
marked-up string.

This is the slice's proof that the reading is usable outside a browser, and the surface that
makes it testable without a DOM.

## Out of scope, deliberately

- **The browser's use of it.** The walk rendering the diff inline is a separate slice on the
  UI branch, after this one merges. This slice ships a reading and a CLI surface.
- **Deleted markers, islands and inline objects.** `showDeleted` is text-only today (v1, per
  segment.ts:110); `diffReading` inherits that. A deleted paragraph shows its words without
  its own block, which is a known and acceptable reading for v1.
- **Marks on tombstones.** A tombstone has no live offset, so its marks are a named deferral
  (segment.ts:110-116). Deleted text reads unstyled. Unchanged by this slice.
- **Moves.** A move is an insert plus a delete in this model, and reads as both.

## Verification

Gates, each red before its implementation:

1. **Byte-identity.** An empty change set produces output byte-identical to `project(doc)`
   — the same `JSON.stringify` equality `show-deleted.test.ts` uses.
2. **Scope.** Two deletions by different writes; only the one named by the change set is
   emitted; the other is absent, not merely unstyled.
3. **Insertion attribution.** A live run minted inside the set carries `{inserted: true,
   insertedBy}`; its neighbour minted outside carries `{}`.
4. **Born and buried.** Text inserted and deleted within the set is emitted by neither arm.
5. **Live offsets survive.** A mark on the live character after a shown tombstone still
   resolves to that character (the property `show-deleted.test.ts` pins, re-pinned under
   scope).
6. **Cost.** Interval probes per reading stay O(runs · log writes); the count is asserted,
   not timed.
7. **CLI.** `read --since` on a fixture record prints `[-…-]`/`{+…+}` in the right places,
   and `--json` carries the same spans.

## Known gaps

- A change set names writes, so a reader who wants "everything since I last looked" must
  turn a watermark into a set of writes themselves. The attention ledger already stores
  unseen files per record, so its consumer has that list; nothing else does.
- Nothing here refreshes a reading when new writes arrive mid-read. The walk closes and
  reopens; the CLI is a one-shot.
