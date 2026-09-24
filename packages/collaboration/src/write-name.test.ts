// A TXN FILENAME IS A WRITE'S NAME, and more than one surface needs to read it: the CLI's
// `read --changes`, the MCP door beside it, and the browser's change walk. One parser, here,
// beside the range helpers it is built from.
import { expect, test } from "vitest";
import { writeRangeOfName } from "./txn-io.ts";

test("a name is a seat and the counter range that write spent", () => {
  expect(writeRangeOfName("julian.695-705.json")).toEqual({ agent: "julian", from: 695, to: 705 });
});

test("the .json is optional, because a caller may hold either", () => {
  expect(writeRangeOfName("julian.695-705")).toEqual({ agent: "julian", from: 695, to: 705 });
});

test("a single-counter write needs no range token", () => {
  expect(writeRangeOfName("nik.4.json")).toEqual({ agent: "nik", from: 4, to: 4 });
});

// A SEAT IS NAMESPACED (cc/perf, advisor/claude), and a namespaced seat's writes live in a
// subdirectory — so the seat/range split is the LAST dot, never the first.
test("a namespaced seat keeps its namespace", () => {
  expect(writeRangeOfName("cc/perf.7-9.json")).toEqual({ agent: "cc/perf", from: 7, to: 9 });
});

// NOT A WRITE'S NAME: null rather than a guess. A caller that cannot tell the difference would
// report "these writes changed nothing" for a name it simply failed to read.
test("a name that is not a write's reads as none", () => {
  expect(writeRangeOfName("base.json")).toBeNull();
  expect(writeRangeOfName("julian.json")).toBeNull();
  expect(writeRangeOfName("julian.abc")).toBeNull();
  expect(writeRangeOfName("julian.3-")).toBeNull();
  expect(writeRangeOfName("")).toBeNull();
});

// Backwards is not a range. `rangeEnd` would happily answer, and a membership test built on it
// would then contain nothing at all — silently.
test("a range that runs backwards is refused", () => {
  expect(writeRangeOfName("julian.9-4")).toBeNull();
});
