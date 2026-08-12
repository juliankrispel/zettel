import type { OffsetMapEntry } from "./render.js";

// THE ONE READER. Block text and in-block caret offset both come from here, against the
// SAME `inlines` mapping, so the two reads cannot disagree about what "offset in this block"
// means.
//
// This is not a stylistic preference. Reading text one way and the caret another is how you
// get the half-safe failure: the text lands correctly while the caret teleports, which is
// harder to diagnose than either wholly-right or wholly-wrong. If you need a third thing
// measured in block space, add it HERE rather than walking the DOM again.
//
// Never use el.textContent for either job: it reaches into nested child blocks (an <li>'s
// nested <ul> is a DIFFERENT block whose text is not this one's), while `inlines` lists only
// the inlines this block actually owns.

// A placeholder-object-replacement character standing in for one opaque model position, used
// below for any inline whose DOM node is not itself the text (an island's shell element --
// see PLACEHOLDER_LEN's comment). Matches render.ts's own generic-placeholder text
// (captureInline's `target = inl.kind === "text" ? inl.text : "￼"`).
const OBJECT_REPLACEMENT = "￼";

// render.ts's captureInline records EITHER a Text node (for a `text` run, or the generic
// tracer placeholder for an inline-object with no view facet -- both cases keep
// `node.data`/`len` equal to each other by construction, render.ts:246-247) OR, for an island
// WITH a registered view facet (render.ts:216-242), that island's own rendered shell element
// (e.g. a table island's `<table>`) with `len: 1` -- "ONE opaque inline position, same as a
// live island offset" (render.ts:238). That shell's DOM textContent is the concatenation of
// everything rendered inside it (every cell of the table), which has nothing to do with the
// ONE model position it occupies -- selection.ts already treats this same shell element as
// opaque for exactly this reason (selection.ts:147-157, "Opaque islands are recorded as their
// shell element with len=1").
//
// blockTextOf must therefore NOT read `node.textContent` for an island shell: doing so would
// make this reader's own two halves disagree with each other whenever a block contains an
// island followed by more text -- blockTextOf's output would be longer than blockCaretOffset's
// `len`-based accumulation expects, so an offset this module itself computed for a later
// inline would point past the wrong character in this module's own string. That is the exact
// "text right, caret teleports" failure this module exists to prevent, reintroduced inside a
// single function instead of between two. A Text node is the only node kind whose textContent
// is guaranteed (by render.ts's construction) to equal `len`; anything else contributes
// exactly `len` placeholder characters.
export const blockTextOf = (entry: OffsetMapEntry): string => {
  let out = "";
  for (const inline of entry.inlines) {
    out += inline.node.nodeType === Node.TEXT_NODE
      ? (inline.node.textContent ?? "")
      : OBJECT_REPLACEMENT.repeat(inline.len);
  }
  return out;
};

// The caret's offset within this block's text, or `null` if `node` is not one of this
// block's own inlines. Returning null is a REFUSAL, not a default: a caret in a nested
// child block has no offset in this block, and inventing one is how the teleport happens.
//
// Accumulates `inline.len` (the MODEL length render.ts recorded for that inline), never
// `inline.node.textContent.length` -- see blockTextOf above for why the two can diverge (an
// island shell's textContent reaches into its own rendered interior) and why `len` is the
// one that keeps this function's output aligned with blockTextOf's.
export const blockCaretOffset = (
  entry: OffsetMapEntry,
  node: Node,
  nodeOffset: number,
): number | null => {
  let seen = 0;
  for (const inline of entry.inlines) {
    if (inline.node === node) return seen + nodeOffset;
    seen += inline.len;
  }
  return null;
};
