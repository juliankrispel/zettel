import {
  doc as makeDoc, spliceAt, text, marker, island, tx, apply, addMark, retireMark, materialize, positionCount, deserialize, resolveAnchor, retiredSet, isLiveClaim, serializePositionId, parsePositionId,
  blockTypeAt,
  indent, attributesAt, pidEquals, findIslandAt, getIslandModel,
  type Doc, type Transaction, type Allocator, type Op, type Run, type SkipSink, type PositionId, type MarkOp,
} from "@zettel/model";
import { createStore, type Store, type ExternalEntry, type OrderKey } from "@zettel/editor-core";
import { textDiffHunks } from "@zettel/text-diff";
import { docDigest, parseTxnFileName, type TxnFile } from "./doc-dir.ts";
import { blockedDeletes, blockedDeleteRefusal, lostDeletes, type BlockedDelete } from "./liveness-guard.ts";
import { txnToJson, txnFromJson, txnOf, envelopeOf, rangeToken, rangeEnd } from "./txn-io.ts";
import { clearEnvelopeOf, parseAnyTxn } from "./identity.ts";
import {
  buildComment, buildReplyRich, buildEditReply, buildResolve, buildReopen, buildReact, buildRetractThread, buildRetractReply, buildRecordThread, readThreads, parseMentions,
  buildQuestionRuling, bodyEndOffset,
  buildSuggestion, buildAccept, buildReject,
  type Thread, type ReplyInputBlock, type RulingInput, type SuggestionHunk, type SuggestionConversation, imageMarkdown } from "@zettel/marginalia";
import { parse as parseMarkdown, type Block as MdBlock, type Inline, type ListItem as MdListItem } from "@zettel/markdown";
import { canContain } from "@zettel/projection";

// M2.5 § 4: `Client.append` takes the vocabulary -- paragraphs, three heading levels, bullet and
// ordered lists with ONE level of nesting, fenced code, blockquote, and inline
// bold/italic/underline/strikethrough/link/code. Widened from M1's paragraphs-and-headings subset.
// Validated BEFORE any op is minted: an unsupported construct must not leave the record
// half-written -- see `Client.append` below, which calls this first and only then starts
// allocating ids. In an append-only record a half-written refusal is not a failed write, it is
// a permanent one.
export const APPEND_ALLOWED_MARKS = new Set([
  "bold", "italic", "underline", "strikethrough", "link", "code",
] as const);
export type AppendAllowedMark = typeof APPEND_ALLOWED_MARKS extends ReadonlySet<infer Mark> ? Mark : never;

export const APPEND_ALLOWED_BLOCKS = new Set(["paragraph", "heading", "blockquote", "code", "image", "list"] as const);
export type AppendAllowedBlock = typeof APPEND_ALLOWED_BLOCKS extends ReadonlySet<infer Block> ? Block : never;

export const APPEND_MAX_HEADING_LEVEL = 3;
export const APPEND_MAX_LIST_NESTING = 1;

const includes = (allowed: ReadonlySet<string>, value: string): boolean => allowed.has(value);

// A GFM table is refused BEFORE parsing, on the raw text, and that is not squeamishness about
// where validation lives: the parser has no table construct, so `| a | b |` reaches
// validateForAppend already flattened into ordinary paragraphs. By then there is nothing left
// to refuse and the table would land in the record as mangled prose -- permanently, because the
// record is append-only. The delimiter row is what makes the line above a header rather than
// prose, so it is the honest thing to detect.
const TABLE_DELIMITER = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;

const refuseTables = (markdown: string): void => {
  if (markdown.split("\n").some((line) => TABLE_DELIMITER.test(line))) {
    throw new Error(
      "zettel append: markdown tables are not yet supported (M2.5 leaves them out; " +
      "@zettel/island-table exists but its markdown grammar is a slice of its own). " +
      "Nothing was written.",
    );
  }
};

const validateInline = (inline: { spans: readonly { type: string }[] }): void => {
  for (const s of inline.spans) {
    if (!includes(APPEND_ALLOWED_MARKS, s.type)) {
      throw new Error(
        `zettel append: unsupported inline mark '${s.type}' ` +
        `(supported: ${[...APPEND_ALLOWED_MARKS].join(", ")})`,
      );
    }
  }
};

const validateForAppend = (blocks: readonly MdBlock[], depth = 0): void => {
  for (const b of blocks) {
    if (!includes(APPEND_ALLOWED_BLOCKS, b.kind)) {
      // Named refusal. A table is the construct a reader is most likely to try -- 11 of this
      // project's own 59 spec files use one -- and the one M2.5 deliberately left out. Saying
      // "table" is the difference between a reader who reformats and a reader who guesses.
      throw new Error(
        `zettel append: unsupported markdown construct '${b.kind}' ` +
        "(M2.5 subset: paragraphs, headings, lists, code, blockquote -- tables are not yet supported)",
      );
    }
    if (b.kind === "heading" && (b.level < 1 || b.level > APPEND_MAX_HEADING_LEVEL)) {
      throw new Error(`zettel append: unsupported heading level ${b.level} (M2.5 subset: h1, h2, h3)`);
    }
    if (b.kind === "list") {
      // depth 0 = a top-level list, depth 1 = the ONE level of nesting M2.5 § 4 promises,
      // depth 2 = deeper than the slice supports. (The plan's snippet refused at >= 1, which
      // would have refused the nesting the slice exists to add.)
      if (depth > APPEND_MAX_LIST_NESTING) throw new Error("zettel append: list nesting deeper than one level is not yet supported");
      for (const item of b.items) { validateInline(item.inline); validateForAppend(item.children, depth + 1); }
      continue;
    }
    if (b.kind !== "code" && b.kind !== "image") validateInline(b.inline); // fences and images carry no inline spans
  }
};

// Walk validated blocks and build the append content: one marker per block + its text run,
// followed by addMark ops for each inline span -- buildReplyRich's shape (comments.ts), but at
// the document's top level and appending at doc END rather than into a thread body slot.
//
// The ORDERED-LIST BLOCK TYPE, not a `list` marker with an `ordered` attribute. M2.5 § 5.3
// chose a block type deliberately: an attribute would force `blockTag()`'s signature and
// reconcile.ts's retag path to start reading attrs for one boolean. The retired tools/md-import
// emitted the attribute form because it predated that decision -- so this does NOT follow the
// importer's layout, and the difference is the point rather than a divergence. That older layout
// now survives in exactly one place, the frozen corpus fixture `rich.base.json`, where
// corpus.test.ts pins it. `list-item` is the child of both containers.
const visibleBlockCount = (blocks: readonly MdBlock[]): number => {
  let out = 0;
  for (const b of blocks) {
    if (b.kind === "list") {
      out += b.items.length;
      for (const item of b.items) out += visibleBlockCount(item.children);
    } else out += 1;
  }
  return out;
};

// The live markers whose effective parent is `parentId`, in document order — the children a
// gesture is about to strand if it deletes that parent's marker. Reads the EFFECTIVE parent
// (a `parent` mark overrides the run's own field, exactly as segment.ts resolves it), so a
// block re-homed by an earlier `indent` is seen where it actually lives, not where it was born.
const liveChildrenOf = (d: Doc, parentId: PositionId): PositionId[] => {
  const out: PositionId[] = [];
  let off = 0;
  for (const r of d.store.runs()) {
    if (r.deleted === true) continue;
    if (r.kind !== "marker") { off += r.kind === "text" ? r.text.length : 1; continue; }
    const attr = attributesAt(d, off)["parent"];
    const p = attr === "root" ? undefined : (attr as PositionId | undefined) ?? r.parent;
    if (p !== undefined && pidEquals(p, parentId)) out.push(r.id);
    off += 1;
  }
  return out;
};

// A tombstoned marker is evidence for a reading repair (ADR 025), never a write target or
// adoption host. Returning undefined is deliberate: the ancestor walk stops and writes the
// orphan to root rather than attaching it to a dead container.
const liveMarkerTypeOf = (d: Doc, id: PositionId): string | undefined => {
  const off = d.store.offsetOf(id);
  if (off === null || d.store.isDeleted(id)) return undefined;
  const effective = blockTypeAt(d, off);
  if (effective !== undefined) return effective;
  for (const r of d.store.runsFrom(id)) return r.kind === "marker" && pidEquals(r.id, id) ? r.markerType : undefined;
  return undefined;
};

// Walking UP from `from`, the first ancestor whose type may contain `childType`; "root" if
// none qualifies. This is where orphans go when the replacement content has nothing that can
// hold them — an explicit write to a real place, never a silent strand left for read repair
// to paper over (ADR 025 is the safety net for OLD damage, not a licence to make new damage).
const nearestValidAncestor = (d: Doc, from: PositionId | undefined, childType: string): PositionId | "root" => {
  const seen = new Set<string>();
  let cur = from;
  while (cur !== undefined) {
    const k = `${cur.agent}:${cur.counter}`;
    if (seen.has(k)) break; // a cycle in the record cannot trap the walk
    seen.add(k);
    const t = liveMarkerTypeOf(d, cur);
    if (t === undefined) break;
    if (canContain(t, childType)) return cur;
    let next: PositionId | undefined;
    const off = d.store.offsetOf(cur);
    if (off !== null && !d.store.isDeleted(cur)) {
      const attr = attributesAt(d, off)["parent"];
      next = attr === "root" ? undefined : (attr as PositionId | undefined);
    }
    if (next === undefined) {
      for (const r of d.store.runsFrom(cur)) { if (r.kind === "marker" && pidEquals(r.id, cur)) next = r.parent; break; }
    }
    cur = next;
  }
  return "root";
};

// The ancestor-list-container count a NEW block parented DIRECTLY to `id` would inherit --
// the same "depth" `validateForAppend`'s markdown walk tracks by AST recursion (M2.5 § 4,
// APPEND_MAX_LIST_NESTING above), but computed by walking a LIVE block's real parent chain
// instead of falling out of recursion, so the `--blocks` door (block-input.ts's
// `validateBlocks`) can enforce the identical ceiling against a block that already exists in
// the record -- not just against labels minted within the current write. Counts `id` itself
// (if it is a list/ordered-list) plus every list/ordered-list ancestor above it, walking the
// same effective-parent chain `nearestValidAncestor` does (a `parent` mark override, else the
// run's own field), and stops at root or at a cycle (a cycle in the record cannot trap the
// walk, same guard).
//
// This is what makes the ceiling RECORD-AWARE rather than write-scoped: two successive
// `append --blocks` calls, each individually one level deep, would otherwise be free to stack
// depth the ceiling forbids one append at a time -- the second call's `parent` names a LIVE
// handle, and only a walk through the record's actual structure (not this write's local
// labels) can see that handle is already nested.
export const listDepthOf = (d: Doc, id: PositionId): number => {
  const seen = new Set<string>();
  let cur: PositionId | undefined = id;
  let depth = 0;
  while (cur !== undefined) {
    const k = `${cur.agent}:${cur.counter}`;
    if (seen.has(k)) break;
    seen.add(k);
    const t = liveMarkerTypeOf(d, cur);
    if (t === undefined) break;
    if (t === "list" || t === "ordered-list") depth += 1;
    let next: PositionId | undefined;
    const off = d.store.offsetOf(cur);
    if (off !== null && !d.store.isDeleted(cur)) {
      const attr = attributesAt(d, off)["parent"];
      next = attr === "root" ? undefined : (attr as PositionId | undefined);
    }
    if (next === undefined) {
      for (const r of d.store.runsFrom(cur)) { if (r.kind === "marker" && pidEquals(r.id, cur)) next = r.parent; break; }
    }
    cur = next;
  }
  return depth;
};

export interface Adoption { readonly count: number; readonly hostType: string }

interface MarkSpec { readonly from: number; readonly to: number; readonly type: string; readonly value: unknown }

// THE shared run-emitting loop. `buildAppendOps` (markdown door) and `buildBlocksOps` (structured
// door, below) build the identical shape -- a marker plus optional text, inline spans recorded as
// marks over their final offsets, `lang`/`checked` attrs riding as marks over the marker's own
// position -- and differed only in how the CALLER walks its own input tree to decide block order
// and parenting. Two copies of this loop is exactly the duplication the structured-writes slice
// exists to end (task-3-brief.md): one emitter, two doors.
interface RunEmitter {
  readonly content: Run[];
  readonly markSpecs: MarkSpec[];
  /** The offset the NEXT emitted run will start at. */
  offset(): number;
  /** Advance the running offset without emitting a run -- the image door pushes an island
   *  directly onto `content` (an island is not a marker) and must keep `off` in step. */
  advance(n: number): void;
  /** A marker plus (optionally) its text, recording inline spans against their final offsets.
   *  Returns the marker's id so a container can parent its children to it. */
  emit(
    markerType: string,
    inline: { readonly text: string; readonly spans: readonly { readonly type: string; readonly from: number; readonly to: number; readonly value?: string }[] },
    attrs: Record<string, unknown>,
    parent?: PositionId,
  ): PositionId;
}

const createRunEmitter = (alloc: Allocator, base: number): RunEmitter => {
  const content: Run[] = [];
  const markSpecs: MarkSpec[] = [];
  let off = base;
  return {
    content,
    markSpecs,
    offset: () => off,
    advance: (n) => { off += n; },
    emit(markerType, inline, attrs, parent) {
      const id = alloc.alloc(1)[0]!;
      content.push(parent === undefined ? marker(id, markerType, attrs) : marker(id, markerType, attrs, parent));
      const markerOffset = off;
      off += 1;
      for (const sp of inline.spans) markSpecs.push({ from: off + sp.from, to: off + sp.to, type: sp.type, value: sp.value });
      if (inline.text.length > 0) {
        content.push(text(alloc.alloc(inline.text.length)[0]!, inline.text));
        off += inline.text.length;
      }
      // A fence's language rides as a MARK over the marker's own position, the same mechanism
      // `blockType` and `parent` use -- marker ATTRS are fields on the run, but nothing reads
      // them for `lang` (BlockNode carries no attrs), whereas `attributesAt` is what both the
      // editor's turnInto path and `fromDoc`'s langOf already consult. One spelling, not two.
      if (typeof attrs["lang"] === "string") {
        markSpecs.push({ from: markerOffset, to: markerOffset + 1, type: "lang", value: attrs["lang"] });
      }
      if (typeof attrs["checked"] === "boolean") {
        markSpecs.push({ from: markerOffset, to: markerOffset + 1, type: "checked", value: attrs["checked"] });
      }
      return id;
    },
  };
};

const buildAppendOps = (
  doc: Doc,
  agent: string,
  alloc: Allocator,
  blocks: readonly MdBlock[],
  opts: {
    readonly at?: number; readonly deleteCount?: number; readonly parent?: PositionId;
    readonly unwrapList?: boolean;
    // Children of the block being replaced. They are NOT deleted by the splice (only the
    // container's own position is), so without an explicit re-home they keep pointing at a
    // tombstone — the roadmap defect. Passing them here makes the gesture adopt them.
    readonly adopt?: readonly PositionId[];
  } = {},
): { ops: Op[]; adopted: Adoption | undefined } => {
  const base = opts.at ?? bodyEndOffset(doc);
  const deleteCount = opts.deleteCount ?? 0;
  const emitter = createRunEmitter(alloc, base);

  // Returns the marker it minted plus that marker's type, so the caller can offer the
  // TOP-LEVEL ones as adoption hosts. (Nested markers are never offered: adopting into
  // someone else's sub-list would be a guess about intent.)
  function emitListItem(
    item: MdListItem,
    parent: PositionId | undefined,
  ): { id: PositionId; markerType: string } {
    const attrs = item.checked === undefined ? {} : { checked: item.checked };
    const itemId = emitter.emit("list-item", item.inline, attrs, parent);
    for (const child of item.children) emitBlock(child, itemId);
    return { id: itemId, markerType: "list-item" };
  }

  function emitBlock(b: MdBlock, parent?: PositionId): { id: PositionId; markerType: string } {
    switch (b.kind) {
      case "heading": {
        const t = b.level === 3 ? "heading-3" : b.level === 2 ? "heading-2" : "heading";
        return { id: emitter.emit(t, b.inline, {}, parent), markerType: t };
      }
      case "paragraph": return { id: emitter.emit("paragraph", b.inline, {}, parent), markerType: "paragraph" };
      case "blockquote": return { id: emitter.emit("blockquote", b.inline, {}, parent), markerType: "blockquote" };
      case "code":
        return { id: emitter.emit("code", { text: b.text, spans: [] }, b.lang === undefined ? {} : { lang: b.lang }, parent), markerType: "code" };
      case "image": {
        // A record holds a compact, durable reference; the bytes live beside it under assets/.
        // The surrounding paragraph gives the opaque figure one block position in the editor.
        const paraId = emitter.emit("paragraph", { text: "", spans: [] }, {}, parent);
        const figureId = alloc.alloc(1)[0]!;
        const caption = makeDoc(marker(alloc.alloc(1)[0]!, "paragraph"));
        emitter.content.push(island(figureId, "figure", { asset: b.src, alt: b.alt }, { caption }));
        emitter.advance(1);
        return { id: paraId, markerType: "paragraph" };
      }
      case "list": {
        const listType = b.ordered ? "ordered-list" : "list";
        const listId = emitter.emit(listType, { text: "", spans: [] }, {}, parent);
        for (const item of b.items) emitListItem(item, listId);
        return { id: listId, markerType: listType };
      }
    }
  }

  const listToUnwrap = opts.unwrapList === true ? blocks[0] : undefined;
  if (opts.unwrapList === true && listToUnwrap?.kind !== "list") {
    throw new Error("zettel append: internal list placement mismatch. Nothing was written.");
  }
  const topLevel = listToUnwrap?.kind === "list"
    ? listToUnwrap.items.map((item) => emitListItem(item, opts.parent))
    : blocks.map((b) => emitBlock(b, opts.parent));

  const livenessId = deleteCount > 0 ? alloc.alloc(1)[0]! : undefined;
  const splice = spliceAt(doc, base, deleteCount, emitter.content, undefined, undefined, livenessId);
  // Marks anchor against the POST-splice doc (anchorAt can only resolve offsets that already
  // exist) -- same two-step buildReplyRich uses (build the splice, apply it locally to derive
  // the anchoring doc, then addMark against that), just without a slot path.
  const postDoc = apply(doc, tx({ origin: "append", agent }, splice));
  const markOps: Op[] = emitter.markSpecs.map((m) => addMark(postDoc, m.from, m.to, m.type, alloc.alloc(1)[0]!, m.value));

  // ADOPTION. The children survived the splice (only the old container's own position was
  // deleted), so each gets an explicit `indent` onto a real, live host: the first top-level
  // block just emitted that may contain it, else its nearest valid ancestor. Anchored
  // against postDoc for the same reason markOps are — offsets must already exist.
  const adoptOps: Op[] = [];
  let adopted: Adoption | undefined;
  const orphansToPlace = (opts.adopt ?? []).filter((id) => !postDoc.store.isDeleted(id));
  if (orphansToPlace.length > 0) {
    const childType = liveMarkerTypeOf(postDoc, orphansToPlace[0]!) ?? "paragraph";
    const host = topLevel.find((t) => canContain(t.markerType, childType));
    const target: PositionId | "root" = host?.id ?? nearestValidAncestor(postDoc, opts.parent, childType);
    for (const child of orphansToPlace) adoptOps.push(indent(postDoc, child, target, alloc.alloc(1)[0]!));
    adopted = {
      count: orphansToPlace.length,
      hostType: host?.markerType ?? (target === "root" ? "root" : liveMarkerTypeOf(postDoc, target) ?? "root"),
    };
  }
  return { ops: [splice, ...markOps, ...adoptOps], adopted };
};

// The structured door's own input shape -- structurally identical to `InputBlock`
// (tools/zettel-cli/src/block-input.ts), restated here rather than imported so that this
// package (the lower layer) never depends on zettel-cli (the layer built on top of it).
// `parseBlocks`'s output satisfies this by structure; that is the whole contract.
export interface InputBlockSpec {
  readonly kind: string;
  readonly text: string;
  readonly spans: readonly { readonly type: string; readonly from: number; readonly to: number; readonly value?: string }[];
  /** A label naming this block for a LATER block in the same write's `parent`. Never stored. */
  readonly id?: string;
  /** An earlier label in this same write, or a live block handle (`serializePositionId` form). */
  readonly parent?: string;
  readonly checked?: boolean;
  readonly lang?: string;
}

// THE FOUNDING HEADLINE IS THE TITLE SLOT, NOT A ROW ABOVE IT. A held record is born with one
// empty `heading` marker (custody.ts, row 134) so the browser opens on its headline. An agent's
// first write is a bare append, which lands at the body's end -- AFTER that heading -- so every
// agent-authored record opened with an empty first row above its real title. When the body still
// holds exactly that untouched founding heading (one live block, a `heading`, no live content),
// a bare append takes its place: the marker is removed and the new blocks land at 0. Explicit
// placement (`at`/`parent`) never comes here, and a record with any content is never touched.
const founderHeadlinePlacement = (d: Doc): { readonly at: number; readonly deleteCount: number } | null => {
  const end = bodyEndOffset(d);
  let off = 0;
  let heading: number | null = null;
  for (const r of d.store.runs()) {
    if (r.deleted === true) continue;
    if (off >= end) break;
    if (r.kind === "marker") {
      if (heading !== null || r.markerType !== "heading") return null;
      heading = off;
    } else if (r.kind === "text") {
      if (r.text.length > 0) return null;
    } else return null;
    off += r.kind === "text" ? r.text.length : 1;
  }
  return heading === null ? null : { at: heading, deleteCount: 1 };
};

// `buildAppendOps`'s sibling: same emitter, same single contiguous content run, same mark
// accumulation -- it differs only in taking already-VALIDATED `InputBlockSpec`s (flat, each
// carrying its own optional `parent`) instead of a nested `MdBlock[]` tree to walk. Vocabulary,
// containment, and parent liveness are `validateBlocks`'s job (block-input.ts) and are assumed
// already checked by the time this runs -- this function only resolves a label or handle STRING
// into the actual `PositionId` it names, which validation could not do (it never mints ids).
const buildBlocksOps = (
  doc: Doc,
  agent: string,
  alloc: Allocator,
  blocks: readonly InputBlockSpec[],
  opts: { readonly at?: number; readonly deleteCount?: number; readonly parent?: PositionId } = {},
): { ops: Op[] } => {
  const base = opts.at ?? bodyEndOffset(doc);
  const deleteCount = opts.deleteCount ?? 0;
  const emitter = createRunEmitter(alloc, base);
  // Local label -> minted id, built incrementally as blocks are emitted. A block's `parent` may
  // name a label defined earlier in THIS write (resolved here) or a live handle from BEFORE this
  // write (resolved via parsePositionId — the doc already contains it, so no local lookup applies).
  const labelIds = new Map<string, PositionId>();

  for (const block of blocks) {
    const parent = block.parent === undefined
      ? opts.parent
      : labelIds.get(block.parent) ?? parsePositionId(block.parent);
    const attrs: Record<string, unknown> = {};
    if (block.checked !== undefined) attrs["checked"] = block.checked;
    if (block.lang !== undefined) attrs["lang"] = block.lang;
    const id = emitter.emit(block.kind, { text: block.text, spans: block.spans }, attrs, parent);
    if (block.id !== undefined) labelIds.set(block.id, id);
  }

  const livenessId = deleteCount > 0 ? alloc.alloc(1)[0]! : undefined;
  const splice = spliceAt(doc, base, deleteCount, emitter.content, undefined, undefined, livenessId);
  const postDoc = apply(doc, tx({ origin: "append", agent }, splice));
  const markOps: Op[] = emitter.markSpecs.map((m) => addMark(postDoc, m.from, m.to, m.type, alloc.alloc(1)[0]!, m.value));
  return { ops: [splice, ...markOps] };
};

const markerTypeFor = (b: MdBlock): string | null => {
  switch (b.kind) {
    case "heading": return b.level === 3 ? "heading-3" : b.level === 2 ? "heading-2" : "heading";
    case "paragraph": return "paragraph";
    case "blockquote": return "blockquote";
    case "code": return "code";
    case "image": return null;
    case "list": return null;
  }
};

const appendedMarkerType = (b: MdBlock): string => {
  const direct = markerTypeFor(b);
  if (direct !== null) return direct;
  if (b.kind === "image") return "paragraph";
  if (b.kind === "list") return b.ordered ? "ordered-list" : "list";
  throw new Error(`zettel append: unsupported block kind`);
};

type InlineSpec = {
  readonly text: string;
  readonly spans: readonly { readonly type: string; readonly from: number; readonly to: number; readonly value?: string }[];
};

const inlineForCompatible = (b: MdBlock, markerType: string): InlineSpec | null => {
  if (b.kind === "paragraph" && (markerType === "paragraph" || markerType === "list-item")) return b.inline;
  if (b.kind === "blockquote" && markerType === "blockquote") return b.inline;
  if (b.kind === "heading" && markerTypeFor(b) === markerType) return b.inline;
  if (b.kind === "code" && markerType === "code") return { text: b.text, spans: [] };
  return null;
};

// Markdown parsing is this door's concern (the marginalia package is DOM-free AND tools-free).
// This adapter turns raw Markdown into open ReplyInputBlock values via the real block parser,
// rather than a private split/parseInline flattening -- that flattening was the measured defect: a
// two-item bullet list reached the record as one paragraph with markdown syntax literal.
// It deliberately does NOT validate or refuse: unsupported/nested evidence is carried to the
// canonical builder, where both doors share vocabulary policy and whole-write refusal.
const inlineOf = (i: Inline): Pick<ReplyInputBlock, "text" | "spans"> => ({
  text: i.text,
  spans: i.spans.map((s) => ({ type: s.type, from: s.from, to: s.to, value: s.value })),
});

// Exported for the Markdown-door tests. This function is syntax conversion, not write policy.
export const parseMarkdownToParas = (md: string): ReplyInputBlock[] => {
  const out: ReplyInputBlock[] = [];
  for (const b of parseMarkdown(md)) {
    if (b.kind === "heading") { out.push({ ...inlineOf(b.inline), kind: b.level === 1 ? "heading" : `heading-${b.level}` }); continue; }
    if (b.kind === "image") { out.push({ text: "", spans: [], kind: "image", asset: b.src, alt: b.alt }); continue; }
    if (b.kind === "paragraph") { out.push({ ...inlineOf(b.inline) }); continue; }
    if (b.kind === "blockquote") { out.push({ ...inlineOf(b.inline), kind: "blockquote" }); continue; }
    if (b.kind === "code") { out.push({ text: b.text, spans: [], kind: "code", ...(b.lang === undefined ? {} : { lang: b.lang }) }); continue; }
    if (b.kind === "list") {
      for (const item of b.items) {
        // R-3: flat only, and nested input REFUSES rather than being silently unindented.
        const kind = item.checked !== undefined ? "task-list-item" : b.ordered ? "ordered-list-item" : "list-item";
        out.push({
          ...inlineOf(item.inline), kind,
          ...(item.checked === undefined ? {} : { checked: item.checked }),
          ...(item.children.length === 0 ? {} : { nested: true }),
        });
      }
      continue;
    }
    const unhandled: never = b;
    out.push({ text: "", spans: [], kind: String((unhandled as { kind?: unknown }).kind ?? "unknown") });
  }
  return out;
};

// ONE refusal for "you handed me nothing to write" (rows 80/82). It was thrown as a hardcoded
// literal from TWO layers — here and `tools/zettel-cli/src/append.ts` — and the literal named
// `append` even where the caller had typed another verb. It takes the caller-facing verb instead,
// derived from the door the same way `blockedDeleteRefusal(blocked, door.split("/")[0])` does one
// screen below. A door is `verb` or `verb/variant` (`append/markdown`, `revise/flags`), so the
// segment before the slash is what the user typed.
export const emptyMarkdownRefusal = (door: string): string =>
  `zettel ${door.split("/")[0]!}: empty markdown`;

// `imageMarkdown` -- THE one place image markdown is constructed -- lives in @zettel/marginalia beside
// the asset check it applies, so the browser-bundled reply renderer can build it without importing
// this node-bound module. Re-exported here so every existing caller keeps its import.
export { imageMarkdown };

// The headless collaborative client — now a WIRE ADAPTER over the shared editor core (ADR 017's
// scheduled headless-core slice). The doc/commit/history loop this class used to carry beside the
// DOM mount is gone: it lives once, DOM-free, in `@zettel/editor-core`'s replay `Store`
// (`createStore`), which both this client and the browser newsprint surface (web/main.ts) can drive.
// The Store owns the authoritative doc (by canonical-order replay — the §3 convergence property,
// coincident anchors included), the local-agent History (undo/redo), and the id clock.
//
// What stays here is exactly the wire, which the seam trades in `Transaction` objects for and never
// owned itself (ADR 017: "txn-io (tv:0) stays the client's wire concern"): serialization
// (`txn-io`), the append-only txn-file list + its name-dedup, and the Lamport `seq` that FILLS each
// txn's causal `OrderKey` before it goes to the Store. Every local edit is a Store commit whose
// committed `Transaction` this serializes into a txn file to POST; every remote txn file is decoded
// and handed to `store.applyExternal` under the `seq` its envelope carries. The Store sorts by that
// key and replays — so causal ordering is the caller's responsibility, stated at this boundary, not
// silently absorbed (ADR 017, Pin 4).

// The batch's first counter, parsed from a txn file's `<from>-<to>` range token — the third field of
// the causal `OrderKey` (matches doc-dir.ts's own replay order exactly, which is what keeps the
// Store's derived doc bit-identical to `loadDoc`'s over any history).
const fromCounter = (range: string): number => Number(range.split("-")[0]);

// The wire's canonical transaction form: serialize a txn exactly as a POSTed file (opToPlain +
// canonicalJson) and read it back. The Store applies THIS form for every txn -- local and remote --
// so an author's in-memory edit and a reader's wire edit replay to byte-identical bytes (the model's
// `apply` coalesces runs provenance-sensitively; every replica must apply the same normalization,
// exactly as the pre-Store client did by always re-deriving from its serialized txn files). The
// envelope's range/seq are irrelevant to `apply`, so a placeholder range is fine here. `door`
// is likewise a placeholder: this round trip is never posted or persisted -- `commit()`/
// `commitLocal()` always re-derive a fresh envelope via `writeFile` (with the CALLER's real
// door) before anything reaches the wire, and that later `{...meta, door}` spread overwrites
// whatever this constant leaves behind. Naming it here rather than inlining the string is what
// makes that non-observability an assertion a reader can check, not a fact they have to trust.
const CANONICALIZE_DOOR = "internal/canonicalize";
const canonicalizeTxn = (txn: Transaction): Transaction =>
  txnOf(txnFromJson(txnToJson(envelopeOf(txn, "0", CANONICALIZE_DOOR))));

// Walk the FRESH ids a Transaction allocates under `agent` -- a splice's inserted content
// (recursively through an island run's slots) plus its livenessId, every markOp's own id, and
// an island change's model-declared minted ids.
// Deliberately excludes deleteIds/reviveIds and a markOp's anchor refs (start/end): those name
// EXISTING record positions, not ids this transaction minted, and could legitimately belong to
// `agent` too (e.g. commenting on your own paragraph) -- folding them in would corrupt the
// range below. Mirrors store.ts's `highestCounter` (same island-recursion shape) but walks a
// TRANSACTION's ops, not a replayed Doc, because `commitLocal` (below) receives an
// already-built txn whose ids came from a caller-owned allocator (an editor mount or
// gloss-command's freshAlloc) -- never this Store's own counting allocator. Island facets expose
// a deliberately NARROW minted-id hook here; the broader idsInChange hook also contains old axis
// references and would make the envelope claim counters allocated by earlier transactions.
const ownIdsOf = (doc: Doc, op: Op, agent: string, out: number[]): void => {
  const walkRun = (r: Run): void => {
    if (r.kind === "text") {
      if (r.startId.agent === agent) for (let i = 0; i < r.text.length; i++) out.push(r.startId.counter + i);
      return;
    }
    if (r.id.agent === agent) out.push(r.id.counter);
    if (r.kind === "island") for (const slot of Object.values(r.slots)) for (const rr of slot.store.runs()) walkRun(rr);
  };
  if (op.op === "splice") {
    if (op.livenessId && op.livenessId.agent === agent) out.push(op.livenessId.counter);
    for (const r of op.insert?.content ?? []) walkRun(r);
  } else if (op.op === "mark") {
    if (op.markOp.id.agent === agent) out.push(op.markOp.id.counter);
  } else if (op.op === "island") {
    const run = findIslandAt(doc, op.path, op.islandId)?.island;
    const facet = run === undefined ? undefined : getIslandModel(run.islandType);
    for (const id of facet?.mintedIdsInChange?.(op.change) ?? []) {
      if (id.agent === agent) out.push(id.counter);
    }
  }
};

// The counter RANGE (min..max) a Transaction consumed under `agent`, assuming a monotonic
// counting allocator minted every id in one contiguous run (true of both commitLocal callers
// today) -- exactly the `from`/`used` shape `writeFile` needs to name/stamp the txn file.
const ownRangeOf = (doc: Doc, txn: Transaction, agent: string): { from: number; used: number } => {
  const ids: number[] = [];
  for (const op of txn.ops) ownIdsOf(doc, op, agent, ids);
  if (ids.length === 0) throw new Error("Client.commitLocal: transaction allocated no ids for this agent");
  const from = Math.min(...ids), to = Math.max(...ids);
  return { from, used: to - from + 1 };
};

export type { TextHunk } from "@zettel/text-diff";

export class Client {
  readonly agent: string;
  private store: Store;
  private txns: TxnFile[];
  private seen: Set<string>;
  private clock: number; // Lamport clock: strictly above every seq this client has integrated

  constructor(agent: string, baseJson: string, txns: readonly TxnFile[] = [], onSkip?: SkipSink) {
    this.agent = agent;
    // `exactOptionalPropertyTypes`: an omitted `onSkip` must be an ABSENT key, not a present one
    // holding `undefined` -- StoreOptions.onSkip is `SkipSink | undefined` only in the sense that
    // it may be omitted, never in the sense that `undefined` is a valid value for the key.
    this.store = createStore(deserialize(baseJson),
      onSkip === undefined ? { agent, canonicalizeTxn } : { agent, canonicalizeTxn, onSkip });
    this.txns = [...txns];
    this.seen = new Set(this.txns.map((t) => t.name));
    // `parseAnyTxn`, not `txnFromJson`: a Client is a MATERIALIZER, not a verifier (ADR 023) — it
    // faithfully replays whatever `txns` IT IS HANDED, tv:0 or tv:1 alike, with no
    // liveness/signature/chain-validity check of its own (a `tv:1` envelope's `key`/`grant`/`sig`
    // never reach the Store either way — only `ops`/`meta` do, below). `Client` trusts its
    // caller's `txns` completely, so THE CALLER CARRIES THE OBLIGATION a durable reader
    // (`loadDoc`) enforces internally: hand it door-verified files (a fresh birth/write's own
    // freshly-minted txn) or a fold-filtered set (a signed record's `classifyRecord(...).valid`
    // subset — never the raw directory), not raw untrusted disk contents. The MCP write door does
    // this (`clientFor`, mcp-tools.ts) — it classifies before construction and builds the Client
    // from `valid` alone, so a quarantine-worthy file on disk is excluded, not silently replayed,
    // and the excluded names are surfaced in the tool's own receipt (task-6 review Finding 1,
    // controller Ruling 9) rather than only in `loadDoc`'s. A caller that instead feeds a signed
    // record's WHOLE unfiltered `txns` array back in gets a doc that can diverge from what
    // `loadDoc` computes for the identical files — silently, since this constructor warns nothing
    // — which is exactly the gap Ruling 9 closed at the one caller that had it.
    this.clock = this.txns.reduce((m, t) => Math.max(m, parseAnyTxn(t.json).seq), 0);
    // Existing txns (a resumed session / a corpus handed to the CLI) integrate as EXTERNAL: they
    // replay into the doc but add no local History entry, so `Ctrl+Z` never reaches into edits this
    // session didn't make — matching the pre-Store behaviour (load = replay-all, history empty).
    const entries = this.txns.map((t) => this.entryOf(t));
    if (entries.length > 0) this.store.applyExternal(entries);
  }

  get doc(): Doc { return this.store.getDoc(); }
  digest(): string { return docDigest(this.store.getDoc()); }
  textContent(): string { return materialize(this.store.getDoc()); }
  positionCount(): number { return positionCount(this.store.getDoc()); }
  threads(): Thread[] { return readThreads(this.store.getDoc()); }
  files(): readonly TxnFile[] { return this.txns; }

  // Three passthroughs onto the Store's scrub reads -- newsprint's time-machine scrubber drives
  // a Client, not a Store, and `store` stays `private` on purpose (below): these are exactly the
  // reads the scrubber needs, not the whole Store, so `applyExternal` remains unreachable from the
  // newsprint surface -- ADR 023's "no code outside the Store may place a run" holding by
  // construction rather than only by the grep gate.
  /** The doc as of the first `count` canonical-order transactions -- the scrubber's reading. */
  docAt(count: number): Doc { return this.store.docAt(count); }
  /** One key per logged transaction, canonical order -- the scrub strip's ticks. */
  logKeys(): readonly OrderKey[] { return this.store.logKeys(); }
  /** One transaction by log index -- the hover slip's detail. */
  logTxnAt(index: number): Transaction | null { return this.store.logTxnAt(index); }

  // Decode a txn file into the Store's ExternalEntry: the transaction plus the causal key
  // (seq, agent, from-counter) the Store sorts its replay by.
  private entryOf(f: TxnFile): ExternalEntry {
    // `clearEnvelopeOf`: a Client materializes CLEAR ops. A sealed (tv:2) envelope carries
    // ciphertext, so it refuses by name here rather than arriving as an empty transaction --
    // unsealing happens above this layer, at the host that holds the key.
    const env = clearEnvelopeOf(parseAnyTxn(f.json));
    return { txn: { ops: env.ops, meta: env.meta }, order: { seq: env.seq, agent: env.agent, counter: fromCounter(env.range) }, consumed: rangeEnd(env.range) };
  }

  // Integrate remote txn files (idempotent on name); returns true if anything new landed. New
  // files decode to ExternalEntry[] and drive `store.applyExternal` (which re-derives the doc by
  // canonical replay); the Lamport clock advances past every seq seen so the next LOCAL edit
  // outranks them.
  integrate(files: readonly TxnFile[]): boolean {
    const newEntries: ExternalEntry[] = [];
    for (const f of files) {
      const env = clearEnvelopeOf(parseAnyTxn(f.json));
      if (this.seen.has(f.name)) {
        const at = this.txns.findIndex((known) => known.name === f.name);
        const previous = clearEnvelopeOf(parseAnyTxn(this.txns[at]!.json));
        if (previous.meta.origin !== "sealed" || previous.ops.length !== 0 || env.meta.origin === "sealed"
          || previous.seq !== env.seq || previous.agent !== env.agent || previous.range !== env.range) continue;
        this.txns[at] = f;
      } else {
        this.seen.add(f.name);
        this.txns.push(f);
      }
      this.clock = Math.max(this.clock, env.seq);
      newEntries.push({ txn: { ops: env.ops, meta: env.meta }, order: { seq: env.seq, agent: env.agent, counter: fromCounter(env.range) }, consumed: rangeEnd(env.range) });
    }
    return this.store.applyExternal(newEntries);
  }

  // COUNTER RESERVATION, not content (task-6 review Ruling 11). A caller that excludes a file
  // from replay (a signed record's quarantined landfill, per `clientFor`'s fold-filtered
  // construction, mcp-tools.ts) has decided NOT to apply its ops -- but the file's FILENAME still
  // CLAIMED a counter range, and the allocator law is that the counter ledger is the filenames'
  // range tokens, never the applied subset (doc-dir.ts's `nextCounterFor`, the same law that
  // closed the (julian,376)/(julian,458) reload double-sell there). Left unreserved, a later
  // LOCAL commit under this Client would mint counters starting where the excluded file's own
  // range LEFT OFF from this Client's point of view -- i.e. back inside (or overlapping) a range
  // the excluded file already spent, producing either a silent overlapping PositionId (different
  // filename, same counters) or a same-length filename collision (`writeTxn`'s `wx` EEXIST). This
  // matters because "excluded today" is not "excluded forever": a quarantined grant that a LATER
  // txn's arrival makes chain-valid (the set-based fold, spec §3) turns today's landfill into
  // tomorrow's valid content, and the p2p slice makes exactly that arrival order normal.
  //
  // Fed as EMPTY-ops external entries -- `store.applyExternal`'s per-entry apply is then a true
  // no-op (nothing from the excluded file's actual, untrusted ops ever reaches the doc), while
  // `ExternalEntry.consumed` still advances `nextCounter` past the claimed range exactly as a
  // same-agent integrated batch always has (store.ts:524, the ORIGINAL purpose `consumed` was
  // built for). Never call this with a file you have not decided to exclude -- anything you want
  // APPLIED belongs in the constructor's `txns` or `integrate`, not here.
  //
  // I1 (final-review, Important): the exclusion set this is fed (`clientFor`, mcp-tools.ts) is
  // every file `classifyRecord` rejected -- which includes files rejected because they failed to
  // PARSE (malformed JSON, an unknown tv:1 field, an unsupported `tv`), not only ones that parsed
  // but failed to VERIFY. `parseAnyTxn` unguarded over that set meant a single half-written or
  // hostile file (EXPECTED traffic on a signed record's own admission -- watch/decide.ts:34-37)
  // made every subsequent MCP write throw a raw, unnamed error, where `loadDoc` tolerates the
  // identical file on read (ADR 021's never-brick law). Two-tier fallback below, mirroring
  // `identity-door.ts`'s `nextSeq`:
  //   1. Parse the ENVELOPE (the common case). Reserves the exact range the BODY claims, and its
  //      seq folds into the Lamport clock, same as before this fix.
  //   2. If the envelope will not parse, fall back to the FILENAME's own `<agent>.<range>.json`
  //      claim (`parseTxnFileName`, doc-dir.ts) and reserve THAT range, at seq 0 (an unparseable
  //      body names no trustworthy seq to fold in -- `identity-door.ts`'s `nextSeq` skips it for
  //      the same reason). Sound because a file that cannot parse can never mint under any seat:
  //      it is not `valid` today (classifyRecord rejected it) and never becomes so later (nothing
  //      about a later txn's arrival makes THIS file's bytes parse), so it is permanently
  //      quarantined on every read -- but its FILENAME still spent a range in this record's
  //      shared counter-ledger, and a later local mint under this Client must not land inside it
  //      (a same-length-filename EEXIST at best, a silent overlapping PositionId under a
  //      DIFFERENT filename at worst -- the exact hazard Ruling 11's comment above describes).
  //   3. Only a name that ALSO fails the filename grammar (not even `<agent>.<range>.json`-shaped)
  //      reserves nothing -- there is no range to derive from a name that names no range, and
  //      nothing else in this record's ledger keys off that name either.
  //
  // M3 (final-review): this is also where `reserveCounters` (tier 1: ENVELOPE-keyed) and
  // `nextCounterFor` (doc-dir.ts: always FILENAME-keyed) can disagree -- a file that PARSES but is
  // MISNAMED (its filename's `<agent>` differs from its envelope's own `agent`) still reserves
  // under tier 1, i.e. under the ENVELOPE's agent, while `nextCounterFor` counts it under the
  // FILENAME's agent. Left alone deliberately: it is benign, not a hazard this fix introduces or
  // must close. Ruling 12 (`identity-fold.test.ts`, `txn-door.ts`) makes a name!=envelope file's
  // quarantine PERMANENT and UNHEALABLE -- the fold compares `p.name` to the envelope's own
  // `expectedTxnName`, and no later grant can ever make that comparison pass -- so the file can
  // never co-apply with an overlapping mint born of the disagreement (final-review's
  // ruling-interaction probe (i) walks the full argument). A future change to the quarantine
  // rules should re-examine this split before relying on that argument again.
  reserveCounters(files: readonly TxnFile[]): void {
    if (files.length === 0) return;
    const entries: ExternalEntry[] = [];
    for (const f of files) {
      try {
        const env = parseAnyTxn(f.json);
        this.clock = Math.max(this.clock, env.seq);
        entries.push({
          txn: { ops: [], meta: { agent: env.agent, origin: "reserve" } },
          order: { seq: env.seq, agent: env.agent, counter: fromCounter(env.range) },
          consumed: rangeEnd(env.range),
        });
        continue;
      } catch {
        // The envelope does not parse -- fall through to the filename tier (I1, tier 2 above).
      }
      const named = parseTxnFileName(f.name);
      if (named === null) continue; // no filename claim either (I1, tier 3) -- reserves nothing.
      entries.push({
        txn: { ops: [], meta: { agent: named.agent, origin: "reserve" } },
        order: { seq: 0, agent: named.agent, counter: fromCounter(named.range) },
        consumed: rangeEnd(named.range),
      });
    }
    if (entries.length === 0) return;
    this.store.applyExternal(entries);
  }

  // Produce a local transaction through the Store, serialize the committed `Transaction` into a txn
  // file to POST, and record it on the wire. `time` is the claimed wall-time (epoch ms) — injected
  // so tests stay deterministic. `seq` is the freshest Lamport tick (strictly above everything
  // integrated), assigned before the Store commit and only kept if the commit succeeds.
  // `door` is REQUIRED (Task 6b): every one of this class's public verbs threads its own accurate
  // door name in here rather than this private choke point guessing or defaulting one.
  private commit<T>(
    build: (doc: Doc, alloc: Allocator) => { txn: Transaction; extra: T }, door: string, time?: number,
  ): { file: TxnFile; extra: T } {
    const seq = this.clock + 1;
    // THE LIVENESS STALE-GUARD, at the one seam every door passes through.
    //
    // Wrapping `build` rather than checking after `store.commit` is what makes the refusal
    // WHOLE-WRITE: throwing from inside `build` unwinds before the Store assigns `history`,
    // advances `nextCounter`, or inserts into the log, so a refused write mints nothing, consumes
    // no counters, and leaves this Client byte-identical to before the call. Checking afterwards
    // would mean refusing a transaction that had already been integrated locally.
    //
    // Placed here, not in each verb, for the reason `assertMintable` lives in `writeTxn`: a new
    // door that forgets to check still cannot mint an unwinnable delete. See `liveness-guard.ts`.
    //
    // THIS is `remove`'s refusing choke point (structured-writes slice two, Class B —
    // docs/superpowers/specs/2026-08-19-structured-writes-slice-two-design.md §2/§3):
    // `deleteRange` itself validates nothing, so every `remove` refusal actually fires HERE, at
    // the one seam every door shares, not in a private branch `cmdRemove` kept for itself.
    const { txn, from, used, extra } = this.store.commit(seq, (doc, alloc) => {
      const built = build(doc, alloc);
      const blocked = blockedDeletes(doc, built.txn);
      if (blocked.length > 0) throw new Error(blockedDeleteRefusal(blocked, door.split("/")[0]!));
      return built;
    });
    this.clock = seq;
    return { file: this.writeFile(txn, from, used, seq, door, time), extra };
  }

  // Serialize a committed transaction into a txn file (filename = agent + counter range), record it
  // on the wire, and return it for POSTing. Shared by commit()/undo()/redo(). Does NOT touch the
  // doc — the Store already integrated the transaction; this is pure wire bookkeeping.
  private writeFile(txn: Transaction, from: number, used: number, seq: number, door: string, time?: number): TxnFile {
    const to = from + Math.max(used, 1) - 1;
    const range = rangeToken(from, to);
    const name = `${this.agent}.${range}.json`;
    const json = txnToJson(envelopeOf(txn, range, door, { seq, time }));
    this.seen.add(name);
    this.txns.push({ name, json });
    return { name, json };
  }

  // Collaborative undo is a BROADCAST, not a rewind: the Store inverts the top local edit unit
  // against its stored base, reconciles over live edits, and hands back the inverse as a fresh
  // committed transaction, which this posts to the wire like any other. Returns the file to POST,
  // {barrier} when the unit can't be inverted (an op kind still barriers — skip gracefully), or
  // null when there's nothing to undo. Never throws on a barrier.
  undo(door: string, time?: number): { file: TxnFile } | { barrier: true } | null {
    const seq = this.clock + 1;
    const res = this.store.undo(seq);
    if (res === null) return null;
    if ("barrier" in res) return { barrier: true };
    this.clock = seq;
    return { file: this.writeFile(res.txn, res.from, res.used, seq, door, time) };
  }

  redo(door: string, time?: number): { file: TxnFile } | null {
    const seq = this.clock + 1;
    const res = this.store.redo(seq);
    if (res === null) return null;
    this.clock = seq;
    return { file: this.writeFile(res.txn, res.from, res.used, seq, door, time) };
  }

  insertText(offset: number, s: string, door: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({
      txn: tx({ origin: "insert", agent: this.agent }, spliceAt(doc, offset, 0, [text(alloc.alloc(s.length)[0]!, s)])),
      extra: null,
    }), door, time).file;
  }

  // M1 § G: the append-only prose write path -- the CLI's `zettel append` verb (Task 15) is a
  // thin wrapper over this. Parses `markdown` through `@zettel/markdown`'s block parser (this
  // comment named md-import's until row 77; the import at :17 was always the maintained one), validates it
  // against the shared append grammar above BEFORE any op is minted, then appends every block at
  // doc END in ONE transaction -- ids come from the same seat/allocator/commit seam every other
  // verb here uses, never a hand-forged txn.
  append(markdown: string, door: string, time?: number): TxnFile {
    return this.appendAt(markdown, undefined, undefined, door, time);
  }

  // Named placement for the CLI's structured-write door. `at` and `parent` are resolved from a
  // permanent block handle by the reading layer; this method owns only the ordinary append ops.
  // Keeping bare append as the wrapper preserves its deployed end-of-document meaning.
  appendAt(
    markdown: string, at: number | undefined, parent: PositionId | undefined, door: string, time?: number,
  ): TxnFile {
    refuseTables(markdown); // before parse: the parser would flatten a table into prose
    const blocks = parseMarkdown(markdown);
    if (blocks.length === 0) throw new Error(emptyMarkdownRefusal(door));
    validateForAppend(blocks);
    return this.commit((doc, alloc) => {
      let unwrapList = false;
      if (parent !== undefined) {
        const parentType = liveMarkerTypeOf(doc, parent);
        if (parentType === undefined) {
          throw new Error("zettel append: the requested sibling parent is not live. Nothing was written.");
        }
        const only = blocks.length === 1 ? blocks[0] : undefined;
        unwrapList = only?.kind === "list" &&
          ((parentType === "list" && !only.ordered) || (parentType === "ordered-list" && only.ordered));
        const childTypes = unwrapList && only?.kind === "list"
          ? only.items.map(() => "list-item")
          : blocks.map(appendedMarkerType);
        const incompatible = childTypes.find((childType) => !canContain(parentType, childType));
        if (incompatible !== undefined) {
          throw new Error(
            `zettel append: ${parentType} cannot contain ${incompatible}, so this is not a valid sibling placement. ` +
            "Target a compatible container or a block at another level. Nothing was written.",
          );
        }
      }
      const headline = at === undefined && parent === undefined ? founderHeadlinePlacement(doc) : null;
      return {
        txn: tx(
          { origin: "append", agent: this.agent },
          ...buildAppendOps(doc, this.agent, alloc, blocks, {
            ...(headline ?? (at === undefined ? {} : { at })),
            ...(parent === undefined ? {} : { parent }),
            ...(unwrapList ? { unwrapList: true } : {}),
          }).ops,
        ),
        extra: null,
      };
    }, door, time).file;
  }

  // The structured door's write. `blocks` are already validated (block-input.ts's
  // `validateBlocks`, called by the CLI before this is ever reached) -- this method mints ops
  // and nothing else, sharing `buildAppendOps`'s emitter (`buildBlocksOps`, above) so the two
  // doors cannot drift on how a marker, its text, and its marks land in the record.
  appendBlocks(
    blocks: readonly InputBlockSpec[],
    at: number | undefined,
    parent: PositionId | undefined,
    door: string,
    time?: number,
  ): TxnFile {
    return this.commit((doc, alloc) => {
      const headline = at === undefined && parent === undefined ? founderHeadlinePlacement(doc) : null;
      return {
        txn: tx(
          { origin: "append", agent: this.agent },
          ...buildBlocksOps(doc, this.agent, alloc, blocks, {
            ...(headline ?? (at === undefined ? {} : { at })),
            ...(parent === undefined ? {} : { parent }),
          }).ops,
        ),
        extra: null,
      };
    }, door, time).file;
  }

  appendImage(src: string, alt: string, door: string, time?: number): TxnFile {
    return this.append(imageMarkdown(src, alt), door, time);
  }

  insertImage(
    src: string, alt: string, door: string, at?: number, time?: number,
  ): { file: TxnFile; block: string } {
    const blocks = parseMarkdown(imageMarkdown(src, alt));
    const imageBlock = blocks[0];
    if (blocks.length !== 1 || imageBlock?.kind !== "image") throw new Error("image: could not parse image block");
    const { file, extra } = this.commit((doc, alloc) => {
      const blockId = alloc.alloc(1)[0]!;
      const figureId = alloc.alloc(1)[0]!;
      const caption = makeDoc(marker(alloc.alloc(1)[0]!, "paragraph"));
      return {
        txn: tx(
          { origin: "append", agent: this.agent },
          spliceAt(doc, at ?? bodyEndOffset(doc), 0, [
            marker(blockId, "paragraph"),
            island(figureId, "figure", { asset: imageBlock.src, alt: imageBlock.alt }, { caption }),
          ]),
        ),
        extra: serializePositionId(blockId),
      };
    }, door, time);
    return { file, block: extra };
  }

  // General escape hatch: build any Transaction against the current doc with a fresh allocator
  // (agent-scoped, counter-continuing). Used for edits the convenience verbs don't cover —
  // e.g. inserting a marker with attrs (a board card). One transaction, one claimed time.
  edit(build: (doc: Doc, alloc: Allocator) => Transaction, door: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({ txn: build(doc, alloc), extra: null }), door, time).file;
  }

  // `zettel init`'s birth transaction, verbatim the op init.ts used to hand-roll (Class C move,
  // structured-writes slice two, spec 9 Q3 ruling): one paragraph marker spliced at offset 0 of
  // an otherwise-empty doc. Same origin, same single marker, same caller-claimed time. Routes
  // through `commit` exactly like `edit` does, so the envelope (seq, range token, filename) is
  // unchanged from the `edit`-based path this replaces — verified by char-init's byte-exact
  // replay. Note the replay comparison strips `meta.time` for every verb (init included), so it
  // does NOT pin the literal `meta.time: 0` the spec claims init always writes; that pin is
  // asserted separately, raw off disk pre-normalization, by char-init.test.ts's
  // "init's birth txn claims the literal time 0" test.
  birth(door: string, time?: number): TxnFile {
    return this.commit((doc: Doc, alloc: Allocator) => {
      const id = alloc.alloc(1)[0]!;
      return { txn: tx({ origin: "init", agent: this.agent }, spliceAt(doc, 0, 0, [marker(id, "paragraph")])), extra: null };
    }, door, time).file;
  }

  // Fold an ALREADY-BUILT local transaction into the full doc and the wire (web/main.ts's
  // region editors and record-level gloss creation, whose ids come from a caller-owned
  // allocator, not this Store's own `commit()`-mediated one -- see `ownRangeOf` above for why
  // this can't just be `edit()`). Integrates via the Store's `applyExternal` path (same
  // mechanism a peer's txn uses: log + replay + clock-advance, no History entry) rather than
  // `store.commit()` -- deliberately: a region editor's own mount keeps ITS OWN local
  // undo/redo History (Finding 3, the editing-surface spec's Undo contract), so this txn must
  // not also land in the Store's local History or Cmd-Z would see it twice under two different
  // mechanisms. The clock-advance still happens (via `applyExternal`'s same-agent branch), so a
  // later Store-mediated commit (comment/reply/resolve) never re-mints a counter this txn spent.
  commitLocal(txn: Transaction, door: string, time?: number): TxnFile {
    const seq = this.clock + 1;
    const { from, used } = ownRangeOf(this.doc, txn, this.agent);
    const to = from + used - 1;
    // Canonicalize BEFORE both the log and the wire (mirrors `commit()`/`writeFile`'s own
    // convention -- see canonicalizeTxn's doc comment): applyExternal canonicalizes again
    // internally, which is idempotent, but writeFile must serialize the SAME canon bytes now
    // in the doc, not the raw in-memory txn a region editor/gloss-command handed us.
    const ctxn = canonicalizeTxn(txn);
    this.clock = seq;
    this.store.applyExternal([{ txn: ctxn, order: { seq, agent: this.agent, counter: from }, consumed: to }]);
    // THE ORACLE, not a guard. `commit()` refuses an unwinnable delete before minting it; this
    // path cannot, because it is the live editor's keystroke path and a throw here would abort a
    // keypress and lose what the writer typed -- a worse failure than the one being prevented. So
    // the divergence is DETECTED after integration and ANNOUNCED, never blocked. Read after
    // `applyExternal`, so `this.doc` is the post-write truth rather than a prediction.
    //
    // Fires only when something actually survived, so a listener is a signal and not a heartbeat.
    // A throwing listener must not corrupt a write that already landed: the transaction is
    // integrated and the file is real regardless of what the host does with the news.
    if (this.lostDeleteListener !== undefined) {
      const lost = lostDeletes(this.doc, ctxn);
      if (lost.length > 0) {
        try { this.lostDeleteListener(lost); }
        catch { /* the write stands; a broken notifier must not unwrite it */ }
      }
    }
    return this.writeFile(ctxn, from, used, seq, door, time);
  }

  private lostDeleteListener?: (lost: readonly BlockedDelete[]) => void;

  /**
   * Be told when a local edit's deletes did not take -- the browser's half of the liveness
   * defence. See `commitLocal` above for why this surface announces rather than refuses.
   *
   * Only `commitLocal` reports here. `commit()` has no need: it refuses such a write outright, so
   * by construction nothing survives one that succeeded.
   */
  onLostDeletes(listener: (lost: readonly BlockedDelete[]) => void): void {
    this.lostDeleteListener = listener;
  }

  // Replace a block's text via a minimal character diff. Unchanged spans between edits are left
  // untouched, so their positions and any marks anchored over them survive by name. One
  // transaction, potentially multiple splice ops.
  replaceBlockText(start: number, oldText: string, newText: string, door: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => {
      const ops = textDiffHunks(oldText, newText).map((h) => {
        const content = h.insertText ? [text(alloc.alloc(h.insertText.length)[0]!, h.insertText)] : undefined;
        const livenessId = h.deleteCount > 0 ? alloc.alloc(1)[0]! : undefined;
        return spliceAt(doc, start + h.oldStart, h.deleteCount, content, undefined, undefined, livenessId);
      });
      return { txn: tx({ origin: "edit", agent: this.agent }, ...ops), extra: null };
    }, door, time).file;
  }

  // Build the edit against the exact frozen document the caller read, then commit those named
  // ops to the current Store. Splice ops carry position ids rather than offsets, so concurrent
  // edits around or inside the target survive with their own attribution. Resolving `start`
  // against the live doc here would turn a stale read into a positional write — the defect this
  // door exists to remove.
  replaceTextFromSnapshot(
    snapshot: Doc, start: number, oldText: string, newText: string, door: string, time?: number,
  ): TxnFile {
    return this.commit((_current, alloc) => {
      const ops = textDiffHunks(oldText, newText).map((h) => {
        const content = h.insertText ? [text(alloc.alloc(h.insertText.length)[0]!, h.insertText)] : undefined;
        const livenessId = h.deleteCount > 0 ? alloc.alloc(1)[0]! : undefined;
        return spliceAt(snapshot, start + h.oldStart, h.deleteCount, content, undefined, undefined, livenessId);
      });
      return { txn: tx({ origin: "revise", agent: this.agent }, ...ops), extra: null };
    }, door, time).file;
  }

  replaceBlockInlineMarkdown(
    start: number, end: number, oldText: string, next: InlineSpec, door: string, time?: number,
  ): TxnFile {
    return this.commit((doc, alloc) => {
      const textOps = textDiffHunks(oldText, next.text).map((h) => {
        const content = h.insertText ? [text(alloc.alloc(h.insertText.length)[0]!, h.insertText)] : undefined;
        const livenessId = h.deleteCount > 0 ? alloc.alloc(1)[0]! : undefined;
        return spliceAt(doc, start + h.oldStart, h.deleteCount, content, undefined, undefined, livenessId);
      });
      const retired = retiredSet(doc.markOps);
      const retireOps = doc.markOps
        .filter((m) => includes(APPEND_ALLOWED_MARKS, m.type) && isLiveClaim(m, retired))
        .filter((m) => {
          const from = resolveAnchor(doc, m.start);
          const to = resolveAnchor(doc, m.end);
          return from < end && to > start;
        })
        .map((m) => retireMark(m, alloc.alloc(1)[0]!));
      const postDoc = apply(doc, tx({ origin: "revise", agent: this.agent }, ...textOps, ...retireOps));
      const markOps = next.spans.map((m) => (
        addMark(postDoc, start + m.from, start + m.to, m.type, alloc.alloc(1)[0]!, m.value)
      ));
      return { txn: tx({ origin: "revise", agent: this.agent }, ...textOps, ...retireOps, ...markOps), extra: null };
    }, door, time).file;
  }

  replaceBlockMarkdown(
    markerOffset: number,
    contentStart: number,
    contentEnd: number,
    markerType: string,
    parent: PositionId | undefined,
    oldText: string,
    markdown: string,
    door: string,
    time?: number,
  ): { file: TxnFile; insertedBlocks: number; preservedMarker: boolean; adopted?: Adoption } {
    refuseTables(markdown);
    const blocks = parseMarkdown(markdown);
    if (blocks.length === 0) throw new Error(emptyMarkdownRefusal(door));
    validateForAppend(blocks);

    if (blocks.length === 1) {
      const next = inlineForCompatible(blocks[0]!, markerType);
      if (next !== null) {
        return {
          file: this.replaceBlockInlineMarkdown(contentStart, contentEnd, oldText, next, door, time),
          insertedBlocks: 1,
          preservedMarker: true,
        };
      }
    }

    // ONE CONTAINMENT POLICY, NOT TWO. `append --before/--after` already refuses a child its
    // live parent cannot hold ("not a valid sibling placement", below); the structural revise
    // path never asked, so it minted parentages the reading cannot honour -- a blockquote as
    // the child of a `list`. The RECORD survived that intact; the PROJECTION did the only thing
    // available to it and re-homed the orphan to root, where it reads after the container
    // instead of inside it. The author sees the block they edited jump to the end of the
    // document, under a receipt that says `replaced 1 block with 1 block`.
    //
    // An UNDETERMINED parent type is deliberately NOT refused: that is the dead-ancestor repair
    // case, where adoption to root is the correct and tested answer (revise-adoption.test.ts).
    // Only a LIVE container that cannot hold the replacement is an authoring mistake.
    if (parent !== undefined) {
      const parentType = liveMarkerTypeOf(this.doc, parent);
      if (parentType !== undefined) {
        const incompatible = blocks.map(appendedMarkerType).find((childType) => !canContain(parentType, childType));
        if (incompatible !== undefined) {
          throw new Error(
            `zettel revise: ${parentType} cannot contain ${incompatible}, so this replacement would ` +
            `leave the block outside its container. Pass the block's text on its own to revise it ` +
            `in place, or remove the block and append the replacement where you want it. ` +
            "Nothing was written.",
          );
        }
      }
    }

    // The marker about to be deleted, and the children that would be stranded by it. A
    // container (`list`/`ordered-list`/`list-item`) is an addressable handle, so `revise`
    // can be aimed straight at one — which is exactly how the roadmap record lost its
    // ordered-list and left seven items pointing at a tombstone.
    let adopted: Adoption | undefined;
    const file = this.commit((doc, alloc) => {
      const replacedId = doc.store.positionIdAt(markerOffset);
      const adopt = replacedId === null ? [] : liveChildrenOf(doc, replacedId);
      const built = buildAppendOps(doc, this.agent, alloc, blocks, {
        at: markerOffset,
        deleteCount: contentEnd - markerOffset,
        parent,
        adopt,
      });
      adopted = built.adopted;
      return { txn: tx({ origin: "revise", agent: this.agent }, ...built.ops), extra: null };
    }, door, time).file;

    return {
      file,
      insertedBlocks: visibleBlockCount(blocks),
      preservedMarker: false,
      adopted,
    };
  }

  // THE MARK VERB'S WRITE HALF. Both ops address the MARKER position -- the one place blockType,
  // parent and checked already live -- so a permanent block handle is the whole address and no
  // reading token is involved. Handles never move; only matched writes need a frozen reading.
  setMarkerMark(markerOffset: number, type: string, value: unknown, door: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => {
      const id = alloc.alloc(1)[0]!;
      return {
        txn: tx({ origin: "mark", agent: this.agent },
          addMark(doc, markerOffset, markerOffset + 1, type, id, value)),
        extra: null,
      };
    }, door, time).file;
  }

  // `--set` ON AN OCCUPIED NAME IS RETIRE-THEN-ADD, not a rival claim.
  //
  // Appending a bare `add` competes in the (type, span) register, and that register takes the
  // `pidCompare`-max -- agent NAME first (ids.ts), which carries no time. So a seat whose name
  // sorts below the incumbent's could never change a mark the incumbent had set: not "until they
  // act again", ever, while the CLI printed success. The ordering is deliberate and stays (ADR
  // 012 §(c); recency is not in the data in comparable form, and the timestamps that exist are
  // claimed rather than trusted).
  //
  // ADR 019 is the way through: a `remove` that NAMES an op id retires it unconditionally. A
  // retirement does not compete, so it does not need to outrank. Retire every live claim of this
  // name over the marker, then add your own -- one transaction, so the record never holds the
  // retirements without the claim that justified them.
  //
  // This does NOT make the register temporal. A genuinely concurrent pair still ties on
  // `pidCompare`, which is why the caller must re-read and report who ended up holding the name:
  // an append-only record has no compare-and-swap, and this read-then-write cannot pretend to be
  // one. See cmdMark's receipt.
  //
  // BLESSED AS `mark --set`'s CANONICAL CHOKE POINT (structured-writes slice two, Class B —
  // spec §2/§3: "ops inline in a `Client` method, no named builder" — retire-then-add is the
  // whole policy this method owns). The structural-mark denylist (`blockType`/`parent`,
  // `index.ts:1653-1660`) is deliberately NOT moved in here: the spec's §3 closing paragraph
  // rules it "the one named policy-at-the-door this table does not move" because relocating it
  // would change *browser* behaviour (no browser path calls `replaceMarkerMark` today, so the
  // move is invisible now but the denylist's text names CLI verbs as remedies, which a non-CLI
  // caller should never receive) — "It stays at the door, recorded here as a decision rather
  // than an oversight." Extraction into `packages/*` was deferred by slice two (§2: "blessing
  // in place, not moving") and discharged by row 76, which moved the whole kernel here —
  // blessing intact, behaviour unchanged.
  replaceMarkerMark(
    markerOffset: number, type: string, value: unknown, door: string, time?: number,
  ): { file: TxnFile; retired: readonly string[] } {
    const retiredIds: string[] = [];
    const file = this.commit((doc, alloc) => {
      const already = retiredSet(doc.markOps);
      // Adds AND key-form removes: a live remove is an LWW competitor within the key that can
      // suppress the type outright, so leaving it standing would let it shadow the new claim.
      const incumbents = doc.markOps.filter((op) =>
        isLiveClaim(op, already) && op.type === type &&
        resolveAnchor(doc, op.start) <= markerOffset && markerOffset < resolveAnchor(doc, op.end));
      const ids = alloc.alloc(incumbents.length + 1);
      const ops: Op[] = incumbents.map((op, at) => retireMark(op, ids[at]!));
      ops.push(addMark(doc, markerOffset, markerOffset + 1, type, ids[incumbents.length]!, value));
      retiredIds.push(...incumbents.map((op) => serializePositionId(op.id)));
      return { txn: tx({ origin: "mark", agent: this.agent }, ...ops), extra: null };
    }, door, time).file;
    return { file, retired: retiredIds };
  }

  // ADR 019, RETIREMENT BY NAME: the remove NAMES the op it retires. A key-form remove is an LWW
  // competitor within (type, start, end), which `serialize()`'s canonicalization can order back
  // behind a surviving add -- reviving the mark the author just removed. Naming the target takes
  // the claim out of the competition entirely, which is why unset is read-then-write: it cannot
  // be spelled at all without an identity to name.
  //
  // BLESSED AS `mark --unset`'s CANONICAL CHOKE POINT (structured-writes slice two, Class B —
  // spec §2/§3). This method itself refuses nothing: the four unset refusals (no live claim of
  // the given name/handle, ambiguous name, and the read-before-write that resolves an id to
  // retire in the first place) all live at the door (`index.ts:1685-1707`, incl. the no-live-
  // claim branch at `index.ts:1692-1697`) — by the time this is called, the door has already
  // resolved a real `MarkOp` to retire, so there is nothing left here to validate. Extraction
  // into `packages/*` was deferred by slice two (§2) and discharged by row 76 — blessing intact.
  unsetMarkerMark(target: MarkOp, door: string, time?: number): TxnFile {
    return this.commit((_doc, alloc) => {
      const id = alloc.alloc(1)[0]!;
      return { txn: tx({ origin: "mark", agent: this.agent }, retireMark(target, id)), extra: null };
    }, door, time).file;
  }

  // BLESSED AS THE CANONICAL CHOKE POINT for `remove` (structured-writes slice two, Class B —
  // docs/superpowers/specs/2026-08-19-structured-writes-slice-two-design.md §2/§3: "ops inline
  // in a `Client` method, no named builder"). `deleteRange` itself validates nothing -- the
  // refusal `remove` actually depends on is `commit`'s liveness stale-guard (`blockedDeletes`,
  // this file, ~line 677), which wraps every call here including this one, so silencing THAT
  // guard is what reds `remove`'s gate, not anything in this method's own body. Extraction into
  // `packages/*` was deferred by slice two (§2: movement without a behaviour need is risk
  // without payoff) and discharged by row 76, the slice with the need — blessing intact.
  deleteRange(offset: number, count: number, door: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({
      txn: tx({ origin: "delete", agent: this.agent }, spliceAt(doc, offset, count, undefined, undefined, undefined, alloc.alloc(1)[0]!)),
      extra: null,
    }), door, time).file;
  }

  // The MANY-range sibling of `deleteRange`, and whole-write is the whole reason it exists
  // (row 79). `remove` over N handles used to call `deleteRange` in a loop, minting N
  // transactions, so `commit`'s liveness stale-guard -- the refusal `remove` actually depends on
  // -- fired per transaction: a block that could not win refused AFTER the earlier blocks were
  // already on disk, under a receipt that said "Nothing was written". Measured before the fix:
  // three handles, three transactions; and with the middle one stamped by a higher-sorting seat,
  // exit 1 with "Nothing was written" on stderr and one tombstone written anyway.
  //
  // One transaction means the guard sees every delete together and refuses all or none. Every
  // range resolves against the SAME `doc` inside one `commit` callback, so callers pass offsets
  // from a single materialization and must NOT pre-sort to compensate for shifting -- there is no
  // shifting to compensate for.
  deleteRanges(ranges: readonly { offset: number; count: number }[], door: string, time?: number): TxnFile {
    if (ranges.length === 0) throw new Error("deleteRanges: no ranges");
    return this.commit((doc, alloc) => ({
      txn: tx(
        { origin: "delete", agent: this.agent },
        ...ranges.flatMap(({ offset, count }) =>
          spliceAt(doc, offset, count, undefined, undefined, undefined, alloc.alloc(1)[0]!)),
      ),
      extra: null,
    }), door, time).file;
  }

  comment(from: number, to: number, door: string, time?: number): { file: TxnFile; handle: string } {
    const { file, extra } = this.commit((doc, alloc) => {
      const { txn, handle } = buildComment(doc, this.agent, alloc, from, to);
      return { txn, extra: handle };
    }, door, time);
    return { file, handle: extra };
  }

  // A thread scoped to the record (record-scoped-threads spec §3.2): the same one-line shape as
  // `comment`, minus the range there is deliberately no way to pass.
  recordThread(door: string, time?: number): { file: TxnFile; handle: string } {
    const { file, extra } = this.commit((doc, alloc) => {
      const { txn, handle } = buildRecordThread(doc, this.agent, alloc);
      return { txn, extra: handle };
    }, door, time);
    return { file, handle: extra };
  }

  // THE TAP. One transaction, three acts — see buildQuestionRuling's own doc comment for why the
  // acts cannot simply be three verb calls.
  rule(input: RulingInput, door: string, time?: number): { file: TxnFile; thread: string } {
    const { file, extra } = this.commit((doc, alloc) => {
      const { txn, thread } = buildQuestionRuling(doc, this.agent, alloc, input);
      return { txn, extra: thread };
    }, door, time);
    return { file, thread: extra };
  }

  // SUGGESTED EDITS (docs/superpowers/specs/2026-09-02-suggested-edits-design.md §3): three
  // builders in @zettel/marginalia, wrapped here so the MCP door and the browser writer share one
  // write shape -- the `rule` precedent. `acceptProposal`/`rejectProposal` delete, so both pass
  // through `commit`'s liveness guard and refuse whole-write when the named atoms carry a holder
  // this seat cannot outrank (§3.4). `suggest` never deletes and can never be refused there.
  suggest(from: number, to: number, newText: string, note: string | undefined, door: string, time?: number, conversation?: SuggestionConversation): { file: TxnFile; handle: string; hunks: SuggestionHunk[] } {
    const { file, extra } = this.commit((doc, alloc) => {
      const r = buildSuggestion(doc, this.agent, alloc, from, to, newText, note, conversation);
      return { txn: r.txn, extra: { handle: r.handle, hunks: r.hunks } };
    }, door, time);
    return { file, handle: extra.handle, hunks: extra.hunks };
  }
  acceptProposal(handle: string, door: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({ txn: buildAccept(doc, this.agent, alloc, handle), extra: null }), door, time).file;
  }
  rejectProposal(handle: string, door: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({ txn: buildReject(doc, this.agent, alloc, handle), extra: null }), door, time).file;
  }

  // `seats` is the mentionable set — the caller's knowledge, never fetched here. The browser
  // passes the butler's roster unioned with `seatsInDoc`; the CLI passes `seatsInDoc` alone
  // (it holds no connection and cannot see who is present). An empty set means every `@token`
  // stays plain text, which is exactly what an older three-argument call should do.
  // `replyTo` (structured-writes' reply-branches slice, Task 6): the handle of the reply this
  // turn answers, forwarded verbatim to `buildReplyRich` -- absent (`undefined`) means "top-level,
  // exactly as before this slice." Threaded through both the markdown and blocks forms so every
  // CLI/browser caller of either gets the carrier for free once it starts passing one.
  replyMarkdown(
    handle: string, markdown: string, door: string, time?: number, seats: readonly string[] = [],
    replyTo?: string,
  ): TxnFile {
    const paras = parseMentions(parseMarkdownToParas(markdown), seats);
    return this.replyBlocks(handle, paras, door, time, replyTo);
  }

  replyBlocks(handle: string, blocks: readonly ReplyInputBlock[], door: string, time?: number, replyTo?: string): TxnFile {
    return this.commit((doc, alloc) => ({ txn: buildReplyRich(doc, this.agent, alloc, handle, blocks, replyTo), extra: null }), door, time).file;
  }

  resolve(handle: string, door: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({ txn: buildResolve(doc, this.agent, alloc, handle), extra: null }), door, time).file;
  }

  // D2's "if it is free": a sibling of resolve() using the same setResolved island op with
  // false -- see buildReopen's own doc comment (marginalia/comments.ts) for why this needs
  // nothing more than that.
  reopen(handle: string, door: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({ txn: buildReopen(doc, this.agent, alloc, handle), extra: null }), door, time).file;
  }

  react(thread: string, target: string, emoji: string, value: boolean, door: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({ txn: buildReact(doc, this.agent, alloc, thread, target, emoji, value), extra: null }), door, time).file;
  }

  retractThread(thread: string, door: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({ txn: buildRetractThread(doc, this.agent, alloc, thread), extra: null }), door, time).file;
  }

  // Edit a reply in place. The Markdown and block doors converge on the same structured builder,
  // so either can add or remove an @mention. `buildEditReply` looks the reply's range up itself,
  // from `replyHandle`, at the moment this runs; see its
  // own doc comment for why no range may be threaded through here (ADR 024).
  editReplyMarkdown(
    thread: string, replyHandle: string, markdown: string, door: string, time?: number, seats: readonly string[] = [],
  ): TxnFile {
    const paras = parseMentions(parseMarkdownToParas(markdown), seats);
    return this.editReplyBlocks(thread, replyHandle, paras, door, time);
  }

  editReplyBlocks(
    thread: string, replyHandle: string, blocks: readonly ReplyInputBlock[], door: string, time?: number,
  ): TxnFile {
    return this.commit((doc, alloc) => ({
      txn: buildEditReply(doc, this.agent, alloc, thread, replyHandle, blocks), extra: null,
    }), door, time).file;
  }

  retractReply(thread: string, replyHandle: string, door: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({ txn: buildRetractReply(doc, this.agent, alloc, thread, replyHandle), extra: null }), door, time).file;
  }
}
