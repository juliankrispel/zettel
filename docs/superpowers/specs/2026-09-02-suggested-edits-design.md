# Suggested edits

*Design, 2026-09-02. An agent proposes a change to a block it cannot delete; the human's seat
accepts or rejects it with one tap. Builds on the comment family (`packages/marginalia`), the
`revise` diff path (`packages/text-diff`, `tools/zettel-cli/src/structured-writes.ts`), and the
ruling precedent (`buildQuestionRuling` shared by browser, CLI and MCP). Related reading:
`docs/first-principles.md` § "The principle" (suggestions are ranges) and docket 011 (the
anchored marginal island family), `docs/devx-api-brief.md` § 5 (ghost text rejected in-model),
`docs/revise-verb-brief.md` (append-a-copy is attribution corruption), `AGENTS.md` § "Deleting
Someone Else's Text".*

## 1. The gap

A delete is a bid, and in this repository every agent seat loses the bid against `julian`. So an
agent that wants to change a sentence Julian wrote has exactly two moves today, and both are wrong:
`zettel_revise` is refused whole-write by the liveness guard, and appending a corrected copy files
Julian's words under the agent's seat and strands every comment anchored to the original. There is
no verb for *propose this change and let the owner land it*.

Suggested edits are that verb. The agent never deletes anything, so nothing is refused; the human
who accepts is the one whose seat lands the delete. The liveness bar stops being an obstacle and
becomes the mechanism.

## 2. Rulings

1. **A proposal lives in the text.** The proposed words are inserted into the sequence by the
   agent, as ordinary splices, and marked. The words to remove stay where they are, and are
   marked. Nothing is copied, nothing is replayed, and accepted words carry the agent's seat as
   their author by construction (`authorOf` is a field read). This is what "suggestions are
   ranges" means. The in-model rejection in `docs/devx-api-brief.md` § 5 is about per-keystroke
   ghost completions, where every rejected candidate would tombstone forever; a deliberate proposal
   at human scale costs what typing and deleting already costs everywhere in the record.
2. **A proposal is a comment thread with a decision attached.** Same island type, same anchor
   mark, same card, same replies, reactions, resolve and retract. What is new is one prop on the
   island and two mark types on the text. Audience is unchanged (collaborators, never readers), so
   there is no reason for a second island type; docket 011's "audience as type name" rule applies
   to gloss versus comment, not to this.
3. **One tap decides the whole proposal.** Accept and reject act on every hunk the proposal filed.
   Per-hunk decisions are not in this slice.
4. **The deciding seat writes the decision.** Accept deletes under the deciding seat's liveness
   id and inherits `blockedDeletes`' refusal unchanged: a seat that cannot delete the marked text
   is told so by name, before anything is minted. Nothing is ever written under another seat's id.
5. **Agents suggest through the MCP door; humans decide in Newsprint.** No `zettel suggest` CLI
   verb in this slice: a signed record refuses every CLI write, so the CLI verb would exist for the
   door that cannot use it where it matters. The builders are shared, so a CLI verb later is
   dispatch, help and a changelog line. Reading stays in the CLI, because reading is shared.
6. **Block grain, by handle, text only.** The agent names a block and its desired new text. The
   CLI diffs. Inline formatting is not part of a proposal in this slice; a proposal that changes
   only marks is a no-op and is refused as one.

## 3. What lands in the record

### 3.1 Suggest

One transaction from the agent's seat, door `suggest/mcp`, origin `suggest`. Given the block's
live text range `[from, to)` and `textDiffHunks(oldText, newText)`:

- For every hunk, in **descending `oldStart` order** so earlier offsets stay valid while later
  ones are edited:
  - if `deleteCount > 0`: an `add` mark of type **`suggest-delete`** over
    `[from + oldStart, from + oldStart + deleteCount)`, valued with the thread handle;
  - if `insertText` is non-empty: a splice inserting `insertText` at
    `from + oldStart + deleteCount` (after the span to remove, so the reading order is old then
    new), then an `add` mark of type **`suggest-insert`** over the inserted span, valued with the
    thread handle.
- A `comment-thread` island filed unplaced (`island-file`, exactly as `buildComment` does) with
  props `{ proposal: { status: "open" } }`, and the ordinary `comment` mark over the block's live
  text range (the marker's own position when the block is empty), valued with the handle.
- If the agent gave a note, one reply in the body slot via `buildReplyRich`, authored by the
  agent. Without a note the thread has zero replies; the card shows the diff alone.

Both new mark types are registered in `markConfig` as **non-expanding** (`startBias: "before"`,
`endBias: "after"`), for the reason `in-reply-to` gives: a proposal names a span, and a human typing
at its edge must not grow it. The marks are built through `addMark`, not by hand, so registration is
the only thing that makes them non-expanding, and `packages/model` gains a test pinning both entries.

Refusals, all before anything is minted:

- the handle does not resolve to a live body block (`requireBlock`, as `zettel_revise`);
- the block contains an island or inline-object placeholder (`￼`), as `zettel_revise` refuses;
- `newText === oldText`: nothing to propose.

The suggest transaction contains **no deletes**, so the liveness guard has nothing to refuse and the
survivor receipt has nothing to report. That is the point.

### 3.2 Accept

One transaction from the deciding seat, door `accept/mcp` or `editor/accept`, origin `accept`:

- resolve every live `suggest-delete` claim valued with the handle to its current offsets, and
  splice-delete the still-live positions under each, in descending order, all carrying the
  transaction's liveness id;
- `retireMark` every live `suggest-insert` and `suggest-delete` claim valued with the handle
  (retirement by name, ADR 019: the claim dies whoever authored it, no rank needed);
- set the island prop to `{ status: "accepted", decidedBy: <this op's id> }`.

After accept the block reads as the proposed text, the inserted words are authored by the agent,
the removed words are tombstoned under the decider's seat, and no live claim of either mark type
names the handle.

### 3.3 Reject

The mirror, door `reject/mcp` or `editor/reject`, origin `reject`: splice-delete the still-live
positions under every `suggest-insert` claim, retire both mark types, set
`{ status: "rejected", decidedBy }`. The agent's own words are the only thing deleted, so a
rejecting human always wins the bid and an agent rejecting its own proposal falls through to the
counter and wins too.

### 3.4 Refusals shared by accept and reject

Typed as `ProposalRefusedError` (the shape of `RulingRefusedError`), thrown by the builder before
any op is minted:

- the handle is not a thread in this record, or the thread is deleted;
- the thread carries no `proposal` prop (an ordinary comment cannot be accepted);
- the status is not `open` (a second accept, or a reject after an accept, names the decider and
  the standing decision).

Accept additionally inherits `blockedDeletes`' refusal from `Client.commit`, which names the holder
and the remedy. This is the honest answer when a lower-sorting seat tries to accept a proposal
against higher-sorting text, and it is deliberately not softened: narrowing accept to "retire the
marks and leave the text" would report success on a proposal that did not land.

### 3.5 Text that moved before the decision

The marks ride the positions, so a decision is always about what is live now:

- Julian deletes some marked text by hand before accepting: accept deletes what is still live and
  succeeds. If nothing under `suggest-delete` is live, accept still lands the retirements and the
  status.
- Julian edits inside a `suggest-insert` span: his words are his (authored by his seat), sit inside
  the span, and are kept on accept and deleted on reject along with the agent's. The card's diff
  shows the span as it currently reads.
- Two proposals on one block coexist as ranges. Two proposals that mark the same characters
  `suggest-delete` are the LWW tie every mark type already has, per offset by `pidCompare`; the
  losing proposal's card shows the shorter span it still holds. Accepting either deletes the shared
  text; the other's accept then finds it already dead and lands. This is documented, not solved.

### 3.6 Island facets

`CommentProps` gains `proposal?: { status: "open" | "accepted" | "rejected"; decidedBy?: PositionId }`.
`CommentChange` gains `{ kind: "setProposal", id, status, decidedBy }`. `applyComment`,
`invertCommentChange` and `idsInCommentChange` handle it; `reMintComment` copies the prop with the
rest. The decider's seat is `decidedBy.agent`, the same derivation `resolvedBy` uses.

## 4. How it reads

`readThreads` is the one reading; Newsprint, the CLI and MCP all read through it. `Thread` gains:

```ts
readonly proposal?: {
  readonly status: "open" | "accepted" | "rejected";
  readonly decidedBy?: AgentId;
  readonly inserts: readonly { from: number; to: number; text: string }[]; // live suggest-insert spans
  readonly deletes: readonly { from: number; to: number; text: string }[]; // live suggest-delete spans
};
```

Spans are the live claims of each mark type valued with this handle, resolved to doc offsets and
folded through `retiredSet` like every other claim reader; a decided proposal has empty arrays.

Three readers that materialize text fold the two marks. Nothing else does in this slice.

- **`zettel read` and `zettel_read`, the plain reading.** A live `suggest-insert` span renders as
  `{++text++}` and a live `suggest-delete` span as `{--text--}` (CriticMarkup). An agent that reads
  the block sees the proposal in place. `--comments` lists a proposal thread with a `proposes:`
  line showing the same markup for its spans and its status (`open`, `accepted by julian`,
  `rejected by julian`). A decided proposal has no live spans and renders as plain text.
- **`--handles --json`.** Block `text` is unchanged (it is what `--old` quotes against and must
  match the sequence). A block carrying live claims gains `proposals: [{ handle, status }]`.
- **Markdown export** (`fromDoc` in `@zettel/markdown`, which `zettel_export_record` and the CLI
  export use): text under `suggest-insert` is dropped, text under `suggest-delete` is kept. The
  exported artifact is the current text, never the proposed one.

Quoted `--old` targets, search, mentions and the offset map see the sequence as it is, insertions
included. That is correct for addressing; the CriticMarkup in the plain reading is what tells an
agent why a quote spans proposed words.

## 5. What Julian sees

- **Paint.** The two marks flow through the existing mark-segment pipeline into `wrapMarks`.
  `suggest-insert` renders as `<ins class="zsuggest">`, `suggest-delete` as `<del class="zsuggest">`,
  one fixed style each (underline, strikethrough), theme-aware. The `comment` mark over the block
  gives the usual thread highlight and the usual open-thread emphasis.
- **The card.** A thread whose `proposal` is present gets a header above the replies: the diff as a
  short before-and-after (deletes struck, inserts underlined, built from the reading's spans), and
  while `status === "open"` an **Accept** and a **Reject** button in the `PaneThreadActions` slot.
  Once decided, the header shows one line, "accepted by julian" or "rejected by julian", and no
  buttons. Replies, reactions, resolve and reopen are the ordinary card.
- **Writes.** `Writer.accept(handle)` and `Writer.reject(handle)` follow `Writer.rule` exactly:
  `ensureFlushed`, then `client.acceptProposal` / `client.rejectProposal` (the shared builders,
  wrapped in `Client` like `rule`), then `postAndApply`. A `ProposalRefusedError` or a liveness
  refusal surfaces through the existing refusal report, not a throw across a keypress.
- **Arrival.** A suggestion appended by an agent reaches the page over SSE like any transaction:
  the marks paint through the projection and the thread appears in the pane. No new transport.
- **Not in this slice.** No suggesting mode for Julian's own typing, no per-hunk accept, no agent
  colour on the painted spans.

## 6. The MCP door

Three tools in `zettelTools`, each `withLock`, each writing through `writeAtDoor` so grants and the
signed-record frontier check apply as to any write. All three name an acting seat and join
`SEAT_BEARING_TOOLS`, which the exhaustive classification test enforces.

- `zettel_suggest { record, handle, text, note?, seat }` → the thread handle and the hunks filed
  (`{ deleted, inserted }` per hunk, as text). Description tells the agent when to use it: "the
  block is someone else's prose, or `zettel_revise` was refused".
- `zettel_accept { record, handle, seat }` → the decision, the block's resulting text, and the
  deleting-door survivor receipt `zettel_revise` prints.
- `zettel_reject { record, handle, seat }` → the decision and the block's resulting text.

`zettel_revise`'s liveness refusal gains one sentence pointing at `zettel_suggest`, so the agent
that meets the bar is told the verb that clears it.

## 7. Versioning

The CLI ships this as a **minor** bump: `read` output has something new to learn (CriticMarkup,
`proposes:`, `proposals` in JSON) and the MCP door has three new tools. One changelog entry.

## 8. Testing

Red first, every gate; mutation-checked where a gate could be decorative.

- **`packages/model`**: `markConfig` pins `suggest-insert` and `suggest-delete` non-expanding;
  the island facet round-trips `setProposal` through `applyComment` and `invertCommentChange`.
- **`packages/marginalia`**, the builders:
  - `buildSuggestion` files exactly the ops of § 3.1 for a multi-hunk diff, the unchanged middle
    keeps its author, and the transaction contains no delete;
  - `buildAccept` yields the proposed text, `authorOf` on every accepted word is the suggesting
    seat, `deleterOf` on every removed word is the decider, and no live claim of either mark type
    names the handle afterwards;
  - `buildReject` yields the original text and the same claim emptiness;
  - a second accept, a reject after accept, and accept on a plain comment each throw
    `ProposalRefusedError` with the documented sentence;
  - accept from a lower-sorting seat against higher-sorting text is refused by `Client.commit`
    with `blockedDeleteRefusal`, and the record is byte-identical afterwards;
  - the § 3.5 cases: hand-deleted marked text, a human word typed inside an insert span;
  - `readThreads` reports `proposal` spans and status, and empties the spans after a decision.
- **`tools/zettel-cli`**: MCP handler tests drive suggest then accept, and suggest then reject,
  through `zettel_suggest` / `zettel_accept` / `zettel_reject` on an unsigned and a signed record;
  the `SEAT_BEARING_TOOLS` classification test passes with the three added; a `read` gate asserts
  the exact CriticMarkup string and the `proposes:` line; a `--json` gate asserts `proposals`; an
  export gate asserts the pending insert is absent and the pending delete present.
- **`tools/newsprint`**, one e2e: a seeded record receives a suggestion (seeded the way
  `seed-margin-question.ts` seeds a question), the card shows the diff and both buttons, Accept
  lands, the block's DOM text is the proposed text, the `<ins>`/`<del>` are gone, and the card
  reads "accepted by".
- **Version gate**: `test/version.test.ts` as always.

## 9. Out of scope, named

- Julian suggesting from the browser (a suggesting mode), and suggestions on reply bodies.
- Arbitrary-range and multi-block proposals; per-hunk accept.
- Proposals that change inline formatting.
- A `zettel suggest` CLI verb (§ 2.5).
- Agent colour on the painted spans.
- Folding the marks in search, mentions, quoted targets or Quick Find.
