import { describe, expect, test } from "vitest";
import { createAllocator, pid, type PositionId } from "./ids.js";
import { doc, text } from "./fixtures.js";
import { isDeleted, type Doc } from "./doc.js";
import { attributesAt } from "./marks.js";
import { apply, type Transaction } from "./transaction.js";
import { commit, emptyHistory, type History } from "./history.js";
import { addMark, redo, undo } from "@zettel/test-islands/bound";
import { serialize } from "./serialize.js";
import { marker, materialize, positionCount, spliceAt } from "./index.js";

// Undo and redo are fresh writes: each is stamped with the clock its caller hands it, so an undo
// wins a last-writer-wins race by being the later write, not by its author's name.

const P = pid("t", 0); // the contested position
const meta = (peer: string, clock: number): Transaction["meta"] =>
  clock === 0 ? { origin: "t", peer } : { origin: "t", peer, clock };
const lastEntry = (h: History) => h.log[h.log.length - 1]!;

const splice = (kind: "del" | "rev", peer: string, livenessId: PositionId, clock: number): Transaction => ({
  meta: meta(peer, clock),
  ops: [{
    op: "splice",
    deleteIds: kind === "del" ? [P] : [],
    ...(kind === "rev" ? { reviveIds: [P] } : {}),
    livenessId,
  }],
});

describe("undo and redo take a clock", () => {
  const setupDelete = () => {
    const alloc = createAllocator("a", 1);
    const base: Doc = doc(text(P, "abc"));
    const t = splice("del", "a", alloc.alloc(1)[0]!, 1);
    const d = apply(base, t);
    const h = commit(emptyHistory("a"), t, base);
    return { alloc, d, h };
  };

  test("an undo carries the clock it was given", () => {
    const { alloc, d, h } = setupDelete();
    const r = undo(h, d, alloc, 9);
    expect(lastEntry(r.history).kind).toBe("undo");
    expect(lastEntry(r.history).tx.meta.clock).toBe(9);
  });

  test("the applied undo transaction is the one the history stores", () => {
    const { alloc, d, h } = setupDelete();
    const r = undo(h, d, alloc, 9);
    // Re-applying the stored entry to its base reproduces the undo's document, clock stamps and all.
    const e = lastEntry(r.history);
    expect(serialize(apply(e.base, e.tx))).toBe(serialize(r.doc));
    expect(serialize(r.doc)).toContain('"clock":9');
  });

  test("an undo at clock 0 carries no clock key", () => {
    const alloc = createAllocator("a", 1);
    const base: Doc = doc(text(P, "abc"));
    const t = splice("del", "a", alloc.alloc(1)[0]!, 0);
    const h = commit(emptyHistory("a"), t, base);
    const r = undo(h, apply(base, t), alloc, 0);
    expect("clock" in lastEntry(r.history).tx.meta).toBe(false);
    expect(isDeleted(r.doc, P)).toBe(false);
  });

  test("undo of an edit a higher-named peer has since stamped takes effect", () => {
    const { alloc, d, h } = setupDelete();
    // z revives then re-deletes P at clocks 2 and 3: z now holds P's liveness register.
    const z1 = apply(d, splice("rev", "z", pid("z", 1), 2));
    const z2 = apply(z1, splice("del", "z", pid("z", 2), 3));
    expect(isDeleted(z2, P)).toBe(true);
    const r = undo(h, z2, alloc, 4);
    expect(isDeleted(r.doc, P)).toBe(false);
  });

  describe("marks", () => {
    const base0: Doc = doc(text(P, "abcdef"));
    // z adds bold at clock 1; then a adds bold="low" at clock 2 and commits it to a's history.
    const zBold: Transaction = { meta: meta("z", 1), ops: [addMark(base0, 1, 4, "bold", pid("z", 1), "high")] };
    const base = apply(base0, zBold);
    const setupMark = () => {
      const alloc = createAllocator("a", 1);
      const t: Transaction = { meta: meta("a", 2), ops: [addMark(base, 1, 4, "bold", alloc.alloc(1)[0]!, "low")] };
      const d = apply(base, t);
      const h = commit(emptyHistory("a"), t, base);
      return { alloc, d, h };
    };

    test("a's mark won by clock alone", () => {
      const { d } = setupMark();
      expect(attributesAt(d, 1)["bold"]).toBe("low");
    });

    test("undoing a mark that won only by clock removes it", () => {
      const { alloc, d, h } = setupMark();
      const r = undo(h, d, alloc, 3);
      for (const o of [1, 2, 3]) expect(attributesAt(r.doc, o)["bold"]).toBe("high");
      expect(lastEntry(r.history).tx.meta.clock).toBe(3);
    });

    test("redo carries its clock and wins", () => {
      const { alloc, d, h } = setupMark();
      const u = undo(h, d, alloc, 3);
      const r = redo(u.history, u.doc, alloc, 5);
      expect(lastEntry(r.history).kind).toBe("redo");
      expect(lastEntry(r.history).tx.meta.clock).toBe(5);
      for (const o of [1, 2, 3]) expect(attributesAt(r.doc, o)["bold"]).toBe("low");
    });
  });
});

// `invert`'s base-diff folds the inverse's splices (`D`) at the transaction's own clock. A
// transaction that both deletes and adds a mark over a region a higher-named peer bolded by an
// earlier clock is the shape that needs it: folded at clock 0, the diff misreads what the
// transaction won, and undo no longer restores the pre-edit document.
describe("invert's splice fold resolves at the transaction's clock", () => {
  test("delete + bold in one clocked transaction over a peer's earlier bold undoes to the exact pre-edit document", () => {
    const snap = (d: Doc): string =>
      `${materialize(d)}|${Array.from({ length: positionCount(d) }, (_, o) => JSON.stringify(attributesAt(d, o))).join("")}`;
    let d: Doc = doc(marker(pid("s", 0), "paragraph"), text(pid("s", 1), "hello world"));
    d = apply(d, { meta: meta("zz", 1), ops: [addMark(d, 1, 5, "bold", pid("zz", 1), true)] });
    const alloc = createAllocator("a", 1);
    const before = d;
    const t: Transaction = {
      meta: meta("a", 2),
      ops: [spliceAt(d, 1, 2, undefined, undefined, undefined, alloc.alloc(1)[0]!), addMark(d, 4, 9, "bold", alloc.alloc(1)[0]!, true)],
    };
    d = apply(d, t);
    expect(snap(d)).not.toBe(snap(before));
    const r = undo(commit(emptyHistory("a"), t, before), d, alloc, 3);
    expect(materialize(r.doc)).toBe(materialize(before));
    expect(snap(r.doc)).toBe(snap(before));
  });
});
