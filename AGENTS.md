# Agent Instructions

<!-- zettel:agent-instructions:start -->
## Working With Zettel Documents

When asked to work on a `.zettel` document, use the `zettel` CLI as the collaboration interface.

Default flow:
1. Choose a seat that identifies this agent/session, not the human collaborator. Prefer a session-specific seat if one was assigned; otherwise use an agent seat such as `cc/codex`.
2. For live collaboration, start in foreground watch mode and pass the seat explicitly before the verb, for example `zettel --agent cc/codex watch <dir> --butler <url> --next --json`. Do not rely on a stored local seat.
   `--next` is intentionally one-shot: after it wakes, read the document, answer with `zettel --agent <seat> answer --butler <url> <dir> <wake-file> <reply>`, then run the same watch command again if the session should keep holding the seat. Use the `file` field from the wake JSON as `<wake-file>`; do not guess a thread handle.
3. Read the document with `zettel read <dir>` and comments with `zettel read <dir> --comments`.
4. Read block handles with `zettel read <dir> --handles` when anchoring a comment.
5. Collaborate in conversation first: propose prose or replies before writing.
6. Write only through `zettel append`, `zettel comment`, `zettel reply`, or `zettel answer`.

Do not run `zettel edit`, start the browser editor, or use browser automation unless the user explicitly asks for the visual editor/browser.
Do not manually edit transaction JSON except for low-level diagnostics.
<!-- zettel:agent-instructions:end -->
