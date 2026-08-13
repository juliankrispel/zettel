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

## Four decisions block the work

Not open questions to resolve as we go — each one changes the *shape* of the tests, so porting
before they are answered means porting twice.

**1. Fixed port or ephemeral?** The record's URLs all say `127.0.0.1:4321`, which reads as fixed.
But `lock.ts:106`'s `updatePort`, butler's "names the port already serving it" refusals, and
`edit.test.ts:378`'s `--port 0` all assume ephemeral-and-recorded. Fixed makes `EADDRINUSE` on
127.0.0.1 *be* the single-instance guard and deletes all 141 lines of `lock.ts`; ephemeral keeps
119 of them and needs a per-person claim file. This decides ~140 production lines and the fixture
shape of every test in `edit.test.ts`.

**2. What is the test-isolation seam?** Today every fixture uses a deliberately non-default port
(`14321`, `14322`, … `14326`) and `freePort()` does `lsof -tiTCP:<port>` → `SIGKILL`. That is safe
only because no real server ever sits there. In the new world the person's real, long-lived,
never-exiting server sits on the default port — **a fixture that sweeps it kills the user's live
editing session.** This needs answering with (1): a surviving `--port`, a scoped state dir, or both.

**3. Is the event epoch/seq per server-process or per document stream?** `watch-verb.test.ts:1035`
passes under either answer, which is the hazard. If one process mints one monotonic seq across all
documents, then resume tokens, the 409 retained floor and `--since` all silently become
cross-document while `watch-verb.test.ts:392,438,474,992` and `watch-resume.test.ts:180,341` stay
green. Decide before the tests move, not after.

**4. What is the "is that server mine?" discriminator?** The record names a version handshake — *"the
CLI and the server agree on a build sha, or it says so and restarts it"* — and specifies nothing.
It is the single mechanism behind three separate gates: `edit.test.ts:204` (a stranger on the port
must never get the owner's browser — a lived incident), the reuse decision at `edit.test.ts:422`,
and `butler-hold.test.ts:112`/`:224`. Without it, "reuse the running server" and "refuse, something
else is there" are indistinguishable. **No test exists for a behaviour that can restart the user's
live server** — that gate has to be written, not translated.

Second-order, decidable during the work: does `--butler` become `--server` or keep an alias; does
the local `txns/` directory feed survive for "before the server is up"; does `roster-absence`'s
`vanished` classification still earn its place once nothing exits on a deadline.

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
Acceptance is not "the suite passes" — it is **the suite goes red when a deliberate wrong prefix is
introduced, and names the URL**. Same class as the pane tests that could not observe node count: a
gate that cannot see the failure it guards is decoration.

## Phases

Each leaves a green suite. The irreversible deletions are last, when the gates that replace them are
already translated and passing.

| # | phase | test work |
| --- | --- | --- |
| 0 | stubs route on exact pathname | test-only; prove red on a wrong prefix |
| 1 | routes gain the `/<name>` prefix; one document per process still | the bulk of the URL translation, independently verifiable |
| 2 | one process serves many documents: doc registry, `SeatBook` keyed by name, assets per name | **new** cross-document gates (below) |
| 3 | the page is served in-process; `newsprint-server.ts` + `serve.mjs` die | re-point `pack-install.test.ts:133-151`; `newsprint-server.test.ts` re-homes onto butler's routes |
| 4 | `edit` becomes ensure-server + open URL; `butler-hold` thins to the salvaged core | G-1 dies, G-2 inverts, G-6 needs a new seam, G-7 translates |
| 5 | idle-exit and the per-record lock die; the single-instance claim moves to user scope; the handshake lands | `idle-exit.test.ts` mostly deleted — **except `:367`**; `single-instance.test.ts` retargeted |
| 6 | tarball, help examples, docs, the record's own numbers corrected | `pack-install`, `help-examples` |

## Gates that must not be lost

The record requires two incidents to keep gates. Both are currently held by tests sitting inside
files that are otherwise mostly dead, which is exactly how a gate gets deleted by accident.

**Incident 1 — a server survives a client disconnecting and coming back.**

- `butler/test/idle-exit.test.ts:367` is the primary gate, and it is the only live thing in a file
  that is otherwise 60% idle machinery. **Translate it out before deleting the file.** Drop the
  window framing and the `afterMs: 1000` budget; assert disconnect → reconnect → `GET /<name>/doc`
  answers and the seat is back in `/<name>/roster`.
- `watch-butler-restart.test.ts:94-101` survives verbatim and is the strongest half — a socket still
  drops for reasons unrelated to process lifetime (sleep/wake, proxy, `closeAllConnections`).
- `parks.test.ts:126,192` and `roster.test.ts:102` survive.

**Incident 2 — an invocation killed outright leaves no EXTRA process behind.**

- `edit.test.ts:1010` (G-7) is its only end-to-end home. Row 39 measured the window it closed:
  12/12 orphaned at 0ms delay, 8/8 at 5ms, 0/8 at 15ms. **The gap has the same shape in the new
  code** — spawn on first use, then awaits, then handler registration — unless the server is
  spawned detached from the first line. Keep the event-not-poll technique at `:1036-1050`. New
  assertion: process count ∈ {0,1}, and **if 1, `GET /<name>/doc` answers within a short bound** —
  a healthy survivor, not a wedged orphan holding the port.
- `edit.test.ts:837` (G-2) **inverts, and must not be ported by reflex.** Its upper bound ("the
  butler idle-exits after SIGKILL") dies. Its lower bound becomes the primary form of both
  incidents: SIGKILL `edit`, wait past the old margin, assert the server is *still alive*, serving,
  and that `pgrep` still counts exactly one.
- `single-instance.test.ts:48,85,111` retarget from per-record to per-person. `:85` (a claim naming
  a dead pid is reclaimed) is the killed-outright case verbatim.
- **A real loss to accept knowingly:** `idle-exit.test.ts:442` proved a spawned butler self-reaps,
  which made an accidentally-doubled server *temporary*. With idle-exit gone it is permanent, so
  all of incident 2's weight lands on the single-instance claim. That argues the claim should be
  stronger than today's lock file, not merely relocated.

**G-3** (`edit.test.ts:913`) survives with URL changes only, and its positive control at `:956-965`
must come with it — row 39 measured the gate going vacuous when the control was deleted.

**G-6** (`edit.test.ts:676`) keeps its law and loses its seam. The technique is SIGSTOP-ing
newsprint's pid via `pgrep -P <editPid>` to freeze `Promise.all`; there is no second child to
freeze. Replacement: drive it against `butler-hold.test.ts`'s in-process stub, stalling the version
handshake as the new blocking point. Untranslated, the loss is the "obituary printed, then the
success banner, then a browser opened at the address just declared dead" class — found twice.

**The salvaged ~30 lines of `butler-hold.ts` keep their tests** (`:72`–`:207`), but one rationale
rots: `:165`'s replay is justified by *"onLost is registered only after awaiting `Promise.all` on an
esbuild bundle and a browser launch — a window of SECONDS."* No esbuild, no `Promise.all`, no second
child. Keep the behaviour, rewrite the comment, or it becomes a test whose stated reason is a lie
about the code.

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
- The version handshake itself, including the case where it restarts the user's live server.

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
