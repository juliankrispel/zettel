import { spliceAt, text, marker, tx, positionCount, type Doc, type Allocator, type Transaction } from "@zettel/model";

export type Intent =
  | { kind: "insertText"; text: string; caret: number }
  | { kind: "deleteBackward"; caret: number }
  | { kind: "deleteForward"; caret: number }
  | { kind: "split"; caret: number };

// Pure intent -> transaction planner. The view is itself a CRDT agent: every
// insert mints fresh PositionIds from `alloc`, and every delete mints a fresh
// livenessId (spliceAt throws on a delete without one -- see ops.ts). Returns
// null for anything that can't produce a valid splice (empty insert, caret at
// doc start for backspace, an out-of-range caret) so a stray/racing event
// can't throw; callers treat null as a no-op.
export const planEdit = (doc: Doc, alloc: Allocator, intent: Intent): { txn: Transaction; caretAfter: number } | null => {
  const meta = { origin: "user", agent: alloc.agent } as const;
  const count = positionCount(doc);
  switch (intent.kind) {
    case "insertText": {
      if (intent.text.length === 0) return null;
      if (intent.caret < 0 || intent.caret > count) return null;
      const ids = alloc.alloc(intent.text.length); // reserve N counters; run uses ids[0] as startId
      const run = text(ids[0]!, intent.text);
      return { txn: tx(meta, spliceAt(doc, intent.caret, 0, [run])), caretAfter: intent.caret + intent.text.length };
    }
    case "deleteBackward": {
      if (intent.caret <= 0 || intent.caret > count) return null;
      const lid = alloc.alloc(1)[0]!;
      return { txn: tx(meta, spliceAt(doc, intent.caret - 1, 1, undefined, undefined, undefined, lid)), caretAfter: intent.caret - 1 };
    }
    case "deleteForward": {
      if (intent.caret < 0 || intent.caret >= count) return null;
      const lid = alloc.alloc(1)[0]!;
      return { txn: tx(meta, spliceAt(doc, intent.caret, 1, undefined, undefined, undefined, lid)), caretAfter: intent.caret };
    }
    case "split": {
      if (intent.caret < 0 || intent.caret > count) return null;
      const mid = alloc.alloc(1)[0]!;
      return { txn: tx(meta, spliceAt(doc, intent.caret, 0, [marker(mid, "paragraph")])), caretAfter: intent.caret + 1 };
    }
  }
};

// Maps a beforeinput event's inputType (+ data + the caret offset read from
// Selection) to a planEdit Intent. Unhandled inputTypes (formatting,
// history, drag/drop, etc.) return null -- the call site records that as an
// escape since we don't preventDefault for it.
export const intentOf = (inputType: string, data: string | null, caret: number): Intent | null => {
  switch (inputType) {
    case "insertText":
      return data ? { kind: "insertText", text: data, caret } : null;
    case "deleteContentBackward":
      return { kind: "deleteBackward", caret };
    case "deleteContentForward":
      return { kind: "deleteForward", caret };
    case "insertParagraph":
      return { kind: "split", caret };
    default:
      return null;
  }
};

// Composition (IME) events must not be intercepted mid-composition -- their
// preventDefault would break IME input entirely. Reconciling after
// compositionend is M3.3; for now these are recorded as escapes.
export const isComposition = (inputType: string): boolean =>
  inputType.startsWith("insertComposition") || inputType === "deleteCompositionText";
