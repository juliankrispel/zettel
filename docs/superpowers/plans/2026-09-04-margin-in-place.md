# Margin in place — retire the pane; dress the column

**Status:** implementation and final checks complete; Julian authorized merge on 2026-09-05.
The pending CSS-contract update is included in that go-ahead. Release: 0.83.0.
**Branch:** `cc/margin-in-place`  
**Worktree:** `.worktrees/margin-in-place`  
**Base inspected:** `d8865b62` (`main`). Merge remains Julian's word; minor version and
changelog entry happen at merge, because a surface mode disappears.

## Sources and precedence

Read the current Paper file **Colophon quiet**, the amended **The margin — anchored, quiet**
(QL-0), **The margin — anchored, open and under load** (RG-0), and the measured open card
(94-0) in **The whole app — a big document**. Inspected JSX, computed styles, and both board
screenshots. The current cluster line says “one is waiting on you — fan them out here”; the
Law caption explicitly retires the filtered pane and register mode. The new quiet-board
footer says “6 resolved · 2 whose passage is gone”.

Some specimens still show superseded details: QL-0 has a seated resolved row and its older
caption; RG-0 still depicts Reply/Resolve buttons; the measured card has an older green agent
seat. The kickoff controls these conflicts: resolved threads move to the footer, conversation
controls are text/fields, and every other seat uses `--identity`. The kickoff places the footer
copy above a hairline; the board currently has its hairline above the copy. Follow the explicit
kickoff placement in the implementation receipt.

## Fence

Product work stays in:

- `tools/newsprint/web/.shell/margin.ts`
- `tools/newsprint/web/.shell/margin.css`
- `tools/newsprint/web/.shell/margin.test.ts`
- `tools/newsprint/e2e/shell-margin-in-place.e2e.ts` (new owned browser gate)

The plan, literal Paper receipts beside both amended boards, and merge-time CLI
version/changelog are process artifacts. No new dependency, model change, thread-reader
change, storage change, or second geometry scheduler.

The minimap's existing single `openMarginThreads(threads)` call can remain unchanged:
change that door's implementation in `margin.ts`. No minimap edit is proposed.

Two narrow fence additions need the advisor's ruling before implementation (questions below):
the existing shell lifecycle hookup for claimed times, and obsolete browser assertions.

## Part A — one column

1. Delete `MarginState.filter`, `showAll`, their render/position branches, filtered header,
   back door, Show all door, and their CSS. Keep the top record section in ordinary column
   flow; “pinned at top” means its position within the column, not a new sticky scroller.
   Keep one anchored field and one footer. Narrow-screen stacking remains responsive CSS,
   without a selectable alternate presentation.
2. Keep `clusterMarginRows` and `solveMarginRows`. Exact-range and proximity clusters use
   the same fan-out operation and member rendering. Track expansion by member handles,
   not transient row indices. Keep an accessible cluster disclosure at the group's original
   position; open it to expose ordinary member rows below its summary, and close it on the
   second activation. Solve the expanded group's actual height against later rows, so both
   fan-out and an open member card push below and collapse reverses the push. Preserve open
   cluster state across repaint, prune stale membership, and never re-cluster its visible
   members back into themselves. Opening a thread inside a cluster exposes that member.
3. Route local cluster activation and overlapping-anchor activation through that operation
   without focus transfer or scrolling. Route the existing external `openMarginThreads`
   door through it too; reveal the corresponding passage with nearest scrolling only when
   needed. Never scroll the margin host to its top. Single-thread external activation opens
   that row in its existing position and preserves every other row.
4. **Amendment to `cc/anchor-activation`: already implemented in the inspected base.**
   `activateAnchor(handles)` currently calls `showThreads(handles, false)` for overlap.
   Replace that arm here with in-place fan-out. Keep its single-thread click/Enter behavior,
   live caret, absence of extra prose tab stops, plain-text exclusion, and zero writes.
5. Partition the one `readThreads` result by record facts before rendering. Live unresolved
   record-scoped threads stay at top. Live unresolved anchored threads with a surviving
   passage occupy the field. The footer contains the union of resolved threads and anchored
   threads whose passage is gone, each handle once; proposed count precedence is resolved
   first, then unresolved passage-gone, so the copy counts the rows actually disclosed.
   Scope is checked before anchor absence: record-scoped `anchor: null` is not passage loss.
   Use the existing reader's null/zero-width anchored semantics, not empty quote text or
   missing DOM measurement. Deleted/retracted threads stay excluded as in the current read.
   Render one native footer disclosure with real collapsed rows, not the current explanatory
   note. Opening a footer member uses the same card renderer. No “orphans” in displayed copy.
6. Extend `positionAnchoredRows`' existing shared-frame consumption for closed details.
   For an anchor omitted from `frame.threads`, locate its decoration or containing block,
   climb closed `<details>` ancestors to the summary the reader can actually see (including
   nested closed ancestors), and take that summary's already-published block top. The minimap
   already publishes visible `[data-z][id]` summaries in `frame.blocks` and schedules on DOM
   mutation/resize. Reuse that frame and cache lookup within it; opening details naturally
   restores the real anchor measurement. Do not classify an unmeasured live passage as gone.
   Gate the real summary DOM shape before relying on this path; report any missing seam.

## Part B — measured dress

The requested punch, preserved verbatim:

> card 13/15 padding, gap 10; italic 10.5/14 muted anchor quote head with "Resolve" as a
> 10.5/14 --identity text link right; turn gap 4, seat address 11/14 600 with SELF --ink and
> OTHERS --identity, claimed time talk 10/12 muted right-aligned, "time unclaimed" when absent
> (the earlier no-timestamps ruling is withdrawn — formatClaimedTime is the app's existing
> honest reading); body talk 12.5/150%, first turn --ink, later --ink-soft; branch rail 2px
> identity-25% at padding-left 6, gap 10, inner gap 8, nested seat 10.5/14 and body 12/150%;
> the always-present composer at the card's foot — --paper-soft, radius 2px, padding 7px 11px,
> "Reply…" talk 11.5/14 muted, growing on focus; collapsed rows one line + chevron, 34px,
> no card chrome; drop the duplicate "No turns yet" kicker.

Reshape the existing `renderCard`, `renderTurn`, and reply form; retain `foldBranches`, safe
`blocksToHtml`, rich replies, mention/grant behavior, drafts, and refusal handling. Group
consecutive nested turns under the measured shared rail (6px inset, 2px rail, 10px gap to
content, 8px between nested turns). Apply self identity by exact `editor.agent` comparison.
First/later body ink follows turn order, not whoever authored it. Remove the duplicate
latest-seat/empty kicker from the card head.

Every open thread card has its reply textarea at the foot from the first render. Focus grows
the field without replacing its DOM or losing selection/draft; submitting retains the existing
write boundary and clears the successful draft. Use quiet keyboard-accessible text actions
for Resolve, submission, cancellation and hidden-turn disclosure. Mention options remain
listbox options controlled from the input rather than nested buttons. The Grant decision
retains its button, while Cancel becomes a text action. Audit the entire card subtree,
including focused composer, mention popup and grant confirmation: the only `<button>`
elements allowed are actual decision actions. Keep focus visibility and keyboard activation.
Apply the conversation dress law to the top compose affordance too; it is not a decision.

### Claimed time seam

`Reply` contains no claimed time, and `Editor`/`EditorMountSession` expose a folded `Doc`,
not transaction files. `formatClaimedTime` cannot invent the missing source. The existing
`.shell/main.ts` `onRecordMounted({ client })` has the real client, as Changes/minimap use today.

Propose one margin import addition and one call from that lifecycle callback to bind the
active margin to `() => client.files()`. Keep the binding, cached `createAttributionIndexCache`
use, initial time refresh, and teardown inside `margin.ts`. Look up each reply marker's
parsed position with existing `idKey`, and pass its actual claim to `formatClaimedTime`.
Missing claims print “time unclaimed”; known claims get the formatter's exact tooltip.
Repaint uses the current client files and one `now` per paint; navigation must clear the
previous binding. Do not add a `/doc` refetch, ledger, clock claim, or model field.

## Gates after approval

- **Structure/behavior (`margin.test.ts`):** remove pane expectations and assert no pane/mode
  state or doors; record register stays top; exact-range, proximity and overlapping anchors
  fan out/collapse in place, leave unrelated rows present and never call host scrolling;
  later rows push/recover with a cluster or tall card; drafts survive geometry-only updates.
- **Footer:** real record fixtures cover resolved anchored and record threads, gone passage,
  resolved-plus-gone once, live record scope with null anchor, hidden-but-live anchors, and
  deletion/retraction exclusion. One disclosure, exact counts, real collapsed member rows,
  no ordinary live anchored/record thread in the footer.
- **Seating:** closed/open/closed details, nested closed details, exact shared-summary clusters,
  and surviving anchors after edits. Verify no new scheduler or per-thread full reader.
- **Dress (owned Chromium e2e):** use `getComputedStyle` and bounding boxes for every punch
  value, including font family, size, line height, weight, ink roles, quote italic, byline/time
  alignment, card padding/gaps, rail alpha/width/inset and both gaps, branch typography,
  composer resting/focused states, 34px one-line rows/chevrons/no card chrome, and footer
  talk 11/14 muted/hairline. Assert resolved RGB values, not only token spelling or CSS text.
  Include self, other human, other agent, nested turns, known and absent claimed times.
- **Controls and reading:** no non-decision button anywhere in a thread card, including its
  transient states; keyboard activation, mention selection, Grant/Cancel and refusal draft
  retention still work. Snapshot transaction names before and after reading, all disclosures,
  card opens, minimap/anchor activation and details toggles; no writes. Reply and Resolve
  still produce their explicit intended operations. Keep one `readThreads` and one
  `unansweredFor` call per paint; use counted spies as well as the existing source guard.
- **Real layout (owned e2e):** record header, cluster fan-out/re-collapse, later-row coordinates,
  unchanged page scroll on local activation, minimap offscreen passage arrival, closed/open
  summary seating and tall-card reachability. Page remains the only scroller. Test the
  overlap amendment with real mouse/Enter and caret preservation.

Before trusting verification, install/link dependencies so workspace packages resolve inside
this worktree; check their realpaths. Run focused margin tests, the owned browser gate and
affected neighbours, then Newsprint typecheck/build. Do not claim full browser green while
obsolete pane tests remain. Broaden checks only for new failures or an approved seam change.

After implementation and green gates, capture literal real-shell PNGs at the amended boards'
1440px scale: resting rows plus footer, and open card/branches/composer plus expanded cluster
with pushed rows. Place dated implementation receipts beside **both** amended boards in Paper;
the boards themselves stay the references. Return the screenshots and counted gates for advisor
review before any merge. Julian alone authorizes merge; release bookkeeping is minor at merge.

## Advisor ruling before implementation

- May the plan add only the `.shell/main.ts` import/lifecycle call needed to supply real claimed times?
  - **Recommended:** grant this binding; all reading/rendering/cleanup stays in `margin.ts`.
  - Keep the exact fence and defer implementation until the existing mount supplies claim data.
- May this branch update obsolete expectations in the three existing margin browser gates?
  - **Recommended:** allow expectation/interaction changes only in `shell-margin.e2e.ts`,
    `shell-margin-corrections.e2e.ts`, and `shell-anchor-activation.e2e.ts`, alongside the new
    owned e2e. They currently require Show all, pane counts/back navigation, or a Reply button.
  - Have those gates' owner land the amended assertions before this branch's final verification.

## Implementation receipt — 2026-09-05

Implemented the column and dress in the named product files, plus the approved
`.shell/main.ts` claimed-time hookup and the three existing browser-gate updates. The minimap
call site is unchanged. The already-landed overlapping-anchor arm now fans out in place.

One measurement correction to the plan: the actual `<summary>` has no block handle and the
minimap deliberately omits the closed `<details>` container from its frame. The margin measures
each visible summary once during the existing positioning call; no scheduler or minimap change
was needed. Real nested-details open/close/re-seat gates pass.

Verification from worktree-local workspace packages:

- `margin.test.ts`: **22 passed**. Runtime counters preserve one direct `readThreads` and one
  `unansweredFor` per paint; the latter retains its existing internal thread read. Geometry
  invokes neither. Footer union, resolved record scope, retraction exclusion, claims, draft
  preservation, grant decisions, and keyboard actions are covered.
- Four browser files: **5 passed**. The two owned scenarios assert every requested computed
  value, footer contents/chrome, keyboard re-collapse with retained focus, no local scroll
  swap, real nested-details seating, and no transaction writes while reading. The long-record
  neighbour covers minimap cluster arrival; the anchor neighbour covers click/Enter and caret.
- Newsprint typecheck and build passed. `git diff --check` passed.
- Broader shell suite: **97 passed, 2 failed**, both in `css-contract.test.ts`. Its old source
  contracts forbid the explicitly ruled 2px radius, require the old padding token, and require
  filled Reply styling. This file is outside the approved fence. A narrow assertion/old-fixture
  update is prepared at `/private/tmp/margin-css-contract.patch`; requested permission remains
  pending. Do not report the broader suite as green until that patch is approved and verified.

Literal Chromium PNGs were placed under the corresponding amended boards in **Colophon quiet**:
**The margin — in-place quiet receipt · 2026-09-05** and
**The margin — in-place open receipt · 2026-09-05**. Both Paper screenshots were visually
checked for spacing, typography, contrast, alignment, and clipping. The source PNGs are
`/private/tmp/margin-in-place-quiet.png` and `/private/tmp/margin-in-place-open.png`.

No version bump or merge. Minor release bookkeeping remains at merge, on Julian’s word.


## Merge receipt — 2026-09-05

Julian’s “alright lets merge” authorizes landing, including the pending narrow CSS-contract
update. Its obsolete button fixture and dress assertions now match the implemented column.
Integrated main’s 0.82.3 live-work change, retaining activity indicators, reduced motion, and
focused reply drafts; its tests now use the always-present composer.

Final worktree-local checks: **101 shell/release tests passed**, **6 Chromium browser tests
passed**, Newsprint typecheck and both bundles built successfully. The six browser gates include
main’s live-work/draft test alongside the five margin/activation gates. Literal quiet/open
receipts remain beside both amended Paper boards. Release version and changelog are **0.83.0**.
The primary checkout’s unrelated changes are excluded from this merge.
