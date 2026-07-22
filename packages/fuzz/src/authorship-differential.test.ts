import { test, vi } from "vitest";
import fc from "fast-check";

// Same fuzz-timeout convention as properties.test.ts: 2000-run fast-check
// properties over concurrent CRDT edits routinely exceed vitest's 5s default
// under parallel load. Raise the per-file timeout generously.
vi.setConfig({ testTimeout: 30_000 });

import { apply, rebase, authorship, authorOf, positionIdAt, positionCount, type Doc } from "@zettel/model";
import { arbMultiAgentBase, arbConcurrentPair, arbCrossPair } from "./arbitraries.js";

// The differential + structure assertions (PIN 2, design spec): `authorship`'s RLE
// run-boundary walk must exactly reconstruct per-position `authorOf`, and the segment
// list it returns must be a genuine maximal partition of [0, positionCount(d)).
const checkAuthorshipDifferential = (d: Doc): void => {
  const n = positionCount(d);
  const segs = authorship(d, 0, n);

  if (n === 0) {
    if (segs.length !== 0) throw new Error(`authorship on an empty doc returned ${segs.length} segments, expected 0`);
    return;
  }

  // Structure: contiguous, non-overlapping, covers [0, n) exactly.
  if (segs.length === 0) throw new Error(`authorship(d, 0, ${n}) returned no segments for a non-empty doc`);
  if (segs[0]!.from !== 0) throw new Error(`first segment.from=${segs[0]!.from}, expected 0`);
  if (segs[segs.length - 1]!.to !== n) throw new Error(`last segment.to=${segs[segs.length - 1]!.to}, expected ${n}`);
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i]!;
    if (!(seg.from < seg.to)) throw new Error(`segment ${i} is not a proper range: [${seg.from}, ${seg.to})`);
    if (i + 1 < segs.length) {
      const next = segs[i + 1]!;
      if (seg.to !== next.from) throw new Error(`segment ${i}.to=${seg.to} !== segment ${i + 1}.from=${next.from} (not contiguous)`);
      // Maximality: no two ADJACENT segments share an agent (they'd have been coalesced).
      if (seg.agent === next.agent) throw new Error(`adjacent segments ${i} and ${i + 1} share agent "${seg.agent}" (not maximal)`);
    }
  }

  // Differential: every live offset's authorOf(positionIdAt) matches the segment covering it.
  let segIdx = 0;
  for (let off = 0; off < n; off++) {
    while (segIdx < segs.length && off >= segs[segIdx]!.to) segIdx++;
    const seg = segs[segIdx];
    if (seg === undefined || !(seg.from <= off && off < seg.to)) {
      throw new Error(`no segment covers offset ${off} (segs=${JSON.stringify(segs)})`);
    }
    const expected = authorOf(positionIdAt(d, off));
    if (seg.agent !== expected) {
      throw new Error(`offset ${off}: authorship segment agent="${seg.agent}" !== authorOf(positionIdAt)="${expected}" (seg=${JSON.stringify(seg)})`);
    }
  }
};

// Corpus 1: `arbMultiAgentBase` interleaves inserts from 3 agents ("p", "q", "r")
// directly into doc order — the base multi-agent authorship shape.
test("authorship(range) differential holds over the multi-agent base corpus", () => {
  fc.assert(
    fc.property(arbMultiAgentBase, (d) => {
      checkAuthorshipDifferential(d);
    }),
    { numRuns: 2000 },
  );
});

// Corpus 2: a multi-agent base further mutated by a concurrent edit pair from two MORE
// agents ("a"/"b" via arbConcurrentPair, applied+rebased both orders) — widens the corpus
// past static interleaving to genuinely CRDT-merged docs, where inserts/deletes/mark ops
// from up to 5 distinct agents can land adjacent to each other at a run boundary.
test("authorship(range) differential holds after concurrent splice/mark edits are merged (both rebase orders)", () => {
  fc.assert(
    fc.property(
      arbMultiAgentBase.chain((base) => arbConcurrentPair(base).map((pair) => ({ base, pair }))),
      ({ base, pair: [t1, t2] }) => {
        checkAuthorshipDifferential(base);
        checkAuthorshipDifferential(apply(base, t1));
        checkAuthorshipDifferential(apply(base, t2));
        checkAuthorshipDifferential(apply(apply(base, t1), rebase(t2, t1)));
        checkAuthorshipDifferential(apply(apply(base, t2), rebase(t1, t2)));
      },
    ),
    { numRuns: 2000 },
  );
});

// Corpus 3: `arbCrossPair` is deletion-heavy (delete-a-range + insert-after-arbitrary-
// existing-position), from agents "s"/"t" — this is the shape most likely to leave a
// SHORT run right at a boundary (a single surviving live position between two tombstoned
// spans from other agents), the exact case an off-by-one in the RLE walk would miss.
test("authorship(range) differential holds after deletion-heavy cross-agent edits are merged (both rebase orders)", () => {
  fc.assert(
    fc.property(
      arbMultiAgentBase.chain((base) => arbCrossPair(base).map((pair) => ({ base, pair }))),
      ({ base, pair: [t1, t2] }) => {
        checkAuthorshipDifferential(apply(apply(base, t1), rebase(t2, t1)));
        checkAuthorshipDifferential(apply(apply(base, t2), rebase(t1, t2)));
      },
    ),
    { numRuns: 2000 },
  );
});
