# Newsprint attribution L0/L1 — design

*Written 2026-08-01 from Julian's brainstorm on subtle attribution in newsprint. Worktree:
`.claude/worktrees/newsprint-attribution`, branch `codex/newsprint-attribution`. The attached HTML
mockup is direction, not spec.*

## 1. Step zero — answered

The transaction envelope already carries a wall-clock claim as `meta.time?: number` (epoch ms).
Keep that name. Do not rename it to `authoredAt`: existing data and the round-trip gates outweigh
the nicer word.

The doctrine stands as found:

- `seq` is record truth: causal order, replay order, and convergence order.
- `meta.time` is testimony: a claim by the writing seat's own clock.
- Merge/replay/projection never consult wall time.
- A replica that merges after a week offline may legitimately bring last week's `meta.time` claims
  into today's reading.
- The field is optional forever. Old txns and mixed histories render as visibly undated, never as
  errors and never as guessed dates.
- Attribution itself is a read-time projection and writes nothing.

One scoped exception belongs to this slice: the generic newsprint typing path already writes txns,
so it now includes the `meta.time` claim it is entitled to make. Without that, L1 would ship reading
`undated` on text the user just watched themselves type: true, but bug-shaped. This does not change
the read-nothing-writes-nothing property of attribution. It changes only the existing write path's
metadata.

## 2. Scope

In:

- L0 masthead byline.
- L1 block hover/caret caption.
- Generic newsprint typing txns start passing `Date.now()` into `Client.commitLocal`.
- Unit gates for the read-side projection and the timestamp writer seam.
- Small DOM tests for the masthead/caption rendering rules.

Out:

- L2 fresh ink.
- L3 ink mode.
- Any transaction-format migration.
- Any wall-time based ordering.
- Any record write caused by attribution rendering.

## 3. L0 — masthead byline

The masthead is document-level attribution as a newspaper idiom. It is always visible and quiet.

The seat list derives from live positions only. Tombstoned text, deleted markers, deleted islands,
and deleted inline objects do not count toward seats. Seats with no live positions do not appear.

Display:

- Seats ordered by live count descending, then lexicographic seat ascending for ties.
- Majority hand first is therefore deterministic across replicas.
- Agent-shaped seats are italic by grammar: the seat string contains `/`. No registry, no allow-list.
- `revised <time>` comes from the newest `meta.time` claim across all txns in the record.
- If no txn claims a time, render a visible undated statement, e.g. `revised - time unclaimed`.

The timestamp is displayed as testimony. It never changes document order and never decides which seat
is majority hand. A delete-only txn still revises the record: it does not contribute a seat when it
leaves no live positions, but it keeps its claim on the clock.

## 4. L1 — block hover/caret caption

The caption is a left-margin, per-block disclosure. It fades in on hover or caret presence after
roughly 120 ms. Empty blocks get no caption: a caption on nothing is a claim about nothing.

Block attribution is computed from live-space ranges:

1. Walk the live doc in record order.
2. A marker starts a block at its live offset.
3. The next live marker ends the previous block.
4. The block range excludes the marker itself and covers the block's live inline content up to the
   next marker.
5. Run `authorship(doc, from, to)` over that live range.

Caption content:

- Dominant seat = highest live character/position count, then lexicographic seat for ties.
- Honesty rule: render the bare seat only when that seat owns 100% of the block's live content.
- Otherwise `+N` is mandatory, where `N` is the count of other seats with live content in the block.
- Last-touched time = newest `meta.time` claim among txns that own at least one live position in the
  block.
- If none exists, render a visible undated statement, e.g. `time unclaimed`.

Time presentation:

- Relative under 7 days.
- Dated after 7 days.
- Absolute on hover via `title` or equivalent tooltip.
- No absent slot. No guessed `today`. No fallback to file mtime, load time, or local read time.

Named limit for this slice: L1 is live-only. Deletions do not move block captions here. A block
whose text `claude` trimmed today, leaving only `julian`'s yesterday prose, captions as bare
`julian` with yesterday's block time. That is deliberate scope, not an accident: L1 answers "whose
words are these?" rather than "who edited here last?" Fixing the edit-history reading means
consulting tombstones inside the block range, which drags in show-deleted and ink-mode questions
deferred to L3.

## 5. Read-side data

The read side needs an envelope index built from the txns newsprint already fetches:

- Parse every txn envelope with `txnFromJson`.
- Expand each envelope's `{ agent, range }` into the ids it claims to have minted.
- Map every minted id to `{ seat: env.agent, time: env.meta.time }`.
- Use only live positions from the current doc when accumulating L0/L1.

This mirrors the existing reply time helper's judgment: times live in the wire envelope, not in
the model document. The helper is best-effort by construction; absent `meta.time` is data, not
failure.

Ordering remains the existing causal order: `(seq, agent, rangeStart)`. The attribution index must
not feed back into projection, replay, reconciliation, editor state, or transaction sorting.

## 6. Write-side change

`tools/newsprint/web/main.ts` wires the generic editor's local commits through
`createCommitScheduler({ commitLocal: (txn) => client.commitLocal(txn), post })`.

This slice changes that seam to pass a fresh claimed wall time when the pending batch is committed:

```ts
commitLocal: (txn) => client.commitLocal(txn, Date.now())
```

The scheduler should not stamp time itself unless tests need an injected clock. The writer is the
client-side newsprint surface; the envelope claim belongs at the point it writes the txn file.

This preserves mixed history:

- New generic newsprint typing gets `meta.time`.
- Existing undated txns stay valid.
- CLI/homepage/comment paths that already stamp time keep doing so.
- Rendering still handles undated forever.

## 7. Gates

G-1 — honesty gate:

Seed a block with live text from two seats. The caption must render `dominant +1`, not the bare
dominant seat. Include an equal-live-count case and assert the lexicographic winner; render the same
record twice and assert identical caption text. Mutating the ownership threshold below 100%, or
removing the tie break, must turn the test red.

G-2 — undated renders visibly:

Seed a txn without `meta.time`. Masthead and block caption must render an explicit undated statement
(`time unclaimed` or equivalent), not an empty slot and not a guessed date.

G-3 — attribution never reorders:

Build two otherwise identical histories whose txns differ only by presence/value of `meta.time`.
Their projected document output order must be byte-identical. The attribution index may change
displayed time text; it must not change projection order, replay order, DOM block order, or editor
document content.

G-4 — agent italic derives from grammar:

Render seats `julian`, `advisor/claude`, and `cc/confident-pasteur-d734d6`. Only seats containing
`/` are italic. The test must not consult a registry or fixed agent list.

Additional pins:

- Empty blocks render no caption.
- New generic newsprint typing txns include `meta.time`.
- A txn with no live positions must not contribute a seat to the L0 byline, but may contribute
  `revised` time.

## 8. Deferrals

L2 fresh ink:

Needs a local last-visit mechanism. Cost: deciding where reader-local state lives, how it is keyed
per record and reader seat, and how it survives reloads without ever writing to the record.

L3 ink mode:

Separate design slice. Cost: wash palette per seat, per-run timestamp tooltip design, majority-hand
wash suppression, and show-deleted interaction.

Both deferrals are named here so L0/L1 does not absorb their storage, palette, or deleted-text
questions by accident.
