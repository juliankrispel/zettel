// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, island, pid, tx, setIslandAttr, materialize, docAtPath, spliceAt, positionCount, defineIsland, type Doc, type IslandDef, type Transaction } from "@zettel/model";
import { project } from "@zettel/projection";
import { probeDefinition, probeIsland, tableIsland, cellKey, builtinIslandsForTest, testSchema } from "@zettel/test-islands";
import { render, islandRegions } from "./render.js";
import { mount, type MountHandle } from "./mount.js";
import type { Island, IslandView, IslandRenderCtx } from "./islands/island-view.js";

// `ctx.slot(key, el)`: a view declares an editable region while it draws; the mount binds what
// was declared. The probe island has a definition but no view anywhere, so every view below
// reaches the renderer only through `islands`.

const P = pid("prb", 0);
const pZid = `${P.peer}:${P.counter}`;
const bodyKey = `${pZid}|body`;

const probeDoc = (): Doc =>
  doc(marker(pid("p", 0), "paragraph"), probeIsland(P, doc(marker(pid("bm", 0), "paragraph"), text(pid("bx", 0), "hi"))));

// An `<aside>` holding one `<div>`, the body slot painted into it and declared its region.
const asideView: IslandView = {
  render: (_node, ctx) => {
    const aside = document.createElement("aside");
    aside.setAttribute("contenteditable", "false");
    const div = document.createElement("div");
    ctx.slot("body", div);
    aside.appendChild(div);
    return aside;
  },
};
// The probe drawn by `view`.
const probe = (view: IslandView): Island[] => [{ definition: probeDefinition, view }];
const islands = probe(asideView);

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
  const { root: out } = render(project(d), { islands });
  const aside = out.querySelector<HTMLElement>("aside")!;
  const div = aside.querySelector<HTMLElement>("div")!;
  expect(div.getAttribute("contenteditable")).toBe("true");
  expect(div.getAttribute("data-z-slot")).toBe(bodyKey);
  expect(div.textContent).toBe("hi");
  expect(islandRegions(aside)).toEqual([{ slotId: "body", host: div }]);
});

test("bound region: the mount binds the declared element, and typing in it commits an op addressed to the island's slot", () => {
  const commits: Transaction[] = [];
  handle = mount(root, probeDoc(), { islands, schema: testSchema });
  handle.onCommit((txn) => commits.push(txn));
  const div = root.querySelector<HTMLElement>("aside div")!;
  expect(handle.debugCell!(bodyKey)?.host).toBe(div);

  typeAtEnd(div, "X");

  expect(commits.flatMap((t) => t.ops).map((op) => op.path)).toEqual([[{ islandId: P, slotId: "body" }]]);
  expect(div.textContent).toBe("hiX");
  expect(handle.escapes()).toBe(0);
});

test("reused element: three commits in a row keep the same <aside>, and the third still lands in the bound region", () => {
  handle = mount(root, probeDoc(), { islands, schema: testSchema });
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
  handle = mount(root, d, { islands: builtinIslandsForTest, schema: testSchema });
  const before = root.querySelector<HTMLElement>(`figure[data-z-island="${fZid}"]`)!;
  expect(before).toBeTruthy();

  const resize: Transaction = tx({ origin: "remote", peer: "peer" }, setIslandAttr(F, "width", 300, pid("peer", 7), [{ islandId: T, slotId }]));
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
  handle = mount(root, probeDoc(), { islands: probe(twice), schema: testSchema });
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
  const { root: out } = render(project(d), { islands: probe(keeper) });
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
  expect(() => { handle = mount(root, probeDoc(), { islands: probe(outside), schema: testSchema }); }).not.toThrow();
  expect(handle!.debugCell!(bodyKey)).toBeUndefined();
  expect(islandRegions(root.querySelector<HTMLElement>("aside")!).map((r) => r.host)).toEqual([detached]);
});

const twoParagraphs = (): Doc =>
  doc(marker(pid("bm", 0), "paragraph"), text(pid("bx", 0), "one"), marker(pid("bm", 1), "paragraph"), text(pid("bx", 1), "two"));
const probeWith = (body: Doc): Doc => doc(marker(pid("p", 0), "paragraph"), probeIsland(P, body));
const only = (key: string, opts?: { editable?: boolean }, definition: IslandDef = probeDefinition): Island => ({
  definition,
  view: {
    render: (_node, ctx) => {
      const el = document.createElement("div");
      ctx.slot(key, el, opts);
      const shell = document.createElement("aside");
      shell.appendChild(el);
      return shell;
    },
  },
});

test("ctx.slot paints the slot: a view that only declares a region gets the slot's blocks inside it", () => {
  const d = probeWith(twoParagraphs());
  const { root: out } = render(project(d), { islands: [only("body")] });
  const el = out.querySelector<HTMLElement>("aside > div")!;
  expect([...el.children].map((c) => c.textContent)).toEqual(["one", "two"]);
});

test("ctx.slot with editable:false paints without declaring a region", () => {
  const d = probeWith(twoParagraphs());
  const { root: out } = render(project(d), { islands: [only("body", { editable: false })] });
  const el = out.querySelector<HTMLElement>("aside > div")!;
  expect(el.textContent).toBe("onetwo");
  expect(el.getAttribute("contenteditable")).toBe("false");
  expect(el.hasAttribute("data-z-slot")).toBe(false);
  expect(islandRegions(out.querySelector<HTMLElement>("aside")!)).toEqual([]);

  handle = mount(root, d, { islands: [only("body", { editable: false })], schema: testSchema });
  expect(handle.debugCell!(bodyKey)).toBeUndefined();
  const commits: Transaction[] = [];
  handle.onCommit((t) => commits.push(t));
  typeAtEnd(root.querySelector<HTMLElement>("aside > div")!, "X");
  expect(commits.flatMap((t) => t.ops).filter((op) => op.path !== undefined)).toEqual([]);
  expect(root.querySelector("aside > div")!.textContent).toBe("onetwo");
});

test("a slot that is not stored paints nothing without a mount, and shows one empty block under a mount", () => {
  const d = probeDoc();
  const { root: out } = render(project(d), { islands: [only("other")] });
  expect(out.querySelector("aside > div")!.childNodes.length).toBe(0);

  handle = mount(root, d, { islands: [only("other")], schema: testSchema });
  const region = root.querySelector<HTMLElement>("aside > div")!;
  expect(region.children.length).toBe(1);
  expect(region.firstElementChild!.textContent).toBe("");
  region.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
  const live = root.querySelector<HTMLElement>("aside > div")!;
  const range = document.createRange();
  range.setStart(live.querySelector("p")!, 0);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  live.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "Z", cancelable: true, bubbles: true }));
  expect(materialize(docAtPath(handle.getDoc(), [{ islandId: P, slotId: "other" }]))).toContain("Z");
});

test("a slot keyed __proto__ is painted when stored and empty when not", () => {
  const body = doc(marker(pid("pm", 0), "paragraph"), text(pid("px", 0), "proto"));
  // Slots are projected by their own keys only.
  const islands = [only("__proto__", undefined, defineIsland("bare"))];
  const withProto = doc(marker(pid("p", 0), "paragraph"),
    island(P, "bare", {}, Object.defineProperty({}, "__proto__", { value: body, enumerable: true })));
  const a = render(project(withProto), { islands });
  expect(a.root.querySelector("aside > div")!.textContent).toBe("proto");
  const without = doc(marker(pid("p", 0), "paragraph"), island(P, "bare", {}, {}));
  const b = render(project(without), { islands });
  expect(b.root.querySelector("aside > div")!.childNodes.length).toBe(0);
});

test("a second ctx.slot with the same key clears what the first painted", () => {
  let first: HTMLElement | undefined;
  const view: IslandView = {
    render: (_node, ctx) => {
      const aside = document.createElement("aside");
      first = document.createElement("div");
      const second = document.createElement("div");
      aside.append(first, second);
      ctx.slot("body", first);
      ctx.slot("body", second);
      return aside;
    },
  };
  const d = probeDoc();
  render(project(d), { islands: probe(view) });
  expect(first!.childNodes.length).toBe(0);
  expect(first!.hasAttribute("contenteditable")).toBe(false);
  expect(first!.hasAttribute("data-z-slot")).toBe(false);
});

test("a second ctx.slot on the same element with editable:false leaves no region stamp on it", () => {
  let el: HTMLElement | undefined;
  const view: IslandView = {
    render: (_node, ctx) => {
      const aside = document.createElement("aside");
      el = document.createElement("div");
      aside.appendChild(el);
      ctx.slot("body", el);
      ctx.slot("body", el, { editable: false });
      return aside;
    },
  };
  const d = probeDoc();
  const { root: out } = render(project(d), { islands: probe(view) });
  expect(el!.hasAttribute("data-z-slot")).toBe(false);
  expect(el!.getAttribute("contenteditable")).toBe("false");
  expect(el!.textContent).toBe("hi");
  expect(islandRegions(out.querySelector<HTMLElement>("aside")!)).toEqual([]);
});

test("ctx.slot after render returned paints nothing", () => {
  let kept: IslandRenderCtx | undefined;
  const view: IslandView = { render: (_node, ctx) => { kept = ctx; return document.createElement("aside"); } };
  const d = probeDoc();
  render(project(d), { islands: probe(view) });
  const el = document.createElement("div");
  kept!.slot("body", el);
  expect(el.childNodes.length).toBe(0);
});

test("an island nested in a painted slot is drawn with the caller's islands", () => {
  const F = pid("nf", 0);
  const body = doc(marker(pid("nm", 0), "paragraph"), island(F, "figure", {}, { caption: doc(marker(pid("nc", 0), "paragraph"), text(pid("ncx", 0), "CAP")) }));
  const d = probeWith(body);
  const { root: out } = render(project(d), { islands: [...builtinIslandsForTest, only("body")] });
  expect(out.querySelector(`aside > div figure[data-z-island="${F.peer}:${F.counter}"]`)).not.toBeNull();
});

test("typing in a painted region does not rebuild the island", () => {
  handle = mount(root, probeDoc(), { islands, schema: testSchema });
  const before = root.querySelector<HTMLElement>("aside")!;
  const body = docAtPath(handle.getDoc(), [{ islandId: P, slotId: "body" }]);
  handle.dispatch(spliceAt(body, positionCount(body), 0, [text(pid("tx", 0), "Q")], undefined, [{ islandId: P, slotId: "body" }]));
  const after = root.querySelector<HTMLElement>("aside")!;
  expect(after === before).toBe(true);
  expect(after.querySelector("div")!.textContent).toBe("hiQ");
});
