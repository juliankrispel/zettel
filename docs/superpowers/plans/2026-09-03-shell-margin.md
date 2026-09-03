# New shell slice 3c — margin plan

**Status:** committed for `advisor/claude` review before implementation. Branch
`cc/shell-margin`, worktree `.worktrees/shell-margin`. No implementation starts until the
advisor has read this commit. Nothing merges without Julian's explicit word; the version is
claimed from the then-current manifest only when that merge is authorized.

**Sources:** kickoff §3c; the Paper boards **The margin, quiet — and talking to an agent**,
**Stress — the margin under load**, **States — conversations and suggestions**, and the margin
column of **The whole app — a big document**; the margin/thread audit rows plus W5, W7, and W8;
the approved record-scoped-thread design; and the shell token contract dated 2026-09-03.

## Cut and fence

Create exactly:

- `tools/newsprint/web/.shell/margin.ts`
- `tools/newsprint/web/.shell/margin.css`
- `tools/newsprint/web/.shell/margin.test.ts`
- `tools/newsprint/e2e/shell-margin.e2e.ts`

Modify only the granted existing files:

- `.shell/main.ts`: import the adapter and change the one mount composition line;
- `.shell/minimap.ts`: replace only the marked cluster-activation seam;
- `.shell/toolbar.ts`: accept the comment callback, set `features.comment` from its presence,
  and pass that same callback to the existing toolbar;
- `.shell/index.html`: add the margin host and one `margin.css` link;
- `.shell/static-shell.test.ts` and `.shell/css-contract.test.ts`: add the static host,
  stylesheet, audit-row, geometry, and closed-token gates.

No model, marginalia, editor core, boot, legacy Newsprint, shelf, notification, question,
presence, or thread-reading module changes. No dependency, cache, store, new derivation, or new
write protocol. Existing toolbar and minimap tests retain their current callback-absent fallback;
the new margin test owns the callback-present integration. If implementation needs any other
existing file, stop and ask rather than widening the cut.

## One adapter, one live document

`withShellMargin` is an `EditorMount` adapter. It mounts the existing editor, then holds only the
current UI state (selected thread, optional handle filter, expanded-tail disclosures) and a
subscription to the editor's live document. It does not own a `Client`, materialize a second
document, or post to HTTP.

Every paint takes one snapshot and calls exactly:

```ts
const threads = readThreads(editor.doc);
const owed = new Set(unansweredFor(editor.doc, session.agent).map((row) => row.thread));
```

No other path reads threads. UI state stores handles, never derived `Thread` objects, so a local
or peer change repaints from the current document and naturally drops stale rows, filters, and
open handles. Opening a row, opening a minimap filter, scrolling, or merely seeing a reply performs
no write and does not mark that reply read. There is no attention ledger in this component.

Partition the `readThreads` result by `scope`. Preserve each partition's canonical order, but
render record-scoped rows first under `TO THIS DOCUMENT`, followed by anchored rows under
`IN THE TEXT · N`. Thus record rows remain sorted last in the shared derivation and first only in
this surface. Resolved rows collapse to quiet counts. Live anchored threads with the same exact
`from`/`to` range collapse into one passage row; its disclosure names the count and opens the
individual threads without inventing another thread reading.

The at-rest margin has a five-entry budget across both registers, matching the stress board. An
exact `show all N` row opens the full margin pane in page flow; it does not introduce a nested
scrolling box. A minimap cluster supplies a handle filter to that same pane. Filtering is applied
to the freshly derived rows on every paint, with a clear/back door restoring the ordinary two
registers.

## Cards and turns

Collapsed rows contain a safe text excerpt, author seat, and state. An open thread uses one card:

- `--paper-raised`, `--pad-card`, `--radius-sheet`, and `--hairline` only;
- an anchored quote from the canonical anchor text, or the existing orphan sentence when that
  passage is gone; record-scoped cards have no synthetic quote;
- first and latest live turns at rest, with the exact hidden-middle count when more exist;
- the existing `foldBranches` result whenever turns branch, flattening all reply depth into one
  root plus one indented level;
- native Reply and Resolve controls on open threads. Resolved threads remain read-only counts;
  no Reopen control is added by this slice.

Reply bodies reuse `blocksToHtml`; excerpts are assigned through `textContent`. Seat labels use
the address face, with the existing `agentShaped` predicate choosing action for agent seats and
identity for human seats. There are no timestamps because a `Reply` has no durable time claim.
There is no per-agent hue.

Question turns reuse `questionCardOf` and `blocksToHtml`, but force the option renderer into its
read-only state whether the card is decided or not. Existing question, options, recommendation,
decision, and testimony remain visible. No Choose listener, ruling builder, editor, or question
write import exists in `margin.ts`; W8 makes these cards read-only forever in the new shell.

Obligation treatment is present if and only if the thread handle is in the one `unansweredFor`
set. Orange appears only on that dot/phrase and the visible and accessible wording is exactly
`waiting on you`. A synonym gate rejects `needs you`, `awaits`, and other obligation copy. A
landed reply is not treated as read merely because the margin painted it.

## The existing write door

All explicit mutations use the mounted editor's `dispatchRoot`, so its existing `onCommit` hook,
commit scheduler, `Client.commitLocal`, reliable `/txn` poster, refusal handling, and peer merge
remain the only post path.

- **Write to this document.** The dashed `Write to this document — @ a seat` door is a plain
  textarea/form. On a non-empty submit, build one record thread with `buildRecordThread`, apply
  that result to a temporary document, build its first turn with `buildReplyRich`, and dispatch
  the combined operations once. Parse manually typed mentions with existing `parseMentions`
  against `seatsInDoc`; do not build the Track-S menu or promise labels. Empty input mints
  nothing.
- **Reply.** Build through `buildReplyRich` against the current document and dispatch its existing
  transaction operations.
- **Resolve.** Build through `buildResolve` and dispatch its operations.
- **Comment on selection.** The adapter exposes a live `(from, to)` callback only after a margin
  is mounted. It builds with `buildComment`, dispatches through the same editor door, opens the
  new anchored thread, and focuses Reply. `toolbar.ts` sets `features.comment` solely from that
  callback's presence and hands it unchanged to `attachFloatingToolbar`; no other toolbar feature
  changes. This closes quiet-chrome audit row 23.

Builder or dispatch refusals go to the existing `callbacks.onRefusal`; a failed write leaves the
draft in place. No narrowed insert-only retry exists.

`main.ts` composes the two adapters in one expression so the toolbar asks for the margin's callback
after the inner margin mount has bound it. `margin.ts` also exposes the one mounted margin's
handle-opening door. The marked minimap seam calls it as follows: one dot opens that exact thread;
a cluster opens the full pane filtered to the cluster's original member handles. If no margin is
mounted (the existing isolated minimap test), the current transient panel remains the honest
fallback. Heading and change-tick activation are untouched.

## Geometry, tokens, and access

The static host is an `<aside aria-label="Conversations">` beside `#editor` inside
`#document-region`. `margin.css` makes that existing centered region a 660px document column,
40px gap, and 400px margin column; narrow viewports collapse to one column without changing DOM
reading order. The whole-app Paper board, not the isolated 360px study, owns this geometry.

Register labels use the kicker role, turns use the talk face, quoted document text uses the
document face, and seats use the address face. Every color, face, type size/leading, and radius is
a `tokens.css` role. Structural dimensions may be local; no raw hue, font stack, or radius is
minted. Actions use action green, identities use identity brown, and only canonical obligations
use obligation orange. Presence is never rendered.

The aside is a named landmark and programmatic focus target; rows, disclosures, forms, Reply,
Resolve, filter clearing, and tail expansion are native controls with visible token-based focus.
Activating a comment or minimap target focuses the opened card or composer. Announced counts and
state come from the same derived rows as visible text.

The present F6 registry is hard-coded in `web/keyboard-navigation.ts`, and the CLI's packaged
static-copy list is hard-coded in `tools/zettel-cli/build.mjs`. Neither file is in the granted
fence. The implementation will not disguise the margin as legacy `#pane`, duplicate F6 handling,
or leave a packaged `margin.css` request unresolved. These are advisor decisions before code:

- **F6 region:** recommendation — grant the two-line `keyboard-navigation.ts` region addition
  and its existing focused test so the margin is a real major region after the minimap and before
  the document.
- **Packaged stylesheet:** recommendation — grant adding `margin.css` to `build.mjs`'s existing
  shell asset list and its package-copy gate. A source-only link is not shipped behavior.

Without those grants, stop rather than implement an inaccessible or unpackaged surface.

## Red-first gates

### 1. `margin.test.ts`

Build a real editor fixture and canonical thread transactions, then prove:

- one `readThreads` call and one `unansweredFor` call feed each paint; record rows render first
  without changing derivation order, and peer/local document changes rederive rather than serving
  stale cached rows;
- the five-entry budget, resolved counts, exact-anchor clustering, full pane, and handle filter
  operate on the same rows and never create an inner scroller;
- a single handle opens one thread; a cluster's original handles filter the pane; absent mounting
  retains minimap's existing transient fallback;
- open cards show first/latest, the exact middle count, one-level branches via `foldBranches`, safe
  rich blocks, anchor/orphan text, and no invented timestamp;
- `unansweredFor` alone controls obligation orange and exact `waiting on you` copy; synonyms,
  presence, and agent-specific colors are absent;
- existing question cards show their state but expose no Choose or mutation door;
- compose atomically posts a real record thread plus first turn through editor commit, parses only
  manually typed mentions, and mints nothing for empty input; Reply and Resolve use the canonical
  builders;
- selecting text exposes the toolbar comment callback, writes one anchored thread, opens it, and
  focuses Reply; an unmounted adapter leaves `features.comment` false;
- opening, filtering, and repainting write no transaction and never clear an owed reply.

### 2. Static and CSS contracts

Extend only the granted static/CSS tests. Gate the new landmark and audit rows 23, 32–34, and 39;
the stylesheet link order; 660/40/400 geometry; raised-card padding/radius/hairline roles; document,
talk, and address faces; the obligation/action/identity separation; narrow-width collapse; native
focus; no nested overflow; and the closed ban on raw hues, radii, and font stacks.

### 3. Browser gate and Paper receipt

The dedicated Playwright file starts the real shell with record-scoped and anchored threads,
same-passage clusters, a long/branched thread, an owed and a non-owed thread, resolved rows, and
an existing question. It proves the 1100px geometry, register order/counts, open/tail/branch
behavior, plain record compose, Reply, Resolve, selection comment, read-only questions, exact
obligation vocabulary, minimap dot/cluster routing, and that read-only gestures add no transaction
or attention write. Reload proves every explicit write persisted through the existing post door.

Before requesting merge, run that fixture at the whole-app board's scale, capture the quiet margin,
and place a dated implementation artboard immediately beside **The margin, quiet — and talking to
an agent** in the Paper file. Compare spacing, typography, alignment, contrast, clipping, quiet and
stress states, make only targeted corrections, and finish the Paper edit.

## Verification, release, and stop

Before trusting a green result, verify every tested workspace package resolves inside
`.worktrees/shell-margin`, not the primary checkout. Run the focused margin/static/CSS tests,
Newsprint typecheck and full suite, the existing toolbar/minimap neighbor tests, the dedicated
Playwright gate, and the CLI package/install closure after the asset-list ruling. Report test
counts, not only exit status.

At Julian's explicit merge word, read the then-current `tools/zettel-cli/package.json`, take a
patch bump (this makes the shell fulfill already-ruled behavior rather than teaching a new verb or
flag), and add the same-commit changelog bullet: `Comment on selection now files an anchored thread
in the new-shell margin, closing quiet-chrome audit row 23.` Do not claim a number earlier and do
not merge from this worktree. Leave the primary on `main`.

After this plan commit, stop for `advisor/claude`. Implementation, Paper mutation, versioning, and
merge have not begun.
