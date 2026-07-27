#!/usr/bin/env node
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
import { readThreads, seatsInDoc } from "@zettel/marginalia";
import { readAgent } from "./args.ts";
import { runWatch } from "./watch/index.ts";
import { readDir, writeTxn } from "./doc-io.ts";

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

const cmdRead = (dir: string, flags: Set<string>): void => {
  // Read attributes nothing, so it never needs a real identity — "anonymous/read" is a label
  // for the Client constructor's benefit, not a seat anyone can write under (requireAgent, not
  // this, guards every write path).
  const c = clientFor(dir, RESOLVED ?? "anonymous/read");
  if (flags.has("--authors")) console.log(authorsText(c.doc));
  else console.log(readingText(project(c.doc)));
  if (flags.has("--comments")) { console.log("\n--- comments ---"); console.log(commentsText(c.doc, flags.has("--show-deleted"))); }
};

const cmdComment = (dir: string, handle: string, textArg: string): void => {
  const c = clientFor(dir, requireAgent());
  const range = blockRange(c.doc, parsePositionId(handle));
  if (range.to <= range.from) throw new Error("zettel: cannot comment an empty block");
  const { file, handle: thread } = c.comment(range.from, range.to, Date.now());
  writeTxn(dir, file);
  if (textArg) writeTxn(dir, c.reply(thread, textArg, Date.now(), seatsInDoc(c.doc)));
  console.log(`commented ${handle} → thread ${thread}`);
};

const cmdReply = (dir: string, thread: string, textArg: string): void => {
  const c = clientFor(dir, requireAgent());
  writeTxn(dir, c.reply(thread, textArg, Date.now(), seatsInDoc(c.doc)));
  console.log(`replied to ${thread}`);
};

const cmdResolve = (dir: string, thread: string): void => {
  const c = clientFor(dir, requireAgent());
  writeTxn(dir, c.resolve(thread, Date.now()));
  console.log(`resolved ${thread}`);
};

const cmdReact = (dir: string, thread: string, target: string, emoji: string, off: boolean): void => {
  const c = clientFor(dir, requireAgent());
  writeTxn(dir, c.react(thread, target, emoji, !off, Date.now()));
  console.log(`${off ? "unreacted" : "reacted"} ${emoji} on ${target}`);
};

const cmdRetract = (dir: string, thread: string, reply?: string): void => {
  const c = clientFor(dir, requireAgent());
  const file = reply ? c.retractReply(thread, reply, Date.now()) : c.retractThread(thread, Date.now());
  writeTxn(dir, file);
  console.log(reply ? `retracted reply ${reply} in ${thread}` : `retracted thread ${thread}`);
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

const { agent: RESOLVED, rest: argv } = readAgent(process.argv.slice(2));
// Read verbs attribute nothing, so an unnamed session may still read (cmdRead falls back to
// "anonymous/read" itself). Every write path demands an identity through THIS one accessor
// instead of a hand-maintained verb allowlist: a verb list has to be remembered and updated
// every time a write verb is added, and forgetting the update silently lands an unnamed
// session in a shared seat — the exact `advisor/cli` failure this branch exists to abolish,
// just moved to a new name. Making the requirement structural (every write command calls
// this before it can construct a Client) means a new write verb inherits the refusal for
// free; there is nothing to remember to add it to.
const requireAgent = (): string => {
  if (RESOLVED !== null) return RESOLVED;
  throw new Error(
    "no agent identity for a write. Pass --agent <id>, set ZETTEL_AGENT, or run from a git " +
    "worktree whose directory name is the session name (derives cc/<session>).",
  );
};
const [verb, dir, ...rest] = argv;
const flags = new Set(rest.filter((a) => a.startsWith("--")));
const args = rest.filter((a) => !a.startsWith("--"));

const usage = () => {
  console.error(`usage:
  zettel read <dir> [--authors] [--comments] [--show-deleted]   (--show-deleted also reveals retracted threads/replies)
  zettel comment <dir> <block-handle> <text>
  zettel reply   <dir> <thread-handle> <markdown>   (bold/italic/links/\`code\`; blank line = new paragraph; @seat mentions a seat that has written here)
  zettel resolve <dir> <thread-handle>
  zettel react   <dir> <thread> <block> <emoji> [--off]   (block == thread reacts to the opening comment)
  zettel retract <dir> <thread> [reply]                   (omit reply to retract the whole thread)
  zettel stat    <dir>
  zettel watch   <dir> [--butler <url>] [--spawn] [--dry-run]   (notice mentions of your seat; logs a pointer by default — --spawn starts a session, and is NOT confined: see the spec's Security note)
  (any verb: --agent <id>  — sets the acting agent; else ZETTEL_AGENT, else derived from the
   git worktree name as cc/<session>. Write verbs REFUSE without one — there is no shared default.)`);
  process.exit(1);
};

try {
  if (!verb || !dir) usage();
  else if (verb === "read") cmdRead(dir, flags);
  else if (verb === "comment") { if (!args[0] || args[1] === undefined) usage(); else cmdComment(dir, args[0], args.slice(1).join(" ")); }
  else if (verb === "reply") { if (!args[0] || args[1] === undefined) usage(); else cmdReply(dir, args[0], args.slice(1).join(" ")); }
  else if (verb === "resolve") { if (!args[0]) usage(); else cmdResolve(dir, args[0]); }
  else if (verb === "react") { if (!args[0] || !args[1] || !args[2]) usage(); else cmdReact(dir, args[0], args[1], args[2], flags.has("--off")); }
  else if (verb === "retract") { if (!args[0]) usage(); else cmdRetract(dir, args[0], args[1]); }
  else if (verb === "stat") cmdStat(dir);
  else if (verb === "watch") {
    // `watch` WRITES — through the session it spawns, under this seat — so it demands an identity
    // exactly as every other write verb does. Row 14's refusal, inherited for free.
    const self = requireAgent();
    const bi = rest.indexOf("--butler");
    const butler = bi >= 0 ? rest[bi + 1] ?? null : null;
    runWatch(dir, self, { butler, dryRun: flags.has("--dry-run"), allowSpawn: flags.has("--spawn") });
    // Deliberately does NOT return or exit: the feed holds the process open. This is the CLI's
    // only long-running verb, and the reason its errors are guarded inside runWatch rather than
    // by the synchronous try/catch below — which cannot see anything a watcher callback throws.
  }
  else usage();
} catch (err) {
  console.error(`zettel: ${(err as Error).message}`);
  process.exit(1);
}
