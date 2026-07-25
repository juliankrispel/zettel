#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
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
import { loadDoc, type TxnFile } from "../../collab-proto/src/doc-dir.ts";
import { readThreads } from "../../collab-proto/src/comments.ts";
import { readAgent } from "./args.ts";

// The advisor's headless CLI (model + projection only — no DOM, no editor). Consumer-zero
// for the collaboration core: it reads a doc DIRECTORY from disk, projects it, and appends
// txn files as agent `advisor/cli`. Writing into the same directory the butler serves is how
// the advisor's turns reach Julian's browser live.

registerCommentIsland();
registerGlossIsland();

// ---- doc directory on disk -------------------------------------------------

const readDir = (dir: string): { baseJson: string; txns: TxnFile[] } => {
  const basePath = join(dir, "base.json");
  if (!existsSync(basePath)) throw new Error(`zettel: no base.json in ${dir}`);
  const txnsDir = join(dir, "txns");
  const txns: TxnFile[] = [];
  const walk = (d: string, prefix: string): void => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(d, e.name), rel);
      else if (e.name.endsWith(".json")) txns.push({ name: rel, json: readFileSync(join(d, e.name), "utf8") });
    }
  };
  walk(txnsDir, "");
  return { baseJson: readFileSync(basePath, "utf8"), txns };
};

const writeTxn = (dir: string, file: TxnFile): void => {
  const target = join(dir, "txns", file.name);
  mkdirSync(dirname(target), { recursive: true });
  if (existsSync(target)) throw new Error(`zettel: txn ${file.name} already exists (append-only)`);
  writeFileSync(target, file.json);
};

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
  const c = clientFor(dir, AGENT);
  if (flags.has("--authors")) console.log(authorsText(c.doc));
  else console.log(readingText(project(c.doc)));
  if (flags.has("--comments")) { console.log("\n--- comments ---"); console.log(commentsText(c.doc, flags.has("--show-deleted"))); }
};

const cmdComment = (dir: string, handle: string, textArg: string): void => {
  const c = clientFor(dir, AGENT);
  const range = blockRange(c.doc, parsePositionId(handle));
  if (range.to <= range.from) throw new Error("zettel: cannot comment an empty block");
  const { file, handle: thread } = c.comment(range.from, range.to, Date.now());
  writeTxn(dir, file);
  if (textArg) writeTxn(dir, c.reply(thread, textArg, Date.now()));
  console.log(`commented ${handle} → thread ${thread}`);
};

const cmdReply = (dir: string, thread: string, textArg: string): void => {
  const c = clientFor(dir, AGENT);
  writeTxn(dir, c.reply(thread, textArg, Date.now()));
  console.log(`replied to ${thread}`);
};

const cmdResolve = (dir: string, thread: string): void => {
  const c = clientFor(dir, AGENT);
  writeTxn(dir, c.resolve(thread, Date.now()));
  console.log(`resolved ${thread}`);
};

const cmdReact = (dir: string, thread: string, target: string, emoji: string, off: boolean): void => {
  const c = clientFor(dir, AGENT);
  writeTxn(dir, c.react(thread, target, emoji, !off, Date.now()));
  console.log(`${off ? "unreacted" : "reacted"} ${emoji} on ${target}`);
};

const cmdRetract = (dir: string, thread: string, reply?: string): void => {
  const c = clientFor(dir, AGENT);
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

const { agent: AGENT, rest: argv } = readAgent(process.argv.slice(2));
const [verb, dir, ...rest] = argv;
const flags = new Set(rest.filter((a) => a.startsWith("--")));
const args = rest.filter((a) => !a.startsWith("--"));

const usage = () => {
  console.error(`usage:
  zettel read <dir> [--authors] [--comments] [--show-deleted]   (--show-deleted also reveals retracted threads/replies)
  zettel comment <dir> <block-handle> <text>
  zettel reply   <dir> <thread-handle> <markdown>   (bold/italic/links/\`code\`; blank line = new paragraph)
  zettel resolve <dir> <thread-handle>
  zettel react   <dir> <thread> <block> <emoji> [--off]   (block == thread reacts to the opening comment)
  zettel retract <dir> <thread> [reply]                   (omit reply to retract the whole thread)
  zettel stat    <dir>
  (any verb: --agent <id>  — sets the acting agent; default advisor/cli)`);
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
  else usage();
} catch (err) {
  console.error(`zettel: ${(err as Error).message}`);
  process.exit(1);
}
