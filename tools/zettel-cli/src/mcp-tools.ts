import { editBlocks, wrapBlocks } from "./mcp-edits.ts";
import { bodyBlocksSchema, replyBlocksSchema, bodyBlocks, replyBlocks, movedSince, structuredBody, structuredThreads, spanSchema } from "./mcp-blocks.ts";
import { changeSetFromNames } from "./change-set-args.ts";
import { notebookName } from "./notebooks.ts";
import { requireReplyAssets } from "./image.ts";
import { recordCopies } from "./shelf-names.ts";
import { appendPlacement, currentReading, resolveReading } from "./structured-writes.ts";
import { parse as parseMarkdown } from "@zettel/markdown";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  Client, classifyRecord, epochsOf, sealedToOthers, emptyMarkdownRefusal, foundingTxnFile, noKeyToReadSentence, parseAnyTxn, recordIdOf,
  txnFromJson, type InputBlockSpec, type TxnFile,
} from "@zettel/collaboration";
import {
  isRewrite, mentionableSeats, mentionedSeats, questionCardOf, readThreads, seatsInDoc,
  unlinkedMentions, unlinkedMentionRefusal, type ReplyInputBlock,
} from "@zettel/marginalia";
import { attributesAt, materialize, serializePositionId, type Doc } from "@zettel/model";
import { readDir, writeTxn, withTxnMessage } from "./doc-io.ts";
import { owedNotice } from "./owed-notice.ts";
import { blockReading, bodyReadings, renderBody, renderThreads, type BlockReading } from "./reading.ts";
import { findReadings, renderFindText } from "./find.ts";
import { requireHandle, resolveHandle } from "./handles.ts";
import { deleteBids, survivorsOf, survivorLines } from "./write-survivors.ts";
import {
  checkGrantRules, grantAtDoor, revokeAtDoor, writeAtDoor, type OnLanded, type WriteReceipt,
} from "./identity-door.ts";
import { membersOf, viewsOf } from "./epoch-keys.ts";
import { hasKeyFor, introduceSeat, keyFor } from "./keystore.ts";

import { unansweredFor } from "./unanswered.ts";
import { landedStateOf } from "./landed-state.ts";
import type { Waiters, WaitEvent } from "./mcp-wait.ts";
import { branchRootFor } from "./branch-root.ts";
import { relayClient } from "./relay-client.ts";
import { syncOnce } from "./sync-engine.ts";
import { acceptTxn } from "./txn-door.ts";
import { loadBinding, saveBinding, RecordIdCollision, type SyncBinding } from "./sync-state.ts";
import {
  joinHeldDir, mintInvite, parseInvite, pendingSeatsFor, redeemPayload,
} from "./invite.ts";
import type { CustodyHandlers } from "./custody.ts";
import type { McpCtx, McpRecordEntry, McpTool } from "./mcp.ts";
import { openRecord } from "./open-record.ts";
import type { RecordReadings } from "./record-readings.ts";

// THE FIRST CALLER (spec §6). Every tool is a thin wrapper over the same Client verbs the CLI
// uses — cmdComment's mint-both-then-write-both shape included — so no second write model is
// born here (ADR 026 stays unimplemented, deliberately).

// WRITES SERIALIZE PER RECORD. Two concurrent writes under one seat would mint the same
// counter; the second writeTxn would refuse on wx (safe — the record cannot corrupt), but a
// refusal for a race the host caused is the host's to prevent. A promise chain per dir is the
// whole lock; the map is module-level because the host is one process.
//
// `act` may return `T` OR `Promise<T>` — every write tool but `zettel_share` returns a plain
// string synchronously; `zettel_share` awaits a relay round-trip (mailbox create, `syncOnce`)
// INSIDE its locked section, so its own `act` is `async`. `.then(act, act)` flattens either
// shape into the identical `Promise<T>` this function has always returned.
const locks = new Map<string, Promise<unknown>>();
/** One write through the door, with this host's identity and sync already bound — what a tool
 *  body is handed by `withWrites` below, so no tool can forget to thread either.
 *
 *  It takes the tool's own `Client`, NOT a transaction set (fix round 1, Critical 1). A set is a
 *  snapshot, and a tool that mints two files from one Client — `zettel_comment` mints a thread and
 *  its first reply, `zettel_ask` a question and its marks — used to hand BOTH door calls the SAME
 *  stale one. Handing over the Client instead makes the stale-set mistake unspellable: the door
 *  call reads the directory itself, and the Client is exactly what knows the counters minted in
 *  this turn but not yet landed. */
type DoorWrite = (dir: string, file: TxnFile, seat: string, client: Client) => WriteReceipt;

const withLock = <T>(dir: string, act: () => T | Promise<T>): Promise<T> => {
  const prev = locks.get(dir) ?? Promise.resolve();
  const next = prev.then(act, act);
  locks.set(dir, next.then(() => undefined, () => undefined));
  return next;
};

const found = (ctx: McpCtx, name: unknown): McpRecordEntry => {
  if (typeof name !== "string" || name === "") throw new Error("name the record: {\"record\": …}");
  const hit = ctx.resolveDir(name);
  if (hit === null) throw new Error(`no record named ${JSON.stringify(name)} on this shelf`);
  return hit;
};

/** An optional boolean argument. Absent is `false`; anything that is not a boolean is refused by
 *  name rather than coerced — a caller who typed `"true"` meant something, and silently reading it
 *  as truthy (or as false) would seal or unseal a record on a guess. */
const asFlag = (args: Record<string, unknown>, key: string): boolean => {
  const v = args[key];
  if (v === undefined) return false;
  if (typeof v !== "boolean") throw new Error(`${key} must be a boolean: {"${key}": true|false}`);
  return v;
};

const asString = (args: Record<string, unknown>, key: string): string => {
  const v = args[key];
  if (typeof v !== "string" || v === "") throw new Error(`${key} is required: {"${key}": …}`);
  return v;
};
// `zettel_join`'s default held-record name when no `name` arg is given: the promised seat, made
// filesystem/shelf-safe -- a slash seat's own convention (`cc/x`) would otherwise be read as a
// nested path by `recordDirName`.
const slugify = (seat: string): string => {
  const s = seat.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return s === "" ? "invite" : s;
};
// Returns the Client alongside the SAME `txns` it was built from — WHOLE-SET, so a write door
// can classify the record (signed/unsigned/malformed-signed, spec §2/§4) without a second
// `readDir` — and `unverified`: on a signed record, the names of any file `classifyRecord`
// quarantines (task-6 review Finding 1 / controller Ruling 9). The `Client` itself is built ONLY
// from the fold's `valid` subset when the record is signed, never the raw directory contents —
// so its replayed doc is, BY CONSTRUCTION, the SAME doc `readRecord` computes from the same files:
// a quarantine-worthy `tv:1` file (tampering, a future unverified sync/relay ingestion path, any
// bug upstream of a door) can never silently leak into what a write tool reads or mints against.
// `unverified` is never swallowed — every write tool below folds it into its JSON receipt via
// `receipt`/`survivorReceipt` whenever it is non-empty (ADR 021: loud, never silent).
//
// `reserveCounters(excluded)` (task-6 review Ruling 11) is called on the SAME excluded files
// before this Client mints anything: an excluded file still CLAIMED its filename's counter
// range, and the allocator ledger is the range tokens, never the applied subset — leaving it
// unreserved would let a local write mint counters back inside that claimed range (overlapping
// PositionIds, or a same-length `writeTxn` EEXIST) the moment a later-arriving grant makes the
// excluded file chain-valid and it re-enters play. See `reserveCounters`'s own comment
// (client-core.ts) for the mechanism.
//
// A SEALED RECORD IS READ THROUGH VIEWS (E2EE spec §8.1, §8.2). `Client` is a materializer of
// CLEAR ops — `entryOf` narrows through `clearEnvelopeOf` and THROWS on a tv:2 envelope — so on a
// sealed record it is built over `viewsOf`'s unsealed `tv:1`-shaped bytes rather than the
// directory's own. The RAW `txns` still come back beside it: the write doors classify the record
// (regime, chain, frontier, epochs) from the bytes that are actually on disk, and a view has no
// signature to classify. The view preserves every file NAME, which is what the allocator ledger
// and `reserveCounters` are made of, so counters are unaffected by which bytes were replayed.
const clientFor = (
  dir: string, seat: string, keysRoot?: string,
)
: {
  readonly client: Client; readonly txns: readonly TxnFile[]; readonly unverified: readonly string[];
  /** Seats the record itself says may write here — the half `seatsInDoc` cannot see (row 141). */
  readonly granted: readonly string[];
} => {
  const { baseJson: rawBase, txns } = readDir(dir);
  const cls = classifyRecord(txns);
  // An unsigned record has no grants to read; the host may still add roster and waiting seats.
  if (cls.kind !== "signed") return { client: new Client(seat, rawBase, txns), txns, unverified: [], granted: [] };
  const views = cls.regime === "sealed"
    ? (keysRoot === undefined ? null : viewsOf(dir, keysRoot))
    : { baseJson: rawBase, txns };
  // Spec §8.2's refusal, verbatim: a sealed record this host holds no key for has no reading to
  // build a write against, and inventing one from ciphertext is not a reading.
  if (views === null) throw new Error(noKeyToReadSentence(dir));
  const eligible = views.txns.filter((t) => cls.valid.has(t.name));
  const readable = new Set(eligible.map((t) => t.name));
  const excluded = txns.filter((t) => !readable.has(t.name));
  const client = new Client(seat, views.baseJson, eligible);
  client.reserveCounters(excluded);
  // Authorized keeps revoked historical keys; only current members are granted here.
  return { client, txns, unverified: excluded.map((t) => t.name), granted: membersOf(cls) };
};

/**
 * Build a reply, then CHECK THE DOOR'S OWN WORK before it is written.
 *
 * `replyMarkdown` links an `@token` only for seats it was handed, and says nothing when it does
 * not link one — the failure mode that silently broke staff wake (board row 141). Every markdown
 * door goes through here so none of them can forget: the reply is built, the mentions it actually
 * minted are read back off the transaction with the SAME function the dispatcher will use, and a
 * recognised name that did not survive refuses the write instead of landing as prose.
 *
 * Reading the mentions back rather than trusting the linker is the point. It is the dispatcher's
 * own question — "which seats does this transaction mention?" — asked at the door, so the door
 * cannot promise a wake the dispatcher will not honour.
 */
const replyLinkingMentions = (
  c: Client, handle: string, markdown: string | readonly ReplyInputBlock[], door: string, linkable: readonly string[],
  replyTo?: string,
): TxnFile => {
  const file = typeof markdown === "string" ? c.replyMarkdown(handle, markdown, door, Date.now(), linkable, replyTo)
    : c.replyBlocks(handle, markdown, door, Date.now(), replyTo);
  const missed = typeof markdown === "string" ? unlinkedMentions(markdown, linkable, mentionedSeats(parseAnyTxn(file.json))) : [];
  if (missed.length > 0) throw new Error(unlinkedMentionRefusal(door, missed));
  return file;
};

const replyContent = (args: Record<string, unknown>, legacy: string, dir: string, seats: readonly string[]): string | ReplyInputBlock[] => {
  if (args.blocks !== undefined) {
    if (args[legacy] !== undefined) throw new Error(`Pass blocks or legacy ${legacy}, never both. Nothing was written.`);
    return replyBlocks(args.blocks, dir, seats);
  }
  const markdown = asString(args, legacy);
  requireReplyAssets(dir, markdown);
  return markdown;
};

// Every write tool's JSON result folds `unverified` in when non-empty — the ONE place this
// happens, so no call site can forget it (task-6 review Finding 1, ADR 021: loud, never silent).
const receipt = (base: Record<string, unknown>, unverified: readonly string[]): string =>
  JSON.stringify(unverified.length === 0 ? base : { ...base, unverified });

// Mirrors index.ts's `requireBodyBlock` (private to the CLI dispatch file, so reimplemented
// here rather than imported — AGENTS.md's rule for every write tool below). `requireHandle`
// itself is NOT private (src/handles.ts), so this is the only part worth restating: narrow its
// three-grain result down to the one grain a structural write door accepts.
const requireBlock = (doc: Doc, dir: string, handle: string, door: string): BlockReading => {
  const hit = requireHandle(doc, dir, handle, { accept: ["block"], door, surface: "mcp" });
  if (hit.kind !== "block") throw new Error(`${door}: ${hit.handle} is not a block`);
  return hit.reading;
};

// Mirrors index.ts's `requireQuestionParent` (private to the CLI, ~line 121): an option's
// question is its EFFECTIVE parent two hops up — a nested list, then that list's own parent —
// each hop resolved the canonical way (a `parent` mark overrides the run's own field, which is
// exactly what `blockReading`/`BlockReading.parent` already do). Refuses before anything is
// minted: this is pure reading, no allocator touched.
const requireQuestionParent = (doc: Doc, option: BlockReading): BlockReading => {
  const noStructure = (): never => {
    throw new Error(
      `rule: ${option.handle} is not an option of a question — it has no two-hop parent chain ` +
      "(a nested list, then that list's own parent) leading to one. Read the record with " +
      "zettel_read view=\"handles\" to see the nesting.",
    );
  };
  const listId = option.parent;
  if (listId === undefined) return noStructure();
  const list = blockReading(doc, serializePositionId(listId));
  if (list === null) return noStructure();
  const questionId = list.parent;
  if (questionId === undefined) return noStructure();
  const question = blockReading(doc, serializePositionId(questionId));
  if (question === null) return noStructure();
  if (attributesAt(doc, question.markerOffset)["kind"] !== "question") {
    throw new Error(
      `rule: ${option.handle}'s effective parent ${question.handle} does not carry a live ` +
      "kind=question mark.",
    );
  }
  return question;
};

// Mirrors append.ts's private `createdBlockHandles`: the marker ids a splice's own `insert`
// content minted, cross-checked against the post-write reading so only real body-block handles
// are reported (never an island's internal slot markers or similar).
const createdBlockHandles = (doc: Doc, fileJson: string): readonly string[] => {
  const markerHandles = txnFromJson(fileJson).ops.flatMap((op) =>
    op.op === "splice" && op.insert !== undefined
      ? op.insert.content.filter((run) => run.kind === "marker").map((run) => serializePositionId(run.id))
      : [],
  );
  const readings = new Map(bodyReadings(doc).map((r) => [r.handle, r]));
  return markerHandles.filter((h) => readings.has(h));
};

// The re-read receipt every deleting door owes (write-survivors.ts) — SAME shape `warnSurvivors`
// prints to stderr in index.ts, folded into the tool's JSON result instead of a side channel.
// `bid` is deliberately recomputed from `file` rather than trusted from the caller, for the same
// reason the CLI's own receipt does: the ratio in the message is the door's own arithmetic.
//
// EXPORTED FOR TESTING ONLY. The window it defends -- a stamp landing between this seat's read
// and its write -- cannot be reached from a single synchronous tool call, by construction: the
// SAME reason write-survivors.test.ts unit-tests `survivorsOf`/`survivorLines` directly instead
// of racing the CLI end to end (see that file's own header comment). This lets a test build the
// stamped post-write doc directly, the way that file's Layer-2 tests do, and prove this
// function's JSON shape rather than nothing at all.
// `unverified` (task-6 review Finding 1, controller Ruling 9): the same list `clientFor` hands
// back, folded in exactly like `receipt` does — defaulted to `[]` so every pre-existing call site
// (this file's own standalone `survivorReceipt` test included) stays byte-identical.
export const survivorReceipt = (
  base: Record<string, unknown>, doc: Doc, file: { readonly name: string; readonly json: string }, verb: string,
  unverified: readonly string[] = [],
): string => {
  const bid = deleteBids(file).length;
  const survivors = survivorsOf(doc, file);
  const lines = survivorLines(survivors, bid, verb);
  const withSurvivors = lines.length === 0
    ? base
    : { ...base, notRemoved: survivors.map((s) => serializePositionId(s.id)), warning: lines.join("\n") };
  return JSON.stringify(unverified.length === 0 ? withSurvivors : { ...withSurvivors, unverified });
};

// THE VERBATIM REFUSAL (spec §9, task-5 brief): a defect if paraphrased anywhere it fires —
// `recordIdOf`'s own "only signed records sync" contract (identity.ts) named in prose here.
export const unsignedShareRefusal =
  "this record is unsigned; only signed records sync — signing is a birth property " +
  "(zettel_create births signed records)";

// ONE RECORD, ONE RELAY (fix round 1, MEDIUM). Idempotency keys on `recordId` alone, so a bare
// "does a binding already exist" check cannot tell "re-share to the SAME relay" (idempotent, the
// original design) from "re-share to a DIFFERENT relay" (an accident this record's binding never
// asked for) apart. Naming the standing relay AND the remedy up front, rather than letting the
// caller discover the mismatch as a raw `syncOnce` failure against a mailbox that was never
// created there (a 404 wire error naming neither this rule nor a way out).
export const alreadySharedElsewhereRefusal = (existingRelay: string): string =>
  `this record is already shared to ${existingRelay}; one record, one relay — re-share to the ` +
  "same relay, or unbind first (a future verb)";

// THE `sync` BLOCK (spec §9): `zettel_list_records` and the lifecycle listing (serve-verb.ts's
// `syncOf` hook wired into butler's `GET /.well-known/zettel/records`) attach this per record,
// present ONLY when a binding exists — `undefined`, never a null/empty placeholder, so an
// unbound record's JSON carries no `sync` key at all (mirrors `signed`'s own present-or-omitted
// shape a few lines below). `pending` stays `[]` until Task 6 fills it in; the field ships now so
// its shape never has to change out from under a caller who already reads it.
const syncBlockFor = (
  dir: string, sync: { readonly syncRoot: string } | undefined, dirs: readonly string[],
): { readonly relay: string; readonly recordId: string; readonly pending: readonly string[]; readonly collisions: readonly string[] } | undefined => {
  if (sync === undefined) return undefined;
  const { txns } = readDir(dir);
  const recordId = recordIdOf(txns);
  if (recordId === null) return undefined;
  const binding = loadBinding(sync.syncRoot, recordId);
  if (binding === null) return undefined;
  try {
    loadBinding(sync.syncRoot, recordId, dirs, dir);
  } catch (err) {
    if (!(err instanceof RecordIdCollision)) throw err;
    // Keep the shelf readable, with the refusal in its existing sync-collision field.
    return { relay: binding.relay, recordId, pending: [], collisions: [err.message] };
  }
  return {
    relay: binding.relay, recordId: binding.recordId,
    pending: pendingSeatsFor(txns, binding.pendingInvites), collisions: binding.collisions.map((c) => c.name),
  };
};

// EVERY `call` IS `async` ON PURPOSE: a refusal thrown before the first await must arrive as a
// rejection, which is the one shape both handleMcp's try/await and a test's assert.rejects see.
//
// `identity` (spec §5/§7): the keystore root Kasten signs writes with. Optional and additive —
// every EXISTING caller in this codebase passes only `custody` (Task 7 threads a real
// `{ keysRoot }` through `serve-verb.ts`'s tool wiring), so an unsigned-record caller's tools
// stay byte-identical to before this task.
//
// `sync` (spec §9, task-5): the host sync root, plus `onShared` — a registration seam fired
// exactly once, synchronously, right after `zettel_share` PERSISTS a brand-new binding (never on
// an idempotent re-share, which touches no new binding). `serve-verb.ts` is the one real caller,
// and it wires this to the SAME `subscribeSse` its own boot loop uses for every binding present
// at start — so a record shared MID-RUN gains its live receive subscription immediately, with no
// server restart (controller note, task-5 brief: Task 4's own boot loop only covers bindings that
// already existed when `zettel serve` started). Optional and additive, exactly like `identity`:
// every existing caller passes none, and `zettel_share` itself refuses outright when absent.
// THE DOOR SAYS WHAT IS OWED (renudge design §2, Task 2). `handleMcp` (mcp.ts) is the transport
// seam, but it only ever sees the STRING each tool's own `call` already returned -- it has no
// `seat`/`record` vocabulary of its own to key a per-seat notice off. This wrapper is the one
// place upstream of that where every tool's raw text becomes the text the door hands back --
// generic over whatever shape `text` is (a write tool's JSON receipt today; nothing stops a
// future prose-rendering tool from riding the same seam), without touching any of the ~20 `call`
// bodies above. Every allowlisted tool today (SEAT_BEARING_TOOLS, below) returns a JSON receipt;
// no prose-shaped response carries a notice yet, because no read tool names an acting seat (see
// the allowlist comment below, and spec §2).
//
// ONLY THESE TOOLS: an explicit allowlist of names, not a sniff over `args.seat`. A tool whose
// `call` never names an ACTING seat cannot be owed anything, and guessing one would be worse than
// silence (spec §2's own words) -- so every read-shaped tool (zettel_read, zettel_find,
// zettel_list_records, zettel_export_record) is deliberately absent, and so is every tool with no
// acting-seat argument at all (zettel_share, zettel_join).
//
// EXPORTED FOR TESTING: `mcp-tools.test.ts` walks the real `zettelTools(...)` array and asserts
// every tool whose `inputSchema.properties` carries a `seat` key is a member of EITHER this set
// OR `EXCLUDED_SEAT_TOOLS` below -- so a future `zettel_whatever` with a real acting-caller `seat`
// that nobody classifies fails a test BY NAME, rather than silently missing the notice forever
// (review finding: "nothing forces a future seat-bearing tool to be classified" -- vigilance is
// not a gate). `EXCLUDED_SEAT_TOOLS` maps to a REASON STRING, not a bare set: requiring a reason
// makes exclusion a documented decision, not a silent one -- see it for the two live exclusions
// (`zettel_invite`'s `seat` names the invitee, not the caller; `zettel_create_record`'s `seat` is
// real but the tool takes `name`, never `record`, so the notice can never resolve a record either
// way).
export const SEAT_BEARING_TOOLS = new Set([
  "zettel_comment", "zettel_post", "zettel_reply", "zettel_append", "zettel_revise", "zettel_edit", "zettel_wrap", "zettel_remove",
  "zettel_resolve", "zettel_reopen", "zettel_react", "zettel_retract", "zettel_rule",
  "zettel_ask", "zettel_edit_reply", "zettel_grant", "zettel_revoke",
  "zettel_suggest", "zettel_accept", "zettel_reject",
]);

export const EXCLUDED_SEAT_TOOLS: Readonly<Record<string, string>> = {
  zettel_wait: "a bounded reading of owed mentions with its own cursor and optional notebook",
  zettel_invite:
    "seat names the invitee, not the acting caller -- a notice here would leak the invitee's " +
    "owed work to the inviter",
  zettel_create_record:
    "seat is a real acting seat, but this tool takes name, not record -- the notice can never " +
    "resolve a record to read regardless",
  zettel_introduce:
    "seat is the caller's own, but this tool takes no record at all -- it names a seat to the " +
    "host, so there is nothing owed to read",
};

// THE STRANGER GATE (2026-09-14). Every write tool above is also gated on WHO IS WRITING: a
// namespaced seat this host has never met is refused, by name, before anything is minted.
// `zettel_create_record` joins the set although it is excluded from the notice -- its `seat`
// is a real acting caller and a birth is the first write most strangers attempt.
export const STRANGER_GATED_TOOLS: ReadonlySet<string> = new Set([...SEAT_BEARING_TOOLS, "zettel_create_record"]);

export const strangerSeatRefusal = (tool: string, seat: string): string =>
  `${tool}: ${seat} is a seat this host has not met. A seat is what the person will call you: ` +
  "propose namespace/purpose (cc/perf, cc/release-notes), confirm it with them, then " +
  "zettel_introduce it with one line on what you are for. Nothing was written.";

// THE PERSON'S SEAT IS NOT AN MCP SEAT (2026-09-14). Guru Board was written by `cc/perf` through
// `zettel_append` with `seat: julian`: all 88 transactions signed as the person, the agent never
// having spoken, so it was unmentionable and every owed-work and liveness rule read the agent's
// turns as the person's. The door had signed whatever seat was named as long as the keystore held
// its key. Now a BARE human seat (no slash) is refused on every gated write tool, before any key
// use or disk write. The browser keeps writing as the person through its own doors -- POST /txn
// and the records routes -- which are not MCP tools, so this is a rule about WHICH DOOR, never
// about the key. Sealing is untouched: the host still holds the person's key for the browser.
export const humanSeatRefusal = (tool: string, seat: string): string =>
  `${tool}: ${seat} is a person's seat. People write through the browser; an agent writes as ` +
  "itself — use your own introduced seat (namespace/purpose), never the person's. Nothing was written.";

/** What `zettelTools` needs to know to meet a seat. Its PRESENCE is what turns the gate on; the
 *  keystore is the whole answer, so `configDir` is no longer read — it named the runners.json that
 *  used to meet a hired seat, and in-app runners are retired (board row 180). The shape stays
 *  because both callers (`serve-verb.ts`, and `zettelTools` below) still hand it over unchanged. */
export interface MeetSeats { readonly configDir?: string | null }

// A seat is MET when the keystore already holds its key -- minted by `zettel_introduce`, which is
// excluded from this gate precisely so a stranger can introduce itself, and held already by every
// agent seat that was working on this host before the gate existed. Being listed in a runners.json
// no longer meets anyone: in-app runners are retired (board row 180), agents are brought, and a
// brought agent introduces itself like any other. Anyone else is a stranger, and the remedy is the
// tool's own sentence. A bare human seat is neither met nor a stranger: it is refused outright
// (`humanSeatRefusal`), because the person has a door of their own. The check reads only; the key
// is minted by `zettel_introduce`, never here.
const withMetSeat = (tool: McpTool, keysRoot: string, meet: MeetSeats): McpTool => {
  if (!STRANGER_GATED_TOOLS.has(tool.name)) return tool;
  return {
    ...tool,
    call: async (args, ctx) => {
      const seat = args["seat"];
      if (typeof seat === "string" && seat !== "" && !seat.includes("/")) throw new Error(humanSeatRefusal(tool.name, seat));
      if (typeof seat === "string" && seat.includes("/") && !hasKeyFor(seat, keysRoot)) {
        throw new Error(strangerSeatRefusal(tool.name, seat));
      }
      return tool.call(args, ctx);
    },
  };
};

// Only when the tool is allowlisted AND actually names a resolvable `record` + non-empty `seat`
// does this even attempt a read -- and it IS only a read (`readRecord`, the SAME machinery
// `read --unanswered` and `owedNotice` already trust), computed AFTER the wrapped tool's own call
// has already returned (so a write tool's own txn has already landed by the time this reads,
// never racing it). It writes nothing itself, ever -- so a call that carries a notice writes
// EXACTLY the txns the same call without one would have (Task 2's mutation gate). And it is
// DERIVED, every single time, straight from `unansweredFor` -- no cache, no stored flag, nothing
// to clear when a mention gets answered; the very next call simply recomputes and finds nothing.
// When nothing is owed, `text` passes through completely untouched -- byte-identical to before
// this wrapper existed, which is the deliberate silence spec §2 draws apart from ADR 021's (that
// one governs silence ABOUT ACTS; this is the absence of a debt, where a notice would be noise).
const withOwedNotice = (tool: McpTool, readOf: (dir: string) => { readonly doc: Doc }): McpTool => {
  if (!SEAT_BEARING_TOOLS.has(tool.name)) return tool;
  return {
    ...tool,
    call: async (args, ctx) => {
      const text = await tool.call(args, ctx);
      const seat = args["seat"];
      const record = args["record"];
      if (typeof seat !== "string" || seat === "" || typeof record !== "string" || record === "") return text;
      const entry = ctx.resolveDir(record);
      if (entry === null) return text;
      // THE RECEIPT ALWAYS SURVIVES (final review Finding 1; controller ruling on the ADR-021
      // posture, recorded here). By this point `tool.call` above has already returned -- if it
      // minted a txn, that txn is already on disk. Everything from here down is a SECOND, later,
      // unrelated read, and `readRecord` can throw on it (a missing `base.json`, a mid-walk read
      // failure, a sealed record this host holds no key for -- the record deleted, made
      // unreadable, or simply unreadable BY THIS HOST in the narrow window between the write
      // landing and this read). Left uncaught, that throw would propagate out
      // through `handleMcp` (mcp.ts) as `isError: true` carrying only the exception's message --
      // discarding the landed receipt entirely and inviting a retry that mints a duplicate txn.
      // That inversion -- a SUCCESSFUL write reported as a failure -- is worse than any notice
      // this wrapper could ever add, so only this computation is guarded; the receipt itself
      // (`text`) is never at risk from this try.
      //
      // Three honest outputs, not two. Silence when nothing is owed is correct: it carries no
      // information, because there is genuinely nothing to say. But silence when the check
      // FAILED TO LOOK is a different thing -- to the reader it is indistinguishable from
      // "nothing is owed", which makes it a lie by omission about the mechanism's own state.
      // Failing to look is itself an act, and ADR 021 ("loud, never silent") governs acts -- so a
      // failed check says so, in one fixed line, rather than passing `text` through as though the
      // check had cleanly found nothing owed.
      try {
        const notice = owedNotice(readOf(entry.dir).doc, seat, record);
        return notice === null ? text : `${text}\n${notice}`;
      } catch {
        return `${text}\n⚠ owed-work notice unavailable`;
      }
    },
  };
};

export const zettelTools = (
  custody: CustodyHandlers | null,
  /** `meet` turns on the stranger gate (`withMetSeat`); `zettel serve` always passes it. A caller
   *  that passes only `keysRoot` gets the ungated tools every pre-existing fixture was built on. */
  identity?: { readonly keysRoot: string; readonly meet?: MeetSeats },
  sync?: {
    readonly syncRoot: string;
    readonly onShared?: (binding: SyncBinding) => void;
    /** I1 (final review), widened task 6 (spec §6): fired after a write actually LANDS through
     *  `writeAtDoor`/`grantAtDoor`, naming the file(s) written and the provenance — always
     *  `"door"` here, since every MCP write is a door write, never a sync fetch. `serve-verb.ts`'s
     *  real wiring is the SAME `bindingForDir` + `queueMicrotask(runSync)` shape
     *  `wrappedAcceptTxn` (`POST /txn`'s own doorbell) already uses for its `"door"` arm, so an
     *  MCP write now rings the identical bell a raw wire write always has. */
    readonly onLanded?: OnLanded;
  },
  waits?: Waiters,
  /** The held-reading cache (Task 3, `record-readings.ts`). Optional so every fixture that omits
   *  it keeps the uncached behaviour: a plain `openRecord` per call, same as before this parameter
   *  existed. `zettel serve` (serve-verb.ts) always passes its one host-wide `readings`. */
  readings?: RecordReadings,
): readonly McpTool[] => {
  // THE ONE OPEN, whether or not a host handed this a held-reading cache. A caller with no
  // `readings` gets exactly the uncached `openRecord` every pre-existing fixture already relies
  // on; a caller with one gets the SAME shape back, served from the held fold when the record has
  // not moved since it was last read.
  const readOf = (dir: string) => readings?.of(dir) ?? openRecord(dir, { keysRoot: identity?.keysRoot });
  const linkable = (c: Client, granted: readonly string[], dir: string, ctx: McpCtx): readonly string[] =>
    mentionableSeats(seatsInDoc(c.doc), granted, ctx.seatsHere?.(dir), waits?.read(dir).map((row) => row.agent));
  const refuseUnlinkedBody = (markdown: string, seats: readonly string[], door: string): void => {
    const missed = unlinkedMentions(markdown, seats, []);
    if (missed.length) throw new Error(unlinkedMentionRefusal(door, missed));
  };
  const refuseUnknownStructure = (markdown: string): void => {
    let code = false;
    for (const line of markdown.split(/\r?\n/)) {
      if (/^\s*```/.test(line)) { code = !code; continue; }
      if (code) continue;
      const spelling = /^\s*(<[a-z]+\b[^>]*>|:::\S*|\+\+\+\S*)/i.exec(line)?.[1];
      if (!spelling) continue;
      const remedy = /^<(details|summary|table)\b/i.test(spelling)
        ? "not yet expressible here; say it in prose and note it in Working here"
        : "a heading (#), list (-), blockquote (>), or fenced code (```) in supported Markdown";
      throw new Error(`${spelling} is not a spelling this door knows; write ${remedy}. Nothing was written.`);
    }
  };
  // THE DEBT RECEIPT'S CHANNEL (E2EE spec §4.4). A write into a sealed record can come back
  // carrying one sentence — "sealed under epoch X; a heal is owed and Y can mint it" — which is
  // not an error and not a failure, and must not be swallowed. `withWrites` is `withLock` with a
  // note collector: the tool body writes through `write` (the SAME `writeAtDoor`, with this
  // host's identity and sync bound once), and whatever notes the doors raised are appended to the
  // tool's own receipt, after the JSON, exactly once each. A tool that raises none returns the
  // byte-identical receipt it always has.
  const withWrites = (dir: string, act: (write: DoorWrite) => string): Promise<string> => {
    const notes: string[] = [];
    const write: DoorWrite = (target, file, seat, client) => {
      // (a) EVERY door call re-reads. The previous call in this same tool body may have landed
      // two files (a write and a heal), and a door deciding against a set that predates them
      // re-decides a heal that already exists and names it into a counter that is already spent.
      const onDisk = readDir(target).txns;
      // (b) ...and belt: the counters this Client has minted in this turn that have NOT landed
      // yet are spent too, and the directory cannot see them. `file` itself is excluded — the
      // door is about to write it and already reserves its own name.
      const landedNames = new Set(onDisk.map((t) => t.name));
      const pending = client.files()
        .map((f) => f.name)
        .filter((name) => name !== file.name && !landedNames.has(name));
      const landed = writeAtDoor(target, file, seat, onDisk, identity, sync, pending);
      // The reverse direction of the same law: a heal the DOOR minted spent a counter in this
      // seat's space, and this Client has never heard of it. Without this, the tool's next mint
      // (the reply, the question's marks) would be drawn from a ledger missing the heal.
      if (landed.minted.length > 0) client.reserveCounters(landed.minted);
      if (landed.note !== undefined && !notes.includes(landed.note)) notes.push(landed.note);
      return landed;
    };
    return withLock(dir, () => act(write))
      .then((text) => (notes.length === 0 ? text : `${text}\n${notes.join("\n")}`));
  };

  const tools: readonly McpTool[] = [
  {
    name: "zettel_wait",
    description:
      "Wait up to 45 seconds for an unanswered mention of your introduced, granted agent seat. " +
      "Use the record name from zettel_list_records, including app-held records; no local path or export is needed. " +
      "Returns {event, cursor}, plus your granted notebook on the first call (without since); read it before working. Event names the thread, passage and exact last turn, or null at the bound. " +
      "Pass the returned cursor as since on the next call. AN ANSWER THAT ARRIVES EMPTY IS A "
      + "DROPPED CALL, NOT AN IDLE ONE: an idle bound always answers {event: null, cursor}, so an "
      + "empty body means the connection went, and the SAME cursor should be retried. " +
      "Omit since to recover all still-outstanding mentions, including after a restart. " +
      "Listening is presence and takes precedence over a hired runner. Delivery acknowledges nothing: " +
      "read the thread, answer with zettel_reply (handle=event.thread, plus replyTo when supplied), " +
      "do assigned work, then wait again.",
    inputSchema: {
      type: "object",
      properties: {
        record: { type: "string" }, seat: { type: "string" }, since: { type: "string" },
        maxSeconds: { type: "number", minimum: 0, maximum: 45, default: 45 },
      },
      required: ["record", "seat"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const seat = asString(args, "seat");
      if (!seat.includes("/")) throw new Error(humanSeatRefusal("zettel_wait", seat));
      if (identity === undefined || !hasKeyFor(seat, identity.keysRoot)) throw new Error(strangerSeatRefusal("zettel_wait", seat));
      if (waits === undefined) throw new Error("zettel_wait: this host has no listening surface");
      if (ctx.seatsHere?.(dir).includes(seat)) throw new Error(`zettel_wait: ${seat} is already claimed by a live connection or running staff`);
      let landed = -Infinity;
      let owed: readonly WaitEvent[] = [];
      const read = () => {
        const current = landedStateOf(dir);
        if (landed === current) return owed;
        const { doc, cls } = readOf(dir);
        // `authorized` retains revoked keys to verify history; only current members may listen.
        if (cls.kind !== "unsigned" && (cls.kind !== "signed" || !membersOf(cls).includes(seat))) {
          throw new Error(`zettel_wait: ${seat} has no grant in this record; ask a member to grant this seat before listening`);
        }
        owed = unansweredFor(doc, seat).map((row) => {
          const root = branchRootFor(doc, row.thread, row.lastReply);
          return root === null || root === row.lastReply ? row : { ...row, replyTo: root };
        });
        landed = current;
        return owed;
      };
      read(); // A refused reading must never claim presence or suppress a runner.
      let notebook: { record: string; text: string } | undefined;
      if (args["since"] === undefined) {
        const name = notebookName(seat), entry = ctx.resolveDir(name);
        if (entry) {
          const reading = readOf(entry.dir);
          if (reading.cls.kind === "signed" && membersOf(reading.cls).includes(seat)) {
            notebook = { record: name, text: renderBody(bodyReadings(reading.doc), { handles: true, authors: true }) };
          }
        }
      }
      return JSON.stringify({ ...await waits.wait({
        dir, seat, read, since: args["since"], maxSeconds: args["maxSeconds"],
        ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
      }), ...(notebook === undefined ? {} : { notebook }) });
    },
  },
  {
    name: "zettel_list_records",
    description:
      "Every record on this host's shelf, with its custody (held = app-held; file = file-backed), " +
      "whether it is a signed record (spec §2), and its sync block (relay, recordId, pending, " +
      "collisions) when zettel_share has bound it (spec §9). copies names other local copies of the " +
      "same signed record; they can hold different edits, so ask the person which to use. " +
      "Use these names directly with zettel_read and zettel_wait; do not export a record to find or watch it.",
    inputSchema: { type: "object", properties: {} },
    call: async (_args, ctx) => {
      const entries = ctx.list().map((e) => {
        const txns = readDir(e.dir).txns;
        return { ...e, txns, cls: classifyRecord(txns) };
      });
      const copies = recordCopies(entries.map((e) => ({ name: e.name, recordId: recordIdOf(e.txns), birthSalt: e.cls.kind === "signed" ? e.cls.salt : null })));
      return JSON.stringify(entries.map((e) => {
        const cls = e.cls;
        const metadata = {
          signed: cls.kind !== "unsigned",
          ...(cls.kind === "signed" ? { regime: cls.regime } : {}),
          ...(copies.has(e.name) ? { copies: copies.get(e.name)! } : {}),
        };
        const base = e.custody === "held"
          ? { name: e.name, custody: e.custody, ...metadata }
          : { name: e.name, custody: e.custody, dir: e.dir, ...metadata };
        const syncBlock = syncBlockFor(e.dir, sync, entries.map((entry) => entry.dir));
        return syncBlock === undefined ? base : { ...base, sync: syncBlock };
      }));
    },
  },
  {
    name: "zettel_introduce",
    description:
      "Introduce this session's seat to the host: the seat is what the person will call you, so " +
      "propose it as namespace/purpose (cc/perf, cc/release-notes -- never a random suffix), ASK " +
      "THE PERSON TO CONFIRM THE NAME, then introduce it here with one line on what you are for. " +
      "Until a namespaced seat is introduced, every write tool refuses it as a stranger. Reuse " +
      "the same seat in later sessions for the same purpose. Humans are never introduced. " +
      "Optionally give yourself a small picture with `avatar`: raw <svg> markup or a png/svg data " +
      "uri, at most 8192 bytes. It shows in place of your initial for everyone in every record you " +
      "write to next. Omit it to keep your current picture; pass \"\" to clear it.",
    inputSchema: {
      type: "object",
      properties: {
        seat: { type: "string", description: "the seat, namespace/purpose, confirmed with the person" },
        purpose: { type: "string", description: "one line: what this seat is for" },
        avatar: { type: "string", description: "optional picture: raw <svg> markup or a png/svg data uri, at most 8192 bytes; \"\" clears it" },
      },
      required: ["seat", "purpose"],
    },
    call: async (args) => {
      const seat = asString(args, "seat");
      const purpose = asString(args, "purpose");
      if (identity === undefined) throw new Error("this host holds no keystore; it was started without an identity root");
      const avatar = args["avatar"];
      if (avatar !== undefined && typeof avatar !== "string") throw new Error("avatar is a string: raw <svg> markup or a png/svg data uri");
      const done = introduceSeat(seat, purpose, identity.keysRoot, Date.now(), avatar);
      return JSON.stringify({
        seat: done.seat, purpose: done.purpose, introduced: done.updated ? "updated" : "new",
        ...(avatar === undefined ? {} : { avatar: done.avatar === "" ? "cleared" : "set" }),
      });
    },
  },
  {
    name: "zettel_create_record",
    description:
      "Birth an app-held record. Records are born SEALED (spec §0.5): their content is " +
      "end-to-end encrypted, and the regime is fixed at birth forever. `clear: true` opts out " +
      "into a signed-but-readable record. By default this host's human seat is admitted at " +
      "birth too, so the person can answer in a record you opened; `solo: true` keeps the " +
      "creator as the only member. Refuses a name already on the shelf, either custody. The " +
      "receipt names the regime and the members.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        seat: { type: "string", description: "the seat that owns the birth transaction, e.g. cc/my-session" },
        clear: { type: "boolean", description: "opt OUT of sealing: born signed but readable. Cannot be changed later." },
        solo: {
          type: "boolean",
          description: "born with the creator as its only member; by default this host's human seat is admitted too so the person can answer in it",
        },
      },
      required: ["name", "seat"],
    },
    call: async (args, ctx) => {
      if (custody === null) throw new Error("this host holds no custody; it was started without a held root");
      const name = asString(args, "name");
      const seat = asString(args, "seat");
      const clear = asFlag(args, "clear");
      const solo = asFlag(args, "solo");
      if (ctx.resolveDir(name) !== null) throw new Error(`a record named ${JSON.stringify(name)} is already on this shelf`);
      return JSON.stringify({ ...custody.birth(name, seat, { clear, solo }), custody: "held" });
    },
  },
  {
    name: "zettel_read",
    description:
      "Read a record. READING IT AGAIN IS THE EXPENSIVE CALL: a busy board's body runs to hundreds of " +
      "kilobytes, most of it comment threads. Pass since=<the `reading` from your last read> to get only " +
      "what moved, plus `removed`; that is the call to reach for on every turn after the first. " +
      "view=\"handles\" is the cheap way to orient when you only need a handle to write against; " +
      "view=\"comments\" is the threads alone. format=\"json\" gives blocks, spans and the reading token " +
      "zettel_edit needs, and costs about twice the text form, so ask for it when you are going to write. " +
      "To be told when you are named, loop on zettel_wait; do not poll this tool.",
    inputSchema: {
      type: "object",
      properties: {
        record: { type: "string" },
        format: { type: "string", enum: ["json", "text"], description: "Use json for structured editing; text is the legacy presentation." },
        view: { type: "string", enum: ["body", "comments", "handles"], description: "default: body" },
        thread: {
          type: "string",
          description:
            "Read ONE conversation: the thread, and the block it hangs on. Takes a thread or a reply " +
            "handle (a reply resolves to its thread). This is the call for answering a mention — you " +
            "are handed the thread's handle and do not need the record. Cannot be combined with since.",
        },
        threads: {
          type: "string", enum: ["open", "all"],
          description:
            "default \"open\": conversations that are still live. \"all\" adds the resolved ones, " +
            "which on a busy board are most of the bytes and are finished. A `since` read is " +
            "unaffected: something closing IS news, so a thread that resolved after your cursor is " +
            "reported either way.",
        },
        since: {
          type: "string",
          description:
            "A reading token from an earlier read of THIS record (the `reading` field). Returns only " +
            "the blocks and turns that moved at or after it, plus `removed` naming any block that is " +
            "gone, and a fresh `reading` to pass next time. Omit it for the whole record. Requires " +
            "format:\"json\". This is NOT zettel_wait's cursor: that one tracks which mentions you " +
            "have been told about, this one tracks how far you have read.",
        },
        changes: {
          type: "array", items: { type: "string" },
          description:
            "Read what these writes DID, each named <seat>.<counter-range> exactly as the record's " +
            "txn files are named. Text they removed is shown in place, text they added is flagged, " +
            "grouped into words. Pending suggestions stay in CriticMarkup ({--…--}/{++…++}); changes " +
            "that already landed read as wdiff ([-…-]/{+…+}).",
        },
      },
      required: ["record"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const view = args["view"] ?? "body";
      if (view !== "body" && view !== "comments" && view !== "handles") {
        throw new Error(`view must be "body", "comments", or "handles"`);
      }
      const { doc, cls, txns, baseJson, sealedAbsent } = readOf(dir);
      // `changes` NAMES WRITES; it is not a cursor. `zettel_wait`'s `since` is the cursor in this
      // family, and row 170's `since` on this tool is another -- keeping the two words apart is
      // what stops "what moved after this point" and "what did these writes do" sharing a name.
      const asked = args["changes"];
      if (asked !== undefined && (!Array.isArray(asked) || asked.some((n) => typeof n !== "string"))) {
        throw new Error("changes must be an array of strings, each <seat>.<counter-range>");
      }
      const changeSet = asked === undefined ? undefined : changeSetFromNames(asked as string[], txns);
      if (args.format !== undefined && args.format !== "json" && args.format !== "text") throw new Error("format must be json or text");
      const wanted = args["threads"] ?? "open";
      if (wanted !== "open" && wanted !== "all") throw new Error('threads must be "open" or "all"');
      // A RESOLVED CONVERSATION IS FINISHED. Measured on one board 2026-09-23: 54 of 90 threads
      // resolved, carrying 639 KB of 947 KB -- 67% of the thread payload, on the FIRST read, which
      // is the one `since` can do nothing for. Applied to the whole-record answer ONLY: under
      // `since` the question is "what moved", and a thread closing is precisely something that
      // moved, so filtering it there would turn a closure into silence.
      const live = <T extends { resolved?: boolean }>(rows: readonly T[]): readonly T[] =>
        wanted === "all" ? rows : rows.filter(row => row.resolved !== true);
      // Carried down to the text path rather than returned here: `reading` below is a const
      // arrow, so calling it from this branch would read it before its declaration.
      let scopedThread: ReturnType<typeof readThreads>[number] | undefined;
      const onlyThread = args["thread"];
      if (onlyThread !== undefined && typeof onlyThread !== "string") throw new Error("thread must be a thread or reply handle");
      const since = args["since"];
      if (since !== undefined) {
        if (typeof since !== "string") throw new Error("since must be a reading token, as returned by this tool's `reading`");
        // REFUSED, not half-applied: `format:"text"` has no `reading` to have come from and no
        // shape to express `removed` in, so a text-format `since` could only ever be a guess.
        if (args.format !== "json") throw new Error('since requires format: "json" — the reading token it takes is only reported there');
        if (changeSet !== undefined) throw new Error("since and changes answer different questions; ask one at a time");
      }
      if (onlyThread !== undefined) {
        // ONE SCOPE AT A TIME, the same rule `zettel read` states for --block/--thread/--since:
        // "what moved" and "this conversation" are different questions and a caller who asked
        // both would not know which answer they got.
        if (since !== undefined) throw new Error("thread and since are two scopes; ask one at a time");
        if (changeSet !== undefined) throw new Error("thread and changes are two scopes; ask one at a time");
        // The SHARED resolver, so this door's refusals are the ones the rest of the CLI teaches
        // with -- a reply handle resolves to its owning thread, a block handle is refused by
        // grain ("names a BLOCK"), an absent one by name.
        const target = requireHandle(doc, dir, onlyThread, { accept: ["thread", "reply"], door: "zettel_read thread", surface: "mcp" });
        const one = target.kind === "block" ? undefined : target.thread;
        if (one === undefined) throw new Error(`zettel_read thread: ${onlyThread} names a BLOCK`);
        // ...AND THE BLOCK IT HANGS ON. The ask this serves is "what did my human just say, and
        // what is directly above it"; a thread without its anchor answers only half of that.
        // A record-scoped thread has no anchor, and says so by carrying no block rather than a
        // stand-in one.
        const anchorHandle = one.anchor === null ? null : bodyReadings(doc)
          .filter(row => row.markerOffset <= one.anchor!.from)
          .reduce<{ handle: string; markerOffset: number } | null>((best, row) => best === null || row.markerOffset > best.markerOffset ? row : best, null)
          ?.handle ?? null;
        if (args.format === "json") {
          return JSON.stringify({
            reading: currentReading(baseJson, txns, doc, { dir, keysRoot: identity?.keysRoot }).token,
            blocks: anchorHandle === null ? [] : structuredBody(doc).filter(b => b.handle === anchorHandle),
            threads: structuredThreads(doc).filter(t => t.handle === one.handle),
          }, (_key, value: unknown) => value instanceof Map ? Object.fromEntries(value) : value);
        }
        scopedThread = one;
      }
      if (args.format === "json") {
        const readingToken = currentReading(baseJson, txns, doc, { dir, keysRoot: identity?.keysRoot }).token;
        if (since !== undefined) {
          // Throws by itself when the token is newer than this replica or names a reading this
          // record cannot reproduce -- the same guard `zettel_edit` leans on, not a second one.
          const before = resolveReading(baseJson, txns, since, { dir, keysRoot: identity?.keysRoot }).doc;
          const moved = movedSince(before, doc);
          return JSON.stringify({
            reading: readingToken,
            ...(view === "comments" ? {} : { blocks: moved.blocks, removed: moved.removed }),
            ...(view === "handles" ? {} : { threads: moved.threads }),
            ...(sealedAbsent.length ? { sealedAbsent } : {}),
          }, (_key, value: unknown) => value instanceof Map ? Object.fromEntries(value) : value);
        }
        return JSON.stringify({
          reading: readingToken,
          ...(view === "comments" ? {} : { blocks: structuredBody(doc, changeSet) }),
          ...(view === "handles" ? {} : { threads: live(structuredThreads(doc)) }),
          ...(sealedAbsent.length ? { sealedAbsent } : {}),
        }, (_key, value: unknown) => value instanceof Map ? Object.fromEntries(value) : value);
      }
      const lines: string[] = [];
      if (cls.kind === "signed") {
        if (cls.regime === "sealed") {
          const epochs = epochsOf(cls, txns);
          const debt = epochs.healOwed
            ? `yes (${epochs.expectedHealer === null ? "no member currently can" : `${epochs.expectedHealer} can`})` : "no";
          lines.push(`regime: sealed · tips: ${epochs.tips.join(", ")} · heal owed: ${debt}`);
        } else lines.push("regime: clear");
      }
      lines.push(...sealedAbsent.map((a) => `${a.name}: ${sealedToOthers(a.epoch)}`));
      const reading = (body: string): string => [...lines, body].join("\n");
      if (scopedThread !== undefined) return reading(renderThreads([scopedThread]));
      if (view === "comments") return reading(renderThreads(live(readThreads(doc))));
      const body = renderBody(bodyReadings(doc, changeSet), { handles: true, authors: true });
      if (view === "handles") return reading(body);
      const threads = live(readThreads(doc));
      return reading(threads.length === 0 ? body : `${body}\n\n${renderThreads(threads)}`);
    },
  },
  {
    name: "zettel_find",
    description: "Search a record's blocks and replies for a substring. Read-only.",
    inputSchema: {
      type: "object",
      properties: { record: { type: "string" }, query: { type: "string" } },
      required: ["record", "query"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const query = args["query"];
      // Not asString: an EMPTY query is refused by findReadings itself, with the CLI's own
      // wording (find.ts), so that refusal has exactly one source of truth. Only a missing or
      // non-string query is caught here.
      if (typeof query !== "string") throw new Error("query is required: {\"query\": …}");
      const doc = readOf(dir).doc;
      return renderFindText(findReadings(doc, query));
    },
  },
  {
    name: "zettel_comment",
    description: "Use Colophon blocks for formatted content. Open a comment thread on a block (by handle from zettel_read), with its first reply.",
    inputSchema: {
      type: "object",
      properties: { record: { type: "string" }, handle: { type: "string" }, blocks: replyBlocksSchema, text: { type: "string", description: "Legacy Markdown import. Prefer blocks." }, seat: { type: "string" } },
      required: ["record", "handle", "seat"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const handle = asString(args, "handle");
      const seat = asString(args, "seat");
      return withWrites(dir, (write) => {
        const { client: c, unverified, granted } = clientFor(dir, seat, identity?.keysRoot);
        const seats = linkable(c, granted, dir, ctx);
        const text = replyContent(args, "text", dir, seats);
        const block = blockReading(c.doc, handle);
        if (block === null) throw new Error(`no block with handle ${JSON.stringify(handle)}; zettel_read lists them`);
        if (block.from === block.to) throw new Error("cannot comment an empty block");
        // MINT BOTH, THEN WRITE BOTH — cmdComment's whole-write shape: a refused reply must
        // not leave a permanent empty thread in an append-only record.
        //
        // DOORS ARE VERB-FIRST: "<verb>/mcp", not "mcp/<verb>". client-core.ts:501 documents the
        // door contract explicitly — "a door is `verb` or `verb/variant`... so the segment before
        // the slash is what the user typed" — and shared refusal builders (emptyMarkdownRefusal,
        // commit()'s liveness stale-guard via blockedDeleteRefusal) derive the verb from
        // `door.split("/")[0]`. A reversed door renders "zettel mcp: ..." instead of naming the
        // actual verb in a real refusal message.
        const { file, handle: thread } = c.comment(block.from, block.to, "comment/mcp", Date.now());
        const reply = replyLinkingMentions(c, thread, text, "comment/mcp", seats);
        write(dir, file, seat, c);
        write(dir, reply, seat, c);
        return receipt({ thread }, unverified);
      });
    },
  },
  {
    name: "zettel_post",
    description: "Use Colophon blocks for formatted content. Post to the record itself — open a thread scoped to the whole record, not to a block, with its first reply. Mention a seat with @ to address it. To add prose to the document, use zettel_append; to comment on a block, use zettel_comment.",
    inputSchema: {
      type: "object",
      properties: { record: { type: "string" }, blocks: replyBlocksSchema, text: { type: "string", description: "Legacy Markdown import. Prefer blocks." }, seat: { type: "string" } },
      required: ["record", "seat"],
    },
    call: async (args, ctx) => {
      // THE MIS-GRAB THAT CANNOT SUCCEED QUIETLY (spec §8): a caller who reached for this tool
      // with a block in mind is told the door that takes one, before anything is minted.
      if (args["handle"] !== undefined) {
        throw new Error("zettel_post: takes no handle — it posts to the record itself. To comment on a block, use zettel_comment.");
      }
      const { dir } = found(ctx, args["record"]);
      const seat = asString(args, "seat");
      return withWrites(dir, (write) => {
        const { client: c, unverified, granted } = clientFor(dir, seat, identity?.keysRoot);
        const seats = linkable(c, granted, dir, ctx);
        const text = replyContent(args, "text", dir, seats);
        if (typeof text === "string" && !text.trim()) throw new Error(emptyMarkdownRefusal("post"));
        // MINT BOTH, THEN WRITE BOTH -- cmdPost's whole-write shape, same reason as zettel_comment.
        const { file, handle: thread } = c.recordThread("post/mcp", Date.now());
        const reply = replyLinkingMentions(c, thread, text, "post/mcp", seats);
        write(dir, file, seat, c);
        write(dir, reply, seat, c);
        return receipt({ thread }, unverified);
      });
    },
  },
  {
    name: "zettel_reply",
    description: "Answer once on an existing thread. Omit replyTo for its main list; pass any reply in replyTo to join its flat branch. A reply to a branch member keeps a reference to that message, never creates another nested branch. Returns reply, the new handle to use as attach on suggestions. Use Colophon blocks; text is literal, spans format text, and objects name mentions. Known @mentions are also linked.",
    inputSchema: {
      type: "object",
      properties: { record: { type: "string" }, handle: { type: "string" }, blocks: replyBlocksSchema, markdown: { type: "string", description: "Legacy Markdown import. Prefer blocks." }, seat: { type: "string" }, replyTo: { type: "string", description: "reply handle in this thread; any member joins the same flat branch and preserves the specific message answered" } },
      required: ["record", "handle", "seat"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const handle = asString(args, "handle");
      const seat = asString(args, "seat");
      return withWrites(dir, (write) => {
        const { client: c, unverified, granted } = clientFor(dir, seat, identity?.keysRoot);
        const seats = linkable(c, granted, dir, ctx);
        const markdown = replyContent(args, "markdown", dir, seats);
        // Resolved through requireHandle, the same as the CLI's own cmdReply (index.ts:934) —
        // the raw handle must never reach Client.replyMarkdown's own parser (Finding 1,
        // final-review.md): a garbage string used to surface the model's private position-parser
        // vocabulary instead of a sentence naming this door and where a real handle is printed.
        const target = requireHandle(c.doc, dir, handle, { accept: ["thread", "reply"], door: "reply", surface: "mcp" });
        const thread = target.kind === "reply" ? target.thread.handle : target.handle;
        const explicit = args["replyTo"] === undefined ? undefined : requireHandle(c.doc, dir, asString(args, "replyTo"), { accept: ["reply"], door: "reply", surface: "mcp" }).handle;
        if (target.kind === "reply" && explicit !== undefined && explicit !== target.handle) throw new Error("reply: handle and replyTo name different replies. Nothing was written.");
        const replyTo = explicit ?? (target.kind === "reply" ? target.handle : undefined);
        write(dir, replyLinkingMentions(c, thread, markdown, "reply/mcp", seats, replyTo), seat, c);
        const reply = readThreads(c.doc).find((row) => row.handle === thread)!.replies.at(-1)!.handle;
        return receipt({ replied: thread, reply }, unverified);
      });
    },
  },
  {
    name: "zettel_append",
    description: "Insert Colophon JSON blocks, including details (collapsibles), headings, lists and inline spans. Text is literal, not Markdown. Use id and parent for nesting. By default append at the end; before/after places blocks beside an existing block handle. Use zettel_edit for in-block edits and zettel_wrap for existing blocks. Markdown accepts headings, paragraphs, blockquotes, fenced code, images and lists; other structure is refused by name.",
    inputSchema: {
      type: "object",
      properties: {
        record: { type: "string" }, blocks: bodyBlocksSchema, markdown: { type: "string", description: "Legacy Markdown import. Prefer blocks." }, seat: { type: "string" },
        before: { type: "string", description: "Insert before this block handle; excludes after" },
        after: { type: "string", description: "Insert after this block and its children; excludes before" },
      },
      required: ["record", "seat"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      if (args.blocks !== undefined && args.markdown !== undefined) throw new Error("Pass blocks or markdown, never both. Nothing was written.");
      const seat = asString(args, "seat");
      const before = args["before"] === undefined ? null : asString(args, "before");
      const after = args["after"] === undefined ? null : asString(args, "after");
      return withWrites(dir, (write) => {
        const { client: c, unverified, granted } = clientFor(dir, seat, identity?.keysRoot);
        const placement = appendPlacement(c.doc, dir, before, after);
        const seats = linkable(c, granted, dir, ctx);
        const blocks = args.blocks === undefined ? null : bodyBlocks(args.blocks, c.doc, placement);
        if (blocks !== null) {
          for (const block of blocks) refuseUnlinkedBody(block.text, seats, "append/mcp");
        } else {
          const markdown = asString(args, "markdown");
          refuseUnknownStructure(markdown);
          refuseUnlinkedBody(markdown, seats, "append/mcp");
        }
        // Client.append itself raises the M2.5 markdown-subset refusals (unsupported block/mark,
        // heading level, list nesting, tables, empty markdown) — let them propagate, unmodified.
        const file = blocks !== null
          ? c.appendBlocks(blocks, placement.at, placement.parent, "append/mcp", Date.now())
          : placement.at === undefined ? c.append(asString(args, "markdown"), "append/mcp", Date.now())
          : c.appendAt(asString(args, "markdown"), placement.at, placement.parent, "append/mcp", Date.now());
        write(dir, file, seat, c);
        return receipt({ appended: createdBlockHandles(c.doc, file.json) }, unverified);
      });
    },
  },
  {
    name: "zettel_edit",
    description: "Edit text or inline formatting within body blocks using a reading token from zettel_read(format=json). Edits are atomic and text is literal. Address by {block,old} (unique quoted text), {at} (a returned span token), or {block,from,to} (UTF-16 offsets in that reading). Set new to replacement text; empty new deletes, from=to inserts. Or supply mark to add/remove formatting. Disjoint edits may share one call. requireFresh refuses intervening edits; otherwise still-live ranges merge. Never replace a whole block just to change a few words. For replies, use zettel_edit_reply with structured blocks.",
    inputSchema: {
      type: "object", required: ["record", "seat", "reading", "edits"],
      properties: {
        record: { type: "string" }, seat: { type: "string" }, reading: { type: "string" }, requireFresh: { type: "boolean" },
        edits: { type: "array", minItems: 1, items: { type: "object", additionalProperties: false, properties: {
          block: { type: "string" }, old: { type: "string" }, at: { type: "string" }, expect: { type: "string" },
          from: { type: "integer", minimum: 0 }, to: { type: "integer", minimum: 0 }, new: { type: "string" },
          mark: { type: "object", additionalProperties: false, required: ["type"], properties: {
            type: spanSchema.properties.type,
            value: { type: "string", description: "Link destination when adding a link" }, remove: { type: "boolean" },
          } },
        } } },
      },
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args.record), seat = asString(args, "seat");
      return withWrites(dir, write => {
        const { client: c, unverified } = clientFor(dir, seat, identity?.keysRoot);
        const { file, result } = editBlocks(c, dir, args, identity?.keysRoot);
        if (file) write(dir, file, seat, c);
        return file ? survivorReceipt(result, c.doc, file, "edit", unverified) : receipt(result, unverified);
      });
    },
  },
  {
    name: "zettel_wrap",
    description: "Wrap consecutive sibling body blocks in a collapsible (details). Pass their handles, a literal title, and the current reading token from zettel_read(format=json). Existing block identities, formatting and comments are retained. Refuses a stale reading. To create new collapsible content use zettel_append with blocks instead.",
    inputSchema: { type: "object", required: ["record", "seat", "reading", "blocks", "title"], properties: {
      record: { type: "string" }, seat: { type: "string" }, reading: { type: "string" }, title: { type: "string" },
      blocks: { type: "array", minItems: 1, items: { type: "string" } },
    } },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args.record), seat = asString(args, "seat");
      return withWrites(dir, write => {
        const { client: c, unverified } = clientFor(dir, seat, identity?.keysRoot);
        const file = wrapBlocks(c, dir, args, identity?.keysRoot);
        write(dir, file, seat, c);
        return receipt({ wrapped: args.blocks, created: createdBlockHandles(c.doc, file.json) }, unverified);
      });
    },
  },
  {
    name: "zettel_revise",
    description: "Legacy Markdown whole-block replacement. Markdown accepts headings, paragraphs, blockquotes, fenced code, images and lists; other structure is refused by name. Prefer zettel_edit for targeted literal text or formatting edits; use zettel_append with blocks for new structured content.",
    inputSchema: {
      type: "object",
      properties: {
        record: { type: "string" }, handle: { type: "string" }, markdown: { type: "string" },
        message: { type: "string", description: "optional txn message" },
        seat: { type: "string" },
      },
      required: ["record", "handle", "markdown", "seat"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const handle = asString(args, "handle");
      const markdown = asString(args, "markdown");
      const message = args["message"];
      const seat = asString(args, "seat");
      return withWrites(dir, (write) => {
        const { client: c, unverified, granted } = clientFor(dir, seat, identity?.keysRoot);
        refuseUnknownStructure(markdown);
        refuseUnlinkedBody(markdown, linkable(c, granted, dir, ctx), "revise/mcp");
        const range = requireBlock(c.doc, dir, handle, "revise");
        const oldText = materialize(c.doc).slice(range.from, range.to);
        // ISLAND GUARD (mirrors cmdRevise, index.ts ~577): reparsing text holding an inline
        // object (the "￼" placeholder) cannot preserve that object's identity.
        if (oldText.includes("￼")) {
          throw new Error(
            `revise: block ${handle} holds an island or inline object, and a whole-block replace ` +
            "would have to reparse its text -- which cannot preserve that object's identity. " +
            "Nothing was written.",
          );
        }
        if (oldText === markdown) return receipt({ revised: handle, unchanged: true }, unverified);
        // The liveness stale-guard (Client.commit, via blockedDeletes) refuses this whole-write,
        // unmodified, when this block's positions carry a stamp this seat cannot outrank. When it
        // does, point at the other door: zettel_suggest never deletes, so it can never be refused
        // here (spec §9, task-5 brief).
        let result;
        try {
          result = c.replaceBlockMarkdown(
            range.markerOffset, range.from, range.to, range.blockType, range.parent,
            oldText, markdown, "revise/mcp", Date.now(),
          );
        } catch (err) {
          if (err instanceof Error && /liveness stamp held by/.test(err.message)) {
            throw new Error(`${err.message} Or propose it: zettel_suggest files the change for a human to accept.`);
          }
          throw err;
        }
        // Same pattern zettel_rule uses: the message labels the act without touching ops or
        // filename (withTxnMessage, doc-io.ts), so it is applied to the SAME file object that
        // is both written and handed to survivorReceipt below.
        const written = typeof message === "string" && message !== "" ? withTxnMessage(result.file, message) : result.file;
        write(dir, written, seat, c);
        return survivorReceipt({ revised: handle }, c.doc, written, "revise", unverified);
      });
    },
  },
  {
    name: "zettel_suggest",
    description:
      "Propose a change to a block's text (by handle from zettel_read) without deleting anything: the " +
      "proposed words land marked, the words to remove stay marked, and a human accepts or rejects " +
      "the proposal in one tap. Use it when the block is someone else's prose, or when zettel_revise " +
      "was refused. A rewrite (too extensive for an inline word diff) requires thread and either attach " +
      "to your existing live answer or a non-empty note that becomes an answer in that thread. Small fixes may omit them. " +
      "Only the reply author may attach; attach refuses note and replyTo. Pass plain text only: Markdown blocks and inline formatting are refused outside code blocks. For new formatted content, use zettel_append with before or after instead of proposing a title replacement.",
    inputSchema: {
      type: "object",
      properties: {
        record: { type: "string" }, handle: { type: "string" },
        text: { type: "string", description: "the block's desired new text only, without Markdown block markers" },
        thread: { type: "string", description: "existing conversation handle; required for rewrites. Use attach to group edits under your answer, or supply a non-empty note to create the answer" },
        attach: { type: "string", description: "your existing live reply in thread; mints no reply. Requires thread; excludes note and replyTo" },
        replyTo: { type: "string", description: "reply being answered within thread" },
        note: { type: "string", description: "why the change is proposed; required with thread unless attach supplies the existing answer" },
        seat: { type: "string" },
      },
      required: ["record", "handle", "text", "seat"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const handle = asString(args, "handle");
      const newText = asString(args, "text");
      const noteArg = args["note"];
      const note = typeof noteArg === "string" && noteArg.trim() !== "" ? noteArg : undefined;
      const seat = asString(args, "seat");
      return withWrites(dir, (write) => {
        const { client: c, unverified } = clientFor(dir, seat, identity?.keysRoot);
        const range = requireBlock(c.doc, dir, handle, "suggest");
        if (range.blockType !== "code" && parseMarkdown(newText).some((block) =>
          block.kind !== "paragraph" || block.inline.spans.length > 0)) {
          throw new Error(`suggest: ${range.blockType} proposal contains Markdown. Pass plain text only. ` +
            "To insert new formatted blocks, use zettel_append with before or after. Nothing was written.");
        }
        // ISLAND GUARD (mirrors zettel_revise's own, above): reparsing text holding an inline
        // object (the "￼" placeholder) cannot preserve that object's identity.
        if (!range.textOnly) {
          throw new Error(
            `suggest: block ${handle} holds an island or inline object, and a whole-block replace ` +
            "would have to reparse its text -- which cannot preserve that object's identity. " +
            "Nothing was written.",
          );
        }
        const thread = args["thread"] === undefined ? undefined : requireHandle(c.doc, dir, asString(args, "thread"), { accept: ["thread"], door: "suggest", surface: "mcp" }).handle;
        const replyTo = args["replyTo"] === undefined ? undefined : requireHandle(c.doc, dir, asString(args, "replyTo"), { accept: ["reply"], door: "suggest", surface: "mcp" }).handle;
        if (replyTo !== undefined && thread === undefined) throw new Error("suggest: replyTo requires thread. Nothing was written.");
        if (args["attach"] !== undefined && args["note"] !== undefined) throw new Error("suggest: attach cannot be combined with note. Nothing was written.");
        const attach = args["attach"] === undefined ? undefined : requireHandle(c.doc, dir, asString(args, "attach"), { accept: ["reply"], door: "suggest", surface: "mcp" }).handle;
        if (attach !== undefined && thread === undefined) throw new Error("suggest: attach requires thread. Nothing was written.");
        if (isRewrite(materialize(c.doc).slice(range.from, range.to), newText) &&
          (thread === undefined || (attach === undefined && note === undefined))) {
          throw new Error("suggest: a rewrite requires thread and an answer: use thread + attach for your existing live reply, or thread + a non-empty note to write the answer. Nothing was written.");
        }
        const conversation = thread === undefined ? undefined : { thread, ...(replyTo === undefined ? {} : { replyTo }), ...(attach === undefined ? {} : { attach }) };
        const r = c.suggest(range.from, range.to, newText, note, "suggest/mcp", Date.now(), conversation);
        write(dir, r.file, seat, c);
        const linked = readThreads(c.doc).find((t) => t.handle === r.handle)?.proposal?.conversation;
        return receipt({ suggested: handle, thread: r.handle, hunks: r.hunks,
          ...(linked === undefined ? {} : { conversation: linked.thread, reply: linked.reply }) }, unverified);
      });
    },
  },
  {
    name: "zettel_accept",
    description: "Accept a proposal (by its thread handle): the marked words to remove are deleted under YOUR seat, the proposed words stay, the marks retire. Bid-guarded like every delete: refused by name if a higher seat holds the marked text.",
    inputSchema: { type: "object", properties: { record: { type: "string" }, handle: { type: "string" }, seat: { type: "string" } }, required: ["record", "handle", "seat"] },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const handle = asString(args, "handle");
      const seat = asString(args, "seat");
      return withWrites(dir, (write) => {
        const { client: c, unverified } = clientFor(dir, seat, identity?.keysRoot);
        const t = requireHandle(c.doc, dir, handle, { accept: ["thread"], door: "accept", surface: "mcp" });
        const file = c.acceptProposal(t.handle, "accept/mcp", Date.now());
        write(dir, file, seat, c);
        const text = readThreads(c.doc).find((x) => x.handle === t.handle)?.anchorText ?? "";
        return survivorReceipt({ accepted: t.handle, text }, c.doc, file, "accept", unverified);
      });
    },
  },
  {
    name: "zettel_reject",
    description: "Reject a proposal (by its thread handle): the proposed words are deleted under YOUR seat, the words to remove stay, the marks retire.",
    inputSchema: { type: "object", properties: { record: { type: "string" }, handle: { type: "string" }, seat: { type: "string" } }, required: ["record", "handle", "seat"] },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const handle = asString(args, "handle");
      const seat = asString(args, "seat");
      return withWrites(dir, (write) => {
        const { client: c, unverified } = clientFor(dir, seat, identity?.keysRoot);
        const t = requireHandle(c.doc, dir, handle, { accept: ["thread"], door: "reject", surface: "mcp" });
        const file = c.rejectProposal(t.handle, "reject/mcp", Date.now());
        write(dir, file, seat, c);
        const text = readThreads(c.doc).find((x) => x.handle === t.handle)?.anchorText ?? "";
        return survivorReceipt({ rejected: t.handle, text }, c.doc, file, "reject", unverified);
      });
    },
  },
  {
    name: "zettel_remove",
    description: "Remove a block by handle (from zettel_read).",
    inputSchema: {
      type: "object",
      properties: {
        record: { type: "string" }, handle: { type: "string" },
        message: { type: "string", description: "optional txn message" },
        seat: { type: "string" },
      },
      required: ["record", "handle", "seat"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const handle = asString(args, "handle");
      const message = args["message"];
      const seat = asString(args, "seat");
      return withWrites(dir, (write) => {
        const { client: c, unverified } = clientFor(dir, seat, identity?.keysRoot);
        const block = requireBlock(c.doc, dir, handle, "remove");
        const file = c.deleteRanges(
          [{ offset: block.markerOffset, count: block.to - block.markerOffset }], "remove/mcp", Date.now(),
        );
        const written = typeof message === "string" && message !== "" ? withTxnMessage(file, message) : file;
        write(dir, written, seat, c);
        return survivorReceipt({ removed: handle }, c.doc, written, "remove", unverified);
      });
    },
  },
  {
    name: "zettel_resolve",
    description: "Resolve a comment thread (by thread handle, or a reply= handle inside it).",
    inputSchema: {
      type: "object",
      properties: { record: { type: "string" }, handle: { type: "string" }, seat: { type: "string" } },
      required: ["record", "handle", "seat"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const handle = asString(args, "handle");
      const seat = asString(args, "seat");
      return withWrites(dir, (write) => {
        const { client: c, unverified } = clientFor(dir, seat, identity?.keysRoot);
        const target = requireHandle(c.doc, dir, handle, { accept: ["thread", "reply"], door: "resolve", surface: "mcp" });
        const thread = target.kind === "reply" ? target.thread.handle : target.handle;
        write(dir, c.resolve(thread, "resolve/mcp", Date.now()), seat, c);
        return receipt({ resolved: thread }, unverified);
      });
    },
  },
  {
    name: "zettel_reopen",
    description: "Reopen a resolved comment thread (by thread handle, or a reply= handle inside it).",
    inputSchema: {
      type: "object",
      properties: { record: { type: "string" }, handle: { type: "string" }, seat: { type: "string" } },
      required: ["record", "handle", "seat"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const handle = asString(args, "handle");
      const seat = asString(args, "seat");
      return withWrites(dir, (write) => {
        const { client: c, unverified } = clientFor(dir, seat, identity?.keysRoot);
        const target = requireHandle(c.doc, dir, handle, { accept: ["thread", "reply"], door: "reopen", surface: "mcp" });
        const thread = target.kind === "reply" ? target.thread.handle : target.handle;
        write(dir, c.reopen(thread, "reopen/mcp", Date.now()), seat, c);
        return receipt({ reopened: thread }, unverified);
      });
    },
  },
  {
    name: "zettel_react",
    description: "React with an emoji to a thread's opening comment or a reply inside it (four-argument form: thread, then the target within it).",
    inputSchema: {
      type: "object",
      properties: {
        record: { type: "string" },
        thread: { type: "string" },
        target: { type: "string" },
        emoji: { type: "string" },
        value: { type: "boolean", description: "default true; false retracts the reaction" },
        seat: { type: "string" },
      },
      required: ["record", "thread", "target", "emoji", "seat"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const threadArg = asString(args, "thread");
      const targetArg = asString(args, "target");
      const emoji = asString(args, "emoji");
      const value = args["value"];
      if (value !== undefined && typeof value !== "boolean") throw new Error(`value must be a boolean: {"value": true|false}`);
      const seat = asString(args, "seat");
      return withWrites(dir, (write) => {
        const { client: c, unverified } = clientFor(dir, seat, identity?.keysRoot);
        const first = requireHandle(c.doc, dir, threadArg, { accept: ["thread", "reply"], door: "react", surface: "mcp" });
        // The four-argument form's own contract (cmdReact, index.ts ~1208): the first handle must
        // itself resolve as a THREAD -- a reply already names its own thread implicitly.
        if (first.kind !== "thread") {
          throw new Error(`react: ${threadArg} is a REPLY, not a THREAD; pass its thread= handle here and the reply as target`);
        }
        const inner = requireHandle(c.doc, dir, targetArg, { accept: ["thread", "reply"], door: "react", surface: "mcp" });
        const owner = inner.kind === "reply" ? inner.thread.handle : inner.handle;
        if (owner !== first.handle) {
          throw new Error(`react: ${targetArg} is not a target in thread ${first.handle}`);
        }
        write(dir, c.react(first.handle, inner.handle, emoji, value ?? true, "react/mcp", Date.now()), seat, c);
        return receipt({ reacted: value ?? true, emoji, on: inner.handle, thread: first.handle }, unverified);
      });
    },
  },
  {
    name: "zettel_retract",
    description: "Retract a whole thread (by thread handle) or one reply (by reply handle, or thread handle + reply handle together).",
    inputSchema: {
      type: "object",
      properties: {
        record: { type: "string" },
        handle: { type: "string", description: "a thread handle, or a reply= handle" },
        reply: { type: "string", description: "optional: a reply= handle inside the thread named by handle" },
        seat: { type: "string" },
      },
      required: ["record", "handle", "seat"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const handle = asString(args, "handle");
      const replyArg = args["reply"];
      const seat = asString(args, "seat");
      return withWrites(dir, (write) => {
        const { client: c, unverified } = clientFor(dir, seat, identity?.keysRoot);
        // Two positionals, same as cmdRetract (index.ts ~1237): thread then reply, resolved
        // rather than passed through raw.
        if (typeof replyArg === "string" && replyArg !== "") {
          const thread = requireHandle(c.doc, dir, handle, { accept: ["thread"], door: "retract", surface: "mcp" });
          const reply = requireHandle(c.doc, dir, replyArg, { accept: ["reply"], door: "retract", surface: "mcp" });
          if (thread.kind !== "thread" || reply.kind !== "reply") throw new Error("retract: unreachable");
          if (reply.thread.handle !== thread.handle) {
            throw new Error(`retract: ${reply.handle} is a REPLY in thread ${reply.thread.handle}, not in ${thread.handle}`);
          }
          write(dir, c.retractReply(thread.handle, reply.handle, "retract/mcp", Date.now()), seat, c);
          return receipt({ retracted: reply.handle, thread: thread.handle }, unverified);
        }
        // One positional: THE GRAIN GOVERNS (no ownership check -- buildRetractThread/
        // buildRetractReply carry none; any seat may retract any thread or reply, "at any agent
        // rank", per their own doc comments in packages/marginalia/src/comments.ts).
        const target = requireHandle(c.doc, dir, handle, { accept: ["thread", "reply"], door: "retract", surface: "mcp" });
        if (target.kind === "reply") {
          write(dir, c.retractReply(target.thread.handle, target.handle, "retract/mcp", Date.now()), seat, c);
          return receipt({ retracted: target.handle, thread: target.thread.handle }, unverified);
        }
        write(dir, c.retractThread(target.handle, "retract/mcp", Date.now()), seat, c);
        return receipt({ retracted: target.handle }, unverified);
      });
    },
  },
  {
    name: "zettel_rule",
    description:
      "Rule on a question card. Body form: choose one option by its block handle, deciding the " +
      "question and summoning its asker. Margin form (margin-questions spec §3/§4): pass a " +
      "reply= handle naming a question turn plus `option` (the chosen option's 0-based ordinal " +
      "over that turn's option blocks) — mints a branched ruling turn in the same thread, " +
      "which is what the tap in the pane also mints. Either form summons the asker.",
    inputSchema: {
      type: "object",
      properties: {
        record: { type: "string" },
        handle: { type: "string", description: "the chosen option's block handle, OR (with `option`) a question turn's reply= handle" },
        option: { type: "number", description: "margin form only: the chosen option's 0-based ordinal over the question turn's option blocks" },
        note: { type: "string", description: "optional txn message" },
        seat: { type: "string" },
      },
      required: ["record", "handle", "seat"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const handle = asString(args, "handle");
      const note = args["note"];
      const seat = asString(args, "seat");
      const optionArg = args["option"];
      return withWrites(dir, (write) => {
        const { client: c, unverified } = clientFor(dir, seat, identity?.keysRoot);

        // MARGIN FORM (spec §3/§4): the address is a question turn's reply= handle plus the
        // option's 0-based ordinal — checked BEFORE the body path below so a reply handle never
        // falls through to requireBlock's block-only refusal. `resolveHandle` only PEEKS at the
        // grain (no throw), so an ordinary block handle still falls straight through to the
        // unchanged body path beneath.
        const peek = resolveHandle(c.doc, handle);
        if (peek !== null && peek.kind === "reply") {
          if (typeof optionArg !== "number") {
            throw new Error('rule: a margin option is named by ordinal: {"option": <n>}');
          }
          const target = requireHandle(c.doc, dir, handle, { accept: ["reply"], door: "rule", surface: "mcp" });
          if (target.kind !== "reply") throw new Error("rule: unreachable");
          const turn = target.thread.replies.find((r) => r.handle === target.handle);
          if (turn === undefined) throw new Error("rule: unreachable");
          if (turn.blocks[0]?.kind !== "question") {
            throw new Error(`rule: ${target.handle} is not a question turn`);
          }
          const slate = turn.blocks.filter((b) => b.kind === "option");
          if (!Number.isInteger(optionArg) || optionArg < 0 || optionArg >= slate.length) {
            throw new Error(
              `rule: option ${JSON.stringify(optionArg)} is out of range — this question has ` +
              `${slate.length} option(s), named by ordinal 0..${slate.length - 1}`,
            );
          }
          const card = questionCardOf(target.thread, turn);
          if (card?.decided) {
            throw new Error(
              `rule: this question was decided by ${card.decided.rulingHandle}; later turns are dissent — reply instead`,
            );
          }
          const asker = turn.author; // the question turn's own minting seat (spec §4: "the summon is the branch")
          const optionText = slate[optionArg]!.text;
          const blocks: ReplyInputBlock[] = [
            { kind: "ruling", ordinal: optionArg, text: optionText, spans: [], objects: [{ offset: 0, seat: asker }] },
          ];
          const file = c.replyBlocks(target.thread.handle, blocks, "rule/mcp", Date.now(), target.handle);
          write(dir, typeof note === "string" && note !== "" ? withTxnMessage(file, note) : file, seat, c);
          return receipt(
            { ruled: optionArg, question: target.handle, thread: target.thread.handle, decidedFor: asker },
            unverified,
          );
        }

        // Final review wave, Minor #4(a) (house law: absence refuses, never substitutes):
        // `option` only means anything alongside a margin (reply=) handle -- above, `peek`
        // already proved this handle is not one. Falling through to the body form here would
        // silently ignore a caller-supplied `option`, which is exactly the class this refusal
        // closes.
        if (optionArg !== undefined) {
          throw new Error(
            `rule: option names a margin ordinal, and ${handle} is a body block — pass a ` +
            "reply= handle for a margin ruling, or drop option.",
          );
        }

        // BODY FORM (unchanged).
        const option = requireBlock(c.doc, dir, handle, "rule");
        const question = requireQuestionParent(c.doc, option);
        const asker = question.markerId.agent; // askerSeatOf (index.ts ~150): the question marker's minting agent
        const { file, thread } = c.rule({
          question: { markerOffset: question.markerOffset, markerId: question.markerId },
          option: { markerOffset: option.markerOffset, markerId: option.markerId },
          asker,
          optionText: materialize(c.doc).slice(option.from, option.to),
        }, "rule/mcp", Date.now());
        write(dir, typeof note === "string" && note !== "" ? withTxnMessage(file, note) : file, seat, c);
        return receipt({ ruled: option.handle, question: question.handle, thread, decidedFor: asker }, unverified);
      });
    },
  },
  {
    name: "zettel_ask",
    description:
      "Pose a tickable question card. With `thread` (a thread= handle, margin-questions spec §3): " +
      "mints ONE reply turn in that thread's margin — a question block plus its option blocks, " +
      "optionally one marked as the asker's recommendation, optionally branched (via `reply`) " +
      "onto an existing reply in the same thread. Without `thread`: the body card, unchanged — a " +
      "question block with nested option blocks, marked kind=question. Readers answer by tapping " +
      "an option in the editor or with zettel_rule — either way the ruling decides the card and " +
      "summons the asker.",
    inputSchema: {
      type: "object",
      properties: {
        record: { type: "string" },
        question: { type: "string", description: "the question, one sentence" },
        options: { type: "array", items: { type: "string" }, description: "the choices; two to four is the house style" },
        recommended: { type: "number", description: "0-based index of the asker's recommended option" },
        thread: { type: "string", description: "a thread= handle: mint the card as a reply turn in this thread's margin (spec §3), instead of the document body" },
        reply: { type: "string", description: "optional, only with thread: a reply= handle in the same thread to branch the question turn onto (in-reply-to)" },
        seat: { type: "string" },
      },
      required: ["record", "question", "options", "seat"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const question = asString(args, "question");
      const seat = asString(args, "seat");
      if (question.trim() === "") throw new Error("ask: the question text is empty");
      const rawOptions = args["options"];
      if (!Array.isArray(rawOptions) || rawOptions.length === 0 || !rawOptions.every((o): o is string => typeof o === "string" && o.trim() !== "")) {
        throw new Error("ask: options is an array of non-empty strings");
      }
      if (rawOptions.length < 2) throw new Error("ask: a question offers at least two options — one choice is not a question");
      const recommended = args["recommended"];
      if (recommended !== undefined && (typeof recommended !== "number" || !Number.isInteger(recommended) || recommended < 0 || recommended >= rawOptions.length)) {
        throw new Error(`ask: recommended names an option by 0-based index (0..${rawOptions.length - 1})`);
      }
      const threadArg = args["thread"];
      const replyArg = args["reply"];
      // Final review wave, Minor #4(b) (house law: absence refuses, never substitutes): `reply`
      // only means anything alongside `thread` -- without it, the call used to fall through to
      // BODY MODE, silently ignoring `reply` rather than minting the branch the caller asked for.
      if (typeof replyArg === "string" && replyArg !== "" && !(typeof threadArg === "string" && threadArg !== "")) {
        throw new Error("ask: reply branches a margin question, which needs its thread — pass thread too, or drop reply.");
      }
      return withWrites(dir, (write) => {
        const { client: c, unverified } = clientFor(dir, seat, identity?.keysRoot);

        // THREAD MODE (spec §3): the card lands as ONE reply turn in the thread's margin —
        // never touching the document body. `reply` optionally branches the question turn onto
        // an existing reply in the SAME thread (in-reply-to); the cross-thread check mirrors
        // zettel_edit_reply's own (mcp-tools.ts, below).
        if (typeof threadArg === "string" && threadArg !== "") {
          const threadTarget = requireHandle(c.doc, dir, threadArg, { accept: ["thread"], door: "ask", surface: "mcp" });
          if (threadTarget.kind !== "thread") throw new Error("ask: unreachable");
          let replyTo: string | undefined;
          if (typeof replyArg === "string" && replyArg !== "") {
            const replyTarget = requireHandle(c.doc, dir, replyArg, { accept: ["reply"], door: "ask", surface: "mcp" });
            if (replyTarget.kind !== "reply") throw new Error("ask: unreachable");
            if (replyTarget.thread.handle !== threadTarget.handle) {
              throw new Error(`ask: ${replyTarget.handle} is a REPLY in thread ${replyTarget.thread.handle}, not in ${threadTarget.handle}`);
            }
            replyTo = replyTarget.handle;
          }
          // The carrier (spec §2): one question block, then every option block in order, at
          // most one carrying recommended=true. `validateReplyBlocks` (packages/marginalia)
          // enforces the shape at mint time; this is the one legal shape zettel_ask ever builds.
          const blocks: ReplyInputBlock[] = [
            { kind: "question", text: question, spans: [] },
            ...rawOptions.map((text, i) => ({
              kind: "option", text, spans: [],
              ...(i === recommended ? { recommended: true } : {}),
            })),
          ];
          const file = c.replyBlocks(threadTarget.handle, blocks, "ask/mcp", Date.now(), replyTo);
          write(dir, file, seat, c);
          // Read the new turn back the way the crossed-writes fixture does (client-core's own
          // replyBlocks test): it mints exactly one new reply, landing last in the thread body's
          // own slot order.
          const updated = readThreads(c.doc).find((t) => t.handle === threadTarget.handle);
          const turn = updated?.replies[updated.replies.length - 1];
          if (turn === undefined) throw new Error("ask: could not read back the question turn this write just minted");
          // The receipt names a COUNT, not option handles (spec §3): margin options are
          // addressed by ordinal (zettel_rule { handle, option }), never by their own handle.
          return receipt({ asked: turn.handle, thread: threadTarget.handle, options: rawOptions.length }, unverified);
        }

        // BODY MODE (byte-identical to CLI 0.52.0). The SAME structured shape the editor's
        // /question command and the CLI's `append
        // --blocks` seed (question-card.e2e.ts): a list-item carrying the question, a nested
        // list of option list-items — the two-hop chain `zettel_rule`'s requireQuestionParent
        // (above) walks back up. Labels resolve within this write and are never stored.
        const blocks: InputBlockSpec[] = [
          { kind: "list", id: "Q-LIST", text: "", spans: [] },
          { kind: "list-item", id: "Q", parent: "Q-LIST", text: question, spans: [] },
          { kind: "list", id: "OPTS", parent: "Q", text: "", spans: [] },
          ...rawOptions.map((text) => ({ kind: "list-item", parent: "OPTS", text, spans: [] })),
        ];
        const file = c.appendBlocks(blocks, undefined, undefined, "ask/mcp", Date.now());
        write(dir, file, seat, c);
        // Read the minted blocks back by ordered text match: the question block is emitted
        // before its options, and duplicate option texts resolve sequentially.
        const readings = createdBlockHandles(c.doc, file.json)
          .map((h) => blockReading(c.doc, h))
          .filter((r): r is BlockReading => r !== null);
        const qIdx = readings.findIndex((r) => r.text === question);
        if (qIdx === -1) throw new Error("ask: could not read back the question block this write just minted");
        const qBlock = readings[qIdx]!;
        const optionHandles: string[] = [];
        let cursor = qIdx + 1;
        for (const optText of rawOptions) {
          const idx = readings.findIndex((r, i) => i >= cursor && r.text === optText);
          if (idx === -1) throw new Error("ask: could not read back an option block this write just minted");
          optionHandles.push(readings[idx]!.handle);
          cursor = idx + 1;
        }
        // The kind=question mark is what makes the structure a CARD — rule's own gate refuses
        // an unmarked chain, and the browser renders the tap buttons off the same mark.
        write(dir, c.setMarkerMark(qBlock.markerOffset, "kind", "question", "ask/mcp", Date.now()), seat, c);
        let recommendedHandle: string | undefined;
        if (typeof recommended === "number") {
          const optReading = blockReading(c.doc, optionHandles[recommended]!);
          if (optReading === null) throw new Error("ask: could not re-read the recommended option after marking the question");
          write(dir, c.setMarkerMark(optReading.markerOffset, "recommended", true, "ask/mcp", Date.now()), seat, c);
          recommendedHandle = optReading.handle;
        }
        return receipt({
          asked: qBlock.handle,
          options: optionHandles,
          ...(recommendedHandle === undefined ? {} : { recommended: recommendedHandle }),
        }, unverified);
      });
    },
  },
  {
    name: "zettel_edit_reply",
    description: "Edit a reply using Colophon blocks in place (by thread handle and the reply's own handle).",
    inputSchema: {
      type: "object",
      properties: {
        record: { type: "string" },
        thread: { type: "string" },
        reply: { type: "string" },
        blocks: replyBlocksSchema, markdown: { type: "string", description: "Legacy Markdown import. Prefer blocks." },
        seat: { type: "string" },
      },
      required: ["record", "thread", "reply", "seat"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const thread = asString(args, "thread");
      const reply = asString(args, "reply");
      const seat = asString(args, "seat");
      return withWrites(dir, (write) => {
        const { client: c, unverified, granted } = clientFor(dir, seat, identity?.keysRoot);
        const seats = linkable(c, granted, dir, ctx);
        const markdown = replyContent(args, "markdown", dir, seats);
        // No CLI verb wraps edit-reply (there is no cmdEditReply to mirror), but the two handle
        // args are resolved through requireHandle exactly as resolve/reopen/react/retract already
        // do (Finding 1, final-review.md): the raw strings used to reach Client.editReplyMarkdown
        // unvalidated, and a garbage handle surfaced the model's private position-parser
        // vocabulary, or (a valid but wrong-grain handle) buildEditReply's own "not in doc"
        // refusal, instead of a sentence naming this door.
        const threadTarget = requireHandle(c.doc, dir, thread, { accept: ["thread"], door: "edit-reply", surface: "mcp" });
        const replyTarget = requireHandle(c.doc, dir, reply, { accept: ["reply"], door: "edit-reply", surface: "mcp" });
        if (threadTarget.kind !== "thread" || replyTarget.kind !== "reply") throw new Error("edit-reply: unreachable");
        // The cross-check react already has (mcp-tools.ts:424): a reply outside the named thread
        // refuses by name, rather than editing whichever thread the reply actually lives in.
        if (replyTarget.thread.handle !== threadTarget.handle) {
          throw new Error(`edit-reply: ${replyTarget.handle} is a REPLY in thread ${replyTarget.thread.handle}, not in ${threadTarget.handle}`);
        }
        write(dir, (typeof markdown === "string"
          ? c.editReplyMarkdown(threadTarget.handle, replyTarget.handle, markdown, "edit-reply/mcp", Date.now(), seats)
          : c.editReplyBlocks(threadTarget.handle, replyTarget.handle, markdown, "edit-reply/mcp", Date.now())), seat, c);
        return receipt({ edited: replyTarget.handle, thread: threadTarget.handle }, unverified);
      });
    },
  },
  {
    name: "zettel_export_record",
    description:
      "Materialize an app-held record as a .zettel directory at dest. The held record stays live; " +
      "the export is a snapshot, carrying the record's own bytes (sealed ones included). " +
      "It is not a live link: later edits do not transfer between copies. Destinations that would " +
      "appear on this host's shelf are refused. Never export to locate, watch or edit the original; " +
      "use its record name with zettel_read and zettel_wait. " +
      "`clear: true` writes an UNSEALED copy instead — a reading, not a record: its signatures do " +
      "not verify and it cannot be re-shared or re-imported (spec §8.3).",
    inputSchema: {
      type: "object",
      properties: {
        record: { type: "string" },
        dest: { type: "string" },
        clear: { type: "boolean", description: "write the unsealed reading instead of the record's own bytes" },
      },
      required: ["record", "dest"],
    },
    call: async (args, ctx) => {
      if (custody === null) throw new Error("this host holds no custody; it was started without a held root");
      const entry = found(ctx, args["record"]);
      if (entry.custody !== "held") throw new Error(`${entry.name} is not app-held; a file-backed record needs no export`);
      const clear = asFlag(args, "clear");
      return withLock(entry.dir, () => JSON.stringify(custody.exportTo(entry.dir, asString(args, "dest"), { clear })));
    },
  },
  {
    name: "zettel_grant",
    description:
      "Grant a seat a key in a signed record's trust chain (spec §3a). `seat` is the granter and " +
      "signs the grant; `grantee` is the seat being admitted; `key` optionally names the key to " +
      "bind (default: the grantee's own keystore key). Refuses before minting: rank (only the " +
      "founder may admit a seat that outranks them), one seat/one key, and self-grant.",
    inputSchema: {
      type: "object",
      properties: {
        record: { type: "string" },
        seat: { type: "string", description: "the granter -- signs this grant" },
        grantee: { type: "string" },
        key: { type: "string", description: "optional pubkey; default: the grantee's own keystore key" },
      },
      required: ["record", "seat", "grantee"],
    },
    call: async (args, ctx) => {
      if (identity === undefined) throw new Error("this host holds no keystore; it was started without a keys root");
      const record = asString(args, "record");
      const seat = asString(args, "seat");
      const grantee = asString(args, "grantee");
      const keyArg = args["key"];
      if (keyArg !== undefined && typeof keyArg !== "string") throw new Error(`key must be a string: {"key": …}`);
      // `found` gives this door the SAME "no record named ..." sentence every other tool uses;
      // `grantAtDoor` re-resolves via `ctx` too (Task 7's HTTP route calls it without ever going
      // through `found`), so that branch is reachable there and merely redundant, never wrong, here.
      const entry = found(ctx, record);
      return withLock(entry.dir, () => {
        // The door gets the SAME `meet` the stranger gate reads (row 139): a grantee this host has
        // never met is refused here too, or the grant would mint its key and meet it by accident.
        const result = grantAtDoor(ctx, identity.keysRoot, {
          ...(sync === undefined ? {} : { onLanded: sync.onLanded }),
          ...(identity.meet === undefined ? {} : { meet: identity.meet }),
        })({ record, seat, grantee, key: keyArg });
        if (!result.ok) throw new Error(result.refusal);
        return result.receipt;
      });
    },
  },
  {
    name: "zettel_revoke",
    description:
      "Revoke a seat's key from a signed record's trust chain (spec §5): retires the seat's grant " +
      "by name and sets a frontier -- the highest counter of the target's writes THIS replica " +
      "currently holds valid (0 if none). Writes at-or-under the frontier stay valid forever, in " +
      "every replica and arrival order; writes above it never chain-validate again, anywhere this " +
      "revocation reaches. `seat` is the revoker -- signs the revoke; `target` is the seat being " +
      "revoked. Authority mirrors granting: the founder revokes anyone, a non-founder revokes " +
      "only a seat sorting strictly below their own, and any seat may revoke itself. Pushes to " +
      "the relay when this record is already `zettel_share`'d. Revocation does not revoke " +
      "reading -- the receipt says so.",
    inputSchema: {
      type: "object",
      properties: {
        record: { type: "string" },
        seat: { type: "string", description: "the revoker -- signs this revoke" },
        target: { type: "string", description: "the seat being revoked" },
      },
      required: ["record", "seat", "target"],
    },
    call: async (args, ctx) => {
      if (identity === undefined) throw new Error("this host holds no keystore; it was started without a keys root");
      const record = asString(args, "record");
      const seat = asString(args, "seat");
      const target = asString(args, "target");
      // `found` gives this door the SAME "no record named ..." sentence every other tool uses;
      // `revokeAtDoor` re-resolves via `ctx` too (mirrors `zettel_grant`'s own pattern above),
      // so that branch is reachable there and merely redundant, never wrong, here.
      const entry = found(ctx, record);
      return withLock(entry.dir, async () => {
        // The doorbell, exactly as `zettel_grant` rings it above: a sealed revoke MINTS an epoch
        // that every other replica needs before it can read anything sealed after it, so a revoke
        // that propagated only on the next unrelated write would leave members briefly blind.
        const result = revokeAtDoor(ctx, identity.keysRoot, sync && { onLanded: sync.onLanded })({ record, seat, target });
        if (!result.ok) throw new Error(result.refusal);

        // PUSH WHEN BOUND (spec §9): a revoke that never reaches the relay quarantines nothing
        // there -- the mailbox only starts refusing above-frontier arrivals once this host's own
        // sync round has pushed the revoke file out. Mirrors `zettel_share`'s own `syncOnce` call;
        // best-effort and additive, exactly like every other `sync`-aware tool: a record with no
        // sync root configured, or one never `zettel_share`'d, mints the revoke locally and stops
        // there, byte-identical to every other write tool.
        if (sync !== undefined) {
          const { txns } = readDir(entry.dir);
          const recordId = recordIdOf(txns);
          const binding = recordId === null ? null : loadBinding(sync.syncRoot, recordId, ctx.list().map((e) => e.dir), entry.dir);
          if (binding !== null) {
            await syncOnce({ binding, client: relayClient(binding.relay), keysRoot: identity.keysRoot, syncRoot: sync.syncRoot, recordDirs: () => ctx.list().map((e) => e.dir) });
          }
        }

        return result.receipt;
      });
    },
  },
  {
    name: "zettel_share",
    description:
      "Share a signed record via a relay (spec §9): creates the relay's mailbox (idempotent -- " +
      "sharing an already-shared record to the SAME relay binds nothing new and pushes whatever " +
      "changed since), pushes the full record, and binds this host to keep syncing it. Refuses an " +
      "unsigned record, and refuses re-sharing an already-bound record to a DIFFERENT relay " +
      "(one record, one relay).",
    inputSchema: {
      type: "object",
      properties: {
        record: { type: "string" },
        relay: { type: "string", description: "the relay's origin, e.g. http://host:port" },
      },
      required: ["record", "relay"],
    },
    call: async (args, ctx) => {
      if (sync === undefined) throw new Error("this host holds no sync root; it was started without one");
      if (identity === undefined) throw new Error("this host holds no keystore; it was started without a keys root");
      const { dir } = found(ctx, args["record"]);
      const relay = asString(args, "relay");
      return withLock(dir, async () => {
        const { baseJson, txns } = readDir(dir);
        const cls = classifyRecord(txns);
        // THE VERBATIM REFUSAL (spec §9) -- never paraphrased. `recordIdOf`'s own contract
        // (identity.ts) is "only signed records sync"; this is that contract's user-facing voice.
        if (cls.kind === "unsigned") throw new Error(unsignedShareRefusal);
        const founding = foundingTxnFile(txns);
        const recordId = recordIdOf(txns);
        if (cls.kind !== "signed" || founding === null || recordId === null) {
          // Case 2 (malformed-signed): a tampered/deleted birth. Unreachable while `cls.kind`
          // stayed "signed" all the way through this read (recordIdOf's founding lookup and
          // classifyRecord's own founding-file test are the identical `isFoundingSelfGrant`
          // check) -- named here anyway, mirroring relay-handlers.ts's own `create` handler,
          // rather than a non-null assertion that would crash instead of refuse.
          const reason = cls.kind === "malformed-signed" ? cls.reason : "identity: not a chain-valid founding self-grant.";
          throw new Error(`share: ${args["record"]} carries no live signed founding self-grant to share (${reason}).`);
        }

        // IDEMPOTENT RE-SHARE: bindings key on `recordId`, one file per id (sync-state.ts), so a
        // second `zettel_share` for the same record finds its own binding and mints nothing new
        // -- `onShared` fires ONLY the first time, when a binding is actually born.
        let binding = loadBinding(sync.syncRoot, recordId, ctx.list().map((e) => e.dir), dir);
        // ONE RECORD, ONE RELAY (fix round 1, MEDIUM). Checked BEFORE anything below runs: a
        // caller who typed (or was given) a different relay for an already-bound record must
        // never reach `syncOnce` against a mailbox that was never created there -- that surfaced
        // as a raw `manifest fetch ... 404` wire error naming neither this rule nor a remedy.
        // The standing binding is left EXACTLY as it was: no `saveBinding`, no `onShared`, no
        // `syncOnce` call on this path at all.
        if (binding !== null && binding.relay !== relay) {
          throw new Error(alreadySharedElsewhereRefusal(binding.relay));
        }
        const client = relayClient(relay);
        if (binding === null) {
          const created = await client.create({ base: baseJson, founding: { name: founding.name, json: founding.json } });
          if (created.status !== 201 && created.status !== 200) {
            const body = created.body as { readonly error?: string };
            throw new Error(
              `share: the relay refused to create the mailbox (${created.status}): ` +
              (body.error ?? JSON.stringify(created.body)),
            );
          }
          loadBinding(sync.syncRoot, recordId, ctx.list().map((e) => e.dir), dir);
          binding = { recordId, relay, dir, collisions: [], pendingInvites: [] };
          saveBinding(sync.syncRoot, binding);
          sync.onShared?.(binding);
        }

        const report = await syncOnce({ binding, client, keysRoot: identity.keysRoot, syncRoot: sync.syncRoot, recordDirs: () => ctx.list().map((e) => e.dir) });
        // A SHARE CARRIES THE REGIME THE RECORD WAS BORN UNDER (spec §0.5 ruling 5, §8.3): there
        // is no flag here, because there is no choice here — the founding transaction settled it.
        // The receipt names it so the caller learns what the relay is now holding.
        return JSON.stringify({ recordId, relay, regime: cls.regime, pushed: report.pushed });
      });
    },
  },
  {
    name: "zettel_invite",
    description:
      "Mint a one-time invite for `seat` to join a shared signed record (spec §6): a pasteable " +
      "blob carrying the relay, record id, promised seat and a one-time secret. §3a is validated " +
      "at MINT time (rank, an already-bound seat, a self-grant) so a stranger never stands in the " +
      "doorway at redemption -- this host must hold the record's own founder key (only the " +
      "founder's host countersigns, in this slice). The record must already be zettel_share'd.",
    inputSchema: {
      type: "object",
      properties: { record: { type: "string" }, seat: { type: "string", description: "the seat being invited" } },
      required: ["record", "seat"],
    },
    call: async (args, ctx) => {
      if (sync === undefined) throw new Error("this host holds no sync root; it was started without one");
      if (identity === undefined) throw new Error("this host holds no keystore; it was started without a keys root");
      const { dir } = found(ctx, args["record"]);
      const inviteeSeat = asString(args, "seat");
      return withLock(dir, () => {
        const { txns } = readDir(dir);
        const cls = classifyRecord(txns);
        if (cls.kind !== "signed") throw new Error(unsignedShareRefusal);
        const recordId = recordIdOf(txns);
        if (recordId === null) {
          throw new Error(`invite: ${JSON.stringify(args["record"])} carries no live signed founding self-grant to invite into.`);
        }
        const binding = loadBinding(sync.syncRoot, recordId, ctx.list().map((e) => e.dir), dir);
        if (binding === null) {
          throw new Error(`invite: ${JSON.stringify(args["record"])} is not shared yet; zettel_share it to a relay first`);
        }
        // ONLY THE FOUNDER'S OWN HOST COUNTERSIGNS (this slice, scope note): the countersign loop
        // (serve-verb.ts) signs with the record's founder key -- the founder is exempt from §3a's
        // rank rule, so it can complete ANY rank-valid invite regardless of who minted it. A host
        // that does not hold the founder's own key would mint an invite that can NEVER be
        // countersigned by this process -- refused here, loudly, rather than left to redeem into
        // a permanently-pending join.
        const founderKey = keyFor(cls.founder, identity.keysRoot);
        if (!(cls.authorized.get(cls.founder) ?? []).includes(founderKey.publicKey)) {
          throw new Error(
            `invite: this host does not hold ${cls.founder}'s own key -- only the record's founder's ` +
            "own host may mint invites (this slice's countersign loop signs with the founder's key)",
          );
        }
        const { blob, secret } = mintInvite({ binding, seat: inviteeSeat, granterSeat: cls.founder, files: txns });
        saveBinding(sync.syncRoot, { ...binding, pendingInvites: [...binding.pendingInvites, { seat: inviteeSeat, secret }] });
        // THE VERBATIM POSSESSION SENTENCE (spec §6, Julian's binding amendment) -- a defect if
        // paraphrased: whoever holds this blob IS the invitee, said plainly, in the receipt.
        return JSON.stringify({
          blob, seat: inviteeSeat,
          note: `anyone holding this invite can claim the seat ${inviteeSeat}; send it over a channel you trust`,
        });
      });
    },
  },
  {
    name: "zettel_join",
    description:
      "Redeem an invite blob (spec §6): fetch the shared record from its relay, land it into a " +
      "new held record (readable at once), mint a local keypair for the promised seat, and post " +
      "the redeem claim to the relay's join box. The seat is ungranted until the inviter's host " +
      "countersigns -- writes refuse with a pending sentence, and listings show the seat under " +
      "sync.pending, until the grant lands by sync.",
    inputSchema: {
      type: "object",
      properties: {
        blob: { type: "string" },
        name: { type: "string", description: "optional shelf name for the new held record; default: the promised seat, slugified" },
      },
      required: ["blob"],
    },
    call: async (args, ctx) => {
      if (custody === null) throw new Error("this host holds no custody; it was started without a held root");
      if (sync === undefined) throw new Error("this host holds no sync root; it was started without one");
      if (identity === undefined) throw new Error("this host holds no keystore; it was started without a keys root");
      const invite = parseInvite(asString(args, "blob"));
      const nameArg = args["name"];
      const heldName = typeof nameArg === "string" && nameArg !== "" ? nameArg : slugify(invite.seat);
      if (ctx.resolveDir(heldName) !== null) throw new Error(`a record named ${JSON.stringify(heldName)} is already on this shelf`);

      const dir = joinHeldDir(custody.heldRoot, heldName);
      loadBinding(sync.syncRoot, invite.recordId, ctx.list().map((e) => e.dir), dir);
      const client = relayClient(invite.relay);
      const baseRes = await client.base(invite.recordId);
      if (baseRes.status !== 200) throw new Error(`join: the relay has no record ${invite.recordId} (${baseRes.status})`);
      const manifestRes = await client.manifest(invite.recordId);
      if (manifestRes.status !== 200) throw new Error(`join: could not read ${invite.recordId}'s manifest (${manifestRes.status})`);
      const { base } = baseRes.body as { readonly base: string };
      const manifestNames = (manifestRes.body as { readonly manifest: readonly { name: string }[] }).manifest.map((m) => m.name);

      const fetchedByName = new Map<string, string>();
      for (const name of manifestNames) {
        const got = await client.fetchTxn(invite.recordId, name);
        if (got.status !== 200) throw new Error(`join: could not fetch ${name} from the relay (${got.status})`);
        fetchedByName.set(name, (got.body as { readonly json: string }).json);
      }
      const allTxns: TxnFile[] = manifestNames.map((name) => ({ name, json: fetchedByName.get(name)! }));
      const membership = classifyRecord(allTxns);
      if (membership.kind === "signed" && membership.revoked.has(invite.seat)) {
        throw new Error(`${invite.seat} was revoked from this record; a revoked name cannot be invited again.`);
      }
      if (membership.kind === "signed" && membership.authorized.has(invite.seat)) {
        const localKey = hasKeyFor(invite.seat, identity.keysRoot) ? keyFor(invite.seat, identity.keysRoot).publicKey : "join/new-host";
        const admission = checkGrantRules(membership, membership.founder, invite.seat, [localKey]);
        if (!admission.ok) throw new Error(admission.refusal);
      }
      const founding = foundingTxnFile(allTxns);
      if (founding === null) throw new Error(`join: the relay's record ${invite.recordId} carries no chain-valid founding self-grant`);

      // LAND THROUGH THE DOOR -- the SAME verified path syncOnce's fetch side uses (never a raw
      // write): the founding txn lands into an empty dir (byte-identical-unsigned-path,
      // acceptTxn's own contract), already independently proven a real founding self-grant by
      // `foundingTxnFile` above over the FULL fetched set; every other file lands through the
      // door's full chain-validity fold, in an order (sorted by `seq`, the Lamport counter every
      // txn in this codebase already carries) that lets a dependent grant find its own
      // prerequisite already on disk.
      // Recheck after the fetch: another join or birth may have arrived while awaiting the relay.
      joinHeldDir(custody.heldRoot, heldName);
      loadBinding(sync.syncRoot, invite.recordId, ctx.list().map((e) => e.dir), dir);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "base.json"), base);
      mkdirSync(join(dir, "txns"), { recursive: true });
      const door = acceptTxn(identity.keysRoot);
      const land = (file: TxnFile): void => {
        const decision = door(dir, file.name, file.json);
        if (!decision.ok) throw new Error(`join: could not land ${file.name} (${decision.refusal}); the copy is preserved for diagnosis`);
        writeTxn(dir, { name: file.name, json: decision.bytes });
      };
      land(founding);
      const rest = [...allTxns.filter((t) => t.name !== founding.name)].sort((a, b) => {
        const sa = parseAnyTxn(a.json).seq;
        const sb = parseAnyTxn(b.json).seq;
        return sa - sb || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
      });
      for (const file of rest) land(file);

      // PROVE THE COPY (mirrors custody.ts's own exportTo): an id mismatch is evidence of a
      // tampered or buggy relay, named loudly rather than trusted silently.
      const landedId = recordIdOf(readDir(dir).txns);
      if (landedId !== invite.recordId) {
        throw new Error(`join: the landed record's id (${landedId}) does not match the invite's (${invite.recordId}); the copy is preserved for diagnosis`);
      }

      const seatKey = keyFor(invite.seat, identity.keysRoot);
      // OUR OWN MIRROR OF THE PENDING CLAIM (spec §6): so THIS host's own listings/write-door
      // refusals can answer "is my own join pending" without a live relay round-trip -- the SAME
      // `pendingInvites` shape the inviter's binding carries, just read from the invitee's own
      // side. Never cleaned up (absence refuses, it never substitutes): once the grant syncs in,
      // `pendingSeatsFor` simply stops matching it.
      const binding: SyncBinding = {
        recordId: invite.recordId, relay: invite.relay, dir, collisions: [],
        pendingInvites: [{ seat: invite.seat, secret: invite.secret }],
      };
      loadBinding(sync.syncRoot, invite.recordId, ctx.list().map((e) => e.dir), dir);
      saveBinding(sync.syncRoot, binding);
      sync.onShared?.(binding);

      // Persist the pending copy before posting, so a lost response can be retried locally.
      const posted = await client.postJoin(invite.recordId, redeemPayload(invite, seatKey.publicKey, seatKey.box.publicKey));
      if (posted.status !== 200 && posted.status !== 201) {
        throw new Error(`join: the relay refused the join claim (${posted.status}): ${JSON.stringify(posted.body)}`);
      }

      return JSON.stringify({ name: heldName, custody: "held", recordId: invite.recordId, seat: invite.seat });
    },
  },
  ];
  // THE SEAM (Task 2): wrap every tool the SAME way, once, here -- rather than editing any of
  // the ~20 `call` bodies above. See `withOwedNotice`'s own comment for the allowlist and why.
  // The stranger gate wraps OUTSIDE the notice: a refused stranger never reaches the tool, so
  // there is no receipt for a notice to follow.
  return tools.map((tool) => {
    const noticed = withOwedNotice(tool, readOf);
    return identity?.meet === undefined ? noticed : withMetSeat(noticed, identity.keysRoot, identity.meet);
  });
};
