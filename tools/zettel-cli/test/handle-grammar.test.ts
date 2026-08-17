import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { VERBS } from "../src/help.ts";

// THE SLICE'S GATE. help.ts promises: "Copy the labeled value verbatim — it is the whole
// argument." That promise was false in five measured places (docs/cli-reply-handle-grammar-
// finding.md), and a guest hit it in the field. Tasks 1-5 made it true verb by verb. Here it is
// stated as a PROPERTY: whatever any door PRINTS, every door ACCEPTS — every printed handle form
// crossed with every handle-taking slot.
//
// The handle forms are NOT hand-written. They are read back out of what the tool prints, so a
// change to the printed format cannot silently pass this gate — it either still yields handles
// every verb accepts, or it goes red.
//
// Each cell asserts exactly one of two outcomes:
//   1. ACTS, at the grain the table names — asserted on RECORD STATE (or, for the two `read`
//      slots, on the reading the run itself printed, which is the only state a reader has),
//      never on an exit code. A test that accepted exit 0 would pass on the silent widening the
//      spec's law forbids.
//   2. REFUSES, with the FULL grain-generic sentence — naming the handle, the grain it got, the
//      door, and what that door takes — and NEVER containing "parsePositionId", the parser's
//      private vocabulary reaching a user being a named failure.
//
// ---- THE `watch` QUESTION, AND WHY THIS FILE ANSWERS IT THE WAY IT DOES ----------------------
//
// The spec names `zettel watch --next --json`'s `thread` / `reply` fields among the doors whose
// output must be accepted. They are NOT harvested from a live watch run, and the substitution is
// named here rather than left silent:
//
//   * WHY NOT LIVE. `watch` refuses to start without `--server <origin>` (index.ts, the watch
//     branch: "without presence the editor cannot offer @<seat> as a mention target"), and with a
//     butler set `runWatch` disables the filesystem feed entirely and takes its wakes from the
//     butler's SSE stream. So there is no butler-free path to a wake, and standing a butler up
//     would import docs/cli-roster-flake-finding.md's wall-clock cluster into the slice's own
//     gate — a gate that flakes is worse than no gate.
//
//   * WHAT IS HARVESTED INSTEAD, AND FROM WHERE. `printWake` builds the JSON's `thread` field
//     from `wakeContextFromFile(dir, wake.file, doc).thread` (index.ts). `cmdAnswer` calls THE
//     SAME FUNCTION on the same kind of argument and prints its result in "answered <file> in
//     <thread>". So the `thread` field's form is harvested from A REAL FIXTURE RUN of
//     `zettel answer <dir> <wake-file> <text>` — the door labelled `answer <wake-file>` in the
//     harvest below — and a structural test asserts the string that run printed is byte-identical
//     to the handle `read --comments` prints as `thread=…`. Nothing here is typed by hand.
//
//   * THE NARROWING, NAMED. `printWake`'s `reply` field has no butler-free door: no other verb
//     prints `wakeContextFromFile(...).reply`. Its FORM (the bare handle) is covered by the
//     matrix, because bare is what `react` and `retract` print and what every slot is therefore
//     already exercised against; what is NOT covered is that `printWake` still emits that form.
//     That is a measurement, not a claim of coverage: if the `reply` field ever changes shape,
//     this file will not see it. Closing it needs a deterministic butler stub — a follow-up, not
//     a silent hole.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const ROOT = mkdtempSync(join(tmpdir(), "zettel-handle-grammar-"));
const IMAGE = join(ROOT, "pixel.png");
writeFileSync(IMAGE, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
const ENV = { ...process.env, ZETTEL_AGENT: "julian", XDG_CONFIG_HOME: join(ROOT, "config"), ZETTEL_NO_BROWSER: "1" };

const run = (args: readonly string[]): SpawnSyncReturns<string> =>
  spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], { cwd: ROOT, env: ENV, encoding: "utf8" });

const zettel = (args: readonly string[]): string => {
  const r = run(args);
  if (r.status !== 0) throw new Error(`zettel ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
};

// `rule`'s fixture needs the structured door (`append --blocks -`): a question is a list-item
// carrying kind=question with its options in a nested list under it, and only `--blocks` can
// declare that whole tree with an explicit `parent` in one write (`append` alone has no --parent).
const zettelIn = (args: readonly string[], input: string): string => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], { cwd: ROOT, env: ENV, encoding: "utf8", input });
  if (r.status !== 0) throw new Error(`zettel ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
};

type Grain = "block" | "thread" | "reply";
const GRAINS = ["block", "thread", "reply"] as const;
const GRAIN_NAME: Readonly<Record<Grain, string>> = { block: "BLOCK", thread: "THREAD", reply: "REPLY" };

// `zettel init` leaves one deliberately-empty "birth block" that --handles prints ahead of the
// appended one, so a bare `/^(\d+\.[A-Za-z0-9_-]+)/m` grabs THAT — every fixture in this suite
// has had to fix the same regex. Requiring one-or-more literal spaces (renderBody pads handles to
// the widest in the listing) plus a non-space selects the row that actually has text.
const BLOCK_ROW = /^(\d+\.[A-Za-z0-9_-]+) +\S/m;

// ---- a fresh record per cell, so no cell can be poisoned by its neighbour ---------------------
interface Fixture {
  readonly dir: string;
  readonly block: string;
  readonly thread: string;
  /** The LAST beat — the reply every cell is aimed at. */
  readonly reply: string;
  /** Its nearest live neighbour, so a cell can prove the neighbour was NOT the one acted on. */
  readonly sibling: string;
  /**
   * A live option of a live question, for `rule`'s BLOCK cell. `block` above is a plain
   * top-level paragraph — every other slot's BLOCK cell is happy to act on it, but `rule`
   * never can: a question is a list-item carrying kind=question, its options a nested list
   * under that list-item (docs/question-cards, ruled 2026-08-17), and a bare paragraph can
   * never BE one (CONTAINMENT permits a bare `list` only `list-item` children). So `rule`
   * gets its own tiny structure here, and the matrix substitutes it in for `rule`'s BLOCK
   * cell only — see `bareFor`, below.
   *
   * LAZY, on purpose: `fixture()` runs once per (slot × grain × spelling) cell — well over a
   * hundred times across this file — and only `rule`'s own BLOCK cell (a handful of those
   * calls) ever needs this structure. Building it eagerly would tax every OTHER slot's cell
   * for a fixture only one slot reads; a thunk pays the extra `append --blocks`/`mark` only
   * where it is actually spent.
   */
  readonly option: () => string;
}
let n = 0;
const fixture = (): Fixture => {
  const dir = join(ROOT, `r${n++}.zettel`);
  zettel(["init", dir]);
  zettel(["append", dir, "The argument begins here."]);
  const block = BLOCK_ROW.exec(zettel(["read", dir, "--handles"]))![1]!;
  const thread = / thread (\S+)/.exec(zettel(["comment", dir, block, "Is this the strongest form?"]))![1]!;
  zettel(["reply", dir, thread, "Beat one: zebras.\n---\nBeat two: narwhals."]);
  const replies = [...zettel(["read", dir, "--thread", thread]).matchAll(/reply=(\S+)/g)].map((m) => m[1]!);
  let option: string | null = null;
  const buildOption = (): string => {
    if (option !== null) return option;
    // THE STRUCTURED DOOR, not markdown: `append` has no --parent, and labels let one write
    // declare the whole tree — outer list, the question list-item, the nested options list,
    // and the option parented to it.
    zettelIn(["append", "--blocks", "-", dir], JSON.stringify([
      { kind: "list", id: "L" },
      { kind: "list-item", id: "Q", parent: "L", text: "Ship it now, or wait?" },
      { kind: "list", id: "OPTS", parent: "Q" },
      { kind: "list-item", parent: "OPTS", text: "Ship now" },
    ]));
    const rows = zettel(["read", dir, "--handles", "--json"]).trim().split("\n")
      .map((l) => JSON.parse(l) as { handle: string; text?: string });
    const handleOfText = (needle: string): string => {
      const row = rows.find((r) => (r.text ?? "").includes(needle));
      if (!row) throw new Error(`fixture: no block whose text contains ${JSON.stringify(needle)}`);
      return row.handle;
    };
    zettel(["mark", dir, handleOfText("Ship it now, or wait?"), "--set", "kind=question"]);
    option = handleOfText("Ship now");
    return option;
  };
  return { dir, block, thread, reply: replies.at(-1)!, sibling: replies.at(-2)!, option: buildOption };
};
const handleOf = (f: Fixture, grain: Grain): string =>
  grain === "block" ? f.block : grain === "thread" ? f.thread : f.reply;

// ---- reading the record back AT A NAMED TARGET --------------------------------------------------
//
// "It acted" is not the claim this gate makes; the claim is "it acted at the named grain ON THE
// NAMED TARGET". Those come apart exactly where a silent widening lives — a `react` that took a
// reply handle and reacted on the owning thread renders a chip either way, and a bare
// `.includes("👍1")` over the whole thread cannot tell the two apart.

/** The rendered `read --handles` rows, with the row index of a given block handle. */
const handleRows = (dir: string): readonly string[] => zettel(["read", dir, "--handles"]).split("\n");
const rowOfBlock = (rows: readonly string[], handle: string): number =>
  rows.findIndex((line) => new RegExp(`^${esc(handle)}(?:\\s|$)`, "u").test(line));

/** The `read --thread` line that names a given reply handle, or the thread's own head line. */
const threadLines = (f: Fixture): readonly string[] => zettel(["read", f.dir, "--thread", f.thread]).split("\n");
const lineFor = (lines: readonly string[], grain: Grain, replyHandle: string): string | undefined =>
  grain === "thread" ? lines[0] : lines.find((line) => line.includes(`reply=${replyHandle}`));

/** A reaction chip must land on the target's OWN line, and on no other line. */
const chipOnTarget = (f: Fixture, grain: Grain, chip: string): boolean => {
  const lines = threadLines(f);
  const target = lineFor(lines, grain, f.reply);
  return target !== undefined &&
    target.includes(chip) &&
    lines.filter((line) => line.includes(chip)).length === 1;
};

// ---- THE HARVEST: read the SPELLINGS back out of what every printing door prints ---------------
//
// A handle VALUE belongs to one record, so a form harvested from the harvest record cannot be
// pasted into a fresh one. What is harvested is therefore the SPELLING — the token as printed,
// with the handle itself replaced by a placeholder — and each cell instantiates the spelling with
// its own fresh record's handle. The set of spellings is DISCOVERED (every whitespace token, or
// for a `--json` door every JSON string value, that contains the handle), never declared: a door
// that starts printing `[27.anVsaWFu]` or `thread:27.anVsaWFu` contributes that spelling to the
// matrix on its next run, and every slot is then measured against it.
const PLACEHOLDER = "%H";
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

// A handle is `<counter>.<base64url(agent)>`, so `1.anVsaWFu` is a SUFFIX of `51.anVsaWFu`. The
// boundaries below (no digit or dot before, no handle character after) are what stop a shorter
// handle from being "found" inside a longer one and manufacturing a spelling like `5%H`.
const occurrence = (handle: string): RegExp => new RegExp(`(?<![0-9.])${esc(handle)}(?![A-Za-z0-9_-])`, "gu");

const jsonStrings = (out: string): string[] => {
  const found: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") found.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === "object") Object.values(v).forEach(walk);
  };
  for (const line of out.split("\n").filter((l) => l.trim().length > 0)) {
    try { walk(JSON.parse(line)); } catch { /* not a JSON line; the text harvest covers it */ }
  }
  return found;
};

const spellingsIn = (pieces: readonly string[], handle: string): string[] =>
  pieces
    .filter((piece) => occurrence(handle).test(piece))
    .map((piece) => piece.replace(occurrence(handle), PLACEHOLDER));

interface Door {
  readonly label: string;
  readonly pieces: readonly string[];
  /** grain → the handle whose spelling this door is expected to be printing. */
  readonly prints: Readonly<Partial<Record<Grain, string>>>;
}

// ---- the harvest record ------------------------------------------------------------------------
const HDIR = join(ROOT, "harvest.zettel");
zettel(["init", HDIR]);
const APPEND_OUT = zettel(["append", HDIR, "The argument begins here."]);
const HANDLES_OUT = zettel(["read", HDIR, "--handles"]);
const HBLOCK = BLOCK_ROW.exec(HANDLES_OUT)![1]!;
const IMAGE_OUT = zettel(["image", HDIR, IMAGE, "Harvest diagram"]);
const HIMAGE = /\bblock=(\S+)/.exec(IMAGE_OUT)![1]!;
const COMMENT_OUT = zettel(["comment", HDIR, HBLOCK, "Is this the strongest form?"]);
const HTHREAD = / thread (\S+)/.exec(COMMENT_OUT)![1]!;
const REPLY_OUT = zettel(["reply", HDIR, HTHREAD, "Beat one: zebras.\n---\nBeat two: narwhals."]);
const THREAD_OUT = zettel(["read", HDIR, "--thread", HTHREAD]);
const HREPLY = [...THREAD_OUT.matchAll(/reply=(\S+)/g)].map((m) => m[1]!).at(-1)!;
const COMMENTS_OUT = zettel(["read", HDIR, "--comments"]);
const SINCE_OUT = zettel(["read", HDIR, "--since", "0"]);
const FIND_OUT = zettel(["find", HDIR, "narwhals"]);
const FIND_JSON_OUT = zettel(["find", HDIR, "narwhals", "--json"]);
// The three mutating doors go last: each one prints a handle, and each one changes the record.
const REACT_OUT = zettel(["react", HDIR, HREPLY, "\u{1F44D}"]);
// Bare, deliberately: the harvest must lean on the grammar as little as it can, so that a
// regression in label-stripping reds the CELLS it belongs to rather than killing this file's
// setup and reporting one uninformative failure for the whole matrix.
const RESOLVE_OUT = zettel(["resolve", HDIR, HREPLY]);
const RETRACT_OUT = zettel(["retract", HDIR, HREPLY]);

// ---- the wake-file record: `watch --next --json`'s `thread` field, via the same function --------
// Two threads, deliberately (the same reason test/handles.test.ts gives): with one thread in the
// record, "the wake file's thread" and "the only thread there is" are indistinguishable. Both are
// opened with empty text so `comment` writes only the thread-creation txn; the `reply` that
// follows is then the only new file, which makes the wake file deterministic rather than a race.
const WDIR = join(ROOT, "wake.zettel");
zettel(["init", WDIR]);
zettel(["append", WDIR, "Anchor one."]);
zettel(["append", WDIR, "Anchor two."]);
const WBLOCKS = [...zettel(["read", WDIR, "--handles"]).matchAll(/^(\d+\.[A-Za-z0-9_-]+) +\S/gmu)].map((m) => m[1]!);
zettel(["comment", WDIR, WBLOCKS.at(-2)!, ""]);
const WTHREAD = / thread (\S+)/.exec(zettel(["comment", WDIR, WBLOCKS.at(-1)!, ""]))![1]!;
const BEFORE_WAKE = new Set(readdirSync(join(WDIR, "txns")));
zettel(["reply", WDIR, WTHREAD, "Opening the second thread."]);
const WAKE_FILE = readdirSync(join(WDIR, "txns")).find((f) => !BEFORE_WAKE.has(f) && f.endsWith(".json"))!;
const ANSWER_OUT = zettel(["answer", WDIR, WAKE_FILE, "answered via the wake file"]);

const DOORS: readonly Door[] = [
  { label: "read --handles", pieces: HANDLES_OUT.split(/\s+/u), prints: { block: HBLOCK } },
  { label: "append", pieces: APPEND_OUT.split(/\s+/u), prints: { block: HBLOCK } },
  { label: "image", pieces: IMAGE_OUT.split(/\s+/u), prints: { block: HIMAGE } },
  { label: "comment", pieces: COMMENT_OUT.split(/\s+/u), prints: { block: HBLOCK, thread: HTHREAD } },
  { label: "reply", pieces: REPLY_OUT.split(/\s+/u), prints: { thread: HTHREAD } },
  { label: "read --comments", pieces: COMMENTS_OUT.split(/\s+/u), prints: { thread: HTHREAD, reply: HREPLY } },
  { label: "read --thread", pieces: THREAD_OUT.split(/\s+/u), prints: { thread: HTHREAD, reply: HREPLY } },
  { label: "read --since", pieces: SINCE_OUT.split(/\s+/u), prints: { block: HBLOCK, thread: HTHREAD, reply: HREPLY } },
  // Task 5's change is load-bearing HERE: `find` must print the handle of the BEAT that matched.
  // If it regressed to the owning thread's handle, HREPLY would not appear in its output at all
  // and the provenance test below would go red before any cell ran.
  { label: "find", pieces: FIND_OUT.split(/\s+/u), prints: { reply: HREPLY } },
  { label: "find --json", pieces: jsonStrings(FIND_JSON_OUT), prints: { reply: HREPLY } },
  { label: "react", pieces: REACT_OUT.split(/\s+/u), prints: { reply: HREPLY } },
  { label: "resolve", pieces: RESOLVE_OUT.split(/\s+/u), prints: { thread: HTHREAD, reply: HREPLY } },
  { label: "retract", pieces: RETRACT_OUT.split(/\s+/u), prints: { thread: HTHREAD, reply: HREPLY } },
  // The `watch --next --json` substitution, harvested from a real run — see the header.
  { label: "answer <wake-file>", pieces: ANSWER_OUT.split(/\s+/u), prints: { thread: WTHREAD } },
];

/** grain → spelling → the doors that printed it. */
const FORMS: Readonly<Record<Grain, ReadonlyMap<string, readonly string[]>>> = (() => {
  const acc: Record<Grain, Map<string, string[]>> = { block: new Map(), thread: new Map(), reply: new Map() };
  for (const door of DOORS) {
    for (const grain of GRAINS) {
      const handle = door.prints[grain];
      if (handle === undefined) continue;
      for (const spelling of spellingsIn(door.pieces, handle)) {
        const doors = acc[grain].get(spelling) ?? [];
        if (!doors.includes(door.label)) doors.push(door.label);
        acc[grain].set(spelling, doors);
      }
    }
  }
  return acc;
})();

// ---- the grammar table, one row per handle-taking slot -----------------------------------------
type Outcome = "act" | "refuse";
interface Slot {
  readonly verb: string;
  readonly label: string;
  /** The door name the refusal prints — src/handles.ts's `door`, asserted verbatim. */
  readonly door: string;
  readonly argv: (f: Fixture, handle: string) => readonly string[];
  readonly accepts: Readonly<Record<Grain, Outcome>>;
  /** For an accepting cell: what must be true of the RECORD (or the reading printed) afterwards. */
  readonly acted: (f: Fixture, grain: Grain, r: SpawnSyncReturns<string>) => boolean;
  /**
   * THE FOUR NATURAL-COUNTERPART CELLS (R9). Where a clause is declared it must appear IN FULL;
   * where none is declared the refusal must carry NO sibling clause at all. That two-way gate is
   * what makes src/handles.ts's prose rule ("do not add a fifth entry without a fifth row in the
   * spec table first") enforced rather than merely written down: a fifth entry reds the cell it
   * lands on, and a deleted entry reds the cell it was promised to.
   */
  readonly sibling?: Readonly<Partial<Record<Grain, (dir: string, handle: string) => string>>>;
}

const takesOf = (slot: Slot): string =>
  GRAINS.filter((g) => slot.accepts[g] === "act").map((g) => GRAIN_NAME[g]).join(" or ");

// The retraction tag on the thread's ANCHOR line — the trailing `“` is what makes it match the
// head line ONLY, never a retracted reply's line.
const THREAD_RETRACTED = /\[retracted by [^\]]*\] “/;
const retractionView = (f: Fixture): string => zettel(["read", f.dir, "--comments", "--show-deleted"]);

/**
 * THE LAW, at the named target: the THREAD stays live, the beat whose handle was pasted is gone,
 * and its nearest neighbour is untouched. `/\[retracted by julian\]/` over the whole rendering
 * says only "something was retracted" — it cannot tell the named beat from its sibling.
 */
const onlyThatBeatRetracted = (f: Fixture): boolean => {
  const out = retractionView(f);
  const lines = out.split("\n");
  const target = lines.find((l) => l.includes(`reply=${f.reply}`));
  const sibling = lines.find((l) => l.includes(`reply=${f.sibling}`));
  return !THREAD_RETRACTED.test(out) &&
    target !== undefined && /\[retracted by julian\]/.test(target) &&
    sibling !== undefined && !/\[retracted/.test(sibling);
};

const SLOTS: readonly Slot[] = [
  {
    // `mark` addresses the MARKER, which only a block has -- a thread or a reply has no marker to
    // carry state, so both refuse rather than being coerced into one.
    verb: "mark", label: "mark --set", door: "mark",
    argv: (f, h) => ["mark", f.dir, h, "--set", "checked"],
    accepts: { block: "act", thread: "refuse", reply: "refuse" },
    acted: (_f, _g, r) => /^set checked = true/.test(r.stdout),
  },
  {
    verb: "read", label: "read --block", door: "read --block",
    argv: (f, h) => ["read", f.dir, "--block", h],
    accepts: { block: "act", thread: "refuse", reply: "refuse" },
    // A reader writes nothing, so the only state it can be held to is the reading it printed:
    // ONE row, the one asked for. The line COUNT is the load-bearing half — "contains the handle
    // and the text" is satisfied by a whole-document listing, so a widening of `--block` into
    // "print every block" would pass without it.
    acted: (f, _g, r) => {
      const lines = r.stdout.split("\n").filter((l) => l.length > 0);
      return lines.length === 1 && new RegExp(`^${esc(f.block)} +The argument begins here\\.$`, "u").test(lines[0]!);
    },
    sibling: {
      thread: (dir, h) => `Try 'zettel read ${dir} --thread ${h}' instead.`,
      reply: (dir, h) => `Try 'zettel read ${dir} --thread ${h}' instead.`,
    },
  },
  {
    verb: "read", label: "read --thread", door: "read --thread",
    argv: (f, h) => ["read", f.dir, "--thread", h],
    accepts: { block: "refuse", thread: "act", reply: "act" },
    // R5: a reply handle is a COURTESY here, announced on stderr — and stdout, which IS the
    // document, must stay byte-identical to the same read given the thread handle. Equality
    // against the thread-handle reading is the only assertion that can prove the announcement
    // did not leak into the reading; a `.includes()` would accept a polluted stdout.
    acted: (f, grain, r) =>
      r.stdout === zettel(["read", f.dir, "--thread", f.thread]) &&
      r.stdout.includes(`thread=${f.thread}`) &&
      (grain === "reply" ? /is a courtesy/.test(r.stderr) : !/is a courtesy/.test(r.stderr)),
    sibling: { block: (dir, h) => `Try 'zettel read ${dir} --block ${h}' instead.` },
  },
  {
    verb: "append", label: "append --before", door: "append --before",
    argv: (f, h) => ["append", "--before", h, f.dir, "Inserted before."],
    accepts: { block: "act", thread: "refuse", reply: "refuse" },
    // ORDER, not mere presence: `--before` and `--after` differ solely in where the new block
    // lands, so "the text is somewhere in the document" is a claim `--before` satisfies while
    // behaving as `--after`. The new row must sit IMMEDIATELY before the block it named.
    acted: (f) => {
      const rows = handleRows(f.dir);
      const at = rowOfBlock(rows, f.block);
      const inserted = rows.findIndex((l) => l.includes("Inserted before."));
      return at >= 0 && inserted >= 0 && inserted === at - 1;
    },
  },
  {
    verb: "append", label: "append --after", door: "append --after",
    argv: (f, h) => ["append", "--after", h, f.dir, "Inserted after."],
    accepts: { block: "act", thread: "refuse", reply: "refuse" },
    acted: (f) => {
      const rows = handleRows(f.dir);
      const at = rowOfBlock(rows, f.block);
      const inserted = rows.findIndex((l) => l.includes("Inserted after."));
      return at >= 0 && inserted >= 0 && inserted === at + 1;
    },
  },
  {
    verb: "image", label: "image --before", door: "image --before",
    argv: (f, h) => ["image", "--before", h, f.dir, IMAGE, "Grammar image before."],
    accepts: { block: "act", thread: "refuse", reply: "refuse" },
    acted: (f) => {
      const markdown = zettel(["read", f.dir, "--markdown"]);
      const inserted = markdown.indexOf("Grammar image before.");
      const at = markdown.indexOf("The argument begins here.");
      return inserted >= 0 && at >= 0 && inserted < at;
    },
  },
  {
    verb: "image", label: "image --after", door: "image --after",
    argv: (f, h) => ["image", "--after", h, f.dir, IMAGE, "Grammar image after."],
    accepts: { block: "act", thread: "refuse", reply: "refuse" },
    acted: (f) => {
      const markdown = zettel(["read", f.dir, "--markdown"]);
      const inserted = markdown.indexOf("Grammar image after.");
      const at = markdown.indexOf("The argument begins here.");
      return inserted >= 0 && at >= 0 && inserted > at;
    },
  },
  {
    verb: "comment", label: "comment", door: "comment",
    argv: (f, h) => ["comment", f.dir, h, "a new thread"],
    accepts: { block: "act", thread: "refuse", reply: "refuse" },
    // WHICH block: a count of threads passes if the thread was anchored to the birth block. The
    // new thread's own line must carry the anchor TEXT of the block whose handle was pasted.
    acted: (f, _g, r) => {
      const opened = / thread (\S+)/.exec(r.stdout)?.[1];
      if (opened === undefined) return false;
      const line = zettel(["read", f.dir, "--comments"]).split("\n").find((l) => l.includes(`thread=${opened}`));
      return line !== undefined && line.includes("“The argument begins here.”");
    },
  },
  {
    verb: "revise", label: "revise", door: "revise",
    argv: (f, h) => ["revise", f.dir, h, "The argument is revised."],
    accepts: { block: "act", thread: "refuse", reply: "refuse" },
    // WHICH block: `revise` keeps the block's handle, so the revised text must be readable AT
    // that handle — a revision that landed on the birth block would leave this row untouched.
    acted: (f) => {
      const rows = handleRows(f.dir);
      const at = rowOfBlock(rows, f.block);
      return at >= 0 && rows[at]!.includes("The argument is revised.") &&
        !zettel(["read", f.dir]).includes("The argument begins here.");
    },
  },
  {
    verb: "remove", label: "remove", door: "remove",
    argv: (f, h) => ["remove", f.dir, h],
    accepts: { block: "act", thread: "refuse", reply: "refuse" },
    acted: (f) => !zettel(["read", f.dir, "--handles"]).includes(f.block),
  },
  {
    verb: "reply", label: "reply", door: "reply",
    argv: (f, h) => ["reply", f.dir, h, "a new beat"],
    accepts: { block: "refuse", thread: "act", reply: "act" },
    acted: (f) => zettel(["read", f.dir, "--thread", f.thread]).includes("a new beat"),
  },
  {
    verb: "answer", label: "answer", door: "answer",
    argv: (f, h) => ["answer", f.dir, h, "an answer"],
    accepts: { block: "refuse", thread: "act", reply: "act" },
    acted: (f) => zettel(["read", f.dir, "--thread", f.thread]).includes("an answer"),
  },
  {
    verb: "resolve", label: "resolve", door: "resolve",
    argv: (f, h) => ["resolve", f.dir, h],
    accepts: { block: "refuse", thread: "act", reply: "act" },
    acted: (f) => zettel(["read", f.dir, "--comments"]).includes("[resolved]"),
  },
  {
    verb: "react", label: "react (3-arg)", door: "react",
    argv: (f, h) => ["react", f.dir, h, "\u{1F44D}"],
    accepts: { block: "refuse", thread: "act", reply: "act" },
    // THE GRAIN GOVERNS, asserted on the TARGET's own line. Both renderings carry the chip —
    // `● “…”  thread=…  👍1` and `julian: Beat two…  👍1   reply=…` — so a whole-output
    // `.includes("👍1")` stays green if a reply handle silently reacted on the owning THREAD.
    // That is the same widening class `retract (1-arg)` forbids, one verb over.
    acted: (f, grain) => chipOnTarget(f, grain, "\u{1F44D}1"),
  },
  {
    verb: "react", label: "react (4-arg target slot)", door: "react",
    argv: (f, h) => ["react", f.dir, f.thread, h, "\u{1F3AF}"],
    accepts: { block: "refuse", thread: "act", reply: "act" },
    acted: (f, grain) => chipOnTarget(f, grain, "\u{1F3AF}1"),
  },
  {
    verb: "retract", label: "retract (1-arg)", door: "retract",
    argv: (f, h) => ["retract", f.dir, h],
    accepts: { block: "refuse", thread: "act", reply: "act" },
    // THE LAW, asserted on state: a reply handle leaves the THREAD live. An exit-code assertion
    // here would pass on exactly the silent widening the law forbids.
    acted: (f, grain) => (grain === "reply" ? onlyThatBeatRetracted(f) : THREAD_RETRACTED.test(retractionView(f))),
    sibling: { block: (dir, h) => `Try 'zettel remove ${dir} ${h}' instead.` },
  },
  {
    verb: "retract", label: "retract (2nd slot)", door: "retract",
    argv: (f, h) => ["retract", f.dir, f.thread, h],
    accepts: { block: "refuse", thread: "refuse", reply: "act" },
    acted: (f) => onlyThatBeatRetracted(f),
    // Both retract slots resolve under the door name "retract", so the BLOCK cell of this slot
    // inherits the same pointer the one-argument slot gets. Declared, not discovered by surprise.
    sibling: { block: (dir, h) => `Try 'zettel remove ${dir} ${h}' instead.` },
  },
  {
    // `rule` addresses a BLOCK -- the option, a list-item -- never a thread or a reply, which
    // have no marker of their own to carry the two-hop parent chain `rule` resolves. Its BLOCK
    // cell runs against `f.option` (see the Fixture doc comment), not `f.block`: `f.block` is a
    // plain top-level paragraph, and `rule` refuses one of those every time regardless of grain
    // (requireQuestionParent — a separate, business-level refusal this matrix does not probe;
    // question-rule.test.ts covers it).
    verb: "rule", label: "rule", door: "rule",
    argv: (f, h) => ["rule", f.dir, h],
    accepts: { block: "act", thread: "refuse", reply: "refuse" },
    acted: (f, _g, r) =>
      /^ruled /.test(r.stdout) && zettel(["read", f.dir, "--block", f.option(), "--marks"]).includes("chosen"),
  },
];

// See the Fixture doc comment on `option`: `rule`'s BLOCK cell is the one place in this matrix
// where the shared `f.block` (a plain paragraph) is never the right target, because `rule`
// refuses anything that is not a live option of a live question. Every other slot/grain pair is
// unaffected — this substitutes ONLY for `rule` × block.
const bareFor = (slot: Slot, f: Fixture, grain: Grain): string =>
  slot.verb === "rule" && grain === "block" ? f.option() : handleOf(f, grain);

// ---- structural tests ---------------------------------------------------------------------------

test("every slot in the table names a verb the dispatcher knows", () => {
  for (const slot of SLOTS) assert.ok(slot.verb in VERBS, `${slot.verb} is not a verb`);
});

// COVERAGE BY CONSTRUCTION: a handle-taking verb added without a grammar row fails HERE, rather
// than being skipped in a silence nobody reads. The population is derived from each verb's own
// `usage` string — the same text the dispatcher's help is generated from — so a new verb that
// declares a handle argument is in scope the moment it is documented.
//
// `usage` only, never `prose`: prose mentions handles in passing ("handles are printed by …"),
// which would sweep in verbs that PRINT handles rather than TAKE them — `find` and `watch` above
// all, whose job in this gate is to be a SOURCE of forms, not a slot.
//
// Today this selects exactly: append, image, read, comment, revise, remove, reply, answer,
// react, resolve, retract, rule. Everything else in VERBS (init, bootstrap, edit, find, seat,
// watch, stat) declares no handle argument.
const TAKES_A_HANDLE = /<[^>]*handle[^>]*>|\[[^\]]*handle[^\]]*\]|<thread>|<target>|\[reply\]|--block <|--thread </i;

test("the grammar table covers exactly the handle-taking verbs the help declares", () => {
  const handleTaking = Object.entries(VERBS)
    .filter(([, help]) => TAKES_A_HANDLE.test(help.usage))
    .map(([verb]) => verb)
    .sort();
  assert.ok(
    handleTaking.length >= 10,
    `the population collapsed to ${handleTaking.length} (${handleTaking.join(", ")}) — the regex stopped matching`,
  );
  const covered = [...new Set(SLOTS.map((s) => s.verb))].sort();
  assert.deepEqual(
    handleTaking,
    covered,
    "every verb whose usage declares a handle needs a row, and every row needs a verb that declares one",
  );
});

test("every printing door contributed a form, for every grain it claims to print", () => {
  for (const door of DOORS) {
    for (const grain of GRAINS) {
      const handle = door.prints[grain];
      if (handle === undefined) continue;
      assert.ok(
        spellingsIn(door.pieces, handle).length > 0,
        `'${door.label}' printed no ${grain} handle (${handle}) at all — the harvest lost a door`,
      );
    }
  }
});

test("every grain was harvested in more than one spelling, one of them bare", () => {
  for (const grain of GRAINS) {
    const forms = [...FORMS[grain].keys()];
    assert.ok(forms.includes(PLACEHOLDER), `no door printed a BARE ${grain} handle: ${forms.join(" | ")}`);
    assert.ok(forms.length >= 2, `the ${grain} grain collapsed to one spelling (${forms.join(" | ")})`);
  }
});

// THE `watch` SUBSTITUTION, PROVEN RATHER THAN ASSERTED BY NARRATIVE. `printWake` fills the JSON
// `thread` field from `wakeContextFromFile(dir, file, doc).thread`; `cmdAnswer` calls the same
// function on the same wake file and prints its result. That printed string must be the very
// handle `read --comments` offers for pasting.
test("the thread handle the wake-file door prints is the one read --comments prints", () => {
  const printed = / in (\S+)/.exec(ANSWER_OUT)?.[1];
  assert.ok(printed, `the wake-file answer printed no thread handle: ${ANSWER_OUT}`);
  assert.ok(
    zettel(["read", WDIR, "--comments"]).includes(`thread=${printed}`),
    "watch's `thread` field form is not a handle read --comments prints",
  );
  assert.equal(printed, WTHREAD, "and it is the thread the wake file names, not the record's other one");
  assert.ok(
    zettel(["read", WDIR, "--thread", printed!]).includes("answered via the wake file"),
    "the answer landed in the thread that handle names",
  );
});

// ---- the matrix ---------------------------------------------------------------------------------

for (const slot of SLOTS) {
  for (const grain of GRAINS) {
    test(`${slot.label} × ${grain} handle`, () => {
      const spellings = [...FORMS[grain].entries()];
      assert.ok(spellings.length > 0, `no printed form was harvested for the ${grain} grain`);

      for (const [spelling, doors] of spellings) {
        // Every spelling runs against its OWN fresh record: `retract`, `remove`, `revise` and
        // friends mutate, and a shared fixture would let one spelling decide the next one's answer.
        const f = fixture();
        const bare = bareFor(slot, f, grain);
        const handle = spelling.split(PLACEHOLDER).join(bare);
        const where = `${slot.label} × ${spelling} (printed by ${doors.join(", ")})`;
        const r = run(slot.argv(f, handle));

        if (slot.accepts[grain] === "act") {
          assert.equal(r.status, 0, `${where}: refused a printed form — ${r.stderr}`);
          assert.ok(slot.acted(f, grain, r), `${where}: reported success without acting at the ${grain} grain`);
          continue;
        }

        assert.notEqual(r.status, 0, `${where}: accepted a ${grain} handle it must refuse`);
        // THE FULL grain-generic sentence, verbatim. Asserting only "the message mentions the
        // grain" would pass on a message that named the wrong door, or dropped the door entirely.
        const sentence = `${slot.door}: ${bare} names a ${GRAIN_NAME[grain]}, and ${slot.door} takes a ${takesOf(slot)}.`;
        assert.ok(r.stderr.includes(sentence), `${where}: expected\n  ${sentence}\ngot\n  ${r.stderr}`);
        assert.doesNotMatch(r.stderr, /parsePositionId/, `${where}: the parser's vocabulary must never reach a user`);

        const clause = slot.sibling?.[grain];
        if (clause === undefined) {
          assert.doesNotMatch(r.stderr, /Try 'zettel/, `${where}: a sibling pointer on a cell the spec table does not name`);
        } else {
          // ". " — the JOIN, not just the clause. Asserting the sentence and the clause with two
          // independent `.includes()` calls cannot see what sits between them, and what sat there
          // was a bare space: "…prints one for every block Try 'zettel read … --thread …'
          // instead." One run-on sentence, invisible to a gate that only asks whether both halves
          // are present.
          assert.ok(
            r.stderr.includes(`. ${clause(f.dir, bare)}`),
            `${where}: expected the sibling clause, preceded by a full stop\n  . ${clause(f.dir, bare)}\ngot\n  ${r.stderr}`,
          );
        }
      }
    });
  }
}
