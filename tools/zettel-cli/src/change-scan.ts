// tools/zettel-cli/src/change-scan.ts
//
// WHAT MOVED IN THIS RECORD, AND WHO MOVED IT -- the one scan behind two callers.
//
// The shelf's marks (change-awareness spec, slice 1) and `zettel_read {since}` (task-board row
// 170) ask the same question of a record's transactions and must not answer it twice: one cap,
// one meaning for `truncated`, one classifier. This file is that question; the callers map its
// result into their own shapes.
//
// A REPLY IS NOT A CHANGE, AND THE TEST IS STRUCTURAL. A reply writes through an island path --
// `{ islandId, slotId }`, the shape footprint.ts's header describes -- and the island it names is
// a `comment-thread`. So a transaction whose every op is addressed into a comment-thread island
// is margin, and anything else touches the body or the title. The classifier does NOT read
// `meta.origin`: that field is written by the writer, and this repository does not classify on a
// claim any more than it orders on one (see shelf-state.ts's header on claimed time).
//
// THE TITLE'S AUTHOR IS WHOEVER WROTE THE TEXT THAT IS THERE NOW. A rename deletes the old title
// and inserts a new one, so the newest transaction that inserted any text position currently live
// inside the first heading is the one that renamed it -- unless that same transaction created the
// heading's marker, which makes it the record's original title rather than a rename. This costs
// one pass over the ops, where asking the question by replaying the record either side of each
// candidate would cost a replay per candidate.
import { txnFromJson, type TxnFile } from "@zettel/collaboration";
import type { Doc, PositionId } from "@zettel/model";
import { replayRecord, type ReadOpts } from "./read-record.ts";

/** Shared with `zettel_read {since}` (row 170): one cap, one meaning for `truncated`. */
export const CHANGE_SCAN_CAP = 50;

export interface ScannedEdit {
  /** The transaction's filename -- what the browser's attention ledger stores. */
  readonly file: string;
  readonly seat: string;
  readonly seq: number;
}

export interface ChangeScan {
  /** Body/title transactions, oldest first, at most `CHANGE_SCAN_CAP`. */
  readonly edits: readonly ScannedEdit[];
  /** Older body/title transactions exist beyond the cap. Never set by `since`, which is complete. */
  readonly truncated: boolean;
  /** The highest seq seen: row 170's cursor. */
  readonly through: number;
  /** Who wrote the title that is there now, when that was a rename rather than the birth. */
  readonly retitledBy: string | null;
  /** The seat that wrote the record's first transaction. */
  readonly createdBy: string;
}

export interface ScanOpts extends ReadOpts {
  /** Only transactions after this seq. Absent means the whole record. */
  readonly since?: number;
  /** What a sealed record's refusal names, as `replayRecord` requires. */
  readonly dir?: string;
}

const key = (id: PositionId): string => `${id.agent}:${id.counter}`;

interface ParsedTxn {
  readonly file: string;
  readonly seat: string;
  readonly seq: number;
  readonly ops: readonly unknown[];
}

const parse = (txns: readonly TxnFile[]): readonly ParsedTxn[] => {
  const out: ParsedTxn[] = [];
  for (const file of txns) {
    // The replay below owns the visible quarantine warning; a file this cannot read contributes
    // nothing rather than throwing, exactly as readSince treats the same input.
    try {
      const env = txnFromJson(file.json);
      out.push({ file: file.name, seat: env.agent, seq: env.seq, ops: env.ops as readonly unknown[] });
    } catch { /* see above */ }
  }
  return out.sort((a, b) => a.seq - b.seq);
};

/** Every `comment-thread` island in this document, placed or unplaced, by position key. */
const marginIslands = (doc: Doc): ReadonlySet<string> => {
  const margin = new Set<string>();
  for (const run of doc.store.runs()) {
    if (run.kind === "island" && run.islandType === "comment-thread") margin.add(key(run.id));
  }
  for (const [, run] of doc.unplaced) {
    if (run.islandType === "comment-thread") margin.add(key(run.id));
  }
  return margin;
};

const islandStep = (op: unknown): PositionId | null => {
  const path = (op as { path?: unknown }).path;
  if (!Array.isArray(path) || path.length === 0) return null;
  const first = (path[0] ?? {}) as { islandId?: PositionId };
  return first.islandId ?? null;
};

/** A transaction counts when at least one of its ops writes outside every comment-thread island. */
const isEdit = (txn: ParsedTxn, margin: ReadonlySet<string>): boolean =>
  txn.ops.some((op) => {
    const island = islandStep(op);
    return island === null || !margin.has(key(island));
  });

/** Live text position keys inside the document's first heading, and that heading's marker key. */
const titlePositions = (doc: Doc): { readonly text: ReadonlySet<string>; readonly marker: string } | null => {
  let inHeading = false;
  let marker: string | null = null;
  const text = new Set<string>();
  for (const run of doc.store.runs()) {
    if (run.kind === "marker") {
      if (inHeading) break;               // the heading ended at the next marker
      if (run.markerType === "heading") { inHeading = true; marker = key(run.id); }
      continue;
    }
    if (!inHeading || run.kind !== "text" || run.deleted === true) continue;
    for (let i = 0; i < run.text.length; i += 1) {
      text.add(`${run.startId.agent}:${run.startId.counter + i}`);
    }
  }
  return marker === null ? null : { text, marker };
};

/** Every position id an op inserts, and every marker id it creates. Structural, like footprint.ts. */
const inserted = (op: unknown): { readonly ids: readonly string[]; readonly markers: readonly string[] } => {
  const ids: string[] = [];
  const markers: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { for (const item of value) visit(item); return; }
    if (typeof value !== "object" || value === null) return;
    const node = value as Record<string, unknown>;
    if (node["kind"] === "text" && typeof node["text"] === "string") {
      const start = node["startId"] as PositionId | undefined;
      if (start !== undefined) {
        for (let i = 0; i < (node["text"] as string).length; i += 1) ids.push(`${start.agent}:${start.counter + i}`);
      }
      return;
    }
    if (node["kind"] === "marker") {
      const id = node["id"] as PositionId | undefined;
      if (id !== undefined) markers.push(key(id));
      return;
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit((op as { insert?: unknown }).insert ?? null);
  return { ids, markers };
};

export const scanChanges = (
  baseJson: string,
  txns: readonly TxnFile[],
  opts: ScanOpts = {},
): ChangeScan => {
  const parsed = parse(txns);
  const through = parsed.reduce((highest, txn) => Math.max(highest, txn.seq), 0);
  const createdBy = parsed[0]?.seat ?? "";

  const doc = replayRecord(baseJson, txns, opts.dir ?? "this record", opts).doc;
  const margin = marginIslands(doc);
  const edits = parsed.filter((txn) => isEdit(txn, margin));

  const title = titlePositions(doc);
  let retitledBy: string | null = null;
  if (title !== null) {
    for (let i = edits.length - 1; i >= 0; i -= 1) {
      const txn = edits[i]!;
      let wroteTitle = false;
      let bornHere = false;
      for (const op of txn.ops) {
        const { ids, markers } = inserted(op);
        if (ids.some((id) => title.text.has(id))) wroteTitle = true;
        if (markers.includes(title.marker)) bornHere = true;
      }
      if (wroteTitle) { retitledBy = bornHere ? null : txn.seat; break; }
    }
  }

  const after = opts.since === undefined ? edits : edits.filter((txn) => txn.seq > opts.since!);
  const capped = after.slice(-CHANGE_SCAN_CAP);
  return {
    edits: capped.map(({ file, seat, seq }) => ({ file, seat, seq })),
    truncated: capped.length < after.length,
    through,
    retitledBy,
    createdBy,
  };
};
