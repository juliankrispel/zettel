// @vitest-environment jsdom
// tools/newsprint/web/marginalia-visible.test.ts
import { test, expect } from "vitest";
import { doc, marker, pid, text, serialize } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { Client } from "../../collab-proto/src/client-core.ts";
import { loadDoc } from "../../collab-proto/src/doc-dir.ts";
import { txnFromJson, txnOf } from "../../collab-proto/src/txn-io.ts";
import { selectorFor } from "./thread-class.ts";
// `mountConversation` (boot.ts) is the SAME assembly `main.ts` mounts with -- createEditor with
// `showBlock`/`decorations`, the rail's paint/subscribe wiring, and `registerCommentIsland()`
// (a module-top-level side effect of importing boot.ts itself, run before any test body below).
// Repointing these tests at it (rather than a hand-built `createEditor` call) is what makes them
// guard main.ts's own wiring: reverting any of the three things boot.ts owns must turn one of
// these red (round-1 review finding -- see the mutation results in task-4-report.md).
import { mountConversation } from "./boot.ts";
import { renderThreadUnread } from "./marginalia.ts";

// THE INVERSION OF marginalia-invisible.test.ts. That file gates the comment REGION staying
// out of the body text, and every one of its assertions still holds -- hiding the region is
// not the same claim as hiding the conversation. This gates the other half: an anchored
// thread is VISIBLE in the reading column, and addressable by its own handle.
const PROSE = "Zettel is a rich text editing framework that is different.";

const commented = () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1 + PROSE.indexOf("rich"), 1 + PROSE.indexOf("rich") + 4, 1_785_000_000_000);
  c.replyMarkdown(handle, "a reply from a summoned agent", 1_785_000_000_001);
  return { c, handle };
};

// Every test below mounts two elements -- an editor host and a rail -- exactly as index.html
// ships them (siblings, never nested), and tears both down in `finally`.
const mountedPair = (): { editorHost: HTMLElement; railEl: HTMLElement } => {
  const editorHost = document.createElement("div");
  const railEl = document.createElement("aside");
  document.body.append(editorHost, railEl);
  return { editorHost, railEl };
};

test("an anchored thread paints a span carrying its own handle", () => {
  const { c, handle } = commented();
  const { editorHost, railEl } = mountedPair();
  const ed = mountConversation({ agent: "julian", doc: c.doc, editorHost, railEl });
  try {
    const painted = editorHost.querySelectorAll(selectorFor(handle));
    expect(painted.length, "the thread's anchor is painted and addressable").toBeGreaterThan(0);
    expect([...painted].map((e) => e.textContent).join("")).toBe("rich");
    // The hiding gates' own claims, restated here so this file cannot drift from them.
    expect(editorHost.textContent).toBe(PROSE);
    expect(editorHost.textContent).not.toContain("￼");
  } finally {
    ed.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

test("the rich record keeps its native document structure for assistive technology", () => {
  const { c } = commented();
  const { editorHost, railEl } = mountedPair();
  const ed = mountConversation({ agent: "julian", doc: c.doc, editorHost, railEl });
  try {
    expect(editorHost.getAttribute("contenteditable")).toBe("true");
    expect(editorHost.getAttribute("aria-label")).toBe("Record body");
    expect(editorHost.getAttribute("role")).toBeNull();
    expect(editorHost.getAttribute("aria-multiline")).toBeNull();
    expect(editorHost.querySelector("p")).not.toBeNull();
  } finally {
    ed.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

// THE REGISTRATION GATE (found between tasks, brief predates it). `applyOp` (packages/model/
// src/ops.ts:65) silently no-ops an `op:"island"` change when no model facet is registered for
// the island's type -- `if (!facet) return doc;`. Loading a record REPLAYS every txn through
// that same reducer, so a thread resolved in the past reads back UNRESOLVED unless
// `registerCommentIsland()` has run in THIS process before the replay runs. This test mounts
// the re-derived doc through `mountConversation` itself (not just `readThreads` on a raw
// `loadDoc` result) so it exercises boot.ts's own registration line, not an independent one --
// deleting that line from boot.ts is mutation 2 in task-4-report.md, and this is the test that
// must go red for it.
test("a thread resolved in the past reads resolved when re-derived from txn FILES and mounted for real", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1 + PROSE.indexOf("rich"), 1 + PROSE.indexOf("rich") + 4, 1_785_000_000_000);
  c.resolve(handle, 1_785_000_000_002);

  // Re-derive the doc from the append-only FILES, exactly as a reload/replay does -- never from
  // `c.doc`, the in-memory client's own live object.
  const rederived = loadDoc(base, c.files());
  const { editorHost, railEl } = mountedPair();
  const ed = mountConversation({ agent: "julian", doc: rederived, editorHost, railEl });
  try {
    const thread = readThreads(ed.doc).find((t) => t.handle === handle);
    expect(thread, "the thread survives replay").toBeDefined();
    expect(thread!.resolved, "a resolve op applied during replay must not be silently dropped").toBe(true);
    // The rail agrees: a resolved thread is behind the group line, never painted as open.
    expect(railEl.querySelectorAll(":scope > .rail-card").length, "not painted as an open indicator").toBe(0);
    expect(railEl.querySelector("details.rail-group summary")!.textContent).toBe("1 resolved · 0 orphaned");
  } finally {
    ed.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

test("open threads are indicators; resolved and orphaned are behind the group line", () => {
  const { c, handle } = commented();
  const second = c.comment(1, 7, 1_785_000_000_002).handle;
  c.resolve(second, 1_785_000_000_003);
  const { editorHost, railEl } = mountedPair();
  const opened: string[] = [];
  const ed = mountConversation({ agent: "julian", doc: c.doc, editorHost, railEl, onOpen: (h) => opened.push(h) });
  try {
    expect(railEl.querySelectorAll(":scope > .rail-card").length, "one open indicator").toBe(1);
    const openIndicator = railEl.querySelector<HTMLElement>(":scope > .rail-card")!;
    expect(openIndicator.getAttribute("aria-label")).toMatch(/^Thread by .+, 1 reply$/);
    expect(openIndicator.dataset["replyCount"]).toBe("1");
    expect(openIndicator.textContent, "the rail indicator is metadata, not a duplicate quote").not.toContain("rich");
    const details = railEl.querySelector("details.rail-group")!;
    expect(details.querySelector("summary")!.textContent).toBe("1 resolved · 0 orphaned");
    // EVERY entry opens, exactly as any thread does -- the expansion is item 6's floor.
    (details.querySelector(".rail-card") as HTMLElement).click();
    expect(opened).toEqual([second]);
    openIndicator.click();
    expect(opened).toEqual([second, handle]);
  } finally {
    ed.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

test("a thread indicator shows its reader-local unread messages and clears precisely", () => {
  const { c, handle } = commented();
  const { editorHost, railEl } = mountedPair();
  const ed = mountConversation({ agent: "julian", doc: c.doc, editorHost, railEl });
  try {
    const card = railEl.querySelector<HTMLButtonElement>(`:scope > .rail-card[data-thread="${handle}"]`)!;
    const baseLabel = card.getAttribute("aria-label");

    renderThreadUnread(railEl, new Map([[handle, 2]]));
    expect(card.classList.contains("is-unread")).toBe(true);
    expect(card.dataset["unreadCount"]).toBe("2");
    expect(card.querySelector<HTMLElement>(".rail-unread")?.hidden).toBe(false);
    expect(card.querySelector(".rail-unread")?.textContent).toBe("2 new");
    expect(card.getAttribute("aria-label")).toBe(`${baseLabel}, 2 unread`);

    renderThreadUnread(railEl, new Map());
    expect(card.classList.contains("is-unread")).toBe(false);
    expect(card.dataset["unreadCount"]).toBeUndefined();
    expect(card.querySelector<HTMLElement>(".rail-unread")?.hidden).toBe(true);
    expect(card.querySelector(".rail-unread")?.textContent).toBe("");
    expect(card.getAttribute("aria-label")).toBe(baseLabel);
  } finally {
    ed.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

test("clicking the anchored text selects its thread without opening the pane", () => {
  const { c, handle } = commented();
  const { editorHost, railEl } = mountedPair();
  const opened: string[] = [];
  const ed = mountConversation({ agent: "julian", doc: c.doc, editorHost, railEl, onOpen: (h) => opened.push(h) });
  try {
    const anchor = editorHost.querySelector<HTMLElement>(selectorFor(handle))!;
    anchor.click();
    expect(opened).toEqual([]);
    expect(anchor.classList.contains("zthread-active")).toBe(true);
    railEl.querySelector<HTMLElement>(":scope > .rail-card")!.click();
    expect(opened).toEqual([handle]);
  } finally {
    ed.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

// THE SUBSCRIBE-WIRING GATE (round-1 review finding, mutation 3). A doc change that arrives
// through `Editor.applyExternal` -- a peer's txn landing, exactly as main.ts's own `refresh()`
// applies one -- must repaint the rail on its own, with nobody calling `paint()` by hand. If
// `mountConversation` stopped calling `editor.subscribe(paint)`, this is the test that would
// keep passing on the INITIAL paint (mount always paints once) and only die here, on the
// second one -- which is exactly the coverage gap the reviewer flagged.
test("a peer's resolve, applied externally, repaints the rail with no manual paint() call", () => {
  const { c, handle } = commented();
  const { editorHost, railEl } = mountedPair();
  const ed = mountConversation({ agent: "julian", doc: c.doc, editorHost, railEl });
  try {
    expect(railEl.querySelectorAll(":scope > .rail-card").length, "starts open").toBe(1);

    // `c` is a second, independent replica of the same record -- its own `resolve` is the
    // "peer" whose txn arrives over the wire, exactly as main.ts's `refresh()` decodes and
    // applies one via `editor.applyExternal(txnOf(txnFromJson(f.json)))`.
    const resolveFile = c.resolve(handle, 1_785_000_000_002);
    ed.applyExternal(txnOf(txnFromJson(resolveFile.json)));

    expect(railEl.querySelectorAll(":scope > .rail-card").length, "no longer an open indicator, with no paint() call in this test").toBe(0);
    expect(railEl.querySelector("details.rail-group summary")!.textContent).toBe("1 resolved · 0 orphaned");
  } finally {
    ed.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

test("a registered layout refresh remeasures anchors without changing the document", () => {
  const { c, handle } = commented();
  const { editorHost, railEl } = mountedPair();
  let refreshLayout: (() => void) | null = null;
  const ed = mountConversation({
    agent: "julian",
    doc: c.doc,
    editorHost,
    railEl,
    registerLayoutRefresh: (refresh) => { refreshLayout = refresh; },
  });
  try {
    const anchor = editorHost.querySelector<HTMLElement>(selectorFor(handle))!;
    let top = 40;
    anchor.getBoundingClientRect = () => ({
      x: 0, y: top, top, right: 100, bottom: top + 20, left: 0,
      width: 100, height: 20, toJSON: () => ({}),
    });

    refreshLayout!();
    const cardTop = (): string => railEl
      .querySelector<HTMLElement>(`:scope > .rail-card[data-thread="${handle}"]`)!.style.top;
    expect(cardTop()).toBe("40px");

    top = 140; // CSS reflow moved the same named anchor; the Doc did not change.
    refreshLayout!();
    expect(cardTop()).toBe("140px");
  } finally {
    ed.destroy();
    editorHost.remove();
    railEl.remove();
  }
});

// A CSS-only change must not reach `onRepaint`. main.ts's `onRepaint` runs `renderPane`, which
// rebuilds `.pane-head` wholesale -- and layout changes arrive on window resize, on zoom, and
// once per frame of a pane-resize drag. Routing them through the doc repaint seam replaces the
// pane control under the reader's finger, once per frame, and strands focus on <body>.
test("a layout refresh redraws the rail without firing the document repaint seam", () => {
  const { c } = commented();
  const { editorHost, railEl } = mountedPair();
  let refreshLayout: (() => void) | null = null;
  let repaints = 0;
  const ed = mountConversation({
    agent: "julian",
    doc: c.doc,
    editorHost,
    railEl,
    registerLayoutRefresh: (refresh) => { refreshLayout = refresh; },
    onRepaint: () => { repaints += 1; },
  });
  try {
    const atMount = repaints;
    expect(atMount, "fixture: mounting must exercise the repaint seam at least once").toBeGreaterThan(0);

    refreshLayout!();
    refreshLayout!();
    expect(repaints).toBe(atMount);
  } finally {
    ed.destroy();
    editorHost.remove();
    railEl.remove();
  }
});
