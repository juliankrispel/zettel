import { expect, test } from "vitest";
import { createDoc,
  pid, text, marker, doc, apply, tx, spliceAt, indent, sumTree, attributesAt, attrsEqual, type Doc,
} from "@zettel/model";
import { addMark, project, projector } from "@zettel/test-islands/bound";
import { projectorStats } from "./projector.js";
import type { Decoration } from "./segment.js";
import type { BlockNode, InlineNode, ProjTree } from "./tree.js";
import { rootBlocks } from "./tree.js";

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

// Walk two inline lists and assert they're CONTENT-equal: same shape, same text, and
// `attrsEqual` (not `JSON.stringify`) attrs. This is the guarantee decoration overlays
// actually promise — see the "attr-key-order" test below for why byte-JSON parity is
// a strictly narrower, common-case-only property.
const assertInlineContentEqual = (a: readonly InlineNode[], b: readonly InlineNode[]): void => {
  expect(a.length).toBe(b.length);
  for (let i = 0; i < a.length; i++) {
    const na = a[i]!, nb = b[i]!;
    expect(na.kind).toBe(nb.kind);
    if (na.kind === "text" && nb.kind === "text") {
      expect(na.text).toBe(nb.text);
      expect(attrsEqual(na.attrs, nb.attrs)).toBe(true);
    } else {
      // decorations never touch inline-objects/islands — byte parity holds for these.
      expect(JSON.stringify(na)).toBe(JSON.stringify(nb));
    }
  }
};
const assertBlockContentEqual = (a: BlockNode, b: BlockNode): void => {
  expect(a.blockType).toBe(b.blockType);
  expect(a.id).toEqual(b.id);
  assertInlineContentEqual(a.inline, b.inline);
  expect(a.children.length).toBe(b.children.length);
  for (let i = 0; i < a.children.length; i++) assertBlockContentEqual(a.children[i]!, b.children[i]!);
};
const assertTreeContentEqual = (a: ProjTree, b: ProjTree): void => {
  expect(a.children.length).toBe(b.children.length);
  for (let i = 0; i < rootBlocks(a).length; i++) assertBlockContentEqual(rootBlocks(a)[i]!, rootBlocks(b)[i]!);
};

// ── 1. Parity with pure project — fresh projector AND after an incremental edit ──
//
// NOTE ON THE JSON.stringify ASSERTIONS BELOW: they hold byte-for-byte in these tests
// because each test doc has at most one markOp per mark TYPE covering any given text
// run — the common case. The GENERAL guarantee `projector.project` makes relative to
// pure `project` is weaker: CONTENT parity (`attrsEqual`), not byte-JSON parity. See
// the "attr-key-order" test at the end of this section for the boundary case (a
// seam-merged run whose covered offsets carry content-equal but differently-ORDERED
// attr keys) where JSON parity provably does NOT hold but content parity still does.

test("parity: projector.project(doc, decos) deep-equals project(doc, decos) on a FRESH projector", () => {
  const d = twoBlockDoc();
  const decos: Decoration[] = [{ from: 2, to: 4, className: "kw" }];
  expect(JSON.stringify(projector().project(d, decos))).toBe(JSON.stringify(project(d, decos)));
});

test("block-relative decoration projects like its absolute equivalent", () => {
  const d = twoBlockDoc();
  const absolute: Decoration[] = [{ from: 2, to: 4, className: "kw" }];
  const relative: Decoration[] = [{ block: pid("b", 0), from: 1, to: 3, className: "kw" }];

  expect(JSON.stringify(project(d, relative))).toBe(JSON.stringify(project(d, absolute)));
  expect(JSON.stringify(projector().project(d, relative))).toBe(JSON.stringify(projector().project(d, absolute)));
});

test("block-relative decoration probes only decorated inline content after an unrelated edit", () => {
  const p = projector();
  const runs = Array.from({ length: 40 }, (_, index) => [
    marker(pid("b", index * 10), "paragraph"), text(pid("b", index * 10 + 1), "hello"),
  ]).flat();
  let d: Doc = createDoc(sumTree(runs));
  const decos: Decoration[] = [{ block: pid("b", 0), from: 1, to: 3, className: "kw" }];
  p.project(d, decos);
  expect(projectorStats(p).decorationInlineVisits()).toBe(5);
  expect(projectorStats(p).decorationNodeVisits()).toBe(1);

  d = apply(d, tx({ origin: "t", peer: "a" }, spliceAt(d, 236, 0, [text(pid("a", 400), "X")])));
  p.project(d, decos);
  expect(projectorStats(p).decorationInlineVisits()).toBe(5);
  expect(projectorStats(p).decorationNodeVisits()).toBe(1);
});

test("parity: still deep-equals after an incremental edit (project → tx → re-project) — exercises the incremental path", () => {
  const p = projector();
  let d = twoBlockDoc();
  const decos: Decoration[] = [{ from: 2, to: 4, className: "kw" }];
  expect(JSON.stringify(p.project(d, decos))).toBe(JSON.stringify(project(d, decos)));
  // insert "XY" inside block B's "world" (offset 8) — shifts B, leaves A + its deco untouched
  d = apply(d, tx({ origin: "t", peer: "a" }, spliceAt(d, 8, 0, [text(pid("a", 16), "XY")])));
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
  let d: Doc = createDoc(sumTree(runs));
  const decos: Decoration[] = [{ from: 5, to: 210, className: "kw" }]; // crosses the block/chunk seam
  expect(JSON.stringify(p.project(d, decos))).toBe(JSON.stringify(project(d, decos)));
  d = apply(d, tx({ origin: "t", peer: "a" }, spliceAt(d, 250, 3, [text(pid("a", 501), "ZZZ")], undefined, undefined, pid("a", 900))));
  expect(JSON.stringify(p.project(d, decos))).toBe(JSON.stringify(project(d, decos)));
});

test("parity boundary: attr-key-order — projector/pure are CONTENT-equal (attrsEqual) even where byte-JSON is NOT", () => {
  // "ab" behind a marker (offsets: marker@0, 'a'@1, 'b'@2). Three marks:
  //   x @[1,2) (offset 1 only), y @[1,3) (spans both chars), x @[2,3) (offset 2 only).
  // `attributesAt`'s `winner` Map inserts a mark TYPE's key on first encounter while
  // scanning `doc.markOps` in order [x@1, y@1..2, x@2]:
  //   at offset 1: x@1 covers it (inserted first) then y covers it (inserted second)   ⇒ key order [x, y]
  //   at offset 2: x@1 does NOT cover it (its range ends at 2); y covers it (inserted
  //                first here) then x@2 covers it (inserted second)                    ⇒ key order [y, x]
  // Same CONTENT ({x: true, y: true}) at both offsets, different key-insertion order.
  const base = doc(marker(pid("b", 0), "paragraph"), text(pid("b", 1), "ab"));
  const d = apply(base, tx({ origin: "t", peer: "a" },
    addMark(base, 1, 2, "x", pid("m", 0), true),
    addMark(base, 1, 3, "y", pid("m", 1), true),
    addMark(base, 2, 3, "x", pid("m", 2), true),
  ));
  expect(Object.keys(attributesAt(d, 1))).toEqual(["x", "y"]);
  expect(Object.keys(attributesAt(d, 2))).toEqual(["y", "x"]);
  expect(attrsEqual(attributesAt(d, 1), attributesAt(d, 2))).toBe(true); // same content...
  expect(JSON.stringify(attributesAt(d, 1))).not.toBe(JSON.stringify(attributesAt(d, 2))); // ...different key order

  // The no-deco base pass seam-merges offsets 1 and 2 into ONE TextNode "ab" (their
  // attrs are `attrsEqual`), keeping offset 1's attrs object — key order [x, y] — as
  // the merged run's `attrs`. A decoration covering offset 1 only then forces the
  // projector's post-pass (`decoratedInline`) to re-split that merged run back into
  // per-offset chars — but it does so using the MERGED RUN'S attrs (offset 1's [x, y]
  // order) for every offset it covers, including offset 2, instead of recomputing
  // offset 2's attrs fresh. The pure path (`project`/`segment`) has no such merged
  // intermediate — it calls `attributesAt(offset)` fresh per char — so offset 2 keeps
  // its true [y, x] order there.
  const decos: Decoration[] = [{ from: 1, to: 2, className: "hl" }];
  const fromProjector = projector().project(d, decos);
  const fromPure = project(d, decos);

  // THE REAL GUARANTEE — content parity: equal text, `attrsEqual` attrs, char-for-char.
  assertTreeContentEqual(fromProjector, fromPure);

  // THE DOCUMENTED BOUNDARY — byte-JSON parity does NOT hold in this fixture (offset
  // 2's attrs key order differs: [x, y] from the projector's post-pass vs. [y, x] from
  // the pure path). This is RENDER-HARMLESS: view-dom keys DOM reconciliation and
  // element props on `attrsEqual`/specific attr keys, never on JSON key order.
  expect(JSON.stringify(fromProjector)).not.toBe(JSON.stringify(fromPure));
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
  let d: Doc = createDoc(sumTree(runs));
  p.project(d);
  const aBefore = projectorStats(p).assembledBlocks()[0]; // block A's AssembledBlock
  // edit deep inside block B's text (offset 250) — must not touch block A's chunks
  d = apply(d, tx({ origin: "t", peer: "a" }, spliceAt(d, 250, 3, [text(pid("a", 501), "ZZZ")], undefined, undefined, pid("a", 900))));
  p.project(d);
  expect(projectorStats(p).assembledBlocks()[0]).toBe(aBefore); // block A reference-stable (reference-skip intact)
  expect(projectorStats(p).blockRecomputes()).toBeLessThanOrEqual(1); // only block B re-assembled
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
  expect(classesIn(rootBlocks(t2)[0]!)).toContain("kw2");
  expect(classesIn(rootBlocks(t2)[0]!)).not.toContain("kw");
  expect(t2.children[1]).toBe(bBefore); // block B reference-stable across the deco change on A
});

// ── 5. Text edit in block B ⇒ block A's decoration is NOT dropped ──

test("text edit in block B does not drop block A's decoration — single chunk (parity)", () => {
  const p = projector();
  const decos: Decoration[] = [{ from: 2, to: 4, className: "kw" }];
  let d = twoBlockDoc();
  const t1 = p.project(d, decos);
  expect(classesIn(rootBlocks(t1)[0]!)).toContain("kw");
  // edit block B's "world" (offset 8) — leaves block A + its offsets untouched
  d = apply(d, tx({ origin: "t", peer: "a" }, spliceAt(d, 8, 0, [text(pid("a", 16), "X")])));
  const t2 = p.project(d, decos);
  expect(classesIn(rootBlocks(t2)[0]!)).toContain("kw"); // A's decoration survived
  // full parity after the edit — byte-JSON here because this doc's marks are all
  // single-op-per-type (see the "attr-key-order" test in section 1 for the general
  // content/attrsEqual guarantee this narrows from).
  expect(JSON.stringify(t2)).toBe(JSON.stringify(project(d, decos)));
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
  let d: Doc = createDoc(sumTree(runs));
  const decos: Decoration[] = [{ from: 5, to: 10, className: "kw" }]; // covers block A only
  const t1 = p.project(d, decos);
  expect(classesIn(rootBlocks(t1)[0]!)).toContain("kw");
  d = apply(d, tx({ origin: "t", peer: "a" }, spliceAt(d, 250, 3, [text(pid("a", 501), "ZZZ")], undefined, undefined, pid("a", 900))));
  const t2 = p.project(d, decos);
  expect(t2.children[0]).toBe(t1.children[0]); // decorated block A reference-stable
  expect(classesIn(rootBlocks(t2)[0]!)).toContain("kw"); // decoration survived the edit elsewhere
  // full parity — byte-JSON here because this doc's marks are all single-op-per-type
  // (see the "attr-key-order" test in section 1 for the general content/attrsEqual
  // guarantee this narrows from).
  expect(JSON.stringify(t2)).toBe(JSON.stringify(project(d, decos)));
});

// ── 6. BlockDecoration O(decorated + depth) patching, nested anti-churn, shadows, clearing ──

test("block-relative decoration visits only O(decorated + depth) nodes and preserves ancestor identity", () => {
  const p = projector();
  const G0 = pid("g", 0), G1 = pid("g", 1), G2 = pid("g", 2);
  const runs = [
    marker(G0, "list"), text(pid("gt", 0), "a".repeat(63)),
    marker(G1, "list-item"), text(pid("gt", 100), "b".repeat(63)),
    marker(G2, "paragraph"), text(pid("gt", 200), "hello"),
    ...Array.from({ length: 80 }, (_, i) => [
      marker(pid("s", i * 100), "paragraph"), text(pid("s", i * 100 + 1), "x".repeat(63)),
    ]).flat(),
  ];
  let d: Doc = createDoc(sumTree(runs));
  d = apply(d, tx({ origin: "t", peer: "a" }, indent(d, G1, G0, pid("op", 0))));
  d = apply(d, tx({ origin: "t", peer: "a" }, indent(d, G2, G1, pid("op", 1))));

  const decos: Decoration[] = [{ block: G2, from: 1, to: 4, className: "hl" }];
  const t1 = p.project(d, decos);
  expect(JSON.stringify(t1)).toBe(JSON.stringify(project(d, decos)));
  expect(projectorStats(p).decorationNodeVisits()).toBe(3); // G0 -> G1 -> G2 only (83 total blocks)
  expect(projectorStats(p).decorationInlineVisits()).toBe(5);

  // Edit an unrelated trailing block: the entire decorated ancestor chain stays reference-stable.
  d = apply(d, tx({ origin: "t", peer: "a" }, spliceAt(d, 3000, 0, [text(pid("a", 999), "Z")])));
  const t2 = p.project(d, decos);
  expect(JSON.stringify(t2)).toBe(JSON.stringify(project(d, decos)));
  expect(projectorStats(p).decorationNodeVisits()).toBe(3);
  expect(t2.children[0]).toBe(t1.children[0]); // decorated root ancestor G0 ===
});

test("moving, clearing, and dead-target BlockDecorations stay exact", () => {
  const p = projector();
  const d = twoBlockDoc();
  const dA: Decoration[] = [{ block: pid("b", 0), from: 1, to: 3, className: "kw" }];
  const dB: Decoration[] = [{ block: pid("b", 10), from: 0, to: 2, className: "hl" }];
  const t1 = p.project(d, dA);
  expect(JSON.stringify(t1)).toBe(JSON.stringify(project(d, dA)));

  // Move decoration from A to B: A reverts cleanly to undecorated, B gets decorated.
  const t2 = p.project(d, dB);
  expect(JSON.stringify(t2)).toBe(JSON.stringify(project(d, dB)));
  expect(classesIn(rootBlocks(t2)[0]!)).not.toContain("kw");
  expect(classesIn(rootBlocks(t2)[1]!)).toContain("hl");

  // Decoration targeting an absent/deleted block is a zero-visit no-op.
  const t3 = p.project(d, [{ block: pid("ghost", 99), from: 0, to: 2, className: "hl" }]);
  expect(JSON.stringify(t3)).toBe(JSON.stringify(project(d)));
  expect(projectorStats(p).decorationNodeVisits()).toBe(0);
});

test("block-relative decorations on multiple members of one ShadowNode match pure project and reuse shadow", () => {
  const p = projector();
  const M0 = pid("m", 0), M1 = pid("m", 1);
  const d = doc(
    marker(M0, "list-item"), text(pid("t", 0), "alpha"),
    marker(M1, "list-item"), text(pid("t", 10), "beta"),
    marker(pid("p", 0), "paragraph"), text(pid("t", 20), "tail"),
  );
  const decos: Decoration[] = [
    { block: M0, from: 0, to: 2, className: "hl" },
    { block: M1, from: 1, to: 3, className: "kw" },
  ];
  const t1 = p.project(d, decos);
  expect(t1.children[0]!.kind).toBe("shadow");
  expect(JSON.stringify(t1)).toBe(JSON.stringify(project(d, decos)));
  expect(projectorStats(p).decorationNodeVisits()).toBe(2);

  const t2 = p.project(d, decos);
  expect(t2.children[0]).toBe(t1.children[0]); // decorated shadow reused by reference
  expect(t2.children[1]).toBe(t1.children[1]); // undecorated sibling reused by reference
});
