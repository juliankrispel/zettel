import { expect, test } from "vitest";
import { doc, marker, text, pid, tx, spliceAt, positionCount, type Doc } from "@zettel/model";
import { createStore } from "./store.js";

const base: Doc = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hello"));

const insertAt = (agent: string, counter: number, d: Doc, at: number, s: string) =>
  tx({ origin: agent, agent }, spliceAt(d, at, 0, [text(pid(agent, counter), s)]));

test("debugApplyCount reports the apply() calls doc derivation actually made", () => {
  const store = createStore(base, { agent: "a" });
  expect(store.debugApplyCount(), "no derivation has happened yet").toBe(0);
  store.getDoc();
  expect(store.debugApplyCount(), "empty log derives with zero applies").toBe(0);

  store.applyExternal([
    { txn: insertAt("b", 0, base, 1, "X"), order: { seq: 1, agent: "b", counter: 0 }, consumed: 0 },
  ]);
  store.getDoc();
  expect(store.debugApplyCount(), "one logged txn == one apply").toBe(1);
});
