# Agent Instructions

<!-- zettel:agent-instructions:start -->
## Working With Zettel Documents

When asked to work on a `.zettel` document, use the `zettel` CLI as the collaboration interface.

Default flow:
1. Read the document with `zettel read <dir>`.
2. Read comments with `zettel read <dir> --comments`.
3. Read block handles with `zettel read <dir> --handles` when anchoring a comment.
4. Choose a seat that identifies this agent/session, not the human collaborator. Prefer a session-specific seat if one was assigned; otherwise use an agent seat such as `cc/codex`. Pass it explicitly before the verb, for example `zettel --agent cc/codex watch <dir> --butler <url>`; do not rely on a stored local seat.
5. Collaborate in conversation first: propose prose or replies before writing.
6. Write only through `zettel append`, `zettel comment`, or `zettel reply`.

Do not run `zettel edit`, start the browser editor, or use browser automation unless the user explicitly asks for the visual editor/browser.
Do not manually edit transaction JSON except for low-level diagnostics.
<!-- zettel:agent-instructions:end -->
