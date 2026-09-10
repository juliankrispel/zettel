# Aperture delivery — cc/zoom-aperture

The real editor remains rendered and inert at Levels 1 and 2. Its clip, translation and 1.1
scale travel together; the empty shared header supplies the sticky destination, reserved height,
rule and accessible passage name. No text node is copied for navigation.

The climb fell out without changing the router: synchronous paint restores document layout,
then the next animation frame measures after the router's scroll restoration and opens the
aperture in 200ms. The opening coordinates compensate for collapsed block margins changing
when the editor becomes fixed. Pending frames and running animations are cancelled on navigation
and destruction. Live commits, resize/font layout changes and scrolling update the aperture.

## Gates and observed reds

Mutation anchors were asserted unique before commenting out the guarded statement. Every mutation
below failed on an assertion; all mutations were restored. These unit gates establish lifecycle
and geometry only. They do not substitute for the unrun browser perceptibility gates.

| Gate | Red observed before implementation or under mutation |
| --- | --- |
| Header is a frame, not copied text | Expected empty head; received the copied sentence. Accessible name was absent. |
| Both levels keep the real editor clipped after landing | Commenting out the clip assignment produced an empty clip instead of `inset(220px 160px 656px 40px)`. |
| Pinned translation and scroll | Commenting out the pin transform left `none`, including after scrolling. |
| Persistent inert state | Commenting out the close's inert assignment yielded `undefined` instead of `true`. |
| Reduced motion reaches the same aperture without a flight | Commenting out the reduced-motion guard produced one unexpected animation call. The test also compares clip, transform and slot height. |
| Reverse after synchronous scroll restoration | The original implementation made no editor animation call; commenting out the reverse animation reproduced that failure. The test checks the 200ms destination after a simulated scroll restore and its clean end state. |
| Destruction cancels queued work | Commenting out frame cancellation let a destroyed descent call `animate`. |
| Refresh remeasures live text | The clip mutation also failed the changed-text crop assertion (`270px … 582px …`). The test additionally removes the mark and checks release. |
| Door and editing float respect the inert editor | Both initially stayed open (`true`, expected `false`) when the editor became inert. Each now guards inert as well as hidden. |
| Fixed positioning preserves the opening mark position | Before compensation the opening transform was `none`, expected `translate(0px, -32px)` for a changed collapsed margin. |
| Token contract | The existing exact token gate initially rejected the new `--aperture-scale`; its declared contract now includes 1.1. |

## Verification

- Workspace package realpaths resolve into this worktree, including model and view-dom.
- `npx vitest run tools/newsprint/web/.shell`: **445 passed, 10 failed, 16 skipped**.
  Nine failed tests in `css-contract.test.ts` could not launch Chromium; the entire 16-test
  `zoom/motion.test.ts` suite was also blocked at browser setup. Chromium reports
  `bootstrap_check_in … MachPortRendezvousServer … Permission denied (1100)`.
  The remaining failure is the unchanged `block-menu.test.ts:280` first-cell `:focus` assertion,
  also reproduced in an isolated run. Its test, implementation and editor dependencies are unchanged.
- `node scripts/check-shell-types.mjs`: **0 errors**.
- `node scripts/typecheck-all.mjs`: **0 errors**.
- `(cd tools/newsprint; node web/build.mjs)`: **all three bundles built**.
- CLI `node --import tsx --test test/version.test.ts`: **15 passed**.
- Supplemental strict e2e typecheck: three existing `isContentEditable` union-type errors,
  **no new diagnostics** compared with HEAD. The superseded scene had a fourth error, now gone.
- `git diff --check`: clean.

## Unrun scenes and outstanding evidence

No Playwright e2e suite or live-browser pass was run. No browser gate's red/green or mutation
liveness is claimed: Chromium was unavailable. The owner must run these before merging:

- `motion.test.ts`: the two aperture/visible-ink/reverse scenes (conversation and passage), plus
  the two matching reduced-motion end-state comparisons. They bundle the production travel module,
  measure actual computed paint at 0/60/120/240ms, require full visible ink inside the clip,
  require more than 15% of the crop still to come at halfway, check the crop ends on the mark,
  pinning after a real scroll, refresh after a text change, original-node identity and the climb.
- `shell-zoom-page.e2e.ts`: four `aperture …` scenes (conversation/passage × top/scrolled-wrapped).
  Each measures the real record halfway through the descent and climb, saves halfway/pinned
  screenshots, checks original text-node identity, pins while scrolling, restores the document
  offset, compares reduced-motion clip/transform, and reloads a direct link.
- All existing scenes in that e2e file, including the updated header assertions, and the remaining
  motion/CSS browser gates. The old copy/width-ratio/fade scenes were replaced, not silently skipped.

The browser gates remain the decisive perceptibility evidence. Passing the runnable unit tests
and builds here is not a claim that the owner has seen the effect.

## Retired, retained, and brief findings

Retired: the copied sentence/mark renderer, `zoom-document-away`, falling/lifted attributes,
source-mark visibility suppression, the document's independent drift, header FLIP and its
`flightBetween`/`openingFrame` width-ratio helpers.

Kept: `directionOf`, `unionOf`, `sourceBox`, the single header instance shared by both levels,
the sticky host and rule, the existing arrival/crumb/foot choreography, all existing duration
and easing tokens, routing/scroll storage and suggestion/decision/composer behavior.

The brief correctly identified the shared header and the invisible-copy problem. Two details
needed qualification: inert previously lasted only for the outgoing fade, and the door/float
also depended on the editor becoming hidden; both needed adjustment for permanent rendering.
The editor itself was already retained in the DOM by paint, which merely hid it. The destroyed
thing behind the old climb blocker was the copied header. No general deferred-paint seam was needed.
The old suggestion header quoted a cleaned original reading; the aperture necessarily shows the
actual document's inline suggestion marks. Decision behavior is unchanged.

A rectangular union deliberately includes any surrounding text that lies inside that rectangle
on a wrapped selection. The document keeps its departure width while pinned; it is not rewrapped
into the narrower conversation measure. This is the aperture ruling, not a copied excerpt.

Version: **0.100.0**, choosing the brief's minor option for a new zoom interaction. This feature
alone does not establish a 1.0 compatibility promise. Spec §§11/11A/11B/12 are explicitly amended.
No push or merge is authorized or performed.
