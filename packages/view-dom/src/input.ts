import { spliceAt, text, marker, tx, positionCount, addMark, removeMark, attributesAt, turnInto, indent, type Doc, type Allocator, type Transaction, type PositionId } from "@zettel/model";

// Range-based intent: every intent now carries the model-offset span
// [lo, hi) that the DOM reported as affected (via getTargetRanges(), mapped
// through targetRangeToModel -- see range.ts), instead of a single caret plus
// a direction. A plain keystroke with a collapsed selection is just the
// degenerate case lo === hi; a real selection, a double-click word delete, or
// a triple-click line delete all show up as hi > lo with no inference needed
// on the view's part.
// The split intent is context-aware (Task 2 of the m3.1c-list-input slice):
// `intentOf` itself has no `doc` to consult, so it always produces the bare
// `{kind:"split", lo, hi}` shape (see below) -- the caller (mount.ts's
// onInput, which HAS the doc via blockInfo) augments it with `sibling`/
// `emptyExit` BEFORE handing it to planEdit, reading the CURRENT block's
// context at split time. Both fields are optional and mutually exclusive:
//  - `sibling` set: the current block is a NON-empty list-item -- planEdit
//    inserts a new marker of `sibling.type` parented under `sibling.parent`
//    (a same-type sibling; today always {type:"list-item", parent:<the
//    list's marker id>}, but left general rather than a boolean so a future
//    nested-list-type could reuse this without changing the shape again).
//  - `emptyExit` set: the current block is an EMPTY list-item -- planEdit
//    does NOT insert a marker at all; instead it turns `emptyExit.markerId`
//    itself into a root paragraph (turnInto + indent), exiting the list.
//  - neither set: the existing, unchanged behavior -- a plain
//    `marker(newId, "paragraph")` split (paragraph, heading, or any other
//    non-list block; also intentOf's own bare-split output before mount.ts
//    ever inspects it, and every pre-existing input.test.ts split fixture).
export type Intent =
  | { kind: "replace"; lo: number; hi: number; text: string }
  | { kind: "delete"; lo: number; hi: number }
  | { kind: "split"; lo: number; hi: number; sibling?: { type: string; parent: PositionId }; emptyExit?: { markerId: PositionId } }
  | { kind: "mark"; markType: "bold" | "italic" | "link"; action: "add" | "remove"; lo: number; hi: number; value?: string };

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
export const planEdit = (
  doc: Doc,
  alloc: Allocator,
  intent: Intent,
  group?: string,
): { txn: Transaction; caretAfter: number; selAfter?: { lo: number; hi: number } } | null => {
  const meta = group ? { origin: "user", agent: alloc.agent, undoGroup: group } : { origin: "user", agent: alloc.agent };
  const count = positionCount(doc);
  const { lo, hi } = intent as { lo: number; hi: number };
  if (lo < 0 || hi < lo || hi > count) return null;
  const del = hi - lo;
  // livenessId required iff deleting -- the mark branch never splices, so it
  // must not consume an allocation for an id it will never use.
  const lid = del > 0 && intent.kind !== "mark" ? alloc.alloc(1)[0]! : undefined;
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
    case "split": {
      if (intent.emptyExit) {
        // Empty list-item -> EXIT the list: the item's OWN marker becomes a
        // root paragraph (no new marker inserted, nothing spliced) -- caret
        // stays put at `lo` (the marker's content boundary hasn't moved).
        // Two mark ops, one tx: still a single undo unit.
        const { markerId } = intent.emptyExit;
        return {
          txn: tx(
            meta,
            turnInto(doc, markerId, "paragraph", alloc.alloc(1)[0]!),
            indent(doc, markerId, "root", alloc.alloc(1)[0]!),
          ),
          caretAfter: lo,
        };
      }
      // Non-empty list-item -> a new SAME-TYPE sibling marker (fields, not
      // marks -- segment.ts reads markerType/parent straight off the run);
      // any other block (no `sibling`, incl. intentOf's bare split output)
      // -> the original, unchanged plain-paragraph split.
      const newMarker = intent.sibling
        ? marker(alloc.alloc(1)[0]!, intent.sibling.type, {}, intent.sibling.parent)
        : marker(alloc.alloc(1)[0]!, "paragraph");
      return { txn: tx(meta, spliceAt(doc, lo, del, [newMarker], undefined, undefined, lid)), caretAfter: lo + 1 };
    }
    case "mark": {
      if (del === 0) return null; // collapsed selection -> no-op, caller bails
      const id = alloc.alloc(1)[0]!;
      const change = intent.action === "add"
        ? addMark(doc, lo, hi, intent.markType, id, intent.value)
        : removeMark(doc, lo, hi, intent.markType, id);
      // A mark op restores the RANGE it was applied to, not a collapsed
      // caret -- caretAfter is unused by the mark call site but kept
      // populated (as hi, the range's end) so the field stays meaningful if
      // any future caller reads it without checking selAfter first.
      return { txn: tx(meta, change), caretAfter: hi, selAfter: { lo, hi } };
    }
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

// Maps a formatBold/formatItalic gesture (beforeinput inputType OR a
// synthesized "keydown:b"/"keydown:i" from mount's Ctrl/Cmd+B/I handler) to a
// mark Intent. Unlike intentOf, this needs `doc` to decide add vs remove:
// action is "remove" iff the WHOLE [lo,hi) range is already that mark,
// otherwise "add" (make the whole range that mark). A collapsed selection
// has nothing to toggle -> null, same bail contract as intentOf.
export const markIntentOf = (
  doc: Doc,
  markType: "bold" | "italic",
  lo: number,
  hi: number,
): Extract<Intent, { kind: "mark" }> | null => {
  if (lo === hi) return null;
  const action = rangeFullyMarked(doc, lo, hi, markType) ? "remove" : "add";
  return { kind: "mark", markType, action, lo, hi };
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
