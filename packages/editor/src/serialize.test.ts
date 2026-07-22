import { test, expect } from "vitest";
import { doc, marker, text, pid, tx, apply, spliceAt, createAllocator, emptyHistory, commit, undo, materialize, island, type Doc } from "@zettel/model";
import { project } from "@zettel/projection";
import { serialize, deserialize } from "./serialize.js";

// A doc with an edit + an undo, so tombstones (deleted runs + livenessId) are present.
const withTombstones = (): Doc => {
  let d: Doc = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hello"));
  const alloc = createAllocator("a", 100);
  let h = emptyHistory("a");
  const t = tx({ origin: "user", agent: "a", undoGroup: "g" }, spliceAt(d, 6, 0, [text(pid("ins", 0), " world")]));
  const before = d; d = apply(d, t); h = commit(h, t, before);
  const u = undo(h, d, alloc); return u.doc; // " world" now tombstoned
};

test("round-trip preserves materialize, project, and run count (tombstones included)", () => {
  const d = withTombstones();
  expect([...d.store.runs()].some((r) => r.deleted)).toBe(true); // precondition: a tombstone exists
  const d2 = deserialize(serialize(d));
  expect(materialize(d2)).toBe(materialize(d));
  expect(JSON.stringify(project(d2))).toBe(JSON.stringify(project(d)));
  expect([...d2.store.runs()].length).toBe([...d.store.runs()].length);
});

test("deserialize rejects an unknown format version", () => {
  const bad = JSON.stringify({ v: 999, runs: [], markOps: [] });
  expect(() => deserialize(bad)).toThrow();
});

test("serialize throws on an island run (named deferral, no silent corruption)", () => {
  // Build a doc containing an island (a run whose slots nest full Docs).
  const slotDoc = doc(marker(pid("s", 0), "paragraph"), text(pid("s", 1), "cap"));
  const d = doc(marker(pid("a", 0), "paragraph"), island(pid("a", 1), "figure", {}, { caption: slotDoc }));
  expect(() => serialize(d)).toThrow(/island/i);
});
