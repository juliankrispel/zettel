# Agent Instructions

<!-- The block below is what `zettel bootstrap` writes into other repositories. It is mirrored
     verbatim in tools/zettel-cli/src/bootstrap.ts; edit here, then copy it there. A gate in
     tools/zettel-cli/test/bootstrap.test.ts reds while the two disagree. -->

<!-- zettel:agent-instructions:start -->
## Working With Zettel Documents

When asked to work on a `.zettel` document, use the `zettel` CLI as the collaboration interface.

Default flow:
1. Choose a seat that identifies this exact agent session, not the human collaborator and not just the agent product. Prefer an assigned session seat; otherwise mint a fresh one under the agent's namespace, such as `agent/session-7f3a`. Reuse an existing seat only when explicitly resuming that same session. Do not reuse a live seat: the butler refuses a second connection that claims the same seat.
2. For live collaboration, the host must hold the seat. Pass the seat explicitly before the verb; do not rely on a stored local seat.

   **Hosted Codex sitting.** An operator or harness can run the explicit host:

   ```
   zettel --agent agent/session-7f3a attend <dir> --server <origin>
   ```

   `attend` owns a resident watcher, turns wakes into Codex App Server turns, and re-enters Codex until its explicit declaration and the record-derived unanswered count agree. It also reconciles unanswered work already in the record when it starts. Do not run `attend` or `watch` from inside one of those hosted turns: the outer host already holds the seat. Do not pass `--server` to document writes inside the turn; the host owns acknowledgement and live working state.

   **Manually hosted sitting.** When the current session or another harness owns model turns itself, use `watch`. Its two modes are not interchangeable — pick by how long you intend to stay.

   **Staying for the sitting (the usual case for a session working with a human).** Run the RESIDENT form — no `--next` — in the background, and read its output at the top of every turn:

   ```
   zettel --agent agent/session-7f3a watch <dir> --server <origin> --json
   ```

   It holds the seat while it is genuinely ready for work and prints one wake per line as they arrive. Idle time has no limit. A delivered wake starts a 120-second acknowledgement lease: beginning the turn with `answer --server ... <wake-file>` clears it. If nobody answers, the butler removes the seat and stops the watcher rather than letting an unread socket stay green in the roster.

   **Answering exactly one mention and leaving.** Add `--next`. It prints the first wake and exits, which is machine-readable and self-terminating.

   ```
   zettel --agent agent/session-7f3a watch <dir> --server <origin> --next --json
   ```

   **The trade, so you choose it rather than inherit it.** `--next` exits the moment it delivers, but the seat does not vanish with it: the butler parks the claim for a bounded grace window (120s by default), so a plain reconnect within that window — the `resume watch:` command a successful `settle --server` prints, no extra flag needed — lands on the standing park and delivers everything the butler published after that connection closed, anchored on the butler's own watermark. That watermark is a SEND-SIDE guess, so it is honest about one gap: an event written into the socket in the instant it was tearing down counts as heard and is not redelivered. `watch --resume <token>` is the more PRECISE anchor — your own last-seen event rather than the butler's guess — and closes that gap; it is worth threading when your harness can carry it, and not required for the doorbell to work. Past the window the park expires and the seat really is gone, same as before this existed. Grace covers the TURNAROUND — the one model turn between delivering and reconnecting — never assigned work. The resident form is better for minutes-to-hours assignments: it has no idle timeout, and a timely `answer --server` proves the wake reached a session before the work continues. Its lease deliberately stops a watcher whose output nobody reads, so a harness that notices process exit gets a nudge instead of preserving false-green presence.

   Neither `watch` form can make an agent host begin another model turn by itself. The host or adapter that owns the process must turn a wake line (resident) or completed `--next` process into a new turn; watcher uptime and process exit are not interaction. `attend` is Zettel's explicit Codex adapter for that boundary, not a new behavior of `watch`.

   After a wake, read the document and comments, then answer its file. In a manually hosted sitting use `zettel --agent <seat> answer --server <origin> <dir> <wake-file> <reply>`; inside `attend`, omit `--server` because the host owns pickup. Use the `file` field from the wake JSON as `<wake-file>`; do not guess a thread handle.

   `answer` and `reply` print the record-derived interaction state after writing. If unanswered turns remain, keep interacting. When none remain and any assigned work is complete, reported, or explicitly deferred on its thread, a manually hosted session runs `zettel --agent <seat> settle --server <origin> <dir>`; inside `attend`, return the required structured settlement declaration and let the host independently check and clear live state. If you are manually staying, ignore `settle`'s one-shot recipe and keep the resident watcher you already have — restarting a watcher you never stopped just collides with yourself (HTTP 423: the seat is already claimed by a live connection).
3. Read the document with `zettel read <dir>` and comments with `zettel read <dir> --comments`.
4. Read block handles with `zettel read <dir> --handles` when anchoring a comment.
   Handles are copy-paste, everywhere, always — the handle's grain decides what a verb
   acts on, and a verb that cannot take the grain you have refuses by naming the verb
   that can.
5. Treat a wake as the start of a turn, not the end. `answer` acknowledges the mention; it is not completion.
   - If the mention asks for a plan or opinion, propose in the reply before writing.
   - If the mention assigns work (do / implement / tackle / fix / take this on), do that work in this session after answering. Use a worktree when asked.
   - Always report progress, blockers, and completion back on the same wake thread via `zettel answer` or `zettel reply` — do not only finish in chat.
   - Before going idle in a manually hosted sitting, run `zettel --agent <seat> settle --server <origin> <dir>`. Inside `attend`, make the equivalent structured declaration to the host. A nonzero unanswered count means conversational work remains: read `--unanswered` and continue. A zero plus your declaration claims that assigned work is also complete, reported, or deferred; the CLI cannot infer that from prose.
   - Resume watch only while idle or waiting on a human. Do not treat `resume watch` as the next action when work was assigned.
6. Write only through `zettel append`, `zettel comment`, `zettel reply`, or `zettel answer`.
7. A reply is a turn, and a turn is one point. When an answer has depth, send it as several turns rather than one slab: separate the beats with a line of exactly `---` and one `reply`/`answer` invocation files one reply per beat. Each beat gets its own handle, so a human can answer the third point without addressing the other three.

Do not run `zettel edit`, start the browser editor, or use browser automation unless the user explicitly asks for the visual editor/browser.
Do not manually edit transaction JSON except for low-level diagnostics.
<!-- zettel:agent-instructions:end -->

## Records In Git — What A Dirty Tree Means

Transaction files under any `*.zettel/` directory are records, not workspace dirt. They are append-only and immutable once written: they will never be edited, never conflict (filenames are seat plus counter range, unique by construction), and committing them can never break anything.

Rules that follow:

- A dirty tree consisting only of `*.zettel` txn files is **normal**. It is never a reason to worry, block, ask, or clean up.
- Commit record files in their **own commit**, never mixed into a code commit, so code reverts never have to decide what happens to a conversation. A message like `records: docs/margin.zettel (+6 txns)` is enough.
- Never `git add -A` or `git add .` in this repo — stage paths explicitly. Record files may appear at any moment from other live seats, and sweeping them into an unrelated commit misattributes them.
- Never delete, rewrite, or "clean up" txn files. The record is append-only; there is nothing to tidy.

## Version And Changelog — Every User-Visible Change

`tools/zettel-cli` carries a semver in `package.json` and a `CHANGELOG.md` beside it. **A change
anyone could notice bumps the version and gains an entry, in the same commit.**

- **The test is NOVELTY, not visibility.** *Does a reader of the help text have something new to
  learn, or something to unlearn?*
  - **Minor** — yes. A new verb or flag; an existing invocation that now means something
    different; output whose shape a script would have to change for.
  - **Patch** — no. It now does what its help text already said. **Visible bug fixes are patches**,
    as are speed, wording, and refusals that were already documented.
  - **When in doubt, patch.**

  The line is `0.x`, so neither is a compatibility promise. The earlier wording — "minor for
  anything with a visible surface, patch for fixes nobody can see" — had a gap exactly where most
  CLI work lands: **a bug fix whose fix is visible**, which is nearly all of them. On 2026-08-13
  that gap resolved toward minor three times in one day before anyone noticed it was a gap.
  Worked example from that day: `mark --set` was silently failing for some seats, and fixing it
  is a patch — the verb had always claimed to set a mark. It shipped as **0.4.0 because it also
  added a `now holds:` receipt line**, which is new surface. The fix did not earn the minor; the
  new output did. That distinction is the whole point of this rule.
- **No gate can gate this one.** `test/version.test.ts` fails when the newest entry's version is
  not the manifest's, or when that entry has no bullets — but nothing can decide minor-vs-patch
  for you, which is why the tie-breaker above is written down instead of assumed. A bump with no entry
  documents nothing; an entry with no bump ships under the previous version's name.
- **This does not replace the build stamp, and the stamp does not replace this.** `--version`
  prints a commit sha, which cannot be forgotten because it is derived, and answers *which build
  am I running*. The changelog answers *what changed, and does it break me*, which nothing can
  derive. The stamp is what makes a stale install visible; the entry is what makes it actionable.

## Newsprint-Only Delivery

When a change is confined to `tools/newsprint/` and does not modify core packages, use proportionate focused verification and merge the completed branch into local `main` directly. It does not require a rigorous review cycle unless the user explicitly asks for one or the focused checks expose broader risk.

## Worktrees And Branches — Where Main Lives

`main` lives in the primary checkout. Worktrees hold feature branches, never `main` itself.

Rules that follow:

- **Always do repository work in a dedicated worktree.** Before modifying code, documentation, or configuration, create or resume a feature worktree for that exact task. The primary checkout is for coordination and merges, not implementation — this applies even when the primary is already on a feature branch.
- **Never check `main` out into a worktree.** It strands the primary on whatever branch is left over, and it makes every other session's merge impossible without touching your tree. If you need main's content in a worktree, branch from it: `git worktree add .worktrees/<name> -b <branch> main`.
  - One exception, transient by definition: when the primary is legitimately occupied by a live session on another branch, a short-lived worktree on `main` may exist for the duration of landing a commit — created, committed to by explicit paths, and removed in the same sitting. What the rule forbids is main *living* in a worktree; a commit passing through one is fine, a session camping in one is not.
- **Never work uncommitted on `main`, anywhere.** Substantial work always sits on a branch. If you find yourself with dirty files on `main`, run `git switch -c <branch>` where you stand — it is non-destructive and takes your dirty files with it.
- **Never move another session's HEAD.** A worktree with uncommitted changes belongs to a live session; merging, checking out, or resetting inside it — however safe the content — pulls the floor out from under a running task. If their tree blocks you, report the block and wait or route around it; the fix belongs to that session or the owner.
- **Leave the primary on `main` when you finish.** A primary checkout resting on a feature branch is a landmine for the next session that assumes it is standing on main.
- **Symlinked `node_modules` in a fresh worktree resolves into the primary's packages.** Before trusting any test result from a worktree, verify with `realpath` that the workspace packages under test resolve inside the worktree, not the primary. Green from the wrong tree is not green.
