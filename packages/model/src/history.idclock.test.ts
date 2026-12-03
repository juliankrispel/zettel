import { test, expect } from "vitest";
import fc from "fast-check";
import {
  doc, marker, text, pid, apply, attributesAt, tx, createAllocator,
  emptyHistory, commit, positionCount, type Doc, type History,
} from "./index.js";
import { addMark, removeMark, undo, redo } from "@zettel/test-islands/bound";

const D = () => doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "hello"));

// One shared allocator for edits AND undo/redo — the whole point.
test("re-apply after undo: bold -> undo -> bold again takes effect", () => {
  const alloc = createAllocator("user", 1);
  let d: Doc = D(); let h: History = emptyHistory("user");
  const a1 = alloc.alloc(1)[0]!;
  const b1 = d; const t1 = tx({ origin: "user", peer: "user" }, addMark(d, 1, 6, "bold", a1, true));
  d = apply(d, t1); h = commit(h, t1, b1);
  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  expect(attributesAt(d, 1).bold).toBeUndefined();
  const a2 = alloc.alloc(1)[0]!;
  const b2 = d; const t2 = tx({ origin: "user", peer: "user" }, addMark(d, 1, 6, "bold", a2, true));
  d = apply(d, t2); h = commit(h, t2, b2);
  expect(attributesAt(d, 1).bold, "re-bold after undo must win").toBe(true);
});

test("toggle after redo: bold -> undo -> redo -> un-bold takes effect", () => {
  const alloc = createAllocator("user", 1);
  let d: Doc = D(); let h: History = emptyHistory("user");
  const a1 = alloc.alloc(1)[0]!;
  const b1 = d; const t1 = tx({ origin: "user", peer: "user" }, addMark(d, 1, 6, "bold", a1, true));
  d = apply(d, t1); h = commit(h, t1, b1);
  ({ doc: d, history: h } = undo(h, d, alloc, 0));
  ({ doc: d, history: h } = redo(h, d, alloc, 0));
  expect(attributesAt(d, 1).bold).toBe(true);
  const a2 = alloc.alloc(1)[0]!;
  const b2 = d; const t2 = tx({ origin: "user", peer: "user" }, removeMark(d, 1, 6, "bold", a2));
  d = apply(d, t2); h = commit(h, t2, b2);
  expect(attributesAt(d, 1).bold, "un-bold after redo must win").toBeUndefined();
});

test("peer guard: undo/redo with a foreign-peer allocator throws", () => {
  let d: Doc = D(); let h: History = emptyHistory("user");
  const a1 = pid("user", 5);
  const b1 = d; const t1 = tx({ origin: "user", peer: "user" }, addMark(d, 1, 6, "bold", a1, true));
  d = apply(d, t1); h = commit(h, t1, b1);
  expect(() => undo(h, d, createAllocator("other", 1), 0)).toThrow();
});

// PROPERTY: a mark toggle always reflects the latest gesture, regardless of undo/redo history.
test("property: mark toggle survives arbitrary undo/redo interleaving", () => {
  fc.assert(fc.property(
    fc.array(fc.constantFrom<"toggle" | "undo" | "redo">("toggle", "toggle", "undo", "redo"), { minLength: 1, maxLength: 20 }),
    fc.array(fc.record({ lo: fc.nat({ max: 5 }), hi: fc.nat({ max: 6 }) }), { minLength: 20, maxLength: 20 }),
    (steps, ranges) => {
      const alloc = createAllocator("user", 1);
      let d: Doc = D(); let h: History = emptyHistory("user");
      let ri = 0;
      for (const step of steps) {
        if (step === "undo") ({ doc: d, history: h } = undo(h, d, alloc, 0));
        else if (step === "redo") ({ doc: d, history: h } = redo(h, d, alloc, 0));
        else {
          const r = ranges[ri++ % ranges.length]!;
          const lo = Math.min(r.lo, r.hi), hi = Math.max(r.lo, r.hi);
          if (hi <= lo) continue;
          // toggle by current state, like the view
          let full = true;
          for (let o = lo; o < hi; o++) if (attributesAt(d, o).bold !== true) { full = false; break; }
          const id = alloc.alloc(1)[0]!;
          const change = full ? removeMark(d, lo, hi, "bold", id) : addMark(d, lo, hi, "bold", id, true);
          const before = d; const t = tx({ origin: "user", peer: "user" }, change);
          d = apply(d, t); h = commit(h, t, before);
          // the gesture must have taken effect: every offset reflects the intended post-toggle state
          for (let o = lo; o < hi; o++) {
            expect(attributesAt(d, o).bold, `offset ${o} after ${full ? "remove" : "add"}`).toBe(full ? undefined : true);
          }
        }
      }
      return true;
    }),
    { numRuns: 3000, endOnFailure: true },
  );
});
