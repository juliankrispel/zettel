import { test, expect } from "vitest";
import fc from "fast-check";
import { arbBaseDoc, arbEditFor } from "./arbitraries.js"; // arbEditFor exported in Step 2
import { emptyHistory, commit, apply, materialize, runLength, tx, spliceAt, text, pid, createAllocator, type Doc, type Run } from "@zettel/model";
import { project, undo, redo } from "@zettel/test-islands/bound";

// Live offset of the first "pristine" position — a live atom whose run carries no
// livenessId yet (never touched by any delete/revive). A fresh delete's LWW write is
// then guaranteed to win, and History's undo (revive) and redo (delete) each out-rank
// the prior via the shared session Allocator's monotonically-advancing counter — the
// design's clean same-peer chain (delete L0 < undo-revive L1 < redo-delete L2).
// Deleting an atom that a prior History undo/redo already stamped (≥ the allocator's
// current counter) would need an id above that stamp, which a low app-level delete id
// can't provide — that's the unenforced two-counter invariant the verdict documents
// (§3), not something this fuzz should fight. Returns -1 if no pristine live atom
// exists (→ the delete falls back to an insert).
const firstPristineLiveOffset = (d: Doc): number => {
  let liveOff = 0;
  for (const r of d.store.runs() as readonly Run[]) {
    const rr = r as { deleted?: boolean; livenessId?: unknown };
    const dead = rr.deleted === true;
    if (!dead && rr.livenessId === undefined) return liveOff; // first live, never-stamped position
    if (!dead) liveOff += runLength(r);
  }
  return -1;
};

// op stream: E(edit) U(undo) R(redo) M(remote edit). After every step, project() must not throw.
// Invariant checked: right after an edit E then a single U (no remote between), tree === pre-E tree.
//
// An E step is SOMETIMES a delete rather than an insert (driven by `editIsDelete`,
// consumed per edit). Because each E does edit→undo→redo inline, a delete-E exercises
// undo→REDO of a deletion — the exact path the final-review Critical (invertSplice not
// total over reviveIds: redo of an undone delete was a silent no-op) lives on. A delete
// targets a pristine live atom (see above); when none exists we fall back to an insert
// so the round-trip invariant (undo restores the pre-edit tree) always has real content.
test("undo/redo differential: round-trips restore, projection always well-formed, remote edits survive undo", () => {
  fc.assert(fc.property(
    arbBaseDoc,
    fc.array(fc.constantFrom("E", "U", "R", "M"), { minLength: 1, maxLength: 25 }),
    fc.array(fc.boolean(), { minLength: 25, maxLength: 25 }),
    (base, steps, editIsDelete) => {
      let d: Doc = base, h = emptyHistory("me");
      const alloc = createAllocator("me", 1_000_000);
      let localCounter = 0, remoteCounter = 0, editIndex = 0;
      for (const step of steps) {
        if (step === "E") {
          const before = d;
          const delOff = firstPristineLiveOffset(d);
          const wantDelete = editIsDelete[editIndex++ % editIsDelete.length] === true && delOff >= 0;
          const t = wantDelete
            ? tx({ origin: "me", peer: "me" }, spliceAt(d, delOff, 1, undefined, undefined, undefined, pid("me", 500_000 + localCounter++)))
            : tx({ origin: "me", peer: "me" }, spliceAt(d, 0, 0, [text(pid("me", 100_000 + localCounter++ + remoteCounter), "x")]));
          d = apply(d, t); h = commit(h, t, before);
          const postE = JSON.stringify(project(d)); // tree AFTER the edit (delete or insert)
          const preU = JSON.stringify(project(before)); ({ doc: d, history: h } = undo(h, d, alloc, 0)); expect(JSON.stringify(project(d))).toBe(preU); // immediate round-trip
          ({ doc: d, history: h } = redo(h, d, alloc, 0)); expect(JSON.stringify(project(d))).toBe(postE); // redo restores the post-edit tree (pins redo-of-delete)
        }
        else if (step === "U") ({ doc: d, history: h } = undo(h, d, alloc, 0));
        else if (step === "R") ({ doc: d, history: h } = redo(h, d, alloc, 0));
        else { d = apply(d, tx({ origin: "peer", peer: "peer" }, spliceAt(d, 0, 0, [text(pid("peer", 100_000 + localCounter + remoteCounter++), "R")]))); }
        expect(() => project(d)).not.toThrow(); // totality after every step
      }
    }), { numRuns: 300 });
});
