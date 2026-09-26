# A maintained reading in the host

**Date:** 2026-09-26 · **Status:** design, approved in conversation, not yet planned
**Predecessor:** `2026-09-24-record-snapshot-design.md` (shipped 0.176.0)

## The question this answers

Julian, on being shown a proposal to cache `classifyRecord`'s answers:

> *Have we considered an architecture that builds these readings as you write?*

No, and we should have. The snapshot cache (shipped) and the classification memo (proposed, now
dropped) are both **read-side compensations for a host that discards its own knowledge after every
operation**. Neither addresses why the knowledge is discarded.

The direction was named once before, by the "not answering" investigation, and never built:
*"an incremental or cached reading per landed state, shared by waiters, MCP reads and GET /txns."*

## The measurement that decides it

| record | txns | know nothing changed | `readRecord` | `openRecord` (today, 0.176.x) |
|---|---|---|---|---|
| Guru Board | 2955 | **1.55ms** | 1190ms | 609ms |
| Colophon Roadmap | 2145 | **1.01ms** | 412ms | 255ms |
| meki | 1654 | **0.76ms** | 1482ms | 452ms |

`landedStateOf` is a recursive dirent count that already exists.

**Measure against `openRecord`, not `readRecord`** — the host uses `openRecord` since 0.176.0, so
that is the baseline this has to beat. **Roughly 390x** (Guru Board 609ms → 1.55ms). Against a
pre-snapshot read it is ~770x, which is the more flattering number and the wrong one to plan with.

The dropped memo was 45x, and could never approach either figure: being content-keyed it must
still read the whole log (43ms) and hash it (3.5ms) before it can answer.

## Why the host is the right place

`zettel serve` is long-lived, holds an SSE stream per record, and **serves MCP in-process** —
`handleMcp` at `serve-verb.ts:980`, `/.well-known/zettel/mcp`. There is no stdio MCP verb. So every
agent turn already runs inside the process that would hold the reading.

Three process families, and this serves one of them:

| | what it is | served by |
|---|---|---|
| the host | long-lived; MCP, `/doc`, SSE, `GET /txns` | **this design** |
| sweeper children | long-lived separate processes, own caches | the on-disk snapshot |
| one-shot CLI | `zettel read` at a terminal | the on-disk snapshot |

This does not replace the snapshot. The snapshot is the cold and cross-process story; this is the
warm in-process one. They compose.

## The pattern already exists in the host

`serve-verb.ts:911`:

```ts
const metadataOf = (dir: string) => {
  const landed = landedStateOf(dir);
  const hit = metadata.get(dir);
  if (hit?.landed === landed) return hit;        // maintained reading, keyed on landed state
  const { txns } = readDir(dir);
  const cls = classifyRecord(txns);
  const reading = { landed, txns, birthSalt: …, signed: …, recordId: …, regime: … };
  metadata.set(dir, reading);                     // …and `cls` is discarded here
  return reading;
};
```

The idea is not new. It is applied to four scalars and withheld from the two expensive things it
already computed — and never extended to the document at all.

**Evidence that this costs real work today**, verified by reading, with lines:

- `serve-verb.ts:640, 644, 645` — one dispatch block folds the chain **three times**: an explicit
  `classifyRecord(txns)`, then `openRecord`, then `viewsOf`, each folding independently.
- `serve-verb.ts:1005-1011` — a comment says `granted` comes "from the SAME fold `metadataOf`
  already keeps". `metadataOf` keeps no fold, and the next line calls `classifyRecord` again. The
  comment describes a mechanism that is not there.

## The design

### The reading

One object per record, held in the host:

```
reading(dir) → { landed, txns, baseJson, cls, doc }
```

`metadataOf`'s four scalars derive from `cls` and stay available. Everything in the host that
currently re-derives asks this instead: `/doc`, SSE dispatch, `GET /txns`, the MCP tools,
`granted`, `syncOf`.

### Why it is sound

Two claims, both already load-bearing in shipped code:

1. **Invalidation.** `landed-state.ts`: *"File contents are immutable; a count change is therefore
   the complete invalidation signal."* This design inherits that claim rather than making a new
   one. Its known limit is recorded under Risks below.
2. **When an update may be incremental.** Only when every new transaction sorts canonically after
   everything held. Otherwise the fold cascades — `classifyRecord` binds a seat to the
   canonically-*earliest* grant, and a rebinding "can invalidate grants the losing key had itself
   issued". That test already exists as `lateArrival`, built for the snapshot.

### Two stages

**Both stages are in scope. They are one slice, in separate commits with separate gates.**

**Stage one — rebuild on any change.** The reading is held; any landed-count change discards it and
rebuilds from scratch. No incremental logic at all. Every read of an *unchanged* record becomes
~1.5ms.

**Stage two — incremental tail.** On a change, diff the file set. An append-only tail with no grant
and no revoke → apply the tail to the held document and keep the fold. Anything else — a
canonically-early arrival, a grant, a revoke, a count that decreased → full rebuild. Conservative
by default.

**Why stage one is not shippable alone, stated plainly.** An earlier draft called stage two
optional — "almost all of the prize with almost none of the risk" — and that was wrong about which
prize. The stall that motivated this work happens *while someone is typing*, and every keystroke
changes the record, so under stage one every read in that window rebuilds and pays full price.
Stage one helps records nobody is currently editing: agent reads, shelf sweeps, the ~35 idle
records. That is most reads by count and it is worth having, but it is not the case that made
anyone notice.

**Stage two is the one that fixes typing** — a keystroke becomes "apply one transaction" instead of
"replay 2,955". It is also where a wrong answer becomes a wrong document served confidently, which
is why it keeps its own commit and its own gates rather than its own release.

The relationship is: stage one builds the shelf, stage two puts the heavy thing on it.

### Where it lives

A `RecordReadings` object created once in `serve-verb.ts` and passed to route handlers and MCP
tools the way `metadataOf` is today. **Not a module-level singleton**: the host already threads its
state this way, and a singleton leaks between tests.

### Bound

One entry per record. Measured: **121 bytes per transaction, 214KB for the largest records**, and
about **1MB for this machine's entire 38-record corpus**. A transaction budget with
least-recently-read eviction, not an entry count — it self-scales across many small records or few
large ones.

**Provisional budget: 200k transactions (~24MB), to be replaced by a measurement**, in the same
way `REBUILD_AFTER` carries its own fitted table. It is ~25x this machine's whole corpus, so the
intent is that eviction effectively never fires here and the bound exists for the pathological
case. A number nobody measured is the thing this line of work has been wrong about before.

## What this does not do

- No disk, no persistence, no cross-process sharing.
- No change to the on-disk snapshot, which remains the cold-start and one-shot-CLI story.
- Nothing for the sweeper children, which have their own caches and now use snapshots (0.176.1).
- It does not lower the cost of a *first* read of a record. That is the snapshot's job.

## Risks, and what is done about them

**A 1:1 content swap at equal count.** `landedStateOf` counts files, so contents that changed
without the count changing would go unnoticed.

An earlier draft named `git checkout` as the way that happens. **That is out of date: records have
moved out of git, and the app shell owns them.** Verified rather than assumed —
`~/.config/zettel/roots.json` holds exactly one root, `~/.local/share/zettel/held`, and serving is
strictly root-scoped (`serve-verb.ts:368-372` scans `[...current.roots, heldRootReal]`, and
`edit.ts` resolves a name *through* those roots rather than serving an arbitrary path). The
repository's own `docs/*.zettel` are never served by the host. A git-backed record could only come
into reach if someone explicitly ran `zettel roots add` on a repository, which is their choice and
visible to them.

What remains is a local writer mutating `held/` behind the app shell's back — a restore over a live
directory, or tampering. **Tampering is outside the threat model**: anyone who can write there can
also modify the host binary, and no cache design survives that.

**And the exposure is bounded rather than permanent.** This cache delays re-verification; it does
not weaken verification. The moment anything appends, the count moves, the reading is rebuilt, and
the chain is folded and verified in full. There is no state in which a wrong answer persists across
a write.

The codebase already accepts this trade for `zettel_wait` and `metadataOf`. If it ever needs
closing, the fix is the snapshot's own content digest, at a measured ~47ms floor instead of 1.5ms —
a decision to take on evidence, not pre-emptively.

**The cascade.** Addressed by staging: stage one never applies an update incrementally.

**Serving a stale document.** The reading is keyed on landed state and rebuilt on any change, so
staleness requires the invalidation signal itself to be wrong — which is risk one, not a second
risk.

**Memory.** Bounded by transaction budget; measured above.

## How it is proven

The instrument exists: `classifyCountForTests()` (added 0.176.1, mirroring `unsealCountForTests`).
It counts **folds**, not call sites — the distinction matters, because the gate it replaced counted
`classifyRecord(` occurrences in one file, reported one, and missed a second fold reached through a
helper.

- A second read of an unchanged record folds **zero** times.
- Stage two: a read after one appended transaction folds zero times and applies one.
- Each cascade case — canonically-early arrival, grant, revoke, decreased count — asserts a
  rebuild **and** a document identical to a full replay.
- Equivalence is always `sameDocument`, never serialized bytes.
- Red-first on every gate, and the non-vacuity half: the counter must be shown to move at all.

**A fold census comes first.** Before caching anything, count the folds a real `/doc` request and a
real save actually perform. Three in one dispatch block were found by reading; the honest first
step is to measure, because some of the prize is deleting duplicate work rather than caching it.

## Open

- Whether stage two's conservative trigger (no grant, no revoke, nothing canonically early) can be
  widened once measured. Start strict; widen only on evidence.
- Whether `metadataOf` is absorbed into the reading or kept as a facade over it.
