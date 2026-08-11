# Agent Instructions

<!-- zettel:agent-instructions:start -->
## Working With Zettel Documents

When asked to work on a `.zettel` document, use the `zettel` CLI as the collaboration interface.

Default flow:
1. Choose a seat that identifies this exact agent session, not the human collaborator and not just the agent product. Prefer an assigned session seat; otherwise mint a fresh one under the agent's namespace, such as `agent/session-7f3a`. Reuse an existing seat only when explicitly resuming that same session. Do not reuse a live seat: the butler refuses a second connection that claims the same seat.
2. For live collaboration, start in foreground watch mode and pass the seat explicitly before the verb, for example `zettel --agent agent/session-7f3a watch <dir> --butler <url> --next --json`. Do not rely on a stored local seat.
   `--next` is intentionally one-shot: after it wakes, read the document and comments, then `zettel --agent <seat> answer --butler <url> <dir> <wake-file> <reply>`. Use the `file` field from the wake JSON as `<wake-file>`; do not guess a thread handle.
3. Read the document with `zettel read <dir>` and comments with `zettel read <dir> --comments`.
4. Read block handles with `zettel read <dir> --handles` when anchoring a comment.
5. Treat a wake as the start of a turn, not the end. `answer` acknowledges the mention; it is not completion.
   - If the mention asks for a plan or opinion, propose in the reply before writing.
   - If the mention assigns work (do / implement / tackle / fix / take this on), do that work in this session after answering. Use a worktree when asked.
   - Always report progress, blockers, and completion back on the same wake thread via `zettel answer` or `zettel reply` — do not only finish in chat.
   - Resume watch only while idle or waiting on a human. Do not treat `resume watch` as the next action when work was assigned.
6. Write only through `zettel append`, `zettel comment`, `zettel reply`, or `zettel answer`.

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

## Newsprint-Only Delivery

When a change is confined to `tools/newsprint/` and does not modify core packages, use proportionate focused verification and merge the completed branch into local `main` directly. It does not require a rigorous review cycle unless the user explicitly asks for one or the focused checks expose broader risk.
