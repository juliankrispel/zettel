import { expect, test } from "vitest";
import { addMark, apply, createAllocator, doc, island, marker, pid, serialize, spliceAt, text, tx, type Doc, type Run } from "@zettel/model";
import { createTxnLoop, type TxnLoop } from "./txn-loop.js";

const meta = { origin: "test", peer: "m" };
const slot = (top: number): Doc => doc(text(pid("m", top - 1), "ab"));
const withMark = (d: Doc, counter: number): Doc => apply(d, tx(meta, addMark(d, 0, 1, "bold", pid("m", counter))));
const figure = (props: Record<string, unknown>, body: Doc): Run => island(pid("m", 3), "figure", props, { body });

// Each doc holds ids up to counter 50 by peer `m`, and only one place in it carries the 50.
const docs: Record<string, Doc> = {
  "a text run's last id": doc(marker(pid("m", 0), "paragraph"), text(pid("m", 46), "hello")),
  "a slot's text": doc(marker(pid("m", 0), "paragraph"), figure({}, slot(50))),
  "a slot's mark op": doc(marker(pid("m", 0), "paragraph"), figure({}, withMark(slot(10), 50))),
  "island props": doc(marker(pid("m", 0), "paragraph"), figure({ ref: pid("m", 50) }, slot(10))),
  "a mark op": withMark(doc(marker(pid("m", 0), "paragraph"), text(pid("m", 1), "hi")), 50),
  "a run's liveness stamp": doc(marker(pid("m", 0), "paragraph"), { ...text(pid("m", 1), "hi"), deleted: true, livenessId: pid("m", 50) }),
  "an unplaced island": { ...doc(marker(pid("m", 0), "paragraph")), unplaced: new Map([["k", island(pid("m", 50), "figure")]]) },
};

const typeOne = (loop: TxnLoop): number => {
  const [id] = loop.alloc.alloc(1);
  const d = loop.getDoc();
  loop.commit(tx({ origin: "user", peer: loop.alloc.peer }, spliceAt(d, 1, 0, [text(id!, "Z")])), "edit");
  return id!.counter;
};

for (const [where, d] of Object.entries(docs)) {
  test(`a loop started on a doc written by others mints above every id in it (${where})`, () => {
    expect(typeOne(createTxnLoop(d, { peer: "u" }))).toBeGreaterThan(50);
  });

  test(`an injected allocator is seeded the same way (${where})`, () => {
    expect(typeOne(createTxnLoop(d, { alloc: createAllocator("u", 1) }))).toBeGreaterThan(50);
  });
}

test("two loops given the same two concurrent same-anchor inserts in different orders end identical", () => {
  const base = doc(marker(pid("m", 0), "paragraph"), text(pid("m", 1), "xy"));
  const a = tx({ origin: "a", peer: "a" }, spliceAt(base, 1, 0, [text(pid("a", 5), "A")]));
  const b = tx({ origin: "b", peer: "b" }, spliceAt(base, 1, 0, [text(pid("b", 5), "B")]));
  const one = createTxnLoop(base, { peer: "u" });
  const two = createTxnLoop(base, { peer: "u" });
  one.applyExternal([a, b], {});
  two.applyExternal([b, a], {});
  expect(serialize(one.getDoc())).toBe(serialize(two.getDoc()));
});
