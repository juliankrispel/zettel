// The sentence around a passage. Spec §4 / board 1PH-0: the head shows the passage with the rest
// of its sentence dimmed around it -- `Glucose production by the liver is` [passage] `in the
// blood.` This is the pure derivation; conversation/mount.ts supplies the materialized doc text
// and the anchor's resolved offsets.
//
// THE UNIT IS THE SENTENCE, not the paragraph and not a fixed window. Left extends from `from` to
// just after the previous terminator (`.`, `!`, `?`, or a newline) or the start of the text;
// right extends from `to` to the next terminator, INCLUSIVE, or the end of the text. Each side is
// capped (`CAP` below) so one pathological, unpunctuated paragraph cannot dump the whole document
// into the head -- the cap always keeps the CAP characters nearest the passage, not an arbitrary
// window, so what a reader sees is still the closest available context.

/** Characters nearest the passage kept when a side has no terminator within reach. */
const CAP = 200;

const isTerminator = (ch: string): boolean =>
  ch === "." || ch === "!" || ch === "?" || ch === "\n";

export interface SentenceContext {
  readonly before: string;
  readonly passage: string;
  readonly after: string;
}

export const sentenceAround = (
  full: string,
  from: number,
  to: number,
): SentenceContext => {
  const passage = full.slice(from, to);

  // Walk left until the char just before `start` is a terminator, or `start` hits 0. Either way
  // `start` lands exactly where "before" should begin.
  let start = from;
  while (start > 0 && !isTerminator(full[start - 1]!)) start--;
  if (from - start > CAP) start = from - CAP;
  const before = full.slice(start, from);

  // Walk right until `end` sits on a terminator (or the end of the text), then include that one
  // character -- "inclusive" is what keeps the trailing "." with the dimmed prose instead of
  // orphaning it at the head of whatever the NEXT sentence turns out to be.
  let end = to;
  while (end < full.length && !isTerminator(full[end]!)) end++;
  if (end < full.length) end++;
  if (end - to > CAP) end = to + CAP;
  const after = full.slice(to, end);

  return { before, passage, after };
};

// The crumb's own segment is a NAME, not a passage. `sentenceAround` above hands the head a
// whole sentence, which is right for the head -- but a thread anchored to a whole BLOCK (what
// `zettel comment <block-handle>` produces, and so what most CLI-written threads carry) makes
// that sentence an entire paragraph. Measured on a real record: a crumb's `textContent` of 253
// characters. The CSS ellipsis truncates it visually so the layout doesn't break, but that is a
// second line of defence for a narrow window, not a substitute for actually naming the place --
// this caps what the crumb is GIVEN, upstream of any CSS.

/** Cap on the crumb's own conversation segment. The full passage still goes in the head. */
const CRUMB_CAP = 60;

const ELLIPSIS = "…";

/**
 * The crumb's label, capped to `cap` characters (default 60). Cuts on a word boundary rather
 * than splitting a word in half; a label already at or under the cap passes through
 * byte-identical (no ellipsis appended -- it was never shortened). A label whose first `cap`
 * characters are one unbroken word (no space to cut on) is hard-cut at `cap`, since a label that
 * offers no boundary doesn't get to dodge the cap.
 */
export const crumbLabelOf = (label: string, cap: number = CRUMB_CAP): string => {
  if (label.length <= cap) return label;
  const slice = label.slice(0, cap);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace > 0 ? slice.slice(0, lastSpace) : slice;
  return `${cut.trimEnd()}${ELLIPSIS}`;
};
