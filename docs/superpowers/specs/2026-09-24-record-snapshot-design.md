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
- **Validation is already separable.** `classifyRecord(txns)` is called standalone in
  `epoch-keys.ts` (`heldEpochsFor`, `unsealerFor`), and `unsealerFrom` takes a pre-computed `cls`
  precisely so `read-record` "must not pay for a second fold". What is missing is an *apply* entry
  point that takes a pre-computed `cls` and a base that is document state.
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

## A snapshot shortens application, never validation

**Ruled 2026-09-24, after the first implementation failed on every real record.**

The plan first assumed a snapshot's base was "the same shape as `base.json`, so `replayRecord`
consumes it unchanged". **That is false for a signed record**, which is every record that matters
here. `replayRecord` validates the signature chain from the founding self-grant, and the founding
self-grant lives in the *transactions*. A snapshot's base is `serialize(doc)` and carries no chain
material, so a tail-only replay has no birth to trust: measured on six real records, all six
replayed to a document differing from the log, reporting *"signed transactions with no valid
founding self-grant … 827 transactions withheld"*.

So: **a snapshot's base is document state. The chain is validated from the log on every open. A
snapshot shortens application only, never validation.**

The alternative — a snapshot carrying chain material — is rejected on a stronger ground than
effort. It would be **a second source of truth for who may write**, and that is the one thing the
"log wins on disagreement" rule cannot check without redoing the work it exists to skip. Document
state is safe to cache because a wrong cache yields a wrong document, which the digest catches.
Membership state is *not* safe to cache, because a wrong cache yields a valid-looking document
with a forged author, which nothing catches.

Validating over the log on every open is also the strongest form of the disagreement check Pin 4
asked for. The digest then only has to cover what validation does not: that the bytes applied into
the snapshot are the bytes on disk.

### What a serialized document is NOT a base for — four numbers, and one open question

**Ruled 2026-09-24:** a snapshot's base is the complete CRDT state — every character with its
identity including the deleted ones, the deleted set, and the counters application consults —
**never the reading serialization**. There is no point in a history where nothing anchors
backwards, so "snapshot only at safe points" is dead.

`meki`, 1,654 transactions, snapshot taken at the midpoint and the tail applied onto it:

| | live | dead | total |
|---|---|---|---|
| full replay | 11,557 | 49,995 | **61,552** |
| snapshot + tail | 12,909 | 32,605 | **45,514** |

**81% of `meki`'s state is tombstones** (49,995 of 61,552). That single number is why a
reading-shaped base cannot work and why no prefix is safe: the anchors outnumber the text four to
one, and a tail reaches into them.

Characters of the snapshot path bucketed against the full replay **by identity**, not by text:

| bucket | count |
|---|---|
| absent from full entirely — identity re-minted | **0** |
| live in snapshot path, DEAD in full — a delete missed | **3,256** |
| same liveness, different position — an anchor lost | **9,623** |
| identical id *and* position | **30** |
| present in full, missing from the snapshot path entirely | **16,038** |

**Bucket 1 is zero: `serialize` preserves every identity it emits.** Nothing is re-minted, and
nothing is misplaced *into* existence. It also emits tombstones — 8,413 of the 10,783 runs in the
bytes are marked deleted — so "a reading loses the tombstones" is **false as written**.

**OPEN, and `stateOf`'s specification waits on it.** `serialize` preserves every identity it emits
(bucket 1 = 0), but the snapshot-path state lacks 16,038 characters that the full replay has.
**Whether they were pruned at serialization or dropped during tail application on missing anchors
is unmeasured**, and the two stories imply different fixes:

- *Pruned at serialization* — a third of the tombstones are dropped on the way through, and the
  question becomes which and why (born-and-buried in one transaction? merged runs losing inner
  ids? run boundaries?).
- *Dropped during application* — `serialize` prunes almost nothing, and apply, meeting an insert
  whose anchor is absent, **drops it**, cascading to every later insert anchored to it.

The partition that settles it is one lookup per missing id: was its inserting transaction in the
absorbed set, or in the tail? Until that is run, no sentence here claims which.

A second measured fact is owed alongside it: **what `apply` does when an op cannot resolve** — drop
the op, drop the whole transaction, or fall back to a position. Nobody currently knows, and it is
the failure mode of every future incomplete state, snapshot or not.

### Is it worth building? Measured, and yes

Arrival order versus causal key, by file mtime, across every local record:

| record | txns | late arrivals | worst rewind |
|---|---|---|---|
| Colophon Roadmap | 2,143 | **0** | 0 |
| Guru Board | 1,900 | 1 | 1 |
| meki | 1,654 | 2 | 2 |
| Rafyo board | 310 | 0 | 0 |
| Nik demo 2026-09-16 (**relayed**) | 200 | **16 (8%)** | 5 |

**`meki`'s 2 in 1,654 is the answer: the high-key rule would discard a snapshot roughly once every
eight hundred transactions.** That settles the build-or-not question — the rule is cheap enough
that having it costs almost nothing, and the record it protects is exactly the kind this feature
exists for.

Out-of-order arrival tracks **remoteness**, not size: every record above is local-only except
`Nik demo`, the one that synced across a relay, which is 8%. So a relayed record will discard more
often, which argues for a cheap rebuild trigger (open question 2) rather than against the feature.

**Name-order inversions are NOT late arrivals.** `meki` has 16 by filename sort and 2 by arrival.
The danger was never that transactions arrive late; it is that `readDir` returns a name-sorted list
and any prefix of it is wrong.

### The gate this ruling was conditional on — measured, and it holds

One cold open, median of three, phases timed separately:

| record | txns | total | read+parse | verify+classify | apply |
|---|---|---|---|---|---|
| Colophon Roadmap | 2,108 | 614ms | 31ms (5.1%) | 194ms (31.7%) | **388ms (63.2%)** |
| Guru Board | 1,893 | 1,000ms | 32ms (3.2%) | 228ms (22.8%) | **740ms (74.0%)** |
| meki | 1,654 | 1,807ms | 25ms (1.4%) | 283ms (15.7%) | **1,499ms (82.9%)** |

Apply is the majority in every case, so shortening application alone delivers the win and the
question is closed — no separate memo of the classification result is to be built.

The second number matters more than the first: **apply's share grows as the record grows** —
63% → 74% → 83% — while verify+classify stays roughly flat in absolute terms (194–283ms), because
verification scales with the *number of envelopes* and application scales with *content*. The
records this feature exists for are precisely the ones where apply dominates hardest.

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

**Fixtures are signed.** Every test builds its record with `zettel init` **plus at least one
grant**. An unsigned record is the exception here, and the first implementation passed nine tests
against an unsigned fixture while being wrong on all six real records — the fixture that passed
was the exception, and it hid the defect the whole design turns on.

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

1. **Does the snapshot ship to the browser, or only shorten the server's own work?** Now shaped,
   though not answered. A snapshot **never crosses a trust boundary as a trust object**: the
   receiver validates the chain from the log regardless, so wire delivery saves apply time and
   nothing else, and the transaction bytes still travel.
   **Measured 2026-09-24:** the browser does **no** chain verification today — `classifyRecord` is
   not called, not even bundled (0 definitions, 0 calls in `tools/newsprint/web/dist/bundle.js`);
   it takes `regime` and `granted` as the host reports them in `/doc`. So a host-built snapshot
   over loopback adds **no new trust**, and is a free win rather than a new exposure. What remains
   is only whether the apply saving is worth the surface.
2. **What is the rebuild trigger** — tail length, wall-clock age, or explicit only?
3. **Does this need an ADR as well as a spec?** It changes what a host may write beside a record,
   which reads like a decision rather than an implementation.
