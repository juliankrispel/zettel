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
  /** Whether the newest write here added text or rewrote what was already there. */
  readonly kind: "added" | "rewrote";
}

/** One transaction, reduced to what a walk needs to know about it. */
export interface ChangeWrite {
  /** The transaction filename -- the attention ledger's own identity for it. */
  readonly file: string;
  readonly seat: string;
  /** Block keys this transaction WROTE -- see `blocksWritten`, never `footprintOf`. */
  readonly blocks: readonly string[];
  readonly kind: "added" | "rewrote";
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
  const byBlock = new Map<string, { seats: string[]; files: string[]; kind: "added" | "rewrote" }>();
  for (const act of input.acts) {
    if (act.seat === input.reader || input.read.has(act.file)) continue;
    for (const key of act.blocks) {
      if (!position.has(key)) continue;
      // The NEWEST write decides the word: a passage added and then rewritten reads as rewritten,
      // which is what the reader needs to know before reading it again.
      const entry = byBlock.get(key) ?? { seats: [], files: [], kind: act.kind };
      entry.kind = act.kind;
      if (!entry.seats.includes(act.seat)) entry.seats.push(act.seat);
      if (!entry.files.includes(act.file)) entry.files.push(act.file);
      byBlock.set(key, entry);
    }
  }
  return [...byBlock.entries()]
    .sort(([a], [b]) => position.get(a)! - position.get(b)!)
    .map(([block, { seats, files, kind }]) => ({ block, seats, files, kind }));
};

/**
 * "alex rewrote this passage · 2 of 4" -- who, WHAT KIND, then where in the walk.
 *
 * THE VERB IS THE ANSWER TO "what changed?" that a line can give (owner, on screen, 2026-09-22).
 * A reader who sees "added" knows nothing they had already read has moved; one who sees "rewrote"
 * knows to read it again. Anything finer than that is a diff, and a diff is a surface.
 */
export const stepperLabel = (stop: ChangeStop, at: number, total: number): string => {
  const [first, second, ...rest] = stop.seats;
  const who = first === undefined ? "Somebody"
    : rest.length > 0 ? `${first} and ${rest.length + 1} others`
      : second === undefined ? first
        : `${first} and ${second}`;
  return `${who} ${stop.kind} this passage · ${at + 1} of ${total}`;
};

/** A position id, as an op carries it. Kept structural: this walks untrusted op shapes. */
interface Id { readonly agent: string; readonly counter: number }

const isId = (value: unknown): value is Id =>
  typeof value === "object" && value !== null
  && typeof (value as Id).agent === "string" && typeof (value as Id).counter === "number";

/**
 * The blocks a transaction WROTE -- inserted content and deleted text -- and nothing else.
 *
 * NOT `footprintOf`, AND THAT IS THE POINT. That function collects every id an op NAMES, which
 * includes the `after` anchor an append hangs from, and resolves each to its containing block.
 * For fading a changed region that is exactly right: the anchor's block is where the edit shows.
 * For a WALK it is wrong -- it stops the reader at a paragraph nobody touched and counts it. Seen
 * on screen 2026-09-22, where one appended line produced "1 of 2" and a rule beside somebody
 * else's older sentence.
 *
 * `blockOf` resolves an id to its block key, or null when the document cannot place it -- an id
 * this version never saw. A stop is never invented for one.
 */
export const blocksWritten = (
  txn: { readonly ops: readonly unknown[] },
  blockOf: (id: Id) => string | null,
): readonly string[] => {
  const keys: string[] = [];
  const add = (id: unknown): void => {
    if (!isId(id)) return;
    const key = blockOf(id);
    if (key !== null && !keys.includes(key)) keys.push(key);
  };
  for (const op of txn.ops) {
    const record = op as { insert?: unknown; deleteIds?: unknown };
    for (const id of Array.isArray(record.deleteIds) ? record.deleteIds : []) add(id);
    const insert = record.insert as { content?: unknown } | null | undefined;
    for (const run of Array.isArray(insert?.content) ? insert.content : []) {
      const node = run as { id?: unknown; startId?: unknown };
      add(node.id);
      add(node.startId);
    }
  }
  return keys;
};

/**
 * What kind of change this was, in the one word the line can carry.
 *
 * A write that removed nothing ADDED; one that removed text REWROTE what was there. That is the
 * whole distinction, and it is the honest one: a reader who sees "rewrote" knows to read the
 * passage again, and a reader who sees "added" knows they have not lost anything they had read.
 * Saying more than this would mean rendering a diff, which is a surface, not a word.
 */
export const kindOf = (txn: { readonly ops: readonly unknown[] }): "added" | "rewrote" =>
  txn.ops.some((op) => {
    const deletes = (op as { deleteIds?: unknown }).deleteIds;
    return Array.isArray(deletes) && deletes.length > 0;
  }) ? "rewrote" : "added";

/** One text run of a passage, as the store holds it: its ids, its text, and whether it is dead. */
export interface PassageRun {
  readonly text: string;
  /** `agent:counter` for each code unit this run carries. */
  readonly ids: readonly string[];
  readonly deleted?: boolean;
}

/**
 * The passage as it read BEFORE these writes -- reconstructed from the store, not from a replay.
 *
 * THE OLD WORDS ARE STILL THERE. A delete tombstones text rather than dropping it, so the previous
 * wording of one passage can be read straight off its runs: put back what THESE writes deleted,
 * take out what THEY inserted, and keep everything both versions share. That costs one walk over
 * one block, where replaying the record without the unread transactions would cost a whole
 * document -- per stop.
 *
 * A TOMBSTONE SOMEBODY ELSE MADE STAYS BURIED. Only ids these writes deleted come back; older cuts
 * are not part of what this reader has not seen, and resurrecting them would show a wording that
 * was never on screen for anybody.
 */
export const beforeTextOf = (
  runs: readonly PassageRun[],
  writes: { readonly inserted: ReadonlySet<string>; readonly deleted: ReadonlySet<string> },
): string => {
  let text = "";
  for (const run of runs) {
    const touched = (set: ReadonlySet<string>): boolean => run.ids.some((id) => set.has(id));
    if (run.deleted === true) {
      if (touched(writes.deleted)) text += run.text;
      continue;
    }
    if (touched(writes.inserted)) continue;
    text += run.text;
  }
  return text;
};

/** The ids these writes inserted and deleted, for `beforeTextOf`. */
export const writtenIds = (
  txn: { readonly ops: readonly unknown[] },
): { readonly inserted: Set<string>; readonly deleted: Set<string> } => {
  const inserted = new Set<string>();
  const deleted = new Set<string>();
  const key = (id: unknown): string | null => isId(id) ? `${id.agent}:${id.counter}` : null;
  for (const op of txn.ops) {
    const record = op as { insert?: unknown; deleteIds?: unknown };
    for (const id of Array.isArray(record.deleteIds) ? record.deleteIds : []) {
      const at = key(id);
      if (at !== null) deleted.add(at);
    }
    const insert = record.insert as { content?: unknown } | null | undefined;
    for (const node of Array.isArray(insert?.content) ? insert.content : []) {
      const run = node as { id?: unknown; startId?: unknown; text?: unknown };
      const own = key(run.id);
      if (own !== null) inserted.add(own);
      const start = run.startId;
      if (isId(start) && typeof run.text === "string") {
        for (let i = 0; i < run.text.length; i += 1) inserted.add(`${start.agent}:${start.counter + i}`);
      }
    }
  }
  return { inserted, deleted };
};
