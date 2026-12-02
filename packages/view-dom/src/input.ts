import { spliceAt, text, marker, tx, positionCount, attributesAt, defaultSchema, type Doc, type Allocator, type Transaction, type PositionId, type Run, type Op, type Schema } from "@zettel/model";
import type { Span } from "./hidden-span.js";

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

export const TOGGLE_MARKS = ["bold", "italic", "underline", "strikethrough", "code"] as const;
export type ToggleMark = (typeof TOGGLE_MARKS)[number];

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
//
// `clock` is the clock the engine will stamp this transaction with when it is committed (the txn
// loop's `nextClock()`). No case reads it now: rich paste, the one trial apply, left for
// `defaultPaste`.
export const planEdit = (
  doc: Doc,
  alloc: Allocator,
  intent: Intent,
  group: string | undefined,
  spans: readonly Span[] | undefined,
  _clock: number,
  schema: Schema = defaultSchema,
): { txn: Transaction; caretAfter: number } | null => {
  const meta = group ? { origin: "user", peer: alloc.peer, undoGroup: group } : { origin: "user", peer: alloc.peer };
  const count = positionCount(doc);
  const { lo, hi } = intent as { lo: number; hi: number };
  if (lo < 0 || hi < lo || hi > count) return null;
  const del = hi - lo;
  // livenessId required iff deleting.
  const lid = del > 0 ? alloc.alloc(1)[0]! : undefined;

  // THE CARVE (hidden-span.ts). `spans` arrives ONLY from a view that hides whole top-level
  // blocks (mount's `showBlock`) AND has found one lying inside this edit's range. Every other
  // caller passes nothing and takes the identical path it always took, down to allocation order
  // -- which is why each case below keeps its original single-splice line untouched rather than
  // routing everything through the carved builder.
  const carved = spans !== undefined;
  // One splice per surviving range, all resolved against the SAME unshifted `doc`: spliceAt
  // reads every deleteId and insert anchor off the doc ARGUMENT, so neither construction order
  // nor application order lets one range shift another's offsets. That is the same property
  // invert.ts relies on for its multi-hunk output, and it is what makes a carved edit a single
  // transaction -- and therefore a single undo unit -- rather than a burst of them.
  //
  // `content` lands at `lo`: where the reader's selection began, which is always a position
  // this view paints. When the leading piece was carved away entirely (the selection started at
  // the hidden region's own boundary) no surviving range begins at `lo`, so the content gets its
  // own zero-delete splice there instead of being folded into one.
  const carvedOps = (content?: Run[]): Op[] => {
    const ops: Op[] = [];
    let pending = lid; // the pre-allocated id goes to the first deleting splice; the rest mint their own
    let placed = content === undefined;
    for (const r of spans!) {
      const takesContent = !placed && r.lo === lo;
      ops.push(spliceAt(doc, r.lo, r.hi - r.lo, takesContent ? content : undefined, undefined, undefined, pending ?? alloc.alloc(1)[0]!));
      if (takesContent) placed = true;
      pending = undefined;
    }
    if (!placed) ops.unshift(spliceAt(doc, lo, 0, content));
    return ops;
  };

  switch (intent.kind) {
    case "replace": {
      if (intent.text.length === 0 && del === 0) return null;
      const content = intent.text.length ? [text(alloc.alloc(intent.text.length)[0]!, intent.text)] : undefined;
      if (carved) {
        const ops = carvedOps(content);
        return ops.length === 0 ? null : { txn: tx(meta, ...ops), caretAfter: lo + intent.text.length };
      }
      return { txn: tx(meta, spliceAt(doc, lo, del, content, undefined, undefined, lid)), caretAfter: lo + intent.text.length };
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
      const content: Run[] = [];
      let inserted = 0; // positions added, = where the caret ends up relative to lo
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
      // Reachable only via a caller that built a paste intent from empty text
      // (intentOf declines to); with nothing to insert and nothing selected there
      // is no edit to make, and spliceAt with neither content nor deletes would be
      // an empty op.
      if (content.length === 0 && del === 0) return null;
      if (carved) {
        const ops = carvedOps(content.length ? content : undefined);
        return ops.length === 0 ? null : { txn: tx(meta, ...ops), caretAfter: lo + inserted };
      }
      return { txn: tx(meta, spliceAt(doc, lo, del, content.length ? content : undefined, undefined, undefined, lid)), caretAfter: lo + inserted };
    }
    case "delete": {
      if (del === 0) return null; // nothing selected and no implied range -> no-op
      if (carved) {
        // Every position the reader could SEE inside their selection is gone; the hidden region
        // between them is untouched. An empty carve means the whole span was hidden, which is
        // not an edit at all -- returning null there refuses the gesture rather than committing
        // an empty transaction (mount's `!plan` arm still preventDefault()s, so the browser
        // cannot write behind the model's back either).
        const ops = carvedOps();
        return ops.length === 0 ? null : { txn: tx(meta, ...ops), caretAfter: lo };
      }
      return { txn: tx(meta, spliceAt(doc, lo, del, undefined, undefined, undefined, lid)), caretAfter: lo };
    }
    case "split": {
      // The plain split: the new block is the schema's text block, at the top level.
      const newMarker = marker(alloc.alloc(1)[0]!, schema.textBlock);
      const ops = carved
        ? carvedOps([newMarker])
        : [spliceAt(doc, lo, del, [newMarker], undefined, undefined, lid)];
      return { txn: tx(meta, ...ops), caretAfter: lo + 1 };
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
// `blockType` is the caret's EFFECTIVE block type, and it is REQUIRED rather than
// defaulted: one inputType already means two different edits depending on where the
// caret is (Enter splits a paragraph, but adds a line to a fence — shape A, M2.5 § 3),
// and a default would let a call site forget to say where it is and get the paragraph
// answer in a code block, silently. That is the failure class of continuing silently, so the
// type system asks the question instead.
export const intentOf = (inputType: string, data: string | null, lo: number, hi: number, blockType: string): Intent | null => {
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
      return blockType === "code" ? { kind: "replace", lo, hi, text: "\n" } : { kind: "split", lo, hi };
    // Shift+Enter. Unsupported everywhere else (it falls through to the refusal below,
    // as it always has); inside a fence it is the same edit as Enter, and refusing it
    // there would be a refusal with nothing behind it.
    case "insertLineBreak":
      return blockType === "code" ? { kind: "replace", lo, hi, text: "\n" } : null;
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

// The single link value covering [lo,hi), or undefined if the range is unlinked or
// spans differing link values (so the prompt only prefills when it's unambiguous).
export const uniformLinkValue = (doc: Doc, lo: number, hi: number): string | undefined => {
  if (hi <= lo) return undefined;
  const first = attributesAt(doc, lo)["link"];
  if (typeof first !== "string") return undefined;
  for (let o = lo + 1; o < hi; o++) if (attributesAt(doc, o)["link"] !== first) return undefined;
  return first;
};

// Composition (IME) events must not be intercepted mid-composition -- their
// preventDefault would break IME input entirely. Reconciling after
// compositionend is M3.3; for now these are recorded as escapes.
export const isComposition = (inputType: string): boolean =>
  inputType.startsWith("insertComposition") || inputType === "deleteCompositionText";
