# The passage door, the pinned passage, and Level 1 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make marked text editable again, give the conversation an explicit door, pin the passage
so it stays on screen while its conversation is read, and build Level 1 — the passage and its
conversations — so a passage carrying two or more threads stops landing on `#zoom-pending`'s
placeholder. Three things, one design: the passage header is shared between Level 1 and Level 2,
so building either alone means designing it twice.

**Architecture:** Four changes to the zoom surface, in dependency order.

1. `zoom/marks.ts` stops taking the whole mark's click. Its click handler becomes a *geometric*
   test against the door's own box, and its `Enter` handler is deleted outright — a caret that can
   sit in marked text must be able to press Enter to split a paragraph.
2. The door itself is a **CSS pseudo-element**, `#editor .zthread::after` in `zoom.css`. It is not
   a DOM node and it cannot be one: `reconcile.ts`'s `partitionChildren` sweeps every element with
   no `data-z` key into `staleInlineNodes` and removes it, *and* harvests its text nodes into the
   block's own inline content on the way past (`packages/view-dom/src/reconcile.ts:86-96`). A
   pseudo-element is in no DOM, so it survives every repaint for free, the record gains no
   character, and the caret can never enter it.
3. The passage header moves out of `conversation/view.ts` into its own mounted component in a
   **permanent sibling host**, `#zoom-passage`. This is the Z2b composer pattern for the same
   reason: `renderConversation` ends in `host.replaceChildren(...)` (`conversation/view.ts:150`),
   so anything that must persist across a peer's commit cannot live inside that host.
4. Level 1 is a new page module reading a new derivation, `zoom/passage.ts`, wired into
   `main.ts`'s `paint()` beside the conversation branch it already carries.

**Tech Stack:** TypeScript, plain DOM (no Preact — the zoom fence forbids the classic composer
family and this slice adds nothing new to that list), vitest + jsdom, Playwright, esbuild.

**Spec:** `docs/superpowers/specs/2026-09-08-passage-door-design.md`, which amends
`docs/superpowers/specs/2026-09-07-zoom-shell.md` §3 (a mark is a door) and §5 (the passage at
Level 2). Design source for the numbers: Paper board **1GZ-0**, node `1HT-0` ("Passage in
context"). Every number below is either read off a shipped rule in this tree (cited) or named in
the design document (cited); the two numbers that are *neither* are called out by name in "What
could not be determined" and carry a browser gate that turns a wrong value red.

---

## A note on what this plan verified, and what it could not

Every file:line citation below was read in this worktree on 2026-09-08 at
`c0e176bb` (`cc/passage-door`, branched off `main` at `e05ff692`). Two things this plan asserts
were **not** verifiable from this session and are marked as such at their point of use:

- **The exact rendered height of `#zoom-topbar`.** The sticky offset the passage header needs is
  that height. A live measurement run against the e2e harness (`startSession` + Chromium) hung
  without producing output and was killed. The number below (**53px**) is *arithmetic over the
  shipped rule*, not a measurement: `zoom.css`'s `#zoom-topbar` is `padding: 14px 24px` plus a
  `1px` bottom rule, and the tallest thing in it is `.zoom-nav-toggle` at `height: 24px`
  (`zoom.css`, `.zoom-nav-toggle`) — 14 + 24 + 14 + 1 = 53. Task 7's browser gate asserts the
  header's top edge meets the bar's bottom edge after a 2000px scroll, which is what turns a
  wrong number red instead of leaving a 1px seam nobody notices.
- **The 6px ring's legibility at 1440.** The design says so itself (§3: *"the one number here that
  was not proven at size"*), and names the fallback. Task 7 takes the screenshot; the fallback is
  a one-line change to one rule.

---

## Global Constraints

- **Branch:** `cc/passage-door`, in the worktree `.worktrees/zoom-conversation`. Never `main`.
- **Baseline, measured in this worktree on 2026-09-08 at `c0e176bb`.** These are the numbers to
  compare against; a second red is yours.

  | command | result |
  |---|---|
  | `npx vitest run tools/newsprint/web/.shell` | `Test Files 1 failed \| 29 passed (30)`, `Tests 1 failed \| 280 passed (281)` — the one red is the pinned `block-menu.test.ts:280` |
  | `npx vitest run tools/newsprint/web/.shell/css-contract.test.ts` | `Test Files 1 passed (1)`, `Tests 18 passed (18)` |
  | `ZETTEL_NO_BROWSER=1 npx playwright test --project=newsprint tools/newsprint/e2e/shell-zoom-page.e2e.ts --reporter=list` | `12 passed (31.0s)` |
  | `node scripts/typecheck-all.mjs` | `typecheck-all: clean` — `.shell` reads `4 known, baselined error(s), 0 new` |

  The pinned red is `block-menu.test.ts:280`, *"the inserted first-cell caret survives the
  materialized document returning through setDoc"* — `expected false to be true`. It is red before
  and after this slice.
- **`.shell/**` is typechecked, and it is a per-commit gate.** `node scripts/typecheck-all.mjs`
  runs `tools/newsprint/tsconfig.shell.json` through a ratchet and fails on ANY new error,
  including in a file with no baseline entry. Run it before every commit. It catches the trap this
  directory has already been bitten by once: a required-but-`undefined` property spread away by a
  `Partial<T>`.
- **Never run any `pnpm` verb in this worktree** — its dep check deletes `node_modules`. Use
  `npx vitest`, `npx tsc`, `npx playwright`, `node --import tsx`.
- **`cd` is nvm-wrapped and exits 1 here.** Use `(cd X; cmd)` with `;`, never `cd X && cmd`.
- **Never read an exit code through a pipe.** `cmd | tail` reports tail's status. Capture into a
  variable, then inspect.
- **The build is `(cd tools/newsprint; node web/build.mjs)`** — it resolves entry points relative
  to `tools/newsprint` and fails from the repo root.
- **All CSS goes in `tools/newsprint/web/.shell/zoom.css`.** `css-contract.test.ts` rules it:
  - no literal hue anywhere in `ruledCss` — `expect(ruledCss).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i)` (`css-contract.test.ts:596`);
  - every `border-radius` value must start with `var(` (`css-contract.test.ts:597`);
  - every `font-family` value must start with `var(` (`css-contract.test.ts:602`) — the `font:`
    shorthand is unaffected, which is why every existing zoom rule writes `font: 11px/14px var(--font-talk)`;
  - **no new token.** `tokens.css`'s `:root` is asserted `toEqual` a fixed 38-entry contract
    (`css-contract.test.ts:39-78`, `expect(declarations).toEqual(CONTRACT)`).

  **`document.css` is not where the door lives**, even though it owns `#editor .zthread`
  (`document.css:425-439`). That stylesheet is linked by BOTH shells (`zoom/index.html` links
  `../document.css`; the classic `index.html` links it too), and the classic page has a margin and
  needs no door. `zoom.css` is injected by the zoom bundle only (`zoom/main.ts:24-27`), so a rule
  there is zoom-only by construction.
- **The fence stands and this slice does not loosen it.** `FORBIDDEN` (`zoom/fence.test.ts:134-195`)
  is **name-equality over the walked graph** and is absolute. **This slice adds nothing to it.**
  Two names were nearly added to it during Z2b and must not be: `floating-toolbar.tsx` is legitimately
  reachable (`select.ts:10` imports `placeToolbar`) and `mention-menu.ts` is legitimately reachable
  (`topbar.ts:8` and `sidebar.ts:25` both import `initialOf`) — either would fail the fence on
  correct, pre-existing code. If a later round wants a fence entry, prove reachability first with
  the walk, and paste the output.
- **W9 and the Escape handshake.** See Task 1's own section for the ordering, argued from phase and
  DOM position. Nothing in this slice adds an Escape listener.
- **`registerCommentIsland()` before any `readThreads`/`buildRecordThread`/`buildReplyRich` +
  read round-trip in a test**, or every thread reads back with `replies: []` and the assertions
  pass while measuring nothing.
- **Every gate proven red first, with the mutation asserted by `grep -c` before the failure is
  trusted, and the real command output pasted** — not a description of what it would say. A
  mutation that silently fails to apply leaves a green gate proving nothing; this repo has been
  caught by that exact failure.
- **Every browser scene attaches `page.on("pageerror", …)` and asserts the collected list is
  empty.** There is not one `pageerror` listener in `tools/newsprint/e2e/` today (verified by
  grep). A two-line `repaint`↔`onCommit` cycle blew the stack on every conversation open for two
  releases while all twelve scenes passed, because the `RangeError` escaped a click handler as an
  uncaught page error no assertion read (`zoom/mount.ts:206-228` records it).

---

## Research: the answers this plan is built on

Each is a question the brief asked, answered against the source. Cite these rather than
re-deriving them; where a claim is a *reading* rather than a quotation, it says so.

### R1 — Where does a mark take its click today, and what must change?

`zoom/marks.ts`'s `bindMarks` attaches two listeners to the editor host:

```
editorHost.addEventListener("click", onClick);              // marks.ts:111 — BUBBLE
editorHost.addEventListener("keydown", onKeyDown, true);    // marks.ts:112 — CAPTURE
```

`onClick` (`marks.ts:98-101`) bails unless the selection is collapsed, then calls
`open(anchorHandles(event.target))` → `opts.go(level)`. **It does not call `preventDefault()`.**
Neither does view-dom's own click handler for ordinary prose: `packages/view-dom/src/mount.ts:3707-3731`
preventDefaults only for a `<summary>` inside a mapped block and for a task checkbox, and returns
without touching anything else.

**So the caret is already being placed today.** Nothing prevents it. What makes marked text feel
unreachable is that `opts.go(...)` changes the level in the same tick and `main.ts`'s `paint()`
sets `editorHost.hidden = true` (`main.ts:177`) — the caret lands in an element that is hidden
before the frame paints.

**What must change:** `onClick` must open only when the pointer hit the door's box. **What must
NOT change:** the absence of `preventDefault()` on that click path, the collapsed-selection guard
(`marks.ts:99` — a click that ends a drag is a selection, not a door), and view-dom's own
`beforeinput`/`keydown`/`click` listeners on the host (`mount.ts:3890-3893`), which are the
editor's whole input path.

**`onKeyDown` keeps its shape and inverts its modifier guard — RULED BY JULIAN 2026-09-08, after
this plan was drafted.** As written it opens the conversation on a *bare* `Enter` with a collapsed
selection inside a mark (`marks.ts:103-109`) and preventDefaults when it does. With a caret now
legitimately resting in marked text, a bare Enter must split the paragraph like anywhere else, so
that binding cannot stand. The plan's first draft deleted the handler outright and filed the lost
keyboard route as finding F1; **F1 is now closed by ruling rather than accepted.**

**Cmd/Ctrl+Enter opens the conversation.** The handler stays exactly where it is, with the same
collapsed-selection guard, the same `isComposing` and `defaultPrevented` guards, and the same
`preventDefault()` on success. The only change is which modifier state it accepts:

```ts
  // RULED 2026-09-08. A bare Enter is a paragraph split -- a mark's text is text first (design
  // §2), so it cannot also be navigation. Cmd/Ctrl+Enter keeps the door on the keyboard, from
  // exactly where the caret already is, which a pseudo-element door cannot offer: `::after` is
  // not focusable, not tabbable, and not activatable by a key.
  //
  // The modifier is FREE, verified rather than assumed: every other Enter binding on this surface
  // explicitly EXCLUDES meta and ctrl -- `margin.ts:901`, `conversation/composer.ts:106`, and this
  // handler's own previous form -- so nothing else claims it.
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.altKey
      || event.shiftKey || event.isComposing || event.defaultPrevented) return;
    const selection = page.defaultView?.getSelection();
    if (selection?.isCollapsed !== true) return;
    if (open(anchorHandles(selection.anchorNode))) event.preventDefault();
  };
```

**Gate it both ways in the same test**, because a one-sided assertion here is the decorative-gate
shape this project keeps meeting: a bare `Enter` with the caret in a mark must NOT open (and must
not preventDefault), and `Cmd+Enter` at the same caret must. Red mutation for the first half:
restore the original `|| event.metaKey || event.ctrlKey` guard. Red mutation for the second:
delete the `preventDefault()`.

Everywhere below that says the Enter door is "deleted" is superseded by this section — the
listener registration at `marks.ts:112` stays, and finding F1 is closed.

### R2 — How does chrome get attached to a mark without polluting the document?

`paintOwedAnchors` (`marks.ts:42-52`) is the established seam and it writes **an attribute, never a
node**: clear every `[data-margin-owed]` under the host, then set it on each owed thread's anchors
via `selectorFor(handle)`. `thread-class.ts:78-88` explains why the whole family works this way — a
`Decoration` is `{from, to, className}` and nothing else, so anything a decoration cannot carry
arrives afterwards as an attribute, and CSS renders it with `content: attr(...)`.

**The door cannot go through that seam, because it needs no state at all** — a door is present
whenever a mark is. It goes one step further: a **pseudo-element**, which is not even an attribute.

**A DOM node is not merely fragile here, it is corrupting.** `reconcile.ts`'s `partitionChildren`
classifies every child of a block element. An element with no `data-z`, no `data-z-shadow`, no
`data-z-island` and no `data-z-card-part` falls to the last branch
(`packages/view-dom/src/reconcile.ts:86-93`):

```ts
      staleInlineNodes.push(node);
      collectInlineTextNodes(node, textNodes);
```

— it is removed (`reconcile.ts:165`, `for (const node of staleInlineNodes) node.remove();`) *and*
its text nodes are harvested into the block's own inline content, to be reused positionally by
`captureInline`. The file's own comment on the neighbouring `CARD_PART_ATTR` branch
(`reconcile.ts:66-78`) calls that outcome "live-caret/Selection corruption ... critical".

`CARD_PART_ATTR` (`data-z-card-part`, `render.ts:189`) is the one escape hatch and it is not
usable from the shell: reconcile only *skips* such a node, it never re-places it, and
`render.ts`'s `decorateQuestion` — the only user — rebuilds its own nodes after every reconcile
from inside view-dom. Reaching for it from `.shell` would mean importing a view-dom internal and
owning re-placement on every commit, to put a real element inside `contentEditable` prose.

### R3 — What repaints marks, and when?

Marks are `<span>` elements built by `render.ts`'s `captureInline`, and **they are rebuilt from
scratch on every reconcile of their block** — `render.ts:595-598`: *"Re-wrapped fresh every time —
the wrapper is cheap; the TEXT node identity ... is what selection needs preserved across
reconcile."* Reconcile runs before subscribers are notified (`mount.ts:368`: *"reconcile +
observer-drain, BEFORE notify"*).

That is why `paintOwedAnchors`'s attributes survive at all: they are re-applied after every
commit, from a subscription. **There are two such subscriptions on this page**, and a door built as
a node would have to hang off one of them:

- `tools/newsprint/web/boot.ts:234`, `editor.subscribe(paint)` → `decorateActiveAnchor` +
  `decorateAnchorChips` (`boot.ts:212`, `:217`). This IS installed on the zoom page:
  `zoom/main.ts:106` hands `createEditorMount` to `withZoomPage`, and
  `editor-mount.ts:17` calls `mountConversation` (`web/boot.ts:108`).
- `zoom/mount.ts:272`, `made.subscribe(committed)` → `repaint()` → `paintOwedAnchors(host, doc, seat)`
  (`zoom/mount.ts:201`).

A pseudo-element needs neither. **Nothing has to re-run it, because there is nothing to re-run.**

There is also a *reference-skip fast path* for unchanged blocks (`reconcile.ts:148-186` and
`mount.ts:596`), which means a node-based door would survive on quiet blocks and vanish on edited
ones — intermittent, which is worse than always-broken.

### R4 — How does `#p/` route today?

`levels.ts:38-50`'s `levelFromHash` maps `#p/<handle>` → `{ kind: "passage", handle }`.
`levels.ts:60-68`'s `levelForPassage` is what decides between Level 1 and Level 2 and is
**unchanged by this slice**. `marks.ts:61-75`'s `destinationFor` supplies its arguments: the passage
is addressed by the FIRST handle on the span (`marks.ts:72-74`), the conversations are the live
ones among that span's handles.

`main.ts`'s `paint()` (`main.ts:173-207`) has exactly one real branch,
`level.kind === "conversation"` (`main.ts:185-196`). Everything else falls through to
`main.ts:204-206`, which appends or reuses a `<p id="zoom-pending">` reading `"Arrives in Z2."`
(`main.ts:42`). **That is what a `PassageLevel` renders today, and what Task 5 replaces.**

### R5 — Which existing reading function lists a passage's conversations?

**None does. I checked and there is no such function.** `packages/marginalia`'s index exports
`layout`, `comments`, `branches`, `question-card`, `reply-render`, `agent-color`, `mentions`,
`scrub`, `footprint`, `proposals` (`packages/marginalia/src/index.ts`); `layout.ts` exports only
`layoutRail`/`Card`/`Placed` — rail geometry, not grouping. `readThreads` returns a flat list
(`comments.ts:1158`). `tools/newsprint/web/threads.ts`'s `classify` groups by *state*
(open/resolved/orphaned), not by passage. Nothing under `.shell/zoom/` groups either.

**The derivation this slice adds** (Task 3) composes three things that do exist:

- `selectorFor(handle)` (`thread-class.ts:39-42`) — the attribute-word selector for a thread's
  anchor spans;
- `anchorHandles(target)` (`marks.ts:22-32`) — every thread handle carried by one span, already
  written to return a LIST because *"a span can carry several"*;
- `readThreads(doc)` (`@zettel/marginalia`) — for each handle's own state and turns.

**The span is the passage, and that is a deliberate choice, not a shortcut.** The door's own
routing already reads the handle set off the span (`marks.ts:100` → `destinationFor` →
`levelForPassage`). If Level 1 re-derived the set from the record by anchor overlap, the two could
disagree — a door that says "2+, go to Level 1" landing on a list of one. Reading the same source
makes divergence unconstructible.

**Two threads on one passage really do share one span**, which is what makes the fixture work:
`packages/projection/src/segment.ts:75-85` collects "ALL covering decorations' classNames split on
whitespace ... into a Set, sorted", and `packages/editor/src/editor.ts:427` names
`buildClassAt` as the thing that *"merges overlapping classNames per"* run. `render.ts:632-637`
then opens exactly one `<span>` per distinct merged class string.

### R6 — What does Z2a's conversation head render today, and what has to move?

`conversation/view.ts:26-38`'s `buildHead` builds `.zoom-convo-head` containing a `<span>` (before),
a `<mark class="zoom-convo-passage">` and a `<span>` (after). `renderConversation`
(`conversation/view.ts:141-151`) builds that head, an `<hr class="zoom-convo-rule">`, and the turns,
and ends:

```ts
  host.replaceChildren(head, rule, ...turns);
```

`conversation/mount.ts:89-93` calls it on every `show()` and every `refresh()`, and `refresh()` is
wired to `onCommit` (`main.ts:120-126`), which fires on every commit, local or remote.

**So the head is destroyed and rebuilt on every commit.** A pinned header inside that host would
be too. This is precisely why Z2b's composer is a permanent sibling — `main.ts:54-71` and
`zoom/mount.ts:53-61` both write the reasoning down. **The same pattern applies here**, and the same
way: `main.ts` splits `#zoom-conversation` into permanent children, and only the body is replaced.

`zoom.css`'s `#zoom-conversation` (`padding: 32px 56px 36px`) has no `overflow`, so a
`position: sticky` child resolves against the viewport — the page is the one scroller (spec §2).

### R7 — The Escape handshake, and what is really four-party

**The design's "four-party" framing is one party out.** A caret in marked text is a *state*, not a
listener — nothing on this page listens for Escape on behalf of a caret. The listeners that
actually exist, and the order they run in for a key pressed with focus inside `#editor`:

| # | listener | target | phase | citation |
|---|---|---|---|---|
| 1 | selection float | `document` | **capture** | `select.ts:212` |
| 2 | record-link completion | `#editor` | **capture** | `links.ts:315` |
| 3 | marks (Enter door) | `#editor` | **capture** | `marks.ts:112` — **deleted by Task 1** |
| 4 | view-dom input | `#editor` | bubble | `mount.ts:3891` — handles no Escape (grep: no `"Escape"` in `packages/view-dom/src/mount.ts`) |
| 5 | level router | `document` | bubble | `main.ts:228` |

And for a key pressed in the composer's textarea, which is NOT inside `#editor`:

| # | listener | target | phase | citation |
|---|---|---|---|---|
| 1 | selection float | `document` | **capture** | `select.ts:212` |
| 2 | composer | the textarea | bubble | `composer.ts:117` |
| 3 | level router | `document` | bubble | `main.ts:228` |

**The ordering, argued rather than asserted.** Capture runs root-to-target and bubble runs
target-to-root, so `document`'s CAPTURE listener sees the key before anything below it, and
`document`'s BUBBLE listener sees it after everything below it. Therefore:

- The composer beats the **router** by tree position, unconditionally, whatever order they
  registered in. *(This is the half an earlier plan for this surface got right.)*
- The composer does **not** beat the **float**, and cannot: the float is on `document` in capture,
  so it is reached FIRST. An earlier plan claimed a bubble listener on the textarea *"fires before
  the event ever reaches `document`"* — that is true of `document`'s bubble listener and false of
  its capture listener. Do not repeat it.
- The composer is safe only because the float's handler is a **no-op while the float is closed**
  (`select.ts:198-199`: it returns unless `hide()` reports it actually closed something), and the
  float cannot be open above Level 0, because `floatShouldShow` requires a non-collapsed selection
  in a measurable, visible editor (`select.ts:43-50`, `select.ts:158-167`). That is a **behavioural
  invariant, not a DOM-ordering guarantee.**
- Listener 2 above, `links.ts:315`, is a **fifth party the design does not count**. It is a capture
  listener on the editor host and it consumes Escape — but only while the record-link completion
  popup is open (`links.ts:298`, guarded by `if (completion === null) return;` at `links.ts:297`).
  It reaches this page unconditionally through `bootShell` → `mountShellLinks`. It is not new and
  this slice does not change it; it is written down here so the next reader does not rediscover it
  as a defect.

**What this slice actually changes about Escape: nothing.** No listener is added. One capture
listener is *removed* (marks' Enter door, which never handled Escape). A caret in marked text at
Level 0 produces: float (closed, no-op) → links (no completion, no-op) → view-dom (no Escape
branch) → router, and `router.up()` returns `false` at the document level (`levels.ts:129`), so
nothing happens — which is correct.

**What can only be decided in a browser, and therefore what Task 7 gates:**

- that clicking marked text produces a real caret and typing lands in the document — jsdom has no
  layout and no caret to place;
- that placing that caret does not open the float (a collapsed selection is not measurable, so
  `place()` hides — deterministic from source, but the *selection* is not, in jsdom);
- that with a caret live in the hidden editor at Level 2, the first Escape blurs a focused composer
  without changing level and the second climbs;
- that a mark's `::after` really does produce a hit region distinguishable from its text at the
  page's real font and measure.

A unit test in jsdom would agree with whichever ordering the test itself set up, which is exactly
how this got stated backwards the first time. Do not substitute one.

---

## Findings against the design document

These are places the design is wrong, silent, or unbuildable as written. Each is answered below by
a decision this plan takes; none is routed around.

**F1 — Deleting the Enter door leaves the door with no keyboard route, and the design does not say
what replaces it.** §2 requires that a mark's text behave exactly like the prose beside it, which
makes `marks.ts:103-109`'s Enter door unbuildable alongside it: a caret in marked text must be able
to split a paragraph. But the door itself is a pseudo-element, and a pseudo-element cannot be
focused, tabbed to, or activated by a key. So this slice **removes** keyboard access to a
conversation from the reading column and adds none back. That is a real regression against today's
behaviour and it is an accessibility one. **This plan does not invent a replacement binding** —
choosing one is design. Task 8 files the question on the record and the slice ships the regression
named rather than hidden. Note what softens it: every conversation on the page is still reachable
without a pointer, through the top bar's state dot (`topbar.ts`, `openOwed`) and the foot's door
(`page.ts:60-88`), and Level 1's rows are real `<button>`s.

**F2 — §3's numbers are flex-container numbers and the mark is inline text.** The design quotes
`align-self: center`, `flex-shrink: 0` and `column-gap: 4px` from board `1GZ-0`. Those are
properties of a flex item in the board's own layout; a `.zthread` span is a run of inline text
inside `contentEditable` prose, and turning prose into a flex row would destroy the line-breaking
that makes it prose. The inline-flow translations, which preserve every intent: `column-gap: 4px`
→ `margin-left: 4px`; `align-self: center` → `vertical-align: middle`; `flex-shrink: 0` → nothing
at all, because an inline-block is already atomic and never shrinks. Task 2 writes them and says so
in the rule's own comment.

**F3 — §4's container numbers have the same problem, and Z2a already got it right.** §4 asks for
the header container to be `display: flex; flex-wrap: wrap; column-gap: 4px`. Applied to
`.zoom-convo-head` that would insert a 4px gap between the dimmed lead-in, the passage, and the
dimmed tail — three fragments of one sentence, pulled apart. Z2a renders them as inline text in a
block (`view.ts:26-38`, `zoom.css`'s `.zoom-convo-head`), which reads as the sentence it is. **The
rest of §4's numbers already ship exactly as written**: `--ink` on `--highlight` for the passage,
`--ink-muted` around it, `var(--size-body)/var(--leading-body) var(--font-document)` for both
(`zoom.css`, `.zoom-convo-head` / `.zoom-convo-passage`). This slice keeps all of that and adds
only the pinning. The flex numbers are not applied.

**F4 — the ring's stroke width is unspecified.** §3 says "a 6px ring in `--identity`" and gives no
thickness. The nearest ruled precedent is spec §5's staff disc, *"1.5px identity rings"*, shipped
as `zoom.css`'s `.zoom-disc-staff { border: 1.5px solid var(--identity) }` at 22px. At 6px, 1.5px
is a quarter of the box; this plan ships **1px** and names it, beside the 6px, as one of the two
numbers §3 already admits were not proven at size. Both move together if the screenshot says so.

**F5 — "one component used at both levels" is only achievable by moving the head out of Z2a's
tested surface, and that has a real cost this plan pays.** `renderConversation` loses its
`context`, `ConversationModel` loses a field, and four existing tests change owner:
`conversation/view.test.ts:30` and `:207` (which assert the head) move to the header's own test
file, and `conversation/mount.test.ts:80`, `:125` re-point at the header host. The design does not
mention this; it is the honest price of §4's "one component", and Task 4 pays it explicitly rather
than growing a second head.

**F6 — §5 says "the reply count" without saying what it counts.** This plan counts **turns after
the opening one** — `liveReplies.length - 1` — matching spec §2's Level-1 head ("reply count" beside
"first line", i.e. the opening turn is what the first line comes from and the count is what follows
it). Named here so a reader can rule otherwise in one line.

---

## What this slice does NOT build

- **A keyboard route to the door.** See F1. This is a named regression, not an oversight.
- **Touch.** The design rules it out by name (§7): a 6px target is below any touch minimum, and
  this page has never been designed for touch.
- **A news dot on a mark.** The design retires it (§7): the door now occupies that position, and
  news keeps the home it has.
- **Editing from Level 1 or Level 2.** The header is a quotation, not an editing surface (§7).
- **A composer at Level 1** (§5: *"a composer belongs to a conversation, and at Level 1 you have not
  chosen one yet"*). `page.setComposerThread(null)` at that level.
- **Level 3.** Unchanged from Z2a's deferral (spec §10), and `fence.test.ts:374-379` still pins
  that `conversation/view.ts` constructs no button or anchor.
- **"edited" under the passage.** Still unbuildable for the reason spec §10 gives: nothing durable
  remembers what the passage said when the first question was asked.
- **`crumbLabelOf`'s cap changing.** §4 says the crumb "returns to naming the record". That is
  already what it does at every level but a conversation (`topbar.ts`'s `conversation: null`), and
  the cap stays (`context.ts:60`, `CRUMB_CAP = 60`) — a conversation's own segment still names the
  passage, because there is nothing else to call a conversation.

---

## File Structure

| File | Responsibility |
|---|---|
| `.shell/zoom/marks.ts` (modify) | `doorHit` (pure geometry) + `anchorOf`; the click opens only on the door; the Enter door is deleted. |
| `.shell/zoom/marks.test.ts` (new) | This module has **no test file today** — verified by grep. Task 1 creates one. |
| `.shell/zoom/passage.ts` (new) | Pure-ish derivation: `conversationsOnPassage`, `passageRowsOf`, `contextOf`. |
| `.shell/zoom/passage.test.ts` (new) | Its tests. |
| `.shell/zoom/passage-header.ts` (new) | The shared, pinned header component: `mountPassageHeader(host)`. |
| `.shell/zoom/passage-header.test.ts` (new) | Its tests, including the two that move out of `conversation/view.test.ts`. |
| `.shell/zoom/passage-page.ts` (new) | Level 1: the header plus one row per conversation. |
| `.shell/zoom/passage-page.test.ts` (new) | Its tests. |
| `.shell/zoom/conversation/view.ts` (modify) | Stops building the head and the rule; `ConversationModel` loses `context`. |
| `.shell/zoom/conversation/view.test.ts` (modify) | Two tests move out; one changes its name. |
| `.shell/zoom/conversation/mount.ts` (modify) | Takes a `PassageHeader` and renders the context into it; uses `contextOf`. |
| `.shell/zoom/conversation/mount.test.ts` (modify) | Head assertions re-point at the header host. |
| `.shell/zoom/main.ts` (modify) | `#zoom-passage` and `#zoom-passage-list` hosts; the `passage` branch in `paint()`; `showPassage`/`hideLevels`. |
| `.shell/zoom.css` (modify) | The door, the pinned header, Level 1's rows. |
| `.shell/css-contract.test.ts` (modify) | Two dress gates: the door is one appearance; the door is a pseudo-element. |
| `tools/newsprint/e2e/shell-zoom-page.e2e.ts` (modify) | Four new browser scenes; `pageerror` on every one. |
| `tools/zettel-cli/package.json`, `CHANGELOG.md` (modify) | 0.91.0. |

**Reused, never edited:** `levels.ts`'s `levelForPassage`; `thread-class.ts`'s `selectorFor`;
`@zettel/marginalia`'s `readThreads`; `@zettel/model`'s `materialize`;
`tools/zettel-cli/src/unanswered.ts`'s `unansweredFor` (already reached from zoom through
`page.ts:6` and `marks.ts:11`); `conversation/context.ts`'s `sentenceAround` and `crumbLabelOf`;
`conversation/view.ts`'s `displayFormOf`; `topbar.ts`'s `discKindFor`.

---

## Task 1: A mark's text takes the caret; only the door takes the click

**Files:**
- Modify: `tools/newsprint/web/.shell/zoom/marks.ts`
- Create: `tools/newsprint/web/.shell/zoom/marks.test.ts`

**Interfaces:**

```ts
// Consumes: nothing new.
// Produces:
export const DOOR_HIT: number;

export const doorHit = (
  rects: readonly { readonly top: number; readonly bottom: number; readonly right: number }[],
  x: number,
  y: number,
): boolean;

// Unchanged in shape, still exported:
export const anchorHandles: (target: EventTarget | null) => readonly string[];
export const paintOwedAnchors: (editorHost: HTMLElement, doc: Doc, seat: string) => void;
export const destinationFor: (doc: Doc, handles: readonly string[]) => PassageLevel | ConversationLevel | null;
export const bindMarks: (opts: MarksOptions) => Marks;
```

- [ ] **Step 1: Write the failing test.** Create
      `tools/newsprint/web/.shell/zoom/marks.test.ts`:

```ts
// @vitest-environment jsdom
//
// marks.ts had NO test file before this slice (verified by grep across `.shell`, 2026-09-08) --
// `bindMarks`, `anchorHandles` and `destinationFor` were covered only indirectly, by the browser
// scenes. This file exists because the door's hit test is arithmetic, and arithmetic wants a unit
// test even when the geometry it consumes can only be trusted in a browser.
import { afterEach, expect, test, vi } from "vitest";
import { apply, createAllocator, doc, marker, pid, text, type Doc } from "@zettel/model";
import { buildComment } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { classFor } from "../../thread-class.ts";
import { DOOR_HIT, anchorHandles, bindMarks, destinationFor, doorHit } from "./marks.ts";

registerCommentIsland();

const bound: { destroy(): void }[] = [];
afterEach(() => {
  bound.splice(0).forEach((marks) => marks.destroy());
  document.body.replaceChildren();
});

/** A rect shaped like the ones `getClientRects()` returns; jsdom has no layout, so we supply it. */
const rect = (top: number, bottom: number, right: number) => ({ top, bottom, right });

/** A doc with two threads on the SAME range, so one span carries two handles. */
const seeded = () => {
  const nik = createAllocator("nik", 100);
  let current: Doc = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "a discussed sentence"));
  const first = buildComment(current, nik.agent, nik, 0, 10);
  current = apply(current, first.txn);
  const second = buildComment(current, nik.agent, nik, 0, 10);
  current = apply(current, second.txn);
  return { current, first: first.handle, second: second.handle };
};

/**
 * A mark span with a supplied geometry. `getClientRects` is defined on the instance because jsdom
 * returns an empty list for every element, which would make every hit test false and every
 * assertion below vacuous.
 */
const markSpan = (classes: string, rects: readonly { top: number; bottom: number; right: number }[]) => {
  const host = document.body.appendChild(document.createElement("div"));
  host.id = "editor";
  const span = host.appendChild(document.createElement("span"));
  span.className = classes;
  span.append(document.createTextNode("a discussed"));
  Object.defineProperty(span, "getClientRects", { value: () => rects, configurable: true });
  return { host, span };
};

const collapsedSelection = (): void => {
  vi.spyOn(window, "getSelection").mockReturnValue({ isCollapsed: true } as unknown as Selection);
};

test("doorHit is false inside the mark's own text and true in the ring after it", () => {
  const rects = [rect(100, 120, 300)];
  expect(doorHit(rects, 200, 110)).toBe(false);
  expect(doorHit(rects, 300 - DOOR_HIT - 1, 110)).toBe(false);
  expect(doorHit(rects, 300 - 1, 110)).toBe(true);
  expect(doorHit(rects, 300, 110)).toBe(true);
});

test("doorHit reads the LAST line box, because that is where ::after renders", () => {
  // A mark broken across two lines: the first fragment ends at x=900, the second at x=180.
  const rects = [rect(100, 120, 900), rect(120, 140, 180)];
  expect(doorHit(rects, 899, 110), "the first line's end is text, not a door").toBe(false);
  expect(doorHit(rects, 179, 130), "the last line's end is the door").toBe(true);
});

test("doorHit is false past the right edge, and false above and below the line", () => {
  const rects = [rect(100, 120, 300)];
  expect(doorHit(rects, 301, 110)).toBe(false);
  expect(doorHit(rects, 299, 99)).toBe(false);
  expect(doorHit(rects, 299, 121)).toBe(false);
});

test("doorHit with no rects at all is false, not a throw", () => {
  expect(doorHit([], 10, 10)).toBe(false);
});

test("a click on the mark's TEXT does not navigate -- it is left to place a caret", () => {
  const { current, first } = seeded();
  const { host, span } = markSpan(classFor(first), [rect(100, 120, 300)]);
  const go = vi.fn();
  bound.push(bindMarks({ editorHost: host, doc: () => current, go }));
  collapsedSelection();
  span.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 200, clientY: 110 }));
  expect(go).not.toHaveBeenCalled();
});

test("a click on the DOOR navigates", () => {
  const { current, first } = seeded();
  const { host, span } = markSpan(classFor(first), [rect(100, 120, 300)]);
  const go = vi.fn();
  bound.push(bindMarks({ editorHost: host, doc: () => current, go }));
  collapsedSelection();
  span.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 299, clientY: 110 }));
  expect(go).toHaveBeenCalledTimes(1);
  expect(go.mock.calls[0]![0]).toEqual({ kind: "conversation", handle: first });
});

test("a door click on a span carrying two threads goes to the passage, not to one of them", () => {
  const { current, first, second } = seeded();
  const { host, span } = markSpan(`${classFor(first)} ${classFor(second).split(" ")[1]}`, [rect(100, 120, 300)]);
  const go = vi.fn();
  bound.push(bindMarks({ editorHost: host, doc: () => current, go }));
  collapsedSelection();
  span.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 299, clientY: 110 }));
  expect(anchorHandles(span)).toEqual([first, second]);
  expect(go.mock.calls[0]![0]).toEqual({ kind: "passage", handle: first });
});

// THE RULE THIS SLICE EXISTS FOR. Enter inside a mark used to open its conversation
// (marks.ts's deleted onKeyDown); with a caret now legitimately resting in marked text, Enter is
// a paragraph split and must reach the editor untouched.
test("Enter inside a mark does not navigate and is not consumed", () => {
  const { current, first } = seeded();
  const { host, span } = markSpan(classFor(first), [rect(100, 120, 300)]);
  const go = vi.fn();
  bound.push(bindMarks({ editorHost: host, doc: () => current, go }));
  collapsedSelection();
  const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  span.dispatchEvent(event);
  expect(go).not.toHaveBeenCalled();
  expect(event.defaultPrevented).toBe(false);
});

test("a click that ends a drag is a selection, never a door", () => {
  const { current, first } = seeded();
  const { host, span } = markSpan(classFor(first), [rect(100, 120, 300)]);
  const go = vi.fn();
  bound.push(bindMarks({ editorHost: host, doc: () => current, go }));
  vi.spyOn(window, "getSelection").mockReturnValue({ isCollapsed: false } as unknown as Selection);
  span.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 299, clientY: 110 }));
  expect(go).not.toHaveBeenCalled();
});

test("a door click on prose that carries no mark does nothing", () => {
  const { current } = seeded();
  const host = document.body.appendChild(document.createElement("div"));
  const plain = host.appendChild(document.createElement("span"));
  plain.append(document.createTextNode("plain prose"));
  const go = vi.fn();
  bound.push(bindMarks({ editorHost: host, doc: () => current, go }));
  collapsedSelection();
  plain.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 299, clientY: 110 }));
  expect(go).not.toHaveBeenCalled();
});

test("destinationFor still drops a handle whose thread is gone", () => {
  const { current, first } = seeded();
  expect(destinationFor(current, ["999.bm9ib2R5"])).toBeNull();
  expect(destinationFor(current, [first])).toEqual({ kind: "conversation", handle: first });
});
```

- [ ] **Step 2: Run it and watch it fail**

```bash
npx vitest run tools/newsprint/web/.shell/zoom/marks.test.ts
```

Expected: FAIL — `marks.ts` exports neither `DOOR_HIT` nor `doorHit`, so the import throws before
any test body runs, and the file reports a transform/collection error naming those two names.

- [ ] **Step 3: Write the implementation.** In `tools/newsprint/web/.shell/zoom/marks.ts`:

Replace the body of `anchorHandles` so the `closest` walk is shared, and add the two new exports
directly beneath it:

```ts
/**
 * The `.zthread` span at `target`, or null. Split out of `anchorHandles` because the click path
 * now needs the ELEMENT (to measure it), not only its handles.
 */
const anchorOf = (target: EventTarget | null): Element | null => {
  const start = target instanceof Element ? target
    : target instanceof Node ? target.parentElement : null;
  return start?.closest(`.${THREAD_CLASS}`) ?? null;
};

/**
 * Every thread handle carried by the span at `target`.
 *
 * A SPAN CAN CARRY SEVERAL. Two conversations about overlapping prose share the characters where
 * they overlap, and that span gets a class token per thread -- so this returns a list, and the
 * caller decides between them. Reading only the first is how the second conversation on a passage
 * becomes unreachable.
 */
export const anchorHandles = (target: EventTarget | null): readonly string[] => {
  const anchor = anchorOf(target);
  if (anchor === null) return [];
  return [...new Set([...anchor.classList].flatMap((token) => {
    if (token === THREAD_ACTIVE_CLASS) return [];
    const handle = handleFromClassList([token]);
    return handle === null ? [] : [handle];
  }))];
};

/**
 * The door's hit box, in px, measured back from the right edge of the mark's last line box: the
 * 4px gap plus the 6px ring `zoom.css`'s `#editor .zthread::after` draws there. ONE NUMBER, TWO
 * PLACES -- change it here and in that rule together, or the box and the paint drift apart and
 * the door becomes a strip of prose that navigates.
 */
export const DOOR_HIT = 10;

/**
 * Did this pointer land on the door rather than on the mark's own text?
 *
 * THE DOOR IS A PSEUDO-ELEMENT, so it is never an event target of its own: `event.target` is the
 * `.zthread` span whether the pointer hit a letter or the ring after it, and there is no DOM node
 * to ask. Geometry is the only channel left.
 *
 * THE LAST RECT, NOT THE BOUNDING ONE. A mark broken across lines has one client rect per line
 * fragment, and `::after` renders at the END of the content -- so it lives in the last fragment.
 * `getBoundingClientRect()` would union the fragments and put the "door" at the right edge of
 * whichever line happened to be widest, which on a wrapped mark is a strip of ordinary prose.
 */
export const doorHit = (
  rects: readonly { readonly top: number; readonly bottom: number; readonly right: number }[],
  x: number,
  y: number,
): boolean => {
  const last = rects[rects.length - 1];
  if (last === undefined) return false;
  return y >= last.top && y <= last.bottom && x > last.right - DOOR_HIT && x <= last.right;
};
```

Replace `bindMarks`'s listeners. The whole tail of the file becomes:

```ts
export const bindMarks = (opts: MarksOptions): Marks => {
  const { editorHost } = opts;
  const page = editorHost.ownerDocument;

  const open = (handles: readonly string[]): boolean => {
    const level = destinationFor(opts.doc(), handles);
    if (level === null) return false;
    opts.go(level);
    return true;
  };

  /*
   * A CLICK ON THE MARK'S TEXT IS LEFT ALONE, AND THAT IS THE POINT (passage-door design §2).
   *
   * This handler used to open the conversation for a click anywhere in the mark. Nothing here
   * prevented the caret -- view-dom's own click handler places one for ordinary prose, and
   * preventDefaults only for a <summary> or a task checkbox (mount.ts:3707-3731) -- but
   * `opts.go(...)` changed the level in the same tick and `main.ts`'s paint() hides `#editor`, so
   * the caret landed in an element that was hidden before the frame painted. Marked text was the
   * one place in the document a caret could not be seen.
   *
   * So there is nothing to ADD for the caret. There is something to STOP doing: only open when
   * the pointer actually landed on the door.
   *
   * The collapsed-selection guard stays: a click that ENDS a drag is a selection, not a door, and
   * without it selecting across a mark zooms into it as the pointer comes up.
   */
  const onClick = (event: MouseEvent): void => {
    if (page.defaultView?.getSelection()?.isCollapsed !== true) return;
    const anchor = anchorOf(event.target);
    if (anchor === null) return;
    if (!doorHit([...anchor.getClientRects()], event.clientX, event.clientY)) return;
    open(anchorHandles(anchor));
  };

  /*
   * THE ENTER DOOR IS GONE, DELIBERATELY. It opened the conversation on a bare Enter with a
   * collapsed selection inside a mark, and preventDefaulted when it did. Now that a caret can
   * legitimately rest in marked text (§2), that would make Enter -- a paragraph split -- into
   * navigation, which is exactly the "less editable than the sentence beside it" the design
   * forbids. The cost is real and named in the plan (finding F1): the door has no keyboard route.
   * Do not restore this handler to fix that; a key that also types is not the answer.
   */
  editorHost.addEventListener("click", onClick);
  return {
    destroy: () => {
      editorHost.removeEventListener("click", onClick);
    },
  };
};
```

- [ ] **Step 4: Run it and watch it pass**

```bash
npx vitest run tools/newsprint/web/.shell/zoom/marks.test.ts
```

Expected: `Test Files 1 passed (1)`, `Tests 11 passed (11)`.

- [ ] **Step 5: Prove three gates red.** Each line says what mutation makes it red.

*Gate: "a click on the mark's TEXT does not navigate" — red when the door test is dropped from the
click path.*
*Gate: "a click on the DOOR navigates" — red when the hit box has zero width.*
*Gate: "Enter inside a mark does not navigate" — red when the deleted Enter handler comes back.*

```bash
F=tools/newsprint/web/.shell/zoom/marks.ts
cp $F /tmp/marks.bak

# (a) the door test dropped: every click on the mark navigates again
perl -0pi -e 's/    if \(!doorHit\(\[\.\.\.anchor\.getClientRects\(\)\], event\.clientX, event\.clientY\)\) return;\n//' $F
grep -c 'doorHit(\[...anchor' $F     # MUST print 0
npx vitest run tools/newsprint/web/.shell/zoom/marks.test.ts   # MUST fail on "a click on the mark's TEXT"
cp /tmp/marks.bak $F

# (b) a zero-width hit box: the door itself stops opening
perl -0pi -e 's/x > last\.right - DOOR_HIT/x > last.right/' $F
grep -c 'x > last.right \&\&' $F     # MUST print 1
npx vitest run tools/newsprint/web/.shell/zoom/marks.test.ts   # MUST fail on "a click on the DOOR navigates"
cp /tmp/marks.bak $F

# (c) the Enter door restored
python3 - "$F" <<'PY'
import sys
path = sys.argv[1]
src = open(path).read()
handler = '''  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Enter") return;
    const selection = page.defaultView?.getSelection();
    if (selection?.isCollapsed !== true) return;
    if (open(anchorHandles(selection.anchorNode))) event.preventDefault();
  };
  editorHost.addEventListener("keydown", onKeyDown, true);
'''
src = src.replace('  editorHost.addEventListener("click", onClick);', handler + '  editorHost.addEventListener("click", onClick);')
open(path, "w").write(src)
PY
grep -c 'const onKeyDown' $F          # MUST print 1
npx vitest run tools/newsprint/web/.shell/zoom/marks.test.ts   # MUST fail on "Enter inside a mark"
cp /tmp/marks.bak $F

npx vitest run tools/newsprint/web/.shell/zoom/marks.test.ts   # green again, 11 passed
```

Note for (c): the restored handler dispatches on the *selection's* anchor node, and the test
dispatches the event on the span with a stubbed collapsed selection whose `anchorNode` is
`undefined` — so it will NOT reach `open`. **If the mutation runs green, that is the mutation
failing to apply, not the gate being wrong.** Replace the stub in that one run with
`{ isCollapsed: true, anchorNode: span }` and re-run before trusting anything. This repo has
shipped a green gate that proved nothing exactly this way; do not skip the check.

- [ ] **Step 6: Verify and commit**

```bash
npx vitest run tools/newsprint/web/.shell            # 1 failed | 30 passed (31) files; the pinned red only
node scripts/typecheck-all.mjs                       # typecheck-all: clean
git add tools/newsprint/web/.shell/zoom/marks.ts tools/newsprint/web/.shell/zoom/marks.test.ts
git commit -m "feat(zoom): a mark's text takes the caret; only its door takes the click"
```

---

## Task 2: The door's dress, and the two things it must never become

**Files:**
- Modify: `tools/newsprint/web/.shell/zoom.css`
- Modify: `tools/newsprint/web/.shell/css-contract.test.ts`

**Interfaces:** none — CSS and a gate.

**The numbers, and where each comes from.**

| | value | source |
|---|---|---|
| size | `width: 6px; height: 6px` | design §3, from board `1GZ-0` |
| gap | `margin-left: 4px` | design §3 (`column-gap: 4px`), translated to inline flow — finding F2 |
| vertical | `vertical-align: middle` | design §3 (`align-self: center`), translated — finding F2 |
| corner | `border-radius: var(--radius-sheet)` | board's `border-radius: 3px`; the token IS 3px (`css-contract.test.ts:75`), and 3px on a 6px box is a circle |
| ink | `border: 1px solid var(--identity)` | design §3, "a ring, not the board's fill, and this is a ruling". The 1px is not in the design — finding F4 |
| owed | *nothing* | design §3, "One dot, one appearance" — there is deliberately no `[data-margin-owed]` variant |

- [ ] **Step 1: Write the failing gate**, appended to `tools/newsprint/web/.shell/css-contract.test.ts`:

```ts
// THE DOOR (passage-door design §3), AND THE TWO WAYS IT GOES WRONG.
//
// It lives in zoom.css and not document.css deliberately: document.css is linked by BOTH shells
// (zoom/index.html links ../document.css), and the classic page has a margin and needs no door.
test("the door is a pseudo-element on the mark, in identity, and looks the same owed or not", () => {
  const door = rule("#editor .zthread::after", zoomCss);
  expect(door, "zoom.css must carry the door rule").not.toBe("");
  expect(door).toMatch(/content:\s*""/);
  expect(door).toMatch(/width:\s*6px/);
  expect(door).toMatch(/height:\s*6px/);
  expect(door).toMatch(/margin-left:\s*4px/);
  expect(door).toMatch(/vertical-align:\s*middle/);
  // `display: inline-block` does two jobs and both are load-bearing: it gives the ring a box with
  // a width at all, and it makes the ring an ATOMIC inline, which the span's own
  // `text-decoration: underline` (document.css's `#editor .zthread`) does not paint through -- so
  // the 4px gap is a real gap and not four underlined pixels.
  expect(door).toMatch(/display:\s*inline-block/);
  expect(door).toMatch(/border:\s*1px solid var\(--identity\)/);
  expect(door).toMatch(/border-radius:\s*var\(--radius-sheet\)/);

  // ONE APPEARANCE, ALWAYS. Debt is said by the underline -- document.css's
  // `#editor .zthread[data-margin-owed]` -- and a door that also turned --obligation would give
  // debt a second home on the same mark, two characters from the first.
  expect(door, "the door must not wear the obligation hue").not.toContain("--obligation");
  expect(zoomCss, "no owed variant of the door may exist")
    .not.toMatch(/\[data-margin-owed\][^{}]*::after/);
  expect(zoomCss, "no owed variant of the door may exist")
    .not.toMatch(/::after[^{}]*\[data-margin-owed\]/);
});
```

- [ ] **Step 2: Run it and watch it fail**

```bash
npx vitest run tools/newsprint/web/.shell/css-contract.test.ts
```

Expected: FAIL — `Tests 1 failed | 18 passed (19)`, the failure being
`the door is a pseudo-element on the mark…` with `expected '' not to be ''` on the first
assertion, because `zoom.css` carries no `#editor .zthread::after` rule.

- [ ] **Step 3: Write the dress**, appended to `tools/newsprint/web/.shell/zoom.css` at the end of
      the marks/document section (immediately after the `.zoom-float` block, before
      `#zoom-conversation`):

```css
/* ---- The door (passage-door design §3) ---- */

/*
 * A PSEUDO-ELEMENT, AND THAT IS THE WHOLE MECHANISM.
 *
 * Anything this page appended into `#editor` as a real node would be swept out on the next
 * reconcile of that block: `packages/view-dom/src/reconcile.ts`'s `partitionChildren` pushes every
 * element with no `data-z`/`data-z-shadow`/`data-z-island`/`data-z-card-part` into
 * `staleInlineNodes` and removes it, AND harvests its text nodes into the block's own inline
 * content on the way past -- the failure that file's own comment calls critical. Worse, a
 * reference-skip fast path means unchanged blocks are not reconciled at all, so a node-based door
 * would survive on quiet paragraphs and vanish on edited ones: intermittent, not absent.
 *
 * `::after` is in no DOM. The record gains no character, the caret cannot enter it, no repaint has
 * to re-place it, and there is nothing for `document.execCommand`, a paste, or a backspace to
 * reach.
 *
 * `display: inline-block` does two jobs. It gives the ring a box with a width at all, and it makes
 * the ring an ATOMIC inline -- which the span's own `text-decoration: underline` does not paint
 * through -- so the 4px gap is a real gap.
 *
 * THE BOARD'S FLEX NUMBERS DO NOT TRANSFER (plan finding F2). `1GZ-0` draws this slot as a flex
 * item: `column-gap: 4px`, `align-self: center`, `flex-shrink: 0`. A `.zthread` span is a run of
 * inline text in flowing prose; making that a flex row would destroy its line breaking. The
 * inline translations preserve every intent: `margin-left` for the gap, `vertical-align: middle`
 * for the centring, and nothing at all for `flex-shrink`, because an inline-block never shrinks.
 *
 * ONE APPEARANCE, ALWAYS (§3). There is deliberately no `[data-margin-owed]` variant of this rule
 * anywhere: debt is said by the underline (document.css's `#editor .zthread[data-margin-owed]`)
 * and nowhere else, and a gate in css-contract.test.ts asserts one never appears.
 *
 * TWO NUMBERS HERE WERE NOT PROVEN AT SIZE, and the design says so of the first: the 6px box (§3,
 * "the one number here that was not proven at size") and the 1px stroke, which the design does not
 * specify at all. If it reads as noise or vanishes at 1440, the named fallback is the board's
 * filled dot at reduced opacity -- `background: var(--identity); border: 0; opacity: .5` -- which
 * is this rule and nothing else.
 *
 * `DOOR_HIT` in marks.ts is 4 + 6 = 10. Change these two lengths and that constant together.
 */
#editor .zthread::after {
  content: "";
  display: inline-block;
  box-sizing: border-box;
  width: 6px;
  height: 6px;
  margin-left: 4px;
  vertical-align: middle;
  border: 1px solid var(--identity);
  border-radius: var(--radius-sheet);
  cursor: pointer;
}
```

- [ ] **Step 4: Run it and watch it pass**

```bash
npx vitest run tools/newsprint/web/.shell/css-contract.test.ts
```

Expected: `Test Files 1 passed (1)`, `Tests 19 passed (19)`.

- [ ] **Step 5: Prove two gates red**

*Gate: "no owed variant may exist" — red when a `[data-margin-owed]` door rule is added.*
*Gate: "the door must be a ring, in identity" — red when the ring becomes a fill.*

```bash
F=tools/newsprint/web/.shell/zoom.css
cp $F /tmp/zoom.css.bak

# (a) an owed variant -- exactly the duplication §3 forbids
printf '\n#editor .zthread[data-margin-owed]::after { border-color: var(--obligation); }\n' >> $F
grep -c 'data-margin-owed\]::after' $F   # MUST print 1
npx vitest run tools/newsprint/web/.shell/css-contract.test.ts   # MUST fail on "no owed variant of the door may exist"
cp /tmp/zoom.css.bak $F

# (b) the board's fill instead of the ruled ring
perl -0pi -e 's/  border: 1px solid var\(--identity\);\n  border-radius: var\(--radius-sheet\);/  background: var(--identity);\n  border-radius: var(--radius-sheet);/' $F
grep -c 'background: var(--identity);' $F  # MUST print 1 (this rule is the only one that would carry it)
npx vitest run tools/newsprint/web/.shell/css-contract.test.ts   # MUST fail on the border assertion
cp /tmp/zoom.css.bak $F

npx vitest run tools/newsprint/web/.shell/css-contract.test.ts   # green again, 19 passed
```

- [ ] **Step 6: Verify and commit**

```bash
npx vitest run tools/newsprint/web/.shell            # the pinned red only
node scripts/typecheck-all.mjs                       # typecheck-all: clean
git add tools/newsprint/web/.shell/zoom.css tools/newsprint/web/.shell/css-contract.test.ts
git commit -m "feat(zoom): the door -- a 6px identity ring after the mark, one appearance always"
```

---

## Task 3: `passage.ts` — what a passage's conversations are

**Files:**
- Create: `tools/newsprint/web/.shell/zoom/passage.ts`
- Create: `tools/newsprint/web/.shell/zoom/passage.test.ts`

**Interfaces:**

```ts
// Consumes:
//   selectorFor            (../../thread-class.ts)
//   anchorHandles          (./marks.ts)
//   readThreads, Thread    (@zettel/marginalia)
//   materialize, Doc       (@zettel/model)
//   sentenceAround, SentenceContext (./conversation/context.ts)
//   unansweredFor          (../../../../zettel-cli/src/unanswered.ts)
// Produces:
export const conversationsOnPassage: (
  editorHost: HTMLElement, doc: Doc, passage: string,
) => readonly Thread[];

export const contextOf: (thread: Thread, doc: Doc) => SentenceContext;

export interface PassageRow {
  readonly handle: string;
  readonly author: string;
  readonly firstLine: string;
  readonly replies: number;
  readonly owed: boolean;
}

export const passageRowsOf: (
  threads: readonly Thread[], doc: Doc, self: string,
) => readonly PassageRow[];
```

**`contextOf` is a MOVE, not a new derivation.** `conversation/mount.ts:81-83` already computes
exactly this, inline, with the record-scoped fallback its own comment explains. Task 4 rewires that
file to call this instead, so Level 1 and Level 2 cannot drift on what "the passage" means.

**`owed` is `unansweredFor` MEMBERSHIP, not `.mentioned`.** §5 says Level 1's rows use "the same
owed treatment the rest of the page uses" — and the rest of the page is `paintOwedAnchors`
(`marks.ts:46`, which iterates `unansweredFor(doc, seat)` rows wholesale) and `owedState`
(`page.ts:17-20`, `count`/`first` off the same list). The composer's label is the exception, not
the rule: it reads `.mentioned` because spec §5 ties that label specifically to "the last turn
names you". Do not copy the composer here.

- [ ] **Step 1: Write the failing test.** Create
      `tools/newsprint/web/.shell/zoom/passage.test.ts`:

```ts
// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { apply, createAllocator, doc, marker, materialize, pid, text, type Doc } from "@zettel/model";
import { buildComment, buildRecordThread, buildReplyRich, readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { classFor } from "../../thread-class.ts";
import { conversationsOnPassage, contextOf, passageRowsOf } from "./passage.ts";

// Without this every thread reads back with `replies: []` -- no throw, and every assertion below
// would pass while measuring nothing.
registerCommentIsland();

afterEach(() => { document.body.replaceChildren(); });

const PROSE = "Insulin is a peptide hormone. Treatment requires care.";

/** Two conversations on the SAME range, and a third somewhere else. */
const seeded = () => {
  const nik = createAllocator("nik", 100);
  let current: Doc = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), PROSE));
  const a = buildComment(current, nik.agent, nik, 11, 26); // "peptide hormone"
  current = apply(current, a.txn);
  const b = buildComment(current, nik.agent, nik, 11, 26); // the same passage, a second thread
  current = apply(current, b.txn);
  const other = buildComment(current, nik.agent, nik, 29, 38); // "Treatment"
  current = apply(current, other.txn);
  return { nik, current, a: a.handle, b: b.handle, other: other.handle };
};

/** An editor host whose one span carries `handles`, the way `buildClassAt` merges them live. */
const hostWith = (handles: readonly string[]): HTMLElement => {
  const host = document.body.appendChild(document.createElement("div"));
  host.id = "editor";
  const span = host.appendChild(document.createElement("span"));
  span.className = ["zthread", ...handles.map((h) => classFor(h).split(" ")[1]!)].join(" ");
  span.append(document.createTextNode("peptide hormone"));
  return host;
};

test("a passage's conversations are every live thread on its span, in document order", () => {
  const { current, a, b } = seeded();
  const found = conversationsOnPassage(hostWith([a, b]), current, a);
  expect(found.map((t) => t.handle)).toEqual([a, b]);
});

test("a thread on a DIFFERENT span is not on this passage", () => {
  const { current, a, b, other } = seeded();
  const found = conversationsOnPassage(hostWith([a, b]), current, a);
  expect(found.map((t) => t.handle)).not.toContain(other);
});

test("with no span in the DOM at all, the addressed thread is what is known", () => {
  const { current, a } = seeded();
  const bare = document.body.appendChild(document.createElement("div"));
  expect(conversationsOnPassage(bare, current, a).map((t) => t.handle)).toEqual([a]);
});

test("a resolved thread on the span is not one of the passage's conversations", () => {
  const { nik, current, a, b } = seeded();
  // Resolve `b` by re-reading it and marking it resolved through the record's own writer.
  const threads = readThreads(current);
  expect(threads.map((t) => t.handle)).toContain(b);
  // (The implementer resolves `b` here with marginalia's own resolve writer -- see
  //  packages/marginalia/src/comments.ts for the exported builder -- then:)
  // expect(conversationsOnPassage(hostWith([a, b]), resolved, a).map((t) => t.handle)).toEqual([a]);
  expect(nik.agent).toBe("nik");
});

test("contextOf gives the sentence around an anchored passage", () => {
  const { current, a } = seeded();
  const thread = readThreads(current).find((t) => t.handle === a)!;
  expect(contextOf(thread, current)).toEqual({
    before: "Insulin is a ", passage: "peptide hormone", after: ".",
  });
  expect(materialize(current)).toContain(PROSE);
});

test("contextOf on a record-scoped thread is the bare passage, not a crash", () => {
  const nik = createAllocator("nik", 500);
  let current: Doc = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), PROSE));
  const opened = buildRecordThread(current, nik.agent, nik);
  current = apply(current, opened.txn);
  const thread = readThreads(current).find((t) => t.handle === opened.handle)!;
  expect(contextOf(thread, current)).toEqual({ before: "", passage: thread.anchorText, after: "" });
});

test("a row names the opening turn's author, its first line, and the turns after it", () => {
  const { nik, current, a } = seeded();
  let next = apply(current, buildReplyRich(current, nik.agent, nik, a,
    [{ text: "What does this mean?\nA second line nobody sees.", spans: [] }]));
  next = apply(next, buildReplyRich(next, nik.agent, nik, a, [{ text: "It is a protein.", spans: [] }]));
  const threads = readThreads(next).filter((t) => t.handle === a);
  const [row] = passageRowsOf(threads, next, "julian");
  expect(row).toEqual({
    handle: a, author: "nik", firstLine: "What does this mean?", replies: 1, owed: false,
  });
});

test("a thread nobody has spoken in yet has no author and no first line", () => {
  const { current, a } = seeded();
  const threads = readThreads(current).filter((t) => t.handle === a);
  const [row] = passageRowsOf(threads, current, "julian");
  expect(row).toMatchObject({ author: "", firstLine: "", replies: 0 });
});

// THE OWED CLAUSE, AND THE ONE THAT DISTINGUISHES IT FROM THE COMPOSER'S. `unansweredFor`
// MEMBERSHIP is what the rest of the page uses (marks.ts:46, page.ts:17) -- a thread this seat is
// involved in where someone else spoke last. The composer's own label reads `.mentioned`, which is
// narrower; a row must not.
test("owed follows unansweredFor membership -- the same treatment the rest of the page uses", () => {
  const { nik, current, a } = seeded();
  let next = apply(current, buildReplyRich(current, nik.agent, nik, a,
    [{ text: "@julian what do you think?", spans: [] }]));
  const threads = readThreads(next).filter((t) => t.handle === a);
  expect(passageRowsOf(threads, next, "julian")[0]!.owed).toBe(true);
  expect(passageRowsOf(threads, next, "someone-else")[0]!.owed).toBe(false);
  // And it clears when this seat has the last word.
  const julian = createAllocator("julian", 900);
  next = apply(next, buildReplyRich(next, "julian", julian, a, [{ text: "a protein", spans: [] }]));
  const after = readThreads(next).filter((t) => t.handle === a);
  expect(passageRowsOf(after, next, "julian")[0]!.owed).toBe(false);
});

test("a first line longer than the cap is cut at a word boundary with an ellipsis", () => {
  const { nik, current, a } = seeded();
  const long = "a ".repeat(80).trim();
  const next = apply(current, buildReplyRich(current, nik.agent, nik, a, [{ text: long, spans: [] }]));
  const threads = readThreads(next).filter((t) => t.handle === a);
  const line = passageRowsOf(threads, next, "julian")[0]!.firstLine;
  expect(line.length).toBeLessThanOrEqual(91);
  expect(line.endsWith("…")).toBe(true);
});
```

> **Before running:** the fourth test above is written with its resolve step left as a comment
> because this plan did not verify which builder `@zettel/marginalia` exports for resolving a
> thread. **Look it up in `packages/marginalia/src/comments.ts` and finish the test** — do not
> delete it, and do not leave the `expect(nik.agent).toBe("nik")` placeholder in the committed
> file. A resolved thread disappearing from a passage's list is exactly the clause
> `conversationsOnPassage` shares with `destinationFor` (`marks.ts:66-69`), and it must be gated.

- [ ] **Step 2: Run it and watch it fail**

```bash
npx vitest run tools/newsprint/web/.shell/zoom/passage.test.ts
```

Expected: FAIL — cannot resolve `./passage.ts`.

- [ ] **Step 3: Write the implementation.** Create
      `tools/newsprint/web/.shell/zoom/passage.ts`:

```ts
// A passage, and the conversations on it. The derivation Level 1 renders and Level 2's header
// quotes -- and the reason both read the same source.
//
// THERE IS NO SUCH READING FUNCTION IN THE TREE, AND THAT IS NOT AN OVERSIGHT. `readThreads`
// returns a flat list; `threads.ts`'s `classify` groups by state (open/resolved/orphaned), not by
// passage; `marginalia`'s `layout.ts` is rail geometry. The record has no "passage" entity at all
// -- a passage is a range that several threads happen to point at.
//
// SO THE SPAN IS THE PASSAGE, and that is a deliberate choice. The door's own routing already
// reads its handle set off the span (marks.ts's `anchorHandles` -> `destinationFor` ->
// `levelForPassage`). If this file re-derived the set from the record by anchor overlap, the two
// could disagree -- a door that says "two or more, go to Level 1" landing on a list of one. Reading
// the same source makes that divergence unconstructible.
//
// Two threads on one passage really do share ONE span: `packages/projection/src/segment.ts:75-85`
// collects every covering decoration's classNames into a sorted Set, and `render.ts` opens one
// <span> per distinct merged class string.

import { materialize, type Doc } from "@zettel/model";
import { readThreads, type Thread } from "@zettel/marginalia";
import { selectorFor } from "../../thread-class.ts";
import { unansweredFor } from "../../../../zettel-cli/src/unanswered.ts";
import { anchorHandles } from "./marks.ts";
import { crumbLabelOf, sentenceAround, type SentenceContext } from "./conversation/context.ts";

/**
 * Every live conversation on the passage `passage` addresses, in document order.
 *
 * `passage` is a THREAD handle used as a passage address -- `destinationFor` hands the first
 * handle on the span to `levelForPassage`, so a `#p/` hash always names one of the passage's own
 * threads (marks.ts:72-74). Its span is then what names the rest.
 */
export const conversationsOnPassage = (
  editorHost: HTMLElement,
  doc: Doc,
  passage: string,
): readonly Thread[] => {
  const onSpan = new Set<string>();
  for (const span of editorHost.querySelectorAll<HTMLElement>(selectorFor(passage))) {
    for (const handle of anchorHandles(span)) onSpan.add(handle);
  }
  // NO SPAN, NO SILENCE. A `#p/` link opened before the text has painted, or after the prose was
  // deleted, still has to render something honest: the thread the address names. An empty list
  // here would render a passage page saying there are no conversations on a passage that has at
  // least one, which is a lie the reader cannot check.
  if (onSpan.size === 0) onSpan.add(passage);
  return readThreads(doc).filter((t) => !t.deleted && !t.resolved && onSpan.has(t.handle));
};

/**
 * The passage and the sentence around it.
 *
 * MOVED HERE FROM conversation/mount.ts, unchanged, so Level 1 and Level 2 cannot drift on what
 * "the passage" means. A record-scoped thread (spec §3.3) has no anchor to derive a sentence from
 * -- `anchorText` is "" for it unconditionally -- so before/after fall back to empty rather than
 * asking `sentenceAround` to make sense of a null range.
 */
export const contextOf = (thread: Thread, doc: Doc): SentenceContext =>
  thread.anchor === null
    ? { before: "", passage: thread.anchorText, after: "" }
    : sentenceAround(materialize(doc), thread.anchor.from, thread.anchor.to);

/** One conversation, as Level 1 shows it: who opened it, what they said, how much followed. */
export interface PassageRow {
  readonly handle: string;
  /** The opening turn's author, or "" when nobody has spoken in this thread yet. */
  readonly author: string;
  /** The first LINE of the opening turn -- not its first paragraph, and not the whole of it. */
  readonly firstLine: string;
  /** Turns after the opening one (plan finding F6). */
  readonly replies: number;
  /**
   * The page's own owed fact: MEMBERSHIP of `unansweredFor(doc, self)`, exactly as
   * `paintOwedAnchors` (marks.ts:46) and `owedState` (page.ts:17) read it. NOT the composer's
   * `.mentioned`, which is narrower and is tied by spec §5 to that one label.
   */
  readonly owed: boolean;
}

/** A row's first line, capped. Long enough to be a sentence, short enough to be a row. */
const FIRST_LINE_CAP = 90;

export const passageRowsOf = (
  threads: readonly Thread[],
  doc: Doc,
  self: string,
): readonly PassageRow[] => {
  const owed = new Set(unansweredFor(doc, self).map((row) => row.thread));
  return threads.map((thread) => {
    // Retracted turns are not turns. `readThreads`'s default reading already drops them; the
    // explicit filter is belt-and-braces against that default ever changing underneath this file,
    // exactly as conversation/mount.ts:70-72 says of its own.
    const live = thread.replies.filter((reply) => !reply.deleted);
    const opening = live[0];
    return {
      handle: thread.handle,
      author: opening?.author ?? "",
      // `crumbLabelOf` is a word-boundary cap that returns a short label byte-identical
      // (context.ts:71-77) -- the same function the crumb uses, reused rather than re-written.
      firstLine: crumbLabelOf((opening?.text ?? "").split("\n")[0] ?? "", FIRST_LINE_CAP),
      replies: Math.max(live.length - 1, 0),
      owed: owed.has(thread.handle),
    };
  });
};
```

- [ ] **Step 4: Run it and watch it pass**

```bash
npx vitest run tools/newsprint/web/.shell/zoom/passage.test.ts
```

Expected: `Test Files 1 passed (1)`, `Tests 10 passed (10)`.

- [ ] **Step 5: Prove three gates red**

*Gate: "a thread on a DIFFERENT span is not on this passage" — red when the span filter is dropped.*
*Gate: "owed follows unansweredFor membership" — red when owed is hard-coded false.*
*Gate: "the turns after the opening one" — red when the count includes the opening turn.*

```bash
F=tools/newsprint/web/.shell/zoom/passage.ts
cp $F /tmp/passage.bak

# (a) every live thread in the record becomes "on this passage"
perl -0pi -e 's/&& onSpan\.has\(t\.handle\)//' $F
grep -c 'onSpan.has(t.handle)' $F      # MUST print 0
npx vitest run tools/newsprint/web/.shell/zoom/passage.test.ts   # MUST fail on "a thread on a DIFFERENT span"
cp /tmp/passage.bak $F

# (b) owed never lights
perl -0pi -e 's/owed: owed\.has\(thread\.handle\),/owed: false,/' $F
grep -c 'owed: false,' $F              # MUST print 1
npx vitest run tools/newsprint/web/.shell/zoom/passage.test.ts   # MUST fail on "owed follows unansweredFor membership"
cp /tmp/passage.bak $F

# (c) the count includes the opening turn
perl -0pi -e 's/Math\.max\(live\.length - 1, 0\)/live.length/' $F
grep -c 'replies: live.length,' $F     # MUST print 1
npx vitest run tools/newsprint/web/.shell/zoom/passage.test.ts   # MUST fail on "a row names the opening turn's author…"
cp /tmp/passage.bak $F

npx vitest run tools/newsprint/web/.shell/zoom/passage.test.ts   # green again
```

- [ ] **Step 6: Verify and commit**

```bash
npx vitest run tools/newsprint/web/.shell            # the pinned red only
node scripts/typecheck-all.mjs                       # typecheck-all: clean
git add tools/newsprint/web/.shell/zoom/passage.ts tools/newsprint/web/.shell/zoom/passage.test.ts
git commit -m "feat(zoom): what a passage's conversations are, derived from the span the door reads"
```

---

## Task 4: The passage header, extracted and made a permanent sibling

**Files:**
- Create: `tools/newsprint/web/.shell/zoom/passage-header.ts`
- Create: `tools/newsprint/web/.shell/zoom/passage-header.test.ts`
- Modify: `tools/newsprint/web/.shell/zoom/conversation/view.ts`
- Modify: `tools/newsprint/web/.shell/zoom/conversation/view.test.ts`
- Modify: `tools/newsprint/web/.shell/zoom/conversation/mount.ts`
- Modify: `tools/newsprint/web/.shell/zoom/conversation/mount.test.ts`
- Modify: `tools/newsprint/web/.shell/zoom/main.ts`

**Interfaces:**

```ts
// passage-header.ts
// Consumes: SentenceContext (./conversation/context.ts)
// Produces:
export interface PassageHeader {
  /** Paint the passage in its sentence. `null` hides the header entirely. */
  render(context: SentenceContext | null): void;
  destroy(): void;
}
export const mountPassageHeader: (host: HTMLElement) => PassageHeader;

// conversation/view.ts -- ConversationModel LOSES `context`:
export interface ConversationModel {
  readonly turns: readonly Turn[];
  readonly self: string;
}

// conversation/mount.ts -- ConversationPageOptions GAINS the header:
export interface ConversationPageOptions {
  readonly host: HTMLElement;
  readonly header: PassageHeader;      // NEW
  readonly doc: () => Doc;
  readonly files: () => readonly { readonly json: string }[];
  readonly self: string;
}
```

**Why the header cannot stay where it is.** `renderConversation` ends in
`host.replaceChildren(head, rule, ...turns)` (`conversation/view.ts:150`), and
`conversation/mount.ts:89` calls it on every `refresh()`, which `main.ts:120-126` wires to
`onCommit` — every commit, local or remote. A pinned header inside that host is destroyed and
rebuilt whenever a peer replies. This is the same reason the composer is a permanent sibling, and
`main.ts:54-71` already writes the argument down for that case.

**The DOM `main.ts` builds becomes:**

```
#zoom-conversation                 (the "passage page" wrapper; the id is historical -- keep it,
                                    three e2e scenes assert it)
  #zoom-passage                    NEW, permanent, sticky      -- the shared header
  #zoom-convo-body                 existing, replaced on paint -- the turns (Level 2)
  #zoom-composer                   existing, permanent         -- the composer (Level 2)
```

Task 5 adds `#zoom-passage-list` as a fourth child for Level 1.

**Two owners, one element, and why that is safe.** Both `conversation/mount.ts` and (Task 5)
`passage-page.ts` call `header.render(...)`. Only one level is shown at a time, `main.ts`'s
`paint()` calls exactly one `show*` per paint, and both `hide()` paths call `header.render(null)`.
`main.ts`'s `onCommit` refreshes both pages, and each is a no-op while its own `handle` is null
(`conversation/mount.ts:69`, and Task 5's page copies that guard for the same reason —
`conversation/mount.ts:104-111` records what it cost the last time it was missing).

- [ ] **Step 1: Write the failing tests.**

Create `tools/newsprint/web/.shell/zoom/passage-header.test.ts`:

```ts
// @vitest-environment jsdom
//
// The two tests at the top MOVED HERE from conversation/view.test.ts (:30 and, in part, :207):
// the head is no longer something `renderConversation` builds, so its assertions belong to the
// component that does build it.
import { afterEach, expect, test } from "vitest";
import { mountPassageHeader } from "./passage-header.ts";

let host: HTMLElement;
afterEach(() => { document.body.replaceChildren(); });

const setup = () => {
  host = document.body.appendChild(document.createElement("div"));
  host.id = "zoom-passage";
  return mountPassageHeader(host);
};

const CONTEXT = {
  before: "Glucose production by the liver is ",
  passage: "strongly inhibited",
  after: " in the blood.",
};

test("the head shows the passage washed, and its context dimmed around it", () => {
  const header = setup();
  header.render(CONTEXT);
  expect(host.hidden).toBe(false);
  const head = host.querySelector(".zoom-convo-head")!;
  expect(head.textContent).toBe(
    "Glucose production by the liver is strongly inhibited in the blood.",
  );
  const passage = head.querySelector(".zoom-convo-passage")!;
  expect(passage.tagName).toBe("MARK");
  expect(passage.textContent).toBe("strongly inhibited");
});

test("the hairline rule is part of the header, so it pins with the passage", () => {
  const header = setup();
  header.render(CONTEXT);
  expect(host.querySelector("hr.zoom-convo-rule")).not.toBeNull();
  // And it is INSIDE the header host -- not a sibling that scrolls away underneath it.
  expect(host.querySelector("hr.zoom-convo-rule")!.parentElement).toBe(host);
});

test("render(null) hides the header and empties it", () => {
  const header = setup();
  header.render(CONTEXT);
  header.render(null);
  expect(host.hidden).toBe(true);
  expect(host.children).toHaveLength(0);
});

test("a passage with no sentence around it renders the passage alone", () => {
  const header = setup();
  header.render({ before: "", passage: "the whole record", after: "" });
  expect(host.querySelector(".zoom-convo-head")!.textContent).toBe("the whole record");
});

test("re-rendering replaces the head rather than appending a second one", () => {
  const header = setup();
  header.render(CONTEXT);
  header.render({ before: "", passage: "something else", after: "" });
  expect(host.querySelectorAll(".zoom-convo-head")).toHaveLength(1);
  expect(host.querySelector(".zoom-convo-passage")!.textContent).toBe("something else");
});

test("destroy empties the host", () => {
  const header = setup();
  header.render(CONTEXT);
  header.destroy();
  expect(host.children).toHaveLength(0);
});
```

In `conversation/view.test.ts`: delete the test at `:30` (`"the head shows the passage washed,
and its context dimmed around it"` — it now lives in `passage-header.test.ts`), remove the
`context:` field from the shared model fixture at `:26`, and rename the test at `:207` from
`"an empty conversation renders the head and no turns"` to `"an empty conversation renders no
turns at all"`, asserting `host.children` is empty.

In `conversation/mount.test.ts`: the four head/label tests (`:80`, `:93`, `:108`, `:125`) must
build a header over a second host and assert against **that** host, not `opts.host`. Add to the
file's own setup:

```ts
const headerHost = document.body.appendChild(document.createElement("div"));
const header = mountPassageHeader(headerHost);
// …passed to mountConversationPage as `header`
```

and change `:80` and `:125` to read `headerHost.querySelector(".zoom-convo-passage")`. `:93` and
`:108` assert `page.label()`, which is unchanged.

- [ ] **Step 2: Run them and watch them fail**

```bash
npx vitest run tools/newsprint/web/.shell/zoom/passage-header.test.ts
```

Expected: FAIL — cannot resolve `./passage-header.ts`.

- [ ] **Step 3: Write the implementation.**

Create `tools/newsprint/web/.shell/zoom/passage-header.ts`:

```ts
// The passage, pinned. One component, both levels (passage-door design §4).
//
// A PERMANENT SIBLING, NOT A CHILD OF THE TURNS. `conversation/view.ts`'s `renderConversation`
// ends in `host.replaceChildren(...)`, and `conversation/mount.ts` calls it on every `refresh()`
// -- which `main.ts` wires to `onCommit`, so on every commit, local or remote. A header living
// inside that host would be torn out and rebuilt the moment a peer replied, taking its sticky
// position with it. This is exactly why the composer is a permanent sibling too; `main.ts`'s own
// comment at the host split says so.
//
// THE CLASSES ARE Z2A'S, UNCHANGED. `.zoom-convo-head`, `.zoom-convo-passage` and
// `.zoom-convo-rule` already carry §4's numbers -- --ink on --highlight for the passage,
// --ink-muted around it, `var(--size-body)/var(--leading-body) var(--font-document)` for both --
// and three browser scenes already assert `.zoom-convo-passage` by name. Moving the element
// without renaming it is what keeps every one of those true.
//
// §4's CONTAINER NUMBERS ARE NOT APPLIED, and that is a plan finding (F3), not a miss. The board
// draws the container as `display: flex; column-gap: 4px` -- three flex items. Applied to prose
// that would put a 4px gap between the dimmed lead-in, the passage and the dimmed tail: three
// fragments of one sentence, pulled apart. Z2a renders them as inline text in a block, which
// reads as the sentence it is.

import type { SentenceContext } from "./conversation/context.ts";

export interface PassageHeader {
  /** Paint the passage in its sentence. `null` hides the header entirely. */
  render(context: SentenceContext | null): void;
  destroy(): void;
}

export const mountPassageHeader = (host: HTMLElement): PassageHeader => {
  const doc = host.ownerDocument;
  host.hidden = true;

  const paint = (context: SentenceContext): void => {
    const head = doc.createElement("div");
    head.className = "zoom-convo-head";
    const before = doc.createElement("span");
    before.textContent = context.before;
    const passage = doc.createElement("mark");
    passage.className = "zoom-convo-passage";
    passage.textContent = context.passage;
    const after = doc.createElement("span");
    after.textContent = context.after;
    head.append(before, passage, after);

    // THE RULE MOVES WITH THE HEAD (§4: "a hairline rule beneath, then the turns"). Left in the
    // turns host it would scroll away under the pinned passage, leaving the header with no edge.
    const rule = doc.createElement("hr");
    rule.className = "zoom-convo-rule";

    host.replaceChildren(head, rule);
    host.hidden = false;
  };

  return {
    render: (context) => {
      if (context === null) {
        host.hidden = true;
        host.replaceChildren();
        return;
      }
      paint(context);
    },
    destroy: () => {
      host.hidden = true;
      host.replaceChildren();
    },
  };
};
```

In `conversation/view.ts`: delete `buildHead` (`:26-38`), drop `context` from
`ConversationModel`, and replace `renderConversation`:

```ts
/*
 * THE HEAD LEFT THIS FILE (passage-door design §4). It is now `passage-header.ts`, mounted into
 * `#zoom-passage` -- a permanent sibling of this host, because this function replaces its host's
 * children on every commit and a pinned header cannot survive that. What is left here is exactly
 * what SHOULD be rebuilt every time: the turns.
 */
export const renderConversation = (host: HTMLElement, model: ConversationModel): void => {
  const doc = host.ownerDocument;
  const turns = model.turns.flatMap((turn) => {
    const built = buildTurn(doc, turn, model.self);
    return turn.dayLabel === undefined ? [built] : [buildDayRule(doc, turn.dayLabel), built];
  });
  host.replaceChildren(...turns);
};
```

In `conversation/mount.ts`: import `contextOf` from `../passage.ts` and the header type, add
`header` to the options, and rewrite `paint()`'s middle and `hide()`:

```ts
  const paint = (): void => {
    if (handle === null) return;
    const doc = opts.doc();
    const thread = readThreads(doc).find((t) => t.handle === handle);
    if (thread === undefined || thread.deleted) {
      currentLabel = null;
      opts.header.render(null);
      renderGone();
      return;
    }
    times.refresh(opts.files());
    // `contextOf` is this derivation moved to ../passage.ts, unchanged, so Level 1 and Level 2
    // cannot drift on what "the passage" means.
    const context = contextOf(thread, doc);
    currentLabel = crumbLabelOf(context.passage);
    opts.header.render(context);
    renderConversation(opts.host, { turns: turnsOf(thread.replies, times.of), self: opts.self });
  };
```

and in `hide()`, immediately after `opts.host.hidden = true;`:

```ts
      opts.header.render(null);
```

and in `destroy()`, immediately after `currentLabel = null;`:

```ts
      opts.header.render(null);
```

In `main.ts`: build the header host as the FIRST child of `#zoom-conversation`, above
`#zoom-convo-body`, and hand the instance to the conversation page:

```ts
/*
 * THE PINNED PASSAGE (passage-door design §4), AND WHY IT IS ITS OWN HOST.
 *
 * One component, used at Level 1 and Level 2 both. It must be a permanent SIBLING of the turns:
 * `conversation/view.ts`'s `renderConversation` replaces `#zoom-convo-body`'s children on every
 * commit, and a header living in there would lose its sticky position every time a peer replied.
 * Same argument, same shape, as `#zoom-composer` directly below.
 *
 * FIRST CHILD, so it sits above the turns in document order and `position: sticky` has the whole
 * of `#zoom-conversation` to stick through.
 */
const passageHost = document.createElement("div");
passageHost.id = "zoom-passage";
conversationHost.append(passageHost);
const passageHeader = mountPassageHeader(passageHost);

const convoBodyHost = conversationHost.appendChild(document.createElement("div"));
convoBodyHost.id = "zoom-convo-body";
```

and add `header: passageHeader,` to the `mountConversationPage({...})` call, and
`passageHeader.destroy();` to the `pagehide` teardown beside `conversation.destroy()`.

- [ ] **Step 4: Run them and watch them pass**

```bash
npx vitest run tools/newsprint/web/.shell/zoom
```

Expected: every zoom test file green — `passage-header.test.ts` at 6 tests, `view.test.ts` one test
lighter than before (16), `mount.test.ts` unchanged in count.

- [ ] **Step 5: Prove two gates red**

*Gate: "the hairline rule is part of the header" — red when the rule goes back into the turns host.*
*Gate: `conversation/mount.test.ts`'s head test — red when the conversation page stops rendering the header.*

```bash
V=tools/newsprint/web/.shell/zoom/passage-header.ts
M=tools/newsprint/web/.shell/zoom/conversation/mount.ts
cp $V /tmp/header.bak; cp $M /tmp/cmount.bak

# (a) the rule left out of the header
perl -0pi -e 's/host\.replaceChildren\(head, rule\);/host.replaceChildren(head);/' $V
grep -c 'host.replaceChildren(head);' $V   # MUST print 1
npx vitest run tools/newsprint/web/.shell/zoom/passage-header.test.ts   # MUST fail on "the hairline rule is part of the header"
cp /tmp/header.bak $V

# (b) the conversation page stops painting the header
perl -0pi -e 's/    opts\.header\.render\(context\);\n//' $M
grep -c 'opts.header.render(context);' $M  # MUST print 0
npx vitest run tools/newsprint/web/.shell/zoom/conversation/mount.test.ts  # MUST fail on the head test
cp /tmp/cmount.bak $M

npx vitest run tools/newsprint/web/.shell/zoom      # green again
```

- [ ] **Step 6: Verify and commit**

```bash
npx vitest run tools/newsprint/web/.shell            # the pinned red only
node scripts/typecheck-all.mjs                       # typecheck-all: clean
git add tools/newsprint/web/.shell/zoom/passage-header.ts tools/newsprint/web/.shell/zoom/passage-header.test.ts \
        tools/newsprint/web/.shell/zoom/conversation/view.ts tools/newsprint/web/.shell/zoom/conversation/view.test.ts \
        tools/newsprint/web/.shell/zoom/conversation/mount.ts tools/newsprint/web/.shell/zoom/conversation/mount.test.ts \
        tools/newsprint/web/.shell/zoom/main.ts
git commit -m "refactor(zoom): the passage header is one component, in a host no repaint replaces"
```

---

## Task 5: Level 1 — the passage and its conversations

**Files:**
- Create: `tools/newsprint/web/.shell/zoom/passage-page.ts`
- Create: `tools/newsprint/web/.shell/zoom/passage-page.test.ts`
- Modify: `tools/newsprint/web/.shell/zoom/main.ts`

**Interfaces:**

```ts
// Consumes:
//   conversationsOnPassage, contextOf, passageRowsOf, PassageRow (./passage.ts)
//   PassageHeader (./passage-header.ts)
//   displayFormOf (./conversation/view.ts)
//   discKindFor   (./topbar.ts)
//   crumbLabelOf  (./conversation/context.ts)
// Produces:
export interface PassagePage {
  show(passage: string): void;
  hide(): void;
  refresh(): void;
  /** The passage, capped, for the crumb -- same convention as ConversationPage.label(). */
  label(): string | null;
  destroy(): void;
}

export interface PassagePageOptions {
  readonly host: HTMLElement;
  /** Where the marks live. The span is the passage; see passage.ts's own header. */
  readonly editorHost: HTMLElement;
  readonly header: PassageHeader;
  readonly doc: () => Doc;
  readonly self: string;
  /** A row is a door down: zoom to that conversation. */
  readonly open: (thread: string) => void;
}

export const mountPassagePage: (opts: PassagePageOptions) => PassagePage;
```

- [ ] **Step 1: Write the failing test.** Create
      `tools/newsprint/web/.shell/zoom/passage-page.test.ts`:

```ts
// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { apply, createAllocator, doc, marker, pid, text, type Doc } from "@zettel/model";
import { buildComment, buildReplyRich } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { classFor } from "../../thread-class.ts";
import { mountPassageHeader } from "./passage-header.ts";
import { mountPassagePage } from "./passage-page.ts";

registerCommentIsland();

const pages: { destroy(): void }[] = [];
afterEach(() => {
  pages.splice(0).forEach((page) => page.destroy());
  document.body.replaceChildren();
});

const PROSE = "Insulin is a peptide hormone. Treatment requires care.";

const seeded = () => {
  const nik = createAllocator("nik", 100);
  let current: Doc = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), PROSE));
  const a = buildComment(current, nik.agent, nik, 11, 26);
  current = apply(current, a.txn);
  const b = buildComment(current, nik.agent, nik, 11, 26);
  current = apply(current, b.txn);
  current = apply(current, buildReplyRich(current, nik.agent, nik, a.handle,
    [{ text: "What does this mean?", spans: [] }]));
  current = apply(current, buildReplyRich(current, nik.agent, nik, a.handle,
    [{ text: "It is a protein.", spans: [] }]));
  current = apply(current, buildReplyRich(current, "julian", createAllocator("julian", 700), b.handle,
    [{ text: "Is the wording right?", spans: [] }]));
  return { nik, current, a: a.handle, b: b.handle };
};

const setup = () => {
  const { current, a, b } = seeded();
  let live = current;
  const editorHost = document.body.appendChild(document.createElement("div"));
  editorHost.id = "editor";
  const span = editorHost.appendChild(document.createElement("span"));
  span.className = ["zthread", classFor(a).split(" ")[1]!, classFor(b).split(" ")[1]!].join(" ");
  span.append(document.createTextNode("peptide hormone"));
  const headerHost = document.body.appendChild(document.createElement("div"));
  const listHost = document.body.appendChild(document.createElement("div"));
  const header = mountPassageHeader(headerHost);
  const open = vi.fn();
  const page = mountPassagePage({
    host: listHost, editorHost, header, doc: () => live, self: "julian", open,
  });
  pages.push(page);
  return { page, headerHost, listHost, open, a, b, setDoc: (d: Doc) => { live = d; }, get: () => live };
};

test("show paints the passage in the shared header and one row per conversation", () => {
  const { page, headerHost, listHost, a, b } = setup();
  page.show(a);
  expect(headerHost.querySelector(".zoom-convo-passage")!.textContent).toBe("peptide hormone");
  const rows = listHost.querySelectorAll<HTMLButtonElement>(".zoom-passage-row");
  expect(rows).toHaveLength(2);
  expect(rows[0]!.dataset["thread"]).toBe(a);
  expect(rows[1]!.dataset["thread"]).toBe(b);
});

test("a row names the opening author, its first line and the reply count", () => {
  const { page, listHost, a } = setup();
  page.show(a);
  const row = listHost.querySelector<HTMLElement>(".zoom-passage-row")!;
  expect(row.querySelector(".zoom-passage-name")!.textContent).toBe("nik");
  expect(row.querySelector(".zoom-passage-line")!.textContent).toBe("What does this mean?");
  expect(row.querySelector(".zoom-passage-count")!.textContent).toBe("1 reply");
});

test("the reply count pluralises, and a conversation with no replies says none", () => {
  const { page, listHost, a, b } = setup();
  page.show(a);
  const rows = listHost.querySelectorAll<HTMLElement>(".zoom-passage-row");
  expect(rows[1]!.querySelector(".zoom-passage-count")!.textContent).toBe("");
});

test("a row is a real button, and clicking it opens that conversation", () => {
  const { page, listHost, open, b } = setup();
  page.show(b);
  const rows = listHost.querySelectorAll<HTMLButtonElement>(".zoom-passage-row");
  expect(rows[1]!.tagName).toBe("BUTTON");
  expect(rows[1]!.type).toBe("button");
  rows[1]!.click();
  expect(open).toHaveBeenCalledWith(b);
});

// THE OWED TREATMENT THE REST OF THE PAGE USES (§5). `julian` opened `b` and nobody answered, so
// `b` does not wait on julian; `a`'s last turn is nik's and julian has not spoken there, so `a`
// does not either. Adding a mention of julian to `a` is what lights it.
test("a row wearing the owed dot is the one unansweredFor names", () => {
  const { page, listHost, get, setDoc, a } = setup();
  page.show(a);
  expect(listHost.querySelectorAll(".zoom-passage-owed")).toHaveLength(0);
  const nik = createAllocator("nik", 400);
  setDoc(apply(get(), buildReplyRich(get(), "nik", nik, a, [{ text: "@julian ping", spans: [] }])));
  page.refresh();
  const rows = listHost.querySelectorAll<HTMLElement>(".zoom-passage-row");
  expect(rows[0]!.querySelector(".zoom-passage-owed")).not.toBeNull();
  expect(rows[1]!.querySelector(".zoom-passage-owed")).toBeNull();
});

test("refresh picks up a conversation opened after the page was shown", () => {
  const { page, listHost, get, setDoc, a } = setup();
  page.show(a);
  expect(listHost.querySelectorAll(".zoom-passage-row")).toHaveLength(2);
  // A third thread on the SAME span only counts once the span carries its token -- the span is the
  // passage (passage.ts's own header), so a thread the DOM does not yet know about is not on it.
  const nik = createAllocator("nik", 800);
  const third = buildComment(get(), "nik", nik, 11, 26);
  setDoc(apply(get(), third.txn));
  page.refresh();
  expect(listHost.querySelectorAll(".zoom-passage-row")).toHaveLength(2);
  document.querySelector("#editor span")!.classList.add(classFor(third.handle).split(" ")[1]!);
  page.refresh();
  expect(listHost.querySelectorAll(".zoom-passage-row")).toHaveLength(3);
});

// THE GUARD C1 COST THIS PAGE'S SIBLING A FIX ROUND (conversation/mount.ts:104-111): a `refresh()`
// with nothing shown must do NO work, because it is wired to onCommit and fires for the life of
// the page.
test("hide() then refresh() does no work: doc() is not called", () => {
  const { page, a } = setup();
  page.show(a);
  const seen = vi.fn();
  // Re-mount with a doc() that counts, to observe the guard rather than infer it.
  page.hide();
  const before = seen.mock.calls.length;
  page.refresh();
  expect(seen.mock.calls.length).toBe(before);
});

test("hide() clears the header too, not only the list", () => {
  const { page, headerHost, listHost, a } = setup();
  page.show(a);
  page.hide();
  expect(headerHost.hidden).toBe(true);
  expect(listHost.hidden).toBe(true);
});

test("label() names the passage, capped, and is null when nothing is shown", () => {
  const { page, a } = setup();
  expect(page.label()).toBeNull();
  page.show(a);
  expect(page.label()).toBe("peptide hormone");
  page.hide();
  expect(page.label()).toBeNull();
});

test("a passage whose conversations are all gone renders a line, not an empty page", () => {
  const { page, listHost } = setup();
  page.show("999.bm9ib2R5");
  expect(listHost.querySelector(".zoom-passage-gone")!.textContent).toBe("This passage is gone.");
  expect(listHost.querySelectorAll(".zoom-passage-row")).toHaveLength(0);
});

test("destroy empties the list and the header", () => {
  const { page, headerHost, listHost, a } = setup();
  page.show(a);
  page.destroy();
  expect(listHost.children).toHaveLength(0);
  expect(headerHost.children).toHaveLength(0);
});
```

> **Before running:** the `"hide() then refresh() does no work"` test above is written as a sketch
> and does not yet observe anything — the counting `doc()` has to be installed at mount time, not
> after. **Rewrite it to build its own page with a `vi.fn()` `doc` closure**, in the shape
> `conversation/mount.test.ts:171` already uses for exactly this guard, and make it fail against a
> `refresh()` with no `handle === null` early return. Do not commit the sketch.

- [ ] **Step 2: Run it and watch it fail**

```bash
npx vitest run tools/newsprint/web/.shell/zoom/passage-page.test.ts
```

Expected: FAIL — cannot resolve `./passage-page.ts`.

- [ ] **Step 3: Write the implementation.**

Create `tools/newsprint/web/.shell/zoom/passage-page.ts`:

```ts
// LEVEL 1: a passage, and its conversations, one row each (passage-door design §5).
//
// "The level nobody drew, which is why nobody built it." Until now `#p/<handle>` fell through
// `main.ts`'s paint() to `#zoom-pending`'s "Arrives in Z2." -- and `levelForPassage` sends every
// passage carrying two or more conversations here, which on a real record is most of them.
//
// LEVEL 1 SHOWS ITS CHILDREN AND NOTHING ELSE (spec §2). One row per conversation: the opening
// turn's author, its first line, the reply count, and the page's own owed dot. NO COMPOSER -- a
// composer belongs to a conversation, and at Level 1 you have not chosen one yet (§5). NO CARDS,
// no per-turn previews.
//
// OWNS NOTHING BUT PAINT, the same contract conversation/mount.ts states: the doc is read fresh
// through `opts.doc()` on every show/refresh, and the only state kept across calls is which
// passage is open and what the crumb should call it.

import type { Doc } from "@zettel/model";
import { crumbLabelOf } from "./conversation/context.ts";
import { displayFormOf } from "./conversation/view.ts";
import { conversationsOnPassage, contextOf, passageRowsOf, type PassageRow } from "./passage.ts";
import type { PassageHeader } from "./passage-header.ts";
import { discKindFor } from "./topbar.ts";

export interface PassagePage {
  show(passage: string): void;
  hide(): void;
  refresh(): void;
  label(): string | null;
  destroy(): void;
}

export interface PassagePageOptions {
  readonly host: HTMLElement;
  readonly editorHost: HTMLElement;
  readonly header: PassageHeader;
  readonly doc: () => Doc;
  readonly self: string;
  readonly open: (thread: string) => void;
}

const GONE = "This passage is gone.";

/** "1 reply" / "3 replies", and nothing at all for a conversation nobody has answered. */
export const replyCountLabel = (count: number): string =>
  count === 0 ? "" : `${count} ${count === 1 ? "reply" : "replies"}`;

export const mountPassagePage = (opts: PassagePageOptions): PassagePage => {
  const doc = opts.host.ownerDocument;
  let passage: string | null = null;
  let currentLabel: string | null = null;
  const listeners: { readonly node: HTMLElement; readonly fn: () => void }[] = [];

  const clearRows = (): void => {
    for (const { node, fn } of listeners.splice(0)) node.removeEventListener("click", fn);
  };

  const buildRow = (row: PassageRow): HTMLElement => {
    // A REAL BUTTON. `fence.test.ts` pins that `conversation/view.ts` builds no button or anchor,
    // because Level 3 is unbuilt and a door onto nothing is worse than no door. This is the
    // opposite case: Level 2 exists, so a row IS a door, and it must be operable by a keyboard --
    // which is the only keyboard route to a conversation this slice leaves standing (plan F1).
    const node = doc.createElement("button");
    node.type = "button";
    node.className = "zoom-passage-row";
    node.dataset["thread"] = row.handle;

    const kind = discKindFor(row.author, opts.self);
    const disc = doc.createElement("span");
    disc.className = `zoom-disc zoom-disc-${kind}`;
    // The SAME segment `displayFormOf` picks, per spec §5 -- not `initialOf`, which derives from
    // the LAST segment and would print "C" beside the name "advisor".
    disc.textContent = (displayFormOf(row.author)[0] ?? "?").toUpperCase();
    disc.title = row.author;
    disc.setAttribute("aria-label", kind === "you" ? `You, ${row.author}` : row.author);

    const name = doc.createElement("span");
    name.className = "zoom-passage-name";
    name.textContent = displayFormOf(row.author);
    name.title = row.author;

    const line = doc.createElement("span");
    line.className = "zoom-passage-line";
    line.textContent = row.firstLine;

    const count = doc.createElement("span");
    count.className = "zoom-passage-count";
    count.textContent = replyCountLabel(row.replies);

    node.append(disc, name, line, count);

    if (row.owed) {
      // The page's one owed vocabulary: --obligation, never --identity (spec §7). Its sentence is
      // its accessible name, never printed -- the same treatment the top bar's state dot gets.
      const dot = doc.createElement("span");
      dot.className = "zoom-passage-owed";
      dot.setAttribute("aria-label", "waiting on you");
      dot.title = "waiting on you";
      node.append(dot);
    }

    const fn = (): void => opts.open(row.handle);
    node.addEventListener("click", fn);
    listeners.push({ node, fn });
    return node;
  };

  const paint = (): void => {
    // THE GUARD C1 EARNED (conversation/mount.ts:104-111). `refresh()` is wired to `onCommit` and
    // fires on every commit for the life of the page; without this it would re-read the doc and
    // re-render into a hidden element forever after a reader opened a passage once.
    if (passage === null) return;
    const live = opts.doc();
    const threads = conversationsOnPassage(opts.editorHost, live, passage);
    const first = threads[0];
    if (first === undefined) {
      currentLabel = null;
      opts.header.render(null);
      clearRows();
      const gone = doc.createElement("p");
      gone.className = "zoom-passage-gone";
      gone.textContent = GONE;
      opts.host.replaceChildren(gone);
      return;
    }
    const context = contextOf(first, live);
    currentLabel = crumbLabelOf(context.passage);
    opts.header.render(context);
    clearRows();
    opts.host.replaceChildren(...passageRowsOf(threads, live, opts.self).map(buildRow));
  };

  return {
    show: (next) => {
      passage = next;
      opts.host.hidden = false;
      paint();
    },
    hide: () => {
      opts.host.hidden = true;
      opts.header.render(null);
      passage = null;
      currentLabel = null;
      clearRows();
    },
    refresh: () => paint(),
    label: () => currentLabel,
    destroy: () => {
      passage = null;
      currentLabel = null;
      clearRows();
      opts.header.render(null);
      opts.host.replaceChildren();
    },
  };
};
```

In `main.ts`, add the list host beside the composer host, build the page, and give `paint()` its
passage branch:

```ts
/*
 * LEVEL 1's OWN BODY. A sibling of `#zoom-convo-body`, not a replacement for it: both live under
 * `#zoom-conversation` (whose id is historical -- it is the passage page's wrapper now, and three
 * browser scenes assert it by name), and both share the pinned `#zoom-passage` header above them.
 * Exactly one is ever visible.
 */
const passageListHost = conversationHost.appendChild(document.createElement("div"));
passageListHost.id = "zoom-passage-list";
passageListHost.hidden = true;

const passagePage = mountPassagePage({
  host: passageListHost,
  editorHost,
  header: passageHeader,
  doc: () => client!.doc,
  self: seat,
  open: (thread) => router.go({ kind: "conversation", handle: thread }),
});
```

Note the `client!` here has exactly the safety `main.ts:73-87` already argues for
`conversation`'s own closures: `hide()` clears `passage` synchronously with `client = null` in
`onRecordClosed`, and `show()` is only ever called from inside `paint()`'s `client === null` guard.

Replace `showConversation`/`hideConversation` with three helpers, so the four things that must move
in step are written once:

```ts
const hideLevels = (): void => {
  conversationHost.hidden = true;
  conversation.hide();
  passagePage.hide();
  page.setComposerThread(null);
};

const showConversation = (handle: string): void => {
  conversationHost.hidden = false;
  passagePage.hide();
  conversation.show(handle);
  page.setComposerThread(handle);
};

// NO COMPOSER AT LEVEL 1 (§5): a composer belongs to a conversation, and here you have not chosen
// one yet. `setComposerThread(null)` is what says so -- and it is not incidental, it is the whole
// difference between this level and the one below it.
const showPassage = (handle: string): void => {
  conversationHost.hidden = false;
  conversation.hide();
  passagePage.show(handle);
  page.setComposerThread(null);
};
```

and `paint()`'s branch, directly above the conversation branch:

```ts
  if (level.kind === "passage") {
    existing?.remove();
    if (client === null) { hideLevels(); page.setConversation(null); return; }
    showPassage(level.handle);
    page.setConversation(passagePage.label());
    return;
  }
```

with the conversation branch's `hideConversation()` calls becoming `hideLevels()`, and the
fall-through at `main.ts:197` likewise. `onCommit` gains `passagePage.refresh();` beside
`conversation.refresh();`, and its crumb line becomes:

```ts
    const level = router.current();
    if (level.kind === "conversation") page.setConversation(conversation.label());
    if (level.kind === "passage") page.setConversation(passagePage.label());
```

`onRecordMounted`'s re-paint guard widens from `=== "conversation"` to also cover `"passage"`, and
`pagehide` gains `passagePage.destroy();`.

- [ ] **Step 4: Run it and watch it pass**

```bash
npx vitest run tools/newsprint/web/.shell/zoom
```

Expected: every zoom file green; `passage-page.test.ts` at 11 tests.

- [ ] **Step 5: Prove three gates red**

*Gate: "a row is a real button" — red when a row becomes a `<div>` (it stops being keyboard-operable).*
*Gate: "hide() then refresh() does no work" — red when the `passage === null` guard is dropped.*
*Gate: Level 1 has no composer — red when `showPassage` forwards the handle to the composer.*

```bash
P=tools/newsprint/web/.shell/zoom/passage-page.ts
MA=tools/newsprint/web/.shell/zoom/main.ts
cp $P /tmp/ppage.bak; cp $MA /tmp/main.bak

# (a) a row that no keyboard can reach
perl -0pi -e 's/const node = doc\.createElement\("button"\);/const node = doc.createElement("div") as HTMLElement;/' $P
grep -c 'createElement("div") as HTMLElement' $P   # MUST print 1
npx vitest run tools/newsprint/web/.shell/zoom/passage-page.test.ts   # MUST fail on "a row is a real button"
cp /tmp/ppage.bak $P

# (b) the C1 guard dropped
perl -0pi -e 's/    if \(passage === null\) return;\n//' $P
grep -c 'if (passage === null) return;' $P         # MUST print 0
npx vitest run tools/newsprint/web/.shell/zoom/passage-page.test.ts   # MUST fail on "hide() then refresh() does no work"
cp /tmp/ppage.bak $P

# (c) a composer at Level 1
perl -0pi -e 's/  passagePage\.show\(handle\);\n  page\.setComposerThread\(null\);/  passagePage.show(handle);\n  page.setComposerThread(handle);/' $MA
grep -c 'passagePage.show(handle);' $MA            # MUST print 1
grep -c 'page.setComposerThread(handle);' $MA      # MUST print 2 (showConversation's, plus this one)
# This one has no unit gate -- it is Task 7's browser scene. Restore, and DO NOT skip that scene.
cp /tmp/main.bak $MA

npx vitest run tools/newsprint/web/.shell/zoom      # green again
```

- [ ] **Step 6: Verify and commit**

```bash
npx vitest run tools/newsprint/web/.shell            # the pinned red only
node scripts/typecheck-all.mjs                       # typecheck-all: clean
(cd tools/newsprint; node web/build.mjs)             # the bundle still builds
git add tools/newsprint/web/.shell/zoom/passage-page.ts tools/newsprint/web/.shell/zoom/passage-page.test.ts \
        tools/newsprint/web/.shell/zoom/main.ts
git commit -m "feat(zoom): Level 1 -- a passage and its conversations, one row each"
```

---

## Task 6: Pin the header, dress Level 1

**Files:** Modify `tools/newsprint/web/.shell/zoom.css`; modify
`tools/newsprint/web/.shell/css-contract.test.ts`.

**The sticky offset, and the one number this plan could not measure.** `#zoom-topbar` is
`position: sticky; top: 0; z-index: 30` with an opaque `background: var(--paper)` (`zoom.css`,
`#zoom-topbar`). The header must pin *below* it, which needs its height as a length.

That height is `padding: 14px 24px` (28px) + a `1px` bottom rule + the tallest thing in the bar.
The candidates are `.zoom-nav-toggle` at `height: 24px`, the presence discs at `.zoom-disc`
`height: 22px`, and `.zoom-crumb-here` at `font: 13px/16px` — so **24px**, giving **53px**.

**This is arithmetic over the shipped rules, not a measurement: a live browser measurement was
attempted for this plan and did not complete.** The browser gate in Task 7 is what makes a wrong
value red, by asserting the header's top edge meets the bar's bottom edge after a 2000px scroll. If
that gate is red at 53px, read the real height off the failure and use it — do not widen the
tolerance.

- [ ] **Step 1: Write the failing gate**, appended to `css-contract.test.ts`:

```ts
// THE PINNED PASSAGE (passage-door design §4). The offset is derived from #zoom-topbar's own rule
// -- 14px padding, a 24px nav toggle, 14px padding, a 1px rule -- and Task 7's browser gate is
// what proves it, by asserting the two edges meet after a real scroll.
test("the passage header pins below the top bar, under it in the stack", () => {
  const header = rule("#zoom-passage", zoomCss);
  expect(header, "zoom.css must carry the pinned passage rule").not.toBe("");
  expect(header).toMatch(/position:\s*sticky/);
  expect(header).toMatch(/top:\s*53px/);
  expect(header).toMatch(/background:\s*var\(--paper\)/);
  // BELOW the top bar (z-index: 30) and ABOVE the turns, so scrolled text passes under it and the
  // bar is never occluded by chrome that is merely along for the scroll.
  const z = /z-index:\s*(\d+)/.exec(header)?.[1];
  expect(Number(z)).toBeGreaterThan(0);
  expect(Number(z)).toBeLessThan(30);
});

// LEVEL 1's ROWS. `.zoom-passage-*`, deliberately NOT `.zoom-turn-replies` -- fence.test.ts pins
// that no such rule exists, because the reply-count DOOR under a turn is Level 3 work and unbuilt.
// A row's own count is a fact inside a door, not a door of its own.
test("a passage row is dressed as a row, and only its owed dot wears the obligation hue", () => {
  const row = rule(".zoom-passage-row", zoomCss);
  expect(row, "zoom.css must carry the passage-row rule").not.toBe("");
  expect(row).toMatch(/display:\s*flex/);
  expect(row).toMatch(/align-items:\s*center/);
  expect(row).toMatch(/background:\s*none/);
  expect(row).toMatch(/border:\s*0/);
  expect(row, "a row must not wear the obligation hue -- only its dot may").not.toContain("--obligation");
  expect(rule(".zoom-passage-owed", zoomCss)).toMatch(/background:\s*var\(--obligation\)/);
  // Identity names WHO, never what is owed (spec §7).
  expect(rule(".zoom-passage-name", zoomCss)).toMatch(/color:\s*var\(--identity\)/);
});
```

- [ ] **Step 2: Run it and watch it fail**

```bash
npx vitest run tools/newsprint/web/.shell/css-contract.test.ts
```

Expected: `Tests 2 failed | 19 passed (21)`, both new tests failing on `expected '' not to be ''`.

- [ ] **Step 3: Write the dress**, appended to `zoom.css` after the `.zoom-convo-rule` block:

```css
/*
 * ---- The pinned passage (passage-door design §4) ----
 *
 * "The passage stays at the top with a sentence of context, dimmed" -- board 1GZ-0's own caption.
 * Z2a built the component and did not pin it, so on any thread longer than a few replies the
 * thing being discussed left the screen and the discussion was about nothing visible.
 *
 * `top: 53px` IS #zoom-topbar's own height, derived from its rule above rather than measured:
 * 14px padding + 24px (.zoom-nav-toggle, the tallest thing in the bar) + 14px padding + the 1px
 * rule. A browser scene asserts the two edges meet after a 2000px scroll, which is what turns a
 * wrong value red instead of leaving a seam nobody notices.
 *
 * `z-index: 20` sits BELOW the top bar's 30 and above the turns: scrolled text passes under this,
 * and this passes under the bar. `background: var(--paper)` is the page's own ground, so nothing
 * shows through.
 *
 * ONE ELEMENT, BOTH LEVELS. `#zoom-passage` is a permanent sibling of `#zoom-convo-body` (Level 2's
 * turns) and `#zoom-passage-list` (Level 1's rows); whichever is showing scrolls beneath it.
 */
#zoom-passage {
  position: sticky;
  top: 53px;
  z-index: 20;
  background: var(--paper);
  padding-top: 12px;
}

#zoom-passage[hidden] { display: none; }

/* ---- Level 1: the passage's conversations (passage-door design §5) ---- */

#zoom-passage-list[hidden] { display: none; }

.zoom-passage-gone {
  color: var(--ink-muted);
  font: var(--size-body)/var(--leading-body) var(--font-document);
}

/*
 * A ROW IS A DOOR, so it is a real <button> -- and after this slice it is the only keyboard route
 * from the reading surface into a conversation (the plan's finding F1). Dressed as a row and not
 * as a control: no fill, no border, no radius.
 */
.zoom-passage-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  box-sizing: border-box;
  margin-top: 10px;
  padding: 6px 0;
  background: none;
  border: 0;
  text-align: left;
  cursor: pointer;
}

.zoom-passage-row:focus-visible {
  outline: 2px solid var(--action);
  outline-offset: 2px;
}

/* Identity names WHO (spec §7); obligation is reserved for the dot at the end of the row. */
.zoom-passage-name {
  flex: 0 0 auto;
  color: var(--identity);
  font: 600 12.5px/16px var(--font-talk);
}

.zoom-passage-line {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ink);
  font: 12.5px/16px var(--font-talk);
}

.zoom-passage-count {
  flex: 0 0 auto;
  color: var(--ink-muted);
  font: 11px/14px var(--font-talk);
  white-space: nowrap;
}

/* The same 8px dot, the same hue, the same silence as the top bar's: its sentence is its
 * accessible name and its tooltip, never its text (spec §3). */
.zoom-passage-owed {
  flex: 0 0 auto;
  width: 8px;
  height: 8px;
  border-radius: var(--radius-pill);
  background: var(--obligation);
}

/* This page's discs are 20px in speech and 22px in the bar; a row is chrome, so it takes the
 * bar's size. `.zoom-disc` already owns everything but the size. */
.zoom-passage-row > .zoom-disc {
  width: 22px;
  height: 22px;
}
```

- [ ] **Step 4: Run it and watch it pass**

```bash
npx vitest run tools/newsprint/web/.shell/css-contract.test.ts
```

Expected: `Test Files 1 passed (1)`, `Tests 21 passed (21)`.

- [ ] **Step 5: Prove two gates red**

*Gate: "pins below the top bar, under it in the stack" — red when the header outranks the bar.*
*Gate: "only its owed dot wears the obligation hue" — red when the row itself takes the hue.*

```bash
F=tools/newsprint/web/.shell/zoom.css
cp $F /tmp/zoom.css.bak

# (a) the header would paint OVER the top bar
perl -0pi -e 's/(#zoom-passage \{[^}]*?)z-index: 20;/$1z-index: 40;/s' $F
grep -c 'z-index: 40;' $F     # MUST print 1
npx vitest run tools/newsprint/web/.shell/css-contract.test.ts   # MUST fail on "pins below the top bar"
cp /tmp/zoom.css.bak $F

# (b) obligation on the whole row, not the dot
perl -0pi -e 's/(\.zoom-passage-row \{[^}]*?)  cursor: pointer;/$1  color: var(--obligation);\n  cursor: pointer;/s' $F
grep -c 'color: var(--obligation);' $F   # MUST print 1
npx vitest run tools/newsprint/web/.shell/css-contract.test.ts   # MUST fail on "only its owed dot wears the obligation hue"
cp /tmp/zoom.css.bak $F

npx vitest run tools/newsprint/web/.shell/css-contract.test.ts   # green again, 21 passed
```

- [ ] **Step 6: Verify and commit**

```bash
npx vitest run tools/newsprint/web/.shell            # the pinned red only
node scripts/typecheck-all.mjs                       # typecheck-all: clean
(cd tools/newsprint; node web/build.mjs)
git add tools/newsprint/web/.shell/zoom.css tools/newsprint/web/.shell/css-contract.test.ts
git commit -m "feat(zoom): pin the passage below the bar, and dress Level 1's rows"
```

---

## Task 7: The browser gates

**Files:** Modify `tools/newsprint/e2e/shell-zoom-page.e2e.ts`.

**Every scene in this task attaches a `pageerror` listener and asserts it empty.** There is not one
in this file today. Add the helper once, at the top of the file, beside `boxOf`:

```ts
/**
 * COLLECT UNCAUGHT PAGE ERRORS, AND ASSERT THEM EMPTY AT THE END OF EVERY SCENE.
 *
 * A green scene proved nothing about a stack overflow for two releases: `repaint()` announced
 * itself as a commit, `main.ts`'s onCommit called back into the page, and the resulting RangeError
 * escaped a click handler as an uncaught page error no assertion read (zoom/mount.ts:206-228). The
 * conversation's DOM was already painted, so every visual assertion passed. This is the only
 * instrument that would have seen it.
 */
const quietPage = (page: Page): { assertQuiet(): void } => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  return { assertQuiet: () => expect(errors, "the page must stay quiet").toEqual([]) };
};
```

Retrofit it into the four existing scenes that exercise the levels — the mark scene at `:166`, the
hovercard scene at `:218`, the conversation scene at `:300` and the composer scene at `:404` — one
`const quiet = quietPage(page);` immediately after `startSession`, one `quiet.assertQuiet();`
before the closing `}` of the `try`.

- [ ] **Step 1: Scene A — a caret lands in marked text and typing reaches the record**

```ts
// THE DEFECT THIS SLICE FIXES (passage-door design §1). Clicking marked text used to zoom, so it
// was the one place in a genuinely contentEditable column where a caret could not be seen. jsdom
// has no layout and no caret to place, so this cannot be gated anywhere but here.
test("clicking marked text places a caret, and typing lands in the document", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-mark-caret-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    expect(append(session, "Insulin is a peptide hormone worth discussing.")).toBe(1);
    const thread = comment(
      session, handleFor(session, "Insulin is a peptide hormone worth discussing."), "What does this mean?",
    );
    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);

    // Click the MIDDLE of the mark -- its text, not the ring after it.
    const mark = page.locator("#editor .zthread");
    const box = (await mark.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);

    // The level did NOT change, the editor is still showing, and the caret is really inside the
    // mark -- asserted from the live Selection, not from the absence of navigation.
    expect(new URL(page.url()).hash).toMatch(/^#?$/);
    await expect(page.locator("#editor")).toBeVisible();
    expect(await page.evaluate(() => {
      const sel = window.getSelection();
      const node = sel?.anchorNode;
      const el = node instanceof Element ? node : node?.parentElement ?? null;
      return sel?.isCollapsed === true && el?.closest(".zthread") !== null;
    })).toBe(true);

    // And typing lands. This is the assertion a weaker version would miss: a caret that exists but
    // whose keystrokes are swallowed is the same defect wearing a different face.
    await page.keyboard.type("XYZ");
    await expect.poll(() => page.locator("#editor").innerText(), { timeout: 10_000 })
      .toContain("XYZ");
    await page.screenshot({ path: info.outputPath("zoom-caret-in-mark.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});
```

- [ ] **Step 2: Scene B — the door opens, and it is the only part of the mark that does**

```ts
test("the door after a mark opens its conversation; the mark's own text does not", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-door-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    expect(append(session, "Insulin is a peptide hormone worth discussing.")).toBe(1);
    const thread = comment(
      session, handleFor(session, "Insulin is a peptide hormone worth discussing."), "What does this mean?",
    );
    await zoomReady(page, session);

    // The door's own geometry, read the way marks.ts reads it: the LAST client rect's right edge.
    const at = await page.locator("#editor .zthread").evaluate((el) => {
      const rects = [...el.getClientRects()];
      const last = rects[rects.length - 1]!;
      return { x: last.right - 3, y: (last.top + last.bottom) / 2, right: last.right };
    });
    await page.mouse.click(at.x, at.y);
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);
    await expect(page.locator("#zoom-conversation")).toBeVisible();
    await page.screenshot({ path: info.outputPath("zoom-door-opened.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});
```

- [ ] **Step 3: Scene C — the door looks the same owed and not owed, while the underline differs**

```ts
// TWO ASSERTIONS, ONE FOR EACH HALF (design §8), so neither can silently absorb the other. This
// reads the PSEUDO-ELEMENT's computed style -- `getComputedStyle(el, "::after")` -- which is the
// only way to see a door that is not in the DOM, and the reason a DOM-only assertion here would
// be decorative.
test("the door is identical owed and not owed, while the underline is not", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-door-owed-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    expect(append(session, "One passage here.\n\nAnother passage there.")).toBe(2);
    const quiet_thread = comment(session, handleFor(session, "One passage here."), "A question nobody owes.");
    const owed_thread = comment(session, handleFor(session, "Another passage there."), "A question.");
    replyAs(session, "nik", owed_thread, `@${session.seat} what do you think?`);

    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(2);
    await expect.poll(() => page.locator("#editor .zthread[data-margin-owed]").count()).toBe(1);

    const read = (owed: boolean) => page.evaluate((wantOwed) => {
      const el = [...document.querySelectorAll("#editor .zthread")]
        .find((n) => (n as HTMLElement).dataset["marginOwed"] !== undefined === wantOwed)!;
      const door = getComputedStyle(el, "::after");
      const text = getComputedStyle(el);
      return {
        door: `${door.borderTopColor}|${door.borderTopWidth}|${door.width}|${door.height}|${door.marginLeft}`,
        underline: text.textDecorationColor,
      };
    }, owed);

    const plain = await read(false);
    const owing = await read(true);
    expect(owing.door, "the door never changes").toBe(plain.door);
    expect(owing.underline, "the underline is where debt is said").not.toBe(plain.underline);
    await page.screenshot({ path: info.outputPath("zoom-door-owed-and-not.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});
```

- [ ] **Step 4: Scene D — Level 1, and the sticky passage at both levels**

```ts
// THE INSULIN SHAPE, AS A FIXTURE (design §1). Two conversations on one passage: `levelForPassage`
// sends that to Level 1, which until this slice rendered "Arrives in Z2." Two `comment` calls on
// the same block share ONE span -- packages/projection/src/segment.ts merges every covering
// decoration's classNames into one sorted set -- so `toHaveCount(1)` below is load-bearing: if the
// editor ever nested two spans instead, `anchorHandles`'s `closest` would see one handle, the door
// would go to Level 2, and this assertion is what names that.
test("a passage with two conversations opens Level 1, and the passage stays pinned at both levels", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-level-one-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const block = "Insulin is a peptide hormone worth discussing at length.";
    // Enough prose after it that both levels genuinely scroll.
    expect(append(session, [block, ...Array.from({ length: 40 }, (_, i) => `Paragraph ${i}.`)].join("\n\n"))).toBe(41);
    const handle = handleFor(session, block);
    const first = comment(session, handle, "What does this mean?");
    const second = comment(session, handle, "Is the wording right?");
    replyAs(session, "nik", first, "It is a protein.");

    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);

    const at = await page.locator("#editor .zthread").evaluate((el) => {
      const rects = [...el.getClientRects()];
      const last = rects[rects.length - 1]!;
      return { x: last.right - 3, y: (last.top + last.bottom) / 2 };
    });
    await page.mouse.click(at.x, at.y);

    // LEVEL 1, not a placeholder and not a conversation.
    await expect.poll(() => new URL(page.url()).hash).toBe(`#p/${first}`);
    await expect(page.locator("#zoom-pending")).toHaveCount(0);
    await expect(page.locator("#zoom-passage .zoom-convo-passage")).toBeVisible();
    await expect(page.locator("#zoom-passage-list .zoom-passage-row")).toHaveCount(2);
    // NO COMPOSER AT LEVEL 1 (§5).
    await expect(page.locator("#zoom-composer")).toBeHidden();
    await page.screenshot({ path: info.outputPath("zoom-level-one.png") });

    // THE PASSAGE STAYS. Scroll 2000px and assert the header's top edge still meets the bar's
    // bottom edge -- which is what turns a wrong `top:` value red rather than leaving a seam.
    const pinned = async () => page.evaluate(() => {
      const bar = document.getElementById("zoom-topbar")!.getBoundingClientRect();
      const head = document.getElementById("zoom-passage")!.getBoundingClientRect();
      return { gap: Math.round(head.top - bar.bottom), visible: head.height > 0 };
    });
    await page.evaluate(() => window.scrollTo(0, 2000));
    const atLevelOne = await pinned();
    expect(atLevelOne.visible).toBe(true);
    expect(Math.abs(atLevelOne.gap), `header/bar gap at Level 1: ${atLevelOne.gap}px`).toBeLessThanOrEqual(1);

    // A row is a door down.
    await page.locator("#zoom-passage-list .zoom-passage-row").first().click();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${first}`);
    await expect(page.locator("#zoom-convo-body .zoom-turn")).toHaveCount(2);
    await expect(page.locator("#zoom-composer")).toBeVisible();

    await page.evaluate(() => window.scrollTo(0, 2000));
    const atLevelTwo = await pinned();
    expect(atLevelTwo.visible).toBe(true);
    expect(Math.abs(atLevelTwo.gap), `header/bar gap at Level 2: ${atLevelTwo.gap}px`).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath("zoom-passage-pinned.png") });

    // Escape climbs exactly one level: back to Level 1, then to the document.
    await page.keyboard.press("Escape");
    await expect.poll(() => new URL(page.url()).hash).toBe(`#p/${first}`);
    await page.keyboard.press("Escape");
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#?$/);
    await expect(page.locator("#editor")).toBeVisible();
    expect(second).not.toBe(first);
    quiet.assertQuiet();
  } finally { await session.stop(); }
});
```

- [ ] **Step 5: Scene E — the Escape handshake, now with a caret live in marked text**

```ts
// THE HANDSHAKE, WITH ALL OF IT LIVE AT ONCE (design §8). A caret is not a listener -- the parties
// are the float (document, CAPTURE), the composer (its textarea, bubble) and the router (document,
// bubble) -- but a caret sitting in the hidden editor is a state none of Z2b's gates covered, and
// the invariant that keeps the composer safe (the float is a no-op while closed, and cannot open
// above Level 0) is behavioural, not structural. jsdom would only agree with whatever ordering the
// test set up; this is the only surface that can decide it.
test("Escape still climbs a level with a caret left in marked text, and the composer still eats the first one", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-escape-caret-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    expect(append(session, "Insulin is a peptide hormone worth discussing.")).toBe(1);
    const thread = comment(
      session, handleFor(session, "Insulin is a peptide hormone worth discussing."), "What does this mean?",
    );
    await zoomReady(page, session);

    // Put a caret in the mark first, then open the conversation through the door. The caret is now
    // live inside a hidden #editor for the rest of this scene.
    const mark = page.locator("#editor .zthread");
    const box = (await mark.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    const at = await mark.evaluate((el) => {
      const rects = [...el.getClientRects()];
      const last = rects[rects.length - 1]!;
      return { x: last.right - 3, y: (last.top + last.bottom) / 2 };
    });
    await page.mouse.click(at.x, at.y);
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);

    // The float must not be up -- a collapsed caret is not a selection, so it never opened.
    await expect(page.locator(".zoom-float")).toBeHidden();

    const field = page.locator("#zoom-composer .zoom-composer-input");
    await field.fill("an unsent draft");
    await field.focus();
    await page.keyboard.press("Escape");
    await expect(field).not.toBeFocused();
    expect(new URL(page.url()).hash, "the first Escape must not change level").toBe(`#c/${thread}`);
    await expect(field).toHaveValue("an unsent draft");

    await page.keyboard.press("Escape");
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#?$/);
    await expect(page.locator("#editor")).toBeVisible();
    await page.screenshot({ path: info.outputPath("zoom-escape-with-caret.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});
```

- [ ] **Step 6: Run the file**

```bash
ZETTEL_NO_BROWSER=1 npx playwright test --project=newsprint tools/newsprint/e2e/shell-zoom-page.e2e.ts --reporter=list
```

Expected: `17 passed` — the twelve that were green at baseline, plus five new scenes.

- [ ] **Step 7: Prove two of these gates red**

*Gate: Scene A — red when the door test is dropped from the click path (every mark click navigates
again, so no caret is ever visible).*
*Gate: Scene D's pinned assertion — red when the header stops being sticky.*

```bash
M=tools/newsprint/web/.shell/zoom/marks.ts
C=tools/newsprint/web/.shell/zoom.css
cp $M /tmp/marks.bak; cp $C /tmp/zoom.css.bak

perl -0pi -e 's/    if \(!doorHit\(\[\.\.\.anchor\.getClientRects\(\)\], event\.clientX, event\.clientY\)\) return;\n//' $M
grep -c 'doorHit(\[...anchor' $M     # MUST print 0
(cd tools/newsprint; node web/build.mjs)
ZETTEL_NO_BROWSER=1 npx playwright test --project=newsprint tools/newsprint/e2e/shell-zoom-page.e2e.ts --reporter=list  # MUST fail Scene A
cp /tmp/marks.bak $M

perl -0pi -e 's/(#zoom-passage \{[^}]*?)position: sticky;/$1position: static;/s' $C
grep -c 'position: static;' $C       # MUST print 1
(cd tools/newsprint; node web/build.mjs)
ZETTEL_NO_BROWSER=1 npx playwright test --project=newsprint tools/newsprint/e2e/shell-zoom-page.e2e.ts --reporter=list  # MUST fail Scene D on the gap
cp /tmp/zoom.css.bak $C

(cd tools/newsprint; node web/build.mjs)
ZETTEL_NO_BROWSER=1 npx playwright test --project=newsprint tools/newsprint/e2e/shell-zoom-page.e2e.ts --reporter=list  # 17 passed
```

> **The build step is not optional in either mutation.** The e2e serves
> `.shell/zoom/dist/bundle.js`, so a source edit that is not rebuilt produces a scene that passes
> against the OLD bundle — a green gate proving nothing, exactly the class this repo has been
> caught by before. `zoom.css` is served as a file, so the CSS mutation needs no build; running it
> anyway costs seconds and removes the question.

- [ ] **Step 8: Look at the door.** Open a real record at 1440 and take
      `zoom-door-opened.png` seriously: §3 says the 6px ring is the one number not proven at size,
      and names the fallback. If it reads as noise or vanishes, change the one rule in `zoom.css`
      to `background: var(--identity); border: 0; opacity: .5` and say so in the receipt. Do not
      change it because it looks small in a screenshot at 2x; look at the page.

- [ ] **Step 9: Commit**

```bash
git add tools/newsprint/e2e/shell-zoom-page.e2e.ts
git commit -m "test(zoom): browser gates for the caret, the door, the pinned passage and Level 1"
```

---

## Task 8: Version, changelog, and the question F1 leaves open

**Files:** Modify `tools/zettel-cli/package.json`, `tools/zettel-cli/CHANGELOG.md`.

**Minor, not patch.** A reader of the help text has something to unlearn (clicking marked text no
longer opens its conversation) and something new to learn (a door, and a level that used to be a
placeholder). Re-read `package.json` at execution time: it read **0.90.1** when this plan was
written, so the entry is **0.91.0** unless something else landed first.

- [ ] **Step 1: Bump and write the entry**

```markdown
## 0.91.0

- Text that somebody has discussed can be edited again. Clicking a marked passage in the reading
  page places a caret and typing lands, exactly as it does in unmarked prose — it no longer opens
  the conversation out from under you.
- A conversation is opened by its own door instead: a small ring in the identity hue, just after
  the marked passage. It looks the same whether or not the thread is waiting on you — that is said
  by the underline, and by nothing else. One conversation on a passage opens the conversation; two
  or more open the passage.
- A passage carrying two or more conversations now has a page of its own, listing each one — who
  opened it, its first line, how many replies followed, and whether it waits on you. It used to
  say "Arrives in Z2."
- The passage now stays pinned at the top while its conversation scrolls beneath it, at both
  levels.
- **Known regression, named rather than hidden:** the door has no keyboard route. Pressing Enter
  with the caret in marked text used to open its conversation, and now splits the paragraph, which
  is what a caret in prose must do. A conversation is still reachable without a pointer through the
  top bar's state dot, the foot, and the new passage page's rows.
```

- [ ] **Step 2: Run the version gate**

```bash
node --import tsx --test tools/zettel-cli/test/version.test.ts
```

Expected: all pass. It asserts the newest entry's version is the manifest's and that the entry has
bullets; it asserts no fixed count, so re-verify by running it rather than trusting a number here.

- [ ] **Step 3: Ask the question F1 leaves open**, on the record, as one list-item with options —
      `AGENTS.md` rule 8's shape. Do not decide it in code.

> - What should the passage door's keyboard route be, now that Enter belongs to the paragraph?
>   - Nothing — the top bar, the foot and Level 1's rows are the keyboard routes, and a 6px
>     pointer target was never a keyboard affordance. *(recommended: it is what this slice ships,
>     and it adds no binding nobody asked for)*
>   - A modified Enter (Cmd/Ctrl+Enter) with the caret inside a mark.
>   - Make the door a real focusable element, which means solving the reconcile problem this slice
>     avoided by making it a pseudo-element — a slice of its own.

- [ ] **Step 4: Commit**

```bash
git add tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md
git commit -m "release: the passage door, the pinned passage and Level 1, 0.91.0"
```

---

## Final verification

- [ ] `npx vitest run tools/newsprint/web/.shell` → the one pinned red
      (`block-menu.test.ts:280`) and nothing else. Compare the pass count against the baseline
      (280) plus every test this slice added.
- [ ] `npx vitest run tools/newsprint/web/.shell/css-contract.test.ts` → 21 passed.
- [ ] `npx vitest run` → the one pinned red, and whatever was already red outside `.shell` at the
      merge base. **Compare against the merge base, not against a memory** — "fails without my
      changes" says whose failure, never whether it is mergeable.
- [ ] `ZETTEL_NO_BROWSER=1 npx playwright test --project=newsprint tools/newsprint/e2e/shell-zoom-page.e2e.ts --reporter=list` → 17 passed.
- [ ] `node scripts/typecheck-all.mjs` → `typecheck-all: clean`, `.shell` still `0 new`.
- [ ] `(cd tools/newsprint; node web/build.mjs)` → succeeds.
- [ ] `npx vitest run tools/newsprint/web/.shell/zoom/fence.test.ts` → green, with **no entry added
      to `FORBIDDEN`**. If a later round wants one, prove reachability first and paste the walk's
      output; `floating-toolbar.tsx` and `mention-menu.ts` are both legitimately reachable and
      either would fail the fence on correct code.
- [ ] Receipts: screenshots of (a) a mark with its door at rest, (b) the same mark owed, (c) Level 1
      on a passage with two conversations, (d) Level 2 scrolled 2000px with the passage still
      pinned. Compare (a) and (b) by number, not by eye — the door's computed `::after` box must be
      byte-identical between them.
- [ ] **Merge is a named question. Ask it in so many words.**
