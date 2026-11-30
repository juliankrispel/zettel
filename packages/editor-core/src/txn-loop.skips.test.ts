import { expect, test } from "vitest";
import { apply, doc, marker, text, island, materialize, pid, spliceAt, tx, type Op, type Skip } from "@zettel/model";
import { createTxnLoop } from "./txn-loop.js";

// txn-loop's applyExternal -- the path a host folds every network-delivered peer transaction
// through -- passes the host's skip sink to `apply`. This test pins that it reports a peer's
// model-level skips, not only hook-threw.
//
// A type name declared nowhere in the repo. The island needs its own id: the preceding text
// already occupies counter 2.
const UNREGISTERED = "no-such-island-type/v1";

const base = doc(
  marker(pid("julian", 0), "paragraph"),
  text(pid("julian", 1), "hello"),
  island(pid("julian", 20), UNREGISTERED),
);

test("through applyExternal, an op of a kind this version does not know is skipped, reported, and the rest of the transaction applies", () => {
  const unknown = { op: "future", payload: { anything: 1 } } as unknown as Op;
  const known = spliceAt(base, 6, 0, [text(pid("peer", 1), "!")]);
  const skips: Skip[] = [];
  const loop = createTxnLoop(base, { peer: "obs", onSkip: (s) => skips.push(s) });
  expect(() => loop.applyExternal(tx({ origin: "user", peer: "peer" }, unknown, known), {})).not.toThrow();
  expect(skips.map((s) => s.code)).toEqual(["unknown-op"]);
  expect(materialize(loop.getDoc())).toBe(materialize(apply(base, tx({ origin: "user", peer: "peer" }, known))));
  expect(materialize(loop.getDoc())).not.toBe(materialize(base));
});

test("the live editor's replay (applyExternal) reports a peer's model-level skip too", () => {
  // A peer's write into the slot of an island this doc does not hold.
  const intoAbsent: Op = {
    op: "splice", deleteIds: [], insert: { after: "doc-start", content: [marker(pid("julian", 31), "paragraph")] },
    path: [{ islandId: pid("julian", 99), slotId: "body" }],
  };
  const skips: Skip[] = [];
  const loop = createTxnLoop(base, { peer: "obs", onSkip: (s) => skips.push(s) });

  const ok = loop.applyExternal(tx({ origin: "user", peer: "julian" }, intoAbsent), {});

  expect(ok).toBe(true);
  expect(materialize(loop.getDoc())).toBe(materialize(base)); // the skipped op is a no-op
  expect(skips.map((s) => s.code)).toEqual(["island-absent"]);
});
