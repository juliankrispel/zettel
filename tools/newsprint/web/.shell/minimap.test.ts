// @vitest-environment jsdom
import { Client } from "@zettel/collaboration";
import { doc, marker, pid, serialize, serializePositionId, text } from "@zettel/model";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { clusterDots, mountMinimap } from "./minimap.ts";
import * as margin from "./margin.ts";

const base = serialize(doc(
  marker(pid("seed", 0), "heading"), text(pid("seed", 1), "One"),
  marker(pid("seed", 4), "heading-2"), text(pid("seed", 5), "Two"),
  marker(pid("seed", 8), "heading-2"), text(pid("seed", 9), "Three"),
  marker(pid("seed", 14), "heading-2"), text(pid("seed", 15), "Four"),
));

let scrollY = 0;
let restoreClientHeight: (() => void) | undefined;
let restoreRect: (() => void) | undefined;

const rect = (top: number, height = 20, width = 100): DOMRect => ({
  x: 0, y: top, top, right: width, bottom: top + height, left: 0, width, height,
  toJSON: () => ({}),
});

const setup = (): void => {
  document.documentElement.innerHTML = `
    <body>
      <main id="document-region"><div id="editor"></div><aside id="margin"></aside></main>
      <aside id="minimap" hidden></aside>
    </body>`;
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, value: 1_000 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, value: 1_000 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 200 });
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => scrollY });
  Object.defineProperty(window, "requestAnimationFrame", { configurable: true, value: vi.fn(() => 1) });
  Object.defineProperty(window, "cancelAnimationFrame", { configurable: true, value: vi.fn() });
  Object.defineProperty(window, "scrollTo", {
    configurable: true,
    value: vi.fn((options: ScrollToOptions) => { scrollY = Number(options.top ?? 0); }),
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get() { return (this as HTMLElement).classList.contains("minimap-rail") ? 600 : 0; },
  });
  restoreClientHeight = () => {
    if (clientHeight === undefined) delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
    else Object.defineProperty(HTMLElement.prototype, "clientHeight", clientHeight);
  };
  const getRect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList.contains("minimap-rail")) return rect(0, 600, 44);
    if (this.classList.contains("minimap-viewport")) return rect(0, Number.parseFloat(this.style.height) || 120, 44);
    return rect(Number((this as HTMLElement).dataset["top"] ?? 0));
  };
  restoreRect = () => { HTMLElement.prototype.getBoundingClientRect = getRect; };
  scrollY = 0;
};

const addDocument = (threadTops: readonly number[] = []): void => {
  const editor = document.getElementById("editor")!;
  const rows = [
    ["h1", "seed:0", "One", 100, serializePositionId(pid("seed", 0))],
    ["h2", "seed:4", "Two", 300, serializePositionId(pid("seed", 4))],
    ["h2", "seed:8", "Three", 500, serializePositionId(pid("seed", 8))],
    ["h2", "seed:14", "Four", 700, serializePositionId(pid("seed", 14))],
  ] as const;
  for (const [tag, key, label, top, id] of rows) {
    const heading = document.createElement(tag);
    heading.dataset["z"] = key;
    heading.dataset["top"] = String(top);
    heading.id = id;
    heading.tabIndex = -1;
    heading.textContent = label;
    editor.append(heading);
  }
  threadTops.forEach((top, index) => {
    const anchor = document.createElement("span");
    anchor.className = `zthread zthread-${index + 1}.anVsaWFu`;
    anchor.dataset["threadCount"] = "1";
    anchor.dataset["threadTurn"] = index === 0 ? "yours" : "theirs";
    anchor.dataset["top"] = String(top);
    anchor.tabIndex = -1;
    editor.append(anchor);
  });
};

beforeEach(setup);
afterEach(() => {
  restoreClientHeight?.();
  restoreRect?.();
  document.documentElement.className = "";
  document.body.className = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("existing owed ticks and hover labels request composer focus without adding a surface", async () => {
  addDocument([200, 500]);
  const open = vi.spyOn(margin, "openMarginThreads").mockReturnValue(true);
  const minimap = await mountMinimap({ client: new Client("reader", base) }, {
    indexedDB: null, record: "/r", observe: () => () => {},
  });
  const tick = document.querySelector<HTMLElement>(".minimap-thread.is-yours")
    ?? document.querySelector<HTMLElement>(".minimap-thread")!;
  tick.click();
  expect(open).toHaveBeenLastCalledWith(["1.anVsaWFu"], true);
  tick.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
  const label = [...document.querySelectorAll<HTMLElement>(".minimap-panel-target")]
    .find((node) => node.textContent?.includes("waiting on you"))!;
  expect(label).toBeDefined();
  label.click();
  expect(open).toHaveBeenLastCalledWith(["1.anVsaWFu"], true);
  expect(document.querySelector<HTMLElement>(".minimap-panel")!.hidden).toBe(true);
  minimap!.destroy();
});

test("clusterDots transitively merges overlapping conversation glyphs", () => {
  expect(clusterDots([{ top: 0 }, { top: 7 }, { top: 14 }])).toEqual([
    { top: 7, items: [{ top: 0 }, { top: 7 }, { top: 14 }] },
  ]);
  expect(clusterDots([{ top: 0 }, { top: 9 }])).toHaveLength(2);
});

test("four headings replace the native scrollbar with one proportional, keyboard-operable rail", async () => {
  addDocument([305, 312]);
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, value: 200 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, value: 200 });
  const mounted = await mountMinimap({ client: new Client("reader", base) }, {
    document,
    indexedDB: null,
    record: "/r",
    observe: () => () => {},
  });

  const host = document.getElementById("minimap")!;
  const rail = host;
  expect(host.hidden).toBe(false);
  expect(document.documentElement.classList.contains("has-minimap")).toBe(true);
  expect(host.querySelectorAll(".minimap-layer")).toHaveLength(3);
  expect([...host.querySelectorAll<HTMLElement>(".minimap-heading")].map((el) => el.style.top))
    .toEqual(["300px", "600px", "600px", "600px"]);
  expect(host.querySelector<HTMLElement>(".minimap-viewport")!.hidden).toBe(true);
  expect(rail.getAttribute("aria-valuetext")).toBe("Entire document visible");

  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, value: 1_000 });
  Object.defineProperty(document.body, "scrollHeight", { configurable: true, value: 1_000 });
  mounted!.refresh();
  expect([...host.querySelectorAll<HTMLElement>(".minimap-heading")].map((el) => el.style.top))
    .toEqual(["60px", "180px", "300px", "420px"]);
  expect(host.querySelector<HTMLElement>(".minimap-viewport")!.hidden).toBe(false);
  expect(host.querySelector<HTMLElement>(".minimap-viewport")!.style.height).toBe("120px");
  expect(rail.getAttribute("aria-valuemax")).toBe("800");

  rail.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
  expect(scrollY).toBe(800);
  expect(host.classList.contains("is-scrolling")).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 170));
  expect(host.classList.contains("is-scrolling")).toBe(false);
  rail.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
  expect(scrollY).toBe(0);

  host.focus();
  host.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  const panel = host.querySelector<HTMLElement>(".minimap-panel")!;
  expect(panel.hidden).toBe(false);
  expect(document.activeElement).toBe(panel.querySelector(".minimap-panel-target"));
  (document.activeElement as HTMLElement).dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
  expect(panel.hidden).toBe(true);
  expect(panel.childElementCount).toBe(0);
  expect(document.activeElement).toBe(host);

  host.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
  const focusedLabel = document.activeElement?.textContent;
  mounted!.refresh();
  expect(panel.hidden).toBe(false);
  expect(document.activeElement?.textContent).toBe(focusedLabel);
  const scroller = panel.querySelector<HTMLElement>(".minimap-panel-scroll")!;
  Object.defineProperties(scroller, {
    clientHeight: { configurable: true, value: 100 },
    scrollHeight: { configurable: true, value: 300 },
    scrollTop: { configurable: true, value: 0, writable: true },
  });
  Object.defineProperty(scroller, "scrollBy", {
    configurable: true,
    value: ({ top = 0 }: ScrollToOptions) => {
      scroller.scrollTop = Math.max(0, Math.min(200, scroller.scrollTop + Number(top)));
      scroller.dispatchEvent(new Event("scroll"));
    },
  });
  scroller.dispatchEvent(new Event("scroll"));
  const earlier = panel.querySelector<HTMLButtonElement>(".minimap-panel-earlier")!;
  const later = panel.querySelector<HTMLButtonElement>(".minimap-panel-later")!;
  expect(earlier.hidden).toBe(true);
  expect(later.hidden).toBe(false);
  later.click();
  expect(earlier.hidden).toBe(false);
  panel.querySelector<HTMLElement>(".minimap-panel-target")!.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
  expect(panel.childElementCount).toBe(0);

  const cluster = host.querySelector<HTMLElement>(".minimap-thread.is-cluster")!;
  cluster.dispatchEvent(new Event("pointerover", { bubbles: true }));
  expect(host.querySelector(".minimap-panel")?.hasAttribute("hidden")).toBe(false);
  expect(host.querySelectorAll(".minimap-panel-target")).toHaveLength(2);
  const panelCopy = [
    host.querySelector(".minimap-panel")?.textContent,
    ...[...host.querySelectorAll("[aria-label]")].map((element) => element.getAttribute("aria-label")),
  ].join(" ");
  expect(panelCopy).toMatch(/Conversation on “[^”]+” — waiting on you/);
  expect(panelCopy).not.toMatch(/your turn|needs you|awaits/i);
  expect(document.body.classList.contains("is-minimap-hover")).toBe(true);
  host.dispatchEvent(new Event("pointerleave"));
  expect(document.body.classList.contains("is-minimap-hover")).toBe(false);

  document.querySelector("h2[data-z='seed:14']")!.remove();
  mounted!.refresh();
  expect(host.hidden).toBe(true);
  expect(document.documentElement.classList.contains("has-minimap")).toBe(false);
  mounted!.destroy();
});

test("three crowded conversations retain the anatomy's individual-dot spread", async () => {
  addDocument([305, 306, 307]);
  const mounted = await mountMinimap({ client: new Client("reader", base) }, {
    document,
    indexedDB: null,
    record: "/r",
    observe: () => () => {},
  });

  const spread = document.querySelector(".minimap-thread.is-cluster.is-spread")!;
  expect(spread.querySelectorAll(".minimap-thread-dot")).toHaveLength(3);
  mounted!.destroy();
});

test("peer ink dwells on a three-heading document without rendering the rail or later resurrecting", async () => {
  addDocument();
  let visibility: ((visible: boolean) => void) | undefined;
  const client = new Client("reader", base);
  const mounted = await mountMinimap({ client }, {
    document,
    indexedDB: null,
    record: "/r",
    dwellMs: 10,
    observe: (_element, callback) => { visibility = callback; return () => {}; },
    now: () => 1_000,
  });

  const peer = new Client("peer", base);
  const peerFile = peer.insertText(2, "x", "test/peer", 900);
  const fourth = document.querySelector<HTMLElement>("h2[data-z='seed:14']")!;
  fourth.remove();
  client.integrate([peerFile]);
  mounted!.refresh();
  expect(document.getElementById("minimap")!.hidden).toBe(true);
  expect(mounted!.changes().since.acts, "the shared changes state does not depend on rail visibility").toBe(1);
  expect(visibility, "the document-scoped dwell exists while the rail is gated").toBeTypeOf("function");

  visibility?.(true);
  await new Promise((resolve) => setTimeout(resolve, 15));
  expect(mounted!.readFiles.has(peerFile.name)).toBe(true);

  document.getElementById("editor")!.append(fourth);
  mounted!.refresh();
  expect(document.querySelectorAll(".minimap-tick"), "a fourth heading does not resurrect read ink").toHaveLength(0);
  expect(mounted!.changes().since.acts).toBe(0);

  client.insertText(2, "y", "test/self", 950);
  mounted!.refresh();
  expect(document.querySelectorAll(".minimap-tick"), "own ink does not add an unread mark").toHaveLength(0);
  expect(mounted!.changes().since.acts).toBe(0);
  mounted!.destroy();
});

test("each paint publishes visible anchor and block tops even while the minimap is hidden", async () => {
  addDocument([305]);
  document.querySelector("h2[data-z='seed:14']")!.remove();
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.dataset["top"] = "410";
  summary.textContent = "Folded passage";
  const hidden = document.createElement("p");
  hidden.id = "20.c2VlZA";
  hidden.dataset["z"] = "seed:20";
  hidden.dataset["top"] = "800";
  const foldedAnchor = document.createElement("span");
  foldedAnchor.className = "zthread zthread-2.anVsaWFu";
  foldedAnchor.dataset["threadCount"] = "1";
  foldedAnchor.dataset["top"] = "820";
  hidden.append(foldedAnchor);
  details.append(summary, hidden);
  document.getElementById("editor")!.append(details);
  const publishMargin = vi.fn();
  const mounted = await mountMinimap({ client: new Client("reader", base) }, {
    document,
    indexedDB: null,
    record: "/r",
    observe: () => () => {},
    publishMargin,
  });

  expect(document.getElementById("minimap")!.hidden).toBe(true);
  expect(publishMargin).toHaveBeenCalledOnce();
  expect(publishMargin.mock.calls[0]![0].threads).toEqual([
    { handle: "1.anVsaWFu", top: 305, resolvedByAncestor: false },
    { handle: "2.anVsaWFu", top: 410, resolvedByAncestor: true },
  ]);
  expect(publishMargin.mock.calls[0]![0].blocks).not.toContainEqual({ handle: hidden.id, top: 800 });

  details.open = true;
  mounted!.refresh();
  expect(publishMargin).toHaveBeenCalledTimes(2);
  expect(publishMargin.mock.calls[1]![0].threads).toContainEqual({
    handle: "2.anVsaWFu", top: 820, resolvedByAncestor: false,
  });
  mounted!.destroy();
});
