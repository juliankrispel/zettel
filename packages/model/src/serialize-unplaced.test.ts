import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { doc, text, marker, island } from "./fixtures.js";
import { pid } from "./ids.js";
import { tx, apply } from "./transaction.js";
import { addMark } from "./marks.js";
import type { Op } from "./ops.js";
import type { IslandRun } from "./runs.js";
import { serialize, deserialize } from "./serialize.js";

// G7 (spec §6, task-8-brief.md Step 1): serialization v2 for `doc.unplaced`. Emission is
// version-by-content — v1/no-key when the map is empty (byte-identical to every pre-Task-8
// record), v2 + the `unplaced` key otherwise — so a stale reader keeps reading everything it
// always could, and only refuses loudly on a construct it genuinely cannot represent.

// Belt-and-braces duplicate of packages/marginalia/src/pre-ship-reading.test.ts's own
// byte-identity assertion (Task 6's G2) — that file stays the frozen v1-emission proof; this
// one pins the SAME property at the model layer, where the emission rule actually lives.
test("v1 emission for unplaced-free docs is byte-identical to the frozen fixture", () => {
  const frozen = readFileSync(
    new URL("../../marginalia/test-fixtures/pre-ship.doc.json", import.meta.url),
    "utf8",
  );
  expect(serialize(deserialize(frozen))).toBe(frozen);
});

test("a doc carrying an unplaced island round-trips at v2, canonically (serialize∘deserialize∘serialize is identity)", () => {
  // Body slot carries a real inline mark, so the recursive docBody/runToSer machinery that
  // handles a PLACED island's slots is proven to handle an UNPLACED island's slots identically.
  let body = doc(marker(pid("r", 0), "paragraph"), text(pid("r", 1), "nice point"));
  body = apply(body, tx({ origin: "e", agent: "r" }, addMark(body, 0, 4, "bold", pid("r", 20), true)));
  const thread = island(pid("julian", 10), "comment-thread", { resolved: false }, { body });

  const base = doc(marker(pid("p", 0), "paragraph"), text(pid("p", 1), "hello world"));
  const withThread = apply(
    base,
    tx({ origin: "comment", agent: "julian" }, { op: "island-file", island: thread } as Op),
  );
  expect(withThread.unplaced.size).toBe(1);

  const s1 = serialize(withThread);
  expect((JSON.parse(s1) as { v: unknown }).v).toBe(2);

  const back = deserialize(s1);
  expect(back.unplaced.size).toBe(1);
  const isl = [...back.unplaced.values()][0] as IslandRun;
  expect(isl.islandType).toBe("comment-thread");
  expect((isl.slots["body"]?.markOps ?? []).length).toBe(1); // the slot mark survived

  const s2 = serialize(back);
  expect(s2).toBe(s1); // canonical fixpoint — serialize∘deserialize∘serialize is identity
});

test("v2 with no unplaced key deserializes to an empty map; v3 refuses loudly with the version in the message", () => {
  const d = deserialize('{"v":2,"runs":[],"markOps":[]}');
  expect(d.unplaced.size).toBe(0);
  expect(() => deserialize('{"v":3,"runs":[],"markOps":[]}')).toThrow(
    /unsupported doc format version 3 \(expected 1 or 2\)/,
  );
});
