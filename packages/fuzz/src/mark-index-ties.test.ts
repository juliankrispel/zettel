// The position-indexed mark index (projection/src/mark-index.ts) keeps `byStart`/`byEnd` in
// document order. Dead anchors share a collapse point, so their live offsets tie; a revive, or an
// insert between them, later splits the tie. These tests pin that the arrays stay in document
// order through that, so `overlap`'s binary searches drop no mark.
//
// The random arm is trimmed from an independent review's probe: one splice may delete scattered
// live positions, revive scattered tombstones and insert mixed content at once (an undo, a redo
// or a paste), transactions pair a splice with mark ops, and some docs are left unprojected or
// projected twice (a foreign-lineage reset, a same-store pass). After every op the projector's
// output must equal the pure `project`.
import { test, expect } from "vitest";
import {
  sumTree, pid, text, marker, apply, tx, turnInto, indent,
  type Doc, type Op, type PositionId, type Run, type Splice,
} from "@zettel/model";
import { addMark, project, projector } from "@zettel/test-islands/bound";
import { stableStringify } from "./conformance.js";

const meta = { origin: "ties", peer: "r" } as const;

// The tie splits by the revive alone, or by the revive with 100 characters inserted between the
// anchors. (mark-index.test.ts checks the index itself, with anchors in one dead run.)
test.each([false, true])("a revive that splits a collapse-point tie keeps every mark (insert between: %s)", (insert) => {
  const n = 150;
  const body: Run[] = [marker(pid("m", 0), "paragraph"), text(pid("x", 0), "x".repeat(10)), text(pid("b", 0), "b".repeat(n)), marker(pid("m", 1), "paragraph"), text(pid("y", 0), "y".repeat(10))];
  const d0: Doc = { store: sumTree(body), markOps: [] };
  const off = (id: PositionId): number => d0.store.offsetOf(id)!;
  const W = addMark(d0, 1, 5, "italic", pid("w", 0), true);
  const C = addMark(d0, off(pid("b", n - 10)), off(pid("b", n - 5)), "bold", pid("mc", 0), true);
  const B = addMark(d0, off(pid("b", 5)), off(pid("b", 15)), "bold", pid("mb", 0), true);
  const bIds = Array.from({ length: n }, (_, i) => pid("b", i));
  let d = apply(d0, tx(meta, { op: "splice", deleteIds: bIds, livenessId: pid("del", 0) }));
  // C and B are indexed together while both are dead and tie at one collapse point, C first:
  // against document order.
  d = apply(d, tx(meta, W, C, B));
  const p = projector();
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));
  d = apply(d, tx(meta, {
    op: "splice", deleteIds: [], reviveIds: bIds, livenessId: pid("rev", 0),
    ...(insert ? { insert: { after: pid("b", 17), content: [text(pid("z", 0), "z".repeat(100))] } } : {}),
  }));
  expect(stableStringify(p.project(d))).toBe(stableStringify(project(d)));
});

// mulberry32, so a failure names its seed.
const rng = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
type R = () => number;
const int = (r: R, n: number): number => Math.floor(r() * n);
const pick = <T,>(r: R, xs: readonly T[]): T => xs[int(r, xs.length)]!;

const TYPES = ["paragraph", "paragraph", "list", "list-item", "list-item", "heading", "mystery"] as const;
// Lengths around SumTree's LEAF_TARGET (64): a marker alone in its chunk, a block filling a leaf,
// a block spanning two or three leaves.
const LENS = [0, 0, 1, 2, 5, 30, 62, 63, 64, 65, 127, 128, 150] as const;

interface Atom { readonly id: PositionId; readonly live: boolean; readonly marker: boolean }
const atomsOf = (d: Doc): Atom[] => {
  const out: Atom[] = [];
  for (const r of d.store.runs()) {
    const live = r.deleted !== true;
    if (r.kind === "text") for (let i = 0; i < r.text.length; i++) out.push({ id: pid(r.startId.peer, r.startId.counter + i), live, marker: false });
    else out.push({ id: r.id, live, marker: r.kind === "marker" });
  }
  return out;
};
const keyOf = (x: PositionId): string => `${x.peer}:${x.counter}`;

const buildBase = (r: R): Run[] => {
  const runs: Run[] = [];
  const ids: PositionId[] = [];
  let c = 0;
  if (r() < 0.3) { const n = pick(r, LENS) || 3; runs.push(text(pid("b", c), "i".repeat(n))); c += n; }
  const blocks = 1 + int(r, 14);
  for (let i = 0; i < blocks; i++) {
    const id = pid("b", c++);
    const pr = r();
    const parent = ids.length === 0 || pr < 0.5 ? undefined : pr < 0.9 ? pick(r, ids) : pid("ghost", int(r, 3));
    runs.push(marker(id, pick(r, TYPES), undefined, parent));
    ids.push(id);
    const n = pick(r, LENS);
    if (n > 0) { runs.push(text(pid("b", c), String.fromCharCode(97 + (i % 26)).repeat(n))); c += n; }
  }
  return runs;
};

// Text and markers whose parents name live, dead or co-inserted markers.
const mixedContent = (r: R, step: number, liveMarkers: readonly PositionId[], deadMarkers: readonly PositionId[]): Run[] => {
  const out: Run[] = [];
  const mine: PositionId[] = [];
  let c = 1_000_000;
  const parts = 1 + int(r, 4);
  for (let i = 0; i < parts; i++) {
    if (r() < 0.55) {
      const id = pid(`n${step}`, c++);
      const pr = r();
      const parent = pr < 0.35 ? undefined
        : pr < 0.6 && liveMarkers.length ? pick(r, liveMarkers)
        : pr < 0.75 && deadMarkers.length ? pick(r, deadMarkers)
        : pr < 0.9 && mine.length ? pick(r, mine)
        : undefined;
      out.push(marker(id, pick(r, TYPES), undefined, parent));
      mine.push(id);
    } else {
      const n = pick(r, LENS) || 1;
      out.push(text(pid(`n${step}`, c), "Z".repeat(n)));
      c += n;
    }
  }
  return out;
};

const positionCountOf = (d: Doc): number => { let n = 0; for (const c of d.store.chunks()) n += c.liveLength; return n; };

// One step: one transaction of at most one splice, with or without mark ops.
const makeStep = (r: R, d: Doc, step: number): Op[] => {
  const atoms = atomsOf(d);
  const live = atoms.filter((a) => a.live);
  const dead = atoms.filter((a) => !a.live);
  const liveMarkers = live.filter((a) => a.marker).map((a) => a.id);
  const deadMarkers = dead.filter((a) => a.marker).map((a) => a.id);
  const n = live.length;
  const splice = (): Splice | undefined => {
    const deleteIds: PositionId[] = [];
    const reviveIds: PositionId[] = [];
    const shape = r();
    if (shape < 0.25 && n > 0) {
      const at = int(r, n);
      const len = Math.min(n - at, 1 + int(r, r() < 0.3 ? 400 : 8));
      for (let i = 0; i < len; i++) deleteIds.push(live[at + i]!.id);
    } else if (shape < 0.5) {
      const k = int(r, 4);
      for (let i = 0; i < k; i++) {
        const pool = r() < 0.7 && liveMarkers.length ? liveMarkers : live.map((a) => a.id);
        if (pool.length) deleteIds.push(pick(r, pool));
      }
    }
    if (r() < 0.4 && dead.length) {
      const k = 1 + int(r, 3);
      for (let i = 0; i < k; i++) {
        const pool = r() < 0.6 && deadMarkers.length ? deadMarkers : dead.map((a) => a.id);
        reviveIds.push(pick(r, pool));
      }
      if (r() < 0.2) {
        const at = int(r, dead.length);
        for (let i = at; i < Math.min(dead.length, at + 1 + int(r, 80)); i++) reviveIds.push(dead[i]!.id);
      }
    }
    const uniq = (xs: PositionId[]): PositionId[] => [...new Map(xs.map((x) => [keyOf(x), x])).values()];
    const del = uniq(deleteIds);
    const delKeys = new Set(del.map(keyOf));
    const rev = uniq(reviveIds).filter((x) => !delKeys.has(keyOf(x)));
    let insert: Splice["insert"];
    if (r() < 0.5 || (del.length === 0 && rev.length === 0)) {
      const at = int(r, n + 1);
      const after = r() < 0.15 && dead.length ? pick(r, dead).id : at === 0 ? "doc-start" as const : live[at - 1]!.id;
      insert = { after, content: mixedContent(r, step, liveMarkers, deadMarkers) };
    }
    if (del.length === 0 && rev.length === 0 && insert === undefined) return undefined;
    const livenessId = pid(`z${String(step).padStart(5, "0")}`, 0);
    return {
      op: "splice",
      deleteIds: del,
      ...(del.length || rev.length ? { livenessId } : {}),
      ...(rev.length ? { reviveIds: rev } : {}),
      ...(insert ? { insert } : {}),
    } as Splice;
  };
  const marks = (doc: Doc): Op[] => {
    const lm = atomsOf(doc).filter((a) => a.live && a.marker).map((a) => a.id);
    if (lm.length === 0) return [];
    const out: Op[] = [];
    const k = 1 + int(r, 2);
    for (let i = 0; i < k; i++) {
      const m = pick(r, lm);
      const which = r();
      if (which < 0.4) out.push(turnInto(doc, m, pick(r, TYPES), pid(`m${step}`, i)));
      else if (which < 0.85) {
        const pr = r();
        const parent = pr < 0.25 ? "root" as const : pr < 0.85 ? pick(r, lm) : (deadMarkers.length ? pick(r, deadMarkers) : "root" as const);
        out.push(indent(doc, m, parent, pid(`m${step}`, i)));
      } else {
        const len = positionCountOf(doc);
        const from = int(r, len + 1);
        out.push(addMark(doc, from, Math.min(len, from + int(r, 200)), "bold", pid(`m${step}`, i), true));
      }
    }
    return out;
  };
  const kind = r();
  if (kind < 0.6) { const s = splice(); return s ? [s] : marks(d); }
  if (kind < 0.8) return marks(d);
  const s = splice();
  return s ? [s, ...marks(apply(d, tx(meta, s)))] : marks(d);
};

// One seeded sequence of 30 steps. Some docs are left unprojected, so the next pass sees a store
// two steps on, and some are projected twice. Returns a failure description, or undefined.
const runSeed = (seed: number): string | undefined => {
  const r = rng(seed);
  let d: Doc = { store: sumTree(buildBase(r)), markOps: [] };
  const p = projector();
  if (stableStringify(p.project(d)) !== stableStringify(project(d))) return `seed ${seed}: cold start differs`;
  for (let step = 0; step < 30; step++) {
    const ops = makeStep(r, d, step);
    if (ops.length === 0) continue;
    d = apply(d, tx(meta, ...ops));
    if (r() < 0.15) continue;
    if (r() < 0.15) p.project(d);
    let got: string;
    try { got = stableStringify(p.project(d)); } catch (e) { return `seed ${seed} step ${step}: projector threw ${(e as Error).message}`; }
    if (got !== stableStringify(project(d))) return `seed ${seed} step ${step}: differs from project`;
  }
  return undefined;
};

test("random splices, revives and marks, with skipped and repeated passes, match project", () => {
  const failures: string[] = [];
  for (let seed = 9001; seed <= 9300 && failures.length < 3; seed++) {
    const f = runSeed(seed);
    if (f !== undefined) failures.push(f);
  }
  expect(failures).toEqual([]);
});
