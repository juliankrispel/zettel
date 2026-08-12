# Acceptance runsheet — row 39, `zettel edit` holds its own butler

For Julian. This is the hand walk from `task-5-brief.md` Step 2 / the design spec's
"Acceptance" section, written up as a runsheet rather than run by the agent — it needs three
terminals and a human watching the timing, which an agent session can't stand in for.

**Where:** all three terminals `cd` into the worktree that has the fix —
`/Users/juliankrispel/projects/zettel/.worktrees/edit-holds-its-butler` (branch
`claude/edit-holds-its-butler`, not `main` — `main` does not have this fix yet). Commands below
assume that cwd.

**What this proves:** the row's own founding reproduction — a butler with a short idle fuse,
reused by `zettel edit` — used to let the page load and then go dead a few seconds later with no
message. The fix should make the connection outlive the countdown, and make every way the butler
can die afterward loud rather than silent.

---

## Terminal 1 — create the record

```bash
rm -rf /tmp/edit-accept.zettel   # only if a stale one exists from a previous run
pnpm --filter zettel exec node --import tsx src/index.ts init /tmp/edit-accept.zettel
```

**Look for:** a line confirming the record was created (`base.json` and `txns/` under
`/tmp/edit-accept.zettel`). Exits back to the prompt — `init` does not stay running.

**Wrong looks like:** an error about an existing directory (stale record from a prior run — the
`rm -rf` above should have caught this, since this is a disposable acceptance fixture, not a
real collaboration record) or a `base.json` already present.

---

## Terminal 1 — start a butler by hand, with a short idle fuse

Same terminal, right after `init` returns:

```bash
pnpm --filter @zettel-tools/butler exec node src/index.ts /tmp/edit-accept.zettel 14399 --idle-exit 3
```

This is the row's own reproduction setup: a butler that will exit 3 seconds after its last
client leaves — short enough to observe in a terminal, not the 120s production default
`zettel edit` would normally pass.

**Look for:** a line naming the bound port (`...on http://127.0.0.1:14399` or similar), and the
process staying in the foreground (it does not return to a prompt — that is correct, it is a
server). Leave this terminal open and visible for the rest of the walk.

**Wrong looks like:** the process exiting immediately, or a port-in-use error (something else is
already on 14399 — pick a different port on both this command and the record path is unaffected).

---

## Terminal 2 — `zettel edit` against the same record, and immediately reuses the butler

```bash
ZETTEL_NO_BROWSER=1 pnpm --filter zettel exec node --import tsx src/index.ts edit /tmp/edit-accept.zettel --port 0 --butler-port 0
```

`--port 0 --butler-port 0` asks for any free port on the surface side; butler reuse is decided by
the record's lock file, not by `--butler-port`, so this still finds and reuses the terminal-1
butler on 14399. `ZETTEL_NO_BROWSER=1` suppresses the real browser tab — this is a headless check
of the same mechanism a browser would use.

**Look for, in order:**
1. A `butler  : http://127.0.0.1:14399 (reusing running butler, pid N, started ...)` line — the
   parenthetical is the tell that this is the reuse path, not a freshly spawned butler.
2. A `surface : http://127.0.0.1:<port>/...` line.
3. `browser : suppressed (--no-browser / ZETTEL_NO_BROWSER)`.
4. The process stays in the foreground (does not return to a prompt) — `zettel edit` runs until
   Ctrl+C.

**Wrong looks like:** the reuse line naming a different port than 14399 (butler reuse failed to
find terminal 1's butler — check the record path is byte-identical in both terminals); or the
process throwing and exiting instead of reaching the banner (a hold failure — read the thrown
message, it should name a pid, a port, and a reason, never go quiet).

---

## The wait — the actual regression check

**Do nothing in either terminal for at least 60 seconds** (well past the 3s idle fuse from
terminal 1, by a wide margin — the point is to confirm the butler does NOT exit just because its
countdown would otherwise have run out).

**Look for:** terminal 1's butler process is still running, unchanged, no exit line. This is the
core of what row 39 fixes: before the fix, the butler would idle-exit ~3 seconds after `edit`
reused it (nothing in `edit`'s own connection had reset the countdown), and terminal 2 would keep
printing a URL to a butler that no longer existed. After the fix, `edit`'s hold counts as a
client, so the countdown never reaches zero while `edit` is running.

**Wrong looks like:** terminal 1 prints an idle-exit line and its process ends within the 60s
wait, while terminal 2's banner is still showing "reusing running butler" as if nothing happened
— that is the original defect, unfixed.

---

## Terminal 2 — Ctrl+C, and confirm the butler notices

In terminal 2, press **Ctrl+C**.

**Look for, in terminal 2:** the process exits (returns to the prompt).

**Look for, in terminal 1, about 3 seconds later (not instantly):** the butler prints its own
idle-exit line and exits 0, returning terminal 1 to the prompt. The ~3s delay (not instant) is
the tell that this is a real countdown resuming, not `edit`'s Ctrl+C directly killing the butler —
`edit` never had authority to kill a butler it did not spawn, and shouldn't now either.

**Wrong looks like:** terminal 1's butler exits instantly when terminal 2 is Ctrl+C'd (wrong
mechanism — would mean `edit` is reaching in and killing a butler it only reused, which the
design explicitly forbids); or terminal 1 never exits at all (the release on Ctrl+C didn't reach
the butler — the hold leaked).

---

## Terminal 3 — the third scenario: kill the butler out from under a live `edit`

Restart the setup for this last check (terminal 1's butler already exited in the previous step):

**Terminal 1**, again:
```bash
pnpm --filter @zettel-tools/butler exec node src/index.ts /tmp/edit-accept.zettel 14399 --idle-exit 3
```

**Terminal 2**, again:
```bash
ZETTEL_NO_BROWSER=1 pnpm --filter zettel exec node --import tsx src/index.ts edit /tmp/edit-accept.zettel --port 0 --butler-port 0
```

Wait for terminal 2's banner (the "reusing running butler" line) to appear, same as before —
this time confirming `edit` has ALREADY opened its surface and printed success before terminal 1
is touched.

**Terminal 3** — once the banner is showing, find and kill terminal 1's butler process directly:

```bash
lsof -ti tcp:14399 | xargs kill -9
```

(`lsof -ti tcp:14399` finds the pid bound to that port; if it returns nothing, use the pid
terminal 2's banner printed instead — `kill -9 <pid>`.)

**Look for, in terminal 2:** a line on stderr naming the loss — something like `the butler on
http://127.0.0.1:14399 is gone (...)`, naming both the port and the record path
(`/tmp/edit-accept.zettel`), followed by a rerun instruction (`Ctrl+C and run 'zettel edit ...'
again`). Terminal 2's process itself **keeps running** after printing this — it does not exit on
its own, and the surface stays up (the design deliberately does not tear down an open editor tab
over this).

**Wrong looks like:** terminal 2 goes quiet — the banner was the last thing it ever prints, and
nothing on screen tells a human the butler is gone. That silence is the exact defect (the "one
absence in this family with no message") row 39 exists to close.

---

## Cleanup

```bash
# Ctrl+C terminal 2 if still running
# terminal 1's butler should already be dead from the kill -9 above; confirm with:
lsof -ti tcp:14399   # should print nothing
rm -rf /tmp/edit-accept.zettel   # disposable acceptance fixture, not a real record
```

---

## Summary of what a fully green walk looks like

1. `init` creates the record, exits.
2. Hand-started butler on 14399 with a 3s idle fuse stays in the foreground.
3. `zettel edit` reuses it (banner names port 14399 and "reusing running butler"), stays in the
   foreground.
4. **60+ seconds pass — the butler in terminal 1 does not exit.** (The row's own regression, and
   the one line item that matters most.)
5. Ctrl+C in terminal 2 → terminal 2 exits immediately; terminal 1's butler exits ~3s later
   (not instantly), on its own countdown.
6. Restart both; once `edit`'s banner is showing, `kill -9` terminal 1's butler from terminal 3 →
   terminal 2 prints a named loss (port + record path + rerun instruction) on stderr and keeps
   running rather than going silent.

Any deviation from the "look for" in a given step is a regression against this row's own design
(`docs/superpowers/specs/2026-08-11-edit-holds-its-butler-design.md`) and worth filing before
merging this branch.
