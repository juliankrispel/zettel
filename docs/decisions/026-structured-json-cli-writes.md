# ADR 026 — Structured JSON as the canonical CLI write path

- **Status:** Proposed — the owner has asked the question; no implementation is authorised by this ADR
- **Date:** 2026-08-08
- **Relates to:** [ADR 015](015-doc-serialization-format.md) (canonical JSON at the document boundary),
  [ADR 024](024-names-at-the-boundaries.md) (handles, never offsets, across CLI boundaries),
  [`read --handles --json`](../superpowers/specs/2026-08-04-cli-agent-ergonomics-design.md), and
  [the reply block-type design](../superpowers/specs/2026-08-07-reply-block-types-design.md)
  (measured Markdown mangling and block-type loss).

## Question

Should structured JSON become the CLI's canonical write language: symmetric with
`read --handles --json`, using the same block-object shape, with handles for addressing and parent
relationships, while Markdown remains entry sugar for convenient prose authoring?

This ADR does not yet answer that question. It records the evidence that should decide it and prevents
an attractive local parser extension from becoming an accidental second canonical write model.

## Evidence

### Two existing losses in the reply write path

The reply block-type investigation measured two cases where Markdown-shaped input did not preserve the
author's structure:

1. Two list lines, `- one\n- two`, were stored as the single paragraph `- one - two`. Distinct blocks
   were mangled into one line.
2. `> quoted line` was stored as literal paragraph text rather than as a blockquote. The characters
   survived but the block type did not.

The measurements, controls, and wire probes are recorded in the
[reply block-type design](../superpowers/specs/2026-08-07-reply-block-types-design.md#3-evidence).

### Finding: a list-item continuation became `ol → p → ol`

The live record [`docs/e2e-demo-plan.zettel`](../e2e-demo-plan.zettel) contained a six-step demo flow.
Each intended item had a title followed by an explanatory paragraph. Newsprint displayed every step as
`1` with the repeating DOM shape `ol → p → ol` instead of one ordered list.

The diagnosis ranked three falsifiable causes before probing:

1. **The record already contained alternating list containers and root paragraphs.** If true,
   `read --handles --json` would show a separate `ordered-list` for every title and no parent relation
   from the explanation to its item.
2. **Markdown import lost the intended continuation relationship.** If true, the original transaction
   would already contain root paragraph markers rather than a renderer later flattening valid structure.
3. **Projection or Newsprint split a valid list.** If true, all six items would share one ordered-list
   parent in the record while only the rendered DOM was fragmented.

The first two predictions were confirmed and the third was refuted:

- `zettel read docs/e2e-demo-plan.zettel --handles --json` showed six separate `ordered-list` blocks,
  each holding one title item, alternating with six root `paragraph` blocks.
- The originating append transaction already carried exactly that marker structure.
- `@zettel/markdown`'s list parser consumes consecutive list-marker lines and currently constructs only
  nested lists as item children; it has no grammar for a continuation paragraph inside an item.
- Newsprint therefore rendered the record faithfully. This was not a CSS or DOM-list bug.

The document alone was repaired on 2026-08-08: each title and explanation was recombined into one item.
The verification reading contains exactly one `ordered-list`, six `list-item` blocks, and zero root
paragraphs between them. No parser or application code changed; the original malformed transactions and
the corrective tombstones remain in the record's history.

### Why this finding changes the next move

Adding Markdown continuation indentation now would solve one spelling of one relationship. A structured
write path would spell the same relationship directly as a parent handle in a block object, without an
indentation heuristic. If structured JSON becomes canonical, implementing the continuation grammar first
would build and maintain a second structural authoring model immediately before demoting it to entry sugar.

The parser gap is therefore evidence for this ADR, not scheduled parser work. Revisit continuation
parsing only after this decision, either as deliberate Markdown sugar over the structured path or because
the JSON proposal is rejected.

## Direction under consideration

- A structured read and write share one documented block-object vocabulary.
- Existing blocks are addressed by stable handles; parent relationships name parent handles.
- Writes refuse unresolved handles or invalid object shapes rather than guessing.
- Markdown remains a convenient input surface, translated into those objects, but is not the sole or
  canonical way to express document structure.

Exact verbs, batching semantics, creation references, mark representation, and compatibility with the
current `append`/`revise` commands remain undecided. They belong to the decision, not to this evidence
capture.
