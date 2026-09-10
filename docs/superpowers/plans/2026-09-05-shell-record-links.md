# Default-shell record and passage links — evidence and plan

**Branch:** `cc/shell-record-links`

**Base:** `5e4df3c9`

**Status:** plan only; awaiting `advisor/claude`. No production change, release metadata, or merge is
part of this commit. Merge remains Julian's word.

## What the new shell already changed

The two old plans describe a page which no longer exists. Their laws still matter, but most of
their navigation machinery is already present in the default shell:

- `.shell/boot.ts` owns one page-lifetime shelf snapshot and refreshes the mounted editor when that
  snapshot changes. A record hop does not issue a second index read.
- A record is a replaceable `RecordSession`: client, editor, scheduler, event stream, and record
  listeners close together before the next record mounts.
- `createRecordNavigator` is the sole `popstate` owner. Its state names the record, it preserves the
  seat query, suppresses the paired `hashchange`, and restores a fragment only after the record that
  owns it has mounted.
- `createPassageHashCoordinator` already owns in-record fragment pushes and `hashchange`, but no
  `popstate`. This is the approved collision fix, already implemented.
- `POST /.well-known/zettel/records` is now a real browser birth door, used by the shelf's New
  document form. The legacy offer's statement that the browser has no write path is stale.
- `GET /<name>/backlinks` already uses the existing process-lifetime, transaction-counted sweep.
  Rendering its answer does not require another shelf read or a new fold.

The missing work is therefore attachment, not another router, index, sweeper, or record-session
abstraction.

## Pin audit

| Approved ruling | What still binds here | What the shell already supplies |
|---|---|---|
| Reading never births | A render, hover, completion open, dangling-link click, backlink read, and preview must issue no write. Only an explicit **Create record** confirmation may POST. | The birth endpoint is separate from every GET and editor read. |
| One global shelf is one blast radius | A missing/error shelf is unknown, not an empty shelf: do not paint links as dangling and do not offer an empty completion list as if it were complete. | `shelfIndex.error` and the nullable `shelf` getter already carry that distinction for the page lifetime. |
| One resolver and one scanner | Shell behavior must route through `installRecordLinks`, `linkMatches`, `outcomeFor`, and `shelfFromEntries`; no shell copy of name resolution or `[[...]]` parsing. | The editor already paints through `recordLinkDecorations`; the adapter merely lacks a shell call site. |
| `unresolved-path` is an observation, never “moved” | Do not collapse a future missing path into `dangling`, and never silently follow a same-named record elsewhere. | Nothing in current `main` has landed the approved record-path mark or fourth outcome, so the shell cannot currently produce this state. See the explicit fence below. |
| Path-keyed membership keeps name-keyed URLs | A resolved target is handed to the navigator by its current shelf name; the URL remains a name route. | `recordNavigator.follow(name)` and `shellPathFor(name)` already implement this. |
| Shelf staleness is deliberate | Completion and click resolution read the live page-lifetime getter. They neither capture the boot value nor force a fresh read. | `onIndex` updates `shelfIndex` and refreshes the editor; SSE invalidates the same shelf mount. |
| Plain navigation is intercepted; browser gestures survive where a real anchor exists | Backlink anchors keep their `href`; only a plain primary click is routed through `recordNavigator.clicked`. Decorated body links gain keyboard link semantics and route through the existing adapter. | The navigator already owns the plain-click predicate and history push. |
| Passage handles can collide across records | No new `popstate` listener and no direct history mutation. All record movement uses the navigator; all in-record passage movement uses `passageHash.followLink`. | The state-stamped navigator and suppression protocol already close the collision. |

### The path-mark boundary is not silently weakened

The 2026-09-01 design's autocomplete is larger than this fenced shell port. It says acceptance
inserts a non-expanding `record` mark carrying an absolute path, extends the shared scanner and
resolver with `unresolved-path`, changes arrangement dedupe, and measures the added per-keystroke
mark cost. None of that implementation exists on `main`: `BlockReading` exposes no record mark,
`LinkOutcome` has three arms, `CLASS_FOR` has three classes, and `record-links-adapter.ts` re-reads
only visible text before calling the name resolver.

Adding a path mark only in `.shell/links.ts` would be worse than omitting it: the decoration could
resolve by path while the unchanged click adapter silently followed the same text by name. That is
the exact forbidden fallback. Changing the adapter or growing a shell-local path resolver would
also violate this kickoff's instruction to consume the shared logic as it stands.

Therefore this slice completes names from the current shelf into literal `[[current name]]` text,
the grammar the existing shared scanner and adapter actually understand. It does **not** claim
collision durability, does not mint a `record` mark, and never labels an absent name
`unresolved-path`. The approved path-mark work remains a named follow-up,
`cc/path-backed-record-links`, covering the shared model/reading/resolver/arrangement changes as one
slice. Advisor review must either uphold that fence or explicitly widen this plan; there is no
honest halfway implementation.

## View decision: reuse, adapt, or plain DOM

Use all three choices, at their existing ownership boundaries:

1. **Reuse directly:** `installRecordLinks`, `createBacklinksFootPresenter` (and therefore
   `BacklinksFoot`), and `attachAnchorPreview`. They already contain the tricky behavior: coalesced
   decoration spans, failed-vs-empty backlinks, URL escaping and seat carriage, hover grace, touch
   activation, caret preservation, and liveness copy. Re-authoring any of those in the shell would
   fork logic and tests.
2. **Adapt the legacy offer view:** extend `createRecordLinkOfferPresenter` with an optional
   explicit-create callback. The legacy page omits it and retains its command-reveal behavior; the
   shell supplies it and renders **Create record**, pending, refusal, and dismiss states. Preact is
   justified here because the existing tested presenter already owns the offer state and wording;
   a second shell banner would be the duplicate.
3. **Use plain DOM for completion and passage-copy controls:** neither has a legacy view, both are
   small session adapters around editor selection, the page shelf snapshot, and the current URL.
   Preact would add a second state owner without reducing the code. The listbox still carries the
   native accessibility contract (`role=listbox`, `role=option`, active descendant, arrows,
   Enter, Escape, and pointer selection).

No new dependency, component framework, generalized menu, navigation facade, or store is needed.

The expected production diff is deliberately narrow: add `.shell/links.ts`; modify `.shell/boot.ts`,
`.shell/index.html`, and `.shell/document.css`; and adapt `record-links-offer.tsx`. The shared
`record-links-adapter.ts`, `backlinks-foot.ts`, `backlinks-view.tsx`, `anchor-preview.tsx`,
`navigator.ts`, and `passage-hash.ts` stay unchanged. Tests sit beside the new shell controller and
offer, plus one dedicated shell e2e.

## Runtime shape

Add one import-safe `.shell/links.ts` record-session controller. `boot.ts` constructs it after the
editor and margin have mounted and destroys it from the same `RecordSession.close()` that destroys
the editor. Its inputs are concrete callbacks and existing objects: the editor, editor/margin and
reserved UI hosts, a live `IndexAnswer | null` getter, `recordNavigator.follow/clicked`,
`passageHash.followLink`, the current record base, `fetch`, shelf invalidation, and the birth-receipt
writer. It owns no page-level navigation state.

The static shell gains a narrow document column containing the existing `#editor`, a quiet
`#passage-link-tools` row, and `#backlinks-foot-host`; `#margin` remains the second grid column.
`anchorPreviewHost(document.body)` supplies its own external host, as designed. This is the minimum
structure that keeps Preact roots and buttons outside the contenteditable document without putting
anything in `margin.ts`.

### Resolved and dangling record links

Mount `installRecordLinks(editorHost, ...)` unchanged:

- `shelf` rebuilds from the current valid `shelfIndex.docs`; error or absence returns `null`.
- `navigate` calls `recordNavigator.follow(resolved.doc.name)`. It swaps records in-shell,
  preserves the seat, pushes one history entry, and leaves the page shelf alive.
- `offerCreate` only opens the presenter. That click and every prior read remain write-free.

After each editor paint, normalize only the three decorated span classes. A resolved span becomes
`role=link`, `tabindex=0`; a dangling span becomes a keyboard-operable offer control; an ambiguous
span remains non-actionable. Plain Enter delegates to `.click()`, so the shared adapter remains the
one owner of what the text means. Do not replace editor-owned spans with anchors or buttons: that
would mutate the projection DOM behind the editor's offset map.

Change the document dress so resolved record identity uses `--identity` for ink, underline, hover,
and focus. Dangling stays a dotted invitation and ambiguous stays dashed/muted; neither is painted
as danger. `--action` remains for acts such as **Create record**, not for the record's name.

The shell's adapted offer invokes the existing birth endpoint only from **Create record**. It
validates the JSON response, stores the returned key note under the existing receipt key, invalidates
the page shelf snapshot, dismisses the offer, and follows the returned record name through the
navigator. Cancel, Escape, refusal, and duplicate clicks produce zero or one POST as appropriate;
the button is disabled while pending. No `Client`, filesystem call, or new endpoint enters the
browser.

### Completion from the held shelf reading

The controller listens to the mounted editor's ordinary `input`, `keydown`, composition, selection,
and subscription seams. A small pure reading finds the collapsed caret's `BlockReading`, maps the
record offset through `inlineSegments`, and finds the incomplete suffix after the nearest unmatched
`[[`. This prefix is not yet a link, so it is the only syntax the completed-link scanner cannot
answer; acceptance is gated to produce exactly one `linkMatches` result. It refuses an inline-object
crossing and any nested surface whose selection is not the document editor.

With a valid shelf snapshot, the suffix after `[[` is passed to the existing
`matchingDocuments(shelfIndex.docs, query)`. The list paints at the caret, never fetches, and updates
when the page snapshot changes. Arrow keys move the active option, Enter or pointer selection
replaces the open token with `[[${doc.name}]]` in one editor dispatch and returns the caret after
the closing brackets; Escape dismisses only the menu. Composition, an invalid shelf, a non-collapsed
selection, closing brackets, blur, or record teardown closes it. Acceptance writes document text;
merely opening or declining completion writes nothing.

Do not add fuzzy ranking, a result cap, storage, or a second index reader: Quick Find's existing
ranking and the page's existing list are the product decision.

### Passage fragment, copy, and preview

An anchored thread's passage is the live block containing `thread.anchor.from`, using the same
`doc.store.blockAt(anchor.from)` reading the current margin uses for placement. A record-scoped
thread has no passage and therefore cannot truthfully mint a passage fragment. If an anchored mark
has no resolvable block, leave the URL unchanged and keep the thread readable; do not substitute a
neighboring record or a thread handle for a block handle.

Because `margin.ts` is fenced and is being rewritten, the links controller observes the margin's
semantic DOM contract rather than its component classes: one `[data-thread][aria-expanded=true]`
identifies the open conversation. On a change of open anchored thread it derives the block handle
and calls `passageHash.followLink(handle)`. This catches row, inline-anchor, minimap, preview, and
programmatic openings without adding a second opener or editing margin code. Repaints of the same
open thread do not push duplicate history entries.

`showPassage` remains the one fragment-arrival path in `boot.ts`. It additionally synchronizes the
quiet **Copy passage link** control from `location.hash`; the same paint runs after an explicit
follow, initial hash restore, `hashchange`, and navigator history movement, so Back to an empty
fragment cannot leave a stale copy affordance. Copy uses the existing `copyText(location.href,
window)` helper and reports success/refusal in a polite status. It never rewrites history.

Attach `attachAnchorPreview` directly to the mounted editor and an external host. Its `previewFor`
reads the already classified thread: first live reply author/text, honest unclaimed time when no
claimed-time source is held, and `removed` for the same orphan state the margin reports. Its Open
thread callback calls the existing `openMarginThreads([handle])`; the semantic open-state observer
then supplies the fragment through the normal path.

The natural eventual duplicate of **Copy passage link** is the opened margin card. That half is
deferred to `cc/margin-passage-link` after `cc/margin-preact` lands. This slice ships the control in
the document column and never touches `.shell/margin.ts` or its stylesheet.

### Backlinks foot

Create `createBacklinksFootPresenter(backlinksHost, location.search)` once and render one async
`GET ${recordBase}/backlinks` answer after each record mount. Clear the previous foot at session
close and generation-guard the response, so record A cannot paint under record B. Pass `null` on
failure and `[]` on a real empty answer, preserving the presenter's existing distinction.

Delegate clicks from the foot's real anchors to `recordNavigator.clicked`, deriving the record name
with `shellNameFromPath`. The anchor's existing `href` remains the fallback and preserves modified,
middle, new-tab, and status-bar behavior. This consumes the existing fold exactly once per mounted
record and adds no shelf read, so row 26 is cheap enough to include.

## Gates before implementation is called complete

### Import-safe unit and integration gates

- New `.shell/links.test.ts`: resolved/dangling/ambiguous semantics come from the shared adapter;
  resolved Enter follows once; ambiguity is inert; coalesced spans invent no name; teardown removes
  every listener/observer/Preact root.
- The same gate opens a dangling offer through read and hover with zero POSTs, dismisses with zero,
  then confirms once and asserts one validated birth POST, one shelf invalidation, one receipt, and
  one navigator follow. A failed birth stays on the offer and follows nowhere.
- Completion proves zero index reads, `matchingDocuments` order, keyboard/pointer acceptance, one
  dispatch, correct caret placement, object-aware offset translation, IME refusal, Escape, shelf
  error/late snapshot, and record teardown. It also asserts no `record` mark was invented under this
  plan's explicit path-mark fence.
- Passage gates open live and collapsed-anchor threads from both an inline anchor and a margin row,
  assert one block fragment and no duplicate push on repaint, keep document-scoped threads
  fragment-free, copy the exact seated URL, and clear the control when history returns to an empty
  hash.
- Preview gates reuse `anchor-preview.test.tsx` for interaction details and add only shell wiring:
  external host, honest state, and Open thread through `openMarginThreads`.
- Backlinks wiring proves mounted/empty/error/stale-generation results, a real seat-carrying anchor,
  plain-click in-shell navigation, and modified-click fallthrough. Existing
  `record-links-live.test.ts` and `backlinks-view.test.tsx` remain the component authorities.
- Extend `.shell/boot.test.ts` only for lifecycle: one controller per record, old controller closed
  before the new one mounts, initial fragment after mount, and page-level coordinator destruction.
- Extend `.shell/css-contract.test.ts` to require `--identity` and forbid `--action` in the resolved
  record-link rule, while retaining non-colour distinctions and focus visibility.

### Browser gate and literal receipts

Add `tools/newsprint/e2e/shell-record-links.e2e.ts` with real temporary records and the default
shell. In one seated page it proves:

1. resolved click swaps records without increasing `PerformanceNavigationTiming`, keeps `?as=`, and
   Back restores the prior record;
2. opening and dismissing a dangling offer leaves every record transaction directory unchanged,
   while explicit Create births exactly one record and follows it;
3. typing `[[` filters from the already-held shelf response, accepts a row, and the resulting link
   follows in-shell;
4. an anchored thread previews on hover, opens in the existing margin, writes its block fragment,
   exposes and exercises Copy passage link, and survives a Back traversal involving another record
   with the same serialized block handle without restoring the wrong passage; and
5. the target record's existing backlinks endpoint paints its quiet foot and its plain link returns
   in-shell.

Before merge, capture and inspect at original resolution—not a transposed comparison:

- `/private/tmp/shell-record-links-row-25-light.png`: light, 1440×1000, resolved and dangling ink,
  the explicit create offer, and an open completion list.
- `/private/tmp/shell-passage-row-27-dark.png`: dark, 1440×1000, anchor preview, opened conversation,
  and the document-column Copy passage link control.

Run the focused Vitest files, the shell Playwright gate, the browser bundle build, and TypeScript
build after verifying `realpath` for workspace packages points inside this worktree. No elapsed-time
threshold is added; request counts and `PerformanceNavigationTiming` identity are the stable gates.

## Collision and release fence

Do not modify `.shell/margin.ts` or `.shell/margin.css`. Do not touch shelf/changes/minimap/staff
dismissal code. Rebase only after `cc/margin-preact` and `cc/dismissible-contract` are settled, then
re-run the semantic `[data-thread][aria-expanded]` browser gate against the landed margin markup.
If that contract did not survive the rewrite, stop for a narrow callback ruling; do not scrape new
private class names.

Release metadata waits for Julian's merge decision. The provisional release is `0.85.0`: the
default shell gains record completion/navigation and passage-link UI that did not previously exist,
so this is new surface rather than a fix to documented shell behavior. The final landing commit
must pair that version with its changelog entry. No merge is performed by this branch.
