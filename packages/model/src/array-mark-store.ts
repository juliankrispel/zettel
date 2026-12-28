// ─────────────────────────────────────────────────────────────────────────────
// arrayMarkStore — the trivial frozen reference oracle for `MarkStore`, mirroring `arrayStore`'s
// role beside `sumTree`. Every read directly runs the textbook `retiredSet` / `isLiveClaim` /
// `resolveAnchorInStore` / `stampCompare` fold over the flat op array.
//
// Written for obviousness and NEVER optimised: `packages/fuzz` differentially proves `markStore`
// bit-identical against this adapter across all 2x2 store combinations.
// ─────────────────────────────────────────────────────────────────────────────
import { pidEquals, serializePositionId, stampCompare, type PositionId, type Stamp } from "./ids.js";
import { isLiveClaim, retiredSet, type MarkOp } from "./marks.js";
import type { Run } from "./runs.js";
import type { RunStore } from "./store.js";
import {
  foldAttrsAt,
  makeMarkSlice,
  resolveAnchorInStore,
  winningClaimAt,
  type BlockInfo,
  type MarkStore,
  type MarkStoreFactory,
  type MarkerRunFacts,
  type ResolvedMark,
} from "./mark-store.js";

interface OracleState {
  readonly rootToken: symbol;
  readonly ops: readonly MarkOp[];
  readonly markers: ReadonlyMap<string, MarkerRunFacts>;
}

const oracleState = new WeakMap<MarkStore, OracleState>();

const wrapOracle = (st: OracleState): MarkStore => {
  const liveResolved = (store: RunStore): ResolvedMark[] => {
    const retired = retiredSet(st.ops);
    const out: ResolvedMark[] = [];
    for (const op of st.ops) {
      if (!isLiveClaim(op, retired)) continue;
      const start = resolveAnchorInStore(store, op.start);
      const end = resolveAnchorInStore(store, op.end);
      if (start < end) out.push({ op, start, end });
    }
    return out;
  };

  const overlap = (store: RunStore, lo: number, hi: number): ResolvedMark[] => {
    if (lo >= hi) return [];
    return liveResolved(store).filter((m) => m.start < hi && m.end > lo);
  };

  const block = (store: RunStore, markerId: PositionId): BlockInfo | null => {
    const run = st.markers.get(serializePositionId(markerId));
    if (run === undefined || run.deleted) return null;
    const off = store.offsetOf(markerId);
    if (off === null) return null;
    const attrs = foldAttrsAt(overlap(store, off, off + 1), off);
    const t = attrs["blockType"];
    const p = attrs["parent"];
    const type = typeof t === "string" ? t : run.type;
    const parent: PositionId | "root" = p === "root" ? "root"
      : p !== null && typeof p === "object" && "peer" in (p as object)
        ? p as PositionId
        : run.parent;
    return Object.freeze({ markerId, off, type, parent });
  };

  const hasChildren = (store: RunStore, parentId: PositionId): boolean => {
    const parentRun = st.markers.get(serializePositionId(parentId));
    if (parentRun === undefined || parentRun.deleted) return false;
    for (const r of store.runs()) {
      if (r.kind !== "marker" || r.deleted) continue;
      const info = block(store, r.id);
      if (info !== null && info.parent !== "root" && pidEquals(info.parent, parentId)) return true;
    }
    return false;
  };

  const self: MarkStore = Object.freeze<MarkStore>({
    get size() { return st.ops.length; },
    has: (id) => {
      const k = serializePositionId(id);
      return st.ops.some((m) => serializePositionId(m.id) === k);
    },
    add: (_store, op) => {
      const k = serializePositionId(op.id);
      if (st.ops.some((m) => serializePositionId(m.id) === k)) return self;
      return wrapOracle({ ...st, ops: Object.freeze([...st.ops, op]) });
    },
    applySplice: (deleteIds, reviveIds, livenessId, inserted) => {
      if ((deleteIds.length > 0 || reviveIds.length > 0) && livenessId === undefined) {
        throw new Error("MarkStore.applySplice: livenessId is required when deleteIds or reviveIds is non-empty");
      }
      let markers: Map<string, MarkerRunFacts> | null = null;
      const draft = () => (markers ??= new Map(st.markers));

      const flip = (ids: readonly PositionId[], deleted: boolean): void => {
        for (const id of ids) {
          const k = serializePositionId(id);
          const cur = (markers ?? st.markers).get(k);
          if (cur === undefined) continue;
          if (cur.livenessId !== undefined && !(livenessId !== undefined && stampCompare(livenessId, cur.livenessId) > 0)) continue;
          draft().set(k, { ...cur, deleted, livenessId });
        }
      };

      if (deleteIds.length > 0) flip(deleteIds, true);
      if (reviveIds.length > 0) flip(reviveIds, false);
      for (const r of inserted) {
        if (r.kind !== "marker") continue;
        draft().set(serializePositionId(r.id), {
          type: r.markerType,
          parent: r.parent ?? "root",
          deleted: r.deleted === true,
          livenessId: r.livenessId,
        });
      }
      return markers === null ? self : wrapOracle({ ...st, markers });
    },
    attrsAt: (store, offset) => foldAttrsAt(overlap(store, offset, offset + 1), offset),
    winnerAt: (store, offset, type) => winningClaimAt(overlap(store, offset, offset + 1), offset, type),
    block,
    hasChildren,
    slice: (store, lo = 0, hi = store.liveLength()) => makeMarkSlice(overlap(store, lo, hi), lo, hi),
    opsSince: (prev) => {
      if (prev === self) return [];
      const p = oracleState.get(prev);
      if (p === undefined || p.rootToken !== st.rootToken || p.ops.length > st.ops.length) return null;
      for (let i = 0; i < p.ops.length; i++) if (p.ops[i] !== st.ops[i]) return null;
      return st.ops.slice(p.ops.length);
    },
    ops: () => st.ops,
  });

  oracleState.set(self, st);
  return self;
};

/** Reference oracle `MarkStore` adapter. */
export const arrayMarkStore: MarkStoreFactory = (store, ops = []) => {
  const markers = new Map<string, MarkerRunFacts>();
  for (const r of store.runs()) {
    if (r.kind !== "marker") continue;
    markers.set(serializePositionId(r.id), {
      type: r.markerType,
      parent: r.parent ?? "root",
      deleted: r.deleted === true,
      livenessId: r.livenessId,
    });
  }
  const deduped: MarkOp[] = [];
  const seen = new Set<string>();
  for (const op of ops) {
    const k = serializePositionId(op.id);
    if (seen.has(k)) continue;
    seen.add(k);
    deduped.push(op);
  }
  return wrapOracle({ rootToken: Symbol("arrayMarkStore"), ops: Object.freeze(deduped), markers });
};
