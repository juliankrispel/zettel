import { expect, test } from "vitest";
import { pid, text, marker, doc, apply, tx, spliceAt, turnInto, sumTree, type Doc } from "@zettel/model";
import { project } from "./project.js";
import { projector } from "./projector.js";

// Task 4 — pass-3 block-sequence valve regressions. Every case asserts incremental
// projector().project(doc) is bit-identical to pure project(doc) after the op (the
// same invariant the fuzz differential enforces), PLUS the specific structural claim
// the case exists to pin: which path (fast vs fallback) ran, how many blocks were
// rebuilt, and — for the turnInto trap — that the rebuild reads CURRENT chunk data.

const eq = (a: unknown, b: unknown): void => expect(JSON.stringify(a)).toBe(JSON.stringify(b));
const meta = { origin: "t", agent: "a" } as const;
// A backspace keystroke — delete one live char. A delete only TOMBSTONES the
// position (the leaf's FULL length, which counts tombstones toward LEAF_TARGET, is
// unchanged), so the store never splits/merges a leaf: the chunk-id set is stable
// and the chunk's block shape is unchanged, so this must stay on the fast path.
// (A delete+insert would instead grow the leaf's full length and can force a split.)
const backspace = (d: Doc, offset: number): Doc =>
  apply(d, tx(meta, spliceAt(d, offset, 1)));

test("multi-chunk-block text edit: fast path re-merges inline across ALL provenance chunks", () => {
  const p = projector();
  // One paragraph block whose 200 chars span ~4 leaves (LEAF_TARGET=64), so it is
  // fed by several chunks. Offset 100 lands in a NON-starting chunk of the block.
  let d: Doc = { store: sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(200))]), markOps: [] };
  eq(p.project(d), project(d)); // cold start → fallback builds the caches

  d = backspace(d, 100);
  eq(p.project(d), project(d));
  expect(p.lastStructureDirty()).toBe(false); // shape unchanged (no marker moved) → fast path
  expect(p.blockRecomputes()).toBe(1); // only the one spanning block re-assembled
  // The rebuilt block's inline is the whole paragraph re-merged across the seam —
  // deep-equal to pure above already proves it; assert the merged text length too
  // (199 after the one-char backspace), which requires pulling ALL provenance chunks.
  const blk = p.assembledBlocks()[0]!;
  expect(blk.inline.map((n) => (n.kind === "text" ? n.text : "")).join("").length).toBe(199);
});

test("turnInto (fast-path marker case): shape unchanged ⇒ fast path, block renders the CURRENT type", () => {
  const p = projector();
  let d: Doc = { store: sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello")]), markOps: [] };
  eq(p.project(d), project(d));
  expect(p.assembledBlocks()[0]!.blockType).toBe("paragraph");

  // turnInto appends a blockType mark on the marker — same marker id, so pieceKeys /
  // leadingEmpty are unchanged: this is the ONE marker op that stays on the fast path.
  d = apply(d, tx(meta, turnInto(d, pid("b", 0), "heading", pid("a", 0))));
  eq(p.project(d), project(d));
  expect(p.lastStructureDirty()).toBe(false); // (a) fast path taken
  expect(p.blockRecomputes()).toBe(1);
  // (b) CURRENT type, not the stale cached "paragraph" — fails if the rebuild copies
  // blockType from the cached AssembledBlock instead of reading the fresh RawBlock.
  expect(p.assembledBlocks()[0]!.blockType).toBe("heading");
});

test("marker inserted mid-block: shape change ⇒ fallback ⇒ the block splits in two", () => {
  const p = projector();
  let d: Doc = { store: sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello world")]), markOps: [] };
  eq(p.project(d), project(d));
  expect(p.assembledBlocks().length).toBe(1);

  // Insert a marker in the middle of the text — a new block boundary.
  d = apply(d, tx(meta, spliceAt(d, 6, 0, [marker(pid("m", 0), "paragraph")])));
  eq(p.project(d), project(d));
  expect(p.lastStructureDirty()).toBe(true); // shape (pieceKeys) changed → fallback
  expect(p.assembledBlocks().length).toBe(2);
});

test("marker deleted: shape change ⇒ fallback ⇒ the two blocks merge", () => {
  const p = projector();
  // Two paragraph blocks; delete the SECOND marker so they merge into one.
  let d: Doc = { store: sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello"), marker(pid("m", 0), "paragraph"), text(pid("m", 1), "world")]), markOps: [] };
  eq(p.project(d), project(d));
  expect(p.assembledBlocks().length).toBe(2);

  d = apply(d, tx(meta, spliceAt(d, 6, 1))); // delete marker m:0 at offset 6
  eq(p.project(d), project(d));
  expect(p.lastStructureDirty()).toBe(true); // fallback
  expect(p.assembledBlocks().length).toBe(1);
});

test("leading emptiness flip: text inserted before a chunk's opening marker ⇒ fallback", () => {
  const p = projector();
  let d: Doc = { store: sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello")]), markOps: [] };
  eq(p.project(d), project(d));
  expect(p.assembledBlocks().length).toBe(1); // leading empty → no IMPLICIT block

  // Insert text at offset 0, before the marker: the chunk's `leading` flips
  // empty→non-empty, seeding an IMPLICIT block ahead of the marker's block.
  d = apply(d, tx(meta, spliceAt(d, 0, 0, [text(pid("a", 0), "Z")])));
  eq(p.project(d), project(d));
  expect(p.lastStructureDirty()).toBe(true); // leadingEmpty flipped → shape change → fallback
  expect(p.assembledBlocks().length).toBe(2);
});

test("leaf split (chunk-id set change): big insert splits a leaf ⇒ fallback rebuilds the maps", () => {
  const p = projector();
  let d: Doc = { store: sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(60))]), markOps: [] };
  eq(p.project(d), project(d));

  // Insert 200 chars — overflows the ~64-position leaf, forcing a store split. The
  // block sequence is unchanged (no new marker), so shape alone would NOT catch it;
  // the O(chunks) chunk-id set-diff routes it to the fallback.
  d = apply(d, tx(meta, spliceAt(d, 30, 0, [text(pid("a", 0), "y".repeat(200))])));
  eq(p.project(d), project(d));
  expect(p.lastStructureDirty()).toBe(true); // chunk-set change → fallback
  expect(p.assembledBlocks().length).toBe(1);
});

test("single IMPLICIT block (no marker) then a text edit: deep-equal to pure", () => {
  const p = projector();
  let d: Doc = doc(text(pid("b", 0), "hello"));
  eq(p.project(d), project(d));
  expect(p.assembledBlocks().length).toBe(1);
  expect(p.assembledBlocks()[0]!.blockType).toBe("paragraph"); // the synthesized IMPLICIT paragraph

  d = backspace(d, 2);
  eq(p.project(d), project(d));
});

test("doc becomes empty: deep-equal to pure (forced-dirty empty projection)", () => {
  const p = projector();
  let d: Doc = doc(text(pid("b", 0), "a"));
  eq(p.project(d), project(d));

  d = apply(d, tx(meta, spliceAt(d, 0, 1))); // delete the one live char
  eq(p.project(d), project(d)); // empty IMPLICIT paragraph, matching pure
});

test("clean-block reference stability: an untouched block's AssembledBlock is === across a fast-path keystroke", () => {
  const p = projector();
  // Two blocks placed in DIFFERENT chunks: block1 (b:0) fills chunk 0 alone; block2
  // (b:200) lives in later chunks. Editing inside chunk 0 dirties block1 only.
  let d: Doc = { store: sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(100)), marker(pid("b", 200), "paragraph"), text(pid("b", 201), "y".repeat(100))]), markOps: [] };
  eq(p.project(d), project(d)); // cold start → fallback

  d = backspace(d, 10); // offset 10 is in chunk 0, which feeds ONLY block1
  eq(p.project(d), project(d));
  expect(p.lastStructureDirty()).toBe(false);
  expect(p.blockRecomputes()).toBe(1);
  const block2Before = p.assembledBlocks()[1]!; // the untouched second block

  d = backspace(d, 12); // another keystroke in chunk 0 / block1
  eq(p.project(d), project(d));
  expect(p.lastStructureDirty()).toBe(false);
  expect(p.blockRecomputes()).toBe(1); // block2 was NOT re-assembled
  expect(p.assembledBlocks()[1]).toBe(block2Before); // reused by reference (===)
});
