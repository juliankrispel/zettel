import { attrsEqual, isDeleted, offsetOf, type AttrType, type Doc, type IslandRun, type MarkSlice, type PositionId, type Run, type Schema } from "@zettel/model";
import type { BlockNode, ChildNode, InlineNode, ProjTree, TextNode } from "./tree.js";
import { resolveParent, shadowTypeFor, type RawBlock } from "./corrections.js";
import { project } from "./project.js";
import { islandNode } from "./island-slot-docs.js";

export type { RawBlock };

// One segment item per live run-slice, in document order. `segment` never merges or
// groups — that's `assembleForest`'s job, so per-chunk callers (the incremental
// projector) can split the item stream at any boundary and still coalesce
// correctly downstream.
export type SegItem =
  | { readonly kind: "marker"; readonly block: RawBlock }
  | { readonly kind: "inline"; readonly node: InlineNode };

export interface Segmentation {
  readonly items: readonly SegItem[];
}

export const IMPLICIT = { peer: "$implicit", counter: 0 } as const;
export const key = (p: PositionId): string => `${p.peer}:${p.counter}`;

// A paint decoration overlays a computed `class` attr onto the covered text offsets
// at render time, WITHOUT touching the document (doc/markOps are never mutated). Half-open
// range [from, to). Purely additive: never overrides a real mark attr.
export interface AbsoluteDecoration {
  readonly from: number;
  readonly to: number;
  readonly className: string;
}

// A block-relative decoration is anchored to the block marker, which survives
// text edits. `from`/`to` are offsets in that block's inline content (zero is
// its first character), never document offsets. This gives incremental
// projectors a stable identity while absolute decorations remain the generic
// interop form.
export interface BlockDecoration {
  readonly block: PositionId;
  readonly from: number;
  readonly to: number;
  readonly className: string;
}

/** A class painted over a range of text when the document is drawn, the document unchanged: either
 *  `{ from, to, className }` in document offsets, or `{ block, from, to, className }` in offsets of
 *  that block's text, which follows the block as text around it changes. */
export type Decoration = AbsoluteDecoration | BlockDecoration;

export const isBlockDecoration = (decoration: Decoration): decoration is BlockDecoration => "block" in decoration;

export const resolveDecorations = (doc: Doc, decorations: readonly Decoration[]): readonly AbsoluteDecoration[] => {
  const out: AbsoluteDecoration[] = [];
  for (const decoration of decorations) {
    if (!isBlockDecoration(decoration)) {
      out.push(decoration);
      continue;
    }
    if (isDeleted(doc, decoration.block)) continue;
    const markerOffset = offsetOf(doc, decoration.block);
    if (markerOffset === null) continue;
    out.push({
      from: markerOffset + 1 + decoration.from,
      to: markerOffset + 1 + decoration.to,
      className: decoration.className,
    });
  }
  return out;
};

/** How `project` reads a document: against `schema`, and as the live text unless `showDeleted`
 *  asks for deleted text too. A host passes `{ schema: editor.schema }` to read the document as
 *  the editor draws it. */
export interface ProjectOpts {
  /** Deleted text too, at its place, as text nodes whose attrs carry `deleted: true` and
   *  `deletedBy`, the peer that deleted it. */
  readonly showDeleted?: boolean;
  /** The blocks, marks and nesting rules to read by. Islands' slots are read with it too. */
  readonly schema: Schema;
}

// Sweep decorations into a per-offset canonical class lookup: for an offset, the class is
// ALL covering decorations' classNames split on whitespace, collected into a Set, sorted,
// and joined by a single space -- so equal coverage produces an equal string, which is what
// `mergeInline`'s attrsEqual seam-merge needs to coalesce runs correctly.
export const buildClassAt = (decorations: readonly AbsoluteDecoration[]): ((offset: number) => string | undefined) => {
  if (decorations.length === 0) return () => undefined;
  const classesAt = new Map<number, Set<string>>();
  for (const d of decorations) {
    for (let off = d.from; off < d.to; off++) {
      let set = classesAt.get(off);
      if (!set) { set = new Set<string>(); classesAt.set(off, set); }
      for (const cls of d.className.split(/\s+/)) if (cls) set.add(cls);
    }
  }
  const resolved = new Map<number, string>();
  for (const [off, set] of classesAt) resolved.set(off, [...set].sort().join(" "));
  return (offset) => resolved.get(offset);
};

// The attributes a block carries: for each name its type declares, the value the marks over its
// marker resolve to, as stored. A removed mark resolves to no value and is not set. Any other mark
// over the marker (blockType, parent, an inline mark that happens to span it) is left out.
// Undefined when no declared attribute is set, so a block without any carries no `attrs` key.
// Shared by both readings' marker builders so they agree key for key, in the schema's order.
export const declaredAttrs = (
  folded: Readonly<Record<string, unknown>>, blockType: string, schema: Schema,
): Readonly<Record<string, unknown>> | undefined => {
  let out: Record<string, unknown> | undefined;
  for (const name of schema.attrNamesOf(blockType)) {
    if (!Object.hasOwn(folded, name)) continue;
    (out ??= {})[name] = folded[name];
  }
  return out === undefined ? undefined : Object.freeze(out);
};

const NO_ISLAND_ATTRS: Readonly<Record<string, unknown>> = Object.freeze({});

/** Whether `value` fits `type`: a string, a finite number or a boolean as declared, or a member of
 *  an enum. */
export const attrFits = (value: unknown, type: AttrType): value is string | number | boolean =>
  typeof type === "string"
    ? type === "number" ? typeof value === "number" && Number.isFinite(value) : typeof value === type
    : type.some((member) => member === value);

// The attributes an island carries: for each name its type declares, the winning mark's value over
// its position, else the birth value of the same name in its props. A name nothing sets is absent,
// and so is a value that does not fit the declared type (a mistyped mark still wins; it is not shown).
// Shared by both readings' island builders.
export const islandAttrs = (
  fold: () => Readonly<Record<string, unknown>>, island: IslandRun, schema: Schema,
): Readonly<Record<string, unknown>> => {
  const declared = schema.data.islands[island.islandType]?.attrs;
  if (declared === undefined || Object.keys(declared).length === 0) return NO_ISLAND_ATTRS;
  const folded = fold();
  const out: Record<string, unknown> = {};
  for (const [name, type] of Object.entries(declared)) {
    const value = Object.hasOwn(folded, name) ? folded[name]
      : Object.hasOwn(island.props, name) ? island.props[name] : undefined;
    if (attrFits(value, type)) out[name] = value;
  }
  return Object.freeze(out);
};

export interface SegmentRunsOpts {
  readonly schema: Schema;
  readonly projectSlot: (slotDoc: Doc) => ProjTree;
  readonly showDeleted?: boolean | undefined;
  readonly classAt?: ((offset: number) => string | undefined) | undefined;
  /** Emit one text item per code unit (used by the pure `segment` oracle). When false/omitted,
   *  emits one text item per uniform-attribute slice from `MarkSlice.slices`. */
  readonly perChar?: boolean | undefined;
}

/** Converts a live-offset-aligned run sequence into `SegItem[]` using an already-resolved
 *  `MarkSlice`. Shared by both the pure oracle (`segment`) and the incremental chunk cache so
 *  marker, inline-object, island, and text projection have a single implementation. */
export const segmentRuns = (
  runs: Iterable<Run>,
  startOffset: number,
  slice: MarkSlice,
  opts: SegmentRunsOpts,
): SegItem[] => {
  const items: SegItem[] = [];
  const { schema, projectSlot, showDeleted, classAt, perChar } = opts;
  let offset = startOffset;
  for (const r of runs) {
    if (r.deleted === true) {
      // showDeleted READING: surface a deleted TEXT run at its document position,
      // one node per char (assembleForest's mergeInline coalesces adjacent equal
      // ones), carrying ONLY {deleted, deletedBy}. deletedBy is the run's livenessId
      // peer (the deleter) — never a live-space mark fold, since a
      // tombstone has no live offset (its marks are a named deferral). Deleted
      // markers/islands/inline-objects stay fully skipped (v1 = text).
      if (showDeleted === true && r.kind === "text") {
        for (const ch of r.text) {
          items.push({ kind: "inline", node: { kind: "text", text: ch, attrs: { deleted: true, deletedBy: r.livenessId?.peer } } });
        }
      }
      continue; // a tombstone advances NO live offset (offset only counts live positions)
    }
    if (r.kind === "marker") {
      const attrs = slice.attrsAt(offset);
      const blockType = typeof attrs["blockType"] === "string" ? (attrs["blockType"] as string) : r.markerType;
      const parentAttr = attrs["parent"];
      const parent = parentAttr === "root" ? undefined : (parentAttr as PositionId | undefined) ?? r.parent;
      const declared = declaredAttrs(attrs, blockType, schema);
      items.push({
        kind: "marker",
        block: {
          id: r.id,
          blockType,
          parent,
          ...(declared === undefined ? {} : { attrs: declared }),
        },
      });
      offset += 1; continue;
    }
    if (r.kind === "inline-object") {
      items.push({ kind: "inline", node: { kind: "inline-object", id: r.id, objectType: r.objectType, props: r.props } });
      offset += 1; continue;
    }
    if (r.kind === "island") {
      items.push({ kind: "inline", node: islandNode(r, islandAttrs(() => slice.attrsAt(offset), r, schema), projectSlot) });
      offset += 1; continue;
    }
    // text: per-character when requested (or overlaying per-offset decorations), else one item per
    // uniform-attribute slice from MarkSlice.
    if (perChar === true || classAt !== undefined) {
      for (let i = 0; i < r.text.length; i++) {
        const ch = r.text[i]!, off = offset++;
        const base = slice.attrsAt(off);
        const cls = classAt?.(off);
        const a = cls === undefined ? base : { ...base, class: cls };
        items.push({ kind: "inline", node: { kind: "text", text: ch, attrs: a } });
      }
    } else {
      const end = offset + r.text.length;
      for (const s of slice.slices(offset, end)) {
        items.push({ kind: "inline", node: { kind: "text", text: r.text.slice(s.from - offset, s.to - offset), attrs: s.attrs } });
      }
      offset = end;
    }
  }
  return items;
};

// 1. Walk the run list once, skipping tombstones, emitting one SegItem per marker /
// inline-object / island, and one SegItem per character for text runs (pre-merge).
export const segment = (doc: Doc, decorations: readonly Decoration[] = [], opts: ProjectOpts): Segmentation => {
  const { schema } = opts;
  const items = segmentRuns(doc.store.runs(), 0, doc.marks.slice(doc.store), {
    schema,
    projectSlot: (slotDoc: Doc): ProjTree => project(slotDoc, undefined, { schema }),
    showDeleted: opts?.showDeleted,
    classAt: decorations.length > 0 ? buildClassAt(resolveDecorations(doc, decorations)) : undefined,
    perChar: true,
  });
  return { items };
};

// Seam-merge adjacent same-attrs TextNodes (content equality via `attrsEqual`, not
// reference equality) within one block's already-ordered inline list. Extracted so
// both `assembleForest` (groups a flat, full-doc SegItem stream) and the
// block-incremental projector (which recomputes only DIRTY blocks' inline by
// concatenating their contributing chunks' cached inline and re-merging the seam)
// share the exact same merge semantics; a text run split across a chunk boundary,
// or two same-attrs runs in adjacent chunks within one block, must still coalesce
// to a single TextNode.
export const mergeInline = (nodes: readonly InlineNode[]): InlineNode[] => {
  const out: InlineNode[] = [];
  for (const node of nodes) {
    if (node.kind === "text") {
      const last = out[out.length - 1];
      if (last && last.kind === "text" && attrsEqual(last.attrs, node.attrs)) {
        out[out.length - 1] = { kind: "text", text: last.text + node.text, attrs: last.attrs } satisfies TextNode;
        continue;
      }
    }
    out.push(node);
  }
  return out;
};

export interface AssembledBlock {
  readonly id: PositionId;
  readonly blockType: string;
  readonly parent: PositionId | undefined;
  readonly attrs?: Readonly<Record<string, unknown>>;
  readonly inline: readonly InlineNode[];
}

// Whether a block node carries `unknown: true`: its type is one the schema does not know. The
// leading block the reading invents for text before any marker has the schema's text block
// type, which `createSchema` refuses unless it is a declared block, so that block is never
// flagged. Shared by every block-node builder so they agree.
export const isUnknownBlock = (b: { readonly blockType: string }, schema: Schema): boolean =>
  !schema.knowsBlock(b.blockType);

/** Builds a frozen `BlockNode` with canonical field order (`kind`, `blockType`, `id`, `inline`,
 *  `children`, optional `unknown`, optional `attrs`). Shared by the pure oracle and incremental
 *  forest builder so output is bit-identical even under key-order-sensitive serialization. */
export const makeBlockNode = (
  ab: Pick<AssembledBlock, "id" | "blockType" | "inline" | "attrs">,
  children: readonly BlockNode[],
  schema: Schema,
): BlockNode => Object.freeze({
  kind: "block",
  blockType: ab.blockType,
  id: ab.id,
  inline: ab.inline,
  children,
  ...(isUnknownBlock(ab, schema) ? { unknown: true as const } : {}),
  ...(ab.attrs === undefined ? {} : { attrs: ab.attrs }),
});

/** Rebuilds a frozen `BlockNode` with updated `inline` and/or `children`, preserving canonical
 *  field order, `unknown`, and `attrs`. Used by the decoration overlay. */
export const cloneBlockNode = (
  node: BlockNode,
  inline: readonly InlineNode[],
  children: readonly BlockNode[],
): BlockNode => Object.freeze({
  kind: "block",
  blockType: node.blockType,
  id: node.id,
  inline,
  children,
  ...(node.unknown === true ? { unknown: true as const } : {}),
  ...(node.attrs === undefined ? {} : { attrs: node.attrs }),
});

// Build the forest in document order from an ALREADY-CORRECTED parent map (blockId key
// -> corrected parent, `resolveParent`'s output per block).
export const buildForestFromCorrectedParents = (
  blocks: readonly AssembledBlock[],
  correctedParent: ReadonlyMap<string, PositionId | undefined>,
  deadTypeOf: DeadTypeResolver | undefined,
  schema: Schema,
): ProjTree => {
  const nodeOf = new Map<string, { readonly ab: AssembledBlock; readonly kids: AssembledBlock[] }>();
  for (const b of blocks) nodeOf.set(key(b.id), { ab: b, kids: [] });
  const roots: AssembledBlock[] = [];
  for (const b of blocks) {
    const cp = correctedParent.get(key(b.id));
    if (cp && nodeOf.has(key(cp))) nodeOf.get(key(cp))!.kids.push(b);
    else roots.push(b);
  }
  const finalize = (ab: AssembledBlock): BlockNode =>
    makeBlockNode(ab, nodeOf.get(key(ab.id))!.kids.map(finalize), schema);
  const liveType = new Map(blocks.map((b) => [key(b.id), b.blockType]));
  return { kind: "root", children: encloseRootInvalid(roots.map((ab) => ({ node: finalize(ab), ab })), (k) => liveType.get(k), deadTypeOf, schema) };
};

// Resolves the RAW markerType of a marker that is not among the live blocks — i.e. a
// tombstone. Supplied by the caller because it needs the Doc, which the forest builders
// are deliberately free of. Absent ⇒ shadow types fall back to the schema's default container.
export type DeadTypeResolver = (id: PositionId) => string | undefined;

// THE ONE DOOR shadows come through. Wrap every maximal run of CONSECUTIVE root-level
// blocks that root cannot contain and that share a declared parent, in a shadow
// container. Three properties this shape buys, each load-bearing:
//
//   • Document order is exact. Grouping only consecutive blocks means a shadow never
//     hoists a distant sibling up next to its group — which would reorder the READING,
//     a far worse defect than the one being repaired.
//   • blockType is never mutated, so a block's own children stay valid under it (the
//     failure that sank the "re-type root-invalid blocks to paragraph" design: a
//     list-item retyped to paragraph illegally contains its own sub-list).
//   • Grouping is neighbour-dependent, but ONLY here in tree construction — never in
//     `resolveParent`, whose per-block locality the projector's cycle valve depends on. Groups
//     are maximal runs, so a root that comes, goes or changes can only change the groups it
//     touches: the incremental projector re-groups the span from the root before the first
//     such root to the root after the last, and keeps every other group.
//
// `liveTypeOf` answers a live block's type by key (undefined for a block not live).
export const encloseRootInvalid = (
  roots: readonly { node: BlockNode; ab: AssembledBlock }[],
  liveTypeOf: (key: string) => string | undefined,
  deadTypeOf: DeadTypeResolver | undefined,
  schema: Schema,
): ChildNode[] => {
  const groupKey = (ab: AssembledBlock): string => (ab.parent === undefined ? "$none" : key(ab.parent));
  const declaredParentType = (ab: AssembledBlock): string | undefined =>
    ab.parent === undefined ? undefined : liveTypeOf(key(ab.parent)) ?? deadTypeOf?.(ab.parent);

  // The enclosure predicate is "a container is KNOWN for this block", not merely "root
  // cannot contain it". The schema's root row is a declared vocabulary, not a census:
  // a block type outside it is not damage, and must be left exactly where it is rather than
  // wrapped in an invented container. `shadowTypeFor` already returns undefined for anything root can hold.
  const enclosureType = (ab: AssembledBlock): string | undefined =>
    shadowTypeFor(ab.blockType, declaredParentType(ab), schema);

  // Fast path: the overwhelmingly common case is a document with nothing to repair.
  if (!roots.some(({ ab }) => enclosureType(ab) !== undefined)) return roots.map(({ node }) => node);

  const out: ChildNode[] = [];
  let i = 0;
  while (i < roots.length) {
    const head = roots[i]!;
    const blockType = enclosureType(head.ab);
    if (blockType === undefined) { out.push(head.node); i++; continue; }
    const gk = groupKey(head.ab);
    const members: BlockNode[] = [];
    while (i < roots.length) {
      const m = roots[i]!;
      if (enclosureType(m.ab) !== blockType || groupKey(m.ab) !== gk) break;
      members.push(m.node); i++;
    }
    out.push({ kind: "shadow", blockType, children: members });
  }
  return out;
};

// Parent-correction + forest build over an already-assembled (seam-merged) block
// list, in document order. Shared by `assembleForest` (below, grouped from a flat
// SegItem stream) and the block-incremental projector (which assembles
// this list directly from its per-block cache — O(blocks) — instead of re-grouping
// a flat item stream every call).
export const buildForest = (blocks: readonly AssembledBlock[], deadTypeOf: DeadTypeResolver | undefined, schema: Schema): ProjTree => {
  const byId = new Map<string, RawBlock>(blocks.map((b) => [key(b.id), { id: b.id, blockType: b.blockType, parent: b.parent }]));
  const correctedParent = new Map<string, PositionId | undefined>();
  for (const b of blocks) correctedParent.set(key(b.id), resolveParent({ id: b.id, blockType: b.blockType, parent: b.parent }, byId, schema));
  return buildForestFromCorrectedParents(blocks, correctedParent, deadTypeOf, schema);
};

// A Doc-backed DeadTypeResolver: the raw markerType of a TOMBSTONED marker. `runsFrom`
// is the store's bounded lookup (O(log n) to the leaf holding the id), so this costs
// nothing on documents with no damage — it is only ever called for a block whose
// declared parent is absent from the live set.
export const deadMarkerTypeIn = (doc: Doc): DeadTypeResolver => (id) => {
  for (const r of doc.store.runsFrom(id)) {
    return r.kind === "marker" && r.id.peer === id.peer && r.id.counter === id.counter ? r.markerType : undefined;
  }
  return undefined;
};

// 2. Group inline items into blocks at marker boundaries (falling back to one
// IMPLICIT block of the schema's text block type when there's no leading marker), seam-merge
// each block's inline, correct parents, and build the block forest in document order.
export const assembleForest = (items: readonly SegItem[], deadTypeOf: DeadTypeResolver | undefined, schema: Schema): ProjTree => {
  type Raw = { id: PositionId; markerType: string; parent: PositionId | undefined; attrs?: Readonly<Record<string, unknown>>; inline: InlineNode[] };
  const raws: Raw[] = [];
  const ensure = (): Raw => {
    if (raws.length === 0) raws.push({ id: IMPLICIT, markerType: schema.textBlock, parent: undefined, inline: [] });
    return raws[raws.length - 1]!;
  };
  for (const item of items) {
    if (item.kind === "marker") {
      raws.push({
        id: item.block.id,
        markerType: item.block.blockType,
        parent: item.block.parent,
        ...(item.block.attrs === undefined ? {} : { attrs: item.block.attrs }),
        inline: [],
      });
      continue;
    }
    ensure().inline.push(item.node);
  }
  if (raws.length === 0) raws.push({ id: IMPLICIT, markerType: schema.textBlock, parent: undefined, inline: [] });

  return buildForest(raws.map((r) => ({
    id: r.id,
    blockType: r.markerType,
    parent: r.parent,
    ...(r.attrs === undefined ? {} : { attrs: r.attrs }),
    inline: mergeInline(r.inline),
  })), deadTypeOf, schema);
};
