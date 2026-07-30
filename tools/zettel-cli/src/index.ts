#!/usr/bin/env -S node --import tsx
import { performance } from "node:perf_hooks";
import {
  deserialize, serialize, positionIdAt, positionCount, parsePositionId, serializePositionId,
  authorship, type Doc, type PositionId,
} from "@zettel/model";
import { project, type ProjTree, type BlockNode } from "@zettel/projection";
import { registerCommentIsland } from "@zettel/island-comment";
import type { ReactionSummary } from "@zettel/island-comment";
import { registerGlossIsland } from "@zettel/island-gloss";
import { Client } from "../../collab-proto/src/client-core.ts";
import { loadDoc } from "../../collab-proto/src/doc-dir.ts";
import { readThreads, seatsInDoc, mentionedSeats } from "@zettel/marginalia";
import { parseArgv, CLI_OPTIONS, TEXT_AFTER } from "./args.ts";
import { runWatch } from "./watch/index.ts";
import { fetchRoster } from "./watch/dispatch.ts";
import { readDir, writeTxn } from "./doc-io.ts";
import { cmdInit } from "./init.ts";
import { cmdAppend } from "./append.ts";
import { cmdEdit } from "./edit.ts";
import {
  resolveSeat, promptForSeat, writeStoredSeat, cmdSeat, describeSource, seatsPath,
  assertMintableSeat,
  type SeatRead, type SeatSource,
} from "./seat.ts";
import { cmdSummon } from "./summon.ts";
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
  paragraph: (t) => t,
  "list-item": (t) => `  - ${t}`,
  blockquote: (t) => `> ${t}`,
  code: (t) => t.split("\n").map((l) => `    ${l}`).join("\n"),
  marginalia: () => "", // the comment region is shown by --comments, not the body reading
};

const inlineText = (b: BlockNode): string =>
  b.inline.map((n) => (n.kind === "text" ? n.text : n.kind === "island" ? "🗨" : "￼")).join("");

const renderBlocks = (blocks: readonly BlockNode[], out: string[]): void => {
  for (const b of blocks) {
    if (b.blockType !== "marginalia") {
      const fn = PREFIX[b.blockType] ?? ((t: string) => t);
      out.push(fn(inlineText(b)));
    }
    renderBlocks(b.children, out);
  }
};

const readingText = (tree: ProjTree): string => {
  const out: string[] = [];
  renderBlocks(tree.children, out);
  return out.join("\n");
};

// Per-block author attribution: the block marker's minting agent (insertion authorship).
const authorsText = (doc: Doc): string => {
  const lines: string[] = [];
  const tree = project(doc);
  let offset = 0;
  // Walk the doc to pair each block marker with its author, in reading order.
  for (const r of doc.store.runs()) {
    if (r.deleted) continue;
    if (r.kind === "marker" && r.markerType !== "marginalia") {
      const author = authorship(doc, offset, offset + 1)[0]?.agent ?? r.id.agent;
      lines.push(`[${author}]`);
    }
    offset += r.kind === "text" ? r.text.length : 1;
  }
  const reading = readingText(tree).split("\n");
  return reading.map((l, i) => `${lines[i] ?? "[?]"} ${l}`).join("\n");
};

const chip = (rs: readonly ReactionSummary[]): string => rs.length ? "  " + rs.map((r) => `${r.emoji}${r.count}`).join(" ") : "";
const commentsText = (doc: Doc, showDeleted: boolean): string => {
  const threads = readThreads(doc, { showDeleted });
  if (threads.length === 0) return "(no comments)";
  const tag = (deleted: boolean, by?: string): string => (deleted ? `[retracted by ${by ?? "?"}] ` : "");
  return threads
    .map((t) => {
      const state = t.deleted ? tag(true, t.deletedBy) : t.resolved ? "[resolved] " : "";
      const head = `● ${state}“${t.anchorText || "(deleted)"}”  ${t.handle}${chip(t.reactions)}`;
      const replies = t.replies
        .map((r) => `    ${tag(r.deleted, r.deletedBy)}${r.author}: ${r.text}${chip(r.reactions)}   [${r.handle}]`)
        .join("\n");
      return replies ? `${head}\n${replies}` : head;
    })
    .join("\n\n");
};

// ---- block-handle → text range ---------------------------------------------

const blockRange = (doc: Doc, markerId: PositionId): { from: number; to: number } => {
  const runs = [...doc.store.runs()].filter((r) => !r.deleted);
  let offset = 0;
  let from = -1;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    const len = r.kind === "text" ? r.text.length : 1;
    if (r.kind === "marker" && r.id.agent === markerId.agent && r.id.counter === markerId.counter) {
      from = offset + 1;
      let to = from;
      for (let j = i + 1; j < runs.length; j++) {
        const rr = runs[j]!;
        if (rr.kind === "marker") break;
        to += rr.kind === "text" ? rr.text.length : 1;
      }
      return { from, to };
    }
    offset += len;
  }
  throw new Error(`zettel: block handle not found: ${serializePositionId(markerId)}`);
};

// ---- verbs -----------------------------------------------------------------

const cmdRead = (dir: string, flags: ReadonlySet<string>): void => {
  // Read attributes nothing, so it never needs a real identity — "anonymous/read" is a label
  // for the Client constructor's benefit, not a seat anyone can write under (requireAgent, not
  // this, guards every write path).
  const c = clientFor(dir, resolveSeat(dir, ARGV_AGENT)?.seat ?? "anonymous/read");
  if (flags.has("authors")) console.log(authorsText(c.doc));
  else console.log(readingText(project(c.doc)));
  if (flags.has("comments")) { console.log("\n--- comments ---"); console.log(commentsText(c.doc, flags.has("show-deleted"))); }
};

// The MINTING set — which `@token`s in a reply become mention objects. Mirrors the browser's
// `mentionableSeats` exactly (row 18): who has WRITTEN here, unioned with who is CONNECTED right
// now. Without a butler the CLI holds no connection and can only see the record half, which is
// precisely the row-19 gap: `zettel reply @cc/fresh-watcher` stayed literal text because the seat
// had never written, so the first thing anyone does with a new watcher — spawn it, then summon it
// — was the one thing that could not work. The browser never hit this; presence covered it there.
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

const cmdComment = async (dir: string, handle: string, textArg: string, butler: string | null): Promise<void> => {
  const c = clientFor(dir, requireAgent(dir));
  const range = blockRange(c.doc, parsePositionId(handle));
  if (range.to <= range.from) throw new Error("zettel: cannot comment an empty block");
  const { file, handle: thread } = c.comment(range.from, range.to, Date.now());
  writeTxn(dir, file);
  // Opening a thread and summoning in one command is the real first-use path for a fresh
  // watcher, so it goes through the same minting set rather than being a second, weaker door.
  let note = "";
  if (textArg) {
    const reply = c.reply(thread, textArg, Date.now(), await mintableSeats(c.doc, butler));
    writeTxn(dir, reply);
    note = summoned(reply);
  }
  console.log(`commented ${handle} → thread ${thread}${note}${actingSuffix()}`);
};

const cmdReply = async (dir: string, thread: string, textArg: string, butler: string | null): Promise<void> => {
  const c = clientFor(dir, requireAgent(dir));
  const file = c.reply(thread, textArg, Date.now(), await mintableSeats(c.doc, butler));
  writeTxn(dir, file);
  console.log(`replied to ${thread}${summoned(file)}${actingSuffix()}`);
};

const cmdResolve = (dir: string, thread: string): void => {
  const c = clientFor(dir, requireAgent(dir));
  writeTxn(dir, c.resolve(thread, Date.now()));
  console.log(`resolved ${thread}${actingSuffix()}`);
};

const cmdReact = (dir: string, thread: string, target: string, emoji: string, off: boolean): void => {
  const c = clientFor(dir, requireAgent(dir));
  writeTxn(dir, c.react(thread, target, emoji, !off, Date.now()));
  console.log(`${off ? "unreacted" : "reacted"} ${emoji} on ${target}${actingSuffix()}`);
};

const cmdRetract = (dir: string, thread: string, reply?: string): void => {
  const c = clientFor(dir, requireAgent(dir));
  const file = reply ? c.retractReply(thread, reply, Date.now()) : c.retractThread(thread, Date.now());
  writeTxn(dir, file);
  console.log((reply ? `retracted reply ${reply} in ${thread}` : `retracted thread ${thread}`) + actingSuffix());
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
// roster); `--port`/`--butler-port` are `edit`'s; `--as <seat>` is `summon`'s. All of them come
// out of the one parse, so a second option cannot invent a second convention.
const BUTLER = PARSED.options["butler"] ?? null;
const PORT = PARSED.options["port"] ?? null;
const BUTLER_PORT = PARSED.options["butler-port"] ?? null;
const AS = PARSED.options["as"] ?? null;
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
  const read = resolveSeat(dir, ARGV_AGENT);
  if (read === null) {
    throw new Error(
      "no agent identity for a write. Pass --agent <name>, set ZETTEL_AGENT, or run " +
      "'zettel seat <dir> <name>' to store one for this record.",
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

// PERSIST ONLY A SEAT A HUMAN CHOSE ABOUT THE RECORD.
//
// This falls out of the row-14 house rule — a wrong identity is worse than no identity, and
// blank is absent, never a name. `.seat` is a DEFAULT THAT OUTLIVES THE SESSION THAT WROTE IT,
// so the only things allowed into it are choices that were about the RECORD: the init prompt's
// answer, or an explicit `--agent`. Never a claim that was about the SESSION.
//
// A worktree derivation is obviously a session's claim about itself. `ZETTEL_AGENT` is less
// obviously one, and is the more dangerous of the two: it is the very variable `zettel summon`
// prints, so by construction it is how tooling hands a one-shot session its identity. If a
// summoned agent runs `init`, storing the env value would write `cc/<adjective-animal>` in as
// the record's permanent default — the same inherited-name poisoning, with one more hop in it.
//
// The test is the SOURCE, taken from resolveSeat, which already knows. Do not re-derive "did a
// human choose this" from the shape of the string: a name is not self-describing, and a
// heuristic over spellings is how `cc/`-prefixed derivations got mistaken for decisions before.
const CHOSEN_ABOUT_THE_RECORD: readonly SeatSource[] = ["prompt", "flag"];

const persistSeat = (dir: string, read: SeatRead): void => {
  if (!CHOSEN_ABOUT_THE_RECORD.includes(read.source)) {
    // Not an error — the record is born and correctly attributed. It simply has no default, and
    // saying so is the point: silence here reads as "stored", and the next person would only
    // find out when a write refused.
    console.log(`  seat stored : no — ${describeSource(read)}, which is this session's claim about itself, not a choice about this record`);
    console.error(`zettel: set this record's default with 'zettel seat ${dir} <name>' (writes here refuse until then).`);
    return;
  }
  // Stored in per-user config keyed by the record's realpath — OUTSIDE the record, so it cannot
  // travel by git, by `cp -r`, by tar, or by any transport yet invented. See seat.ts.
  writeStoredSeat(dir, read.seat);
  console.log(`  seat stored : ${seatsPath()}  (per-user config — never inside the record, so it cannot travel with it)`);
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
const usage = () => {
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

// Async because the minting set may cost a roster fetch. The catch is on the PROMISE rather than
// a `try` block: a rejected async verb is invisible to a synchronous try/catch, so keeping the old
// shape would have turned every write failure into an unhandled rejection instead of the one-line
// `zettel: <message>` every other error already produces.
const main = async (): Promise<void> => {
  if (!verb || !dir) usage();
  else if (verb === "read") cmdRead(dir, flags);
  else if (verb === "comment") { if (!rest[0] || rest[1] === undefined) usage(); else await cmdComment(dir, rest[0], text(1), BUTLER); }
  else if (verb === "reply") { if (!rest[0] || rest[1] === undefined) usage(); else await cmdReply(dir, rest[0], text(1), BUTLER); }
  else if (verb === "resolve") { if (!rest[0]) usage(); else cmdResolve(dir, rest[0]); }
  else if (verb === "react") { if (!rest[0] || !rest[1] || !rest[2]) usage(); else cmdReact(dir, rest[0], rest[1], rest[2], flags.has("off")); }
  else if (verb === "retract") { if (!rest[0]) usage(); else cmdRetract(dir, rest[0], rest[1]); }
  else if (verb === "stat") cmdStat(dir);
  else if (verb === "init") {
    // init is the ONE place a human may be asked. Everything else refuses, because everything
    // else can be reached by an automated caller that has no one to answer.
    //
    // `resolveSeat(null, ...)` is passed null for the dir DELIBERATELY: the record does not
    // exist yet, so there is no .seat to consult.
    const resolved = resolveSeat(null, ARGV_AGENT);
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
    if (rest.length === 0) usage();
    else cmdAppend(dir, text(0), requireAgent(dir));
  }
  else if (verb === "edit") {
    await cmdEdit(dir, requireAgent(dir), {
      port: port("port", PORT),
      butlerPort: port("butler-port", BUTLER_PORT),
      noBrowser: flags.has("no-browser"),
    });
  }
  else if (verb === "watch") {
    // `watch` no longer writes anything (2026-07-28 descope: it starts no session), but it still
    // demands an identity, for a different and equally hard reason — the seat IS the filter. A
    // watcher that does not know who it is cannot decide whether a mention is for it, and the
    // failure would be silent in the worst direction: it would answer to nobody's name and report
    // nothing wrong. Row 14's refusal, inherited for free.
    const self = requireAgent(dir);
    runWatch(dir, self, { butler: BUTLER });
    // Deliberately does NOT return or exit: the feed holds the process open. This is the CLI's
    // only long-running verb, and the reason its errors are guarded inside runWatch rather than
    // here — this catch cannot see anything a watcher callback throws.
  }
  else if (verb === "summon") {
    if (!rest[0]) usage();
    else await cmdSummon(dir, rest[0], { as: AS, butler: BUTLER });
  }
  else if (verb === "seat") {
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
    // help.ts documents `zettel seat <dir> [name]` — one name slot — so this is the behaviour the
    // help text already claims.
    if (rest.length > 1) {
      throw new Error(
        `zettel seat: a seat name is a single argument, and ${rest.length} were given ` +
        `(${rest.join(" ")}). Nothing was stored. Use one token — 'zettel seat ${dir} ${rest[0]}' ` +
        `or 'zettel seat ${dir} ${rest.join("-").toLowerCase()}' — because the name is written ` +
        `into every txn filename, and everything you write is attributed to it permanently.`,
      );
    }
    cmdSeat(dir, rest[0], ARGV_AGENT);
  }
  else usage();
};

main().catch((err: unknown) => {
  console.error(`zettel: ${(err as Error).message}`);
  process.exit(1);
});
