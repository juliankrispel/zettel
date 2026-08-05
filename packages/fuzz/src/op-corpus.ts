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
//   replica identity: txns=285 · positions=32229 · digest=sha256:77f5ab654df3fc35
//   live=32229 full=34362 (docs/roadmap.zettel, THIS worktree -- re-measured with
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
//   two-seat-duel             (6 generations): every generation live +1, full +1
//     (six single-character inserts from TWO seats, delivered in a causal permutation; the
//      arithmetic is `typing`'s, the provenance is not -- see the member's own comment)
//   retire-promotes-runner-up (3 generations): every generation live +0, full +0
//     (three MARK ops -- two competing blockType claims and an ADR 019 retirement of the winner.
//      Zero is the honest number, not a missing measurement: `applyOp`'s mark branch returns
//      `{ ...doc, markOps: [...] }` and REUSES the store object, so no position moves and the
//      store's own lineage does not advance. That is the property, and it is why this member
//      classifies differently from every other one -- see its own comment.)
//   input-rule-list          (2 generations): gen1->gen2 (plant "- x"): live +4, full +4 |
//                                            gen2->gen3 (the rule fires): live -1, full +1
//     (gen2 is ONE transaction carrying a consume splice, a container splice and two mark ops --
//      the corpus's first mixed splice+mark generation. `live -1` is the two consumed trigger
//      characters against the one inserted container marker; `full +1` is that marker alone,
//      because the consumed characters become tombstones rather than disappearing.)
//   indent-batch             (3 generations): gen1->gen2 (plant the list): live +7, full +7 |
//                                            gen2->gen3 (mint a sub-list): live +1, full +1 |
//                                            gen3->gen4 (join it):        live +0, full +0
//     (gen3 and gen4 are `indentOne`'s two branches. gen4's zero is the honest number for the same
//      reason `retire-promotes-runner-up`'s zeros are: joining an existing sub-list is a lone
//      `indent` MARK op, so it reuses the store object and moves no position.)
//
// RE-MEASURED 2026-08-05 when `input-rule-list` and `indent-batch` were added (Reading API v1,
// Task 9). Every pre-existing member's deltas reproduced byte-identically, and the replica identity
// did NOT move this time (`txns=285 · positions=32229 · digest=sha256:77f5ab654df3fc35`, the same
// line already quoted above) because that session appended nothing to `docs/roadmap.zettel`. Both
// new members are self-contained -- each plants its own starting structure in gen1 rather than
// assuming one -- because a member runs against `buildAgedRecord`, against `op-corpus.test.ts`'s
// SINGLE-paragraph fixture and against the roadmap record, and the two shapes being added need a
// list and a three-character block respectively.
//
// RE-MEASURED 2026-08-05 when `retire-promotes-runner-up` was added (Reading API v1, Task 4).
// Every pre-existing member's deltas reproduced byte-identically, which is the check that the new
// member did not perturb the others. The replica identity above moved again (`txns=277 ·
// positions=27987 · digest=sha256:a2d7572acb7ae685` before it) for the reason the 2026-08-04 note
// below already predicted: the record is append-only and sessions keep appending to it. The
// deltas did not, because they are properties of `steps()`.
//
// RE-MEASURED 2026-08-04 when `two-seat-duel` stopped being `pending`. Every pre-existing member's
// deltas reproduced byte-identically, which is the check that the new member did not perturb the
// others. The replica identity above moved in the SAME session (`txns=275 · positions=25723 ·
// digest=sha256:282f7925e934eb8a` before it) because that session then appended two paragraphs to
// `docs/roadmap.zettel` -- the parked "this restales on the next append" observation, demonstrated
// on itself. The remedy is the one already shipped and is why the number is re-derivable rather
// than re-invented: `op-corpus-bench.ts` is in the tree, resolves its path relative to itself, and
// reads `OP_CORPUS` directly. Deltas are properties of `steps()` and do not move with the record.
//
// ── KNOWN HOLES ───────────────────────────────────────────────────────────────────────────────
//
// The admission standard above says what a member must carry to SHIP. It said nothing about what
// is MISSING, and this corpus drives the negative gates of all three instrumented layers
// (`threads.ts`, `projector.ts`, `sumtree.ts`) -- so a hole here is a hole in three gates at once,
// and this header is where a consumer looks. Added 2026-08-03 by the whole-branch review; both
// holes were known, and both were disclosed only in a sibling test's comment or an audit note.
//
// Neither of the two below is closed here. Adding members is a genuine cross-layer change -- every
// gate's expected results would have to be re-measured on every fixture -- and belongs to its own
// slice.
//
// 0. CLOSED 2026-08-04 -- NO TWO-SEAT CONCURRENCY SHAPE. This was the third hole, and unlike the
//    two below it was disclosed as a `pending` MEMBER rather than as a paragraph, because the
//    fixture it needed was owned by another branch in flight (ADR 023). That branch landed;
//    `two-seat-duel` now calls `concurrency-fixture.ts` by name and all three layers' negative
//    gates exercise it. Recorded here rather than deleted, because the shape of the disclosure is
//    the reusable part: a declared-but-skipped member made the gap visible to every consumer of
//    this header and made "do not build a second fixture" enforceable, which a TODO would not
//    have. Result of closing it: **no layer's negative gate reaches a fallback on this member.**
//    It does report `new-chunk-id` on `projector-fallback.test.ts`'s leaf-ALIGNED pin -- that is
//    the already-pinned leaf-split gap (audit row 10), the same one four other members trip, not
//    a new finding, and the pin failed CLOSED on the new member rather than defaulting it green.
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
// 2. EVERY MEMBER EDITS AT LIVE OFFSET 0, 1, 2 OR 3, i.e. at the very start of the record. This is
//    stated above as a neutral fact; it is also a COVERAGE LIMIT and is stated as one here.
//    Measured on `projector-fallback.test.ts`'s four-chunk fixture (`blockRuns(4, 40)`, leaves
//    `[42,41,41,40]`): all SEVEN members, every generation, report `changedChunks() == [chunk 0]`.
//    RE-MEASURED 2026-08-04 with `two-seat-duel`, and the bound WIDENED from "1 or 2" to "1, 2 or
//    3" rather than being left alone: that member aims both seats at live offset 3 (`coincident:
//    true`). Widening it is the point -- the hole is not closed, and a stale "1 or 2" would have
//    been a small false statement in the section whose entire job is to be believed about what is
//    missing. Six generations from two seats still land in chunk 0 of four. WIDENED AGAIN
//    2026-08-05 to include 0: `retire-promotes-runner-up` marks the FIRST MARKER, which is live
//    offset 0. Same front-of-record limit, one offset further forward.
//    So no negative gate on this branch has ever exercised a MID-RECORD or END-OF-RECORD edit.
//    That matters because the front of a record is where fast paths are most likely to be right --
//    the repo's own ADR 009 incident was a front-of-doc-specific tail, and
//    `keypress-scaling.test.ts` sweeps three edit positions precisely because locality must hold
//    wherever the keystroke lands. The fixtures cannot compensate: the edit offset is the member's
//    choice, not the fixture's.
//
// ──────────────────────────────────────────────────────────────────────────────────────────────
//
// Every SPLICE-shaped generation above lands on exactly one of `threads.ts`'s three whitelisted
// arithmetic shapes (deletion, revive, or insertion respectively) -- confirming, independently of
// the sink, that a gate classifying generation by generation SHOULD see zero fallbacks for those
// members.
//
// AMENDED AGAIN 2026-08-05 (Task 9): "every SPLICE-shaped generation" is now too broad as well,
// and the two new members are why. A generation carrying TWO splice ops in ONE transaction
// (`input-rule-list`'s gen2) advances the store TWO steps, so `pureEditFromPrevious`'s LINEAGE
// guard fires (`foreign-lineage`) before any arithmetic is reached -- audit note 2, met without
// skipping a generation. And a generation that splices in a block MARKER re-shapes the projector's
// chunk set at any leaf occupancy (`chunk-shape-changed`), which is a SECOND hole in pass 3,
// independent of the leaf-split gap the corpus already pinned. Both are stated in the consuming
// gates' own measured entries; the accurate sentence is "every generation that is a SINGLE splice
// op and touches no marker lands on one of the three whitelisted shapes."
//
// AMENDED 2026-08-05: that sentence used to say "each generation", full stop, and
// `retire-promotes-runner-up` made it false. A MARK-ONLY generation has no arithmetic to land on
// -- it reuses the store object, so `pureEditFromPrevious` stops at its FIRST ordered clause
// (`d.store.lineage === previous.lineage` -> `mark-log-changed`) and never reaches the deltas at
// all. The consuming gates say so by name with measured entries rather than by a flat `[]`; see
// `thread-cache.test.ts`'s negative gate and `projector-fallback.test.ts`'s leaf-aligned pin.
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

import {
  addMark, apply, indent, marker as markerRun, offsetOf, positionIdAt, retireMark, revive, spliceAt,
  text as textRun, turnInto, tx,
  type Doc, type PositionId, type Transaction,
} from "@zettel/model";
// ADR 023's fixture, imported by name rather than reimplemented -- see `two-seat-duel` below.
import { shuffleArrivals, twoSeatInterleaving } from "./concurrency-fixture.js";

const meta = { origin: "corpus", agent: "corpus/seat" } as const;
const id = (n: number) => ({ agent: "corpus/seat", counter: 800_000 + n });

/**
 * One member's edit, authored ONCE: the transactions, and the documents they produce, in the same
 * order. Every member below is written as a single `(d) => Generations` builder and both
 * accessors read from it, so `steps` and `txns` are two VIEWS of one authoring rather than two
 * claims about one edit -- the same reason `apply` is derived rather than authored (see the
 * header's Finding 3 note). `op-corpus.test.ts` asserts the two agree in length anyway, because a
 * hand-written member would still be accepted by the type.
 */
interface Generations { readonly docs: readonly Doc[]; readonly txns: readonly Transaction[] }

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
   * The transactions `steps` applies, one per generation, in the same order. Added for the Reading
   * index's differential gate (`reading-index-differential.test.ts`), which folds txns rather than
   * diffing docs -- `foldTxn(state, txn)` takes a transaction and nothing else, so a corpus that
   * only exposed documents could not drive it at all. A member whose `steps()` and `txns()`
   * disagree in length is a broken member, asserted in `op-corpus.test.ts`.
   */
  readonly txns: (d: Doc) => readonly Transaction[];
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
  readonly txns: (d: Doc) => readonly Transaction[];
  readonly pending?: string;
}

// The only place `apply` is computed. Authors never write it themselves -- see the header note.
const member = (raw: RawMember): CorpusMember => ({
  name: raw.name,
  steps: raw.steps,
  txns: raw.txns,
  apply: (d) => {
    const all = raw.steps(d);
    if (all.length === 0) throw new Error(`corpus member "${raw.name}": steps() returned zero documents`);
    return all[all.length - 1]!;
  },
  ...(raw.pending !== undefined ? { pending: raw.pending } : {}),
});

// ── THE MEMBERS' EDITS, one builder each ──────────────────────────────────────────────────────
//
// Each returns `{ docs, txns }` from a single authoring, so a member's two accessors cannot drift.

const typingEdit = (d: Doc): Generations => {
  const t = tx(meta, spliceAt(d, 1, 0, [textRun(id(1), "x")]));
  return { docs: [apply(d, t)], txns: [t] };
};

const backspaceEdit = (d: Doc): Generations => {
  const t = tx(meta, spliceAt(d, 1, 1, undefined, undefined, undefined, id(2)));
  return { docs: [apply(d, t)], txns: [t] };
};

const undoReviveEdit = (d: Doc): Generations => {
  const target = [positionIdAt(d, 1)];
  const t1 = tx(meta, spliceAt(d, 1, 1, undefined, undefined, undefined, id(3)));
  const deleted = apply(d, t1);
  const t2 = tx(meta, revive(deleted, target, id(4)));
  return { docs: [deleted, apply(deleted, t2)], txns: [t1, t2] };
};

const pasteEdit = (d: Doc): Generations => {
  const t = tx(meta, spliceAt(d, 1, 0, [textRun(id(5), "pasted text")]));
  return { docs: [apply(d, t)], txns: [t] };
};

const multiRangeEdit = (d: Doc): Generations => {
  const t1 = tx(meta, spliceAt(d, 1, 3, undefined, undefined, undefined, id(6)));
  const cut = apply(d, t1);
  const t2 = tx(meta, spliceAt(cut, 1, 0, [textRun(id(7), "zz")]));
  return { docs: [cut, apply(cut, t2)], txns: [t1, t2] };
};

const contiguousDoubleInsertEdit = (d: Doc): Generations => {
  const t1 = tx(meta, spliceAt(d, 1, 0, [textRun(id(8), "a")]));
  const first = apply(d, t1);
  const t2 = tx(meta, spliceAt(first, 2, 0, [textRun(id(9), "b")]));
  return { docs: [first, apply(first, t2)], txns: [t1, t2] };
};

const twoSeatDuelEdit = (d: Doc): Generations => {
  const { arrivals } = twoSeatInterleaving({ steps: 6, coincident: true, seed: 7, base: d });
  const docs: Doc[] = [];
  const txns: Transaction[] = [];
  let current = d;
  for (const arrival of shuffleArrivals(arrivals, 3)) {
    txns.push(arrival.txn);
    current = apply(current, arrival.txn);
    docs.push(current);
  }
  return { docs, txns };
};

// The first LIVE marker in the doc a gate primed on. Read from the doc rather than hardcoded,
// because this member runs against every fixture the corpus's consumers own -- `buildAgedRecord`,
// `op-corpus.test.ts`'s one-paragraph fixture, and `docs/roadmap.zettel` under the bench.
const firstLiveMarkerOf = (d: Doc): PositionId => {
  for (const r of d.store.runs()) if (r.kind === "marker" && r.deleted !== true) return r.id;
  throw new Error('corpus member "retire-promotes-runner-up": the base doc has no live marker');
};

// gen1: claim A (`list-item`) on the first marker. gen2: claim B (`heading`), which OUTRANKS A by
// pidCompare -- same agent, higher counter. gen3: an ADR 019 retirement NAMING B, after which the
// effective block type must fall back to A. That fallback is impossible from a winner-only index
// state, which is exactly what this member exists to falsify.
const retirePromotesRunnerUpEdit = (d: Doc): Generations => {
  const markerId = firstLiveMarkerOf(d);
  const offA = offsetOf(d, markerId)!;
  const a = addMark(d, offA, offA + 1, "blockType", id(10), "list-item");
  const t1 = tx(meta, a);
  const d1 = apply(d, t1);
  const offB = offsetOf(d1, markerId)!;
  const b = addMark(d1, offB, offB + 1, "blockType", id(11), "heading");
  const t2 = tx(meta, b);
  const d2 = apply(d1, t2);
  // `retireMark` takes the TARGET OP, not an id: it reuses that op's exact anchors, so a
  // retirement can never drift off the op it means to retire (marks.ts:103). The plan's sketch
  // called a `removeMarkById(targetId, opId)` that this repo does not have.
  const t3 = tx(meta, retireMark(b.markOp, id(12)));
  return { docs: [d1, d2, apply(d2, t3)], txns: [t1, t2, t3] };
};

// THE INPUT-RULE SHAPE. gen1 plants a paragraph whose text begins with the trigger the author
// typed (`- x`); gen2 is the conversion `inputRuleOps` (packages/editor/src/input-rule-ops.ts)
// emits when Space lands after it -- ONE transaction carrying a consume SPLICE, a container
// SPLICE and TWO MARK ops (`turnInto` + `indent`), every op built against the SAME doc and
// anchored by position id, exactly as that function does it.
//
// IT IS THE CORPUS'S FIRST MIXED SPLICE+MARK TRANSACTION, and that is why it is here rather than
// as a variation on `typing`: every other member's generation is either all-splice or all-mark, so
// no gate had ever seen ONE txn move the store AND the mark log together. That is not an exotic
// shape -- it is what every list/quote/heading/fence conversion in the product is, and input rules
// fire on Space.
//
// NOT imported from `@zettel/editor`: `@zettel/fuzz` does not depend on it (deps are model,
// editor-core, projection), and the corpus's own standing rule is that a member is what it DOES.
// The op sequence below is `inputRuleOps`'s list branch, in its order.
const inputRuleListEdit = (d: Doc): Generations => {
  const para = id(20);
  const t1 = tx(meta, spliceAt(d, 0, 0, [markerRun(para, "paragraph"), textRun(id(30), "- x")]));
  const d1 = apply(d, t1);
  const markerOffset = offsetOf(d1, para)!;
  const listId = id(40);
  const t2 = tx(
    meta,
    // the trigger characters themselves, deleted from the block's content start
    spliceAt(d1, markerOffset + 1, 2, undefined, undefined, undefined, id(50)),
    // the container the item needs to live in, spliced in BEFORE the block's marker
    spliceAt(d1, markerOffset, 0, [markerRun(listId, "list")]),
    turnInto(d1, para, "list-item", id(60)),
    indent(d1, para, listId, id(70)),
  );
  return { docs: [d1, apply(d1, t2)], txns: [t1, t2] };
};

// THE INDENT-BATCH SHAPE -- mount.ts's Tab over a multi-item selection, whose loop applies ONE
// probe transaction PER SELECTED ROOT so each root's lookups see the previous roots' moves. That
// per-generation probe advance is the reason this member exists: it is a CHAIN of small
// transactions between two reads, not one compound edit, and until Task 9 wired the probe loop
// every generation of it paid a full index recompute.
//
// gen1 plants the list (three items under one container) so the member is independent of whatever
// fixture a gate primed on -- a corpus member runs against `buildAgedRecord`, against
// `op-corpus.test.ts`'s SINGLE-paragraph fixture, and against `docs/roadmap.zettel`, so it may not
// assume the base doc already holds a list, or even three markers.
// gen2 and gen3 are `indentOne`'s TWO branches, in the order a real Tab over items 2 and 3 hits
// them: item 2 finds no sub-list under its previous sibling and MINTS one (a splice + a mark);
// item 3 finds that sub-list and JOINS it (a lone mark op, no splice at all).
const indentBatchEdit = (d: Doc): Generations => {
  const list = id(100), item1 = id(110), item2 = id(130), item3 = id(150);
  const t1 = tx(meta, spliceAt(d, 0, 0, [
    markerRun(list, "list"),
    markerRun(item1, "list-item", {}, list), textRun(id(120), "a"),
    markerRun(item2, "list-item", {}, list), textRun(id(140), "b"),
    markerRun(item3, "list-item", {}, list), textRun(id(160), "c"),
  ]));
  const d1 = apply(d, t1);
  const subList = id(170);
  const t2 = tx(
    meta,
    spliceAt(d1, offsetOf(d1, item2)!, 0, [markerRun(subList, "list", {}, item1)]),
    indent(d1, item2, subList, id(180)),
  );
  const d2 = apply(d1, t2);
  const t3 = tx(meta, indent(d2, item3, subList, id(190)));
  return { docs: [d1, d2, apply(d2, t3)], txns: [t1, t2, t3] };
};

// Authors edit THIS array, typed `RawMember[]` -- see the header's Finding 3 note for why that
// typing is load-bearing, not decorative.
const RAW_CORPUS: readonly RawMember[] = [
  {
    name: "typing",
    steps: (d) => typingEdit(d).docs,
    txns: (d) => typingEdit(d).txns,
  },
  {
    name: "backspace",
    steps: (d) => backspaceEdit(d).docs,
    txns: (d) => backspaceEdit(d).txns,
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
    steps: (d) => undoReviveEdit(d).docs,
    txns: (d) => undoReviveEdit(d).txns,
  },
  {
    name: "paste",
    steps: (d) => pasteEdit(d).docs,
    txns: (d) => pasteEdit(d).txns,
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
    steps: (d) => multiRangeEdit(d).docs,
    txns: (d) => multiRangeEdit(d).txns,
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
    steps: (d) => contiguousDoubleInsertEdit(d).docs,
    txns: (d) => contiguousDoubleInsertEdit(d).txns,
  },
  {
    // WAS `pending` UNTIL 2026-08-04. The declaration read: "The two-seat concurrency fixture is
    // owned by ADR 023 (branch `agent/editor-derives-from-store`). Declared here so the gap is
    // visible; DO NOT build a second one. When that branch lands, replace `pending` with real
    // `steps` that call THEIR fixture by name." That branch landed; this is that replacement, and
    // no second fixture was built. `concurrency-fixture.ts` is theirs, imported by name.
    //
    // The one change made to their fixture is ADDITIVE and is the extension its own header invites
    // ("deliberately general enough that the Duel slice EXTENDS it rather than birthing its own"):
    // `twoSeatInterleaving` grew an optional `base`. The corpus contract is
    // `steps: (d: Doc) => readonly Doc[]` -- a gate primes on its OWN fixture and drives the
    // member's generations against it -- so arrivals anchored to `fixtureBase()`'s position ids
    // would have been unresolvable in the gate's doc, and `ops.ts` DROPS insert content on an
    // unresolvable `after`. The base is threaded through so the arrivals anchor in the doc the
    // gate actually primed on; measured by undoing it, the member otherwise applies NOTHING (a
    // byte-identical first generation, no seat content anywhere). Five sibling tests do go red on
    // that and they DO name this member -- but their reasons are layer reasons, which say what the
    // layer saw rather than that the member became inert. `op-corpus.test.ts` carries the pin that
    // names the cause. See its comment for both corrections: this was first written up as a false
    // green, and the probe refuted that.
    //
    // WHAT THE SHAPE IS. Two seats each edit against THEIR OWN view (base plus only their own
    // prior edits), which is what makes these genuinely concurrent rather than sequential, and
    // `coincident: true` aims both at the SAME offset -- the shape that produced the `" heBAllo"`
    // vs `" heABllo"` divergence ADR 023 exists for. `shuffleArrivals` then delivers them in a
    // CAUSAL permutation: each seat's own transactions keep their relative order, cross-seat
    // interleaving is free. So every generation here is one peer transaction landing on the
    // previous generation, which is exactly what a gate that classifies generation by generation
    // should see -- and every `after` anchor resolves, because a seat's later edit can only depend
    // on its own earlier one, which causal order guarantees has already been delivered.
    //
    // Deltas measured with `op-corpus-bench.ts`, per generation -- see the header. Every
    // generation is a single-character insert (live +1, full +1), which lands on `threads.ts`'s
    // insertion branch like `typing` does; what is new here is not the arithmetic but the
    // PROVENANCE, two seats interleaved rather than one seat typing.
    name: "two-seat-duel",
    steps: (d) => twoSeatDuelEdit(d).docs,
    txns: (d) => twoSeatDuelEdit(d).txns,
  },
  {
    // ADDED 2026-08-05 by the Reading API slice. Two competing `blockType` claims on ONE marker,
    // then an ADR 019 retirement of the WINNER. The effective type must fall back to the loser --
    // impossible from a winner-only state, which is why `IndexState` (packages/model/src/
    // reading-index.ts) holds claim SETS. This member exists to make that structural decision
    // falsifiable rather than merely argued, and the mutation that keeps only the winning claim
    // reddens the differential gate on THIS member and no other.
    //
    // IT IS THE CORPUS'S FIRST MARK-ONLY MEMBER, and that is a coverage fact worth stating rather
    // than a side effect: every other member is a splice, so until now no shared gate had ever
    // seen a generation that moves the MARK LOG and leaves the store object untouched. Three of
    // the four consuming gates classify a mark-only successor as a fallback, correctly and by
    // their own pre-existing design -- see the deltas below and those gates' own entries for this
    // member's name. It is not a regression this member introduced; it is a shape the corpus had
    // never carried.
    name: "retire-promotes-runner-up",
    steps: (d) => retirePromotesRunnerUpEdit(d).docs,
    txns: (d) => retirePromotesRunnerUpEdit(d).txns,
  },
  {
    // ADDED 2026-08-05 by the Reading API slice, Task 9. The corpus's first MIXED splice+mark
    // transaction -- see `inputRuleListEdit` above for what it is and why it is not imported from
    // `@zettel/editor`.
    name: "input-rule-list",
    steps: (d) => inputRuleListEdit(d).docs,
    txns: (d) => inputRuleListEdit(d).txns,
  },
  {
    // ADDED 2026-08-05 by the Reading API slice, Task 9. The multi-generation probe chain a Tab
    // over a multi-item selection produces -- see `indentBatchEdit` above.
    name: "indent-batch",
    steps: (d) => indentBatchEdit(d).docs,
    txns: (d) => indentBatchEdit(d).txns,
  },
];

export const OP_CORPUS: readonly CorpusMember[] = RAW_CORPUS.map(member);
