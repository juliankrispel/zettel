import { createHash } from "node:crypto";
import {
  anchorAt, isDeleted, materialize, offsetOf, parsePositionId, positionIdAt, resolveAnchor, serialize, serializePositionId,
  type Doc, type InsertRef, type PositionId, type Splice,
} from "@zettel/model";
import { type TxnFile } from "@zettel/collaboration";
import { textDiffHunks } from "@zettel/text-diff";
import { parseAnyTxn, clearEnvelopeOf, type AnyEnvelope } from "@zettel/collaboration";
import { replayRecord, type ReadOpts } from "./read-record.ts";
import { bodyReadings, objectInRecordRange, recordRangeIn, type BlockReading } from "./reading.ts";
import { requireHandle } from "./handles.ts";

const digest = (doc: Doc): string => createHash("sha256").update(serialize(doc)).digest("hex");

/** What a reading needs to REPLAY a frozen subset of a record: `dir` names the record in a sealed
 *  record's refusal (spec §8.2), `keysRoot` is what unseals it. Both optional: a clear or unsigned
 *  record needs neither, and a frozen reading is replayed from bytes the caller already holds. */
export type ReadingAccess = ReadOpts & { readonly dir?: string };

const replayQuietly = (baseJson: string, txns: readonly TxnFile[], access: ReadingAccess): Doc =>
  replayRecord(baseJson, txns, access.dir ?? "this record", { ...access, onQuarantine: () => {}, onSkips: () => {} }).doc;

interface ValidTxn {
  readonly file: TxnFile;
  readonly env: ReturnType<typeof clearEnvelopeOf>;
}

// Exported for `cmdStat` (src/index.ts): `readRecord` already quarantines an unloadable txn file
// (skip + warn) so a record with one corrupt file stays readable end to end. A second, unguarded
// parse over the same raw files -- as `stat`'s door tally once did -- throws on exactly the file
// the quarantine promised to survive, so the one verb someone reaches for when a record is
// misbehaving is the one that crashes on it. Route every raw-file read through this.
export const validTxns = (txns: readonly TxnFile[]): ValidTxn[] => {
  const out: ValidTxn[] = [];
  for (const file of txns) {
    try { out.push({ file, env: clearEnvelopeOf(parseAnyTxn(file.json)) }); }
    catch { /* the record reader owns the visible quarantine; a bad file cannot name a reading. */ }
  }
  return out;
};

// Snapshot clocks include sealed envelopes too; their ops are read only by replayRecord.
const snapshotTxns = (txns: readonly TxnFile[]): { file: TxnFile; env: AnyEnvelope }[] => txns.flatMap(file => {
  try { return [{ file, env: parseAnyTxn(file.json) }]; } catch { return []; }
});

export interface ReadingSnapshot {
  readonly token: string;
  readonly through: number;
  readonly doc: Doc;
}

export const currentReading = (
  baseJson: string, txns: readonly TxnFile[], doc?: Doc, access: ReadingAccess = {},
): ReadingSnapshot => {
  const valid = snapshotTxns(txns);
  const through = valid.reduce((highest, entry) => Math.max(highest, entry.env.seq), 0);
  const value = doc ?? replayQuietly(baseJson, txns, access);
  return { token: `r1:${through}:${digest(value)}`, through, doc: value };
};

const parseReading = (token: string): { through: number; digest: string } => {
  const match = /^r1:(0|[1-9][0-9]*):([a-f0-9]{64})$/.exec(token);
  if (!match) throw new Error(`zettel revise: invalid reading token ${JSON.stringify(token)}`);
  const through = Number(match[1]);
  if (!Number.isSafeInteger(through)) throw new Error(`zettel revise: reading sequence is outside the safe integer range`);
  return { through, digest: match[2]! };
};

export const resolveReading = (
  baseJson: string, txns: readonly TxnFile[], token: string, access: ReadingAccess = {},
): ReadingSnapshot => {
  const parsed = parseReading(token);
  const valid = snapshotTxns(txns);
  const currentThrough = valid.reduce((highest, entry) => Math.max(highest, entry.env.seq), 0);
  if (parsed.through > currentThrough) {
    throw new Error(
      `zettel revise: reading ${token} is newer than this replica (through ${currentThrough}). Nothing was written.`,
    );
  }
  const files = valid.filter((entry) => entry.env.seq <= parsed.through).map((entry) => entry.file);
  const doc = replayQuietly(baseJson, files, access);
  if (digest(doc) !== parsed.digest) {
    throw new Error(
      `zettel revise: reading ${token} no longer reconstructs exactly on this replica. ` +
      `Read again before writing. Nothing was written.`,
    );
  }
  return { token, through: parsed.through, doc };
};

interface SpanPayload {
  readonly r: string;
  readonly s: string;
  readonly e: string;
}

const encodePayload = (payload: SpanPayload): string =>
  Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");

export const spanToken = (reading: string, doc: Doc, from: number, to: number): string => {
  if (to <= from) throw new Error("zettel revise: an empty quote cannot mint a span token");
  return `s1.${encodePayload({
    r: reading,
    s: serializePositionId(positionIdAt(doc, from)),
    e: serializePositionId(positionIdAt(doc, to - 1)),
  })}`;
};

const parseSpan = (token: string): SpanPayload => {
  const match = /^s1\.([A-Za-z0-9_-]+)$/.exec(token);
  if (!match) throw new Error(`zettel revise: invalid span token ${JSON.stringify(token)}`);
  let value: unknown;
  try { value = JSON.parse(Buffer.from(match[1]!, "base64url").toString("utf8")); }
  catch { throw new Error(`zettel revise: invalid span token ${JSON.stringify(token)}`); }
  if (value === null || typeof value !== "object") throw new Error(`zettel revise: invalid span token ${JSON.stringify(token)}`);
  const payload = value as Partial<SpanPayload>;
  if (typeof payload.r !== "string" || typeof payload.s !== "string" || typeof payload.e !== "string") {
    throw new Error(`zettel revise: invalid span token ${JSON.stringify(token)}`);
  }
  const canonical = encodePayload({ r: payload.r, s: payload.s, e: payload.e });
  if (canonical !== match[1]) throw new Error(`zettel revise: non-canonical span token ${JSON.stringify(token)}`);
  // Parse now so malformed position names get the revise door's actionable prefix below.
  try { parsePositionId(payload.s); parsePositionId(payload.e); }
  catch { throw new Error(`zettel revise: span token contains an invalid position name`); }
  return { r: payload.r, s: payload.s, e: payload.e };
};

export interface EditTarget {
  readonly reading: ReadingSnapshot;
  readonly from: number;
  readonly to: number;
  readonly oldText: string;
  readonly span: string;
}

const contextOf = (text: string, from: number, to: number): string => {
  const left = Math.max(0, from - 24);
  const right = Math.min(text.length, to + 24);
  return `${left > 0 ? "…" : ""}${text.slice(left, right).replace(/\s+/gu, " ")}${right < text.length ? "…" : ""}`;
};

// The refusal both doors share, so a caller cannot learn one rule from --old and a different
// one from --at. What is refused is the PLACEHOLDER, never the block that holds it.
const placeholderRefusal = (subject: string, handle: string): string =>
  `zettel revise: ${subject} spans an inline object or island in block ${handle}. A placeholder has no ` +
  "writable interior, and replacing across one would delete the object — for a comment island, the " +
  "thread hanging off it with it. Quote text that stops on either side of it. Nothing was written.";

export const quotedTarget = (
  reading: ReadingSnapshot,
  block: BlockReading,
  oldText: string,
): EditTarget => {
  if (oldText.length === 0) {
    throw new Error("zettel revise: --old cannot be empty; use a named span for insertion. Nothing was written.");
  }
  const matches: number[] = [];
  for (let at = block.text.indexOf(oldText); at !== -1; at = block.text.indexOf(oldText, at + 1)) matches.push(at);
  if (matches.length === 0) {
    throw new Error(
      `zettel revise: ${JSON.stringify(oldText)} does not occur in block ${block.handle} at ${reading.token}. Nothing was written.`,
    );
  }
  // A BLOCK CARRYING AN ISLAND IS NOT A BLOCK THAT CANNOT BE EDITED. Only the placeholder
  // itself is unaddressable; the prose either side of it is ordinary text, and refusing the
  // whole block for it left this door pointing at the legacy form -- which refuses the same
  // blocks and points back here. Translate, and refuse the span rather than the block.
  const spanned = (at: number) => recordRangeIn(block, at, at + oldText.length);
  if (matches.length > 1) {
    const choices = matches.map((at, index) => {
      const range = spanned(at);
      const quoted = JSON.stringify(contextOf(block.text, at, at + oldText.length));
      if (range === null) return `  ${index + 1}. (spans a placeholder — not addressable)\t${quoted}`;
      const token = spanToken(reading.token, reading.doc, block.from + range.from, block.from + range.to);
      return `  ${index + 1}. span=${token}\t${quoted}`;
    });
    throw new Error(
      `zettel revise: ${JSON.stringify(oldText)} occurs ${matches.length} times in block ${block.handle} at ${reading.token}.\n` +
      `Nothing was written. Retry one occurrence with '--at SPAN --new NEW':\n${choices.join("\n")}`,
    );
  }
  const range = spanned(matches[0]!);
  if (range === null) throw new Error(placeholderRefusal(JSON.stringify(oldText), block.handle));
  const from = block.from + range.from;
  const to = block.from + range.to;
  // BELT, BECAUSE THE FAILURE IS SILENT. Every branch above refuses out loud; an arithmetic
  // slip in the display-to-record translation does not — it writes, to the wrong positions,
  // and the receipt reads exactly like a correct one. So check that the offsets landed on the
  // bytes that were actually quoted, and refuse rather than write if they did not.
  const live = materialize(reading.doc).slice(from, to);
  if (live !== oldText) {
    throw new Error(
      `zettel revise: offsets for ${JSON.stringify(oldText)} in block ${block.handle} resolved to ` +
      `${JSON.stringify(live)}. That is a bug in this CLI, not in your command. Nothing was written.`,
    );
  }
  return { reading, from, to, oldText, span: spanToken(reading.token, reading.doc, from, to) };
};

export const tokenTarget = (
  baseJson: string,
  txns: readonly TxnFile[],
  token: string,
  expect: string | null,
  access: ReadingAccess = {},
): EditTarget => {
  const payload = parseSpan(token);
  const reading = resolveReading(baseJson, txns, payload.r, access);
  const startId = parsePositionId(payload.s);
  const endId = parsePositionId(payload.e);
  const from = offsetOf(reading.doc, startId);
  const end = offsetOf(reading.doc, endId);
  if (from === null || end === null || isDeleted(reading.doc, startId) || isDeleted(reading.doc, endId) || end < from) {
    throw new Error(`zettel revise: span ${token} does not name a live range in ${reading.token}. Nothing was written.`);
  }
  const to = end + 1;
  const containing = bodyReadings(reading.doc).find((block) => block.from <= from && to <= block.to);
  if (containing === undefined) {
    throw new Error(`zettel revise: span ${token} crosses a block boundary. Nothing was written.`);
  }
  if (objectInRecordRange(containing, from, to)) {
    throw new Error(placeholderRefusal(`span ${token}`, containing.handle));
  }
  const oldText = materialize(reading.doc).slice(from, to);
  if (expect !== null && oldText !== expect) {
    throw new Error(
      `zettel revise: --expect did not match ${token}; expected ${JSON.stringify(expect)}, ` +
      `read ${JSON.stringify(oldText)}. Nothing was written.`,
    );
  }
  return { reading, from, to, oldText, span: token };
};

const positionIds = (doc: Doc, from: number, to: number): PositionId[] => {
  const out: PositionId[] = [];
  for (let at = from; at < to; at++) out.push(positionIdAt(doc, at));
  return out;
};

const idTokens = (doc: Doc, from: number, to: number): string[] =>
  positionIds(doc, from, to).map(serializePositionId);

const refToken = (ref: InsertRef): string => typeof ref === "string" ? ref : serializePositionId(ref);

interface EditShape {
  readonly deleted: readonly string[];
  readonly after: string | null;
  readonly inserted: string;
}

const expectedShapes = (target: EditTarget, newText: string): EditShape[] =>
  textDiffHunks(target.oldText, newText).map((hunk) => {
    const at = target.from + hunk.oldStart;
    return {
      deleted: idTokens(target.reading.doc, at, at + hunk.deleteCount),
      after: hunk.insertText.length === 0
        ? null
        : at === 0 ? "doc-start" : serializePositionId(positionIdAt(target.reading.doc, at - 1)),
      inserted: hunk.insertText,
    };
  });

const shapeOf = (op: Splice): EditShape => ({
  deleted: op.deleteIds.map(serializePositionId),
  after: op.insert === undefined ? null : refToken(op.insert.after),
  inserted: op.insert?.content.map((run) => run.kind === "text" ? run.text : "").join("") ?? "",
});

export const alreadyApplied = (txns: readonly TxnFile[], target: EditTarget, newText: string): boolean => {
  const wanted = JSON.stringify(expectedShapes(target, newText));
  if (wanted === "[]") return true;
  return validTxns(txns).some(({ env }) => {
    if (env.seq <= target.reading.through) return false;
    const splices = env.ops.filter((op): op is Splice => op.op === "splice" && (op.path === undefined || op.path.length === 0));
    return JSON.stringify(splices.map(shapeOf)) === wanted;
  });
};

export const touchingAgents = (
  txns: readonly TxnFile[],
  target: EditTarget,
  current: Doc,
): readonly string[] => {
  const positions = positionIds(target.reading.doc, target.from, target.to);
  const ids = positions.map(serializePositionId);
  const targetIds = new Set(ids);
  const interiorInsertRefs = new Set(ids.slice(0, -1));
  const agents = new Set<string>();
  for (const { env } of validTxns(txns)) {
    if (env.seq <= target.reading.through) continue;
    for (const op of env.ops) {
      // Island-file is doc-level and carries no `path` at all -- it's always in scope for this
      // root-doc-positions guard, same as any other op whose `path` is undefined/empty (matches
      // the mount.ts/repairs.ts twins' `op.op === "island-file" ? op : ...` treatment). It never
      // matches either branch below (not a splice, not a mark), so this is a no-op in practice --
      // the narrowing exists so `.path` is never read on the one Op variant that lacks it.
      if (op.op !== "island-file" && op.path !== undefined && op.path.length > 0) continue;
      if (op.op === "splice") {
        const deleted = op.deleteIds.some((id) => targetIds.has(serializePositionId(id)));
        const insertedInside = op.insert !== undefined && typeof op.insert.after !== "string" &&
          interiorInsertRefs.has(serializePositionId(op.insert.after));
        if (deleted || insertedInside) { agents.add(env.agent); break; }
      }
      if (op.op === "mark") {
        const from = resolveAnchor(current, op.markOp.start);
        const to = resolveAnchor(current, op.markOp.end);
        const overlaps = positions.some((id) => {
          const at = offsetOf(current, id);
          return at !== null && !isDeleted(current, id) && from <= at && at < to;
        });
        if (overlaps) { agents.add(env.agent); break; }
      }
    }
  }
  return [...agents].sort();
};

// Pairwise overlap over the resolved LIVE targets of a batch, checked before any of them is
// written. Position ids, never raw `from`/`to` offsets: an `--at` entry carries its own
// self-frozen reading, which can differ from the batch's shared reading, so two entries' offsets
// are not comparable numbers unless first translated into the same coordinate space. Position ids
// already are that space (same trick `touchingAgents` above uses across readings). Two entries
// that name the exact same span (a duplicate target) share every id, so this same scan refuses
// that case too -- there is no separate "duplicate" check because a duplicate IS a total overlap.
export const overlappingEntries = (
  entries: readonly { readonly index: number; readonly target: EditTarget }[],
): readonly [number, number] | null => {
  const named = entries.map(({ index, target }) => ({
    index,
    ids: new Set(positionIds(target.reading.doc, target.from, target.to).map(serializePositionId)),
  }));
  for (let i = 0; i < named.length; i++) {
    for (let j = i + 1; j < named.length; j++) {
      for (const id of named[i]!.ids) {
        if (named[j]!.ids.has(id)) return [named[i]!.index, named[j]!.index];
      }
    }
  }
  return null;
};

export const targetFullyDeleted = (current: Doc, target: EditTarget): boolean =>
  positionIds(target.reading.doc, target.from, target.to)
    .every((id) => offsetOf(current, id) === null || isDeleted(current, id));

// The honest pre-write echo for a stale merge. These are the frozen range's permanent
// BOUNDARIES, resolved in the live document: unlike target.oldText, this includes concurrent
// inserts inside the range and omits named characters a peer already deleted.
export const liveTargetText = (current: Doc, target: EditTarget): string => {
  const start = resolveAnchor(current, anchorAt(target.reading.doc, target.from, "after"));
  const end = resolveAnchor(current, anchorAt(target.reading.doc, target.to, "before"));
  return materialize(current).slice(start, end);
};

export interface AppendPlacement {
  readonly at: number | undefined;
  readonly parent: PositionId | undefined;
  readonly target: string | null;
}

const descendantOf = (row: BlockReading, ancestor: string, byHandle: ReadonlyMap<string, BlockReading>): boolean => {
  let parent = row.parent;
  const seen = new Set<string>();
  while (parent !== undefined) {
    const handle = serializePositionId(parent);
    if (handle === ancestor) return true;
    if (seen.has(handle)) return false;
    seen.add(handle);
    parent = byHandle.get(handle)?.parent;
  }
  return false;
};

export const appendPlacement = (
  doc: Doc,
  dir: string,
  before: string | null,
  after: string | null,
  verb: "append" | "image" = "append",
): AppendPlacement => {
  if (before !== null && after !== null) {
    throw new Error(`zettel ${verb}: --before and --after are mutually exclusive. Nothing was written.`);
  }
  const handle = before ?? after;
  if (handle === null) return { at: undefined, parent: undefined, target: null };
  // Routed through the shared resolver (R6, review round 2, BINDING ruling) rather than calling
  // blockReading directly: a thread/reply handle in this slot now gets the same grain diagnosis
  // every other block-taking door gives, instead of the retired "block handle not found"
  // wording echoing the raw labelled string verbatim. The door names the VERB and flag actually
  // used (`append --before`, `image --after`), since that is what the reader typed.
  // requireHandle's own message doesn't carry "Nothing was written." — every other
  // refusal in this module does, and that guarantee is load-bearing in an append-only record —
  // so it is appended here rather than lost in translation.
  const found = (() => {
    try {
      return requireHandle(doc, dir, handle, { accept: ["block"], door: `${verb} --${before !== null ? "before" : "after"}` });
    } catch (e) {
      // `requireHandle`'s refusals end in a full stop (src/handles.ts terminates the base
      // sentence at the source), so this only has to add the clause this module owns.
      throw new Error(`${(e as Error).message} Nothing was written.`);
    }
  })();
  // `accept: ["block"]` means every other grain has already thrown; this narrows the union the
  // same way `requireBodyBlock` (src/index.ts) does for its own callers.
  if (found.kind !== "block") throw new Error(`${verb}: unreachable — requireHandle's accept guarantees the grain`);
  const target = found.reading;
  if (target.parent !== undefined && (offsetOf(doc, target.parent) === null || isDeleted(doc, target.parent))) {
    throw new Error(
      `zettel ${verb}: block ${target.handle} is contained by a reading-only shadow because its recorded parent is not live. ` +
      "Repair the structure before placing a sibling. Nothing was written.",
    );
  }
  if (before !== null) return { at: target.markerOffset, parent: target.parent, target: target.handle };

  const rows = bodyReadings(doc);
  const byHandle = new Map(rows.map((row) => [row.handle, row]));
  const index = rows.findIndex((row) => row.handle === target.handle);
  let last = target;
  let next = index + 1;
  while (next < rows.length && descendantOf(rows[next]!, target.handle, byHandle)) {
    last = rows[next]!;
    next += 1;
  }
  return {
    at: next < rows.length ? rows[next]!.markerOffset : last.to,
    parent: target.parent,
    target: target.handle,
  };
};

export const validateMessage = (message: string | null): string | null => {
  if (message === null) return null;
  if (message.trim().length === 0) throw new Error("zettel: -m/--message must not be empty");
  if (/[\r\n]/u.test(message)) throw new Error("zettel: -m/--message is one line; put longer reasoning in a comment thread");
  return message;
};
