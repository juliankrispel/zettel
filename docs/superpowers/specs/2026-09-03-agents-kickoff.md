# Kickoff — agents: summoned, never resident

*2026-09-03, advisor/claude, from the design sessions with Julian. Three tracks that barely
touch; each slice's spec or plan comes back to the advisor before code. The companion design
record `docs/agents-as-records.zettel` (to be written under the advisor's seat) carries the
philosophy; this kickoff carries the build.*

## The doctrine, fixed

- **Nothing watches.** Sessions are spawned by a mention landing or a human act; resident
  watchers are dead (the `watch` verb is a retirement candidate; the watcher-brief button is
  already ruled out, audit W3).
- **An agent is a seat you can revoke, a brief you edit, a notebook it edits, and a runner
  entry.** Sessions are disposable; identity is records. No session-minted seats, ever again.
- **Membership ≠ addressability (audit W7).** The mention menu offers only seats a delivery
  mechanism stands behind, and says which promise: "answers in minutes" (runner) or "sees it
  next time they read" (human). Ghost seats are never offered; their testimony stays.
- **Everything the human types is testimony first, delivery second.** The agent answers only in
  the record. Warm delivery is an optimization of cold, never a different channel.
- **Presence is never written.** Working-state verbs are earned at the butler's door (the last
  actual read/write), never self-claimed; they vanish when the process exits.

## Track M — model (first domino)

1. **Record-scoped threads.** A thread whose scope is the record: same island type, a new honest
   anchor scope — never a fake anchor to block one. Renders with no "on '…'" line; joins
   `unansweredFor` (a record-scoped thread mentioning the viewer is involved by construction —
   gate that against the band). Retract/resolve semantics identical to anchored threads.
2. Suggested edits continue as specced/amended (in flight) — builders are surface-agnostic.

## Track B — butler

1. **The probe, before opinions harden**: time real `claude -p` cold spawns with the MCP config
   against a small and a large record — boot→first tool call→brief read→first useful write; the
   same resumed. Four numbers decide how badly conversation needs the warm hold.
2. **The supervisor.** Runner entries in XDG config (argv arrays only, grammar-validated, never
   `sh -c`); pid table; timeouts per entry; one session per seat at a time; stdout/stderr to a
   machine-local run log, never a record; a run-ledger line per run (started, exited, code,
   duration). Kill path (SIGTERM) leaves an honest receipt in the thread.
   **Carried forward to the hire form (2026-09-03): the grammar owes a variadic check.** A flag
   that takes a variable-length value swallows every following token up to the next flag —
   including the `{prompt}` substituted last — so the runner starts with no prompt at all and dies
   on `Error: Input must be provided either through stdin or as a prompt argument`. This has now
   bitten twice on the same config (`--add-dir`, then `--allowedTools`), which makes it a pattern
   rather than an accident. Whatever surface writes a runner entry must mechanically require a
   known-variadic flag to be either closed (`--flag=value`) or followed by another flag before
   `{prompt}`. `parseArgv` cannot know which flags are variadic for an arbitrary binary, so this
   belongs to the hire form, which knows the runner it is hiring.
3. **Spawn on mention.** The `onLanded` seam (both producers: door and sync engine) matches a
   landed mention of a runner-backed seat → spawn with envelope {recordId, seat, thread}. The
   session reads brief → notebook → thread through the MCP door; writes its handoff to the
   notebook before exit.
4. **Temperatures — amended by the B1 probe (2026-09-03, adopted by the advisor).** Two, not
   three: cold (fresh) and resumed (`--resume` when the seat has a recent session for this
   thread). THE WARM HOLD IS NOT BUILT — measured medians (7.0s/8.6s cold, 4.5s/5.2s resumed to
   a landed write) fit the promise with no held process; a landed reply resumes or spawns.
   Revisit only if use rejects the resumed tail. The stdin-nudge machinery is struck with it.
5. **The two ledgers, kept apart**: record access is grants (in-model, per record); machine
   access (repos, egress) is the runner entry. The staff surface renders both, stores neither.
   Standing rule: an internet-reaching agent is not granted into sealed records except by
   explicit per-record act.

## Track S — shell ends (built as new-shell margin components)

Compose line ("Write to this document — @ a seat"); the mention menu as promise ledger; the
in-thread working line and its scopes (collapsed row dot, masthead presence, shelf rule 1 copy);
summon sheet only as the first-grant ceremony (everyday summoning is a mention). Staff page
after the first agent works end to end, not before.

## Order across tracks

M1 (record-scoped threads) → B2/B3 (supervisor, spawn-on-mention) → S (compose + working states)
→ staff page. B1 (the probe) runs first and independently. Everything else parallel.

## Out of scope, named

Cloud runners (a cloud agent is just another member host via the relay; the move-keys vs
mint-a-cloud-seat question is Julian's, unruled); cross-host answerability claims (waits for
shared records); notebook regime enforcement under E2EE (pinned: a notebook quoting a sealed
record inherits the regime or the brief forbids quoting — designed in agents-as-records, built
with E2EE); multi-device seats; any relay change.

## Constraints

Worktrees per AGENTS.md; specs and plans to the advisor before code; nothing merged, pushed, or
granted a real seat without Julian's word. First live agent runs against a scratch record, not a
live one, until its brief and the refusals have been eyeballed.
