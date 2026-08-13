# One window, many documents — the test translation

Companion to [`docs/newsprint-lifetime.zettel`](../../newsprint-lifetime.zettel), which holds the
decided design and the acceptance criteria. That record says the tests are where the work is. This
plan says how much, in what order, and what must not be lost on the way.

Item one (document names, `tools/zettel-cli/src/shelf.ts`) is already on `main` — `dc4f723`.

## The record's three numbers are all low

Measured 2026-08-13 against `main` at `fd3eff9`, by four independent readings of the suites and the
production tree.

| the record says | actually | how the estimate went wrong |
| --- | --- | --- |
| "about fifteen hundred lines" of tests | **7,009** in the three affected families | counted one family, not three |
| "roughly two hundred and twenty lines go outright" | **~700** (band 680–820) | `idle.ts` 93 + `newsprint-server.ts` 24 + `serve.mjs` 24 + butler's lifetime flags 63 + `clients.ts` idle wiring 16 = **220 exactly**. A real count of the wrong set: it omits `edit.ts` (deletes ~216 on its own) and `butler-hold.ts` (~197), which are where the lifetime actually lives. |
| "a further two hundred are a candidate" | **~390 rewrite** | roughly `lock.ts` + odds and ends; does not cover the two files above either |

> **The lesson is in the 220, not in the 700.** `93 + 24 + 24 + 63 + 16 = 220` is arithmetically
> perfect and counts the wrong subject. **An exact count is not evidence of the right subject — its
> exactness is what makes the wrong subject look verified.** A round "~200" would have invited a
> recount; the precision is what closed the question. Whenever a figure is suspiciously well-fitted,
> the thing to re-derive is its *scope*, not its arithmetic.

Test families, and how much of each actually moves:

| family | lines | survives | translate | dies |
| --- | ---: | ---: | ---: | ---: |
| `tools/butler/test/*` (8 files) | 2,361 | 1,426 (60%) | 603 (26%) | 316 (13%) |
| `edit` · `butler-hold` · `help-examples` · `pack-install` · `newsprint-server` | 2,190 | — | most of it | G-1, two `decideAfterFailedHold` arms, `--butler-port` plumbing |
| `watch-*` · `roster-absence` · `reply-mentions` | 2,573 | the large majority | ~15 named tests | none outright |

`tools/newsprint/web/` (12,133 lines of page tests) is **untouched**. The surface *program* dies;
the surface does not. `tools/newsprint/package.json` already describes the bundle as *"doc-agnostic.
Loads any record dir via the butler"* — doc-agnosticism is exactly what lets one bundle serve every
path. The split is 24 lines of server (`web/serve.mjs`, deleted) plus 45 absorbed
(`web/static-server.ts`) against ~2,000 lines of page that move unchanged.

**And the record's route table is short by seven.** `tools/butler/src/server.ts:743-812` serves 13
routes, not 6: the record omits `/roster`, `/asset`, `/working`, `/working/clear`, `/selection`,
`/selection/clear`, `/seat/release`. Each needs a `/<name>` decision.

## Three decisions, ruled

Ruled 2026-08-13. Each changes the *shape* of the tests, so porting before they were answered would
have meant porting twice.

### 1 & 2 collapse — tests bind port 0, always; `freePort` is deleted, not fixed

A fixed port is a shared global resource, and the only reason `freePort()` exists — `lsof
-tiTCP:<port>` piped to `SIGKILL` — is to reclaim one. In the new world the person's real,
long-lived server sits on the default port, which makes that helper **the most dangerous line in the
harness**: a fixture that sweeps it kills the user's live editing session.

So the seam is a rule, not a fix: **a test owns only the servers it spawned, and the harness never
signals a pid it did not spawn.** Fixtures bind `127.0.0.1:0`. `freePort` is deleted from
`edit.test.ts` and `help-examples.test.ts`, and the fixed test ports (`14321`–`14326`) go with it.

Gate this as an **absence**: the helper is gone, and nothing reintroduces a kill-by-port path.
Absence refuses; it never substitutes.

**Production half — ephemeral plus a discovery file.** The server binds `127.0.0.1:0` and writes its
whereabouts to the user's state directory.

- **Never in the record**, and never anywhere a watched root could see it — a discovery file inside a
  root would be scanned by the shelf that the server exists to serve.
- Contents: port, pid, epoch, protocol version, **and the watched roots this server owns**. The roots
  are what let a server for a different root set coexist rather than be mistaken for yours.
- **Created atomically (`O_EXCL`).** Losing the race means re-read and connect, never spawn — that is
  the single-server-reuse property the whole design depends on, and probing cannot provide it (two
  invocations both scan, both find nothing, both spawn).
- **The file is a hint, never a truth.** Read it, connect, handshake; treat absence, connection
  failure and version mismatch **identically** as "no server". This is what makes staleness a branch
  you already have to write rather than a class of bug. Never read the present through a reference
  captured in the past: the file is the captured reference, the handshake re-derives the present.
- **A failed handshake rewrites the file. It never kills the pid** — the same rule the harness obeys.
- Mode 0600, loopback only. Load-bearing rather than decorative: `?as=<seat>` and `POST
  /<name>/seat/release` are unauthenticated self-claims, so **the loopback bind is the entire access
  control.** Do not widen it, and do not publish the port anywhere broader than that file.

A fixed port stays available as an explicit `--port`, and is then the caller's collision to own.

*Rejected: probing a port range.* It is a well-known port in costume — the range must be known, so it
inherits every collision property while giving up determinism, spreading the problem over N ports
instead of escaping it. It also handshakes whatever is listening in that band on every CLI
invocation, including other people's dev servers, and agents invoke this CLI constantly. A discovery
mechanism that pokes unrelated local services is worse to own than a file that can go stale.

### 3. Epoch is per-process; seq is per-document

Epoch means *this process's memory* — which is exactly what it is for, since parks and the event log
die with the process, and the seat-grace spec's cold-start ruling depends on that meaning.

Seq must mean *position in this record's stream*, because one server will own many records. Under a
global seq a quiet document's watcher shares its retention window with the busiest record in the
workspace, and its tail is evicted by traffic it has no relationship to. **Retention becomes
per-document with it.** `<epoch>.<seq>` still composes, because a connection watches one document.

That every affected test passes under either answer is the finding, not a footnote — **no test
currently tests this.** Do not take the ruling without its gate:

> **The distinguishing gate.** Two documents, one busy and one quiet. The quiet watcher parks; the
> busy document generates more than the retention window; the quiet watcher resumes and drains its
> own tail intact. Red under a global seq, green under per-document.

### 4. The version handshake is specified before the gates that depend on it

Otherwise those gates are decorative by construction. Minimum shape:

- `hello` carries a protocol version.
- On mismatch the client **refuses and names both versions**. It never negotiates down and never
  proceeds. A server speaking an older protocol to a newer client is precisely how you get a park
  that never resumes — silent degradation in the one mechanism whose entire purpose is not losing a
  wake.
- **The refusal names the remedy in the same breath.** A refusal with no door is a wall.

This is the mechanism behind `"an occupied surface port refuses and opens nothing — never a
stranger's server"`, the reuse decision in `"zettel edit reuses a running butler already serving the
same record"`, and `butler-hold.test.ts`'s `"…something other than an event stream is unusable"` and
`"a lock whose pid is alive means something is there and mute: refuse, and start nothing"`.

Second-order, decidable during the work: does `--butler` become `--server` or keep an alias; does the
local `txns/` directory feed survive for "before the server is up"; does `roster-absence`'s
`vanished` classification still earn its place once nothing exits on a deadline.

## Cite gates by name, never by line

The plan's first draft addressed its own load-bearing gates by position in a file, **in a project
whose thesis is that positions are not names.** Line numbers here are already provisional against a
merge that has not resolved. Names survive merges; positions are a convenience for whoever is reading
today. Every gate below is named by its `test("…")` string.

Every citation in this plan was then **checked against `main` at `1225546`** — after the
seat-grace-period merge landed, which is precisely when line numbers would have gone stale. Nine of
ten matched a real `test("…")`. The tenth did not exist: it had been written down from a
*description* of a test rather than from the file, and the correct name is `"a spawned butler with
--idle-exit exits 0 when nobody ever connects"`. **A wrong name is detectable; a wrong line number is
not.** That is the whole argument for the citation style, and it paid on its first use.

## Phase 0 — make the suite able to see the change

**This comes before any production change, and nothing else starts until it is red-then-green.**

Almost every SSE and roster stub routes on `href.includes("/roster")` / `href.includes("/events")` —
`watch-verb.test.ts:75,106,111,113`, `watch-resume.test.ts:258,259`, `watch-butler-restart.test.ts:63`.
**A prefix change to `/<name>/events` keeps every one of them green.** So would the query-before-path
bug — `http://host?x` + `/roster` parsing to path `/` with search `?x/roster` — which is documented
at `reply-mentions.test.ts:155-163` as a defect that already shipped once, and which this change makes
*more* likely: today there is one string join, tomorrow there are two.

Only `watch-verb.test.ts:142` and the SIGINT stub at `:1132` route on a real pathname. Two canaries
in nine files.

Task 0: every stub does `new URL(href)` and routes on exact `pathname`, 404-ing anything else.

Acceptance is not "the suite passes" — it is **the suite goes red on a deliberate defect, and names
the URL**. Run the canary in **both** directions, because they are different failures:

1. **a wrong prefix** — `/events` where `/margin/events` is meant;
2. **query-before-path** — `` `${server}?x` `` + `/margin/roster`, which parses to pathname `/` with
   search `?x/margin/roster`.

The second is the one with a shipped incident behind it, and the new code has two string joins where
the old had one. A canary that only tests direction 1 declares the harness sound against the failure
that has never happened here while staying blind to the one that has.

**Nine files, two existing canaries — so seven files' tightening is asserted, not demonstrated.**
Every file gets its own red-then-green, individually. "I tightened them all and the suite still
passes" is the claim being made, and it is not evidence.

Same class as the pane tests that could not observe node count: a gate that cannot see the failure it
guards is decoration.

## Phases

Each leaves a green suite. The irreversible deletions are last, when the gates that replace them are
already translated and passing.

| # | phase | test work |
| --- | --- | --- |
| 0 | stubs route on exact pathname; `freePort` deleted; fixtures bind port 0 | test-only; prove red **per file**, in both directions |
| 1 | routes gain the `/<name>` prefix; one document per process still | the bulk of the URL translation, independently verifiable |
| 2 | one process serves many documents: doc registry, `SeatBook` keyed by name, assets per name | **new** cross-document gates (below) |
| 3 | the page is served in-process; `newsprint-server.ts` + `serve.mjs` die | re-point `pack-install.test.ts:133-151`; `newsprint-server.test.ts` re-homes onto butler's routes |
| 4 | `edit` becomes ensure-server + open URL; `butler-hold` thins to the salvaged core | G-1 dies, G-2 inverts, G-6 needs a new seam, G-7 translates |
| 5 | idle-exit and the per-record lock die; the single-instance claim becomes the atomic discovery file; the handshake lands | `idle-exit.test.ts` mostly deleted — **except `:367`**; `single-instance.test.ts` retargeted |
| 6 | tarball, help examples, docs, the record's own numbers corrected | `pack-install`, `help-examples` |

## Gates that must not be lost

Both incidents' gates currently live inside files that are otherwise mostly dead — which is exactly
how a gate gets deleted as collateral in an unrelated cleanup.

**Incident 1 — a server survives a client disconnecting and coming back.**

`butler/test/idle-exit.test.ts` :: **`"a client that disconnects and returns inside the window finds
the butler serving"`** is the primary gate, and the only live thing in a file that is otherwise 60%
idle machinery.

> **Relocate it before deleting anything around it** — into a file named for the *claim*, not the
> mechanism (`reconnect.test.ts`, not `idle-exit.test.ts`) — and **prove it still fails after the
> move**. A gate that survives only because nobody happened to delete its neighbours was never owned
> by anyone.

Drop the window framing and the `afterMs: 1000` budget; assert disconnect → reconnect →
`GET /<name>/doc` answers, and the seat is back in `/<name>/roster`.

Also surviving: `watch-butler-restart.test.ts`'s socket-drop half (the strongest — a socket still
drops for sleep/wake, a proxy, `closeAllConnections`, none of which are lifetime events),
`parks.test.ts` gates 2 and 3, and `roster.test.ts` :: `"a seat leaves the roster when its connection
closes"`.

**Incident 2 — an invocation killed outright leaves no EXTRA process behind.**

`edit.test.ts` :: **`"G-7: a SIGINT landing during startup kills both spawned children, not just the
parent"`** is its only end-to-end home. Row 39 measured the window it closed: 12/12 orphaned at 0ms
delay, 8/8 at 5ms, 0/8 at 15ms. **The gap has the same shape in the new code** — spawn on first use,
then awaits, then handler registration — unless the server is spawned detached from the first line.
Keep the fire-on-event technique, not a poll. New assertion: process count ∈ {0,1}, and **if 1,
`GET /<name>/doc` answers within a short bound** — a healthy survivor, not a wedged orphan holding a
port.

`edit.test.ts` :: **`"G-2: killing zettel edit hands the butler back its countdown — a resumed
window, not a propagated death"`** — **do not port this test.**

> Its upper bound dies and its lower bound becomes the primary form of both incidents, so porting by
> reflex asserts the opposite of the design. Two separate steps: **(a)** write the new assertion from
> the new design's claim, in words, in the task — SIGKILL the invocation, wait past the old margin,
> assert the server is still alive, still serving, and still exactly one process; then **(b)**
> separately confirm the old incident still reproduces against it. "The old test, updated" and "the
> claim the new design makes" are different objects that happen to share an address.

`single-instance.test.ts` :: `"a second butler on the same record refuses loudly, naming the pid and
port already serving it"`, `"a lock naming a dead pid (crash, kill -9) is reclaimed rather than
blocking forever"` (the killed-outright case verbatim), and `"a clean SIGINT shutdown releases the
lock, so the next butler starts without waiting"` all retarget from per-record to per-person, against
the discovery file.

**A real loss to accept knowingly:** `idle-exit.test.ts` :: `"a spawned butler with --idle-exit exits
0 when nobody ever connects"` proved a butler self-reaps, which made an accidentally-doubled server
*temporary*. With idle-exit gone it is permanent, so all of incident 2's weight lands on the
single-instance claim. That is the argument for the atomic `O_EXCL` create rather than a best-effort
lock.

It is also the only process-level proof that the server **exits cleanly and releases its claim**.
Replace rather than delete: SIGINT/SIGTERM → exit 0 → discovery file released. Otherwise nothing
gates clean shutdown at all.

**`"G-3: edit's hold takes no seat — and the roster can still see one"`** survives with URL changes
only, and its positive control comes with it — row 39 measured the gate going vacuous when the
control was deleted.

**`"G-6: a reused butler that dies before the banner refuses, opens nothing, and says why"`** keeps
its law and loses its seam. The technique is SIGSTOP-ing newsprint's pid via `pgrep -P <editPid>` to
freeze `Promise.all`; there is no second child to freeze. Replacement: drive it against
`butler-hold.test.ts`'s in-process stub, stalling **the version handshake** as the new blocking
point. Untranslated, the loss is the "obituary printed, then the success banner, then a browser
opened at the address just declared dead" class — found twice.

**The salvaged core of `butler-hold.ts` keeps its tests**, but one rationale rots: `"a loss that
lands before onLost is registered is still delivered, exactly once"` is justified by *"onLost is
registered only after awaiting `Promise.all` on an esbuild bundle and a browser launch — a window of
SECONDS."* No esbuild, no `Promise.all`, no second child. Keep the behaviour, rewrite the comment, or
it becomes a test whose stated reason is a lie about the code.

## Coverage the migration creates, that nothing covers today

Every one of these is a new gate, not a translation.

- Two documents open at once, each serving **its own** assets: `/<A>/assets/x.png` ≠ `/<B>/assets/x.png`.
  Today the asset dir is a process-wide env var (`edit.ts:131` → `newsprint-server.ts:11`) and one
  server cannot have one.
- A seat held in doc A must not 423 a claim in doc B. Nothing proves the `SeatBook` is per-document,
  and getting it wrong surfaces as unrelated-looking flakes in `watch-resume.test.ts:150`.
- Traversal through the **name** segment, not just the static path: `/..%2F<x>` must not resolve a
  document outside the roots. Reuse the prove-the-fixture-first pattern at `newsprint-server.test.ts:98-104`.
- Relative-ref resolution of the page's own assets under a path-segmented route — a page at
  `/margin` resolves `bundle.js` to `/bundle.js`, at `/margin/` to `/margin/bundle.js`.
  `pack-install.test.ts:133-151` is the only test positioned to catch it; re-point, do not simplify.
- A txn written to doc A produces no frame on doc B's stream.
- Name resolution as a fatal condition: `watch-verb.test.ts:781` moves from "is this a record dir"
  to `shelf.ts`'s refusals — unknown name, ambiguous name naming its candidates, and a half-built
  record named as malformed rather than silently missing from the shelf.
- **The epoch/seq distinguishing gate** (decision 3): a quiet document's parked watcher drains its own
  tail intact after a busy sibling exceeds the retention window. Red under a global seq.
- The version handshake itself: a mismatch refuses, names both versions, and names the remedy —
  including the case where it restarts the user's live server.
- The discovery file as a hint: absent, stale-pid, and version-mismatched files must all be handled
  identically as "no server", and none of the three may kill a pid the CLI did not spawn.

## Flake debt to pay while passing through

Two known offenders sit directly in the path, and both should be fixed rather than ported.

- `reply-mentions.test.ts:177` — `Date.now() - started < 750` measured **across a spawned
  `node --import tsx` child**. Cold tsx start alone can eat the budget under contention, entirely
  independently of the 100ms roster budget it means to test. This is the confirmed pre-existing
  full-suite flake (rows 39, 46). Replace with a causal assertion: instrument the slow stub to
  record when it answers, and assert the reply txn was written **before** that moment. Ordering,
  not duration.
- `edit.test.ts:1057` — `delay(G7_FIRE_TIMEOUT_MS)` is a **referenced** timer inside a
  `Promise.race`, so the file hangs ~41s after passing (measured: 4.4s test, 46s wall). One-line
  `{ ref: false }`. Recorded as a row 39 residual and still present.

Also worth knowing: `idle-exit.test.ts` is timing-driven **by design** (`:16-18`, real timers, not
mocked) — 15s and 30s per-test timeouts throughout. Two-thirds of it dies; the survivors should be
rewritten against events rather than clocks, because they no longer need to outwait anything.
`clients.test.ts:168,185` already inject `now` explicitly; that is the pattern the survivors should
adopt.

## One thing that gets quietly better

`tools/newsprint/web/main.ts:112` carries a comment worrying about *"two records served from the
same browser origin"* — the exact situation this change creates deliberately. Its attention-ledger
key becomes the document name, which is a better key than what it derives today.
