import type { Doc } from "@zettel/model";
import { unansweredFor } from "./unanswered.ts";

// THE ONE SENTENCE A DOOR APPENDS — renudge design §2. No push exists (docs/research/); the
// only channel a session ever gets is what the record can tell it the moment it next acts. This
// is that telling: derived, never stored, and silent exactly when nothing is owed (a notice with
// nothing to say would cost the mechanism its only channel at the moment it finally has one).
//
// Built entirely on `unansweredFor` (unanswered.ts) — the SAME record-derived law `read
// --unanswered` already trusts. This file adds no second "owed" rule; it only renders one.

// THE CAP IS LOAD-BEARING, NOT COSMETIC (spec §2). A mention is unbounded prose written by
// another member; this notice carries it into a model's context automatically, on every
// response, until the debt is answered. 120 characters, cut on a word boundary, with `…`
// appended when cut — so the rendered excerpt never exceeds 121 characters including the
// ellipsis. Never assert the exact prose against this function; assert the bound.
const EXCERPT_CAP = 120;

const isHighSurrogate = (ch: string): boolean => ch >= "\uD800" && ch <= "\uDBFF";
const isLowSurrogate = (ch: string): boolean => ch >= "\uDC00" && ch <= "\uDFFF";

const excerptOf = (text: string, cap = EXCERPT_CAP): string => {
  // Whitespace (including every newline a multi-paragraph mention carries) collapses to single
  // spaces BEFORE the cut, so the cut point is always a real word boundary in the flattened
  // prose and the rendered excerpt never carries a raw newline into the notice.
  const flat = text.replace(/\s+/gu, " ").trim();
  if (flat.length <= cap) return flat;
  // `cap` counts UTF-16 CODE UNITS, and a supplementary-plane character (any emoji) is two of
  // them. Slicing at `cap` blind can land between a high and low surrogate, which leaves a lone,
  // unpaired surrogate in the excerpt -- not well-formed UTF-16, and it serializes as a mangled
  // byte sequence into JSON. Back the cut off by one unit when that would happen, so the slice
  // below always lands on a real code-point boundary.
  const cutAt = isHighSurrogate(flat[cap - 1] ?? "") && isLowSurrogate(flat[cap] ?? "") ? cap - 1 : cap;
  const cut = flat.slice(0, cutAt);
  const lastSpace = cut.lastIndexOf(" ");
  // "Cut on a word boundary" describes the normal case; when the window contains no space at
  // all (a single run of 120+ characters with nothing to back up to -- pathological prose, not
  // the common case), this deliberately falls back to the raw code-point-safe cut above rather
  // than refusing or growing the excerpt further.
  const trimmed = (lastSpace > 0 ? cut.slice(0, lastSpace) : cut).trimEnd();
  return `${trimmed}…`;
};

/** The one sentence a door appends, or null when this seat is owed nothing here. */
export const owedNotice = (doc: Doc, seat: string, record: string): string | null => {
  const owed = unansweredFor(doc, seat);
  if (owed.length === 0) return null;
  // THE PICK IS RECORD ORDER, DETERMINISTIC, AND CLAIMS NO RECENCY (spec §2, amended). This
  // used to be labelled "newest:", but "record's own order" and "newest" contradict each other:
  // an anchor low in the document can hold a reply that happened AFTER one anchored higher, so
  // document order cannot honestly claim to be recency. Rather than build a clock (a second
  // "owed" derivation this file is explicitly not allowed to become — no cross-thread causal
  // signal survives into the materialized Doc; `read --unanswered` remains the precise reader
  // for anyone who needs the full picture), the notice drops the claim: it names ONE owed turn
  // as an example, not THE newest. `unansweredFor`'s return order is itself deterministic
  // (readThreads's convergent, CRDT-structural document order), so the same doc and seat always
  // pick the same entry — the last one — across repeated calls.
  const shown = owed[owed.length - 1]!;
  // `<n> unanswered` never changes shape between singular and plural (spec: "1 unanswered" /
  // "2 unanswered") -- only the count differs, so there is no separate plural form to render.
  return `⚠ ${owed.length} unanswered in ${record} — ${shown.lastAuthor}, "${excerptOf(shown.lastText)}" (reply=${shown.lastReply})`;
};
