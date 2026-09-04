# New shell slice 3d — suggested-edits surfaces plan

**Status:** plan committed alone for `advisor/claude`; implementation has not started. Branch
`cc/suggested-edits`, worktree `.worktrees/suggested-edits`. Do not merge, bump a version, or edit
Paper until the advisor has reviewed this cut. Merge remains Julian's word.

**Sources:** the APPROVED `2026-09-02-suggested-edits-design.md`; the *Colophon quiet* Paper
boards **Stress — a paragraph rewritten** (`66-0`), **States — conversations and suggestions**
(`ET-0`), and **The whole app — revised** (`AG-0`); new-shell kickoff slice 3d; the existing
`[data-toolbar-treatment="accept"|"reject"]` hooks; and the shell token contract.

## Located baseline — no model fence request

The approved spec's record work is already on current `main`:

| Existing fact | Located authority |
| --- | --- |
| `suggest-insert` and `suggest-delete` are non-expanding marks | `packages/model/src/marks.ts` and `marks.test.ts` |
| proposal props, LWW decisions, ids, inversion, and reminting | `packages/island-comment/src/index.ts` and its tests |
| descending-hunk suggestion construction; id-addressed accept/reject; mark retirement; moved-text and concurrent-decision behavior | `packages/marginalia/src/proposals.ts`, `proposals.test.ts`, and `comments.ts` |
| `Thread.proposal`, live spans, `decidedBy`, and `survives` | `packages/marginalia/src/comments.ts` through the one `readThreads` fold |
| whole-write liveness refusal and named remedy | `packages/collaboration/src/liveness-guard.ts` and `client-core.ts` |
| MCP `zettel_suggest` / `zettel_accept` / `zettel_reject`, signed and unsigned gates, and the `revise` refusal pointer to suggest | `tools/zettel-cli/src/mcp-tools.ts` and its tests |
| semantic pending ink and the older Newsprint decision surface | `packages/view-dom/src/render.ts`, `tools/newsprint/web/pane-view.tsx`, and `writes.ts` |
| the ruled filled/outlined actions | `.shell/toolbar.css` |

Therefore this slice requires **no change** in `packages/model`, `packages/island-comment`,
`packages/marginalia`, or `packages/collaboration`, and requests **no model fence grant**. It does
not add another builder, proposal type, reader, liveness rule, or write client. The missing work is
only the current shell's proposal projection, document card, queue, decision adapter, and gates.

One narrow view seam does need advisor approval before implementation:

- `packages/view-dom/src/render.ts`: copy each already-known valued suggestion mark onto its
  existing semantic wrapper as `data-z-suggestion="<thread handle>"`;
- `packages/view-dom/src/render-suggest.test.ts`: pin the exact handle on both `<ins>` and `<del>`
  and prove two overlapping proposal values remain distinguishable.

Evidence for the seam: `wrapSuggest` currently emits only `<ins class="zsuggest">` and
`<del class="zsuggest">`; the mark's string value is discarded. The unique surrounding comment
decoration covers the whole anchor and may nest with another proposal, so querying `.zsuggest`
under it can capture the other proposal's marks. Re-reading raw mark ops in the shell would create
a second proposal reader and violate the approved `readThreads` ownership. Retaining the value the
renderer already has is the smallest truthful door. It changes no model or record bytes.

## Cut and hard fence

Create exactly:

- `tools/newsprint/web/.shell/suggestions.ts`
- `tools/newsprint/web/.shell/suggestions.css`
- `tools/newsprint/web/.shell/suggestions.test.ts`
- `tools/newsprint/e2e/shell-suggested-edits.e2e.ts`

Modify only these argued seams:

- the two `packages/view-dom` files above, after the advisor grants that view seam;
- `.shell/main.ts`: one import and one wrapper addition in the existing `bootShell(...)` mount
  expression; no lifecycle, record-mounted, or record-closed change;
- `.shell/css-contract.test.ts` and `.shell/static-shell.test.ts` for this slice's CSS/static
  closure;
- `tools/zettel-cli/build.mjs` and `tools/zettel-cli/test/pack-install.test.ts` to ship and fetch
  `suggestions.css` beside the other shell assets;
- at Julian's merge word only, `tools/zettel-cli/package.json` and `CHANGELOG.md` for the release.

Do not touch `.shell/margin.ts`, `.shell/boot.ts`, or `.shell/shelf.ts`. Do not alter
`.shell/toolbar.ts` or `.shell/toolbar.css`: the ruled treatment hooks already exist. Do not add
index markup or a second stylesheet link; `suggestions.ts` injects one idempotent
`<link data-shell-suggestions href="./suggestions.css">`, following the shipped Changes pattern.
If implementation needs any other production file, stop and ask.

`withShellSuggestions` wraps the existing `EditorMount`, receives the session's shared allocator,
and decorates the returned editor. It owns only nodes marked `data-z-card-part` and
`contenteditable="false"`, the generic card-child contract the editor already preserves and
excludes from model offsets and clipboard text. It removes and rebuilds its own nodes after each
editor repaint, never moves or wraps tracked text, and restores the original `editor.destroy`
after cleaning listeners, classes, attributes, and its stylesheet reference.

## One reading, two document presentations

Each paint calls `readThreads(editor.doc)` once and filters rows with `proposal !== undefined`.
The proposal seat is `parsePositionId(thread.handle).agent`, the thread island's minting seat; it
is never guessed from the first reply because a proposal may have no note and therefore no replies.
Cards are ordered by current anchor position, then handle as the stable tie-break. Deleted threads
stay absent. Resolved and unresolved proposals use the same decision rendering: resolution and
proposal status remain independent exactly as the approved spec rules.

For an open proposal, compute covered length as the union of its live insert/delete spans
intersected with the containing block, and compare it with that block's current live content
length from `walkBlocks(editor.doc)`. The threshold is literal: **strictly more than half** is the
large presentation; exactly half remains inline.

- At or below half, keep the renderer's existing old-then-new `<del>/<ins>` reading in place. The
  card gives the short diff from `proposal.deletes` and `proposal.inserts`, in document order;
  adjacent delete/insert spans touch, separate hunks get an ellipsis.
- Above half, show the proposed result in the passage: only that handle's `suggest-delete` wrappers
  hide, and only that handle's `suggest-insert` wrappers lose suggestion emphasis. The card line is
  exactly `proposed by <seat> — replaces the paragraph · show what it was`; the seat is a dedicated
  span, while `show what it was` is a real button. It toggles only this handle's wrappers to the
  original reading and changes its accessible label to `show the proposed version`. It does not
  change the editor document.
- If open proposals overlap one block, the review queue's active proposal owns the alternate
  large-proposal reading; every other proposal remains honest old-then-new ink until selected.
  Combining two proposed results would invent a version no proposer filed. The card still shows a
  shortened live span when an LWW mark tie shrank it, matching the approved ugly outcome.

The active proposal gets one in-document card appended after its tracked text through the existing
card-part contract. Clicking or focusing ink selects that proposal. Previous, next, and skip move
one in-memory cursor through the same ordered list; skip is not reject, and there is no accept-all.
An incoming proposal updates the count without stealing an already-active card. After a decision,
keep that card selected long enough to show its decided state; advancing selects the next open
proposal. No queue position, disclosure state, or selection is stored in the record or local
storage.

The card maps the three Paper boards onto today's document column:

- header/diff/seat and the `N OF M` sequence are the document-side version of `66-0`'s review
  queue;
- open actions are **plain semantic `<button>` elements**, not another button component. Accept
  carries `data-toolbar-treatment="accept"`; Reject carries
  `data-toolbar-treatment="reject"`. The existing global toolbar rules remain the sole authority
  for filled `--action`/`--action-ink` and outlined `--action` treatments;
- every proposer and decider seat uses `--identity`; action words use `--action`; ordinary status
  is neutral. `--warning` is reserved for the converged vanished-decision warning, and refusal
  continues through the existing refusal surface. `suggestions.css` contains no raw hue, font
  stack, radius, `--obligation`, or duplicate accept/reject colour declaration;
- decided cards show `accepted by <seat>` or `rejected by <seat>` and no actions. If
  `survives === false`, use the approved exact truth: `accepted by <seat>, but the accepted text
  was since removed` or `rejected by <seat>, but the kept text was since removed`.

`AG-0`'s proposal card is implemented here in the document column because `.shell/margin.ts` is
fenced. **Suggestion rows/cards integrated into the anchored margin are explicitly out of scope**
and form a follow-up slice only after `cc/margin-anchored` lands. This slice neither competes for
`#margin` nor invents a second anchor-positioning authority.

## One write door, with refusal before dispatch

Accept and Reject use one helper in `suggestions.ts`:

1. On click, re-read the named thread from the **current** `editor.doc`; never decide a captured
   stale row.
2. Call existing `buildAccept` or `buildReject` with `editor.doc`, `editor.agent`, and the mount
   session's allocator.
3. Run existing `blockedDeletes(editor.doc, txn)`. If any bid cannot win, throw the existing
   `blockedDeleteRefusal(blocked, verb)` before dispatch. Do not narrow the transaction, retire
   marks, or set status after a losing bid.
4. On success call `editor.dispatchRoot(txn.ops)` exactly once. That existing editor dispatch is
   the only live-shell commit, history, scheduler, POST, and SSE door. The current shell therefore
   records the envelope door as `editor/dispatch`; the canonical `setProposal` change still says
   accept or reject. Do not add a parallel `Client.acceptProposal`, `Writer`, fetch, or MCP path.
5. Clear the existing refusal with `callbacks.onRefusal()` only after dispatch succeeds. Catch
   `ProposalRefusedError`, liveness refusal, and synchronous dispatch errors and pass their exact
   message to `callbacks.onRefusal(reason)`; the card stays open against the freshly read state.

The preflight is required because `Client.commitLocal` intentionally announces rather than refuses
ordinary editor deletes. A deliberate proposal decision is not a keypress: it may safely refuse
whole-write before the existing dispatch door, preserving the spec's no-partial-decision rule.

Two decisions from lagged replicas are not a refusal case. Both transactions land, both versions
may disappear, LWW chooses the displayed status, and `survives === false` chooses the warning copy.
The UI never attempts to undo, restore, or silently pick one version; restoration remains an
ordinary edit with both acts visible in Changes.

## Reading is not deciding

Mounting, repainting, seeing ink, opening `show what it was`, clicking a proposal, moving or
skipping in the queue, and scrolling produce no editor commit, POST, transaction, read receipt,
mark retirement, or proposal status change. A proposal seen is still open. Replies, reactions,
resolve, and reopen remain the ordinary thread card's concern; the document card does not fork
that conversation UI.

A pending proposal is information, not an obligation. Its existence, its action buttons, and its
queue position never produce `waiting on you` or `--obligation`. The canonical involvement rule
remains `unansweredFor`: an unresolved thread is owed only when somebody else spoke last and this
seat has replied or was mentioned. A zero-reply proposal is therefore not owed merely because its
buttons are available. This document card adds no competing obligation fold; ordinary margin/shelf
surfaces may show canonical involvement they already derive.

## Red-first gates

### 1. View identity and shell unit gate

Extend `render-suggest.test.ts` first: semantic `<ins>/<del>` retain their exact proposal handle,
and overlapping valued marks do not alias.

In `suggestions.test.ts`, mount a real editor with the real proposal builders and prove:

- small proposals remain old then new; coverage at exactly half remains small; greater than half
  shows the result plus the exact proposer/disclosure sentence;
- toggling prior/proposed text, selecting ink, next/previous/skip, repaint, and destroy create no
  transaction and leave model bytes/status unchanged;
- the card part remains after tracked text through a real edit/reconcile, never enters copied text
  or the editor's offset reading, and cleanup removes only suggestion-owned nodes/state;
- two overlapping handles select and style only their own marks, with the inactive proposal still
  inline and the live shortened span reported rather than reconstructed;
- zero-reply pending proposals contain no obligation word/token; proposer and decider spans resolve
  to `--identity`; Accept/Reject consume the existing toolbar treatments and `suggestions.css`
  does not restate them;
- an open resolved proposal still has both actions; accepted/rejected states have neither; the
  two `survives === false` sentences are exact;
- a human insertion inside either marked span survives both decisions because the adapter hands
  the current doc to the existing id-addressed builder;
- a watermarked losing bid calls `onRefusal` with the named existing refusal and never dispatches;
  a stale/already-decided click calls `onRefusal` with `ProposalRefusedError`; an unstamped decision
  dispatches one op batch and clears the refusal;
- accept and reject both travel through `dispatchRoot`; the source contains no `Client`, Writer,
  direct fetch, MCP, transport, or raw proposal-prop fold.

### 2. Static, CSS, and package closure

Add `suggestions.css` to the CSS contract's source/rendered closure and pin the Paper typography,
document measure, diff grammar, narrow layout, focus, and token roles. Reject raw hues, font stacks,
radii, `--obligation`, and any accept/reject treatment declarations in the new stylesheet. Resolve
the two action buttons with `toolbar.css` present and assert the existing filled/outlined computed
styles.

The static gate proves no suggestion markup or stylesheet link exists before the bundle,
`suggestions.ts` injects the one stylesheet, the wrapper appears once in `main.ts`, and the hard
fence files are not imported by the new module. Add the asset to the existing CLI copy list and
extend the pack/install closure so source and installed shell both fetch it byte-for-byte.

### 3. Browser gate and exact concurrent outcome

The dedicated Playwright gate opens the now-default Colophon shell and uses real record files:

1. Seed a small multi-hunk proposal and a greater-than-half paragraph rewrite. Prove old-then-new,
   result-only, exact metadata, native keyboard/focus order, queue sequencing, narrow viewport, dark
   tokens, and disclosure toggling without a POST.
2. Accept one and reject the other. Prove one `editor/dispatch` POST per decision, proposer
   authorship on accepted text, decider deletion attribution, retired `<ins>/<del>`, decided copy,
   and no implicit resolve/reopen.
3. Seed the moved-text cases and prove human characters inside insert and delete spans survive the
   corresponding real decisions.
4. Open a lower-seat watermarked refusal and prove the existing refusal alert names the holder,
   the proposal remains open, no transaction file appears, and neither marks nor status change.
5. Build accept and reject on two replicas from one open proposal, land them in both orders, and
   assert the approved exact convergence: both text versions dead, each deleter retained, no live
   suggestion claims, `status`/`decidedBy` the `pidCompare` winner, `survives === false`, the matching
   warning sentence, and no action buttons. A one-decision control must retain its kept text.

## Paper receipts, verification, release, and stop

The default flip landed on current `main` (`0da5fba3`), so the standing transposed screenshot
ruling has expired. Before requesting merge, capture **literal** implemented scenes at each source
board's own frame and place dated implementation artboards immediately beside all three:

- `66-0` — large paragraph rewrite, exact metadata/disclosure, and review sequencing;
- `ET-0` — open, accepted, rejected, refused, and concurrent-vanished states;
- `AG-0` — the full default shell with the proposal card and ruled action treatments.

Compare exact copy, typography, measure, spacing, alignment, state contrast, identity/action hues,
focus, and clipping; make targeted corrections only, then finish the Paper edit. Functional fixture
data may remain transposed to catch index coupling, but visual judgment is now literal.

Before trusting green, verify `realpath` for the tested workspace packages resolves inside
`.worktrees/suggested-edits`, not the primary checkout. Run the focused view/suggestions/static/CSS
tests, Newsprint typecheck and full unit suite, the dedicated browser gate plus toolbar/margin
neighbors, and CLI build/package/install closure. Report counted gates, not only exit codes.

At Julian's explicit merge word, re-read the then-current manifest and make the same-commit version
and changelog change. The expected ruling is a **minor**: the default collaboration surface gains
human Accept/Reject acts it did not expose before. Do not claim the number now, merge, push, or
touch the primary checkout's unrelated files.

## Out of scope, named

- Suggestion rows or proposal-card integration in `.shell/margin.ts`; that is a follow-up only
  after `cc/margin-anchored` lands.
- Browser suggestion authoring, suggestions in reply bodies, arbitrary/multi-block ranges,
  per-hunk decisions, formatting-only proposals, and agent-coloured ink.
- A CLI `zettel suggest` verb, a second proposal reader/builder, a new transport, or a new write
  door.
- Warning or refusal when an ordinary edit/revise changes text under an open proposal.
- Restoring a version after concurrent decisions; use an ordinary attributed edit.
- Any change in `.shell/boot.ts`, `.shell/shelf.ts`, `.shell/margin.ts`, toolbar implementation or
  treatment CSS, model packages, or legacy Newsprint.

## Advisor review targets

1. Grant or reject the exact `data-z-suggestion` view seam; without it overlapping proposals
   cannot be rendered by handle from the approved reading.
2. Confirm the existing generic `data-z-card-part` contract is the intended safe home for the one
   in-document review card, and that the active proposal alone owns a large alternate reading when
   proposals overlap.
3. Confirm the deliberate mapping from the older spec's `editor/accept|reject` labels to today's
   single `editor/dispatch` shell door, with liveness preflight before dispatch.
4. Confirm a pending zero-reply proposal is information, never canonical debt, and the document
   card should not add a second `unansweredFor` presentation.
5. Confirm literal three-board Paper receipts now that the default flip has landed, and the expected
   merge-time minor ruling.

After this plan commit, stop for `advisor/claude`.
