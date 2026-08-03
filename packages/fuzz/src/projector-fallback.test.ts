// The projector's fallback gates (ADR 022 as amended — docs/decisions/022-keypress-derived-state-
// locality.md; audit row 10). `packages/projection/src/projector.ts` keeps three fast paths and a
// recompute-from-scratch fallback behind each; this file is the pair of gates that keeps them
// honest, in the shape `tools/newsprint/web/thread-cache.test.ts` established:
//
//   - ONE negative gate: no shared-corpus shape may reach ANY of them, generation by generation.
//   - ONE positive control PER REASON: a constructed input that forces exactly that fallback and
//     insists the sink heard it. Without these the negative gate proves nothing — zero reported
//     and zero occurred are indistinguishable from its side, so deleting a `fallbackSink(...)`
//     call would turn it green.
//
// It lives in `@zettel/fuzz`, not next to the layer: it needs `OP_CORPUS`, and
// `packages/projection`'s tsconfig sets `rootDir: src`, so a test there reaching into
// `packages/fuzz` would break `tsc -b`. It also puts this beside `keypress-scaling.test.ts`, the
// projector's other call-count gate. The two are complementary, not redundant: that one sweeps
// record SIZE and asserts the fast path's counters stay O(1); this one asserts the fallback is
// not entered at all, and names WHY when it is. Neither subsumes the other — a fallback taken at
// n=8 costs too little for a scaling sweep to notice, and a fast path that silently degrades from
// 1 to n recomputes never enters a fallback at all.
import { expect, test } from "vitest";
import {
  apply, doc, fallbackCollector, indent, marker, pid, spliceAt, sumTree, text, tx,
  type Chunk, type Doc, type Fallback,
} from "@zettel/model";
import { projector, debugSetFallbackSinkForTest } from "@zettel/projection";
import { OP_CORPUS } from "./op-corpus.js";

const meta = { origin: "t", agent: "a" } as const;

// A one-block prose doc, comfortably inside LEAF_TARGET (64 full positions) so no corpus member's
// insert can split a leaf — a split is a REAL fallback (`new-chunk-id`, controlled below) and
// letting the fixture provoke one would make the negative gate fail for the harness's reasons
// rather than the member's.
const proseDoc = (): Doc => doc(marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(40)));

const reasonsOf = (all: readonly Fallback[]): string[] => all.map((f) => f.reason);

// Run `body` with the sink installed, and return everything it reported. Every control below
// primes OUTSIDE this helper: the first `project()` on a fresh projector is necessarily a cold
// start, which is a real (and legitimate) fallback, so priming under the sink would smear
// `cold-start` across every assertion regardless of what is under test.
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

// Drives `member.steps(d)` — EVERY intermediate document, in order — not just the final one,
// because that is what a real editor session does: `project()` runs once per committed doc
// version, never once per multi-transaction edit. Jumping straight to the end of a multi-step
// member would advance the store more than one step and trip the foreign-lineage guard, which is
// a different question (the external-apply batch gap, audit row 6) with its own pin below.
test("no op-corpus shape sends the projector to a fallback, generation by generation", () => {
  for (const member of OP_CORPUS) {
    if (member.pending !== undefined) continue; // declared, not yet runnable — see op-corpus.ts
    const p = projector();
    const d = proseDoc();
    p.project(d); // prime, as a real session has — sink not yet installed
    const reported = collectFallbacks(() => {
      for (const generation of member.steps(d)) p.project(generation);
    });
    expect(
      reasonsOf(reported),
      `corpus shape "${member.name}" reached a projector fallback`,
    ).toEqual([]);
  }
});

// ── POSITIVE CONTROLS, one per reason ──────────────────────────────────────────

test("cold start: the first project reports through the sink", () => {
  const p = projector();
  const reported = collectFallbacks(() => { p.project(proseDoc()); });
  // TWO reports, one per fast path missed: pass 1 could not use `changedChunks()`'s delta, and
  // pass 3 had no block caches to patch. Both were paid for; see projector.ts's header on why
  // collapsing this pair into one report was tried and reverted.
  expect(reported).toEqual([
    { layer: "projector", reason: "unverified-successor" },
    { layer: "projector", reason: "cold-start" },
  ]);
  expect(p.lastStructureDirty(), "fixture check: the cold start really did take the fallback").toBe(true);
});

// Realistic: two documents through one projector (a branch, an undo, a second record). Also the
// shape any store advanced more than ONE step arrives in — a multi-op transaction or an
// `applyExternal` batch (audit note 2), which is why this reason is worth telling apart from a
// plain cold start even though the machine state it produces is identical.
test("foreign lineage: an unrelated doc through the same projector reports foreign-lineage", () => {
  const p = projector();
  p.project(proseDoc());
  const unrelated = doc(marker(pid("other", 0), "paragraph"), text(pid("other", 1), "different record"));
  const reported = collectFallbacks(() => { p.project(unrelated); });
  // Pass 1 reports that the delta was unusable; pass 3 reports WHY the caches were empty. The
  // second is what distinguishes this from a plain cold start, which is the whole point of the
  // reason — the machine state the two produce is identical.
  expect(reported).toEqual([
    { layer: "projector", reason: "unverified-successor" },
    { layer: "projector", reason: "foreign-lineage" },
  ]);
});

test("leaf split: an insert that overflows a leaf reports new-chunk-id", () => {
  const p = projector();
  let d: Doc = { store: sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(60))]), markOps: [] };
  const before = [...d.store.chunks()].length;
  p.project(d);
  d = apply(d, tx(meta, spliceAt(d, 30, 0, [text(pid("a", 0), "y".repeat(200))])));
  const reported = collectFallbacks(() => { p.project(d); });
  expect([...d.store.chunks()].length, "fixture check: the store really did split a leaf").toBeGreaterThan(before);
  expect(reasonsOf(reported)).toEqual(["new-chunk-id"]);
});

test("marker inserted mid-block: a moved block boundary reports chunk-shape-changed", () => {
  const p = projector();
  let d: Doc = { store: sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello world")]), markOps: [] };
  p.project(d);
  d = apply(d, tx(meta, spliceAt(d, 6, 0, [marker(pid("m", 0), "paragraph")])));
  const reported = collectFallbacks(() => { p.project(d); });
  expect(p.assembledBlocks().length, "fixture check: the block really did split in two").toBe(2);
  expect(reasonsOf(reported)).toEqual(["chunk-shape-changed"]);
});

// INTERNAL-API control, and deliberately so. `projector.ts`'s chunk-removal arm declares itself as
// future-proofing for a MERGING store; the current sumTree never merges leaves, so no realistic op
// removes a chunk id. ADR 022's dead-code corollary is scoped to ACCIDENTAL unreachability, and
// its exception requires a control "at whatever level can construct one" — this is that level: a
// store double that reports the same lineage (so every surviving chunk stays clean and the pass
// reaches the set-diff with `structureDirtyReason` still null) while omitting a chunk the previous
// pass saw.
test("chunk-id removal (merging-store future-proofing): a chunk-omitting store double reports chunk-id-removed", () => {
  const p = projector();
  // 100 chars ⇒ more than one leaf, so there is a chunk to drop. The dropped chunk carries no
  // marker, so no BLOCK disappears with it — this control isolates the pass-3 arm from pass 4's.
  const d: Doc = { store: sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(100))]), markOps: [] };
  p.project(d);
  const kept: Chunk[] = [...d.store.chunks()].slice(0, -1);
  expect(kept.length, "fixture check: the doc must span more than one chunk").toBeGreaterThan(0);
  const shrunk: Doc = { ...d, store: { ...d.store, chunks: () => kept } };
  const reported = collectFallbacks(() => { p.project(shrunk); });
  expect(reasonsOf(reported)).toEqual(["chunk-id-removed"]);
});

test("marker deleted: a vanished block key reports block-removed", () => {
  const p = projector();
  let d: Doc = { store: sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello"), marker(pid("m", 0), "paragraph"), text(pid("m", 1), "world")]), markOps: [] };
  p.project(d);
  expect(p.assembledBlocks().length).toBe(2);
  d = apply(d, tx(meta, spliceAt(d, 6, 1, undefined, undefined, undefined, pid("del", 6)))); // delete marker m:0
  const reported = collectFallbacks(() => { p.project(d); });
  expect(p.assembledBlocks().length, "fixture check: the two blocks really did merge").toBe(1);
  // TWO reports, and both are earned: pass 3 rebuilt the block sequence (the boundary moved) and
  // pass 4 re-derived every corrected parent (a block key vanished, which can orphan whatever
  // named it as parent). Independent fallbacks, independent costs — see projector.ts's header.
  expect(reasonsOf(reported)).toEqual(["chunk-shape-changed", "block-removed"]);
});

// `indent` is a MARK op: it reuses the store, so pass 1 and pass 3 both stay on their fast paths
// and the only fallback these two controls can reach is pass 4's cycle valve. That is what makes
// them discriminating rather than incidentally-red.
test("cycle formed: an indent making a block its own ancestor reports cycle-formed", () => {
  const p = projector();
  const A = pid("blk", 0), B = pid("blk", 1);
  let d: Doc = { store: sumTree([marker(A, "list-item"), text(pid("t", 0), "a".repeat(40)), marker(B, "list"), text(pid("t", 40), "b".repeat(40))]), markOps: [] };
  p.project(d);
  d = apply(d, tx(meta, indent(d, A, B, pid("m", 0)))); // A -> B (valid: list contains list-item)
  p.project(d);
  d = apply(d, tx(meta, indent(d, B, A, pid("m", 1)))); // B -> A: forms the A<->B cycle
  const reported = collectFallbacks(() => { p.project(d); });
  expect(reasonsOf(reported)).toEqual(["cycle-formed"]);
});

test("cycle broken: re-opening a standing cycle reports cycle-broken", () => {
  const p = projector();
  const A = pid("blk", 0), B = pid("blk", 1), W = pid("blk", 2);
  let d: Doc = { store: sumTree([marker(A, "list-item"), text(pid("t", 0), "aaaa"), marker(B, "list"), text(pid("t", 10), "bbbb"), marker(W, "list-item"), text(pid("t", 20), "wwww")]), markOps: [] };
  p.project(d);
  d = apply(d, tx(meta, indent(d, W, B, pid("m", 0)))); // W -> B
  p.project(d);
  d = apply(d, tx(meta, indent(d, B, A, pid("m", 1)))); // B -> A
  p.project(d);
  d = apply(d, tx(meta, indent(d, A, B, pid("m", 2)))); // A -> B: forms the cycle; W's chain runs through it
  p.project(d);
  d = apply(d, tx(meta, indent(d, A, "root", pid("m", 3)))); // A -> root: BREAKS it
  const reported = collectFallbacks(() => { p.project(d); });
  // `cycleDetected` is FALSE on this pass — the cycle is gone, so nothing resolves via "cycle"
  // anymore. Only `hadCycle && anyParentChanged` catches it, which is exactly the arm this
  // reason names and the M2-Critical the valve exists for.
  expect(reasonsOf(reported)).toEqual(["cycle-broken"]);
});

// PIN — the external-apply batch gap (audit row 6), the projector's half of the one
// `thread-cache.test.ts` pins for `threads.ts`. Skipping straight to the final generation of a
// multi-step member advances the store more than one step, so `doc.store.prevLineage` is an
// intermediate store the projector never saw and the foreign-lineage guard throws away EVERY
// cache. Per audit note 2 this is not only a batch: any single transaction carrying two or more
// splice ops arrives the same way.
//
// If this ever goes green, the projector learned to walk a multi-step lineage chain: update this
// gate, audit row 6, and audit note 2 rather than deleting the assertion.
test(
  "PIN: skipping intermediate generations trips foreign-lineage — the multi-step store advance " +
  "(audit row 6 / note 2). If this goes green, the projector learned batches; update this gate " +
  "and the audit.",
  () => {
    const probe = proseDoc();
    const multiStep = OP_CORPUS.filter((m) => m.pending === undefined && m.steps(probe).length > 1);
    expect(multiStep.length, "this pin has nothing to pin if no multi-step corpus member exists").toBeGreaterThan(0);
    for (const member of multiStep) {
      const p = projector();
      const d = proseDoc();
      p.project(d); // prime, sink not yet installed
      const reported = collectFallbacks(() => { p.project(member.apply(d)); });
      expect(
        reasonsOf(reported),
        `"${member.name}" jumped the store more than one step, so the projector must report it`,
      ).toEqual(["unverified-successor", "foreign-lineage"]);
    }
  },
);
