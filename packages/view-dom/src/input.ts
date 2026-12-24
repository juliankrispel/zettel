import { spliceAt, text, marker, tx, positionCount, positionIdAt, offsetOf, attributesAt, liveLength, ROOT, blockTypeAt, parentAt, indent, setIslandAttr, type Doc, type Allocator, type Transaction, type PositionId, type Run, type MarkerRun, type Schema, type Op } from "@zettel/model";

// AN ISLAND OWNS ITS LINE: no edit planned here puts text, or another block's content, next to an
// island. A line that already holds both is left as it is.

/** The kind of the live run at position `o`; null outside the document. */
export const kindAt = (doc: Doc, o: number): Run["kind"] | null =>
  o < 0 || o >= positionCount(doc) ? null : doc.store.runsFrom(positionIdAt(doc, o))[Symbol.iterator]().next().value?.kind ?? null;

// The offsets of the first and last live markers in [lo, hi); null when it holds none.
const markersIn = (doc: Doc, lo: number, hi: number): { first: number; last: number } | null => {
  let at: number | undefined, first: number | undefined, last = -1;
  if (hi > lo) for (const r of doc.store.runsFrom(positionIdAt(doc, lo))) {
    if (r.deleted === true) continue;
    at ??= offsetOf(doc, r.kind === "text" ? r.startId : r.id)!;
    if (at >= hi) break;
    if (r.kind === "marker" && at >= lo) { first ??= at; last = at; }
    at += liveLength(r);
  }
  return first === undefined ? null : { first, last };
};

/** The marker a delete of `[lo, hi)` keeps, so that it joins nothing to an island: with an island
 *  just after the range and content just before it, the range's last marker ("after"); with an
 *  island just before and content just after, its first ("before"). Null when the delete brings no
 *  island next to content, an empty block's included. */
export const keptMarker = (doc: Doc, lo: number, hi: number): { at: number; island: "after" | "before" } | null => {
  const markers = markersIn(doc, lo, hi);
  if (markers === null) return null;
  const before = kindAt(doc, lo - 1), after = kindAt(doc, hi);
  const content = (k: Run["kind"] | null): boolean => k !== null && k !== "marker";
  if (after === "island" && content(before)) return { at: markers.last, island: "after" };
  if (before === "island" && content(after)) return { at: markers.first, island: "before" };
  return null;
};

const key = (id: PositionId): string => `${id.peer}:${id.counter}`;

// A block's parent and type as the projection reads them: the marks over its marker first.
const parentOf = (doc: Doc, off: number, run: MarkerRun): PositionId | undefined => {
  const p = parentAt(doc, off);
  return p === "root" ? undefined : p ?? run.parent;
};

const markerAt = (doc: Doc, o: number): MarkerRun | undefined => {
  const r = o < 0 || o >= positionCount(doc) ? undefined : doc.store.runsFrom(positionIdAt(doc, o))[Symbol.iterator]().next().value;
  return r?.kind === "marker" ? r : undefined;
};

// Whether `[lo, hi)` is exactly the marker of a block whose own line is empty, the block it holds
// first right after it.
const emptyLineOver = (doc: Doc, lo: number, hi: number): boolean => {
  const host = hi === lo + 1 ? markerAt(doc, lo) : undefined, first = host === undefined ? undefined : markerAt(doc, hi);
  const parent = first === undefined ? undefined : parentOf(doc, hi, first);
  return host !== undefined && parent !== undefined && key(parent) === key(host.id);
};

interface Remade { readonly type: string; readonly attrs: readonly [string, unknown][]; readonly parent: PositionId | number | undefined; readonly children: readonly PositionId[] }

/** A BLOCK STAYS AROUND WHAT IT HOLDS: the blocks a delete of `[lo, hi)` takes the marker of while
 *  blocks they hold stay, each to be made again with its type, attributes and parent, those blocks
 *  moved into it. They go just before the first block that stays (`at`); `parent` is an index
 *  into `blocks` for a parent that is made again too. A block whose definition `dissolves` lets
 *  what it holds go, as a list does. `kept` is a marker the delete keeps. Null when there are none. */
export const remadeAround = (doc: Doc, schema: Schema, lo: number, hi: number, kept: number | undefined): { at: number; blocks: readonly Remade[] } | null => {
  if (hi <= lo || markersIn(doc, lo, hi) === null) return null;
  const taken: { run: MarkerRun; off: number; parent: PositionId | undefined; children: PositionId[]; at?: number }[] = [];
  const index = new Map<string, number>();
  // A block's descendants follow it, so those that stay are the markers right after the delete
  // whose parents are among those taken or their descendants.
  const inside = new Set<string>();
  let at: number | undefined;
  for (const r of doc.store.runsFrom(positionIdAt(doc, lo))) {
    if (r.deleted === true) continue;
    at ??= offsetOf(doc, r.kind === "text" ? r.startId : r.id)!;
    if (r.kind === "marker" && at !== kept) {
      const parent = parentOf(doc, at, r);
      if (at < hi) {
        index.set(key(r.id), taken.length);
        taken.push({ run: r, off: at, parent, children: [] });
        inside.add(key(r.id));
      } else {
        if (parent === undefined || !inside.has(key(parent))) break;
        inside.add(key(r.id));
        const i = index.get(key(parent));
        if (i !== undefined) { taken[i]!.children.push(r.id); taken[i]!.at ??= at; }
      }
    }
    at += liveLength(r);
  }
  // Made again: a block that holds one that stays, or one made again, unless it dissolves.
  const made = taken.map(() => false);
  for (let i = taken.length - 1; i >= 0; i--) {
    const t = taken[i]!;
    const type = blockTypeAt(doc, t.off) ?? t.run.markerType;
    if (schema.block(type)?.dissolves === true || (t.children.length === 0 && !taken.some((c, j) => j > i && made[j] && c.parent !== undefined && key(c.parent) === key(t.run.id)))) continue;
    made[i] = true;
  }
  // Where it goes: before the first block that stays in any block made again, its own or a
  // descendant's.
  let first: number | undefined;
  for (const [i, t] of taken.entries()) if (made[i] && t.at !== undefined) first = Math.min(first ?? t.at, t.at);
  if (first === undefined) return null;
  // A parent made again is named by its place in `blocks`; one taken and not made again stays named,
  // as it does for the blocks it let go.
  const order = taken.flatMap((_, i) => made[i] ? [i] : []);
  const parentFor = (p: PositionId | undefined): PositionId | number | undefined => {
    const i = p === undefined ? undefined : index.get(key(p));
    return i !== undefined && made[i] ? order.indexOf(i) : p;
  };
  const blocks = order.map((i) => {
    const t = taken[i]!, type = blockTypeAt(doc, t.off) ?? t.run.markerType, attrs = attributesAt(doc, t.off);
    return { type, attrs: schema.attrNamesOf(type).filter((n) => Object.hasOwn(attrs, n)).map((n): [string, unknown] => [n, attrs[n]]), parent: parentFor(t.parent), children: t.children };
  });
  return { at: first, blocks };
};

/** Where a delete of exactly the marker at `lo` goes instead when that block's own line is empty and
 *  its first block follows with a line of its own to give: that block's marker, so its text comes up
 *  into the line (Julian 2026-12-23, 'Pull the first paragraph up'). Null otherwise, and for a block
 *  that `dissolves`: then the block goes and what it holds moves out. A first block whose own line is
 *  empty too, a list among them, has no line to give. */
export const pulledUp = (doc: Doc, schema: Schema, lo: number, hi: number): number | null => {
  const host = markerAt(doc, lo);
  if (host === undefined || !emptyLineOver(doc, lo, hi) || schema.block(blockTypeAt(doc, lo) ?? host.markerType)?.dissolves === true) return null;
  return emptyLineOver(doc, hi, hi + 1) ? null : hi;
};

// The ops that make `around`'s blocks again; ids are taken here, after the edit's own content's.
const remake = (doc: Doc, alloc: Allocator, around: { at: number; blocks: readonly Remade[] }): Op[] => {
  const ids = around.blocks.map(() => alloc.alloc(1)[0]!);
  const parent = (p: PositionId | number | undefined): PositionId | undefined => typeof p === "number" ? ids[p] : p;
  return [
    spliceAt(doc, around.at, 0, around.blocks.map((b, i) => marker(ids[i]!, b.type, {}, parent(b.parent)))),
    ...around.blocks.flatMap((b, i) => [
      ...b.attrs.map(([name, value]) => setIslandAttr(ids[i]!, name, value, alloc.alloc(1)[0]!)),
      ...b.children.map((child) => indent(doc, child, ids[i]!, alloc.alloc(1)[0]!)),
    ]),
  ];
};

const markerOf = (doc: Doc, id: PositionId): MarkerRun | undefined => {
  const run = doc.store.runsFrom(id)[Symbol.iterator]().next().value;
  return run?.kind === "marker" ? run : undefined;
};

// The marker of the block holding position `o`, and its offset (`blockAt` names the block of a
// caret, so a marker counts from the position after it).
const blockOf = (doc: Doc, o: number): { run: MarkerRun; off: number } | null => {
  const id = o < 0 ? null : doc.store.blockAt(o + 1);
  const run = id === null ? undefined : markerOf(doc, id);
  return run === undefined ? null : { run, off: offsetOf(doc, id!)! };
};

/** The block that inline content inserted at `lo`, with `[lo, hi)` deleted, needs so as not to land
 *  next to an island: null when it lands beside none, or beside an island that already has
 *  something else on that side. `first` says the block goes before the content (the island is just
 *  before it); else after it, and the island then stands in it. The block is the schema's text
 *  block where the island's line's parent holds one, else that line's own type, under that parent. */
export const lineBeside = (doc: Doc, schema: Schema, lo: number, hi: number): { first: boolean; type: string; parent: PositionId | undefined } | null => {
  const edge = (k: Run["kind"] | null): boolean => k === null || k === "marker";
  const before = kindAt(doc, lo - 1), after = kindAt(doc, hi);
  const island = before === "island" && edge(after) ? lo - 1 : after === "island" && edge(before) ? hi : null;
  const line = island === null ? null : blockOf(doc, island);
  if (island === null || line === null) return null;
  const parent = line.run.parent;
  const parentType = parent === undefined ? ROOT : markerOf(doc, parent)?.markerType ?? ROOT;
  return { first: island === lo - 1, type: schema.canContain(parentType, schema.textBlock) ? schema.textBlock : line.run.markerType, parent };
};

// `build`'s content with the block `lineBeside` names. That block's id is taken before the content's
// when it comes first, as inserted ids must ascend; `shift` is then 1: the caret after the content
// moves one on.
const besideIsland = (doc: Doc, alloc: Allocator, schema: Schema, lo: number, hi: number, build: () => Run[]): { content: Run[]; shift: number } => {
  const line = lineBeside(doc, schema, lo, hi);
  const opened = line?.first ? marker(alloc.alloc(1)[0]!, line.type, {}, line.parent) : undefined;
  const content = build();
  if (line === null || content.length === 0) return { content, shift: 0 };
  return opened ? { content: [opened, ...content], shift: 1 } : { content: [...content, marker(alloc.alloc(1)[0]!, line.type, {}, line.parent)], shift: 0 };
};

// Range-based intent: every intent now carries the model-offset span
// [lo, hi) that the DOM reported as affected (via getTargetRanges(), mapped
// through targetRangeToModel -- see range.ts), instead of a single caret plus
// a direction. A plain keystroke with a collapsed selection is just the
// degenerate case lo === hi; a real selection, a double-click word delete, or
// a triple-click line delete all show up as hi > lo with no inference needed
// on the view's part.
// The split intent is the plain split; what Enter does in a list, a quote or a details is a
// command (default-keys.ts).
// The `paste` intent is plain text, where a newline means a new BLOCK, never a literal "\n"
// inside a text run (the model has no such character; a text run is intra-block by
// construction). `sibling` is the block each further line becomes; unset -> the schema's text
// block at the top level.
export interface SplitSibling { readonly type: string; readonly parent?: PositionId }

export type Intent =
  | { kind: "replace"; lo: number; hi: number; text: string }
  | { kind: "paste"; lo: number; hi: number; text: string; sibling?: SplitSibling }
  | { kind: "delete"; lo: number; hi: number }
  | { kind: "split"; lo: number; hi: number };

// Pure intent -> transaction planner. The view is itself a CRDT peer: every
// insert mints fresh PositionIds from `alloc`, and every delete mints a fresh
// livenessId (spliceAt throws on a delete without one -- see ops.ts). Returns
// null for anything that can't produce a valid splice (empty no-op replace,
// an empty delete range, an out-of-range span) so a stray/racing event can't
// throw; callers treat null as a no-op.
//
// `group`, when given, tags the transaction's undoGroup (coalescing burst
// policy is a later task); omitted it's a single-event undo step, same as
// before.
export const planEdit = (
  doc: Doc,
  alloc: Allocator,
  intent: Intent,
  group: string | undefined,
  schema: Schema,
): { txn: Transaction; caretAfter: number } | null => {
  const meta = group ? { origin: "user", peer: alloc.peer, undoGroup: group } : { origin: "user", peer: alloc.peer };
  const count = positionCount(doc);
  const asked = intent as { lo: number; hi: number };
  if (asked.lo < 0 || asked.hi < asked.lo || asked.hi > count) return null;
  // A delete that would bring an island next to content keeps the marker between them. The edit's
  // own splice is the part on the content's side of it; the part on the island's side is `rest`, a
  // second splice in the same transaction.
  const keep = keptMarker(doc, asked.lo, asked.hi);
  const [lo, hi, restLo, restHi] = keep === null ? [asked.lo, asked.hi, 0, 0]
    : keep.island === "after" ? [asked.lo, keep.at, keep.at + 1, asked.hi] : [keep.at + 1, asked.hi, asked.lo, keep.at];
  const rest = restHi > restLo ? [spliceAt(doc, restLo, restHi - restLo, undefined, undefined, undefined, alloc.alloc(1)[0]!)] : [];
  // Where `lo` lands once `rest` is gone: `rest` lies before it when the island does.
  const base = keep?.island === "before" ? lo - (restHi - restLo) : lo;
  const del = hi - lo;
  // livenessId required iff deleting.
  const lid = del > 0 ? alloc.alloc(1)[0]! : undefined;
  // A delete of just the marker of a block whose own line is empty lets what it holds go: made
  // again, the block would only come back as it was (Julian 2026-12-24, 'Let the callout go'), unless
  // `pulledUp` moved the delete. Typed over, the block stays around what it holds.
  const around = intent.kind === "delete" && emptyLineOver(doc, asked.lo, asked.hi) ? null : remadeAround(doc, schema, asked.lo, asked.hi, keep?.at);
  // The edit's own splice, when it does anything, then `rest`, then the blocks made again around
  // what they hold (after the caret, so it does not move); null when nothing does anything.
  const planned = (content: Run[], caretAfter: number): { txn: Transaction; caretAfter: number } | null =>
    content.length === 0 && del === 0 && rest.length === 0 ? null : {
      txn: tx(meta, ...(content.length === 0 && del === 0 ? [] : [spliceAt(doc, lo, del, content.length ? content : undefined, undefined, undefined, lid)]), ...rest, ...(around === null ? [] : remake(doc, alloc, around))),
      caretAfter,
    };

  switch (intent.kind) {
    case "replace": {
      const { content, shift } = besideIsland(doc, alloc, schema, lo, hi, () => intent.text.length ? [text(alloc.alloc(intent.text.length)[0]!, intent.text)] : []);
      return planned(content, base + shift + intent.text.length);
    }
    case "paste": {
      // ONE splice for the whole paste, however many blocks it spans: the content
      // array is just the run sequence those blocks ARE (text, marker, text, ...),
      // so the entire paste is a single op, a single transaction, and therefore a
      // single undo unit -- undoing a pasted essay must not take one Cmd+Z per line.
      //
      // \r\n and a lone \r are normalized to \n first (Windows and old-Mac
      // clipboards both reach us verbatim), so line splitting is decided in one
      // place rather than three.
      const lines = intent.text.replace(/\r\n?/g, "\n").split("\n");
      let inserted = 0; // positions added, = where the caret ends up relative to lo
      const placed = besideIsland(doc, alloc, schema, lo, hi, () => {
        const content: Run[] = [];
        for (const [i, line] of lines.entries()) {
          if (i > 0) {
            // The block boundary itself. Same shape as split's new marker, and for
            // the same reason -- markerType/parent are FIELDS on the run, not marks.
            const id = alloc.alloc(1)[0]!;
            content.push(intent.sibling
              ? marker(id, intent.sibling.type, {}, intent.sibling.parent)
              : marker(id, schema.textBlock));
            inserted += 1;
          }
          // A blank line contributes its boundary marker and no text run -- an empty
          // block, exactly what two consecutive Enters produce.
          if (line.length > 0) {
            content.push(text(alloc.alloc(line.length)[0]!, line));
            inserted += line.length;
          }
        }
        return content;
      });
      // Empty text (intentOf declines to build one) with nothing selected plans nothing.
      return planned(placed.content, base + placed.shift + inserted);
    }
    case "delete":
      return planned([], base); // nothing selected and no implied range -> no-op
    case "split":
      // The plain split: the new block is the schema's text block, at the top level.
      return planned([marker(alloc.alloc(1)[0]!, schema.textBlock)], base + 1);
  }
};

// Maps a beforeinput event's inputType (+ data + the [lo,hi) model span read
// from getTargetRanges(), or a collapsed lo===hi span from the caret) to a
// planEdit Intent. Unhandled inputTypes (drag/drop, line break, the browser's
// own list/indent commands, anything a future browser invents) return null --
// and the call site CANCELS those, rather than letting the browser's default
// run: an edit we cannot model must not reach the DOM, or the DOM stops being a
// projection of the model. The refusal is reported as a `unsupported-input`
// Skip. This IS the supported-inputType set; anything not listed here is a
// deliberate refusal, not an oversight.
//
// `data` means "the text payload this event carries", which is NOT always the
// event's own `.data` field: for a paste the payload rides on `dataTransfer` and
// `.data` is null (per Input Events Level 2). The call site reads it from
// whichever field the inputType puts it on and passes it here, so this function
// stays what it is -- a pure inputType -> Intent table with no event in it.
// `multiline` says whether the caret's block's definition holds line breaks, and it is REQUIRED
// rather than defaulted: one inputType already means two different edits depending on where the
// caret is (Enter splits a paragraph, but adds a line to a fence),
// and a default would let a call site forget to say where it is and get the paragraph
// answer in a code block, silently. That is the failure class of continuing silently, so the
// type system asks the question instead.
export const intentOf = (inputType: string, data: string | null, lo: number, hi: number, multiline: boolean): Intent | null => {
  switch (inputType) {
    case "insertText":
    case "insertReplacementText":
      return data !== null ? { kind: "replace", lo, hi, text: data } : null;
    // Paste, as its plain text: what lands when no paste handler claims it (mount asks them
    // first). `insertFromPasteAsQuotation` is the same edit. An empty text yields null (a genuine
    // no-op, not an empty transaction).
    case "insertFromPaste":
    case "insertFromPasteAsQuotation":
      return data ? { kind: "paste", lo, hi, text: data } : null;
    // Cut is a delete as far as the model is concerned -- the clipboard write is
    // the `cut` event's own default action, which completes before this
    // beforeinput is dispatched, so preventDefault()ing HERE suppresses only the
    // browser's uncontrolled DOM removal, not the copy. (Proven in real Chromium:
    // ../e2e/paste.e2e.ts reads the clipboard back after a Cmd+X.)
    case "deleteByCut":
    case "deleteContentBackward":
    case "deleteContentForward":
    case "deleteWordBackward":
    case "deleteWordForward":
    case "deleteHardLineBackward":
    case "deleteHardLineForward":
    case "deleteSoftLineBackward":
    case "deleteSoftLineForward":
      return { kind: "delete", lo, hi };
    // Enter. In a fence it is a LINE, not a block boundary: the block holds its own
    // newlines, so splitting here would cut one code block into two. Kept inside the
    // matrix rather than special-cased at the call site, so this table stays the whole
    // truth about what an inputType means.
    case "insertParagraph":
      return multiline ? { kind: "replace", lo, hi, text: "\n" } : { kind: "split", lo, hi };
    // Shift+Enter. Unsupported everywhere else (it falls through to the refusal below,
    // as it always has); inside a fence it is the same edit as Enter, and refusing it
    // there would be a refusal with nothing behind it.
    case "insertLineBreak":
      return multiline ? { kind: "replace", lo, hi, text: "\n" } : null;
    default:
      return null; // unknown/unsupported -> caller bails (counted). Matrix IS the supported set.
  }
};

// True iff EVERY offset in [lo,hi) currently carries `markType` (via
// attributesAt -- the same per-offset winner-op resolution the render/
// reconcile paths already trust). A collapsed span (hi<=lo) is vacuously NOT
// "fully marked" -- there's nothing to toggle, and the mark route bails on
// collapsed selections before ever reaching this helper anyway.
export const rangeFullyMarked = (doc: Doc, lo: number, hi: number, markType: string): boolean => {
  if (hi <= lo) return false;
  for (let o = lo; o < hi; o++) {
    if (attributesAt(doc, o)[markType] !== true) return false;
  }
  return true;
};

// Composition (IME) events must not be intercepted mid-composition -- their
// preventDefault would break IME input entirely. They are recorded as escapes and
// reconciled after compositionend.
export const isComposition = (inputType: string): boolean =>
  inputType.startsWith("insertComposition") || inputType === "deleteCompositionText";
