# The CLI roster tests assert on a wall clock, and flake accordingly

**Found:** 2026-08-08, during the reply-block-types whole-branch review.
**Status:** filed, NOT fixed. Pre-existing — attribution proven by measurement, see below.
**File:** `tools/zettel-cli/test/reply-mentions.test.ts`

## The defect

A cluster of butler/roster tests fails nondeterministically, with a **different failure set on
every run**. They assert on wall-clock elapsed time and on a hardcoded roster budget:

```ts
assert.ok(Date.now() - started < 750, "the 1 s roster response must not delay publishing");
assert.match(r.stderr, /roster unavailable within 100ms/);
```

The budget lives at `tools/zettel-cli/src/index.ts:272`.

**This house already banned wall-clock assertions in CI** (the perf-gates ruling). These tests
want a fake clock or an observable counter — something the test can *drive* rather than race.
Until they get one they will keep costing runs, and worse, they train readers to discount a red
CLI suite, which is exactly how a real regression gets waved through.

## Attribution — measured, not argued

The suspicion was that the reply-block-types slice caused them, since one of the flaking tests
(`comment's inline first reply mints from the roster too`) exercises `zettel comment`, and that
slice changed `cmdComment` (commit `8473c6a`, mint-both-before-writing-either).

Settled by running the suite four times on `main` in a throwaway worktree — **no commit from the
branch present**:

| run | failures on `main` |
|---|---|
| 1 | `--butler unions the live roster…` · `comment's inline first reply…` · `a slow roster…` |
| 2 | `--butler unions the live roster…` · `a slow roster…` · `--butler=<url> is consumed…` |
| 3 | `--butler unions the live roster…` · `comment's inline first reply…` · `a slow roster…` |
| 4 | `comment's inline first reply…` · `a slow roster…` · `--butler=<url> is consumed…` |

Same test names as on the branch, same nondeterminism, **including the `comment` test** — which
flakes on `main`, where the `cmdComment` change does not exist. Not caused by the slice.

### Method, and the trap inside it — read this before reusing it

`git worktree add` onto `main`, then the primary's `node_modules` mirrored in by **symlink**
(`ln -s`), never `pnpm install` from a worktree. Symlinks were removed *before*
`git worktree remove` so it could not follow one into the primary tree.

**⚠️ The symlink mirroring is not a clean checkout, and saying "I ran it on `main`" overstates
what happened.** Workspace dependencies (`@zettel/model`, `@zettel/marginalia`, …) resolve
*through* those symlinks into the **primary** checkout — which was on the branch. So this run
was `main`'s `tools/zettel-cli` **sources** against **partly-branch libraries**. That is the
worktree-resolution trap from the margin-editor slice, wearing a lab coat: the same stale/foreign
`node_modules` edge, arrived at deliberately instead of by accident, and therefore easier to miss.

**When the method is valid:** the question is about sources that live *in the worktree*.
**When it is invalid:** the question touches anything reached *through* the symlinks — any
`packages/**` behaviour, any cross-package contract, any type or runtime change in a workspace
dep. For those, only a real install will do.

**Why this attribution survives it anyway:** the suspect change (`8473c6a`) is in `cmdComment`,
whose `main` version lived in the worktree and was the version executed — and the flake fired
regardless. The claim rests on a file the method resolves correctly. Had the suspicion been about
`@zettel/marginalia`'s parsing or refusal behaviour, this run would have proved nothing.

## Likely mechanism

The cluster is butler/roster plumbing with an in-process stub server. This repo has a recorded
failure of exactly that shape: a synchronous child spawn parks the event loop hosting the stub,
so the stub cannot answer, and the symptom is a clean timeout while raw TCP still "connects".
That would explain both the timing sensitivity and why the failing set moves between runs.

**Not verified.** The mechanism above is a hypothesis drawn from the shape; only the attribution
is measured. A fix slice should confirm it before building on it.

## What a fix slice needs

- Replace the wall-clock assertions with an injectable clock or an observable counter, so the
  test drives the timing instead of racing it.
- A contention repro is the gate: a green idle run is worthless evidence for a load-dependent
  flake. Saturate the cores, then prove the knob you turned is actually wired.
- Confirm or refute the sync-spawn-starves-the-stub mechanism before designing around it.

---

## Addendum, 2026-08-11 (butler idle-exit slice) — finding STANDS, mechanism REFUTED, filed set incomplete

This slice measured this file's flake directly, as a side effect of Task 7 changing
`fetchRoster`'s failure classification in `tools/zettel-cli/src/watch/dispatch.ts`. This is an
addendum, not a correction to the finding above — **the finding stands**, and this doc is **NOT
closed**.

**The flake itself: confirmed, still live.** Measured under 40 busy loops on 16 cores, 8 runs per
arm: "a slow roster does not hold up a reply" failed **8/8 on both `main` and this branch**,
always on the same assertion — `Date.now() - started < 750` (the wall-clock elapsed-time check
quoted at the top of this file). Contention makes it fail reliably, on both arms alike; this slice
did not introduce or fix it.

**The proposed mechanism (sync-spawn starving the in-process stub server) is REFUTED.** `run()` in
`tools/zettel-cli/test/*.test.ts`'s harness is `execFileAsync`, not a synchronous spawn — it never
parks the event loop hosting the stub. The observed failure is exactly what it looks like: the
`Date.now() - started < 750` elapsed-time assertion losing its race under load, not a starved
stub. The "recorded failure of exactly that shape" cited above as the likely mechanism does not
apply to this file's harness.

**The mechanism itself is real, though — confirmed independently, in this same slice, just not
here.** Writing the end-to-end "unreadable roster" test in `tools/zettel-cli/test/roster-absence.test.ts`
(the "a butler that answers with an unreadable roster still writes, and says so end-to-end" test,
part of this slice's final fix wave) hit it directly: the test's own in-process stub `http.Server`
never received the request at all, and `fetchRoster`'s 100ms budget expired every time — 3/3,
deterministic, not a race — because the child CLI was launched with `spawnSync`, which parks the
parent's event loop (the one hosting the stub) for the child's entire lifetime. Switching that one
spawn to async `spawn` (with the exit awaited via a promise) fixed it outright, 3/3 clean afterward.
So: refuted as the cause of *this file's* flake, because `run()` here already uses `execFileAsync`
— but real, and load-bearing, wherever a test pairs an in-process stub server with a synchronous
child spawn. A future reader hunting a similar starved-stub symptom elsewhere in this codebase
should treat that pairing as the first suspect, not a closed question.

**The flake set is larger than filed.** Beyond the two assertions quoted in "The defect" above,
`--butler=<url> is consumed…` also fails, on the same 100ms roster budget this file's tests all
race against.

**Two fixture bugs found and fixed by this slice, separate from the flake itself** (both in
`tools/zettel-cli/test/reply-mentions.test.ts`, both pre-existing, neither the wall-clock flake):

1. `"an unreachable butler"` used `http://127.0.0.1:1`. Port 1 is on undici's Fetch-spec bad-port
   blocklist, so the request never reaches a listener and never produces `ECONNREFUSED` — it was
   never actually testing a refused connection. Fixed with a `closedPort()` helper (bind an
   ephemeral port, then free it) in place of the literal port.
2. `"a slow roster"` appended `?slow` to the base `--butler` URL. `fetchRoster` builds its request
   as `` `${butler}/roster` ``, so `http://host:port?slow` + `/roster` parses to pathname `/` with
   search `?slow/roster` — a 404 in ~30ms, never `/roster?slow`. The stub server's slow branch was
   unreachable dead code; the test was exercising a fast 404, not a slow roster. Fixed by giving
   this test its own dedicated server that always delays on `/roster`.

**Fixing the second one costs margin, deliberately spent and recorded rather than hidden.** Once
the fixture genuinely reaches the stub's slow branch, the test burns the full 100ms roster timeout
before falling back, instead of the ~30ms the broken fixture cost — roughly 85ms more of an
unchanged 750ms budget. Measured no change in failure counts across 16 runs (8 busy-loop runs ×
2 arms) from this alone; it narrows the flake's margin without being its cause, since the
attribution above already ruled `?slow` out as cause on both `main` and this branch before the fix
existed.

This addendum does not propose a fix for the underlying wall-clock flake — that remains exactly
the ask in "What a fix slice needs" above, unchanged and still open.
