import { pidEquals, type Doc, type PositionId } from "@zettel/model";
import type { BlockNode, ChildNode, InlineNode, ProjTree, ShadowNode } from "./tree.js";
import {
  buildClassAt, cloneBlockNode, IMPLICIT, isBlockDecoration, key as blockKey, mergeInline, resolveDecorations,
  type AbsoluteDecoration, type AssembledBlock, type Decoration,
} from "./segment.js";

export interface DecorationContext {
  readonly assembled: readonly AssembledBlock[];
  readonly blockCache: ReadonlyMap<string, AssembledBlock>;
  readonly offsetOfBlock: (id: PositionId) => number;
  readonly parentKeyOf: (key: string) => string | undefined;
}

export interface DecorationResult {
  readonly tree: ProjTree;
  readonly inlineVisits: number;
  readonly nodeVisits: number;
}

export interface DecorationStage {
  apply(base: ProjTree, doc: Doc, decorations: readonly Decoration[], ctx: DecorationContext): DecorationResult;
  reset(): void;
}

interface DecoNode {
  readonly input: BlockNode;
  readonly sig: string;
  readonly out: BlockNode;
}

const inlineSpan = (inline: readonly InlineNode[]): number => {
  let n = 0;
  for (const node of inline) n += node.kind === "text" ? node.text.length : 1;
  return n;
};

const sameNodes = (a: readonly BlockNode[], b: readonly BlockNode[]): boolean =>
  a.length === b.length && a.every((n, i) => n === b[i]);

const decoratedInline = (
  inline: readonly InlineNode[],
  start: number,
  classAt: (offset: number) => string | undefined,
): readonly InlineNode[] => {
  const expanded: InlineNode[] = [];
  let offset = start;
  for (const node of inline) {
    if (node.kind === "text") {
      for (let i = 0; i < node.text.length; i++) {
        const cls = classAt(offset++);
        const attrs = cls === undefined ? node.attrs : { ...node.attrs, class: cls };
        expanded.push({ kind: "text", text: node.text[i]!, attrs });
      }
    } else {
      expanded.push(node);
      offset += 1;
    }
  }
  return mergeInline(expanded);
};

/** Post-pass decoration overlay over an undecorated `ProjTree`.
 *  - Pure `BlockDecoration[]`: patches only decorated blocks and their ancestor paths in
 *    `O(decorated + depth)` node visits, locating touched roots by binary search.
 *  - Mixed / `AbsoluteDecoration[]`: falls back to offset recovery over `assembled`, sharing the
 *    exact same per-block caching, `BlockNode` cloning, and shadow reuse logic. */
export const createDecorationStage = (): DecorationStage => {
  let decoNodeCache = new Map<string, DecoNode>();
  let shadowCache = new Map<ShadowNode, ShadowNode>();

  const reset = (): void => {
    decoNodeCache = new Map();
    shadowCache = new Map();
  };

  const finalizeBlock = (
    node: BlockNode,
    key: string,
    sig: string,
    start: number,
    classAt: ((offset: number) => string | undefined) | undefined,
    kids: readonly BlockNode[],
    nextCache: Map<string, DecoNode>,
  ): BlockNode => {
    const cached = decoNodeCache.get(key);
    if (cached && cached.input === node && cached.sig === sig && sameNodes(cached.out.children, kids)) {
      nextCache.set(key, cached);
      return cached.out;
    }
    const inline = classAt === undefined || sig === "" ? node.inline : decoratedInline(node.inline, start, classAt);
    const out = inline === node.inline && sameNodes(node.children, kids)
      ? node
      : cloneBlockNode(node, inline, kids);
    nextCache.set(key, { input: node, sig, out });
    return out;
  };

  const finalizeShadow = (
    shadow: ShadowNode,
    kids: readonly BlockNode[],
    nextShadows: Map<ShadowNode, ShadowNode>,
  ): ShadowNode => {
    if (sameNodes(shadow.children, kids)) return shadow;
    const cached = shadowCache.get(shadow);
    if (cached && sameNodes(cached.children, kids)) {
      nextShadows.set(shadow, cached);
      return cached;
    }
    const out: ShadowNode = { ...shadow, children: kids };
    nextShadows.set(shadow, out);
    return out;
  };

  const applyBlockDecorations = (
    base: ProjTree,
    decorations: readonly Decoration[],
    ctx: DecorationContext,
  ): DecorationResult => {
    const byBlock = new Map<string, AbsoluteDecoration[]>();
    for (const decoration of decorations) {
      if (!isBlockDecoration(decoration)) continue;
      const key = blockKey(decoration.block);
      const ranges = byBlock.get(key) ?? [];
      ranges.push({ from: decoration.from, to: decoration.to, className: decoration.className });
      if (ranges.length === 1) byBlock.set(key, ranges);
    }

    const dirtySet = new Set<string>();
    const dirtyRoots = new Set<string>();
    for (const k of byBlock.keys()) {
      if (!ctx.blockCache.has(k)) continue;
      let cur: string | undefined = k;
      while (cur !== undefined && !dirtySet.has(cur)) {
        dirtySet.add(cur);
        const parent = ctx.parentKeyOf(cur);
        if (parent === undefined) { dirtyRoots.add(cur); break; }
        cur = parent;
      }
    }

    if (dirtyRoots.size === 0) {
      decoNodeCache = new Map();
      shadowCache = new Map();
      return { tree: base, inlineVisits: 0, nodeVisits: 0 };
    }

    const classesByBlock = new Map<string, (offset: number) => string | undefined>();
    for (const [key, ranges] of byBlock) {
      if (dirtySet.has(key)) classesByBlock.set(key, buildClassAt(ranges));
    }

    let inlineVisits = 0;
    let nodeVisits = 0;
    const nextDecoCache = new Map<string, DecoNode>();
    const nextShadows = new Map<ShadowNode, ShadowNode>();

    const transform = (node: BlockNode): BlockNode => {
      nodeVisits++;
      const key = blockKey(node.id);
      const classAt = classesByBlock.get(key);
      let sig = "";
      if (classAt !== undefined) {
        const len = inlineSpan(node.inline);
        for (let offset = 0; offset < len; offset++) {
          inlineVisits++;
          const cls = classAt(offset);
          if (cls !== undefined) sig += `${offset}:${cls};`;
        }
      }
      let hasDirtyKid = false;
      for (const child of node.children) {
        if (dirtySet.has(blockKey(child.id))) { hasDirtyKid = true; break; }
      }
      const kids = hasDirtyKid
        ? node.children.map((child) => (dirtySet.has(blockKey(child.id)) ? transform(child) : child))
        : node.children;
      return finalizeBlock(node, key, sig, 0, classAt, kids, nextDecoCache);
    };

    const children = base.children.slice();
    const childPos = (c: ChildNode): number => ctx.offsetOfBlock(c.kind === "block" ? c.id : c.children[0]!.id);
    const holds = (c: ChildNode, k: string): boolean =>
      c.kind === "block" ? blockKey(c.id) === k : c.children.some((m) => blockKey(m.id) === k);
    const bound = (o: number, strict: boolean): number => {
      let lo = 0, hi = children.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const p = childPos(children[mid]!);
        if (p < o || (strict && p === o)) lo = mid + 1; else hi = mid;
      }
      return lo;
    };
    const locate = (k: string): number => {
      const o = ctx.offsetOfBlock(ctx.blockCache.get(k)!.id);
      for (let i = Math.max(0, bound(o, false) - 1), end = bound(o, true); i < end; i++) {
        if (holds(children[i]!, k)) return i;
      }
      throw new Error(`projector: decorated root block ${k} is not in base root list`);
    };

    const touchedIndices = new Set<number>();
    for (const rootKey of dirtyRoots) touchedIndices.add(locate(rootKey));
    for (const i of touchedIndices) {
      const c = children[i]!;
      if (c.kind === "block") {
        children[i] = transform(c);
      } else {
        const kids = c.children.map((m) => (dirtySet.has(blockKey(m.id)) ? transform(m) : m));
        children[i] = finalizeShadow(c, kids, nextShadows);
      }
    }

    decoNodeCache = nextDecoCache;
    shadowCache = nextShadows;
    return { tree: { kind: "root", children }, inlineVisits, nodeVisits };
  };

  const applyAbsoluteDecorations = (
    base: ProjTree,
    doc: Doc,
    decorations: readonly Decoration[],
    ctx: DecorationContext,
  ): DecorationResult => {
    const classAt = buildClassAt(resolveDecorations(doc, decorations));
    const inlineStart = new Map<string, number>();
    let off = 0;
    for (const b of ctx.assembled) {
      if (!pidEquals(b.id, IMPLICIT)) off += 1;
      inlineStart.set(blockKey(b.id), off);
      off += inlineSpan(b.inline);
    }

    let inlineVisits = 0;
    let nodeVisits = 0;
    const nextDecoCache = new Map<string, DecoNode>();
    const nextShadows = new Map<ShadowNode, ShadowNode>();

    const transform = (node: BlockNode): BlockNode => {
      nodeVisits++;
      const key = blockKey(node.id);
      const start = inlineStart.get(key) ?? 0;
      const end = start + inlineSpan(node.inline);
      let sig = "";
      for (let o = start; o < end; o++) {
        inlineVisits++;
        const cls = classAt(o);
        if (cls !== undefined) sig += `${o - start}:${cls};`;
      }
      const kids = node.children.map(transform);
      return finalizeBlock(node, key, sig, start, classAt, kids, nextDecoCache);
    };

    const children = base.children.map((c): ChildNode =>
      c.kind === "shadow" ? finalizeShadow(c, c.children.map(transform), nextShadows) : transform(c));

    decoNodeCache = nextDecoCache;
    shadowCache = nextShadows;
    return { tree: { kind: "root", children }, inlineVisits, nodeVisits };
  };

  const apply = (
    base: ProjTree,
    doc: Doc,
    decorations: readonly Decoration[],
    ctx: DecorationContext,
  ): DecorationResult =>
    decorations.every(isBlockDecoration)
      ? applyBlockDecorations(base, decorations, ctx)
      : applyAbsoluteDecorations(base, doc, decorations, ctx);

  return { apply, reset };
};
