# Record snapshots — opening a record without replaying its life

**Date:** 2026-09-24
**Status:** draft, not approved. Written at the owner's request after a measurement on the
Colophon Roadmap board ("UX: Navigating to another record takes forever, why?").
**Branch:** `cc/snapshot-spec`, off `main`. Spec only — no implementation.

## The six-line contract

1. A snapshot is a **derived cache**. It can be deleted at any moment, by anyone, for any
   reason, and the record is unharmed. Rebuilding it is the only repair anyone ever needs.
2. **The transaction log is never touched.** Not compacted, not re-serialized, not pruned.
   A snapshot is written *beside* a record, never *into* one.
3. A snapshot names **the exact set of transactions it absorbed** — never a high-water mark.
4. A reader that has a snapshot applies it, then applies exactly the transactions the
   snapshot does not name. A reader without one falls back to today's path and is correct,
   only slower.
5. A snapshot of a **sealed** record is plaintext state and is protected exactly as the
   record's contents are, or it is not written at all.
6. **One definition.** Whatever builds a snapshot and whatever replays a log must produce
   the same document, and a test must prove it on real records, not fixtures.

## Why

Measured on the owner's live host, 2026-09-24, read-only `GET`s:

| record | `GET /doc` | payload |
|---|---|---|
| Guru Board | 1.47s | **4,238,186 bytes** |
| Colophon Roadmap | 1.15s | 1,774,444 bytes |
| Rafyo board | 0.35s | 249,067 bytes |

`GET /doc` returns within **120 bytes** of what `GET /txns` returns for the same record. It is
not a snapshot; it is the log. Guru Board's `base.json` is **4 KB**. Its `txns/` directory is
**11 MB across 1,893 files**. Opening it downloads the 11 MB.

Transfer is the cheap half. Those bytes are then parsed and every transaction replayed before
anything paints, so the numbers above are a floor, not a cost.

The shape of the complaint follows directly: **opening a record costs O(its entire history), and
history only grows.** It is not that one record is slow. It is that the records someone uses
most become permanently slower to open, in proportion to how much they have been used. A tool
that punishes use is a tool people stop using.

This also already bites agents. `colophon-agent-feedback` carries a measured paragraph from
`cc/board`: seven `zettel_read` calls in one working day, every one over the tool-result budget,
1.29 MB diverted to files, the largest single read 257 KB — about 64,000 tokens, a third of a
context window for one call. Same cause, different door.

## What already exists

Three of the four pieces are in place, which is why this is worth doing now.

- **The format already separates state from history.** A record is `base.json` plus an
  append-only `txns/`. The seam a snapshot needs is the seam the format is built on.
- **The wire already speaks incrementally.** `GET /txns?since=<name>` is implemented
  (`tools/butler/src/server.ts`, `handleGetTxns`) and filters the log server-side. What is
  missing is a materialized state to be incremental *from*.
- **`GET /doc` already returns a compound object** — `{base, txns, regime?, granted?, founder?}`
  (`handleGetDoc`, same file). Adding a snapshot to that envelope does not invent a shape.
- **Missing:** anything that materializes state, and any notion of which transactions a given
  materialization already contains.

## The trap this spec exists to name

`handleGetTxns` filters with `t.name > since` — a **lexicographic** comparison on filenames.
Filenames are seat plus counter range, so `julian.10-12.json` sorts **before** `julian.5-7.json`.
`main.ts` already carries a comment about this, in the context of causal ordering.

Lexicographic order is not causal order. A snapshot whose boundary is "every transaction whose
name sorts at or below X" would **silently drop transactions that were written before X but
sort after it**, and a reader would open a record missing edits, with no error anywhere.

Hence contract line 3. A snapshot must name the **set** it absorbed — the txn file names it
consumed, or a digest over that set — and the tail is "every file in `txns/` not in that set".
Set membership is exact; ordinal comparison on these filenames is not. This is the single
most likely way to build this wrong, and it would present as data loss rather than as a bug.

## Shape of the design

Deliberately not a plan. Enough to argue about.

- **Where it lives.** Beside the record, not inside it: a sibling cache directory, or under the
  host's XDG cache. Never under `txns/`. A reader that finds no snapshot, a corrupt one, or one
  whose named set does not match what is on disk, ignores it and replays. That fallback is the
  whole safety story, and it must be exercised by a test, not assumed.
- **Who builds it.** The host, off the write path. A write must never wait for a snapshot. The
  obvious trigger is "on read, when the tail exceeds N transactions", which self-tunes: an idle
  record never rebuilds, a busy one rebuilds often.
- **What the wire gains.** `GET /doc` gains an optional snapshot plus the set it absorbed; the
  client applies it and asks for the remainder. A client that ignores the field is correct.
- **Sealed records.** The snapshot is plaintext state. For a sealed record it is protected as the
  record is, or it is not written. "Faster" is not a reason to leave decrypted state on disk, and
  a half-measure here would be worse than the slowness it fixes.
- **What proves it.** One property, tested on real records rather than fixtures: replay-from-log
  and snapshot-plus-tail produce byte-identical documents. Plus the fallbacks — absent snapshot,
  corrupt snapshot, snapshot naming a set that no longer matches disk.

## What this is not

- **Not compaction.** Nothing in `txns/` is ever rewritten, merged or removed. The frozen
  homepage record's rule (`CLAUDE.md`, ADR 019) stands untouched, and so does every other
  record's.
- **Not a new source of truth.** If snapshot and log ever disagree, the log is right and the
  snapshot is deleted.
- **Not a read-scoping feature.** Thread-scoped and cursor-based reads are a separate want, also
  logged in `colophon-agent-feedback`. They would help agents; they would not make opening a
  record cheap. Worth keeping apart so neither waits on the other.

## Open questions for the owner

1. **Does the snapshot ship to the browser, or only shorten the server's own work?** Shipping it
   is the bigger win and the bigger surface.
2. **Sealed records: protect the snapshot, or skip snapshots for sealed records entirely?**
   Skipping is simpler and safe, and leaves the slowest records slow — most records here are
   sealed, so this may be the whole question rather than a detail.
3. **What is the rebuild trigger?** Tail length, wall-clock age, or explicit only.
4. **Does this need an ADR as well as a spec?** It changes what a host may write beside a
   record, which reads like a decision rather than an implementation.
