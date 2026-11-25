import { test, expect } from "vitest";
import { pid, createAllocator } from "./ids.js";
import { doc, text } from "./fixtures.js";
import { apply, invert, tx, type Transaction } from "./transaction.js";
import { addMark, removeMark, attributesAt } from "./marks.js";
import type { Doc } from "./doc.js";
import { positionCount } from "./doc.js";

// mark-invert.test.ts lives inside @zettel/model (the package under test), so it cannot
// import @zettel/projection's `project()` without creating a real circular workspace
// dependency (projection already depends on model) — verified experimentally: adding
// @zettel/projection as a devDependency of @zettel/model produces a pnpm "cyclic workspace
// dependencies" warning AND breaks `tsc -b` (packages/projection/src/projector.ts's
// `process`/`performance` globals leak into model's typecheck because model's tsconfig has
// no project reference to projection, and adding one would form a reference cycle that
// tsc -b rejects outright). Instead we snapshot the SAME data `project()` would carry on
// text nodes: `segment.ts` builds each TextNode's attrs via `attributesAt(doc, offset)`
// (segment.ts:55) — exactly the primitive used below — so this gate has identical
// discriminating power to a projected-tree comparison for these single-key cases, without
// crossing the package boundary.
const attrsSnapshot = (d: Doc): unknown[] => {
  const n = positionCount(d);
  const out: unknown[] = [];
  for (let o = 0; o < n; o++) out.push(attributesAt(d, o));
  return out;
};
const treeStr = (d: Doc): string => JSON.stringify(attrsSnapshot(d));

// NOTE: deliberately NOT relying on `invert`'s built-in default allocator (`fallbackAlloc`,
// mark-invert.ts) here — these tests want a fixed, obviously-safe high starting counter per
// agent, independent of whatever the default computes (see the "default allocator"
// regression test below, which exercises that fallback directly).
const undoTx = (t: Transaction, before: Doc): Transaction => {
  const i = invert(t, before, createAllocator(t.meta.agent, 1_000_000));
  if (i.barrier) throw new Error("barrier");
  return i.tx;
};

test("solo mark undo is exact: partial-bold overlap restores ONLY the newly-bolded segment", () => {
  // "abcd": pre-existing bold over [0,2) (agent a, low counter). Then bold [1,4) (the op to undo).
  let d: Doc = doc(text(pid("base", 0), "abcd"));
  d = apply(d, tx({ origin: "a", agent: "a" }, addMark(d, 0, 2, "bold", pid("a", 10), true)));
  const before = d;
  const t = tx({ origin: "a", agent: "a" }, addMark(before, 1, 4, "bold", pid("a", 20), true));
  const after = apply(before, t);
  const undone = apply(after, undoTx(t, before));
  // EXACT: undo restores `before` — [0,2) still bold, [2,4) not. Blanket `remove bold [1,4)` would
  // strip [1,2)'s pre-existing bold → RED.
  expect(treeStr(undone)).toBe(treeStr(before));
});

test("add over non-marked span: undo removes exactly that span", () => {
  const before: Doc = doc(text(pid("base", 0), "abcd")); // no marks at all
  const t = tx({ origin: "a", agent: "a" }, addMark(before, 1, 3, "bold", pid("a", 10), true));
  const after = apply(before, t);
  const undone = apply(after, undoTx(t, before));
  expect(treeStr(undone)).toBe(treeStr(before));
});

test("remove of a mark: undo restores it", () => {
  let d: Doc = doc(text(pid("base", 0), "abcd"));
  d = apply(d, tx({ origin: "a", agent: "a" }, addMark(d, 0, 4, "bold", pid("a", 10), true))); // bold whole span
  const beforeRemove = d; // bold [0,4)
  const t = tx({ origin: "a", agent: "a" }, removeMark(beforeRemove, 1, 3, "bold", pid("a", 20)));
  const after = apply(beforeRemove, t); // bold [0,1) + [3,4); [1,3) unbolded
  const undone = apply(after, undoTx(t, beforeRemove));
  expect(treeStr(undone)).toBe(treeStr(beforeRemove)); // [1,3) bold again
});

test("link (non-expanding config) undo restores exact boundaries", () => {
  // `link` uses configFor's non-expanding bias (startBias:"before", endBias:"after"), unlike the
  // default expanding bias used by bold. The base-diff invert (diffMarks, mark-invert.ts) must
  // inherit the TYPE's bias config via addMark/removeMark(..., type, ...) rather than a
  // hardcoded default.
  const before: Doc = doc(text(pid("base", 0), "abcd")); // no marks at all
  const t = tx({ origin: "a", agent: "a" }, addMark(before, 1, 3, "link", pid("a", 10), "https://example.com"));
  const after = apply(before, t);
  const undone = apply(after, undoTx(t, before));
  expect(treeStr(undone)).toBe(treeStr(before));
});

// ADR 012 (v1 asymmetric LWW semantic): undo emits a FRESH counter-op carrying the UNDOING
// agent's id, not the original op's agent. At an overlap with a concurrent peer's mark, that
// counter-op competes for LWW exactly like any other op — via `pidCompare` (agent-first, then
// counter). So whether an undo "wins" the overlap depends entirely on how the undoing agent's
// name compares to the peer's, not on any undo-specific precedence rule. Both directions below
// pin that asymmetry so it's a documented, tested characteristic rather than an implicit
// consequence someone could regress without noticing.
test("cross-agent overlap, ADR 012: higher-agent peer survives the undo", () => {
  const d0: Doc = doc(text(pid("base", 0), "abcd"));
  // Concurrent peer "zz" (> "me") marks [1,3) with "u"; already merged into `before`.
  const peerOp = addMark(d0, 1, 3, "link", pid("zz", 5), "u");
  const before = apply(d0, tx({ origin: "zz", agent: "zz" }, peerOp));
  // "me" marks [0,4) with "v" — the op we will undo.
  const t = tx({ origin: "me", agent: "me" }, addMark(before, 0, 4, "link", pid("me", 10), "v"));
  const after = apply(before, t);
  const undone = apply(after, undoTx(t, before));
  // The undo's counter-op carries agent "me" (< "zz"), so it loses agent-first LWW to the
  // peer's op at the overlap: [1,3) shows the peer's value "u", not "me"'s restored value.
  expect(attributesAt(undone, 1)["link"]).toBe("u");
  expect(attributesAt(undone, 2)["link"]).toBe("u");
  expect(treeStr(undone)).toBe(treeStr(before));
});

// Regression for the default-allocator collision history documented in mark-invert.ts: the
// DEFAULT allocator path (no explicit `alloc` passed to `invert`) must still produce a
// counter-op that OUTRANKS the op it's undoing, even in the common case of undoing the
// agent's own most-recent mark op with sequentially-allocated (no-gap) counters.
// Deliberately does NOT pass an `alloc` — that's the whole point of exercising `invert`'s
// built-in `fallbackAlloc` default.
test("default allocator: undoing agent's own most-recent mark op is not a no-op", () => {
  let d: Doc = doc(text(pid("base", 0), "abcd"));
  // agent "a" adds bold [0,2) as op #0, then bold [1,4) as op #1 (the op to undo).
  d = apply(d, tx({ origin: "a", agent: "a" }, addMark(d, 0, 2, "bold", pid("a", 0), true)));
  const before = d;
  const t = tx({ origin: "a", agent: "a" }, addMark(before, 1, 4, "bold", pid("a", 1), true));
  const after = apply(before, t);
  const i = invert(t, before); // NO explicit allocator: exercises `invert`'s default `fallbackAlloc`.
  if (i.barrier) throw new Error("barrier");
  const undone = apply(after, i.tx);
  // [2,4) must NOT still be bold after the undo.
  expect(attributesAt(undone, 2)["bold"]).toBeUndefined();
  expect(treeStr(undone)).toBe(treeStr(before));
});

test("cross-agent overlap, ADR 012: lower-agent peer masked by the undo", () => {
  const d0: Doc = doc(text(pid("base", 0), "abcd"));
  // Concurrent peer "aa" (< "me") marks [1,3) with "u"; already merged into `before`.
  const peerOp = addMark(d0, 1, 3, "link", pid("aa", 5), "u");
  const before = apply(d0, tx({ origin: "aa", agent: "aa" }, peerOp));
  // "me" marks [0,4) with "v" — the op we will undo.
  const t = tx({ origin: "me", agent: "me" }, addMark(before, 0, 4, "link", pid("me", 10), "v"));
  const after = apply(before, t);
  const undone = apply(after, undoTx(t, before));
  // The undo's counter-op carries agent "me" (> "aa"), so it WINS agent-first LWW over the
  // peer's op at the overlap — masking "aa"'s op even though the resulting value ("u") happens
  // to equal "me"'s restored (base) value, since that's what `before` held there.
  expect(attributesAt(undone, 1)["link"]).toBe("u");
  expect(attributesAt(undone, 2)["link"]).toBe("u");
  expect(treeStr(undone)).toBe(treeStr(before));
});
