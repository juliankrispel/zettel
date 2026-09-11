# Row 106 — fragmentation in Insulin and margin

Measured 2026-09-11 with Node v22.20.0 and the model at `44dcd761`, on
`cc/row106-measure`. No product or record changes.

**Insulin has 2.14× the live text runs per surviving character of the board's
margin baseline (0.071218 vs 0.033207), but these replicas do not establish a
heavily revised human-typing workload.** Insulin has only 249 surviving characters
whose birth seat is `julian`; 9,257 are `archivist/claude`. The requested worktree
margin's seven human-authored blocks contain 662 characters and no text tombstones.
At zstd level 3, whole-history storage is 2.405 B/surviving character for Insulin,
1.092 for worktree margin, and 1.096 for the exact board baseline.

## Baseline and replica identities

Rows 106–110 and their baseline paragraph exist in the primary checkout's
`docs/task-board.md:358–372`, but are absent from this worktree's board at
`44dcd761`. I read them there without changing either board. The baseline in
`docs/` is that paragraph: **457 transactions, 71,158 inserted characters,
867 KB JSON, 87 KB gzip, 60 KB zstd**, with about 69k inserted in runs of 20+.
A search of `docs/` found no separate measurement script/finding for those numbers.
The primary's margin matches the transaction and insertion counts, so I copied
and measured it as a third input rather than silently substituting the worktree's
450-transaction replica.

Every input was copied to a fresh temporary directory **before replay or
measurement**. Assets were copied but excluded from all byte counts. The original
Insulin path is `/Users/juliankrispel/.local/share/zettel/held/Insulin.zettel`;
the other sources are the worktree and primary `docs/margin.zettel` respectively.

| Replica | Transactions | Bytes digest (SHA-256) | Materialized-state digest (SHA-256) |
|---|---:|---|---|
| Insulin | 39 | `13277e71a0b76214a56ac930d885c619b0df4116411d3e9b2e6dc808d5d7a4a8` | `08e2d46d50c1a6e023347bad0d9c93dab0b1e108729298691525f0e0331cc3d4` |
| Margin, worktree | 450 | `133795e3f47db846a4d02ed10a900e0279670b49b922b0892798613ff0208ec0` | `0125c6aa1222f859957a4a0d9166c1c11c28d799a0fe98d3e303b6ff7d19341c` |
| Margin, board baseline / primary | 457 | `ef3f4a7a45d23eac2167fb239e82a75258359c0f64f545f788f0de6844214448` | `f5d5c783960d5196458b7618665999ef86db6683e0f7db6bc1f9c0df7dd3f4b9` |

Bytes identity follows `tools/zettel-cli/src/custody.ts`: hash base.json, then
each transaction in filename order as NUL + relative filename + NUL + exact JSON.
The CLI abbreviates this hash to 16 hexadecimal digits; this table retains all 64.
State identity is SHA-256 of the model's canonical `serialize(doc)`.

## Counts and storage

“Character” means a UTF-16 code unit, matching `runLength` and position allocation.
“Surviving” means a text run with `deleted !== true` in its own store. This is a
**retained-model measurement, not projected screen text**: pending suggestion text,
retired comment slots, and text inside deleted ancestor islands remain counted
unless their own text runs are tombstoned. All island slots, placed and unplaced,
are traversed recursively. Root-only counts below separate the document body from
the often much larger conversation. Text in props and mark values is not counted
as characters, though its serialized bytes contribute to whole-state storage.

Runs are the model's stored text runs, including store leaf splits; no artificial
coalescing. Live runs exclude tombstones; stored runs include them. Both ratios use
surviving characters as the denominator.

| Population | Surviving chars | Deleted chars | Live / stored text runs | Live runs/char | Stored runs/char |
|---|---:|---:|---:|---:|---:|
| Insulin, recursive | 9,506 | 9 | 677 / 686 | 0.071218 | 0.072165 |
| Insulin, root only | 3,087 | 9 | 535 / 544 | 0.173307 | 0.176223 |
| Margin worktree, recursive | 66,513 | 4,635 | 2,208 / 2,981 | 0.033197 | 0.044818 |
| Margin baseline, recursive | 66,523 | 4,635 | 2,209 / 2,982 | 0.033207 | 0.044827 |
| Margin, root only (both replicas) | 14,403 | 4,482 | 1,093 / 1,848 | 0.075887 | 0.128307 |

Compression uses Node's available `zlib.zstdCompressSync`, **level 3**, one stream,
no dictionary. Raw means UTF-8 byte length, not filesystem allocation. History is
base.json followed by exact transaction JSON in filename order, without filenames,
separators, archive headers, or assets. This approximates a single segment's payload,
not today's sum of separately compressed files. State is complete canonical model
serialization, including marks, props, and tombstones. It is a measurement of the
potential snapshot payload, not an implementation of row 108's cache.

| Replica / payload | Raw bytes | Zstd bytes | Raw B/surviving char | Zstd B/surviving char |
|---|---:|---:|---:|---:|
| Insulin history | 266,400 | 22,865 | 28.024 | 2.405 |
| Insulin state | 245,557 | 20,073 | 25.832 | 2.112 |
| Margin worktree history | 863,918 | 72,620 | 12.989 | 1.092 |
| Margin worktree state | 520,291 | 59,847 | 7.822 | 0.900 |
| Margin baseline history | 867,186 | 72,912 | 13.036 | 1.096 |
| Margin baseline state | 522,067 | 60,010 | 7.848 | 0.902 |

Historical text payload counts are 9,515 for Insulin, 71,148 for worktree margin,
and **71,158 for baseline margin**, of which **69,289** occur in payload runs of
20+ characters. The baseline's raw history is **12.187 B/inserted char**, reproducing
the board's rounded 12.2. Changing to surviving characters raises it to 13.036.
Baseline live runs of 20+ contain 63,374 surviving characters (95.27%). Insulin's
contain 7,114 (74.84%). Historical payload sizes and final run fragmentation are
different measurements. The board does not specify compression level, ordering,
or whether its 60 KB is history or state; this run's level-3 history is 72,912 bytes,
while its state is 60,010. I do not claim to reproduce the quoted compressed result.

## Human-authored blocks

A block here is a store interval beginning at a marker and ending before the next
marker, including deleted markers as boundaries; any text before the first marker
forms a preamble. Each island slot is a separate store. A human-authored block has
a live marker (or implicit preamble), at least one surviving character, and
**strictly more than 50% of those characters born under the exact seat `julian`**.
Marker authorship alone does not qualify it. The `julian-krispel` seat is deliberately
not treated as an alias: the brief specifies `julian`. Seat attribution cannot
distinguish physical typing, paste, or a tool acting under that seat.

For a subset, assigning whole transaction bytes would charge unrelated blocks and
signatures arbitrarily. The comparable subset payload is therefore one canonical
JSON array of its **text runs, including tombstones**, compressed together. It
includes run IDs, attrs and liveness stamps, but excludes block markers, external
marks, island props and envelope overhead. These are text-run B/char, not whole
record B/char. The same payload measure is supplied for both complete records.

| Population | Blocks | Chars | Live / stored runs | Live / stored runs per char | Raw / zstd text-run bytes | Raw / zstd B/char |
|---|---:|---:|---:|---:|---:|---:|
| Insulin human | 8 | 248 | 18 / 18 | 0.072581 / 0.072581 | 1,676 / 340 | 6.758 / 1.371 |
| Margin worktree human | 7 | 662 | 20 / 20 | 0.030211 / 0.030211 | 2,258 / 586 | 3.411 / 0.885 |
| Margin baseline human | 8 | 672 | 21 / 21 | 0.031250 / 0.031250 | 2,348 / 596 | 3.494 / 0.887 |
| Insulin, all text runs | — | 9,506 | 677 / 686 | 0.071218 / 0.072165 | 72,098 / 8,655 | 7.584 / 0.910 |
| Margin worktree, all text runs | — | 66,513 | 2,208 / 2,981 | 0.033197 / 0.044818 | 404,743 / 50,896 | 6.085 / 0.765 |
| Margin baseline, all text runs | — | 66,523 | 2,209 / 2,982 | 0.033207 / 0.044827 | 404,833 / 50,911 | 6.086 / 0.765 |

Every selected human block is 100% `julian`. Insulin's remaining one `julian`
character is outside the selected blocks. Its only human root block has 7 characters
in 7 runs; the other human blocks are in comment bodies. Neither margin replica
has a human-authored root block under this definition. All selected human blocks
have **zero deleted characters**. This is too little evidence to call Insulin a
representative record of sustained human typing or either cohort heavily revised.

## IDs after revision

“Heavy” is operationally the five surviving blocks with the most retained deleted
text characters, requiring at least one surviving and one deleted character.
This measures accumulated deletion size, not revision events: it misses revisions
expressed only as marks/pending suggestions, revived deletions, and whole removed
blocks. A single large replacement may outrank many keystrokes. The method is a
storage-focused proxy, not a reconstruction of editing sessions. Insulin has only
one qualifying block; neither human cohort has any.

“IDs” below counts retained **position identities**: one per UTF-16 text unit,
including deleted units, plus markers/placed islands/inline objects in the block.
It is not the number of explicit ID objects in JSON, and does not count mark-op,
liveness-register or unplaced-island identities. Child slots belong to their own
blocks. These are the largest surviving revision residues, not discarded blocks.

| Record / block handle (all at root) | Surviving chars | Deleted chars | Position IDs | Live / stored text runs |
|---|---:|---:|---:|---:|
| Insulin `1469.YXJjaGl2aXN0L2NsYXVkZQ` | 292 | 3 | 296 | 7 / 10 |
| Margin `27224.YWdlbnQvc2Vzc2lvbi1hOGM0` | 402 | 275 | 678 | 126 / 273 |
| Margin `21534.YWdlbnQvc2Vzc2lvbi1hOGM0` | 300 | 129 | 430 | 6 / 135 |
| Margin `22416.YWdlbnQvc2Vzc2lvbi1hOGM0` | 160 | 88 | 249 | 47 / 73 |
| Margin `22186.YWdlbnQvc2Vzc2lvbi1hOGM0` | 163 | 43 | 207 | 55 / 78 |
| Margin `3569.YWdlbnQvbWFyZ2luLWJyYWluc3Rvcm0` | 382 | 40 | 423 | 83 / 107 |

Both margin replicas give identical heavy-block results. The largest residue has
1.687 position IDs per surviving character and 0.679 stored text runs/character;
its isolated text-run payload is 37,098 bytes raw / 2,445 zstd (92.284 / 6.082 B/char).
For completeness, the seven worktree human blocks retain respectively
126, 31, 130, 44, 142, 66 and 133 position IDs (672 total; full handles and slot paths
are emitted by the script). Insulin's eight retain 8, 57, 29, 25, 23, 10, 10 and 98
(260 total). Those counts do **not** represent heavy revision.

## What this says about row 109

The evidence supports measuring compression/segmentation and snapshot delivery
(107/108) before making compaction epochs urgent: margin's entire history payload
already compresses below 100,000 bytes, Insulin's to 22,865, and Insulin's
root fragmentation in the stored model is mostly live text, which dropping
tombstones cannot by itself repair. Local revision residues are real—one margin
block has 275 deleted characters and 273 stored runs for 402 surviving characters—
but the specified human cohorts contain no such residue, and the Insulin snapshot
is overwhelmingly agent-attributed. This does not establish that 109 is academic
for a long-lived human-typed record; it establishes that these inputs
cannot demonstrate urgency from that workload. A repeatedly revised human sample
and row 108's phone/join measurements are still needed. The owner decides priority;
these measurements neither implement epochs nor settle marks, offline edits,
signed-record handling, or the LWW revisit.

## Reproduction and verification

From this worktree, with dependencies already installed:

```sh
node --import tsx docs/row106-fragmentation.ts \
  /Users/juliankrispel/.local/share/zettel/held/Insulin.zettel \
  docs/margin.zettel \
  /Users/juliankrispel/projects/zettel/docs/margin.zettel > /private/tmp/row106-results.json
```

The third input is optional. With no arguments the script measures Insulin and
worktree margin. It prints snapshot paths, identities, author counts, cohort
statistics, heavy-block handles, and individual human-block counts as JSON, without
record text. Temporary copies are retained for repeat runs; pass those paths back
as inputs to repeat an exact replica after a live source changes. The original
Insulin/worktree snapshots were under `$TMPDIR/zettel-row106-8WrCaM/{0,1}.zettel`;
the baseline snapshot under `$TMPDIR/zettel-row106-4PXPOl/2.zettel`.

The script imports the CLI's `readRecord`, hence `readDir` plus the collaboration
package's canonical `loadDoc` replay, with the CLI's comment/figure registrations.
Quarantined transactions, skipped operations and sealed absences fail the run.
No filesystem or record writes occur except copying into the fresh temporary
directory. No CLI watcher or seat was needed for this read-only measurement.

Verification: the executable self-check covers split runs, tombstones, UTF-16,
strict-majority attribution including a tie, and recursive island-slot counts.
All measured compressed payloads decompress byte-for-byte; every state survives
serialize/deserialize/serialize unchanged; copied input identities remain unchanged
through measurement. Repeated measurements of all three frozen copies agree on
every metric. The three original sources' transaction counts and byte digests were
also checked after measurement and still match their captured identities. Package
resolution for the CLI reader, collaboration and island model was checked with
`realpath`: all resolve to this worktree, not the primary. `git diff --check`
passes. No product tests, version bump, or changelog entry are needed for this
standalone measurement and finding.
