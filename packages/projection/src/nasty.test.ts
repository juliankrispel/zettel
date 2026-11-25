import { expect, test } from "vitest";
import { pid, marker, text, doc, spliceAt, turnInto, indent, tx, compose, apply, rebase, type Transaction } from "@zettel/model";
import { project } from "./project.js";
import type { ChildNode } from "./tree.js";

const meta = (a: string) => ({ origin: a, agent: a });
// Recursive so sibling order/content at any depth is captured (a coarse, top-level-only
// shape can't distinguish two structurally-identical-but-differently-ordered children).
const shapeOf = (b: ChildNode): string =>
  // A shadow has no inline of its own; it is described by its type and members so a
  // convergence difference INSIDE a repaired list is still visible to this oracle.
  (b.kind === "shadow"
    ? `${b.blockType}(${b.children.length})[shadow]`
    : `${b.blockType}(${b.children.length})[${b.inline.map((i) => ("text" in i ? i.text : "")).join("")}]`) +
  (b.children.length ? `{${b.children.map(shapeOf).join(",")}}` : "");
const shape = (d: ReturnType<typeof doc>) => project(d).children.map(shapeOf).join(",");

// Apply concurrent txs (all from `base`) in `order`, rebasing each over the composed prefix already applied.
const applyAll = (base: ReturnType<typeof doc>, order: Transaction[]): ReturnType<typeof doc> => {
  let d = base;
  const applied: Transaction[] = [];
  for (const t of order) {
    const rebased = applied.length ? rebase(t, applied.reduce((acc, a) => compose(acc, a))) : t;
    d = apply(d, rebased);
    applied.push(rebased);
  }
  return d;
};

test("concurrent indent + turn-into + two conflicting splits converge to the same projected tree", () => {
  const base = doc(marker(pid("a", 0), "list"), marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "x"));
  const t1 = tx(meta("a"), turnInto(base, pid("a", 1), "heading", pid("a", 10)));   // mark
  const t2 = tx(meta("b"), indent(base, pid("a", 1), "root", pid("b", 10)));        // mark
  // Each split's new list-item carries distinguishing inline text ("c"/"d") so that a
  // tiebreak-order regression is actually observable in `shape` — two structurally
  // identical siblings swapping places would otherwise be invisible to the assertion.
  const t3 = tx(meta("c"), spliceAt(base, 3, 0, [marker(pid("c", 0), "list-item", {}, pid("a", 0)), text(pid("c", 1), "c")])); // split at end
  const t4 = tx(meta("d"), spliceAt(base, 3, 0, [marker(pid("d", 0), "list-item", {}, pid("a", 0)), text(pid("d", 1), "d")])); // ALSO at end -> coincident with t3, forces rebaseSplice
  const orderA = applyAll(base, [t1, t2, t3, t4]);
  const orderB = applyAll(base, [t4, t3, t2, t1]);
  expect(() => project(orderA)).not.toThrow();
  expect(() => project(orderB)).not.toThrow();
  expect(shape(orderA)).toBe(shape(orderB));
});
