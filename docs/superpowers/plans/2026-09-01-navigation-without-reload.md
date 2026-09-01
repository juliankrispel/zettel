# Navigation Without Reload — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Clicking a record swaps the document in place instead of reloading the page, and a chrome-less window gains a way back.

**Architecture:** `main.ts`'s `load()` currently interleaves page-lifetime construction with record-lifetime construction, and `BUTLER` is a module constant derived from the URL. This plan separates those two lifetimes into `openRecord(name)` / `closeRecord()`, gives the history stack a single owner (taking `popstate` away from `passage-hash.ts`, which cannot know which record is mounted), and intercepts only unmodified left-clicks on the anchors that already exist.

**Tech Stack:** TypeScript (strict), Preact for the pane, vitest + jsdom for `tools/newsprint/web`, no new dependencies.

**Spec:** `docs/superpowers/specs/2026-09-01-navigating-by-record-design.md` — **§5 only.**

---

## What this plan is NOT

Read this before the tasks. Every line below is a thing an implementer will be tempted to do because the file is open in front of them, and every one of them is out of scope.

- **NOT the store move.** `<held>/shelf.zettel`, automatic birth, retiring `<root>/shelf.zettel`, the `root` fields on `ArrangedGroup` — all spec §3, all slice 2. Do not touch `arrangement-io.ts`.
- **NOT the link work.** No path-carrying mark, no autocomplete, no change to `linksInBlock`, no fourth outcome. Spec §4 and §6, slice 3. Do not touch the scanner.
- **NOT the cosmetic pass.** Prose weight, tree grammar, group boundaries, the door to the shelf record — spec §7, and they gate nothing. Leave them.
- **NOT a router.** No route table, no URL pattern matching beyond the one `hrefFor` already builds, no library.
- **NOT a rewrite of `load()`.** Task 2 moves lines between two functions and changes as little else as it can. If a binding's lifetime is ambiguous, it stays where it is and the report says so.
- **NOT a performance project.** The lag disappears as a consequence of not reloading. Do not profile, do not memoise, do not touch `reading.ts` or `marks.ts` — both were changed today and are not yours.

A first slice that leaks into the others loses the property that made it first: it is the only one that can ship alone.

## Global Constraints

- **Every row that navigates stays an anchor with a real `href`.** `documents-pane.tsx`'s own rule: a button "silently throws away middle-click, cmd-click, 'open link in new tab', the status-bar preview of where a row goes, and the browser's own history." Keep the element; intercept the event.
- **Only an unmodified primary click is intercepted.** Any of `metaKey`, `ctrlKey`, `shiftKey`, `altKey`, `button !== 0`, or `defaultPrevented` falls through to the browser untouched.
- **`?as=` survives every pushed URL.** This page refuses a URL with no seat, and a navigation that dropped it would silently re-seat the reader.
- **One owner of the history stack.** `passage-hash.ts` stops listening to `popstate`.
- **Reading never writes.** No task here mints a transaction.
- **Version and changelog:** the user-visible surface lands in Task 5; that commit bumps `tools/zettel-cli/package.json` and adds a `CHANGELOG.md` entry in the same commit (AGENTS.md). **Version is decided at Task 5, not here.** This plan was written when `main` was at 0.58.0; it was 0.59.0 before the worktree existed and 0.61.1 by the time Task 5 was dispatched, because other sessions keep shipping. Task 5 reads `main` and takes the next minor.
- **Worktree:** all work happens in a feature worktree, never in the primary checkout on `main`. Its `node_modules` must resolve `@zettel/*` **into the worktree** before any cross-package test result is trusted.

---

### Task 1: One owner for the history stack

**Files:**
- Modify: `tools/newsprint/web/passage-hash.ts`
- Test: `tools/newsprint/web/passage-hash.test.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces: `PassageHashCoordinator` loses nothing from its public shape — `start()`, `followLink(handle)`, `destroy()` all keep their signatures — but it no longer registers a `popstate` listener, and `PassageHashCoordinatorOptions` gains nothing. Task 3 calls the existing `restore` path itself.

**The decision, and why it is a task rather than a bullet.** Spec §5 leaves the choice open: one owner of the history stack, or two with an explicit protocol. It is settled here, before any click handler exists, because once someone is holding the keyboard on Task 3 the cheap answer is "add a second listener and see."

**One owner, and it is not this file.** `passage-hash.ts` cannot make the decision a popped state requires. `onPopState` reads `location.hash` and restores that passage; passage handles are `offset.agent-b64` and **the same handle string can be live in two different records**. Under client-side navigation, going Back across a record boundary fires `popstate` with the *previous* record's fragment still in the URL — and restoring it scrolls the newly-mounted record to a block that resolves perfectly and is the wrong paragraph. Silent, plausible, survives a demo.

The knowledge needed to arbitrate — *which record is mounted right now* — lives in `main.ts`, not here. So `popstate` moves there (Task 3), and this file keeps what it can answer alone: `hashchange`, and `followLink` for in-page navigation. Nothing else about it changes.

- [ ] **Step 1: Write the failing test**

```ts
// tools/newsprint/web/passage-hash.test.ts — append
test("a popstate is not this coordinator's to answer: it cannot know which record is mounted", () => {
  const restored: string[] = [];
  const arrived: string[] = [];
  const coordinator = createPassageHashCoordinator({
    browser: window,
    arrive: (handle) => { arrived.push(handle); },
    restore: (handle) => { restored.push(handle); },
  });
  window.location.hash = "#12.anVsaWFu";
  coordinator.start();
  arrived.length = 0;

  window.dispatchEvent(new PopStateEvent("popstate"));

  // A HANDLE CAN BE LIVE IN TWO RECORDS. `offset.agent-b64` is not record-scoped, so restoring on
  // a bare popstate scrolls whatever is mounted to a block that resolves and is the wrong one.
  // The arbitration needs the mounted record's name, which this file has no way to learn.
  expect(restored, "popstate belongs to the navigator, which knows which record is mounted")
    .toEqual([]);
  coordinator.destroy();
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `./node_modules/.bin/vitest run tools/newsprint/web/passage-hash.test.ts`
Expected: FAIL — `restored` is `["12.anVsaWFu"]`, because `onPopState` still restores.

- [ ] **Step 3: Remove the listener**

In `passage-hash.ts`, delete the `onPopState` function and both its registrations, and replace the `start()`/`destroy()` bodies' `popstate` lines. `suppressedHashChange` stays — it is `followLink`'s guard against the hashchange its own `pushState` would otherwise provoke, and has nothing to do with `popstate`.

```ts
// THIS FILE DOES NOT OWN `popstate`. A popped state can cross a RECORD boundary, and the
// arbitration it needs -- is this fragment for the record that is mounted right now? -- is a
// question only the navigator can answer: passage handles are `offset.agent-b64` and the same
// string can be live in two records, so restoring on a bare popstate scrolls the wrong paragraph
// and does it convincingly. `main.ts`'s navigator owns the stack and calls `restore` itself once
// it knows the fragment belongs here. What is left here is what this file can answer alone:
// `hashchange`, and `followLink` for movement inside one record.
```

- [ ] **Step 4: Run the whole file's tests**

Run: `./node_modules/.bin/vitest run tools/newsprint/web/passage-hash.test.ts`
Expected: PASS, including the existing `followLink` and `hashchange` cases — neither of which involves `popstate`.

- [ ] **Step 5: Prove the gate red**

Re-add `options.browser.addEventListener("popstate", onPopState)` to `start()`. Run the file. Expected: FAIL on "popstate belongs to the navigator". Remove it again.

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/passage-hash.ts tools/newsprint/web/passage-hash.test.ts
git commit -m "refactor(newsprint): passage-hash gives up popstate, which it cannot arbitrate"
```

---

### Task 2: A record session that can be closed and reopened

**Files:**
- Modify: `tools/newsprint/web/main.ts`
- Test: none of its own — this task is a pure refactor and is gated by the existing suite staying green. Task 3's tests are what prove the seam works.

**Interfaces:**
- Consumes: nothing new.
- Produces: two functions in `main.ts` module scope, plus one mutable base.

```ts
/** The record this page is currently showing. Read by everything that talks to the butler. */
let recordBase: string;                       // was: const BUTLER = selfBase()
const openRecord = async (base: string): Promise<void> => { … };
const closeRecord = (): void => { … };
```

**Why this is its own task, and where its risk is.** `load()` interleaves two lifetimes. Some things are built once for the page — `paneShell`, `composer.el` appended into `#pane`, `createRecordLinkOfferPresenter`, `createTableOfContents`, `createFigureCaptionDoors`, the masthead measure — and several carry comments saying so explicitly ("Built once, here … not one built per mount"). Others belong to the record on screen: `client`, the `EventSource`, the attention read ledger, `composerDocDir`, `seatsInRecord`, the allocator, and the editor. Separating them is the whole job; the click handler in Task 3 is trivial once this holds.

**The rule when a binding's lifetime is ambiguous: leave it in the page half and say so in the report.** A page-lifetime thing that should have been per-record shows up as staleness a reviewer can see. A per-record thing left in the page half that gets torn down early is a crash on the second navigation. Prefer the visible failure.

- [ ] **Step 1: Establish the mutable base**

Replace `const BUTLER = selfBase();` (`main.ts:165`) with:

```ts
// THE RECORD ON SCREEN, not a constant. `selfBase()` reads it from the URL for the first record;
// a navigation reassigns it before `openRecord` runs, so every fetch, the stream, and the doc
// route all follow. It is a `let` because the page now outlives the record it is showing.
let recordBase = selfBase();
```

Then replace every `BUTLER` reference with `recordBase`. There is no behavioural change yet: nothing reassigns it in this step.

- [ ] **Step 2: Run the whole suite to prove the rename is inert**

Run: `ZETTEL_NO_BROWSER=1 ./node_modules/.bin/vitest run tools/newsprint/web`
Expected: the pre-existing `commit-scheduler.test.ts > Gate 1` failure and nothing else. If any other test moved, the rename was not inert — stop and report rather than adjusting the test.

- [ ] **Step 3: Split `load()`**

Move the record-scoped half of `load()` into `openRecord(base)`, leaving the page-scoped half in `load()`. `load()` ends by calling `await openRecord(recordBase)`.

**Moves into `openRecord`** — everything whose value belongs to one record:

- the `Promise.all([fetchShelfEntries(), fetch(\`${recordBase}/doc\`)…])` pair and everything derived from `body`
- `composerDocDir`, `shelf`, `renderRecordTools`
- `attentionReadLedger` / `attentionReadFiles`
- `client = new Client(...)`, `client.onLostDeletes`, `rememberWorkMandates`, `seatsInRecord`, `seedAttentionFromRecord`, `recomputeMentionSeats`, `paintAttention`, `paintChanges`
- the `EventSource` subscription (`main.ts:2078`'s helper)
- `const alloc = seatAllocator(...)`
- `tableOfContents`, `figureCaptionDoors`
- `mountEditor()`

**Stays in `load()`** — page furniture:

- `installMastheadMeasure()`, the first `renderRecordTools` with `docDir: null`
- `paneShell = createPaneShell(...)`, `setPaneStack(paneStack)`, `$("pane").append(composer.el)`
- `createRecordLinkOfferPresenter($("record-link-offer"))`
- `createBacklinksFootPresenter(...)`
- the passage coordinator's construction (its `start()` moves to Task 3's navigator)

`closeRecord()` is the inverse, and only of the things that hold resources:

```ts
/** Everything the record on screen owns. Called before `openRecord` swaps to another one. */
const closeRecord = (): void => {
  editor?.destroy();
  editor = null;
  eventSource?.close();
  eventSource = null;
  attentionReadLedger = null;
  attentionReadFiles = preLedgerReadFiles;
  client = null;
  seatsInRecord.clear();
  composerDocDir = null;
};
```

- [ ] **Step 4: Run the whole suite again**

Run: `ZETTEL_NO_BROWSER=1 ./node_modules/.bin/vitest run tools/newsprint/web`
Expected: unchanged from Step 2 — the same single pre-existing failure. The page still boots exactly once and nothing calls `closeRecord` yet, so any movement here is a mistake in the split.

- [ ] **Step 5: Commit**

```bash
git add tools/newsprint/web/main.ts
git commit -m "refactor(newsprint): the page outlives the record it is showing"
```

---

### Task 3: Navigate without reloading

**Files:**
- Create: `tools/newsprint/web/navigator.ts`
- Modify: `tools/newsprint/web/documents-pane.tsx` (the shelf row's `<a>` gains an `onClick`; `DocumentsPaneState` gains the handler)
- Modify: `tools/newsprint/web/main.ts` (wire it; rewrite the comment at `main.ts:2507`)
- Test: `tools/newsprint/web/navigator.test.ts`

**Interfaces:**
- Consumes: `openRecord`, `closeRecord`, `recordBase` (Task 2); `PassageHashCoordinator` without `popstate` (Task 1).
- Produces:

```ts
export interface NavigatorOptions {
  readonly browser: Window;
  /** Which record is mounted right now. Read at pop time, never captured. */
  readonly mounted: () => string;
  /** Swap to `name`. Resolves once the new record is on screen. */
  readonly go: (name: string) => Promise<void>;
  /** A fragment that belongs to the mounted record, to be restored after the swap. */
  readonly restorePassage: (handle: string) => void;
  /**
   * Arm the passage coordinator's hashchange guard (ruling R4, Task 1).
   * THE OTHER HALF OF OWNING `popstate`. A traversal to a same-document entry with a different
   * fragment fires BOTH `popstate` and `hashchange`. This navigator hears the first; the second
   * still lands in `passage-hash.ts`, and unarmed it reads there as a fresh arrival and gets
   * acted on twice. Wired to `PassageHashCoordinator.suppressNextHashChange`.
   */
  readonly suppressNextHashChange: (handle: string | null) => void;
}
export interface RecordNavigator {
  /** For an ANCHOR's click handler. Returns true when we took it; false leaves it to the browser. */
  readonly clicked: (event: MouseEvent, name: string) => boolean;
  /** For a caller that has already decided to navigate and has no event to weigh. */
  readonly follow: (name: string) => void;
  readonly start: () => void;
  readonly destroy: () => void;
  readonly canGoBack: () => boolean;
}
export const createRecordNavigator: (o: NavigatorOptions) => RecordNavigator;
```

**Two entry points, because there are two kinds of caller — and getting this wrong is why this
block exists.** Shelf rows are real `<a href>` anchors (`documents-pane.tsx:157`) whose modified
clicks must reach the browser: they take `clicked`. Record links in prose are **`<span>`s**, not
anchors — `record-links-adapter.ts:84` catches the click, decides the name is resolvable, calls
`event.preventDefault()` itself, and then invokes `navigate(name)` with **no event in scope**
(`record-links-adapter.ts:62` declares `navigate: (name: string) => void`). That caller has
already made the decision and has nothing left to weigh, so it takes `follow`. A single
`clicked(event, name)` API cannot serve it, and inventing an event for it would be a lie about
what was observed.

**The state it pushes** is `{ record: string }` — that is the whole protocol Task 1 made necessary. On `popstate`, the navigator compares `state.record` with `mounted()`: same record means the fragment is ours and `restorePassage` runs; different means swap first, then restore only if the new URL's fragment belongs to the record now mounted.

- [ ] **Step 1: Write the failing tests**

```ts
// tools/newsprint/web/navigator.test.ts
// @vitest-environment jsdom
import { test, expect, vi } from "vitest";
import { createRecordNavigator } from "./navigator.ts";

const clickOn = (over: Partial<MouseEvent> = {}): MouseEvent =>
  new MouseEvent("click", { button: 0, bubbles: true, cancelable: true, ...over });

const harness = () => {
  const went: string[] = [];
  const restored: string[] = [];
  const armed: (string | null)[] = [];
  let mounted = "meki";
  const nav = createRecordNavigator({
    browser: window,
    mounted: () => mounted,
    go: async (name) => { went.push(name); mounted = name; },
    restorePassage: (h) => { restored.push(h); },
    suppressNextHashChange: (h) => { armed.push(h); },
  });
  nav.start();
  return { nav, went, restored, armed, mountedNow: () => mounted };
};

test("a plain left-click is handled here, and the page is not asked to reload", () => {
  const h = harness();
  const event = clickOn();
  expect(h.nav.clicked(event, "margin")).toBe(true);
  expect(event.defaultPrevented, "the browser must not also navigate").toBe(true);
  expect(h.went).toEqual(["margin"]);
  h.nav.destroy();
});

// THE HALF THAT BREAKS SILENTLY. A naive interception swallows every click, and nobody notices
// until they middle-click a row a month later and get nothing. One assertion per modifier, so a
// failure names which one regressed.
test.each([
  ["meta", { metaKey: true }],
  ["ctrl", { ctrlKey: true }],
  ["shift", { shiftKey: true }],
  ["alt", { altKey: true }],
  ["middle button", { button: 1 }],
])("a %s click is left to the browser", (_label, over) => {
  const h = harness();
  const event = clickOn(over);
  expect(h.nav.clicked(event, "margin")).toBe(false);
  expect(event.defaultPrevented).toBe(false);
  expect(h.went).toEqual([]);
  h.nav.destroy();
});

test("the pushed URL carries the seat, asserted on the URL itself", () => {
  window.history.replaceState(null, "", "/meki/?as=julian");
  const h = harness();
  h.nav.clicked(clickOn(), "margin");
  // ASSERTED ON THE STRING, not on downstream behaviour: a dropped `?as=` re-seats the reader
  // silently, and a behavioural check passes against a default that happens to match.
  expect(window.location.pathname).toBe("/margin/");
  expect(window.location.search).toBe("?as=julian");
  h.nav.destroy();
});

// THE GATE THAT JUSTIFIES THIS SLICE GOING FIRST. The same handle string is live in two records,
// so a Back that crosses a record boundary must not restore the previous record's fragment into
// the new one -- it would resolve, and it would be the wrong paragraph.
test("a Back across records does not restore the other record's passage", async () => {
  window.history.replaceState({ record: "meki" }, "", "/meki/?as=julian#12.anVsaWFu");
  const h = harness();
  h.nav.clicked(clickOn(), "margin");
  await Promise.resolve();
  h.restored.length = 0;

  // Back to meki, whose URL still carries #12.anVsaWFu -- a handle that also exists in margin.
  window.history.replaceState({ record: "meki" }, "", "/meki/?as=julian#12.anVsaWFu");
  window.dispatchEvent(new PopStateEvent("popstate", { state: { record: "meki" } }));
  await Promise.resolve(); await Promise.resolve();

  expect(h.mountedNow(), "Back must land on the record it came from").toBe("meki");
  expect(h.restored, "and only then may the fragment be restored, into its own record")
    .toEqual(["12.anVsaWFu"]);
  h.nav.destroy();
});

test("a popstate naming the mounted record restores in place, without swapping", async () => {
  window.history.replaceState({ record: "meki" }, "", "/meki/?as=julian#7.anVsaWFu");
  const h = harness();
  window.dispatchEvent(new PopStateEvent("popstate", { state: { record: "meki" } }));
  await Promise.resolve();
  expect(h.went, "same record: nothing to swap").toEqual([]);
  expect(h.restored).toEqual(["7.anVsaWFu"]);
  h.nav.destroy();
});

// THE PROTOCOL BETWEEN THE TWO OWNERS (ruling R4). Task 1 took `popstate` away from
// `passage-hash.ts` but the paired `hashchange` still lands there, and unarmed it is read as a
// fresh arrival and acted on twice.
test("taking a popstate arms the passage coordinator against the hashchange that follows it", () => {
  window.history.replaceState({ record: "meki" }, "", "/meki/?as=julian#7.anVsaWFu");
  const h = harness();
  window.dispatchEvent(new PopStateEvent("popstate", { state: { record: "meki" } }));
  expect(h.armed, "the guard is armed with the fragment the traversal landed on")
    .toEqual(["7.anVsaWFu"]);
  h.nav.destroy();
});

test("canGoBack is false at the start of a session and true after a navigation", () => {
  const h = harness();
  expect(h.nav.canGoBack()).toBe(false);
  h.nav.clicked(clickOn(), "margin");
  expect(h.nav.canGoBack()).toBe(true);
  h.nav.destroy();
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `./node_modules/.bin/vitest run tools/newsprint/web/navigator.test.ts`
Expected: FAIL — `Cannot find module './navigator.ts'`.

- [ ] **Step 3: Write the navigator**

```ts
// tools/newsprint/web/navigator.ts
//
// ONE OWNER OF THE HISTORY STACK. `passage-hash.ts` gave up `popstate` (Task 1) because it cannot
// answer the question a popped state asks -- is this fragment for the record that is mounted? --
// and getting it wrong is silent: passage handles are `offset.agent-b64`, the same string can be
// live in two records, and restoring the wrong one scrolls to a paragraph that resolves fine and
// is not the one you left.
//
// THE ANCHORS STAY ANCHORS. `documents-pane.tsx` argues the case and it is right: a `<button>`
// throws away middle-click, cmd-click, "open in new tab", the status-bar preview and the
// browser's own history -- "features you get for free by choosing the right element, and lose
// invisibly by choosing wrong." That rule is about the ELEMENT. This intercepts the EVENT, and
// only the unmodified primary one; everything else falls through untouched.

interface NavState { readonly record: string }

const isPlainClick = (event: MouseEvent): boolean =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
  && !event.defaultPrevented;

const fragmentOf = (browser: Window): string | null => {
  const raw = browser.location.hash.slice(1);
  if (!raw) return null;
  try { return decodeURIComponent(raw); } catch { return null; }
};

export const createRecordNavigator = (options: NavigatorOptions): RecordNavigator => {
  let depth = 0;

  const swapThenRestore = async (name: string): Promise<void> => {
    await options.go(name);
    // AFTER the swap, never before: the fragment is only ours once the record it names is the
    // record on screen.
    const handle = fragmentOf(options.browser);
    if (handle !== null && options.mounted() === name) options.restorePassage(handle);
  };

  const onPopState = (event: PopStateEvent): void => {
    const state = event.state as NavState | null;
    depth = Math.max(0, depth - 1);
    // ARM THE GUARD FIRST. The paired `hashchange` is already on its way; if it lands unarmed,
    // `passage-hash.ts` reads it as a fresh arrival and the passage is acted on twice.
    options.suppressNextHashChange(fragmentOf(options.browser));
    const target = state?.record ?? null;
    if (target === null || target === options.mounted()) {
      const handle = fragmentOf(options.browser);
      if (handle !== null) options.restorePassage(handle);
      return;
    }
    void swapThenRestore(target);
  };

  const follow = (name: string): void => {
    const url = new URL(options.browser.location.href);
    url.pathname = `/${name.split("/").map(encodeURIComponent).join("/")}/`;
    url.hash = "";
    // `?as=` rides along untouched: this page refuses a URL with no seat, so a pushed URL that
    // dropped it would be a link to a refusal.
    options.browser.history.pushState({ record: name } satisfies NavState, "", url);
    depth += 1;
    void options.go(name);
  };

  return {
    clicked(event, name) {
      if (!isPlainClick(event)) return false;
      event.preventDefault();
      follow(name);
      return true;
    },
    // THE SPAN'S DOOR. `record-links-adapter.ts` has already caught the click, decided the name
    // resolves, and called preventDefault -- and its `navigate` callback carries no event. There
    // is nothing left to weigh, so this does not pretend to weigh it.
    follow,
    start() { options.browser.addEventListener("popstate", onPopState); },
    destroy() { options.browser.removeEventListener("popstate", onPopState); },
    canGoBack: () => depth > 0,
  };
};
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `./node_modules/.bin/vitest run tools/newsprint/web/navigator.test.ts`
Expected: PASS, all ten cases (six named plus the five parameterised modifier rows).

- [ ] **Step 5: Give the shelf row a click handler**

`Row`'s `<a>` (`documents-pane.tsx:157`) has `onMouseEnter` and no `onClick` today — the browser
does the navigating. Add one, and carry it on the state so `main.ts` supplies it:

```tsx
// In DocumentsPaneState:
/** Handed the click and the name; returns true when it took the navigation. False leaves it to
 *  the browser, which is what a cmd/middle/shift click must get. */
readonly onNavigate?: (event: MouseEvent, name: string) => boolean;

// In Row's <a>, beside onMouseEnter:
onClick={(event: MouseEvent) => { onNavigate?.(event, doc.name); }}
```

The anchor and its `href` are untouched. When `onNavigate` is absent — every existing test builds
state without it — the row behaves exactly as it does today.

- [ ] **Step 6: Wire it into `main.ts`, and rewrite the comment it falsifies**

Build the navigator in `load()`'s page half and `start()` it there. **Name the binding
`recordNavigator`, not `navigator`** — `window.navigator` is a global and shadowing it in a file
this large is a trap for the next reader.

Pass `onNavigate: (event, name) => recordNavigator.clicked(event, name)` into the pane's state,
and replace the `navigate` callback at `main.ts:2507` — **including its comment, which this step
makes false.**

```ts
      // THE ROUTE THE BUTLER ALREADY SERVES. `hrefFor` is the SAME path-builder the Documents
      // pane's rows use (documents-pane.tsx), so a record-link and a shelf row agree on what a
      // name's URL is, and carrying `location.search` keeps `?as=` -- this reader's seat -- on
      // the page the click lands on.
      //
      // This used to read "A full navigation, not a client-side route change -- this page has
      // none", and that was true until the navigator existed. `follow` rather than `clicked`
      // because this caller is a SPAN's handler: the adapter above has already caught the event,
      // decided the name resolves, and called preventDefault -- there is no event here to weigh,
      // and no browser default left to fall back to.
      navigate: (name) => { recordNavigator.follow(name); },
```

Then set `recordBase` before each swap:

```ts
const goToRecord = async (name: string): Promise<void> => {
  closeRecord();
  recordBase = baseForRecord(name);
  await openRecord(recordBase);
};
```

**The shelf list is NOT refetched on navigation, and that is the decision, not an omission.** Write it down where the navigator is built:

```ts
// THE SHELF SURVIVES A NAVIGATION, DELIBERATELY. `openRecord` refetches `GET /` today because it
// was carved out of `load()` whole; the list it produces is the same list for every record on
// this host, so a navigation gets a fresh one for free. What does NOT happen is a refetch driven
// by anything else: no polling, no refresh on focus. A record created elsewhere appears on the
// next navigation or the next boot, and until then link decorations rank against the list this
// page last fetched. Slice 3's autocomplete inherits exactly this and should say so rather than
// discovering it.
```

- [ ] **Step 7: Run the whole suite**

Run: `ZETTEL_NO_BROWSER=1 ./node_modules/.bin/vitest run tools/newsprint/web`
Expected: PASS apart from the pre-existing `commit-scheduler.test.ts > Gate 1`.

- [ ] **Step 8: Prove two gates red**

Change `isPlainClick` to `return !event.defaultPrevented;`. Run `navigator.test.ts`. Expected: FAIL on all five modifier rows. Restore.

Then change `swapThenRestore` to call `options.restorePassage(handle)` without the `options.mounted() === name` check. Run. Expected: FAIL on "a Back across records does not restore the other record's passage". Restore.

Before each mutation, confirm your edit landed at the intended site — a replacement can silently hit an identical earlier string and make a live gate look inert.

- [ ] **Step 9: Commit**

```bash
git add tools/newsprint/web/navigator.ts tools/newsprint/web/navigator.test.ts \
        tools/newsprint/web/documents-pane.tsx tools/newsprint/web/main.ts
git commit -m "feat(newsprint): a plain click swaps the record, it does not reload the page"
```

---

### Task 4: Prove the page survived

**Files:**
- Test: `tools/newsprint/web/navigator.test.ts` (append)

**Interfaces:**
- Consumes: `createRecordNavigator` (Task 3).
- Produces: nothing. This task is one gate.

**Why a task of its own.** "Does not reload" is the claim the whole slice rests on, and it is the easiest thing in the plan to assert falsely — a timing assertion passes on a fast machine and a spy on `location.href` passes while the page reloads for some other reason. **Asserted by identity**: the objects that would not survive a reload are the same objects afterwards.

- [ ] **Step 1: Write the failing test**

```ts
// WHAT A UNIT TEST CAN HONESTLY ASSERT. An earlier draft of this compared a page-lifetime object
// to itself -- `expect(pageFurniture).toBe(pageFurniture)` -- which cannot fail and therefore
// proves nothing while reading as covered. The navigator's side of "does not reload" is that it
// never asks the browser to leave, so the browser is a FAKE here and the assertion is on it.
test("a navigation swaps the record and never asks the browser to leave", async () => {
  const left: string[] = [];
  const fakeBrowser = {
    location: {
      href: "http://x/meki/?as=julian",
      get hash() { return ""; },
      assign: (url: string) => { left.push(url); },
    },
    history: { pushState: () => {}, back: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Window;

  const built: object[] = [];
  let mounted = "meki";
  let recordSession = {};
  const nav = createRecordNavigator({
    browser: fakeBrowser,
    mounted: () => mounted,
    go: async (name) => { mounted = name; recordSession = {}; built.push(recordSession); },
    restorePassage: () => {},
  });
  nav.start();
  const sessionBefore = recordSession;

  nav.clicked(new MouseEvent("click", { button: 0, cancelable: true }), "margin");
  await Promise.resolve();

  expect(mounted, "the record swapped").toBe("margin");
  expect(recordSession, "and its session was rebuilt").not.toBe(sessionBefore);
  expect(built.length, "exactly one new session, not one per listener").toBe(1);
  expect(left, "a reload was never requested -- this is the whole claim of the slice").toEqual([]);
  nav.destroy();
});
```

- [ ] **Step 2: Run it**

Run: `./node_modules/.bin/vitest run tools/newsprint/web/navigator.test.ts`
Expected: PASS — Task 3 already satisfies it. This gate exists to fail *later*, when someone reintroduces a reload.

- [ ] **Step 3: Prove it red**

In `clicked`, replace `void options.go(name);` with `options.browser.location.assign(url.toString());`. Run. Expected: FAIL — `mounted` never becomes `margin` and no session is built. Restore.

- [ ] **Step 4: Commit**

```bash
git add tools/newsprint/web/navigator.test.ts
git commit -m "test(newsprint): the page survives a navigation, asserted by identity"
```

---

### Task 5: A way back

**Files:**
- Modify: `tools/newsprint/web/index.html` (the masthead), `tools/newsprint/web/main.ts`, `tools/newsprint/web/newsprint.css`
- Modify: `tools/zettel-cli/package.json`, `tools/zettel-cli/CHANGELOG.md`
- Test: `tools/newsprint/web/navigator.test.ts` (append)

**Interfaces:**
- Consumes: `RecordNavigator.canGoBack` (Task 3).
- Produces: the finished surface.

**Why it needs building at all.** The window has no browser chrome — no address bar, no Back button — which is why the owner reported *"when I click on a graph link in a doc I can't easily go back to where I came from"* even though history was being written correctly the whole time.

- [ ] **Step 1: Write the failing test**

```ts
test("the back control appears only when there is somewhere to go", () => {
  const host = document.createElement("button");
  document.body.append(host);
  let mounted = "meki";
  const nav = createRecordNavigator({
    browser: window, mounted: () => mounted,
    go: async (name) => { mounted = name; }, restorePassage: () => {},
  });
  nav.start();
  const paint = () => { host.hidden = !nav.canGoBack(); };

  paint();
  expect(host.hidden, "nothing to go back to at the start of a session").toBe(true);

  nav.clicked(new MouseEvent("click", { button: 0, cancelable: true }), "margin");
  paint();
  expect(host.hidden, "one navigation deep, back is offered").toBe(false);

  nav.destroy(); host.remove();
});
```

- [ ] **Step 2: Run it**

Run: `./node_modules/.bin/vitest run tools/newsprint/web/navigator.test.ts`
Expected: PASS (`canGoBack` exists from Task 3). The control's own markup is what Step 3 adds.

- [ ] **Step 3: Add the control**

In `index.html`, inside `.masthead-local-controls`, before `#new-document`:

```html
<button id="go-back" type="button" class="masthead-back" hidden aria-label="Back to the previous record">
  <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" width="12" height="12">
    <path d="M10 2 L4 8 L10 14" fill="none" stroke="currentColor" stroke-width="1.6"
          stroke-linecap="round" stroke-linejoin="round"/>
  </svg>
</button>
```

In `main.ts`, beside the navigator's construction:

```ts
const backButton = $("go-back");
backButton.addEventListener("click", () => { history.back(); });
// PAINTED WHEREVER THE DEPTH CAN CHANGE: after a click we handled, and after a pop.
const paintBack = (): void => { backButton.hidden = !navigator.canGoBack(); };
```

Call `paintBack()` at the end of `goToRecord` and from the navigator's pop path.

In `newsprint.css`, beside the other masthead controls:

```css
/* The window has no browser chrome, so this is the only Back a reader has. Sized to the
   masthead's other controls; `hidden` is what decides whether it exists at all. */
.masthead-back {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.35rem;
  height: 1.35rem;
  padding: 0;
  border: 1px solid rgb(var(--ink-soft-rgb) / 0.22);
  border-radius: 4px;
  background: none;
  color: var(--ink-caption);
  cursor: pointer;
}
.masthead-back:hover { color: var(--accent); border-color: rgb(var(--ink-soft-rgb) / 0.4); }
.masthead-back[hidden] { display: none; }
```

- [ ] **Step 4: Run the whole suite**

Run: `ZETTEL_NO_BROWSER=1 ./node_modules/.bin/vitest run tools/newsprint/web`
Expected: PASS apart from the pre-existing `commit-scheduler.test.ts > Gate 1`.

- [ ] **Step 5: Bump the version and write the changelog entry**

`tools/zettel-cli/package.json` → `"version": "0.62.0"` (ruling R12: `main` reached 0.61.1 while this slice was in flight, and 0.59.0 — the number this plan originally named — has been a released version since before the worktree existed). A reader has something new to learn — clicking a record no longer reloads, and there is a control that was not there — so this is a minor, not a patch. **Check `main`'s actual version before committing rather than trusting this line; it has moved three times already.**

In `tools/zettel-cli/CHANGELOG.md`, above the newest existing heading:

```markdown
## 0.62.0

- Opening a record from the shelf, or from a `[[link]]`, no longer reloads the page. The document
  is swapped in place; the shelf, your seat and the connection stay as they were. Middle-click,
  cmd-click and "open in new tab" are untouched — the rows were always real links and still are.
- A **back** control appears in the masthead once you have followed something, because the window
  has no browser chrome of its own to offer one.
- Going back across records no longer restores the previous record's passage into the new one. A
  passage handle is not unique between records, so the old behaviour could scroll you to a
  paragraph that resolved perfectly and was the wrong one.
```

- [ ] **Step 6: Run the version gate**

Run: `cd tools/zettel-cli ; node --import tsx --test test/version.test.ts`
Expected: PASS — the newest entry's version matches the manifest and carries bullets.

- [ ] **Step 7: Commit**

```bash
git add tools/newsprint/web/index.html tools/newsprint/web/main.ts tools/newsprint/web/newsprint.css \
        tools/newsprint/web/navigator.test.ts tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md
git commit -m "feat(newsprint): a way back, for a window with no chrome of its own"
```

---

## Self-Review

**Spec coverage (§5 only).** Client-side swap keeping anchors — Tasks 2, 3. One history owner — Tasks 1, 3. `?as=` on the pushed URL — Task 3, asserted on the URL string. Back control — Task 5. The falsified comment at `main.ts:2507` — Task 3 Step 6, same commit as the change that falsifies it. The shelf's refresh point — Task 3 Step 6, stated in a comment. The five gates the owner named — Task 3 (plain click, modifiers, `?as=`, collidable handle), Task 4 (survival by identity), Task 5 (control presence).

**Three defects this review caught in the plan itself**, each verified against the code rather than reasoned about:

1. The first draft wired interception into `main.ts`'s `navigate` callback using an `event` that is **not in scope there** — `record-links-adapter.ts:62` declares `navigate: (name: string) => void`. That is why `RecordNavigator` has two doors, and why the Interfaces block explains which caller takes which.
2. Record links in prose are **`<span>`s**, not anchors (`record-links-adapter.ts:84` keeps "the browser's own default (nothing, for a `<span>`)"), so the modifier rule was being written for a caller it does not apply to.
3. The shelf row's `<a>` has `onMouseEnter` and **no `onClick`** (`documents-pane.tsx:157`), so `documents-pane.tsx` had to join Task 3's file list — the first draft omitted it and the interception would have had nowhere to attach.

Also renamed: the `main.ts` binding is `recordNavigator`, because `navigator` shadows `window.navigator`.

**Deliberately absent.** §3, §4, §6, §7 — all named in *What this plan is NOT*.

**Placeholders:** none. Every code step carries the code.

**Type consistency:** `recordBase` (Task 2) is the name used in Task 3; `openRecord`/`closeRecord` keep their Task 2 signatures; `RecordNavigator.canGoBack` is defined in Task 3 and consumed in Tasks 4 and 5 under that name.

**Known risk, stated rather than hidden.** Task 2's split list was derived by reading `load()`, and `load()` is long, heavily sequenced, and full of ordering comments. The list may miss a binding. The task's own rule — ambiguous lifetimes stay in the page half — makes a miss surface as visible staleness rather than a crash, and Step 4's unchanged-suite requirement is what catches a wrong move early.
