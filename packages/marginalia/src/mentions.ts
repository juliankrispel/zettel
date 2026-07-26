import type { InlinePara, ReplyMarkSpan } from "./comments.js";

// A mention is a VOID inline object: one position, zero slots, `props.seat` naming the seat
// summoned. Outside the record it travels as one U+FFFC (OBJECT REPLACEMENT CHARACTER) in the
// text plus one entry in `objects` — the convention that keeps text offsets and position
// offsets aligned so mark spans need no special case.
export const MENTION_OBJECT = "mention";
export const MENTION_SENTINEL = "￼";

export interface MentionRef { readonly offset: number; readonly seat: string }

// One rewrite of a paragraph's text: [from, to) becomes `text`. A mention edit replaces the
// `@seat` token with the sentinel and carries a seat; a hygiene edit deletes a user-typed
// sentinel and carries none. Both go through the same offset remap, so the arithmetic that
// matters is exercised by both cases.
interface Edit { readonly from: number; readonly to: number; readonly text: string; readonly seat?: string }

// `@` only triggers at a word boundary — start of paragraph, or after a non-alphanumeric. This
// is what keeps `julian@example.com` an email address rather than a summons.
const isBoundary = (prev: string | undefined): boolean => prev === undefined || !/[\p{L}\p{N}]/u.test(prev);

// Map an OLD offset into the post-edit space. `bias` decides what happens to an offset that
// falls strictly INSIDE a replaced token: a span start clamps to the replacement's start, a
// span end clamps to its end — so a mark that only partially overlapped a token comes out
// covering the whole chip rather than slicing it.
const mapOffset = (o: number, edits: readonly Edit[], bias: "start" | "end"): number => {
  let shift = 0;
  for (const e of edits) {
    if (o <= e.from) break;
    if (o >= e.to) { shift += e.text.length - (e.to - e.from); continue; }
    return bias === "start" ? e.from + shift : e.from + shift + e.text.length;
  }
  return o + shift;
};

const applyEdits = (para: InlinePara, edits: readonly Edit[]): InlinePara => {
  if (edits.length === 0) return para;
  let text = "";
  let cursor = 0;
  const objects: MentionRef[] = [];
  for (const e of edits) {
    text += para.text.slice(cursor, e.from);
    if (e.seat !== undefined) objects.push({ offset: text.length, seat: e.seat });
    text += e.text;
    cursor = e.to;
  }
  text += para.text.slice(cursor);
  const spans: ReplyMarkSpan[] = [];
  for (const sp of para.spans) {
    const from = mapOffset(sp.from, edits, "start");
    const to = mapOffset(sp.to, edits, "end");
    if (to > from) spans.push({ type: sp.type, from, to, value: sp.value });
  }
  return objects.length > 0 ? { text, spans, objects } : { text, spans };
};

// Find every mention token and every stray sentinel in one left-to-right pass. Seats are matched
// by LONGEST literal prefix against the known set — never by a token regex, because a seat is
// whatever row 14 derived (`cc/confident-pasteur-d734d6`, `advisor/claude`), and any grammar we
// invented here would be a second, weaker definition of a seat.
const editsFor = (text: string, byLength: readonly string[]): Edit[] => {
  const edits: Edit[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === MENTION_SENTINEL) { edits.push({ from: i, to: i + 1, text: "" }); continue; }
    if (ch !== "@" || !isBoundary(text[i - 1])) continue;
    const seat = byLength.find((s) => text.startsWith(s, i + 1));
    if (seat === undefined) continue;
    edits.push({ from: i, to: i + 1 + seat.length, text: MENTION_SENTINEL, seat });
    i += seat.length; // the loop's own i++ steps past the last matched char
  }
  return edits;
};

// Turn `@seat` tokens into mention objects, and strip any sentinel the author typed. Runs AFTER
// the markdown pass, so `spans` already exist over the pre-mention text and are remapped here.
// `seats` is a parameter and never fetched: the package cannot see the butler's roster, and the
// caller (browser or CLI) is the one that knows which seats are addressable.
export const parseMentions = (paras: readonly InlinePara[], seats: readonly string[]): InlinePara[] => {
  const byLength = [...new Set(seats)].filter((s) => s.length > 0).sort((a, b) => b.length - a.length);
  return paras.map((p) => applyEdits(p, editsFor(p.text, byLength)));
};
