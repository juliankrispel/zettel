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
