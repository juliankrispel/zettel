// WHAT ⌘P FINDS, AND IN WHAT ORDER. No DOM, no fetch, no editor -- the ranking is the whole
// design decision (board "Quick find — ⌘P, three directions", direction B), and a decision that
// can only be observed by rendering it is one nobody writes a test for.
//
// EVERY KIND IN ONE LIST, NO TABS. A tab makes a reader choose what they are looking for before
// they have looked, which is the same objection that took tabs out of the sidebar's outline. So
// the kinds compete in one order, and the ordering has to be defensible rather than felt.
//
// THE CLAIM THE ORDER MAKES: a passage in the record you are reading beats a record you last
// opened in June. That is `HERE` below, and it is the largest term after the match itself --
// because the person pressing ⌘P has usually just read the thing they are looking for.

/**
 * Records are the host's; passages and conversations live inside one. An ACT is neither: it is a
 * verb this app can do, and it is in the list because "what can I do here" and "where was that
 * paragraph" are the same question asked of the same key (row 127 carries the rest of that
 * argument).
 *
 * `"staff"` AND `"place"` STOOD HERE UNTIL 2026-09-28 (board row 180). A staff row addressed an
 * agent seat that had written in the record, and the one place row was the Staff page itself; both
 * led to `#staff`, which retired with the in-app runner. Neither had another instance, so the kinds
 * went with their rows rather than waiting for a producer that will not arrive.
 */
export type FindKind = "record" | "passage" | "conversation" | "act";

export interface FindCandidate {
  readonly kind: FindKind;
  /** What `Enter` addresses: a record name, a block handle, a thread handle, or a seat. */
  readonly key: string;
  /** The row's own words -- what is matched, and what is printed first. */
  readonly text: string;
  /** The muted second line: where it lives, who said it, when. */
  readonly where: string;
  /**
   * The record this row lives in, as a name rather than as prose.
   *
   * SEPARATE FROM `where` ON PURPOSE. `where` is a sentence for a reader ("Insulin · archivist"),
   * and counting distinct sentences counted the same record twice the moment an author's name
   * joined one. The count line is a claim about reach; it has to count the thing it names.
   */
  readonly record?: string;
  /** Does this belong to the record being read right now? */
  readonly here: boolean;
  /** A conversation whose last turn names this seat. */
  readonly owed?: boolean;
  /**
   * A record somebody has put away.
   *
   * FOUND BY NAME, NEVER OFFERED UNASKED (row 129). Archiving is about attention: an archived
   * record leaves the default list — the one the finder shows before you have typed anything —
   * and stays reachable the moment you type its name, marked so you know where you are going.
   */
  readonly archived?: boolean;
  /**
   * This candidate's place in its own kind's natural order -- records by activity, passages in
   * document order. Only ever breaks ties, and only within 50 points, so it can never outrank a
   * better match.
   */
  readonly order?: number;
}

export interface FindRow extends FindCandidate {
  /** Where the query matched, so the view can mark those letters and nothing else. */
  readonly at: number;
  readonly length: number;
  readonly score: number;
}

// A match at the start of a word is what a person means by "type the first letters of it". A match
// inside a word is still a match -- "half" in "behalf" -- but it is not what they were reaching for.
const WORD_START = 400;
const ANYWHERE = 200;
// The record being read. Large, deliberately: the passage you just read beats a record you have
// not opened since June, which is the whole claim of one ranked list.
const HERE = 300;
// A conversation waiting on this seat. Smaller than HERE: it nudges within a record, it does not
// drag another record's obligation over the passage in front of you.
const OWED = 100;
// Tie-breaks only. When two rows match equally well in the same place, a whole record is a
// coarser, safer landing than a single paragraph.
// An ACT is a verb (row 127): it makes something rather than going somewhere. Weighted below
// every noun, because a person typing a word is far more often looking for a thing they have than
// asking to make a new one — and it never carries `here`.
const KIND: Record<FindKind, number> = { record: 8, conversation: 6, passage: 4, act: 1 };

const wordStart = (text: string, at: number): boolean =>
  at === 0 || !/[\p{L}\p{M}\p{N}]/u.test(text[at - 1] ?? "");

/**
 * The rows for a query, best first.
 *
 * AN EMPTY QUERY IS NOT AN EMPTY LIST. It is the records, in activity order -- which is exactly
 * the sidebar's list, and the reason direction A is a subset of this one rather than a throwaway:
 * ⌘P with nothing typed shows what ⌘P has always shown, and typing adds the other three kinds.
 */
export const findRows = (query: string, candidates: readonly FindCandidate[], limit = 12, includeArchived = false): readonly FindRow[] => {
  const needle = query.trim().toLowerCase();
  if (needle === "") {
    return candidates
      .filter((row) => row.kind === "record" && (includeArchived || row.archived !== true))
      .slice()
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .slice(0, limit)
      .map((row) => ({ ...row, at: -1, length: 0, score: 0 }));
  }
  const rows: FindRow[] = [];
  for (const candidate of candidates) {
    const at = candidate.text.toLowerCase().indexOf(needle);
    if (at === -1) continue;
    const score = (wordStart(candidate.text, at) ? WORD_START : ANYWHERE)
      + (candidate.here ? HERE : 0)
      + (candidate.owed === true ? OWED : 0)
      + KIND[candidate.kind]
      - Math.min(candidate.order ?? 0, 50);
    rows.push({ ...candidate, at, length: needle.length, score });
  }
  // A stable sort, so two rows of equal score keep the order their source gave them rather than
  // shuffling between keystrokes -- a list that reorders under equal scores reads as broken.
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => b.row.score - a.row.score || a.index - b.index)
    .slice(0, limit)
    .map(({ row }) => row);
};

/** How many records the rows reach across -- the field's own count line. */
export const recordsReached = (rows: readonly FindRow[]): number =>
  new Set(rows.map((row) => (row.kind === "record" ? row.key : row.record ?? row.where))).size;
