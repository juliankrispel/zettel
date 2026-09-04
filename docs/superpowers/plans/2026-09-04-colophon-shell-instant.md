# Colophon shell-instant — evidence and plan

Status: measurement and plan only; awaiting `advisor/claude`. No production fix, changelog entry,
version bump, or merge is part of this commit.

## Evidence

Measured from current `main` at `ed847e37` (`zettel` 0.78.1, Node 22.22.2) in Chromium at
1440×1000, against the same live shelf family used by serve-snappy: 34 configured-root records plus
seven held records. “Cold” is a fresh server and browser; “warm” is one later full open in the same
server. These are single diagnostic traces, not CI thresholds. Temporary `performance.mark` probes
were removed after the run.

| One `/margin/.shell/?as=julian` open | Cold | Warm | Reading |
|---|---:|---:|---|
| Shell HTML response | 4.4 ms | 2.3 ms | not material |
| 651 KB bundle transfer | 24.4 ms | 5.3 ms | not material |
| Module evaluated | 40.8 ms | 20.3 ms | fonts needed by the first page also ended by 42.4 / 21.2 ms |
| Blocking `GET /` | **5,605.9 ms** | **574.5 ms** | shelf work controls the data barrier |
| Concurrent `/margin/doc` | 537.5 ms | 586.4 ms | delayed by the concurrent shelf read; serve-snappy measured it alone at 28.0 / 9.6 ms |
| Construct `Client` | 20.5 ms | 19.7 ms | required record work |
| First `client.doc` fold | 191.8 ms | 193.5 ms | required to obtain the prose; cannot be deferred |
| Editor mount, including first surface derivation/paint | 53.4 ms | 59.1 ms | the first surface paint itself was 0.2 / 0.3 ms |
| Margin then toolbar mount | 46.7 ms | 38.8 ms | they run after the editor has mounted |
| **Editor mounted / editable** | **5,923.4 ms** | **893.6 ms** | navigation start to core editor ready |
| Whole shell boot ready | 5,970.4 ms | 932.8 ms | minimap then mounted in 0.4 / 0.4 ms |

The later extended font faces ended at 5,972.3 / 935.2 ms and `document.fonts.ready` settled at
5,991.9 / 952.3 ms. They do not hold the prose or editor mount. Nor does minimap work: it already
starts only after shell boot. The only sizeable pre-editor derivation is `client.doc`, which is the
record itself and therefore critical. Item 4 should not invent a new deferred-derivation path.

| Interaction after open | Cold-server trace | Warm-server trace | Cause |
|---|---:|---:|---|
| First shelf rows after pressing ☰ | 5,828.6 ms | 1,817.3 ms | every open blanks the pane, discards any closed response, and awaits a fresh index + arrangement + state tuple |
| First `@` menu settled | 1,205.3 ms | 567.2 ms | the staff request starts only 3.8 / 3.6 ms after `@`; its round trip consumes 1,180.8 / 539.8 ms |
| Record-to-record from a shelf row | 2,107.7 ms | 2,171.5 ms | a real anchor performs a full document navigation and boots the shell again |

There were zero staff requests before `@`. The menu therefore spends its pause waiting for a fetch
that it deliberately postponed; menu rendering is not the offender. The process-warm staff time
matches serve-snappy's 0.522 s warm receipt closely.

## Verdict and order

1. Remove `GET /` from the editor's blocking path. The shell already had the record response while
   it withheld the editor for another 5.1 seconds cold.
2. Preserve the booted page across record changes. A later record choice still pays a 2.1-second
   reboot for a transport previously measured at 9.6 ms warm.
3. Make the shelf and mention menu remember their last honest readings. Their current first waits
   are 5.8 seconds and 1.2 seconds respectively; reopening should not repeat either blank state.
4. Leave the critical render path alone. The prose fold is necessary, the first surface derivation
   is sub-millisecond, and margin/minimap already follow the prose.

## Implementation plan

### 1. A page-lifetime shelf reading

- Stop `bootShell` awaiting `fetchDocuments`. It awaits `/doc`, constructs the client, and mounts
  the editor. Until the shelf has a reading, record-link decorations remain honestly unknown and
  the path disclosure says “Path unavailable.”; a later shelf reading supplies both, updates the
  path, and calls the editor's existing `refresh()` seam without delaying prose.
- Keep `shelf.ts`'s existing `last` tuple for the page lifetime, including index, arrangement, and
  reader state. A first-ever open paints “Reading the shelf…” and starts the existing three reads.
  A later open calls the existing `render()` synchronously from `last`, then revalidates in the
  background. A response that arrives while closed still updates `last`; it simply does not paint.
- Add an ETag to JSON `GET /` by applying the staff route's existing body-hash and
  `If-None-Match` pattern. The shelf retains that validator, sends one conditional index request,
  accepts `304` without reparsing, and repaints only when the complete next tuple differs. Keep one
  shared in-flight refresh; opening twice does not fork work.
- A record `txn` or `mention` SSE event, and a successful birth, mark the shelf reading stale and
  start/coalesce one refresh. Do not erase the last snapshot: invalidation means it may be painted
  as stale-while-revalidating, never treated as current. No storage API is involved.

No new cache module is justified: `last`, `readId`, and the fetch functions already have the right
owner in `shelf.ts`; expose only the small `refresh`/`invalidate` hooks that shell boot needs.

### 2. A page-lifetime staff reading for mentions

- Move the staff seats, ETag, and one in-flight promise from each textarea attachment to
  `margin.ts` module state. Prime it once when the first shell margin mounts and conditionally
  revalidate on the staff page's existing five-second cadence while visible, using its shipped
  ETag request and visibility-pause pattern. Record remounts neither reset the cache nor add a
  second timer.
- Opening or filtering an `@` menu reads the current seats synchronously and starts no request.
  If the first prime is still pending, the menu can truthfully show seats already present in the
  record; its promise rows make no liveness claim. A completed refresh repaints an open menu once.
- Keep all composer, reply, thread, and surface behavior unchanged. This edit is only the menu's
  data source.

### 3. One page, replaceable record sessions

- Split `.shell/boot.ts` at the lifetime already expressed by `EditorMount`: page furniture owns
  shelf/staff/history/theme and lives once; a record session owns `/doc`, `Client`, allocator,
  poster/scheduler, editor, margin/toolbar wrappers, SSE stream, and its record listeners.
- On a plain primary shelf-anchor click, close the shelf, preserve `?as=`, push one history entry,
  destroy the old editor through `EditorMount`'s composed `destroy`, close/flush the old record
  session, fetch only the new record, and mount it in the existing page. Modified/middle clicks
  remain native anchors.
- Reuse `createRecordNavigator` and `createPassageHashCoordinator`; do not fork their history state
  machine. A thin shell adapter supplies the `/.shell/` URL suffix while keeping the history
  state's `record` value as the actual record name. Its `go` callback swaps record sessions, and
  its live `mounted` callback prevents a late, overtaken read restoring a passage into the wrong
  record.
- Replace the sessionStorage hop receipt with the navigator's existing depth/floor-backed Back
  control. `popstate` owns record swaps; its paired `hashchange` is suppressed once, and passage
  restoration happens only after the target editor mounts, exactly as the navigating-by-record
  rulings require.

### 4. Do no speculative render work

Keep minimap after boot and keep the current editor-first wrapper order. Do not add another frame,
scheduler, cache, or derivation path: the measured optional work is already outside the editor's
critical mount, while the 191.8 ms record fold is required to render prose.

## Work-count and behavior gates

- A shell boot reaches an editable editor after one `/record/doc` read and zero JSON index reads;
  opening the shelf is the first operation allowed to request `/`.
- First shelf open with no snapshot immediately shows the honest loading sentence. Once a snapshot
  exists, a second open has record rows before its one shared conditional index request settles.
  An unchanged `304` has an empty body, performs zero title materializations/folds/sweeper trips,
  and causes zero shelf repaint.
- Two simultaneous shelf refresh requests share one promise. A `txn`/`mention` SSE arrival marks
  the snapshot stale; the next/coalesced refresh changes only after the server answers.
- Margin mount primes staff once. Typing `@` starts zero requests and paints from memory. A later
  staff revalidation carries `If-None-Match`; `304` preserves the same seats and repaints nothing.
  Hidden intervals issue zero requests and visibility restoration coalesces one refresh.
- A plain shelf-row selection calls `preventDefault`, closes the shelf, adds one history entry,
  preserves the seat, destroys one old editor/session, and reads/mounts one new record. The page's
  `PerformanceNavigationTiming` entry count remains one: no full document load occurred.
- Back pops to the prior record in-shell. Record identity is carried on every pushed entry;
  same-record fragment pops do not remount; cross-record fragment pops restore only after the new
  mount; the paired hash event acts zero additional times. A late superseded `/doc` response mounts
  nothing.
- Modified and middle clicks are not intercepted. A failed target read leaves page furniture and
  the shelf usable and states the refusal.
- CI asserts counts, ordering, state, and browser navigation behavior only. It contains no elapsed
  time assertion.

## Verification and receipt

Focused unit gates belong beside `.shell/boot.ts`, `shelf.ts`, and `margin.ts`; JSON-root ETag gates
belong in the butler route tests. Extend the shell navigation e2e to cover shelf selection, Back,
seat retention, and passage restoration without a second document navigation. Run the focused
Vitest/Node tests, TypeScript build, and shell e2e after verifying workspace packages resolve inside
this worktree.

At implementation completion, add the serve-snappy before table plus cold/warm shell editable,
shelf-open, first-`@`, and record-to-record before/after measurements to the changelog. The version
changes at merge; the likely ruling is minor because in-shell navigation is new shell behavior.
No dependency, worker pool, persistence, minimap change, or timing gate is proposed.

Implementation stops pending `advisor/claude`; merge remains Julian's word.
