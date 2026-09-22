// tools/newsprint/web/.shell/zoom/change-review.ts
//
// WALKING WHAT SOMEBODY ELSE CHANGED -- a line, not a place.
//
// Row 164 ruled that a sequence belongs in the pill's slot rather than in a view of its own: an
// item view takes a turn out of its conversation and shows it as a card, which is the inbox the
// zoom shell refused. The same reasoning governs here, one level up: the shelf is already the list
// of records, so "show me what changed" opens the record and walks its passages in place.
//
// THE SAME LEDGER AS THE SHELF'S MARKS. `record-marks.ts` projects a row's "changed" from the
// attention ledger's read files; this walks the acts that projection counted, against that same
// set. Two derivations of "unread" would drift -- the shelf would say changed while the stepper
// found nothing to show, and neither would be wrong on its own terms.

// NO EDGE TO `web/changes.ts` FROM HERE. That module is the CLASSIC surface's change model and the
// zoom entry is fenced off from it (`fence.test.ts`'s FORBIDDEN list) -- an import would drag the
// classic chrome's graph in beside this page's text. What this needs from it is one fact per
// transaction -- which blocks it touched -- and that comes from `footprintOf`, the shared
// primitive `changes.ts` itself is built on. One derivation, no fence broken.

/** One passage to stop at, with everything the line needs to speak and the walk needs to clear. */
export interface ChangeStop {
  /** The `agent:counter` block key -- what `data-z` carries in the rendered document. */
  readonly block: string;
  /** Distinct seats that changed it, oldest first. Never includes the reader. */
  readonly seats: readonly string[];
  /** Every transaction file that touched it: reaching the passage marks all of them read. */
  readonly files: readonly string[];
}

/** One transaction, reduced to what a walk needs to know about it. */
export interface ChangeWrite {
  /** The transaction filename -- the attention ledger's own identity for it. */
  readonly file: string;
  readonly seat: string;
  /** Block keys this transaction touched, as `footprintOf` reports them. */
  readonly blocks: readonly string[];
}

export interface ChangeStopsInput {
  readonly acts: readonly ChangeWrite[];
  /** Transaction filenames this reader has already read, from the attention ledger. */
  readonly read: ReadonlySet<string>;
  readonly reader: string;
  /** Block keys in document order, as the rendered document holds them now. */
  readonly order: readonly string[];
}

/**
 * The passages to walk, in document order.
 *
 * AN ACT WITH NO CANONICAL POSITION IS SKIPPED, not placed somewhere plausible: `logIndex === null`
 * means this file is not in the log the source reports, and `blocks` is empty for exactly that
 * reason (changes.ts). A stop invented for it would send the reader to a passage nobody changed.
 *
 * A BLOCK THE DOCUMENT NO LONGER HOLDS IS SKIPPED for the same reason -- the text it named has
 * been deleted since, and there is nothing to scroll to.
 */
export const changeStops = (input: ChangeStopsInput): readonly ChangeStop[] => {
  const position = new Map(input.order.map((block, at) => [block, at]));
  const byBlock = new Map<string, { seats: string[]; files: string[] }>();
  for (const act of input.acts) {
    if (act.seat === input.reader || input.read.has(act.file)) continue;
    for (const key of act.blocks) {
      if (!position.has(key)) continue;
      const entry = byBlock.get(key) ?? { seats: [], files: [] };
      if (!entry.seats.includes(act.seat)) entry.seats.push(act.seat);
      if (!entry.files.includes(act.file)) entry.files.push(act.file);
      byBlock.set(key, entry);
    }
  }
  return [...byBlock.entries()]
    .sort(([a], [b]) => position.get(a)! - position.get(b)!)
    .map(([block, { seats, files }]) => ({ block, seats, files }));
};

/** "alex and nik changed this passage · 2 of 4" -- who, then where in the walk. */
export const stepperLabel = (stop: ChangeStop, at: number, total: number): string => {
  const [first, second, ...rest] = stop.seats;
  const who = first === undefined ? "Somebody"
    : rest.length > 0 ? `${first} and ${rest.length + 1} others`
      : second === undefined ? first
        : `${first} and ${second}`;
  return `${who} changed this passage · ${at + 1} of ${total}`;
};
