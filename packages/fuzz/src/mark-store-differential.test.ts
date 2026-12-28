// 2x2 Differential Conformance Suite for `MarkStore` (`{arrayStore, sumTree} x {arrayMarkStore, markStore}`).
// Exercises random interleaved text splices, marker inserts/deletes/revives, point marks
// (turnInto, indent, block attrs), range marks (overlapping, 1-char, key-form removes,
// id-form retirements, out-of-order retirements, dead-anchor splits), exotic multi-position
// structural marks, and retained historical Doc snapshots.
import fc from "fast-check";
import { expect, test } from "vitest";
import {
  anchorAt, apply, arrayMarkStore, arrayStore, attributesAt, createDoc, indent, marker,
  markStore, pid, readingOf, retireMark, spliceAt, sumTree, text, turnInto, tx, winningMarkAt,
  type Doc, type MarkOp, type MarkStoreFactory, type PositionId, type RunStore,
} from "@zettel/model";
import { addMark, project, removeMark } from "@zettel/test-islands/bound";
import { stableStringify } from "./conformance.js";

type StoreFactory = (runs: Parameters<typeof arrayStore>[0]) => RunStore;
const COMBOS: readonly [string, StoreFactory, MarkStoreFactory][] = [
  ["arrayStore+arrayMarkStore", arrayStore, arrayMarkStore],
  ["arrayStore+markStore", arrayStore, markStore],
  ["sumTree+arrayMarkStore", sumTree, arrayMarkStore],
  ["sumTree+markStore", sumTree, markStore],
];

type Step =
  | { readonly kind: "insText"; readonly pos: number; readonly ch: string }
  | { readonly kind: "insMarker"; readonly pos: number; readonly blockType: string; readonly parentPick: number }
  | { readonly kind: "del"; readonly pos: number; readonly len: number }
  | { readonly kind: "revive"; readonly pick: number }
  | { readonly kind: "addMark"; readonly a: number; readonly b: number; readonly type: string; readonly val: string; readonly clock: number }
  | { readonly kind: "remMark"; readonly a: number; readonly b: number; readonly type: string; readonly clock: number }
  | { readonly kind: "retire"; readonly pick: number; readonly clock: number }
  | { readonly kind: "retireBeforeClaim"; readonly a: number; readonly b: number; readonly type: string }
  | { readonly kind: "turnInto"; readonly pick: number; readonly blockType: string; readonly clock: number }
  | { readonly kind: "indent"; readonly pick: number; readonly parentPick: number; readonly clock: number }
  | { readonly kind: "exoticType"; readonly a: number; readonly b: number; readonly blockType: string; readonly clock: number };

const BLOCK_TYPES = ["paragraph", "heading", "blockquote", "list", "list-item"] as const;
const MARK_TYPES = ["bold", "italic", "link", "code"] as const;

const arbStep: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("insText" as const), pos: fc.nat(40), ch: fc.constantFrom("a", "b", "xy") }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("insMarker" as const), pos: fc.nat(40), blockType: fc.constantFrom(...BLOCK_TYPES), parentPick: fc.nat(10) }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("del" as const), pos: fc.nat(40), len: fc.integer({ min: 1, max: 5 }) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("revive" as const), pick: fc.nat(20) }) },
  { weight: 5, arbitrary: fc.record({ kind: fc.constant("addMark" as const), a: fc.nat(40), b: fc.nat(40), type: fc.constantFrom(...MARK_TYPES), val: fc.constantFrom("v1", "v2"), clock: fc.integer({ min: 0, max: 5 }) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("remMark" as const), a: fc.nat(40), b: fc.nat(40), type: fc.constantFrom(...MARK_TYPES), clock: fc.integer({ min: 0, max: 5 }) }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("retire" as const), pick: fc.nat(30), clock: fc.integer({ min: 0, max: 5 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("retireBeforeClaim" as const), a: fc.nat(40), b: fc.nat(40), type: fc.constantFrom(...MARK_TYPES) }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("turnInto" as const), pick: fc.nat(10), blockType: fc.constantFrom(...BLOCK_TYPES), clock: fc.integer({ min: 0, max: 5 }) }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("indent" as const), pick: fc.nat(10), parentPick: fc.nat(10), clock: fc.integer({ min: 0, max: 5 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("exoticType" as const), a: fc.nat(40), b: fc.nat(40), blockType: fc.constantFrom("heading", "blockquote"), clock: fc.integer({ min: 0, max: 5 }) }) },
);

const snapshot = (d: Doc, allMarkers: readonly PositionId[]) => {
  const n = d.store.liveLength();
  const r = readingOf(d);
  const fullSlice = d.marks.slice(d.store, 0, n);
  const midLo = Math.floor(n / 4);
  const midHi = Math.max(midLo, Math.floor((3 * n) / 4));
  const midSlice = d.marks.slice(d.store, midLo, midHi);
  return {
    size: d.marks.size,
    ops: [...d.marks.ops()],
    attrs: Array.from({ length: n }, (_, o) => attributesAt(d, o)),
    winners: Array.from({ length: n }, (_, o) => MARK_TYPES.map((t) => winningMarkAt(d, o, t)?.id ?? null)),
    fullSlices: [...fullSlice.slices(0, n)],
    midSlices: [...midSlice.slices(midLo, midHi)],
    blocks: allMarkers.map((id) => r.blockInfo(id)),
    children: allMarkers.map((id) => r.hasChildren(id)),
    proj: project(d),
  };
};

test("2x2 differential: markStore matches arrayMarkStore bit-for-bit across both RunStore backends", () => {
  fc.assert(
    fc.property(fc.array(arbStep, { minLength: 1, maxLength: 35 }), (steps) => {
      const m0 = pid("seed", 0), m1 = pid("seed", 10);
      const initRuns = [marker(m0, "paragraph"), text(pid("seed", 1), "hello"), marker(m1, "paragraph"), text(pid("seed", 11), "world")];
      let docs = COMBOS.map(([, sf, mf]) => createDoc(sf(initRuns), [], mf));
      const allMarkers: PositionId[] = [m0, m1];
      const history: Doc[][] = [docs];
      let counter = 100;
      const nextId = (peer: string, count = 1): PositionId => { const id = pid(peer, counter); counter += count; return id; };

      for (let stepIdx = 0; stepIdx < steps.length; stepIdx++) {
        const s = steps[stepIdx]!;
        const ref = docs[0]!;
        const live = ref.store.liveLength();
        const peer = stepIdx % 2 === 0 ? "p" : "q";
        const txns = [];

        if (s.kind === "insText") {
          const at = s.pos % (live + 1);
          const id = nextId(peer, s.ch.length);
          txns.push(tx({ origin: "f", peer }, spliceAt(ref, at, 0, [text(id, s.ch)])));
        } else if (s.kind === "insMarker") {
          const at = s.pos % (live + 1);
          const id = nextId(peer);
          const liveMarkers = allMarkers.filter((m) => !ref.store.isDeleted(m));
          const parent = s.parentPick % 3 === 0 || liveMarkers.length === 0 ? undefined : liveMarkers[s.parentPick % liveMarkers.length];
          allMarkers.push(id);
          txns.push(tx({ origin: "f", peer }, spliceAt(ref, at, 0, [marker(id, s.blockType, {}, parent)])));
        } else if (s.kind === "del" && live > 0) {
          const at = s.pos % live;
          const count = Math.min(s.len, live - at);
          txns.push(tx({ origin: "f", peer, clock: stepIdx + 1 }, spliceAt(ref, at, count, undefined, undefined, undefined, nextId(peer))));
        } else if (s.kind === "revive") {
          const dead: PositionId[] = [];
          for (const r of ref.store.runs()) {
            if (!r.deleted) continue;
            if (r.kind === "text") {
              for (let i = 0; i < r.text.length; i++) dead.push(pid(r.startId.peer, r.startId.counter + i));
            } else dead.push(r.id);
          }
          if (dead.length > 0) {
            const target = dead[s.pick % dead.length]!;
            txns.push(tx({ origin: "f", peer, clock: stepIdx + 1 }, { op: "splice", deleteIds: [], reviveIds: [target], livenessId: nextId(peer) }));
          }
        } else if ((s.kind === "addMark" || s.kind === "remMark") && live > 0) {
          const lo = Math.min(s.a % live, s.b % live);
          const hi = Math.min(live, Math.max(s.a % live, s.b % live) + 1);
          const op = s.kind === "addMark"
            ? addMark(ref, lo, hi, s.type, nextId(peer), s.val)
            : removeMark(ref, lo, hi, s.type, nextId(peer));
          txns.push(tx({ origin: "f", peer, clock: s.clock }, op));
        } else if (s.kind === "retire") {
          const ops = [...ref.marks.ops()].filter((m) => m.target === undefined);
          if (ops.length > 0) {
            const target = ops[s.pick % ops.length]!;
            txns.push(tx({ origin: "f", peer, clock: s.clock }, retireMark(target, nextId(peer))));
          }
        } else if (s.kind === "retireBeforeClaim" && live > 0) {
          const lo = Math.min(s.a % live, s.b % live);
          const hi = Math.min(live, Math.max(s.a % live, s.b % live) + 1);
          const claimOp = addMark(ref, lo, hi, s.type, nextId(peer), true).markOp;
          const retOp = retireMark(claimOp, nextId(peer));
          txns.push(tx({ origin: "f", peer }, retOp));
          txns.push(tx({ origin: "f", peer }, { op: "mark", markOp: claimOp }));
        } else if (s.kind === "turnInto") {
          const liveMarkers = allMarkers.filter((m) => !ref.store.isDeleted(m));
          if (liveMarkers.length > 0) {
            const m = liveMarkers[s.pick % liveMarkers.length]!;
            txns.push(tx({ origin: "f", peer, clock: s.clock }, turnInto(ref, m, s.blockType, nextId(peer))));
          }
        } else if (s.kind === "indent") {
          const liveMarkers = allMarkers.filter((m) => !ref.store.isDeleted(m));
          if (liveMarkers.length > 0) {
            const m = liveMarkers[s.pick % liveMarkers.length]!;
            const parent: PositionId | "root" = s.parentPick % 3 === 0 ? "root" : liveMarkers[s.parentPick % liveMarkers.length]!;
            txns.push(tx({ origin: "f", peer, clock: s.clock }, indent(ref, m, parent, nextId(peer))));
          }
        } else if (s.kind === "exoticType" && live > 1) {
          const lo = Math.min(s.a % live, s.b % live);
          const hi = Math.min(live, Math.max(s.a % live, s.b % live) + 1);
          const op: MarkOp = {
            id: nextId(peer), type: "blockType", action: "add",
            start: anchorAt(ref, lo, "before"), end: anchorAt(ref, hi, "after"), value: s.blockType,
          };
          txns.push(tx({ origin: "f", peer, clock: s.clock }, { op: "mark", markOp: op }));
        }

        for (const t of txns) {
          const prev = docs;
          docs = docs.map((d) => apply(d, t));
          // Verify opsSince delta matches across all 4 combos.
          const delta0 = docs[0]!.marks.opsSince(prev[0]!.marks);
          for (let i = 1; i < docs.length; i++) {
            expect(docs[i]!.marks.opsSince(prev[i]!.marks)).toEqual(delta0);
          }
        }

        const expected = stableStringify(snapshot(docs[0]!, allMarkers));
        for (let i = 1; i < docs.length; i++) {
          expect(stableStringify(snapshot(docs[i]!, allMarkers)), `${COMBOS[i]![0]} diverged at step ${stepIdx}`).toBe(expected);
        }
        history.push(docs);
      }

      // Immutability check: retained historical snapshots remain identical across all 4 combos.
      const mid = history[Math.floor(history.length / 2)]!;
      const expectedMid = stableStringify(snapshot(mid[0]!, allMarkers));
      for (let i = 1; i < mid.length; i++) {
        expect(stableStringify(snapshot(mid[i]!, allMarkers))).toBe(expectedMid);
      }
      // Multi-step opsSince from genesis matches across all 4 combos.
      const genesis = history[0]!;
      const deltaFromStart = docs[0]!.marks.opsSince(genesis[0]!.marks);
      for (let i = 1; i < docs.length; i++) {
        expect(docs[i]!.marks.opsSince(genesis[i]!.marks)).toEqual(deltaFromStart);
      }
    }),
    { numRuns: 150 },
  );
});
