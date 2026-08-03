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
// one.
//
// Re-derive these with `tools/newsprint/web/op-corpus-bench.ts` -- it is KEPT in the tree (unlike
// a one-shot bench script) specifically so a future change to `steps()` can be re-measured rather
// than trusted on the strength of this comment. It reads `OP_CORPUS` directly, so the numbers
// below can never silently drift from what ships.
//
// Per this repo's standing rule, a claim about record state is quoted with a REPLICA IDENTITY
// (txn count + digest), not just lengths -- a session once published wrong facts from a stale
// replica. 2026-08-03, Task 9 follow-up, re-measured after Finding 2 caught the first version of
// this comment quoting a DIFFERENT record: a hardcoded absolute path to the primary checkout
// (333 txns) rather than the worktree actually being worked in (272 txns) -- the load path
// itself was also wrong, a bare `loadDoc` with no island registration silently skipped
// comment-thread ops. `op-corpus-bench.ts` fixes both: a path resolved relative to itself, and
// `registerCommentIsland()` called before load, matching `boot.ts`'s own ordering.
//
//   replica identity: txns=275 · positions=25723 · digest=sha256:282f7925e934eb8a
//   live=25723 full=27856 (docs/roadmap.zettel, THIS worktree -- re-measured with
//   `op-corpus-bench.ts`; SKIPPED: none, confirming registerCommentIsland() closes the load gap)
//
// RE-MEASURED 2026-08-03 (whole-branch review) after appending a correction to that record; the
// previous line read `txns=272 · positions=23288 · digest=sha256:ba2b5297ddf0d137`. The record is
// APPEND-ONLY and lives in this repo, so any session that appends to it moves these numbers --
// which is the point of keeping the bench in the tree rather than the numbers alone. The
// per-generation deltas below were re-derived in the same run and are UNCHANGED: they are
// properties of `steps()`, not of the record it was measured against.
//
//   typing                   (1 generation):  gen1->gen2: live +1,  full +1
//   backspace                (1 generation):  gen1->gen2: live -1,  full +0
//   undo-revive               (2 generations): gen1->gen2 (delete): live -1, full 0 | gen2->gen3 (revive): live +1, full 0
//   paste                    (1 generation):  gen1->gen2: live +11, full +11
//   multi-range               (2 generations): gen1->gen2 (cut):    live -3, full 0 | gen2->gen3 (insert): live +2, full +2
//   contiguous-double-insert  (2 generations): gen1->gen2 (insert a): live +1, full +1 | gen2->gen3 (insert b): live +1, full +1
//
// ── KNOWN HOLES ───────────────────────────────────────────────────────────────────────────────
//
// The admission standard above says what a member must carry to SHIP. It said nothing about what
// is MISSING, and this corpus drives the negative gates of all three instrumented layers
// (`threads.ts`, `projector.ts`, `sumtree.ts`) -- so a hole here is a hole in three gates at once,
// and this header is where a consumer looks. Added 2026-08-03 by the whole-branch review; both
// holes were known, and both were disclosed only in a sibling test's comment or an audit note.
//
// Neither is closed here. Adding members is a genuine cross-layer change -- every gate's expected
// results would have to be re-measured on every fixture -- and belongs to its own slice.
//
// 1. NO MEMBER EXERCISES `tryFastRangeDelete` (sumtree.ts). No member produces a delete AND an
//    insert in ONE splice: the two multi-shape members (`multi-range`,
//    `contiguous-double-insert`) each use two transactions, so every generation is insert-only or
//    delete-only, and `tryFastSplice` takes them all. Proven by inversion, not argued: making
//    `tryFastRangeDelete` decline unconditionally leaves `sumtree-fallback.test.ts`'s negative gate
//    GREEN on all three fixtures. That layer covers the shape with a hand-built seam test of its
//    own; the CORPUS does not, so any future gate that assumes corpus coverage of it is wrong.
//    The missing member would be a one-splice replace-selection.
//
// 2. EVERY MEMBER EDITS AT LIVE OFFSET 1 OR 2, i.e. at the very start of the record. This is
//    stated above as a neutral fact; it is also a COVERAGE LIMIT and is stated as one here.
//    Measured on `projector-fallback.test.ts`'s four-chunk fixture (`blockRuns(4, 40)`, leaves
//    `[42,41,41,40]`): all six members, every generation, report `changedChunks() == [chunk 0]`.
//    So no negative gate on this branch has ever exercised a MID-RECORD or END-OF-RECORD edit.
//    That matters because the front of a record is where fast paths are most likely to be right --
//    the repo's own ADR 009 incident was a front-of-doc-specific tail, and
//    `keypress-scaling.test.ts` sweeps three edit positions precisely because locality must hold
//    wherever the keystroke lands. The fixtures cannot compensate: the edit offset is the member's
//    choice, not the fixture's.
//
// ──────────────────────────────────────────────────────────────────────────────────────────────
//
// Each generation lands on exactly one of `threads.ts`'s three whitelisted arithmetic shapes
// (deletion, revive, or insertion respectively) -- confirming, independently of the sink, that a
// gate classifying generation by generation SHOULD see zero fallbacks for every member above.
//
// `apply` is DERIVED from `steps`, never authored beside it (2026-08-03, Task 9 follow-up). A
// member that wrote both independently would be two claims about one edit -- the exact
// "structurally cannot drift, except it can" pattern this whole workstream exists to catch.
// Authors declare `steps` only, in `RAW_CORPUS` below, whose element type (`RawMember`) has no
// `apply` field at all -- a hand-rolled `{ ..., apply: (d) => d }` literal there is a TypeScript
// excess-property error, not a lint suggestion one can ignore. `OP_CORPUS` is `RAW_CORPUS.map
// (member)`; there is no other site in this file where `apply` can be written (2026-08-03,
// Finding 3: the previous shape -- `OP_CORPUS: readonly CorpusMember[] = [member({...}), ...]`
// -- type-checked a bare hand-rolled `CorpusMember` literal dropped into that same array with no
// error, because the array's own element type still admitted `apply`. Typing the authored array
// as `RawMember[]` closes that gap structurally.)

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

// The type authors actually write against. NO `apply` field -- see the header's Finding 3 note.
// Exported ONLY so `op-corpus.test.ts` can pin the exclusion with a `@ts-expect-error` that
// `tsc -b` verifies on every typecheck run -- not for corpus members to be authored outside this
// file.
export interface RawMember {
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

// Authors edit THIS array, typed `RawMember[]` -- see the header's Finding 3 note for why that
// typing is load-bearing, not decorative.
const RAW_CORPUS: readonly RawMember[] = [
  {
    name: "typing",
    steps: (d) => [apply(d, tx(meta, spliceAt(d, 1, 0, [textRun(id(1), "x")])))],
  },
  {
    name: "backspace",
    steps: (d) => [apply(d, tx(meta, spliceAt(d, 1, 1, undefined, undefined, undefined, id(2))))],
  },
  {
    // 2026-08-03: undo of a delete is a REVIVE (live grows, full unchanged). It matched neither
    // whitelisted shape and cost ~700ms per undo on the roadmap record.
    //
    // TWO generations, not one: gen1->gen2 is the delete (live -1, full 0), gen2->gen3 is the
    // revive (live +1, full 0) -- see the header for the measured numbers. A gate that classifies
    // only the endpoints skips a generation a real editor session never skips, and sees a
    // lineage-chain break that has nothing to do with either shape's own arithmetic.
    //
    // NOTE (2026-08-03, Finding 1): this member's NET delta (delete + revive cancel: live 0, full
    // 0) satisfies none of `pureEditFromPrevious`'s three arithmetic branches' entry conditions.
    // So it does NOT discriminate the batch-skip pin below -- relaxing the lineage guard would
    // not flip this member's fallback off, because the arithmetic falls through independently of
    // that guard. It stays in the corpus as coverage (a real shape that must never regress on the
    // per-generation gate), but `contiguous-double-insert` is the member that actually pins the
    // batch gap.
    name: "undo-revive",
    steps: (d) => {
      const target = [positionIdAt(d, 1)];
      const deleted = apply(d, tx(meta, spliceAt(d, 1, 1, undefined, undefined, undefined, id(3))));
      const revived = apply(deleted, tx(meta, revive(deleted, target, id(4))));
      return [deleted, revived];
    },
  },
  {
    name: "paste",
    steps: (d) => [apply(d, tx(meta, spliceAt(d, 1, 0, [textRun(id(5), "pasted text")])))],
  },
  {
    // Delete then insert in one document version -- the shape a replace-selection produces. TWO
    // generations: gen1->gen2 is the cut (live -3, full 0), gen2->gen3 is the insert (live +2,
    // full +2) -- see the header for the measured numbers.
    //
    // NOTE (2026-08-03, Finding 1): this member's NET delta (live -1, full +2) also satisfies
    // none of the three arithmetic branches' entry conditions -- same non-discrimination as
    // `undo-revive`, same reason, see its note above.
    name: "multi-range",
    steps: (d) => {
      const cut = apply(d, tx(meta, spliceAt(d, 1, 3, undefined, undefined, undefined, id(6))));
      const inserted = apply(cut, tx(meta, spliceAt(cut, 1, 0, [textRun(id(7), "zz")])));
      return [cut, inserted];
    },
  },
  {
    // 2026-08-03, Finding 1: TWO SEPARATE single-char insertions, landing CONTIGUOUS in the final
    // doc. Unlike `undo-revive`/`multi-range` above, this member's NET delta (live +2, full +2)
    // DOES satisfy the insertion branch's entry condition (`liveDelta > 0 && liveDelta ===
    // fullDelta`, threads.ts's insertion guard) -- and `contiguousStart` finds both new atoms at
    // adjacent offsets in the final doc regardless of which generation the sink last saw, because
    // `changedChunks()`'s single leaf ends up holding both atoms' runs (verified: this only holds
    // because the fixture is small enough to be one leaf; see the batch pin test for the
    // reachability note). That makes THIS the member whose batch-skip fallback is caused
    // EXCLUSIVELY by `pureEditFromPrevious`'s :133 lineage/markOps guard -- nothing else stands
    // between it and the fast path. It is therefore the one member in this corpus that can
    // actually falsify the batch pin: relax :133 to walk a multi-generation lineage chain, and
    // this member's fallback should stop firing while `undo-revive`/`multi-range`'s would not.
    name: "contiguous-double-insert",
    steps: (d) => {
      const first = apply(d, tx(meta, spliceAt(d, 1, 0, [textRun(id(8), "a")])));
      const second = apply(first, tx(meta, spliceAt(first, 2, 0, [textRun(id(9), "b")])));
      return [first, second];
    },
  },
  {
    // The two-seat concurrency fixture is owned by ADR 023 (branch
    // `agent/editor-derives-from-store`). Declared here so the gap is visible; DO NOT build a
    // second one. When that branch lands, replace `pending` with real `steps` that call THEIR
    // fixture by name.
    name: "two-seat-duel",
    steps: (d) => [d],
    pending: "ADR 023's two-seat concurrency fixture (branch agent/editor-derives-from-store)",
  },
];

export const OP_CORPUS: readonly CorpusMember[] = RAW_CORPUS.map(member);
