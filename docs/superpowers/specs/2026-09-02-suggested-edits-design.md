# Suggested edits

*Design, 2026-09-02. An agent proposes a change to a block it cannot delete; the human's seat
accepts or rejects it with one tap. Builds on the comment family (`packages/marginalia`), the
`revise` diff path (`packages/text-diff`, `tools/zettel-cli/src/structured-writes.ts`), and the
ruling precedent (`buildQuestionRuling` shared by browser, CLI and MCP). Related reading:
`docs/first-principles.md` § "The principle" (suggestions are ranges) and docket 011 (the
anchored marginal island family), `docs/devx-api-brief.md` § 5 (ghost text rejected in-model),
`docs/revise-verb-brief.md` (append-a-copy is attribution corruption), `AGENTS.md` § "Deleting
Someone Else's Text".*

*The alternative considered and dropped: a proposal held **beside** the record as an unapplied
transaction, replayed by the decider on accept. It lost for the reason ruling 1 gives: the replay
would be authored by the decider, so accepted words would lose their author, and anchors on the
original text would not follow; the price of putting proposals **in** the record is tombstones on
rejection, which the record already pays for every deletion. Do not re-propose it.*

## 1. The gap

A delete is a bid. The guard (`blockedDeletes`, `packages/collaboration/src/liveness-guard.ts`)
refuses a delete only against a position whose liveness is already **held** by a seat the writer
cannot outrank; a position whose liveness was never written is deletable by any seat. So an agent
that wants to change a sentence Julian wrote has two moves today, and both are wrong: `zettel_revise`
lands **silently** against prose he typed and never revived, rewriting the owner's words with no
decision taken; and where his seat has stamped the text (an undo, a repair) it is refused whole-write
with no way through. Appending a corrected copy is the third wrong move: it files Julian's words
under the agent's seat and strands every comment anchored to the original. There is no verb for
*propose this change and let the owner land it*.

Suggested edits are that verb. The agent never deletes anything, so nothing is refused and nothing
is rewritten; the human who accepts is the one whose seat lands the delete. The liveness bar stops
being an obstacle and becomes the mechanism, and where it never bit, the proposal supplies the
decision that was missing.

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
3. **One tap decides the whole proposal, and a decision touches only the positions the proposal
   named.** The proposal records, by position id, the atoms it wants removed and the atoms it
   inserted. Accept deletes the former, reject deletes the latter, each as one splice naming those
   ids, whichever are still live. Anything typed inside a painted span since the proposal was filed
   belongs to whoever typed it and is touched by neither decision. The marks say **where** (paint);
   the ids say **what** (the decision). Per-hunk decisions are not in this slice.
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
  props `{ proposal: { status: "open", removes: IdRange[], inserts: IdRange[] } }`, where an
  `IdRange` is `{ id: PositionId, length: number }` naming `length` consecutive counters from `id`
  (the same run-shaped spelling every text run already uses): `removes` is every position under the
  hunks' delete spans at filing time, `inserts` every position the hunks' inserts minted. And the
  ordinary `comment` mark over the block's live text range (the marker's own position when the
  block is empty), valued with the handle.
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

- one splice op whose `deleteIds` are every position in `proposal.removes` that is still live
  (`isDeleted` false), carrying a fresh liveness id from the decider's allocator; omitted when
  none is live;
- `retireMark` every live `suggest-insert` and `suggest-delete` claim valued with the handle
  (retirement by name, ADR 019: the claim dies whoever authored it, no rank needed);
- `setProposal` to `{ status: "accepted", decidedBy: <this op's id> }`.

No offsets anywhere: the splice names atoms, so a proposal whose text moved, or whose block gained
words since, is decided exactly. After accept the block reads as the proposed text, the inserted
words are authored by the agent, the removed words are tombstoned under the decider's seat, and no
live claim of either mark type names the handle.

### 3.3 Reject

The mirror, door `reject/mcp` or `editor/reject`, origin `reject`: one splice whose `deleteIds`
are every position in `proposal.inserts` still live, retire both mark types, `setProposal` to
`{ status: "rejected", decidedBy }`. Only the proposal's own words are named, so a human's
characters typed inside the insert span are never in the bid (§ 3.5) and an agent rejecting its own
proposal ordinarily wins: its own atoms carry no liveness holder. The one way it loses is if a
higher seat has since stamped those atoms (deleted and revived them), and then it is refused by name
like any losing bid, with the human's reject as the remedy.

### 3.4 Refusals shared by accept and reject

Typed as `ProposalRefusedError` (the shape of `RulingRefusedError`), thrown by the builder before
any op is minted:

- the handle is not a thread in this record, or the thread is deleted;
- the thread carries no `proposal` prop (an ordinary comment cannot be accepted);
- the status is not `open` (a second accept, or a reject after an accept, names the decider and
  the standing decision).

Both verbs delete, so both inherit `blockedDeletes`' refusal from `Client.commit`, which names the
holder and the remedy: accept when the named atoms carry a liveness holder the decider cannot
outrank (in this repo, Julian's stamp from an undo or a repair, and a lower seat deciding), reject
in the § 3.3 case. Note what the guard does **not** do: it never refuses a delete of an atom whose
liveness was never written, so an agent accepting a proposal against Julian's freshly typed prose
lands; the door is bid-guarded (§ 6), and a bid nobody holds is won. The refusal is deliberately not
softened: narrowing either verb to "retire the marks and leave the text" would report success on a
decision that did not land.

### 3.5 Text that moved before the decision

The marks ride the positions, so a decision is always about what is live now:

- Julian deletes some marked text by hand before accepting: accept deletes what is still live and
  succeeds. If nothing under `suggest-delete` is live, accept still lands the retirements and the
  status.
- Julian types inside a `suggest-insert` span: his words are his (authored by his seat) and sit
  inside the painted span, so the card's diff shows them as part of the proposal while it is open.
  Neither decision names them: accept keeps them with the agent's words, reject deletes the agent's
  words around them and leaves his standing. Nothing is refused.
- Julian types inside a `suggest-delete` span: the same rule. Accept deletes the atoms the proposal
  named and leaves his word standing in the block; reject leaves everything. Stated so an
  implementer does not widen a decision to the painted span.
- Two proposals on one block coexist as ranges. Two proposals that mark the same characters
  `suggest-delete` are the LWW tie every mark type already has, per offset by `pidCompare`; the
  losing proposal's card shows the shorter span it still holds. Accepting either deletes the shared
  text; the other's accept then finds it already dead and lands. This is documented, not solved.

### 3.6 Two decisions

Two hosts, one open proposal, sync lag: Julian accepts on one, Nik rejects on the other. Accept
deletes the old words, reject deletes the new words, deletes commute, and both land. This cannot be
prevented; it is the CRDT. So the converged state is stated exactly, and the reading tells the
truth about it:

- both spans are dead, each delete attributed to the seat that made it (`deleterOf`);
- every claim of both mark types is retired (retirement is grow-only and order-free);
- `proposal.status` is the LWW winner between the two `setProposal` changes by `pidCompare`, the
  same tie every island prop change already resolves;
- the block reads as **neither** text.

The status alone would then say "accepted by julian" over a block whose accepted words are
tombstones. The reading therefore also reports whether the decision's text **survives** (§ 4), and
the card renders the vanished case honestly (§ 5). The remedy is an ordinary edit, with the whole
story in the changes pane.

### 3.7 Retract and resolve on a proposal

- **Retract is refused while the proposal is open.** Retracting the thread would tombstone the
  island and leave painted spans valued with a handle that no card answers, forever. The refusal
  (`ProposalRefusedError`) points at reject: the proposing agent can always reject its own open
  proposal, except in the § 3.3 case, which the sentence names. A decided proposal has no live
  claims and retracts like any thread.
- **Resolve does not decide.** Resolve and the decision are two state machines and stay two. A
  resolved proposal that is still open keeps painting its spans, and its card, in the resolved
  list or after reopen, still shows Accept and Reject. Deciding a resolved proposal does not reopen
  it.

### 3.8 Island facets

`CommentProps` gains
`proposal?: { status: "open" | "accepted" | "rejected"; decidedBy?: PositionId; removes: IdRange[]; inserts: IdRange[] }`,
set whole at filing time through `commentThreadIsland(id, body, props)`. `CommentChange` gains
`{ kind: "setProposal", id, status }`, an LWW register on `decidedBy` exactly like `setResolved` on
`resolvedBy`: the highest op id wins, so two concurrent decisions converge byte-identically in
either order. `applyComment`, `invertCommentChange` and `idsInCommentChange` handle it;
`idsInCommentProps` reports `decidedBy` and the first id of every range; `reMintComment` copies the
prop with the rest. The decider's seat is `decidedBy.agent`, the same derivation `resolvedBy` uses.

## 4. How it reads

`readThreads` is the one reading; Newsprint, the CLI and MCP all read through it. `Thread` gains:

```ts
readonly proposal?: {
  readonly status: "open" | "accepted" | "rejected";
  readonly decidedBy?: AgentId;
  readonly inserts: readonly { from: number; to: number; text: string }[]; // live suggest-insert spans
  readonly deletes: readonly { from: number; to: number; text: string }[]; // live suggest-delete spans
  readonly survives: boolean; // decided only: is any of the text the decision kept still live?
};
```

Spans are the live claims of each mark type valued with this handle, resolved to doc offsets and
folded through `retiredSet` like every other claim reader; a decided proposal has empty arrays.
`survives` is derived from the named ids in the island prop, never from marks: for an accepted
proposal, whether any position in `inserts` is live; for a rejected one, whether any position in
`removes` is live. It is `true` for an open proposal, and it is what separates a landed decision
from § 3.6's vanished one.

Three readers that materialize text fold the two marks. Nothing else does in this slice.

- **`zettel read` and `zettel_read`, the plain reading.** A live `suggest-insert` span renders as
  `{++text++}` and a live `suggest-delete` span as `{--text--}` (CriticMarkup). An agent that reads
  the block sees the proposal in place. `--comments` lists a proposal thread with a `proposes:`
  line showing the same markup for its spans and its status (`open`, `accepted by julian`,
  `rejected by julian`, and when `survives` is false, `accepted by julian · text since removed`).
  A decided proposal has no live spans and renders as plain text.
- **`--handles --json`.** Block `text` is unchanged (it is what `--old` quotes against and must
  match the sequence). A block carrying live claims gains `proposals: [<thread handle>, …]`; a
  live claim exists only while a proposal is open, so no status field is needed.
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
  buttons. When `survives` is false the line says so: "accepted by julian, but the accepted text
  was since removed" (or "rejected by nik, but the kept text was since removed"). The status must
  not pretend the text is there. Replies, reactions, resolve and reopen are the ordinary card, and
  the buttons follow § 3.7: shown while open, resolved or not.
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

Ruling 5 says humans decide in Newsprint, and this door ships `zettel_accept` and `zettel_reject`
to any seat. That is not a contradiction: **the door is bid-guarded, not role-guarded.** Any seat
may call it; the liveness bar decides who can land the delete. An agent can decide proposals
against its own prose, and against Julian's it gets `blockedDeletes` by name. Do not add a role
check here, and do not remove the tools to match the ruling.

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
  - accept from a lower-sorting seat against text the higher seat has **stamped** (the fixture is
    `mcp-tools.test.ts`'s `watermarkedRecord`: `julian` deletes and undoes, leaving his liveness
    holder on live text) is refused by `Client.commit` with `blockedDeleteRefusal`, and the record
    is byte-identical afterwards; the same accept against unstamped text lands, proving the guard
    is the bid and not a role;
  - the § 3.5 cases: hand-deleted marked text; a human word typed inside an insert span survives
    both accept and reject; a human word typed inside a delete span survives both; the agent's own
    reject after the human typed inside lands and leaves the human's word;
  - the § 3.3 case: the agent's inserted atoms stamped by `julian` (delete and undo) make the
    agent's own reject refused by `blockedDeleteRefusal` naming `julian`, and `julian`'s reject lands;
  - **two decisions (§ 3.6)**: two replicas from one record, accept on one and reject on the
    other, both arrival orders, asserting the exact converged state: both spans dead, `deleterOf`
    naming each decider, no live claim of either type, `status` the `pidCompare` winner, and
    `survives === false`; plus a control where one replica decides alone and `survives === true`;
  - § 3.7: retract on an open proposal throws `ProposalRefusedError` pointing at reject and writes
    nothing; retract after a decision lands; resolve then reading still reports the spans and
    `status: "open"`, and accept on a resolved proposal lands without reopening it;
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
- A `revise` (or any ordinary edit) that deletes text under an open proposal. It lands, and the
  proposal then reads `text since removed` on decision; refusing or warning `revise` on a block
  with an open proposal is a follow-up.


## Amendment — one conversation, 2026-09-05

Approved Paper boards: “Suggestions — one conversation” and “Suggestions — compare and decide”
in [Colophon quiet](https://app.paper.design/file/01M1H5JTKT3YEC5R8T89RARZ4D/1-0).
Amended after live use: a long card opens contracted to its first and latest turns, plus any turn
that carries a suggestion. A quiet disclosure reveals the hidden turns and can contract them again.
The suggestion remains in the conversation without making its whole history permanently tall.

The separate document-side suggestion card, active-proposal selection and Next/Skip queue are
retired. Pending proposal-owned insertions are hidden by view decorations; deletions keep their
ordinary reading. A quiet passage link opens the margin conversation. No reading writes.
The comparison shows clean proposed wording and a native Original disclosure, followed by
Accept/Reject. Resolve still resolves only the conversation. A refused decision stays pending
with its reason beside the actions. A decided proposal keeps its attributed receipt in the card.

A proposal optionally records `conversation: { thread, reply }` by position ID. `thread` is an
ordinary conversation; `reply` is the real note reply minted by the same suggestion transaction.
MCP accepts `thread` and optional `replyTo` (the earlier reply being answered), returns the
proposal handle as before and adds the actual conversation/reply handles. The existing decision
subject and LWW status remain on the proposal island. Multiple suggestions can share a conversation.
No relationship is inferred from overlapping passages. Without a live parent and attached reply,
the proposal has its own reachable margin row. Existing unlinked records need no migration.

Comparisons and pending-insertion decorations use the exact named atoms that decisions use,
not the expanding mark spans. Other pending suggestions are excluded from each proposal's
comparison; human text inserted inside either span remains in both readings. The margin still
calls `readThreads` once and `unansweredFor` once per paint. Prose decoration reuses the existing
classification cache rather than introducing a second proposal reader.

New proposals also keep immutable `wording: { original, proposed }` comparison text for
View change / View suggestion after a decision. This is a historical display, never a source
for replay or acceptance; the decision still deletes only the named atoms. Pending previews
continue to reflect live named atoms and later human edits. Legacy proposals without this
comparison metadata retain their attributed decision receipt.

### Motion law

Motion preserves place and explains causality: disclosures reveal in 140ms, decision state changes
in 180ms, and anchored rows reflow in 220ms with `cubic-bezier(.2,.8,.2,1)`. Thread cards unfold at
their collapsed row; cluster headings remain fixed while members and later rows move to their new
seats. Contracted histories use the same reveal and reflow timings. The shelf drawer and reading
measure move together over 220ms without animating layout. Accepting a suggestion briefly tints the
changed passage for 600ms. Reduced-motion readers get instant state changes with focus and the
destination tint preserved.
