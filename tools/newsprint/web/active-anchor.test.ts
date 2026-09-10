// @vitest-environment jsdom
// tools/newsprint/web/active-anchor.test.ts
//
// FINDING 3 (final whole-branch review, M2). The spec said "the open thread's anchor stays
// highlighted in the column so the connection survives the rail's disappearance" -- but
// `decorationsFor` (threads.ts) took no active handle and `newsprint.css` had no active variant,
// so the open thread's anchor looked exactly like every other one. This proves the fix: opening
// a thread marks its own anchor span with `THREAD_ACTIVE_CLASS`, opening a DIFFERENT thread moves
// the mark rather than accumulating it, and no thread active means no span carries it.
//
// THE RAIL'S DISAPPEARANCE STOPPED BEING HYPOTHETICAL. This file was
// `marginalia-active-anchor.test.ts`, and it drove every case by clicking a rail card and
// asserting on both the prose and the card. The rail is gone; the decoration is not, and the
// sentence it was written to satisfy is the reason why -- the anchor is IN the document, which is
// where a thread actually lives, so it is what still says which prose is under discussion once
// the column beside it has been deleted. The cases are unchanged. What drives them is
// `registerOpenThread`, which is the function the card was calling all along.
//
// Implemented as DIRECT DOM class toggling (`decorateActiveAnchor`, thread-class.ts), not by
// threading the active handle through `decorationsFor` into `createEditor`'s `decorations`
// option -- that provider only re-runs on an actual edit/dispatch/applyExternal (view-dom's
// `project()` pass), so a decorations-based highlight would stay stale until the reader's next
// keystroke, since opening a thread dispatches nothing. Direct class toggling rides the SAME
// paint() cadence, and touches no core package.
import { test, expect } from "vitest";
import { doc, marker, pid, text, serialize } from "@zettel/model";
import { Client } from "@zettel/collaboration";
import { selectorFor, THREAD_ACTIVE_CLASS } from "./thread-class.ts";
import { mountConversation } from "./boot.ts";

const PROSE = "Zettel is a rich text editing framework that is different.";

const twoThreads = () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const first = c.comment(1 + PROSE.indexOf("rich"), 1 + PROSE.indexOf("rich") + 4, "test", 1_785_000_000_000).handle;
  const second = c.comment(1, 7, "test", 1_785_000_000_001).handle;
  return { c, first, second };
};

/** The assembly, plus the two doors the Comments root and the inline anchors both go through. */
const mounted = (over: {
  readonly onOpen?: (handle: string) => void;
  readonly activeAnchor?: boolean;
} = {}) => {
  const editorHost = document.createElement("div");
  document.body.append(editorHost);
  let openThread: ((handle: string) => void) | null = null;
  let closeThread: (() => void) | null = null;
  const { c, first, second } = twoThreads();
  const ed = mountConversation({
    agent: "julian",
    doc: c.doc,
    editorHost,
    registerOpenThread: (open) => { openThread = open; },
    registerCloseThread: (close) => { closeThread = close; },
    ...(over.onOpen === undefined ? {} : { onOpen: over.onOpen }),
    ...(over.activeAnchor === undefined ? {} : { activeAnchor: over.activeAnchor }),
  });
  const active = () => [...editorHost.querySelectorAll(`.${THREAD_ACTIVE_CLASS}`)];
  /** Click a thread's anchor in the prose, the way a reader does. */
  const clickAnchor = (handle: string): void => {
    const anchor = editorHost.querySelector(selectorFor(handle));
    if (anchor === null) throw new Error(`no anchor in the prose for ${handle}`);
    anchor.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  };
  return {
    ed, editorHost, first, second, active, clickAnchor,
    open: (handle: string) => openThread!(handle),
    close: () => closeThread!(),
    teardown: () => { ed.destroy(); editorHost.remove(); },
  };
};

test("no thread is active on mount: nothing carries the active class", () => {
  const m = mounted();
  try {
    expect(m.active()).toHaveLength(0);
  } finally {
    m.teardown();
  }
});

test("opening a thread marks its own anchor span with the active class", () => {
  const m = mounted();
  try {
    m.open(m.first);
    const marked = m.active();
    expect(marked.length).toBeGreaterThan(0);
    // Its OWN span, not merely some span: every marked element must belong to this thread.
    for (const el of marked) expect(el.matches(selectorFor(m.first))).toBe(true);
  } finally {
    m.teardown();
  }
});

test("opening a different thread MOVES the active class, never accumulates it", () => {
  const m = mounted();
  try {
    m.open(m.first);
    m.open(m.second);
    const marked = m.active();
    expect(marked.length).toBeGreaterThan(0);
    // TWO LIT ANCHORS IS A LIE about which thread is open, and an add-only decoration produces
    // exactly that. Asserted over every marked span rather than by counting one.
    for (const el of marked) expect(el.matches(selectorFor(m.second))).toBe(true);
    expect(m.active().filter((el) => el.matches(selectorFor(m.first)))).toHaveLength(0);
  } finally {
    m.teardown();
  }
});

test("the registered close path clears the active state from the prose", () => {
  const m = mounted();
  try {
    m.open(m.first);
    expect(m.active().length).toBeGreaterThan(0);

    m.close();

    // The rail half of this assertion retired with the rail's cards. The prose half is the half
    // that mattered: it is the one the reader is looking at.
    expect(m.active()).toHaveLength(0);
  } finally {
    m.teardown();
  }
});

test("opening a thread tells the caller, so one path serves every opener", () => {
  // `registerOpenThread` exists because `activeHandle` lives inside the mount's closure: a caller
  // that set only its OWN idea of the open thread got the pane but not the anchor decoration -- a
  // half-opened thread, which reads as a bug. Every opener (a Comments row, a Notifications row,
  // an inline anchor) comes through here, so they cannot disagree.
  const opened: string[] = [];
  const m = mounted({ onOpen: (handle) => opened.push(handle) });
  try {
    m.open(m.first);
    expect(opened).toEqual([m.first]);
    expect(m.active().length).toBeGreaterThan(0);
  } finally {
    m.teardown();
  }
});

// THE SURFACE OPT-OUT (defect found by looking at the live reading page, 2026-09-09).
//
// Board PK-0 rules what this wash MEANS: "the thread's card is open, hovered, or focused in the
// margin". The zoom page has no margin and no cards, so on that surface the wash asserts something
// with no referent. It could never fire there before 0.91.0 -- a click on marked text zoomed away
// in the same tick, hiding the washed anchor before the frame painted -- so making marks editable
// did not add a listener, it made an old one visible.
//
// THE OPT-OUT IS AT THE ATTACH SITE and defaults to ON, so the classic page is untouched by
// construction: `undefined` behaves exactly like `true`, which is every test above this line,
// unchanged and still passing with no override. Same shape as `mountShellLinks`'s `anchorPreview`.
test("a click on an anchor lights it: the classic default, with no option passed", () => {
  const m = mounted();
  try {
    m.clickAnchor(m.first);
    const marked = m.active();
    expect(marked.length, "the classic shell still lights the anchor it was clicked on")
      .toBeGreaterThan(0);
    for (const el of marked) expect(el.matches(selectorFor(m.first))).toBe(true);
  } finally {
    m.teardown();
  }
});

test("activeAnchor: false leaves a clicked anchor unwashed -- no listener is even attached", () => {
  const m = mounted({ activeAnchor: false });
  try {
    m.clickAnchor(m.first);
    expect(m.active(), "a surface with no cards must not claim a card is open").toHaveLength(0);
  } finally {
    m.teardown();
  }
});

// THE OTHER DOOR INTO THE SAME STATE. `registerOpenThread` sets `activeHandle` without going
// through the click listener at all, so an opt-out that only skipped the listener would still
// wash the prose for any caller that registered an opener. The zoom page registers none today --
// which is exactly why this would go unnoticed until one did.
test("activeAnchor: false paints nothing even when a thread is opened through the registered door", () => {
  const m = mounted({ activeAnchor: false });
  try {
    m.open(m.first);
    expect(m.active()).toHaveLength(0);
  } finally {
    m.teardown();
  }
});
