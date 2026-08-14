# The three-pane chrome — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this
> plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reduce the newsprint window to three panes — contents outline, document, and one right
pane that is a single navigation stack with three roots — retiring four shipped surfaces on the
way, and land the two outstanding amendments to the changes-pane spec.

**Architecture:** The right pane keeps the dock geometry it already has (`#pane`,
`--pane-effective-width`, `pane-shell.ts`) and gains a *stack*: one sticky `[back] Title [close]`
header owned by `pane-stack.tsx`, with three roots (Changes, Comments, Notifications) and a push
for depth. The right-gutter rail, the floating comment card layer, the attention popover and the
keyboard-help popover are deleted rather than relocated: the Comments root *is* the rail, the
Notifications root *is* the attention popover's content, and keyboard discoverability moves onto
the controls that perform each action, enforced by a registry the handlers themselves match
against.

**Tech Stack:** TypeScript, Preact (no build step beyond `web/build.mjs`), vitest + jsdom for
unit gates, Playwright for the geometry gates jsdom is structurally blind to.

## Global Constraints

- **Scope: `tools/newsprint/` only.** No model changes, no record bytes, no CLI surface. One
  exception, stated so it is not discovered as a surprise: `packages/editor/src/keybindings.ts`
  and `packages/view-dom/src/mount.ts` are **read** by the shortcut gate and not modified.
- **Reading never writes.** Pane widths, collapse states, tab selection and stack depth are
  reader-local (localStorage), never the record.
- **Red-first on every gate.** Every gate is run and seen to fail before the code that satisfies
  it exists, and the failure is checked to be *for the right reason*.
- **Mutation checks at gate granularity.** After a fix, remove the fix's own mechanism and record
  which gates redden. A neighbouring test absorbing the failure is how a decorative gate hides.
- **Amendment 1 already shipped** (`80b9d4a`). Its lane-mark behaviour — absent by default,
  vertical amber rule spanning the block, initials on hover, click scoping the pane — is a
  precondition of this slice, not a deliverable of it. Its gates must stay green.
- **jsdom does no layout.** Any claim about position, size, occlusion or grid tracks is an e2e
  gate or a CSS-text gate, never a jsdom assertion.
- **A human looks at the real page** after the masthead's children change, and that looking is
  recorded in the report as something done, not intended.

---

## File structure

**Created**

| File | Responsibility |
|---|---|
| `web/pane-stack.tsx` | The stack: a pure reducer (`openRoot`/`push`/`pop`/`close` + per-frame scroll memory) and the one sticky `[back] Title [close]` header. Owns nothing about what a root renders. |
| `web/comments-root.tsx` | The Comments root: thread list with open/resolved tabs. Largely `marginalia-view.tsx`'s card logic, relocated and un-positioned. |
| `web/anchor-preview.tsx` | The hover popover over an inline anchor: who, when, first line, one control that pushes the thread. Touch opens directly. |
| `web/shortcuts.ts` | The shortcut registry AND the matcher every newsprint handler routes through, so a shortcut cannot fire without an entry. |
| `web/pane-reserve.ts` | Reader-local pane widths and collapse states, and the body reservation they drive. |
| `web/mention-brief.tsx` | The honest-absence refusal: an unminted `@seat` says nobody holds it and offers the record-bound start brief. Consumes `recordCommands`'s brief generation. |

**Modified**

| File | Change |
|---|---|
| `web/index.html` | `#rail` deleted; `#shelf-link` becomes an icon; `.masthead-inner` children change; `#pane-buttons` added; `#changes-control-host` and `#comment-controls` deleted. |
| `web/newsprint.css` | Three-pane geometry; dynamic body reservation; left-pane resize/collapse; masthead grid tracks; deletion of the rail, the floating card layer, the attention popover and the keyboard-help popover. |
| `web/changes-pane.tsx` | Amendment 2's collapsed card; title and close move to the stack header. |
| `web/changes.ts` | `sectionCounts()` — the grouped where-list. |
| `web/attribution.ts` | `formatClaimedTime` gains the proportional precision amendment 2 asks for. |
| `web/attention-panel.tsx` | Becomes the Notifications root; popover shell and bell removed. |
| `web/record-tools.tsx` | INVITE AGENT and `KeyboardHelp` removed; `recordCommands`' brief generation kept and re-exported for `mention-brief.tsx`. |
| `web/floating-toolbar.tsx` | Bold and Italic buttons added (their shortcuts had no home); every `keyShortcuts`/`shortcut` prop sourced from the registry. |
| `web/keyboard-navigation.ts` | F6 / Alt+F10 matching routed through `shortcuts.ts`. |
| `web/composer.ts`, `web/composer-view.tsx` | Cmd/Ctrl+Enter routed through the registry; the unminted-mention chip gains the refusal and the brief. |
| `web/main.ts` | Pane ownership (one stack, three roots), reader-local widths, anchor preview wiring, rail wiring deleted. |
| `web/pane-shell.ts` | `DockOccupant` becomes `PaneRoot`; the shell stops naming occupants and starts naming roots. |

**Deleted**

`web/rail.ts`, `web/marginalia.ts`, `web/marginalia-view.tsx`, `web/comment-controls.tsx`,
`web/changes-control.tsx` and their tests; the `#rail`, `.rail-*`, `.attention-popover`,
`.keyboard-help*` and `#comment-controls` CSS.

---

## Task 1 — Amendment 2: what an act card says

**Files:** Modify `web/changes.ts`, `web/changes-pane.tsx`, `web/attribution.ts`; test
`web/changes.test.ts`, `web/changes-pane.test.ts`, `web/attribution.test.ts`.

**Interfaces produced:**

```ts
// changes.ts
export interface SectionCount { readonly label: string; readonly count: number }
/** Sections touched by a group's blocks, ordered by count descending then label. */
export const sectionCounts = (blocks: readonly ActBlock[]) => readonly SectionCount[];
/** "Architecture: the easiest thing…" -> "Architecture". Never splits a word. */
export const sectionLabel = (heading: string | undefined) => string;

// attribution.ts
export type TimePrecision = "coarse" | "fine" | "proportional";
```

- [ ] **Step 1 — Gate A2.3 (truncation), red first.** In `changes.test.ts`:

```ts
test("a section label is cut at its first colon, and never mid-word", () => {
  expect(sectionLabel("Architecture: the easiest thing that is also the right thing"))
    .toBe("Architecture");
  expect(sectionLabel("Presence — who is here")).toBe("Presence");
  // No colon and no dash: a word boundary, never `the right t…`.
  expect(sectionLabel("a very long heading with no punctuation at all in it whatsoever"))
    .toBe("a very long heading with no punctuation at all…");
  expect(sectionLabel(undefined)).toBe("elsewhere");
});
```

- [ ] **Step 2 — run it, expect FAIL** (`sectionLabel is not a function`). Then implement in
  `changes.ts`: cut at the first `:` or ` — `/` - `/`–`, trim, and if still over the budget cut at
  the last space inside the budget and append `…`. A block with no heading is `"elsewhere"`.

- [ ] **Step 3 — Gate A2.1 (no label twice), red first.** In `changes-pane.test.ts`, a group whose
  eight blocks all sit under `Architecture: …` and one under `Presence`:

```ts
const card = host.querySelector(".changes-act")!;
const labels = [...card.querySelectorAll(".changes-where-section")].map((n) => n.textContent);
expect(labels).toEqual(["Architecture", "Presence"]);      // not eight Architectures
expect(new Set(labels).size).toBe(labels.length);
expect(card.textContent).toContain("Architecture 8");
expect(card.textContent).toContain("Presence 1");
```

- [ ] **Step 4 — Gate A2.2 (three lines).** Same fixture:

```ts
// A card is at most three lines collapsed, whatever the number of blocks touched.
expect(card.querySelectorAll(".changes-card-line")).toHaveLength(3);
expect(card.querySelectorAll(".changes-ink")).toHaveLength(0);   // ink lives in the expansion
```

- [ ] **Step 5 — Implement.** Replace the comma-joined `Where` list in `Row` with
  `sectionCounts(group.blocks)`; top three by count, `+N more` beyond; drop the collapsed `ink`
  rows; make the expand control unconditional (it now carries the ink, so a one-act card needs it
  too). Keep the run header — the seat line the amendment's example draws is supplied by
  `.changes-run`, and the run header is a defended decision from the `163e866` fix round.

- [ ] **Step 6 — Gate A2.4 (units agree), red first, then implement.** The header counts the same
  unit the cards do — individual acts, not groups:

```ts
// header says "12 acts in all"; the cards say "4 revisions", "3 replies", … summing to 12.
const header = host.querySelector(".changes-since")!.textContent!;
const perCard = [...host.querySelectorAll(".changes-act-verb")]
  .map((n) => Number.parseInt(n.textContent!, 10));
expect(header).toContain(`${perCard.reduce((a, b) => a + b, 0)} acts in all`);
```

- [ ] **Step 7 — Gate A2.5 (time precision), red first, then implement.** `formatClaimedTime`
  gains `"proportional"`: minutes under an hour, whole hours under a day, weekday under seven
  days, ISO date beyond. The pane switches from `"fine"` to `"proportional"`.

```ts
const now = Date.UTC(2026, 7, 14, 12, 0, 0);
expect(shape(now - 4 * MINUTE)).toBe("4m ago");
expect(shape(now - 5 * HOUR)).toBe("5h ago");        // not "5h 13m ago"
expect(shape(now - 5 * DAY)).toBe("Saturday");
```

- [ ] **Step 8 — Mutation check.** Restore the per-block breadcrumb join; confirm **A2.1 reddens
  alone** (A2.2 will also redden — record that, it is the composition, not a decorative gate).
  Give the mark a fixed line count; confirm A2.2 reddens. Revert both.

- [ ] **Step 9 — Commit.** `newsprint: an act card groups its where-list by section`

---

## Task 2 — The shortcut registry, and a home for every shortcut

**Precondition for retiring the keyboard-help trigger. Gate 8.**

**Files:** Create `web/shortcuts.ts`, `web/shortcuts.test.ts`; modify
`web/keyboard-navigation.ts`, `web/floating-toolbar.tsx`, `web/composer.ts`,
`web/composer-view.tsx`, `web/index.html`, `web/newsprint.css`.

**Interfaces produced:**

```ts
export type ShortcutId =
  | "region-next" | "selection-tools" | "comment" | "send"
  | "bold" | "italic" | "link" | "inline-code"
  | "paragraph" | "heading-1" | "heading-2" | "heading-3" | "close";

export interface Shortcut {
  readonly id: ShortcutId;
  /** What a human reads: "Cmd/Ctrl+B". */
  readonly keys: string;
  /** What assistive technology reads: "Meta+B Control+B". */
  readonly ariaKeyShortcuts: string;
  readonly action: string;
  /** A CSS selector for the control that performs this action. The gate resolves it. */
  readonly home: string;
  readonly combo: { key: string; mod?: boolean; shift?: boolean; alt?: boolean };
}

export const SHORTCUTS: readonly Shortcut[];
export const shortcutFor: (id: ShortcutId) => Shortcut;
/** The one matcher. A handler that does not call this cannot fire a registered shortcut. */
export const matchShortcut: (id: ShortcutId, e: KeyboardEvent) => boolean;
```

The registry is not a list beside the handlers; it is the thing the handlers match against.
That is what stops gate 8 from counting identifiers instead of constraining behaviour.

**The enumeration, with each shortcut's home. Two of these had no home at all:**

| id | keys | home |
|---|---|---|
| `region-next` | `F6` / `Shift+F6` | **new** `#region-skip` — a visually-hidden-until-focused control in the masthead |
| `selection-tools` | `Alt+F10` | `.floating-toolbar` (already carries `aria-keyshortcuts`) |
| `comment` | `Cmd/Ctrl+Shift+M` | toolbar "Comment on selection" |
| `send` | `Cmd/Ctrl+Enter` | composer "Reply" |
| `bold` | `Cmd/Ctrl+B` | **new** toolbar "Bold" — the shortcut is live in `mount.ts` and there is no button for it today |
| `italic` | `Cmd/Ctrl+I` | **new** toolbar "Italic" — same |
| `link` | `Cmd/Ctrl+K` | toolbar "Edit link" |
| `inline-code` | `Cmd/Ctrl+E` | toolbar "Inline code" |
| `paragraph`, `heading-1..3` | `Cmd/Ctrl+Alt+0–3` | toolbar block buttons |
| `close` | `Escape` | the stack header's close control (wired in Task 4) |

Nothing is cut. `region-next` gains a control rather than dying, because F6 is the only way to
reach regions the document's Tab capture makes unreachable; a skip control is invisible until
focused, so it does not become a fourth surface.

- [ ] **Step 1 — Gate 8, red first.** `web/shortcuts.test.ts`, booting the page fixture:

```ts
test("GATE 8: every registered shortcut is named by the accessible description of a control", () => {
  expect(SHORTCUTS.length).toBeGreaterThan(0);
  for (const shortcut of SHORTCUTS) {
    const control = doc.querySelector<HTMLElement>(shortcut.home);
    expect(control, `${shortcut.id} has no control at ${shortcut.home}`).not.toBeNull();
    const described = [
      control!.getAttribute("aria-keyshortcuts"),
      control!.getAttribute("title"),
      control!.getAttribute("aria-label"),
      control!.dataset["tooltip"],
    ].filter((s): s is string => s !== null && s !== undefined).join(" | ");
    expect(described, `${shortcut.id}: "${described}" never names ${shortcut.keys}`)
      .toContain(shortcut.keys);
  }
});
```

- [ ] **Step 2 — run it, expect FAIL** for `bold`, `italic`, `region-next`, `close`.

- [ ] **Step 3 — Behavioural coupling gate, red first.** The registry must describe the keys that
  actually fire, and this is asserted by *dispatching*, never by grepping:

```ts
test("the registry's combo is the combo the editor acts on", () => {
  for (const id of ["paragraph", "heading-1", "heading-2", "heading-3"] as const) {
    const e = eventFor(shortcutFor(id));
    expect(matchHeadingBinding(e, ALL_BLOCKS)).not.toBeNull();   // @zettel/editor, unmodified
  }
  // and a negative arm: a combo the registry does NOT hold must not match
  expect(matchHeadingBinding(eventFor({ combo: { key: "9", mod: true, alt: true } }), ALL_BLOCKS))
    .toBeNull();
});
```

- [ ] **Step 4 — Implement** `shortcuts.ts`; add Bold and Italic `IconButton`s to the toolbar
  gated on `features.marks.has("bold"|"italic")`; add `#region-skip` to the masthead; source every
  `keyShortcuts`/`shortcut` prop from `shortcutFor(...)`; route `keyboard-navigation.ts`'s F6 and
  Alt+F10 and `isCommentSelectionShortcut` and the composer's Cmd+Enter through `matchShortcut`.

- [ ] **Step 5 — Prove the new buttons work**, not merely exist: clicking Bold applies the bold
  mark through the same path Cmd+B does.

- [ ] **Step 6 — Mutation check.** Delete the Bold button → gate 8 reddens naming `bold` alone.
  Change `bold`'s `combo.key` to `"q"` → the behavioural gate reddens. Revert.

- [ ] **Step 7 — Commit.** `newsprint: every shortcut is discoverable where its action lives`

---

## Task 3 — The honest mention refusal carries the brief

**Precondition for retiring INVITE AGENT.** The ruling (`docs/roadmap.zettel`,
*"Invitation is a mention, not a control"*, 2026-08-12) is explicit and conditional:

> *Remove-after-replace: the INVITE AGENT button retires only once the mention path carries the
> brief. Until then it stays as the bridge for the cold-guest case.*

Today an `@token` that does not mint renders as a muted italic chip and says nothing about why.
That is a signal, not an explanation, and it carries no way to start the seat. The button cannot
go until it does.

**Files:** Create `web/mention-brief.tsx`, `web/mention-brief.test.ts`; modify
`web/composer-view.tsx`, `web/composer.ts`, `web/record-tools.tsx`, `web/newsprint.css`.

**Interfaces produced:**

```ts
// record-tools.tsx — the brief generator survives its chrome affordance
export const agentBrief: (opts: RecordToolsOptions & { readonly seat: string }) => string;
```

- [ ] **Step 1 — Gate, red first.** An unminted token says who is missing and offers the brief:

```ts
const chip = host.querySelector(".composer-mention.plain")!;
expect(chip.textContent).toContain("@cc/nobody");
expect(chip.textContent).toContain("nobody holds this seat");
const copy = chip.querySelector<HTMLButtonElement>("button")!;
expect(copy.getAttribute("aria-label")).toBe("Copy the brief to start cc/nobody");
copy.click();
await vi.waitFor(() => expect(clipboard.text).toContain("cc/nobody"));
expect(clipboard.text).toContain(docDir);           // record-bound, per record, per seat
```

- [ ] **Step 2 — run it, expect FAIL.** Implement `agentBrief(seat)` by generalising
  `recordCommands`' existing brief text (it is already parameterised on `AGENT-SEAT`; substitute
  the real seat), and render it from the chip.

- [ ] **Step 3 — Negative arm.** A minted token offers no brief:
  `expect(host.querySelector(".composer-mention.minted button")).toBeNull()`.

- [ ] **Step 4 — Mutation check.** Return `""` from `agentBrief` → the copy gate reddens (it must
  not pass on an empty brief; assert content, never merely "a click happened").

- [ ] **Step 5 — Commit.** `newsprint: an unheld mention says so, and carries the way to start it`

---

## Task 4 — The pane stack

**Gates 2 and 3.**

**Files:** Create `web/pane-stack.tsx`, `web/pane-stack.test.ts`; modify `web/pane-shell.ts`,
`web/changes-pane.tsx`, `web/main.ts`, `web/index.html`, `web/newsprint.css`.

**Interfaces produced:**

```ts
export type PaneRoot = "changes" | "comments" | "notifications";
export type PaneFrame =
  | { readonly kind: "root"; readonly root: PaneRoot }
  | { readonly kind: "thread"; readonly root: PaneRoot; readonly handle: string }
  | { readonly kind: "block"; readonly root: PaneRoot; readonly handle: string; readonly label: string };

/** Closed is the empty stack. There is no other closed. */
export interface PaneStackState { readonly frames: readonly PaneFrame[] }

export const CLOSED: PaneStackState;
/** Toggling: opening the root already at the bottom of the stack closes the pane. */
export const openRoot: (s: PaneStackState, root: PaneRoot) => PaneStackState;
export const push: (s: PaneStackState, frame: PaneFrame) => PaneStackState;
export const pop: (s: PaneStackState) => PaneStackState;
export const close: () => PaneStackState;
export const topOf: (s: PaneStackState) => PaneFrame | null;
export const rootOf: (s: PaneStackState) => PaneRoot | null;

export const renderPaneStackHeader: (host: HTMLElement, state: PaneStackState, handlers: {
  readonly onBack: () => void;
  readonly onClose: () => void;
}) => void;
```

- [ ] **Step 1 — Gate 2, red first.** One root at a time, one reservation:

```ts
test("GATE 2: opening Comments closes Changes, and the reservation is applied exactly once", () => {
  stack.openRoot("changes");
  stack.openRoot("comments");
  expect(rootOf(stack.state)).toBe("comments");
  expect(pane.dataset["root"]).toBe("comments");
  expect([...document.body.classList].filter((c) => c === "is-dock-open")).toHaveLength(1);
  expect(document.querySelectorAll("#pane-stack-header")).toHaveLength(1);
});
```

- [ ] **Step 2 — Gate 3, red first.** The stack pops, and close resets to the root:

```ts
test("GATE 3: back returns to the list with its scroll position; close resets depth", () => {
  stack.openRoot("comments");
  body.scrollTop = 240;
  stack.push({ kind: "thread", root: "comments", handle: "c1" });
  expect(header.querySelector(".pane-back")).not.toBeNull();
  stack.pop();
  expect(body.scrollTop).toBe(240);
  stack.push({ kind: "thread", root: "comments", handle: "c1" });
  stack.close();
  stack.openRoot("comments");
  expect(stack.state.frames).toHaveLength(1);            // next open starts at the root
  expect(header.querySelector(".pane-back")).toBeNull(); // no back at depth 0
});
```

- [ ] **Step 3 — Implement** the reducer, then the header. The header is rendered **once**, by
  the stack, for every root and every depth: if a root renders its own title or close control,
  the slice has failed its one structural idea. Move `changes-pane.tsx`'s `.changes-header` out.

- [ ] **Step 4 — Wire `Escape`** to the header's close via `matchShortcut("close", e)`, and give
  the close control `aria-keyshortcuts="Escape"` and a tooltip naming it. Gate 8 goes green for
  `close`.

- [ ] **Step 5 — Mutation check.** Let both roots open at once (make `openRoot` push rather than
  replace) → **gate 2 reddens**. Make `pop` a `close` → **gate 3 reddens**. Revert.

- [ ] **Step 6 — Commit.** `newsprint: the right pane is one stack with three roots`

---

## Task 5 — The Comments root, and the rail retires

**Gates 1 and 4.**

**Files:** Create `web/comments-root.tsx`, `web/comments-root.test.ts`; delete `web/rail.ts`,
`web/marginalia.ts`, `web/marginalia-view.tsx`, `web/comment-controls.tsx`,
`web/changes-control.tsx` and their tests; modify `web/index.html`, `web/newsprint.css`,
`web/main.ts`, `web/boot.ts`, `web/keyboard-navigation.ts`.

**Interfaces produced:**

```ts
export interface CommentsRootState {
  readonly open: readonly ThreadView[];
  readonly resolved: readonly ThreadView[];
  readonly tab: "open" | "resolved";
  readonly unreadByThread: ReadonlyMap<string, number>;
  readonly activeHandle: string | null;
}
export const renderCommentsRoot: (host: HTMLElement, state: CommentsRootState, handlers: {
  readonly onTab: (tab: "open" | "resolved") => void;
  readonly onOpenThread: (handle: string) => void;
}) => void;
/** An orphaned-but-unresolved thread is OPEN: its anchor is gone, its conversation is not. */
export const partitionThreads: (c: ThreadClassification) => {
  readonly open: readonly ThreadView[];
  readonly resolved: readonly ThreadView[];
};
```

- [ ] **Step 1 — Gate 1, red first.** Three panes, no fourth surface, on the loudest document:

```ts
test("GATE 1: with comments, unread activity and notifications all present, no fourth surface", () => {
  expect(doc.getElementById("rail")).toBeNull();
  expect(doc.querySelectorAll(".rail-card")).toHaveLength(0);
  expect(doc.querySelector(".attention-popover")).toBeNull();
  expect(doc.querySelector(".keyboard-help-popover")).toBeNull();
  expect(doc.querySelector(".keyboard-help-trigger")).toBeNull();
  expect(doc.getElementById("comment-controls")).toBeNull();
  // exactly three panes
  expect(paneRoots(doc)).toEqual(["contents", "editor", "pane"]);
  // and the only popover left is the anchor preview
  expect([...doc.querySelectorAll("[data-popover]")].map((n) => n.dataset["popover"]))
    .toEqual(["anchor-preview"]);
});
```

- [ ] **Step 2 — Gate 4, red first.** The Comments button is absent when there is nothing to show,
  and arrives without a reload:

```ts
expect(doc.querySelector("[data-pane-button='comments']")).toBeNull();
applyExternal(firstCommentTxn);
await frame();
expect(doc.querySelector("[data-pane-button='comments']")).not.toBeNull();
```

- [ ] **Step 3 — Tabs gate.** Open and resolved are disjoint sets, and an orphaned unresolved
  thread sits in **open**:

```ts
expect(rowsIn("open").map(handleOf)).toEqual(["t-open", "t-orphaned"]);
expect(rowsIn("resolved").map(handleOf)).toEqual(["t-resolved"]);
```

- [ ] **Step 4 — Implement.** `partitionThreads` off `classify(doc)`; the root's rows are
  `marginalia-view.tsx`'s `RailCard` content with the absolute positioning and the `<details>`
  group removed — a list, not a packed column. Clicking a row pushes
  `{ kind: "thread", root: "comments", handle }`.

- [ ] **Step 5 — Delete the rail.** `#rail` out of `index.html`; `rail.ts`, `marginalia.ts`,
  `marginalia-view.tsx`, `comment-controls.tsx` and their tests deleted; `.rail-*`,
  `#comment-controls` and the whole rail/dock displacement band deleted from the CSS;
  `keyboard-regions` loses its rail branch.

- [ ] **Step 6 — Mutation check.** Re-add `<aside id="rail">` to the page → **gate 1 reddens**.
  Make the Comments button unconditional → **gate 4 reddens**. Revert.

- [ ] **Step 7 — Commit.** `newsprint: the Comments root is the rail, relocated; the rail retires`

---

## Task 6 — The anchor preview, and the floating card layer retires

**Gate 7.**

**Files:** Create `web/anchor-preview.tsx`, `web/anchor-preview.test.ts`; modify `web/main.ts`,
`web/newsprint.css`.

**Interfaces produced:**

```ts
export type AnchorLiveness = "live" | "partially-removed" | "removed";
export interface AnchorPreviewState {
  readonly handle: string;
  readonly author: string;
  readonly claimedTime: number | undefined;
  readonly firstLine: string;
  readonly liveness: AnchorLiveness;
}
export const attachAnchorPreview: (opts: {
  readonly editorEl: HTMLElement;
  readonly hostEl: HTMLElement;
  readonly previewFor: (handle: string) => AnchorPreviewState | null;
  readonly onOpen: (handle: string) => void;
}) => () => void;
```

- [ ] **Step 1 — Gate 7, red first.** The popover previews; it must not take the caret and must
  not reflow the prose:

```ts
test("GATE 7: the anchor popover takes no caret and reflows nothing", () => {
  editor.focus();
  const caretBefore = selectionSnapshot();
  const heightBefore = editor.getBoundingClientRect().height;
  hover(anchorFor("c1"));
  expect(host.querySelector("[data-popover='anchor-preview']")).not.toBeNull();
  expect(selectionSnapshot()).toEqual(caretBefore);
  expect(doc.activeElement).toBe(editor);
  expect(editor.getBoundingClientRect().height).toBe(heightBefore);  // out of flow
});

test("GATE 7b: a partially-removed anchor still previews, and states its liveness", () => {
  hover(anchorFor("c-partial"));
  const popover = host.querySelector("[data-popover='anchor-preview']")!;
  expect(popover.textContent).toContain("partly removed");
  expect(popover.querySelector("button")).not.toBeNull();   // it renders; it does not hide
});
```

- [ ] **Step 2 — Touch gate.** Hover has no equivalent on a phone, so the anchor opens the thread
  directly:

```ts
tap(anchorFor("c1"), { pointerType: "touch" });
expect(host.querySelector("[data-popover='anchor-preview']")).toBeNull();
expect(opened).toEqual(["c1"]);
```

- [ ] **Step 3 — Implement.** `position: fixed` overlay in a host outside `#editor`;
  `pointer-events: none` on the shell and `auto` on its one button; `mousedown` preventDefault so
  the caret never moves.

- [ ] **Step 4 — Mutation check.** Render the popover inside `#editor` → the reflow arm reddens.
  Focus the button on hover → the caret arm reddens. Revert.

- [ ] **Step 5 — Commit.** `newsprint: an anchor previews on hover and opens on touch`

---

## Task 7 — The Notifications root, and the attention popover retires

**Files:** Modify `web/attention-panel.tsx`, `web/attention-panel.test.ts`, `web/main.ts`,
`web/index.html`, `web/newsprint.css`.

- [ ] **Step 1 — Gate, red first.** The popover shell is gone and its content is a root:

```ts
expect(doc.querySelector(".attention-popover")).toBeNull();
expect(doc.querySelector(".attention-bell")).toBeNull();
openRoot("notifications");
const root = doc.querySelector("#pane-notifications")!;
expect(headingsIn(root)).toEqual(["Needs you", "Working now", "Present now"]);
```

- [ ] **Step 2 — The badge survives the shell.** The mentions count moves onto the Notifications
  pane button and still counts obligations only:

```ts
expect(button("notifications").getAttribute("aria-label")).toBe("attention: 1 mention of you");
```

- [ ] **Step 3 — Implement.** `Panel` loses its `Button`/popover wrapper and its outside-click and
  Escape effects (the stack owns Escape now); `renderAttentionPanel` renders the sections into the
  root host. `bellLabel` keeps its name and its meaning.

- [ ] **Step 4 — Commit.** `newsprint: what is owed to you becomes the Notifications root`

---

## Task 8 — The masthead

**Gate 9.**

**Files:** Modify `web/index.html`, `web/newsprint.css`, `web/record-tools.tsx`,
`web/record-tools.test.ts`; create `web/masthead-grid.test.ts`.

After this task `.masthead-inner` has **two** children — `#record-tools` (the record name and the
seat avatars) and `#pane-buttons` (Changes, Comments when non-empty, Notifications) — so its
template becomes two tracks. `header#masthead` keeps its three flex children: `#shelf-link` (now an
icon, keeping its accessible name), `.masthead-inner`, and `.masthead-local-controls` (the theme
toggle alone).

- [ ] **Step 1 — Gate 9, red first.** Tracks are counted against children, from the real
  stylesheet text, because jsdom will never lay this out:

```ts
test("GATE 9: .masthead-inner has as many grid tracks as it has children", () => {
  const children = [...doc.querySelector(".masthead-inner")!.children];
  const template = declarationFor(readCss(), ".masthead-inner", "grid-template-columns")!;
  expect(trackCount(template), `${children.length} children, template "${template}"`)
    .toBe(children.length);
});
```

- [ ] **Step 2 — Removals.** `INVITE AGENT` and `KeyboardHelp` out of `record-tools.tsx`
  (`recordCommands` keeps generating the brief for Task 3); `.record-commands` and
  `.record-copy-status` out with them; `#shelf-link`'s text replaced by an icon with
  `aria-label="documents"`; `#changes-control-host` deleted; `changes-control.tsx` deleted.

- [ ] **Step 3 — Update `keyboard-navigation.e2e.ts`**, which currently asserts the first F6 stop
  is the `Invite agent` button. Its new first stop is `#shelf-link`. Rewriting an assertion is
  fine; letting it go vacuous because its subject was renamed is not — assert the *new* first stop
  by name, not `toBeTruthy()`.

- [ ] **Step 4 — Look at the real page.** `zettel serve`, open the record, and look. Record in the
  report that this was done and what was seen — not that it was intended.

- [ ] **Step 5 — Mutation check.** Add a third child to `.masthead-inner` without widening the
  template → **gate 9 reddens**.

- [ ] **Step 6 — Commit.** `newsprint: the masthead keeps what has an addressee`

---

## Task 9 — Panes resize and collapse, and the measure re-centres

**Gates 5 and 6. The fiddly part; re-derive, do not adapt by eye.**

**Files:** Create `web/pane-reserve.ts`, `web/pane-reserve.test.ts`; modify `web/newsprint.css`,
`web/pane-shell.ts`, `web/table-of-contents.ts`, `web/main.ts`, `web/index.html`; create
`tools/newsprint/e2e/three-pane-geometry.e2e.ts`.

**The geometry, re-derived rather than adapted.** The old rules reserved space for the rail on the
right at ≥901px and for the dock at ≥72rem, and the band between them is where an open pane
buried the index it was summoned from. The rail is gone, so both rules go with it. What replaces
them is one idea: **the panes claim real space from the body, and `.measure`'s `margin: 0 auto`
re-centres in what is left.**

```css
body {
  --left-reserve: var(--contents-effective-width);
  --right-reserve: 0px;
  padding-left: var(--left-reserve);
  padding-right: var(--right-reserve);
}
body.is-pane-open { --right-reserve: var(--pane-effective-width); }
@media (max-width: 759px) { body { --left-reserve: 0px; --right-reserve: 0px; } }
```

Below 760px the panes overlay rather than reserve — there is no room to re-centre into — and that
is the one width where an overlay is the honest answer.

**Interfaces produced:**

```ts
export interface PaneMetrics {
  readonly contentsWidth: number;      // px, expanded
  readonly contentsCollapsed: boolean;
  readonly paneWidth: number;          // px
}
/** Reader-local, never the record. */
export const loadMetrics: (storage: Storage | null) => PaneMetrics;
export const saveMetrics: (storage: Storage | null, m: PaneMetrics) => void;
export const applyMetrics: (body: HTMLElement, m: PaneMetrics) => void;
```

- [ ] **Step 1 — Gate 6, red first, and it is the cheap one to get right.** A full
  resize/collapse/reload cycle leaves the transaction directory byte-identical:

```ts
const before = fingerprintTxnDir(dir);
resizePane(320); collapseContents(); resizeContents(180); await reload();
expect(fingerprintTxnDir(dir)).toBe(before);
expect(localStorage.getItem("newsprint:pane-metrics")).not.toBeNull();  // it went somewhere
```

- [ ] **Step 2 — Gate 5, red first, in the browser.** The measure re-centres and is never
  occluded, asserted across the whole width range and at the old breakpoint band specifically:

```ts
for (const width of [760, 860, 900, 901, 1000, 1100, 1151, 1152, 1280, 1440, 1920]) {
  await page.setViewportSize({ width, height: 900 });
  await openRoot(page, "changes");
  const measure = await box(page, ".measure");
  const pane = await box(page, "#pane");
  expect(measure.right, `measure runs under the pane at ${width}px`).toBeLessThanOrEqual(pane.left);
  const leftGap = measure.left;
  const rightGap = width - measure.right - pane.width;
  expect(Math.abs(leftGap - rightGap), `measure is not centred at ${width}px`).toBeLessThan(2);
}
```

`1000` is in the band that produced the buried-index bug (`newsprint.css` carries the war story:
at 1000px the rail occupied x 729–985 and the pane x 597–1000). It stays in the list forever.

- [ ] **Step 3 — Implement** `pane-reserve.ts`, the left-pane drag handle and collapse control,
  and the CSS above. **Left collapsed is the compact outline that already exists** — the
  1.5rem-wide one-rule-per-heading form with its hover label — so `collapsed` and `expanded` are
  two states of one component, driven by `body[data-contents-collapsed]` rather than by the
  viewport-and-dock conditions that drive it today.

- [ ] **Step 4 — Mutation check.** Persist the pane width into the record (write a txn on resize)
  → **gate 6 reddens**. Restore the fixed `72rem` clamp instead of the dynamic reservation →
  **gate 5 reddens at 1000px**, which is the whole reason that width is in the list. Revert.

- [ ] **Step 5 — Commit.** `newsprint: the panes claim real space, and the measure re-centres`

---

## Task 10 — The whole-branch pass

- [ ] **Step 1 — Read the branch as one diff**, not commit by commit. Per-commit review inspects
  intentions; whole-branch review inspects compositions.
- [ ] **Step 2 — Liveness sweep at gate granularity.** For each gate added in this slice, remove
  the mechanism it exists for and confirm *that gate* reddens — not merely that the suite does.
- [ ] **Step 3 — Full suites.** `vitest run tools/newsprint` (baseline: 75 files / 671 tests),
  `tsc -b` (baseline: clean), `playwright test tools/newsprint` (baseline: 57/58, the one failure
  being `links.e2e.ts`'s floating link preview, pre-existing on main).
- [ ] **Step 4 — Look at the real page again**, at three widths, with an open pane at each.
- [ ] **Step 5 — Report.** Name what was **removed**, by name, before what was added. This slice
  is a net deletion or it has failed.

---

## Retirements checklist (the report's spine)

- [ ] the right-gutter thread rail (`#rail`, `rail.ts`, `marginalia.ts`, `marginalia-view.tsx`)
- [ ] the floating comment marker/card layer (the rail's absolute positioning and its
      sub-760px touch markers)
- [ ] the attention popover (`.attention-popover`, `.attention-bell`)
- [ ] the keyboard-help popover and its trigger (`KeyboardHelp`, `SHORTCUTS` as a hand-kept list)
- [ ] the INVITE AGENT control (`.record-commands`)
- [ ] the "documents" text link, in favour of an icon
- [ ] `#comment-controls` — the sidebar toggle and the resolved toggle, both rail controls
- [ ] `#changes-control-host` / `changes-control.tsx` — the Changes glyph becomes a pane button
