// @vitest-environment jsdom
// tools/newsprint/web/marginalia-active-anchor.test.ts
//
// FINDING 3 (final whole-branch review, M2). Spec §5 (D1) says "the open thread's anchor stays
// highlighted in the column so the connection survives the rail's disappearance" -- but
// `decorationsFor` (threads.ts) took no active handle and `newsprint.css` had no active variant:
// the open thread's anchor looked exactly like every other. This proves the fix: opening a
// thread marks its own anchor span with `THREAD_ACTIVE_CLASS`, opening a DIFFERENT thread moves
// the mark rather than accumulating it, and no thread active means no span carries it.
//
// Implemented as DIRECT DOM class toggling in `renderMarginalia` (marginalia.ts), not by
// threading the active handle through `decorationsFor` into `createEditor`'s `decorations`
// option -- that provider only re-runs on an actual edit/dispatch/applyExternal (view-dom's
// `project()` pass), so a decorations-based highlight would stay stale until the reader's next
// keystroke, since opening a thread from the rail dispatches nothing. Direct class toggling
// rides the SAME paint() cadence the rail already repaints on, and touches no core package.
import { test, expect } from "vitest";
import { doc, marker, pid, text, serialize } from "@zettel/model";
import { Client } from "../../collab-proto/src/client-core.ts";
import { selectorFor, THREAD_ACTIVE_CLASS } from "./thread-class.ts";
import { mountConversation } from "./boot.ts";

const PROSE = "Zettel is a rich text editing framework that is different.";

const twoThreads = () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const first = c.comment(1 + PROSE.indexOf("rich"), 1 + PROSE.indexOf("rich") + 4, 1_785_000_000_000).handle;
  const second = c.comment(1, 7, 1_785_000_000_001).handle;
  return { c, first, second };
};

const mountedPair = (): { editorHost: HTMLElement; railEl: HTMLElement } => {
  const editorHost = document.createElement("div");
  const railEl = document.createElement("aside");
  document.body.append(editorHost, railEl);
  return { editorHost, railEl };
};

test("no thread is active on mount: nothing carries the active class", () => {
  const { c } = twoThreads();
  const { editorHost, railEl } = mountedPair();
  const ed = mountConversation({ agent: "julian", doc: c.doc, editorHost, railEl });
  try {
    expect(editorHost.querySelectorAll(`.${THREAD_ACTIVE_CLASS}`).length).toBe(0);
  } finally {
    ed.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

test("opening a thread marks its own anchor span with the active class", () => {
  const { c, first } = twoThreads();
  const { editorHost, railEl } = mountedPair();
  const ed = mountConversation({ agent: "julian", doc: c.doc, editorHost, railEl });
  try {
    const cardFor = (h: string) => railEl.querySelector<HTMLElement>(`.rail-card[data-thread="${h}"]`)!;
    cardFor(first).click();

    const activeEls = [...editorHost.querySelectorAll(`.${THREAD_ACTIVE_CLASS}`)];
    expect(activeEls.length, "the opened thread's own anchor carries the active class").toBeGreaterThan(0);
    for (const el of activeEls) expect(el.matches(selectorFor(first))).toBe(true);
    expect(cardFor(first).classList.contains("is-active"), "the matching rail card carries the same active state").toBe(true);
    expect(cardFor(first).getAttribute("aria-current")).toBe("true");
  } finally {
    ed.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

test("opening a different thread MOVES the active class, never accumulates it", () => {
  const { c, first, second } = twoThreads();
  const { editorHost, railEl } = mountedPair();
  const ed = mountConversation({ agent: "julian", doc: c.doc, editorHost, railEl });
  try {
    const cardFor = (h: string) => railEl.querySelector<HTMLElement>(`.rail-card[data-thread="${h}"]`)!;
    cardFor(first).click();
    cardFor(second).click();

    const activeEls = [...editorHost.querySelectorAll(`.${THREAD_ACTIVE_CLASS}`)];
    expect(activeEls.length, "only the newly-opened thread's anchor is active").toBeGreaterThan(0);
    for (const el of activeEls) expect(el.matches(selectorFor(second)), "the FIRST thread's span must no longer carry the active class").toBe(true);
    expect(editorHost.querySelectorAll(`${selectorFor(first)}.${THREAD_ACTIVE_CLASS}`).length, "the previous active thread was cleared, not accumulated onto").toBe(0);
    expect(cardFor(first).classList.contains("is-active")).toBe(false);
    expect(cardFor(first).hasAttribute("aria-current")).toBe(false);
    expect(cardFor(second).classList.contains("is-active")).toBe(true);
  } finally {
    ed.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

test("the registered close path clears active state from both prose and rail", () => {
  const { c, first } = twoThreads();
  const { editorHost, railEl } = mountedPair();
  let closeThread: (() => void) | null = null;
  const ed = mountConversation({
    agent: "julian", doc: c.doc, editorHost, railEl,
    registerCloseThread: (close) => { closeThread = close; },
  });
  try {
    const card = () => railEl.querySelector<HTMLElement>(`.rail-card[data-thread="${first}"]`)!;
    card().click();
    expect(card().classList.contains("is-active")).toBe(true);
    expect(editorHost.querySelectorAll(`.${THREAD_ACTIVE_CLASS}`).length).toBeGreaterThan(0);

    closeThread!();

    expect(card().classList.contains("is-active")).toBe(false);
    expect(card().hasAttribute("aria-current")).toBe(false);
    expect(editorHost.querySelectorAll(`.${THREAD_ACTIVE_CLASS}`)).toHaveLength(0);
  } finally {
    ed.destroy();
    editorHost.remove();
    railEl.remove();
  }
});
