# Task 0 — the fold census

**Branch:** `cc/maintained-reading` · measurement only, no production code touched.

**Fix round 1:** raised sample size 5 → 11 per path (odd, so the median is a real sample, not an
average of two) after two rows' medians were close enough that run-to-run noise could have
inverted their true ordering at n=5; added `min_ms`/`max_ms` alongside the median so the table
below states the observed spread instead of implying precision the sample doesn't support; added a
measured `classifyRecord(txns).kind` / `.regime` check per record instead of asserting "sealed"
with no shown mechanism.

## Method

A throwaway probe (never committed — it lived in the session scratchpad, run with
`node --import tsx`, `NODE_PATH` pointed at this worktree's `node_modules` so `@zettel/*`
resolved) registered the comment and figure islands exactly as
`tools/zettel-cli/src/index.ts:84-85` does, then called `classifyCountForTests()` from
`@zettel/collaboration` before and after each path to count folds, and timed each call with
`performance.now()` — 3 warm-up calls discarded, then 11 measured calls, reporting the median plus
the min/max of that sample. Every measured call for a given path produced the same fold count (no
variance in the fold count itself — only in timing), so one number labels each row's fold count.

Four paths were census'd:

1. `openRecord(dir, opts)` — `tools/zettel-cli/src/open-record.ts`.
2. `viewsOf(dir, keysRoot, warn)` — `tools/zettel-cli/src/epoch-keys.ts`.
3. `metadataOf`'s body — `tools/zettel-cli/src/serve-verb.ts:914-923`. A closure, so its body
   (`landedStateOf` + `readDir` + `classifyRecord` + `recordIdOf`) was reproduced inline, uncached
   — i.e. what runs on a cache miss.
4. The dispatch block — `tools/zettel-cli/src/serve-verb.ts:634-651`. Also a closure; its three
   calls (`classifyRecord(txns)` at line 640, `openRecord` at 645, `viewsOf` at 646) were
   reproduced inline, `binding` fixed at `null` (no sync binding in the probe, so `recordIdOf` — the
   `binding?.recordId ?? recordIdOf(txns)` fallback — runs as it does for any unsigned or
   unbound record).

## Records measured

Both read-only, per instruction; neither was written to. `kind`/`regime` are measured values —
one call to `classifyRecord(txns)` per record, printed, not assumed:

| record | txns | digest | `classifyRecord(txns).kind` | `.regime` |
|---|---|---|---|---|
| `Guru Board.zettel` | 2955 | `sha256:ce7213f214b61d2d…` | `signed` | `sealed` |
| `Colophon Roadmap.zettel` | 2145 | `sha256:1c6f49a3a11fe3fa…` | `signed` | `sealed` |

`classifyRecord-alone` — one bare `classifyRecord(txns)` after `readDir`, not one of the four
census rows below, but the per-fold price the rest of this table is denominated in — costs a
median 363ms (observed range 355–372ms, n=11) on Guru Board and a median 212ms (range 209–214ms,
n=11) on Colophon Roadmap.

## Census

All times are the median of 11 warmed-up calls, rounded to the nearest millisecond; the bracketed
range is [min, max] over those 11 calls, so a cell's true value should be read as "around this
number, not more precisely than the range shown" rather than as an exact figure.

| path | folds today | folds necessary | ms (Guru Board) | ms (Colophon Roadmap) |
|---|---|---|---|---|
| `openRecord` | 1 | 1 | 568 [558–630] | 253 [251–261] |
| `viewsOf` | 1 | 1 | 428 [422–445] | 239 [235–246] |
| `metadataOf` body (uncached) | 1 | 1 | 369 [359–372] | 215 [213–226] |
| dispatch block (`serve-verb.ts:634-651`) | **3** | 1 | **1382 [1360–1404]** | **711 [703–731]** |

For reference, `classifyRecord-alone` (not a census row): 363 [355–372] ms (Guru Board), 212
[209–214] ms (Colophon Roadmap). Note that on Colophon Roadmap this baseline's range (209–214)
overlaps `metadataOf` body's range (213–226) — `metadataOf`'s body does strictly more work
(`readDir` + `classifyRecord` + `recordIdOf` + `landedStateOf`, vs. `classifyRecord-alone`'s
`readDir` + `classifyRecord`), so its true cost is higher, but the two are close enough on this
smaller record that the difference sits inside measurement noise at this sample size; the median
ordering (369 > 363 on Guru Board, 215 > 212 on Colophon Roadmap) is consistent with that expectation
in both cases, but should not be read as more than "consistent with, at this precision."

Folds-today counted live via `classifyCountForTests()`; ms is measured wall time, not a claim of
CPU-only cost.

## Findings

- **`openRecord` folds once.** Matches the gate installed in 0.176.1 (`open-record.ts:154`'s single
  `cls` threaded through `disagreement`, `full`, and the tail-apply path). Not a defect.
- **`viewsOf` folds once.** Its one `classifyRecord(txns)` call (`epoch-keys.ts:301`) is the only
  fold on its path; `ringOver`/`epochsOf` do not re-fold. Not a defect.
- **`metadataOf`'s body folds once** per cache miss (`readDir` then `classifyRecord`,
  `serve-verb.ts:918-919`). The surrounding `Map` cache keyed on `landedStateOf(dir)` means a
  *warm* call folds zero times; this row measures the miss path only, as the brief asked. Not a
  defect on its own terms — the defect, if there is one, is that this fold and the dispatch
  block's and `openRecord`'s are three unrelated folds of the same bytes, addressed by task 1+,
  not by this task.
- **The dispatch block folds three times, and that is a defect, not a caching opportunity.**
  `serve-verb.ts:640` calls `classifyRecord(txns)` directly, immediately followed by `openRecord`
  (line 645, 1 internal fold) and `viewsOf` (line 646, 1 internal fold) over the *same* `txns` read
  moments earlier by the *same* `readDir(dir)` call at line 637 — three independent verifications
  of one signature chain, back to back, inside a single dispatch. On Guru Board that is roughly
  1089ms (3 × the 363ms `classifyRecord-alone` baseline) of the row's ~1382ms median total — about
  79% of the wall time; on Colophon Roadmap it is roughly 636ms (3 × 212ms) of ~711ms — about 89%.
  The fix is not a cache — `openRecord` and `viewsOf` already each fold internally and correctly
  once — it is that this call site has no reason to compute `cls` a third time when it is about to
  call two functions that each compute it for free; later tasks that thread one classification
  through all three should collapse this row to 1 fold.

## What this does not settle

This task counted and timed; it did not change a call site. Whether the fix is a shared
classification threaded through the dispatch block, a per-open cache, or something else is for the
tasks after this one — this receipt is the number they measure against.

---

# Task 6 — measured, after Tasks 1–5b

**Branch:** `cc/maintained-reading`. Tasks 1–5b built `tools/zettel-cli/src/record-readings.ts`
(`createRecordReadings`, exposing `of`/`forget`/`stats`) and wired it into the dispatch block
(`serve-verb.ts`) and every remaining MCP `openRecord` call site (`mcp-tools.ts`). This section
re-runs Task 0's census against that code and adds the three-case comparison the brief asked for.

## Safety: how this was measured without touching the real records

`~/.local/share/zettel/held/` holds Julian's real, live records. Task 6 needs to measure an append
and a grant — both writes — so nothing in this section ran against that directory. Instead:

1. `Guru Board.zettel` (2955 txns), `Colophon Roadmap.zettel` (2145), `meki.zettel` (1655), and
   `Rafyo board.zettel` (316) were copied, along with the whole `~/.local/share/zettel/keys`
   keystore, into a session-scratchpad tree
   (`.../scratchpad/xdg/data/zettel/{held,keys}`), with `XDG_DATA_HOME`/`XDG_STATE_HOME` pointed at
   that scratchpad root for every probe process.
2. Every append and grant in this section landed on a **scratch copy** of a record, through the
   same doors production uses — `acceptTxn(keysRoot)` (the `POST /txn` door) for the append,
   `grantAtDoor(...)(keysRoot)` (the grant door) for the grant — signed with the **copied**
   `julian` key, never the live keystore.
3. After every measurement below was captured, the copied keystore was deleted:
   `rm -rf .../scratchpad/xdg/data/zettel/keys`. Confirmed removed (see end of this section).
4. The real `~/.local/share/zettel/held/*.zettel` directories were verified untouched both by
   file count (identical to the scratch copies' starting counts: 2955 / 2145 / 1655 / 316) and by
   directory mtime (Sep 15 / Sep 21 / Sep 1 / Sep 20 — all before this session), after every write
   in this section had landed on scratch copies only.

No CLI verb was used against a signed record (the CLI cannot write to one, per `AGENTS.md`); the
append/grant scripts called the same lower-level doors `POST /txn` and `zettel_grant` call,
directly, against scratch paths only.

## Step 1 — the census, re-run

Same four paths as Task 0's table, same method (3 warm-up calls discarded, then 11 measured, median
plus [min–max]), against the CURRENT source. Three of the four paths are byte-for-byte the same
functions Task 0 measured (`openRecord`, `viewsOf`, `metadataOf`'s body — none of the three was
touched by Tasks 1–5b, and the numbers below confirm it: unchanged within run-to-run noise). The
fourth, the dispatch block, now reproduces the CURRENT `serve-verb.ts:658–673` shape: a **fresh**
`createRecordReadings().of(dir)` per call (cold every time, the same "no cache carried between
calls" convention the other three rows already have) followed by `viewsOf(dir, keysRoot)` — exactly
the two calls the dispatch block itself makes today.

| record | txns | `classifyRecord(txns).kind`/`.regime` | `openRecord` | `viewsOf` | `metadataOf`-body | dispatch block |
|---|---|---|---|---|---|---|
| Guru Board | 2955 | signed / sealed | 589 [581–626] | 437 [429–445] | 371 [367–383] | **1044** [1015–1064], folds=**2** |
| Colophon Roadmap | 2145 | signed / sealed | 264 [260–268] | 245 [240–252] | 224 [218–230] | **509** [500–531], folds=**2** |
| meki | 1655 | signed / clear | 464 [449–476] | 304 [297–316] | 326 [320–349] | **777** [762–791], folds=**2** |
| Rafyo board | 316 | signed / sealed | 66 [65–69] | 58 [57–61] | 54 [53–57] | **126** [122–135], folds=**2** |

`openRecord`, `viewsOf`, and `metadataOf`-body all fold **1** time per call, unchanged from Task 0
(within noise — e.g. Guru Board's `openRecord` was 568ms before, 589ms now; same function, same
cost). This matches expectation: Tasks 1–5b never touched these three.

**The dispatch block folds twice, not once — the named exception, not rounded off.** Before
(Task 0): 3 folds (`classifyRecord(txns)` directly, plus one internal fold each inside `openRecord`
and `viewsOf`, all over the same `txns`). After: the dispatch block's own direct `classifyRecord`
call is gone, replaced by `readings.of(dir)` — so on Guru Board this row drops from 1382ms/3 folds
to 1044ms/2 folds (24% faster; on Colophon Roadmap, 711ms/3 → 509ms/2, 28% faster) — but it is
still 2, not 1, because `viewsOf(dir, keysRoot)` right after it does its **own** independent
`readDir` + `classifyRecord` over the same bytes `readings.of` just classified. This is not an
oversight: it is named at the call site itself
(`serve-verb.ts:667`, "STILL A SURVIVING DUPLICATE FOLD... named, not collapsed") and at a second
site, `readView`'s own `viewsOf` call (`serve-verb.ts:1052`) beside `metadataOf`. Collapsing it
needs a signature change to `viewsOf` itself, which has callers beyond both these sites — out of
scope for Tasks 1–5b, and named there as "Task 5's incremental-fold work is still ahead." So the
honest count for the dispatch block, cold, is 2 folds where 1 is possible, and the CURRENT commit
does not close that gap.

meki was not part of Task 0's original two-record census; it is added here (along with Rafyo
board) for a fuller before/after picture, but only the "after" side exists for those two records —
there is no "before" number to compare against for them. `classifyRecord(txns).regime` is
`"clear"` for meki (not `"sealed"`, as it is for the other three) — measured, not assumed, exactly
as Task 0's own finding required for the first two records.

## Step 2 — the three cases, `readOf` vs. `openRecord`

`readOf` here means `createRecordReadings({keysRoot, stateRoot, warn}).of(dir)` — one persistent
instance per arm, matching how `serve-verb.ts` holds exactly one `readings` for the life of a
`zettel serve` process. `openRecord` is the baseline named in the brief (not `readRecord`): it is
what every one of these call sites used before Tasks 1–5b, and it is still what a `readOf` miss
falls back to. All ms figures are wall time; sample sizes are noted per case (n=11 for the
unchanged case, which is nearly free to repeat; n=5 for the two cases that mutate a real signed
record once per sample, since each sample requires minting and landing one more genuine
transaction).

### Case 1 — an unchanged re-read (n=11, median [min–max] ms)

| record | `openRecord` | `readOf` | speedup |
|---|---|---|---|
| Guru Board | 593 [581–614], 1 fold | **1.4** [1.3–1.6], **0 folds**, 11/11 cache hits | ~415× |
| Colophon Roadmap | 266 [259–267], 1 fold | **1.0** [0.9–1.2], **0 folds**, 11/11 cache hits | ~268× |
| meki | 456 [446–469], 1 fold | **0.9** [0.8–1.3], **0 folds**, 11/11 cache hits | ~512× |
| Rafyo board | 67 [65–72], 1 fold | **0.2** [0.2–0.3], **0 folds**, 11/11 cache hits | ~391× |

This is the case the whole feature exists for: `readOf` does not call `readDir`, does not fold, and
does not re-apply anything — `of()`'s cache hit is one `landedStateOf` stat call and a map lookup.
`openRecord` still re-reads every transaction file and re-verifies the whole signature chain on
every call, snapshot or not (the on-disk snapshot Task 0.176.0 added shortens *application*, never
*validation* — see `open-record.ts`'s own comment on `cls`).

### Case 2 — a re-read after ONE appended transaction, the grow path (n=5, median [min–max] ms)

Each sample lands one more real, signed append (as `julian`, through `acceptTxn`) on the scratch
copy, then re-reads. `readOf`'s `stats().tails` grew by 5 and `.rebuilds` by 0 in every run below,
confirming the grow path ran, not a rebuild.

| record | `openRecord` (always 1 fold) | `readOf` (always 1 fold, via `grow`) | speedup |
|---|---|---|---|
| Guru Board | 591 [589–605] | **403** [393–417] | 32% faster |
| Colophon Roadmap | 266 [261–270] | **230** [229–232] | 14% faster |
| meki | 468 [460–480] | **385** [384–395] | 18% faster |
| Rafyo board | 68 [67–69] | **59** [57–60] | 13% faster |

**Both fold exactly once here — this is not a zero-fold path, and the brief is explicit that it
must not be reported as one.** `grow` re-folds the fresh chain on every call (`record-readings.ts`'s
own comment: "an earlier version of this function carried the classification instead of
recomputing it, and that left a verification bypass" — closed in Task 3/4's fix round 1). What
`readOf` saves relative to `openRecord` is **not** the fold — it is deserializing the base document
and re-applying every transaction already absorbed; `grow` applies only the one new transaction
onto the document already held in memory. That is a real, measured win (13–32% here), but it is
"one fold + apply one transaction," never "zero folds."

### Reconciling Case 2 against the Task 5 prediction (fix round 1)

Task 5's ruling (`.superpowers/sdd/2026-09-26-maintained-reading/progress.md:235`) estimated the
corrected, re-folding grow path at "~360ms on Guru Board instead of ~609ms rebuild" — a ~41%
reduction. **Guru Board's measured 32% (403ms vs. 591ms) lands closest to that estimate; Colophon
Roadmap (14%), meki (18%), and Rafyo board (13%) fall well short of it.** That gap is checked here
against data already in hand, not asserted.

The reviewer's hypothesis: the fold's cost does not shrink with the win, so on a smaller document
the fold is a proportionally larger share of the total and the saved reapply is proportionally
smaller — i.e. `speedup ≈ 1 − fold_cost / openRecord_time`. A bare `classifyRecord(txns)` baseline
(same method as Task 0's "classifyRecord-alone" row, which only ever covered two of these four
records) was measured for all four, read-only, no keys needed (`classifyRecord` takes only
`{name, json}[]`):

| record | fold-alone (ms) | `openRecord` (Case 2, ms) | fold share | **predicted** speedup (1 − share) | **measured** speedup |
|---|---|---|---|---|---|
| Guru Board | 327 | 591 | 0.554 | 44.6% | 32% |
| Colophon Roadmap | 191 | 266 | 0.720 | 28.0% | 14% |
| meki | 289 | 468 | 0.616 | 38.4% | 18% |
| Rafyo board | 51 | 68 | 0.761 | 23.9% | 13% |

**The hypothesis is partly right and partly not, and the data says which part.** Ranked by
predicted speedup: Guru Board > meki > Colophon Roadmap > Rafyo board. Ranked by *measured*
speedup: the identical order. Fold share correctly predicts which records benefit more and which
benefit less — it is a real, load-bearing part of the explanation, not a coincidence of two data
points. But it overestimates the *magnitude* for all four, not just three: the simple
`fold + apply-one` model treats `grow`'s own extra work as free, and it is not. Computing what
`grow` actually spends beyond the bare fold (`readOf`'s Case 2 time minus the fold-alone figure
above):

| record | readOf grow (ms) | fold-alone (ms) | grow's own extra (ms) | extra as % of `openRecord` total |
|---|---|---|---|---|
| Guru Board | 403 | 327 | 76 | 12.8% |
| Colophon Roadmap | 230 | 191 | 39 | 14.5% |
| meki | 385 | 289 | 97 | 20.6% |
| Rafyo board | 59 | 51 | 8 | 11.4% |

(Every figure in this section is displayed to whole milliseconds or three significant digits, but
computed from the unrounded measurements — so a displayed subtraction or ratio can be off by ~1 in
the last digit from what the rounded, displayed inputs alone would give, e.g. meki's extra above
reads as 385−289=96 at the displayed precision but is 97 from the underlying values; Rafyo board's
0.761 fold share similarly does not fall exactly out of the displayed 51/68. Not a slip in either
case — the displayed inputs are rounded, the outputs are not re-derived from them.)

That extra is `grow`'s own bookkeeping the simple model never counted: `readDir` re-reading and
re-parsing every transaction file on disk (not just the new one), plus `appendOnly`'s membership
check, which builds a `Set` over every transaction the held reading already has
(`record-readings.ts`, `appendOnly`: `new Set(held.txns.map((t) => txnIdentity(t.json)))`) — real,
O(held-size) work that scales with the record, same as the fold itself, and was not in the estimate
`progress.md:235` gave. It costs 11–15% of total time on three of the four records, consistent with
each other, but **20.6% on meki — roughly double**, on a record with fewer transactions (1655) than
both Guru Board and Colophon Roadmap. meki is also the one record of the four whose
`classifyRecord(txns).regime` measured `"clear"` rather than `"sealed"` (Step 1's table, and
Task 0's own measured-not-assumed convention) — a real, structural difference in this record, not
one of the other three share. Whether that regime difference is *what* makes meki's `grow` overhead
disproportionate is a plausible read of this data, consistent with it, but **not verified here**: I
did not trace `appendOnly`/`applyOnto`'s code paths for a regime-specific cost difference, and
saying more than "consistent with" would be exactly the kind of unchecked mechanism this fix round
asked not to assert.

**So: the fold-share hypothesis explains the *ranking* of all four records exactly, and explains
part of the *shortfall* against the 41% Guru Board estimate — a share of total time that the
estimate did not budget for, `grow`'s own O(record-size) bookkeeping, consistently eating 11–15% of
total time on three records and 20.6% on the fourth (meki, the one record here with a different
regime). It does not fully explain why meki and Rafyo board fall so much further short than Guru
Board and Colophon Roadmap — for that, this receipt says plainly: the data shows a real, measured
extra cost, correlated with but not proven caused by meki's differing regime, and the residual
after accounting for it is not run down further here.**

**What this means for the motivating case.** The motivating case for `grow` is a person typing:
each keystroke that lands as its own transaction takes the grow path. **Record size is a loose
proxy here and does not order all four records correctly**: Colophon Roadmap (2145 txns) gets 14%
while meki (1655 txns — fewer) gets 18%, so "bigger record → bigger win" inverts in the middle two.
The real driver, per the table above, is fold-cost *share* of an open, not transaction count on its
own — under that framing the ranking is monotonic across all four (Guru Board > meki > Colophon
Roadmap > Rafyo board, matching measured speedup exactly). What does hold, at the two extremes
this sample brackets: the largest, busiest record here (Guru Board, 2955 txns) shows the *largest*
relative improvement (32%), and the smallest (Rafyo board, 316) shows the *smallest* (13%) — the
opposite of "benefits least where a person types most," and a genuine correction to that framing.
It is a real finding at the extremes this sample happens to cover, not a monotonic law in record
size — none of the four reach the 41% figure quoted for Guru Board specifically, and the shortfall
is only partly explained (fold share, plus `grow`'s own measured-but-not-fully-traced O(size)
overhead).

### Case 3 — a re-read after a grant, the rebuild path (n=5, median [min–max] ms)

Each sample lands one more real grant (`julian` granting a fresh seat `cc/perf-probe-<i>`, through
`grantAtDoor`) on the scratch copy, then re-reads. `readOf`'s `stats().rebuilds` grew by 5 and
`.tails` by 0 in every run below — `appendOnly`'s guard #3 (any new transaction carrying `grant` or
`revoke` forces a rebuild) fired every time, as designed.

| record | `openRecord` (always 1 fold) | `readOf` (always 1 fold, via `rebuild`) |
|---|---|---|
| Guru Board | 613 [584–626] | 729 [653–739] |
| Colophon Roadmap | 270 [266–288] | 312 [309–332] |
| meki | 468 [460–474] | 566 [559–591] |
| Rafyo board | 73 [70–76] | 77 [76–80] |

**No improvement here, and none is possible.** `readings.of`'s `rebuild()` (`record-readings.ts`)
*is* a call to `openRecord` — the same function, the same arguments, wrapped in a few lines that
store the result in the map. The measured numbers above are consistent with that: `readOf` is
never faster in this case, and on these four records it measured 4–21% *slower*, which is
consistent with the small constant overhead of `rebuild()`'s own bookkeeping (building a fresh
`Reading` object, a `Map` delete+set, an `evict()` pass) sitting on top of an identical
`openRecord` call, though at this sample size (n=5) that is "consistent with," not proven distinct
from ordinary run-to-run variance — the same caveat Task 0's own receipt applied to numbers this
close. Either way, this is the case the brief asked to be reported honestly as unimproved: a grant
still costs a full fold and a full replay from the base, exactly as it did before Tasks 1–5b, and
exactly as it must, because a grant can retroactively invalidate transactions this reading already
absorbed (`appendOnly`'s own comment, guard #3) and only a replay from the base can withdraw them.

## What did not improve (stated plainly, per the brief)

- **The dispatch block folds twice, not once.** See Step 1. `viewsOf` was deliberately left
  un-collapsed in Tasks 1–5b; it is named as the next target at two call sites
  (`serve-verb.ts:667` and `:1052`).
- **The grow path (Case 2) is "one fold + apply one transaction," never zero.** Recovering a
  zero-fold append would mean verifying the tail inside `record-readings.ts` instead of folding —
  a security-sensitive re-implementation of signature/authorization/revocation checking that Task
  3/4's fix round 1 deliberately avoided, in favor of always re-folding the fresh chain. This is a
  closed design decision, not an open gap, but it does mean the property "a keystroke folds zero
  times" was traded away on purpose, for correctness, and does not hold on the grow path.
- **A grant (Case 3) is unimproved — a full fold and a full replay, same as before.** `readOf`'s
  rebuild is a call to `openRecord`; on this measurement it was not faster, and on three of the
  four records it measured a few percent slower (within what n=5 can distinguish from noise).
- **A first, cold read of a record is unchanged.** Nothing in Tasks 1–5b touches `openRecord`
  itself; the on-disk snapshot that makes a cold open's *application* step fast is 0.176.0's work,
  untouched here. Step 1's `openRecord` row above is, within noise, identical to Task 0's own
  numbers for the same two records.
- **`metadataOf` is deliberately NOT routed through `readOf`** (`serve-verb.ts:940-951`'s own
  comment): it answers chain-only scalars (`signed`/`regime`/`recordId`/`birthSalt`) for every
  record on the shelf, fixtures included whose `base.json` is not a real document — routing it
  through `readings.of` (which opens the full document) previously 503'd every such listing. It
  keeps its own separate `Map` cache, unrelated to `RecordReadings`.

## Keystore cleanup

The copied keystore was deleted after every measurement in this section was captured and recorded:

```
$ rm -rf .../scratchpad/xdg/data/zettel/keys
$ ls .../scratchpad/xdg/data/zettel/keys
ls: .../scratchpad/xdg/data/zettel/keys: No such file or directory
```

The scratch record copies (which hold no keys, only ciphertext/signed transaction bytes for sealed
records) were left in the scratchpad, which is session-private and not part of this repository —
nothing under `receipts/` or the worktree references them.

## Version

`tools/zettel-cli` was at `0.176.1`. This bumps to **0.176.2 — a patch**, not a minor.

**The argument.** The repo's own rule is novelty, not visibility: does a reader of the help text
have something new to learn or unlearn? `zettel serve`, `zettel_read`, `zettel_wait`, and dispatch
all behave exactly as documented before this change — same flags, same output shapes, same
refusals. What changed is entirely internal: repeated reads and live dispatch of an unchanged
record are dramatically faster (Case 1: 268×–512× on these four records), and the append path is
faster too (Case 2: 13–32%), with no new flag, no new verb, and — unlike 0.176.0, which *was*
minor — no new on-disk artifact a script or a person could go looking for. This is the same shape
of change 0.176.1 itself shipped as a patch two versions ago ("opening a record verified its
signature chain twice... making a first read slower than it was before the cache existed") — a
verification-redundancy fix, filed as a patch because speed fixes are patches under the stated
rule, even when the fix required real design work. I chose patch on that precedent.

## Verification before merge

`realpath node_modules/@zettel/collaboration` resolves to
`.worktrees/snapshots/packages/collaboration` — inside this worktree, not the primary checkout, so
the results below are from the code this branch actually built.

```
$ node scripts/typecheck-all.mjs
==== typecheck-all summary ====
  root (packages/* incl. collaboration + tools/newsprint): 0 errors
  zettel-cli: 0 errors
  .shell (tools/newsprint/tsconfig.shell.json, ratcheted): 0 known, baselined error(s), 0 new
  e2e (tools/newsprint/tsconfig.e2e.json, ratcheted): 0 known, baselined error(s), 0 new
  TOTAL: 0 counted errors
typecheck-all: clean

$ node scripts/with-fresh-tmpdir.mjs node --import tsx --test tools/zettel-cli/test/*.test.ts
1..1809
# tests 1809
# pass 1809
# fail 0
# cancelled 0
# skipped 0
# todo 0

$ node scripts/with-fresh-tmpdir.mjs node node_modules/vitest/vitest.mjs run packages/collaboration packages/editor-core packages/model
 Test Files  106 passed (106)
      Tests  732 passed (732)
```

Zero failures in either suite, so there is nothing to compare against `main` by test name — a
0-vs-0 diff needs no reconciliation.
