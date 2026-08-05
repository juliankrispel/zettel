// M3 SCOUT — throwaway prototype. NOT product code.
//
// The heart of the probe: recover an intended `splice` op against the model from
// what happened on the ID-keyed surface. Two mechanisms:
//
//   A. INTENT path (invertIntent): trusted `beforeinput` — insertText,
//      deleteContentBackward/Forward with reliable targetRanges/data. Map the
//      DOM selection to model LIVE offsets via the block-id anchor and build the
//      splice straight from the intent. Used OUTSIDE composition.
//
//   B. RECONCILE path (reconcileBlock): the IME-safe fallback. Do NOT trust the
//      composition beforeinput data. After the DOM mutates, diff the affected
//      block's new text against the model's current block text (common
//      prefix/suffix) and emit the minimal splice for the changed middle. The
//      block-id survives every IME mutation, so we always know WHICH model region
//      to diff even when Gboard rewrites the whole word.

import {
  type Doc, type PositionId, type Run,
  pid, text as textRun, spliceAt, apply, tx, materialize,
} from "@zettel/model";
import { layoutOf, type BlockLayout } from "./dom.js";

// Fresh position ids for inserted content. A real driver draws these from the
// document's agent allocator; here a monotonic counter under a distinct agent
// keeps them globally unique and tombstone-safe.
let imeCounter = 1;
const freshRun = (s: string): Run => textRun(pid("ime", (imeCounter += s.length + 1)), s);

const applySplice = (doc: Doc, op: ReturnType<typeof spliceAt> | null): Doc =>
  op ? apply(doc, tx({ origin: "driver1", agent: "ime" }, op)) : doc;

// ---- A. INTENT path -------------------------------------------------------

export type Intent =
  | { type: "insertText"; blockId: string; caret: number; data: string }
  | { type: "deleteContentBackward"; blockId: string; caret: number }
  | { type: "deleteContentForward"; blockId: string; caret: number }
  | { type: "insertParagraph"; blockId: string; caret: number };

export const invertIntent = (doc: Doc, i: Intent): { doc: Doc; reason: string } => {
  const b = layoutOf(doc).find((x) => x.blockId === i.blockId);
  if (!b) return { doc, reason: `block ${i.blockId} gone; dropped` };

  if (i.type === "insertText") {
    const at = b.textStart + i.caret;
    return { doc: applySplice(doc, spliceAt(doc, at, 0, [freshRun(i.data)])), reason: `insert "${i.data}" @live ${at}` };
  }
  if (i.type === "deleteContentBackward") {
    if (i.caret === 0) {
      // At block start: backspace removes the block delimiter (marker) -> merge.
      if (b.markerOffset < 0) return { doc, reason: "backspace at doc start; noop" };
      return { doc: applySplice(doc, spliceAt(doc, b.markerOffset, 1)), reason: `delete marker @live ${b.markerOffset} (merge)` };
    }
    const at = b.textStart + i.caret - 1;
    return { doc: applySplice(doc, spliceAt(doc, at, 1)), reason: `delete 1 @live ${at}` };
  }
  if (i.type === "deleteContentForward") {
    const at = b.textStart + i.caret;
    return { doc: applySplice(doc, spliceAt(doc, at, 1)), reason: `delete-fwd 1 @live ${at}` };
  }
  // insertParagraph: insert a marker at the caret, splitting the block.
  const at = b.textStart + i.caret;
  const m: Run = { kind: "marker", id: pid("ime", (imeCounter += 1)), markerType: "paragraph", attrs: {} };
  return { doc: applySplice(doc, spliceAt(doc, at, 0, [m])), reason: `split @live ${at}` };
};

// ---- B. RECONCILE path (IME-safe) -----------------------------------------

// Longest common prefix / suffix of two strings, non-overlapping.
const diffMiddle = (a: string, b: string): { p: number; aEnd: number; bEnd: number } => {
  const max = Math.min(a.length, b.length);
  let p = 0;
  while (p < max && a[p] === b[p]) p++;
  let s = 0;
  while (s < max - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return { p, aEnd: a.length - s, bEnd: b.length - s };
};

// Reconcile ONE block: diff the surface's new text for that block against the
// model, apply the minimal splice. Returns the new doc + a description.
export const reconcileBlock = (
  doc: Doc,
  blockId: string,
  newText: string,
): { doc: Doc; reason: string } => {
  const b = layoutOf(doc).find((x) => x.blockId === blockId);
  if (!b) return { doc, reason: `block ${blockId} gone; dropped` };
  if (b.text === newText) return { doc, reason: "no change" };

  const { p, aEnd, bEnd } = diffMiddle(b.text, newText);
  const at = b.textStart + p;          // LIVE offset where the change starts
  const deleteCount = aEnd - p;         // old chars removed
  const inserted = newText.slice(p, bEnd);
  const content = inserted.length ? [freshRun(inserted)] : undefined;
  const op = spliceAt(doc, at, deleteCount, content);
  return {
    doc: applySplice(doc, op),
    reason: `reconcile ${blockId}: -${deleteCount}@${at} +"${inserted}"`,
  };
};

// Whole-surface reconcile: diff every block. (A production driver would only
// reconcile the block(s) touched by the mutation observer / composition range.)
export const reconcileSurface = (
  doc: Doc,
  surfaceBlocks: { blockId: string; text: string }[],
): { doc: Doc; reasons: string[] } => {
  let cur = doc;
  const reasons: string[] = [];
  for (const sb of surfaceBlocks) {
    const r = reconcileBlock(cur, sb.blockId, sb.text);
    cur = r.doc;
    if (r.reason !== "no change") reasons.push(r.reason);
  }
  return { doc: cur, reasons };
};

export const dbg = (doc: Doc) => JSON.stringify(materialize(doc));
