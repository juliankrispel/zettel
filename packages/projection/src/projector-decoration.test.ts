import { expect, test } from "vitest";
import { pid, text, marker, doc, apply, tx, spliceAt, sumTree, type Doc } from "@zettel/model";
import { project } from "./project.js";
import { projector } from "./projector.js";
import type { Decoration } from "./segment.js";
import type { BlockNode } from "./tree.js";

// Two root-level paragraphs in ONE arrayStore chunk. Offsets:
//   marker b0 @0 | "hello" @1..5 | marker b10 @6 | "world" @7..11
// Block A = paragraph b0 "hello" (inline offsets 1..5)
// Block B = paragraph b10 "world" (inline offsets 7..11)
const twoBlockDoc = (): Doc =>
  doc(
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello"),
    marker(pid("b", 10), "paragraph"), text(pid("b", 11), "world"),
  );

const classesIn = (block: BlockNode): (string | undefined)[] =>
  (block.inline as readonly { attrs: Record<string, unknown> }[]).map((n) => n.attrs["class"] as string | undefined);

// ── 1. Parity with pure project — fresh projector AND after an incremental edit ──

test("parity: projector.project(doc, decos) deep-equals project(doc, decos) on a FRESH projector", () => {
  const d = twoBlockDoc();
  const decos: Decoration[] = [{ from: 2, to: 4, className: "kw" }];
  expect(JSON.stringify(projector().project(d, decos))).toBe(JSON.stringify(project(d, decos)));
});

test("parity: still deep-equals after an incremental edit (project → tx → re-project) — exercises the incremental path", () => {
  const p = projector();
  let d = twoBlockDoc();
  const decos: Decoration[] = [{ from: 2, to: 4, className: "kw" }];
  expect(JSON.stringify(p.project(d, decos))).toBe(JSON.stringify(project(d, decos)));
  // insert "XY" inside block B's "world" (offset 8) — shifts B, leaves A + its deco untouched
  d = apply(d, tx({ origin: "t", agent: "a" }, spliceAt(d, 8, 0, [text(pid("a", 0), "XY")])));
  expect(JSON.stringify(p.project(d, decos))).toBe(JSON.stringify(project(d, decos)));
  // now change the decoration itself and re-project the (already incrementally-advanced) projector
  const decos2: Decoration[] = [{ from: 1, to: 6, className: "hl kw" }];
  expect(JSON.stringify(p.project(d, decos2))).toBe(JSON.stringify(project(d, decos2)));
});

test("parity: multi-chunk sumTree doc + decorations across chunk seams", () => {
  const p = projector();
  const runs = [
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(200)),
    marker(pid("b", 300), "heading"), text(pid("b", 301), "y".repeat(200)),
  ];
  let d: Doc = { store: sumTree(runs), markOps: [] };
  const decos: Decoration[] = [{ from: 5, to: 210, className: "kw" }]; // crosses the block/chunk seam
  expect(JSON.stringify(p.project(d, decos))).toBe(JSON.stringify(project(d, decos)));
  d = apply(d, tx({ origin: "t", agent: "a" }, spliceAt(d, 250, 3, [text(pid("a", 1), "ZZZ")], undefined, undefined, pid("a", 900))));
  expect(JSON.stringify(p.project(d, decos))).toBe(JSON.stringify(project(d, decos)));
});

// ── 2. No-decorations path: byte-identical + reference-stable (regression guard) ──

test("no-deco: projector.project(doc) is byte-identical to project(doc) and to project(doc, [])", () => {
  const p = projector();
  const d = twoBlockDoc();
  expect(JSON.stringify(p.project(d))).toBe(JSON.stringify(project(d)));
  expect(JSON.stringify(projector().project(d, []))).toBe(JSON.stringify(project(d)));
});

test("no-deco: a text edit still recomputes O(dirty) blocks, sibling block reference-stable", () => {
  const p = projector();
  const runs = [
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(200)),
    marker(pid("b", 300), "paragraph"), text(pid("b", 301), "y".repeat(200)),
  ];
  let d: Doc = { store: sumTree(runs), markOps: [] };
  p.project(d);
  const aBefore = p.assembledBlocks()[0]; // block A's AssembledBlock
  // edit deep inside block B's text (offset 250) — must not touch block A's chunks
  d = apply(d, tx({ origin: "t", agent: "a" }, spliceAt(d, 250, 3, [text(pid("a", 1), "ZZZ")], undefined, undefined, pid("a", 900))));
  p.project(d);
  expect(p.assembledBlocks()[0]).toBe(aBefore); // block A reference-stable (reference-skip intact)
  expect(p.blockRecomputes()).toBeLessThanOrEqual(1); // only block B re-assembled
});

// ── 3. Unchanged decoration set across projects ⇒ decorated block REFERENCE-STABLE ──

test("anti-churn: same decorations across two projects ⇒ decorated block A AND sibling B are reference-stable BlockNodes", () => {
  const p = projector();
  const d = twoBlockDoc();
  const decos: Decoration[] = [{ from: 2, to: 4, className: "kw" }];
  const t1 = p.project(d, decos);
  const t2 = p.project(d, decos);
  expect(t2.children[0]).toBe(t1.children[0]); // decorated block A — SAME object identity
  expect(t2.children[1]).toBe(t1.children[1]); // undecorated block B — SAME object identity
  // and a fresh, DIFFERENT-but-equal decoration array yields the same node too (value, not identity, keyed)
  const t3 = p.project(d, [{ from: 2, to: 4, className: "kw" }]);
  expect(t3.children[0]).toBe(t1.children[0]);
});

// ── 4. Decoration change on block A only ⇒ A reflects new class; B reference-stable ──

test("decoration change on A only ⇒ A's inline reflects the new class, block B stays reference-stable", () => {
  const p = projector();
  const d = twoBlockDoc();
  const t1 = p.project(d, [{ from: 2, to: 4, className: "kw" }]);
  const bBefore = t1.children[1]!;
  const t2 = p.project(d, [{ from: 2, to: 4, className: "kw2" }]);
  expect(classesIn(t2.children[0]!)).toContain("kw2");
  expect(classesIn(t2.children[0]!)).not.toContain("kw");
  expect(t2.children[1]).toBe(bBefore); // block B reference-stable across the deco change on A
});

// ── 5. Text edit in block B ⇒ block A's decoration is NOT dropped ──

test("text edit in block B does not drop block A's decoration — single chunk (parity)", () => {
  const p = projector();
  const decos: Decoration[] = [{ from: 2, to: 4, className: "kw" }];
  let d = twoBlockDoc();
  const t1 = p.project(d, decos);
  expect(classesIn(t1.children[0]!)).toContain("kw");
  // edit block B's "world" (offset 8) — leaves block A + its offsets untouched
  d = apply(d, tx({ origin: "t", agent: "a" }, spliceAt(d, 8, 0, [text(pid("a", 0), "X")])));
  const t2 = p.project(d, decos);
  expect(classesIn(t2.children[0]!)).toContain("kw"); // A's decoration survived
  expect(JSON.stringify(t2)).toBe(JSON.stringify(project(d, decos))); // full parity after the edit
});

test("text edit in block B ⇒ decorated block A stays REFERENCE-STABLE across chunks (anti-churn under edit)", () => {
  // Multi-chunk sumTree so block A and block B live in DIFFERENT chunks; an edit deep
  // in block B must not touch block A's chunks, so A's base node — and thus its
  // decorated node — is reused by reference (the reconcile-anti-churn guarantee).
  const p = projector();
  const runs = [
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(200)),
    marker(pid("b", 300), "paragraph"), text(pid("b", 301), "y".repeat(200)),
  ];
  let d: Doc = { store: sumTree(runs), markOps: [] };
  const decos: Decoration[] = [{ from: 5, to: 10, className: "kw" }]; // covers block A only
  const t1 = p.project(d, decos);
  expect(classesIn(t1.children[0]!)).toContain("kw");
  d = apply(d, tx({ origin: "t", agent: "a" }, spliceAt(d, 250, 3, [text(pid("a", 1), "ZZZ")], undefined, undefined, pid("a", 900))));
  const t2 = p.project(d, decos);
  expect(t2.children[0]).toBe(t1.children[0]); // decorated block A reference-stable
  expect(classesIn(t2.children[0]!)).toContain("kw"); // decoration survived the edit elsewhere
  expect(JSON.stringify(t2)).toBe(JSON.stringify(project(d, decos))); // full parity
});
