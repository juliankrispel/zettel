# Agent Instructions

<!-- zettel:agent-instructions:start -->
## Working With Zettel Documents

When asked to work on a `.zettel` document, use the `zettel` CLI as the collaboration interface.

Default flow:
1. Read the document with `zettel read <dir>`.
2. Read comments with `zettel read <dir> --comments`.
3. Read block handles with `zettel read <dir> --handles` when anchoring a comment.
4. Collaborate in conversation first: propose prose or replies before writing.
5. Write only through `zettel append`, `zettel comment`, or `zettel reply`.

Do not run `zettel edit`, start the browser editor, or use browser automation unless the user explicitly asks for the visual editor/browser.
Do not manually edit transaction JSON except for low-level diagnostics.
<!-- zettel:agent-instructions:end -->
