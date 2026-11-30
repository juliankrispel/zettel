// @vitest-environment jsdom
import { test, expect, beforeAll, beforeEach, afterEach } from "vitest";
import { doc, marker, text, island, pid, tx, type Doc, type Transaction } from "@zettel/model";
import { project } from "@zettel/projection";
import { PROBE_TYPE, probeIsland, tableIsland, cellKey, builtinViewsForTest, registerBuiltinIslandsForTest } from "@zettel/test-islands";
import { render, islandRegions } from "./render.js";
import { mount, type MountHandle } from "./mount.js";
import type { IslandView, IslandViews, IslandRenderCtx } from "./islands/island-view.js";

// `ctx.slot(key, el)`: a view declares an editable region while it draws; the mount binds what
// was declared. The probe island has a model and a projection but no view anywhere, so every view
// below reaches the renderer only through `views`.

beforeAll(() => registerBuiltinIslandsForTest());

const P = pid("prb", 0);
const pZid = `${P.peer}:${P.counter}`;
const bodyKey = `${pZid}|body`;

const probeDoc = (): Doc =>
  doc(marker(pid("p", 0), "paragraph"), probeIsland(P, doc(marker(pid("bm", 0), "paragraph"), text(pid("bx", 0), "hi"))));

// An `<aside>` holding one `<div>`, the body slot painted into it and declared its region.
const asideView: IslandView = {
  render: (node, ctx) => {
    const aside = document.createElement("aside");
    aside.setAttribute("contenteditable", "false");
    const div = document.createElement("div");
    const map = ctx.newOffsetMap();
    for (const child of node.slots["body"]?.children ?? []) div.appendChild(ctx.renderBlock(child, map));
    ctx.slot("body", div);
    aside.appendChild(div);
    return aside;
  },
};
const views: IslandViews = { [PROBE_TYPE]: asideView };

let root: HTMLElement;
let handle: MountHandle | undefined;
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { handle?.destroy(); handle = undefined; root.remove(); });

const typeAtEnd = (host: HTMLElement, data: string): void => {
  const tn = host.querySelector("p")!.firstChild!;
  const range = document.createRange();
  range.setStart(tn, tn.textContent!.length);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  host.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true }));
};

test("declared region: render stamps the element editable and keyed `<islandZid>|<key>`, and records it against the island's element", () => {
  const d = probeDoc();
  const { root: out } = render(d, project(d), { views });
  const aside = out.querySelector<HTMLElement>("aside")!;
  const div = aside.querySelector<HTMLElement>("div")!;
  expect(div.getAttribute("contenteditable")).toBe("true");
  expect(div.getAttribute("data-z-slot")).toBe(bodyKey);
  expect(div.textContent).toBe("hi");
  expect(islandRegions(aside)).toEqual([{ slotId: "body", host: div }]);
});

test("bound region: the mount binds the declared element, and typing in it commits an op addressed to the island's slot", () => {
  const commits: Transaction[] = [];
  handle = mount(root, probeDoc(), { views });
  handle.onCommit((txn) => commits.push(txn));
  const div = root.querySelector<HTMLElement>("aside div")!;
  expect(handle.debugCell!(bodyKey)?.host).toBe(div);

  typeAtEnd(div, "X");

  expect(commits.flatMap((t) => t.ops).map((op) => op.path)).toEqual([[{ islandId: P, slotId: "body" }]]);
  expect(div.textContent).toBe("hiX");
  expect(handle.escapes()).toBe(0);
});

test("reused element: three commits in a row keep the same <aside>, and the third still lands in the bound region", () => {
  handle = mount(root, probeDoc(), { views });
  const aside = root.querySelector<HTMLElement>("aside")!;
  for (const ch of ["X", "Y", "Z"]) {
    typeAtEnd(root.querySelector<HTMLElement>("aside div")!, ch);
    expect(root.querySelector("aside")).toBe(aside);
  }
  expect(aside.querySelector("div")!.textContent).toBe("hiXYZ");
  expect(handle.debugCell!(bodyKey)?.host).toBe(aside.querySelector("div"));
});

test("nested: a figure in a table cell, resized by a path-addressed change, is redrawn with its regions recorded but never bound", () => {
  const T = pid("ntbl", 0), R = pid("nrow", 0), C = pid("ncol", 0), F = pid("nfig", 0);
  const fZid = `${F.peer}:${F.counter}`;
  const slotId = cellKey(R, C);
  const asset = `assets/${"a".repeat(64)}.png`;
  const caption = doc(marker(pid("ncapm", 0), "paragraph"), text(pid("ncapx", 0), "CAP"));
  const cell = doc(marker(pid("ncm", 0), "paragraph"), island(F, "figure", { asset }, { caption }));
  const d = doc(marker(pid("np", 0), "paragraph"), tableIsland(T, [R], [C], { [slotId]: cell }));
  handle = mount(root, d, { views: builtinViewsForTest });
  const before = root.querySelector<HTMLElement>(`figure[data-z-island="${fZid}"]`)!;
  expect(before).toBeTruthy();

  const resize: Transaction = tx({ origin: "remote", peer: "peer" }, {
    op: "island", islandId: F, path: [{ islandId: T, slotId }], change: { kind: "setWidth", width: 300, id: pid("peer", 7) },
  });
  expect(() => handle!.applyExternal(resize)).not.toThrow();

  const after = root.querySelector<HTMLElement>(`figure[data-z-island="${fZid}"]`)!;
  expect(after).not.toBe(before);
  expect(after.querySelector("img")!.style.width).toBe("300px");
  // Recorded on the nested figure's element, but the mount reads only top-level islands.
  const figcaption = after.querySelector<HTMLElement>("figcaption")!;
  expect(islandRegions(after)).toEqual([{ slotId: "caption", host: figcaption }]);
  expect(handle.debugCell!(`${fZid}|caption`)).toBeUndefined();
  expect(handle.debugCell!(`${T.peer}:${T.counter}|${slotId}`)).toBeDefined();
});

test("twice: a second ctx.slot with the same key replaces the first, and the mount binds the second element", () => {
  const twice: IslandView = {
    render: (_node, ctx) => {
      const aside = document.createElement("aside");
      aside.setAttribute("contenteditable", "false");
      const a = document.createElement("div");
      a.className = "a";
      const b = document.createElement("div");
      b.className = "b";
      aside.append(a, b);
      ctx.slot("body", a);
      ctx.slot("body", b);
      return aside;
    },
  };
  handle = mount(root, probeDoc(), { views: { [PROBE_TYPE]: twice } });
  const aside = root.querySelector<HTMLElement>("aside")!;
  const b = aside.querySelector<HTMLElement>(".b")!;
  expect(islandRegions(aside)).toEqual([{ slotId: "body", host: b }]);
  expect(handle.debugCell!(bodyKey)?.host).toBe(b);
  // The replaced element stops being an editable region: it carries neither attribute.
  const a = aside.querySelector<HTMLElement>(".a")!;
  expect(a.hasAttribute("contenteditable")).toBe(false);
  expect(a.hasAttribute("data-z-slot")).toBe(false);
  expect(b.getAttribute("data-z-slot")).toBe(bodyKey);
});

test("late: a ctx.slot call after render has returned is ignored -- no attributes, no recorded region", () => {
  let kept: IslandRenderCtx | undefined;
  const keeper: IslandView = {
    render: (_node, ctx) => {
      kept = ctx;
      const aside = document.createElement("aside");
      aside.setAttribute("contenteditable", "false");
      return aside;
    },
  };
  const d = probeDoc();
  const { root: out } = render(d, project(d), { views: { [PROBE_TYPE]: keeper } });
  const shell = out.querySelector<HTMLElement>("aside")!;
  const el = document.createElement("div");
  shell.appendChild(el);
  kept!.slot("late", el);
  expect(el.hasAttribute("contenteditable")).toBe(false);
  expect(el.hasAttribute("data-z-slot")).toBe(false);
  expect(islandRegions(shell).map((r) => r.host)).not.toContain(el);
});

test("outside: an element declared but never attached to the island's element gets no binding, and nothing throws", () => {
  let detached: HTMLElement | undefined;
  const outside: IslandView = {
    render: (_node, ctx) => {
      const aside = document.createElement("aside");
      aside.setAttribute("contenteditable", "false");
      detached = document.createElement("div");
      ctx.slot("body", detached);
      return aside;
    },
  };
  expect(() => { handle = mount(root, probeDoc(), { views: { [PROBE_TYPE]: outside } }); }).not.toThrow();
  expect(handle!.debugCell!(bodyKey)).toBeUndefined();
  // Never bound, not bound-then-dropped: a binding's first reconcile would have painted the body into it.
  expect(detached!.childNodes.length).toBe(0);
});
