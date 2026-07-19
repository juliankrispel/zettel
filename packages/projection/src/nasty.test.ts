import { expect, test } from "vitest";
import { pid, marker, text, doc, spliceAt, turnInto, indent, tx, compose, apply, rebase, type Transaction } from "@zettel/model";
import { project } from "./project.js";

const meta = (a: string) => ({ origin: a, agent: a });
const shape = (d: ReturnType<typeof doc>) =>
  project(d).children.map((b) => `${b.blockType}(${b.children.length})[${b.inline.map((i: any) => i.text ?? "").join("")}]`).join(",");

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

test("concurrent indent + turn-into + split converge to the same projected tree", () => {
  const base = doc(marker(pid("a", 0), "list"), marker(pid("a", 1), "list-item", {}, pid("a", 0)), text(pid("a", 2), "x"));
  const t1 = tx(meta("a"), turnInto(base, pid("a", 1), "heading", pid("a", 10))); // turn the item into a heading
  const t2 = tx(meta("b"), indent(base, pid("a", 1), "root", pid("b", 10)));      // move it to root
  const t3 = tx(meta("c"), spliceAt(base, 3, 0, [marker(pid("c", 0), "list-item", {}, pid("a", 0))])); // split: new item
  const orderA = applyAll(base, [t1, t2, t3]);
  const orderB = applyAll(base, [t3, t2, t1]);
  expect(() => project(orderA)).not.toThrow();
  expect(() => project(orderB)).not.toThrow();
  expect(shape(orderA)).toBe(shape(orderB));
});
