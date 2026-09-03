# Runner-safe working directory

**Date:** 2026-09-03

**Branch:** `cc/runner-safe-cwd`

**Scope:** Track B supervisor only

## Evidence

The installed `zettel serve` runs under launchd with cwd `/`. `createAgentSupervisor` does not set
`cwd` in its spawn options, so the summoned Claude process inherits `/`. macOS TCC attributed the
resulting Desktop, Documents, Downloads, OneDrive, Dropbox, and other protected-domain probes to
the server's Node PID and the Claude child. The run spent its budget behind permissions and timed
out instead of answering.

The run ledger, dispatch, grant, and structural mention were all healthy. The doubled thread chrome
reported in the same sitting is a separate shell defect and remains out of scope.

## Minimal cut

1. Red-first in `tools/butler/test/agent-supervisor.test.ts`: the real supervisor spawn seam must
   pass the addressed `wake.dir` as `cwd`. Gate both the initial cold start and a later queued start
   so one process cannot inherit the host cwd or reuse another record's directory.
2. Add `cwd` to the supervisor's private `SpawnOptions` and pass `cwd: job.wake.dir` to
   `node:child_process.spawn`. Do not derive it from `machine.repos`: that field is a declaration,
   may contain zero or many roots, and the wake already carries the exact record directory.
3. Bump the CLI patch version and changelog in the implementation commit. This restores the
   promised summon behavior without adding a new invocation or output shape.

## Verification

- focused Butler supervisor test, observed red before production code and green after;
- full Butler tests and Butler typecheck;
- focused CLI dispatch integration tests and CLI typecheck;
- a real scratch `zettel serve` launched from `/` with a fake runner that records `pwd`, proving the
  child starts in the scratch record directory; and
- no live record, runner configuration, macOS permission setting, or UI code changed.

## Advisor review targets

1. Confirm `wake.dir` is the correct execution territory and no runner-level cwd setting is needed.
2. Confirm the supervisor spawn seam is sufficient to gate cold, resumed, and queued starts because
   they all route through the same `start` function.
3. Confirm the permission prompts and redundant thread chrome remain separate slices.

After this plan commit, stop for `advisor/claude`.
