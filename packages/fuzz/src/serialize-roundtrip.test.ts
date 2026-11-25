import { test } from "vitest";
import fc from "fast-check";

import { apply, rebase, serialize, deserialize, type Doc, type Run, type Transaction } from "@zettel/model";
import { project } from "@zettel/projection";
import {
  arbBaseDoc, arbConcurrentPair, arbIslandBase, arbIslandPair, arbMultiAgentBase, arbCrossPair,
  arbMarkerBase, arbMarkerPair,
} from "./arbitraries.js";
import { stableStringify } from "./properties.js";

// Full-space atom-identity comparator: compares every position's fields EXCEPT `slots`
// (recursed separately below) — kind, id, text, deleted, livenessId, attrs, props all included. This is deliberately
// NOT `project()` equality (that's asserted separately) and NOT markOps array-identity
// (append order is replica-dependent and immaterial to the value) — it is the raw
// live+dead atom sequence, which is exactly what the round-trip must preserve verbatim
// per ADR 015 ("a storage format, not a correction pass").
const withoutSlots = (r: Run): Record<string, unknown> => {
  const rest: Record<string, unknown> = { ...r };
  delete rest["slots"];
  return rest;
};

// One entry per POSITION, not per run. `serialize` is canonical: it coalesces adjacent text runs
// with equal attributes and contiguous ids, so run BOUNDARIES are not preserved by a round-trip
// and must not be compared. Every position's id, character, liveness and attributes are.
const atomsOf = (runs: readonly Run[]): Record<string, unknown>[] =>
  runs.flatMap((r) => {
    if (r.kind !== "text") return [withoutSlots(r)];
    const rest = withoutSlots(r);
    return Array.from({ length: r.text.length }, (_, i) => ({
      ...rest, text: r.text[i], startId: { agent: r.startId.agent, counter: r.startId.counter + i },
    }));
  });

const sameAtoms = (a: Doc, b: Doc): boolean => {
  if (stableStringify(atomsOf([...a.store.runs()])) !== stableStringify(atomsOf([...b.store.runs()]))) return false;
  // Islands are never coalesced, so they pair up in order on both sides.
  const ar = [...a.store.runs()].filter((r) => r.kind === "island");
  const br = [...b.store.runs()].filter((r) => r.kind === "island");
  if (ar.length !== br.length) return false;
  for (let i = 0; i < ar.length; i++) {
    const ra = ar[i]!, rb = br[i]!;
    if (ra.kind === "island" && rb.kind === "island") {
      for (const k of Object.keys(ra.slots)) {
        const sa = ra.slots[k], sb = rb.slots[k];
        if (!sa || !sb || !sameAtoms(sa, sb)) return false;
      }
    }
  }
  return true;
};

// THE GATE (Step 1): semantic round-trip (project() identity + full-space atom identity)
// AND byte fixpoint (re-serializing the round-tripped doc reproduces the exact same
// bytes) over one arbitrary Doc. Non-throwing internals surface as a thrown Error with a
// diff, same convention as packages/fuzz/src/properties.ts.
const assertRoundTrip = (d: Doc): void => {
  const s = serialize(d);
  const back = deserialize(s);

  const pd = stableStringify(project(d));
  const pb = stableStringify(project(back));
  if (pd !== pb) throw new Error(`round-trip: project() mismatch\n  before=${pd}\n  after =${pb}`);

  if (!sameAtoms(d, back)) {
    throw new Error(
      `round-trip: full-space atom identity mismatch\n  before=${stableStringify([...d.store.runs()].map(withoutSlots))}\n  after =${stableStringify([...back.store.runs()].map(withoutSlots))}`,
    );
  }

  const s2 = serialize(back);
  if (s2 !== s) throw new Error(`round-trip: byte fixpoint violated\n  s =${s}\n  s2=${s2}`);
};

// Corpus 1: flat splice+mark bursts. Draws a base doc, a concurrent pair of edits from two
// agents, composes them sequentially (apply t1, then t2 rebased over t1) so the resulting
// doc carries real edit history — tombstones, live/dead runs, and mark ops — not just a
// pristine base.
test("round-trip: semantic identity + byte fixpoint over splice+mark bursts", () => {
  fc.assert(
    fc.property(
      arbBaseDoc.chain((base) => fc.tuple(fc.constant(base), arbConcurrentPair(base))),
      ([base, [t1, t2]]) => {
        assertRoundTrip(apply(apply(base, t1), rebase(t2, t1)));
      },
    ),
    { numRuns: 3000 },
  );
});

// Corpus 2: cross-agent splices with ids from different agents adjacent in document
// order — the shape most likely to fragment RLE runs (each agent's insert is its own
// run, interleaved with the others).
test("round-trip: semantic identity + byte fixpoint over cross-agent interleaved edits", () => {
  fc.assert(
    fc.property(
      arbMultiAgentBase.chain((base) => fc.tuple(fc.constant(base), arbCrossPair(base))),
      ([base, [t1, t2]]) => {
        assertRoundTrip(apply(apply(base, t1), rebase(t2, t1)));
      },
    ),
    { numRuns: 2000 },
  );
});

// Corpus 3: marker/block-structure edits (turnInto/indent) over a base with randomly
// wired (sometimes malformed) marker parents — exercises marker runs' `parent` field and
// emergent tree malformation surviving the round-trip verbatim.
test("round-trip: semantic identity + byte fixpoint over marker/block edits", () => {
  fc.assert(
    fc.property(
      arbMarkerBase.chain((base) => fc.tuple(fc.constant(base), arbMarkerPair(base))),
      ([base, [t1, t2]]) => {
        assertRoundTrip(apply(apply(base, t1), rebase(t2, t1)));
      },
    ),
    { numRuns: 2000 },
  );
});

// Corpus 4: island docs (editable-slot island + table island) with concurrent
// slot/table-structural edits — exercises the recursive slots: SlotId->Doc round-trip
// and island props (rowIds/colIds/merges) surviving verbatim.
test("round-trip: semantic identity + byte fixpoint over island/table docs", () => {
  fc.assert(
    fc.property(
      arbIslandBase.chain((base) => fc.tuple(fc.constant(base), arbIslandPair(base))),
      ([base, [t1, t2]]: [Doc, [Transaction, Transaction]]) => {
        assertRoundTrip(apply(apply(base, t1), rebase(t2, t1)));
      },
    ),
    { numRuns: 1000 },
  );
});

// Non-vacuity: the base docs themselves (no edits) and the raw post-single-edit docs
// round-trip too — not just the rebased-composition shape above.
test("round-trip: base docs and single-edit docs also round-trip (non-vacuity)", () => {
  fc.assert(
    fc.property(
      arbBaseDoc.chain((base) => fc.tuple(fc.constant(base), arbConcurrentPair(base))),
      ([base, [t1, t2]]) => {
        assertRoundTrip(base);
        assertRoundTrip(apply(base, t1));
        assertRoundTrip(apply(base, t2));
      },
    ),
    { numRuns: 1000 },
  );
});
