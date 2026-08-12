import { spliceAt, text, type Doc, type Allocator, type Op } from "@zettel/model";
import { textDiffHunks } from "@zettel/text-diff";

// THE INVERTER: DOM text -> model splices. Pure, DOM-free, event-free -- the same
// discipline composition.ts holds, so it is testable without a jsdom fixture.
//
// Outside composition we trust the declared intent (input.ts's intentOf table). INSIDE a
// composition we must not: Android/Gboard's beforeinput is often non-cancelable and its
// data/targetRanges unreliable, so the browser mutates the DOM out from under the model.
// This inverts the NET effect instead -- whatever the block's text became -- which is why
// one read-back point at compositionend covers replacement, autocorrect, and mid-composition
// backspace alike.
//
// Multi-hunk output is deliberate: one splice per hunk leaves unchanged middle spans
// untouched, so their characters keep their authorship. See @zettel/text-diff's banner.
export interface InvertHint {
  readonly rangeStart: number;
  readonly rangeEnd: number;
}

// `hint` is an OPTIONAL seam for a consumer that does not exist yet: EditContext's
// `textupdate` (Driver-2) delivers an authoritative updated range, which would let this skip
// the leftmost-match guess for duplicate characters entirely.
//
// ABSENCE HAS STATED SEMANTICS, not implied ones: absent means DIFF THE WHOLE BLOCK TEXT.
// A present hint narrows the diff to [rangeStart, rangeEnd) within the block's text.
//
// NO PRODUCER EXISTS TODAY. Nothing in this repo passes `hint`; its first real exercise is
// Driver-2's. The gate in invert.test.ts proves the field is wired, not that it is used in
// anger -- do not read that test as coverage of an EditContext integration.
export const invertBlockText = (
  doc: Doc,
  alloc: Allocator,
  contentStart: number,
  modelText: string,
  domText: string,
  hint?: InvertHint,
): Op[] | null => {
  if (modelText === domText) return null;

  // With a hint, diff only the named window and shift the resulting offsets back into the
  // block's own space. Without one, the window IS the whole block.
  const from = hint ? hint.rangeStart : 0;
  const oldSlice = hint ? modelText.slice(hint.rangeStart, hint.rangeEnd) : modelText;
  const newSlice = hint
    ? domText.slice(hint.rangeStart, domText.length - (modelText.length - hint.rangeEnd))
    : domText;

  const hunks = textDiffHunks(oldSlice, newSlice);
  if (hunks.length === 0) return null;

  // Build ops in ASCENDING hunk order (textDiffHunks already emits them ascending by
  // oldStart). This does NOT need to be right-to-left: `spliceAt` resolves every
  // deleteId/insert-after ref against the `doc` ARGUMENT at the moment it is called
  // (see ops.ts's `positionIdAt(doc, ...)` calls inside spliceAt) -- and every call
  // below passes the SAME unchanged `doc` reference, never an accumulating one. So no
  // earlier-constructed op can shift a later op's offsets; there is nothing to shift.
  // Application order doesn't matter either: spliceRuns resolves an insert's `after`
  // by exact id match against retained tombstones (ops.ts's spliceRuns comment: "the
  // outcome is independent of application order"), the same convergence property
  // `container`-split relies on in input.ts (input.ts:135-147), which composes its two
  // `spliceAt` calls against one shared `doc` in ascending offset order. We follow that
  // precedent here rather than the reverse order this file used to reason its way into.
  const ops: Op[] = [];
  for (let i = 0; i < hunks.length; i++) {
    const h = hunks[i]!;
    const at = contentStart + from + h.oldStart;
    const content = h.insertText.length
      ? [text(alloc.alloc(h.insertText.length)[0]!, h.insertText)]
      : undefined;
    // A delete needs a fresh livenessId (ops.ts throws without one); an insert must not
    // consume an allocation it will never use.
    const lid = h.deleteCount > 0 ? alloc.alloc(1)[0]! : undefined;
    ops.push(spliceAt(doc, at, h.deleteCount, content, undefined, undefined, lid));
  }
  return ops;
};
