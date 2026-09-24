import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, watch, type FSWatcher } from "node:fs";
import { join, dirname, resolve, sep } from "node:path";
import { mentionedSeats } from "../../../packages/marginalia/src/mentions.ts";
import { pidCompare, serializePositionId } from "../../../packages/model/src/ids.ts";
import { isMintableTxnName } from "../../../packages/collaboration/src/seat-grammar.ts";
import type { IdleWatch } from "./idle.ts";
import {
  acknowledgeLease,
  adoptPark,
  createSeatBook,
  endConnection,
  markLeaving,
  MAX_ATTENTION_LEASE_MS,
  MAX_GRACE_MS,
  noteWakeDelivered,
  reasonsToExist,
  registerClient,
  rosterSeats,
  type SeatBook,
} from "./clients.ts";

// The file butler — a server with no opinions. It serves a doc directory
// (`base.json` + `txns/**.json`) and accepts append-only txn writes. It NEVER
// merges, or transforms document content: `GET /doc` and `GET /txns` splice
// the on-disk file bytes verbatim into the response envelope, and `POST /txn`
// writes the request body verbatim. `/events` is the one derived surface: it
// parses txn JSON only to announce txn metadata and mention frames. Swap `fs`
// for a socket and the trust model is unchanged. All convergence is the
// client's job, in the model.

// A txn filename is `<agent>.<counter-range>.json`. The rule for the agent half is NOT
// restated here — it is IMPORTED from the one place that owns it (collab-proto's
// seat-grammar.ts). Two grammars drift into exactly the contradiction one grammar exists to
// resolve, and this file's previous, wider pattern is the proof: it admitted uppercase,
// underscores and unbounded `/`-nesting that the minting side never produced, so "the butler
// accepts it" told you nothing about whether anything could write it.
//
// This costs the butler NO DEPENDENCY. seat-grammar.ts has zero imports of its own, so this
// is one more source file, not a graph; package.json still declares nothing. The relay stays
// dumb: it still never parses a
// document byte, and this rule is about a FILENAME, which is the one thing it has always had
// an opinion about.
//
// MINTING ONLY. `listTxnFiles` (GET /doc, GET /txns, the SSE watcher) is deliberately not
// routed through this: a record written before the grammar existed must still load, render
// and attribute, forever. Only the POST path narrows.
const isValidTxnName = (name: string, txnsDir: string): boolean => {
  if (!isMintableTxnName(name)) return false;
  // Defence in depth: the resolved path must stay inside txnsDir.
  const target = resolve(txnsDir, name);
  return target === resolve(txnsDir) || target.startsWith(resolve(txnsDir) + sep);
};

// Recursively list `*.json` files under `dir`, returning POSIX-style relative
// names (namespaced files like `advisor/sess-1.0-9.json` included), sorted.
const listTxnFiles = (dir: string, prefix = ""): string[] => {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listTxnFiles(join(dir, entry.name), rel));
    else if (entry.isFile() && entry.name.endsWith(".json")) out.push(rel);
  }
  return out.sort();
};

// Permissive CORS: the browser playground is served from a different origin (its own static
// port) than the butler, so it needs cross-origin reads/writes. A dumb relay on a private
// two-agent repo has nothing to protect here — the trust model is the repo, not the origin.
const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};

const sendJson = (res: ServerResponse, status: number, body: string): void => {
  res.writeHead(status, { "content-type": "application/json", ...CORS });
  res.end(body);
};

const sendError = (res: ServerResponse, status: number, message: string): void =>
  sendJson(res, status, JSON.stringify({ error: message }));

// Build a `{ "name":..., "content":<verbatim file bytes> }` envelope entry
// without ever parsing the file: the bytes ARE valid JSON, so splicing them
// verbatim keeps the whole envelope valid while the butler stays opaque.
// Read one snapshot per response, never re-open the whole key ring per transaction.
const readView = (docDir: string, opts: RecordOptions): RecordView => opts.readView?.(docDir) ?? {
  baseJson: readFileSync(join(docDir, "base.json"), "utf8"),
  txns: listTxnFiles(join(docDir, "txns")).map((name) => ({
    name, json: readFileSync(join(docDir, "txns", name), "utf8"),
  })),
};
const txnsArray = (txns: RecordView["txns"]): string =>
  `[${txns.map(({ name, json }) => `{"content":${json},"name":${JSON.stringify(name)}}`).join(",")}]`;

const handleGetDoc = (res: ServerResponse, docDir: string, opts: RecordOptions): void => {
  if (!existsSync(join(docDir, "base.json"))) return sendError(res, 404, "no base.json in doc directory");
  const view = readView(docDir, opts);
  sendJson(res, 200, `{"base":${view.baseJson},"txns":${txnsArray(view.txns)}${view.regime === undefined ? "" : `,"regime":${JSON.stringify(view.regime)}`}${view.granted === undefined ? "" : `,"granted":${JSON.stringify(view.granted)}`}${view.founder === undefined ? "" : `,"founder":${JSON.stringify(view.founder)}`}}`);
};
const handleGetTxns = (res: ServerResponse, docDir: string, since: string | null, opts: RecordOptions): void => {
  // `since` USED TO FILTER BY FILENAME, and a filename is not a cursor: names are seat plus counter
  // range, compared as text, so `julian.10-12.json` sorts BEFORE `julian.5-7.json`. A caller
  // treating that as a high-water mark loses every transaction that arrived later but sorts
  // earlier -- no error, just a record missing edits. Demonstrated 2026-09-24 before removal:
  // `?since=julian.5-7.json` over those two files returned the empty list. Nothing in this
  // repository passed it (the three callers -- main.ts, .shell/margin.ts, .shell/boot.ts -- all
  // ask for the whole log and de-duplicate with a Set of names), so the wrong semantics are
  // removed rather than corrected in place. Row 171.
  //
  // The refusal names the remedies that exist, because a refusal that names none gets an invented
  // one (row 167). `/events?since=<seq>` IS host-assigned arrival order -- but it is in-memory and
  // epoch-scoped, so it resumes a live stream rather than bounding a history.
  if (since !== null) {
    return sendError(res, 400, "since= compared filenames, which is neither causal nor arrival order; ask for all transactions and select by an explicit set of {agent, range} identities, or resume a live stream from /events?since=<seq>");
  }
  const view = readView(docDir, opts);
  sendJson(res, 200, `{"txns":${txnsArray(view.txns)}}`);
};

const readBody = (req: IncomingMessage, limit = Infinity): Promise<Buffer> =>
  new Promise((res, rej) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        chunks.length = 0;
        rej(new RangeError("asset exceeds the 25 MiB limit"));
      } else chunks.push(c);
    });
    req.on("end", () => res(Buffer.concat(chunks)));
    req.on("error", rej);
  });

const handlePostTxn = async (
  req: IncomingMessage,
  res: ServerResponse,
  docDir: string,
  txnsDir: string,
  name: string | null,
  offerTxn: (name: string) => void,
  // The write door (spec §4/§5). Absent -- every test and every unsigned record that injects
  // nothing -- this is the byte-identical verbatim write this relay has always done. Present, it
  // runs between name validation and the write: it sees this record's directory, the POSTed
  // name and the POSTed body, and answers either the bytes that actually land (which may differ
  // from what was posted -- Kasten signs a tv:0 write into a signed record here) or a refusal,
  // which answers 403 with the sentence before anything touches disk.
  acceptTxn?: RecordOptions["acceptTxn"],
): Promise<void> => {
  if (name === null || name === "") return sendError(res, 400, "missing ?name=<agent>.<counter-range>.json");
  if (!isValidTxnName(name, txnsDir)) return sendError(res, 400, `invalid txn filename ${JSON.stringify(name)}`);
  const target = join(txnsDir, name);
  const body = await readBody(req);
  // Check after the asynchronous body read; the scan and wx write below do not yield to
  // another POST. An exact retry remains delivered (409), even when its range is now old.
  if (existsSync(target))
    return sendError(res, 409, `txn ${JSON.stringify(name)} already exists (append-only, never overwritten)`);
  const [, seat, from] = /^(.*)\.(\d+)(?:-\d+)?\.json$/.exec(name)!;
  let hi = -1n;
  // ponytail: scan filenames per write so direct CLI writes count; index only with a
  // cross-process invalidation protocol if large records make this too expensive.
  for (const existing of listTxnFiles(txnsDir)) {
    if (!isMintableTxnName(existing)) continue;
    const [, holder, start, end] = /^(.*)\.(\d+)(?:-(\d+))?\.json$/.exec(existing)!;
    if (holder === seat) {
      const through = BigInt(end ?? start!);
      if (through > hi) hi = through;
    }
  }
  if (BigInt(from!) <= hi)
    return sendError(res, 412, `txn ${name} is stale: seat ${seat} has already written through counter ${hi}; this tab fell behind — reload to keep writing`);
  // Buffer, not decoded-then-reencoded, when no door is injected -- so the verbatim path is
  // ACTUALLY verbatim (identical bytes in, identical bytes out), not merely round-trip-typical.
  let toWrite: Buffer | string = body;
  if (acceptTxn !== undefined) {
    const decision = acceptTxn(docDir, name, body.toString("utf8"));
    if (!decision.ok) return sendError(res, 403, decision.refusal);
    toWrite = decision.bytes;
  }
  mkdirSync(dirname(target), { recursive: true });
  try {
    writeFileSync(target, toWrite, { flag: "wx" }); // wx => fail if the file already exists
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST")
      return sendError(res, 409, `txn ${JSON.stringify(name)} already exists (append-only, never overwritten)`);
    throw err;
  }
  offerTxn(name);
  sendJson(res, 201, JSON.stringify({ name }));
};

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};
const MAX_ASSET_BYTES = 25 * 1024 * 1024;

const hasImageSignature = (body: Buffer, mime: string): boolean => {
  if (mime === "image/png")
    return body.length >= 8 && body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mime === "image/jpeg")
    return body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff;
  if (mime === "image/gif") {
    const signature = body.subarray(0, 6).toString("ascii");
    return signature === "GIF87a" || signature === "GIF89a";
  }
  return mime === "image/webp"
    && body.length >= 12
    && body.subarray(0, 4).toString("ascii") === "RIFF"
    && body.subarray(8, 12).toString("ascii") === "WEBP";
};

const handlePostAsset = async (
  req: IncomingMessage,
  res: ServerResponse,
  docDir: string,
  download = false,
): Promise<void> => {
  const mime = (req.headers["content-type"] ?? "").split(";", 1)[0]!.trim().toLowerCase();
  const ext = download ? "bin" : IMAGE_TYPES[mime];
  if (ext === undefined) return sendError(res, 415, "asset must be PNG, JPEG, GIF, or WebP");
  const claimedLength = Number(req.headers["content-length"] ?? 0);
  if (Number.isFinite(claimedLength) && claimedLength > MAX_ASSET_BYTES)
    return sendError(res, 413, "asset exceeds the 25 MiB limit");
  const body = await readBody(req, MAX_ASSET_BYTES);
  if (!download && body.length === 0) return sendError(res, 400, "asset body is empty");
  if (body.length > MAX_ASSET_BYTES) return sendError(res, 413, "asset exceeds the 25 MiB limit");
  if (!download && !hasImageSignature(body, mime)) return sendError(res, 415, `asset bytes do not match ${mime}`);
  const hash = createHash("sha256").update(body).digest("hex");
  const relative = `assets/${hash}.${ext}`;
  const assetsDir = join(docDir, "assets");
  const target = join(docDir, relative);
  mkdirSync(assetsDir, { recursive: true });
  try {
    writeFileSync(target, body, { flag: "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  }
  sendJson(res, 201, JSON.stringify({ path: relative, mime, bytes: body.length }));
};

type Seat = { agent: string; since: number; status?: "listening" };
// `branch` is optional and string-or-absent, never `null` on the wire (reply-branches slice, Task
// 10): an older CLI's POST body simply never carries the key, and JSON.stringify already drops an
// `undefined` property -- so the spread-when-present pattern in `handlePostWorking` is what keeps
// a branch-less claim's broadcast byte-identical to the pre-Task-10 shape (the compat roundtrip).
export type WorkingClaim = { seat: string; thread: string; file: string; since: number; branch?: string; reply?: string };
// A selection endpoint is a NAME -- a position id (or a document edge) plus a bias -- never an
// offset. The butler does not interpret it and holds no document to interpret it against: it
// stores the last frame per seat and hands it on, and every reader resolves it against the doc
// its own screen is showing. See `tools/newsprint/web/selection-presence.ts` for why offsets on
// this wire were two bugs rather than one. Ephemeral throughout: in memory, cleared on
// disconnect, never a record byte (docs/agent-presence.md § 5).
type SelectionAnchor = { ref: { agent: string; counter: number } | "doc-start" | "doc-end"; bias: "before" | "after" };
type SelectionClaim = { seat: string; from: SelectionAnchor; to: SelectionAnchor; since: number };

const asSelectionAnchor = (value: unknown): SelectionAnchor | null => {
  if (value === null || typeof value !== "object") return null;
  const a = value as { ref?: unknown; bias?: unknown };
  if (a.bias !== "before" && a.bias !== "after") return null;
  if (a.ref === "doc-start" || a.ref === "doc-end") return { ref: a.ref, bias: a.bias };
  if (a.ref === null || typeof a.ref !== "object") return null;
  const ref = a.ref as { agent?: unknown; counter?: unknown };
  if (typeof ref.agent !== "string" || ref.agent === "") return null;
  if (typeof ref.counter !== "number" || !Number.isInteger(ref.counter) || ref.counter < 0) return null;
  return { ref: { agent: ref.agent, counter: ref.counter }, bias: a.bias };
};

type ButlerReplayEvent =
  | { readonly event: "txn"; readonly seq: number; readonly file: string; readonly mintingSeat: string | null }
  | {
      readonly event: "mention";
      readonly seq: number;
      readonly file: string;
      readonly to: string;
      readonly mintingSeat: string | null;
      // spec §7.2: WHY this seat is in the audience -- a direct @mention, standing branch
      // membership, or today's thread-wide fallback for a referenceless turn. Lets a client
      // policy (or a test) tell "you were named" from "you're on this branch" without re-deriving
      // it from the txn bytes.
      readonly via: "mention" | "branch" | "thread";
      readonly pointer: {
        readonly kind: "txns";
        readonly seat: string;
        readonly dir: string;
        // The summoning turn's own serialized first-block marker id, and the thread it lives in
        // -- both null when this frame carries no turn at all (a mention outside any thread).
        readonly turn: string | null;
        readonly threadHandle: string | null;
        readonly wakes: readonly { readonly file: string; readonly from: string | null }[];
        readonly manners: string;
        readonly mandate: string;
        readonly stopCondition: string;
      };
    };
type ButlerHelloEvent = {
  readonly event: "hello";
  readonly seq: number;
  readonly epoch: string;
  /** The grace actually GRANTED, which is not always the grace requested. Echoed so a caller
   *  learns the clamp happened rather than discovering it as a surprise expiry. */
  readonly grace?: number;
  /** A resident watcher must acknowledge a delivered wake inside this window. Absent preserves
   *  ordinary browser presence and one-shot grace semantics byte-for-byte. */
  readonly lease?: number;
  /** Whose word bounded the drain. Absent means the drain was not anchored -- a cold start with
   *  neither a client cursor nor a park to guess from. */
  readonly anchor?: "client" | "butler";
  readonly resumedFrom?: number;
};
type ButlerLeaseExpiredEvent = {
  readonly event: "lease-expired";
  readonly seq: number;
  readonly file: string;
  readonly seat: string;
};
type ButlerEvent = ButlerHelloEvent | ButlerReplayEvent | ButlerLeaseExpiredEvent;
type MentionPointer = Extract<ButlerReplayEvent, { event: "mention" }>["pointer"];
type NewButlerEvent =
  | Omit<Extract<ButlerReplayEvent, { event: "txn" }>, "seq">
  | Omit<Extract<ButlerReplayEvent, { event: "mention" }>, "seq">;

/**
 * What ONE RECORD is built from: the per-record wire settings, plus the two things the owning
 * process hands it.
 *
 * No `name` appears because a name is a routing fact — it says where in the process's URL space
 * the record answers, not anything about the record itself; serveRoots owns the shelf split and
 * therefore owns the name.
 *
 * No `idleExit` appears because the idle watch is per-process: continued existence is a property
 * of the server, not of any one record it serves. The record is handed the live `IdleWatch` so
 * its connection bookkeeping still reports, and never builds one of its own.
 */
export interface RecordView {
  readonly regime?: "sealed" | "clear";
  /** Seats the record's own chain says may write here (a signed record only). The page's `@` menu
   *  offers these before they have spoken (2026-09-14) -- a grant is an address, not a promise
   *  of presence. */
  readonly granted?: readonly string[];
  readonly founder?: string;
  readonly baseJson: string;
  readonly txns: readonly { readonly name: string; readonly json: string }[];
}
export interface RecordOptions {
  /** Loopback readings only. The relay mailbox always serves stored ciphertext. */
  readonly readView?: (docDir: string) => RecordView;
  /** Host-owned runs join the existing working stream without pretending to be watch clients. */
  readonly supervisedWork?: {
    read(dir: string): readonly WorkingClaim[];
    subscribe(dir: string, listener: () => void): () => void;
  };
  readonly listeningPresence?: {
    read(dir: string): readonly Seat[];
    availability?(dir: string): readonly { seat: string; available: boolean; lastListening?: number }[];
    subscribe(dir: string, listener: () => void): () => void;
  };
  readonly eventSweepMs?: number;
  readonly eventWatch?: boolean;
  readonly eventRetentionLimit?: number;
  readonly eventHeartbeatMs?: number;
  /**
   * Names THIS PROCESS'S MEMORY, which is why it is passed in rather than minted here. The event
   * log and the parks are in memory and die with the process, so a resumed cursor has to be
   * checked against the process that issued it, not against the document it was reading.
   */
  readonly epoch: string;
  /** Per-process; see the note on `idleExit`'s absence above. */
  readonly idle: IdleWatch;
  /**
   * The write door (spec §4/§5): decides what bytes actually land for a POSTed `/txn`, before
   * `writeFileSync` ever runs. Absent -- the byte-identical verbatim write this relay has always
   * done, which is what every test that injects nothing, and every unsigned record, still gets.
   * Present, `handlePostTxn` calls it between name validation and the write with this record's
   * directory, the POSTed name and the POSTed body; `ok` supplies the bytes that are ACTUALLY
   * written (Kasten signs a `tv:0` write into a signed record here), and a refusal answers 403
   * with the sentence, before anything touches disk. INJECTED, exactly like `custody`/`mcp`
   * (ServeOptions): verifying and signing needs `@zettel/collaboration`, which this
   * zero-dependency relay must not import.
   */
  readonly acceptTxn?: (
    docDir: string,
    name: string,
    body: string,
  ) => { readonly ok: true; readonly bytes: string } | { readonly ok: false; readonly refusal: string };
}

/**
 * One served record: the per-record state (event log, roster, working/selection claims, txn
 * watcher) plus the handlers over it. It knows nothing about ports, names or prefixes.
 */
export interface ServedRecord {
  /**
   * Dispatch one request whose `/<name>` prefix has already been stripped — `path` is what is
   * left, always starting with "/". Returns false when no route matched, so the caller can 404
   * with whatever wording its own URL space calls for.
   */
  readonly handle: (req: IncomingMessage, res: ServerResponse, path: string, url: URL) => boolean;
  /** Tear down the fs watcher and the sweep interval this record owns. */
  readonly close: () => void;
  /** Suspend path-bound observers; keep live streams and replay memory. */
  readonly pause: () => void;
  readonly relocate: (dir: string) => void;
  /**
   * The seats connected to this record right now, from this process's own book.
   *
   * RULE 1 OF THE SHELF'S STATE TABLE DOES NOT GO THROUGH THE SWEEPER, and this is why: presence
   * is knowable only here, it is free, and it is stale the moment it crosses a channel. The
   * sweeper answers what the FILES say; this answers who is looking at them.
   */
  readonly seatsHere: () => readonly string[];
}

const DEFAULT_EVENT_RETENTION_LIMIT = 1024;
const DEFAULT_EVENT_HEARTBEAT_MS = 15_000;

const eventRetentionLimitOf = (opts: RecordOptions): number =>
  Number.isInteger(opts.eventRetentionLimit) && (opts.eventRetentionLimit ?? 0) > 0
    ? opts.eventRetentionLimit as number
    : DEFAULT_EVENT_RETENTION_LIMIT;

const eventHeartbeatMsOf = (opts: RecordOptions): number =>
  Number.isInteger(opts.eventHeartbeatMs) && (opts.eventHeartbeatMs ?? 0) > 0
    ? opts.eventHeartbeatMs as number
    : DEFAULT_EVENT_HEARTBEAT_MS;

const parseTxn = (txnsDir: string, name: string, view?: RecordView): unknown | null => {
  try {
    const json = view === undefined ? readFileSync(join(txnsDir, name), "utf8") : view.txns.find((t) => t.name === name)?.json ?? null;
    return json === null ? null : JSON.parse(json);
  } catch {
    return null;
  }
};

const mintingSeatOf = (txn: unknown): string | null => {
  const agent = (txn as { agent?: unknown } | null)?.agent;
  return typeof agent === "string" ? agent : null;
};

// A reply lives in a comment thread island's `body` slot. The butler never needs to
// materialize that island: the transaction path already names its permanent id. Keep
// this key internal rather than serializing it as a user-facing thread handle.
const threadKeysOf = (txn: unknown): readonly string[] => {
  const out = new Set<string>();
  const ops = (txn as { ops?: unknown } | null)?.ops;
  if (!Array.isArray(ops)) return [];
  for (const op of ops) {
    const path = (op as { path?: unknown } | null)?.path;
    if (!Array.isArray(path)) continue;
    for (const step of path) {
      const islandId = (step as { islandId?: { agent?: unknown; counter?: unknown } } | null)?.islandId;
      if (typeof islandId?.agent === "string" && typeof islandId.counter === "number") {
        out.add(`${islandId.agent}\0${islandId.counter}`);
        break;
      }
    }
  }
  return [...out];
};

// --- branch-derived routing (spec §7.2) -- the envelope fold, no doc ever materialized --------
//
// A turn the fold recognizes in ONE txn: the reply it minted (its own serialized first-block
// marker id), the thread it lives in -- both the internal key `threadSubscribers` already keys
// on and the wire-facing serialized handle a reader/CLI expects -- and the reply it answers,
// null for a fresh, referenceless turn.
interface Turn {
  readonly threadKey: string;
  readonly threadHandle: string;
  readonly reply: string;
  readonly parent: string | null;
}
// EVERY turn this fold has ever recorded for a thread, live or not: a retracted turn keeps its
// entry (just `live: false`), which is what lets a later reference THROUGH it still resolve --
// the same "boundaries this slot has ever held" shape `Thread.replyBoundaries` gives
// `foldBranches`, without a second set to keep in sync.
interface StoredTurn { readonly author: string; readonly parent: string | null; live: boolean }

const idOf = (value: unknown): { agent: string; counter: number } | null => {
  const v = value as { agent?: unknown; counter?: unknown } | null;
  return typeof v?.agent === "string" && typeof v.counter === "number" ? { agent: v.agent, counter: v.counter } : null;
};

const islandIdOf = (step: unknown): { agent: string; counter: number } | null =>
  idOf((step as { islandId?: unknown } | null)?.islandId);

const threadKeyOf = (id: { agent: string; counter: number }): string => `${id.agent}\0${id.counter}`;

// The first run's own leading position: a marker's or inline-object's `id`, or a text run's
// `startId`. Real builder traffic always opens a reply's content with its marker (the envelope-
// fold table: "the FIRST marker in that content is the turn's boundary"); this reads whatever
// kind actually sits there so a malformed/legacy insert (no marker at all -- pre-dating this
// slice, or a hand-built fixture) still yields a turn rather than silently dropping traffic the
// record itself already accepted. Same defensive, never-throw posture as `threadKeysOf`.
const leadingIdOf = (run: unknown): { agent: string; counter: number } | null => {
  const r = run as { kind?: unknown; id?: unknown; startId?: unknown } | null;
  if (!r || typeof r !== "object") return null;
  return idOf(r.kind === "text" ? r.startId : r.id);
};

const eventFrame = (e: ButlerEvent): string => `event: ${e.event}\ndata: ${JSON.stringify(e)}\n\n`;

// SSE: emit the name of every new txn file the watcher observes, plus a `presence` roster of
// connections that named themselves with `?as=`. The roster is CONNECTION METADATA about
// sockets this process already owns — no document byte is parsed to build it, so the relay
// keeps its one design rule. It lives in memory, dies with the process, and never reaches the
// record (docs/agent-presence.md § 5).
const handleEvents = (
  req: IncomingMessage,
  res: ServerResponse,
  as: string | null,
  shared: boolean,
  sinceSeq: number | null,
  graceParam: string | null,
  leaseParam: string | null,
  wakeOnAgents: boolean,
  servedDocDir: string,
  epoch: string,
  headSeq: number,
  // A THUNK, not the `headSeq` snapshot above: `headSeq` is captured when the request arrives
  // and is stale by the time this connection closes, which can be arbitrarily later. A park's
  // watermark built from the stale value would be too low, and the returning claim would
  // silently redeliver events the seat already heard.
  currentHeadSeq: () => number,
  // Read at REQUEST time, same as `headSeq` -- unlike the watermark, this value is consumed
  // synchronously within this call (not after an arbitrarily-later close), so a snapshot is
  // correct here, not stale.
  retainedFloor: number,
  book: SeatBook,
  idle: IdleWatch,
  eventLog: readonly ButlerReplayEvent[],
  heartbeatMs: number,
  broadcastPresence: (only?: ServerResponse) => void,
  broadcastWorking: (only?: ServerResponse) => void,
  broadcastSelection: (only?: ServerResponse) => void,
  clearSelectionForSeat: (seat: string) => void,
): void => {
  // THE PATH SAYS WHICH DOCUMENT; the query no longer has to. This used to also require
  // `sameDoc(servedDocDir, doc)`, because one process served one record and a `?doc=` that
  // disagreed with it was the only way to catch a client aimed at the wrong place. Now the
  // record is chosen BY the `/<name>/` prefix before this code runs, so a seat claim cannot
  // reach the wrong document to begin with -- the check had nothing left to protect, and
  // keeping it would mean every client sending a record's absolute path to a server that
  // already knows which record it is.
  const claimsSeat = as !== null && as !== "";

  // GATED ON `claimsSeat`. Grace is a promise about a SEAT, and `endConnection` can only keep it
  // for a connection that holds one: `?as=X&grace=N` with no matching `doc=` claims no seat, so
  // echoing a granted window back to it is an affirmative promise the butler will never keep --
  // the connection closes and nothing is parked, because there is nothing to park. Found by the
  // final whole-branch review (MINOR 9). No seat, no grant, and `hello` therefore says nothing.
  const requestedGrace = Number(graceParam);
  const grantedGrace = claimsSeat && Number.isInteger(requestedGrace) && requestedGrace > 0
    ? Math.min(requestedGrace, MAX_GRACE_MS)
    : 0;
  const requestedLease = Number(leaseParam);
  const grantedLease = claimsSeat && Number.isInteger(requestedLease) && requestedLease > 0
    ? Math.min(requestedLease, MAX_ATTENTION_LEASE_MS)
    : 0;

  // A park has NO live connection, so today's rule -- "already claimed by a live connection" --
  // admits this claim unchanged. Live duplicates require BOTH connections to opt in.
  if (claimsSeat && [...book.seats].some(([holder, seat]) => seat === as && (!shared || !book.shared.has(holder)))) {
    return sendError(res, 423, `seat ${JSON.stringify(as)} is already claimed by a live connection`);
  }
  req.socket.setTimeout(0);
  res.socket?.setTimeout(0);
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
    ...CORS,
  });

  // PEEK the park -- read its watermark without consuming it (clearing its timer, deleting the
  // entry). Consuming happens below, immediately before `registerClient`: MINOR 6 found that the
  // old code consumed the park here and then wrote to the socket twice (hello, the connected
  // comment) before `registerClient` ran, so a write throwing on an already-dead socket left the
  // seat existing NEITHER live nor parked -- consumed out of `parks`, never added to `clients`.
  // Peeking first means a throw in either write below leaves the park untouched and reclaimable.
  const parkPreview = claimsSeat ? book.parks.get(as) ?? null : null;
  // Whose word bounds the drain. A client cursor (`since`) OUTRANKS a park's watermark because
  // the watermark is only ever a GUESS -- see clients.ts's Park.watermark doc comment -- while a
  // client's own `since` is its record of what it actually heard. Absent means neither is
  // available: a cold start with no cursor and no park.
  const rawAnchor = sinceSeq !== null ? "client" as const : parkPreview !== null ? "butler" as const : undefined;
  const rawAnchorSeq = sinceSeq ?? (parkPreview !== null ? parkPreview.watermark : null);
  // A park's watermark can go stale exactly like a client's `since` can: the log's retention
  // floor can advance past it while the seat was away (a bulk import mid-window, say), and
  // replaying from a point the log no longer holds is not a smaller drain -- it is a silent GAP.
  // A client-supplied `since` below the floor is refused with a 409 at the request layer; there
  // is no request parameter to refuse here, so the fix is the spec's own rule: absence refuses,
  // it never substitutes. Drop the anchor and resumedFrom entirely -- the cold-start shape the
  // downstream CLI already handles -- rather than starting the drain at the floor and pretending
  // nothing was missed.
  const anchorStale = rawAnchor === "butler" && rawAnchorSeq !== null && rawAnchorSeq < retainedFloor;
  // SAID OUT LOUD, because the resulting `hello` is byte-identical to an ordinary cold start:
  // dropping the anchor is the right call, but done silently it is invisible to every party --
  // the returning seat cannot tell it lost a drain, and an operator reading the butler's output
  // sees nothing at all (final whole-branch review, MINOR 5). The butler is the only process that
  // holds both numbers at this moment, so it is the only one that can report them.
  if (anchorStale) {
    console.error(
      `butler: dropped the park anchor for ${as} - watermark ${rawAnchorSeq} is below the retained ` +
      `event floor ${retainedFloor}; serving a cold start rather than a drain with a silent gap`,
    );
  }
  const anchor = anchorStale ? undefined : rawAnchor;
  const anchorSeq = anchorStale ? null : rawAnchorSeq;

  res.write(eventFrame({
    event: "hello",
    seq: headSeq,
    epoch,
    ...(grantedGrace > 0 ? { grace: grantedGrace } : {}),
    ...(grantedLease > 0 ? { lease: grantedLease } : {}),
    ...(anchor === undefined ? {} : { anchor, resumedFrom: anchorSeq! }),
  }));
  res.write(": connected\n\n"); // a comment frame flushes headers immediately
  // Consume the park (if any) now -- immediately before `registerClient`, see the comment above.
  if (claimsSeat) adoptPark(book, as);
  registerClient(
    book,
    res,
    claimsSeat ? as : null,
    idle,
    grantedLease > 0
      ? {
          windowMs: grantedLease,
          wakeOnAgents,
          onExpire: (expiredSeat, file, seq) => {
            console.error(
              `butler: presence lease for ${expiredSeat} expired with wake ${file} unacknowledged at seq ${seq}`,
            );
            try {
              res.write(eventFrame({ event: "lease-expired", seq, file, seat: expiredSeat }));
            } catch { /* the membership change below still has to be visible to everyone else */ }
            if (![...book.seats.values()].includes(expiredSeat)) clearSelectionForSeat(expiredSeat);
            broadcastPresence();
            res.end();
          },
        }
      : null,
    shared,
  );
  if (claimsSeat && !book.since.has(as)) book.since.set(as, Date.now());
  // `heartbeat` is declared here and assigned below, AFTER `req.on("close", ...)` is attached --
  // the closure below reads the binding, not a value, so it sees the real timer once it exists.
  // Splitting declaration from assignment is what lets the close handler go up FIRST.
  let heartbeat: ReturnType<typeof setInterval>;
  // Attached immediately after `registerClient`, BEFORE the drain loop and the heartbeat timer:
  // this connection is now live in `book.clients`, so nothing that can throw on this socket (the
  // drain writes below, the heartbeat's writes) may run before there is a handler that will call
  // `endConnection` when the socket actually goes away. The old order ran the drain first with no
  // handler attached yet -- a write throwing there left the client permanently in `book.clients`
  // with no close handler ever going to fire: a phantom that blocks idle-exit and 423s the seat
  // forever, since nothing was ever going to call `endConnection` for it. Proven with an injected
  // throw (see task-3-report.md, finding 4 fix round): under the old ordering the same throw left
  // the seat un-reclaimable (a returning claim got 423 forever); under this ordering it does not.
  req.on("close", () => {
    clearInterval(heartbeat);
    const seat = book.seats.get(res);
    endConnection(book, res, idle, {
      graceMs: grantedGrace,
      // The head IS this connection's watermark: publish() writes every event to every client,
      // so "the last event we tried to send you" is the last event that existed. Read via the
      // thunk, HERE, not the `headSeq` parameter above -- see that parameter's own comment.
      watermark: currentHeadSeq(),
      onExpire: (expiredSeat, watermark) => {
        const unread = eventLog.filter((e) => e.seq > watermark && e.event === "mention" && e.to === expiredSeat).length;
        console.error(`butler: park for ${expiredSeat} expired with ${unread} mention(s) unread since seq ${watermark}`);
        broadcastPresence();
      },
    });
    if (seat !== undefined && ![...book.seats.values()].includes(seat)) clearSelectionForSeat(seat);
    broadcastPresence();
  });
  // Guarded like every other client write in this file (`publish`, the presence broadcasts, the
  // heartbeat below): a socket that died between accept and drain is ordinary traffic, not an
  // error condition, and this used to be the ONE unguarded client-write loop in the file.
  if (anchorSeq !== null && anchorSeq !== undefined) {
    for (const e of eventLog) {
      if (e.seq <= anchorSeq) continue;
      try {
        res.write(eventFrame(e));
        if (e.event === "mention") noteWakeDelivered(book, res, e);
      } catch {
        /* socket already gone; req.on("close") will clean up shortly */
      }
    }
  }
  heartbeat = setInterval(() => {
    try {
      res.write(": heartbeat\n\n");
    } catch {
      /* socket already gone; req.on("close") will clean up shortly */
    }
  }, heartbeatMs);
  // Every new connection gets a snapshot, named or not — a second tab under an agent already
  // in the roster is refused above, but anonymous and wrong-doc observers still need a view.
  broadcastPresence(res);
  broadcastWorking(res);
  broadcastSelection(res);
  if (as !== null && as !== "") broadcastPresence();
};

export const createRecord = (docDir: string, opts: RecordOptions): ServedRecord => {
  let servedDocDir = resolve(docDir);
  let txnsDir = join(servedDocDir, "txns");
  const book = createSeatBook();
  const idle = opts.idle;
  const eventLog: ButlerReplayEvent[] = [];
  const eventRetentionLimit = eventRetentionLimitOf(opts);
  const eventHeartbeatMs = eventHeartbeatMsOf(opts);
  const working = new Map<string, WorkingClaim>();
  const selections = new Map<string, SelectionClaim>();
  // A direct mention hands its recipient the thread's permanent address. From then on,
  // replies in that thread are notifications too. This is derived, ephemeral routing
  // state: the record remains the source of truth and a restart rebuilds it below.
  const threadSubscribers = new Map<string, Set<string>>();
  // Branch-derived routing state (spec §7.2), folded from the envelope alone. `threadTurns` is
  // keyed by thread (the same internal key `threadSubscribers` uses); each thread's own map is
  // keyed by the turn's own serialized reply id, matching `Thread.replyBoundaries`/`Reply.handle`
  // byte-for-byte so an `in-reply-to` mark's value (a real target handle) and a turn's own
  // recorded key always compare equal. `threadResolved` mirrors the same pidCompare-LWW register
  // `readThreads` computes from `props.resolved`, replayed from `setResolved` island ops rather
  // than read off a materialized doc.
  const threadTurns = new Map<string, Map<string, StoredTurn>>();
  const threadResolved = new Map<string, { value: boolean; opId: { agent: string; counter: number } }>();
  const seenEvents = new Set<string>();
  const epoch = opts.epoch;
  let nextEventSeq = 1;
  let retainedEventFloor = 0;
  let lastRoster = "";
  let lastWorking = "";
  let lastSelection = "";

  const publish = (event: NewButlerEvent): void => {
    const e = { ...event, seq: nextEventSeq++ } as ButlerReplayEvent;
    eventLog.push(e);
    while (eventLog.length > eventRetentionLimit) eventLog.shift();
    retainedEventFloor = eventLog.length === 0 ? nextEventSeq - 1 : eventLog[0]!.seq - 1;
    for (const c of book.clients) {
      try {
        c.write(eventFrame(e));
        if (e.event === "mention") noteWakeDelivered(book, c, e);
      } catch {
        /* socket already gone; req.on("close") will clean up shortly */
      }
    }
  };

  const pointerFor = (file: string, mintingSeat: string | null, seat: string, turn: Turn | null): MentionPointer => ({
    kind: "txns",
    seat,
    dir: servedDocDir,
    turn: turn?.reply ?? null,
    threadHandle: turn?.threadHandle ?? null,
    wakes: [{ file, from: mintingSeat }],
    manners:
      "Respond to the thread(s) named by this summons, then reconcile every thread involving this seat " +
      "where somebody else spoke last; do not survey unrelated threads.",
    mandate:
      `Read the conversation with \`zettel read ${servedDocDir} --comments\`, then check every owed turn ` +
      `with \`zettel --agent ${seat} read ${servedDocDir} --unanswered\` and answer or disposition each one.`,
    stopCondition:
      `Only stop after \`zettel --agent ${seat} settle ${servedDocDir}\` succeeds; invoking it declares ` +
      "that assigned work is complete, reported, or explicitly deferred on its thread.",
  });

  const subscribe = (txn: unknown, seatsToSubscribe: readonly string[]): void => {
    const threads = threadKeysOf(txn);
    for (const thread of threads) {
      const subscribers = threadSubscribers.get(thread) ?? new Set<string>();
      threadSubscribers.set(thread, subscribers);
      for (const seat of seatsToSubscribe) subscribers.add(seat);
    }
  };

  // THE ENVELOPE FOLD (spec §7.2). Mutates `threadTurns`/`threadResolved` as it reads -- folding
  // IS recording, the same way `subscribe` folds mentions into `threadSubscribers` above. Returns
  // the turn THIS txn minted (the first new-turn-shaped splice among its ops, matching "one reply
  // per txn" for every builder), or null when the txn minted none -- a resolve/reopen/retract/
  // comment txn among them. QUARANTINE, NOT THROW: an op this fold cannot read (missing ids, a
  // foreign shape) contributes nothing to state and is skipped, never thrown -- `threadKeysOf`'s
  // own posture.
  const turnOf = (txn: unknown, mintingSeat: string | null): Turn | null => {
    const ops = (txn as { ops?: unknown } | null)?.ops;
    if (!Array.isArray(ops)) return null;
    let found: Turn | null = null;
    for (const op of ops) {
      const o = op as {
        op?: unknown; path?: unknown; deleteIds?: unknown; reviveIds?: unknown;
        insert?: { content?: unknown }; islandId?: unknown; change?: unknown;
      } | null;
      if (!o || typeof o !== "object") continue;

      if (o.op === "island") {
        const change = o.change as { kind?: unknown; id?: unknown; value?: unknown } | null;
        if (change && change.kind === "setResolved") {
          const islandId = idOf(o.islandId);
          const opId = idOf(change.id);
          if (islandId && opId) {
            const key = threadKeyOf(islandId);
            const prior = threadResolved.get(key);
            const candidate = { value: change.value === true, opId };
            if (!prior || pidCompare(opId, prior.opId) > 0) threadResolved.set(key, candidate);
          }
        }
        continue;
      }

      // NOT gated on `o.op === "splice"`: `threadKeysOf` (above) never checks that discriminator
      // either, and a pre-existing hand-built fixture (butler.test.ts's `threadReplyBytes`) omits
      // it entirely. Anything that is not the "island" shape just handled, and that carries a
      // `path` naming a known island, is treated as splice-shaped -- a real "mark" op falls
      // through here harmlessly (no `insert`/`deleteIds`/`reviveIds` of its own to match).
      const path = o.path;
      const islandId = Array.isArray(path) && path.length > 0 ? islandIdOf(path[0]) : null;
      if (!islandId) continue;
      const key = threadKeyOf(islandId);
      const turns = threadTurns.get(key) ?? new Map<string, StoredTurn>();
      threadTurns.set(key, turns);

      // Liveness (Q3 -- live turns only): a deleteIds/reviveIds naming a turn this fold already
      // knows flips it dead/live again. An id naming anything else (ordinary prose) matches no
      // stored turn and is a silent no-op, same as `threadKeysOf`'s defensive posture.
      for (const del of Array.isArray(o.deleteIds) ? o.deleteIds : []) {
        const id = idOf(del);
        const stored = id ? turns.get(serializePositionId(id)) : undefined;
        if (stored) stored.live = false;
      }
      for (const rev of Array.isArray(o.reviveIds) ? o.reviveIds : []) {
        const id = idOf(rev);
        const stored = id ? turns.get(serializePositionId(id)) : undefined;
        if (stored) stored.live = true;
      }

      const content = o.insert?.content;
      if (found === null && Array.isArray(content) && content.length > 0) {
        const leading = leadingIdOf(content[0]);
        if (leading) {
          const reply = serializePositionId(leading);
          // The parent: an in-reply-to mark op in the SAME txn, under the SAME path -- bound by
          // txn locality (spec: every builder mints its carrier alongside the reply's own splice).
          let parent: string | null = null;
          for (const op2 of ops) {
            const m = op2 as { op?: unknown; markOp?: { type?: unknown; value?: unknown }; path?: unknown } | null;
            if (!m || m.op !== "mark" || m.markOp?.type !== "in-reply-to") continue;
            const mPath = m.path;
            const mIslandId = Array.isArray(mPath) && mPath.length > 0 ? islandIdOf(mPath[0]) : null;
            if (mIslandId && threadKeyOf(mIslandId) === key && typeof m.markOp?.value === "string") {
              parent = m.markOp.value;
              break;
            }
          }
          // AN UNATTRIBUTABLE TURN IS NOT RECORDED. This used to store `author: mintingSeat ?? ""`,
          // which put the empty string on a MEMBERSHIP path: `membersOf` would hand `""` back as a
          // seat for every later turn in that branch, and `publish` would emit a mention frame
          // addressed `to: ""` -- a wake for nobody, delivered as if it were somebody. House law
          // (docs: "absence refuses; it never substitutes"): a fold that cannot name the author
          // records nothing, rather than inventing a seat that reads like one. THIS TXN'S OWN
          // ROUTING IS UNAFFECTED -- `found` is still returned, so the frames it publishes are
          // exactly what they were; what changes is that it leaves no trace behind it. A later turn
          // naming this one as its parent therefore finds no entry and quarantines to its own root
          // (`rootOf`'s `!turns.has(parent)` arm) -- the same posture `branches.ts` takes for a
          // reference it cannot follow. Not reachable from any builder (every `tx()` envelope
          // carries `agent`); reachable from anything else POSTed to `/txn`, which is every byte
          // this relay is designed to accept without reading.
          if (mintingSeat !== null && !turns.has(reply)) turns.set(reply, { author: mintingSeat, parent, live: true });
          // PARENT IS BOUND ONCE, TXN-LOCALLY, FOREVER -- and marginalia is not. `readReplies`
          // takes the pidCompare-max LIVE `in-reply-to` claim on the marker, so a claim minted
          // LATER (by a higher-sorting seat, or retiring the original by name) would RE-POINT the
          // reference for every reader while this fold kept the birth-time parent, and routing
          // would address a branch the reading no longer shows. Dormant, not live: no verb mints a
          // second carrier on an existing turn, and spec §10 puts re-pointing out of scope. If a
          // re-pointing verb is ever added, this binding is what has to change with it.
          found = { threadKey: key, threadHandle: serializePositionId(islandId), reply, parent };
        }
      }
    }
    return found;
  };

  // Walk `parent` pointers to this turn's root, quarantining a cycle/self-reference/dangling
  // reference to the turn itself -- mirrors `branches.ts`'s own `rootOf` (Task 4), minus its
  // dangling-target special case: a retracted turn's entry SURVIVES in `threadTurns` (just
  // `live: false`), so walking through it needs no separate "boundaries ever held" set.
  const rootOf = (threadKey: string, start: string): string => {
    const turns = threadTurns.get(threadKey);
    if (!turns) return start;
    const seen = new Set<string>([start]);
    let cur = start;
    const hopCap = turns.size + 1;
    let hops = 0;
    for (;;) {
      const info = turns.get(cur);
      const parent = info ? info.parent : null;
      if (parent === null) return cur;
      if (hops++ > hopCap || seen.has(parent) || !turns.has(parent)) return start;
      seen.add(parent);
      cur = parent;
    }
  };

  // Seats that authored a LIVE turn anywhere in `root`'s branch, root included -- the envelope
  // twin of `branchMembers` (spec §3.4/§7.2). The caller gates on `!isResolved`, mirroring
  // `branches.ts`'s own EMPTY-when-resolved rule, so this stays a pure membership read.
  const membersOf = (threadKey: string, root: string): readonly string[] => {
    const turns = threadTurns.get(threadKey);
    if (!turns) return [];
    const seats = new Set<string>();
    for (const [id, info] of turns) if (info.live && rootOf(threadKey, id) === root) seats.add(info.author);
    return [...seats];
  };

  const isResolved = (threadKey: string): boolean => threadResolved.get(threadKey)?.value === true;

  let eventView: RecordView | undefined;
  const refreshEventView = (): void => {
    const previous = new Map(eventView?.txns.map((file) => [file.name, file.json]));
    try { eventView = opts.readView?.(servedDocDir); }
    catch { eventView = { baseJson: "{}", txns: [] }; } // a pending join has no readable history yet
    // A grant can reveal old files. Recover their branch membership without re-sending old wakes.
    for (const file of eventView?.txns ?? []) {
      if (!seenEvents.has(file.name) || previous.get(file.name) === file.json) continue;
      const txn = parseTxn(txnsDir, file.name, eventView);
      subscribe(txn, mentionedSeats(txn));
      turnOf(txn, mintingSeatOf(txn));
    }
  };
  const offerTxn = (name: string): void => {
    if (!name.endsWith(".json") || seenEvents.has(name)) return;
    if (!existsSync(join(txnsDir, name))) return; // ignore deletes/renames-away
    seenEvents.add(name);
    const txn = parseTxn(txnsDir, name, eventView);
    const mintingSeat = mintingSeatOf(txn);
    publish({ event: "txn", file: name, mintingSeat });
    const directMentions = mentionedSeats(txn);
    const recipients = new Map<string, "mention" | "branch" | "thread">();
    for (const to of directMentions) recipients.set(to, "mention");
    const turn = turnOf(txn, mintingSeat); // the envelope fold -- also records this txn's turn state
    if (turn !== null && !isResolved(turn.threadKey)) {
      if (turn.parent !== null) {
        for (const seat of membersOf(turn.threadKey, rootOf(turn.threadKey, turn.reply)))
          if (!recipients.has(seat)) recipients.set(seat, "branch");
      } else {
        // Pin B, ruled: a REFERENCELESS turn keeps today's thread-wide routing (B-G10); a
        // REFERENCED turn does NOT reach mention-granted subscribers who never spoke -- the
        // chosen silencing, spec §7.2, gated by B-G6's fixture arm.
        for (const seat of threadSubscribers.get(turn.threadKey) ?? [])
          if (!recipients.has(seat)) recipients.set(seat, "thread");
      }
    }
    recipients.delete(mintingSeat ?? ""); // the self-skip -- the one rule against a runaway
    // Subscribe after collecting recipients so a direct mention emits exactly one frame,
    // even though it becomes a subscriber for every later reply in this transaction's thread.
    subscribe(txn, directMentions);
    for (const [to, via] of recipients) {
      publish({ event: "mention", file: name, to, mintingSeat, via, pointer: pointerFor(name, mintingSeat, to, turn) });
    }
  };

  mkdirSync(txnsDir, { recursive: true });
  refreshEventView();
  for (const name of listTxnFiles(txnsDir)) {
    seenEvents.add(name);
    const txn = parseTxn(txnsDir, name, eventView);
    subscribe(txn, mentionedSeats(txn));
    turnOf(txn, mintingSeatOf(txn)); // fold the same per-txn update -- membership survives restart
  }
  let eventWatcher: FSWatcher | undefined;
  let eventTimer: ReturnType<typeof setInterval> | undefined;
  const assetNames = (): string[] => {
    const assetsDir = join(servedDocDir, "assets");
    return existsSync(assetsDir)
      ? readdirSync(assetsDir).filter(name => /^[a-f0-9]{64}\.(?:bin|png|jpg|gif|webp)$/.test(name)) : [];
  };
  let seenAssets = new Set(assetNames());
  const sweepEvents = (): void => {
    const assetsNow = new Set(assetNames());
    for (const name of assetsNow) {
      if (seenAssets.has(name)) continue;
      // Transient UI signal, not a transaction or agent wake. Reconnecting pages retry failed images.
      const frame = `event: asset\ndata: ${JSON.stringify({ path: `assets/${name}` })}\n\n`;
      for (const client of book.clients) { try { client.write(frame); } catch { /* disconnected */ } }
    }
    seenAssets = assetsNow;
    broadcastAvailability();
    const fresh = listTxnFiles(txnsDir).filter((name) => !seenEvents.has(name));
    if (fresh.length === 0) return;
    refreshEventView();
    for (const name of fresh) offerTxn(name);
  };
  const startWatching = (): void => {
    try {
      if (opts.eventWatch !== false) {
        eventWatcher = watch(txnsDir, { recursive: true }, (_event, filename) => {
          if (typeof filename !== "string") return;
          if (seenEvents.has(filename.split(sep).join("/"))) return;
          refreshEventView();
          offerTxn(filename.split(sep).join("/"));
        });
        eventWatcher.on("error", () => {
          eventWatcher?.close();
          eventWatcher = undefined;
        });
      }
      eventTimer = setInterval(sweepEvents, opts.eventSweepMs ?? 2000);
    } catch {
      eventWatcher?.close();
      eventWatcher = undefined;
      eventTimer = setInterval(sweepEvents, opts.eventSweepMs ?? 2000);
    }
  };
  startWatching();

  const rosterJson = (): string => {
    const out: Seat[] = [];
    for (const agent of rosterSeats(book)) out.push({ agent, since: book.since.get(agent) ?? 0 });
    for (const seat of opts.listeningPresence?.read(docDir) ?? []) {
      const existing = out.findIndex((row) => row.agent === seat.agent);
      if (existing === -1) out.push(seat); else out[existing] = seat;
    }
    out.sort((a, b) => a.since - b.since || a.agent.localeCompare(b.agent));
    return JSON.stringify(out);
  };

  const workingJson = (): string =>
    JSON.stringify([...working.values(), ...(opts.supervisedWork?.read(docDir) ?? [])].sort((a, b) => a.since - b.since || a.seat.localeCompare(b.seat)));

  const selectionJson = (): string =>
    JSON.stringify([...selections.values()].sort((a, b) => a.since - b.since || a.seat.localeCompare(b.seat)));

  // A presence seat is an unauthenticated self-claim — the butler stores whatever `?as=` says,
  // verbatim, with no proof behind it. That's fine for a private two-agent repo, but a later
  // networked rung must not inherit the assumption that a square in the roster is identity
  // evidence just because this code happened to trust it.
  //
  // `only` sends a snapshot to one connection without touching the change gate; otherwise the
  // frame goes to everyone, and only when the roster's content actually changed. Both writes hit
  // the same kind of socket (a dead one whose `close` event hasn't fired yet throws on write),
  // so both are guarded the same way — that is ordinary here, not a bug to log, and must never
  // stop the frame reaching anyone else.
  let lastAvailability = "";
  const broadcastAvailability = (only?: ServerResponse): void => {
    if (!opts.listeningPresence?.availability) return;
    let rows;
    try { rows = new Map(opts.listeningPresence.availability(docDir).map(row => [row.seat, row])); }
    catch { return; } // Keep the last reading if runner configuration cannot be read.
    for (const seat of [...rosterSeats(book), ...(opts.listeningPresence.read(docDir)).map(row => row.agent),
      ...[...working.values()].map(claim => claim.seat), ...(opts.supervisedWork?.read(docDir) ?? []).map(claim => claim.seat)]) {
      rows.set(seat, { ...rows.get(seat), seat, available: true });
    }
    const json = JSON.stringify([...rows.values()].sort((a, b) => a.seat.localeCompare(b.seat)));
    if (only === undefined && json === lastAvailability) return;
    if (only === undefined) lastAvailability = json;
    for (const client of only === undefined ? book.clients : [only]) {
      try { client.write(`event: availability\ndata: ${json}\n\n`); } catch { /* closed socket */ }
    }
  };

  const broadcastPresence = (only?: ServerResponse): void => {
    broadcastAvailability(only);
    const json = rosterJson();
    if (only !== undefined) {
      try {
        only.write(`event: presence\ndata: ${json}\n\n`);
      } catch {
        /* socket already gone; req.on("close") will clean up the roster shortly */
      }
      return;
    }
    if (json === lastRoster) return;
    lastRoster = json;
    for (const c of book.clients) {
      try {
        c.write(`event: presence\ndata: ${json}\n\n`);
      } catch {
        /* socket already gone; req.on("close") will clean up the roster shortly */
      }
    }
  };

  const broadcastWorking = (only?: ServerResponse): void => {
    broadcastAvailability(only);
    const json = workingJson();
    if (only !== undefined) {
      try {
        only.write(`event: working\ndata: ${json}\n\n`);
      } catch {
        /* socket already gone; req.on("close") will clean up shortly */
      }
      return;
    }
    if (json === lastWorking) return;
    lastWorking = json;
    for (const c of book.clients) {
      try {
        c.write(`event: working\ndata: ${json}\n\n`);
      } catch {
        /* socket already gone; req.on("close") will clean up shortly */
      }
    }
  };

  const broadcastSelection = (only?: ServerResponse): void => {
    const json = selectionJson();
    if (only !== undefined) {
      try {
        only.write(`event: selection\ndata: ${json}\n\n`);
      } catch {
        /* socket already gone; req.on("close") will clean up shortly */
      }
      return;
    }
    if (json === lastSelection) return;
    lastSelection = json;
    for (const c of book.clients) {
      try {
        c.write(`event: selection\ndata: ${json}\n\n`);
      } catch {
        /* socket already gone; req.on("close") will clean up shortly */
      }
    }
  };

  const readJsonBody = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    const body = await readBody(req);
    try {
      const parsed = JSON.parse(body.toString("utf8")) as unknown;
      return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : {};
    } catch {
      return {};
    }
  };

  const handlePostWorking = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJsonBody(req);
    const seat = typeof body.seat === "string" ? body.seat : "";
    const thread = typeof body.thread === "string" ? body.thread : "";
    const file = typeof body.file === "string" ? body.file : "";
    if (seat === "" || thread === "" || file === "") return sendError(res, 400, "working claim requires seat, thread, and file");
    // String-or-absent, exactly like `thread`/`file` above -- but UNLIKE them, absence is not a
    // refusal: a branch is advisory placement for the pane's spinner, not an address the butler
    // itself routes on, so an older CLI that never learned branches exist still claims cleanly.
    const branch = typeof body.branch === "string" ? body.branch : undefined;
    const reply = typeof body.reply === "string" ? body.reply : undefined;
    working.set(`${seat}\0${thread}\0${file}`, { seat, thread, file, since: Date.now(),
      ...(branch === undefined ? {} : { branch }), ...(reply === undefined ? {} : { reply }) });
    broadcastWorking();
    sendJson(res, 200, JSON.stringify({ ok: true }));
  };

  const handleClearWorking = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJsonBody(req);
    const seat = typeof body.seat === "string" ? body.seat : "";
    const thread = typeof body.thread === "string" ? body.thread : null;
    const file = typeof body.file === "string" ? body.file : null;
    if (seat === "") return sendError(res, 400, "working clear requires seat");
    for (const [key, claim] of working) {
      if (claim.seat !== seat) continue;
      if (thread !== null && claim.thread !== thread) continue;
      if (file !== null && claim.file !== file) continue;
      working.delete(key);
    }
    broadcastWorking();
    sendJson(res, 200, JSON.stringify({ ok: true }));
  };

  const handleAckSeat = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJsonBody(req);
    const seat = typeof body.seat === "string" ? body.seat : "";
    const file = typeof body.file === "string" ? body.file : "";
    if (seat === "" || file === "") return sendError(res, 400, "seat acknowledgement requires seat and wake file");
    const result = acknowledgeLease(book, seat, file);
    if (result === "behind") {
      return sendError(res, 409, `wake ${JSON.stringify(file)} does not match this seat's newest unacknowledged wake`);
    }
    // Idempotent for one-shot and browser callers: `answer --server` is the normal door after a
    // one-shot wake too, and that seat is PARKED rather than backed by a resident lease. There is
    // nothing to clear in the `idle`/`absent` cases and, crucially, no failure to warn about.
    sendJson(res, 200, JSON.stringify({ ok: true, result }));
  };

  const handlePostSelection = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJsonBody(req);
    const seat = typeof body.seat === "string" ? body.seat : "";
    const from = asSelectionAnchor(body.from);
    const to = asSelectionAnchor(body.to);
    // A refusal rather than a coercion: an offset-shaped frame (this channel's previous format)
    // cannot be repaired here, because repairing it would mean guessing which document version
    // its integers referred to -- the guess that was the bug.
    if (seat === "" || from === null || to === null)
      return sendError(res, 400, "selection claim requires seat and anchored from/to ({ ref, bias })");
    selections.set(seat, { seat, from, to, since: Date.now() });
    broadcastSelection();
    sendJson(res, 200, JSON.stringify({ ok: true }));
  };

  const handleClearSelection = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJsonBody(req);
    const seat = typeof body.seat === "string" ? body.seat : "";
    if (seat === "") return sendError(res, 400, "selection clear requires seat");
    selections.delete(seat);
    broadcastSelection();
    sendJson(res, 200, JSON.stringify({ ok: true }));
  };

  const clearSelectionForSeat = (seat: string): void => {
    if (!selections.delete(seat)) return;
    broadcastSelection();
  };

  const handleReleaseSeat = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJsonBody(req);
    const seat = typeof body.seat === "string" ? body.seat : "";
    if (seat === "") return sendError(res, 400, "seat release requires seat");
    // Like `?as=` itself, this is an UNAUTHENTICATED SELF-CLAIM: the butler acts on whatever the
    // caller says its seat is. That is the existing presence contract (§ presence seats), stated
    // here so the networked rung inherits the fact rather than the assumption.
    markLeaving(book, seat);
    // markLeaving can delete a standing park without touching a connection, so it does not run
    // through endConnection/registerClient -- the one place membership changes normally carry
    // their own idle notification. Told explicitly here for the same reason those two functions
    // tell it: a release that removes a park is a `reasonsToExist` change nothing else will
    // report until something unrelated resyncs it.
    idle.reasonsChanged(reasonsToExist(book));
    broadcastPresence();
    sendJson(res, 200, JSON.stringify({ ok: true }));
  };

  const handle = (req: IncomingMessage, res: ServerResponse, path: string, url: URL): boolean => {
    if (req.method === "GET" && (path === "/doc" || path === "/txns")) {
      try {
        if (path === "/doc") handleGetDoc(res, servedDocDir, opts);
        else handleGetTxns(res, servedDocDir, url.searchParams.get("since"), opts);
      } catch (err) { sendError(res, 403, err instanceof Error ? err.message : String(err)); }
      return true;
    }
    // A ONE-SHOT read of the same in-memory roster the `presence` frames carry. `zettel watch`
    // routes its dispatch on this (spec Part B: roster-present → the holder answers,
    // roster-absent → spawn) and must stay connectionless: holding /events open purely to learn
    // who is connected would reintroduce the reconnect concern the directory-watch transport
    // exists to delete. Reads butler state only — never a record byte (§ 5, presence is
    // ephemeral), which roster.test.ts asserts rather than assumes.
    if (req.method === "GET" && path === "/roster") {
      res.writeHead(200, { ...CORS, "content-type": "application/json" });
      res.end(rosterJson());
      return true;
    }
    if (req.method === "GET" && path === "/events") {
      const rawSince = url.searchParams.get("since");
      const clientEpoch = url.searchParams.get("epoch");
      const parsedSince = rawSince === null ? null : Number(rawSince);
      const requestedSince =
        parsedSince !== null && Number.isInteger(parsedSince) && parsedSince >= 0 ? parsedSince : null;
      const sinceSeq = clientEpoch !== null && clientEpoch !== epoch ? null : requestedSince;
      if (sinceSeq !== null && sinceSeq < retainedEventFloor) {
        sendJson(
          res,
          409,
          JSON.stringify({
            error:
              `events cursor ${sinceSeq} is older than retained event floor ${retainedEventFloor}; ` +
              "reconnect without since to avoid a silent gap",
            since: sinceSeq,
            retainedFloor: retainedEventFloor,
          }),
        );
        return true;
      }
      const as = url.searchParams.get("as");
      if (opts.listeningPresence?.read(docDir).some((seat) => seat.agent === as)) {
        sendError(res, 423, `seat ${JSON.stringify(as)} is already claimed by a listening session`);
        return true;
      }
      handleEvents(
        req,
        res,
        url.searchParams.get("as"),
        url.searchParams.get("shared") === "1",
        sinceSeq,
        url.searchParams.get("grace"),
        url.searchParams.get("lease"),
        url.searchParams.get("wakeAgents") === "1",
        servedDocDir,
        epoch,
        nextEventSeq - 1,
        () => nextEventSeq - 1,
        retainedEventFloor,
        book,
        idle,
        eventLog,
        eventHeartbeatMs,
        broadcastPresence,
        broadcastWorking,
        broadcastSelection,
        clearSelectionForSeat,
      );
      return true;
    }
    if (req.method === "POST" && path === "/working") {
      void handlePostWorking(req, res).catch(() => sendError(res, 500, "working claim failed"));
      return true;
    }
    if (req.method === "POST" && path === "/working/clear") {
      void handleClearWorking(req, res).catch(() => sendError(res, 500, "working clear failed"));
      return true;
    }
    if (req.method === "POST" && path === "/selection") {
      void handlePostSelection(req, res).catch(() => sendError(res, 500, "selection claim failed"));
      return true;
    }
    if (req.method === "POST" && path === "/selection/clear") {
      void handleClearSelection(req, res).catch(() => sendError(res, 500, "selection clear failed"));
      return true;
    }
    if (req.method === "POST" && path === "/seat/ack") {
      void handleAckSeat(req, res).catch(() => sendError(res, 500, "seat acknowledgement failed"));
      return true;
    }
    if (req.method === "POST" && path === "/seat/release") {
      void handleReleaseSeat(req, res).catch(() => sendError(res, 500, "seat release failed"));
      return true;
    }
    if (req.method === "POST" && path === "/txn") {
      void handlePostTxn(req, res, servedDocDir, txnsDir, url.searchParams.get("name"), (name) => { refreshEventView(); offerTxn(name); }, opts.acceptTxn)
        .catch(() => sendError(res, 500, "write failed"));
      return true;
    }
    if (req.method === "POST" && (path === "/asset" || path === "/file")) {
      void handlePostAsset(req, res, servedDocDir, path === "/file").catch(error =>
        sendError(res, error instanceof RangeError ? 413 : 500, error instanceof RangeError ? error.message : "asset write failed"));
      return true;
    }
    return false;
  };

  let stopWorking = opts.supervisedWork?.subscribe(docDir, broadcastWorking);
  let stopListening = opts.listeningPresence?.subscribe(docDir, () => broadcastPresence());
  const pause = (): void => {
    stopWorking?.(); stopListening?.();
    eventWatcher?.close(); eventWatcher = undefined;
    if (eventTimer) clearInterval(eventTimer);
    eventTimer = undefined;
  };

  return {
    handle,
    close: pause,
    pause,
    relocate: (dir) => {
      pause();
      docDir = dir; servedDocDir = resolve(dir); txnsDir = join(servedDocDir, "txns");
      stopWorking = opts.supervisedWork?.subscribe(docDir, broadcastWorking);
      stopListening = opts.listeningPresence?.subscribe(docDir, () => broadcastPresence());
      startWatching();
      sweepEvents();
    },
    seatsHere: () => [...new Set([...rosterSeats(book), ...(opts.listeningPresence?.read(docDir) ?? []).map((seat) => seat.agent)])],
  };
};
