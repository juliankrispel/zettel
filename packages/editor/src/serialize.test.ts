import { test, expect } from "vitest";
import { doc, marker, text, pid, tx, apply, spliceAt, createAllocator, emptyHistory, commit, materialize, island, type Doc } from "@zettel/model";
import { project, undo } from "@zettel/test-islands/bound";
import { serialize, deserialize } from "./serialize.js";

// A doc with an edit + an undo, so tombstones (deleted runs + livenessId) are present.
const withTombstones = (): Doc => {
  let d: Doc = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"));
  const alloc = createAllocator("a", 100);
  let h = emptyHistory("a");
  const t = tx({ origin: "user", peer: "a", undoGroup: "g" }, spliceAt(d, 6, 0, [text(pid("ins", 0), " world")]));
  const before = d; d = apply(d, t); h = commit(h, t, before);
  const u = undo(h, d, alloc, 0); return u.doc; // " world" now tombstoned
};

test("round-trip preserves materialize, project, and run count (tombstones included)", () => {
  const d = withTombstones();
  expect([...d.store.runs()].some((r) => r.deleted)).toBe(true); // precondition: a tombstone exists
  const d2 = deserialize(serialize(d));
  expect(materialize(d2)).toBe(materialize(d));
  expect(project(d2)).toEqual(project(d)); // not JSON text: a parsed id lists its keys in stored (sorted) order
  expect([...d2.store.runs()].length).toBe([...d.store.runs()].length);
});

test("deserialize rejects an unknown format version", () => {
  const bad = JSON.stringify({ v: 999, runs: [], markOps: [] });
  expect(() => deserialize(bad)).toThrow();
});

test("serialize round-trips a doc containing an island run (@zettel/model handles slots recursively)", () => {
  // Build a doc containing an island (a run whose slots nest full Docs).
  const slotDoc = doc(marker(pid("s", 0), "paragraph"), text(pid("s", 1), "cap"));
  const d = doc(marker(pid("a", 0), "paragraph"), island(pid("a", 1), "figure", {}, { caption: slotDoc }));
  const s = serialize(d);
  expect(serialize(deserialize(s))).toBe(s); // byte fixpoint

  // semantic check: the island run and its nested slot Doc are reconstructed
  const back = deserialize(s);
  const isl = [...back.store.runs()].find((r) => r.kind === "island") as import("@zettel/model").IslandRun | undefined;
  if (!isl) throw new Error("expected island run to survive round-trip");
  const captionDoc = isl.slots["caption"];
  if (!captionDoc) throw new Error("expected caption slot");
  expect([...captionDoc.store.runs()].some((r) => r.kind === "text" && r.text === "cap")).toBe(true);
});
