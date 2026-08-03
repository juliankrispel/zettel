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
  debugSetFallbackSinkForTest, fallbackCollector, marker, pid, sumTree, text,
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
// Every corpus member edits at live offset 1 (`spliceAt(d, 1, ...)`), which is a property of the
// corpus, not a choice available here. That makes the FIXTURE the only lever on where the edit
// lands relative to a leaf boundary — which is exactly why `seamDoc` exists.

const leafSizes = (store: RunStore): number[] =>
  [...store.chunks()].map((c) => c.runs.reduce((n, r) => n + (r.kind === "text" ? r.text.length : 1), 0));

// ONE leaf with room. marker(1) + 4 × text(8) = 33 positions ⇒ 31 free, more than any corpus
// member inserts (`paste` is the largest at 11). Multi-run on purpose: a single run cannot expose
// a run-boundary effect.
const headroomDoc = (): Doc => {
  const runs: Run[] = [marker(pid("b", 0), "paragraph")];
  for (let i = 0; i < 4; i++) runs.push(text(pid("b", 1 + i * 8), "x".repeat(8)));
  return { store: sumTree(runs), markOps: [] };
};

// THE SEAM FIXTURE. marker(1) + text(64): 1 + 64 = 65 > 64, so `chunkRuns` closes the leaf after
// the marker and leaf sizes come out 1, 64, 1, 64. Live offset 1 — where every corpus member edits
// — is therefore the FIRST CHARACTER OF LEAF 1, while the `after` reference `spliceAt` derives for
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
    expect(leafSizes(fixture.make().store), `fixture "${fixture.name}" no longer has its stated leaf arithmetic`)
      .toEqual([...fixture.leaves]);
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

test("a pure insert after an unknown id reports unresolvable-after+no-liveness-range", () => {
  const store = seamStore();
  const reported = collectFallbacks(() => { store.applySplice([], [], undefined, UNKNOWN, [text(pid("ins", 0), "h")]); });
  expect(reasonsOf(reported)).toEqual(["unresolvable-after+no-liveness-range"]);
});

test("a delete-and-insert after an unknown id reports unresolvable-after+unresolvable-after", () => {
  const store = seamStore();
  // Same left tag, DIFFERENT right tag: carrying a liveness range takes `tryFastRangeDelete` past
  // its `no-liveness-range` early-out and into its own `after` resolution. The pair is what tells
  // the two apart, which is the argument for the composite being positional.
  const reported = collectFallbacks(() => {
    store.applySplice([pid("b", 2)], [], pid("l", 8), UNKNOWN, [text(pid("ins", 0), "zz")]);
  });
  expect(reasonsOf(reported)).toEqual(["unresolvable-after+unresolvable-after"]);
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

// `after-unattributable` (sumtree.ts:875) — found by the read-only scout, named by neither the audit's row 11 nor its notes. A
// single op whose delete range and insertion point are far apart: `after` resolves to a leaf that
// is neither the range nor either of its immediate neighbours.
test("a delete whose insert lands in a distant leaf reports multi-leaf-span+after-unattributable", () => {
  const store = seamStore();
  const reported = collectFallbacks(() => {
    store.applySplice([pid("b", 67), pid("b", 68)], [], pid("l", 6), pid("b", 0), [text(pid("ins", 0), "zz")]);
  });
  expect(reasonsOf(reported)).toEqual(["multi-leaf-span+after-unattributable"]);
});

// `doc-start-outside-range` (sumtree.ts:866) — an EIGHTH cause, named by neither the audit nor the scout's survey; found while tagging
// the branches. Same disconnected shape as the one above, expressed with `after = "doc-start"`.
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
test("a splice with no ids and no content reports empty-edit+no-liveness-range", () => {
  const store = seamStore();
  const reported = collectFallbacks(() => { store.applySplice([], [], undefined, "doc-start", []); });
  expect(reasonsOf(reported)).toEqual(["empty-edit+no-liveness-range"]);
});

// NO CONTROL, DECLARED: `degenerate-range-leaf` (sumtree.ts:853) and `degenerate-neighbour-leaf`
// (:858). Both require a zero-run leaf that either owns a position id or has neighbours, and by
// the `chunkRuns` argument above a zero-run leaf only ever exists ALONE in an empty document,
// owning no ids. They are defensive guards inside a fast path, not fallbacks, so ADR 022's
// dead-code corollary does not reach them — it retires a fallback no input can reach, and this
// layer's fallback has the eight clients controlled above. Recorded here so a future reader meets
// the reachability argument instead of re-deriving it, or "cleaning up" a guard on the model's
// correctness path. This assertion is the tripwire: if a run list ever CAN produce a zero-run leaf
// beside a populated one, it goes red and the two tags need controls.
test("a zero-run leaf can only exist alone, which is why two decline tags have no control", () => {
  for (const runs of [[], [marker(pid("b", 0), "paragraph")], [marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(200))]]) {
    const sizes = leafSizes(sumTree(runs));
    expect(sizes.filter((n) => n === 0).length, `a zero-run leaf appeared beside others: ${sizes.join(",")}`)
      .toBe(runs.length === 0 ? 1 : 0);
  }
});
