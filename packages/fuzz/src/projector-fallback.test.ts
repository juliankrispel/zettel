// The projector's fallback gates (ADR 022 as amended — docs/decisions/022-keypress-derived-state-
// locality.md; audit row 10). `packages/projection/src/projector.ts` keeps three fast paths and a
// recompute-from-scratch fallback behind each; this file is the pair of gates that keeps them
// honest, in the shape `tools/newsprint/web/thread-cache.test.ts` established:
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
import {
  apply, fallbackCollector, indent, marker, pid, spliceAt, sumTree, text, tx,
  type Chunk, type Doc, type Fallback, type Run, type RunStore,
} from "@zettel/model";
import { projector, debugSetFallbackSinkForTest } from "@zettel/projection";
import { buildAgedRecord } from "./aged-record.js";
import { OP_CORPUS } from "./op-corpus.js";

const meta = { origin: "t", agent: "a" } as const;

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
  return { store: sumTree(runs), markOps: [], unplaced: new Map() };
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
const proseMultiChunk = (): Doc => ({ store: sumTree(blockRuns(4, 40)), markOps: [], unplaced: new Map() });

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
  "on a record whose receiving leaf has room, no op-corpus shape that leaves the BLOCK STRUCTURE " +
  "alone sends the projector to a fallback, generation by generation -- a shape that splices in a " +
  "block MARKER changes the chunk shape at any leaf occupancy",
  () => {
    // Per-member MEASURED expectations, in the shape the leaf-aligned pin below and
    // `thread-cache.test.ts`'s own negative gate already use -- a flat `[]` for every member plus a
    // `toBeDefined()` that fails CLOSED on a new one. It became a map on 2026-08-05 (Reading API
    // v1, Task 9) when the corpus gained its first two members that INSERT A BLOCK MARKER, and it
    // reddened rather than defaulting them green.
    //
    // WHAT THOSE TWO MEASURE, AND WHY IT IS NOT THE LEAF-SPLIT GAP BELOW. The pin below is about
    // leaf OCCUPANCY: an insert into a leaf with room stays on the fast path, and only a leaf that
    // is already full splits. These two report `chunk-shape-changed` on BOTH headroom fixtures --
    // 31 free positions and 22 free -- because a MARKER is a chunk boundary, so inserting one
    // re-shapes the chunk set no matter how much room the leaf had. That is a second, independent
    // hole in the same pass-3 fast path, and until this task no corpus member could see it: every
    // other member inserts text or moves marks, never a marker.
    //
    // If any entry here goes to `[]`, the fast path learned marker inserts: update this map, this
    // title, audit row 10 and the roadmap line rather than deleting the assertion.
    const EXPECTED: Record<string, readonly string[]> = {
      typing: [], backspace: [], "undo-revive": [], paste: [], "multi-range": [],
      "contiguous-double-insert": [], "two-seat-duel": [], "retire-promotes-runner-up": [],
      // gen1 splices in a paragraph marker -> `chunk-shape-changed`. gen2 is the input rule's own
      // transaction: TWO splice ops, so the store advances two steps and the pass-1 lineage guard
      // DECLINES (`unverified-successor`, `foreign-lineage`) -- audit note 2, met without skipping
      // a generation.
      //
      // AN EARLIER VERSION OF THIS SENTENCE SAID THAT PAIR FIRES "before pass 3 is reached at all",
      // and this file's own data contradicts it: `input-rule-list` carries `structural: 2` in the
      // leaf-split pin below, i.e. BOTH generations reach a structural pass 3. A pass-1 decline
      // does not skip pass 3; it leaves pass 3 with nothing to patch, so pass 3 rebuilds
      // structurally and reports no pass-3 reason of its own. This is the un-corrected TWIN of the
      // correction that landed at `c68a80e` on the pin below -- the same wrong claim, in the same
      // file, fixed in one place and not the other, which is the most ordinary way a corrected
      // record stays wrong.
      "input-rule-list": ["chunk-shape-changed", "unverified-successor", "foreign-lineage"],
      // gen1 splices in a list container + three item markers, gen2 splices in the sub-list marker:
      // one `chunk-shape-changed` each. gen3 is a lone `indent` MARK op -- no position moves, no
      // chunk changes, clean.
      "indent-batch": ["chunk-shape-changed", "chunk-shape-changed"],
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

// PIN — THE LEAF-SPLIT GAP, and its obituary is written into its own name.
//
// Review round 1, FINDING 1, measured rather than argued: the gate above is true only while the
// receiving leaf has room. On `buildAgedRecord` — this repo's own realistic prose fixture, whose
// blocks are sized to fill a leaf EXACTLY (aged-record.ts: marker + 63 = 64 = LEAF_TARGET, "the
// actual shape of thesis.zettel") — every INSERTION-shaped corpus member splits a leaf and takes
// the O(chunks + blocks) structural fallback. Four of six members, at every record size swept:
//
//   typing · paste · multi-range · contiguous-double-insert  ⇒ new-chunk-id
//   backspace · undo-revive                                  ⇒ clean
//
// The clean two are not a coincidence and not a fix: a delete tombstones IN PLACE and a revive
// brings a tombstone back, so neither grows the leaf's FULL length and neither can split it. The
// projector's pass-3 fast path is simply not closed under insertion — the one edit shape a text
// editor performs most.
//
// Measured cost of the fallback (median of 9, `buildAgedRecord`, this worktree): a one-character
// insert costs 10.3 ms at n=8,000 blocks against 4.1 ms for the backspace that stays on the fast
// path, 0.63 ms vs 0.44 ms at n=800, 0.12 ms vs 0.07 ms at n=80. Counters at every size:
// `lastStructureDirty() true, recomputes 2, blockRecomputes 2` against `false, 1, 1`.
//
// Note also what this says about the neighbouring gate: `keypress-scaling.test.ts` sweeps
// `buildAgedRecord` and asserts `lastStructureDirty()` is false at every size — using BACKSPACE,
// which is precisely the shape that cannot split a leaf. Typing one character into the same
// fixture fails that same assertion.
//
// A second surface of the same gap, for whoever fixes it: when the split moves a MARKER across the
// new boundary the reason is `chunk-shape-changed` instead (measured on 4 blocks of 30 chars, two
// blocks per leaf). Same cause, different tag.
//
// If this goes green, the fast path learned leaf splits: update this gate, audit row 10, and the
// docs/roadmap.zettel line recording the debt. Do not delete the assertion.
test(
  "PIN: every insertion-shaped corpus member splits a leaf on a leaf-aligned record and reports " +
  "new-chunk-id — the pass-3 fast path is not closed under insertion. If this goes green, the " +
  "fast path learned leaf splits: update this gate, audit row 10, and the roadmap line.",
  () => {
    // TWO NUMBERS PER MEMBER, not one. Until 2026-08-05 this map was `Record<string, string[]>`
    // and the structural-pass assertion below read `structural.filter(Boolean).length ===
    // expected.length` -- which silently assumed the reported fallbacks and the structural passes
    // are the same set counted twice. That held for every member the corpus then had.
    //
    // `input-rule-list` breaks it in BOTH directions at once, and the numbers are worth stating
    // exactly because the first version of this paragraph got them wrong. Measured per generation
    // on `buildAgedRecord(8)`, and the member has TWO generations, not three:
    //
    //   gen1  reasons ["chunk-shape-changed"]                      structural true
    //   gen2  reasons ["unverified-successor", "foreign-lineage"]  structural true
    //
    // So: THREE reasons of which exactly ONE is a pass-3 reason, against TWO structural passes.
    // gen2's pair is PASS 1 declining (the store advanced two steps -- one transaction, two splice
    // ops), and a pass-1 decline does not report a pass-3 reason of its own even though pass 3 then
    // has nothing to patch and rebuilds structurally anyway. Neither number can be derived from the
    // other, which is why the entry carries both rather than the assertion being relaxed to an
    // inequality.
    const EXPECTED: Record<string, { readonly reasons: readonly string[]; readonly structural: number }> = {
      typing: { reasons: ["new-chunk-id"], structural: 1 },
      backspace: { reasons: [], structural: 0 },
      "undo-revive": { reasons: [], structural: 0 },
      paste: { reasons: ["new-chunk-id"], structural: 1 },
      "multi-range": { reasons: ["new-chunk-id"], structural: 1 },
      "contiguous-double-insert": { reasons: ["new-chunk-id"], structural: 1 },
      // Added 2026-08-04 with the member itself. THIS PIN FAILED CLOSED when `two-seat-duel` went
      // from `pending` to runnable -- `expect(expected).toBeDefined()` reddened rather than
      // defaulting it to green, which is the behaviour the whole-branch review built in and the
      // first time it has actually caught a new member.
      //
      // Measured, `buildAgedRecord(8)`: `["new-chunk-id"]`, 1 structural pass across 6
      // GENERATIONS. It is the same already-pinned gap, not a new one -- six single-character
      // inserts, of which the FIRST splits the leaf and the remaining five ride the headroom that
      // split created. Worth having: it is the first corpus member long enough to show the cost is
      // once per leaf FILL rather than once per insert, which no one- or two-generation member can
      // distinguish. The structural-count assertion below is what pins that (1, not 6).
      "two-seat-duel": { reasons: ["new-chunk-id"], structural: 1 },
      // Added 2026-08-05 with the member itself (the Reading API slice). THIS PIN FAILED CLOSED
      // again -- `expect(expected).toBeDefined()` reddened rather than defaulting the new member
      // to green, the second time that has caught a new member.
      //
      // Measured, `buildAgedRecord(8)`: no pass-3 reason and no structural pass across all THREE
      // generations. It is the corpus's first MARK-ONLY member: `applyOp`'s mark branch returns
      // `{ ...doc, markOps: [...] }`, reusing the store OBJECT, so no leaf can split because no
      // leaf changed. That is a different reason for an empty list than `backspace`/`undo-revive`
      // have (those move positions but cannot grow a leaf's FULL length); worth having, because
      // it is the only member that exercises pass 3 with a store that did not move at all.
      "retire-promotes-runner-up": { reasons: [], structural: 0 },
      // Added 2026-08-05 with the members themselves (Reading API v1, Task 9). Both splice in a
      // block MARKER, which re-shapes the chunk set at ANY leaf occupancy -- so unlike every other
      // member here their fallback is not the leaf-split gap this pin is named for. They are
      // carried here because this pin's `toBeDefined()` requires every member to be accounted for,
      // and the gate that OWNS their shape is the headroom gate above (which reports the same
      // `chunk-shape-changed` on records with room to spare, which is the evidence that occupancy
      // is not their cause). Measured per generation on `buildAgedRecord(8)`:
      //
      //   input-rule-list  gen1 ["chunk-shape-changed"] / structural true
      //                    gen2 ["unverified-successor", "foreign-lineage"] / structural true
      //   indent-batch     gen1 ["chunk-shape-changed"] / structural true
      //                    gen2 ["chunk-shape-changed"] / structural true
      //                    gen3 [] / structural false   (a lone `indent` MARK op -- nothing moved)
      //
      // `input-rule-list` is the member whose two numbers disagree -- see the paragraph above.
      "input-rule-list": { reasons: ["chunk-shape-changed", "unverified-successor", "foreign-lineage"], structural: 2 },
      "indent-batch": { reasons: ["chunk-shape-changed", "chunk-shape-changed"], structural: 2 },
    };
    // `typing` is the load-bearing member: one character is the cheapest edit a keypress can be,
    // so it is the first thing that must go green if the fast path ever learns splits. The others
    // are coverage — they would still fall back for insert-size reasons on a fixture where typing
    // did not.
    expect(EXPECTED["typing"], "this pin's load-bearing member is missing or renamed").toEqual({ reasons: ["new-chunk-id"], structural: 1 });

    for (const member of OP_CORPUS) {
      if (member.pending !== undefined) continue;
      const expected = EXPECTED[member.name];
      expect(expected, `corpus member "${member.name}" is not accounted for in this pin — a new member needs a measured entry, not a default`).toBeDefined();
      const p = projector();
      const d = buildAgedRecord(8);
      p.project(d);
      // Read `lastStructureDirty()` after EVERY generation, not once at the end: a multi-step
      // member can split a leaf on its first transaction and stay on the fast path for its
      // second, and a check that only looked at the final pass would read `false` and call the
      // reported fallback a lie. (It did, for `contiguous-double-insert`, before this loop.)
      const structural: boolean[] = [];
      const reported = collectFallbacks(() => {
        for (const generation of member.steps(d)) { p.project(generation); structural.push(p.lastStructureDirty()); }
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
  expect(p.lastStructureDirty(), "fixture check: the cold start really did take the fallback").toBe(true);
});

// Realistic: two documents through one projector (a branch, an undo, a second record). Also the
// shape any store advanced more than ONE step arrives in — a multi-op transaction or an
// `applyExternal` batch (audit note 2), which is why this reason is worth telling apart from a
// plain cold start even though the machine state it produces is identical.
test("foreign lineage: an unrelated doc through the same projector reports foreign-lineage", () => {
  const p = projector();
  p.project(proseDoc());
  const unrelated: Doc = { store: sumTree([marker(pid("other", 0), "paragraph"), text(pid("other", 1), "different record")]), markOps: [], unplaced: new Map() };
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
  let d: Doc = { store: sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(60))]), markOps: [], unplaced: new Map() };
  const before = [...d.store.chunks()].length;
  p.project(d);
  d = apply(d, tx(meta, spliceAt(d, 30, 0, [text(pid("a", 0), "y".repeat(200))])));
  const reported = collectFallbacks(() => { p.project(d); });
  expect([...d.store.chunks()].length, "fixture check: the store really did split a leaf").toBeGreaterThan(before);
  expect(reasonsOf(reported)).toEqual(["new-chunk-id"]);
});

test("marker inserted mid-block: a moved block boundary reports chunk-shape-changed", () => {
  const p = projector();
  let d: Doc = { store: sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello world")]), markOps: [], unplaced: new Map() };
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
  const d: Doc = { store: sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "x".repeat(100))]), markOps: [], unplaced: new Map() };
  p.project(d);
  const kept: Chunk[] = [...d.store.chunks()].slice(0, -1);
  expect(kept.length, "fixture check: the doc must span more than one chunk").toBeGreaterThan(0);
  const shrunk: Doc = { ...d, store: { ...d.store, chunks: () => kept } };
  const reported = collectFallbacks(() => { p.project(shrunk); });
  expect(reasonsOf(reported)).toEqual(["chunk-id-removed"]);
});

test("marker deleted: a vanished block key reports block-removed", () => {
  const p = projector();
  let d: Doc = { store: sumTree([marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hello"), marker(pid("m", 0), "paragraph"), text(pid("m", 1), "world")]), markOps: [], unplaced: new Map() };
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
  let d: Doc = { store: sumTree([marker(A, "list-item"), text(pid("t", 0), "a".repeat(40)), marker(B, "list"), text(pid("t", 40), "b".repeat(40))]), markOps: [], unplaced: new Map() };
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
  let d: Doc = { store: sumTree([marker(A, "list-item"), text(pid("t", 0), "aaaa"), marker(B, "list"), text(pid("t", 10), "bbbb"), marker(W, "list-item"), text(pid("t", 20), "wwww")]), markOps: [], unplaced: new Map() };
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
