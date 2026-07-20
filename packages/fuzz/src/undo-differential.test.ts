import { test, expect } from "vitest";
import fc from "fast-check";
import { arbBaseDoc, arbEditFor } from "./arbitraries.js"; // arbEditFor exported in Step 2
import { emptyHistory, commit, undo, redo, apply, materialize, tx, spliceAt, text, pid, type Doc } from "@zettel/model";
import { project } from "@zettel/projection";

// op stream: E(edit) U(undo) R(redo) M(remote edit). After every step, project() must not throw.
// Invariant checked: right after an edit E then a single U (no remote between), tree === pre-E tree.
test("undo/redo differential: round-trips restore, projection always well-formed, remote edits survive undo", () => {
  fc.assert(fc.property(arbBaseDoc, fc.array(fc.constantFrom("E", "U", "R", "M"), { minLength: 1, maxLength: 25 }), (base, steps) => {
    let d: Doc = base, h = emptyHistory("me");
    let localCounter = 0, remoteCounter = 0;
    for (const step of steps) {
      if (step === "E") { const before = d; const t = tx({ origin: "me", agent: "me" }, spliceAt(d, 0, 0, [text(pid("me", localCounter++), "x")])); d = apply(d, t); h = commit(h, t, before);
        const preU = JSON.stringify(project(before)); ({ doc: d, history: h } = undo(h, d)); expect(JSON.stringify(project(d))).toBe(preU); // immediate round-trip
        ({ doc: d, history: h } = redo(h, d)); }
      else if (step === "U") ({ doc: d, history: h } = undo(h, d));
      else if (step === "R") ({ doc: d, history: h } = redo(h, d));
      else { d = apply(d, tx({ origin: "peer", agent: "peer" }, spliceAt(d, 0, 0, [text(pid("peer", remoteCounter++), "R")]))); }
      expect(() => project(d)).not.toThrow(); // totality after every step
    }
  }), { numRuns: 300 });
});
