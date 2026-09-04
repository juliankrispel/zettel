# Colophon serve-snappy — Stage 1 evidence

Status: evidence only; awaiting `advisor/claude`. No production fix, version bump, or merge is part of this commit.

## Verdict

The record page is not slow to open its record. The warm `/margin/` plus `/margin/doc` transport takes 9.6 ms. It becomes a roughly 5.1 s browser open because `openRecord` also waits for the JSON shelf index, and every unchanged index request materializes all 41 records from 5,909 files.

The same shelf is then replayed three more times in background work. One browser open therefore causes 165 record materializations, 165 identity folds, 24,132 record-file reads, and four sweeper round-trips after all boot fan-out settles.

The staff poll independently rereads the same 5,909 files and verifies 41 identities in about 1.0 s every five seconds, including while the tab is hidden. On the client there is one mount, not two, but a keystroke does paint the pane buttons twice through the known doubled-chrome call path. The minimap/layout path is not implicated.

## Fixture and method

- Source commit: `23a013a1`; CLI `0.77.1`; Node `22.22.2`.
- Source server on loopback, using the real configured shelf and an isolated temporary runtime-state directory.
- The shelf exposed 41 entries: 34 from configured roots plus seven held records. It contained 5,909 record files: 41 `base.json` files and 5,868 transaction JSON files.
- Browser record: `/Users/juliankrispel/projects/zettel/docs/margin.zettel`, 455 record files at measurement time and an 889,184-byte `/margin/doc` response.
- “Process-cold” means a fresh server and sweeper child. The operating-system page cache was not purged. “Warm” is the median of three consecutive reads unless stated otherwise.
- Wall clocks were rerun with work logging disabled. Exact work counts came from a separate instrumented run so synchronous probe writes could not inflate the reported timings.
- A record materialization is one `loadDoc` call. An identity fold is one `classifyRecord` call. A file read is a successful read of `base.json` or one transaction JSON file. A sweeper round-trip is one parent-to-state/link-child IPC request.
- Browser measurements used Chromium at 1440×1000 with `document.visibilityState === "visible"`. The keystroke POST was intercepted and answered `201`; it did not land a transaction in the real record.
- Measurements ran across 2026-09-03/04 Europe/London. The shelf is live, so these counts describe its measured landed state rather than a permanent fixture.

## Server evidence

Work counts were identical on cold and warm requests.

| Operation | Process-cold wall | Process-warm wall | Records materialized | Identity folds | Record files read | Sweeper round-trips |
|---|---:|---:|---:|---:|---:|---:|
| `GET /` with JSON accept | 5.947 s | 4.919 s | 41 | 41 | 5,909 | 1 |
| `GET /.well-known/zettel/staff` | 1.098 s | 1.023 s | 0 | 41 | 5,909 | 0 |
| `GET /margin/` + `GET /margin/doc`, isolated | 28.0 ms | 9.6 ms | 0 | 0 | 455 | 0 |
| Browser `/margin/` open until editable, blocking requests only | 5.161 s | 5.089 s | 41 | 41 | 6,364 | 1 |

The first three warm samples were:

| Operation | Warm 1 | Warm 2 | Warm 3 |
|---|---:|---:|---:|
| JSON `GET /` | 4.783 s | 4.919 s | 5.040 s |
| Staff | 1.013 s | 1.031 s | 1.023 s |
| Isolated record transport | 9.4 ms | 9.6 ms | 9.7 ms |

The settled browser-warm figure is one run after 30 seconds of quiet. An immediate second open, while the first open's background sweeps were still running, took 6.130 s. That is evidence of user-visible contention, not a warm-cache improvement.

### What one browser open actually asks for

`openRecord` blocks on `Promise.all(fetchShelfEntries(), fetch("doc"))`; the shelf index, not the 455-file document read, determines when the editor appears. Boot then starts another shelf read plus state, arrangement, and backlinks work.

| Browser-open work after all fan-out settles | Records materialized | Identity folds | Record files read | Sweeper round-trips |
|---|---:|---:|---:|---:|
| First JSON shelf index | 41 | 41 | 5,909 | 1 |
| Boot's second JSON shelf index | 41 | 41 | 5,909 | 1 |
| Shelf conversation state | 41 | 41 | 5,909 | 1 |
| Backlinks | 41 | 41 | 5,909 | 1 |
| Shelf arrangement record | 1 | 1 | 41 | 0 |
| `/margin/doc` | 0 | 0 | 455 | 0 |
| **Total** | **165** | **165** | **24,132** | **4** |

The state sweeper already caches conversation results by transaction count, but its title path deliberately derives afresh. The current test suite codifies that behavior. Staff bypasses the sweeper cache and calls `readDir` plus `classifyRecord` for every record on every poll.

## Client evidence

The counters below cover margin/thread/chrome derivations and observable layout reads implicated by the reported defect. Keystroke counters were reset after selection settled, then sampled after two animation frames.

| Client work | Document open | One keystroke |
|---|---:|---:|
| Editor mounts | 1 | 0 |
| Full thread derivations | 1 | 0 |
| Thread-decoration derivations | 1 | 1 |
| Thread-summary derivations | 3 | 5 |
| Thread classification calls | 6 | 10 |
| Conversation paints | 1 | 1 |
| Outline derivations | 1 | 1 |
| Pane-chrome paints | 4 | 1 |
| Pane-button paints | 7 | 2 |
| `offsetHeight` reads | 2 | 0 |
| Other geometry reads | 0 | 0 |

There is no doubled mount: open performs one editor mount and one full thread derivation. There is doubled thread chrome on a keystroke: `paintSurface` calls `paintPaneButtons()` directly and then calls `paintPaneChrome()`, whose tail calls `paintPaneButtons()` again. The lineage cache prevents a second full thread replay, but the duplicate path still produces two button paints, five summary derivations, and ten classification calls.

The only open-time measurement reads were two masthead `offsetHeight` reads; a keystroke caused none. No rectangle/client-rectangle/scroll geometry reads occurred in either sample. Stage 1 therefore does not convict the minimap or layout machinery.

## Offenders ranked by user-felt cost

1. **Blocking index title replay:** about 4.9 s warm and 5,909 file reads stand between navigation and an otherwise 9.6 ms warm record transport. Every unchanged read repeats all 41 materializations and folds.
2. **Unconditional staff polling:** about 1.0 s of synchronous main-process work every five seconds, rereading all 5,909 files and folding all 41 identities even when nothing landed or the tab is hidden.
3. **Duplicate shelf-wide browser fan-out:** one open eventually replays the shelf four times. The background copies contend with later interaction; an immediate second open rose from the settled 5.089 s to 6.130 s.
4. **Doubled pane-button paint:** confirmed on every measured keystroke. Current lineage memoization contains its cost, so it ranks below the server work, but it is a direct and needless duplicate.

The raw document transport is not an offender at 9.6 ms warm despite its 455 reads. The minimap/layout path is also exonerated by this sample. Stage 2 should not add caching or machinery there without new evidence.

## Evidence-confirmed Stage 2 shape

This is the smallest shape supported by the measurements, subject to advisor review:

1. Add process-local, non-persistent memoization for derived titles and identity folds, keyed by each record's landed state. A landing invalidates that record only; unchanged records are not materialized or folded again. The key must notice landings written outside this server too, including transaction files in nested seat directories, so the result is never observably stale.
2. Reuse those same memos for staff snapshot pieces. Give the staff response an ETag and answer an unchanged conditional request with `304` without walking the shelf. Pause the browser poll while `document.hidden`, and refresh once when visibility returns.
3. Reuse the first browser-open shelf result instead of issuing the identical second JSON index read during boot, if the advisor agrees that this is the right ownership boundary.
4. Remove one side of the duplicate `paintPaneButtons` call path. Do not change margin/minimap measurement code.

No dependency, worker pool, persistence, or timing assertion is justified.

## Proposed work-count gates

- Two consecutive index reads with no landing: the second materializes zero records, folds zero identities, and reads zero record files for title derivation.
- A landing in record X: the next index read invalidates and replays X only; every other record remains at zero materializations and folds. A landing performed outside the serving process must satisfy the same gate.
- Two consecutive staff snapshots with no landing or runner-state change: the second performs zero identity folds and zero record-file reads.
- An unchanged conditional staff request returns `304` with an empty body and performs zero shelf walk.
- While the staff page is hidden, multiple timer intervals issue zero HTTP requests; becoming visible issues one refresh.
- One document boot issues one JSON shelf-index request, or—if the duplicate request remains for ownership reasons—its second read replays zero records.
- One margin-record keystroke performs one pane-button paint, zero editor mounts, zero full thread derivations, and zero geometry measurements.
- CI asserts work counts and invalidation scope only, never elapsed time.

## Advisor review

- Confirm the landed-state key and invalidation route cover server landings, direct CLI/filesystem landings, and nested transaction directories without a shelf-wide replay.
  - **Recommendation:** extend the existing transaction-count key used by the state sweeper rather than introduce a new cache protocol.
- Confirm which non-record inputs belong in the staff ETag, particularly runner configuration, supervisor/ledger state, and held-record membership.
  - **Recommendation:** derive the ETag from the already-required snapshot inputs; do not give it an independent invalidation system.
- Confirm ownership of the duplicate browser shelf read.
  - **Recommendation:** pass the result already awaited by `openRecord` into boot's shelf initialization.

Stage 1 stops here. Implementation waits for `advisor/claude`; merge remains Julian's word and the version changes at merge.
