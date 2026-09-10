# The reading page's sidebar — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the zoom reading page a persistent, collapsible left sidebar carrying Documents,
Outline and a settings foot, so a reader can reach another record and change the theme without
leaving the page.

**Architecture:** Three new view modules under `.shell/zoom/`, mounted by the existing
`withZoomPage` decorator. Every derivation is reused as-is from the legacy surface's view-free
data layers; only the dress is new, written to the token registry. The sidebar is furniture: it
binds no Escape handler and takes no part in the float/router handshake.

**Tech Stack:** TypeScript, plain DOM (no Preact in the new views), vitest + jsdom for units,
Playwright for the browser gates, esbuild.

**Spec:** `docs/superpowers/specs/2026-09-07-reading-sidebar-design.md` (`fdccfc1f`, ruled by
advisor/claude 2026-09-07). Read it before Task 1; this plan argues from it.

## Global Constraints

- **Branch** `cc/zoom-sidebar`, worktree `.worktrees/zoom-sidebar`, off `main` at `0d9f5f37`.
- **Baseline red, pinned:** `block-menu.test.ts:280` fails on `main` and must still fail, alone.
  `npx vitest run tools/newsprint/web/.shell` → **160 pass, 1 fail**. A second red is yours.
- **Never run any `pnpm` verb in this worktree** — its dep check tries to delete `node_modules`.
  Use `npx vitest`, `npx tsc`, `npx playwright`, `node --import tsx`.
- **`cd` is nvm-wrapped and exits 1 here.** Use absolute paths or `git -C`, never `cd X && …`.
- **All CSS goes in `tools/newsprint/web/.shell/zoom.css`.** It is already inside
  `css-contract.test.ts`'s `ruledCss`, which forbids a literal hue, `rgb()/hsl()`, literal
  `border-radius` or literal `font-family` anywhere in it. Use tokens or
  `color-mix(in srgb, var(--token) N%, transparent)`. A new stylesheet would be unguarded.
- **No new token.** `tokens.css`'s `:root` is asserted `toEqual` a fixed contract; adding a
  property fails it.
- **One hue.** `--obligation` for owed, `--identity` for naming a person, `--action` for
  interactive. `--identity` never styles a control; `--obligation` never styles a link.
- **Every gate proven red before green.** Assert the mutation applied (`grep -c`) before trusting
  a failure — a `perl`/`sed` that silently matches nothing reads exactly like a passing gate.
- **`registerCommentIsland()` before any `readThreads`** in a test, or every thread reads
  `replies: []` and the assertions pass while measuring nothing.

---

## File Structure

| File | Responsibility |
|---|---|
| `.shell/zoom/sidebar-state.ts` (new) | The two `localStorage` keys, defaults, and the narrow-window rule. Pure; no DOM. |
| `.shell/zoom/documents-view.ts` (new) | The record list: fetch, owed dot, current-record mark. |
| `.shell/zoom/outline-view.ts` (new) | The headings: `contentsEntries` → rows. Structure only. |
| `.shell/zoom/sidebar.ts` (new) | The shell: toggle, tabs, foot, mount/destroy. Owns the two views. |
| `.shell/zoom/index.html` (modify) | Sidebar host, `☰` in the top bar, `#theme-control-host` moved out of the hidden block. |
| `.shell/zoom/mount.ts` (modify) | Mount and destroy the sidebar with the editor. |
| `.shell/zoom/topbar.ts` (modify) | Render the `☰` toggle before the crumb. |
| `.shell/zoom.css` (modify) | All sidebar dress; the layout shift of the reading column. |

**Reused as-is, never edited:** `web/documents.ts` (`fetchDocuments`, `DocumentsAnswer`,
`ShelfDocument`), `web/shelf-state.ts` (`fetchShelfState`, `ShelfState`), `web/table-of-contents.ts`
(`contentsEntries`, `ContentsEntry`), `web/theme.ts` (`installThemeControl`).

**Must NOT be imported — this is a fence, and `fence.test.ts` will enforce it:**
`table-of-contents.ts`'s `createTableOfContents` (it imports the legacy
`renderContentsView` from `table-of-contents-view.tsx`), `documents-pane.tsx`,
`left-pane-shell.ts`, `shelf-state.ts`'s `stateSentence`, and anything under `margin*`,
`minimap*`, `changes*`, `toolbar*`.

---

## Task 1: Sidebar state

**Files:**
- Create: `tools/newsprint/web/.shell/zoom/sidebar-state.ts`
- Test: `tools/newsprint/web/.shell/zoom/sidebar-state.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `type SidebarTab = "documents" | "outline"`;
  `readSidebarOpen(storage: Storage | null, width: number): boolean`;
  `writeSidebarOpen(storage: Storage | null, open: boolean): void`;
  `readSidebarTab(storage: Storage | null): SidebarTab`;
  `writeSidebarTab(storage: Storage | null, tab: SidebarTab): void`;
  `const SIDEBAR_KEY = "newsprint:sidebar"`, `const SIDEBAR_TAB_KEY = "newsprint:sidebar-tab"`,
  `const NARROW = 1100`.

- [ ] **Step 1: Write the failing test**

```ts
// @vitest-environment jsdom
import { expect, test } from "vitest";
import {
  NARROW, readSidebarOpen, readSidebarTab, SIDEBAR_KEY, SIDEBAR_TAB_KEY,
  writeSidebarOpen, writeSidebarTab,
} from "./sidebar-state.ts";

/** A Storage that throws on every access, as a private window or blocked site data does. */
const hostile = (): Storage => new Proxy({} as Storage, {
  get() { throw new DOMException("denied", "SecurityError"); },
});

const fresh = (): Storage => {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
    clear: () => map.clear(),
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
  } as Storage;
};

test("a wide first visit opens; a narrow first visit does not", () => {
  const store = fresh();
  expect(readSidebarOpen(store, 1440)).toBe(true);
  expect(readSidebarOpen(store, NARROW)).toBe(true);
  expect(readSidebarOpen(store, NARROW - 1)).toBe(false);
});

// A default that overrode the reader's own choice would be a worse bug than the one it prevents.
test("a stored choice beats the narrow-window default, in both directions", () => {
  const store = fresh();
  writeSidebarOpen(store, true);
  expect(readSidebarOpen(store, 700)).toBe(true);
  writeSidebarOpen(store, false);
  expect(readSidebarOpen(store, 1600)).toBe(false);
});

test("the tab round-trips, defaults to documents, and rejects nonsense", () => {
  const store = fresh();
  expect(readSidebarTab(store)).toBe("documents");
  writeSidebarTab(store, "outline");
  expect(readSidebarTab(store)).toBe("outline");
  store.setItem(SIDEBAR_TAB_KEY, "margin");
  expect(readSidebarTab(store)).toBe("documents");
});

// Storage that THROWS, not storage that is empty: a private window, cleared site data, or a
// browser set to block it. The page must render, not fail.
test("a throwing storage yields the defaults and swallows writes", () => {
  const store = hostile();
  expect(readSidebarOpen(store, 1440)).toBe(true);
  expect(readSidebarOpen(store, 700)).toBe(false);
  expect(readSidebarTab(store)).toBe("documents");
  expect(() => writeSidebarOpen(store, false)).not.toThrow();
  expect(() => writeSidebarTab(store, "outline")).not.toThrow();
});

test("a null storage behaves as an absent one", () => {
  expect(readSidebarOpen(null, 1440)).toBe(true);
  expect(readSidebarTab(null)).toBe("documents");
  expect(() => writeSidebarOpen(null, true)).not.toThrow();
});

test("the keys sit beside the theme's, in the same namespace", () => {
  expect(SIDEBAR_KEY).toBe("newsprint:sidebar");
  expect(SIDEBAR_TAB_KEY).toBe("newsprint:sidebar-tab");
});
```

- [ ] **Step 2: Run the test and watch it fail**

Run: `npx vitest run tools/newsprint/web/.shell/zoom/sidebar-state.test.ts`
Expected: FAIL — `Failed to resolve import "./sidebar-state.ts"`.

- [ ] **Step 3: Write the implementation**

```ts
// Per-device sidebar state, in the same namespace as the theme preference.
//
// EVERY ACCESS IS GUARDED. A private window, cleared site data, or a browser set to block site
// data does not return null from localStorage -- it THROWS on the property access itself. The
// theme preflight in zoom/index.html already wraps its read for this reason; so does this.

export type SidebarTab = "documents" | "outline";

export const SIDEBAR_KEY = "newsprint:sidebar";
export const SIDEBAR_TAB_KEY = "newsprint:sidebar-tab";

/**
 * Below this the sidebar defaults closed on a FIRST visit, because at this width an open
 * sidebar and the document measure cannot both fit and the text is what the page is for.
 * A stored choice still wins -- see `readSidebarOpen`.
 */
export const NARROW = 1100;

const read = (storage: Storage | null, key: string): string | null => {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
};

const write = (storage: Storage | null, key: string, value: string): void => {
  try {
    storage?.setItem(key, value);
  } catch { /* a reader who cannot store a preference still gets a page */ }
};

export const readSidebarOpen = (storage: Storage | null, width: number): boolean => {
  const stored = read(storage, SIDEBAR_KEY);
  if (stored === "open") return true;
  if (stored === "closed") return false;
  return width >= NARROW;
};

export const writeSidebarOpen = (storage: Storage | null, open: boolean): void =>
  write(storage, SIDEBAR_KEY, open ? "open" : "closed");

export const readSidebarTab = (storage: Storage | null): SidebarTab =>
  read(storage, SIDEBAR_TAB_KEY) === "outline" ? "outline" : "documents";

export const writeSidebarTab = (storage: Storage | null, tab: SidebarTab): void =>
  write(storage, SIDEBAR_TAB_KEY, tab);
```

- [ ] **Step 4: Run the test and watch it pass**

Run: `npx vitest run tools/newsprint/web/.shell/zoom/sidebar-state.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 5: Prove the narrow-window gate red**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/zoom-sidebar
cp tools/newsprint/web/.shell/zoom/sidebar-state.ts /tmp/s.bak
perl -0pi -e 's/  return width >= NARROW;/  return true;/' tools/newsprint/web/.shell/zoom/sidebar-state.ts
grep -c "return true;$" tools/newsprint/web/.shell/zoom/sidebar-state.ts   # MUST print >= 1
npx vitest run tools/newsprint/web/.shell/zoom/sidebar-state.test.ts       # MUST fail
cp /tmp/s.bak tools/newsprint/web/.shell/zoom/sidebar-state.ts
npx vitest run tools/newsprint/web/.shell/zoom/sidebar-state.test.ts       # green again
```

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/.shell/zoom/sidebar-state.ts tools/newsprint/web/.shell/zoom/sidebar-state.test.ts
git commit -m "feat(zoom): per-device sidebar state, guarded against a throwing storage"
```

---

## Task 2: The Documents view

**Files:**
- Create: `tools/newsprint/web/.shell/zoom/documents-view.ts`
- Test: `tools/newsprint/web/.shell/zoom/documents-view.test.ts`

**Interfaces:**
- Consumes: `fetchDocuments(origin, doFetch): Promise<DocumentsAnswer>` and
  `ShelfDocument { name, path, root, active? }` from `../../documents.ts` — **note it has NO
  `title`**; `.shell/shelf.ts` declares a DIFFERENT `ShelfDocument` that does. `documentRows`
  therefore takes the structural shape it needs,
  `readonly { readonly name: string; readonly title?: string }[]`, which both satisfy (Ruling 4);
  `fetchShelfState(origin, viewer, doFetch): Promise<{ states: readonly ShelfState[]; error?: string }>`
  and `ShelfState { record, waiting, reason }` from `../../shelf-state.ts`.
- Produces: `interface DocumentRow { readonly name: string; readonly title: string; readonly owed: boolean; readonly current: boolean }`;
  `documentRows(docs, states, current): readonly DocumentRow[]`;
  `renderDocuments(host: HTMLElement, rows: readonly DocumentRow[], onOpen: (name: string) => void): void`.

**The record name trap:** do NOT call `currentDocumentName(location.pathname)` here. On this page
the pathname is `/<record>/zoom/`, and that helper returns `"<record>/zoom"` — the same trap that
made Z1's boot fetch `/<record>/zoom/doc` and 404. The current record name is passed in, from the
name `bootShell` reports through `onRecordMounted`.

- [ ] **Step 1: Write the failing test**

```ts
// @vitest-environment jsdom
import { expect, test } from "vitest";
import { documentRows, renderDocuments } from "./documents-view.ts";

const doc = (name: string) => ({ name, path: `/r/${name}.zettel`, root: "/r" });

test("a row per document, titled, with the current one marked", () => {
  const rows = documentRows(
    [doc("margin"), { ...doc("insulin"), title: "Insulin" }],
    [],
    "margin",
  );
  expect(rows).toEqual([
    { name: "margin", title: "margin", owed: false, current: true },
    { name: "insulin", title: "Insulin", owed: false, current: false },
  ]);
});

// One dot, and only when that record owes THIS seat. `fetchShelfState` is already viewer-scoped.
test("a record with waiting state gets exactly one dot; others get none", () => {
  const rows = documentRows(
    [doc("margin"), doc("insulin")],
    [{ record: "margin", waiting: true, reason: { rule: "owed", count: 2 } as never }],
    "insulin",
  );
  expect(rows.find((r) => r.name === "margin")!.owed).toBe(true);
  expect(rows.find((r) => r.name === "insulin")!.owed).toBe(false);
});

test("a state for a record that is not listed is ignored, not rendered", () => {
  const rows = documentRows([doc("margin")], [{ record: "ghost", waiting: true, reason: { rule: "owed", count: 1 } as never }], "margin");
  expect(rows).toHaveLength(1);
  expect(rows[0]!.owed).toBe(false);
});

test("the view renders one row each, one dot, and opens by name", () => {
  const host = document.createElement("div");
  const opened: string[] = [];
  renderDocuments(host, [
    { name: "margin", title: "margin", owed: true, current: false },
    { name: "insulin", title: "Insulin", owed: false, current: true },
  ], (n) => opened.push(n));

  const rows = [...host.querySelectorAll<HTMLElement>(".zoom-doc-row")];
  expect(rows.map((r) => r.textContent)).toEqual(["margin", "Insulin"]);
  expect(host.querySelectorAll(".zoom-doc-dot")).toHaveLength(1);
  expect(rows[1]!.getAttribute("aria-current")).toBe("page");
  expect(rows[0]!.getAttribute("aria-current")).toBeNull();

  rows[0]!.click();
  expect(opened).toEqual(["margin"]);
});

// §9 of the zoom-shell spec retires the shelf state sentences. `shelf-state.ts` is reused for
// its COUNTS; `stateSentence` is never called, and this asserts the wording cannot reappear.
test("no state sentence is rendered", () => {
  const host = document.createElement("div");
  renderDocuments(host, [{ name: "margin", title: "margin", owed: true, current: false }], () => {});
  expect(host.textContent).not.toMatch(/waiting on you|threads?|across|document[s]? need/i);
});

test("the dot is the only thing that says owed — no counts", () => {
  const host = document.createElement("div");
  renderDocuments(host, [{ name: "margin", title: "margin", owed: true, current: false }], () => {});
  expect(host.textContent).toBe("margin");
});
```

- [ ] **Step 2: Run the test and watch it fail**

Run: `npx vitest run tools/newsprint/web/.shell/zoom/documents-view.test.ts`
Expected: FAIL — cannot resolve `./documents-view.ts`.

- [ ] **Step 3: Write the implementation**

```ts
// The record list. One row per document, one --obligation dot when that record owes this seat,
// and the current record marked by weight rather than by a second hue.
//
// NO STATE SENTENCES. zoom-shell §9 retires them; `shelf-state.ts` is reused for its counts and
// its `stateSentence` is never called.

import type { ShelfDocument } from "../../documents.ts";
import type { ShelfState } from "../../shelf-state.ts";

export interface DocumentRow {
  readonly name: string;
  readonly title: string;
  readonly owed: boolean;
  readonly current: boolean;
}

/**
 * `current` is PASSED IN, never derived from `location.pathname` here: this page is served at
 * `/<record>/zoom/`, and `currentDocumentName` would read that as the record `"<record>/zoom"` --
 * the same misreading that made Z1's boot fetch `/<record>/zoom/doc` and 404.
 */
export const documentRows = (
  docs: readonly ShelfDocument[],
  states: readonly ShelfState[],
  current: string | null,
): readonly DocumentRow[] => {
  const owed = new Set(states.filter((state) => state.waiting).map((state) => state.record));
  return docs.map((doc) => ({
    name: doc.name,
    title: doc.title ?? doc.name,
    owed: owed.has(doc.name),
    current: doc.name === current,
  }));
};

export const renderDocuments = (
  host: HTMLElement,
  rows: readonly DocumentRow[],
  onOpen: (name: string) => void,
): void => {
  const page = host.ownerDocument;
  host.replaceChildren(...rows.map((row) => {
    const button = page.createElement("button");
    button.type = "button";
    button.className = "zoom-doc-row";
    button.textContent = row.title;
    if (row.current) button.setAttribute("aria-current", "page");
    if (row.owed) {
      const dot = page.createElement("span");
      dot.className = "zoom-doc-dot";
      // The dot is not decoration: a reader who cannot see it is told the same thing.
      dot.setAttribute("aria-label", "waiting on you");
      button.append(dot);
    }
    button.addEventListener("click", () => onOpen(row.name));
    return button;
  }));
};
```

- [ ] **Step 4: Run the test and watch it pass**

Run: `npx vitest run tools/newsprint/web/.shell/zoom/documents-view.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 5: Prove the owed gate red**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/zoom-sidebar
cp tools/newsprint/web/.shell/zoom/documents-view.ts /tmp/d.bak
perl -0pi -e 's/    owed: owed\.has\(doc\.name\),/    owed: false,/' tools/newsprint/web/.shell/zoom/documents-view.ts
grep -c "owed: false," tools/newsprint/web/.shell/zoom/documents-view.ts   # MUST print 1
npx vitest run tools/newsprint/web/.shell/zoom/documents-view.test.ts      # MUST fail
cp /tmp/d.bak tools/newsprint/web/.shell/zoom/documents-view.ts
npx vitest run tools/newsprint/web/.shell/zoom/documents-view.test.ts
```

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/.shell/zoom/documents-view.ts tools/newsprint/web/.shell/zoom/documents-view.test.ts
git commit -m "feat(zoom): the sidebar's record list, one owed dot and no sentences"
```

---

## Task 3: The Outline view

**Files:**
- Create: `tools/newsprint/web/.shell/zoom/outline-view.ts`
- Test: `tools/newsprint/web/.shell/zoom/outline-view.test.ts`

**Interfaces:**
- Consumes: `contentsEntries(editorHost: HTMLElement): readonly ContentsEntry[]` and
  `ContentsEntry { key, level: 1|2|3, title, ordinal?, threads, waiting }` from
  `../../table-of-contents.ts`. **Only that function.** `createTableOfContents` imports the
  legacy `renderContentsView` and must never be reached from here.
- Produces: `renderOutline(host: HTMLElement, entries: readonly ContentsEntry[], current: string | null, onOpen: (key: string) => void): void`.

**The ruling this task exists to honour:** `ContentsEntry` carries `threads` and `waiting`. The
view **ignores both**. A dot per section is the minimap's owed tick returning under another name —
debt located by position — and debt already has two homes on this page (the marks, and the state
dot that takes you to the first). Reusing the derivation unchanged is cheaper and more honest
than forking it to delete two fields.

- [ ] **Step 1: Write the failing test**

```ts
// @vitest-environment jsdom
import { expect, test } from "vitest";
import { renderOutline } from "./outline-view.ts";

const entry = (over: Partial<{ key: string; level: 1 | 2 | 3; title: string; ordinal: number; threads: number; waiting: boolean }> = {}) =>
  ({ key: "k1", level: 1 as const, title: "The Margin", threads: 0, waiting: false, ...over });

test("a row per heading, at its nesting, with the ordinal when there is one", () => {
  const host = document.createElement("div");
  renderOutline(host, [
    entry({ key: "a", level: 1, title: "The Margin", ordinal: 1 }),
    entry({ key: "b", level: 2, title: "The one house rule" }),
  ], null, () => {});

  const rows = [...host.querySelectorAll<HTMLElement>(".zoom-outline-row")];
  expect(rows).toHaveLength(2);
  expect(rows[0]!.dataset["level"]).toBe("1");
  expect(rows[1]!.dataset["level"]).toBe("2");
  // WHOLE STRING, not toContain: a substring check against the title alone passes whether the
  // ordinal renders as "§01", is dropped entirely, or is unpadded — which is every way this can
  // go wrong. The second line pins that an entry with no ordinal grows no stray prefix.
  expect(rows[0]!.textContent).toBe("§01 The Margin");
  expect(rows[1]!.textContent).toBe("The one house rule");
});

// THE RULING. The derivation carries `threads` and `waiting`; the Outline renders neither.
test("a section with threads and waiting renders no dot and no count", () => {
  const host = document.createElement("div");
  renderOutline(host, [entry({ threads: 7, waiting: true })], null, () => {});
  expect(host.querySelectorAll(".zoom-doc-dot, .zoom-outline-dot")).toHaveLength(0);
  expect(host.textContent).not.toMatch(/\b7\b/);
  expect(host.textContent).not.toMatch(/waiting|owed|open, not yours/i);
});

test("the ordinal pads to two digits and does not truncate past nine", () => {
  const host = document.createElement("div");
  renderOutline(host, [
    entry({ key: "a", title: "First", ordinal: 1 }),
    entry({ key: "j", title: "Tenth", ordinal: 10 }),
  ], null, () => {});
  const rows = [...host.querySelectorAll<HTMLElement>(".zoom-outline-row")];
  expect(rows.map((r) => r.textContent)).toEqual(["§01 First", "§10 Tenth"]);
});

test("the current section is marked by weight, not by a second hue", () => {
  const host = document.createElement("div");
  renderOutline(host, [entry({ key: "a" }), entry({ key: "b", title: "Regulation" })], "b", () => {});
  const rows = [...host.querySelectorAll<HTMLElement>(".zoom-outline-row")];
  expect(rows[1]!.getAttribute("aria-current")).toBe("true");
  expect(rows[0]!.getAttribute("aria-current")).toBeNull();
});

test("activating a row opens it by key", () => {
  const host = document.createElement("div");
  const opened: string[] = [];
  renderOutline(host, [entry({ key: "a" })], null, (k) => opened.push(k));
  host.querySelector<HTMLButtonElement>(".zoom-outline-row")!.click();
  expect(opened).toEqual(["a"]);
});

test("an empty document renders an empty list, not an error", () => {
  const host = document.createElement("div");
  renderOutline(host, [], null, () => {});
  expect(host.childElementCount).toBe(0);
});
```

- [ ] **Step 2: Run the test and watch it fail**

Run: `npx vitest run tools/newsprint/web/.shell/zoom/outline-view.test.ts`
Expected: FAIL — cannot resolve `./outline-view.ts`.

- [ ] **Step 3: Write the implementation**

```ts
// The current record's headings. Structure, and nothing else.
//
// `ContentsEntry` carries `threads` and `waiting`, and this view ignores both -- deliberately.
// A dot per section is the minimap's owed tick returning under the Outline's name: debt located
// by position, when debt already has two homes on this page (the marks in the text, and the
// state dot that takes you to the first). The derivation is reused unchanged rather than forked
// to delete two fields nobody reads.

import type { ContentsEntry } from "../../table-of-contents.ts";

export const renderOutline = (
  host: HTMLElement,
  entries: readonly ContentsEntry[],
  current: string | null,
  onOpen: (key: string) => void,
): void => {
  const page = host.ownerDocument;
  host.replaceChildren(...entries.map((entry) => {
    const button = page.createElement("button");
    button.type = "button";
    button.className = "zoom-outline-row";
    button.dataset["level"] = String(entry.level);
    button.textContent = entry.ordinal === undefined
      ? entry.title
      : `§${String(entry.ordinal).padStart(2, "0")} ${entry.title}`;
    if (entry.key === current) button.setAttribute("aria-current", "true");
    button.addEventListener("click", () => onOpen(entry.key));
    return button;
  }));
};
```

- [ ] **Step 4: Run the test and watch it pass**

Run: `npx vitest run tools/newsprint/web/.shell/zoom/outline-view.test.ts`
Expected: PASS, 5 tests.

- [ ] **Step 5: Prove the no-dots ruling is gated**

Add a dot to the implementation, confirm the ruling's test fails, then revert:

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/zoom-sidebar
cp tools/newsprint/web/.shell/zoom/outline-view.ts /tmp/o.bak
perl -0pi -e 's/(    if \(entry\.key === current\))/    if (entry.waiting) { const d = page.createElement("span"); d.className = "zoom-outline-dot"; button.append(d); }\n$1/' tools/newsprint/web/.shell/zoom/outline-view.ts
grep -c "zoom-outline-dot" tools/newsprint/web/.shell/zoom/outline-view.ts   # MUST print 1
npx vitest run tools/newsprint/web/.shell/zoom/outline-view.test.ts          # MUST fail
cp /tmp/o.bak tools/newsprint/web/.shell/zoom/outline-view.ts
npx vitest run tools/newsprint/web/.shell/zoom/outline-view.test.ts
```

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/.shell/zoom/outline-view.ts tools/newsprint/web/.shell/zoom/outline-view.test.ts
git commit -m "feat(zoom): the sidebar's outline — structure only, no owed dots per section"
```

---

## Task 4: The sidebar shell

**Files:**
- Create: `tools/newsprint/web/.shell/zoom/sidebar.ts`
- Test: `tools/newsprint/web/.shell/zoom/sidebar.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3, plus `installThemeControl(host: HTMLElement, opts?: { win?: Window; storage?: ThemeStorage | null; media?: ThemeMedia }): { destroy(): void }` from `../../theme.ts`,
  `fetchDocuments`, `fetchShelfState`, `contentsEntries`.
- Produces:
  ```ts
  export interface Sidebar {
    render(): void;                       // repaint both views from current data
    setRecord(name: string | null): void; // the record now open
    setEditor(host: HTMLElement | null): void;
    isOpen(): boolean;
    toggle(): void;
    destroy(): void;
  }
  export const mountSidebar = (opts: {
    readonly host: HTMLElement;
    readonly toggle: HTMLButtonElement;
    readonly seat: string;
    readonly origin: string;
    readonly win: Window;
    readonly openRecord: (name: string) => void;
    readonly fetch?: typeof fetch;
  }) => Sidebar;
  ```

- [ ] **Step 1: Write the failing test**

```ts
// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { mountSidebar } from "./sidebar.ts";
import { SIDEBAR_KEY } from "./sidebar-state.ts";

const bars: { destroy(): void }[] = [];
afterEach(() => { bars.splice(0).forEach((b) => b.destroy()); document.body.replaceChildren(); localStorage.clear(); });

const setup = (over: Record<string, unknown> = {}) => {
  document.body.innerHTML = `<button id="t"></button><aside id="s"></aside><div id="editor"><h1 id="h1">The Margin</h1></div>`;
  const net = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/")) return new Response(JSON.stringify({ docs: [{ name: "margin", path: "/r/margin.zettel", root: "/r" }] }), { status: 200 });
    return new Response(JSON.stringify({ states: [] }), { status: 200 });
  }) as unknown as typeof fetch;
  const opened: string[] = [];
  const bar = mountSidebar({
    host: document.getElementById("s")!,
    toggle: document.getElementById("t") as HTMLButtonElement,
    seat: "julian", origin: "https://x.test", win: window,
    openRecord: (n) => opened.push(n), fetch: net, ...over,
  });
  bars.push(bar);
  return { bar, opened, toggle: document.getElementById("t") as HTMLButtonElement, host: document.getElementById("s")! };
};

test("it mounts open on a wide window and the toggle says so", () => {
  Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
  const { bar, toggle } = setup();
  expect(bar.isOpen()).toBe(true);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(toggle.getAttribute("aria-label")).toBe("Navigation");
});

test("toggling flips the state, the attribute and the stored preference", () => {
  const { bar, toggle } = setup();
  bar.toggle();
  expect(bar.isOpen()).toBe(false);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(localStorage.getItem(SIDEBAR_KEY)).toBe("closed");
});

test("clicking the toggle is the same act", () => {
  const { bar, toggle } = setup();
  const before = bar.isOpen();
  toggle.click();
  expect(bar.isOpen()).toBe(!before);
});

test("both tabs exist, Documents is selected first, and switching is remembered", () => {
  const { host } = setup();
  const tabs = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
  expect(tabs.map((t) => t.textContent)).toEqual(["Documents", "Outline"]);
  expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
  tabs[1]!.click();
  expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
  expect(localStorage.getItem("newsprint:sidebar-tab")).toBe("outline");
});

// THE MERGE GATE. The sidebar is furniture: it binds no Escape handler and must not join the
// float/router handshake. A third participant would break that the same silent way the listener
// -order bug did in Z1.
test("Escape does not close the sidebar, and the sidebar consumes no Escape", () => {
  const { bar } = setup();
  expect(bar.isOpen()).toBe(true);
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.dispatchEvent(event);
  expect(bar.isOpen(), "Escape must not close furniture").toBe(true);
  expect(event.defaultPrevented, "the sidebar must not consume the key").toBe(false);
});

// SPEC §8: "outline entries derive from the live editor and update when the document does".
// A snapshot taken once at mount would pass every other test in this file and be wrong the
// moment a heading is typed.
test("the outline re-derives from the editor rather than snapshotting it", () => {
  const { bar, host } = setup();
  (host.querySelectorAll<HTMLElement>('[role="tab"]')[1]!).click();
  expect([...host.querySelectorAll(".zoom-outline-row")].map((r) => r.textContent))
    .toEqual(["The Margin"]);

  const editor = document.getElementById("editor")!;
  const h2 = document.createElement("h2");
  h2.id = "h2";
  h2.textContent = "Regulation";
  editor.append(h2);
  bar.render();

  expect([...host.querySelectorAll(".zoom-outline-row")].map((r) => r.textContent))
    .toEqual(["The Margin", "Regulation"]);
});

test("the foot carries the theme control, the seat and Staff", async () => {
  const { host } = setup();
  await Promise.resolve();
  expect(host.querySelector("#theme-control-host")).not.toBeNull();
  expect(host.querySelector(".zoom-seat")!.textContent).toContain("julian");
  const staff = host.querySelector<HTMLAnchorElement>(".zoom-staff")!;
  expect(staff.getAttribute("href")).toBe("./staff.html");
});

test("no New document door — the new shell fences that control out", () => {
  const { host } = setup();
  expect(host.textContent).not.toMatch(/new document/i);
  expect(host.querySelector("#new-document")).toBeNull();
});

test("destroy leaves nothing behind", () => {
  const { bar, host } = setup();
  bar.destroy();
  expect(host.childElementCount).toBe(0);
});
```

- [ ] **Step 2: Run the test and watch it fail**

Run: `npx vitest run tools/newsprint/web/.shell/zoom/sidebar.test.ts`
Expected: FAIL — cannot resolve `./sidebar.ts`.

- [ ] **Step 3: Write the implementation**

Build `sidebar.ts` so that:
- `mountSidebar` renders, into `opts.host`: a `<div role="tablist">` with two
  `<button role="tab">` ("Documents", "Outline"), a `<div class="zoom-sidebar-body">` for the
  active view, and a `<footer class="zoom-sidebar-foot">` holding
  `<div id="theme-control-host">` (passed to `installThemeControl`), a `.zoom-seat` span with the
  seat disc markup from `topbar.ts`'s dress plus the seat name, and
  `<a class="zoom-staff" href="./staff.html">Staff</a>`.
- open state comes from `readSidebarOpen(opts.win.localStorage, opts.win.innerWidth)`; `toggle()`
  flips it, writes it, sets `opts.host.hidden`, and updates `aria-expanded` on `opts.toggle`.
- the toggle gets `aria-label="Navigation"` and a `click` listener.
- `render()` calls `fetchDocuments(origin, fetch)` and `fetchShelfState(origin, seat, fetch)`,
  passes their results plus the record name through `documentRows`, and calls `renderDocuments`;
  for the outline it calls `contentsEntries(editorHost)` and `renderOutline`. Both fetches are
  guarded — an `error` field renders the list it has, never a sentence.
- **it registers no `keydown` listener at all.**
- `destroy()` removes the toggle listener, calls the theme control's `destroy`, and empties the host.

- [ ] **Step 4: Run the test and watch it pass**

Run: `npx vitest run tools/newsprint/web/.shell/zoom/sidebar.test.ts`
Expected: PASS, 8 tests.

- [ ] **Step 5: Prove the Escape gate red**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/zoom-sidebar
cp tools/newsprint/web/.shell/zoom/sidebar.ts /tmp/sb.bak
python3 - <<'PY'
import pathlib
p = pathlib.Path("tools/newsprint/web/.shell/zoom/sidebar.ts"); s = p.read_text()
anchor = "  opts.toggle.addEventListener(\"click\", onToggle);"
assert anchor in s, "toggle anchor moved — find the real one before trusting this"
s = s.replace(anchor, anchor + '\n  opts.win.document.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); setOpen(false); } });', 1)
p.write_text(s)
PY
grep -c 'key === "Escape"' tools/newsprint/web/.shell/zoom/sidebar.ts   # MUST print 1
npx vitest run tools/newsprint/web/.shell/zoom/sidebar.test.ts          # MUST fail on the Escape test
cp /tmp/sb.bak tools/newsprint/web/.shell/zoom/sidebar.ts
npx vitest run tools/newsprint/web/.shell/zoom/sidebar.test.ts
```

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/.shell/zoom/sidebar.ts tools/newsprint/web/.shell/zoom/sidebar.test.ts
git commit -m "feat(zoom): the sidebar shell — tabs, toggle, settings foot, and no Escape"
```

---

## Task 5: Wire it into the page

**Files:**
- Modify: `tools/newsprint/web/.shell/zoom/index.html`
- Modify: `tools/newsprint/web/.shell/zoom/topbar.ts`
- Modify: `tools/newsprint/web/.shell/zoom/mount.ts`
- Modify: `tools/newsprint/web/.shell/zoom.css`
- Test: `tools/newsprint/web/.shell/zoom/fence.test.ts` (extend)

**Interfaces:**
- Consumes: `mountSidebar` from Task 4.
- Produces: a `#zoom-sidebar` host and a `#zoom-nav-toggle` button in the page; `TopBarOptions`
  gains `readonly onToggleNav: () => void`.

- [ ] **Step 1: Move the theme host and add the sidebar host**

In `zoom/index.html`: add `<aside id="zoom-sidebar" aria-label="Navigation"></aside>` as the first
child of `<body>`, and wrap `<main id="zoom-page">` and the top bar in a `<div id="zoom-frame">`.

**KEEP `<div id="theme-control-host"></div>` exactly where it is (Ruling 7).** An earlier draft of
this plan said to delete it. That would crash the page: `bootShell` mounts the real theme
controller into that element with a NON-NULL ASSERTION —
`installThemeControl(page.getElementById("theme-control-host")!, { win })`, `.shell/boot.ts:224` —
and `installThemeControl` dereferences `host.ownerDocument` on its first line (`theme.ts:78`), so
a missing element is a TypeError during boot, not a graceful absence. Task 4's foot **adopts**
this node instead (`append` moves it), which is why one element serves both: `bootShell` keeps its
reference and its controller, and the reader finally sees the control.

**The `☰` toggle is built by `topbar.ts` (Step 2), not by this HTML.** Do not add a toggle here:
two toggles would both carry `id="zoom-nav-toggle"`, and the second would silently never be wired.

- [ ] **Step 2: Render the toggle in the top bar**

In `topbar.ts`, prepend to `crumb` a `<button class="zoom-nav-toggle" id="zoom-nav-toggle" type="button">☰</button>`,
and add `onToggleNav` to `TopBarOptions`, wired to its `click`.

- [ ] **Step 3: Mount it beside the editor**

In `mount.ts`'s `withZoomPage`, mount the sidebar once (not per editor mount, since it outlives a
record swap), call `sidebar.setRecord(name)` from `opened()`, `sidebar.setEditor(element)` and
`sidebar.render()` from the mount, and `sidebar.destroy()` from the page's `destroy()`.

- [ ] **Step 4: Dress it**

In `zoom.css`, add: `#zoom-sidebar` at `width: 260px`, `background: var(--paper-chrome)`,
`border-right: 1px solid var(--hairline)`, `position: fixed; inset-block: 0; left: 0;` and
`#zoom-sidebar[hidden] { display: none }`. `#zoom-frame` gets `margin-left: 260px` when the
sidebar is open (a `body[data-nav="open"]` attribute set by the shell) and `0` otherwise, with the
reading column keeping `--measure-doc`. Rows, tabs and the foot use `--font-talk`, `--size-ui`,
`--ink-soft`; the owed dot is 6px, `var(--radius-pill)`, `var(--obligation)`. **No literal hue,
radius or face** — `css-contract` covers this file.

- [ ] **Step 5: Extend the fence**

Add to `fence.test.ts`'s `FORBIDDEN`: `"table-of-contents-view.tsx"`, `"documents-pane.tsx"`,
`"left-pane-shell.ts"`. Add a test asserting `sidebar.ts`, `documents-view.ts` and
`outline-view.ts` do not import `createTableOfContents` or `stateSentence` (strip comments first —
a source-text gate is otherwise fooled by a commented-out example of the thing it forbids).

- [ ] **Step 6: Verify, then commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/zoom-sidebar
npx vitest run tools/newsprint/web/.shell           # 1 fail only: block-menu.test.ts:280
npx vitest run tools/newsprint/web/.shell/css-contract.test.ts
node --experimental-strip-types -e "import('./tools/newsprint/web/build.mjs').then(m=>m.buildWeb({absWorkingDir:process.cwd()+'/tools/newsprint',logLevel:'warning'})).then(()=>console.log('BUILD OK'))"
git add tools/newsprint/web/.shell/zoom tools/newsprint/web/.shell/zoom.css
git commit -m "feat(zoom): mount the sidebar, and free the theme control from the hidden hosts"
```

---

## Task 6: The browser gates

**Files:**
- Modify: `tools/newsprint/e2e/shell-zoom-page.e2e.ts`

**Interfaces:** consumes the page as built by Task 5.

- [ ] **Step 1: Write the failing scenes**

Add three tests, following the file's existing `startSession` / `zoomReady` / `try…finally` idiom:

1. **at 1440** — `#zoom-sidebar` is visible, `Documents` is the selected tab, the current record
   is marked, the reading column still computes to `660px`, and `#zoom-frame` is offset by 260px.
2. **at 900, first visit** — the sidebar is hidden (no stored state); then
   `localStorage.setItem("newsprint:sidebar", "open")`, reload, and it is **visible** — the stored
   choice beats the narrow default.
3. **theme from the foot** — click the control in the sidebar foot; assert
   `document.documentElement.dataset.colorScheme` changed and that it survives a reload.
4. **Escape still belongs to the levels, with the sidebar open** — the browser half of §4's
   merge gate. With the sidebar open, click a mark (hash becomes `#c/…`), press Escape, and
   assert the hash returns to `#` **and** `#zoom-sidebar` is still visible. The unit test proves
   the sidebar binds no handler; this proves the three surfaces coexist on a real page, which is
   where the Z1 listener-order bug actually lived.

- [ ] **Step 2: Run them and watch them fail**

Run: `ZETTEL_NO_BROWSER=1 npx playwright test --project=newsprint tools/newsprint/e2e/shell-zoom-page.e2e.ts`
(Pre-start the demo server if `webServer` cannot: `node_modules/.bin/esbuild --servedir=packages/view-dom/demo --serve=127.0.0.1:5599 < /dev/zero &`.)

- [ ] **Step 3: Make them pass** — fix whatever they catch in Tasks 4–5.

- [ ] **Step 4: Confirm the Z1 scenes still pass**

All eight tests in the file, including `the classic shell is untouched without ?view=zoom`.

- [ ] **Step 5: Commit**

```bash
git add tools/newsprint/e2e/shell-zoom-page.e2e.ts
git commit -m "test(zoom): browser gates for the sidebar at two widths and the theme foot"
```

---

## Task 7: Amend the spec, version and changelog

**Files:**
- Modify: `docs/superpowers/specs/2026-09-07-zoom-shell.md`
- Modify: `tools/zettel-cli/package.json`, `tools/zettel-cli/CHANGELOG.md`

- [ ] **Step 1: Amend the level table**

In the zoom-shell spec's Levels table, the **−1** row becomes: *"the Documents list, as a page
when no record is open, as the sidebar otherwise"*. Add a line under §2 pointing at
`2026-09-07-reading-sidebar-design.md` for the §2/§3 amendment, so a reader of the ruled spec
learns it has been amended rather than discovering the contradiction in code.

- [ ] **Step 2: Bump and write the entry**

Minor — a reader has something new to learn (`0.87.0` → `0.88.0`). Entry:

```markdown
## 0.88.0

- The reading page gains a collapsible sidebar: the records on this server, the current
  record's headings, and a foot carrying the theme control, your seat and Staff. `☰` in the
  top bar opens and closes it, and the choice is remembered per device. Below 1100px it starts
  closed. The theme control was previously mounted where it could not be seen.
- The sidebar is navigation only: one dot when a record is waiting on you, and no counts,
  sentences, previews or conversation. Escape still belongs to the page's levels.
```

- [ ] **Step 3: Verify the version gate**

Run: `node --import tsx --test tools/zettel-cli/test/version.test.ts` → 15 pass.

- [ ] **Step 4: Commit**

```bash
git add docs/superpowers/specs/2026-09-07-zoom-shell.md tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md
git commit -m "docs: amend the zoom-shell level table, and release the sidebar as 0.88.0"
```

---

## Final verification

- [ ] `npx vitest run` → **1 fail** (`block-menu.test.ts:280`), no others
- [ ] `ZETTEL_NO_BROWSER=1 npx playwright test --project=newsprint tools/newsprint/e2e/shell-zoom-page.e2e.ts` → 8 pass
- [ ] `node --import tsx --test tools/butler/test/*.test.ts` → 232 pass
- [ ] `node --import tsx --test tools/zettel-cli/test/pack-install.test.ts` → 1 pass
- [ ] Typecheck the zoom files out of band (`.shell/**` is compiled by nothing — a known,
      unclosed hole; see the Z1 receipts):
      ```bash
      printf '{ "extends": "./tsconfig.json", "include": ["web/.shell/zoom/**/*.ts"] }\n' > tools/newsprint/tsconfig.zoomprobe.json
      npx tsc --noEmit -p tools/newsprint/tsconfig.zoomprobe.json 2>&1 | grep "zoom/" || echo "0 errors in .shell/zoom/**"
      rm tools/newsprint/tsconfig.zoomprobe.json
      ```
- [ ] Receipts: screenshots at 1440 open, 1440 collapsed, and 900 first-visit; the top bar
      compared to 1JE-0 **by number**; the reading column still `660px` in all three.
- [ ] **Merge is a named question.** Ask it in so many words; do not merge on your own judgement.
