// @vitest-environment jsdom
import { test, expect, afterEach } from "vitest";
import {
  apply, createSchema, defineIsland, doc, docAtPath, indent, island, marker, offsetOf, pid, positionCount, revive, spliceAt, text, tx,
  type Doc, type Op, type PositionId,
} from "@zettel/model";
import { project } from "@zettel/test-islands/bound";
import { kitDefinitions } from "@zettel/test-islands";
import { render } from "./render.js";
import { reconcile } from "./reconcile.js";
import { mount, type MountHandle } from "./mount.js";
import type { Island, IslandRenderCtx, IslandView } from "./islands/island-view.js";

// `ctx.blocks(key)`: the ids of a stored slot's live blocks, in order. The island's element is
// rebuilt when an answer a draw got would now differ. A view reaches the island's slots only
// through the context.

const I = pid("isl", 0);
const iZid = `${I.peer}:${I.counter}`;
const path = (slotId: string) => [{ islandId: I, slotId }];
const para = (n: number, s?: string): Doc =>
  s === undefined ? doc(marker(pid("bm", n), "paragraph")) : doc(marker(pid("bm", n), "paragraph"), text(pid("bx", n), s));
const rows = (...ns: number[]): Doc => doc(...ns.map((n) => marker(pid("row", n), "paragraph")));
const withSlots = (slots: Record<string, Doc>, props: Record<string, unknown> = {}): Doc =>
  doc(marker(pid("p", 0), "paragraph"), island(I, "bare", props, slots));
const slotOf = (d: Doc, key: string): Doc => docAtPath(d, path(key));
let seat = 0;
const change = (d: Doc, op: Op): Doc => apply(d, tx({ peer: "a", origin: "test" }, op));
const addRow = (d: Doc, key: string, n: number): Op => {
  const s = slotOf(d, key);
  return spliceAt(s, positionCount(s), 0, [marker(pid("new", n), "paragraph")], undefined, path(key));
};
const ids = (list: readonly PositionId[]): string[] => list.map((id) => `${id.peer}:${id.counter}`);

const listView: IslandView = (_node, ctx) => {
  const shell = document.createElement("section");
  const ul = document.createElement("ul");
  for (const id of ctx.blocks("items")) {
    const li = document.createElement("li");
    li.setAttribute("data-id", ctx.zid(id));
    ul.appendChild(li);
  }
  const note = document.createElement("div");
  ctx.slot("note", note);
  shell.append(ul, note);
  return shell;
};
// The "bare" island drawn by `view`.
const bare = (view: IslandView): Island[] => [{ definition: defineIsland("bare", { props: { list: "boolean" } }), view }];
const islands = bare(listView);
const lis = (root: HTMLElement): string[] => [...root.querySelectorAll("li")].map((li) => li.getAttribute("data-id")!);
const shellOf = (root: HTMLElement): HTMLElement => root.querySelector<HTMLElement>(`[data-z-island="${iZid}"]`)!;
const drawn = (d: Doc): HTMLElement => render(project(d), { views: islands }).root;

let handle: MountHandle | undefined;
afterEach(() => { handle?.destroy(); handle = undefined; });

test("ctx.blocks returns the slot's live block ids in order", () => {
  const three = withSlots({ items: rows(0, 1, 2) });
  expect(lis(drawn(three))).toEqual(ids([pid("row", 0), pid("row", 1), pid("row", 2)]));

  const items = slotOf(three, "items");
  const gone = change(three, spliceAt(items, offsetOf(items, pid("row", 1))!, 1, undefined, undefined, path("items"), pid("a", ++seat)));
  expect(lis(drawn(gone))).toEqual(ids([pid("row", 0), pid("row", 2)]));

  const back = change(gone, revive(slotOf(gone, "items"), [pid("row", 1)], pid("a", ++seat), path("items")));
  expect(lis(drawn(back))).toEqual(ids([pid("row", 0), pid("row", 1), pid("row", 2)]));
});

test("ctx.blocks ignores text and nesting in the slot", () => {
  const three = withSlots({ items: rows(0, 1, 2) });
  const before = lis(drawn(three));
  const items = slotOf(three, "items");
  const typed = change(three, spliceAt(items, offsetOf(items, pid("row", 1))! + 1, 0, [text(pid("t", 0), "words")], undefined, path("items")));
  expect(lis(drawn(typed))).toEqual(before);
  const nested = change(typed, indent(slotOf(typed, "items"), pid("row", 2), pid("row", 1), pid("a", ++seat), path("items")));
  expect(lis(drawn(nested))).toEqual(before);
});

test("an empty stored slot answers [] and a slot that is not stored answers []", () => {
  expect(lis(drawn(withSlots({ items: doc() })))).toEqual([]);
  expect(lis(drawn(withSlots({ note: para(0, "n") })))).toEqual([]);
});

test("a slot keyed __proto__ answers its blocks when stored and [] when not", () => {
  const view = bare((_node, ctx) => {
    const ul = document.createElement("ul");
    for (const id of ctx.blocks("__proto__")) ul.appendChild(Object.assign(document.createElement("li"), { textContent: ctx.zid(id) }));
    return ul;
  });
  const stored = doc(marker(pid("p", 0), "paragraph"), island(I, "bare", {}, Object.defineProperty({}, "__proto__", { value: rows(0, 1), enumerable: true })));
  const none = doc(marker(pid("p", 0), "paragraph"), island(I, "bare", {}, {}));
  expect(render(project(stored), { views: view }).root.querySelectorAll("li").length).toBe(2);
  expect(render(project(none), { views: view }).root.querySelectorAll("li").length).toBe(0);
});

test("the island is rebuilt when a ctx.blocks answer changes, under reconcile and under a mount", () => {
  const d = withSlots({ items: rows(0, 1), note: para(5, "n"), extra: rows(7) });
  const { root } = render(project(d), { views: islands });
  const before = shellOf(root);
  const next = change(d, addRow(d, "items", 0));
  reconcile(root, project(next), undefined, { views: islands });
  const after = shellOf(root);
  expect(after === before, "a new element").toBe(false);
  expect(after.querySelectorAll("li").length).toBe(3);

  const host = document.createElement("div");
  document.body.appendChild(host);
  handle = mount(host, d, { views: islands, schema: createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [kitDefinitions, islands[0]!.definition] }) });
  const mounted = shellOf(host);
  handle.dispatch(addRow(handle.getDoc(), "items", 1));
  const remounted = shellOf(host);
  expect(remounted === mounted, "a new element").toBe(false);
  expect(remounted.querySelectorAll("li").length).toBe(3);
  host.remove();
});

test("the island is not rebuilt when a slot it did not ask about changes", () => {
  const d = withSlots({ items: rows(0, 1), note: para(5, "n"), extra: rows(7) });
  const { root } = render(project(d), { views: islands });
  const before = shellOf(root);

  const note = slotOf(d, "note");
  const typed = change(d, spliceAt(note, positionCount(note), 0, [text(pid("t", 1), "!")], undefined, path("note")));
  reconcile(root, project(typed), undefined, { views: islands });
  expect(shellOf(root) === before, "text in a slot it only painted").toBe(true);

  const grown = change(typed, addRow(typed, "extra", 2));
  reconcile(root, project(grown), undefined, { views: islands });
  expect(shellOf(root) === before, "a block in a slot it never read").toBe(true);
});

test("a slot is walked only when its document changed, not on every edit elsewhere in the island", () => {
  // Counts `store.runs` reads only while `on`, which is set around the renderer's own call:
  // `project()` walks slots too, and is excluded because its result is computed first.
  let on = false, walks = 0;
  const counted = (d: Doc): Doc => {
    const inner = d.store.runs.bind(d.store);
    return { ...d, store: { ...d.store, runs: () => { if (on) walks++; return inner(); } } };
  };
  const counting = (run: () => void): number => {
    on = true; walks = 0;
    try { run(); } finally { on = false; }
    return walks;
  };
  const reconciled = (tree: ReturnType<typeof project>, root: HTMLElement): number =>
    counting(() => reconcile(root, tree, undefined, { views: islands }));
  const d = withSlots({ items: counted(rows(0, 1)), note: para(5, "n") });
  const tree = project(d);
  let root!: HTMLElement;
  expect(counting(() => { root = render(tree, { views: islands }).root; }), "the draw walks items once").toBe(1);
  const before = shellOf(root);

  let cur = d;
  for (let n = 0; n < 3; n++) {
    const note = slotOf(cur, "note");
    cur = change(cur, spliceAt(note, positionCount(note), 0, [text(pid("t", 20 + n), "!")], undefined, path("note")));
    expect(reconciled(project(cur), root), "an edit in note").toBe(0);
  }
  expect(shellOf(root) === before).toBe(true);

  const swapped = withSlots({ items: counted(rows(0, 1)), note: slotOf(cur, "note") });
  expect(reconciled(project(swapped), root), "a different document object is walked once and compared by value").toBe(1);
  expect(shellOf(root) === before).toBe(true);

  const typedItems = counted(doc(marker(pid("row", 0), "paragraph"), text(pid("rt", 0), "x"), marker(pid("row", 1), "paragraph")));
  let typed = withSlots({ items: typedItems, note: slotOf(cur, "note") });
  expect(reconciled(project(typed), root), "text typed into a listed block: one walk").toBe(1);
  for (let n = 0; n < 2; n++) {
    const note = slotOf(typed, "note");
    typed = change(typed, spliceAt(note, positionCount(note), 0, [text(pid("t", 30 + n), "?")], undefined, path("note")));
    expect(reconciled(project(typed), root), "the same document again: no walk").toBe(0);
  }
  expect(shellOf(root) === before).toBe(true);
});

test("a ctx.blocks call after render returned answers [] and is not remembered", () => {
  let kept: IslandRenderCtx | undefined;
  const late = bare((_node, ctx) => { kept = ctx; return document.createElement("section"); });
  const d = withSlots({ items: rows(0, 1) });
  const { root } = render(project(d), { views: late });
  expect(kept!.blocks("items")).toEqual([]);
  const before = shellOf(root);
  reconcile(root, project(change(d, addRow(d, "items", 0))), undefined, { views: late });
  expect(shellOf(root) === before).toBe(true);
});

test("a view that starts asking is rebuilt for that key from then on", () => {
  const maybe = bare((node, ctx) => {
    if (node.props["list"] === true) ctx.blocks("items");
    return document.createElement("section");
  });
  const quiet = withSlots({ items: rows(0) }, { list: false });
  const { root } = render(project(quiet), { views: maybe });
  const asking = withSlots({ items: rows(0) }, { list: true });
  reconcile(root, project(asking), undefined, { views: maybe });
  const second = shellOf(root);
  reconcile(root, project(change(asking, addRow(asking, "items", 0))), undefined, { views: maybe });
  expect(shellOf(root) === second).toBe(false);
});

test("a view that stops asking is no longer rebuilt for that key", () => {
  const maybe = bare((node, ctx) => {
    const shell = document.createElement("section");
    shell.setAttribute("data-asked", String(node.props["list"] === true));
    if (node.props["list"] === true) ctx.blocks("items");
    return shell;
  });
  const asking = withSlots({ items: rows(0) }, { list: true });
  const { root } = render(project(asking), { views: maybe });
  const first = shellOf(root);
  reconcile(root, project(change(asking, addRow(asking, "items", 0))), undefined, { views: maybe });
  expect(shellOf(root) === first, "asked: a new block rebuilds").toBe(false);

  const quiet = withSlots({ items: rows(0) }, { list: false });
  reconcile(root, project(quiet), undefined, { views: maybe });
  const second = shellOf(root);
  expect(second.getAttribute("data-asked")).toBe("false");
  reconcile(root, project(change(quiet, addRow(quiet, "items", 1))), undefined, { views: maybe });
  expect(shellOf(root) === second, "no longer asked: a new block keeps it").toBe(true);
});
