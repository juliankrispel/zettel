# New shell slice 3e — changes and away-arrival plan

**Status:** committed for `advisor/claude` review before implementation. Branch
`cc/changes-delta`, worktree `.worktrees/changes-delta`. Implementation, Paper mutation,
versioning, and merge have not started. Nothing merges without Julian's explicit word.

**Sources:** the Paper *Colophon quiet* boards **Changes, other hands only**, **Arriving after
time away**, and the document-column byline/kicker in **The whole app — a big document**;
new-shell kickoff §3e; quiet-chrome audit row 37, W4, and **Fresh ink**; the shell token contract;
and `.shell/minimap.ts`'s mounted third-layer ledger, changes view, and readable-visibility dwell.

## Cut and fence

Create exactly:

- `tools/newsprint/web/.shell/changes.ts`
- `tools/newsprint/web/.shell/changes.css`
- `tools/newsprint/web/.shell/changes.test.ts`
- `tools/newsprint/e2e/shell-changes-delta.e2e.ts`

Modify only the granted existing seams:

- `.shell/main.ts`: add the import and replace its one boot continuation so the Changes mount
  receives the exact `MinimapMount` returned by `mountMinimap`;
- `.shell/minimap.ts`: the two granted moves only — make passage registration happen before the
  four-heading rail gate, and expose that same registration function on `MinimapMount`;
- `.shell/minimap.test.ts`: extend the hidden-rail arm to prove its document-scoped dwell;
- existing static/CSS/package gates only as required to close the new stylesheet and audit row;
- `tools/zettel-cli/build.mjs`: add `changes.css` to the existing shell asset copy list;
- at Julian's merge word only, `tools/zettel-cli/package.json` and `CHANGELOG.md` for the required
  release bump and entry.

No index markup, editor core, model, marginalia, legacy Newsprint, margin, shelf, toolbar,
attribution, changes-reading, attention-reading, persistence, or transport change. No dependency,
second ledger, second watermark, read receipt, record write, or stored UI state. If implementation
needs another production file, stop and ask instead of widening the cut.

`changes.ts` injects its own stylesheet link at mount because `.shell/index.html` is outside the
fence. The package list is the shipping half of that link; the existing served-page closure must
prove the installed shell can fetch it.

## One mounted state, three presentations

The main continuation has one composition:

```ts
void bootShell(...).then(async (shell) => mountChanges(shell, await mountMinimap(shell)));
```

`mountChanges` accepts the boot result and the returned `MinimapMount`; null in either position is
a quiet no-op. It never calls `openAttentionReadLedger`, `createChangesLedger`,
`createChangesView`, `createVisibleReadTracker`, or IndexedDB. Every render reads only:

```ts
minimap.changes()
minimap.readFiles
minimap.watchPassage(element, files)
```

The first two are the already-mounted view and its live read set. The third is the granted narrow
door to the already-mounted tracker. A DOM observer may wake the component after editor or minimap
painting, but it is never a data source: every answer is reread from this same mount. The component
does not infer a sequence watermark, timestamp boundary, or read state from DOM classes.

At mount, freeze only the filenames that are already unseen, belong to another seat, and therefore
represent the return-from-away set. Later live arrivals still light the minimap and Changes card,
but do not throw a reader who is already working into the arrival layout. First visit has no away
set because the existing ledger baselines the files already present.

## The byline kicker

Create one quiet byline sibling immediately before `#editor`. `changes.css` extends the existing
document/margin grid with named rows so the kicker and editor remain the 660px document column and
the margin spans beside both; the narrow layout becomes kicker, editor, margin in DOM order. No
wrapper moves the mounted editor and no element is inserted into its contenteditable tree.

Reuse `createAttributionIndexCache`, `mastheadAttribution`, and `formatClaimedTime`:

- live authors are ranked by the existing live-position fold; display the majority seat followed
  by `& N OTHERS`, matching the whole-app board without inventing a people registry;
- the resting right-hand claim is `REVISED ${formatClaimedTime(revisedTime).text}`;
- a missing claim visibly reads `REVISED TIME UNCLAIMED` and its exact/title text remains
  `time unclaimed`;
- delete-only envelopes may move REVISED but never add a live author, as the shared reader already
  rules;
- while the frozen away set remains, replace only the revised half with `N passages new since your
  last visit` and the board's `show everything` action. That sentence names the read-set boundary,
  not a fabricated visit clock. Individual change labels carry writer claims through
  `formatClaimedTime`.

The kicker uses only `--font-address`, `--size-kicker`, `--ink-muted`, and `--hairline`. Every seat
identity uses `--identity`; the existing `agentShaped` convention may alter typography but never
hue. Green belongs only to visible actions through `--action`.

## Changes, other hands only

Populate the existing `#changes-host` with the quiet unseen indicator for audit row 7 and add one
`Changes` action to the existing settings overflow. The action opens one native popover card; its
close button and Escape/light-dismiss behavior are native, and no open state is stored. The card
matches the 624px Paper study within the viewport: raised paper, one hairline border, 3px sheet
radius, 20px inset, kicker header, and one divider between content and the quiet omission note.

Build rows from `minimap.changes().acts` in arrival order:

1. Split the complete sequence into adjacent seat runs first.
2. Discard the reader's runs and read members second. This preserves `peer A → reader → peer A` as
   two peer bursts rather than merging across the reader's deliberately invisible act.
3. Drop any burst with no unseen members.
4. Render one entry per surviving other-hand burst, even when it mixes revisions and replies.

The row names the seat once, uses the newest member's claimed time, and combines activity counts
with `activityNoun`, section summaries with `sectionCounts`, and standard `Intl.ListFormat`. Thus
the board's mixed burst reads as one entry such as `1 revision in Security, and 1 reply`, not two
transaction rows. One native disclosure per entry says `show the ink`; only opening it calls the
existing `actInk` reader for its unseen members. No selected-row state, revert placeholder, scope
mode, read button, or history list is added.

The footer says that the reader's own acts are not news, with the exact omitted count when nonzero.
It does not render their messages, sections, timestamps, or ink. With no unseen peer burst, the
card says `Nothing new from other hands since you were last here.` The masthead indicator is absent
at zero and otherwise has accessible copy naming unseen changes, never an obligation.

## Arriving after time away

The return view is a read-only presentation assembled from the live editor DOM and the frozen away
acts; it does not project another document. Keep the real editor mounted but temporarily hidden,
and build an inert sibling reading which:

- keeps the document title and the minimum heading context needed to locate each changed passage;
- clones the current rendered passage, strips duplicate ids and editing controls, and keeps its
  text/rich reading without creating a second model or editor;
- collapses each intervening run into a worded, counted separator such as
  `6 paragraphs unchanged`, with a hairline on each side;
- labels every shown passage `new` or `revised`, the responsible other hand(s), and
  `formatClaimedTime(...).text`; an absent claim says `time unclaimed`;
- gives a revised passage one quiet `what it was` disclosure from the existing derived before
  value, never from the writer's message;
- registers the visible cloned passage and its exact transaction filenames through
  `minimap.watchPassage`.

`show everything` swaps back to the already-mounted editor without acknowledging anything, then
registers the real changed blocks with the same tracker so ordinary reading can retire them. As
files retire, the return reading shrinks from the shared state; when its final away file retires,
the inert sibling disappears and the live editor is the only document surface again.

The margin is never folded or filtered. Because it derives threads from the live document rather
than the editor's visible blocks, a thread anchored in an unchanged folded passage remains visible,
matching the board. No fold gesture, popover gesture, opening of `what it was`, or show-everything
gesture writes a transaction or acknowledges a file.

Newness is neutral information, not obligation: its words and noninteractive marks use
`--ink-soft`, `--ink-muted`, and `--hairline`. `--obligation` and the phrase `waiting on you` are
for canonical obligations only and are forbidden from Changes and arrival markup. Buttons and
links remain `--action`; every human or agent seat remains `--identity`, with no `--action` on seat
text. No raw color, face, or radius enters `changes.css`.

## The two minimap moves

The constructor for `createVisibleReadTracker` is already textually mount-scoped above `paint` on
current `main`; the actual defect is that the changed-block collection and every
`readTracker.watch(...)` call sit below the early return for fewer than four visible headings.
Implement the advisor's hoist at the behavioral seam:

1. Move the existing changed-block collection/registration before the heading-count return. Keep
   tick buttons, heading/thread layers, clusters, band geometry, and all rail rendering below it.
2. Add one `MinimapMount` member typed exactly as `VisibleReadTracker["watch"]` and return the
   existing bound registration function. Its comment is: `the dwell tracker is document-scoped;
   minimap and changes are both consumers.`

No second observer algorithm, dwell duration, callback, ledger writer, or persistence method is
exported. The hidden-rail test registers a peer passage in a three-heading document, advances the
existing injected visibility source through its dwell, and proves the read set changes while the
rail remains absent. Growing the fourth heading afterwards must not resurrect a stale tick.

Blast radius to report verbatim in substance: short documents previously did not advance the peer
read baseline at all, because their changed passages were never registered; the hoist quietly
fixes the latent minimap defect where stale unseen ink surfaced when a short document later gained
its fourth heading. The merge-time changelog entry names that fix.

## Red-first gates

### 1. `.shell/changes.test.ts`

Use a real `Client`, rendered editor fixture, and the real `MinimapMount` with injected visibility
and clock. Prove:

- the mounted Changes component holds the exact `readFiles` object and `ChangesView` returned by
  the minimap; source contains no attention/changes-ledger constructor, storage, transport, or
  write import;
- byline order is live-count then seat, the display is `FIRST & N OTHERS`, delete-only activity
  moves REVISED without adding an author, and claimed/unclaimed time both come from
  `formatClaimedTime`;
- reader acts never create a dot, card entry, arrival passage, count, message, timestamp, or ink;
- a mixed-kind peer burst is one entry with one `show the ink`, while `A → reader → A` and
  `A → B → A` remain distinct runs;
- the transposed fixture maps every seat, activity count, section, time, changed block, and prior
  text by stable file/block identity rather than row or DOM index;
- opening Changes, showing ink, showing everything, opening prior text, folding, and repainting do
  not change client file count or record bytes and do not add to `readFiles`;
- a first visit has no return layout; a persisted away set does; later live arrival updates
  Changes without re-entering return mode;
- counted unchanged folds retain heading context, the real editor remains mounted, and a margin row
  anchored in folded prose remains visible;
- the exact exposed case: one away peer arrival on a three-heading document retires through the
  injected dwell, the rail stays hidden, and the return layout/card/dot retire from the same set.

### 2. Minimap, static, CSS, and package gates

Extend `.shell/minimap.test.ts` only for the granted hidden-rail behavior and no-resurrection check.
Add `changes.css` to the CSS contract's source and rendered-style closure. Gate the Paper measures,
document-grid placement, responsive order, native focus, popover clipping, unchanged-fold rhythm,
and resolved token roles; reject raw hues, font stacks, radii, `--obligation`, and obligation
phrases in the new files.

The dynamic audit gate proves row 7's host remains pixel-empty at zero, shows only its quiet unseen
indicator above zero, and has a real overflow destination. Add `changes.css` to the existing CLI
asset copy list and let the served-page/package closure prove source and installed shell both
answer it. No static host or index change is needed.

### 3. Browser gate and standing transpose

The dedicated Playwright gate uses one real browser context and one reader seat:

1. Open a three-heading record once to establish the existing browser-local baseline, then leave.
2. Land transposed peer bursts while away: mixed revision/reply activity, two hands in an order
   different from document order, two changed passages, an unclaimed-time act, an interleaved
   reader act, and a thread anchored in unchanged prose.
3. Return and prove the byline, peer-only dot/card, one-row-per-burst summaries, mapped ink, title,
   heading context, counted folds, worded change labels, visible folded-prose thread, and hidden
   minimap rail.
4. Prove the native disclosures and `show everything` change presentation only: record bytes,
   transaction count, and read set are unchanged.
5. Return to the folded view, hold each real passage readably visible through the existing dwell,
   and prove its exact files retire; after the last one the card/dot/arrival layout disappear and
   the ordinary `REVISED …` kicker returns.
6. Add a fourth heading and prove no stale tick reappears. Reload and prove retirement persisted in
   the existing IndexedDB ledger with no record receipt.

The transpose is standing, not a separate toy fixture: the same screenshot scene deliberately puts
arrival order, document order, and seat order in different sequences, and every assertion names
the expected stable file/block association.

## Paper receipts, verification, release, and stop

Before requesting merge, capture the real gate at the boards' own scales and place three dated
implementation artboards immediately beside:

- **Changes, other hands only** — 720×520;
- **Arriving after time away** — 1440×940;
- **The whole app — a big document** — 1440×1080.

Review spacing, typography, contrast, alignment, artboard fit, and repeated-row lanes against each
source board; make targeted corrections only, then finish the Paper edit. The captured data remains
the transposed gate data.

Before trusting green, verify the tested workspace packages resolve inside
`.worktrees/changes-delta`, not the primary checkout. Run the focused Changes/minimap/static/CSS
tests, Newsprint typecheck and full unit suite, the dedicated browser gate plus minimap/margin
neighbors, and the CLI build/package/install closure. Report counted results and the short-document
blast radius, not only exit codes.

At Julian's explicit merge word, read the then-current CLI manifest, take the smallest bump under
the repository rule (expected patch: fulfillment and bug fix of already-ruled shell behavior), and
add the same-commit changelog entry. It must name both the peer-only Changes/away-arrival reading and
the latent short-document baseline fix. Do not claim a version now, merge from this worktree, push,
or touch the primary checkout's unrelated files.

After this plan commit, stop for `advisor/claude`.
