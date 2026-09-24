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

import type { ChildNode as ProjChild, ProjTree } from "@zettel/projection";
import { formatClaimedTime } from "../../attribution.ts";

/** One passage to stop at, with everything the line needs to speak and the walk needs to clear. */
export interface ChangeStop {
  /** The `agent:counter` block key -- what `data-z` carries in the rendered document. */
  readonly block: string;
  /** Distinct seats that changed it, oldest first. Never includes the reader. */
  readonly seats: readonly string[];
  /** Every transaction file that touched it: reaching the passage marks all of them read. */
  readonly files: readonly string[];
  /** Whether the newest write here added text or rewrote what was already there. */
  readonly kind: ChangeKind;
  /** When the newest write here claimed to have happened; absent when it claimed nothing. */
  readonly when?: number;
}

/** One transaction, reduced to what a walk needs to know about it. */
export interface ChangeWrite {
  /** The transaction filename -- the attention ledger's own identity for it. */
  readonly file: string;
  readonly seat: string;
  /** Block keys this transaction WROTE -- see `blocksWritten`, never `footprintOf`. */
  readonly blocks: readonly string[];
  readonly kind: ChangeKind;
  /**
   * The wall-time this write CLAIMED, epoch ms, or absent when it claimed none.
   *
   * A claim, never a measurement: nothing verifies a writer's clock, and `formatClaimedTime` says
   * "time unclaimed" rather than filling the gap with an arrival time.
   */
  readonly time?: number;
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
  const byBlock = new Map<string, { seats: string[]; files: string[]; kind: ChangeKind; when?: number }>();
  for (const act of input.acts) {
    if (act.seat === input.reader || input.read.has(act.file)) continue;
    for (const key of act.blocks) {
      if (!position.has(key)) continue;
      // The NEWEST write decides the word: a passage added and then rewritten reads as rewritten,
      // which is what the reader needs to know before reading it again.
      const entry = byBlock.get(key) ?? { seats: [], files: [], kind: act.kind };
      entry.kind = act.kind;
      // The newest write's claim, for the same reason it decides the word: it is what the reader
      // is about to look at. A write that claimed no time leaves this absent rather than
      // inheriting an older one -- the line would then date this change by somebody else's clock.
      entry.when = act.time;
      if (!entry.seats.includes(act.seat)) entry.seats.push(act.seat);
      if (!entry.files.includes(act.file)) entry.files.push(act.file);
      byBlock.set(key, entry);
    }
  }
  return [...byBlock.entries()]
    .sort(([a], [b]) => position.get(a)! - position.get(b)!)
    .map(([block, { seats, files, kind, when }]) => ({ block, seats, files, kind, ...(when === undefined ? {} : { when }) }));
};

const whoOf = (stop: ChangeStop): string => {
  const [first, second, ...rest] = stop.seats;
  return first === undefined ? "Somebody"
    : rest.length > 0 ? `${first} and ${rest.length + 1} others`
      : second === undefined ? first
        : `${first} and ${second}`;
};

/**
 * "alex · 2 of 4" -- who, and where in the walk. NOT what happened.
 *
 * The verb was printed here until the diff moved into the record (owner, on screen, 2026-09-24:
 * "wondering if we really need to spell everything out"). Beside a passage whose words are struck
 * through, "removed this passage" tells the reader what their eye already has -- the same
 * redundancy that retired this bubble's quote two days earlier. What the page cannot show is WHO,
 * so that is what the line says.
 *
 * The sentence is not lost, only unprinted: `stepperSentence` carries it for a reader who is not
 * seeing the strike at all. That split is the zoom shell's own rule for the state dot, one level
 * down (spec §2/§3).
 */
export const stepperLabel = (stop: ChangeStop, at: number, total: number, now?: number): string =>
  `${whoOf(stop)} · ${formatClaimedTime(stop.when, now).text}`;

/** Where the walk is, for the navigation's own row: "2 of 9". */
export const stepperPlace = (at: number, total: number): string => `${at + 1} of ${total}`;

/** The same line in full words, for a reader the strikethrough cannot reach. */
export const stepperSentence = (stop: ChangeStop, at: number, total: number, now?: number): string =>
  `${whoOf(stop)} ${stop.kind} this passage ${formatClaimedTime(stop.when, now).text} · ${at + 1} of ${total}`;

/**
 * The three things that can have happened to a passage, in the one word a line can carry.
 *
 * "removed" is not a stronger "rewrote": a rewritten passage is still there to read, and a removed
 * one is not. The line said "nik rewrote this passage" over a paragraph that was gone entirely
 * (owner, on screen, 2026-09-24).
 */
export type ChangeKind = "added" | "rewrote" | "removed";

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
export const kindOf = (txn: { readonly ops: readonly unknown[] }): ChangeKind =>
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

/** The ids these writes inserted and deleted: which blocks a walk stops at. */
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

/**
 * The blocks whose diff a reader can actually SEE a removal in.
 *
 * `kindOf` reads a transaction's ops, which is the honest answer about the WRITE -- but not about
 * what is on screen. A passage somebody added and somebody else then partly deleted, both inside
 * the window this reader was away, shows no removal at all: the deleted text was never live for
 * them (born and buried). The line said "rewrote this passage" over a passage with nothing struck
 * in it (owner, on screen, 2026-09-23).
 *
 * So the word follows the rendering: this walks the very tree the surface paints.
 */
/**
 * The blocks a reader can actually SEE a change in: some of their own words are struck or marked,
 * or the whole passage is gone.
 *
 * A CONTAINER IS NOT A CHANGE. Appending a list writes the list itself as well as its items, and a
 * list has no words of its own -- so it became a stop that marked nothing, anchored the bubble to
 * an empty element, and inflated the count the reader was asked to walk ("1 of 11", pointing at
 * nothing, owner on screen 2026-09-24). Its items carry the change and are stops in their own
 * right; the container is the shelf they sit on.
 */
export const blocksShowingChange = (tree: ProjTree): Set<string> => {
  const found = new Set<string>();
  const visit = (child: ProjChild): void => {
    if (child.kind === "block") {
      const marked = child.inline.some((node) => node.kind === "text"
        && (node.attrs["deleted"] === true || node.attrs["inserted"] === true));
      if (marked || child.removed === true) found.add(`${child.id.agent}:${child.id.counter}`);
      child.children.forEach(visit);
      return;
    }
    child.children.forEach(visit);
  };
  tree.children.forEach(visit);
  return found;
};

/** The blocks a diff reading marks as gone entirely — the passage, not just some of its words. */
export const blocksRemoved = (tree: ProjTree): Set<string> => {
  const found = new Set<string>();
  const visit = (child: ProjChild): void => {
    if (child.kind === "block") {
      if (child.removed === true) found.add(`${child.id.agent}:${child.id.counter}`);
      child.children.forEach(visit);
      return;
    }
    child.children.forEach(visit);
  };
  tree.children.forEach(visit);
  return found;
};

export const blocksWithRemovals = (tree: ProjTree): Set<string> => {
  const found = new Set<string>();
  const visit = (child: ProjChild): void => {
    if (child.kind === "block") {
      if (child.inline.some((node) => node.kind === "text" && node.attrs["deleted"] === true)) {
        found.add(`${child.id.agent}:${child.id.counter}`);
      }
      child.children.forEach(visit);
      return;
    }
    child.children.forEach(visit);
  };
  tree.children.forEach(visit);
  return found;
};
