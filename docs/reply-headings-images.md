# Reply format amendment — 2026-09-10

Julian reversed R-1's heading exclusion and the previous image scope exclusion:
“almost full parity would be good with the exception of nesting, no collapsibles or nested lists”.
Replies gain H1–H3 and images. R-3 stands: the reply body remains a flat sequence, with no
parent/indent structure, nested lists, details disclosures, or comment anchors inside replies.

The canonical kinds are `heading`, `heading-2`, `heading-3`, and `image`. As with existing kinds,
a blockType mark names the kind; raw `reply` and `paragraph` markers still delimit turns and their
continuations. H4–H6 refuse. Existing paragraph/list/code/quote/question/ruling records are unchanged.

An image block contains the same `figure` island the document uses: `props.asset` is a
record-relative `assets/<sha256>.<png|jpg|gif|webp>` path and `props.alt` is accessibility text.
The figure's caption remains its own editable slot, containing flat blocks. The intrinsic island
slots do not introduce reply outline/list nesting. The reply reading exposes `asset`, `alt`, and an
optional `caption` block array; the input door uses spans where the reading uses marks, including
inside captions. New writes and edits remint all island, caption, and mark ids under the writer's
allocator. Image blocks have empty inline text/spans; caption content belongs in the caption slot.

This reuses the island model rather than creating another image representation. Image bytes are
files under `<record>.zettel/assets/`, outside base/transaction JSON. Browser file paste/drop uses
the existing asset upload door. Images loaded from Markdown must already name record assets.
The CLI/MCP checks those files before filing a reply (including every beat of an answer); renderers
show “Image unavailable” when referenced bytes fail to load. Image URLs resolve relative to the
record route, including its zoom/legacy page prefix, which the existing server strips.

Both zoom and the classic margin use marginalia's `blocksToHtml` and attach the same resource-error
handler. The reply composer and saved-turn editor retain figure islands during extraction and
cloning, including captions. Empty-text images count as sendable content.

`zettel read <dir> --comments --json` is a new structural reading: one thread per JSON line, with
reply handles, block kinds, image metadata, and caption blocks. It can include `--show-deleted`;
body handles, marks, Markdown, and scoped reads retain their separate modes.

## Older readers

No transaction opcode or `tv` signing version changes, so old storage readers retain the bytes.
Old reply readers do not understand the new block vocabulary: the previous CLI renderer throws on
an unknown kind, and its HTML renderer can produce `<undefined>` list wrappers. Its reply scan also
fails to advance over figure islands, so later block claims can be misread. There is no honest
old-reader display fallback promised here: upgrade readers and writers to 0.108.0 before using these
kinds. Old records need no migration. An old writer rejects the new kinds on a structured edit.

## Verification boundary

Unit gates cover the second reply, later replies, replay, edit/retraction, heading levels, image
metadata refusal, draft/Send conversion, captions, both readers, missing-image notices, and file
paste. CLI and browser round-trip gates live in `tools/zettel-cli/test/reply-headings-images.test.ts`
and `tools/newsprint/e2e/reply-headings-images.e2e.ts`; they require the controller's unsandboxed run.
