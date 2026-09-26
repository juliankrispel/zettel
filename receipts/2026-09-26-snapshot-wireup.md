# Phase A: opening a record through a snapshot, and what measuring it found

**Date:** 2026-09-26 · **Branch:** `cc/snapshot-wireup` · **Plan:**
`docs/superpowers/plans/2026-09-24-record-snapshots.md`

## The short version

The snapshot machinery merged on 2026-09-25 (`5862e03d`) was **inert and, once made to run, slower
than the full replay it replaced.** Both faults were invisible to a green suite and to review.
Measurement found them; nothing else would have.

After the fixes, every real record opens faster: **1.1x–3.3x**, Guru Board 1176 → 609ms.

## What the measurement found, in the order it found it

### 1. The wrong corpus

The first six records measured were the largest in the repo's `docs/` tree. **All six are
unsigned**, and an unsigned record cannot be snapshotted at all — the digest is over each
envelope's `sig` and there is none.

The signed corpus lives in `~/.local/share/zettel/held`, Colophon's own directory: **38 records, 36
of them signed**, topping out at 2955 / 2145 / 1654 transactions. Working documents in a repo and
records in the product are two different populations, and only one of them is the subject.

### 2. A probe that measured a different program

Against the right corpus, `buildSnapshot` refused **all 36**, with:

    a snapshot would record as absorbed what this replay did not resolve: 90 skipped op(s)
    {"code":"unregistered-island-type","detail":"comment-thread", ...}

The reading was that the refusal rule is too strict for real records. It is not. `index.ts:84-85`
calls `registerCommentIsland()` and `registerFigureIsland()` before any read; the probe did not, so
every island op became an unregistered-type skip. Registering them cleared all 36.

**This was one step from a defect.** The conclusion on the table was "loosen `snapshotRefusal`" — a
safety rule, weakened on the strength of a mis-configured probe.

### 3. The feature was inert on every record that matters

With islands registered, the probe reached `applyFrom` and threw:

    doc-dir: sealed record has a clear base.json

A snapshot's base is `serialize(doc)` — plaintext by construction — and `loadDoc` requires a sealed
record's base to be a sealed envelope. So applying a tail onto a snapshot failed on **every sealed
record**, which is the shape every real record has.

The suite was green because of a coverage hole with a shape worth naming:

| sealed test | what it exercises |
|---|---|
| `a sealed record with no key must refuse loudly` | snapshot never built |
| `a snapshot sealed under the wrong name…` | snapshot **dropped** |
| `a snapshot built under a retired epoch…` | snapshot **dropped** |

Three sealed tests, not one of them the happy path. Every test that actually applied a tail used a
**clear** fixture. Green, and inert.

Fixed by `loadDoc`'s `basePlaintext`, gated to `read-record.ts` exactly as `precomputed` is. Two
tests added, both asserting `usedSnapshot`/`sameDocument` rather than the document alone — without
that they pass on the fallback path, which is how the gap survived in the first place.

### 4. Slower than the thing it replaced

With the feature actually running, the honest comparison — `readRecord` against `openRecord`,
end to end, not `applyFrom` in isolation:

| record | txns | readRecord | openRecord | |
|---|---|---|---|---|
| Guru Board | 2955 | 1180ms | 1244ms | **0.9x** |
| Colophon Roadmap | 2145 | 423ms | 635ms | **0.7x** |
| Rafyo board | 316 | 95ms | 164ms | **0.6x** |
| Nik demo | 200 | 53ms | 107ms | **0.5x** |

`classifyRecord` verifies the whole signature chain — 316ms on Guru Board — and the path ran it
**four times**: `tipsOf`, `unsealerOver`, `openRecord`, and a fourth inside the try block that
**shadowed** the third.

That fourth one deserves its own sentence. `const cls = classifyRecord(txns)` inside the branch
shadows the outer binding perfectly legally. It type-checks. `noUnusedLocals` says nothing, because
the outer binding is still used. Every test passes. It cost 317ms, and it was found only because a
phase measurement refused to add up: the steps summed to 586ms and the function took 910ms.

One classification, threaded:

| record | txns | regime | readRecord | openRecord | speedup |
|---|---|---|---|---|---|
| Guru Board | 2955 | sealed | 1176ms | 609ms | 1.9x |
| Colophon Roadmap | 2145 | sealed | 427ms | 255ms | 1.7x |
| meki | 1654 | clear | 1485ms | 452ms | 3.3x |
| Rafyo board | 316 | sealed | 93ms | 69ms | 1.4x |
| Nik demo | 200 | sealed | 56ms | 40ms | 1.4x |
| Testing things | 103 | clear | 23ms | 16ms | 1.5x |
| School | 90 | sealed | 14ms | 11ms | 1.3x |
| testing-colophon | 58 | clear | 26ms | 23ms | 1.1x |

A gate keeps the shadow out: `openRecord classifies the record exactly once`, counted over
`stripComments` output because the prose around that code says `classifyRecord` repeatedly and a
naive grep would count the comments and pass. Red-first, with the other half shown: reintroducing
the shadow leaves `typecheck-all: clean` and fails only the new gate.

## Against the premise

The spec measured that **apply is 63–83% of a cold open**, and that is correct. What does not
follow is that a snapshot saves it: a snapshot does not remove apply, it substitutes
`deserialize(snapshotBase)`, which costs 186ms of Guru Board's remaining 609ms. **The realized
saving is 48% on the largest record** (1176 → 609ms), and 1.1x–1.5x on most. The reason is structural rather than fixable: `classifyRecord` is now **52% of
what an open costs**, and a snapshot shortens application, never validation. Guru Board's ceiling is
about 3.1x no matter how good the cache gets.

Still worth having — 1.2s to 0.6s on the board Julian actually uses — but "apply is 74% of the
open" and "a snapshot saves 74%" are different sentences, and the plan now says so.

## N, measured

N = `rebuildCost / perTransactionApplyCost`, both fitted by least squares over tail lengths
{0,16,32,64,128,256}:

| record | txns | rebuild | ms/txn | N | R² |
|---|---|---|---|---|---|
| Guru Board | 2955 | 63.5ms | 0.291 | 219 | 0.972 |
| Colophon Roadmap | 2145 | 12.6ms | 0.082 | 154 | 0.982 |
| meki | 1654 | 81.8ms | 0.757 | 109 | 0.986 |
| Nik demo | 200 | 1.4ms | 0.062 | 24 | 0.997 |
| Rafyo board | 316 | 2.5ms | 0.132 | 19 | 0.844 |

True N is per-record and spans 19–219. **`REBUILD_AFTER = 128`** sits inside the band the large
records set, which is where the choice matters: rebuilding early on a big record adds its whole
rebuild cost to an open (63.5ms on 609ms), while rebuilding late on a small one costs a few
milliseconds on an open already under 70ms. The error is asymmetric, so the constant leans late.

**The first estimate was garbage**, and the constant's docblock says so: two points, both dominated
by the fixed cost of deserializing the snapshot base, produced a *negative* marginal cost on
Colophon Roadmap (64 transactions apparently cheaper than 8) and N = 2122 on Guru Board. A
difference of two noisy large numbers is not a measurement.

## Red-first found a hole the tests did not

Three mutations against the trigger: disabling it failed 2 tests, always firing failed 6 — and
replacing the reading's real unresolved set with an empty one **passed all nineteen**. The rule was
tested by calling `snapshotFrom` directly; nothing tested the *wire* between it and `openRecord`.
A twentieth test opens a record with a corrupted signature and asserts no cache is left behind, with
non-vacuity on both halves (something really quarantined; the tail really cleared the threshold).

## What shipped

- `basePlaintext` — the sealed-base fix, without which none of this runs.
- One classification per open, plus the gate.
- `snapshotFrom` — a build with no replay, so the trigger can run synchronously; `buildSnapshot` is
  now that plus the replay, and a test asserts they agree.
- The rebuild trigger at `REBUILD_AFTER = 128`, `rebuildAfter` injectable because every fixture here
  is shorter than 128 and the only otherwise-possible test is "it did not fire".
- Atomic writes (temp + rename), because reads trigger writes now and two opens of one record can
  land together.
- `openRecord` as a drop-in for `readRecord` — same shape plus `usedSnapshot` and `reason` — and
  the seven host-side readers migrated: `mcp-tools.ts` (5), `index.ts`, `serve-verb.ts`.

## Not migrated, on purpose

`state-sweeper-child.ts`, `custody.ts`, `arrangement-io.ts`, `links-verb.ts` still call
`readRecord`. Explicit per-site choice is the reason this layering was picked over making
`readRecord` transparently snapshot-aware: a background sweeper touching many records once each
would pay the cache's write cost and never collect on it. Migrate them when someone measures a
reason to.

## Verified in the primary checkout, after the merge

Re-measured from `/Users/juliankrispel/projects/zettel` on `main` at `120d7377`, against the live
records (machine busier, so absolutes are higher; the ratios are the point):

| record | txns | readRecord | openRecord | |
|---|---|---|---|---|
| Guru Board | 2955 | 2691ms | 916ms | 2.9x |
| Colophon Roadmap | 2145 | 491ms | 304ms | 1.6x |
| meki | 1654 | 1690ms | 516ms | 3.3x |
| Rafyo board | 316 | 104ms | 73ms | 1.4x |

Worth recording that the first attempt here printed nothing but headers and threw
`is sealed and this terminal holds no key`. Not the product: the probe still called the old
three-argument `openRecord(dir, stateRoot, opts)`, so `stateRoot` landed in the `opts` slot and
`keysRoot` went missing. A stale caller of a changed signature fails exactly like a missing key —
another reason the API change was worth making a one-word drop-in for the real call sites.

## Still owed

- **The browser half** is still gated on its two facts (does the browser verify? who unseals for
  it?). Nothing here touches the wire.
- **A cold-open measurement through the INSTALLED `zettel` binary**, rather than through
  in-process calls. Everything above excludes process start and module load, which a real
  `zettel read` pays; and the globally installed binary is still an older build, so nothing here
  has been seen through the door a user actually uses.
- **A per-record N**, if anyone wants the last few percent: true N spans 19–219 and one constant
  cannot serve both ends. Not worth it until something measures the cost of getting it wrong.
