import { expect, test } from "vitest";
import { pid, text, doc, anchorAt, attributesAt, type Doc, type MarkOp } from "@zettel/model";
import { buildMarkIndex, createPositionIndexedMarkIndex } from "./mark-index.js";

// ADR 019 — both mark indexes must resolve retirement identically to attributesAt. The indexes
// are where retirement is easiest to get subtly wrong: one resolves everything up front, the
// other streams ops in and must cope with a retirement arriving on EITHER side of its target.

const IMPORT = "import/html";
const MIGRATE = "cc/gloss-migrate"; // sorts BELOW import/html — the inversion the ADR exists for

const base = doc(text(pid(IMPORT, 1), "abc")); // offsets 0..2; "b" = [1,2)
const start = anchorAt(base, 1, "before");
const end = anchorAt(base, 2, "after");

const original: MarkOp = { id: pid(IMPORT, 50), type: "gloss", action: "add", start, end, value: "a slip" };
const retire: MarkOp = { id: pid(MIGRATE, 0), type: "gloss", action: "remove", start, end, target: original.id };
const replacement: MarkOp = { id: pid(MIGRATE, 1), type: "gloss", action: "add", start, end, value: "handle:1" };

const withOps = (ops: MarkOp[]): Doc => ({ ...base, markOps: ops });

test("fixture: the un-retired doc really does read the original through both indexes", () => {
  const only = withOps([original]);
  expect(attributesAt(only, 1)["gloss"]).toBe("a slip");
  expect(buildMarkIndex(only).attrsAt(1)["gloss"]).toBe("a slip");
  expect(createPositionIndexedMarkIndex(only).attrsAt(1)["gloss"]).toBe("a slip");
});

test("buildMarkIndex.attrsAt equals attributesAt across retirement, at every offset", () => {
  const d = withOps([original, retire, replacement]);
  const idx = buildMarkIndex(d);
  for (let off = 0; off < 4; off++) {
    expect(idx.attrsAt(off), `offset ${off}`).toEqual(attributesAt(d, off));
  }
  expect(idx.attrsAt(1)["gloss"]).toBe("handle:1");
});

test("overlap() never reports a retired op or an id-form remove — the foldAttrsAt contract", () => {
  // foldAttrsAt is deliberately retirement-UNAWARE; its correctness rests entirely on overlap()
  // having already excluded non-claims. That contract is implicit in the types, so it is pinned
  // here explicitly rather than left to be rediscovered.
  const d = withOps([original, retire, replacement]);
  for (const [name, idx] of [
    ["buildMarkIndex", buildMarkIndex(d)] as const,
    ["createPositionIndexedMarkIndex", createPositionIndexedMarkIndex(d)] as const,
  ]) {
    expect(idx.overlap(0, 3).map((m) => m.op), name).toEqual([replacement]);
  }
});

test("incremental index: a retirement arriving AFTER its target still retires it", () => {
  const idx = createPositionIndexedMarkIndex(withOps([original]));
  expect(idx.attrsAt(1)["gloss"], "precondition: live before the retirement lands").toBe("a slip");
  idx.addOps(withOps([original, retire, replacement]), [retire, replacement]);
  expect(idx.attrsAt(1)["gloss"]).toBe("handle:1");
});

test("incremental index: a retirement arriving BEFORE its target still retires it", () => {
  // Out-of-order delivery is exactly what the grow-only set buys: the set is consulted at QUERY
  // time, so the target is checked against a retirement that was already recorded.
  const idx = createPositionIndexedMarkIndex(withOps([retire]));
  idx.addOps(withOps([retire, original, replacement]), [original, replacement]);
  expect(idx.attrsAt(1)["gloss"]).toBe("handle:1");
});

test("incremental index: a pass carrying ONLY retirements still bites", () => {
  // A retirement indexes nothing into byStart/byEnd, so this is the pass most likely to be
  // silently dropped by an `if (nothing was inserted) return` shortcut.
  const idx = createPositionIndexedMarkIndex(withOps([original]));
  idx.addOps(withOps([original, retire]), [retire]);
  expect(idx.attrsAt(1)["gloss"]).toBeUndefined();
});
