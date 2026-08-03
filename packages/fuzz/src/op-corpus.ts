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
// doc, or it does not ship -- a member is what it does, not what it is named. A multi-step member
// (`steps` has more than one entry) ships with EVERY generation's delta measured this way, not
// just the final one -- a gate that classifies generation-by-generation exercises every one of
// them, and an unmeasured intermediate generation is exactly as unshipped as an unmeasured final
// one. (2026-08-03, Task 9 follow-up: `undo-revive` and `multi-range`, measured against
// `docs/roadmap.zettel`, 333 txns / live=24000 / full=30737 --
//   undo-revive gen1->gen2 (delete): live -1, full 0
//   undo-revive gen2->gen3 (revive): live +1, full 0
//   multi-range gen1->gen2 (cut):    live -3, full 0
//   multi-range gen2->gen3 (insert): live +2, full +2
// -- each generation lands on exactly one of `threads.ts`'s three whitelisted arithmetic shapes.)
//
// `apply` is DERIVED from `steps`, never authored beside it (2026-08-03, Task 9 follow-up). A
// member that wrote both independently would be two claims about one edit -- the exact
// "structurally cannot drift, except it can" pattern this whole workstream exists to catch.
// Authors declare `steps` only; `member()` below computes `apply` as `steps(d)`'s last entry, so
// the two views cannot disagree by construction.

import { apply, positionIdAt, revive, spliceAt, text as textRun, tx, type Doc } from "@zettel/model";

const meta = { origin: "corpus", agent: "corpus/seat" } as const;
const id = (n: number) => ({ agent: "corpus/seat", counter: 800_000 + n });

export interface CorpusMember {
  readonly name: string;
  /** The final document the edit produces. DERIVED from `steps` -- see `member()`. */
  readonly apply: (d: Doc) => Doc;
  /**
   * Every intermediate document the edit passes through, in order, ending with the same doc
   * `apply` returns. A single-transaction edit returns a one-element array. A multi-transaction
   * edit (a batch, or an undo modeled as delete-then-revive) returns one entry per transaction --
   * this is what lets a gate classify each generation the way a real editor session would, rather
   * than jumping straight from the primed doc to the far end of a multi-step edit.
   */
  readonly steps: (d: Doc) => readonly Doc[];
  /**
   * Set when this member cannot run yet because it needs a fixture another branch owns. A pending
   * member is declared rather than invented, so the gap is visible instead of quietly absent --
   * and a gate skips it rather than faking a pass.
   */
  readonly pending?: string;
}

interface RawMember {
  readonly name: string;
  readonly steps: (d: Doc) => readonly Doc[];
  readonly pending?: string;
}

// The only place `apply` is computed. Authors never write it themselves -- see the header note.
const member = (raw: RawMember): CorpusMember => ({
  name: raw.name,
  steps: raw.steps,
  apply: (d) => {
    const all = raw.steps(d);
    if (all.length === 0) throw new Error(`corpus member "${raw.name}": steps() returned zero documents`);
    return all[all.length - 1]!;
  },
  ...(raw.pending !== undefined ? { pending: raw.pending } : {}),
});

export const OP_CORPUS: readonly CorpusMember[] = [
  member({
    name: "typing",
    steps: (d) => [apply(d, tx(meta, spliceAt(d, 1, 0, [textRun(id(1), "x")])))],
  }),
  member({
    name: "backspace",
    steps: (d) => [apply(d, tx(meta, spliceAt(d, 1, 1, undefined, undefined, undefined, id(2))))],
  }),
  member({
    // 2026-08-03: undo of a delete is a REVIVE (live grows, full unchanged). It matched neither
    // whitelisted shape and cost ~700ms per undo on the roadmap record.
    //
    // TWO generations, not one: gen1->gen2 is the delete (live -1, full 0), gen2->gen3 is the
    // revive (live +1, full 0) -- see the header for the measured numbers. A gate that classifies
    // only the endpoints skips a generation a real editor session never skips, and sees a
    // lineage-chain break that has nothing to do with either shape's own arithmetic.
    name: "undo-revive",
    steps: (d) => {
      const target = [positionIdAt(d, 1)];
      const deleted = apply(d, tx(meta, spliceAt(d, 1, 1, undefined, undefined, undefined, id(3))));
      const revived = apply(deleted, tx(meta, revive(deleted, target, id(4))));
      return [deleted, revived];
    },
  }),
  member({
    name: "paste",
    steps: (d) => [apply(d, tx(meta, spliceAt(d, 1, 0, [textRun(id(5), "pasted text")])))],
  }),
  member({
    // Delete then insert in one document version -- the shape a replace-selection produces. TWO
    // generations: gen1->gen2 is the cut (live -3, full 0), gen2->gen3 is the insert (live +2,
    // full +2) -- see the header for the measured numbers.
    name: "multi-range",
    steps: (d) => {
      const cut = apply(d, tx(meta, spliceAt(d, 1, 3, undefined, undefined, undefined, id(6))));
      const inserted = apply(cut, tx(meta, spliceAt(cut, 1, 0, [textRun(id(7), "zz")])));
      return [cut, inserted];
    },
  }),
  member({
    // The two-seat concurrency fixture is owned by ADR 023 (branch
    // `agent/editor-derives-from-store`). Declared here so the gap is visible; DO NOT build a
    // second one. When that branch lands, replace `pending` with real `steps` that call THEIR
    // fixture by name.
    name: "two-seat-duel",
    steps: (d) => [d],
    pending: "ADR 023's two-seat concurrency fixture (branch agent/editor-derives-from-store)",
  }),
];
