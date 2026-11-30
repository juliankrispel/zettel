import { expect, test } from "vitest";
import { apply, doc, liveBlockIds, marker, pid, revive, spliceAt, text, tx } from "./index.js";

const three = () =>
  doc(marker(pid("m", 0), "paragraph"), text(pid("t", 0), "a"), marker(pid("m", 1), "paragraph"), marker(pid("m", 2), "paragraph"));

test("liveBlockIds lists the live block markers in order, skipping text and deleted markers", () => {
  const d = three();
  expect(liveBlockIds(d)).toEqual([pid("m", 0), pid("m", 1), pid("m", 2)]);

  const gone = apply(d, tx({ peer: "a", origin: "test" }, spliceAt(d, 2, 1, undefined, undefined, undefined, pid("a", 0))));
  expect(liveBlockIds(gone)).toEqual([pid("m", 0), pid("m", 2)]);

  const back = apply(gone, tx({ peer: "a", origin: "test" }, revive(gone, [pid("m", 1)], pid("a", 1))));
  expect(liveBlockIds(back)).toEqual([pid("m", 0), pid("m", 1), pid("m", 2)]);
});

test("liveBlockIds of an empty document is empty", () => {
  expect(liveBlockIds(doc())).toEqual([]);
});
