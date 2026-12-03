import { expect, test } from "vitest";
import { doc, marker, materialize, pid, positionCount, spliceAt, text, tx, type Transaction } from "@zettel/model";
import type { TxnLoop } from "./txn-loop.js";
import { createTxnLoop } from "@zettel/test-islands/bound";

// A seed materialises an empty slot so it can be typed into. It is an ordinary commit that is
// not an undo step: the person did not do it.
const start = (): TxnLoop => createTxnLoop(doc(marker(pid("m", 0), "paragraph"), text(pid("m", 1), "xy")), { peer: "u" });

const edit = (loop: TxnLoop): void =>
  loop.commit(tx({ origin: "user", peer: "u" }, spliceAt(loop.getDoc(), 2, 0, [text(loop.alloc.alloc(1)[0]!, "A")])), "edit");

const seed = (loop: TxnLoop): void => {
  const d = loop.getDoc();
  loop.commit(tx({ origin: "seed", peer: "u" }, spliceAt(d, positionCount(d), 0, [marker(loop.alloc.alloc(1)[0]!, "paragraph")])), "dispatch");
};

test("a seed commit changes the doc and reaches onCommit but is not an undo step", () => {
  const loop = start();
  const seen: Transaction[] = [];
  loop.onCommit((t) => seen.push(t));
  edit(loop);
  seed(loop);
  loop.drainCommits();
  expect(materialize(loop.getDoc())).toBe(" xAy ");
  expect(seen.map((t) => t.meta.origin)).toEqual(["user", "seed"]);
  expect(loop.undoRedo("undo")).toBe(true);
  expect(materialize(loop.getDoc())).toBe(" xy ");
});

test("a seed commit does not clear redo", () => {
  const loop = start();
  edit(loop);
  loop.undoRedo("undo");
  seed(loop);
  expect(loop.undoRedo("redo")).toBe(true);
  expect(materialize(loop.getDoc())).toBe(" xAy ");
});
