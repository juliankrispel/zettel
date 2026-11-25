// The aged-record fixture (ADR 022 — docs/decisions/022-keypress-derived-state-locality.md).
//
// keypress-replay.test.ts's own header names the gap this closes: "Manual scaling walk (add to
// your acceptance habit): type into a record with a few thousand txns — latency must stay flat
// with history, not grow with every keystroke." That walk was manual and wall-clock. Every
// locality gate that existed before this file (projection-incremental.test.ts,
// tools/newsprint/web/thread-cache.test.ts, keypress-replay.test.ts) pins ONE fixed-size fixture
// — proof a bound holds at N=8 is not proof it holds at N=8,000, only a fixed point on a curve
// nobody swept. `buildAgedRecord` is that sweep's fixture: a flat chain of N independent
// root-level paragraph blocks standing in for a document with real history behind it, sized so a
// caller can grow N by orders of magnitude and re-run the exact same single-keystroke gate.
//
// Deliberately FLAT (no indent/nesting): every top-level block in an ordinary prose document —
// the actual shape of thesis.zettel — is a projection-tree ROOT (see
// packages/projection/src/tree.ts's `ProjTree`), not nested under a list/blockquote. A fixture
// built from nested chains (the shape every existing pass-4 regression uses) cannot exercise
// root-breadth at all, because it fixes the root count at 1–2 regardless of N. That blind spot is
// exactly what keypress-scaling.test.ts uses this fixture to close.
import { pid, text, marker, sumTree, type Doc, type Run } from "@zettel/model";

// One paragraph EXACTLY fills one SumTree leaf: marker(1) + text(63) = 64 = LEAF_TARGET (see
// packages/model/src/sumtree.ts and the same trick in projection-incremental.test.ts's
// `mkRuns` fixtures). This is load-bearing, not cosmetic — a block sized merely UNDER the leaf
// target (e.g. 61) still packs 1.05 blocks per leaf, so leaf boundaries drift across block
// boundaries as N grows and an ordinary edit straddles two blocks' provenance (blockRecomputes
// becomes 2, not 1) for reasons that have nothing to do with locality. Exact alignment is what
// makes "1 block edited ⇒ 1 chunk dirty ⇒ 1 block recomputed" hold at every N, so growing N
// changes ONLY the record's size, never the shape of a single keystroke's edit.
const BLOCK_TEXT_LEN = 63;
const POSITIONS_PER_BLOCK = BLOCK_TEXT_LEN + 1; // marker(1) + text(63) = 64 = LEAF_TARGET

export const buildAgedRecord = (blocks: number): Doc => {
  const runs: Run[] = [];
  for (let i = 0; i < blocks; i++) {
    const base = i * POSITIONS_PER_BLOCK;
    runs.push(marker(pid("aged", base), "paragraph"));
    runs.push(text(pid("aged", base + 1), "x".repeat(BLOCK_TEXT_LEN)));
  }
  return { store: sumTree(runs), markOps: [], unplaced: new Map() };
};

// The doc-order text offset of the FIRST character of block `index` (0-based) in a doc built by
// `buildAgedRecord`. Lets a caller target "the last block", "the middle block", etc. without
// hand-deriving the per-block position stride.
export const agedRecordBlockOffset = (index: number): number => index * POSITIONS_PER_BLOCK + 1;
