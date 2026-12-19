import { spliceAt, text, marker, tx, positionCount, positionIdAt, offsetOf, attributesAt, liveLength, ROOT, type Doc, type Allocator, type Transaction, type PositionId, type Run, type MarkerRun, type Schema } from "@zettel/model";

// AN ISLAND OWNS ITS LINE: no edit planned here puts text in a block beside an island. The block
// an island stands in is its line.

// The block whose marker is at `markerOff`: the offset of its first live island (null when it holds
// none), and the offset where it ends, the next block's marker or the document's end.
const lineAt = (doc: Doc, markerOff: number): { island: number | null; end: number } => {
  let at = markerOff, island: number | null = null;
  for (const r of doc.store.runsFrom(positionIdAt(doc, markerOff))) {
    if (r.deleted === true) continue;
    if (r.kind === "marker" && at > markerOff) break;
    if (r.kind === "island") island ??= at;
    at += liveLength(r);
  }
  return { island, end: at };
};

/** The offset of the first live island in the block whose marker is at `markerOff`; null when it
 *  holds none. */
export const islandIn = (doc: Doc, markerOff: number): number | null => lineAt(doc, markerOff).island;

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

// `[lo, hi)` cut back so it joins no island's line to another: a range that reaches an island's
// line from before it ends before that line's marker; one that starts after an island, on its
// line, starts after the marker that ends that line. Either can leave nothing.
const clipAtIslands = (doc: Doc, lo: number, hi: number): { lo: number; hi: number } => {
  const last = hi > lo ? blockOf(doc, hi - 1) : null;
  const ahead = last === null ? null : islandIn(doc, last.off);
  if (last !== null && last.off >= lo && ahead !== null && ahead >= hi) hi = last.off;
  const first = hi > lo ? blockOf(doc, lo - 1) : null;
  const line = first === null ? null : lineAt(doc, first.off);
  if (line !== null && line.island !== null && line.island < lo && line.end < hi) lo = line.end + 1;
  return { lo, hi };
};

// `content`, inserted at `lo` with `[lo, hi)` deleted, given a line of its own when it would land
// beside an island: after the island, a new block before it; before the island, a new block after
// it, which the island then stands in. The new block is the schema's text block where the line's
// parent holds one, else the line's own type, under the same parent.
// `build` makes the content; the new block's id is taken before it when the block comes first, as
// inserted ids must ascend. `shift` is then 1: the caret after the content moves one on.
const besideIsland = (doc: Doc, alloc: Allocator, schema: Schema, lo: number, hi: number, build: () => Run[]): { content: Run[]; shift: number } => {
  const line = blockOf(doc, lo - 1);
  const island = line === null ? null : islandIn(doc, line.off);
  if (line === null || island === null || (island >= lo && island < hi)) return { content: build(), shift: 0 };
  const parent = line.run.parent;
  const parentType = parent === undefined ? ROOT : markerOf(doc, parent)?.markerType ?? ROOT;
  const type = schema.canContain(parentType, schema.textBlock) ? schema.textBlock : line.run.markerType;
  const boundary = (): Run => marker(alloc.alloc(1)[0]!, type, {}, parent);
  if (island < lo) {
    const first = boundary();
    const content = build();
    return content.length === 0 ? { content, shift: 0 } : { content: [first, ...content], shift: 1 };
  }
  const content = build();
  return { content: content.length === 0 ? content : [...content, boundary()], shift: 0 };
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
  const { lo, hi } = clipAtIslands(doc, asked.lo, asked.hi);
  const del = hi - lo;
  // livenessId required iff deleting.
  const lid = del > 0 ? alloc.alloc(1)[0]! : undefined;

  switch (intent.kind) {
    case "replace": {
      if (intent.text.length === 0 && del === 0) return null;
      const { content, shift } = besideIsland(doc, alloc, schema, lo, hi, () => intent.text.length ? [text(alloc.alloc(intent.text.length)[0]!, intent.text)] : []);
      return { txn: tx(meta, spliceAt(doc, lo, del, content.length ? content : undefined, undefined, undefined, lid)), caretAfter: lo + shift + intent.text.length };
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
      // Reachable only via a caller that built a paste intent from empty text
      // (intentOf declines to); with nothing to insert and nothing selected there
      // is no edit to make, and spliceAt with neither content nor deletes would be
      // an empty op.
      if (placed.content.length === 0 && del === 0) return null;
      return { txn: tx(meta, spliceAt(doc, lo, del, placed.content.length ? placed.content : undefined, undefined, undefined, lid)), caretAfter: lo + placed.shift + inserted };
    }
    case "delete": {
      if (del === 0) return null; // nothing selected and no implied range -> no-op
      return { txn: tx(meta, spliceAt(doc, lo, del, undefined, undefined, undefined, lid)), caretAfter: lo };
    }
    case "split": {
      // The plain split: the new block is the schema's text block, at the top level.
      const newMarker = marker(alloc.alloc(1)[0]!, schema.textBlock);
      return { txn: tx(meta, spliceAt(doc, lo, del, [newMarker], undefined, undefined, lid)), caretAfter: lo + 1 };
    }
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
