// The sumtree's fallback gates (ADR 022 as amended — docs/decisions/022-keypress-derived-state-
// locality.md; audit row 11). `packages/model/src/sumtree.ts` keeps two fast paths tried in order
// — `tryFastSplice ?? tryFastRangeDelete` — and ONE recompute-from-scratch body behind them, which
// flattens the whole tree, re-splices and rebuilds (`indexLeavesFresh` writes one HAMT entry per
// atom in the document). This file is the pair of gates that keeps that dispatch honest, in the
// shape `tools/newsprint/web/thread-cache.test.ts` established and
// `packages/fuzz/src/projector-fallback.test.ts` extended:
//
//   - ONE negative gate: no shared-corpus shape may reach the fallback, on any of three fixtures
//     whose leaf arithmetic is stated rather than assumed.
//   - ONE positive control PER REASON: a constructed splice that forces exactly that decline pair
//     and insists the sink heard it. Without these the negative gate proves nothing — zero
//     reported and zero occurred are indistinguishable from its side, so deleting the
//     `fallbackSink(...)` call would turn it green.
//
// It lives in `@zettel/fuzz`, not beside `sumtree.test.ts`: it needs `OP_CORPUS`, and
// `packages/model` is UPSTREAM of `packages/fuzz` — a test there importing the corpus would be a
// dependency cycle, not merely a `tsc -b` rootDir error. It also puts this beside
// `projector-fallback.test.ts`, its sibling gate one layer up.
//
// RELATION TO `debugBuildTreeCount` (sumtree.test.ts:481, the pre-existing counter). Both survive;
// neither subsumes the other. `debugBuildTreeCount` counts `buildTree` CALLS, which include
// legitimate cold construction — `sumTree(runs)` itself calls it — so it cannot tell an unwanted
// fallback from a document being born, and it says nothing about WHY. The sink counts the DISPATCH
// DECISION and names the shape. Conversely the sink cannot see a cold build, which is what
// sumtree.test.ts:481's fixture-then-edit sequence relies on. Audit note 10's two named gaps (an
// ordinary typing burst; a range-delete-with-insert at a chunk seam) are closed below by name.
import { expect, test } from "vitest";
import {
  arrayStore, debugBuildTreeCount, debugLivenessKeyCount, debugResetBuildTreeCount,
  debugResetLivenessKeyCount, debugSetFallbackSinkForTest,
  fallbackCollector, marker, pid, sumTree, text,
  type Doc, type Fallback, type PositionId, type Run, type RunStore,
} from "@zettel/model";
import { buildAgedRecord } from "./aged-record.js";
import { OP_CORPUS } from "./op-corpus.js";

// ── Fixtures, and the leaf arithmetic that decides what they can prove ─────────
//
// LEAF_TARGET = 64 full positions (sumtree.ts:40); `chunkRuns` closes a leaf when the NEXT run
// would push it past that, so a leaf's size is decided by run boundaries, not by a fixed cut.
// Review round 1 of the projector's gate (commit f402cae) found its first fixture was an
// `arrayStore` — one chunk, incapable of splitting — so two of its reasons were unreachable BY
// CONSTRUCTION and the gate reported a clean sweep that was an artifact. This layer IS the
// sumtree, so every fixture below is a real `sumTree` and states its own leaf arithmetic; each
// one is asserted against the store it actually builds, so a fixture that silently stops having
// its stated shape fails here rather than quietly weakening the gate.
//
// Every corpus generation edits at live offset 1, 2 or 3 — `spliceAt(d, 1, ...)` for most of them,
// `contiguous-double-insert`'s second generation is `spliceAt(first, 2, 0, …)` so that the two
// inserts land adjacent (review round 1: an earlier version of this comment said "offset 1"
// flatly, which is false), and `two-seat-duel` aims both seats at offset 3 (`coincident: true`).
// WIDENED 2026-08-04 from "1 or 2" when that member stopped being `pending`: the corpus header's
// hole 2 was widened in the same pass, and a consumer that keeps the old bound is a fixture that
// has quietly stopped proving its stated claim — the mode `f402cae` exists to prevent.
// Either way the position is the document's opening and it is
// a property of the corpus, not a choice available here — so the FIXTURE is the only lever on the
// leaf topology the edit meets there. That is why `seamDoc` exists, and the argument is unchanged
// by the correction, and the gate now ASSERTS it rather than asserting it in prose: offsets 1 and
// 2 resolve into the same leaf on every fixture below.

const leafSizes = (store: RunStore): number[] =>
  [...store.chunks()].map((c) => c.runs.reduce((n, r) => n + (r.kind === "text" ? r.text.length : 1), 0));

// Which leaf owns the atom at a given LIVE offset. Used only to check the fixture claim above —
// that a corpus member's offset-1 and offset-2 generations meet the same leaf topology.
const leafOfLiveOffset = (store: RunStore, offset: number): number => {
  const id = store.positionIdAt(offset);
  const chunks = [...store.chunks()];
  return chunks.findIndex((c) => c.runs.some((r) =>
    r.kind === "text"
      ? r.startId.agent === id.agent && id.counter >= r.startId.counter && id.counter < r.startId.counter + r.text.length
      : r.id.agent === id.agent && r.id.counter === id.counter));
};

// ONE leaf with room. marker(1) + 4 × text(8) = 33 positions ⇒ 31 free, more than any corpus
// member inserts (`paste` is the largest at 11). Multi-run on purpose: a single run cannot expose
// a run-boundary effect.
const headroomDoc = (): Doc => {
  const runs: Run[] = [marker(pid("b", 0), "paragraph")];
  for (let i = 0; i < 4; i++) runs.push(text(pid("b", 1 + i * 8), "x".repeat(8)));
  return { store: sumTree(runs), markOps: [], unplaced: new Map() };
};

// THE SEAM FIXTURE. marker(1) + text(64): 1 + 64 = 65 > 64, so `chunkRuns` closes the leaf after
// the marker and leaf sizes come out 1, 64, 1, 64. Live offsets 1, 2 and 3 — where every corpus
// generation edits (widened 2026-08-04 with `two-seat-duel`, which aims at 3) — are therefore all
// inside LEAF 1, while the `after` reference `spliceAt` derives for
// an insert there (`positionIdAt(d, 0)`, ops.ts:192) is the marker in LEAF 0. So an insert-shaped
// member lands in a 1-atom leaf that HAS a next neighbour (exercising `tryFastSplice`'s seam
// re-canonicalization window, which the one-leaf headroom fixture skips entirely — both `prevLeaf`
// and `nextLeaf` are undefined there), and a delete-shaped member operates inside a leaf sitting at
// exactly LEAF_TARGET.
//
// WHAT IT DOES NOT DO, stated because the first draft of this comment claimed it did and the
// invert-the-rule pass disproved it: no corpus member reaches `tryFastRangeDelete` on this fixture.
// An insert here carries no delete ids, so `resolveTargetLeaf` resolves it from `after` alone and
// succeeds on leaf 0; a delete here carries no content, so `after` is not consulted and it succeeds
// on leaf 1. Neither is a multi-leaf span. Measured: making `tryFastRangeDelete` decline
// unconditionally leaves this gate GREEN on all three fixtures and reddens only the seam TEST
// below. The corpus does not exercise the second fast path at all — see that test.
const seamDoc = (): Doc => ({
  store: sumTree([
    marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(64)),
    marker(pid("b", 65), "paragraph"), text(pid("b", 66), "y".repeat(64)),
  ]),
  markOps: [],
  unplaced: new Map(),
});

// LEAF-FULL, and this repo's own realistic prose fixture: marker(1) + text(63) = 64 = LEAF_TARGET
// exactly, so every block is one full leaf and every insert SPLITS one. Load-bearing here for the
// opposite reason it is load-bearing in `projector-fallback.test.ts`: there, a leaf split is the
// known gap that pins the pass-3 fast path open. Here it must stay GREEN — `tryFastSplice` handles
// overflow itself via `splitBalanced`, so this layer's fast path IS closed under insertion. A gate
// that only ever ran on records with headroom could not tell the two apart.
const agedDoc = (): Doc => buildAgedRecord(8);

// `agedDoc` is the LOAD-BEARING fixture for the gate below, and the other two are coverage.
// Measured by inversion: making `tryFastSplice` decline on overflow instead of splitting reddens
// the gate on `agedDoc` at the first member (`typing`, "INV-overflow+no-liveness-range") while
// `headroomDoc` and `seamDoc` complete every member green — they have the headroom that makes a
// split impossible. A gate run on those two alone would have passed for a reason about the
// fixtures rather than about the layer, which is the exact defect commit f402cae fixed one row up.
const FIXTURES = [
  { name: "one block, four text runs, one leaf (31 free positions)", make: headroomDoc, leaves: [33] },
  { name: "chunk seam at offset 1 (marker alone in leaf 0)", make: seamDoc, leaves: [1, 64, 1, 64] },
  { name: "leaf-aligned prose, 8 blocks of exactly LEAF_TARGET", make: agedDoc, leaves: [64, 64, 64, 64, 64, 64, 64, 64] },
] as const;

const reasonsOf = (all: readonly Fallback[]): string[] => all.map((f) => f.reason);

// Run `body` with the sink installed and return everything it reported. Fixtures are always built
// OUTSIDE this helper: `sumTree(runs)` is a cold build, which is legitimate and not a fallback —
// and, unlike `debugBuildTreeCount`, the sink is deliberately blind to it, so this is belt and
// braces rather than a correction.
const collectFallbacks = (body: () => void): Fallback[] => {
  const c = fallbackCollector();
  const restore = debugSetFallbackSinkForTest(c.sink);
  try {
    body();
  } finally {
    restore();
  }
  return [...c.all()];
};

// ── NEGATIVE GATE ──────────────────────────────────────────────────────────────

// PER GENERATION, not post-hoc. `member.steps(d)` runs one `applySplice` per op of every
// generation and the sink fires at each, so a member that falls back on generation 1 and stays
// fast on generation 2 is recorded here — the failure mode a single final-state read hides, which
// caught a real bug in the projector gate's first draft (commit f402cae). This gate consults no
// post-edit state at all: the collector IS the per-generation record.
test("no op-corpus shape sends the sumtree to the rebuild-first fallback", () => {
  for (const fixture of FIXTURES) {
    const probe = fixture.make().store;
    expect(leafSizes(probe), `fixture "${fixture.name}" no longer has its stated leaf arithmetic`)
      .toEqual([...fixture.leaves]);
    // The header's "the fixture is the only lever" argument, asserted rather than argued: every
    // corpus generation edits at live offset 1, 2 or 3 (`contiguous-double-insert`'s second is at
    // 2; `two-seat-duel` aims both seats at 3), and ALL THREE land in the same leaf here — so no
    // member meets a topology this fixture's stated arithmetic does not describe.
    //
    // WIDENED 2026-08-04 from a two-offset check when `two-seat-duel` stopped being `pending`.
    // Offset 3 does share a leaf with 1 and 2 on all three fixtures, so nothing was falsely green
    // — but the check had stopped covering what the corpus actually does, which is the failure
    // mode rather than the failure.
    // NOT WIDENED to 0 when `retire-promotes-runner-up` arrived (2026-08-05), and the reason is
    // measured rather than assumed: on the "chunk seam" fixture live offset 0 really IS in a
    // different leaf from 1, so adding it here fails -- correctly. This check is about the SPLICE
    // members' edit offsets, because `applySplice` is the only door into this layer and a
    // MARK-ONLY member never opens it (`applyOp`'s mark branch reuses the store object outright).
    // The corpus header's offset claim is about the corpus and does say 0; this one is about what
    // reaches `applySplice`, and conflating the two would have made a true statement in the wrong
    // place.
    for (const offset of [2, 3]) {
      expect(leafOfLiveOffset(probe, 1), `fixture "${fixture.name}": offsets 1 and ${offset} are in different leaves`)
        .toBe(leafOfLiveOffset(probe, offset));
    }
    for (const member of OP_CORPUS) {
      if (member.pending !== undefined) continue; // declared, not yet runnable — see op-corpus.ts
      const d = fixture.make();
      const reported = collectFallbacks(() => { member.steps(d); });
      expect(
        reasonsOf(reported),
        `corpus shape "${member.name}" reached the sumtree fallback on ${fixture.name}`,
      ).toEqual([]);
    }
  }
});

// AUDIT NOTE 10, first named gap: "there is no `=== 0` assertion for an ordinary typing burst".
// One keystroke is what the corpus carries; a burst is what a session is. 200 single-character
// inserts into a leaf-aligned record cross several leaf splits, so this also asserts that a leaf
// SPLIT is not a fallback client at this layer (`splitBalanced` handles it inside the fast path) —
// the fact that separates row 11 from row 10's pinned gap.
test("a 200-keystroke typing burst across leaf splits never falls back", () => {
  const d = buildAgedRecord(8);
  const before = [...d.store.chunks()].length;
  let store = d.store;
  const reported = collectFallbacks(() => {
    for (let i = 0; i < 200; i++) store = store.applySplice([], [], undefined, store.positionIdAt(1), [text(pid("burst", i), "z")]);
  });
  expect(reasonsOf(reported)).toEqual([]);
  expect([...store.chunks()].length, "fixture check: the burst really did split leaves").toBeGreaterThan(before);
  expect(store.liveLength()).toBe(d.store.liveLength() + 200);
});

// AUDIT NOTE 10, second named gap: "nor for a range-delete-with-insert at a chunk seam". This is
// the N=1 case `tryFastRangeDelete`'s own header describes — the delete lands in leaf 1, the
// insert's `after` is the marker in leaf 0 — so `tryFastSplice` declines it as a multi-leaf span
// and `tryFastRangeDelete` must catch it. It does; the gap in note 10 was that nothing said so.
//
// This test is also the ONLY zero-fallback assertion here that covers `tryFastRangeDelete`'s
// success path, because no `OP_CORPUS` member produces a delete and an insert in ONE splice: the
// corpus's two multi-shape members (`multi-range`, `contiguous-double-insert`) use two separate
// transactions, so each generation is a pure delete or a pure insert. Proven by inversion, not
// argued: making `tryFastRangeDelete` decline unconditionally reddens this test alone among the
// zero-fallback gates. Widening the shared corpus is a cross-layer change (its members drive
// `threads.ts`'s and the projector's gates too) and belongs to whoever owns the corpus, not here.
test("a range delete whose insert lands in the previous leaf (chunk seam) never falls back", () => {
  const store = seamDoc().store;
  const reported = collectFallbacks(() => {
    const out = store.applySplice([pid("b", 1), pid("b", 2)], [], pid("l", 5), pid("b", 0), [text(pid("ins", 0), "zz")]);
    expect(out.liveLength(), "fixture check: 2 deleted, 2 inserted").toBe(store.liveLength());
  });
  expect(reasonsOf(reported)).toEqual([]);
});

// ── POSITIVE CONTROLS, one per reason ──────────────────────────────────────────
//
// Every control below goes through `RunStore.applySplice` — the PUBLIC store interface
// `transaction.ts` itself calls — not through an internal seam. `sumtree.ts` exposes no
// finer-grained entry point, and none is needed: each shape is expressible as a splice.
//
// The reason is the positional composite `<tryFastSplice decline>+<tryFastRangeDelete decline>`.
// Asserting the WHOLE string, not a substring, is what makes these discriminate: it pins which
// fast path declined for which cause, so re-tagging either half goes red.

const seamStore = (): RunStore => seamDoc().store;
const UNKNOWN: PositionId = pid("not-in-this-doc", 0);

// BOTH `unresolvable-after` controls ASSERT THE RESULTING DOCUMENT, not only the reason, because
// on this input `spliceRuns` SILENTLY DROPS THE INSERTED CONTENT: it emits `contentAtoms` only at
// `doc-start` or beside a matching atom id (ops.ts:135-141), so a foreign `after` matches nothing
// and the insert is never emitted. Review round 1 raised this as possibly a correctness finding
// above Minor. Measured, it is NOT one, and the reason is worth stating precisely:
//
//   - It is `spliceRuns` semantics, not the fallback's. `arrayStore` — the oracle — produces a
//     BYTE-IDENTICAL run list on the same call, which the assertions below pin. The fallback is
//     faithfully reproducing the model's own answer; there is nothing here for this layer to fix.
//   - `ops.ts:138-140` calls the shape "Unreachable for well-formed ops, since tombstones
//     guarantee any id that was ever present is still present". That is the same standing as
//     `unknown-id` below: cross-document, truncated or corrupted input, not a rebase artifact.
//     The reason table's earlier description ("a foreign/rebased insert reference") overstated it
//     and has been corrected — a rebase against this same document cannot produce it.
//
// What remains is a real design observation, reported rather than fixed here (it belongs to
// `ops.ts`, not to this layer): malformed input loses content SILENTLY rather than throwing, and
// before this commit nothing anywhere observed the loss. Now the reason is counted and the drop is
// pinned, so a future change to either goes red.
test("a pure insert after an unknown id reports unresolvable-after+no-liveness-range, and drops the content", () => {
  const store = seamStore();
  const oracle = arrayStore([...store.runs()]);
  const content = [text(pid("ins", 0), "h")];
  let out!: RunStore;
  const reported = collectFallbacks(() => { out = store.applySplice([], [], undefined, UNKNOWN, content); });
  expect(reasonsOf(reported)).toEqual(["unresolvable-after+no-liveness-range"]);
  expect(out.liveLength(), "the content is DROPPED, not inserted — see the note above").toBe(store.liveLength());
  expect(out.fullLength()).toBe(store.fullLength());
  expect([...out.runs()], "and the fallback matches the arrayStore oracle exactly, so the drop is spliceRuns', not ours")
    .toEqual([...oracle.applySplice([], [], undefined, UNKNOWN, content).runs()]);
});

test("a delete-and-insert after an unknown id reports unresolvable-after+unresolvable-after, and drops the content", () => {
  const store = seamStore();
  const oracle = arrayStore([...store.runs()]);
  // Same left tag, DIFFERENT right tag: carrying a liveness range takes `tryFastRangeDelete` past
  // its `no-liveness-range` early-out and into its own `after` resolution. The pair is what tells
  // the two apart, which is the argument for the composite being positional.
  const del = [pid("b", 2)], content = [text(pid("ins", 0), "zz")];
  let out!: RunStore;
  const reported = collectFallbacks(() => { out = store.applySplice(del, [], pid("l", 8), UNKNOWN, content); });
  expect(reasonsOf(reported)).toEqual(["unresolvable-after+unresolvable-after"]);
  // The DELETE lands (live -1) and the INSERT does not (full unchanged): a half-applied op, which
  // is exactly why the drop is worth pinning rather than leaving implied.
  expect(out.liveLength()).toBe(store.liveLength() - 1);
  expect(out.fullLength()).toBe(store.fullLength());
  expect([...out.runs()], "byte-identical to the arrayStore oracle")
    .toEqual([...oracle.applySplice(del, [], pid("l", 8), UNKNOWN, content).runs()]);
});

// The adversarial/corrupted-input control. No realistic op names a position the store has never
// seen; a cross-document or truncated transaction does. ADR 022's exception explicitly allows a
// control "at whatever level can construct one" — here that level is still the public API.
test("a delete naming an id this store has never seen reports unknown-id+unknown-id", () => {
  const store = seamStore();
  const reported = collectFallbacks(() => { store.applySplice([UNKNOWN], [], pid("l", 9), "doc-start", []); });
  expect(reasonsOf(reported)).toEqual(["unknown-id+unknown-id"]);
});

// The realistic one, and the shape ADR 022's Context cites: a revive. Undo of a CONTIGUOUS delete
// does NOT reach here — that is the bounded window `tryFastRangeDelete` fast-paths, and
// sumtree.test.ts:481 pins it. This is a revive whose ids resolve to a NON-CONTIGUOUS leaf set:
// two deletes in leaves 1 and 3, undone together.
test("a scattered (non-contiguous) revive reports multi-leaf-span+scattered-revive", () => {
  const base = seamStore();
  const d1 = base.applySplice([pid("b", 2)], [], pid("l", 0), "doc-start", []);   // leaf 1
  const d2 = d1.applySplice([pid("b", 67)], [], pid("l", 1), "doc-start", []);    // leaf 3
  expect(d2.liveLength(), "fixture check: two separate positions are tombstoned").toBe(base.liveLength() - 2);
  const reported = collectFallbacks(() => {
    const revived = d2.applySplice([], [pid("b", 2), pid("b", 67)], pid("l", 2), "doc-start", []);
    expect(revived.liveLength(), "the fallback still produces the right document").toBe(base.liveLength());
  });
  expect(reasonsOf(reported)).toEqual(["multi-leaf-span+scattered-revive"]);
});

// A real `revise` can replace live-contiguous text whose insertion anchor and deleted ids are
// separated by tombstone-bearing leaves in full space. That is ordinary record history, not an
// exotic disconnected edit, so it belongs on the bounded path just like the adjacent seam case.
test("a distant replacement anchor stays on the bounded multi-leaf path and matches arrayStore", () => {
  const runs: Run[] = [];
  for (let i = 0; i < 40; i++) {
    runs.push(marker(pid("b", i * 65), "paragraph"), text(pid("b", i * 65 + 1), "x".repeat(64)));
  }
  const store = sumTree(runs);
  const oracle = arrayStore([...store.runs()]);
  const del = [pid("b", 10 * 65), pid("b", 30 * 65)];
  const content = [text(pid("ins", 0), "zz")];
  let out!: RunStore;
  debugResetBuildTreeCount();
  debugResetLivenessKeyCount();
  const reported = collectFallbacks(() => {
    out = store.applySplice(del, [], pid("l", 6), pid("b", 0), content);
  });
  expect(reasonsOf(reported)).toEqual([]);
  expect(debugBuildTreeCount(), "the distant edit must path-copy, not rebuild the record").toBe(0);
  expect(debugLivenessKeyCount(), "untouched tombstone-separated leaves must not be scanned").toBeLessThan(200);
  const expected = oracle.applySplice(del, [], pid("l", 6), pid("b", 0), content);
  const explicitLiveness = (runs: readonly Run[]) => runs.map((r) => ({ ...r, deleted: r.deleted ?? false }));
  expect(explicitLiveness([...out.runs()])).toEqual(explicitLiveness([...expected.runs()]));
});

// `doc-start-outside-range` — a remaining disconnected shape, expressed with `after = "doc-start"`.
test("an insert at doc-start with a delete range elsewhere reports multi-leaf-span+doc-start-outside-range", () => {
  const store = seamStore();
  const reported = collectFallbacks(() => {
    store.applySplice([pid("b", 67)], [], pid("l", 7), "doc-start", [text(pid("ins", 0), "zz")]);
  });
  expect(reasonsOf(reported)).toEqual(["multi-leaf-span+doc-start-outside-range"]);
});

// The audit's degenerate-empty-leaf row (sumtree.ts:662), CORRECTED. It predicted "an edit next to an already-fully-tombstoned
// leaf"; that shape cannot reach this branch, because the guard tests `runs.length === 0` (NO
// runs) and a tombstoned run is still a run — `spliceRuns` flips `deleted` and never removes an
// atom. A zero-run leaf comes from exactly one place: `chunkRuns`'s `if (leaves.length === 0) leaves.push([])` (sumtree.ts:138) for an empty run list. So the real client is the FIRST INSERT INTO AN EMPTY
// DOCUMENT — a brand-new record's first keystroke, which is realistic and costs nothing, since
// the "whole record" being rebuilt is empty.
test("the first insert into an empty document reports degenerate-empty-leaf+no-liveness-range", () => {
  const store = sumTree([]);
  expect([...store.chunks()][0]!.runs.length, "fixture check: an empty doc really has one zero-run leaf").toBe(0);
  const reported = collectFallbacks(() => {
    const out = store.applySplice([], [], undefined, "doc-start", [marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hi")]);
    expect(out.liveLength()).toBe(3);
  });
  expect(reasonsOf(reported)).toEqual(["degenerate-empty-leaf+no-liveness-range"]);
});

// A splice with nothing in it. No op generator in this repo emits one (`spliceAt` always carries
// ids or content), so this is a reachability control rather than a hot-path finding — but it is a
// real O(record) rebuild producing an identical tree, and it is reachable through the public API,
// so it is reported rather than assumed away.
//
// THE LAYER IS PINNED HERE, not just the reason (2026-08-03, whole-branch review). `reasonsOf`
// discards `layer`, so before this assertion `sumtree.ts`'s `layer: "sumtree"` was asserted
// NOWHERE: renaming it to `"WRONG-LAYER"` left 391 tests green. A mis-tagged layer silently empties
// every `byLayer("sumtree")` query and routes a real alarm to the wrong owner, so one control per
// layer asserts the whole object. (The projector's cold-start control already does; threads'
// cold-start control now does too.)
test("a splice with no ids and no content reports empty-edit+no-liveness-range, on the sumtree layer", () => {
  const store = seamStore();
  const reported = collectFallbacks(() => { store.applySplice([], [], undefined, "doc-start", []); });
  expect(reported).toEqual([{ layer: "sumtree", reason: "empty-edit+no-liveness-range" }]);
});

// NO CONTROL, DECLARED: `degenerate-range-leaf`. It requires a zero-run leaf that owns a position
// id, and by the `chunkRuns` argument above a zero-run leaf only ever exists ALONE in an empty
// document, owning no ids. It is a defensive guard inside a fast path, not a fallback, so ADR 022's
// dead-code corollary does not reach it — it retires a fallback no input can reach, and this
// layer's fallback has the seven clients controlled above. Recorded here so a future reader meets
// the reachability argument instead of re-deriving it, or "cleaning up" a guard on the model's
// correctness path.
//
// The argument has TWO halves and this tripwire guards BOTH (review round 1: an earlier version
// guarded only the first, while claiming the whole thing in its title).
//
//   1. CONSTRUCTION — `chunkRuns` emits a zero-run leaf only for an empty run list, never beside a
//      populated one. Asserted over three run lists, including one long enough to span leaves.
//   2. EDITING — no edit can empty a POPULATED leaf, because `spliceRuns` pushes every existing
//      atom into `out` and `recompress` emits at least one run per atom (ops.ts:112-144): a delete
//      tombstones in place, it does not remove. This is the load-bearing half — nothing else in the
//      suite would catch a future `recompress` that dropped fully-tombstoned runs — and it is
//      asserted the only way that matters: delete EVERY position in the document and check that no
//      leaf lost its runs. Both dispatch routes are exercised, because the guards live on both: the
//      fast path (a clean delete of every id) and the rebuild-first fallback (the same delete with
//      one unknown id mixed in, which forces `unknown-id+unknown-id`).
test("a zero-run leaf can only exist alone: neither construction nor any edit can produce one beside a populated leaf", () => {
  // Half 1: construction.
  for (const runs of [[], [marker(pid("b", 0), "paragraph")], [marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(200))]]) {
    const sizes = leafSizes(sumTree(runs));
    expect(sizes.filter((n) => n === 0).length, `a zero-run leaf appeared beside others: ${sizes.join(",")}`)
      .toBe(runs.length === 0 ? 1 : 0);
  }

  // Half 2: editing. Tombstone the entire document and confirm every leaf still holds runs.
  const store = seamDoc().store;
  const everyId = [...store.runs()].flatMap((r) =>
    r.kind === "text" ? Array.from({ length: r.text.length }, (_, i) => pid(r.startId.agent, r.startId.counter + i)) : [r.id]);
  expect(everyId.length, "fixture check: the whole document is being deleted").toBe(store.fullLength());

  // The zero-run check comes FIRST deliberately: an edit that removed atoms would also collapse
  // `fullLength`, and if that assertion ran first the failure message would name the symptom
  // rather than the fact this test is titled after. Verified by injecting a `recompress` that
  // drops tombstoned atoms — this line is the one that fires.
  const viaFastPath = store.applySplice(everyId, [], pid("l", 90), "doc-start", []);
  expect([...viaFastPath.chunks()].filter((c) => c.runs.length === 0), "a fully-tombstoned leaf still holds its runs").toEqual([]);
  expect(viaFastPath.liveLength(), "fixture check: nothing is live any more").toBe(0);
  expect(viaFastPath.fullLength(), "a delete tombstones in place — full length is unchanged").toBe(store.fullLength());

  const viaFallback = store.applySplice([...everyId, UNKNOWN], [], pid("l", 91), "doc-start", []);
  expect([...viaFallback.chunks()].filter((c) => c.runs.length === 0), "and so does one rebuilt by the fallback").toEqual([]);
});
