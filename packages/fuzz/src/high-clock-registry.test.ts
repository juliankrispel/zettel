// `highClock` is independent of the island registry: island props are scanned structurally, so
// neither WHEN a type is registered nor a facet that throws on malformed props can change or break
// what an engine mints next. Lives in fuzz because it needs both engines and a real island type.
import { expect, test } from "vitest";
import { doc, findIsland, island, marker, pid, text, tx, withClock, type Transaction } from "@zettel/model";
import { createStore, createTxnLoop } from "@zettel/editor-core";
import { commentThreadIsland, registerCommentIsland, setResolved, type CommentProps } from "@zettel/test-islands";

const C = pid("c", 1);

// Must run before anything in this file registers the comment type: the engine is built against
// an empty registry, the way a host that registers its islands after construction would.
test("an island type registered after the engine is built still lifts nextClock above its stamps", () => {
  // A stored document: a thread a higher-named peer resolved at clock 9.
  const thread = commentThreadIsland(C, doc(), { resolved: true, resolvedBy: withClock(pid("zz", 1), 9) });
  const loop = createTxnLoop(doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "hi"), thread), { agent: "aa" });
  registerCommentIsland();
  expect(loop.nextClock()).toBeGreaterThan(9);
  loop.commit(tx({ origin: "user", agent: "aa" }, setResolved(C, loop.alloc.alloc(1)[0]!, false)), "edit");
  expect((findIsland(loop.getDoc(), C)!.island.props as CommentProps).resolved).toBe(false);
});

const malformed = () => island(pid("peer", 1), "comment-thread", { proposal: {} }, {});

test("a peer island with malformed props does not make Store.getDoc throw", () => {
  registerCommentIsland();
  const s = createStore(doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "hi")), { agent: "u" });
  const ins: Transaction = {
    meta: { origin: "peer", agent: "peer" },
    ops: [{ op: "splice", deleteIds: [], insert: { after: pid("p", 1), content: [malformed()] } }],
  };
  expect(s.applyExternal([{ txn: ins, order: { seq: 1, agent: "peer", counter: 1 }, consumed: 1 }])).toBe(true);
  expect(() => s.getDoc()).not.toThrow();
  expect(findIsland(s.getDoc(), pid("peer", 1))).toBeDefined();
});

test("a seed holding an island with malformed props does not make createTxnLoop throw", () => {
  registerCommentIsland();
  const seed = doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "hi"), malformed());
  expect(() => createTxnLoop(seed, { agent: "u" })).not.toThrow();
  expect(createTxnLoop(seed, { agent: "u" }).nextClock()).toBe(1);
});
