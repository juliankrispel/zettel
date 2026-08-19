import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { serializePositionId, type PositionId } from "@zettel/model";
import { Client } from "../../collab-proto/src/client-core.ts";
import { readDir, writeTxn } from "../src/doc-io.ts";
import { bodyReadings } from "../src/reading.ts";

// Task 9: the per-verb mutation table's instrument. Every migrated write path (this slice
// migrated `append/markdown`, `append/blocks`, `revise/flags`, `revise/batch` onto the canonical
// builder(s) — see docs/superpowers/audits/2026-08-15-builder-refusal-table.md) must refuse a
// vocabulary/addressing violation THROUGH the builder, never through a private branch the verb
// kept for itself. This file is a liveness gate: green today, and — per the audit's mutation
// round — every row here reddens when its builder's refusal is silenced. That mutation is not
// re-applied by CI; it was applied once by hand, all four rows were confirmed to redden, and the
// mutation was reverted. See the audit doc for the exact mutation and its results.
//
// Task 4 (structured-writes slice two) joined `reply`, `answer`, `comment` to this table. Their
// choke point is `validateReplyBlocks` (packages/marginalia/src/comments.ts:404-451), reached
// through `Client.replyMarkdown`/`replyBlocks` (tools/collab-proto/src/client-core.ts) from all
// three CLI doors. Mutation: `if (!REPLY_BLOCK_KIND_SET.has(kind))` at comments.ts:410 (1 match
// for that exact anchor, confirmed by `grep -c` before editing) rewritten to
// `if (false && !REPLY_BLOCK_KIND_SET.has(kind))`, silencing the "unsupported kind" refusal.
// Observed red-set: exactly `reply`, `answer`, `comment` — `pass 4 / fail 3` (all four slice-one
// rows stayed green; nothing else moved). Restored with `git checkout --
// packages/marginalia/src/comments.ts`, diffed byte-identical to HEAD afterward.
//
// That mutation round almost lied: this worktree's `node_modules` (root, tools/zettel-cli,
// tools/collab-proto, packages/marginalia — whole-directory symlinks, not the usual per-package
// `@zettel/*` mirror) pointed at the PRIMARY checkout, so the first two mutation attempts edited
// this worktree's comments.ts and saw the CLI keep refusing with the exact unmutated message —
// the primary's copy, unaffected, was what actually ran. Fixed by converting
// tools/zettel-cli/node_modules, tools/collab-proto/node_modules, and
// packages/marginalia/node_modules from whole-directory symlinks into real directories holding
// per-package `@zettel/*` links into THIS worktree (root node_modules left alone: it holds no
// `@zettel` entries, so third-party sharing with the primary is harmless). Verified with
// `realpath` landing inside the worktree before trusting the red-set above. See
// AGENTS.md § "Worktrees And Branches" and the `worktree-stale-node-modules` memory — this
// instance is a new variant (whole-dir symlinks, not missing per-package links) worth flagging
// for tasks 5-12, which will hit the same trap the moment they mutate another package.
//
// Task 5 (structured-writes slice two) joined `resolve`, `react`, `retract`, `rule` to this
// table — but all four rows land on a DOOR-side choke, never a builder, and each row's comment
// says so rather than pretending otherwise:
//
//   - `resolve` / `react`: `requireHandle`'s wrong-grain refusal (handles.ts:94-115) — resolve
//     and react both take THREAD or REPLY, never a BLOCK. Addressing is DOOR policy: the
//     slice-two spec's own per-verb table lists `requireHandle` under "stays at the door" for
//     both rows (docs/superpowers/specs/2026-08-19-structured-writes-slice-two-design.md,
//     "## 3 · The per-verb table" — resolve's row: "choke point(s): none ... choke point for
//     addressing is requireHandle"; react's row: "addressing choke = requireHandle ×2 + the
//     cross-thread refusal"), consistent with the grain law the one-handle-grammar spec sets
//     once for every door (docs/superpowers/specs/2026-08-11-one-handle-grammar-design.md,
//     "## The refusal/courtesy table — decided once" — that document has no numbered sections).
//     The row still belongs here because it proves the same shape of claim the builder rows
//     prove — ONE shared choke, not a private per-verb re-implementation of "wrong grain."
//     react's OTHER refusal — the four-argument form's cross-thread check (index.ts:1178-1187,
//     "not a target in <thread>") — is also door-side, hand-written after `requireHandle`
//     already accepted both handles, and gets no row of its own for the same reason.
//   - `retract`: the brief's original target was `replyBlockRange`'s not-found throw
//     (packages/marginalia/src/comments.ts:629), reached (in theory) by a continuation block's
//     marker id. Empirically that choke is UNREACHABLE through this CLI: `readReplies` never
//     hands a continuation marker's id out as any `Reply.handle` (comments.ts:1112-1113 —
//     "continuation blocks join with a '\n' and contribute no separate handle"), so
//     `resolveHandle` (handles.ts:61-70) returns `null` for it and `requireHandle`'s own
//     no-such-handle branch (handles.ts:88-93) refuses FIRST. Confirmed by hand: `retract <dir>
//     <thread> <continuation-marker-id>` prints `retract: no REPLY ... in this record`, and
//     never reaches comments.ts:629. So the row targets the choke retract actually hits —
//     `requireHandle`'s shared no-such-handle branch — not the hoped-for builder line. This is
//     the same *class* of finding as `rule`'s, below: a plausible-looking choke that a fresh
//     read of the source suggests, which the CLI's own door surface turns out to make
//     unconstructible.
//   - `rule`: targets `requireQuestionParent`'s "no structure" refusal (index.ts:122-129), per
//     Task 3's mini-census (task-3-report.md § Step 1): `buildQuestionRuling`'s own three
//     refusals (comments.ts:280/285/293 — "not in the same document slot" / "was removed" /
//     "was never seen") are reached only through a cross-slot (table-cell) path or genuine
//     cross-replica staleness, neither constructible by this harness's sequential `CliStep`
//     model — a known, already-explained gap, not something this task re-discovers.
//
// Task 5's mutation round (each applied alone, restored with `git checkout --` before the next,
// diffed byte-identical to the primary checkout afterward — full evidence in
// .superpowers/sdd/2026-08-19-structured-writes-slice-two/task-5-report.md):
//
//   - `handles.ts:88` (`if (found === null) { throw ... }` -> `if (false && found === null)`)
//     — predicted {retract} (the only row passing an unresolvable handle; the other 10 all use
//     valid handles that fail a later check), observed {retract} exactly (pass 10 / fail 1).
//   - `comments.ts:629` (`replyBlockRange`'s continuation-id not-found throw, guarded with
//     `if (false && ...)`) — predicted {} (empty: the `retract` disposition above already
//     establishes this line is unreachable through the door for every row in the table),
//     observed {} exactly (pass 11 / fail 0) — confirms the disposition rather than contradicting
//     it; a direct (door-bypassing) call to `buildRetractReply` proved the mutation was live.
//   - `index.ts:124` (`requireQuestionParent`'s `noStructure` throw, guarded with `if (false)`)
//     — predicted {rule} (the only row calling `requireQuestionParent`), observed {rule} exactly
//     (pass 10 / fail 1).
//   - **Fix round 1** — `handles.ts:94` (`if (opts.accept.includes(found.kind)) return found;`
//     -> `if (true) return found;`), the grain-mismatch throw `resolve`/`react`'s OWN rows
//     actually name as their choke, never mutated in the original round (only handles.ts:88's
//     *sibling* branch had been silenced, which cannot touch a wrong-grain call) — predicted
//     {resolve, react} (the only two rows constructing a wrong-grain call against
//     `requireHandle`), observed {resolve, react} exactly (pass 9 / fail 2). Liveness: pre-mutation
//     `resolve <dir> <block-handle>` refuses; post-mutation it succeeds (`resolved ... as julian`,
//     exit 0) — the addressing check is bypassed entirely, not merely re-worded.
//
// Task 6 (structured-writes slice two) joined `image` and `revise/legacy` to this table, both
// against `refuseTables` (client-core.ts:48-57) — the SAME choke slice one's `append/markdown`
// row already covers, reached through two more doors rather than a private branch of either
// verb's own. `image`'s row needed a live check first: `cmdImage` (image.ts:17-34) builds a
// FIXED `![alt](path)` wrapper and hands it to `cmdAppend` with `door: "image"` — the practical
// question was whether `alt` (free CLI text) can ever make the generated markdown contain a
// line that is itself a GFM table delimiter. It can: this harness calls `execFileSync` with an
// argv array (no shell in between), so a single alt argument can carry a real newline, and
// `text(1)` (`rest.slice(1).join(" ")` in index.ts) passes it through unmangled. An alt of
// `"caption\n|---|---|\nmore"` makes the wrapper's second line an exact delimiter match, and
// `refuseTables` scans every line, not just the first — so the row is real, not a Task-5-style
// door-side disposition. `revise/legacy` was the straightforward one: the whole-block form
// (`cmdRevise`, index.ts:556-593) reparses its replacement text as markdown through
// `Client.replaceBlockMarkdown` (client-core.ts:947-961), which calls the identical
// `refuseTables`.
//
// Task 6's mutation round (`client-core.ts:49`, `if (markdown.split("\n").some(...))` ->
// `if (false && markdown.split("\n").some(...))`, 1 match for that anchor confirmed by `grep -n`
// before editing) — predicted {append/markdown, image, revise/legacy} (the three rows whose
// `run()` reaches `refuseTables`; every other row uses a different choke), observed exactly that
// set (pass 10 / fail 3). Liveness: pre-mutation `image <dir> <png> "caption\n|---|---|\nmore"`
// refuses with the table message, exit 1, no assets/ directory created; post-mutation the same
// invocation succeeds (`appended 1 block ... asset=assets/<hash>.png`, exit 0). Restored with
// `git checkout -- tools/collab-proto/src/client-core.ts`; `git status`/`git diff --stat` after
// showed only this test file modified.

// Task 8 (structured-writes slice two) joined `init` to this table -- the slice's one genuine
// CODE MOVE (Class C, spec 9 Q3 ruling), not a door pointed at an existing builder: `init.ts`'s
// hand-rolled `client.edit(cb, "init", 0)` call became `client.birth("init", 0)`, a new method on
// `Client` (client-core.ts) that is `edit`'s body with the one-marker transaction baked in. Row's
// choke is DOOR-side, same disposition as Task 5/6's rows -- the birth op itself
// (`spliceAt(doc, 0, 0, [marker(id, "paragraph")])`) refuses nothing; there is no vocabulary or
// addressing check to fail against an empty doc at offset 0. `init`'s only refusals live in
// `recordDirName` (shelf.ts) -- the door's own record-naming policy, decided before a `Client` is
// even constructed. This row targets the wrong-suffix (case-variant) branch (shelf.ts:98-106):
// `Foo.ZETTEL` passes every check on the RESULT (non-empty, no leading dot, case-insensitively
// ends in `.zettel`) while being a different string from `foo.zettel` to the case-sensitive
// `endsWith` `scan()` uses to find records later -- refusing is the only way to never construct
// that ambiguity. Byte-identity of the move itself is `char-init.test.ts`'s job (4/4 replay,
// unaffected by the swap since `Client.edit` already delegated straight to `commit` -- `birth`
// calling `commit` directly produces the identical envelope). The replay comparison strips
// `meta.time` for every verb, so it does not by itself pin the spec's literal `meta.time: 0`
// claim; that pin is asserted separately, raw off disk pre-normalization, by the same file's
// "init's birth txn claims the literal time 0" test.
//
// Task 8's mutation round (`shelf.ts:98`, `if (!base.endsWith(RECORD_SUFFIX) && ...)` ->
// `if (false && !base.endsWith(RECORD_SUFFIX) && ...)`, 1 match for that anchor confirmed by
// `grep -c` before editing) -- predicted {init} alone (the only row in this table that reaches
// `recordDirName` at all; every other row seeds its fixture through `init()`'s success path and
// never re-exercises init's own naming refusal), observed {init} exactly (pass 16 / fail 1).
// Liveness: pre-mutation `init <dir>/Foo.ZETTEL` refuses with the "ends in '.zettel' exactly"
// message, exit 1, no directory created; post-mutation the same invocation succeeds (creates
// `Foo.ZETTEL/` verbatim, `zettel init ...` receipt, exit 0) -- the naming guard is bypassed
// entirely. Restored with `git checkout -- tools/zettel-cli/src/shelf.ts`; `git diff --stat`
// after showed only this test file modified.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const seat = (s: string) => ({ ...process.env, ZETTEL_AGENT: s });

const cli = (args: readonly string[], opts: { input?: string } = {}) =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    env: seat("julian"), stdio: "pipe", ...(opts.input === undefined ? {} : { input: opts.input }),
  });

const init = (): string => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-builder-refuser-")), "record.zettel");
  cli(["init", dir]);
  return dir;
};

const rows = (dir: string): Array<Record<string, string>> =>
  cli(["read", dir, "--handles", "--json"]).toString().trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

const seededBlock = (dir: string, text: string): { handle: string; reading: string } => {
  cli(["append", dir, text]);
  const row = rows(dir).find((r) => r["text"] === text);
  assert.ok(row, `seeded block '${text}' has no reading in ${dir}`);
  return { handle: row!["handle"]!, reading: row!["reading"]! };
};

// Seed a block, open a thread on it with a plain comment, and return the thread handle by
// scraping `read --comments` — the same `thread=<handle>` token the characterization harness's
// $THREAD substitution reads (test/characterization-harness.ts).
const seedThread = (dir: string): string => {
  const { handle } = seededBlock(dir, "seed for a thread");
  cli(["comment", dir, handle, "opening comment"]);
  const out = cli(["read", dir, "--comments"]).toString();
  const m = /\bthread=(\S+)/.exec(out);
  assert.ok(m, `seedThread: no thread= handle in 'read --comments' output for ${dir}`);
  return m![1]!;
};

// Post a two-paragraph reply (one `reply` marker, one `paragraph`/continuation marker — no `---`
// beat separator, which mints a SECOND reply instead) and return the CONTINUATION marker's own
// handle, labelled the same way every other handle is (serializePositionId) — a shape `read`
// itself never emits: `readReplies` folds a continuation marker into the reply's `text` and
// hands out no separate `Reply.handle` for it (comments.ts:1112-1113). Reads the just-written
// txn file directly because there is no reading surface that prints this id.
const continuationHandle = (dir: string, thread: string): string => {
  cli(["reply", dir, thread, "para one\n\npara two"]);
  const files = readdirSync(join(dir, "txns")).sort();
  const file = files.at(-1);
  assert.ok(file, `continuationHandle: no txn files in ${dir}`);
  const env = JSON.parse(readFileSync(join(dir, "txns", file!), "utf8"));
  const content: Array<{ kind: string; markerType?: string; id?: PositionId }> = env.ops[0].insert.content;
  const marker = content.find((c) => c.kind === "marker" && c.markerType === "paragraph");
  assert.ok(marker?.id, `continuationHandle: no continuation marker found in ${file}`);
  return serializePositionId(marker!.id!);
};

// A throwaway image source for the `image` row. `imageExt` (src/image.ts) only checks the
// extension and `cmdImage` only checks existsSync/isFile, so four magic bytes under a `.png`
// name are a complete fixture -- no real PNG decoder ever runs.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const imageFile = (): string => {
  const path = join(mkdtempSync(join(tmpdir(), "zettel-builder-refuser-img-")), "pixel.png");
  writeFileSync(path, PNG);
  return path;
};

// A liveness watermark for the `remove` row, seat "zzz" — write-survivors.test.ts's own recipe
// (`recordWith`), reused rather than reinvented. `pidCompare` is agent-NAME-first, and "zzz"
// sorts ABOVE "julian" (this file's `cli` helper is hardcoded to seat "julian"), so a delete
// immediately undone by "zzz" changes no text but leaves every position in the block's liveness
// register held by "zzz" for the life of the record — a stamp seat "julian" can never outrank.
// Goes around the CLI on purpose: this is SEEDING a pre-existing record state (a genuinely
// concurrent stamp this single-process harness cannot construct any other way), not the thing
// the row's `run()` tests. Offsets are computed the same way `cmdRemove` computes them
// (`block.markerOffset` .. `block.to`), so the watermark covers exactly what a real `remove`
// would try to delete.
const watermark = (dir: string, handle: string): void => {
  const { baseJson, txns } = readDir(dir);
  const c = new Client("zzz", baseJson, txns);
  const row = bodyReadings(c.doc).find((r) => r.handle === handle);
  assert.ok(row, `watermark: no live block ${handle} in ${dir}`);
  writeTxn(dir, c.deleteRange(row!.markerOffset, row!.to - row!.markerOffset, "test", 1));
  const undone = c.undo("test", 2);
  if (undone === null || "barrier" in undone) throw new Error("watermark: the delete must be undoable");
  writeTxn(dir, undone.file);
};

// One row per path THIS SLICE migrated onto the canonical builder. The other CLI/browser paths
// in docs/superpowers/audits/2026-08-15-builder-refusal-table.md are slice two's — their gate
// cells are deliberately blank, not omitted.
// `match` defaults to the shared `/Nothing was written\./` receipt every builder refusal in this
// file carries. Task 5's four rows land on DOOR-side chokes (see the file header) whose messages
// were never written to include that phrase — each supplies its own regex, anchored to the exact
// text the choke it actually hits throws, confirmed by hand against a real CLI run.
const DEFAULT_MATCH = /Nothing was written\./;

const MIGRATED: ReadonlyArray<{
  readonly path: string;
  readonly run: (dir: string) => void;
  readonly match?: RegExp;
}> = [
  {
    path: "append/markdown",
    // `refuseTables` (tools/collab-proto/src/client-core.ts) refuses BEFORE the markdown parser
    // ever runs, because the parser has no table construct and would flatten it into prose —
    // by the time `validateForAppend` saw anything, there would be nothing left to refuse.
    run: (dir) => { cli(["append", dir, "| a | b |\n|---|---|"]); },
  },
  {
    path: "append/blocks",
    // `validateBlocks` (tools/zettel-cli/src/block-input.ts) refuses an unsupported marker kind
    // before any op is minted.
    run: (dir) => { cli(["append", "--blocks", "-", dir], { input: '[{"kind":"nonsense","text":"x"}]' }); },
  },
  {
    path: "revise/flags",
    // `quotedTarget` (tools/zettel-cli/src/structured-writes.ts) — shared verbatim by both
    // revise doors — refuses when `--old` does not occur in the frozen reading.
    run: (dir) => {
      const { handle, reading } = seededBlock(dir, "alpha beta gamma");
      cli(["revise", "--reading", reading, "--old", "nowhere", "--new", "x", dir, handle]);
    },
  },
  {
    path: "revise/batch",
    // Same `quotedTarget`, reached through `cmdBatchRevise` instead of `cmdSurgicalRevise` —
    // the two doors calling the identical function, not two copies of the same check.
    run: (dir) => {
      const { handle, reading } = seededBlock(dir, "alpha beta gamma");
      cli(["revise", "--reading", reading, "--batch", "-", dir], {
        input: JSON.stringify([{ block: handle, old: "nowhere", new: "x" }]),
      });
    },
  },
  {
    path: "reply",
    // `validateReplyBlocks` (packages/marginalia/src/comments.ts) refuses a heading beat's
    // unsupported kind before the reply's op is minted.
    run: (dir) => { const t = seedThread(dir); cli(["reply", dir, t, "# heading beat"]); },
  },
  {
    path: "answer",
    // Same `validateReplyBlocks`, reached through the answer door instead of reply.
    run: (dir) => { const t = seedThread(dir); cli(["answer", dir, t, "# heading beat"]); },
  },
  {
    path: "comment",
    // Same `validateReplyBlocks`, reached for a comment's opening reply (buildComment mints the
    // thread unconditionally, but the opening reply's blocks still go through this validator).
    run: (dir) => { const b = seededBlock(dir, "prose").handle; cli(["comment", dir, b, "# heading opener"]); },
  },
  {
    path: "resolve",
    // `requireHandle`'s wrong-grain branch (handles.ts:94-115): `resolve` accepts a THREAD or a
    // REPLY, never a BLOCK. DOOR-side per the addressing ruling (see file header) — this row
    // proves resolve's addressing goes through the one shared `requireHandle`, not a hand-rolled
    // grain check of its own.
    match: /resolve: .+ names a BLOCK, and resolve takes a THREAD or REPLY/,
    run: (dir) => { const b = seededBlock(dir, "prose for resolve").handle; cli(["resolve", dir, b]); },
  },
  {
    path: "react",
    // Same shared `requireHandle`, same DOOR-side addressing ruling as `resolve`. React's OTHER
    // refusal — the four-argument form's cross-thread check (index.ts:1178-1187, "not a target
    // in <thread>") — is also door-side, hand-written after `requireHandle` already accepted
    // both handles; it gets no row of its own for the same reason `resolve`'s doesn't need one.
    match: /react: .+ names a BLOCK, and react takes a THREAD or REPLY/,
    run: (dir) => { const b = seededBlock(dir, "prose for react").handle; cli(["react", dir, b, "👍"]); },
  },
  {
    path: "retract",
    // NOT `replyBlockRange`'s not-found throw (comments.ts:629) — see the file header's
    // "retract" paragraph for why that choke is unreachable through this CLI. This row targets
    // the choke retract actually hits when handed a continuation block's marker id: the shared
    // door-side `requireHandle`'s own no-such-handle branch (handles.ts:88-93), confirmed by
    // hand against a real CLI run.
    match: /retract: no REPLY .+ in this record/,
    run: (dir) => {
      const t = seedThread(dir);
      const contId = continuationHandle(dir, t);
      cli(["retract", dir, t, contId]);
    },
  },
  {
    path: "rule",
    // `requireQuestionParent`'s "no structure" refusal (index.ts:122-129) — DOOR-side, per Task
    // 3's mini-census (task-3-report.md § Step 1): `buildQuestionRuling`'s own three refusals
    // (comments.ts:280/285/293) are reached only through a cross-slot (table-cell) path or
    // genuine cross-replica staleness, neither constructible by this harness's sequential
    // `CliStep` model — a known, already-explained gap, not something this row re-discovers.
    // Uses the shared DEFAULT_MATCH: this refusal's message does end "... Nothing was written."
    run: (dir) => { const { handle } = seededBlock(dir, "prose for rule"); cli(["rule", dir, handle]); },
  },
  {
    path: "image",
    // `cmdImage` (src/image.ts:17-34) builds a fixed `![alt](assets/<hash>.<ext>)` wrapper and
    // hands it to `cmdAppend` with `door: "image"` -- `blocksInput` is null (no `--blocks`), so
    // `cmdAppend` (append.ts:139-140) reaches the exact same `client.append` -> `appendAt` ->
    // `refuseTables` choke slice one's `append/markdown` row already proves (client-core.ts:742).
    // The `![...](...)` shell is fixed, but `alt` is free CLI text handed through verbatim
    // (`text(1)` in index.ts, `rest.slice(1).join(" ")`) with no shell in between -- this harness
    // calls `execFileSync` with an argv array, so a single alt argument can carry a real newline.
    // An alt of "caption\n|---|---|\nmore" makes the generated markdown's SECOND line an exact
    // GFM table delimiter; `refuseTables` scans every line of the string it's handed, not just
    // the first, so it refuses before the image's asset is ever copied. Confirmed by hand against
    // a real CLI run before this row was written: same "markdown tables are not yet supported"
    // message, exit 1, no assets/ directory created. Uses the shared DEFAULT_MATCH.
    run: (dir) => { cli(["image", dir, imageFile(), "caption\n|---|---|\nmore"]); },
  },
  {
    path: "revise/legacy",
    // The legacy whole-block form (`cmdRevise`, index.ts:556-593) reparses its replacement text
    // as markdown through `Client.replaceBlockMarkdown` (client-core.ts:947-961) with door
    // `"revise/legacy"` -- the same `refuseTables` call slice one's `append/markdown` row already
    // proves, reached through the whole-block revise door instead of append. Confirmed by hand:
    // `revise <dir> <handle> "| a | b |\n|---|---|"` against a seeded block refuses with the same
    // table message before any replacement is minted. Uses the shared DEFAULT_MATCH.
    run: (dir) => {
      const { handle } = seededBlock(dir, "alpha beta gamma");
      cli(["revise", dir, handle, "| a | b |\n|---|---|"]);
    },
  },
  {
    path: "remove",
    // Class B (structured-writes slice two spec §2/§3): `deleteRange` (client-core.ts, blessed
    // above `deleteRange`'s own definition) validates nothing itself -- the refusal `remove`
    // actually depends on is `commit`'s liveness stale-guard (`blockedDeletes`, client-core.ts,
    // blessed at its call site ~line 677). Constructed via the `watermark` helper above: seat
    // "zzz" (which OUTRANKS this file's hardcoded "julian") stamps the block's positions with a
    // delete-then-undo that changes no text, then seat "julian" tries a real `remove` of the same
    // block. `requireBodyBlock` finds it live (nothing about the block's own reading changed), so
    // the door builds a normal delete and the refusal comes from `commit`'s guard, not a
    // door-side check -- this is the one row in the table that is genuinely NOT DEFAULT_MATCH
    // because it is not the "Nothing was written." door-refusal shape at all, it is the guard's
    // own `blockedDeleteRefusal` text (liveness-guard.ts).
    match: /liveness stamp held by zzz, which outranks this seat/,
    run: (dir) => {
      const { handle } = seededBlock(dir, "watermarked paragraph");
      watermark(dir, handle);
      cli(["remove", dir, handle]);
    },
  },
  {
    path: "mark --set",
    // Class B (spec §2/§3): `replaceMarkerMark` (client-core.ts, blessed above its own
    // definition) is the named choke point for `mark --set`'s retire-then-add policy, but the
    // structural-mark denylist this row actually exercises is DOOR-side BY DECISION, not
    // something `replaceMarkerMark` failed to absorb: the spec's §3 closing paragraph rules it
    // "the one named policy-at-the-door this table does not move" because relocating the check
    // into `replaceMarkerMark` would change *browser* behaviour (no browser path calls
    // `replaceMarkerMark` today, so the move is currently invisible -- yet the denylist's text
    // names CLI verbs as remedies, which a non-CLI caller should never receive). "It stays at the
    // door, recorded here as a decision rather than an oversight." Uses the shared DEFAULT_MATCH:
    // the denylist's refusal (`index.ts:1653-1660`) ends "... Nothing was written."
    run: (dir) => {
      const { handle } = seededBlock(dir, "prose for mark set");
      cli(["mark", dir, handle, "--set", "blockType=paragraph"]);
    },
  },
  {
    path: "mark --unset",
    // Class B (spec §2/§3): `unsetMarkerMark` (client-core.ts, blessed above its own definition)
    // refuses nothing itself -- by the time it is called, the door has already resolved a real
    // `MarkOp` to retire, so there is nothing left to validate. The no-live-claim refusal this
    // row exercises is DOOR-side per the per-verb table's own row for `mark --unset`: "door owns
    // the four unset refusals (index.ts:1685-1707, incl. ambiguity refusal + read-before-write)".
    // Uses the shared DEFAULT_MATCH: the no-live-claim refusal (`index.ts:1692-1697`) ends
    // "... Nothing was written."
    run: (dir) => {
      const { handle } = seededBlock(dir, "prose for mark unset");
      cli(["mark", dir, handle, "--unset", "nonexistent-mark-name"]);
    },
  },
  {
    path: "init",
    // Class C (structured-writes slice two spec, the one code move): `Client.birth` -- the new
    // method `init.ts` now calls instead of hand-rolling `client.edit(cb, "init", 0)` -- refuses
    // nothing itself; there is no vocabulary or addressing check on a one-marker splice at offset
    // 0 of an empty doc. `init`'s only refusals are DOOR-side, in `recordDirName` (shelf.ts),
    // decided before a `Client` is ever constructed. This row targets the wrong-suffix
    // (case-variant) branch, shelf.ts:98-106 -- see the file header's "Task 8" paragraph.
    match: /a record directory ends in '\.zettel' exactly/,
    run: (dir) => { cli(["init", join(dir, "Foo.ZETTEL")]); },
  },
];

for (const { path, run, match } of MIGRATED) {
  test(`${path} refuses through the canonical builder, not a private branch`, () => {
    const dir = init();
    try {
      assert.throws(() => run(dir), match ?? DEFAULT_MATCH);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
