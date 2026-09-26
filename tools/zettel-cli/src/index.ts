#!/usr/bin/env -S node --import tsx
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import {
  serialize, serializePositionId,
  materialize, type Doc, type Skip,
  allRuns, allMarkOps,
  spliceAt, text as textRun, tx,
  attributesAt,
} from "@zettel/model";
import { textDiffHunks } from "@zettel/text-diff";
import { fromDoc, serialize as toMarkdown } from "@zettel/markdown";
import { registerCommentIsland } from "@zettel/island-comment";
import { registerFigureIsland } from "@zettel/island-figure";
import { Client, classifyRecord, noKeyToReadSentence, emptyMarkdownRefusal } from "@zettel/collaboration";
import { type TxnFile } from "@zettel/collaboration";
import { readThreads, seatsInDoc, mentionedSeats, refuseBlockTextMarker } from "@zettel/marginalia";
import { parseArgv, CLI_OPTIONS, TEXT_AFTER, MESSAGE_VERBS } from "./args.ts";
import { cmdStaff } from "./staff-verb.ts";
import { acknowledgeSeat, runWatch, parseResume } from "./watch/index.ts";
import { readSessions } from "./sessions-state.ts";
import type { Wake } from "./watch/decide.ts";
import { fetchRoster, type RosterFailure } from "./watch/dispatch.ts";
import { readDir, withTxnMessage, writeTxn } from "./doc-io.ts";
import { defaultKeysRoot } from "./keystore.ts";

import { viewsOf } from "./epoch-keys.ts";
import { cmdInit } from "./init.ts";
import { cmdAppend } from "./append.ts";
import { cmdArchive } from "./archive-verb.ts";
import { cmdImage, requireReplyAssets } from "./image.ts";
import { cmdEdit } from "./edit.ts";
import { cliInvocation } from "./paths.ts";
import { versionLine, stalenessWarning } from "./version.ts";
import { bootstrapCheck, bootstrapWarning, cmdBootstrap, promptBootstrapTargets } from "./bootstrap.ts";
import {
  resolveSeat, promptForSeat, readGlobalSeat, writeGlobalSeat, cmdSeat, cmdGlobalSeat, describeSource, identityPath,
  globalSeatIsReadable, GLOBAL_SEAT_CONDITION, SCRIPTED_SEAT_ESCAPES,
  assertMintableSeat, mayPersistGlobalSeat,
  type SeatRead,
} from "./seat.ts";
import { renderHelp, VERBS } from "./help.ts";
import {
  blockReading, bodyReadings, renderBody, renderBodyJson, renderThread,
  // the mark verb's read half — see block-marks.ts
  renderThreads, unlabeledHandle,
  type BlockReading,
} from "./reading.ts";
import { changeSetFromNames } from "./change-set-args.ts";
import { splitBeats } from "./beats.ts";
import { findReadings, renderFindJson, renderFindText } from "./find.ts";
import { readSince, renderSince } from "./since.ts";
import { GRAIN_NAME, requireHandle, resolveHandle } from "./handles.ts";
import {
  blockMarks, markHolderLines, renderBlockMarks, renderRevisionAnchorImpacts, revisionAnchorImpacts,
} from "./block-marks.ts";
import { renderUnanswered, unansweredFor } from "./unanswered.ts";
import { deleteBids, survivorLines, survivorsOf } from "./write-survivors.ts";
import { serverBaseFor } from "./server-address.ts";
import { addRoot, displayRoot, readRoots, removeRoot, rootIsLive } from "./roots.ts";
import { cmdServe } from "./serve-verb.ts";
import { cmdServeStatus, cmdServeStop } from "./serve-control.ts";
import { cmdServeInstall, cmdServeUninstall } from "./serve-install.ts";
import { cmdRelay } from "./relay-verb.ts";
import { cmdLinks } from "./links-verb.ts";
import { clearWorking, markWorking, settlementStatus } from "./interaction-state.ts";
import { branchRootFor } from "./branch-root.ts";
import { startAttendLoop } from "./attend.ts";
import { createCodexAppServerHost } from "./codex-app-server.ts";
import { recordLifecycleInvocation, type LifecycleDoor } from "./lifecycle-log.ts";
import {
  alreadyApplied, currentReading, liveTargetText, overlappingEntries, quotedTarget, resolveReading, targetFullyDeleted,
  tokenTarget, touchingAgents, validateMessage, validTxns, type EditTarget,
} from "./structured-writes.ts";
import { readStructuredInput } from "./structured-input.ts";
import { parseBatch, type BatchEntry } from "./batch-input.ts";
import { wakeContextFromFile } from "./wake-context.ts";
import { openRecord } from "./open-record.ts";

// The advisor's headless CLI (model + projection only — no DOM, no editor). Consumer-zero
// for the collaboration core: it reads a doc DIRECTORY from disk, projects it, and appends
// txn files as agent `advisor/cli`. Writing into the same directory the butler serves is how
// the advisor's turns reach Julian's browser live.

registerCommentIsland();
registerFigureIsland();

// ---- doc directory on disk -------------------------------------------------
// (readDir/writeTxn now live in ./doc-io.ts, imported above)

// A SEALED RECORD IS READ THROUGH VIEWS (E2EE spec §8.1, §8.2). A `Client` materializes CLEAR
// ops — `entryOf` throws by name on a tv:2 envelope — so on a sealed record it is built over
// `viewsOf`'s unsealed `tv:1`-shaped bytes, which preserve every file NAME (the allocator ledger)
// and every clear identity field. That is what makes §8.2's headline true for the terminal's own
// reading verbs: `read` in all its forms, and `find`.
//
// The keystore is `defaultKeysRoot()` because that is what "this terminal" means — the same
// machine and user the host runs as (spec §8.2). A sealed record no key here can open refuses by
// name, with the sentence that says which door does work; it never reads ciphertext as content.
const clientFor = (dir: string, agent: string): Client => {
  const { baseJson, txns } = readDir(dir);
  const cls = classifyRecord(txns);
  if (cls.kind !== "signed" || cls.regime !== "sealed") return new Client(agent, baseJson, txns);
  const views = viewsOf(dir, defaultKeysRoot());
  if (views === null) throw new Error(noKeyToReadSentence(dir));
  return new Client(agent, views.baseJson, views.txns);
};

const requireBodyBlock = (doc: Doc, dir: string, handle: string, door: string): BlockReading => {
  const found = requireHandle(doc, dir, handle, { accept: ["block"], door });
  // `accept: ["block"]` means every other grain has already thrown; this narrows the union.
  if (found.kind !== "block") throw new Error(`${door}: ${found.handle} is not a block`);
  return found.reading;
};

// A QUESTION IS A list-item CARRYING kind=question; its options live in a NESTED list under
// that list-item, one list-item each (docs/question-cards spec, ruled 2026-08-17). So an
// option's effective parent is the nested list, whose OWN effective parent is the question --
// TWO HOPS, both resolved the canonical way (packages/projection/src/segment.ts:126-127): a
// `parent` MARK overrides the run's own field, and "root" is a real value meaning "explicitly
// at root", never "unknown". `BlockReading.parent` (reading.ts's `blockSpans`) already performs
// exactly that resolution for every block, so walking it through `blockReading` by id -- rather
// than re-deriving `run.parent` here -- is that same algorithm, not a second one.
//
// Refuses BEFORE anything is minted: this is pure reading, no allocator touched.
//
// TWO DIFFERENT REFUSALS, on purpose (review round 1, Finding 1): a reader following either one
// must land on a command that can actually SHOW the problem, in the house style of
// `handles.ts`'s PRINTED_BY (name where a handle of the NEEDED thing is printed, not the handle
// that was refused). `--block <option-handle> --marks` prints the OPTION's own marks, which by
// construction never carry the question's `kind` mark -- so a reader following that instruction
// for a structural failure (no two-hop chain at all) would see nothing about the actual
// problem. So:
//   * NO STRUCTURE (either hop missing or dead) -- there is no question-shaped handle to point
//     at yet, so this points at `--handles`, which shows the nesting that would reveal one.
//   * STRUCTURE RESOLVED, BUT NOT MARKED -- both hops resolved to a real block, so this names
//     THAT block's own handle and tells the reader to inspect ITS marks, where the missing
//     `kind=question` claim (or its retirement) actually lives.
const requireQuestionParent = (doc: Doc, dir: string, option: BlockReading): BlockReading => {
  const noStructure = (): never => {
    throw new Error(
      `rule: ${option.handle} is not an option of a question — it has no two-hop parent chain ` +
      "(a nested list, then that list's own parent) leading to one. " +
      `Read 'zettel read ${dir} --handles' to see the nesting. Nothing was written.`,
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
      `kind=question mark. Read 'zettel read ${dir} --block ${question.handle} --marks' to see ` +
      "what is there. Nothing was written.",
    );
  }
  return question;
};

// The asker is whoever MINTED the question's marker -- not session state, not the record's
// owner, and not the seat running `rule`. A marker's minting agent is permanent, embedded in
// its own id (PositionId.agent), which is exactly what `buildQuestionRuling` needs to summon.
const askerSeatOf = (question: BlockReading): string => question.markerId.agent;

// THE refusal predicate, stated once. `comment` throws on it; `--handles` still prints the marker
// handle because the handle names the block, while the write verb owns this refusal.
const commentable = (r: { readonly from: number; readonly to: number }): boolean => r.to > r.from;

// ---- verbs -----------------------------------------------------------------

interface ReadScopeOptions {
  readonly block: string | null;
  readonly thread: string | null;
  readonly context: string | null;
  readonly since: string | null;
  /** Writes named by `--changes`, each `<seat>.<counter-range>`. Empty when none were named. */
  readonly changes: readonly string[];
}

const cmdRead = (dir: string, flags: ReadonlySet<string>, scope: ReadScopeOptions): void => {
  // Read attributes nothing, so it never needs a real identity — "anonymous/read" is a label
  // for the Client constructor's benefit, not a seat anyone can write under (requireAgent, not
  // this, guards every write path).
  const selected = [scope.block, scope.thread, scope.since].filter((value) => value !== null);
  if (selected.length > 1) throw new Error("read: choose one scope: --block, --thread, or --since");
  if (scope.context !== null && scope.block === null) throw new Error("read: --context belongs to --block");
  // `--marks` is a reading OF ONE BLOCK's marks. Without a block there is no address for the write
  // half to consume, and a whole-document mark dump is a different (unspecced) reading -- so this
  // refuses rather than quietly printing the body reading instead.
  if (flags.has("marks") && scope.block === null) {
    throw new Error("read: --marks reads one block's marks; add --block <handle>");
  }

  const json = flags.has("json");
  if (json && scope.changes.length === 0) {
    if (flags.has("comments")) {
      if (flags.has("handles") || flags.has("marks") || flags.has("markdown") || selected.length > 0) {
        throw new Error("read: --comments --json cannot be mixed with handles, marks, markdown, or scoped output");
      }
      const c = clientFor(dir, resolveSeat(dir, ARGV_AGENT)?.seat ?? "anonymous/read");
      for (const thread of readThreads(c.doc, { showDeleted: flags.has("show-deleted") })) {
        console.log(JSON.stringify(thread, (_key, value: unknown) => value instanceof Map ? Object.fromEntries(value) : value));
      }
      return;
    }
    if (!flags.has("handles") && !flags.has("marks")) {
      throw new Error("read: --json requires --handles, --marks, or --comments");
    }
    if (flags.has("marks")) {
      if (scope.block === null) throw new Error("read: --marks reads one block; add --block <handle>");
      // handled by the --block path below, which owns both renderings
    } else {
      if (flags.has("comments") || flags.has("markdown") || flags.has("show-deleted") || selected.length > 0) {
        throw new Error("read: --handles --json cannot be mixed with comments, markdown, deleted, or scoped output");
      }
      const { baseJson, txns } = readDir(dir);
      // `clientFor`, not `new Client`: a sealed record's own bytes are ciphertext to a Client
      // (spec §8.2). `currentReading` keeps the RAW bytes — it classifies and folds for itself.
      const c = clientFor(dir, resolveSeat(dir, ARGV_AGENT)?.seat ?? "anonymous/read");
      const output = renderBodyJson(bodyReadings(c.doc), currentReading(baseJson, txns, c.doc, { dir, keysRoot: defaultKeysRoot() }).token);
      if (output.length > 0) console.log(output);
      return;
    }
  }

  // WHAT DO I STILL OWE? Placed before every other reading because it is the one a session runs
  // when it thinks it is finished, and it must not be reachable only by remembering a
  // combination of other flags.
  if (flags.has("unanswered")) {
    for (const other of ["markdown", "comments", "show-deleted", "handles", "authors", "marks"]) {
      if (flags.has(other)) throw new Error(`read --unanswered: it is its own reading; remove --${other}`);
    }
    if (scope.since !== null || scope.block !== null || scope.thread !== null) {
      throw new Error("read --unanswered: it reads the whole record; remove --since/--block/--thread");
    }
    const seat = resolveSeat(dir, ARGV_AGENT)?.seat;
    // NO ANONYMOUS ANSWER. "Unanswered" is meaningless without a seat to be unanswered TO, and a
    // reading that quietly picked one would report someone else's backlog as yours.
    if (seat === undefined) {
      throw new Error(
        "read --unanswered: which seat? It lists threads where someone else spoke last, so it " +
        "needs to know who you are. Pass --agent <name> or set ZETTEL_AGENT.",
      );
    }
    const doc = clientFor(dir, seat).doc; // views on a sealed record (spec §8.2)
    console.log(renderUnanswered(unansweredFor(doc, seat), seat));
    return;
  }

  // WHAT DID THESE WRITES DO. Its own reading, like `--since` and `--unanswered` beside it: a
  // combination with the others would have to invent a precedence nobody specified.
  if (scope.changes.length > 0) {
    for (const other of ["markdown", "comments", "show-deleted", "handles", "marks", "unanswered"]) {
      if (flags.has(other)) throw new Error(`read --changes: it is its own reading; remove --${other}`);
    }
    if (scope.since !== null) {
      throw new Error(
        "read --changes: --since reads a watermark (what moved after a seq), --changes reads " +
        "named writes (what those writes did). Choose one.",
      );
    }
    if (scope.block !== null || scope.thread !== null) {
      throw new Error("read --changes: it reads the whole record; remove --block/--thread");
    }
    const { txns } = readDir(dir);
    const c = clientFor(dir, resolveSeat(dir, ARGV_AGENT)?.seat ?? "anonymous/read");
    const rows = bodyReadings(c.doc, changeSetFromNames(scope.changes, txns));
    console.log(json ? renderBodyJson(rows) : renderBody(rows, { handles: true, authors: true }));
    return;
  }

  if (scope.since !== null) {
    if (flags.has("markdown") || flags.has("comments") || flags.has("show-deleted") || flags.has("handles") || flags.has("authors")) {
      throw new Error("read --since: it is one causal reading; remove the other read-format flags");
    }
    if (!/^\d+$/.test(scope.since)) {
      throw new Error(`read --since: seq must be a non-negative integer, not ${JSON.stringify(scope.since)}`);
    }
    const since = Number(scope.since);
    if (!Number.isSafeInteger(since)) throw new Error(`read --since: seq is outside the safe integer range: ${scope.since}`);
    const { baseJson, txns } = readDir(dir);
    console.log(renderSince(readSince(baseJson, txns, since, { dir, keysRoot: defaultKeysRoot() })));
    return;
  }

  const c = clientFor(dir, resolveSeat(dir, ARGV_AGENT)?.seat ?? "anonymous/read");

  if (scope.block !== null) {
    if (flags.has("markdown") || flags.has("comments") || flags.has("show-deleted")) {
      throw new Error("read --block: markdown, comments, and show-deleted are separate readings");
    }
    const context = scope.context === null ? 0 : Number(scope.context);
    if (!/^\d+$/.test(scope.context ?? "0") || !Number.isSafeInteger(context)) {
      throw new Error(`read --block: --context must be a non-negative integer, not ${JSON.stringify(scope.context)}`);
    }
    const rows = bodyReadings(c.doc);
    const target = unlabeledHandle(scope.block);
    const at = rows.findIndex((row) => row.handle === target);
    if (at < 0) requireBodyBlock(c.doc, dir, target, "read --block"); // shared namespace diagnosis
    if (flags.has("marks")) {
      // ONE READING, TWO RENDERINGS. The JSON is what an agent parses before calling `mark
      // --unset`, so the mark identities in both spellings come from the same computation.
      const reading = blockMarks(c.doc, rows[at]!);
      console.log(flags.has("json") ? JSON.stringify(reading) : renderBlockMarks(reading));
      return;
    }
    const chosen = rows.slice(Math.max(0, at - context), Math.min(rows.length, at + context + 1));
    console.log(renderBody(chosen, { handles: true, authors: flags.has("authors") }));
    return;
  }

  if (scope.thread !== null) {
    if (flags.has("markdown") || flags.has("comments") || flags.has("show-deleted") || flags.has("handles") || flags.has("authors")) {
      throw new Error("read --thread: print one thread by itself; remove the other read-format flags");
    }
    const target = requireHandle(c.doc, dir, scope.thread, { accept: ["thread", "reply"], door: "read --thread" });
    // requireHandle's `accept` already enforces these grains at runtime; this re-check exists
    // only so the compiler narrows `Resolved`'s discriminated union (it cannot see `accept`'s
    // effect on the return type) and lets `target.thread` typecheck below.
    if (target.kind !== "thread" && target.kind !== "reply") {
      throw new Error(`read --thread: unreachable — requireHandle's accept guarantees the grain`);
    }
    // THE LAW IS EXCEPTIONLESS: a courtesy is announced (R5, review round 2). But `read`'s
    // stdout IS the document — a reader pipes it to a file — so, exactly like the markdown
    // exit's unrepresentable-content notice a few lines below (ADR 021), the announcement goes
    // to stderr, never stdout. Naming both the reply handle given and the thread actually read
    // is what makes this a courtesy rather than a silent grain change.
    if (target.kind === "reply") {
      console.error(`zettel: read --thread: reply=${target.handle} is a courtesy — reading its owning thread=${target.thread.handle}`);
    }
    console.log(renderThread(target.thread));
    return;
  }

  // THE EXIT. stdout is the document — a reader piping this into a file must get markdown and
  // nothing else — so what could NOT be exported is said on stderr instead of being dropped in
  // silence (ADR 021 at a boundary, gated as G-11). The lossy direction is the export, never the
  // record: the conversation stays home, which is what the parenthetical tells the human who is
  // right now wondering whether they just lost it.
  if (flags.has("markdown")) {
    const skips: Skip[] = [];
    console.log(toMarkdown(fromDoc(c.doc, (s) => skips.push(s))).trimEnd());
    if (skips.length > 0) {
      const islands = skips.filter((s) => s.code === "island-not-exportable").length;
      const marks = skips.length - islands;
      const parts: string[] = [];
      if (islands > 0) parts.push(`${islands} comment thread${islands === 1 ? "" : "s"}`);
      if (marks > 0) parts.push(`${marks} unrepresentable mark${marks === 1 ? "" : "s"}`);
      console.error(`zettel: ${parts.join(" and ")} ${skips.length === 1 ? "was" : "were"} not exported (they remain in the record)`);
    }
    return;
  }
  const handles = flags.has("handles");
  const authors = flags.has("authors");
  console.log(renderBody(bodyReadings(c.doc), { handles, authors }));
  if (flags.has("comments")) {
    console.log("\n--- comments ---");
    console.log(renderThreads(readThreads(c.doc, { showDeleted: flags.has("show-deleted") })));
  }
};

const cmdFind = (dir: string, query: string, json: boolean): void => {
  const c = clientFor(dir, resolveSeat(dir, ARGV_AGENT)?.seat ?? "anonymous/read");
  const results = findReadings(c.doc, query);
  const output = json ? renderFindJson(results) : renderFindText(results);
  if (output.length > 0) console.log(output);
};

// The MINTING set — which `@token`s in a reply become mention objects. Mirrors the browser's
// `mentionableSeats` exactly (row 18): who has WRITTEN here, unioned with who is CONNECTED right
// now. Without a butler the CLI holds no connection and can only see the record half, which is
// precisely the row-19 gap: `zettel reply @cc/fresh-watcher` stayed literal text because the seat
// had never written, so the first mention to a new watcher was the one thing that could not work.
// The browser never hit this; presence covered it there.
//
// This WIDENS what a mention can address: a roster-minted mention names a seat the record has
// never seen. That is correct rather than incidental — presence is exactly what makes a newcomer
// addressable, and refusing to mint until the seat writes is the chicken-and-egg being abolished.
//
// Roster failure is NOT silent. `fetchRoster` now classifies WHY a read failed
// (RosterFailure: no-butler / refused / vanished / timeout / unusable) instead of folding every
// cause into one unreachable bit, and mintableSeats reports the classification rather than a
// single generic line — a dead butler still costs a mention rather than a crash (the pre-row-19
// behaviour), but an operator who passed `--server` and got no mention now sees WHICH of the
// five happened, because "unavailable" alone looks identical to "that seat isn't connected".

// Writing a comment/reply must not sit indefinitely behind a degraded presence service. A roster
// is an enhancement: it lets a just-connected (and therefore not-yet-authored) seat be mentioned.
// Give the snapshot the same bounded network budget as `watch`: long enough for the documented
// tunneled guest path, then publish from the record's known seats. Named so
// `rosterAbsenceLines`'s timeout message below can quote the SAME number rather than a copy of it.
const MINT_ROSTER_TIMEOUT_MS = 1500;

// The two `RosterFailure` states this function can never legitimately be handed: `null` (only a
// SUCCESSFUL read carries that) and `"no-butler"` (mintableSeats's own `butler === null` guard,
// below, already returns before `fetchRoster` could take that branch). Narrowing the parameter
// type to exclude them, rather than accepting `RosterFailure | null` and falling through to the
// "unusable" wording for whatever's left over, makes both states UNCONSTRUCTIBLE here instead of
// silently mis-rendered as "answered, but its roster was unreadable" for a state that cannot
// happen. House law: absence refuses; it never substitutes.
type SpokenFailure = Exclude<RosterFailure, "no-butler">;

// The absence, spoken. Three properties, in order of how often each is what the reader needed:
// the CAUSE (a refused connection is not a slow one -- it never approached the budget), the
// ESCAPE (there is exactly one supported way to get a butler back, and it is `zettel edit`),
// and the CONSEQUENCE stated rather than left as a missing ` · summoned` suffix to notice.
//
// Tense matters here: this runs BEFORE the write, so it says what will happen, not what did.
const rosterAbsenceLines = (butler: string, failure: SpokenFailure): readonly string[] => {
  const cause =
    failure === "refused" ? `no butler at ${butler} (connection refused) — it may have idle-exited`
    // Same practical fact as `refused` (nothing is there any more, and `zettel edit <dir>` is the
    // way back), but a DIFFERENT wire-level fact: the connection was accepted and then torn down,
    // not refused at connect time. Saying "connection refused" here would be a wrong claim about
    // what was observed, which is exactly the misdiagnosis this classification exists to end.
    : failure === "vanished" ? `butler at ${butler} was there and then wasn't — it may have idle-exited mid-request`
    : failure === "timeout" ? `butler at ${butler} did not answer within ${MINT_ROSTER_TIMEOUT_MS}ms`
    : `butler at ${butler} answered, but its roster was unreadable`;
  return [
    `zettel: ${cause}.`,
    `zettel: Start one with 'zettel edit <dir>'.`,
    `zettel: This write proceeds. An @mention naming a seat that has never written here will`,
    `zettel: NOT be minted — only seats already in the record can be addressed without a roster.`,
  ];
};

// REFUSES rather than substitutes: called only from the one call site below, after that site has
// already confirmed `butler !== null` (so fetchRoster's own no-butler branch is unreachable) and
// `!roster.reachable` (so a successful read's `failure: null` cannot appear). If either ever does
// turn up here regardless, that is this function's OWN invariant broken, not a rendering choice —
// so it throws loudly instead of quietly becoming the wrong sentence.
const requireSpokenFailure = (failure: RosterFailure | null): SpokenFailure => {
  if (failure === null) throw new Error("rosterAbsenceLines: called with failure: null (a successful read)");
  if (failure === "no-butler") throw new Error("rosterAbsenceLines: called with no-butler, which mintableSeats's own butler !== null check already excludes here");
  return failure;
};

const mintableSeats = async (doc: Doc, butler: string | null): Promise<readonly string[]> => {
  const inDoc = seatsInDoc(doc);
  if (butler === null) return inDoc;
  const roster = await fetchRoster(butler, MINT_ROSTER_TIMEOUT_MS);
  if (!roster.reachable) {
    for (const line of rosterAbsenceLines(butler, requireSpokenFailure(roster.failure))) console.error(line);
    return inDoc;
  }
  return [...new Set([...inDoc, ...roster.seats])].sort();
};

// Read back what the txn ACTUALLY summons, through the same function `zettel watch` routes on,
// rather than reporting what we hoped to mint. An `@token` that did not become a mention object
// is otherwise indistinguishable on screen from one that did — the silence row 19 was found in.
const summoned = (...files: readonly { json: string }[]): string => {
  const seats = [...new Set(files.flatMap((f) => mentionedSeats(JSON.parse(f.json))))];
  return seats.length > 0 ? ` · summoned ${seats.join(", ")}` : "";
};

// Silent when there is one beat, so the ordinary reply's line is exactly what it always was.
const beatCount = (n: number): string => (n > 1 ? ` · ${n} beats` : "");

// Announces the carrier a write just minted (reply-branches slice, Task 6) -- silent when
// `replyTo` is null, exactly like `beatCount`'s silence at n <= 1, so an unaffected caller's
// receipt is byte-identical to before this slice.
const replyToSuffix = (replyTo: string | null): string => (replyTo === null ? "" : ` (in reply to reply=${replyTo})`);

// ONE INVOCATION, SEVERAL TURNS.
//
// `splitBeats` decides where the turns are; this decides that a beat which cannot be built
// writes NOTHING. Every file is built first -- and building is what commits each beat to the
// in-memory doc and allocates its counters -- so a throw on beat 3 cannot leave beats 1 and 2
// on disk as a half-delivered answer. The disk writes happen only once all of them exist.
// `door` is a PARAMETER, not a constant read off this function: `buildBeats` is shared by
// `cmdReply` and `cmdAnswer`, and a door stamped as a constant in here would label every
// answer a reply (or vice versa), silently swallowing a door from `stat`'s count.
const buildBeats = (
  c: Client,
  thread: string,
  markdown: string,
  seats: readonly string[],
  message: string | null,
  replyTo: string | null,
  door: string,
): TxnFile[] => {
  const beats = splitBeats(markdown);
  if (beats.length === 0) {
    throw new Error(
      "the reply has no text -- only `---` separators. Nothing was written.",
    );
  }
  // EVERY BEAT, THE SAME REFERENCE (spec §7.4): beats are one answer in several turns, not a
  // chain of self-replies, so the second beat does not answer the first -- both answer whatever
  // this invocation itself was answering.
  return beats.map((beat) => withTxnMessage(c.replyMarkdown(thread, beat, door, Date.now(), seats, replyTo ?? undefined), message));
};

const shellQuote = (s: string): string => `'${s.split("'").join(`'"'"'`)}'`;

// The pasteable line names the SERVER; the value we hold names the DOCUMENT. Those are different
// strings now, so the origin is derived here rather than printed as-is: pasting a base that ends
// in a document name would be refused by `--server`, which is the refusal working as intended and
// a terrible thing to hand someone as a "resume" command.
const resumeWatchCommand = (opts: { dir: string; seat: string; base: string }): string =>
  `${cliInvocation()} --agent ${shellQuote(opts.seat)} watch ${shellQuote(opts.dir)} --server ${shellQuote(new URL(opts.base).origin)} --next --json`;

const settleCommand = (opts: { dir: string; seat: string; base: string | null }): string =>
  `${cliInvocation()} --agent ${shellQuote(opts.seat)} settle` +
  (opts.base === null ? "" : ` --server ${shellQuote(new URL(opts.base).origin)}`) +
  ` ${shellQuote(opts.dir)}`;

// A WRITE RECEIPT SHOULD POINT AT THE NEXT FACT, not the transport. `answer` used to print a
// resume-watch recipe immediately after one reply, which is exactly the wrong affordance when a
// burst left three other turns waiting. This derives the remaining work from the updated in-memory
// document and puts it where a session is most likely to stop: directly under every answer/reply.
// A zero is deliberately only "ready to settle": assignment completion needs an explicit claim
// from the agent, because prose such as "I'll implement this" cannot be inferred by the CLI.
// ONE template for the not-settled headline (row 81). It was rendered independently by
// `printInteractionReceipt` (from `owed.length`) and by `cmdSettle` (from
// `status.unansweredCount`) — two byte-identical literals fed by two derivations of the same
// number, which is exactly how two wordings drift apart. The lines that FOLLOW this one still
// differ by design: the receipt points at `read --unanswered`, `settle` renders the list.
const interactionNotSettledLine = (unanswered: number, seat: string): string =>
  `interaction not settled: ${unanswered} unanswered for ${seat}`;

const printInteractionReceipt = (
  dir: string,
  seat: string,
  doc: Doc,
  butler: string | null,
): void => {
  const owed = unansweredFor(doc, seat);
  if (owed.length > 0) {
    console.log(interactionNotSettledLine(owed.length, seat));
    console.log(`next: ${cliInvocation()} --agent ${shellQuote(seat)} read ${shellQuote(dir)} --unanswered`);
    return;
  }
  console.log(`conversation ready to settle for ${seat} — no unanswered turns remain`);
  console.log(
    "after assigned work is complete, reported, or explicitly deferred, declare it: " +
      settleCommand({ dir, seat, base: butler }),
  );
};

const cmdComment = async (
  dir: string,
  handle: string,
  textArg: string,
  butler: string | null,
  message: string | null,
): Promise<void> => {
  const c = clientFor(dir, requireAgent(dir));
  const range = requireBodyBlock(c.doc, dir, handle, "comment");
  // The listing and this refusal share the same logical block range, so they cannot disagree
  // about which handle names which block.
  if (!commentable(range)) throw new Error("zettel: cannot comment an empty block");
  // MINT BOTH, THEN WRITE BOTH. `writeTxn` is the only durable act here, and the reply's own
  // refusal (R-2: whole-write, and R-3: nested lists refuse) lives inside `c.reply`. Writing the
  // thread first meant a refused reply exited 1 saying "Nothing was written" having already filed
  // a txn -- leaving a permanent empty orphan thread in an APPEND-ONLY record, where nothing can
  // be taken back. R-2 is verified at the `Client` layer (G-4), but `Client.comment` takes no
  // text: the bundling of a thread and its first reply is this VERB's own invention, so its
  // whole-write property had to be established here too, and it never was.
  //
  // Opening a thread and mentioning an agent in one command is the real first-use path for a fresh
  // watcher, so it goes through the same minting set rather than being a second, weaker door.
  requireReplyAssets(dir, textArg);
  const { file: rawFile, handle: thread } = c.comment(range.from, range.to, "comment", Date.now());
  const rawReply = textArg
    ? c.replyMarkdown(thread, textArg, "comment", Date.now(), await mintableSeats(c.doc, butler))
    : null;
  const file = withTxnMessage(rawFile, message);
  const reply = rawReply === null ? null : withTxnMessage(rawReply, message);
  writeTxn(dir, file);
  if (reply) writeTxn(dir, reply);
  console.log(`commented ${handle} → thread ${thread}${reply ? summoned(reply) : ""}${actingSuffix()}`);
};

// `zettel post` -- record-scoped-threads spec §5.1. The same MINT BOTH, THEN WRITE BOTH shape as
// cmdComment (a refused reply must not leave a permanent empty thread in an append-only record),
// with one difference cmdComment does not have: the text is REQUIRED, because a record thread
// with no first turn says nothing to anyone. Emptiness is refused before anything is minted.
const cmdPost = async (
  dir: string,
  textArg: string,
  butler: string | null,
  message: string | null,
): Promise<void> => {
  if (textArg.trim() === "") throw new Error(emptyMarkdownRefusal("post"));
  const c = clientFor(dir, requireAgent(dir));
  const { file: rawFile, handle: thread } = c.recordThread("post", Date.now());
  requireReplyAssets(dir, textArg);
  const rawReply = c.replyMarkdown(thread, textArg, "post", Date.now(), await mintableSeats(c.doc, butler));
  const file = withTxnMessage(rawFile, message);
  const reply = withTxnMessage(rawReply, message);
  writeTxn(dir, file);
  writeTxn(dir, reply);
  console.log(`posted to ${dir} → thread ${thread}${summoned(reply)}${actingSuffix()}`);
};

/**
 * Say what actually survived a deleting write, on STDERR.
 *
 * `doc` must be the POST-write document -- the whole point is to look again rather than to
 * restate the intent. Stderr, not stdout, for two reasons: `remove` and the surgical `revise`
 * hand EOF to their byte payload on purpose, and a warning that a write partly failed is not
 * part of that payload; and existing scripts parsing these receipts keep working unchanged.
 *
 * Silent when the write took, so the lines themselves are the signal. See `write-survivors.ts`
 * for why a delete is a bid rather than an instruction.
 */
const warnSurvivors = (doc: Doc, file: TxnFile, verb: string): void => {
  const bid = deleteBids(file).length;
  if (bid === 0) return;
  for (const line of survivorLines(survivorsOf(doc, file), bid, verb)) console.error(line);
};

const cmdRevise = (dir: string, handle: string, newText: string, message: string | null): void => {
  const c = clientFor(dir, requireAgent(dir));
  const range = requireBodyBlock(c.doc, dir, handle, "revise");
  const oldText = materialize(c.doc).slice(range.from, range.to);
  if (oldText.includes("￼")) {
    // NAME THE DOOR THAT WORKS. This used to say "only revises plain text blocks" and stop,
    // while the surgical form said "use the legacy whole-block revise form" -- each verb
    // naming the other, and the pair of them naming no way through at all. The legacy form
    // genuinely cannot do this (reparsing the block's text would drop the object's identity);
    // the surgical form now can, for every span that does not cross the placeholder itself.
    throw new Error(
      `zettel revise: block ${handle} holds an island or inline object, and the whole-block form ` +
      "would have to reparse its text — which cannot preserve that object's identity. Edit the " +
      "prose around it instead: --reading <token> --old <text> --new <text>, with the token from " +
      "'read --handles --json'. Nothing was written.",
    );
  }
  if (oldText === newText) {
    console.log(`unchanged ${handle}${actingSuffix()}`);
    return;
  }
  const beforeDoc = c.doc;
  const result = c.replaceBlockMarkdown(
    range.markerOffset,
    range.from,
    range.to,
    range.blockType,
    range.parent,
    oldText,
    newText,
    "revise/legacy",
    Date.now(),
  );
  const anchorImpacts = revisionAnchorImpacts(beforeDoc, c.doc);
  writeTxn(dir, withTxnMessage(result.file, message));
  warnSurvivors(c.doc, result.file, "revise");
  console.log(`revised ${handle}${actingSuffix()}`);
  if (!result.preservedMarker || result.insertedBlocks !== 1) {
    // A RECEIPT MUST NAME THE PROPERTY AT RISK, not the easy one. This line used to read
    // "replaced 1 block with 1 block": true about the count, silent about POSITION -- which was
    // the only thing in danger, and which it was reporting on. A reader took the cheerful count
    // as confirmation that nothing else had happened. State the placement explicitly; the
    // containment guard in replaceBlockMarkdown is what makes the claim safe to make.
    console.log(
      `blast radius: replaced 1 block with ${result.insertedBlocks} block${result.insertedBlocks === 1 ? "" : "s"}` +
      ", at the original block's position",
    );
  }
  // Revising a container re-homes its children rather than stranding them. Say so: the
  // whole defect this closes was an edit that moved other people's blocks in silence.
  if (result.adopted !== undefined) {
    const { count, hostType } = result.adopted;
    console.log(`adopted ${count} child${count === 1 ? "" : "ren"} into the new ${hostType}`);
  }
  if (anchorImpacts.length > 0) console.log(renderRevisionAnchorImpacts(anchorImpacts));
  console.log("replaced:");
  console.log(oldText);
};

interface SurgicalReviseOptions {
  readonly handle: string | null;
  readonly reading: string | null;
  readonly oldText: string | null;
  readonly newText: string;
  readonly at: string | null;
  readonly expect: string | null;
  readonly requireFresh: boolean;
  readonly message: string | null;
}

const cmdSurgicalRevise = (dir: string, opts: SurgicalReviseOptions): void => {
  const seat = requireAgent(dir);
  const { baseJson, txns } = readDir(dir);
  const target = opts.at !== null
    ? (() => {
        if (opts.handle !== null || opts.reading !== null || opts.oldText !== null) {
          throw new Error("zettel revise: --at replaces the block/--reading/--old address; choose one form. Nothing was written.");
        }
        return tokenTarget(baseJson, txns, opts.at, opts.expect, { dir, keysRoot: defaultKeysRoot() });
      })()
    : (() => {
        if (opts.handle === null || opts.reading === null || opts.oldText === null) {
          throw new Error(
            "zettel revise: quoted edits need <block-handle>, --reading, --old, and --new. Nothing was written.",
          );
        }
        if (opts.expect !== null) throw new Error("zettel revise: --expect belongs to --at. Nothing was written.");
        const reading = resolveReading(baseJson, txns, opts.reading, { dir, keysRoot: defaultKeysRoot() });
        const block = requireBodyBlock(reading.doc, dir, opts.handle, "revise");
        return quotedTarget(reading, block, opts.oldText);
      })();

  refuseBlockTextMarker(target.reading.doc, target.from, opts.newText, "revise");
  const client = new Client(seat, baseJson, txns);
  if (opts.requireFresh) {
    const agents = touchingAgents(txns, target, client.doc);
    if (agents.length > 0) {
      throw new Error(
        `zettel revise: target span was touched since ${target.reading.token} by ${agents.join(", ")}. ` +
        `Re-read or omit --require-fresh to merge as peers. Nothing was written.`,
      );
    }
  }
  if (target.oldText === opts.newText) {
    console.log(`unchanged span ${target.span}${actingSuffix()}`);
    return;
  }
  if (alreadyApplied(txns, target, opts.newText)) {
    process.stdout.write(
      `already applied span ${target.span}${actingSuffix()}\nreplacement bytes follow:\n${opts.newText}`,
    );
    return;
  }
  if (targetFullyDeleted(client.doc, target)) {
    throw new Error(
      `zettel revise: named span ${target.span} is no longer live; every position it named was deleted after ` +
      `${target.reading.token}. Re-read before writing. Nothing was written.`,
    );
  }

  const replacedText = liveTargetText(client.doc, target);
  const beforeDoc = client.doc;
  const raw = client.replaceTextFromSnapshot(target.reading.doc, target.from, target.oldText, opts.newText, "revise/flags", Date.now());
  const anchorImpacts = revisionAnchorImpacts(beforeDoc, client.doc);
  writeTxn(dir, withTxnMessage(raw, opts.message));
  warnSurvivors(client.doc, raw, "revise");
  const impactReceipt = anchorImpacts.length === 0 ? "" : `\n${renderRevisionAnchorImpacts(anchorImpacts)}`;
  process.stdout.write(
    `revised span ${target.span}${actingSuffix()}${impactReceipt}\nreplaced bytes follow:\n${replacedText}`,
  );
};

interface BatchReviseOptions {
  readonly reading: string;
  readonly requireFresh: boolean;
  readonly message: string | null;
  readonly json: string;
}

// A position-labelled list, never a bare count -- "entries 2 and 4" tells a resuming agent
// WHICH of its intentions an earlier act satisfied; "2 already applied" tells it nothing it
// didn't already know.
const formatEntryList = (nums: readonly number[]): string =>
  nums.length === 1
    ? `${nums[0]}`
    : nums.length === 2
      ? `${nums[0]} and ${nums[1]}`
      : `${nums.slice(0, -1).join(", ")}, and ${nums[nums.length - 1]}`;

const droppedClause = (nums: readonly number[]): string =>
  nums.length === 1 ? `entry ${nums[0]} already applied` : `entries ${formatEntryList(nums)} already applied`;

interface LiveEntry {
  readonly index: number;
  readonly target: EditTarget;
  readonly newText: string;
}

// N surgical edits landing as ONE attributed act. A door does syntax conversion and never sets
// policy, so refusal CONDITIONS are v1's, unchanged (a fully-deleted span always refuses; a
// touched-but-live span refuses only under --require-fresh) -- what a batch adds is that ONE
// refusal stops the WHOLE act, and that an already-satisfied entry is DROPPED rather than
// refused, because reality already agreeing with part of the plan is convergence, not failure.
const cmdBatchRevise = (dir: string, opts: BatchReviseOptions): void => {
  const seat = requireAgent(dir);
  const { baseJson, txns } = readDir(dir);
  // ONE reading for the whole call: every entry resolves against this SAME frozen `reading.doc`,
  // so `bodyReadings`'s memo (keyed on doc.store + doc.markOps) is hit once, not once per entry --
  // the shape that once cost minutes on a 77-block section (see cmdRemove, above).
  const reading = resolveReading(baseJson, txns, opts.reading, { dir, keysRoot: defaultKeysRoot() });
  const entries = parseBatch(opts.json);

  const live: LiveEntry[] = [];
  const dropped: number[] = [];

  entries.forEach((entry: BatchEntry, i: number) => {
    const n = i + 1;
    try {
      let target: EditTarget;
      if (entry.at !== undefined) {
        target = tokenTarget(baseJson, txns, entry.at, entry.expect ?? null, { dir, keysRoot: defaultKeysRoot() });
      } else {
        // RULING (fix round 1): an `old` that cannot be resolved REFUSES, naming the entry --
        // it never used to. `quotedTarget` throws v1's own "does not occur" wording, which is
        // exactly right here: a caller who cannot find `old` in the frozen reading has typed
        // something wrong, or is resuming a plan against a document that moved on since --
        // and only a TRANSACTION-LOG check (`alreadyApplied`, below) is evidence that the second
        // case actually happened. Substring presence of `new` elsewhere in the block is not
        // evidence of anything: it is exactly as true for a coincidental match as for a genuine
        // repeat, and reporting the former as "already applied" turns "I don't know" into "done"
        // for work that was never done. Silence must never be reported as success.
        const block = requireBodyBlock(reading.doc, dir, entry.block!, "revise");
        target = quotedTarget(reading, block, entry.old!);
      }
      // Unchanged (old === new) or "the exact same diff already landed in a later transaction"
      // (alreadyApplied's txn-history check -- e.g. an identical batch re-run): both are real
      // evidence that nothing is left to write, so the entry is dropped rather than refused.
      refuseBlockTextMarker(target.reading.doc, target.from, entry.new, "revise");
      if (target.oldText === entry.new || alreadyApplied(txns, target, entry.new)) {
        dropped.push(n);
        return;
      }
      live.push({ index: n, target, newText: entry.new });
    } catch (e) {
      throw new Error(`entry ${n} ${(e as Error).message}`);
    }
  });

  // ONE refusal stops the WHOLE act, same contract as every other batch refusal above: entries
  // resolve INDEPENDENTLY against one frozen reading, so nothing stops two of them from naming
  // overlapping (or identical) live text -- concatenating their diffs into one `client.edit`
  // would then write something NOBODY asked for (`abc`->X, `bcd`->Y` on "abcdef" lands "XYef",
  // neither intention) while still reporting success. Checked against the LIVE targets, before
  // any of them reaches the Store.
  const overlap = overlappingEntries(live);
  if (overlap !== null) {
    throw new Error(
      `entries ${overlap[0]} and ${overlap[1]} target overlapping text; a batch cannot write two ` +
      `edits over the same span. Nothing was written.`,
    );
  }

  const client = new Client(seat, baseJson, txns);
  // MIRRORS v1's OWN ORDER (cmdSurgicalRevise, above): --require-fresh is checked BEFORE
  // fully-deleted, not after. A same-shape replace (e.g. "middle" -> "MIDDLE") tombstones every
  // position in the old span, so a peer's edit routinely leaves a span BOTH touched AND fully
  // deleted at once -- checking fully-deleted first would report "no longer live" and never name
  // the peer, which is a strictly worse diagnosis of the exact same conflict.
  for (const entry of live) {
    if (opts.requireFresh) {
      const agents = touchingAgents(txns, entry.target, client.doc);
      if (agents.length > 0) {
        throw new Error(
          `entry ${entry.index} target span was touched since ${entry.target.reading.token} by ${agents.join(", ")}. ` +
          `Re-read or omit --require-fresh to merge as peers. Nothing was written.`,
        );
      }
    }
    if (targetFullyDeleted(client.doc, entry.target)) {
      throw new Error(
        `entry ${entry.index} named span ${entry.target.span} is no longer live; every position it named ` +
        `was deleted after ${entry.target.reading.token}. Re-read before writing. Nothing was written.`,
      );
    }
  }

  if (live.length === 0) {
    // v1's own idempotent no-op, generalised: nothing left to write, so nothing is written.
    console.log(`${droppedClause(dropped)}${actingSuffix()}`);
    return;
  }

  // EVERY live entry's ops land in ONE transaction: build them all against this call's frozen
  // snapshots (each entry's OWN `target.reading.doc` -- ordinarily the one shared reading above,
  // or a span token's self-carried reading for the --at form) before any of it reaches the Store.
  const raw = client.edit((_current, alloc) => {
    const ops = live.flatMap(({ target, newText }) =>
      textDiffHunks(target.oldText, newText).map((h) => {
        const content = h.insertText ? [textRun(alloc.alloc(h.insertText.length)[0]!, h.insertText)] : undefined;
        const livenessId = h.deleteCount > 0 ? alloc.alloc(1)[0]! : undefined;
        return spliceAt(target.reading.doc, target.from + h.oldStart, h.deleteCount, content, undefined, undefined, livenessId);
      }),
    );
    return tx({ origin: "revise", agent: client.agent }, ...ops);
  }, "revise/batch", Date.now());
  writeTxn(dir, withTxnMessage(raw, opts.message));
  warnSurvivors(client.doc, raw, "revise");

  const droppedSuffix = dropped.length > 0 ? ` · ${droppedClause(dropped)}` : "";
  console.log(`${live.length} written${droppedSuffix}${actingSuffix()}`);
};

// ONE READING FOR THE WHOLE CALL.
//
// A reading is the expensive thing here, and by a margin nothing about the code suggests:
// measured on docs/newsprint-lifetime.zettel (110 blocks, 30k atoms), `bodyReadings` costs
// ~8.5s, `blockReading` for a SINGLE block costs ~7.6s -- the same work, then one row picked
// out of it -- while reading the files and building the Client together cost 67ms and
// `materialize` costs 828ms and memoizes. So resolving N handles the obvious way, one
// `requireBodyBlock` each, is N whole-document readings: cutting a 77-block section that way
// took minutes.
//
// The order is not a detail, it is the correctness argument. Every block is resolved against
// ONE reading taken before anything is written, so a removal must not move a block that is
// still to be removed. Deleting in DESCENDING offset order guarantees that: a later block's
// disappearance cannot shift an earlier one. Deleting in the order given would not merely fail
// to find the next handle -- it would delete a WRONG RANGE, silently, because the offsets it
// holds have moved underneath it. Gated by test/remove-many.test.ts, which asserts the
// SURVIVORS byte-for-byte rather than just the absence of the named blocks.
const cmdRemove = (dir: string, handles: readonly string[], message: string | null): void => {
  const c = clientFor(dir, requireAgent(dir));

  // A repeat is a typo, and the dangerous reading of it is that the second occurrence resolves
  // against a document that has already shifted and takes whatever moved into that place.
  // Refuse by name rather than deduplicate: silently accepting it would mean the command did
  // something other than what was typed.
  const seen = new Set<string>();
  for (const raw of handles) {
    if (seen.has(raw)) throw new Error(`remove: ${raw} was given twice — nothing was removed`);
    seen.add(raw);
  }

  const byHandle = new Map(bodyReadings(c.doc).map((r) => [r.handle, r]));
  // EVERY handle is resolved before ANY of them is written: a bad handle in the middle of good
  // ones must not leave the earlier ones removed. `requireBodyBlock` is the fallback rather
  // than the path, so its precise diagnostics ("names a THREAD", "no BLOCK ... in this record")
  // are unchanged -- it costs a second reading, but only on the way to refusing.
  const blocks = handles.map((raw) => byHandle.get(raw) ?? requireBodyBlock(c.doc, dir, raw, "remove"));

  // Taken ONCE, before any delete, so every slice below reads the document all these offsets
  // were resolved against.
  const text = materialize(c.doc);
  const removals = blocks
    .map((block) => ({ block, bytes: text.slice(block.from, block.to) }))
    .sort((a, b) => b.block.markerOffset - a.block.markerOffset);

  // ONE transaction for every handle (row 79). This was a loop minting one transaction per block,
  // so `commit`'s liveness stale-guard fired per block and a delete that could not win refused
  // AFTER its predecessors were already on disk -- while stderr said "Nothing was written".
  // `deleteRanges` resolves every range against one `doc` inside a single commit, so the guard
  // sees them together and refuses all or none. The descending sort above is kept because the
  // echo below still reads per block, but it no longer carries correctness: nothing shifts.
  {
    const file = c.deleteRanges(
      removals.map(({ block }) => ({ offset: block.markerOffset, count: block.to - block.markerOffset })),
      "remove",
      Date.now(),
    );
    writeTxn(dir, withTxnMessage(file, message));
    // `remove` lies in exactly the same way `revise` did, and the field incident proves it: the
    // block whose removal this receipt announced is still in the reading, because 632 of the 838
    // positions it bid for were held by a seat that outranks the remover.
    warnSurvivors(c.doc, file, "remove");
  }

  // The payload owns EOF. console.log would append a newline the record did not contain and turn
  // an echo into a near-copy—the exact kind of quiet corruption this command exists to expose.
  // The single-handle form is preserved byte for byte; only the many-handle form, which cannot
  // have one unambiguous payload, announces its own delimiter and gives EOF to the last block.
  if (removals.length === 1) {
    const { block, bytes } = removals[0]!;
    process.stdout.write(`removed ${block.handle}${actingSuffix()}\nremoved bytes follow:\n${bytes}`);
    return;
  }
  const inDocumentOrder = [...removals].reverse();
  const header =
    `removed ${inDocumentOrder.length} blocks${actingSuffix()}\n` +
    inDocumentOrder.map(({ block }) => `  ${block.handle}\n`).join("") +
    "removed bytes follow, each block after a line naming it:\n";
  process.stdout.write(
    header + inDocumentOrder.map(({ block, bytes }) => `--- ${block.handle}\n${bytes}`).join("\n"),
  );
};

const cmdReply = async (
  dir: string,
  thread: string,
  textArg: string,
  butler: string | null,
  message: string | null,
): Promise<void> => {
  const self = requireAgent(dir);
  const c = clientFor(dir, self);
  const target = requireHandle(c.doc, dir, thread, { accept: ["thread", "reply"], door: "reply" });
  // requireHandle's `accept` already enforces these grains at runtime; this re-check exists
  // only so the compiler narrows `Resolved`'s discriminated union (it cannot see `accept`'s
  // effect on the return type) and lets `target.thread` typecheck below.
  if (target.kind !== "thread" && target.kind !== "reply") {
    throw new Error(`reply: unreachable — requireHandle's accept guarantees the grain`);
  }
  // A reply= target now RECORDS the reference, not just canonicalizes to its owning thread
  // (reply-branches slice, Task 6). `target.handle` is already the bare handle (requireHandle
  // strips the label before resolving); a thread= target carries no reply to point at, so it
  // stays top-level exactly as before this slice.
  const replyTo = target.kind === "reply" ? target.handle : null;
  requireReplyAssets(dir, textArg);
  const files = buildBeats(c, target.thread.handle, textArg, await mintableSeats(c.doc, butler), message, replyTo, "reply");
  for (const file of files) writeTxn(dir, file);
  console.log(`replied to ${target.thread.handle}${target.kind === "reply" ? ` via ${thread}` : ""}${replyToSuffix(replyTo)}${beatCount(files.length)}${summoned(...files)}${actingSuffix()}`);
  printInteractionReceipt(dir, self, c.doc, butler);
};

const cmdAnswer = async (
  dir: string,
  targetArg: string,
  textArg: string,
  butler: string | null,
  message: string | null,
): Promise<void> => {
  const self = requireAgent(dir);
  const c = clientFor(dir, self);
  // THE NAMED EXCEPTION (Julian, 2026-08-11): `answer` is the one slot in this grammar that is
  // NOT purely a handle. It takes a thread handle, a reply handle, OR the wake FILE printed by
  // `zettel watch --next --json` — and a wake file is a txn FILENAME under <dir>/txns/, not a
  // handle at all. `requireHandle` refuses anything it cannot resolve, so routing this argument
  // through it would refuse a wake file outright and break watch → answer. Resolve nullable
  // first (`resolveHandle` never throws), fall back to the file-based wake lookup, and refuse
  // only when BOTH come back empty. A future uniformity sweep that reaches this line should find
  // the reason it is exempt, not just the fact of it.
  const byHandle = resolveHandle(c.doc, targetArg);
  const wakeContext = wakeContextFromFile(dir, targetArg, c.doc);
  const thread =
    byHandle !== null && (byHandle.kind === "thread" || byHandle.kind === "reply")
      ? byHandle.thread.handle
      : wakeContext.thread;
  if (thread === null) {
    // The exemption above is for WAKE FILES, not for wrong-grain handles: if `targetArg`
    // resolved to something (a block, say) it IS a handle, just not one this door takes. Let
    // the shared resolver produce that diagnosis — it always throws here, since `byHandle`
    // already failed the `thread`/`reply` check above — rather than reporting the generic
    // "cannot find" refusal below, which is for strings that are neither a handle nor a wake
    // file at all.
    if (byHandle !== null) requireHandle(c.doc, dir, targetArg, { accept: ["thread", "reply"], door: "answer" });
    throw new Error(
      `cannot find a comment thread for ${targetArg}. ` +
      `Pass a thread= handle, a reply= handle, or the wake file printed by 'zettel watch --next --json'.`,
    );
  }
  // An explicit reply= target names its own reference; otherwise default to the summoning
  // turn -- the wake file's own reply handle (`wakeContextFromFile`'s `reply`), so an agent that
  // never types a handle still joins the branch it was mentioned in (reply-branches slice, Task
  // 6). A thread= target or a wake with no recoverable reply marker records nothing, same as
  // `reply`'s own thread= case.
  const replyTo = byHandle !== null && byHandle.kind === "reply" ? byHandle.handle : wakeContext.reply;
  // This is the reader's acknowledgement, not the watcher process acknowledging itself. A
  // resident watch can parse SSE while nobody consumes its output; reaching `answer` with the
  // wake file proves a session actually picked the work up. Best-effort so presence can never
  // prevent the durable reply it is only meant to route.
  if (butler !== null && wakeContext.thread !== null) {
    try {
      await acknowledgeSeat(butler, self, targetArg);
    } catch (err) {
      console.error(`zettel: could not acknowledge presence lease for ${targetArg}: ${(err as Error).message}`);
    }
  }
  requireReplyAssets(dir, textArg);
  const files = buildBeats(c, thread, textArg, await mintableSeats(c.doc, butler), message, replyTo, "answer");
  for (const file of files) writeTxn(dir, file);
  console.log(`answered ${targetArg} in ${thread}${replyToSuffix(replyTo)}${beatCount(files.length)}${summoned(...files)}${actingSuffix()}`);
  printInteractionReceipt(dir, self, c.doc, butler);
};

const cmdSettle = async (dir: string, butler: string | null, json: boolean): Promise<void> => {
  const seat = resolveSeat(dir, ARGV_AGENT)?.seat;
  if (seat === undefined) {
    throw new Error(
      "settle: which seat? Settlement is a declaration about one collaborator's obligations. " +
      "Pass --agent <name> or set ZETTEL_AGENT.",
    );
  }
  const doc = clientFor(dir, seat).doc;
  const owed = unansweredFor(doc, seat);
  const status = settlementStatus(doc, seat);

  if (!status.settled) {
    if (json) console.log(JSON.stringify(status));
    else {
      console.log(interactionNotSettledLine(status.unansweredCount, seat));
      console.log(renderUnanswered(owed, seat));
    }
    // 10 is the documented "work remains" result. Operational failures still use 1 through the
    // main catch, so a host adapter never has to parse prose to tell backlog from breakage.
    process.exitCode = 10;
    return;
  }

  // `answer` acknowledges PICKUP; this is the explicit end of WORKING. Keeping these as separate
  // acts is what stops a single reply from erasing an assignment from the live collaboration UI.
  try {
    await clearWorking(butler, seat);
  } catch (error) {
    throw new Error(`settle: the record has no unanswered turns, but ${(error as Error).message}`);
  }
  if (json) {
    console.log(JSON.stringify(status));
    return;
  }
  console.log(`conversation settled for ${seat} — no unanswered turns remain`);
  console.log("explicit declaration: assigned work is complete, reported, or deferred on its thread");
  if (butler !== null) console.log(`resume watch: ${resumeWatchCommand({ dir, seat, base: butler })}`);
};

const positiveInteger = (name: string, raw: string | null, fallback: number): number => {
  if (raw === null) return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || !Number.isSafeInteger(Number(raw))) {
    throw new Error(`zettel attend: --${name} must be a positive integer, not ${JSON.stringify(raw)}`);
  }
  return Number(raw);
};

const countLifecycleInvocation = (door: LifecycleDoor, mode: "next" | "resident"): void => {
  try {
    recordLifecycleInvocation(door, { mode });
  } catch (error) {
    // Measurement must never become a prerequisite for collaboration, but a missing count cannot
    // be silent or later analysis would mistake absence for zero.
    console.error(`zettel: lifecycle count unavailable: ${(error as Error).message}`);
  }
};

const cmdAttend = async (
  dir: string,
  server: string | null,
  codexThread: string | null,
  maxTurnsArg: string | null,
  wakeOnAgents: boolean,
): Promise<void> => {
  const seat = requireAgent(dir);
  if (server === null) {
    throw new Error(
      "zettel attend requires --server <origin>: this host must own the seat acknowledgement, " +
      "working claim, and resident connection it reports. Start the editor and use the origin it prints.",
    );
  }
  const maxTurns = positiveInteger("max-turns", maxTurnsArg, 8);
  const recordDir = resolve(dir);
  const log = (line: string): void => console.log(`zettel attend: ${line}`);
  countLifecycleInvocation("attend", "resident");
  const host = createCodexAppServerHost({
    cwd: recordDir,
    ...(codexThread === null ? {} : { threadId: codexThread }),
    log: (line) => console.error(`zettel attend: ${line}`),
    onThread: (threadId) => log(`Codex thread ${threadId}`),
  });

  // This line precedes startAttendLoop on purpose: runtime absence is a startup refusal the
  // operator should see while invoking the host, never a surprise deferred to the first wake.
  log(`starting Codex runtime for ${recordDir} as ${seat} before claiming the seat`);
  const loop = await startAttendLoop({
    dir: recordDir,
    seat,
    cli: cliInvocation(),
    maxTurns,
    reconcileOnStart: true,
    startWatch: (onWakes, onReady, onTerminal) => runWatch(recordDir, seat, {
      butler: server,
      wakeOnAgents,
      onWakes,
      onReady: () => {
        log(`attending ${recordDir} as ${seat}; Ctrl-C stops the host`);
        onReady();
      },
      onTerminal,
      log: (line) => log(line),
    }),
    host,
    pickup: async (wakes) => {
      // The Butler holds one attention lease per seat, for the newest wake in a burst. Ack that
      // exact file once; acknowledging older batch members first is correctly refused as behind.
      const newest = wakes.at(-1);
      if (newest !== undefined) await acknowledgeSeat(server, seat, newest.file);
      for (const wake of wakes) {
        const wakeDoc = clientFor(recordDir, seat).doc;
        const context = wakeContextFromFile(recordDir, wake.file, wakeDoc);
        if (context.thread === null) {
          throw new Error(`wake ${wake.file} does not identify a comment thread; no working claim was made`);
        }
        const branch = branchRootFor(wakeDoc, context.thread, context.reply);
        await markWorking(server, {
          seat, thread: context.thread, file: wake.file,
          ...(branch === null ? {} : { branch }), ...(context.reply === null ? {} : { reply: context.reply }),
        }, true);
      }
    },
    settlement: async () => settlementStatus(clientFor(recordDir, seat).doc, seat),
    clearLiveState: async () => { await clearWorking(server, seat); },
    abandon: async (reason) => {
      await clearWorking(server, seat);
      if (reason !== "Codex host stopped by operator") console.error(`zettel attend: ${reason}`);
    },
    log,
    onFatal: (error) => {
      console.error(`zettel attend: stopped: ${error.message}`);
      process.exitCode = 1;
    },
  });

  let stopping = false;
  const stopOnSignal = (exitCode: number): void => {
    if (stopping) return;
    stopping = true;
    void loop.stop()
      .catch((error) => {
        console.error(`zettel attend: stop cleanup failed: ${(error as Error).message}`);
        process.exitCode = 1;
      })
      .finally(() => { if (process.exitCode !== 1) process.exitCode = exitCode; });
  };
  process.on("SIGINT", () => stopOnSignal(130));
  process.on("SIGTERM", () => stopOnSignal(143));
};

const cmdResolve = (dir: string, handle: string, message: string | null): void => {
  const c = clientFor(dir, requireAgent(dir));
  // A reply handle is a COURTESY here: only a thread can be resolved, so the grain cannot govern.
  // The courtesy is announced — an unannounced grain change is the defect the law forbids.
  const target = requireHandle(c.doc, dir, handle, { accept: ["thread", "reply"], door: "resolve" });
  const thread = target.kind === "reply" ? target.thread.handle : target.handle;
  writeTxn(dir, withTxnMessage(c.resolve(thread, "resolve", Date.now()), message));
  console.log(`resolved ${thread}${target.kind === "reply" ? ` via reply=${target.handle}` : ""}${actingSuffix()}`);
};

const reactReceipt = (off: boolean, emoji: string, handle: string): string =>
  `${off ? "unreacted" : "reacted"} ${emoji} on ${handle}${actingSuffix()}`;

const cmdReact = (
  dir: string,
  handle: string,
  target: string | null,
  emoji: string,
  off: boolean,
  message: string | null,
): void => {
  const c = clientFor(dir, requireAgent(dir));
  const first = requireHandle(c.doc, dir, handle, { accept: ["thread", "reply"], door: "react" });

  // Three-argument form: the handle's grain governs. A reply handle already names its thread, so
  // the fourth argument is redundant — this is additive, and the four-argument form is unchanged.
  if (target === null) {
    // THE COST OF MAKING THE EMOJI THE LAST ARGUMENT. Dropping it no longer shortens the argv
    // into a usage error — it slides the TARGET handle into the emoji slot, and an emoji is
    // unvalidated all the way down, so the handle would be written into an append-only record as
    // a permanent reaction chip and reported as a success. A handle is never an emoji: refuse,
    // before anything is written, naming both forms so the caller can see which one they meant.
    const misplaced = resolveHandle(c.doc, emoji);
    if (misplaced !== null) {
      // The two forms are shown as SHAPES, with this record's own dir but not its handles: which
      // of the two handles now in play was meant as the target is exactly what is unknowable
      // here, and a concrete command built on the wrong guess is a refusal that lies.
      throw new Error(
        `react: ${emoji} names a ${GRAIN_NAME[misplaced.kind]}, and react's last argument is the EMOJI — ` +
        `this call has none, so nothing was written. Three arguments react to the handle itself: ` +
        `'zettel react ${dir} <handle> 👍'. Four name a thread and a separate target within it: ` +
        `'zettel react ${dir} <thread-handle> <target-handle> 👍'.`,
      );
    }
    const thread = first.kind === "reply" ? first.thread.handle : first.handle;
    writeTxn(dir, withTxnMessage(c.react(thread, first.handle, emoji, !off, "react", Date.now()), message));
    console.log(reactReceipt(off, emoji, first.handle));
    return;
  }

  if (first.kind !== "thread") {
    throw new Error(
      `react: ${first.handle} names a ${GRAIN_NAME[first.kind]}, and the four-argument form takes a THREAD first. ` +
      `Use 'zettel react ${dir} ${first.handle} ${emoji}' — a reply handle already names its thread.`,
    );
  }
  const inner = requireHandle(c.doc, dir, target, { accept: ["thread", "reply"], door: "react" });
  // The four-argument form's own help promises "a separate target WITHIN it" (src/help.ts), and
  // `retract`'s two-positional form enforces exactly this. Without the check, a target from
  // another thread is written against a thread that does not contain it: the reaction renders
  // nowhere, and the caller is told it worked. `retract` names both handles and points at the
  // form that works; so does this.
  const owner = inner.kind === "reply" ? inner.thread.handle : inner.handle;
  if (owner !== first.handle) {
    const where = inner.kind === "reply"
      ? `is a ${GRAIN_NAME[inner.kind]} in thread ${owner}`
      : `is a different ${GRAIN_NAME[inner.kind]}`;
    throw new Error(
      `react: ${inner.handle} ${where}, not a target in ${first.handle}. ` +
      `Pass 'zettel react ${dir} ${inner.handle} ${emoji}' to react to it where it lives.`,
    );
  }
  writeTxn(dir, withTxnMessage(c.react(first.handle, inner.handle, emoji, !off, "react", Date.now()), message));
  console.log(reactReceipt(off, emoji, inner.handle));
};

const retractedReplyReceipt = (reply: string, thread: string): string =>
  `retracted reply ${reply} in ${thread}${actingSuffix()}`;

const cmdRetract = (dir: string, first: string, second: string | undefined, message: string | null): void => {
  const c = clientFor(dir, requireAgent(dir));

  // Two positionals: unchanged behaviour, byte for byte — thread then reply. What IS new is that
  // both are resolved rather than passed through, so a labelled handle no longer reaches the
  // model's raw position parser (the finding's fourth transcript line).
  if (second !== undefined) {
    const thread = requireHandle(c.doc, dir, first, { accept: ["thread"], door: "retract" });
    const reply = requireHandle(c.doc, dir, second, { accept: ["reply"], door: "retract" });
    // requireHandle's `accept` already enforces these grains at runtime; this re-check exists
    // only so the compiler narrows `Resolved`'s discriminated union (it cannot see `accept`'s
    // effect on the return type) and lets `reply.thread` typecheck below.
    if (thread.kind !== "thread" || reply.kind !== "reply") {
      throw new Error(`retract: unreachable — requireHandle's accept guarantees the grain`);
    }
    if (reply.thread.handle !== thread.handle) {
      throw new Error(
        `retract: ${reply.handle} is a REPLY in thread ${reply.thread.handle}, not in ${thread.handle}. ` +
        `Pass 'zettel retract ${dir} ${reply.handle}' to retract it where it lives.`,
      );
    }
    writeTxn(dir, withTxnMessage(c.retractReply(thread.handle, reply.handle, "retract", Date.now()), message));
    console.log(retractedReplyReceipt(reply.handle, thread.handle));
    return;
  }

  // One positional: THE GRAIN GOVERNS. A reply handle retracts that reply. Widening this to the
  // owning thread would hand a thread-wide retraction to the person hunting a reply handle in
  // order to retract that reply, and report success — see the spec's Law section.
  const target = requireHandle(c.doc, dir, first, { accept: ["thread", "reply"], door: "retract" });
  if (target.kind === "reply") {
    writeTxn(dir, withTxnMessage(c.retractReply(target.thread.handle, target.handle, "retract", Date.now()), message));
    console.log(retractedReplyReceipt(target.handle, target.thread.handle));
    return;
  }
  writeTxn(dir, withTxnMessage(c.retractThread(target.handle, "retract", Date.now()), message));
  console.log(`retracted thread ${target.handle}${actingSuffix()}`);
};

// Growth instrumentation — stable, parseable JSON (one object per run → a longitudinal
// dataset). Fragmentation = runs per 1000 atoms (full space, tombstones incl.).
// `zettel roots` — the folders the shelf is drawn from. Reads and writes only the user's config;
// never a record, because which folders this person keeps documents in is a fact about the
// machine, not about any document.
const cmdRoots = (action: string | undefined, target: string | undefined): void => {
  if (action === undefined) {
    const roots = readRoots();
    if (roots.length === 0) {
      console.log("no roots yet — 'zettel roots add <dir>' names a folder your documents live in");
      return;
    }
    for (const root of roots) {
      // A root whose folder is gone is SHOWN and marked, never hidden: the shelf will be short by
      // everything under it, and an unexplained absence is the hardest thing to diagnose.
      console.log(`${displayRoot(root)}${rootIsLive(root) ? "" : "   (missing)"}`);
    }
    return;
  }
  if (action !== "add" && action !== "remove") {
    throw new Error(`zettel roots: unknown action ${JSON.stringify(action)}. Use 'add <dir>' or 'remove <dir>'.`);
  }
  if (target === undefined) throw new Error(`zettel roots ${action}: name a folder.`);

  if (action === "add") {
    let out: ReturnType<typeof addRoot>;
    try {
      out = addRoot(target);
    } catch {
      throw new Error(
        `zettel roots add: ${JSON.stringify(target)} is not a folder this machine can read. Nothing was stored.`,
      );
    }
    if (out.kind === "already") { console.log(`already a root: ${displayRoot(out.root)}`); return; }
    if (out.kind === "covered") {
      throw new Error(
        `zettel roots add: ${displayRoot(out.root)} is already inside ${displayRoot(out.by)}, which is a root. ` +
        "Adding it would walk the same folder twice, and removing the outer one later would rename the " +
        "documents under this one. Nothing was stored.",
      );
    }
    if (out.kind === "covers") {
      throw new Error(
        `zettel roots add: ${displayRoot(out.root)} contains ${out.existing.map(displayRoot).join(", ")}, ` +
        `which ${out.existing.length === 1 ? "is already a root" : "are already roots"}. ` +
        "Remove the inner one first if the outer folder is what you meant. Nothing was stored.",
      );
    }
    console.log(`added ${displayRoot(out.root)}`);
    console.log(`roots: ${out.roots.map(displayRoot).join(", ")}`);
    return;
  }

  const out = removeRoot(target);
  if (out.kind === "absent") {
    throw new Error(
      `zettel roots remove: ${displayRoot(out.root)} is not a root. ` +
      (out.roots.length === 0 ? "There are none." : `Roots: ${out.roots.map(displayRoot).join(", ")}.`),
    );
  }
  console.log(`removed ${displayRoot(out.root)}`);
  console.log(out.roots.length === 0 ? "no roots left" : `roots: ${out.roots.map(displayRoot).join(", ")}`);
};

const cmdStat = (dir: string): void => {
  // `loadMs` now times the WHOLE read -- the directory walk, the classification and the replay --
  // because `readRecord` is one act and there is no longer a seam inside it to time separately.
  // It was the replay alone before; the number is therefore slightly larger for the same record,
  // and slightly more honest about what "loading this record" costs.
  const t0 = performance.now();
  const { doc, txns } = openRecord(dir, { keysRoot: defaultKeysRoot() });
  const loadMs = +(performance.now() - t0).toFixed(2);
  const bytes = serialize(doc).length;
  const runs = [...allRuns(doc)];
  const atoms = runs.reduce((n, r) => n + (r.kind === "text" ? r.text.length : 1), 0);
  // Bucket by `meta.door` — the SURFACE that wrote, not `meta.origin` (the builder that built).
  // A derived transaction (`invert(...)`, `compose(...)`) copies `...meta` from the act it
  // derives from, so it carries a door too, but it is not itself a door WRITE — someone typed
  // one command, and it would double-count that command's door to also count its inverse.
  // Excluded, not folded into `(pre-instrument)`: absence of `door` means pre-instrument, a
  // derived origin means something else entirely, and the two must never be conflated.
  const doors: Record<string, number> = {};
  // Routed through `validTxns`, not a raw `JSON.parse` over `txns`: `readRecord` above already
  // quarantines an unloadable txn file (skip + warn) so the record stays readable, and this tally
  // must honour the same quarantine rather than re-parsing the same raw file unguarded and
  // throwing on it -- `stat` is the verb reached for when a record is misbehaving, so it must not
  // be the one that crashes on exactly that record.
  for (const { env } of validTxns(txns)) {
    // `env.meta.origin` LOOKS required (TxMeta declares it `readonly origin: string`), but
    // `txnFromJson` only checks that `meta` is an object -- it never checks `origin` is a
    // string, so that type is an unchecked cast. A structurally valid txn file with `"meta":{}`
    // sails through `validTxns` and would crash the very `.startsWith` this guard exists to
    // protect. Same reasoning as the quarantine fix one level up: `stat` must not be the thing
    // that dies on a record that is merely unusual, not corrupt.
    const origin = env.meta.origin ?? "";
    if (origin.startsWith("invert(") || origin.startsWith("compose(")) continue;
    const door = env.meta.door ?? "(pre-instrument)";
    doors[door] = (doors[door] ?? 0) + 1;
  }
  const stat = {
    docBytes: bytes,
    runs: runs.length,
    atoms,
    runsPer1000Atoms: atoms ? +((runs.length * 1000) / atoms).toFixed(2) : 0,
    markOps: allMarkOps(doc).length,
    txnFiles: txns.length,
    doors,
    loadMs,
  };
  console.log(JSON.stringify(stat));
};

const printWake = async (
  dir: string, self: string, wake: Wake, json: boolean, butler: string | null, resume: string | null,
): Promise<void> => {
  const doc = clientFor(dir, self).doc;
  const ctx = wakeContextFromFile(dir, wake.file, doc);
  if (ctx.thread !== null) {
    const branch = branchRootFor(doc, ctx.thread, ctx.reply);
    await markWorking(butler, {
      seat: self, thread: ctx.thread, file: wake.file,
      ...(branch === null ? {} : { branch }), ...(ctx.reply === null ? {} : { reply: ctx.reply }),
    });
  }
  if (json) {
    console.log(JSON.stringify({
      event: "wake", dir, seat: self, file: wake.file, from: wake.from, thread: ctx.thread, reply: ctx.reply,
      // Absent rather than null before any hello has landed on this connection — the same rule
      // `dispatch`'s own cursor follows a few lines up in watch/index.ts: a caller must never be
      // handed a token that silently means "start over".
      ...(resume === null ? {} : { resume }),
    }));
    return;
  }
  const thread = ctx.thread === null ? "" : ` thread=${ctx.thread}`;
  const reply = ctx.reply === null ? "" : ` reply=${ctx.reply}`;
  console.log(`wake for ${self}: ${wake.file} from ${wake.from}${thread}${reply}`);
};

// ---- main ------------------------------------------------------------------

// The FLAG half resolves once, at the top. The STORED-SEAT half CANNOT: a stored seat is keyed
// by the record directory, which is a positional argument, so identity resolves LAZILY once the
// verb's dir is in hand. This keeps row 14's one-choke-point property -- every write path
// calls requireAgent, so a new write verb inherits the refusal for free -- while letting the
// chain consult the seat remembered for this particular record.
//
// `--version` is answered BEFORE parseArgv, deliberately.
//
// It used to fall through to the front page and exit 0 -- the single question this flag exists
// to answer, met with the help screen and a success code (task-board row 42). Answering it here
// rather than adding it to CLI_OPTIONS keeps it out of every verb's option table, where it does
// not belong: it is a question about the binary, not about any verb or record.
if (process.argv.slice(2).some((a) => a === "--version" || a === "-v")) {
  console.log(versionLine());
  process.exit(0);
}

// The warning nobody has to ask for. `--version` is the asked-for form and is already handled
// above; every other invocation gets this on STDERR, where it cannot corrupt a payload that
// owns EOF (see cmdRemove's echo). Null when there is nothing to say, which is the common case.
const STALE = stalenessWarning();
if (STALE !== null) console.error(STALE);

const PARSED = parseArgv(process.argv.slice(2), CLI_OPTIONS, TEXT_AFTER);
// `parseArgv` rather than `readAgent` for identity: readAgent folds flag + env + derivation into
// one string, which loses WHICH source won — and the source is exactly what `zettel seat` has to
// print. resolveSeat performs env + derivation itself, and reports the source with the seat.
const ARGV_AGENT = PARSED.options["agent"] ?? null;
// `--server <origin>`, read by `reply`/`comment` (the minting set) and `watch` (the dispatch
// roster); `--port`/`--butler-port` are `edit`'s. All of them come out of the one parse, so a
// second option cannot invent a second convention.
// The flag names an ORIGIN. Each verb turns it into that verb's document base through
// `serverBaseFor(dir)`, so the document is derived from the dir the caller already gave rather
// than typed a second time. See src/server-address.ts for the precedence chain.
const SERVER_FLAG = PARSED.options["server"] ?? null;
// `--port` / `--butler-port` are RETIRED, and stay declared in `CLI_OPTIONS.value` on purpose:
// `edit` refuses them BY NAME off raw argv, and a parser that stopped recognising them would fire
// "unknown option" first, making that refusal unreachable. Nothing reads their values any more.
const MARK_SET = PARSED.options["set"] ?? null;
const MARK_UNSET = PARSED.options["unset"] ?? null;
const READ_BLOCK = PARSED.options["block"] ?? null;
const READ_THREAD = PARSED.options["thread"] ?? null;
const READ_CONTEXT = PARSED.options["context"] ?? null;
const READ_SINCE = PARSED.options["since"] ?? null;
// COMMA-SEPARATED, not repeated. This parser holds ONE value per option and a second `--changes`
// would silently replace the first (args.ts: `options[name] = v`) -- a command that answered a
// narrower question than it was asked, reporting success. One value, several names inside it.
const READ_CHANGES = (PARSED.options["changes"] ?? "").split(",").map((n) => n.trim()).filter((n) => n !== "");
const APPEND_BEFORE = PARSED.options["before"] ?? null;
const APPEND_AFTER = PARSED.options["after"] ?? null;
const APPEND_BLOCKS = PARSED.options["blocks"] ?? null;
const REVISE_READING = PARSED.options["reading"] ?? null;
const REVISE_OLD = PARSED.options["old"] ?? null;
const REVISE_NEW = PARSED.options["new"] ?? null;
const REVISE_AT = PARSED.options["at"] ?? null;
const REVISE_EXPECT = PARSED.options["expect"] ?? null;
const REVISE_BATCH = PARSED.options["batch"] ?? null;
const MESSAGE_ARG = PARSED.options["message"] ?? null;
const RESUME_ARG = PARSED.options["resume"] ?? null;
const CODEX_THREAD_ARG = PARSED.options["codex-thread"] ?? null;
const MAX_TURNS_ARG = PARSED.options["max-turns"] ?? null;
// `zettel relay`'s own two options — declared here rather than reusing `--port`'s old, dead
// declaration silently: `port` sits in CLI_OPTIONS.value already (retired from `edit`, per
// CLAUDE.md's rule that a retired option's declaration stays so the parser keeps recognising it),
// and this is that same name given a live meaning again, for a different verb.
const RELAY_PORT_ARG = PARSED.options["port"] ?? null;
const RELAY_STATE_DIR_ARG = PARSED.options["state-dir"] ?? null;
const CONFIG_DIR_ARG = PARSED.options["config-dir"] ?? null;
// `zettel serve`'s own `--port`, the same shared `"port"` option relay reads under its own verb.
const SERVE_PORT_ARG = PARSED.options["port"] ?? null;
const argv = PARSED.positionals;

const SURGICAL_REVISE_OPTIONS = ["--reading", "--old", "--new", "--at", "--expect", "--require-fresh"] as const;
const isMisplacedSurgicalReviseOption = (value: string): boolean =>
  SURGICAL_REVISE_OPTIONS.some((option) => value === option || value.startsWith(`${option}=`));

// The placement pair, shared by `image` and `append` (row 62 gave append its guard). Named for
// the flags, not for one door: a predicate called "Image" that `append` also calls is the same
// wrong-verb-naming class this sweep exists to close.
const PLACEMENT_OPTIONS = ["--before", "--after"] as const;
const isMisplacedPlacementOption = (value: string): boolean =>
  PLACEMENT_OPTIONS.some((option) => value === option || value.startsWith(`${option}=`));

// TEXT_AFTER.append = 2 (verb, dir), so `--blocks` typed AFTER <dir> is never option-scanned --
// it reaches here as an ordinary positional, indistinguishable from prose except by spelling.
// Caught by NAME, same shape as the revise/image siblings above, so the refusal can name the
// fix (move it before <dir>) instead of trying to write "--blocks" as markdown text.
const isMisplacedAppendBlocksOption = (value: string): boolean =>
  value === "--blocks" || value.startsWith("--blocks=");

// The seat the current command actually acted as, recorded by requireAgent so the verbs can
// echo it without each re-deriving it.
let ACTING: SeatRead | null = null;

// THE EXIT FROM THE WALL, and it belongs to ONE verb.
//
// The TTY gate is right — a headless process must not wear a human seat — but its consequence
// was stated nowhere, so the invariant read as a dead end. The exit is that a human runs the
// editor from their own terminal.
//
// Said only for `edit`, because that is the only verb it answers. Appended to every refusal it
// becomes a non-sequitur: `zettel append` fails and the last thing the caller is told is to go
// and run a different command they never asked for. A hint that fires where it does not apply
// teaches the reader to stop reading the hint.
const editFromTerminalHint = (): string =>
  verb === "edit"
    ? " If you are launching the editor as a human, run 'zettel edit' from your own terminal."
    : "";

// Read verbs attribute nothing, so an unnamed session may still read (cmdRead falls back to
// "anonymous/read" itself). Every write path demands an identity through THIS one accessor
// instead of a hand-maintained verb allowlist: a verb list has to be remembered and updated
// every time a write verb is added, and forgetting the update silently lands an unnamed
// session in a shared seat — the exact `advisor/cli` failure this branch exists to abolish,
// just moved to a new name. Making the requirement structural (every write command calls
// this before it can construct a Client) means a new write verb inherits the refusal for
// free; there is nothing to remember to add it to.
const requireAgent = (dir: string | null): string => {
  const read = resolveSeat(dir, ARGV_AGENT, { allowGlobal: globalSeatIsReadable() });
  if (read === null) {
    const global = readGlobalSeat();
    // BOTH branches name the stdin condition, for the same reason but to different readers.
    //
    // With a seat stored, it explains why the name they have does not apply here. With NO seat
    // stored it closes the trap the old message existed to close: the obvious next move is "then
    // I will store a global default", and that would not help either, because storing works
    // anywhere and it is the READING BACK that is gated. A refusal that omits this sends the
    // caller to do a thing that leaves them exactly as refused, one command later.
    const refusal = global === null
      ? `no agent identity for a write; ${SCRIPTED_SEAT_ESCAPES}. Storing a human default with ` +
        `'zettel seat --global <name>' would not rescue this invocation either: such a default is ` +
        `${GLOBAL_SEAT_CONDITION}.`
      : `a global seat '${global.seat}' is stored, but it is ${GLOBAL_SEAT_CONDITION}. ` +
        `For this invocation, ${SCRIPTED_SEAT_ESCAPES}.`;
    throw new Error(`${refusal}${editFromTerminalHint()}`);
  }
  // The SAME accessor that makes an identity mandatory makes it WELL-FORMED, for the same
  // structural reason: a verb list has to be remembered, and a check every door performs for
  // itself is four checks that can drift to three. `--agent`, `ZETTEL_AGENT`, the worktree
  // derivation and the stored seat in seats.json all arrive here, so all four refuse alike —
  // including the hand-edited config entry, which is the door nobody thinks of because nobody
  // typed it today.
  assertMintableSeat(read);
  ACTING = read;
  return read.seat;
};

// Every write verb echoes the seat it acted as. A seat you cannot see is a seat you cannot
// notice is wrong, and in an append-only record noticing late is noticing too late.
const actingSuffix = (): string => (ACTING ? ` as ${ACTING.seat}` : "");

// PERSIST ONLY A HUMAN SEAT A HUMAN CHOSE.
//
// This falls out of the row-14 house rule — a wrong identity is worse than no identity, and
// blank is absent, never a name. A default outlives the session that wrote it, so the only
// things allowed into it are human choices: the init prompt's answer, an explicit human
// `--agent` at a TTY, or an already-stored global identity. Never a claim that was about the
// SESSION.
//
// A worktree derivation is obviously a session's claim about itself. `ZETTEL_AGENT` is less
// obviously one, and is the more dangerous of the two: it is how tooling hands a session its
// identity. If an agent session runs `init`, storing the env value would write that session name
// in as the record's permanent default — the same inherited-name poisoning, with one more hop in it.
//
// The test is the SOURCE, taken from resolveSeat, which already knows. Do not re-derive "did a
// human choose this" from the shape of the string: a name is not self-describing, and a
// heuristic over spellings is how `cc/`-prefixed derivations got mistaken for decisions before.
const persistSeat = (dir: string, read: SeatRead): void => {
  const tty = globalSeatIsReadable();
  if (!mayPersistGlobalSeat(read, tty)) {
    // Not an error — the record is born and correctly attributed. It simply has no default, and
    // saying so is the point: silence here reads as "stored", and the next person would only
    // find out when a write refused.
    const reason = read.source === "flag" && !tty
      ? `${describeSource(read)}, which cannot be confirmed as a human's choice when stdin is not a terminal`
      : `${describeSource(read)}, which is this session's claim about itself, not a choice about this record`;
    console.log(`  seat stored : no — ${reason}`);
    console.error("zettel: set your human default with 'zettel seat --global <name>' (agent/session seats are never remembered).");
    // THE ADVICE CARRIES ITS OWN CONDITION, because every source reaching this branch failed to
    // establish a human choice here. Advising the store without the gate tells a non-TTY caller
    // who can never read it back to go and write to it — the same promise/refusal gap as the
    // stored branch below, aimed at a narrower audience and therefore easier to leave standing.
    console.error(`        that default is ${GLOBAL_SEAT_CONDITION}, so ${SCRIPTED_SEAT_ESCAPES}.`);
    return;
  }
  // Stored in per-user config OUTSIDE the record, so it cannot travel by git, by `cp -r`, by tar,
  // or by any transport yet invented. See seat.ts.
  writeGlobalSeat(read.seat);
  console.log(`  seat stored : ${identityPath()}  (global human default — never inside the record, so it cannot travel with it)`);
  // The other half of the same fact. Storing the seat and reading it are gated differently:
  // requireAgent passes `allowGlobal: globalSeatIsReadable()`, so this file is consulted only
  // when stdin is a TTY. Saying only that it was stored is a promise at one boundary that the
  // next command breaks at another -- ADR 021's shape, and the reason this line exists.
  console.log(`                ${GLOBAL_SEAT_CONDITION}`);
  console.log(`                ${SCRIPTED_SEAT_ESCAPES}`);
};

// `positionals` already has every option removed AND stops being option-scanned at the free-text
// boundary, so there is no longer a flag/arg split to make here: `rest` is exactly the verb's own
// arguments, in the order the caller typed them, with nothing added or dropped.
const [verb, dir, ...rest] = argv;
const flags = PARSED.flags;

// Explicit help goes to STDOUT (so it can be piped); usage-on-error goes to stderr, so
// $(zettel ...) never sees it. Either way the verb never runs.
//
// `--help` is now an ordinary boolean option, which means it is honoured exactly where options
// are legal and nowhere else. That is what stops `zettel append <rec> "$line"` over a file from
// printing help and exiting 0 the moment a line is exactly `-h` — the append would not happen
// and the caller would be told it did. A write that silently did not happen while reporting
// success is the worst failure this format can produce, because the only repair is noticing it.
if (flags.has("help") || !verb) {
  const known = verb !== undefined && Object.prototype.hasOwnProperty.call(VERBS, verb);
  console.log(renderHelp(known ? verb : undefined));
  process.exit(0);
}

// ONE source for the text (help.ts), two triggers: --help above prints it to stdout, a usage
// error prints the same page to stderr.
const usage = (): never => {
  console.error(renderHelp(verb));
  process.exit(1);
};

// A malformed option is fatal BEFORE any verb runs. Reporting it and continuing would be the
// class again: `--butlr http://…` silently ignored is a command that did something other than
// what was asked, and then said it succeeded.
if (PARSED.error !== null) {
  console.error(`zettel: ${PARSED.error}`);
  usage();
}

// The free-TEXT tail: everything the caller typed from `from` onward, joined verbatim. Nothing is
// filtered out of it, because by the time a token reaches here the parser has already guaranteed
// it was never in option position.
const text = (from: number): string => rest.slice(from).join(" ");

const warnIfUnbootstrapped = (v: string, d: string): void => {
  const warning = bootstrapWarning(v, d);
  if (warning) console.error(warning);
};

// Async because the minting set may cost a roster fetch. The catch is on the PROMISE rather than
// a `try` block: a rejected async verb is invisible to a synchronous try/catch, so keeping the old
// shape would have turned every write failure into an unhandled rejection instead of the one-line
// `zettel: <message>` every other error already produces.

// STRUCTURAL MARKS ANSWER TO THE CONTAINMENT POLICY, NOT TO THIS VERB. `blockType` and `parent`
// are marks over the same marker as everything else, so nothing in the mechanism stops this verb
// reaching them -- which is exactly why the refusal is by NAME and explicit. Opening them here
// would mint a second door around canContain, and two containment policies is the shape this
// repo has been closing all week. A denylist of exactly two, each refused with its reason.
const STRUCTURAL_MARKS = new Set(["blockType", "parent"]);

// ECHO ONLY -- never validation. Vocabulary is pass-through because unknown marks are legal
// record content and extensibility is the point. But a typo must not wear a clean receipt, so the
// receipt says whether anything in this repo currently folds the name that was written.
const FOLDED_BY: Readonly<Record<string, string>> = {
  checked: "renders as a task state",
  bold: "renders as bold", italic: "renders as italic", underline: "renders as underline",
  strikethrough: "renders as strikethrough", link: "renders as a link", code: "renders as code",
  kind: "renders the block and its children as a question card",
  recommended: "marks an option as the asker's recommendation on the card",
  chosen: "marks the ruling on the card, with the hand that made it",
  status: "decided surfaces the ruling and who made it; absent or anything else reads as open",
};

// JSON first so `false`, `0` and `null` keep their types; anything else is the string as typed.
// A bare `--set name` means true, matching how attributesAt reads a valueless claim.
const parseMarkValue = (raw: string): unknown => {
  try { return JSON.parse(raw); } catch { return raw; }
};

// THE TAP FROM THE TERMINAL. `option` names the choice; the question is resolved from IT (its
// effective parent, two hops up -- requireQuestionParent), never passed separately, so there is
// no way to name an option and a mismatched question in the same call. `c.rule` composes the
// three acts (chosen/decided/summon) into one transaction -- see buildQuestionRuling's own doc
// comment for why they cannot simply be three verb calls.
const cmdRule = (dir: string, optionHandle: string, message: string | null): void => {
  const c = clientFor(dir, requireAgent(dir));
  const option = requireBodyBlock(c.doc, dir, optionHandle, "rule");
  // The question is the option's EFFECTIVE parent -- a `parent` mark overrides the run's own
  // field, so this must not read `option.parent` off the run alone (see requireQuestionParent).
  const question = requireQuestionParent(c.doc, dir, option);
  const asker = askerSeatOf(question);
  const { file, thread } = c.rule({
    question: { markerOffset: question.markerOffset, markerId: question.markerId },
    option: { markerOffset: option.markerOffset, markerId: option.markerId },
    asker,
    optionText: materialize(c.doc).slice(option.from, option.to),
  }, "rule", Date.now());
  writeTxn(dir, withTxnMessage(file, message));
  console.log(`ruled ${option.handle} → ${question.handle} decided, summoned ${asker} in thread ${thread}${actingSuffix()}`);
};

const cmdMark = (dir: string, handle: string, setArg: string | null, unsetArg: string | null, message: string | null): void => {
  if ((setArg === null) === (unsetArg === null)) {
    throw new Error("zettel mark: choose exactly one of --set <name[=value]> or --unset <mark-handle|name>");
  }
  const c = clientFor(dir, requireAgent(dir));
  const target = unlabeledHandle(handle);
  const range = requireBodyBlock(c.doc, dir, target, "mark");

  if (setArg !== null) {
    const eq = setArg.indexOf("=");
    const name = eq < 0 ? setArg : setArg.slice(0, eq);
    if (name.length === 0) throw new Error("zettel mark: --set needs a mark name. Nothing was written.");
    if (STRUCTURAL_MARKS.has(name)) {
      throw new Error(
        `zettel mark: ${name} is a structural mark and is not writable through this verb. ` +
        "Structure answers to the containment policy that append and revise consult; changing it " +
        "here would open a second door around that check. Use revise for the block's type, and " +
        "placement options for its parent. Nothing was written.",
      );
    }
    const value = eq < 0 ? true : parseMarkValue(setArg.slice(eq + 1));
    // RETIRE-THEN-ADD (ADR 019), not a rival claim. A bare add competes in a register ordered by
    // agent NAME, so a lower-sorting seat could never change an incumbent's mark -- while this
    // line printed success. Retirement does not compete, so it does not need to outrank.
    const { file, retired } = c.replaceMarkerMark(range.markerOffset, name, value, "mark", Date.now());
    writeTxn(dir, withTxnMessage(file, message));
    const folds = FOLDED_BY[name] ?? "no known reader folds this mark";
    console.log(`set ${name} = ${JSON.stringify(value)} on ${target}${actingSuffix()} — ${folds}`);
    if (retired.length > 0) {
      console.log(`retired ${retired.length} prior claim${retired.length === 1 ? "" : "s"} by name: ${retired.join(", ")}`);
    }
    // THE RECEIPT IS NOT COSMETIC. Retire-then-add is read-then-write, and an append-only record
    // has no compare-and-swap: if a concurrent writer took the name between the read and this
    // write, both retire a stale set and the two adds tie on `pidCompare` after all. So re-read
    // from disk and say who holds the name NOW. A receipt that reports only your own append is
    // true about what you wrote and silent about what is true -- which is the whole defect this
    // slice exists to close.
    const seat = requireAgent(dir);
    for (const line of markHolderLines(clientFor(dir, seat).doc, seat, range.markerId, name, value)) console.log(line);
    return;
  }

  // UNSET IS READ-THEN-WRITE by construction (ADR 019): the retirement names an op id, and the
  // only place an id is minted for a human or an agent to hold is the marks reading.
  const row = bodyReadings(c.doc).find((r) => r.handle === target);
  if (row === undefined) throw new Error(`zettel mark: ${target} is not a live block`);
  const state = blockMarks(c.doc, row).state;
  const byHandle = state.find((m) => m.mark === unsetArg);
  let chosen = byHandle;
  if (chosen === undefined) {
    const named = state.filter((m) => m.type === unsetArg);
    if (named.length === 0) {
      throw new Error(
        `zettel mark: no live claim of "${unsetArg}" on ${target}. ` +
        `Read 'zettel read ${dir} --block ${target} --marks' to see what is there. Nothing was written.`,
      );
    }
    if (named.length > 1) {
      throw new Error(
        `zettel mark: "${unsetArg}" names more than one live claim on ${target} — ` +
        `${named.map((m) => m.mark).join(", ")}. Pass one of those handles. Nothing was written.`,
      );
    }
    chosen = named[0]!;
  }
  const op = c.doc.markOps.find((o) => serializePositionId(o.id) === chosen!.mark);
  if (op === undefined) throw new Error(`zettel mark: ${chosen.mark} is not a mark in this record`);
  writeTxn(dir, withTxnMessage(c.unsetMarkerMark(op, "mark", Date.now()), message));
  console.log(`unset ${chosen.type} on ${target}${actingSuffix()} — retired ${chosen.mark} by name`);
};

const main = async (): Promise<void> => {
  const message = validateMessage(MESSAGE_ARG);
  if (message !== null && !MESSAGE_VERBS.has(verb ?? "")) {
    throw new Error(`zettel: -m/--message belongs to a record write verb, not ${verb ?? "this command"}`);
  }
  if ((APPEND_BEFORE !== null || APPEND_AFTER !== null) && verb !== "append" && verb !== "image") {
    throw new Error(`zettel: --before/--after belong to append or image, not ${verb ?? "this command"}`);
  }
  if (APPEND_BLOCKS !== null && verb !== "append") {
    throw new Error(`zettel: --blocks belongs to append, not ${verb ?? "this command"}`);
  }
  if (REVISE_BATCH !== null && verb !== "revise") {
    throw new Error(`zettel: --batch belongs to revise, not ${verb ?? "this command"}`);
  }
  const hasSurgicalOption = REVISE_READING !== null || REVISE_OLD !== null || REVISE_NEW !== null ||
    REVISE_AT !== null || REVISE_EXPECT !== null || flags.has("require-fresh");
  if (hasSurgicalOption && verb !== "revise") {
    throw new Error(`zettel: --reading/--old/--new/--at/--expect/--require-fresh belong to revise`);
  }
  if (!verb) usage();
  else if (verb === "bootstrap") {
    if (dir !== undefined || rest.length > 0) usage();
    if (flags.has("check")) {
      for (const line of bootstrapCheck()) console.log(line);
      return;
    }
    const explicitTarget = flags.has("repo") || flags.has("claude") || flags.has("user");
    const targets = explicitTarget
      ? { repo: flags.has("repo"), claude: flags.has("claude"), user: flags.has("user") }
      : process.stdin.isTTY
        ? await promptBootstrapTargets()
        : { repo: true, claude: true, user: false };
    const results = cmdBootstrap(targets);
    for (const r of results) {
      console.log(`${r.action} ${r.path}${r.note ? ` — ${r.note}` : ""}`);
    }
  }
  else if (verb === "roots") { cmdRoots(dir, rest[0]); }
  // `zettel serve` takes at most ONE positional — `install` or `uninstall`, the two deliberate
  // operator acts that manage the login item (serve-install.ts). The port comes from --port,
  // serve.json, or the default (serve-config.ts); the documents come from the configured roots.
  // Run bare, it returns once it is listening and the listener holds the process open — or, when
  // a live host already holds the port, it adopts: receipt, browser, exit 0 (spec § 5).
  else if (verb === "serve") {
    if (rest.length > 0) usage();
    if (dir !== undefined) {
      if (dir !== "install" && dir !== "uninstall") usage();
      if (flags.has("stop") || flags.has("status") || SERVE_PORT_ARG !== null) usage();
      if (dir === "install") cmdServeInstall();
      else cmdServeUninstall();
    }
    // `--stop` and `--status` are mutually exclusive: each is a different question about the one
    // running server, and a caller who typed both has not said which answer they want.
    else if (flags.has("stop") && flags.has("status")) usage();
    else if (flags.has("stop")) await cmdServeStop();
    else if (flags.has("status")) await cmdServeStatus();
    else {
      if (SERVE_PORT_ARG !== null && !/^\d+$/.test(SERVE_PORT_ARG)) {
        throw new Error(`zettel serve: --port must be a non-negative integer, not ${JSON.stringify(SERVE_PORT_ARG)}. Nothing was started.`);
      }
      await cmdServe({
        noBrowser: flags.has("no-browser"),
        // `runners.json` lives beside `roots.json`, one config directory per host.
        ...(CONFIG_DIR_ARG === null ? {} : { configDir: CONFIG_DIR_ARG }),
        ...(SERVE_PORT_ARG === null ? {} : { port: Number(SERVE_PORT_ARG) }),
      });
    }
  }
  // `zettel relay` also takes no positional -- the port and the state directory are options, and
  // there is no document to name: a mailbox is addressed by the recordId a caller learns from
  // `create`, not by anything this command line could spell.
  else if (verb === "relay") {
    if (dir !== undefined || rest.length > 0) usage();
    if (RELAY_PORT_ARG !== null && !/^\d+$/.test(RELAY_PORT_ARG)) {
      throw new Error(`zettel relay: --port must be a non-negative integer, not ${JSON.stringify(RELAY_PORT_ARG)}. Nothing was started.`);
    }
    await cmdRelay({
      ...(RELAY_PORT_ARG === null ? {} : { port: Number(RELAY_PORT_ARG) }),
      ...(RELAY_STATE_DIR_ARG === null ? {} : { stateDir: RELAY_STATE_DIR_ARG }),
    });
  }
  // `zettel sessions` also takes no positional -- there is no document to name:
  // the registry is one machine-local file, not a per-record thing. Sits before the `!dir`
  // catch-all below (line ~1953) for exactly the reason `relay`/`roots`/`serve` do: that
  // gate assumes every remaining verb needs a <dir>, and this one does not. A trivial reader over
  // sessions-state.ts's `readSessions` (renudge design §3) -- "a registry nobody can inspect is a
  // registry nobody trusts". Warnings for unparseable rows go to stderr via readSessions' own
  // warn callback; every parseable row still prints on stdout.
  else if (verb === "sessions") {
    if (dir !== undefined || rest.length > 0) usage();
    const rows = readSessions(process.env, (line) => console.error(line));
    if (rows.length === 0) {
      console.log("no sessions registered.");
    } else {
      const sorted = [...rows].sort((a, b) => a.seat.localeCompare(b.seat));
      for (const row of sorted) {
        console.log(`${row.seat}  ${row.url}  (registered ${new Date(row.at).toISOString()})`);
      }
    }
  }
  else if (verb === "seat") {
    if (flags.has("global")) {
      if (rest.length > 0) {
        throw new Error(
          `zettel seat --global: a seat name is a single argument, and ${1 + rest.length} were given ` +
          `(${[dir, ...rest].filter((x): x is string => x !== undefined).join(" ")}). Nothing was stored.`,
        );
      }
      cmdGlobalSeat(dir);
      return;
    }
    const recordDir: string = dir ?? usage();
    warnIfUnbootstrapped(verb, recordDir);
    // REFUSE the extra tokens; do not join them. `zettel seat <dir> Julian Krispel` used to store
    // `Julian`, drop `Krispel`, and exit 0 — and a silently truncated identity is not a cosmetic
    // loss here: the stored seat then signs every future transaction in an append-only record,
    // where attribution can be annotated but never corrected.
    //
    // Refusal rather than "take the whole tail as the name", for two reasons:
    //   * `seat` is not a free-text verb (TEXT_AFTER in args.ts names exactly append/comment/reply,
    //     and the front page's Arguments paragraph is gated against that list). Making its last
    //     argument free text would change the parser's shape — options would stop being legal
    //     after the name — to fix an arity check.
    //   * The joined name would carry a space, and a seat travels in txn FILENAMES. A space is
    //     outside the seat grammar (collab-proto/src/seat-grammar.ts — one or two lowercase
    //     segments, joined by at most one `/`), which `writeTxn` and the butler's POST path both
    //     enforce from that one definition. So `Julian Krispel` is now refused at the door with a
    //     suggestion rather than written locally and then rejected by the record server with a
    //     400 — which is what used to happen, measured. Accepting a name the transport cannot
    //     carry is the same class of defect as truncating one, with a longer fuse.
    //
    //     (This bullet used to quote the butler's own `TXN_NAME` regex. That regex no longer
    //     exists — the butler imports the grammar instead of restating it — and prose that
    //     outlives the code it describes has now bitten this branch four separate times. If you
    //     are about to paste a pattern into a comment: name the module that owns it instead.)
    // help.ts documents exactly one optional name slot for record-scoped seats, so this is the
    // behaviour the help text already claims.
    if (rest.length > 1) {
      throw new Error(
        `zettel seat: a seat name is a single argument, and ${rest.length} were given ` +
        `(${rest.join(" ")}). Nothing was stored. Use one token — 'zettel seat ${recordDir} ${rest[0]}' ` +
        `or 'zettel seat ${recordDir} ${rest.join("-").toLowerCase()}' — because the name is written ` +
        `into every txn filename, and everything you write is attributed to it permanently.`,
      );
    }
    cmdSeat(recordDir, rest[0], ARGV_AGENT);
  }
  else if (verb === "staff") {
    // The sub-verb rides in the SECOND positional, which this file calls `dir` — the same shape
    // `serve install` and `roots add` already use. There is no sub-verb dispatcher on this CLI,
    // and inventing one here would make `staff` the only verb with its own grammar.
    cmdStaff(dir, rest, flags, PARSED.options, usage);
  }
  else if (!dir) usage();
  else if (verb === "archive" || verb === "unarchive") {
    if (rest.length !== 0) usage();
    cmdArchive(dir, verb === "archive", requireAgent, message);
  }
  else if (verb === "read") {
    warnIfUnbootstrapped(verb, dir);
    cmdRead(dir, flags, { block: READ_BLOCK, thread: READ_THREAD, context: READ_CONTEXT, since: READ_SINCE, changes: READ_CHANGES });
  }
  else if (verb === "find") {
    warnIfUnbootstrapped(verb, dir);
    if (rest.length !== 1) usage();
    else cmdFind(dir, rest[0]!, flags.has("json"));
  }
  else if (verb === "links") {
    warnIfUnbootstrapped(verb, dir);
    if (rest.length !== 0) usage();
    else cmdLinks(dir, flags.has("json"));
  }
  else if (verb === "settle") {
    warnIfUnbootstrapped(verb, dir);
    if (rest.length !== 0) usage();
    else await cmdSettle(dir, serverBaseFor(SERVER_FLAG, dir), flags.has("json"));
  }
  else if (verb === "attend") {
    warnIfUnbootstrapped(verb, dir);
    if (rest.length !== 0) usage();
    else await cmdAttend(
      dir,
      serverBaseFor(SERVER_FLAG, dir),
      CODEX_THREAD_ARG,
      MAX_TURNS_ARG,
      flags.has("wake-on-agents"),
    );
  }
  else if (verb === "comment") { warnIfUnbootstrapped(verb, dir); if (!rest[0] || rest[1] === undefined) usage(); else await cmdComment(dir, rest[0], text(1), serverBaseFor(SERVER_FLAG, dir), message); }
  else if (verb === "post") { warnIfUnbootstrapped(verb, dir); if (rest[0] === undefined) usage(); else await cmdPost(dir, text(0), serverBaseFor(SERVER_FLAG, dir), message); }
  else if (verb === "revise") {
    warnIfUnbootstrapped(verb, dir);
    if (REVISE_BATCH !== null) {
      if (REVISE_READING === null) {
        throw new Error("zettel revise --batch: needs --reading. Nothing was written.");
      }
      if (REVISE_OLD !== null || REVISE_NEW !== null || REVISE_AT !== null || REVISE_EXPECT !== null) {
        throw new Error(
          "zettel revise --batch: entries carry their own old/new/at/expect; --old/--new/--at/--expect " +
          "are not accepted alongside --batch. Nothing was written.",
        );
      }
      if (rest.length > 0) usage();
      cmdBatchRevise(dir, {
        reading: REVISE_READING,
        requireFresh: flags.has("require-fresh"),
        message,
        json: readStructuredInput(REVISE_BATCH, "batch"),
      });
    } else if (hasSurgicalOption) {
      const newText: string = REVISE_NEW ?? usage();
      if (rest.length > 1) usage();
      cmdSurgicalRevise(dir, {
        handle: rest[0] ?? null,
        reading: REVISE_READING,
        oldText: REVISE_OLD,
        newText,
        at: REVISE_AT,
        expect: REVISE_EXPECT,
        requireFresh: flags.has("require-fresh"),
        message,
      });
    } else if (!rest[0] || rest[1] === undefined) usage();
    else if (isMisplacedSurgicalReviseOption(rest[1])) {
      throw new Error(
        `zettel revise: structured revise options must precede <dir>; move ${rest[1]} and its ` +
        "companion options before the record path. Nothing was written.",
      );
    } else cmdRevise(dir, rest[0], text(1), message);
  }
  else if (verb === "remove") { warnIfUnbootstrapped(verb, dir); if (!rest[0]) usage(); else cmdRemove(dir, rest, message); }
  else if (verb === "reply") { warnIfUnbootstrapped(verb, dir); if (!rest[0] || rest[1] === undefined) usage(); else await cmdReply(dir, rest[0], text(1), serverBaseFor(SERVER_FLAG, dir), message); }
  else if (verb === "answer") { warnIfUnbootstrapped(verb, dir); if (!rest[0] || rest[1] === undefined) usage(); else await cmdAnswer(dir, rest[0], text(1), serverBaseFor(SERVER_FLAG, dir), message); }
  else if (verb === "mark") {
    warnIfUnbootstrapped(verb, dir);
    if (!rest[0]) usage(); else cmdMark(dir, rest[0], MARK_SET, MARK_UNSET, message);
  }
  else if (verb === "rule") { warnIfUnbootstrapped(verb, dir); if (!rest[0]) usage(); else cmdRule(dir, rest[0], message); }
  else if (verb === "resolve") { warnIfUnbootstrapped(verb, dir); if (!rest[0]) usage(); else cmdResolve(dir, rest[0], message); }
  else if (verb === "react") {
    warnIfUnbootstrapped(verb, dir);
    if (!rest[0] || !rest[1]) usage();
    else if (rest[2] === undefined) cmdReact(dir, rest[0], null, rest[1], flags.has("off"), message);
    else cmdReact(dir, rest[0], rest[1], rest[2], flags.has("off"), message);
  }
  else if (verb === "retract") { warnIfUnbootstrapped(verb, dir); if (!rest[0]) usage(); else cmdRetract(dir, rest[0], rest[1], message); }
  else if (verb === "stat") cmdStat(dir);
  else if (verb === "init") {
    warnIfUnbootstrapped(verb, dir);
    // init is the ONE place a human may be asked. Everything else refuses, because everything
    // else can be reached by an automated caller that has no one to answer.
    //
    // `resolveSeat(null, ...)` is passed null for the dir DELIBERATELY: the record does not
    // exist yet, so there is no .seat to consult.
    const resolved = resolveSeat(null, ARGV_AGENT, { allowGlobal: globalSeatIsReadable() });
    const read: SeatRead = resolved ?? {
      seat: await promptForSeat(dir), // throws (does not hang) when stdin is not a TTY
      source: "prompt",
    };
    // `init` births the record, so its seat is minted like any other and refuses like any
    // other. The prompt has already normalized-and-confirmed by the time we get here, so this
    // can only fire for `--agent`/`ZETTEL_AGENT`/a worktree derivation — the doors with nobody
    // standing at them.
    assertMintableSeat(read);

    // ATTRIBUTION is unconditional: this session really did perform the birth, whatever its
    // name came from, and the birth transaction is signed by whoever wrote it. Persisting is a
    // separate act with a stricter test, below. (Do not merge these two.)
    const created = cmdInit(dir, read.seat, message);
    persistSeat(created, read);
  }
  else if (verb === "append") {
    warnIfUnbootstrapped(verb, dir);
    // `--blocks` is consumed at option-parse time, so a legitimate `--blocks` call can leave
    // `rest` empty (no markdown tail) -- the empty-tail usage() below must not fire for it.
    if (rest.length === 0 && APPEND_BLOCKS === null) usage();
    else if (rest[0] !== undefined && isMisplacedAppendBlocksOption(rest[0])) {
      throw new Error(
        "zettel append: --blocks must come before <dir>; move it and its value before the record " +
        "path. Nothing was written.",
      );
    }
    // Row 62: the same hole as `--blocks`, for `append`'s OWN placement flags. `revise` refuses
    // its misplaced options and `image` refuses this exact pair; `append` was the one door left,
    // so `zettel append <dir> --before X "text"` exited 0 with the literal flag written into an
    // append-only record as prose, where it can never be edited out.
    else if (rest[0] !== undefined && isMisplacedPlacementOption(rest[0])) {
      throw new Error(
        `zettel append: ${rest[0].split("=")[0]} must come before <dir>; move it and its value ` +
        "before the record path. Nothing was written.",
      );
    } else {
      cmdAppend(dir, text(0), requireAgent(dir), {
        before: APPEND_BEFORE,
        after: APPEND_AFTER,
        blocks: APPEND_BLOCKS,
        message,
        // The verb is known HERE, at dispatch, same as `cmdImage`'s own explicit `door: "image"`
        // (image.ts) -- `AppendOptions.door` is required (Task 6b fix round 1, Finding 1: it was
        // optional with a fallback computed inside `cmdAppend`, which is exactly the kind of
        // default this task exists to forbid), so this dispatch names it rather than leaving a
        // third caller free to compile clean with no door at all.
        door: APPEND_BLOCKS !== null ? "append/blocks" : "append/markdown",
      });
    }
  }
  else if (verb === "image") {
    warnIfUnbootstrapped(verb, dir);
    if (!rest[0]) usage();
    else if (rest[1] !== undefined && isMisplacedPlacementOption(rest[1])) {
      throw new Error(
        `image: ${rest[1]} must precede <dir>; move it and its block handle before the record ` +
        "path. Nothing was written.",
      );
    } else {
      cmdImage(dir, rest[0], text(1), requireAgent(dir), {
        before: APPEND_BEFORE,
        after: APPEND_AFTER,
        message,
      });
    }
  }
  else if (verb === "edit") {
    warnIfUnbootstrapped(verb, dir);
    await cmdEdit(dir, requireAgent(dir), {
      server: SERVER_FLAG,
      noBrowser: flags.has("no-browser"),
    });
  }
  else if (verb === "watch") {
    warnIfUnbootstrapped(verb, dir);
    // `watch` no longer writes anything (2026-07-28 descope: it starts no session), but it still
    // demands an identity, for a different and equally hard reason — the seat IS the filter. A
    // watcher that does not know who it is cannot decide whether a mention is for it, and the
    // failure would be silent in the worst direction: it would answer to nobody's name and report
    // nothing wrong. Row 14's refusal, inherited for free.
    const self = requireAgent(dir);
    if (SERVER_FLAG === null) {
      throw new Error(
        "zettel watch requires --server <origin>, because without presence the editor cannot offer " +
        `@${self} as a mention target. Start the editor with 'zettel edit ${dir}' and use the ` +
        "server origin it prints — the origin only; the document comes from the directory you pass.",
      );
    }
    const next = flags.has("next");
    // Parsed and refused HERE, before anything connects: a malformed `--resume` silently
    // ignored would reconnect from the record's live head instead of the caller's own cursor,
    // which is a silent gap wearing the resume feature's own name.
    const resume = RESUME_ARG === null ? null : parseResume(RESUME_ARG);
    if (RESUME_ARG !== null && resume === null) {
      throw new Error(
        `zettel watch: --resume must be <epoch>.<seq>, not ${JSON.stringify(RESUME_ARG)} — ` +
        "paste the 'resume' token a prior 'watch --next --json' printed, verbatim.",
      );
    }
    countLifecycleInvocation("watch", next ? "next" : "resident");
    // Captured from the stream's own onAnchor callback rather than computed here, because only
    // the connection knows its own cursor — see resumeTokenOf in watch/index.ts.
    let resumeToken: string | null = null;
    const watcher = runWatch(dir, self, {
      butler: serverBaseFor(SERVER_FLAG, dir),
      wakeOnAgents: flags.has("wake-on-agents"),
      // `--json` now means the same thing in both modes: machine-readable output. It used to be
      // consumed only by the one-shot branch below, so the resident mode an agent should use for
      // a long sitting emitted prose with no cursor in it.
      json: !next && flags.has("json"),
      resume: resume ?? undefined,
      onAnchor: (token) => { resumeToken = token; },
      onNext: next ? (wake) => {
        void printWake(dir, self, wake, flags.has("json"), serverBaseFor(SERVER_FLAG, dir), resumeToken).finally(() => process.exit(0));
      } : undefined,
    });
    // AN INTERRUPTED WATCH USED TO LEAVE A PHANTOM SEAT. `runWatch`'s `Watcher` was discarded
    // here and nothing else in this process ever calls `.stop()`, so a Ctrl-C or a harness's
    // SIGTERM fell straight through to Node's default disposition — immediate death, no handler
    // runs, no goodbye said. The severed connection then sat PARKED for the grace window it had
    // declared (two minutes for `--next`) rather than released, `/roster` reported a seat held by
    // a process that no longer existed, and the dispatch rule that routes on that roster stood
    // down instead of spawning anyone — exactly the "black hole that reports success" this whole
    // slice exists to abolish, this time on the goodbye path itself.
    //
    // `process.exitCode`, not `process.exit()`: setting the code lets the event loop drain
    // naturally instead of tearing it down on the spot, which is what gives `stop()`'s
    // fire-and-forget release POST (never awaited — see `releaseSeat` in watch/index.ts) a chance
    // to actually leave the process before it exits, rather than being cut off mid-flight.
    const stopOnSignal = (exitCode: number): void => {
      watcher.stop();
      process.exitCode = exitCode;
    };
    process.on("SIGINT", () => stopOnSignal(130)); // 128 + SIGINT(2), the conventional shell code
    process.on("SIGTERM", () => stopOnSignal(143)); // 128 + SIGTERM(15)
    // Deliberately does NOT return or exit: the feed holds the process open. This is the CLI's
    // only long-running verb, and the reason its errors are guarded inside runWatch rather than
    // here — this catch cannot see anything a watcher callback throws.
  }
  else usage();
};

main().catch((err: unknown) => {
  console.error(`zettel: ${(err as Error).message}`);
  process.exit(1);
});
