# Retire in-app runners — receipt

Board row 180, with rows 158/159/161/162 and audit §C. Branch `cc/retire-runners`, branched from
`main` at `a2060ce6`; **not merged, not pushed.** `main` has not moved since (still `6999c8b2`,
this branch's own row-182 commit), so `0.177.0` was re-derived against main's live manifest and is
not a duplicate entry.

**137 files changed, 2,370 insertions, 11,553 deletions.**

## What a person can no longer do, and what they do instead

The changelog entries are the authority (`tools/zettel-cli/CHANGELOG.md` 0.177.0,
`apps/desktop/CHANGELOG.md` 0.17.0). In one line: Colophon no longer starts agents. You bring one,
it connects itself through the MCP door and holds its seat with `zettel_wait`, and a mention of
that seat is delivered to it.

## The walk — the whole slice in one minute

Run against a **worktree-built server on port 19388**, not 9388 (which is held by the installed
host — adopting it would have proved the installed build). The server announced
`zettel 0.177.0 (source)`: the version this branch bumped to, running from source. Fresh scratch
record and scratch `XDG_*` roots, per row 180's surviving "first live agent runs against a scratch
record only".

| # | Step | Result |
|---|---|---|
| 1 | Introduce a seat | **WORKS** — `zettel_introduce` → `{"seat":"cc/walk","introduced":"new"}`. **Substitution:** driven through the MCP door, not the discs popover (see GAP below). |
| 2 | Connect an MCP client as it | **WORKS** — plain HTTP POST to `/.well-known/zettel/mcp`. |
| 3 | Grant it into the record | **WORKS** — `{"granted":"cc/walk","by":"cc/walk-author"}`. |
| 4 | First wait, before any mention | **WORKS** — `{"event":null,"cursor":"…"}` and **no `notebook` key**. Task 5c's memory retirement, live. |
| 5 | Mention it | **WORKS** — posted by a second seat. |
| 6 | It is told through `zettel_wait` | **WORKS** — `lastAuthor:"cc/walk-author"`, `lastText:"@cc/walk please look at this paragraph."`, `mentioned:true`, and again **no `notebook` key**. |
| 7 | Disconnect; mention again | **WORKS, and nothing was spawned.** `dispatch: cc/walk-author.37-75.json mentioned=["cc/walk"] listening=[] refusals=[]` — row 180's vocabulary exactly: `listening` the only positive path, `no runner` gone, `dispatches=` gone. |
| 8 | Read the word on the page | **GAP** — see below. |

**Also observed, unasked:** `zettel_create_record` with `seat:"julian"` was refused — *"julian is a
person's seat. People write through the browser; an agent writes as itself."* Task 1's human-seat
gate, working on a live door.

### One GAP and one substitution, named rather than papered over

Step 1 is marked WORKS because the door it exercised really works; it is listed here because the
*surface* a person would touch was not the one driven. Step 8 is a GAP outright.

- **SUBSTITUTION — the discs popover was not used.** Step 1 went through `zettel_introduce` over MCP. That is the
  same door the popover calls, but it is not the popover, and no browser was driven in this
  session. The popover's own behaviour is covered only by Task 6's e2e (`shell-zoom-page.e2e.ts`,
  eight seats introduced through the real MCP door, nine `@`-menu options, green against a live
  server) — which is good evidence, but it is not this walk.
- **GAP — the rendered page was not read.** The availability SSE frame carried
  `{"seat":"cc/walk","lastListening":1790677980377,"available":false}`, and feeding that row to
  `absenceLabel` (`seat-availability.ts:22`) yields **"Away · last listening 11:33"**; a
  never-held seat yields **"Hasn't answered here yet"**. Both are row 161's words. **But that is
  the data plus the function, not the page.** Nobody watched a browser render it.

## Suites

- **CLI: 1,589 pass / 0 fail across 178 files** (`sync-tracer` excluded — board row 182: it hangs
  at 0.0% CPU alone and wedges any run containing it). Four chunks, every chunk `rc=0`.
- **`node scripts/typecheck-all.mjs` → `typecheck-all: clean`**, 0 counted errors. Both ratchets
  byte-unchanged: `.shell` `sha256:929aa288…`, `e2e` `sha256:f01606ec…`.
- **`cargo check` → rc=0**, one warning (`method spawn is never used`, `butler.rs:174`), proved
  pre-existing by checking out the parent commit in a throwaway worktree and getting the identical
  warning.
- **Vitest newsprint+butler: 2,347 pass / 9 fail** — the nine are pre-existing branch reds, each
  proved not inherited from this slice (`skip-collector`, `block-menu`, `toolbar`, three
  `fence.test.ts` gates, two `desktop-host`, one `css-contract` hue gate).

### The name-level comparison, and its honest limit

The deleted set below is derived from the deletion list plus each task's per-file counts, **not
from a suite run on `main`.** No main run was made. So "0 failures on the branch" is exactly that,
and is not a name-level diff against main.

**23 CLI test files deleted** (200 → 179, with 2 added):

`attend-loop` · `branch-root-working-claim` · `codex-app-server` · `dispatch` · `mention-hire` ·
`notebook-birth` · `notebooks` · `runners-config` · `sessions-state` · `sessions-verb` ·
`staff-hire` · `staff-records` · `staff-verb` · `wake-context` · `watch-butler-restart` ·
`watch-decide` · `watch-dispatch` · `watch-leave` · `watch-queue` · `watch-resume` · `watch-seen` ·
`watch-verb` · `watch-writability`

**Added:** `hire.test.ts` (renamed from `mention-hire`), `wake-file.test.ts` (renamed from
`wake-context`; re-pointed rather than deleted, because `wakeContextFromFile` survives and is a
documented argument of `answer`).

Outside the CLI: `tools/butler/test/staff-route.test.ts`, `.shell/staff.test.ts`,
`zoom/staff-level.test.ts`, and three e2e scenes (`shell-staff`, `shell-zoom-staff`,
`mention-hire`).

### The tmp-dir allowlist

`scripts/tmp-dir-allowlist.json`: **161 → 148 entries, net −13** (15 removed, 2 added as renames).
Every task that deleted a test file derived its edits by re-running `tmp-dir-gate.test.ts`'s own
`callersNow()` logic rather than trusting the plan's list.

## E2E — what ran and what did not

- **Ran:** `shell-zoom-page.e2e.ts` 69/69 green (the disc surface, at Task 7); the full
  `--project=newsprint` suite twice at Task 6 — once on the branch, once on a detached baseline
  worktree — compared **by test title** because line numbers shifted: 5 failing names left, **0
  new**.
- **Never run in this slice:** `--project=view-dom`, `view-dom-webkit`, `newsprint-webkit`.
- **No e2e has run since Task 7.** Tasks 8, 9, 10 and the documentation sweep are unverified there.
  Tasks 8 and 10 touch no browser surface; Task 9 touches `AGENTS.md` and `bootstrap.ts`; the
  sweep touches READMEs and a demo script. Low risk, but unmeasured, and said so here rather than
  implied away.

## The vocabulary sweep — touched, and deliberately not

Retired vocabulary: `runners.json`, `resumeArgv`, `sessionIdField`, `staff`, and
`attend`/`watch`/`staff`/`sessions` as verbs.

**Corrected (living documents):** `tools/zettel-cli/src/help.ts` — including an **eighteen-line
block inside `serve`'s help documenting runner configuration** (argv with a `{prompt}` token,
`timeoutMs`, `resumeWithinMs`, `sessionIdField`, `machine.repos/egress`, worked Claude and Codex
examples), false since Task 4 and missed because it sits inside a verb nobody was retiring ·
`AGENTS.md` (Task 9) · `tools/butler/README.md` · `apps/desktop/README.md` ·
`deploy/demo/README.md`, and with it `deploy/demo/prepare-demo.mjs`, whose `--staff` flag the
runsheet documents (now `--agent`; verified with `node --check` and by running the usage line).

**Clean afterwards:** zero occurrences in `help.ts`, both `AGENTS.md` copies, `docs/structured-mcp.md`
and every README.

**Deliberately NOT touched:** dated specs, plans and receipts under `docs/superpowers/`, and older
receipts under `receipts/`. They are the record of what was true when they were written. Retirement
comments added by Tasks 1–7 also keep the word deliberately — retirement-by-name is the doctrine.

## Julian's, named not made

- **`CLAUDE.md:55–60`** still says a held seat makes `zettel watch`'s dispatch rule "stand down and
  *not* spawn anyone". There is no watcher and nothing spawns, so the sentence is false. It is his
  file.
- **Row 180 predicted two other moot rules** — "runner argv is the enforcement boundary" and "no
  browser-editable runner config without the native hire door". **Neither is in `CLAUDE.md`**, on
  this branch or on `main`. Row 180 was wrong about where they live; the paragraph above is what
  actually needs his hand.
- **The desktop 0.17.0 bump is the operator's judgement, not his instruction.** The CLI minor is
  required by the repo's own rule (four verbs to unlearn). The desktop minor follows the same test
  — the Hire command is gone — but it pre-empts a release decision and is cheap to reverse.

## Decisions taken during the slice, with their cost

- **Grant-at-send from the margin is gone**, and it is in the changelog. Task 3 emptied
  `serve-verb.ts`'s `records: staffRecords(shelf.docs)` to `records: []`; `margin.ts:284` finds the
  current record in that array to learn `founder`/`granted`/`revoked`. Julian ruled on 2026-09-29
  to let it go rather than restore it, since the `@` menu is the grant door and demonstrably works.
  **Row 180 never asked for this**; it fell out of a deletion, and the review that approved Task 3
  did not catch it.
- **The memory abstraction retires in full** (Julian, 2026-09-28): `zettel_wait` no longer carries
  a notebook, and the hire founds none. Notebook records are untouched and remain ordinary records.
- **`mention-hire.ts` became the hire door** under Task 2 and is renamed `hire.ts`. Two of row
  180's eleven named modules were live and were **not** deleted.

## Follow-ups this slice created and did not take

- **`margin.ts`'s staff reading is now dead weight** — it polls `/.well-known/zettel/staff` on a
  timer to compute something permanently empty. Wants a row.
- **`positionLike` is a verbatim third copy** across `serve-verb.ts:139` and `wake-file.ts:24`, and
  `threadTouched` duplicates `wakeContextFromFile`'s whole thread walk. A shared export kills the
  drift.
- **Newly dead, reported not deleted:** `lifecycle-log.ts` entire; `markWorking` in
  `interaction-state.ts` (no caller); `postTimeout`/`AGENT_TIMEOUT_RECEIPT`, still wired to
  `createAgentSupervisor`'s `onTimeout` and unreachable — these go with the supervisor, whose fate
  is undecided. `tools/butler/src/agent-supervisor.ts` **is still reachable** and was not touched.
- **`sync-tracer.test.ts`** — board row 182.

## The plan was wrong about the code ~30 times

Counted per task: 3, 2, 6, 3, 2, 3, 3, 5, 9, 7. **Every one was found by a task implementer or by a
later re-check — none by the self-review run when the plan was written.** Three are worth carrying:

1. **A deletion is most dangerous where a general capability is housed inside the thing being
   retired.** `records` was not staff data; it merely lived in the staff reader. That is how
   grant-at-send died unnoticed.
2. **An instruction to re-derive survives a wrong list; a list alone does not.** Every time a task
   said "derive this from the file" the implementer caught an error in the list beside it.
3. **A gate that cannot discriminate is worse than no gate.** Four appeared in this slice: a test
   location where the stranger gate was off; a hire-retry test whose briefings all lacked the
   whitespace that triggers the bug; a "nothing spawned" assertion that passes when no
   `runners.json` exists; and a grep exit-condition that contradicted the test above it. The
   whitespace one shipped a real defect (`7d861662`) that the suite could not see.
