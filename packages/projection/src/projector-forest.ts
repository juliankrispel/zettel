import { pidEquals, type Doc, type PositionId, type Schema } from "@zettel/model";
import type { BlockNode, ChildNode, ProjTree } from "./tree.js";
import {
  deadMarkerTypeIn, encloseRootInvalid, key as blockKey, makeBlockNode,
  type AssembledBlock, type DeadTypeResolver, type RawBlock,
} from "./segment.js";
import { resolveParentDetailed } from "./corrections.js";
import type { BlockAssembly } from "./projector-blocks.js";
import { phaseAdd, phaseStart, reportProjectorFallback } from "./projector-phases.js";

/** Where a block is drawn in a tree: the block it is drawn inside (undefined at the top level,
 *  inside a shadow container too) and the blocks drawn inside it, in order, by id. */
export interface Place {
  readonly parent: PositionId | undefined;
  readonly children: readonly PositionId[];
}

export interface ForestResult {
  readonly tree: ProjTree;
  readonly forestRecomputes: number;
  readonly forestNodeAllocs: number;
  readonly forestVisits: number;
}

export interface ForestStage {
  build(doc: Doc, assembly: BlockAssembly): ForestResult;
  placeOf(id: PositionId, blockCache: ReadonlyMap<string, AssembledBlock>): Place | undefined;
  parentKeyOf(key: string, blockCache: ReadonlyMap<string, AssembledBlock>): string | undefined;
  reset(): void;
}

interface CachedNode {
  readonly node: BlockNode;
  readonly ab: AssembledBlock;
}

interface ForestChanges {
  readonly predicted: ReadonlySet<string>;
  readonly added: ReadonlySet<string>;
  readonly gone: ReadonlyMap<string, PositionId | undefined>;
  readonly moved: ReadonlyMap<string, PositionId | undefined>;
}

const EMPTY_KIDS: readonly BlockNode[] = Object.freeze([]);

const parentIdEquals = (a: PositionId | undefined, b: PositionId | undefined): boolean =>
  a === undefined || b === undefined ? a === b : pidEquals(a, b);

const fullRecompute = (
  assembled: readonly AssembledBlock[],
  byId: ReadonlyMap<string, RawBlock>,
  schema: Schema,
): { readonly correctedParent: Map<string, PositionId | undefined>; readonly anyCycle: boolean } => {
  const correctedParent = new Map<string, PositionId | undefined>();
  let anyCycle = false;
  for (const b of assembled) {
    const { parent, reason } = resolveParentDetailed({ id: b.id, blockType: b.blockType, parent: b.parent }, byId, schema);
    correctedParent.set(blockKey(b.id), parent);
    if (reason === "cycle") anyCycle = true;
  }
  return { correctedParent, anyCycle };
};

/** Stage 4 of incremental projection: parent-correction valve (with cycle-formation and
 *  cycle-break fallbacks), structurally-shared route-B forest patching, root shadow enclosure,
 *  and `placeOf` lookup. */
export const createForestStage = (schema: Schema): ForestStage => {
  let blockRawCache = new Map<string, RawBlock>();
  let correctedParentCache = new Map<string, PositionId | undefined>();
  let rawChildren = new Map<string, Set<string>>();
  let hadCycle = false;
  let nodeCache = new Map<string, CachedNode>();
  let childrenOfKeys = new Map<string, string[]>();
  let lastChildren: readonly ChildNode[] = [];

  const reset = (): void => {
    blockRawCache = new Map();
    correctedParentCache = new Map();
    rawChildren = new Map();
    hadCycle = false;
    nodeCache = new Map();
    childrenOfKeys = new Map();
    lastChildren = [];
  };

  const buildForestIncremental = (
    assembled: readonly AssembledBlock[],
    blockCache: ReadonlyMap<string, AssembledBlock>,
    correctedParent: ReadonlyMap<string, PositionId | undefined>,
    dirtyBlockKeys: ReadonlySet<string>,
    changes: ForestChanges | undefined,
    posOf: (id: PositionId) => number,
    removedIds: ReadonlyMap<string, PositionId>,
    deadTypeOf: DeadTypeResolver,
  ): { readonly tree: ProjTree; readonly allocs: number; readonly visits: number } => {
    const abOf = (k: string): AssembledBlock => blockCache.get(k)!;
    const structureChanged = changes === undefined;
    const idOf = (k: string): PositionId => blockCache.get(k)?.id ?? removedIds.get(k)!;
    const lowerBoundKeys = (list: readonly string[], o: number): number => {
      let lo = 0, hi = list.length;
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (posOf(idOf(list[mid]!)) < o) lo = mid + 1; else hi = mid; }
      return lo;
    };
    const removeKey = (list: string[], k: string): void => {
      let i = lowerBoundKeys(list, posOf(idOf(k)));
      while (i < list.length && list[i] !== k) i++;
      if (i === list.length) throw new Error(`projector: block ${k} is not among its parent's children`);
      list.splice(i, 1);
    };

    const seeds = new Set<string>(dirtyBlockKeys);
    const rootsOut = new Set<string>();
    const rootsIn = new Set<string>();
    const rootKeys: string[] = [];

    if (changes === undefined) {
      childrenOfKeys = new Map();
      for (const b of assembled) {
        const k = blockKey(b.id);
        const cp = correctedParent.get(k);
        const cpk = cp ? blockKey(cp) : undefined;
        if (cpk !== undefined && blockCache.has(cpk)) {
          const a = childrenOfKeys.get(cpk);
          if (a) a.push(k); else childrenOfKeys.set(cpk, [k]);
        } else rootKeys.push(k);
      }
    } else {
      const leaving = new Map<string, Set<string>>();
      const entering = new Map<string, string[]>();
      const leave = (k: string, cp: PositionId | undefined): void => {
        if (cp === undefined) { rootsOut.add(k); return; }
        const pk = blockKey(cp);
        (leaving.get(pk) ?? leaving.set(pk, new Set()).get(pk)!).add(k);
        seeds.add(pk);
      };
      const enter = (k: string): void => {
        const cp = correctedParent.get(k);
        if (cp === undefined) { rootsIn.add(k); return; }
        const pk = blockKey(cp);
        (entering.get(pk) ?? entering.set(pk, []).get(pk)!).push(k);
      };
      for (const [k, cp] of changes.gone) leave(k, cp);
      for (const [k, cp] of changes.moved) leave(k, cp);
      for (const [pk, ks] of leaving) {
        const list = childrenOfKeys.get(pk);
        if (!list) continue;
        if (ks.size === 1) { for (const k of ks) removeKey(list, k); continue; }
        const kept = list.filter((k) => !ks.has(k));
        if (kept.length !== list.length - ks.size) throw new Error("projector: a block is not among its parent's children");
        childrenOfKeys.set(pk, kept);
      }
      for (const k of changes.gone.keys()) { childrenOfKeys.delete(k); nodeCache.delete(k); }
      for (const k of changes.moved.keys()) enter(k);
      for (const k of changes.added) enter(k);
      for (const [pk, ks] of entering) {
        const list = childrenOfKeys.get(pk) ?? [];
        childrenOfKeys.set(pk, list);
        if (ks.length === 1) { list.splice(lowerBoundKeys(list, posOf(idOf(ks[0]!))), 0, ks[0]!); continue; }
        const placed = ks.map((k) => { const o = posOf(idOf(k)); return { k, o, at: lowerBoundKeys(list, o) }; }).sort((a, b) => a.at - b.at || a.o - b.o);
        const next: string[] = [];
        for (let i = 0, p = 0; i <= list.length; i++) {
          while (p < placed.length && placed[p]!.at === i) next.push(placed[p++]!.k);
          if (i < list.length) next.push(list[i]!);
        }
        childrenOfKeys.set(pk, next);
      }
    }

    const dirtySet = new Set<string>();
    if (!structureChanged) {
      for (const k of seeds) {
        let cur: string | undefined = blockCache.has(k) ? k : undefined;
        while (cur !== undefined && !dirtySet.has(cur)) {
          dirtySet.add(cur);
          const cp = correctedParent.get(cur);
          cur = cp ? blockKey(cp) : undefined;
        }
      }
    }

    const nextCache = structureChanged ? new Map<string, CachedNode>() : nodeCache;
    let allocs = 0, visits = 0;
    const buildNode = (k: string): BlockNode => {
      visits++;
      const cached = nodeCache.get(k);
      if (!structureChanged && cached && !dirtySet.has(k)) { nextCache.set(k, cached); return cached.node; }
      const ab = abOf(k);
      const childKeys = childrenOfKeys.get(k);
      const kids = childKeys ? childKeys.map(buildNode) : EMPTY_KIDS;
      if (cached && cached.ab === ab && cached.node.children.length === kids.length && kids.every((c, i) => c === cached.node.children[i])) {
        nextCache.set(k, cached);
        return cached.node;
      }
      allocs++;
      const node = makeBlockNode(ab, kids, schema);
      nextCache.set(k, { node, ab });
      return node;
    };

    const enclose = (keys: readonly string[]): ChildNode[] =>
      encloseRootInvalid(keys.map((k) => ({ node: buildNode(k), ab: abOf(k) })), (k) => blockCache.get(k)?.blockType, deadTypeOf, schema);

    let children: ChildNode[];
    if (changes === undefined) {
      children = enclose(rootKeys);
    } else {
      children = lastChildren.slice();
      const childPos = (c: ChildNode): number => posOf(c.kind === "block" ? c.id : c.children[0]!.id);
      const holds = (c: ChildNode, k: string): boolean =>
        c.kind === "block" ? blockKey(c.id) === k : c.children.some((m) => blockKey(m.id) === k);
      const bound = (o: number, strict: boolean): number => {
        let lo = 0, hi = children.length;
        while (lo < hi) { const mid = (lo + hi) >>> 1; const p = childPos(children[mid]!); if (p < o || (strict && p === o)) lo = mid + 1; else hi = mid; }
        return lo;
      };
      const locate = (k: string): number => {
        const o = posOf(idOf(k));
        for (let i = Math.max(0, bound(o, false) - 1), end = bound(o, true); i < end; i++) if (holds(children[i]!, k)) return i;
        throw new Error(`projector: root block ${k} is not in last pass's root list`);
      };

      const regrouped = new Set<string>();
      const moving = new Set([...rootsOut, ...rootsIn]);
      for (const k of changes.predicted) if (blockCache.has(k) && correctedParent.get(k) === undefined) moving.add(k);
      if (moving.size > 0) {
        let first = children.length, last = -1;
        const spanned = new Set<number>();
        for (const k of moving) {
          const o = posOf(idOf(k));
          if (rootsIn.has(k)) { const i = bound(o, false); first = Math.min(first, i - 1, i); last = Math.max(last, i - 1, i); }
          else if (!spanned.has(o)) { spanned.add(o); first = Math.min(first, bound(o, false)); last = Math.max(last, bound(o, true) - 1); }
        }
        const lo = Math.max(0, first - 1), hi = Math.min(children.length - 1, last + 1);
        const old = children.slice(lo, hi + 1);
        const kept = old.flatMap((c) => (c.kind === "block" ? [blockKey(c.id)] : c.children.map((m) => blockKey(m.id)))).filter((k) => !rootsOut.has(k));
        const entering = [...rootsIn].map((k) => ({ k, o: posOf(idOf(k)) })).sort((a, b) => a.o - b.o);
        const keys: string[] = [];
        let e = 0;
        for (const k of kept) {
          const o = posOf(idOf(k));
          while (e < entering.length && entering[e]!.o <= o) keys.push(entering[e++]!.k);
          keys.push(k);
        }
        while (e < entering.length) keys.push(entering[e++]!.k);
        for (const k of keys) regrouped.add(k);
        const shadows = new Map<BlockNode, ChildNode>();
        for (const o of old) if (o.kind === "shadow") shadows.set(o.children[0]!, o);
        const made = enclose(keys).map((c) => {
          const o = c.kind === "block" ? undefined : shadows.get(c.children[0]!);
          return o !== undefined && o.blockType === c.blockType && o.children.length === c.children.length && o.children.every((m, i) => m === c.children[i]) ? o : c;
        });
        children = children.slice(0, lo).concat(made, children.slice(hi + 1));
      }
      for (const k of dirtySet) {
        if (regrouped.has(k) || correctedParent.get(k) !== undefined) continue;
        const i = locate(k);
        const node = buildNode(k);
        const at = children[i]!;
        children[i] = at.kind === "block" ? node : { kind: "shadow", blockType: at.blockType, children: at.children.map((c) => (blockKey(c.id) === k ? node : c)) };
      }
    }
    lastChildren = children;
    nodeCache = nextCache;
    return { tree: { kind: "root", children }, allocs, visits };
  };

  const build = (doc: Doc, assembly: BlockAssembly): ForestResult => {
    const t0Pass4 = phaseStart();
    const deadTypeOf = deadMarkerTypeIn(doc);
    const { assembled, blockCache, dirtyBlockKeys, addedKeys, removedKeys, structureDirty, offsetOfBlock } = assembly;
    const byId = blockRawCache;
    const setRaw = (k: string, now: RawBlock | undefined): void => {
      const prev = blockRawCache.get(k);
      if (prev?.parent) {
        const siblings = rawChildren.get(blockKey(prev.parent));
        siblings?.delete(k);
        if (siblings?.size === 0) rawChildren.delete(blockKey(prev.parent));
      }
      if (now === undefined) { blockRawCache.delete(k); return; }
      blockRawCache.set(k, now);
      if (now.parent) {
        const pk = blockKey(now.parent);
        const siblings = rawChildren.get(pk);
        if (siblings) siblings.add(k); else rawChildren.set(pk, new Set([k]));
      }
    };

    const changedOrNewRoots = new Set<string>();
    let anyParentChanged = false;
    for (const k of dirtyBlockKeys) {
      const b = blockCache.get(k)!;
      const prev = blockRawCache.get(k);
      if (prev && prev.blockType === b.blockType && parentIdEquals(prev.parent, b.parent)) continue;
      if (prev) anyParentChanged ||= !parentIdEquals(prev.parent, b.parent);
      changedOrNewRoots.add(k);
      setRaw(k, { id: b.id, blockType: b.blockType, parent: b.parent });
    }
    for (const k of removedKeys.keys()) setRaw(k, undefined);

    const rebuild = () => {
      const full = fullRecompute(assembled, byId, schema);
      correctedParentCache = full.correctedParent;
      hadCycle = full.anyCycle;
      return buildForestIncremental(assembled, blockCache, full.correctedParent, dirtyBlockKeys, undefined, offsetOfBlock, removedKeys, deadTypeOf);
    };

    let built: { readonly tree: ProjTree; readonly allocs: number; readonly visits: number };
    let forestRecomputes: number;
    if (structureDirty) {
      built = rebuild();
      forestRecomputes = assembled.length;
    } else if (changedOrNewRoots.size === 0 && removedKeys.size === 0) {
      built = buildForestIncremental(
        assembled, blockCache, correctedParentCache, dirtyBlockKeys,
        { predicted: new Set(), added: addedKeys, gone: new Map(), moved: new Map() },
        offsetOfBlock, removedKeys, deadTypeOf,
      );
      forestRecomputes = 0;
    } else {
      const predicted = new Set(changedOrNewRoots);
      for (const k of [...changedOrNewRoots, ...removedKeys.keys()]) {
        for (const c of rawChildren.get(k) ?? []) predicted.add(c);
      }

      let cycleDetected = false;
      const patched = new Map<string, PositionId | undefined>();
      for (const k of predicted) {
        const raw = byId.get(k)!;
        const { parent, reason } = resolveParentDetailed(raw, byId, schema);
        patched.set(k, parent);
        if (reason === "cycle") cycleDetected = true;
      }

      if (cycleDetected || (hadCycle && (anyParentChanged || removedKeys.size > 0))) {
        reportProjectorFallback(cycleDetected ? "cycle-formed" : "cycle-broken");
        built = rebuild();
        forestRecomputes = assembled.length;
      } else {
        const gone = new Map<string, PositionId | undefined>();
        for (const k of removedKeys.keys()) { gone.set(k, correctedParentCache.get(k)); correctedParentCache.delete(k); }
        const moved = new Map<string, PositionId | undefined>();
        for (const [k, v] of patched) {
          if (correctedParentCache.has(k) && !parentIdEquals(correctedParentCache.get(k), v)) moved.set(k, correctedParentCache.get(k));
          correctedParentCache.set(k, v);
        }
        built = buildForestIncremental(
          assembled, blockCache, correctedParentCache, dirtyBlockKeys,
          { predicted, added: addedKeys, gone, moved },
          offsetOfBlock, removedKeys, deadTypeOf,
        );
        forestRecomputes = predicted.size;
      }
    }
    phaseAdd("pass4_forest", t0Pass4);
    return {
      tree: built.tree,
      forestRecomputes,
      forestNodeAllocs: built.allocs,
      forestVisits: built.visits,
    };
  };

  const parentKeyOf = (k: string, blockCache: ReadonlyMap<string, AssembledBlock>): string | undefined => {
    const cp = correctedParentCache.get(k);
    if (cp === undefined) return undefined;
    const cpk = blockKey(cp);
    return blockCache.has(cpk) ? cpk : undefined;
  };

  const placeOf = (id: PositionId, blockCache: ReadonlyMap<string, AssembledBlock>): Place | undefined => {
    const k = blockKey(id);
    if (!blockCache.has(k)) return undefined;
    const cp = correctedParentCache.get(k);
    const parent = cp !== undefined && blockCache.has(blockKey(cp)) ? cp : undefined;
    return { parent, children: (childrenOfKeys.get(k) ?? []).map((c) => blockCache.get(c)!.id) };
  };

  return { build, placeOf, parentKeyOf, reset };
};
