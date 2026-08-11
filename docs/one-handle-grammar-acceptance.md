# One handle grammar — the acceptance walk, as run

*Provenance: this is the acceptance evidence for board row 37, produced during the slice's
final task and preserved here verbatim. It was written to the slice's scratch workspace
(`.superpowers/sdd/…`, git-ignored and since removed with the worktree), and the board row
cites it — so it lives in the record rather than dying with the scratch. Nothing below has
been re-run or edited for presentation; it is the transcript as measured on
`claude/one-handle-grammar`, merged to `main` as `b419d8c`.*

---

# Task 8 report — the acceptance walk, the follow-ups, and the board row

**Files:** `tools/zettel-cli/src/help.ts`, `tools/zettel-cli/test/help-examples.test.ts`,
`docs/superpowers/specs/2026-08-11-one-handle-grammar-design.md`, `docs/task-board.md`
**Branch:** `claude/one-handle-grammar` (worktree `.worktrees/one-handle-grammar`)
**Commits:** `35892f1` (code) · docs commit follows this report

---

## 1. `retract`'s one-positional REPLY form gets a real, executed Example

`test/help-examples.test.ts` executes every `Example:` line in `src/help.ts` against a real
record, but its substitution vocabulary only knew `BLOCK-HANDLE` and `THREAD-HANDLE` —  so the
one form this whole slice exists to deliver, `zettel retract <dir> <reply-handle>`, was the only
documented form of the promise never machine-checked.

**What changed:**

- `src/help.ts`: `EXAMPLE_PLACEHOLDERS` gains `"REPLY-HANDLE"`; `retract`'s entry gains
  `additionalExamples: ["zettel retract thesis.zettel REPLY-HANDLE"]`; the front page's Handles
  paragraph now names `REPLY-HANDLE` alongside the other two (required by
  `test/help.test.ts`'s "front page explains every placeholder" gate).
- `test/help-examples.test.ts`: `substitute()` gains a `REPLY-HANDLE` branch and a `reply`
  context function, threaded through every call site (the placeholder-vocabulary self-test, the
  `edit`/`watch` long-running gates, the main per-verb loop, and the README gate). A new
  `freshReply(label)` helper, analogous to the existing `freshThread`, mints a fresh thread and a
  reply on it, then reads the reply's own handle back via `read --thread` — **not** from `reply`'s
  own success line, which never prints the handle it just minted (only the thread handle, plus,
  in the courtesy case only, an echo of the caller's argument). First attempt used a `via
  reply=` regex against `reply`'s stdout and failed for exactly that reason — caught by the
  suite before commit, not asserted around.

**Executed-Example counts, before and after:**

| | help-examples.test.ts test count | `example: ...` subtests |
|---|---|---|
| before | 31 | 24 |
| after | 32 | **25** |

The new subtest is `example: zettel retract thesis.zettel REPLY-HANDLE`, confirmed green in
isolation:

```
$ node --import tsx --test test/help-examples.test.ts
...
# Subtest: example: zettel retract thesis.zettel REPLY-HANDLE
ok 24 - example: zettel retract thesis.zettel REPLY-HANDLE
...
# tests 32
# pass 31
# fail 1
```

(The one failure in this file, both before and after, is the pre-existing `zettel edit` example —
see § 2.)

---

## 2. Full verification, counts read aloud

```
$ cd tools/zettel-cli && npm run typecheck
> tsc --noEmit -p tsconfig.json
(exit 0, no output)

$ npm test
...
1..467
# tests 467
# suites 0
# pass 462
# fail 5
# cancelled 0
# skipped 0
# todo 0
```

**467 tests, 462 pass, 5 fail.** Task 1's baseline was 466/461/5. The delta is exactly the one
new test from § 1 (466→467 total, 461→462 pass), and the 5 failures are **the same 5** named in
the brief — confirmed by diffing the failing test titles:

```
not ok 62 - G-E1 + G-E2: zettel edit binds butler+surface on the given ports, and SIGINT frees both
not ok 64 - the URL zettel edit opens is the one its own child is serving
not ok 68 - zettel edit reuses a running butler already serving the same record, instead of starting a second one
not ok 145 - example: zettel edit brings up butler + surface, and SIGINT stops both
not ok 255 - the packed tarball installs into a bare directory and works end to end
```

4× `edit.test.ts`/`help-examples.test.ts` port-binding races (all `zettel edit`-adjacent) + 1×
packed-tarball install, matching the brief's description verbatim. No 6th failure. No test count
went down (files did not stop being collected).

---

## 3. The acceptance walk, by hand, against a scratch record

Built fresh at `/private/tmp/.../scratchpad/task8-accept/r.zettel`, `ZETTEL_AGENT=cc/task8-accept`,
via the real CLI (`node --import <tsx-loader> tools/zettel-cli/src/index.ts`, the tsx loader
resolved the same way the test harness resolves it — running `src/index.ts` under plain node
fails `ERR_MODULE_NOT_FOUND`, per the standing memory note). Fixture: one block, a thread on it,
and a 4-beat reply where beat two and beat three both contain "narwhals" (so item 3 has two
matches to distinguish).

Setup:

```
$ zettel init r.zettel
$ zettel append r.zettel "The argument begins here."
appended 1 block as cc/task8-accept  txn=cc/task8-accept.1-26.json
  block=1.Y2MvdGFzazgtYWNjZXB0

$ zettel comment r.zettel 1.Y2MvdGFzazgtYWNjZXB0 "Is this the strongest form?"
commented 1.Y2MvdGFzazgtYWNjZXB0 → thread 27.Y2MvdGFzazgtYWNjZXB0 as cc/task8-accept

$ zettel reply r.zettel 27.Y2MvdGFzazgtYWNjZXB0 "Beat one: zebras.
---
Beat two: narwhals.
---
Beat three: narwhals again.
---
Beat four: the close."
replied to 27.Y2MvdGFzazgtYWNjZXB0 · 4 beats as cc/task8-accept

$ zettel read r.zettel --thread 27.Y2MvdGFzazgtYWNjZXB0
● "The argument begins here."  thread=27.Y2MvdGFzazgtYWNjZXB0
    cc/task8-accept: Is this the strongest form?   reply=30.Y2MvdGFzazgtYWNjZXB0
    cc/task8-accept: Beat one: zebras.   reply=58.Y2MvdGFzazgtYWNjZXB0
    cc/task8-accept: Beat two: narwhals.   reply=76.Y2MvdGFzazgtYWNjZXB0
    cc/task8-accept: Beat three: narwhals again.   reply=96.Y2MvdGFzazgtYWNjZXB0
    cc/task8-accept: Beat four: the close.   reply=124.Y2MvdGFzazgtYWNjZXB0
```

### Item 1 — copy any handle any command prints, paste it into any verb of that grain: it works

```
$ zettel read r.zettel --block 1.Y2MvdGFzazgtYWNjZXB0
1.Y2MvdGFzazgtYWNjZXB0 The argument begins here.

$ zettel read r.zettel --thread thread=27.Y2MvdGFzazgtYWNjZXB0
● "The argument begins here."  thread=27.Y2MvdGFzazgtYWNjZXB0
    ...(full thread)...

$ zettel react r.zettel reply=96.Y2MvdGFzazgtYWNjZXB0 👍
reacted 👍 on 96.Y2MvdGFzazgtYWNjZXB0 as cc/task8-accept

$ zettel answer r.zettel reply=30.Y2MvdGFzazgtYWNjZXB0 "answered via reply handle"
answered reply=30.Y2MvdGFzazgtYWNjZXB0 in 27.Y2MvdGFzazgtYWNjZXB0 as cc/task8-accept
```

PASS.

### Item 2 — paste into a verb of a different grain: it refuses, naming both grains and the verb that takes what you have; no `parsePositionId`

```
$ zettel comment r.zettel thread=27.Y2MvdGFzazgtYWNjZXB0 "should refuse"
zettel: comment: 27.Y2MvdGFzazgtYWNjZXB0 names a THREAD, and comment takes a BLOCK.
'zettel reply' / 'zettel resolve' takes a THREAD — 'zettel read r.zettel --comments' prints
them as thread=…; 'zettel read r.zettel --handles' prints one for every block
[exit 1]

$ zettel read r.zettel --block reply=96.Y2MvdGFzazgtYWNjZXB0
zettel: read --block: 96.Y2MvdGFzazgtYWNjZXB0 names a REPLY, and read --block takes a BLOCK.
'zettel reply' / 'zettel retract' takes a REPLY — 'zettel read r.zettel --comments' prints them
as reply=…; 'zettel read r.zettel --handles' prints one for every block Try
'zettel read r.zettel --thread 96.Y2MvdGFzazgtYWNjZXB0' instead.
[exit 1]

$ zettel reply r.zettel 1.Y2MvdGFzazgtYWNjZXB0 "should refuse"
zettel: reply: 1.Y2MvdGFzazgtYWNjZXB0 names a BLOCK, and reply takes a THREAD or REPLY.
'zettel comment' takes a BLOCK — 'zettel read r.zettel --handles' prints one for every block;
'zettel read r.zettel --comments' prints them as thread=…; 'zettel read r.zettel --comments'
prints them as reply=…
[exit 1]
```

No `parsePositionId` anywhere. PASS.

### Item 3 — `find` on a phrase in the third beat of a four-beat reply returns that beat's `reply=` handle, and the other matches as their own rows

```
$ zettel find r.zettel "narwhals"
reply=76.Y2MvdGFzazgtYWNjZXB0	reply	cc/task8-accept: Beat two: narwhals.
reply=96.Y2MvdGFzazgtYWNjZXB0	reply	cc/task8-accept: Beat three: narwhals again.
```

Two rows, not one; beat three's own `reply=96...` is its own row, not folded into beat two's or
reported under `thread=`. PASS.

### Item 4 — THE LAW: `retract <dir> <reply-handle>` retracts that reply; thread stays live, siblings untouched

```
$ zettel retract r.zettel 96.Y2MvdGFzazgtYWNjZXB0
retracted reply 96.Y2MvdGFzazgtYWNjZXB0 in 27.Y2MvdGFzazgtYWNjZXB0 as cc/task8-accept

$ zettel read r.zettel --comments --show-deleted
● "The argument begins here."  thread=27.Y2MvdGFzazgtYWNjZXB0
    cc/task8-accept: Is this the strongest form?   reply=30.Y2MvdGFzazgtYWNjZXB0
    cc/task8-accept: Beat one: zebras.   reply=58.Y2MvdGFzazgtYWNjZXB0
    cc/task8-accept: Beat two: narwhals.   reply=76.Y2MvdGFzazgtYWNjZXB0
    [retracted by cc/task8-accept] cc/task8-accept:   👍1   reply=96.Y2MvdGFzazgtYWNjZXB0
    cc/task8-accept: Beat four: the close.   reply=124.Y2MvdGFzazgtYWNjZXB0
    cc/task8-accept: answered via reply handle   reply=147.Y2MvdGFzazgtYWNjZXB0
```

The thread marker (`●`) carries no `[retracted]` or `[resolved]` tag — it is still live. Only
`reply=96` carries `[retracted by ...]`. Every sibling beat's text (30, 58, 76, 124, 147) is
untouched. `read --thread` without `--show-deleted` (run beforehand) simply omitted reply=96,
confirming the retraction is real and scoped to that one reply, not a widening. PASS — this is
the item the whole slice exists to make true, and it is not taken on trust from the suite.

### Item 5 — `resolve <dir> <reply-handle>` resolves the owning thread and says so

```
$ zettel resolve r.zettel reply=30.Y2MvdGFzazgtYWNjZXB0
resolved 27.Y2MvdGFzazgtYWNjZXB0 via reply=30.Y2MvdGFzazgtYWNjZXB0 as cc/task8-accept

$ zettel read r.zettel --comments
● [resolved] "The argument begins here.”  thread=27.Y2MvdGFzazgtYWNjZXB0
    ...(all replies, unretracted ones shown)...
```

Success line names both the thread it acted on and the reply handle that triggered the courtesy.
PASS.

### Item 6 — the byte-for-byte promise: two-positional `retract <dir> <thread> <reply>` is unchanged

```
$ zettel retract r.zettel thread=27.Y2MvdGFzazgtYWNjZXB0 reply=58.Y2MvdGFzazgtYWNjZXB0
retracted reply 58.Y2MvdGFzazgtYWNjZXB0 in 27.Y2MvdGFzazgtYWNjZXB0 as cc/task8-accept
```

Only `reply=58` gained a `[retracted by ...]` tag afterward; everything else in the thread was
unaffected — same shape as item 4's single-positional retract, run through the two-positional
door. Also checked the two-positional form's existing cross-thread refusal is intact (a second
block/thread/reply set up for this purpose):

```
$ zettel retract r.zettel thread=27.Y2MvdGFzazgtYWNjZXB0 reply=194.Y2MvdGFzazgtYWNjZXB0
zettel: retract: 194.Y2MvdGFzazgtYWNjZXB0 is a REPLY in thread 192.Y2MvdGFzazgtYWNjZXB0, not in
27.Y2MvdGFzazgtYWNjZXB0. Pass 'zettel retract r.zettel 194.Y2MvdGFzazgtYWNjZXB0' to retract it
where it lives.
```

PASS. All 6 acceptance items pass, by hand, against real terminal output.

---

## 4. The finding's reproduction, re-run verbatim

`docs/cli-reply-handle-grammar-finding.md` § Reproduction was built with `ZETTEL_AGENT=cc/cli-feedback`
against one block, one thread, and a **3**-beat reply where beats two and three contain
"narwhals" (note: 3 beats here, vs. 4 in § 3's acceptance-walk fixture — the finding's own
fixture, reproduced exactly). Rebuilt fresh, at
`/private/tmp/.../scratchpad/task8-repro/r.zettel`, with the identical seat, block text, and
beat text — which minted the **identical handle numbers** the finding's own transcript shows
(`block=1`, `thread=27`, `reply=30/58/76/96`), confirming this is the same fixture, not a
look-alike.

**Original transcript (`main` at `2f3ed03`, all 8 non-`find` commands either an internal-parser
leak or a `resolveThread`-only refusal):**

```
$ zettel find r.zettel "narwhals"
thread=27.Y2MvY2xpLWZlZWRiYWNr	thread	cc/cli-feedback: Beat two: narwhals.

$ zettel read r.zettel --thread 27.Y2MvY2xpLWZlZWRiYWNr
[... shows reply=30/58/76/96, unreachable from find's row above]

$ zettel retract r.zettel reply=96.Y2MvY2xpLWZlZWRiYWNr
zettel: thread handle not found: 96.Y2MvY2xpLWZlZWRiYWNr

$ zettel retract r.zettel 96.Y2MvY2xpLWZlZWRiYWNr
zettel: thread handle not found: 96.Y2MvY2xpLWZlZWRiYWNr

$ zettel retract r.zettel thread=27.Y2MvY2xpLWZlZWRiYWNr reply=96.Y2MvY2xpLWZlZWRiYWNr
zettel: parsePositionId: non-digit-start token is a reserved/unknown format: "reply=96.Y2MvY2xpLWZlZWRiYWNr"

$ zettel react r.zettel thread=27.Y2MvY2xpLWZlZWRiYWNr reply=96.Y2MvY2xpLWZlZWRiYWNr 👍
zettel: parsePositionId: non-digit-start token is a reserved/unknown format: "reply=96.Y2MvY2xpLWZlZWRiYWNr"

$ zettel resolve r.zettel reply=96.Y2MvY2xpLWZlZWRiYWNr
zettel: thread handle not found: 96.Y2MvY2xpLWZlZWRiYWNr

$ zettel reply r.zettel reply=96.Y2MvY2xpLWZlZWRiYWNr "via a reply handle"
replied to 27.Y2MvY2xpLWZlZWRiYWNr via reply=96.Y2MvY2xpLWZlZWRiYWNr as cc/cli-feedback

$ zettel answer r.zettel reply=96.Y2MvY2xpLWZlZWRiYWNr "answered via reply handle"
answered reply=96.Y2MvY2xpLWZlZWRiYWNr in 27.Y2MvY2xpLWZlZWRiYWNr as cc/cli-feedback
```

**New transcript (this branch, same fixture, same seat, same 9 commands in the same order):**

```
$ zettel find r.zettel "narwhals"
reply=76.Y2MvY2xpLWZlZWRiYWNr	reply	cc/cli-feedback: Beat two: narwhals.
reply=96.Y2MvY2xpLWZlZWRiYWNr	reply	cc/cli-feedback: Beat three: narwhals again.
exit=0

$ zettel read r.zettel --thread 27.Y2MvY2xpLWZlZWRiYWNr
● "The argument begins here."  thread=27.Y2MvY2xpLWZlZWRiYWNr
    cc/cli-feedback: Is this the strongest form?   reply=30.Y2MvY2xpLWZlZWRiYWNr
    cc/cli-feedback: Beat one: zebras.   reply=58.Y2MvY2xpLWZlZWRiYWNr
    cc/cli-feedback: Beat two: narwhals.   reply=76.Y2MvY2xpLWZlZWRiYWNr
    cc/cli-feedback: Beat three: narwhals again.   reply=96.Y2MvY2xpLWZlZWRiYWNr
exit=0

$ zettel retract r.zettel reply=96.Y2MvY2xpLWZlZWRiYWNr
retracted reply 96.Y2MvY2xpLWZlZWRiYWNr in 27.Y2MvY2xpLWZlZWRiYWNr as cc/cli-feedback
exit=0

$ zettel retract r.zettel 96.Y2MvY2xpLWZlZWRiYWNr
zettel: retract: no THREAD or REPLY 96.Y2MvY2xpLWZlZWRiYWNr in this record —
'zettel read r.zettel --comments' prints them as thread=…; 'zettel read r.zettel --comments'
prints them as reply=…
exit=1

$ zettel retract r.zettel thread=27.Y2MvY2xpLWZlZWRiYWNr reply=96.Y2MvY2xpLWZlZWRiYWNr
zettel: retract: no REPLY 96.Y2MvY2xpLWZlZWRiYWNr in this record — 'zettel read r.zettel
--comments' prints them as reply=…
exit=1

$ zettel react r.zettel thread=27.Y2MvY2xpLWZlZWRiYWNr reply=96.Y2MvY2xpLWZlZWRiYWNr 👍
zettel: react: no THREAD or REPLY 96.Y2MvY2xpLWZlZWRiYWNr in this record — 'zettel read
r.zettel --comments' prints them as thread=…; 'zettel read r.zettel --comments' prints them
as reply=…
exit=1

$ zettel resolve r.zettel reply=96.Y2MvY2xpLWZlZWRiYWNr
zettel: resolve: no THREAD or REPLY 96.Y2MvY2xpLWZlZWRiYWNr in this record — 'zettel read
r.zettel --comments' prints them as thread=…; 'zettel read r.zettel --comments' prints them
as reply=…
exit=1

$ zettel reply r.zettel reply=96.Y2MvY2xpLWZlZWRiYWNr "via a reply handle"
zettel: reply: no THREAD or REPLY 96.Y2MvY2xpLWZlZWRiYWNr in this record — 'zettel read
r.zettel --comments' prints them as thread=…; 'zettel read r.zettel --comments' prints them
as reply=…
exit=1

$ zettel answer r.zettel reply=96.Y2MvY2xpLWZlZWRiYWNr "answered via reply handle"
zettel: cannot find a comment thread for reply=96.Y2MvY2xpLWZlZWRiYWNr. Pass a thread= handle,
a reply= handle, or the wake file printed by 'zettel watch --next --json'.
exit=1
```

`grep -c parsePositionId` over the whole new transcript: **0**.

**Reading the change honestly.** `find` (command 1) now returns the reply grain, two rows, per
beat — claim 1 fixed. `retract reply=96` (command 3) now **succeeds** — that is the fix, run for
real, not asserted around. Because it succeeds, `reply=96` is retracted, so commands 4-9 (which
all re-target the same now-gone handle) each refuse — every one **legibly**, naming what the
handle no longer resolves to, never the parser's vocabulary. That is a different failure reason
than the original finding (which failed because the *verbs* didn't speak the grammar); here the
verbs speak the grammar fine, and the target of commands 4-9 genuinely no longer exists once
command 3 retracted it. This is the honest, expected shape of running the SAME sequence after the
first command in it stopped being a no-op. As a supplementary check (not part of the required
8-command replay, run separately against the still-live `reply=76` in the same fixture):

```
$ zettel react r.zettel reply=76.Y2MvY2xpLWZlZWRiYWNr 👍
reacted 👍 on 76.Y2MvY2xpLWZlZWRiYWNr as cc/cli-feedback

$ zettel resolve r.zettel reply=76.Y2MvY2xpLWZlZWRiYWNr
resolved 27.Y2MvY2xpLWZlZWRiYWNr via reply=76.Y2MvY2xpLWZlZWRiYWNr as cc/cli-feedback
```

`react` and `resolve` both accept a still-live reply handle correctly, confirming commands 6 and
7's refusals above are about the handle being gone, not about the verb still rejecting the grain.

**No defect found.** Every previously-failing command now succeeds or refuses legibly; no
`parsePositionId` anywhere; the one place a message reads "no THREAD or REPLY ... in this record"
for a handle that once existed (rather than, say, "already retracted") is pre-existing, uniform
behaviour for any tombstoned handle across this CLI (the same class covers a re-removed block),
not something this slice introduced or was asked to change.

---

## 5. Follow-ups recorded in the spec

Added a new `## Follow-ups (Task 8, 2026-08-11)` section to
`docs/superpowers/specs/2026-08-11-one-handle-grammar-design.md` covering, in full:

- **(a)** `FindResult`'s `thread` arm has no producer — kept per Julian's ruling
  (add-don't-repurpose survives a lost producer), marked HISTORICAL in the type
  (`src/find.ts:17-22`) and in help prose; deletion is Julian's own later act.
- **(b)** The 4-entry `(door, grain)` `SIBLING` map (`src/handles.ts:48-53`) — revisit trigger
  named and ordered by the owner: a 5th door-specific mismatch is evidence to rekey the tables
  door-aware, justified by a real count, never a hypothesis.
- **(c)** `watch --next --json`'s `reply` field has no butler-free door, so
  `test/handle-grammar.test.ts` cannot harvest it live — its *form* is covered (bare handle, same
  as `react`/`retract` print), but not the fact that `printWake` still emits that form. Closing
  it needs a deterministic butler stub.
- **(d)** `wakeContextFromFile` recognises only a reply's ops, never the thread-creation op — a
  lone `comment` call's "which new file is the wake file" is filesystem-order-dependent. No
  shipped path hits it (watch's dispatch always supplies a reply-bearing file). Pre-existing,
  found during this slice, not introduced or fixed by it.
- **(e)** Two places the plan was wrong and the shipped code is right: the plan's Task 4 snippet
  showed a **silent** `read --thread` reply-handle courtesy; shipped code announces on stderr
  (never stdout — `read`'s stdout is the document). The plan's file table omitted
  `src/structured-writes.ts`; review found `append --before/--after` was an unconverted
  handle-taking slot and converted it (`bca40a7`, `0b6bb9d`).
- **(f)** `retract --replace-with` remains the separate, unprejudged conversation the spec already
  named in "Deliberate exclusions" — unchanged by this slice.

---

## 6. Board row 37

`docs/task-board.md` row 37's Landed cell is filled in: branch, commit range (`83f7fb4..35892f1`,
17 commits, plus the docs commit), gate counts (467/462/5, unchanged failures), the mutations run
and what each proved, the full 6-item acceptance-walk result, the reproduction's 0-`parsePositionId`
result, and an explicit **not landed on `main`** statement — this branch has not been merged or
pushed, and merging is Julian's call.

---

## Status

All six jobs complete. No defect found in the acceptance walk or the reproduction. Code and docs
are committed in separate commits, no `*.zettel` record files were touched by this task, and
nothing was pushed to any remote.
