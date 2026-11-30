import { attrsEqual, defaultSchema, isDeleted, offsetOf, type AttrType, type Doc, type IslandRun, type PositionId, type Schema } from "@zettel/model";
import type { BlockNode, ChildNode, InlineNode, IslandNode, ProjTree, TextNode } from "./tree.js";
import { resolveParent, shadowTypeFor, type RawBlock } from "./corrections.js";
import { project } from "./project.js";
import { buildMarkIndex } from "./mark-index.js";
import { getIslandProjection } from "./island-registry.js";
import { recordSlotDocs } from "./island-slot-docs.js";
import { membershipOf, type ChangeSet } from "./change-set.js";

export type { RawBlock };

// One segment item per live run-slice, in document order. `segment` never merges or
// groups — that's `assembleForest`'s job, so per-chunk callers (the incremental
// projector, Task 6) can split the item stream at any boundary and still coalesce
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
// at render time, WITHOUT touching the record (doc/markOps are never mutated). Half-open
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

// showDeleted (a read-only track-changes READING): when true, `segment`/`project` emit
// deleted TEXT runs as {deleted:true, deletedBy} TextNodes at their document position,
// WITHOUT advancing the live offset. Absent / false ⇒ byte-identical to the live projection.
export interface ProjectOpts {
  readonly showDeleted?: boolean;
  /**
   * A DIFF READING: emit only the tombstones whose DELETER falls inside these writes, and flag
   * the live text those writes minted. `showDeleted` is the unscoped special case and is
   * unaffected by this; an empty change set reads byte-identically to the live projection.
   */
  readonly changes?: ChangeSet;
  /**
   * The nesting rules the reading corrects against. Absent ⇒ `defaultSchema`. Slot docs
   * inside islands are read with the same schema as the doc that holds them.
   */
  readonly schema?: Schema;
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

const fits = (value: unknown, type: AttrType): boolean =>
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
    if (fits(value, type)) out[name] = value;
  }
  return Object.freeze(out);
};

// 1. Walk the run list once, skipping tombstones, emitting one SegItem per marker /
// inline-object / island, and one SegItem per character for text runs (pre-merge).
export const segment = (doc: Doc, decorations: readonly Decoration[] = [], opts?: ProjectOpts): Segmentation => {
  const items: SegItem[] = [];
  const classAt = buildClassAt(resolveDecorations(doc, decorations));
  // Mark attributes come from the index, NOT from `attributesAt(doc, offset)` per offset.
  // Both fold identically by construction (mark-index.ts's header states the obligation;
  // mark-index-retirement.test.ts asserts equality at every offset) — the difference is
  // WHERE the anchor resolution happens. `attributesAt` re-resolves every mark op's two
  // anchors on every call, so calling it once per character made this O(chars x markOps)
  // sumtree/HAMT walks: one 12,845-char comment body with 76 marks cost 956 ms. The index
  // pays those resolutions ONCE per doc, which is the same trick `projector.ts`'s main-doc
  // text path already uses via `foldAttrsAt`. Pinned by segment-scaling.test.ts.
  const marks = buildMarkIndex(doc);
  // Built ONCE per segmentation, never per run: change-set.ts's header states the cost argument.
  const inSet = opts?.changes === undefined ? () => false : membershipOf(opts.changes);
  const { schema = defaultSchema } = opts ?? {};
  const projectSlot = (slotDoc: Doc): ProjTree => project(slotDoc, undefined, { schema });
  let offset = 0;
  for (const r of doc.store.runs()) {
    if (r.deleted === true) {
      // showDeleted READING: surface a deleted TEXT run at its document position,
      // one node per char (assembleForest's mergeInline coalesces adjacent equal
      // ones), carrying ONLY {deleted, deletedBy}. deletedBy is the run's livenessId
      // peer (the deleter) — never a live-space mark fold, since a
      // tombstone has no live offset (its marks are a named deferral). Deleted
      // markers/islands/inline-objects stay fully skipped (v1 = text).
      // A DIFF READING shows a tombstone when a change set names the write that REMOVED it --
      // `livenessId` is the deleter, and "did these writes remove this text" is a
      // question about the deleter, never about the author who first typed it.
      //
      // BORN AND BURIED inside the same set: the reader never saw this text live, so neither arm
      // claims it -- showing it struck through would report a keystroke, not a change. Tested on
      // the run's FIRST character, which is what identifies a wholly-deleted run here; a splice
      // addresses characters, so the store has already split any run that straddles the boundary.
      // BORN AND BURIED, for a whole passage as much as for its words: a block somebody added and
      // somebody else removed, both inside this set, was never live for the reader. Emitted, it is
      // an empty passage -- a bullet with nothing beside it, counted as a change and walked to
      // (owner, on screen, 2026-09-24). A marker takes the same rule its text already takes.
      const bornHere = inSet(r.kind === "text" ? r.startId : r.id);
      const named = opts?.changes !== undefined && r.livenessId !== undefined
        && inSet(r.livenessId) && !bornHere;
      if ((opts?.showDeleted === true || named) && r.kind === "text") {
        for (const ch of r.text) {
          items.push({ kind: "inline", node: { kind: "text", text: ch, attrs: { deleted: true, deletedBy: r.livenessId?.peer } } });
        }
      }
      // A WHOLE BLOCK SOMEBODY REMOVED KEEPS ITS OWN BOUNDARY (owner's ruling, 2026-09-24).
      // Deleting a paragraph deletes its marker, and the marker is what separates one block from
      // the next; skipped, its words flow into the paragraph above and read as though they had
      // always been part of it (seen on a real record the same day). A diff reading emits the dead
      // marker as the boundary it was, opening a block that holds only tombstones -- which is
      // exactly how a passage that is gone should read.
      //
      // ONLY FOR A NAMED DELETION, and never under `showDeleted`: that reading's contract is
      // "text, and markers stay skipped" (v1), and every other reading treats a dead marker as
      // absent. The block type and parent come from the RUN, not from a mark fold: a fold reads
      // the live offset, which here is the NEXT block's, and would file this one under its
      // neighbour's parent.
      if (named && r.kind === "marker") {
        items.push({ kind: "marker", block: { id: r.id, blockType: r.markerType, parent: r.parent, removed: true } });
      }
      continue; // a tombstone advances NO live offset (offset only counts live positions)
    }
    if (r.kind === "marker") {
      const attrs = marks.attrsAt(offset);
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
      const facet = getIslandProjection(r.islandType);
      const attrs = islandAttrs(() => marks.attrsAt(offset), r, schema);
      let node: IslandNode;
      if (facet) {
        node = { ...facet.project(r, projectSlot), attrs };
      } else {
        const slots = Object.fromEntries(Object.entries(r.slots).map(([slotId, slotDoc]) => [slotId, projectSlot(slotDoc)]));
        node = { kind: "island", id: r.id, islandType: r.islandType, props: r.props, attrs, slots };
      }
      items.push({ kind: "inline", node: recordSlotDocs(node, r) });
      offset += 1; continue;
    }
    // text: one inline item per character (pre-seam-merge)
    for (let i = 0; i < r.text.length; i++) {
      const ch = r.text[i]!, off = offset++;
      const base = marks.attrsAt(off);
      const cls = classAt(off);
      const a = cls === undefined ? base : { ...base, class: cls };
      // A DIFF READING flags the characters a named write minted. PER CHARACTER, because
      // `apply()` coalesces adjacent runs: one TextRun's characters can belong to two batches,
      // so a per-run test would be right on an op-built document and wrong on the same record
      // after a serialize/load round trip. `mergeInline` folds the equal-attrs neighbours back
      // into one node afterwards, so this costs nothing and the split lands exactly where the
      // write stopped.
      const flagged = opts?.changes !== undefined
        && inSet({ peer: r.startId.peer, counter: r.startId.counter + i })
        ? { ...a, inserted: true, insertedBy: r.startId.peer }
        : a;
      items.push({ kind: "inline", node: { kind: "text", text: ch, attrs: flagged } });
    }
  }
  return { items };
};

// Seam-merge adjacent same-attrs TextNodes (content equality via `attrsEqual`, not
// reference equality) within one block's already-ordered inline list. Extracted so
// both `assembleForest` (groups a flat, full-doc SegItem stream) and the
// block-incremental projector (Task 10 — recomputes only DIRTY blocks' inline by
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
  /** The passage a named write removed; carried to the node so a surface can show it as gone. */
  readonly removed?: true;
  readonly inline: readonly InlineNode[];
}

// Whether a block node carries `unknown: true`: its type is one the schema does not know. The
// leading block the reading invents for text before any marker has the schema's text block
// type, which `createSchema` refuses unless it is a declared block, so that block is never
// flagged. Shared by every block-node builder so they agree.
export const isUnknownBlock = (b: { readonly blockType: string }, schema: Schema): boolean =>
  !schema.knowsBlock(b.blockType);

// Build the forest in document order from an ALREADY-CORRECTED parent map (blockId key
// -> corrected parent, `resolveParent`'s output per block). Split out from `buildForest`
// (below) so the incremental projector (Task 7, packages/projection/src/projector.ts)
// can build the output tree from a CACHED corrected-parent map on its fast path — reusing
// this exact node-construction logic — without paying `buildForest`'s O(blocks)
// `resolveParent` recompute when nothing that could change a corrected parent happened.
export const buildForestFromCorrectedParents = (
  blocks: readonly AssembledBlock[],
  correctedParent: ReadonlyMap<string, PositionId | undefined>,
  deadTypeOf: DeadTypeResolver | undefined,
  schema: Schema,
): ProjTree => {
  const nodeOf = new Map<string, BlockNode & { _children: BlockNode[] }>();
  const nodes = blocks.map((b) => {
    const withRemoved = { kind: "block" as const, blockType: b.blockType, id: b.id, inline: b.inline, children: [] as BlockNode[], _children: [] as BlockNode[] };
    const removed = b.removed === true ? { ...withRemoved, removed: true as const } : withRemoved;
    const base = isUnknownBlock(b, schema) ? { ...removed, unknown: true as const } : removed;
    const n = b.attrs === undefined ? base : { ...base, attrs: b.attrs };
    nodeOf.set(key(b.id), n);
    return n;
  });
  // Root-promoted blocks are carried with their AssembledBlock so the shadow pass below
  // can read the DECLARED (raw) parent — the corrected parent is `undefined` by
  // definition here and carries no evidence of the intended container.
  const roots: { node: BlockNode & { _children: BlockNode[] }; ab: AssembledBlock }[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!, ab = blocks[i]!;
    const cp = correctedParent.get(key(n.id));
    if (cp && nodeOf.has(key(cp))) nodeOf.get(key(cp))!._children.push(n);
    else roots.push({ node: n, ab });
  }
  // freeze _children into children
  const finalize = (n: BlockNode & { _children: BlockNode[] }): BlockNode => {
    const core = { kind: "block" as const, blockType: n.blockType, id: n.id, inline: n.inline, children: n._children.map((c) => finalize(c as BlockNode & { _children: BlockNode[] })) };
    const removed = n.removed === true ? { ...core, removed: true as const } : core;
    const base = n.unknown === true ? { ...removed, unknown: true as const } : removed;
    return n.attrs === undefined ? base : { ...base, attrs: n.attrs };
  };
  return { kind: "root", children: encloseRootInvalid(roots.map(({ node, ab }) => ({ node: finalize(node), ab })), blocks, deadTypeOf, schema) };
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
//     `resolveParent`, whose per-block locality the projector's cycle valve depends on. Adding
//     or removing a root block is a STRUCTURAL change, which already forces a full
//     forest rebuild in the incremental projector, so the grouping cannot go stale.
export const encloseRootInvalid = (
  roots: readonly { node: BlockNode; ab: AssembledBlock }[],
  blocks: readonly AssembledBlock[],
  deadTypeOf: DeadTypeResolver | undefined,
  schema: Schema,
): ChildNode[] => {
  const liveType = new Map(blocks.map((b) => [key(b.id), b.blockType]));
  const groupKey = (ab: AssembledBlock): string => (ab.parent === undefined ? "$none" : key(ab.parent));
  const declaredParentType = (ab: AssembledBlock): string | undefined =>
    ab.parent === undefined ? undefined : liveType.get(key(ab.parent)) ?? deadTypeOf?.(ab.parent);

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
// SegItem stream) and the block-incremental projector (Task 10, which assembles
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
  type Raw = { id: PositionId; markerType: string; parent: PositionId | undefined; attrs?: Readonly<Record<string, unknown>>; removed?: true; inline: InlineNode[] };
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
        ...(item.block.removed === true ? { removed: true as const } : {}),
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
    ...(r.removed === true ? { removed: true as const } : {}),
    inline: mergeInline(r.inline),
  })), deadTypeOf, schema);
};
