// THE SHARED OP CORPUS.
//
// One corpus, so every fallback gate exercises the same shapes instead of each inventing its own
// and each missing a different one. It is also the regression suite: every shape that has cost us
// an incident is a NAMED member, so the next regression arrives as a red test naming the shape
// rather than as a rediscovery in a profiler.
//
// Adding to this list is the standing response to an incident. Name the shape, add the member.
//
// Admission standard: a member ships with its observed live/full delta, measured against a real
// doc, or it does not ship -- a member is what it does, not what it is named.

import { apply, positionIdAt, revive, spliceAt, text as textRun, tx, type Doc } from "@zettel/model";

const meta = { origin: "corpus", agent: "corpus/seat" } as const;
const id = (n: number) => ({ agent: "corpus/seat", counter: 800_000 + n });

export interface CorpusMember {
  readonly name: string;
  readonly apply: (d: Doc) => Doc;
  /**
   * Set when this member cannot run yet because it needs a fixture another branch owns. A pending
   * member is declared rather than invented, so the gap is visible instead of quietly absent --
   * and a gate skips it rather than faking a pass.
   */
  readonly pending?: string;
}

export const OP_CORPUS: readonly CorpusMember[] = [
  {
    name: "typing",
    apply: (d) => apply(d, tx(meta, spliceAt(d, 1, 0, [textRun(id(1), "x")]))),
  },
  {
    name: "backspace",
    apply: (d) => apply(d, tx(meta, spliceAt(d, 1, 1, undefined, undefined, undefined, id(2)))),
  },
  {
    // 2026-08-03: undo of a delete is a REVIVE (live grows, full unchanged). It matched neither
    // whitelisted shape and cost ~700ms per undo on the roadmap record.
    name: "undo-revive",
    apply: (d) => {
      const target = [positionIdAt(d, 1)];
      const deleted = apply(d, tx(meta, spliceAt(d, 1, 1, undefined, undefined, undefined, id(3))));
      return apply(deleted, tx(meta, revive(deleted, target, id(4))));
    },
  },
  {
    name: "paste",
    apply: (d) => apply(d, tx(meta, spliceAt(d, 1, 0, [textRun(id(5), "pasted text")]))),
  },
  {
    // Delete then insert in one document version -- the shape a replace-selection produces.
    name: "multi-range",
    apply: (d) => {
      const cut = apply(d, tx(meta, spliceAt(d, 1, 3, undefined, undefined, undefined, id(6))));
      return apply(cut, tx(meta, spliceAt(cut, 1, 0, [textRun(id(7), "zz")])));
    },
  },
  {
    // The two-seat concurrency fixture is owned by ADR 023 (branch
    // `agent/editor-derives-from-store`). Declared here so the gap is visible; DO NOT build a
    // second one. When that branch lands, replace `pending` with a real `apply` that calls THEIR
    // fixture by name.
    name: "two-seat-duel",
    apply: (d) => d,
    pending: "ADR 023's two-seat concurrency fixture (branch agent/editor-derives-from-store)",
  },
];
