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
5. **One definition, three doors.** The CLI, the MCP and the browser read "what changed"
   from the same function and report it in the same shape, or they will drift.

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
Decorations would serve the browser and leave `zettel read --changes` and its MCP twin
unable to say what was added, which puts the three doors back on separate definitions of the
same word — the thing line 5 of the contract exists to prevent.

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

## The doors: `read --changes`, and its MCP twin

`readRecord(dir)` already returns `{ baseJson, txns, doc }`, and each txn carries `{agent,
range}` — so the change set is one `map` away. The flag takes txn identities, repeatable:

```
zettel read <dir> --changes alex.12-19,nik.4
```

**Comma-separated, not repeated** (settled in implementation, 2026-09-23). This CLI's parser holds
one value per option — `options[name] = v`, args.ts — so a second `--changes` would silently
replace the first, and the reader would get a narrower answer than they asked for under a
successful exit. That is the exact failure the parser's own "loud, not ignored" rule exists to
prevent. One value, several names inside it.

**It is not `--since`.** `since` in this codebase already means *cursor* — "what moved after
this point" — on `zettel_wait`, which takes an opaque base64url one
(tools/zettel-cli/src/mcp-wait.ts:56-68), and row 170 gives `zettel_read` the same word with
the same meaning. This flag asks a different question: *what did these writes do*. One word
for two questions inside one verb family is precisely the drift line 5 forbids. The two
compose in the obvious direction: a `since` cursor yields the set of files that moved, and
that set is a `--changes` argument.

### Three doors, one shape

After row 162 agents act through the MCP door, and "what did nik change" is an agent's
question at least as often as a person's. So `zettel_read` takes `changes: ["alex.12-19",
…]` and returns the same spans `--json` carries. The wrapper is thin enough to ship in this
slice; if it is not, the JSON shape is fixed here regardless, so the twin adds no design
later. The CLI `read` stays (row 162 kept it) — it simply is not the only door.

The shape, per block, alongside its existing reading:

```ts
readonly changes?: readonly {
  readonly old: string;             // the words as they stood before these writes
  readonly now: string;             // the words as they stand now
  readonly from: number;            // the region's extent in the LIVE reading
  readonly to: number;              // `from === to` for a pure removal: a point
  readonly seats: readonly string[];
}[];
```

One shape, holding both of the cases the design separates. An addition has a **range** in the
live reading. A pure removal has **`from === to`** — a point, because a tombstone consumes no
live offset and there is no range in the live reading to name. Forcing a removal into a
`{from, to}` that covers the text which happens to follow it would invent positions the model
does not have, and name text nobody touched.

The field is **absent**, not empty, on a block those writes never touched: an empty array on
every untouched block would make "nothing happened here" and "you did not ask about this" the
same JSON.

### Word granularity, over a character-granularity record

Found by running the built flag against a real record, 2026-09-23 — not by reading the code.

`revise` diffs at the **character**, so a real edit reuses whatever letters the two versions
happen to share. Rendered faithfully, node by node, a genuine `revise` of "the quick brown fox"
into "the slow grey badger" reads:

```
The {+slow grey+}[-quick-] b{+adge+}r[-own fox-] jumps over the lazy dog
```

True, and unreadable — and the same shredding that sank the change-awareness bubble's
previous-wording quote through four attempts. A diff **reading** is character-exact, because
that is what the record holds; its **presentation** groups into words:

```
The [-quick-]{+slow grey+} [-brown fox-]{+badger+} jumps over the lazy dog
```

The rule: **split the character stream at LIVE whitespace**, and render any region holding a
change as its old text and its new text, whole. Whitespace inside inserted or deleted text
splits nothing — a phrase someone added is one addition, however many words it spans.

This lives in `packages/projection` (`diffPieces`), not in the CLI's renderer, because the MCP
door and later the browser must group identically. Two renderers coalescing by eye would drift
the first time one met an edit the other had not seen — which is line 5 of the contract, in its
sharpest form. `wdiff` is a *word* diff; this is what earns the name.

### Two diff syntaxes, one rule

`zettel_read` already prints pending suggestions as CriticMarkup — `{--up--}{++down++}`
(tools/zettel-cli/src/reading.ts:42-43, from the `suggest-insert` / `suggest-delete` attrs).
This slice adds wdiff markers for what a write did. Two syntaxes in one output are fine only
if the rule is stated, so it is stated here, in `read --help`, and in the MCP tool
description:

> **CriticMarkup is proposed. wdiff is happened.** `{--…--}` / `{++…++}` are a suggestion
> awaiting a decision; `[-…-]` / `{+…+}` are an edit that has already landed.

A record carrying both a pending suggestion and a change set prints each in its own syntax,
and that is a gate, not a hope.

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
7. **CLI.** `read --changes` on a fixture record prints `[-…-]`/`{+…+}` in the right places,
   and `--json` carries the same regions, a removal collapsing to `from === to`.
7b. **Words, not letters.** A character-level edit reads as the words it changed; proved by
   mutation (removing the live-whitespace rule fails this and only this).
7c. **Addressing is unchanged.** A diffed reading answers `recordRangeIn` identically to the
   live reading at every offset — the coordinates a `revise --old` writes against cannot move
   because a removal was shown.
8. **Two syntaxes stay apart.** A record with both a pending suggestion and a change set
   prints the suggestion as CriticMarkup and the landed change as wdiff, in one reading,
   neither leaking into the other's delimiters.

## Known gaps

- **Removed by a write outside the set.** Text inserted by a write in the set and deleted by
  a write outside it is invisible: it is not live, so it carries no `inserted`; its
  `livenessId` is outside the set, so it is not emitted as `deleted` either. A reader asking
  "what did alex change" will not see alex's paragraph if nik removed it afterwards. That is
  the v1 reading — the reader is being shown the record as it stands, annotated, not a
  replay — but it is not guessable from the table, so it is written here. The remedy, if it
  is ever wanted, is a third arm (`{ kind: "withdrawn" }`) and not a change to scope.
- **Format-only writes read as no change.** A change set whose writes touched only marks
  inserts and deletes nothing, so the reading is byte-identical to the live one and the
  answer is "nothing changed" — though the bold did. Marks are a named deferral throughout
  this design (see tombstone marks above); this is the same deferral seen from the other end.
- A change set names writes, so a reader who wants "everything since I last looked" must
  turn a watermark into a set of writes themselves. The attention ledger already stores
  unseen files per record, so its consumer has that list; nothing else does.
- Nothing here refreshes a reading when new writes arrive mid-read. The walk closes and
  reopens; the CLI is a one-shot.
