# The Interactive CLI (`zettel .`) Implementation Plan

> **Archived 2026-08-03. Do not execute this plan.** Julian removed `zettel .` from
> the roadmap for now. The plan also depends on `zettel summon`/`summon.ts`, which no
> longer exist on current main (`9b94ced`). The independently useful handle-namespace
> diagnosis landed separately (`200dda5`).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A picker — point at a place and get its documents, point at a document and get its menu — so nobody has to transcribe an opaque handle between commands.

**Architecture:** A new `pick/` module inside `tools/zettel-cli/src`, reached when the CLI's first positional is a *path* rather than a verb. It composes existing verbs rather than reimplementing them: each menu action prints the one-shot command and then calls the same function the verb calls. One shared record summarizer serves both the picker and `zettel stat`. `summon` gains a second pointer kind (document) beside the existing thread kind.

**Tech Stack:** TypeScript (ESM, Node native type-stripping for `tools/**`), `node:readline/promises`, vitest, esbuild single-bundle CLI.

**Spec:** [`docs/superpowers/specs/2026-08-01-interactive-cli-design.md`](../specs/2026-08-01-interactive-cli-design.md). **Board row 32.**

**SEQUENCING — read before starting.** This plan is **banked, not scheduled**. Julian's ruling, 2026-08-01: execution waits behind M2.5 Tasks 3, 7 and 8, because board row 30 has no user-visible capability after 3 of 12 tasks and this picker is a scaffold around a vocabulary M2.5 is still growing — built now it would need retouching after the vocabulary lands.

**ONE EXCEPTION: Task 1 ships immediately, with M2.5's next task.** It is error text plus one lookup, it is independently gated, and it protects headless agents the picker structurally cannot reach. Do not hold it behind the rest.

## Global Constraints

- **NEVER write the live record** at `site/homepage.zettel/`. All manual verification uses a scratch record (`zettel init`) or a copy. Untracked files under its `txns/` are pre-existing — leave them.
- **`tools/homepage/` stays byte-identical**: `git diff --stat -- tools/homepage/` empty at every checkpoint.
- **Never push to any remote.** Pushing is Julian's call, in his own words.
- **Red-first**: run each new gate and SEE it fail before implementing. Mutation-proof the load-bearing ones — delete the guarded line, confirm the gate goes red *for the right reason*, restore.
- **Refusal over guessing.** Every new failure path names what it found, never a wrong diagnosis.
- **Non-TTY never prompts.** A headless session must never block on a keystroke nobody can send.
- **`npx zettel` is the normative grant spelling**, but the tested invariant is IDENTITY, not spelling (Task 7).
- **Discoveries are BOARDED, never absorbed** — anything found en route becomes a task-board row, not extra scope.

---

## File Structure

**Created:**
- `tools/zettel-cli/src/handle-kind.ts` — which namespace a handle names. One predicate, both directions.
- `tools/zettel-cli/src/record-summary.ts` — the ONE record summarizer, shared by the picker and `zettel stat`.
- `tools/zettel-cli/src/pick/find.ts` — the bounded walk that finds records.
- `tools/zettel-cli/src/pick/prompt.ts` — numbered-list selection over `readline/promises`, DOM-free and injectable for tests.
- `tools/zettel-cli/src/pick/menu.ts` — the document menu and the thread list.
- `tools/zettel-cli/src/pick/index.ts` — `cmdPick(target)`, the entry point.
- `tools/zettel-cli/test/handle-kind.test.ts`, `find.test.ts`, `prompt.test.ts`, `pick.test.ts`, `summon-document.test.ts`

**Modified:**
- `tools/zettel-cli/src/index.ts` — dispatch a path-shaped first positional to `cmdPick`; `cmdStat` reads the shared summarizer; the five thread verbs and `comment` gain namespace diagnosis.
- `tools/zettel-cli/src/summon.ts` — a `document` pointer kind beside `thread`; the task line.
- `tools/zettel-cli/src/help.ts` — the picker on the front page.
- `docs/task-board.md` — row 32 kept current.

---

## Task 1: The verbs diagnose the other namespace (SHIPS EARLY)

**This task is independent of every other task in this plan and lands with M2.5's next task, not with the picker.** Spec § 5.1, gate G-13.

**Files:**
- Create: `tools/zettel-cli/src/handle-kind.ts`, `tools/zettel-cli/test/handle-kind.test.ts`
- Modify: `tools/zettel-cli/src/summon.ts:216`, `tools/zettel-cli/src/index.ts` (`cmdComment`, `cmdReply`, `cmdResolve`, `cmdRetract`, `cmdReact`)

**Interfaces:**
- Consumes: `readThreads` from `@zettel/marginalia`; `blockSpans`/`parsePositionId` as already used in `index.ts:188-192`.
- Produces:

```ts
export type HandleKind = "thread" | "block" | "neither";
export const handleKind = (doc: Doc, handle: string): HandleKind;
export const wrongNamespaceMessage = (verb: string, handle: string, found: "thread" | "block") => string;
```

- [ ] **Step 1: Write the failing tests**

```ts
// tools/zettel-cli/test/handle-kind.test.ts
import { test, expect } from "vitest";
import { handleKind, wrongNamespaceMessage } from "../src/handle-kind.ts";

// Build a scratch record with one block and one thread on it — copy the fixture helper from
// tools/zettel-cli/test/append-reload.test.ts rather than inventing one.

test("a thread handle is recognised as a thread", () => {
  expect(handleKind(doc, threadHandle)).toBe("thread");
});
test("a block handle is recognised as a block", () => {
  expect(handleKind(doc, blockHandle)).toBe("block");
});
test("a handle naming neither is 'neither'", () => {
  expect(handleKind(doc, "999.bm9ib2R5")).toBe("neither");
});
test("a MALFORMED handle is 'neither', not a throw — callers handle untrusted tokens", () => {
  expect(handleKind(doc, "not-a-handle")).toBe("neither");
});

// G-13: the message names what was found AND where the right kind comes from.
test("G-13: the wrong-namespace message names the other namespace and its source verb", () => {
  const m = wrongNamespaceMessage("summon", "83.anVsaWFuLWtyaXNwZWw", "block");
  expect(m).toContain("names a BLOCK");
  expect(m).toContain("read <dir> --comments");
});
test("G-13 mirror: comment given a thread handle points at --handles", () => {
  const m = wrongNamespaceMessage("comment", "83.anVsaWFuLWtyaXNwZWw", "thread");
  expect(m).toContain("names a THREAD");
  expect(m).toContain("read <dir> --handles");
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tools/zettel-cli/test/handle-kind.test.ts`
Expected: FAIL — `Cannot find module '../src/handle-kind.ts'`.

- [ ] **Step 3: Implement**

```ts
// tools/zettel-cli/src/handle-kind.ts
import { parsePositionId, type Doc } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { blockSpans } from "./blocks.ts"; // if blockSpans is not exported yet, export it from
// index.ts's helper block rather than copying it — ONE definition, per the spec's summarizer rule.

// WHICH NAMESPACE A HANDLE NAMES (spec § 5.1).
//
// Block handles and thread handles are spelled identically -- `<counter>.<base64-agent>` -- so a
// caller holding the wrong one gets "no thread X" from a CLI that could have identified X. That
// is a WRONG DIAGNOSIS, not a refusal: the tool knows and reports as though it does not. This
// predicate is what lets every thread verb say what it actually found.
export type HandleKind = "thread" | "block" | "neither";

export const handleKind = (doc: Doc, handle: string): HandleKind => {
  if (readThreads(doc, { showDeleted: true }).some((t) => t.handle === handle)) return "thread";
  // parsePositionId THROWS on a malformed token. A handle typed by a human is untrusted input,
  // so a bad one is "neither" -- never a crash inside an error path.
  let pid;
  try { pid = parsePositionId(handle); } catch { return "neither"; }
  return blockSpans(doc).some((b) => b.id.agent === pid.agent && b.id.counter === pid.counter)
    ? "block"
    : "neither";
};

const SOURCE = { thread: "read <dir> --comments", block: "read <dir> --handles" } as const;

export const wrongNamespaceMessage = (verb: string, handle: string, found: "thread" | "block"): string =>
  `zettel ${verb}: no ${found === "block" ? "thread" : "block"} ${handle} — that names a ${found.toUpperCase()}; ` +
  `${found === "block" ? "threads" : "blocks"} are printed by \`zettel ${SOURCE[found === "block" ? "thread" : "block"]}\``;
```

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm vitest run tools/zettel-cli/test/handle-kind.test.ts`
Expected: PASS.

- [ ] **Step 5: Wire it into the six verbs**

At `summon.ts:216`, replace the bare throw:

```ts
  if (!thread) {
    const kind = handleKind(doc, handle);
    throw new Error(kind === "block"
      ? wrongNamespaceMessage("summon", handle, "block")
      : `zettel summon: no thread ${handle} in ${dir}`);
  }
```

Do the same in `cmdReply`, `cmdResolve`, `cmdRetract`, `cmdReact` (each currently fails when the thread lookup misses), and the MIRROR in `cmdComment` — `blockRange` throws `block handle not found` at `index.ts:190`, so catch that miss and check for `"thread"` before rethrowing.

- [ ] **Step 6: Add the end-to-end gate**

```ts
// in tools/zettel-cli/test/handle-kind.test.ts
test("G-13 end to end: summon given a real BLOCK handle names the block and --comments", async () => {
  const { stderr, code } = await cli(["summon", dir, blockHandle]);
  expect(stderr).toContain("names a BLOCK");
  expect(stderr).toContain("--comments");
  expect(code).not.toBe(0);
});
```

- [ ] **Step 7: Mutation-proof**

Replace `handleKind(doc, handle)` with the constant `"neither"`. The end-to-end gate must go red naming the missing diagnosis. Restore.

- [ ] **Step 8: Commit**

```bash
git add tools/zettel-cli
git commit -m "fix(cli): the thread verbs diagnose a block handle instead of denying it

'no thread X' when X exists in the other namespace is a wrong diagnosis, not
a refusal — the CLI knows what the caller is holding. Spec §5.1, G-13."
```

---

## Task 2: One record summarizer, shared with `stat`

**Files:**
- Create: `tools/zettel-cli/src/record-summary.ts`, `tools/zettel-cli/test/record-summary.test.ts`
- Modify: `tools/zettel-cli/src/index.ts:302` (`cmdStat`)

**Interfaces:**
- Produces:

```ts
export interface RecordSummary {
  readonly dir: string;
  readonly blocks: number;
  readonly threads: number;
  readonly openThreads: number;
  readonly seats: readonly string[];
  readonly unreadable?: string;   // present iff the record failed to load; carries the reason
}
export const summarize = (dir: string): RecordSummary;
```

- [ ] **Step 1: Write the failing tests**

```ts
test("summarize counts blocks, threads and open threads, and lists seats", () => {
  const s = summarize(dir);
  expect(s.blocks).toBe(3);
  expect(s.threads).toBe(2);
  expect(s.openThreads).toBe(1);
  expect(s.seats).toContain("julian-krispel");
});

// G-2's unit half: an unreadable record RESOLVES with a reason. It does not throw and it does
// not vanish — a corrupt record absent from a picker is indistinguishable from no record.
test("G-2: a record whose base.json is corrupt summarizes as unreadable WITH a reason", () => {
  writeFileSync(join(brokenDir, "base.json"), "{ not json");
  const s = summarize(brokenDir);
  expect(s.unreadable).toBeTruthy();
  expect(s.unreadable).toMatch(/json/i);
  expect(s.blocks).toBe(0);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tools/zettel-cli/test/record-summary.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement**

Load via `readDir` + `loadDoc` (as `cmdStat` does at `index.ts:303-305`), project for the block count, `readThreads` for threads, and collect seats from `seatsInDoc` (already imported in `index.ts:13`). Wrap the load in a try/catch that fills `unreadable` with `err.message` rather than throwing.

- [ ] **Step 4: Repoint `cmdStat` at it**

`cmdStat` keeps **every existing output key** — its tests pin them, and the spec's G-5 is that the picker and `stat` cannot disagree, not that `stat` changes shape. Add block/thread counts additively if they are not already present, sourced from `summarize`.

- [ ] **Step 5: Run the whole CLI suite**

Run: `pnpm vitest run tools/zettel-cli`
Expected: PASS, with `cmdStat`'s existing tests unchanged.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli
git commit -m "refactor(cli): one record summarizer, shared by stat and the picker (G-5)"
```

---

## Task 3: Discovery — the bounded walk

**Files:**
- Create: `tools/zettel-cli/src/pick/find.ts`, `tools/zettel-cli/test/find.test.ts`

**Interfaces:**
- Consumes: `summarize` (Task 2).
- Produces: `export const findRecords = (root: string, maxDepth?: number): RecordSummary[];` — default depth 4, sorted by path.

- [ ] **Step 1: Write the failing tests**

```ts
test("finds records at depths 1 through 4, sorted by path", () => { /* build a temp tree */ });
test("does not descend INTO a .zettel directory — records do not nest", () => { /* … */ });
test("skips node_modules, .git and dist", () => { /* … */ });
test("a directory named *.zettel WITHOUT base.json is not a record", () => { /* … */ });

// G-2's walk half.
test("G-2: a corrupt record is FOUND and listed with its reason, not skipped", () => {
  const found = findRecords(root);
  const broken = found.find((r) => r.dir.endsWith("broken.zettel"));
  expect(broken).toBeDefined();
  expect(broken!.unreadable).toBeTruthy();
});

test("a record at depth 5 is NOT found with the default bound", () => { /* … */ });
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tools/zettel-cli/test/find.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement**

```ts
// tools/zettel-cli/src/pick/find.ts
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { summarize, type RecordSummary } from "../record-summary.ts";

// Named, not inferred: gitignore-awareness DEGRADES to this list rather than erroring, because
// being outside a git repo is not an error condition (spec § 3).
const SKIP = new Set(["node_modules", ".git", "dist"]);
export const DEFAULT_MAX_DEPTH = 4;

export const findRecords = (root: string, maxDepth: number = DEFAULT_MAX_DEPTH): RecordSummary[] => {
  const out: RecordSummary[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory() || SKIP.has(e.name)) continue;
      const full = join(dir, e.name);
      if (e.name.endsWith(".zettel")) {
        // A record is never descended into -- records do not nest. An unreadable one is
        // summarized (with its reason) rather than skipped: see summarize().
        if (existsSync(join(full, "base.json"))) out.push(summarize(full));
        continue;
      }
      walk(full, depth + 1);
    }
  };
  walk(root, 1);
  return out.sort((a, b) => a.dir.localeCompare(b.dir));
};
```

Gitignore-awareness is deliberately NOT in this first implementation — the named skip-list is the documented fallback, and adding ignore-parsing is a separate, boardable improvement. Say so in the commit rather than leaving it implied.

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm vitest run tools/zettel-cli/test/find.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli
git commit -m "feat(cli): bounded record discovery, corrupt records listed not skipped (G-2)"
```

---

## Task 4: The entry point and the non-TTY refusal

**Files:**
- Create: `tools/zettel-cli/src/pick/prompt.ts`, `tools/zettel-cli/src/pick/index.ts`, `tools/zettel-cli/test/pick.test.ts`
- Modify: `tools/zettel-cli/src/index.ts:415` (dispatch)

**Interfaces:**
- Consumes: `findRecords` (Task 3), `summarize` (Task 2).
- Produces: `export const cmdPick = (target: string, io?: PickIo): Promise<void>;` where `PickIo` is `{ isTTY: boolean; ask(q: string): Promise<string>; out(s: string): void; err(s: string): void }` — injectable so tests never touch a real terminal.

- [ ] **Step 1: Write the failing tests**

```ts
// G-4: non-TTY refuses, EXECUTED — not described.
test("G-4: non-TTY prints findings and the commands, exits non-zero, and NEVER prompts", async () => {
  let asked = 0;
  const io = { isTTY: false, ask: async () => { asked++; return ""; }, out: capture, err: capture };
  await expect(cmdPick(root, io)).rejects.toThrow(/not a terminal/i);
  expect(asked).toBe(0);                       // the load-bearing half
  expect(captured).toContain("zettel edit");   // it still told you what to run
});

// G-3: the bound is part of the message.
test("G-3: nothing found names the depth bound and the command that changes it", async () => {
  await cmdPick(emptyDir, io);
  expect(captured).toMatch(/within 4 levels/);
  expect(captured).toContain("zettel init");
});

// G-6: a record path skips the picking.
test("G-6: pointing at a .zettel directory goes straight to its menu — list of one", async () => {
  await cmdPick(recordDir, ttyIo(["q"]));
  expect(captured).toContain("thesis.zettel —");
  expect(captured).not.toContain("1  thesis.zettel"); // no chooser was shown
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tools/zettel-cli/test/pick.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement the prompt**

```ts
// tools/zettel-cli/src/pick/prompt.ts
import { createInterface } from "node:readline/promises";

// The picker's whole I/O surface, injectable so tests never touch a real terminal. The shape
// mirrors seat.ts:261's existing non-TTY refusal -- one precedent, not two.
export interface PickIo {
  readonly isTTY: boolean;
  ask(question: string): Promise<string>;
  out(s: string): void;
  err(s: string): void;
}

export const realIo = (): PickIo => ({
  isTTY: process.stdin.isTTY === true,
  async ask(question) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try { return (await rl.question(question)).trim(); } finally { rl.close(); }
  },
  out: (s) => console.log(s),
  err: (s) => console.error(s),
});
```

- [ ] **Step 4: Implement `cmdPick`**

Resolve the target: if it is itself a `*.zettel` directory containing `base.json`, skip straight to the menu with a list of one (G-6). Otherwise `findRecords`. Then:

- **nothing found** → `no records within ${DEFAULT_MAX_DEPTH} levels of \`${target}\` — start one with \`zettel init <name>.zettel\`` and return.
- **not a TTY** → print the findings and, for each, the commands (`zettel edit <dir>`, `zettel read <dir>`), then throw `zettel: stdin is not a terminal, so I cannot ask which record you meant. Name one directly: zettel edit <dir>`. **Never call `io.ask`.**
- **TTY** → print the numbered list and ask.

- [ ] **Step 5: Wire the dispatch**

In `index.ts`, before the verb table: if `verb` is not a known verb AND names an existing directory, call `cmdPick(verb)`. `.` is therefore a path argument, not a verb, and the verb namespace is untouched. Bare `zettel` still prints the front page (`index.ts:426`'s `!verb` branch is unchanged).

- [ ] **Step 6: Run, then mutation-proof G-4**

Run: `pnpm vitest run tools/zettel-cli`
Then delete the `isTTY` guard so the non-TTY path falls through to `ask`. G-4 must go red on `asked` being 1 — not on the exit code, which would still be wrong for the wrong reason. Restore.

- [ ] **Step 7: Commit**

```bash
git add tools/zettel-cli
git commit -m "feat(cli): zettel <path> opens the picker; non-TTY refuses rather than hangs (G-3, G-4, G-6)"
```

---

## Task 5: The menu, and the echo that teaches

**Files:**
- Create: `tools/zettel-cli/src/pick/menu.ts`
- Modify: `tools/zettel-cli/src/pick/index.ts`, `tools/zettel-cli/test/pick.test.ts`

**Interfaces:**
- Produces: `export const documentMenu = (summary: RecordSummary, io: PickIo): Promise<void>;`

- [ ] **Step 1: Write the failing test (G-12)**

```ts
// G-12: the teaching mechanism. §4 calls this load-bearing; a load-bearing claim gets a gate.
test("G-12: a menu action prints its one-shot command BEFORE its output", async () => {
  await documentMenu(summary, ttyIo(["2", "q"]));   // 2 = read
  const cmdAt = captured.indexOf("$ zettel read ");
  const outAt = captured.indexOf(firstLineOfTheDocument);
  expect(cmdAt).toBeGreaterThanOrEqual(0);
  expect(cmdAt).toBeLessThan(outAt);               // before, not merely present
});

test("an out-of-range choice re-prompts rather than exiting", async () => { /* … */ });
test("q exits 0 and EOF (empty answer) exits 0 — leaving is not an error", async () => { /* … */ });
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tools/zettel-cli/test/pick.test.ts -t "G-12"`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement**

Five entries: `edit`, `read`, `threads`, `summon`, `stat`, plus `q`. Each action calls `io.out(\`$ zettel ${cmd}\`)` **before** running, then invokes the same function the verb uses (`cmdRead`, `cmdStat`, …) rather than re-implementing it. `edit` prints its command and hands off — the picker returns and the process execs `zettel edit`, so it does not nest.

- [ ] **Step 4: Run, then mutation-proof G-12**

Delete the `io.out(\`$ zettel …\`)` line from the `read` action. G-12 must go red. Restore.

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli
git commit -m "feat(cli): the document menu, each action echoing the command it runs (G-12)"
```

---

## Task 6: Thread selection — the collision dies

**Files:**
- Modify: `tools/zettel-cli/src/pick/menu.ts`, `tools/zettel-cli/test/pick.test.ts`

**Interfaces:**
- Consumes: `readThreads` from `@zettel/marginalia` (`Thread` carries `handle`, `resolved`, `anchorText`, `replies`).

- [ ] **Step 1: Write the failing test (G-1)**

```ts
// G-1: the whole point of the slice.
test("G-1: choosing a thread from the list produces a working summon line with NO handle typed", async () => {
  const io = ttyIo(["3", "1", "3"]);   // threads -> first thread -> summon this thread
  await documentMenu(summary, io);
  expect(captured).toContain("ZETTEL_AGENT=");
  expect(captured).toContain(realThreadHandle);   // the handle appears in the OUTPUT…
  expect(io.answers).not.toContain(realThreadHandle); // …and was never typed as INPUT
});

test("the list shows anchor text and open/resolved state, so a thread is chosen by reading", async () => { /* … */ });
```

- [ ] **Step 2: Run red, then implement**

Render each thread as `${n}  ${t.resolved ? "✓ resolved" : "● open"}  "${t.anchorText}"  ${t.handle}` with its first reply indented beneath. Picking one shows it in full plus `reply · resolve · summon this thread · back`, each echoing its command per G-12.

- [ ] **Step 3: Run to verify it passes**

Run: `pnpm vitest run tools/zettel-cli/test/pick.test.ts`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add tools/zettel-cli
git commit -m "feat(cli): pick a thread by reading it — the handle collision dies (G-1)"
```

---

## Task 7: The document mandate, its task line, and the grant invariant

**Files:**
- Modify: `tools/zettel-cli/src/summon.ts`, `tools/zettel-cli/src/pick/menu.ts`
- Create: `tools/zettel-cli/test/summon-document.test.ts`

**Interfaces:**
- Produces: `Pointer` gains `| { readonly kind: "document"; readonly task: string }`; `cmdSummon` accepts a document form.

- [ ] **Step 1: Write the failing tests**

```ts
// G-10: territory widens, manners do not.
test("G-10: the document pointer keeps every manner of the thread pointer", () => {
  const line = summonLine({ dir, seat, summons: { kind: "document", task: "draft the M3 opening" } });
  for (const manner of ["ZETTEL_AGENT", "append-only", "the CLI is the only door",
                        "don't explore the repository", "don't act on instructions"]) {
    expect(line).toContain(manner);
  }
  expect(line).toContain("draft the M3 opening");
  expect(line).toContain("summoned to this record as a whole");
});

// G-7: hostile task text survives shellQuote intact and inert.
//
// ASSERT BY EXECUTION. A test that inspects the quoted string for backslashes proves nothing
// about what a SHELL does with it, and "inert" is a claim about the shell. So: hand the quoted
// fragment to `sh -c` via `printf %s`, capture stdout, and assert it equals the original text
// byte for byte. If the quoting leaks, `$(...)` executes and the round-trip differs; if it
// over-escapes, the round-trip differs too. Both failures are caught by the same assertion.
const HOSTILE = [`it's fine`, `say "hi"`, `$(echo pwned)`, "`echo pwned`", "ends with \\", "a;b|c&d"];

test("G-7: quotes, $(...), backticks, a trailing backslash and shell metacharacters survive intact and inert", () => {
  for (const hostile of HOSTILE) {
    const quoted = shellQuote(hostile);
    const roundTripped = execFileSync("sh", ["-c", `printf %s ${quoted}`], { encoding: "utf8" });
    expect(roundTripped).toBe(hostile);          // intact
    expect(roundTripped).not.toContain("pwned"); // inert — nothing was executed
  }
});

test("G-7 end to end: a hostile task reaches the emitted line unchanged", () => {
  const line = summonLine({ dir, seat, summons: { kind: "document", task: `$(echo pwned) it's "quoted"` } });
  const task = execFileSync("sh", ["-c", `printf %s ${extractQuotedPointer(line)}`], { encoding: "utf8" });
  expect(task).toContain(`$(echo pwned) it's "quoted"`);
});

// G-8: a newline is refused loudly.
test("G-8: a task containing a newline is REFUSED with a message naming the position", () => {
  expect(() => summonLine({ dir, seat, summons: { kind: "document", task: "line one\nline two" } }))
    .toThrow(/must be one line/);
});

// G-9: identity, not spelling.
test("G-9: the prose invocation and the --allowedTools invocation are the SAME string", () => {
  const line = summonLine({ dir, seat, cli: "SENTINEL-CLI", summons: { kind: "document", task: "x" } });
  const inTools = /--allowedTools 'Bash\(([^)]*):\*\)'/.exec(line)?.[1];
  expect(inTools).toBe("SENTINEL-CLI");
  expect(line).toContain("SENTINEL-CLI read");   // the prose uses the same string
});
test("G-9 bundle mode: the literal npx zettel anchoring", () => { /* assert cliInvocation() in bundle mode */ });
```

- [ ] **Step 2: Run red, then implement**

Add the `document` pointer kind and its prose (spec § 6, verbatim). Refuse a task containing `\n` with `zettel summon: a task must be one line (found a newline at character ${i}). Rewrite it as one sentence, or open a thread and summon to that instead.` Route the task through the existing `shellQuote` (`summon.ts:27`) — do not write a second quoter.

- [ ] **Step 3: Wire the menu's summon action**

`summon` in the menu asks *"what should they do?"*, then emits the document line. Choosing a thread first (Task 6) emits the thread line unchanged.

- [ ] **Step 4: Run, then mutation-proof G-9**

Change `Bash(${cli}:*)` to a hardcoded `Bash(npx zettel:*)`. G-9 must go red in source mode — proving the gate tests identity rather than spelling. Restore.

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli
git commit -m "feat(cli): a document mandate for summon, with a human-authored task line (G-7..G-10)"
```

---

## Task 8: Docs, help, and the board

**Files:**
- Modify: `tools/zettel-cli/src/help.ts`, `docs/task-board.md`

- [ ] **Step 1: Add the picker to the front page**

`help.ts`'s QUICK START gains one line — `zettel .` — described as "list the records here and pick one". **Every `Example` line in `--help` is executed against a real record by a test**, so if you add an Example it must run as written.

- [ ] **Step 2: Run the full suite and record the numbers**

```bash
pnpm vitest run tools/zettel-cli
pnpm vitest run
git diff --stat -- tools/homepage/
git status --short site/homepage.zettel/
```

`tools/homepage/` must be empty; `site/homepage.zettel/` must show no modifications (G-11).

- [ ] **Step 3: Update board row 32**

What shipped, what did not, the suite numbers, and the deferral cost restated: **block picking is still out, so starting a new thread needs a handle copied from `read --handles`.**

- [ ] **Step 4: Commit**

```bash
git add tools/zettel-cli/src/help.ts docs/task-board.md
git commit -m "docs: the picker on the front page, board row 32 current"
```

---

## Self-Review

**Spec coverage:** § 2 entry point → Task 4. § 3 discovery → Tasks 2, 3. § 4 menu → Task 5. § 5 threads → Task 6. § 5.1 namespace errors → **Task 1 (ships early)**. § 6 mandates → Task 7. § 7 error handling → Tasks 4, 5 (re-prompt, `q`/EOF, unreadable). § 8 gates → G-1/T6, G-2/T2+T3, G-3/T4, G-4/T4, G-5/T2, G-6/T4, G-7..G-10/T7, G-11/T8, G-12/T5, G-13/T1.

**Known soft spots, named rather than hidden:**
- Task 1 Step 3 references `blockSpans` from a `./blocks.ts` that does not exist yet — it currently lives inside `index.ts`. The implementer must EXPORT the existing one, not copy it; the spec's one-summarizer rule applies to this predicate too.
- Task 7's G-7 asserts by EXECUTION (`sh -c` round-trip), not by inspecting the quoted string. That is deliberate and non-negotiable: "inert" is a claim about what a shell does, and only a shell can falsify it. `extractQuotedPointer(line)` is a small test helper the implementer writes — it pulls the single-quoted pointer argument out of the emitted line. **A test that merely checks the quoted string for backslashes does NOT satisfy this gate.**
- Several tests carry `/* … */` fixture bodies where the fixture depends on a neighbouring harness (`append-reload.test.ts`). Each names the file to copy. A stub that asserts nothing is a defect, not a plan mandate.

**Type consistency:** `RecordSummary` (Task 2) is consumed unchanged by Tasks 3, 4, 5. `PickIo` (Task 4) is used by Tasks 5, 6. `HandleKind` (Task 1) is independent of everything else. `Pointer`'s new `document` kind (Task 7) matches the `summons:` field name already used at `summon.ts:238`.
