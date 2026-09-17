# Structured MCP editing

MCP now accepts Colophon JSON blocks for document content, comments, posts, replies and
reply edits. Structured reads return handles, formatting spans, parent relationships and
a saved reading token. Existing Markdown inputs remain explicit compatibility paths.

`zettel_edit` applies literal text changes or inline marks to named body ranges. It shares
the CLI's snapshot addressing and stale checks, refuses ambiguous and overlapping edits,
and writes a batch atomically. Recorded request identities prevent retries from duplicating
multi-edit insertions. Losing formatting claims refuse before any durable write.

`zettel_wrap` creates a collapsible around consecutive siblings without replacing their
text or handles. The test retains an existing comment's anchor through the wrap.

Snapshot clocks now include signed and sealed transactions. Previously the unsigned-only
parser omitted them, producing readings that could not reconstruct for MCP editing.

## Verification

- 237 CLI/MCP checks passed, including signed and encrypted writes, concurrent edits, retries,
  block validation, attachments, deleted targets and Unicode boundaries.
- 60 collaboration/reply/mention checks passed.
- 27 handle/bootstrap gates passed.
- All four TypeScript projects and the CLI/editor bundle build passed.

Targeted ranges currently address body blocks; replies retain their whole-reply edit semantics.
Replies remain flat and do not support collapsibles. The body JSON input does not yet author
attachment or table islands. No existing record was rewritten and no release was published.
