# Track S — the mention menu as a promise ledger

**Status:** plan for `advisor/claude` review before implementation. Branch
`cc/track-s-mentions`, worktree `.worktrees/track-s-mentions`. No implementation, Paper mutation,
versioning, or merge begins until the advisor has reviewed this commit. Merge remains Julian's
word.

**Sources:** Track S and the fixed doctrine in
`docs/superpowers/specs/2026-09-03-agents-kickoff.md`; W7 in the complete quiet-chrome audit; the
approved record-scoped-thread spec; the current `.shell/margin.ts` / `.css` / tests and the margin
plan's explicit Track-S exclusion; the concurrent staff plan at `c624b870`, specifically its
read-only `GET /.well-known/zettel/staff` runner projection; the Paper boards **Summon, from a
record** in *Colophon agents* and the margin column of **The whole app — a big document** in
*Colophon quiet*.

## Cut, fence, and dependency

Modify exactly:

- `tools/newsprint/web/.shell/margin.ts`
- `tools/newsprint/web/.shell/margin.css`
- `tools/newsprint/web/.shell/margin.test.ts`
- `tools/newsprint/e2e/shell-mention-menu.e2e.ts` (new)

The mandatory release bump and changelog entry are deferred to the landing commit and are the only
release-only exception to that fence. No model, marginalia, runner config, butler, staff page,
shell boot, legacy composer, presence, roster, or working-state file changes.

Implementation waits for the concurrent staff slice's `GET /.well-known/zettel/staff` endpoint to
land on `main`, then consumes its existing `runners[].seat` projection. Track S performs only the
small trust-boundary check it uses — a successful object response with a `runners` array whose rows
carry string `seat` fields — and ignores the staff page's other machine, run, and grant facts. It
does not read `runners.json`, import `runners-config.ts`, call `readRunnersChecked`, add a route, or
build another server-side runner reading. Do not invent a provisional endpoint while the staff
work is in flight. If the landed response cannot supply exact seats without another field, stop and
ask rather than widening either slice.

## One addressability fold

Each time an `@` menu opens, derive its rows from exactly two inputs:

1. `seatsInDoc(editor.doc)` for record testimony;
2. the machine runner seats returned by `GET /.well-known/zettel/staff`.

The eligible union is exact runner seats plus in-document human-shaped seats, excluding the
current seat. Reuse the existing `agentShaped` convention: an agent-shaped seat which appears only
in record history is testimony, not an answerability promise, and is omitted under W7. Collapse an
overlap by exact seat; runner-backed wins. No roster, working claim, grant list, byline scan, or
presence signal enters this fold.

Rows use only these two visible and accessible promises:

- exact runner match: `answers in minutes`
- otherwise: `sees it next time they read`

There is no third phrase, availability synonym, timestamp, live dot, per-agent hue, or "here now"
state. Reuse the legacy menu's pure match/rank and above/below placement helpers, but not its
presence-shaped row copy. Fetch the staff snapshot on the closed-to-open menu transition so every
opening gets the endpoint's fresh `readRunnersChecked` projection without refetching per keypress.
A failed or malformed GET can safely omit runner-only rows; it must never relabel an agent-shaped
historical seat as a human or make a promise from stale presence.

## One transient textarea controller

Add one small DOM helper inside `margin.ts`, attached by both `renderCompose` and
`renderReplyForm`. It owns only the currently open listbox and active option:

- a collapsed caret after a boundary `@query` opens and filters the menu;
- pointer selection and ArrowUp/ArrowDown plus Enter/Tab choose an option;
- Escape, blur, an invalid query, or destruction removes the menu;
- dismissal does not change the textarea value, selection, draft, record, or presence;
- choosing uses `HTMLTextAreaElement.setRangeText` to replace only the active `@query` with
  `@seat `, restores the caret, and records that exact chosen token range in the existing
  reader-local draft state.

The listbox is transient absolute chrome, not another margin row and not a scroller for the margin.
The textarea remains a plain native textarea: no contenteditable, chip, rich-input document,
preview, local storage, server state, or transaction is introduced. The helper removes every
listener and node with the existing margin teardown.

Use the existing native listbox pattern: the textarea carries `aria-expanded`, `aria-controls`,
and `aria-activedescendant`; each row is a real `role="option"` button with `aria-selected`. The
visible row and its accessible label both contain the same seat and the same canonical promise.
Pointer-down keeps the textarea caret long enough for the click to choose the active query.

## Chosen means structural; typed keeps today's rule

The bootstrap gap closes without widening `parseMentions`' vocabulary.

Keep a minimal `{seat, from, to}` list beside each existing compose/reply draft. Reconcile those
ranges over ordinary textarea input as one contiguous replacement: edits before a chosen token
shift it, edits after it leave it alone, and an overlapping edit drops its chosen provenance. A
range is trusted at submit only while the draft still contains its exact `@seat` token.

At submit, turn only those surviving chosen ranges into `ReplyInputBlock.objects`, then run the
existing `parseMentions(..., seatsInDoc(doc))` over that block. `parseMentions` already preserves
structural objects while converting other eligible text, so this gives both required paths without
a new parser:

- a runner-only seat chosen from the menu is a real mention object and summons;
- the same runner-only token typed by hand remains plain text until that seat has written here.

Compose continues through `buildRecordThread` + `buildReplyRich`; Reply continues through
`buildReplyRich`; both keep the existing single `dispatchRoot` door. A refused write retains the
draft and chosen ranges. A successful write clears both. The menu itself never writes.

## Red-first gates

### `margin.test.ts`

Add focused gates around the real mounted margin:

1. The addressability fold contains a runner-only seat and an in-document human, deduplicates an
   overlap in favour of the runner promise, excludes self and a runner-less agent-shaped historical
   seat, and contains no roster/working/presence input. The standing transposed gate reverses the
   two source orders and proves promises join by exact seat rather than row position.
2. Compose and thread Reply both open on `@`, filter by full seat and tail, wrap with arrow keys,
   choose with keyboard and pointer, and close on Escape/blur without changing the plain textarea.
3. Every visible and accessible option says exactly one canonical promise. A synonym gate rejects
   `here now`, `away`, `fresh mind`, `later`, `online`, and obligation vocabulary.
4. A menu-chosen runner seat absent from `seatsInDoc` becomes a structural mention on Compose and
   Reply. The transposed control types that same seat manually and proves it remains prose. An
   overlapping edit to a chosen token also drops provenance rather than minting a changed seat.
5. Failed dispatch keeps draft plus provenance; success clears them. Opening, navigating,
   dismissing, a failed or malformed staff GET, and repainting after a peer write mint no
   transaction and no presence state. The fetch gate names the existing endpoint and GET method.
6. Source/CSS contracts pin the four-file fence, plain `<textarea>`, real listbox/options, canonical
   token roles, visible focus, above/below placement, no raw hue/font/radius, and no inner margin
   overflow.

### `shell-mention-menu.e2e.ts`

Start the real shell on an isolated record. Add one harmless exact runner entry to that session's
XDG config after startup and prove `GET /.well-known/zettel/staff` publishes it before opening the
menu, rather than using a fixture-only browser injection. Seed an in-record human and an
agent-shaped historical ghost.

Prove in Chromium that:

- Compose offers the runner-only seat with `answers in minutes` and the human with
  `sees it next time they read`, while the ghost is absent;
- keyboard selection of the runner-only seat submits a real record-scoped structural mention and
  survives reload; manually typing the same absent seat in a second post remains prose;
- an open thread's Reply menu repeats the same promises and pointer selection mints the structural
  mention there;
- Escape restores the byte-identical textarea and all read-only menu gestures leave the
  transaction count unchanged;
- the listbox stays inside the viewport, preserves the textarea caret, and does not create
  horizontal or nested margin scrolling;
- runner and record rows arrive in transposed orders and every promise remains attached to its
  exact seat.

Keep the transposed assertion in the same real scene rather than creating a weaker fixture which
only checks row count.

## Verification, Paper receipt, and landing stop

Before trusting any green result, make the worktree's Newsprint package links resolve inside
`.worktrees/track-s-mentions`, never into the primary checkout. Run the focused margin unit test,
the existing shell-margin neighbour e2e, the dedicated mention-menu e2e, Newsprint typecheck and
full unit suite, then the CLI package/install closure because the shipped shell asset changed.
Report test counts, not only exit status.

Before requesting merge, open the menu in the real whole-app margin at the board scale, capture it,
and add a dated implementation receipt immediately beside **Summon, from a record** in the
*Colophon agents* Paper file. Compare spacing, typography, contrast, alignment, option lanes,
focus, clipping, and both canonical promises; make only targeted corrections and finish the Paper
edit. The capture uses the board's 1440×900 frame; the standing transposed data gate remains green
in that captured scene.

At Julian's explicit merge word, read the then-current `tools/zettel-cli/package.json`, apply the
smallest semver bump required by the repository rule, and add the same-commit changelog entry. Do
not claim a version now, merge from this worktree, push, or touch the primary's unrelated record
files.

## Advisor review targets

1. Confirm W7's fold: exact runners plus in-record humans; historical agent-shaped ghosts remain
   visible as testimony elsewhere but never receive a next-read promise.
2. Confirm chosen-range provenance plus existing `parseMentions` is the narrow bootstrap fix; a
   global runner-seat parse vocabulary would silently change manually typed mentions and is
   rejected.
3. Confirm the staff GET endpoint is a hard dependency and Track S adds no second server-side
   runner-table read; its only client projection is `runners[].seat`.
4. Confirm one transient native-textarea controller serves Compose and Reply, with no rich input,
   presence, or durable state.
5. Confirm the implementation receipt belongs beside **Summon, from a record**, and merge remains
   Julian's word.

After this plan commit, stop for `advisor/claude`.

> *This was generated by AI during triage.*

## Follow-up issue — signed-record grant-aware mention promise

**Category:** bug

**State:** needs-triage

The mention menu currently labels every configured runner `answers in minutes`. On a signed record,
that promise is false when the runner seat has no grant on this record: the structural mention lands,
but dispatch correctly refuses it with `no grant`, so the runner cannot answer there.

Acceptance criteria:

- unsigned runner seats keep `answers in minutes`;
- signed-record runner seats with a grant keep `answers in minutes`;
- signed-record runner seats without a grant use the exact unavailable phrase ruled on the board
  (candidate: `not yet granted on this document`);
- the menu reads grant state from the existing staff record projection, without adding a second
  runner or grant parser; and
- choosing a seat preserves the existing structural-mention and dispatch behavior.

Out of scope: granting seats, adding grant UI, or changing dispatch policy and decision logging.
