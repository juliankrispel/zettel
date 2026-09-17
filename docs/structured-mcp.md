# Structured editing through MCP

Use Colophon JSON blocks for agent writes. `text` is literal: `**bold**` is four punctuation
characters plus the word, not a formatting instruction. Formatting lives in `spans`.
The existing CLI equivalent for new body content is `zettel append --blocks blocks.json`.

## Read before editing

Call `zettel_read` with `record` and `format: "json"`. The result contains:

- `reading`: the saved snapshot used to address targeted edits.
- `blocks`: body blocks with permanent `handle`, `kind`, `text`, `spans`, and optional `parent`.
- `threads`: conversations, with reply handles and their structured blocks.

`view: "handles"` omits conversations; `view: "comments"` omits body blocks. Inline object
ranges in body readings are read-only: targeted edits can change text on either side, but
cannot cross an object. Spans and edit ranges use UTF-16 offsets, as JavaScript strings do.

## Add blocks

`zettel_append` takes `record`, your introduced and granted `seat`, and `blocks`:

```json
{
  "record": "board",
  "seat": "cc/editor",
  "blocks": [
    { "id": "summary", "kind": "details", "text": "At a glance" },
    {
      "parent": "summary",
      "kind": "paragraph",
      "text": "Review the proposal",
      "spans": [{ "type": "bold", "from": 0, "to": 6 }]
    }
  ]
}
```

An `id` is local to this call. `parent` names an earlier id or a live body block handle.
Use `before` or `after` to place the new blocks beside a known block. Containment is validated
before writing. The tool schema lists accepted body kinds; attachments and tables are not
part of this body-block input yet.

`zettel_post`, `zettel_comment`, `zettel_reply` and `zettel_edit_reply` also accept `blocks`.
Replies use their existing flat block vocabulary: paragraphs, headings, list items, quotes,
code, images and files. They cannot contain collapsibles or nested lists. Mention objects
use `objects: [{"offset": 0, "seat": "cc/editor"}]`; their offsets count text plus earlier
objects. Known `@seat` text is also linked by the existing mention parser. Attachment assets
must already exist in the record. Reply reads return `spans`, just as writes expect.

## Edit within a body block

Call `zettel_edit` with `record`, `seat`, the `reading` token, and an `edits` array:

```json
{
  "reading": "<token from zettel_read>",
  "record": "board",
  "seat": "cc/editor",
  "edits": [
    { "block": "<handle>", "old": "first look", "new": "initial review" }
  ]
}
```

Only the changed characters are replaced. Surrounding text, block identity and formatting
remain in place. Duplicate quoted text refuses with precise span tokens; retry the intended
occurrence with `{"at": "<span>", "new": "...", "expect": "original text"}` and the same reading.

Alternatively address `{"block": "<handle>", "from": 3, "to": 8, "new": "..."}` against that
reading. Equal offsets insert; `new: ""` deletes. An empty block can be filled at `from: 0, to: 0`.

For formatting, replace `new` with `mark`:

```json
{ "block": "<handle>", "old": "proposal", "mark": { "type": "bold" } }
```

Use `remove: true` inside `mark` to remove formatting. Adding a link takes
`{"type": "link", "value": "https://example.com"}`. Supported marks are listed by the schema.
If another seat's formatting claim wins, the whole call refuses instead of claiming success.

Disjoint edits land in one transaction; one invalid edit refuses the whole call. Overlapping
ranges require separate calls and fresh readings. Concurrent text is merged using the saved
positions. `requireFresh: true` refuses changes in a targeted range; for an insertion gap it
currently requires the entire reading to remain current. Deleted targets refuse. Retrying
an already applied text edit writes nothing. Receipts report affected comment anchors.

Targeted range edits currently address body blocks. To edit a reply, use `zettel_edit_reply`
with its `thread`, `reply`, and structured `blocks`; reply edits retain the existing whole-reply
conflict semantics.

## Wrap existing blocks

`zettel_wrap` takes `record`, `seat`, `reading`, a literal `title`, and `blocks` containing
consecutive sibling block handles. It inserts a details container and reparents those blocks.
Their text, handles, formatting and comment anchors survive. A stale reading or incompatible
parent refuses the whole call.

## Compatibility

The explicitly named `markdown` inputs and the legacy `text` inputs on post/comment remain
available for older clients. Never supply them together with `blocks`. New agents should use
structured blocks and `zettel_edit`; `zettel_revise` remains the legacy Markdown replacement.
This update prevents new malformed writes; it does not automatically rewrite existing records.
