# Record snapshots — opening a record without replaying its life

**This is not compaction. Nothing in `txns/` is ever rewritten, merged, re-serialized or
removed.** Compaction is the epoch (row 109) and this must never drift into it. Everything below
is a cache built beside a record; if it and the log ever disagree, the log is right and the cache
is deleted.

**Date:** 2026-09-24
**Status:** draft. Owner rulings of 2026-09-24 folded in (sealed regime, storage location,
absorbed-set identity, the disagreement case). Not yet planned.
**Branch:** `cc/snapshot-spec`, off `main`. Spec only — no implementation.

## The seven-line contract

1. A snapshot is a **derived cache**. It can be deleted at any moment, by anyone, for any
   reason, and the record is unharmed. Rebuilding it is the only repair anyone ever needs.
2. **The transaction log is never touched.** A snapshot is written *beside* a record, never
   *into* one.
3. A snapshot names **the exact set of transactions it absorbed**, by transaction identity —
   never a high-water mark, never a filename comparison.
4. A reader that has a snapshot applies it, then applies exactly the transactions the snapshot
   does not name. A reader without one falls back to today's path and is correct, only slower.
5. **A snapshot lives under its record's regime.** Clear record, plaintext snapshot; sealed
   record, sealed snapshot; and any epoch change invalidates it.
6. A snapshot lives **outside the record directory** — never in `txns/`, never inside the record
   folder at all, never in an export, never in git.
7. **One definition.** Whatever builds a snapshot and whatever replays a log must produce the
   same document, and a test must prove it on real records, not fixtures.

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

**Opening a record costs O(its entire history), and history only grows.** It is not that one
record is slow; it is that the records someone uses most become permanently slower to open, in
proportion to how much they have been used. A tool that punishes use is a tool people stop using.

This already bites agents too. `colophon-agent-feedback` carries a measured paragraph from
`cc/board`: seven `zettel_read` calls in one working day, every one over the tool-result budget,
1.29 MB diverted to files, the largest single read 257 KB — roughly 64,000 tokens, a third of a
context window for one call.

## What already exists

- **The format already separates state from history.** A record is `base.json` plus an
  append-only `txns/`. The seam a snapshot needs is the seam the format is built on.
- **`GET /doc` already returns a compound envelope** — `{base, txns, regime?, granted?,
  founder?}` (`tools/butler/src/server.ts`, `handleGetDoc`). Adding a snapshot to that envelope
  does not invent a shape.
- **Sealing a blob already exists.** A sealed record's transactions are sealed under the current
  epoch's per-file subkey. Sealing one more blob uses the same primitive; what is new is the
  invalidation rule, which is one comparison.
- **Missing:** anything that materializes state, and any notion of which transactions a given
  materialization already contains.

## The naming rule, and the bug it exposes

`handleGetTxns` filters with `t.name > since` — a **lexicographic** comparison on filenames.
Filenames are seat plus counter range, so:

```
'julian.10-12.json' > 'julian.5-7.json'   →   False
```

`julian.10-12.json` sorts **before** `julian.5-7.json`. Lexicographic order is not causal order,
and it is not arrival order either.

**The rule, for snapshots and for every other caller:** a cursor is either the host's own arrival
order — a sequence number the host assigns and never reuses — or an explicit set. **Never a
filename comparison.** Row 170's `zettel_read {since}` inherits this rule by name.

For a snapshot the set is named by **transaction identity** — `{agent, from, to}`, the same
identity the diff-reading spec uses — not by filename. This matters beyond correctness: when row
107's segments land, one file may hold many transactions, and identities are the only names that
stay stable across that change. The tail is then "every transaction on disk whose identity is not
in the snapshot's set". Set membership is exact; ordinal comparison on these names is not.

**Audit, 2026-09-24 (do not take this as settled — re-run it as the plan's first task).** No
caller in this repository passes `?since=` to `/txns`. The browser's catch-up path
(`tools/newsprint/web/main.ts`, ~2262) fetches `/txns` whole and de-duplicates with a **Set of
names** — `known.has(f.name)` — which is set membership and therefore correct. `since.ts` and
`readSince` are a different, numeric `since` belonging to diff reading, not this filter. So the
defect is **a loaded gun on a public route rather than an active data loss**: the route offers
high-water-mark semantics that are wrong, and the first caller to trust them loses transactions
silently. It is filed as its own row on that basis, not as an outage.

## Shape of the design

Deliberately not a plan. Enough to argue about.

- **Where it lives.** Outside the record directory entirely: beside the sync bindings under the
  state root. Never in `txns/`, never elsewhere inside the record folder, never in an export,
  never in git. The reason is a property worth protecting by name — **a record exports as a plain
  folder that reads correctly with no server**, and a cache inside it would break that test.
- **Its regime.** A snapshot is a cache of the record and is protected exactly as the record is.
  Clear record: plaintext. Sealed record: sealed under the current epoch's per-file subkey, the
  same primitive that seals a transaction, applied to one blob. **Any epoch change invalidates
  it** — a revoke mints a new epoch, so the old snapshot is deleted on next open and rebuilt, and
  nothing sealed under a key a revoked seat held survives as a shortcut.
  *Why not simply skip sealed records:* most records here are sealed, so skipping would leave the
  records that matter exactly as slow as they are; and a plaintext snapshot would be the first
  plaintext copy of sealed content at rest on a member's disk, which backups and cloud-synced home
  folders turn into real exposure. It is also precisely the promise the E2EE spec's ruling 6
  makes — *sealed everywhere, the host unseals on read*. This is the local-case first half of what
  that design reserved as the "newcomer snapshot" rider.
- **Who builds it.** The host, off the write path. A write must never wait for a snapshot. The
  obvious trigger is "on read, when the tail exceeds N transactions", which self-tunes: an idle
  record never rebuilds, a busy one rebuilds often.
- **What the wire gains.** `GET /doc` gains an optional snapshot plus the identity set it
  absorbed; the client applies it and asks for the remainder. A client that ignores the field is
  correct.

## What proves it

One property, tested on real records rather than fixtures: replay-from-log and
snapshot-plus-tail produce byte-identical documents.

Plus the fallbacks, which are the entire safety story and must be **exercised**, not assumed:

- **Absent** snapshot → replays, correct.
- **Corrupt** snapshot → ignored, replays, correct.
- **Stale set** — the snapshot names identities that no longer match what is on disk → ignored,
  replays, correct.
- **Disagreement** — a transaction present on disk whose identity **is** inside the snapshot's
  claimed set, but whose bytes differ. The log wins, the snapshot is deleted, and **nothing about
  the record is altered**. This case is called out separately because it is the one where a cache
  could plausibly be treated as authoritative, and it must not be.
- **Epoch change** → snapshot invalid, deleted, rebuilt.

## What this is not

- **Not compaction.** See the opening paragraph. Row 109 owns epochs; this row must never
  become a way to reach them by accident.
- **Not a new source of truth.** Log over cache, always.
- **Not a read-scoping feature.** Row 170's `zettel_read {since}` and thread-scoped reads are a
  separate want. They would help agents; they would not make opening a record cheap. Kept apart so
  neither waits on the other — though both inherit the cursor rule above.

## Open questions for the owner

1. **Does the snapshot ship to the browser, or only shorten the server's own work?** Shipping it
   is the bigger win and the bigger surface.
2. **What is the rebuild trigger** — tail length, wall-clock age, or explicit only?
3. **Does this need an ADR as well as a spec?** It changes what a host may write beside a record,
   which reads like a decision rather than an implementation.
