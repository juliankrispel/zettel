// The projector's fallback gates (audit row 10). `packages/projection/src/projector.ts` keeps three fast paths and a
// recompute-from-scratch fallback behind each; this file is the pair of gates that keeps them
// honest:
//
//   - ONE negative gate: no shared-corpus shape may reach ANY of them, generation by generation,
//     on a record whose receiving leaf has ROOM. That qualifier is load-bearing and measured, not
//     hedging — see the leaf-split PIN below, which is the same claim's known counterexample.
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
import { createDoc,
  apply, indent, marker, pid, spliceAt, sumTree, text, tx,
  type Chunk, type Doc, type Fallback, type Run, type RunStore,
} from "@zettel/model";
import { fallbackCollector } from "@zettel/model/testing";
import { debugSetFallbackSinkForTest, projectorStats } from "@zettel/projection/testing";
import { project, projector } from "@zettel/test-islands/bound";
import { buildAgedRecord } from "./aged-record.js";
import { OP_CORPUS } from "./op-corpus.js";

const meta = { origin: "t", peer: "a" } as const;

// ── Fixtures, and the leaf arithmetic that decides what they can prove ─────────
//
// Review round 1, FINDING 1: the first version of this file ran the whole negative gate on
// `doc(marker, text("x".repeat(40)))` — an ARRAY store (see fixtures.ts: `doc()` is
// `arrayStore(runs)`), which has exactly one chunk and cannot split at any length. The gate's
// headline claim ("no corpus shape reaches ANY fallback") was therefore one its fixture
// structurally could not fail for the two chunk-set reasons, and it reported a clean sweep that
// was an artifact of the fixture rather than a fact about the layer.
//
// What the sumTree actually does (LEAF_TARGET = 64 full positions, sumtree.ts:34): an insert of
// `k` positions into a leaf already holding `occ` SPLITS it when `occ + k > 64`. Measured, at
// `paste`'s k=11: a single block of 52 text positions (53 with its marker) stays whole, 53 (54)
// splits. So a fixture proves "no corpus shape reaches a fallback" only for records whose
// RECEIVING LEAF has headroom — which every fixture below states in its own arithmetic instead of
// leaving it to luck.
//
// EVERY FIXTURE BELOW STATES ITS LEAF SIZES IN A `leaves:` FIELD AND THE GATE ASSERTS THEM
// (2026-08-03, whole-branch review). Before that this arithmetic lived only in prose, and it had
// ALREADY DRIFTED: `proseMultiChunk`'s comment claimed "41 positions each ... 23 free per leaf and
// one block per leaf" while the measured sizes are `[42, 41, 41, 40]`. Nothing asserted any of it,
// so replacing `proseMultiChunk` with a single one-block, one-chunk doc — destroying its entire
// reason to exist — left this file green at 11/11. That is FINDING 1's own defect class
// (commit f402cae) recurring in the file f402cae fixed, which is what a stated-but-unasserted
// fixture claim will always eventually do. `sumtree-fallback.test.ts:150` does it this way; so
// does this file now.
const leafSizes = (store: RunStore): number[] =>
  [...store.chunks()].map((c) => c.runs.reduce((n, r) => n + (r.kind === "text" ? r.text.length : 1), 0));

const blockRuns = (blocks: number, textLen: number): Run[] => {
  const runs: Run[] = [];
  for (let i = 0; i < blocks; i++) {
    const base = i * (textLen + 1);
    runs.push(marker(pid("b", base), "paragraph"));
    runs.push(text(pid("b", base + 1), "x".repeat(textLen)));
  }
  return runs;
};

// One block, SEVERAL text runs — the shape a block typed into a few times has. Multi-run, because
// FINDING 1's fixture was a single run and a single run is exactly the shape that cannot expose a
// run-boundary effect. 4 × 8 + marker = 33 positions ⇒ 31 free in its one leaf, more than any
// corpus member inserts.
const proseOneChunk = (): Doc => {
  const runs: Run[] = [marker(pid("b", 0), "paragraph")];
  for (let i = 0; i < 4; i++) runs.push(text(pid("b", 1 + i * 8), "x".repeat(8)));
  return createDoc(sumTree(runs));
};

// FOUR blocks over FOUR chunks. Each block is 41 positions (marker + 40), but the LEAVES are
// `[42, 41, 41, 40]` — measured, and corrected 2026-08-03 from a comment that claimed "41
// positions each ... one block per leaf". `chunkRuns` closes a leaf when the NEXT RUN would push
// it past LEAF_TARGET=64, and a run is a marker or a text run, not a block: leaf 0 takes
// marker+text+marker (1+40+1 = 42) and stops because the following 40-char text would make 82.
// So every leaf straddles a block boundary, holding one block's text and the NEXT block's marker.
// "One block per leaf" was never true of this fixture.
//
// The receiving leaf (leaf 0, where every corpus generation edits — live offsets 1, 2 and 3;
// widened 2026-08-04 with `two-seat-duel`, which aims both seats at 3) is the
// one at 42, so it has 22 free positions, not 23. That still clears `paste`'s k=11, which is what
// the negative gate needs from it. This is the multi-chunk coverage FINDING 1 asked for: the
// corpus edits land in chunk 0 of a doc that genuinely has chunks 1-3 behind it.
const proseMultiChunk = (): Doc => (createDoc(sumTree(blockRuns(4, 40))));

const HEADROOM_FIXTURES = [
  { name: "one block, four text runs, one chunk (31 free positions)", make: proseOneChunk, leaves: [33] },
  { name: "four blocks, four chunks (22 free in the receiving leaf)", make: proseMultiChunk, leaves: [42, 41, 41, 40] },
] as const;

// The fixture the positive controls prime with. Same as `proseOneChunk` — a control forces its own
// fallback deliberately, so all it needs from the fixture is that nothing ELSE fires.
const proseDoc = proseOneChunk;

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

// Covers every fixture in HEADROOM_FIXTURES, i.e. records whose receiving leaf can absorb the
// insert. The leaf-FULL case is the pin immediately below; between them the two tests state the
// whole truth about this corpus rather than the half of it a single fixture happened to show.
//
// Drives `member.steps(d)` — EVERY intermediate document, in order — not just the final one,
// because that is what a real editor session does: `project()` runs once per committed doc
// version, never once per multi-transaction edit. Jumping straight to the end of a multi-step
// member would advance the store more than one step and trip the foreign-lineage guard, which is
// a different question (the external-apply batch gap, audit row 6) with its own pin below.
//
// THE NAME CARRIES THE QUALIFIER (2026-08-03, whole-branch review). It used to read "no op-corpus
// shape sends the projector to a fallback" flat — a claim the PIN directly below proves false for
// four of six members. The branch settled this question one commit earlier, for the pin's own
// name: the name is what a CI reader sees, so a qualifier that lives only in the header is a
// qualifier that is not there.
test(
  "on a record whose receiving leaf has room, no single-step op-corpus shape sends the projector to " +
  "a fallback, generation by generation -- block MARKER inserts included",
  () => {
    // Per-member MEASURED expectations, in the shape the leaf-aligned pin below and
    // a host thread-cache's own negative gate already use -- a flat `[]` for every member plus a
    // `toBeDefined()` that fails CLOSED on a new one. It became a map on 2026-08-05 (Reading API
    // v1, Task 9) when the corpus gained its first two members that INSERT A BLOCK MARKER, and it
    // reddened rather than defaulting them green.
    //
    // A MARKER is a chunk boundary, so inserting one re-shapes the chunk set however much room the
    // leaf had. Until 2026-12-10 that sent pass 3 to its whole-document walk (`chunk-shape-changed`
    // for both members below); pass 3 now re-walks only the changed region (projector.ts,
    // `runRegion`), so a marker insert is not a fallback. What remains is the batch gap.
    const EXPECTED: Record<string, readonly string[]> = {
      typing: [], backspace: [], "undo-revive": [], paste: [], "multi-range": [],
      "contiguous-double-insert": [], "two-seat-duel": [], "retire-promotes-runner-up": [],
      // gen1 splices in a paragraph marker: incremental. gen2 is the input rule's own
      // transaction: TWO splice ops, so the store advances two steps and the pass-1 lineage guard
      // DECLINES (`unverified-successor`, `foreign-lineage`) -- audit note 2, met without skipping
      // a generation. A pass-1 decline leaves pass 3 empty caches, so pass 3 walks every chunk.
      "input-rule-list": ["unverified-successor", "foreign-lineage"],
      // gen1 splices in a list container + three item markers, gen2 splices in the sub-list marker,
      // gen3 is a lone `indent` MARK op: all incremental.
      "indent-batch": [],
    };
    for (const fixture of HEADROOM_FIXTURES) {
      // The fixture's stated leaf arithmetic, asserted rather than narrated: this gate's whole
      // claim is scoped by "the receiving leaf has room", so a fixture that silently stops having
      // headroom would keep the gate green while draining its meaning.
      expect(leafSizes(fixture.make().store), `fixture "${fixture.name}" no longer has its stated leaf arithmetic`)
        .toEqual([...fixture.leaves]);
      for (const member of OP_CORPUS) {
        if (member.pending !== undefined) continue; // declared, not yet runnable — see op-corpus.ts
        const expected = EXPECTED[member.name];
        expect(expected, `corpus member "${member.name}" is not accounted for in this gate — a new member needs a measured entry, not a default`).toBeDefined();
        const p = projector();
        const d = fixture.make();
        p.project(d); // prime, as a real session has — sink not yet installed
        const reported = collectFallbacks(() => {
          for (const generation of member.steps(d)) p.project(generation);
        });
        expect(
          reasonsOf(reported),
          `corpus shape "${member.name}" reached a projector fallback on ${fixture.name}`,
        ).toEqual(expected);
      }
    }
  },
);

// THE LEAF-SPLIT GATE (a PIN until 2026-12-10).
//
// The gate above holds on records whose receiving leaf has room. On `buildAgedRecord` — this
// repo's own realistic prose fixture, whose blocks fill a leaf EXACTLY (aged-record.ts: marker +
// 63 = 64 = LEAF_TARGET, "the actual shape of thesis.zettel") — every INSERTION-shaped corpus
// member splits a leaf. Until 2026-12-10 that was a fallback: a new chunk id (`new-chunk-id`) sent
// pass 3 to its O(chunks + blocks) walk of the whole document, measured at 10.3 ms for a
// one-character insert at n=8,000 against 4.1 ms for a backspace. Pass 3 now re-walks only the
// changed region (projector.ts, `runRegion`): the split leaf and its new neighbour are just dirty
// chunks, so a split is no longer a fallback and no pass is structural.
//
// It still runs every member on the leaf-FULL record, because that is the record shape on which
// the split happens: `keypress-scaling.test.ts`'s leaf-splitting insert sweeps the same shape
// across sizes.
test(
  "on a leaf-aligned record, where every insertion-shaped corpus member splits a leaf, no single-step " +
  "member sends the projector to a fallback or a structural pass",
  () => {
    // TWO NUMBERS PER MEMBER, not one: the reported fallbacks and the structural passes are not
    // the same set counted twice. `input-rule-list`'s gen2 is PASS 1 declining (the store advanced
    // two steps -- one transaction, two splice ops), which leaves pass 3 empty caches and so one
    // structural pass, against TWO reasons. Neither number can be derived from the other.
    const EXPECTED: Record<string, { readonly reasons: readonly string[]; readonly structural: number }> = {
      typing: { reasons: [], structural: 0 },
      backspace: { reasons: [], structural: 0 },
      "undo-revive": { reasons: [], structural: 0 },
      paste: { reasons: [], structural: 0 },
      "multi-range": { reasons: [], structural: 0 },
      "contiguous-double-insert": { reasons: [], structural: 0 },
      // Six single-character inserts, of which the first splits the leaf.
      "two-seat-duel": { reasons: [], structural: 0 },
      // The corpus's first MARK-ONLY member: `applyOp`'s mark branch reuses the store OBJECT.
      "retire-promotes-runner-up": { reasons: [], structural: 0 },
      // Both splice in block MARKERS (see the headroom gate above).
      "input-rule-list": { reasons: ["unverified-successor", "foreign-lineage"], structural: 1 },
      "indent-batch": { reasons: [], structural: 0 },
    };
    // `typing` is the load-bearing member: one character is the cheapest edit a keypress can be.
    expect(EXPECTED["typing"], "this gate's load-bearing member is missing or renamed").toEqual({ reasons: [], structural: 0 });

    for (const member of OP_CORPUS) {
      if (member.pending !== undefined) continue;
      const expected = EXPECTED[member.name];
      expect(expected, `corpus member "${member.name}" is not accounted for in this gate — a new member needs a measured entry, not a default`).toBeDefined();
      const p = projector();
      const d = buildAgedRecord(8);
      p.project(d);
      if (member.name === "typing") {
        expect([...member.apply(d).store.chunks()].length, "fixture check: typing really does split a leaf").toBeGreaterThan([...d.store.chunks()].length);
      }
      // Read `lastStructureDirty()` after EVERY generation, not once at the end: a multi-step
      // member can split a leaf on its first transaction and stay on the fast path for its
      // second, and a check that only looked at the final pass would read `false` and call the
      // reported fallback a lie. (It did, for `contiguous-double-insert`, before this loop.)
      const structural: boolean[] = [];
      const reported = collectFallbacks(() => {
        for (const generation of member.steps(d)) { p.project(generation); structural.push(projectorStats(p).lastStructureDirty()); }
      });
      expect(reasonsOf(reported), `"${member.name}" on a leaf-aligned record`).toEqual(expected!.reasons);
      // Not just the string: as many generations really took the structural path as the member's
      // MEASURED structural count. Equality, not `some` — an extra silent structural pass is a
      // defect too.
      expect(
        structural.filter(Boolean).length,
        `"${member.name}": structural passes must match this member's measured count`,
      ).toBe(expected!.structural);
    }
  },
);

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
  expect(projectorStats(p).lastStructureDirty(), "fixture check: the cold start really did take the fallback").toBe(true);
});

// Realistic: two documents through one projector (a branch, an undo, a second record). Also the
// shape any store advanced more than ONE step arrives in — a multi-op transaction or an
// `applyExternal` batch (audit note 2), which is why this reason is worth telling apart from a
// plain cold start even though the machine state it produces is identical.
test("foreign lineage: an unrelated doc through the same projector reports foreign-lineage", () => {
  const p = projector();
  p.project(proseDoc());
  const unrelated: Doc = createDoc(sumTree([marker(pid("other", 0), "paragraph"), text(pid("other", 1), "different record")]));
  const reported = collectFallbacks(() => { p.project(unrelated); });
  // Pass 1 reports that the delta was unusable; pass 3 reports WHY the caches were empty. The
  // second is what distinguishes this from a plain cold start, which is the whole point of the
  // reason — the machine state the two produce is identical.
  expect(reported).toEqual([
    { layer: "projector", reason: "unverified-successor" },
    { layer: "projector", reason: "foreign-lineage" },
  ]);
});

// The three controls below were positive controls for `new-chunk-id`, `chunk-shape-changed` and
// `chunk-id-removed` until 2026-12-10, when pass 3 learned to re-walk only the changed region and
// those reasons retired. Each now asserts the same edit is NOT a fallback, and keeps its fixture
// check, so it cannot pass by the edit doing nothing.
test("leaf split: an insert that overflows a leaf is not a fallback", () => {
  const p = projector();
  let d: Doc = createDoc(sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(60))]));
  const before = [...d.store.chunks()].length;
  p.project(d);
  d = apply(d, tx(meta, spliceAt(d, 30, 0, [text(pid("a", 61), "y".repeat(200))])));
  const reported = collectFallbacks(() => { p.project(d); });
  expect([...d.store.chunks()].length, "fixture check: the store really did split a leaf").toBeGreaterThan(before);
  expect(reasonsOf(reported)).toEqual([]);
  expect(projectorStats(p).lastStructureDirty()).toBe(false);
});

test("marker inserted mid-block: a moved block boundary is not a fallback", () => {
  const p = projector();
  let d: Doc = createDoc(sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello world")]));
  p.project(d);
  d = apply(d, tx(meta, spliceAt(d, 6, 0, [marker(pid("m", 12), "paragraph")])));
  const reported = collectFallbacks(() => { p.project(d); });
  expect(projectorStats(p).assembledBlocks().length, "fixture check: the block really did split in two").toBe(2);
  expect(reasonsOf(reported)).toEqual([]);
});

// The chunk-removal arm, isolated: a verified successor that changes no chunk and retires one (its
// `removedChunks()` names it). A real sumTree retires ids only in its rebuild-first fallback, which
// also changes chunks; removed-chunks.test.ts checks the store side of that, and the projection
// differential's `scatterRevive` reaches it end to end.
test("chunk-id removal: a successor whose removedChunks() names a chunk is not a fallback", () => {
  const p = projector();
  // 100 chars ⇒ more than one leaf, so there is a chunk to drop. The dropped chunk carries no
  // marker, so no BLOCK disappears with it — this control isolates the pass-3 arm from pass 4's.
  const d: Doc = createDoc(sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(100))]));
  p.project(d);
  const all: Chunk[] = [...d.store.chunks()];
  const kept = all.slice(0, -1);
  expect(kept.length, "fixture check: the doc must span more than one chunk").toBeGreaterThan(0);
  const shrunk: Doc = {
    ...d,
    store: { ...d.store, lineage: Symbol("successor"), prevLineage: d.store.lineage, chunks: () => kept, changedChunks: () => [], removedChunks: () => [all.at(-1)!.id] },
  };
  const reported = collectFallbacks(() => { p.project(shrunk); });
  expect(reasonsOf(reported)).toEqual([]);
  // The dropped chunk's text is gone from the reading: the pass did see the removal.
  const live = projectorStats(p).assembledBlocks().reduce((n, b) => n + b.inline.reduce((m, i) => m + (i.kind === "text" ? i.text.length : 1), 0), 0);
  expect(live, "fixture check: the dropped chunk's text left the reading").toBe(kept.reduce((n, c) => n + c.liveLength, 0) - 1);
});

test("marker deleted: a vanished block key, orphaning its child, is not a fallback", () => {
  const p = projector();
  const M = pid("m", 0);
  let d: Doc = createDoc(sumTree([
      marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello"), marker(M, "list"), text(pid("m", 1), "world"),
      marker(pid("c", 0), "list-item", {}, M), text(pid("c", 1), "child"),
    ]));
  p.project(d);
  expect(projectorStats(p).assembledBlocks().length).toBe(3);
  d = apply(d, tx(meta, spliceAt(d, 6, 1, undefined, undefined, undefined, pid("del", 6)))); // delete marker m:0
  const reported = collectFallbacks(() => { p.project(d); });
  expect(projectorStats(p).assembledBlocks().length, "fixture check: the two blocks really did merge").toBe(2);
  // Pass 3 re-walks only the changed region, and pass 4 re-resolves only the removed block's raw
  // children: the list item it held becomes a root, enclosed in a list.
  expect(reasonsOf(reported)).toEqual([]);
  expect(JSON.stringify(p.project(d)), "the orphan re-rooted as a fresh projection does").toBe(JSON.stringify(project(d)));
  expect(project(d).children[1]!.kind, "fixture check: the orphan is enclosed").toBe("shadow");
});

// `indent` is a MARK op: it reuses the store, so pass 1 and pass 3 both stay on their fast paths
// and the only fallback these two controls can reach is pass 4's cycle valve. That is what makes
// them discriminating rather than incidentally-red.
test("cycle formed: an indent making a block its own ancestor reports cycle-formed", () => {
  const p = projector();
  const A = pid("blk", 0), B = pid("blk", 1);
  let d: Doc = createDoc(sumTree([marker(A, "list-item"), text(pid("t", 0), "a".repeat(40)), marker(B, "list"), text(pid("t", 40), "b".repeat(40))]));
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
  let d: Doc = createDoc(sumTree([marker(A, "list-item"), text(pid("t", 0), "aaaa"), marker(B, "list"), text(pid("t", 10), "bbbb"), marker(W, "list-item"), text(pid("t", 20), "wwww")]));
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
// a host thread-cache gate pins for its thread reader. Skipping straight to the final generation of a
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
    // "MULTI-STEP" IS NOT THE SUBJECT -- a multi-step STORE ADVANCE is, which is what this pin's
    // name says and what `prevLineage` can be foreign about. Narrowed 2026-08-05 when the corpus
    // gained `retire-promotes-runner-up`, its first MARK-ONLY member: three generations that all
    // reuse the same store object, so skipping to the last one jumps the store zero steps and the
    // lineage guard has nothing to catch. Asserting `foreign-lineage` for it would have been
    // asserting a batch gap on a member that cannot produce one. The `> 0` floor below and the
    // load-bearing-member check are what keep this narrowing from quietly emptying the pin.
    const multiStep = OP_CORPUS.filter((m) =>
      m.pending === undefined && m.steps(probe).length > 1 && m.apply(probe).store.lineage !== probe.store.lineage);
    expect(multiStep.length, "this pin has nothing to pin if no multi-step corpus member exists").toBeGreaterThan(0);
    expect(
      multiStep.map((m) => m.name),
      "the store-advancing multi-step members this pin covers -- a member appearing or vanishing here is a corpus change, not a projector change",
    ).toEqual([
      "undo-revive", "multi-range", "contiguous-double-insert", "two-seat-duel",
      // Added 2026-08-05 with the members themselves (Reading API v1, Task 9). Both advance the
      // store across their generations and both report the same pair, so both belong here; neither
      // changes what this pin says.
      "input-rule-list", "indent-batch",
    ]);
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
