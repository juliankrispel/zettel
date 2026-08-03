#!/usr/bin/env -S node --import tsx
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  deserialize, serialize, positionIdAt, positionCount, parsePositionId, serializePositionId,
  authorship, materialize, type Doc, type PositionId, type Skip,
} from "@zettel/model";
import { project, type ProjTree, type BlockNode } from "@zettel/projection";
import { fromDoc, serialize as toMarkdown } from "@zettel/markdown";
import { registerCommentIsland } from "@zettel/island-comment";
import type { ReactionSummary } from "@zettel/island-comment";
import { registerGlossIsland } from "@zettel/island-gloss";
import { Client } from "../../collab-proto/src/client-core.ts";
import { loadDoc } from "../../collab-proto/src/doc-dir.ts";
import { readThreads, seatsInDoc, mentionedSeats, isBodyBlock } from "@zettel/marginalia";
import { parseArgv, CLI_OPTIONS, TEXT_AFTER } from "./args.ts";
import { runWatch } from "./watch/index.ts";
import type { Wake } from "./watch/decide.ts";
import { fetchRoster } from "./watch/dispatch.ts";
import { readDir, writeTxn } from "./doc-io.ts";
import { cmdInit } from "./init.ts";
import { cmdAppend } from "./append.ts";
import { cmdEdit } from "./edit.ts";
import { cliInvocation } from "./paths.ts";
import { bootstrapCheck, bootstrapWarning, cmdBootstrap, promptBootstrapTargets } from "./bootstrap.ts";
import {
  resolveSeat, promptForSeat, writeGlobalSeat, cmdSeat, cmdGlobalSeat, describeSource, identityPath,
  assertMintableSeat, isHumanSeat,
  type SeatRead, type SeatSource,
} from "./seat.ts";
import { renderHelp, VERBS } from "./help.ts";

// The advisor's headless CLI (model + projection only — no DOM, no editor). Consumer-zero
// for the collaboration core: it reads a doc DIRECTORY from disk, projects it, and appends
// txn files as agent `advisor/cli`. Writing into the same directory the butler serves is how
// the advisor's turns reach Julian's browser live.

registerCommentIsland();
registerGlossIsland();

// ---- doc directory on disk -------------------------------------------------
// (readDir/writeTxn now live in ./doc-io.ts, imported above)

const clientFor = (dir: string, agent: string): Client => {
  const { baseJson, txns } = readDir(dir);
  return new Client(agent, baseJson, txns);
};

// ---- projection → text -----------------------------------------------------

const PREFIX: Record<string, (t: string) => string> = {
  heading: (t) => `# ${t}`,
  "heading-2": (t) => `## ${t}`,
  paragraph: (t) => t,
  "list-item": (t) => `  - ${t}`,
  blockquote: (t) => `> ${t}`,
  code: (t) => t.split("\n").map((l) => `    ${l}`).join("\n"),
  // No `marginalia` entry: `renderBlocks` never reaches this table for the comment region (see
  // `isBodyBlock` below). An entry here would be a second, unreachable statement of that rule.
};

const inlineText = (b: BlockNode): string =>
  b.inline.map((n) => (n.kind === "text" ? n.text : n.kind === "island" ? "🗨" : "￼")).join("");

// `isBodyBlock` is IMPORTED from @zettel/marginalia rather than spelled out here: the newsprint
// surface hides exactly the same blocks (tools/newsprint/web/main.ts), and two independent copies
// of "what counts as body text" is precisely the drift that put a raw U+FFFC on someone's screen.
// `parentType` is threaded so a list ITEM can be rendered according to the container it
// sits in: `list-item` is the child of both `list` and `ordered-list` (M2.5 — what makes an
// item ordered is its container, not a second item type), and a numbered list read back as
// bullets would misreport the document it is reading. The counter is per children-array, so
// each list numbers from 1 and a nested list restarts.
const renderBlocks = (blocks: readonly BlockNode[], out: string[], parentType?: string): void => {
  let ordinal = 0;
  for (const b of blocks) {
    if (isBodyBlock(b.blockType)) {
      if (b.blockType === "list-item") {
        ordinal += 1;
        out.push(parentType === "ordered-list" ? `  ${ordinal}. ${inlineText(b)}` : `  - ${inlineText(b)}`);
      } else {
        const fn = PREFIX[b.blockType] ?? ((t: string) => t);
        out.push(fn(inlineText(b)));
      }
    }
    renderBlocks(b.children, out, b.blockType);
  }
};

const readingText = (tree: ProjTree): string => {
  const out: string[] = [];
  renderBlocks(tree.children, out);
  return out.join("\n");
};

// THE ANNOTATED READING: the body, with one optional column per line.
//
// `--authors` has always prefixed each line with `[agent]`. `--handles` adds a column to its LEFT
// carrying the block handle, because a block handle is the one argument `zettel comment` takes and
// cannot derive — and until this existed, no verb printed one. (The front page said so, and told
// the reader to open threads in the editor instead; the shipped editor has no comment surface, so
// that was a door to nowhere. See help.ts.)
//
// THE HANDLE IS PRINTED BARE, first on the line, followed by whitespace. Not `[26.anVsaWFu]`, the
// way the author column is bracketed: a reader lifts this token off the screen and pastes it into
// `zettel comment`, and a bracket they have to strip makes the printed thing a DESCRIPTION of a
// handle rather than a handle. The two columns differ in kind — one is a label, one is an argument
// — so they are spelled differently on purpose.
//
// The handle column is padded to a common width (handles vary in length with the minting agent's
// name) so the prose stays readable as a column; the author column is not, which keeps `--authors`
// alone byte-for-byte what it always printed.
const EMPTY_CELL = "(empty)";

const annotatedText = (
  doc: Doc,
  want: { readonly handles: boolean; readonly authors: boolean },
): { text: string; empties: number } => {
  // `marginalia` markers are excluded for the same reason `renderBlocks` skips them: the comment
  // region is shown by --comments, not by the body reading, so a column for it would have no line
  // to sit on and every row below would slip by one.
  const spans = blockSpans(doc).filter((b) => !b.marginalia);
  // A block `comment` would refuse gets `(empty)` instead of its handle. Rationale in help.ts's
  // `read` prose: a fresh record's only block is empty, so the FIRST handle a stranger could copy
  // would be the one that refuses — a token that parses, looks copyable, and then fails. That is
  // the "example that pretends to be executable" class the placeholder vocabulary exists to
  // abolish, and printing it here would reintroduce it one screen further in.
  const handles = spans.map((b) => (commentable(b) ? serializePositionId(b.id) : EMPTY_CELL));
  const width = handles.reduce((w, h) => Math.max(w, h.length), 0);
  const authors = spans.map((b) => `[${authorship(doc, b.from - 1, b.from)[0]?.agent ?? b.id.agent}]`);

  const text = readingText(project(doc))
    .split("\n")
    .map((line, i) => {
      const cells: string[] = [];
      if (want.handles) cells.push((handles[i] ?? EMPTY_CELL).padEnd(width));
      if (want.authors) cells.push(authors[i] ?? "[?]");
      return [...cells, line].join(" ").replace(/\s+$/, "");
    })
    .join("\n");

  return { text, empties: handles.filter((h) => h === EMPTY_CELL).length };
};

const chip = (rs: readonly ReactionSummary[]): string => rs.length ? "  " + rs.map((r) => `${r.emoji}${r.count}`).join(" ") : "";
const commentsText = (doc: Doc, showDeleted: boolean): string => {
  const threads = readThreads(doc, { showDeleted });
  if (threads.length === 0) return "(no comments)";
  const tag = (deleted: boolean, by?: string): string => (deleted ? `[retracted by ${by ?? "?"}] ` : "");
  return threads
    .map((t) => {
      const state = t.deleted ? tag(true, t.deletedBy) : t.resolved ? "[resolved] " : "";
      const head = `● ${state}“${t.anchorText || "(deleted)"}”  thread=${t.handle}${chip(t.reactions)}`;
      const replies = t.replies
        .map((r) => `    ${tag(r.deleted, r.deletedBy)}${r.author}: ${r.text}${chip(r.reactions)}   reply=${r.handle}`)
        .join("\n");
      return replies ? `${head}\n${replies}` : head;
    })
    .join("\n\n");
};

const positionLike = (v: unknown): v is PositionId =>
  v !== null && typeof v === "object" &&
  typeof (v as Partial<PositionId>).agent === "string" &&
  typeof (v as Partial<PositionId>).counter === "number";

interface ThreadTarget {
  readonly thread: string;
  readonly source: "thread" | "reply";
}

const unlabeledHandle = (handle: string): string =>
  handle.startsWith("thread=") || handle.startsWith("reply=") ? handle.slice(handle.indexOf("=") + 1) : handle;

const threadTargetForHandle = (doc: Doc, handle: string): ThreadTarget | null => {
  const target = unlabeledHandle(handle);
  for (const t of readThreads(doc)) {
    if (t.handle === target) return { thread: t.handle, source: "thread" };
    if (t.replies.some((r) => r.handle === target)) return { thread: t.handle, source: "reply" };
  }
  return null;
};

const blockHandleExists = (doc: Doc, handle: string): boolean =>
  blockSpans(doc).some((x) => serializePositionId(x.id) === unlabeledHandle(handle));

const threadHandleExists = (doc: Doc, handle: string): boolean =>
  readThreads(doc).some((t) => t.handle === unlabeledHandle(handle));

const blockAsThreadError = (dir: string, handle: string): Error =>
  new Error(
    `no thread ${unlabeledHandle(handle)} — that names a BLOCK; ` +
    `threads are printed by 'zettel read ${dir} --comments'`,
  );

const threadAsBlockError = (dir: string, handle: string): Error =>
  new Error(
    `comment: no block ${unlabeledHandle(handle)} — that names a THREAD; ` +
    `blocks are printed by 'zettel read ${dir} --handles'`,
  );

const requireThreadHandle = (doc: Doc, dir: string, handle: string): string => {
  const target = unlabeledHandle(handle);
  if (threadHandleExists(doc, target)) return target;
  if (blockHandleExists(doc, target)) throw blockAsThreadError(dir, target);
  throw new Error(`thread handle not found: ${target}`);
};

interface WakeContext {
  readonly thread: string | null;
  readonly reply: string | null;
}

const wakeContextFromFile = (dir: string, file: string, doc: Doc): WakeContext => {
  const threads = new Set(readThreads(doc, { showDeleted: true }).map((t) => t.handle));
  let thread: string | null = null;
  let reply: string | null = null;
  try {
    const env = JSON.parse(readFileSync(join(dir, "txns", file), "utf8"));
    for (const op of Array.isArray(env?.ops) ? env.ops : []) {
      const path = Array.isArray(op?.path) ? op.path : [];
      const islandId = path[0]?.islandId;
      if (thread === null && positionLike(islandId)) {
        const candidate = serializePositionId(islandId);
        if (threads.has(candidate)) thread = candidate;
      }
      const content = Array.isArray(op?.insert?.content) ? op.insert.content : [];
      for (const run of content) {
        if (reply === null && run?.kind === "marker" && positionLike(run.id)) reply = serializePositionId(run.id);
      }
    }
  } catch {
    return { thread: null, reply: null };
  }
  return { thread, reply };
};

const postWorking = async (
  butler: string | null,
  body: { seat: string; thread?: string | null; file?: string | null },
  clear = false,
): Promise<void> => {
  if (butler === null) return;
  try {
    await fetch(`${butler.replace(/\/$/, "")}/working${clear ? "/clear" : ""}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    // Working indicators are advisory presence. A dead butler must not block a real answer.
  }
};

// ---- blocks: ONE walk, shared by the listing and by `comment` ---------------
//
// Every block in reading order, with the text range it owns. Both consumers go through this:
// `--handles` decides what to print, `comment` decides what to anchor and what to refuse. They
// MUST NOT be two walks — the listing's job is to say which blocks `comment` will accept, and a
// second implementation of "which blocks are those" is a promise that can drift from the thing it
// promises. (This is the same lesson as the tarball gate's derived-not-listed asset manifest: a
// second copy of a fact is the copy that goes stale.)

interface BlockSpan {
  readonly id: PositionId;
  /** First text offset inside the block (just past its marker). */
  readonly from: number;
  /** One past the block's last atom; equal to `from` when the block is empty. */
  readonly to: number;
  readonly marginalia: boolean;
}

const blockSpans = (doc: Doc): BlockSpan[] => {
  const runs = [...doc.store.runs()].filter((r) => !r.deleted);
  const out: BlockSpan[] = [];
  let offset = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    if (r.kind === "marker") {
      const from = offset + 1;
      let to = from;
      for (let j = i + 1; j < runs.length; j++) {
        const rr = runs[j]!;
        if (rr.kind === "marker") break;
        to += rr.kind === "text" ? rr.text.length : 1;
      }
      out.push({ id: r.id, from, to, marginalia: !isBodyBlock(r.markerType) });
    }
    offset += r.kind === "text" ? r.text.length : 1;
  }
  return out;
};

// THE refusal predicate, stated once. `comment` throws on it; `--handles` prints `(empty)` instead
// of a handle for it. One definition, so the listing cannot advertise a block the verb rejects.
const commentable = (r: { readonly from: number; readonly to: number }): boolean => r.to > r.from;

const blockRange = (doc: Doc, markerId: PositionId): { from: number; to: number } => {
  const b = blockSpans(doc).find((x) => x.id.agent === markerId.agent && x.id.counter === markerId.counter);
  if (!b) throw new Error(`zettel: block handle not found: ${serializePositionId(markerId)}`);
  return { from: b.from, to: b.to };
};

// ---- verbs -----------------------------------------------------------------

const cmdRead = (dir: string, flags: ReadonlySet<string>): void => {
  // Read attributes nothing, so it never needs a real identity — "anonymous/read" is a label
  // for the Client constructor's benefit, not a seat anyone can write under (requireAgent, not
  // this, guards every write path).
  const c = clientFor(dir, resolveSeat(dir, ARGV_AGENT)?.seat ?? "anonymous/read");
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
  if (handles || authors) {
    const { text, empties } = annotatedText(c.doc, { handles, authors });
    console.log(text);
    // The legend goes to STDERR, next to persistSeat's advisory and for the same reason: stdout is
    // the document, and a reader piping `read --handles` into grep must not find prose about the
    // tool mixed into it. A marker nobody can interpret is a dead end, so it is explained — just
    // not in the data stream.
    if (handles && empties > 0) {
      console.error(
        `zettel: ${empties} block${empties === 1 ? "" : "s"} shown as ${EMPTY_CELL} — no handle, because ` +
        `'zettel comment' refuses an empty block. Put text in it first ('zettel append ${dir} …').`,
      );
    }
  } else console.log(readingText(project(c.doc)));
  if (flags.has("comments")) { console.log("\n--- comments ---"); console.log(commentsText(c.doc, flags.has("show-deleted"))); }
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
// Roster failure is NOT silent. `fetchRoster` folds "no butler / unreachable / slow / malformed"
// into one unreachable read, which degrades to the record half — the pre-row-19 behaviour, so a
// dead butler costs a mention rather than a crash. But an operator who passed `--butler` and got
// no mention needs to know which of the two happened, because the failure otherwise looks
// identical to "that seat isn't connected".
const mintableSeats = async (doc: Doc, butler: string | null): Promise<readonly string[]> => {
  const inDoc = seatsInDoc(doc);
  if (butler === null) return inDoc;
  const roster = await fetchRoster(butler);
  if (!roster.reachable) {
    console.error(`zettel: roster unreachable at ${butler} — minting from record authors only`);
    return inDoc;
  }
  return [...new Set([...inDoc, ...roster.seats])].sort();
};

// Read back what the txn ACTUALLY summons, through the same function `zettel watch` routes on,
// rather than reporting what we hoped to mint. An `@token` that did not become a mention object
// is otherwise indistinguishable on screen from one that did — the silence row 19 was found in.
const summoned = (file: { json: string }): string => {
  const seats = mentionedSeats(JSON.parse(file.json));
  return seats.length > 0 ? ` · summoned ${seats.join(", ")}` : "";
};

const shellQuote = (s: string): string => `'${s.split("'").join(`'"'"'`)}'`;

const resumeWatchCommand = (opts: { dir: string; seat: string; butler: string }): string =>
  `${cliInvocation()} --agent ${shellQuote(opts.seat)} watch ${shellQuote(opts.dir)} --butler ${shellQuote(opts.butler)} --next --json`;

const cmdComment = async (dir: string, handle: string, textArg: string, butler: string | null): Promise<void> => {
  const c = clientFor(dir, requireAgent(dir));
  if (threadHandleExists(c.doc, handle) && !blockHandleExists(c.doc, handle)) throw threadAsBlockError(dir, handle);
  const range = blockRange(c.doc, parsePositionId(handle));
  // Same predicate `read --handles` prints `(empty)` from, so the listing and the refusal cannot
  // disagree about which blocks are commentable.
  if (!commentable(range)) throw new Error("zettel: cannot comment an empty block");
  const { file, handle: thread } = c.comment(range.from, range.to, Date.now());
  writeTxn(dir, file);
  // Opening a thread and mentioning an agent in one command is the real first-use path for a fresh
  // watcher, so it goes through the same minting set rather than being a second, weaker door.
  let note = "";
  if (textArg) {
    const reply = c.reply(thread, textArg, Date.now(), await mintableSeats(c.doc, butler));
    writeTxn(dir, reply);
    note = summoned(reply);
  }
  console.log(`commented ${handle} → thread ${thread}${note}${actingSuffix()}`);
};

const cmdRevise = (dir: string, handle: string, newText: string): void => {
  const c = clientFor(dir, requireAgent(dir));
  const range = blockRange(c.doc, parsePositionId(handle));
  const oldText = materialize(c.doc).slice(range.from, range.to);
  if (oldText.includes("￼")) {
    throw new Error("zettel revise: this first slice only revises plain text blocks");
  }
  if (oldText === newText) {
    console.log(`unchanged ${handle}${actingSuffix()}`);
    return;
  }
  const file = c.replaceBlockText(range.from, oldText, newText, Date.now());
  writeTxn(dir, file);
  console.log(`revised ${handle}${actingSuffix()}`);
};

const cmdReply = async (dir: string, thread: string, textArg: string, butler: string | null): Promise<void> => {
  const c = clientFor(dir, requireAgent(dir));
  const target = threadTargetForHandle(c.doc, thread);
  if (target === null) {
    if (blockHandleExists(c.doc, thread)) throw blockAsThreadError(dir, thread);
    throw new Error(
      `thread handle not found: ${thread}. ` +
      `Copy a thread= handle from 'zettel read ${dir} --comments', ` +
      "or pass any reply= handle inside that thread.",
    );
  }
  const file = c.reply(target.thread, textArg, Date.now(), await mintableSeats(c.doc, butler));
  writeTxn(dir, file);
  console.log(`replied to ${target.thread}${target.source === "reply" ? ` via ${thread}` : ""}${summoned(file)}${actingSuffix()}`);
};

const cmdAnswer = async (dir: string, targetArg: string, textArg: string, butler: string | null): Promise<void> => {
  const self = requireAgent(dir);
  const c = clientFor(dir, self);
  const byHandle = threadTargetForHandle(c.doc, targetArg);
  const wakeContext = wakeContextFromFile(dir, targetArg, c.doc);
  const thread =
    byHandle?.thread ??
    wakeContext.thread;
  if (thread === null) {
    throw new Error(
      `cannot find a comment thread for ${targetArg}. ` +
      `Pass a thread= handle, a reply= handle, or the wake file printed by 'zettel watch --next --json'.`,
    );
  }
  const file = c.reply(thread, textArg, Date.now(), await mintableSeats(c.doc, butler));
  writeTxn(dir, file);
  await postWorking(butler, { seat: self, thread, file: wakeContext.thread === null ? null : targetArg }, true);
  console.log(`answered ${targetArg} in ${thread}${summoned(file)}${actingSuffix()}`);
  if (butler !== null && wakeContext.thread !== null) {
    console.log(`resume watch: ${resumeWatchCommand({ dir, seat: self, butler })}`);
    console.log(`If the wake assigned work, do that work next and report progress on this thread; resume watch when idle.`);
  }
};

const cmdResolve = (dir: string, thread: string): void => {
  const c = clientFor(dir, requireAgent(dir));
  const target = requireThreadHandle(c.doc, dir, thread);
  writeTxn(dir, c.resolve(target, Date.now()));
  console.log(`resolved ${target}${actingSuffix()}`);
};

const cmdReact = (dir: string, thread: string, target: string, emoji: string, off: boolean): void => {
  const c = clientFor(dir, requireAgent(dir));
  const targetThread = requireThreadHandle(c.doc, dir, thread);
  writeTxn(dir, c.react(targetThread, target, emoji, !off, Date.now()));
  console.log(`${off ? "unreacted" : "reacted"} ${emoji} on ${target}${actingSuffix()}`);
};

const cmdRetract = (dir: string, thread: string, reply?: string): void => {
  const c = clientFor(dir, requireAgent(dir));
  const targetThread = requireThreadHandle(c.doc, dir, thread);
  const file = reply ? c.retractReply(targetThread, reply, Date.now()) : c.retractThread(targetThread, Date.now());
  writeTxn(dir, file);
  console.log((reply ? `retracted reply ${reply} in ${targetThread}` : `retracted thread ${targetThread}`) + actingSuffix());
};

// Growth instrumentation — stable, parseable JSON (one object per run → a longitudinal
// dataset). Fragmentation = runs per 1000 atoms (full space, tombstones incl.).
const cmdStat = (dir: string): void => {
  const { baseJson, txns } = readDir(dir);
  const t0 = performance.now();
  const doc = loadDoc(baseJson, txns);
  const loadMs = +(performance.now() - t0).toFixed(2);
  const bytes = serialize(doc).length;
  const runs = [...doc.store.runs()];
  const atoms = runs.reduce((n, r) => n + (r.kind === "text" ? r.text.length : 1), 0);
  const stat = {
    docBytes: bytes,
    runs: runs.length,
    atoms,
    runsPer1000Atoms: atoms ? +((runs.length * 1000) / atoms).toFixed(2) : 0,
    markOps: doc.markOps.length,
    txnFiles: txns.length,
    loadMs,
  };
  console.log(JSON.stringify(stat));
};

const printWake = async (dir: string, self: string, wake: Wake, json: boolean, butler: string | null): Promise<void> => {
  const ctx = wakeContextFromFile(dir, wake.file, clientFor(dir, self).doc);
  if (ctx.thread !== null) await postWorking(butler, { seat: self, thread: ctx.thread, file: wake.file });
  if (json) {
    console.log(JSON.stringify({ event: "wake", dir, seat: self, file: wake.file, from: wake.from, thread: ctx.thread, reply: ctx.reply }));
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
const PARSED = parseArgv(process.argv.slice(2), CLI_OPTIONS, TEXT_AFTER);
// `parseArgv` rather than `readAgent` for identity: readAgent folds flag + env + derivation into
// one string, which loses WHICH source won — and the source is exactly what `zettel seat` has to
// print. resolveSeat performs env + derivation itself, and reports the source with the seat.
const ARGV_AGENT = PARSED.options["agent"] ?? null;
// `--butler <url>`, read by `reply`/`comment` (the minting set) and `watch` (the dispatch
// roster); `--port`/`--butler-port` are `edit`'s. All of them come out of the one parse, so a
// second option cannot invent a second convention.
const BUTLER = PARSED.options["butler"] ?? null;
const PORT = PARSED.options["port"] ?? null;
const BUTLER_PORT = PARSED.options["butler-port"] ?? null;
const argv = PARSED.positionals;

// The seat the current command actually acted as, recorded by requireAgent so the verbs can
// echo it without each re-deriving it.
let ACTING: SeatRead | null = null;

// Read verbs attribute nothing, so an unnamed session may still read (cmdRead falls back to
// "anonymous/read" itself). Every write path demands an identity through THIS one accessor
// instead of a hand-maintained verb allowlist: a verb list has to be remembered and updated
// every time a write verb is added, and forgetting the update silently lands an unnamed
// session in a shared seat — the exact `advisor/cli` failure this branch exists to abolish,
// just moved to a new name. Making the requirement structural (every write command calls
// this before it can construct a Client) means a new write verb inherits the refusal for
// free; there is nothing to remember to add it to.
const requireAgent = (dir: string | null): string => {
  const read = resolveSeat(dir, ARGV_AGENT, { allowGlobal: process.stdin.isTTY });
  if (read === null) {
    throw new Error(
      "no agent identity for a write. Pass --agent <name>, set ZETTEL_AGENT, or run " +
      "'zettel seat --global <name>' from a terminal to store your human default.",
    );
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
// `--agent`, or an already-stored global identity. Never a claim that was about the SESSION.
//
// A worktree derivation is obviously a session's claim about itself. `ZETTEL_AGENT` is less
// obviously one, and is the more dangerous of the two: it is how tooling hands a session its
// identity. If an agent session runs `init`, storing the env value would write that session name
// in as the record's permanent default — the same inherited-name poisoning, with one more hop in it.
//
// The test is the SOURCE, taken from resolveSeat, which already knows. Do not re-derive "did a
// human choose this" from the shape of the string: a name is not self-describing, and a
// heuristic over spellings is how `cc/`-prefixed derivations got mistaken for decisions before.
const GLOBAL_HUMAN_SOURCES: readonly SeatSource[] = ["prompt", "flag", "global"];

const persistSeat = (dir: string, read: SeatRead): void => {
  if (!GLOBAL_HUMAN_SOURCES.includes(read.source) || !isHumanSeat(read.seat)) {
    // Not an error — the record is born and correctly attributed. It simply has no default, and
    // saying so is the point: silence here reads as "stored", and the next person would only
    // find out when a write refused.
    console.log(`  seat stored : no — ${describeSource(read)}, which is this session's claim about itself, not a choice about this record`);
    console.error("zettel: set your human default with 'zettel seat --global <name>' (agent/session seats are never remembered).");
    return;
  }
  // Stored in per-user config OUTSIDE the record, so it cannot travel by git, by `cp -r`, by tar,
  // or by any transport yet invented. See seat.ts.
  writeGlobalSeat(read.seat);
  console.log(`  seat stored : ${identityPath()}  (global human default — never inside the record, so it cannot travel with it)`);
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

// A port option, VALIDATED HERE rather than handed to Node's socket layer to reject.
//
// `Number("abc")` is NaN, and `??` passes NaN straight through as a "provided" port. Measured:
// `zettel edit <rec> --port abc` printed `surface : http://127.0.0.1:NaN`, brought butler up,
// then killed newsprint with a raw `ERR_SOCKET_BAD_PORT` stack carrying no `zettel:` line at
// all — and because `cmdEdit` awaits BOTH children, the parent then hung forever on a promise
// the dead child would never settle. A malformed option must be fatal before anything is
// spawned, the same way `PARSED.error` is: one line, exit 1, nothing started.
//
// `0` is deliberately valid — it means "any free port", and both the help gate and the smoke
// tests pass it.
const port = (name: string, raw: string | null): number | undefined => {
  if (raw === null) return undefined;
  if (!/^\d+$/.test(raw.trim()) || Number(raw) > 65535) {
    throw new Error(`--${name} must be a port number between 0 and 65535, not ${JSON.stringify(raw)}`);
  }
  return Number(raw);
};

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
const main = async (): Promise<void> => {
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
  else if (!dir) usage();
  else if (verb === "read") {
    warnIfUnbootstrapped(verb, dir);
    cmdRead(dir, flags);
  }
  else if (verb === "comment") { warnIfUnbootstrapped(verb, dir); if (!rest[0] || rest[1] === undefined) usage(); else await cmdComment(dir, rest[0], text(1), BUTLER); }
  else if (verb === "revise") { warnIfUnbootstrapped(verb, dir); if (!rest[0] || rest[1] === undefined) usage(); else cmdRevise(dir, rest[0], text(1)); }
  else if (verb === "reply") { warnIfUnbootstrapped(verb, dir); if (!rest[0] || rest[1] === undefined) usage(); else await cmdReply(dir, rest[0], text(1), BUTLER); }
  else if (verb === "answer") { warnIfUnbootstrapped(verb, dir); if (!rest[0] || rest[1] === undefined) usage(); else await cmdAnswer(dir, rest[0], text(1), BUTLER); }
  else if (verb === "resolve") { warnIfUnbootstrapped(verb, dir); if (!rest[0]) usage(); else cmdResolve(dir, rest[0]); }
  else if (verb === "react") { warnIfUnbootstrapped(verb, dir); if (!rest[0] || !rest[1] || !rest[2]) usage(); else cmdReact(dir, rest[0], rest[1], rest[2], flags.has("off")); }
  else if (verb === "retract") { warnIfUnbootstrapped(verb, dir); if (!rest[0]) usage(); else cmdRetract(dir, rest[0], rest[1]); }
  else if (verb === "stat") cmdStat(dir);
  else if (verb === "init") {
    warnIfUnbootstrapped(verb, dir);
    // init is the ONE place a human may be asked. Everything else refuses, because everything
    // else can be reached by an automated caller that has no one to answer.
    //
    // `resolveSeat(null, ...)` is passed null for the dir DELIBERATELY: the record does not
    // exist yet, so there is no .seat to consult.
    const resolved = resolveSeat(null, ARGV_AGENT, { allowGlobal: process.stdin.isTTY });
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
    cmdInit(dir, read.seat);
    persistSeat(dir, read);
  }
  else if (verb === "append") {
    warnIfUnbootstrapped(verb, dir);
    if (rest.length === 0) usage();
    else cmdAppend(dir, text(0), requireAgent(dir));
  }
  else if (verb === "edit") {
    warnIfUnbootstrapped(verb, dir);
    await cmdEdit(dir, requireAgent(dir), {
      port: port("port", PORT),
      butlerPort: port("butler-port", BUTLER_PORT),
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
    if (BUTLER === null) {
      throw new Error(
        "zettel watch requires --butler <url>, because without presence the editor cannot offer " +
        `@${self} as a mention target. Start the editor with 'zettel edit ${dir}' and use its butler URL.`,
      );
    }
    const next = flags.has("next");
    runWatch(dir, self, {
      butler: BUTLER,
      wakeOnAgents: flags.has("wake-on-agents"),
      onNext: next ? (wake) => {
        void printWake(dir, self, wake, flags.has("json"), BUTLER).finally(() => process.exit(0));
      } : undefined,
    });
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
