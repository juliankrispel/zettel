import { spliceAt, text, marker, tx, positionCount, type Doc, type Allocator, type Transaction } from "@zettel/model";

// Range-based intent: every intent now carries the model-offset span
// [lo, hi) that the DOM reported as affected (via getTargetRanges(), mapped
// through targetRangeToModel -- see range.ts), instead of a single caret plus
// a direction. A plain keystroke with a collapsed selection is just the
// degenerate case lo === hi; a real selection, a double-click word delete, or
// a triple-click line delete all show up as hi > lo with no inference needed
// on the view's part.
export type Intent =
  | { kind: "replace"; lo: number; hi: number; text: string }
  | { kind: "delete"; lo: number; hi: number }
  | { kind: "split"; lo: number; hi: number };

// Pure intent -> transaction planner. The view is itself a CRDT agent: every
// insert mints fresh PositionIds from `alloc`, and every delete mints a fresh
// livenessId (spliceAt throws on a delete without one -- see ops.ts). Returns
// null for anything that can't produce a valid splice (empty no-op replace,
// an empty delete range, an out-of-range span) so a stray/racing event can't
// throw; callers treat null as a no-op.
//
// `group`, when given, tags the transaction's undoGroup (coalescing burst
// policy is a later task); omitted it's a single-event undo step, same as
// before.
export const planEdit = (doc: Doc, alloc: Allocator, intent: Intent, group?: string): { txn: Transaction; caretAfter: number } | null => {
  const meta = group ? { origin: "user", agent: alloc.agent, undoGroup: group } : { origin: "user", agent: alloc.agent };
  const count = positionCount(doc);
  const { lo, hi } = intent as { lo: number; hi: number };
  if (lo < 0 || hi < lo || hi > count) return null;
  const del = hi - lo;
  const lid = del > 0 ? alloc.alloc(1)[0]! : undefined; // livenessId required iff deleting
  switch (intent.kind) {
    case "replace": {
      if (intent.text.length === 0 && del === 0) return null;
      const content = intent.text.length ? [text(alloc.alloc(intent.text.length)[0]!, intent.text)] : undefined;
      return { txn: tx(meta, spliceAt(doc, lo, del, content, undefined, undefined, lid)), caretAfter: lo + intent.text.length };
    }
    case "delete": {
      if (del === 0) return null; // nothing selected and no implied range -> no-op
      return { txn: tx(meta, spliceAt(doc, lo, del, undefined, undefined, undefined, lid)), caretAfter: lo };
    }
    case "split":
      return { txn: tx(meta, spliceAt(doc, lo, del, [marker(alloc.alloc(1)[0]!, "paragraph")], undefined, undefined, lid)), caretAfter: lo + 1 };
  }
};

// Maps a beforeinput event's inputType (+ data + the [lo,hi) model span read
// from getTargetRanges(), or a collapsed lo===hi span from the caret) to a
// planEdit Intent. Unhandled inputTypes (formatting, history, drag/drop,
// etc.) return null -- the call site records that as an escape since we
// don't preventDefault for it. This IS the supported-inputType set; anything
// not listed here is a deliberate bail, not an oversight.
export const intentOf = (inputType: string, data: string | null, lo: number, hi: number): Intent | null => {
  switch (inputType) {
    case "insertText":
    case "insertReplacementText":
      return data !== null ? { kind: "replace", lo, hi, text: data } : null;
    case "deleteContentBackward":
    case "deleteContentForward":
    case "deleteWordBackward":
    case "deleteWordForward":
    case "deleteHardLineBackward":
    case "deleteHardLineForward":
    case "deleteSoftLineBackward":
    case "deleteSoftLineForward":
      return { kind: "delete", lo, hi };
    case "insertParagraph":
      return { kind: "split", lo, hi };
    default:
      return null; // unknown/unsupported -> caller bails (counted). Matrix IS the supported set.
  }
};

// Composition (IME) events must not be intercepted mid-composition -- their
// preventDefault would break IME input entirely. Reconciling after
// compositionend is M3.3; for now these are recorded as escapes.
export const isComposition = (inputType: string): boolean =>
  inputType.startsWith("insertComposition") || inputType === "deleteCompositionText";
