// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { applyOp, indent, marker, pid, positionCount, spliceAt, sumTree, text, turnInto, tx, type Doc, type MarkerRun, type Op, type Run } from "@zettel/model";
import { kit } from "@zettel/kit";
import { mount, projector, reconcile } from "@zettel/test-islands/bound";
import { redraw, type Drawn } from "./reconcile.js";
import { viewsByType } from "./render.js";

// `redraw` keeps a host's state between passes and redraws only the root children that changed.
// Gate 1 counts its work per typed key; gate 2 drives it through random edits beside a whole
// `reconcile` of a second root and checks, after every step, that the two DOMs agree and that the
// kept maps hold exactly the drawn blocks.

const byType = viewsByType(kit.views);
const paragraphs = (n: number, body = "abc"): Doc => {
  const runs: Run[] = [];
  for (let i = 0; i < n; i++) runs.push(marker(pid("a", i * 100), "paragraph"), text(pid("a", i * 100 + 1), body));
  return { store: sumTree(runs), markOps: [] };
};

afterEach(() => { vi.restoreAllMocks(); });

// Attribute reads stand for elements looked at: the whole pass reads each root child's data-z.
const attributeReads = (run: () => void): number => {
  const get = vi.spyOn(Element.prototype, "getAttribute");
  const has = vi.spyOn(Element.prototype, "hasAttribute");
  run();
  const reads = get.mock.calls.length + has.mock.calls.length;
  get.mockRestore();
  has.mockRestore();
  return reads;
};

const SIZES = [100, 1_000, 10_000] as const;

test("a typed key in the middle redraws a constant number of elements, at 100, 1,000 and 10,000 blocks", () => {
  const counts = SIZES.map((n) => {
    const p = projector();
    let d = paragraphs(n);
    const root = document.createElement("div");
    const kept = redraw(root, p.project(d), undefined, byType).drawn;
    const whole = document.createElement("div");
    const before = reconcile(whole, p.project(d)); // a second projector pass of the same doc: the same tree
    // A character inside the middle block's text. Its counter outranks every id in the document,
    // as a typed character's does, so it lands where it was typed.
    const at = 4 * (n >> 1) + 2;
    d = applyOp(d, spliceAt(d, at, 0, [text(pid("t", 1_000_000), "x")]));
    const tree = p.project(d);
    let next: Drawn | undefined;
    const incremental = attributeReads(() => { next = redraw(root, tree, kept, byType).drawn; });
    const control = attributeReads(() => { reconcile(whole, tree, before.nodeMap); });
    expect(root.children[n >> 1]!.textContent).toBe("axbc");
    expect(next!.offsetMap.blocks.size).toBe(n);
    return { incremental, control };
  });
  // The control (a whole pass) grows with the document, so the counter sees whole-document work.
  expect(counts[2]!.control).toBeGreaterThan(counts[0]!.control * 50);
  expect(counts.map((c) => c.incremental)).toEqual([counts[0]!.incremental, counts[0]!.incremental, counts[0]!.incremental]);
});

test("a block retyped mid-document into one root cannot hold is enclosed in place, before the blocks after it", () => {
  const p = projector();
  let d = paragraphs(5, "b".repeat(63)); // a leaf per block: the blocks after it keep their nodes
  const root = document.createElement("div");
  let drawn = redraw(root, p.project(d), undefined, byType).drawn;
  d = applyOp(d, turnInto(d, pid("a", 200), "list-item", pid("k", 1_000_000)));
  const tree = p.project(d);
  expect(tree.children[2]!.kind).toBe("shadow");
  drawn = redraw(root, tree, drawn, byType).drawn;
  const whole = document.createElement("div");
  reconcile(whole, tree);
  expect(root.innerHTML).toBe(whole.innerHTML);
  expectCardinality(root, drawn);
});

test.each([
  ["delivered to the observer", true],
  ["still pending at the next pass", false],
])("after the browser removes a block the model holds (records %s), the next pass draws everything and puts it back", async (_, delivered) => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  // Blocks a leaf long, so an edit to the first leaves the others' nodes as they were.
  const body = "b".repeat(63);
  const handle = mount(host, paragraphs(4, body), { peer: "user" });
  try {
    host.children[2]!.remove(); // not the last block, so the removal backstop stays out of it
    if (delivered) await Promise.resolve(); // the observer's callback
    const d = handle.getDoc();
    handle.applyExternal(tx({ origin: "remote", peer: "peer" }, spliceAt(d, 1, 0, [text(pid("peer", 1_000_000), "x")])));
    expect([...host.children].map((el) => el.textContent)).toEqual([`x${body}`, body, body, body]);
  } finally {
    handle.destroy();
    host.remove();
  }
});

// ── Gate 2: random edits, against a whole reconcile, with the kept maps' cardinality ──────────

// A seeded generator, so a failure names its seed.
const rng = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

const TYPES = ["paragraph", "heading", "list-item", "list", "blockquote"] as const;

const liveMarkers = (d: Doc): MarkerRun[] => [...d.store.runs()].filter((r): r is MarkerRun => r.kind === "marker" && !r.deleted);

// Every new id's counter outranks the document's, so an insert lands where it was aimed.
const randomOp = (d: Doc, r: () => number, step: number): Op => {
  const id = (p: string) => pid(`${p}${step}`, 1_000_000 + step);
  const n = positionCount(d);
  const at = Math.floor(r() * (n + 1));
  const roll = r();
  const markers = liveMarkers(d);
  const pick = (): MarkerRun => markers[Math.floor(r() * markers.length)]!;
  if (roll < 0.35) return spliceAt(d, at, 0, [text(id("t"), "xy".slice(0, 1 + Math.floor(r() * 2)))]);
  if (roll < 0.55 && n > 1) {
    const del = Math.min(n - at, 1 + Math.floor(r() * 4));
    if (del > 0) return spliceAt(d, at, del, undefined, undefined, undefined, id("d"));
  }
  if (roll < 0.75 || markers.length === 0) {
    const type = TYPES[Math.floor(r() * TYPES.length)]!;
    return spliceAt(d, at, 0, [marker(id("m"), type)]);
  }
  if (roll < 0.87) return turnInto(d, pick().id, TYPES[Math.floor(r() * TYPES.length)]!, id("k"));
  const parent = r() < 0.2 ? "root" : pick().id;
  return indent(d, pick().id, parent, id("k"));
};

// Each kept map holds exactly the drawn blocks: one entry, one node and one caret-index key per
// block element under the root, and each entry belongs to its element.
const expectCardinality = (root: HTMLElement, drawn: Drawn): void => {
  const els = root.querySelectorAll("[data-z]");
  expect(drawn.offsetMap.blocks.size).toBe(els.length);
  expect(drawn.nodeMap.size).toBe(els.length);
  expect(drawn.offsetMap.byMarker.size).toBe(els.length);
  for (const el of els) {
    const entry = drawn.offsetMap.blocks.get(el as HTMLElement);
    expect(entry, "every drawn block has an entry").toBeDefined();
    expect(`${entry!.markerId.peer}:${entry!.markerId.counter}`).toBe(el.getAttribute("data-z"));
    expect(drawn.offsetMap.byMarker.get(el.getAttribute("data-z")!)).toBe(el);
    for (const inl of entry!.inlines) expect(el.contains(inl.node), "an entry's inline nodes are in its element").toBe(true);
  }
  expect(drawn.els.length).toBe(root.children.length);
  drawn.els.forEach((el, i) => expect(root.children[i]).toBe(el));
};

// ── Gate 3: the same random edits with the root's blocks grouped ─────────────────────────────

// The blocks under a grouped root in order: each group's children, then any element left directly
// under the root as itself.
const blocksOf = (root: HTMLElement): Element[] => [...root.children].flatMap((g) => g.hasAttribute("data-z-group") ? [...g.children] : [g]);

// The structural records a pass made on the root or on a group: an element placed, moved or taken
// at the top level.
const topLevelRecords = (observer: MutationObserver, root: HTMLElement): number =>
  observer.takeRecords().filter((m) => m.type === "childList" && (m.target === root || (m.target as Element).parentNode === root)).length;

// The same random edits, weighted toward new blocks so groups of 5 and 8 overflow: there a quarter
// of the size is 2, so a cut can refuse to move a single untouched block and a part can join a
// small neighbour (groups.ts), which at sizes 2 and 3 never happens.
const blockHeavyOp = (d: Doc, r: () => number, step: number): Op => {
  const id = (p: string) => pid(`${p}${step}`, 1_000_000 + step);
  const n = positionCount(d);
  const at = Math.floor(r() * (n + 1));
  const roll = r();
  if (roll < 0.25) return spliceAt(d, at, 0, [text(id("t"), "xy")]);
  if (roll < 0.4 && n > 1) {
    const del = Math.min(n - at, 1 + Math.floor(r() * 4));
    if (del > 0) return spliceAt(d, at, del, undefined, undefined, undefined, id("d"));
  }
  const markers = liveMarkers(d);
  if (roll < 0.8 || markers.length === 0) return spliceAt(d, at, 0, [marker(id("m"), TYPES[Math.floor(r() * TYPES.length)]!)]);
  const pick = (): MarkerRun => markers[Math.floor(r() * markers.length)]!;
  if (roll < 0.9) return turnInto(d, pick().id, TYPES[Math.floor(r() * TYPES.length)]!, id("k"));
  return indent(d, pick().id, r() < 0.2 ? "root" : pick().id, id("k"));
};

test("random edits with groups of 2 and 3: a grouped redraw draws a whole ungrouped reconcile's blocks, block for block, and moves nothing at the top level that it does not", () => {
  groupedDifferential([2, 3], 8, 40, randomOp);
});

test("random block-heavy edits with groups of 5 and 8: the same", () => {
  groupedDifferential([5, 8], 30, 80, blockHeavyOp);
});

function groupedDifferential(sizes: readonly number[], start: number, steps: number, op: (d: Doc, r: () => number, step: number) => Op): void {
  for (const size of sizes) {
    for (let seed = 1; seed <= 60; seed++) {
      const r = rng(seed);
      const p = projector();
      let d = paragraphs(start, "b".repeat(30));
      const root = document.createElement("div");
      const whole = document.createElement("div");
      // A focus in a block the pass before drew, picked at random, so a split has a part to keep.
      const pass = (): { size: number; focus: Node | null } => {
        const els = root.querySelectorAll("[data-z]");
        return { size, focus: els.length === 0 || r() < 0.3 ? null : els[Math.floor(r() * els.length)]! };
      };
      let drawn = redraw(root, p.project(d), undefined, byType, false, pass()).drawn;
      let prev = reconcile(whole, p.project(d)).nodeMap;
      const grouped = new MutationObserver(() => {});
      const plain = new MutationObserver(() => {});
      grouped.observe(root, { childList: true, subtree: true });
      plain.observe(whole, { childList: true, subtree: true });
      for (let step = 0; step < steps; step++) {
        const at = `size ${size} seed ${seed} step ${step}`;
        d = applyOp(d, op(d, r, step));
        const tree = p.project(d);
        // Every seventh pass draws everything, as a pass after the browser changed structure does.
        drawn = redraw(root, tree, drawn, byType, step % 7 === 6, pass()).drawn;
        prev = reconcile(whole, tree, prev).nodeMap;
        expect(blocksOf(root).map((el) => el.outerHTML), at).toEqual([...whole.children].map((el) => el.outerHTML));
        for (const g of root.children) {
          expect(g.hasAttribute("data-z-group"), `${at}: every root child is a group`).toBe(true);
          expect(g.children.length, `${at}: no group is empty`).toBeGreaterThan(0);
          expect(g.children.length, `${at}: no group holds more than twice the size`).toBeLessThanOrEqual(2 * size);
        }
        const moved = topLevelRecords(grouped, root);
        if (topLevelRecords(plain, whole) === 0) expect(moved, `${at}: a pass with no top-level change makes none`).toBe(0);
        expectBlocks(root, drawn);
      }
      grouped.disconnect();
      plain.disconnect();
    }
  }
}

// `expectCardinality` for a grouped root: the kept elements are the blocks inside the groups.
const expectBlocks = (root: HTMLElement, drawn: Drawn): void => {
  const els = root.querySelectorAll("[data-z]");
  expect(drawn.offsetMap.blocks.size).toBe(els.length);
  expect(drawn.nodeMap.size).toBe(els.length);
  expect(drawn.offsetMap.byMarker.size).toBe(els.length);
  const blocks = blocksOf(root);
  expect(drawn.els.length).toBe(blocks.length);
  drawn.els.forEach((el, i) => expect(blocks[i]).toBe(el));
};

test("random edits: redraw draws what a whole reconcile draws, and its maps hold exactly the drawn blocks", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const r = rng(seed);
    const p = projector();
    let d = paragraphs(8, "b".repeat(30)); // two blocks a leaf: an edit leaves most nodes as they were
    const root = document.createElement("div");
    const whole = document.createElement("div");
    let drawn = redraw(root, p.project(d), undefined, byType).drawn;
    let prev = reconcile(whole, p.project(d)).nodeMap;
    for (let step = 0; step < 40; step++) {
      d = applyOp(d, randomOp(d, r, step));
      const tree = p.project(d);
      drawn = redraw(root, tree, drawn, byType).drawn;
      prev = reconcile(whole, tree, prev).nodeMap;
      expect(root.innerHTML, `seed ${seed} step ${step}`).toBe(whole.innerHTML);
      expectCardinality(root, drawn);
    }
  }
});
