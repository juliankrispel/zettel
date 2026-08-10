# The reply format learns block types

**Date:** 2026-08-07
**Status:** design approved (Julian, this session); implementation not started
**Supersedes in effect:** the `REPLY_FEATURES.blocks` cut in `42c65ef`, which this slice re-derives rather than reverses

---

## 1. What is broken

A reply typed as a list reaches the record as the characters `- hello`. That was
root-caused in `0b3d770` as a composer defect and mitigated in `42c65ef` by cutting the
composer's block vocabulary to nothing.

**The mitigation was correct and the diagnosis was too narrow.** The defect is not in the
composer. It is in the reply write path, which has two callers, and the cut only silenced one
of them.

Measured this session against a real record (`zettel reply`, no browser involved):

| input line | stored in the record |
|---|---|
| `- one` / `- two` | `- one - two` — **one paragraph, two items merged** |
| `> quoted line` | `> quoted line` |
| `# a heading` | `# a heading` |
| `plain **bold** here` | `plain bold here` + a real `bold` mark ✅ |

Two findings the composer diagnosis missed:

1. **The CLI has the same defect, and no gate covers it.** The `test.fail()` in
   `composer-vocabulary.e2e.ts` is scoped to the browser. An agent writing markdown blocks
   through `zettel reply` has been getting literal syntax with nothing watching.

2. **Line structure inside a block is destroyed, not just block type.** `- one\n- two` becomes
   `- one - two` — `parseMarkdownToParas`'s `.replace(/\n/g, " ")` (`client-core.ts:296`). This
   is content fidelity, not presentation: two items the author wrote became one line they did
   not. It would be a defect even if replies never rendered a list as a list.

Marks are honest — `**bold**` produced a real `bold` mark op. `REPLY_FEATURES.marks` is backed
by the record. (Verified for `bold`; `italic`/`code`/`link` share the same `parseInline` path
but were not individually exercised.)

---

## 2. Why blocks were absent — the real reason

Not "the reply format is `InlinePara[]`". That is a symptom. Three things stack up:

**The substrate was never the limit.** A thread is a document: one island, one `"body"` slot,
one real `Doc` with ordinary marker and text runs (`comments.ts:411`). A *reply* is not a
document — every reply in a thread, from every author, lives in that one slot as a contiguous
stretch of blocks, and `readReplies` segments them as it walks (`:537`). Replies are a
**delimiter convention over a flat document**.

**The delimiter and the block type are the same field.** `REPLY_FIRST = "reply"` and
`REPLY_CONT = "paragraph"` are `markerType` values — the field that says `heading`,
`list-item`, `blockquote` everywhere else. `opensNewReply` keys its primary arm on
`markerType === "reply"`. So a reply's opening block cannot simply *be* a list item: the
boundary signal would be gone, leaving only "nothing open yet" and "different minting agent" —
and two consecutive replies **by the same author** would fold into one.

**The escape already exists and was not used.** A block's effective type is
`blockType` mark **??** the run's own `markerType` (`editor.ts:110`; `reading-index.ts:96`:
`setBlockType` writes a mark and never touches `markerType`). `opensNewReply` reads raw runs
and never consults marks. So the two meanings separate with machinery that already ships.

---

## 3. Evidence

Every claim below this line was verified, and each gate was falsified in both directions —
green alone proves nothing about whether a test *can* fail.

| claim | result |
|---|---|
| Retyping a reply's opening `markerType` folds two same-agent replies into one | **2 → 1**, single-variable control (`reply` → 2, `list-item` → 1) |
| A `blockType` mark retypes the block and leaves the boundary intact | ✅ in memory |
| …and the assertion is live, not lucky | expecting `blockquote` fails with `expected 'list-item' to be 'blockquote'` |
| …and the mark is targeted, not ambient | the sibling reply reads `undefined` |
| The mark survives serialize → txn file → replay | ✅ via `new Client(agent, base, files())` |
| …and that assertion depends on the mark's txn | withholding it fails with `expected: 'list-item'` |
| Regressions | marginalia 84/84 · collab-proto 112/112 |

Probes, committed with this spec:

- `packages/marginalia/src/reply-blocktype-probe.test.ts` — hazard + escape, in memory
- `tools/collab-proto/test/reply-blocktype-roundtrip.test.ts` — the wire

The round-trip probe is not ceremony. A path-scoped mark op on a nested slot is precisely the
shape where an in-memory/wire divergence hides, and this repo has a recorded gap of exactly
that class (`apply()` run-coalescing provenance). It had to be measured, not reasoned about.

---

## 4. The design

### 4.1 Record layer — `@zettel/marginalia`

`InlinePara` and `ReplyBlock` each gain a `kind`.

`buildReplyRich` mints `markerType` **exactly as it does today** — `reply` for the first block,
`paragraph` for continuations — and additionally emits a `turnInto` mark op for any block whose
kind is not `paragraph`.

Reading resolves `blockTypeAt(slot, markerOffset) ?? "paragraph"`.

Note the fallback is the literal `"paragraph"`, **not** the run's `markerType`. The first
block's raw type is `"reply"`, which is a boundary signal and not a block type; falling back to
it would leak the delimiter into the reading API.

> **The deliberate call.** Every non-paragraph block gets a mark, continuations included —
> even though a continuation's `markerType` could safely be set directly, because
> `opensNewReply` does not fire on it. Two mechanisms for one fact is the shape of the bug this
> slice exists to kill. One resolution path, one mark op per non-paragraph block. The cost is
> an op; the alternative is a second code path that is *usually* equivalent, which is how the
> original defect was written.

`markerType` keeps saying "a reply starts here." The mark says what the block is. The overload
dissolves without minting a new signal, and it lands on Reading-API machinery that was built
expecting mark-space to carry effective type.

**Open implementation detail:** a fenced code block's `lang` already rides as a mark over the
marker (the `blockType`/`parent` mechanism; task-8 report, M2.5). A `code` block in a reply
needs the same treatment. Not a new mechanism — but it is a second mark op on one block and the
builder must emit both.

### 4.2 Tools layer — `client-core`

`parseMarkdownToParas` stops being `split(/\n{2,}/) + parseInline` and uses the real block
parser — **already imported at `client-core.ts:13` and already used by `append`**
(`:564`, `:679`). Each `MdBlock` maps to an `InlinePara` carrying its kind.

This deletes the `- one\n- two` → `- one - two` mangling for both callers as a consequence, not
as a separate fix.

### 4.3 Readers

`turn-editor.ts` and the CLI's `read --comments` renderer learn block kinds. `ReplyBlock.kind`
is the single source both read.

### 4.4 `REPLY_FEATURES` is re-derived, not re-guessed

`REPLY_FEATURES.blocks` becomes a **reading of what the format accepts** rather than a
judgement about what the composer should offer. This closes the circle on the Task 1 error
recorded in `0b3d770`: the feature list was written without checking the record could hold the
result. After this slice, that mistake is not expressible — the accepted set has one
definition, and both the composer's vocabulary and the CLI's refusal derive from it.

---

## 5. Rulings

Julian's, this session. Recorded with rationale so they can be overturned deliberately rather
than drifted past.

### R-1 · The vocabulary: the 2026-08-06 set, now binding

`list-item`, `ordered-list-item`, `task-list-item`, `blockquote`, `code` block.
**No headings. No images.**

The rationale survives promotion from cosmetic to binding: **headings are outline vocabulary,
and a reply with an outline is a document pretending to be a turn — the margin argues, it
doesn't structure.**

**Images are out as scope, not principle.** This annotation is load-bearing: it is what lets
the door reopen without relitigating R-1.

### R-2 · Unaccepted blocks are refused — entirely, loudly, at the write

`refuseTables` is the precedent. Flattening is the documented cause of this slice existing.

Two sharpenings that are part of the ruling, not gloss:

- **The refusal is whole-write, never per-block.** Accepting four blocks and dropping the fifth
  is a silent edit of the author's text — the same sin at finer grain.
- **The message names the offending block and the accepted set.** The author being refused will
  usually be an agent, which can retry correctly if told and cannot if not.

**The composer never reaches this path.** Its vocabulary is features-gated, so unacceptable
blocks are unproducible there. The refusal door exists for the CLI and any future caller.

### R-3 · Flat lists only in v1 — and nested input *refuses*, never flattens

The flat-only boundary obeys R-2. An indented list arriving at `zettel reply` is refused with a
message saying replies take flat lists today. It is not silently unindented — that is the same
sin at smaller scale, and the escape is the same law.

On the composer side this is vocabulary again: **Tab-to-indent is simply not in
`REPLY_FEATURES`** — a declined gesture, honest by absence.

Nesting goes on the follow-up list with an **admission trigger: the first real refusal hit by a
human or an agent in practice.** Not speculation.

---

## 6. The markdown intermediate — declared, not inherited

An earlier ruling on this defect adopted the direction that **the browser, holding a real
`Doc`, splices runs and never serializes down to markdown at all.** This design instead
upgrades the markdown intermediate to a real block parser. The spec must say which it is,
because *the mention-sentinel dance survives exactly as long as the markdown round-trip does*,
and inertia is not a decision.

**A note on the record itself:** that earlier ruling is not written down anywhere I could find —
not in `docs/`, the margin-editor spec or plan, `42c65ef`, `0b3d770`, the task board, or
`.superpowers/sdd/`. It existed only in memory. Recording it here is part of this slice.

### The declaration

**The runs-splice is the end-state. This is stage one.** Markdown-as-*CLI-input* is permanently
correct — agents type markdown, and that is not going away. Markdown-as-*browser-intermediate*
is not correct, and this slice does not make it so.

### Why staging is honest here rather than convenient

Because stage two discards almost none of stage one:

| stage-one work | survives the runs-splice? |
|---|---|
| `kind` on `InlinePara` / `ReplyBlock` | yes — the record shape either way |
| `buildReplyRich` emitting `turnInto` | yes — same builder |
| readers + both renderers | yes |
| block-parsing in `parseMarkdownToParas` | yes — the CLI needs it permanently |
| `markdownOf()` in `composer.ts` | **no — this is what stage two deletes** |

One function's worth of the browser path is throwaway. Everything else is required by both
designs. And stage one fixes the CLI, which the runs-splice alone would not have touched at
all — the caller that has been silently mangling agent replies with no gate.

### What stage one does *not* fix, stated plainly

Upgrading the parser narrows the loss; it does not close the class. Anything markdown cannot
spell still dies in the browser round trip — `fromDoc` already reports exactly this via
`onSkip` (`island-not-exportable`, `no-markdown-spelling`). And the mention sentinel (`U+FFFC`
plus a re-scan of the serialized text) exists *only* because a mention must survive being
turned into characters and back. With a runs-splice a mention is an inline object from the
start: no sentinel, no re-parse, no offset bookkeeping.

**Admission trigger for stage two:** the first reply-composer capability that markdown cannot
spell. The mention sentinel is the standing tell that the debt is live.

---

## 7. Gates

House rules: **red-first**, and **mutation-proof** for the load-bearing ones — delete the
guarded line and the gate must go red *for the right reason*.

- **G-0 · the two probes** (§ 3), committed with this spec. Block everything else.
- **G-1 · a bullet through the CLI reaches the record as a list item.** The defect measured in
  § 1 that has never had a gate. Asserted **at the record**, not at a renderer.
- **G-2 · two same-agent replies stay two after one is retyped.** The boundary regression this
  design's whole mechanism exists to avoid. Mutation: set `markerType` directly instead of
  emitting the mark; must go red.
- **G-3 · `- one\n- two` stores as two list items, not one line.** The fidelity half, separable
  from the block-type half and independently valuable.
- **G-4 · an unaccepted block refuses the WHOLE write** (R-2). Asserted by reading the record
  after the throw and finding it unwritten — a per-block drop passes a "did it throw" test and
  fails this one.
- **G-5 · the refusal message names the offending block and the accepted set** (R-2).
- **G-6 · a nested list refuses** rather than flattening (R-3).
- **G-7 · `composer-vocabulary.e2e.ts` off `test.fail()`.** Playwright reports the unexpected
  pass the day this lands, which is the mechanism `0b3d770` chose deliberately.
- **G-8 · marks still round-trip.** The half that already works; a regression gate, since the
  parser swap touches the path that carries them.

A note on gate placement, from `42c65ef`'s own doctrine entry: **a claim about content is
verified at the record, the only layer with no way to look right by accident.** Every gate above
that concerns stored content asserts there, not at a DOM or a renderer. The original defect
survived a full suite because every test observed a layer where it looked correct.

---

## 8. Follow-ups, named

- **Nesting in replies.** Admission trigger: the first real refusal hit in practice (R-3).
- **The runs-splice.** Admission trigger: the first composer capability markdown cannot spell
  (§ 6). The mention sentinel is the standing tell.
- **Images in replies.** Scope, not principle (R-1). Reopens without relitigating the ruling.
- **`italic` / `code` / `link` marks individually exercised at the record.** Shared path with
  `bold`, which was verified; not the same as verified.

- **The substrate question: should a reply be a document?** Raised by the owner while reading
  § 2 of this spec. A thread *is* a document; a reply is a **delimiter convention over a flat
  document**, and every difficulty this slice met traces back to that. `markerType` carrying
  two meanings at once is why the block type needed a mark. A continuation minted under the
  editor's agent is why a cross-seat edit splits a reply. A marker that survives an edit is why
  a stale kind had to be retired by name. None of these are bugs in the convention's
  implementation — they are the convention's rent.

  The machinery for the alternative already ships: an island holding a slot that contains a
  `Doc` is exactly what a thread body is, so a reply could have been one too.

  **Admission trigger: the next door found after this slice closes.** Not a count of
  complaints and not a scheduled review — each new door is the rent falling due again, and the
  second time it falls due after this slice is the evidence that the convention, not the
  door, is the thing to change. Recorded here so the question outlives the week it was asked in.

## 9. Out of scope

The document surface's vocabulary. The homepage record (frozen; see `CLAUDE.md`). Tables.
Any change to `opensNewReply` — this design's central property is that it is *untouched*.
