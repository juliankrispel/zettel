# Dismissible transient contract plan

**Status:** approved by advisor ruling `2c3e36a2` on 2026-09-05 and implemented on branch
`cc/dismissible-contract`. W9 and release metadata land with the implementation. Merge is Julian's
word.

**Advisor amendment:** authored prose is not presentation state. Document and per-thread reply
drafts, including chosen mentions, survive dismissal in page memory and restore with the caret at
the end. Successful send, leaving the record, or ending the page clears them. The new-document
form still clears on dismissal. The resting reply door is a button with the quiet field's dress and
the accessible name “Reply to this conversation”; mention-menu, composer, and third Escape are
gated as three distinct depths.

**Implementation note:** the browser journey reuses the existing shell fixtures that already own
the required live shelf, change, mention/grant, thread, minimap, and staff states. This keeps one
keyboard contract across the suite without adding a second synthetic mega-fixture.

**Sources:** `2026-09-02-quiet-chrome-audit.md` rows 11, 22, 37, 39 and W1; the live
`2026-09-05-audit-walk.md` evidence for those five gaps; and Julian's 2026-09-05 ruling that all
Colophon transients share one dismissal, focus-return, clean-reopen, and lane contract.

## Cut and fence

Create one small focus/dismissal utility and one direct gate:

- `tools/newsprint/web/.shell/transient.js`
- `tools/newsprint/web/.shell/transient.test.ts`

Modify only the shell owners and their existing gates:

- `.shell/shelf.ts` / `shelf.test.ts`
- `.shell/changes.ts` / `changes.test.ts`
- `.shell/margin.ts` / `margin.test.ts`
- `.shell/minimap.ts` / `minimap.css` / `minimap.test.ts`
- `.shell/staff.js` / `staff.test.ts`
- `.shell/css-contract.test.ts`
- the existing shell browser gates for shelf, Changes, margin/mentions, minimap, and Staff
- `docs/superpowers/specs/2026-09-02-quiet-chrome-audit.md`, adding W9 in the implementation
  commit, not in this plan commit.

The implementation commit also carries the repository-required next patch version and changelog
entry in `tools/zettel-cli/package.json` and `tools/zettel-cli/CHANGELOG.md`. This is a visible bug
fix implementing already-ruled shell behavior, not a new invocation or output shape. The helper is
copied beside `staff.js`, which imports it directly, and is also bundled into the record shell.

No editor, model, record, transaction, transport, legacy Newsprint, persistence, or server change.
No dependency, prompt, draft store, transient registry, stack manager, or generalized state
machine. No product screenshot changes except the minimap rail focus ring. If a fix needs a
production file outside the owners above, stop and return to the advisor rather than widening the
slice.

## W9, filed with the implementation

Append a dated **W9 · One dismissible contract** after W8 in the parity spec, preserving Julian's
four clauses verbatim in substance:

1. Escape dismisses exactly one layer, innermost first, and never reaches an enclosing transient.
2. Escape, Cancel, and an available light-dismiss return focus to the control that opened that
   layer.
3. Dismissal leaves no presentation state to recover. Document and per-thread reply authored text
   and chosen-mention ranges survive in page memory and restore with the caret at the end; the
   new-document form clears.
4. A transient paints only in its owning lane.

Name the complete bound set there: shelf, shelf new-document form, Changes card, document composer,
thread reply composer, mention menu, grant confirm, staff grant/revoke confirms, and minimap hover
panel. Clarify the layer boundary with the two nested examples the implementation must preserve:
closing a mention or grant confirm does not discard its still-open parent composer; closing that
composer preserves authored text without preserving its open state. Closing the new-document form does not close the shelf; closing the shelf resets all
of its presentation state.

## One helper, no framework

Eight owners repeat the same final move, so the four-call-site threshold is crossed. Add one helper
that:

- listens for an unmodified Escape inside one supplied surface;
- ignores an event already handled by a deeper layer;
- prevents the browser default and stops propagation before invoking that layer's close callback;
- invokes a supplied focus-return callback after closing; and
- exposes the same dismissal function for Cancel or light-dismiss and a teardown for listeners.

The helper owns only event consumption, one close invocation, and exact focus return. The caller
continues to own whether closing means `hidden = true`, `hidePopover()`, removing a card, repainting
the margin, and which values are cleared. A focus callback, rather than a stored element, lets the
margin return to a door that its synchronous repaint recreated. Do not add an open-state registry,
layer numbers, content/reset callback vocabulary, selector lookup, animation, or storage.

The helper gate nests two ordinary elements and proves one Escape calls only the inner close and
focus target; a second Escape reaches the outer layer. It also proves direct Cancel/light-dismiss
use returns the exact opener and teardown removes the listener. Caller tests own clean-state and
lane assertions.

## Row 11 — shelf and new document

Give the nested form one close function. It hides the form, clears Headline and status, restores
the Create button, and focuses the existing `#shelf-new-toggle`. Escape inside the form and Cancel
both use it. Because the inner Escape is consumed, the native dialog remains open. The next Escape,
now at shelf depth, uses the native dialog cancellation and the existing close event to return to
`#documents`.

The shelf's close path resets presentation, not data: close the new form and More/Waiting/Unfiled
disclosures, clear Quick Find and its filter, and restore Arrangement before the next ordinary
open. Keep the page-lifetime index/ETag cache; cached record data is not transient UI state and
avoids turning dismissal into a network penalty. `openWaiting()` may still deliberately open the
fresh Waiting disclosure after the reset.

Extend `shelf.test.ts` with both keyboard layers and both Cancel paths. Type a headline and refusal
status, dismiss, assert the shelf is still open, focus is exactly New document, and reopen to an
empty enabled form. Then close the shelf by Escape/backdrop, assert exact Documents focus, reopen,
and prove search, view, and disclosures are at their defaults while the cached index remains.

## Row 37 — Changes

Keep the native `popover="auto"`; the platform already supplies top-layer placement and
light-dismiss. Bind its Escape and closed-toggle paths to the shared focus return, with the Settings
`Changes` button as row 37's canonical opener. Closing repaints the card body, which already removes
open ink disclosures and watchers, so reopening starts clean. Do not add stored card contents or a
second popover state.

The indicator may continue to expose the same native popover, but its own dismissal returns to the
actual indicator when that was the opener; the row-specific browser path opens from Settings and
asserts the exact overflow `Changes` control. Track the opener only for the lifetime of the current
open popover and clear it on close.

Extend `changes.test.ts` with native-popover stubs: open from both existing controls, open an ink
disclosure, Escape, and light-dismiss. Assert one close, exact opener focus, cleared opener/open
state, and a closed disclosure on reopen. Preserve the existing no-write/read-ledger assertions.

## Row 39 and nested margin transients

### Document composer

One local close path clears `composeOpen`, preserves `composeDraft` and `composeMentions` in page
memory, repaints, then focuses the newly rendered `.margin-compose-door`. Escape and Cancel share
it. A refused submit is not a dismissal and continues to preserve its draft and structural mention
ranges.

### Thread reply composer

Turn the current resting one-line `Reply…` field into the composer's visually identical door: a
button with the same quiet field dress opens the existing textarea/actions in place. This gives the
ruled focus destination a stable semantic control without changing the resting visual. Keep a
single open-reply handle in the existing margin-local state; opening focuses the textarea. Escape
or Cancel preserves only that thread's reply draft and chosen-mention ranges, closes the form, and
focuses that thread's recreated Reply door. Sending still clears the draft and returns to the
thread reading. Ordinary editor/peer repaint while the composer remains open continues to preserve
the live draft. Successful send clears it; leaving the record or page clears the page memory.

Do not add a confirmation prompt. The browser walk must type real content before Escape and report
if silent preservation feels surprising without changing the ruled behavior.

### Mention menu and grant confirm

The textarea is the mention menu's opener. Escape and blur/light-dismiss remove the listbox, clear
its active option/matches/open bookkeeping, and return focus to that textarea without changing the
parent composer's bytes or caret. The mention handler consumes Escape so the parent composer does
not also close; a second Escape closes the composer while preserving its authored draft.

The grant card is one layer above the parent composer and uses that textarea as its canonical
opener because the chosen menu option is removed when confirmation opens. Cancel or Escape removes
only the confirm and its snapshot, then returns the exact textarea value, selection, structural
mention ranges, and focus. That retained draft belongs to the still-open parent layer. A second
Escape then dismisses the composer and preserves it in page memory. Grant success and grant refusal retain their
existing transactional/refusal laws.

Extend `margin.test.ts` with one nested sequence for each composer: open, type, open/dismiss a
mention, open/dismiss a grant confirmation, then dismiss the composer. Assert the exact focused
element after every Escape/Cancel, one layer per key, zero record writes on dismissal, a clean
surface with the authored draft restored at caret-end on reopen, and continued draft survival
across a non-dismissal repaint/refusal. The reply
arm uses two threads to prove one dismissed reply cannot leak into another.

## Staff confirms

Keep grant and revoke cards inline in their staff card. Route Cancel and Escape through the shared
dismissal, remove the card, and focus the exact `not granted`/`Revoke` trigger that opened it. Clear
the remembered trigger when the card closes; opening another confirm first dismisses the old layer
cleanly. Refusal remains an open, retryable confirmation and is not treated as dismissal.

Extend `staff.test.ts` for both grant and revoke: Escape, Cancel, exact trigger focus, clean reopen,
no MCP call, and no stale confirm after a polling repaint. Preserve the current irreversible copy
and refusal retry tests.

## Row 22 and W1 — minimap panel and rail lane

Keep one collapsed rail and the existing panel; add no expanded-mode preference. With `#minimap`
focused, Enter or ArrowRight builds the panel from the current mounted target reading, opens it,
and focuses its first target. The panel's scroll area gets the legacy row-22 vocabulary and
behavior: `Show earlier sections` and `Show later sections` page its own list by roughly one view,
and each cue is present only while content exists in that direction.

Escape anywhere in the panel consumes one layer, hides and empties it, removes its top/scroll/body
hover state, and focuses `#minimap`. Reopening rebuilds from current targets at the top; no prior
target, scroll offset, hover flag, or open flag survives. Existing pointer hover may still open the
same panel, but leaving/light-dismiss uses the same clean close path. Heading/thread/ink activation
continues to navigate through the existing functions.

Fix W1 at resolved paint geometry, not with a presence assertion. Keep the 44px rail lane and move
the focus treatment and viewport band fully inside it; every heading stroke, thread dot/cluster,
new-ink tick, viewport band, and the focus outline's resolved outer edge must satisfy:

```text
rail.left <= painted.left <= painted.right <= rail.right <= editor.left
```

Prefer an inset outline/band adjustment over widening or moving the document. The panel remains
within its declared `#minimap` overlay host and viewport; all margin transients remain within the
margin column, shelf children within the shelf, Changes within the viewport, and staff confirms
within their staff card. Do not change document measure, gap, or responsive breakpoints.

Extend `minimap.test.ts` for Enter/Right, exact first-target focus, earlier/later paging, Escape,
clean rebuild, current-target refresh, and no second-layer close. Extend the rendered Chromium CSS
contract to compute the outline width/offset and every rail child's rectangle; `getBoundingClientRect`
alone is insufficient because it omits the outline. Gate the same containment in light and dark
tokens.

## One real keyboard gate

Create one signed four-heading fixture with an unseen peer change, a crowded thread cluster, a
replyable thread, and one configured-but-ungranted runner. Use its shell and Staff routes in one
Playwright test. After navigation, use F6, Shift+F6, Tab, Enter/Right, Escape, typing, and Cancel
only—no click, hover, mouse, or programmatic product invocation—to walk:

1. shelf → filled new-document form → Escape/Cancel → clean reopen → outer Escape;
2. Settings Changes → nested disclosure → Escape/light-dismiss → exact opener → clean reopen;
3. document composer → mention menu → grant confirm → one Escape per layer → draft restored at caret-end;
4. thread reply door → filled reply composer → Escape/Cancel → exact door → draft restored at caret-end;
5. minimap rail → Enter and Right panel opens → earlier/later controls → Escape to rail;
6. Staff grant and revoke confirms → Escape/Cancel to their exact triggers.

Run the journey at 768px with dark mode active, so the difficult responsive geometry and token
scheme are not separate unwalked claims. At every open surface, assert the owner/viewport rectangle,
horizontal scroll absence, and exact active element; at every reopen, assert no stale presentation
state and restore only the ruled authored draft and mention ranges at caret-end. Compare transaction filenames and bytes
before/after every dismissal arm so no UI-only gesture writes the record.

Run a second light-theme desktop geometry assertion only for W1. Focus the rail, calculate its
resolved painted extents including outline, verify every stroke/band is contained before the
document boundary, and capture exactly one focused-rail screenshot at
`testInfo.outputPath("minimap-focus-ring.png")`. No other screenshot or visual-regression suite is
added.

## Verification and handoff

Red first, then run from worktree-local packages (verify their `realpath` before trusting results):

1. focused Vitest for `transient`, shelf, Changes, margin, minimap, staff, and CSS contract;
2. `pnpm --filter @zettel/newsprint test` and `pnpm typecheck`;
3. the dedicated Playwright gate plus the existing shell minimap, Changes, mention, Staff,
   skeleton, and margin-in-place gates;
4. `pnpm --filter zettel test`, package/build closure, and version/changelog gates.

Then walk the running default shell with the same keyboard-only sequence, including a real filled
document and reply draft. Report whether silent preservation felt surprising without inventing a prompt.
Report counted tests, the screenshot path, and the five audit-row outcomes to the advisor. Stop
there. Do not merge until Julian explicitly says to merge.

## Advisor review targets

1. **Reply door semantics:** recommendation — the resting `Reply…` control becomes a button with
   identical dress, because focus cannot both open a textarea and be returned to that same focused
   textarea in a closed state. This is the smallest honest implementation of “the door that opened
   it” and is the only intended semantic DOM change.
2. **Nested clean state:** recommendation — dismissing mention/grant clears only that inner layer;
   the parent draft survives until the parent composer itself is dismissed. Otherwise one Escape
   would reach past the innermost layer in effect even if not in event routing.
3. **Changes' two openers:** recommendation — preserve both existing entry controls and return to
   the actual opener; the mandated row-37 acceptance path opens from the Settings control and
   therefore lands there exactly.
4. **Lane definition:** recommendation — rail paint is bounded by the 44px rail and document edge;
   other transients are bounded by their existing owner (shelf, viewport, margin, staff card, or
   minimap overlay host). This closes W1 without undoing the already-ruled overlay panel.
