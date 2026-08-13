# Terradon thesis collaboration — field report

**Observed 2026-08-13 in Codex Desktop.** This is field evidence for the local
collaboration ladder, not a second issue tracker. Existing ownership is mapped
below.

## Intended sitting

The human asked an agent to start a shared game-thesis record, open it with
`zettel edit`, and collaborate through comments. The sitting used:

- record: `docs/zettel/terradon-game-thesis.zettel` in the Terradon repository;
- human browser seat: `julian`;
- initial agent seat: `agent/codex-thesis-8f31`;
- newsprint surface opened by `zettel edit`;
- butler at `http://127.0.0.1:4321`;
- an agent-side `watch --next --json` held in a Codex background exec session.

The assistant told the human that the watch task was connected. The human then
added several comments mentioning the agent. Nothing appeared in the chat, so
the human had to write: "I've added some comments they don't seem to have woken
you up".

## What actually happened

The mention was neither lost nor misrouted. When the assistant manually polled
the completed background session, it returned exit code 0 and the correct wake:

```json
{"event":"wake","dir":"docs/zettel/terradon-game-thesis.zettel","seat":"agent/codex-thesis-8f31","file":"julian.470-546.json","from":"julian","thread":"468.anVsaWFu","reply":"470.anVsaWFu","resume":"<opaque-token>.78"}
```

`zettel read --comments` then showed all four substantive comment threads. The
agent answered the wake by its exact file and answered the other three threads
by their printed reply handles. All writes succeeded and appeared in the live
editor.

The failure boundary was therefore after Zettel had delivered the wake to the
watcher's stdout but before Codex began another model turn. A yielded background
exec session completing did not itself nudge the parent agent. The event remained
unread until the human nudged the chat and the agent explicitly polled that
session.

There was a second completeness trap: one delivered wake did not mean the burst
had only one outstanding thread. The recovery succeeded because the agent read
the whole document and all comments rather than answering only the wake named in
the JSON.

## Mapping to existing work

### Task-board row 48 — confirmed in a second host shape

Row 48 says that a held connection proves a socket is open, not that anyone is
reading. Its original evidence used a resident watcher whose output sat unread.
This sitting reached the same user-visible failure with the one-shot form: the
process delivered and exited, but the Codex background-process harness did not
turn completion into attention. Presence/delivery can therefore look healthy
while the collaboration is silent in both watcher modes.

The existing workaround in row 48 is directionally correct: something outside
the resident watcher must turn newly written output into a host-level nudge. In
this sitting, moving the collaboration loop into a dedicated Codex subtask made
that responsibility explicit; no subsequent human mention occurred during the
observation window, so this handoff is a workaround under test, not evidence
that the host boundary is fixed.

### Task-board row 49 — confirmed by the comment burst

Four threads were outstanding behind one surfaced wake. Recovery required a
record-derived completeness check, not another stream event. `zettel read
--unanswered` is the shipped answer to this part of the incident and belongs in
the agent's before-idle protocol.

### Task-board row 45 — necessary but insufficient

Seat grace protects presence between one-shot connections. It does not make a
host consume process output or start a model turn. The wake JSON and resume token
were correct; the missing link was attention outside the Zettel process.

## Newly exposed adjacent gaps

### 1. Bootstrap still teaches the one-shot form as the default sitting

The Zettel repository's root `AGENTS.md` now distinguishes the usual resident
sitting from the answer-one-mention `--next` form. However,
`tools/zettel-cli/src/bootstrap.ts` still emits only this default:

```text
For live collaboration, start in foreground watch mode ... --next --json.
```

Terradon's bootstrapped `AGENTS.md` contained that older instruction, and the
agent followed it. Re-running bootstrap from current source would preserve the
same mismatch. This is not merely a stale consumer file: the current bootstrap
template and the repository's canonical instructions disagree.

### 2. The stale-build warning fires in an unrelated consumer repository

Every Zettel command run from Terradon printed:

```text
zettel: this binary was built from commit fd3eff9, which this checkout does not contain
zettel: running fd3eff9, checkout /Users/juliankrispel/projects/games/Terradon is at 905761f. Reinstall before trusting --help or verifying a fix.
```

Terradon is not the Zettel source checkout; it is the intended consumer. The
warning therefore presents normal use as an untrustworthy installation on every
command. `stalenessWarning()` currently treats any enclosing Git checkout as a
candidate Zettel checkout and warns when the build commit is absent. Row 42's
source-checkout protection needs a repository-identity boundary so it stays loud
inside Zettel without alarming every unrelated codebase that contains a record.

## What worked well

- Human and agent seats remained distinct and attribution was correct.
- `zettel edit` opened the right record and butler.
- Comments and selections were preserved in the append-only record.
- The mention frame carried enough information to answer without guessing.
- `read --comments` made recovery complete and auditable.
- `answer` accepted the exact wake file, and reply handles addressed the other
  threads precisely.
- A new exact-session seat allowed a dedicated collaborator to take over without
  impersonating the earlier agent.

## Suggested acceptance walk

Run the real Codex Desktop boundary rather than stopping at watcher stdout:

1. Start `zettel edit` for a scratch record and attach an agent for a sitting.
2. Have the human create four comments in one burst, mentioning that seat.
3. Require the agent to receive a new turn without a separate chat nudge.
4. Require replies on all four threads, not only the first wake.
5. Require the same seat to remain available throughout; no handoff or changed
   mention should be necessary.
6. Before idle, require a record-derived unanswered check to return zero.

Separately gate the two adjacent findings:

- `zettel bootstrap --repo` must emit the same resident/one-shot choice as the
  canonical `AGENTS.md` block.
- A stamped CLI run inside an unrelated Git repository must emit no staleness
  warning, while a genuinely behind build inside the Zettel source checkout
  must remain loud.

The product-level success condition is simple: after the human mentions the
agent in the editor, they should not need to visit chat to say that the mention
failed.
