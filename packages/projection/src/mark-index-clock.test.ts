import { expect, test } from "vitest";
import { pid, text, doc, tx, apply, attributesAt, positionCount, type Doc } from "@zettel/model";
import { addMark } from "@zettel/test-islands/bound";
import { buildMarkIndex, createPositionIndexedMarkIndex } from "./mark-index.js";

const base: Doc = doc(text(pid("t", 0), "abcdef"));
const add = (peer: string, clock: number, value: string) =>
  tx({ origin: "t", peer, clock }, addMark(base, 1, 4, "bold", pid(peer, 1), value));

test("the projection's mark index reports the clock winner, in both paths", () => {
  let d = apply(base, add("z", 1, "high"));
  const incremental = createPositionIndexedMarkIndex(d);
  incremental.addOps(d, d.markOps);
  const before = d.markOps.length;
  d = apply(d, add("a", 2, "low"));
  incremental.addOps(d, d.markOps.slice(before));
  const built = buildMarkIndex(d);
  for (let o = 0; o < positionCount(d); o++) {
    expect(built.attrsAt(o)).toEqual(attributesAt(d, o));
    expect(incremental.attrsAt(o)).toEqual(attributesAt(d, o));
  }
  expect(built.attrsAt(2)["bold"]).toBe("low");
  expect(incremental.attrsAt(2)["bold"]).toBe("low");
});
