# Agent Identity and Presence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A session's write identity is derived rather than remembered, and the page shows a row of connected collaborators in which your own square tells you whose pen the tab is holding.

**Architecture:** Three independent layers. The CLI resolves identity at one choke point (`readAgent`) and refuses to write without one. The butler keeps an in-memory roster of connections that named themselves via `GET /events?as=`, and broadcasts it — never touching document content. The web app renders that roster in the masthead, replacing the `writing as X` label, with self marked by a hairline double-border.

**Tech Stack:** TypeScript, Node 22 native test runner (`node --import tsx --test`), jsdom for DOM units, no new dependencies.

**Spec:** `docs/superpowers/specs/2026-07-26-agent-identity-and-presence-design.md`

## Global Constraints

- **Append-only record.** Nothing in this plan writes to `site/homepage.zettel/`. No task reads or repairs the live record.
- **The 🧊 freeze stands** (CLAUDE.md): no gloss→island migration, no compaction, no re-serialization of `base.json`.
- **The dateline is Julian's hand.** No test or fixture touches it.
- **Presence never reaches the record** (`docs/agent-presence.md` § 5). Task 3 asserts this, it does not assume it.
- **No `innerHTML` in the roster render path** — `textContent` and `title` only (spec gate 9).
- **Never push to a remote.** Local commits and local merges only.
- **Branch:** `claude/agent-identity-presence`, already checked out in this worktree, already carrying the spec.
- **The row is overlay chrome.** `tools/homepage/web/index.html` is the collab app, NOT the published `site/index.html`; the golden gate must stay green regardless.

## File Structure

| File | Responsibility |
|---|---|
| `tools/zettel-cli/src/args.ts` (modify) | The one identity choke point: flag → env → derive → null |
| `tools/zettel-cli/src/index.ts` (modify) | `writeTxn` atomicity; refuse write verbs without identity |
| `tools/zettel-cli/test/args.test.ts` (create) | Unit tests for derivation — no subprocess, injected cwd |
| `tools/zettel-cli/test/cli.test.ts` (modify) | Existing write tests must now name themselves explicitly |
| `tools/butler/src/server.ts` (modify) | Connection roster + `presence` frames |
| `tools/butler/test/butler.test.ts` (modify) | Roster lifecycle, dedupe, change-only broadcast, no record write |
| `tools/homepage/web/presence.ts` (create) | Pure roster render — the borrowed-pen mark lives here |
| `tools/homepage/web/presence.test.ts` (create) | Self-mark gate, escaping gate, ordering |
| `tools/homepage/web/index.html` (modify) | `#seats` host element + `.seat` styles |
| `tools/homepage/web/main.ts` (modify) | Connect with `?as=`, listen for `presence`, drop `writing as` |
| `tools/homepage/web/masthead.test.ts` (modify) | Assertion updated — it currently pins the span we remove |

---

### Task 1: `writeTxn` refuses an existing name atomically

The CLI's append-only guard is `existsSync` followed by `writeFileSync` — correct in the ordinary case, but a TOCTOU window where the butler uses the atomic form. Two concurrent CLI writers under one seat can both pass the check.

**Files:**
- Modify: `tools/zettel-cli/src/index.ts:45-50`
- Test: `tools/zettel-cli/test/cli.test.ts` (append)

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `writeTxn` becomes **exported** from `tools/zettel-cli/src/index.ts` so it can be tested directly. Signature unchanged: `(dir: string, file: TxnFile) => void`; thrown message unchanged: `zettel: txn <name> already exists (append-only)`.

**Read this before writing the test — there is deliberately no red phase here.** This change alters *atomicity*, not behaviour: single-threaded, the old `existsSync`-then-write path throws too, so no deterministic failing test exists to write first. Julian's call (2026-07-26) was to pin the real contract with a **characterization test that passes before AND after**, labelled as such, rather than manufacture a fake gate or test the standard library. The atomicity itself is carried by the `wx` flag being visible in review, not by a test.

- [ ] **Step 1: Export `writeTxn` so it can be tested directly**

In `tools/zettel-cli/src/index.ts` line 45, change `const writeTxn =` to `export const writeTxn =`. Nothing else in that step.

- [ ] **Step 2: Write the characterization test**

Create `tools/zettel-cli/test/write-txn.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeTxn } from "../src/index.ts";

// CHARACTERIZATION TEST — this passes both BEFORE and AFTER the wx change, by design. It
// pins the append-only contract (a name is never overwritten, and the original bytes
// survive), which is worth holding regardless of how the guard is implemented. It is NOT a
// red-first gate for atomicity: the change from existsSync-then-write to wx closes a TOCTOU
// window that has no deterministic single-threaded failing case. See the plan's Task 1 note.
test("writeTxn never overwrites an existing name, and the original bytes survive", () => {
  const dir = mkdtempSync(join(tmpdir(), "writetxn-"));
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeTxn(dir, { name: "cc/x.0-1.json", json: '{"first":true}' });
  assert.throws(
    () => writeTxn(dir, { name: "cc/x.0-1.json", json: '{"second":true}' }),
    /already exists \(append-only\)/,
  );
  assert.equal(readFileSync(join(dir, "txns", "cc", "x.0-1.json"), "utf8"), '{"first":true}');
  assert.deepEqual(readdirSync(join(dir, "txns", "cc")), ["x.0-1.json"], "no stray file");
});

test("writeTxn creates the namespaced directory it needs", () => {
  const dir = mkdtempSync(join(tmpdir(), "writetxn-"));
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeTxn(dir, { name: "advisor/sess-1.0-9.json", json: "{}" });
  assert.deepEqual(readdirSync(join(dir, "txns", "advisor")), ["sess-1.0-9.json"]);
});
```

Note: importing `../src/index.ts` executes its top-level dispatch. That is safe here — with no verb in `process.argv` it calls `usage()`, which writes to stderr and exits. **It is not safe for a test.** So instead of importing from `index.ts`, move `writeTxn` and `readDir` into a new module first:

**Create `tools/zettel-cli/src/doc-io.ts`** containing `readDir` and `writeTxn` (moved verbatim from `index.ts:28-50`, with their imports), and have `index.ts` import them from there:

```ts
import { readDir, writeTxn } from "./doc-io.ts";
```

Then the test imports from `../src/doc-io.ts` rather than `../src/index.ts`. This split is required for the task to be testable at all — a module whose import runs a CLI cannot be unit-tested.

- [ ] **Step 3: Run it to verify it passes (characterization — pre-change)**

Run: `node --import tsx --test /Users/juliankrispel/projects/zettel/tools/zettel-cli/test/write-txn.test.ts`
Expected: 2 PASS, against the still-TOCTOU implementation. That is the point of a characterization test: it proves the contract holds now, so a regression during the change is visible.

- [ ] **Step 4: Make `writeTxn` atomic**

In `tools/zettel-cli/src/doc-io.ts`, replace `writeTxn` with:

```ts
const writeTxn = (dir: string, file: TxnFile): void => {
  const target = join(dir, "txns", file.name);
  mkdirSync(dirname(target), { recursive: true });
  try {
    writeFileSync(target, file.json, { flag: "wx" }); // wx => fail if it exists; atomic, unlike existsSync-then-write
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error(`zettel: txn ${file.name} already exists (append-only)`);
    throw err;
  }
};
```

`readDir` in the same module still uses `existsSync`, so **keep that import**.

- [ ] **Step 5: Run the CLI suite**

Run: `node --import tsx --test '/Users/juliankrispel/projects/zettel/tools/zettel-cli/test/'*.test.ts`
Expected: all PASS — the 2 characterization tests unchanged in outcome (that is what characterization means), and every pre-existing CLI test still green after the `doc-io.ts` extraction.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/index.ts tools/zettel-cli/src/doc-io.ts tools/zettel-cli/test/write-txn.test.ts
git commit -m "fix(zettel-cli): writeTxn refuses an existing name atomically (wx, not existsSync-then-write)

Extracts readDir/writeTxn to doc-io.ts — index.ts runs a CLI on import, so nothing in it
could be unit-tested. The accompanying test is a CHARACTERIZATION test: it passes before and
after, pinning the append-only contract. There is deliberately no red phase, because this
change alters atomicity rather than behaviour and has no deterministic single-threaded
failing case (Julian's call, 2026-07-26)."
```

---

### Task 2: Identity is derived, and writing without one refuses

**Files:**
- Modify: `tools/zettel-cli/src/args.ts` (whole file)
- Modify: `tools/zettel-cli/src/index.ts:214` and the dispatch block at `232-241`
- Create: `tools/zettel-cli/test/args.test.ts`
- Modify: `tools/zettel-cli/test/cli.test.ts` — every write-verb call gains `--agent advisor/cli`

**Interfaces:**
- Consumes: nothing from Task 1.
- Produces:
  - `deriveAgent(from: string): string | null` — exported from `args.ts`.
  - `readAgent(argv: readonly string[], cwd?: string): { agent: string | null; rest: string[] }` — **the return type changes**: `agent` is now nullable, and the second parameter is a cwd for injection, replacing the old `fallback` parameter.

**Why a worktree's `.git` is the discriminator:** a linked git worktree has `.git` as a **file** containing `gitdir: …`; the primary checkout has `.git` as a **directory**. Only a worktree carries a session name worth deriving from — the primary checkout would yield `cc/zettel`, which names nothing. This is why the existing `cli.test.ts` write tests (which run with `cwd` inside the primary checkout) must now pass `--agent` explicitly. That is the point of the slice, not a workaround: no implicit seat.

- [ ] **Step 1: Write the failing tests**

Create `tools/zettel-cli/test/args.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAgent, deriveAgent } from "../src/args.ts";

// A fake linked worktree: `.git` is a FILE (`gitdir: …`), which is what distinguishes a
// worktree from the primary checkout, where `.git` is a directory.
const fakeWorktree = (name: string): string => {
  const root = mkdtempSync(join(tmpdir(), "wt-"));
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".git"), "gitdir: /somewhere/.git/worktrees/x\n");
  return dir;
};

const fakePrimary = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "primary-"));
  mkdirSync(join(dir, ".git"), { recursive: true });
  return dir;
};

test("derives cc/<worktree> and strips the hex session suffix", () => {
  assert.equal(deriveAgent(fakeWorktree("confident-pasteur-d734d6")), "cc/confident-pasteur");
});

test("a short trailing word is NOT mistaken for a hex suffix", () => {
  assert.equal(deriveAgent(fakeWorktree("gloss-review")), "cc/gloss-review");
});

test("derives from a nested cwd inside the worktree", () => {
  const wt = fakeWorktree("amazing-chatterjee-abc123");
  const nested = join(wt, "tools", "zettel-cli");
  mkdirSync(nested, { recursive: true });
  assert.equal(deriveAgent(nested), "cc/amazing-chatterjee");
});

test("the primary checkout derives nothing", () => {
  assert.equal(deriveAgent(fakePrimary()), null, "cc/zettel names nothing; refuse instead");
});

test("outside any repo, derives nothing", () => {
  assert.equal(deriveAgent(mkdtempSync(join(tmpdir(), "bare-"))), null);
});

test("--agent wins over everything", () => {
  const wt = fakeWorktree("confident-pasteur-d734d6");
  assert.equal(readAgent(["--agent", "advisor/cli", "read"], wt).agent, "advisor/cli");
  assert.deepEqual(readAgent(["--agent", "advisor/cli", "read"], wt).rest, ["read"]);
});

test("--agent=<id> form is accepted and does not disturb positional order", () => {
  const r = readAgent(["comment", "--agent=cc/x", "DIR", "handle"], fakePrimary());
  assert.equal(r.agent, "cc/x");
  assert.deepEqual(r.rest, ["comment", "DIR", "handle"]);
});

test("ZETTEL_AGENT beats derivation, loses to --agent", () => {
  const wt = fakeWorktree("confident-pasteur-d734d6");
  const prev = process.env["ZETTEL_AGENT"];
  process.env["ZETTEL_AGENT"] = "cc/from-env";
  try {
    assert.equal(readAgent(["read"], wt).agent, "cc/from-env");
    assert.equal(readAgent(["--agent", "cc/flag", "read"], wt).agent, "cc/flag");
  } finally {
    if (prev === undefined) delete process.env["ZETTEL_AGENT"];
    else process.env["ZETTEL_AGENT"] = prev;
  }
});

test("no flag, no env, primary checkout => null (the refusal case)", () => {
  const prev = process.env["ZETTEL_AGENT"];
  delete process.env["ZETTEL_AGENT"];
  try {
    assert.equal(readAgent(["reply"], fakePrimary()).agent, null);
  } finally {
    if (prev !== undefined) process.env["ZETTEL_AGENT"] = prev;
  }
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --import tsx --test /Users/juliankrispel/projects/zettel/tools/zettel-cli/test/args.test.ts`
Expected: FAIL — `deriveAgent` is not exported from `../src/args.ts` (import error / `not a function`).

- [ ] **Step 3: Rewrite `args.ts`**

Replace the whole of `tools/zettel-cli/src/args.ts` with:

```ts
import { existsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

// A session name ends in the harness's hex discriminator: `confident-pasteur-d734d6`. Six or
// more hex digits, anchored — so an ordinary trailing word like `-review` is never truncated.
const SESSION_SUFFIX = /-[0-9a-f]{6,}$/;

// Walk up from `from` to the nearest `.git`. A LINKED WORKTREE has `.git` as a FILE
// (`gitdir: …`); the PRIMARY CHECKOUT has it as a DIRECTORY. Only a worktree carries a
// session name worth an identity — the primary would yield `cc/zettel`, which names nothing,
// so it derives null and write verbs refuse.
export const deriveAgent = (from: string): string | null => {
  let dir = from;
  for (;;) {
    const git = join(dir, ".git");
    if (existsSync(git)) {
      if (!statSync(git).isFile()) return null;
      return `cc/${basename(dir).replace(SESSION_SUFFIX, "")}`;
    }
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
};

// Extract the acting agent from argv without disturbing positional order. Resolution order:
// `--agent <id>` / `--agent=<id>`, then env `ZETTEL_AGENT`, then derivation from the session's
// worktree, then NULL. The agent flows into meta.agent, the id allocator, and the txn filename
// (client-core.ts), so this one choke point governs attribution for every verb — which is why
// it may return null rather than a default: an unnamed session must not land in a shared seat.
export const readAgent = (
  argv: readonly string[],
  cwd: string = process.cwd(),
): { agent: string | null; rest: string[] } => {
  const rest: string[] = [];
  let flagged: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--agent") { flagged = argv[++i] ?? flagged; continue; }
    if (a.startsWith("--agent=")) { flagged = a.slice("--agent=".length); continue; }
    rest.push(a);
  }
  return { agent: flagged ?? process.env["ZETTEL_AGENT"] ?? deriveAgent(cwd), rest };
};
```

- [ ] **Step 4: Run the unit tests to verify they pass**

Run: `node --import tsx --test /Users/juliankrispel/projects/zettel/tools/zettel-cli/test/args.test.ts`
Expected: all 9 PASS.

- [ ] **Step 5: Wire the refusal into the CLI**

In `tools/zettel-cli/src/index.ts`, replace line 214:

```ts
const { agent: AGENT, rest: argv } = readAgent(process.argv.slice(2));
```

with:

```ts
const { agent: RESOLVED, rest: argv } = readAgent(process.argv.slice(2));
// Read verbs attribute nothing, so an unnamed session may still read. Write verbs refuse —
// `advisor/cli` used to be a real writable seat that a session which never read CLAUDE.md
// landed in silently, and three sessions sharing one seat is the failure this closes.
const AGENT = RESOLVED ?? "anonymous/read";
const WRITE_VERBS = new Set(["comment", "reply", "resolve", "react", "retract"]);
```

Then in the `usage` string (line 228), replace the last line:

```
  (any verb: --agent <id>  — sets the acting agent; default advisor/cli)
```

with:

```
  (any verb: --agent <id>  — sets the acting agent; else ZETTEL_AGENT, else derived from the
   git worktree name as cc/<session>. Write verbs REFUSE without one — there is no shared default.)
```

And inside the `try` block, immediately after `if (!verb || !dir) usage();` (line 233), insert:

```ts
  else if (WRITE_VERBS.has(verb) && RESOLVED === null)
    throw new Error(
      "no agent identity for a write. Pass --agent <id>, set ZETTEL_AGENT, or run from a git " +
      "worktree whose directory name is the session name (derives cc/<session>).",
    );
```

- [ ] **Step 6: Name the existing write tests explicitly**

`tools/zettel-cli/test/cli.test.ts` runs the CLI with `cwd: CLI_DIR`, which sits in the primary checkout — so every write verb now refuses. That is correct behaviour; the tests must name themselves. Change the `run` helper to take an optional agent and default write calls to `advisor/cli`:

```ts
const run = (args: string[]): string =>
  execFileSync("node", ["--import", "tsx", "src/index.ts", ...args], { cwd: CLI_DIR, encoding: "utf8" });

// Write verbs no longer have an implicit seat. Tests that exercise them say who they are.
const runAs = (args: string[], agent = "advisor/cli"): string => run([...args, "--agent", agent]);
```

Then change every existing call that uses a write verb (`comment`, `reply`, `resolve`, `react`, `retract`) from `run([...])` to `runAs([...])`. Read-only calls (`read`, `stat`) stay on `run`.

Add one new test pinning the refusal end-to-end:

```ts
test("a write verb with no derivable identity refuses and writes nothing", () => {
  const dir = seed();
  const env = { ...process.env };
  delete env["ZETTEL_AGENT"];
  assert.throws(
    () => execFileSync("node", ["--import", "tsx", "src/index.ts", "comment", dir, serializePositionId(PARA), "hi"],
      { cwd: CLI_DIR, encoding: "utf8", env, stdio: "pipe" }),
    /no agent identity for a write/,
  );
  assert.deepEqual(readdirSync(join(dir, "txns")), [], "nothing was appended");
});
```

- [ ] **Step 7: Run the full CLI suite**

Run: `node --import tsx --test /Users/juliankrispel/projects/zettel/tools/zettel-cli/test/*.test.ts`
Expected: all PASS, including the new refusal test.

- [ ] **Step 8: Commit**

```bash
git add tools/zettel-cli/src/args.ts tools/zettel-cli/src/index.ts tools/zettel-cli/test/args.test.ts tools/zettel-cli/test/cli.test.ts
git commit -m "feat(zettel-cli): identity is derived from the worktree, and writes refuse without one

advisor/cli stops being a real writable seat a forgetful session lands in. A linked
worktree's .git is a FILE and the primary checkout's is a DIRECTORY, which is the cheap
discriminator: only a worktree carries a session name worth deriving. Existing write tests
now name themselves explicitly — that is the point, not a workaround."
```

---

### Task 3: The butler keeps a roster of who is connected

**Files:**
- Modify: `tools/butler/src/server.ts` — `handleEvents` and `createButler`
- Test: `tools/butler/test/butler.test.ts` (append)

**Interfaces:**
- Consumes: nothing from Tasks 1–2.
- Produces: the wire contract Task 5 consumes — `GET /events?as=<agent>` and frames of the form `event: presence\ndata: [{"agent":"julian","since":1769...}]\n\n`, where the array is sorted by `since` ascending and deduped by `agent`.

**Broadcast rule, stated precisely** (this sharpens spec gate 5, which says "only on change"): every new connection receives **one snapshot frame** immediately, so a late joiner is not blind until someone else moves. After that, frames go to **all** connections **only when the roster's content changes**.

- [ ] **Step 1: Write the failing tests**

Append to `tools/butler/test/butler.test.ts`. First a small SSE reader helper (place it near the other helpers, after `startWith`):

```ts
// Read SSE frames from a live connection. Returns a handle that accumulates `presence`
// payloads and can be closed — the butler drops a seat when the request closes.
const openEvents = async (as?: string): Promise<{ presence: unknown[][]; close: () => void }> => {
  const url = `${base}/events${as === undefined ? "" : `?as=${encodeURIComponent(as)}`}`;
  const ctrl = new AbortController();
  const res = await fetch(url, { signal: ctrl.signal });
  const presence: unknown[][] = [];
  const reader = res.body!.getReader();
  void (async () => {
    const dec = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buf += dec.decode(value, { stream: true });
        for (const frame of buf.split("\n\n").slice(0, -1)) {
          const m = /^event: presence\ndata: (.*)$/m.exec(frame);
          if (m) presence.push(JSON.parse(m[1]!) as unknown[]);
        }
        buf = buf.slice(buf.lastIndexOf("\n\n") + 2);
      }
    } catch { /* aborted */ }
  })();
  return { presence, close: () => ctrl.abort() };
};

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 60));
```

Then the tests:

```ts
test("presence: a named connection appears in the roster", async () => {
  await startWith({});
  const a = await openEvents("julian");
  await settle();
  const latest = a.presence.at(-1) as { agent: string }[];
  assert.deepEqual(latest.map((s) => s.agent), ["julian"]);
  a.close();
  cleanup();
});

test("presence: a second seat is broadcast to the first", async () => {
  await startWith({});
  const a = await openEvents("julian");
  await settle();
  const b = await openEvents("cc/confident-pasteur");
  await settle();
  const latest = a.presence.at(-1) as { agent: string }[];
  assert.deepEqual(latest.map((s) => s.agent).sort(), ["cc/confident-pasteur", "julian"]);
  a.close(); b.close();
  cleanup();
});

test("presence: closing a connection drops its seat", async () => {
  await startWith({});
  const a = await openEvents("julian");
  const b = await openEvents("cc/x");
  await settle();
  b.close();
  await settle();
  const latest = a.presence.at(-1) as { agent: string }[];
  assert.deepEqual(latest.map((s) => s.agent), ["julian"]);
  a.close();
  cleanup();
});

test("presence: one agent on two connections is ONE seat, and survives closing one", async () => {
  await startWith({});
  const watcher = await openEvents("julian");
  const tab2 = await openEvents("julian");
  await settle();
  const seats = watcher.presence.at(-1) as { agent: string }[];
  assert.equal(seats.length, 1, "one seat, not one socket");
  tab2.close();
  await settle();
  const after = watcher.presence.at(-1) as { agent: string }[];
  assert.deepEqual(after.map((s) => s.agent), ["julian"], "the seat survives one tab closing");
  watcher.close();
  cleanup();
});

test("presence: an anonymous connection gets the roster but contributes nothing", async () => {
  await startWith({});
  const named = await openEvents("julian");
  await settle();
  const anon = await openEvents();
  await settle();
  const seen = anon.presence.at(-1) as { agent: string }[];
  assert.deepEqual(seen.map((s) => s.agent), ["julian"], "snapshot on connect, no self-entry");
  named.close(); anon.close();
  cleanup();
});

test("presence: no file is written to the doc directory on any presence path", async () => {
  await startWith({});
  const before = readFileSync(join(docDir, "base.json"), "utf8");
  const a = await openEvents("julian");
  const b = await openEvents("cc/x");
  await settle();
  b.close();
  await settle();
  a.close();
  assert.deepEqual(listAll(join(docDir, "txns")), [], "presence never appends a txn");
  assert.equal(readFileSync(join(docDir, "base.json"), "utf8"), before, "base.json untouched");
  cleanup();
});
```

Add this helper next to the others (used by the last test):

```ts
const listAll = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir) : []);
```

and add `readdirSync` to the `node:fs` import at the top of the file.

- [ ] **Step 2: Run to verify they fail**

Run: `node --test /Users/juliankrispel/projects/zettel/tools/butler/test/butler.test.ts`
Expected: FAIL — the new presence tests time out or assert on `undefined`, because no `presence` frame is ever emitted. Existing tests still PASS.

- [ ] **Step 3: Implement the roster**

In `tools/butler/src/server.ts`, replace `handleEvents` (lines 105-130) and `createButler` (lines 132-145) with:

```ts
type Seat = { agent: string; since: number };

// SSE: emit the name of every new txn file the watcher observes, plus a `presence` roster of
// connections that named themselves with `?as=`. The roster is CONNECTION METADATA about
// sockets this process already owns — no document byte is parsed to build it, so the relay
// keeps its one design rule. It lives in memory, dies with the process, and never reaches the
// record (docs/agent-presence.md § 5).
const handleEvents = (
  req: IncomingMessage,
  res: ServerResponse,
  txnsDir: string,
  as: string | null,
  clients: Set<ServerResponse>,
  seats: Map<ServerResponse, string>,
  since: Map<string, number>,
  broadcastPresence: (only?: ServerResponse) => void,
): void => {
  mkdirSync(txnsDir, { recursive: true }); // the watcher needs the directory to exist
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
    ...CORS,
  });
  res.write(": connected\n\n"); // a comment frame flushes headers immediately
  clients.add(res);
  if (as !== null && as !== "") {
    seats.set(res, as);
    if (!since.has(as)) since.set(as, Date.now());
  }
  const seen = new Set<string>();
  let watcher: FSWatcher;
  try {
    watcher = watch(txnsDir, { recursive: true }, (_event, filename) => {
      if (filename === null) return;
      const name = filename.split(sep).join("/");
      if (!name.endsWith(".json") || seen.has(name)) return;
      if (!existsSync(join(txnsDir, name))) return; // ignore deletes/renames-away
      seen.add(name);
      res.write(`event: txn\ndata: ${name}\n\n`);
    });
  } catch (err) {
    clients.delete(res);
    seats.delete(res);
    res.end();
    throw err;
  }
  req.on("close", () => {
    watcher.close();
    const agent = seats.get(res);
    clients.delete(res);
    seats.delete(res);
    // Drop the `since` stamp only when the LAST connection for that agent goes away, so the
    // seat survives closing one of two tabs.
    if (agent !== undefined && ![...seats.values()].includes(agent)) since.delete(agent);
    broadcastPresence();
  });
  // A new connection always gets one snapshot, so a late joiner is not blind until someone
  // else moves; a NAMED one also changes the roster, so everyone hears about it.
  if (as !== null && as !== "") broadcastPresence();
  else broadcastPresence(res);
};

export const createButler = (docDir: string): Server => {
  const txnsDir = join(docDir, "txns");
  const clients = new Set<ServerResponse>();
  const seats = new Map<ServerResponse, string>();
  const since = new Map<string, number>();
  let lastRoster = "";

  const rosterJson = (): string => {
    const out: Seat[] = [];
    for (const agent of new Set(seats.values())) out.push({ agent, since: since.get(agent) ?? 0 });
    out.sort((a, b) => a.since - b.since || a.agent.localeCompare(b.agent));
    return JSON.stringify(out);
  };

  // `only` sends a snapshot to one connection without touching the change gate; otherwise the
  // frame goes to everyone, and only when the roster's content actually changed.
  const broadcastPresence = (only?: ServerResponse): void => {
    const json = rosterJson();
    if (only !== undefined) return void only.write(`event: presence\ndata: ${json}\n\n`);
    if (json === lastRoster) return;
    lastRoster = json;
    for (const c of clients) c.write(`event: presence\ndata: ${json}\n\n`);
  };

  return createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    if (req.method === "OPTIONS") { res.writeHead(204, CORS); return void res.end(); } // CORS preflight
    if (req.method === "GET" && path === "/doc") return handleGetDoc(res, docDir, txnsDir);
    if (req.method === "GET" && path === "/txns") return handleGetTxns(res, txnsDir, url.searchParams.get("since"));
    if (req.method === "GET" && path === "/events")
      return handleEvents(req, res, txnsDir, url.searchParams.get("as"), clients, seats, since, broadcastPresence);
    if (req.method === "POST" && path === "/txn")
      return void handlePostTxn(req, res, txnsDir, url.searchParams.get("name")).catch(() => sendError(res, 500, "write failed"));
    sendError(res, 404, `no route for ${req.method} ${path}`);
  });
};
```

- [ ] **Step 4: Run the butler suite**

Run: `node --test /Users/juliankrispel/projects/zettel/tools/butler/test/butler.test.ts`
Expected: all PASS — the six new presence tests and every pre-existing relay test.

- [ ] **Step 5: Commit**

```bash
git add tools/butler/src/server.ts tools/butler/test/butler.test.ts
git commit -m "feat(butler): an in-memory roster of connections that name themselves via ?as=

Connection metadata about sockets the process already owns — no document byte is parsed, so
the relay keeps its one design rule, and a gate asserts no file is written on any presence
path (agent-presence §5). One agent on two connections is one seat and survives closing one."
```

---

### Task 4: The roster render, and the borrowed-pen mark

**Files:**
- Create: `tools/homepage/web/presence.ts`
- Create: `tools/homepage/web/presence.test.ts`

**Interfaces:**
- Consumes: the wire shape from Task 3 (`{ agent: string; since: number }[]`); `agentColor` from `tools/homepage/web/attribution.ts`.
- Produces: `renderRoster(host: HTMLElement, seats: readonly Seat[], self: string): void` and `type Seat = { agent: string; since: number }` — Task 5 calls exactly this.

**Why self is marked** (spec, Part C): `main.ts:28` reads the acting identity from a URL parameter — `params.get("agent") ?? "julian"` — so a tab parked on another agent's URL writes as that agent. The record faithfully recorded exactly that once. The roster answers *who is here*; self's mark answers *whose pen this tab is holding*, and without it a two-square row makes the regression complete.

- [ ] **Step 1: Write the failing tests**

Create `tools/homepage/web/presence.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { renderRoster } from "./presence.ts";
import { agentColor } from "./attribution.ts";

const host = (): HTMLElement => {
  const dom = new JSDOM(`<!doctype html><div id="seats"></div>`);
  return dom.window.document.getElementById("seats")!;
};

test("one square per seat, initial and colour from the agent", () => {
  const h = host();
  renderRoster(h, [{ agent: "julian", since: 1 }, { agent: "cc/confident-pasteur", since: 2 }], "julian");
  const seats = [...h.querySelectorAll(".seat")];
  assert.equal(seats.length, 2);
  assert.deepEqual(seats.map((e) => e.textContent), ["J", "C"]);
  assert.equal((seats[0] as HTMLElement).style.color, hexToRgb(agentColor("julian")));
});

test("self carries the mark and the pen answer; no peer does", () => {
  const h = host();
  renderRoster(h, [{ agent: "cc/other", since: 1 }, { agent: "julian", since: 2 }], "julian");
  const self = h.querySelector(".seat.self") as HTMLElement;
  const peers = [...h.querySelectorAll(".seat:not(.self)")];
  assert.ok(self, "self square is distinguishable without reading text");
  assert.equal(peers.length, 1, "exactly one square is self");
  assert.equal(self.title, "writing as JULIAN — you");
  assert.equal((peers[0] as HTMLElement).title, "cc/other");
});

test("self sorts first, peers by connection time", () => {
  const h = host();
  renderRoster(h, [
    { agent: "cc/b", since: 3 },
    { agent: "julian", since: 9 },
    { agent: "cc/a", since: 1 },
  ], "julian");
  assert.deepEqual([...h.querySelectorAll(".seat")].map((e) => (e as HTMLElement).title),
    ["writing as JULIAN — you", "cc/a", "cc/b"]);
});

test("a hostile agent id cannot escape the row", () => {
  const h = host();
  const hostile = `<img src=x onerror="alert(1)">`;
  renderRoster(h, [{ agent: hostile, since: 1 }], "julian");
  assert.equal(h.querySelectorAll("img").length, 0, "no element was injected");
  assert.equal((h.querySelector(".seat") as HTMLElement).title, hostile, "carried as text, not markup");
  assert.equal(h.innerHTML.includes("<img"), false);
});

test("re-rendering replaces rather than accumulates", () => {
  const h = host();
  renderRoster(h, [{ agent: "julian", since: 1 }], "julian");
  renderRoster(h, [{ agent: "julian", since: 1 }, { agent: "cc/x", since: 2 }], "julian");
  assert.equal(h.querySelectorAll(".seat").length, 2);
});

// jsdom reports style.color in rgb() form; agentColor returns hex.
const hexToRgb = (hex: string): string => {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
};
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --import tsx --test /Users/juliankrispel/projects/zettel/tools/homepage/web/presence.test.ts`
Expected: FAIL — `Cannot find module './presence.ts'`.

- [ ] **Step 3: Write `presence.ts`**

Create `tools/homepage/web/presence.ts`:

```ts
import { agentColor } from "./attribution.ts";

export type Seat = { agent: string; since: number };

// The last path segment's first alphanumeric: `cc/confident-pasteur` → C, `julian` → J. Two
// sessions can share an initial, which is why the square also carries colour and a hover name
// — neither signal is load-bearing alone.
const initialOf = (agent: string): string => {
  const seg = agent.split("/").pop() ?? agent;
  const ch = [...seg].find((c) => /[a-z0-9]/i.test(c)) ?? "?";
  return ch.toUpperCase();
};

// Renders the connected seats into `host`. Self carries `.self` (a hairline double-border in
// CSS, never a fill) and a title answering WHOSE PEN this tab holds — a different question
// from who is here, and the one the borrowed-tab incident turned on: `main.ts` takes the
// acting identity from a URL parameter, so a tab parked on another agent's URL writes as that
// agent. Text goes in through `textContent`/`title` only — there is no innerHTML path here.
export const renderRoster = (host: HTMLElement, seats: readonly Seat[], self: string): void => {
  host.textContent = "";
  const ordered = [...seats].sort((a, b) =>
    a.agent === self ? -1 : b.agent === self ? 1 : a.since - b.since || a.agent.localeCompare(b.agent));
  for (const s of ordered) {
    const el = host.ownerDocument.createElement("span");
    el.className = s.agent === self ? "seat self" : "seat";
    const colour = agentColor(s.agent);
    el.style.color = colour;
    el.style.borderColor = colour;
    el.textContent = initialOf(s.agent);
    el.title = s.agent === self ? `writing as ${s.agent.toUpperCase()} — you` : s.agent;
    host.appendChild(el);
  }
};
```

- [ ] **Step 4: Run to verify they pass**

Run: `node --import tsx --test /Users/juliankrispel/projects/zettel/tools/homepage/web/presence.test.ts`
Expected: 5 PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/homepage/web/presence.ts tools/homepage/web/presence.test.ts
git commit -m "feat(homepage/web): the roster render, with self marked as whose pen

The row answers who is here; self's mark answers whose pen this tab holds. main.ts takes the
acting identity from a URL param, so a parked tab writes as another agent — that happened, and
the masthead label was the only surface that could have caught it. Gate fails if self renders
identically to a peer. textContent/title only, no innerHTML path."
```

---

### Task 5: Wire the row into the masthead, and give `flash` its own home

**Files:**
- Modify: `tools/homepage/web/index.html:125` (styles) and `:147` (markup)
- Modify: `tools/homepage/web/main.ts:48`, `:102`, `:404`
- Modify: `tools/homepage/web/masthead.test.ts`

**Interfaces:**
- Consumes: `renderRoster` and `Seat` from Task 4; the `presence` wire frame from Task 3.
- Produces: nothing further.

**The landmine:** `flash()` (`main.ts:404`) borrows the `.who` span — it saves `textContent`, writes a message, and restores after 1400 ms. If the roster lives in `.who`, every validation message silently wipes the squares and restores them as flat text. The roster therefore gets its **own** `#seats` element, and `.who` stays exactly what it now is: the flash register, empty at rest.

- [ ] **Step 1: Write the failing test**

Replace the body of `tools/homepage/web/masthead.test.ts` with:

```ts
// tools/homepage/web/masthead.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";

test("masthead markup: undo/redo are glyphs, roster host present, flash register separate", () => {
  const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
  const dom = new JSDOM(html);
  const d = dom.window.document;
  assert.equal(d.getElementById("tUndo")!.textContent, "↶");
  assert.equal(d.getElementById("tRedo")!.textContent, "↷");
  assert.ok(d.getElementById("seats"), "roster host present");
  const who = d.querySelector("#runhead .who")!;
  assert.equal(who.textContent, "", "the flash register is empty at rest — identity moved to the roster");
});

test("main.ts no longer writes a 'writing as' label into the flash register", () => {
  // The label lives in main.ts, not index.html — asserting its absence from the markup would
  // pass no matter what. Read the module that actually sets it.
  const main = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  assert.doesNotMatch(main, /writing as \$\{AGENT\}/, "identity moved to the roster");
  assert.match(main, /events\?as=\$\{encodeURIComponent\(AGENT\)\}/, "this tab names itself on the SSE channel");
});

test("masthead styles: self's mark is a hairline double-border, never a fill", () => {
  const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
  assert.match(html, /\.seat\.self\s*\{[^}]*box-shadow[^}]*inset/, "double-border via inset box-shadow");
  assert.doesNotMatch(html, /\.seat\.self\s*\{[^}]*background(-color)?:\s*(?!transparent)/, "never a fill");
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --import tsx --test /Users/juliankrispel/projects/zettel/tools/homepage/web/masthead.test.ts`
Expected: FAIL — `roster host present` (no `#seats` element yet).

- [ ] **Step 3: Add the markup and styles**

In `tools/homepage/web/index.html`, replace line 147:

```html
    <div id="runhead"><span class="who"></span><a id="tDeleted">show deleted</a><a id="tUndo" title="undo">↶</a><a id="tRedo" title="redo">↷</a></div>
```

with:

```html
    <div id="runhead"><span id="seats"></span><span class="who"></span><a id="tDeleted">show deleted</a><a id="tUndo" title="undo">↶</a><a id="tRedo" title="redo">↷</a></div>
```

And after line 125 (the `#runhead .who` rule), add:

```css
      /* the collaborator row: a printer's mark, not a chat avatar — this page has no
         photographs and no bevels. Self's double-border answers whose pen, which is a
         different question from who is here. */
      #seats { display: inline-flex; gap: 5px; margin-right: 0.7rem; vertical-align: middle; }
      #seats .seat { width: 18px; height: 18px; border: 1px solid rgba(141,134,122,0.5);
        display: inline-flex; align-items: center; justify-content: center; font-size: 10px;
        letter-spacing: 0.04em; font-style: normal; cursor: default; animation: seatArrive .16s ease-out; }
      #seats .seat.self { box-shadow: inset 0 0 0 1px #fdfbf5, inset 0 0 0 2px currentColor; }
      @keyframes seatArrive { from { opacity: 0 } to { opacity: 1 } }
      @media (prefers-reduced-motion: reduce) { #seats .seat { animation: none } }
```

- [ ] **Step 4: Wire main.ts**

In `tools/homepage/web/main.ts`:

Add to the imports near the other `./` imports:

```ts
import { renderRoster, type Seat } from "./presence.ts";
```

Delete line 48 entirely:

```ts
$("runhead").querySelector(".who")!.textContent = `writing as ${AGENT}`;
```

Replace line 102:

```ts
const connect = () => { const es = new EventSource(`${BUTLER}/events`); es.addEventListener("txn", () => void refresh()); };
```

with:

```ts
// `?as=` is how this tab appears in everyone's roster — the same channel a `zettel watch`
// will use. Presence is ephemeral and butler-held; it never reaches the record (§5).
const connect = () => {
  const es = new EventSource(`${BUTLER}/events?as=${encodeURIComponent(AGENT)}`);
  es.addEventListener("txn", () => void refresh());
  es.addEventListener("presence", (e) =>
    renderRoster($("seats"), JSON.parse((e as MessageEvent).data) as Seat[], AGENT));
};
```

Leave `flash` (line 404) untouched — it now saves and restores an empty string, which is correct: identity lives in the roster and `.who` is the flash register alone.

- [ ] **Step 5: Run the web suite**

Run: `node --import tsx --test '/Users/juliankrispel/projects/zettel/tools/homepage/web/'*.test.ts`
Expected: all PASS, including the two updated masthead tests and Task 4's five.

- [ ] **Step 6: Typecheck the web app**

Run: `npm --prefix /Users/juliankrispel/projects/zettel/tools/homepage run typecheck:web`
Expected: no errors.

- [ ] **Step 7: Prove the golden gate is untouched**

Run: `node --import tsx --test '/Users/juliankrispel/projects/zettel/tools/homepage/test/'*.test.ts`
Expected: all PASS — `renderHomepage(extract(html)) ≡ html` still byte-identical. This slice is overlay chrome in the collab app; `site/index.html` must not move.

- [ ] **Step 8: Commit**

```bash
git add tools/homepage/web/index.html tools/homepage/web/main.ts tools/homepage/web/masthead.test.ts
git commit -m "feat(homepage/web): the collaborator row replaces 'writing as'

The roster gets its OWN element: flash() borrows the .who span and restores its textContent
after 1400ms, so a roster living there would be silently wiped by every validation message.
.who stays the flash register, empty at rest. Connects with ?as= so this tab appears in
everyone's roster — the same channel a zettel watch will use."
```

---

### Task 6: Browser-verify the row against a live butler

Not a code task — the acceptance evidence. Existence is not operability; this slice's own spec was reopened once for scoring presence of code rather than a walked path.

**Files:** none modified.

- [ ] **Step 1: Start a butler on a scratch copy of a doc directory**

Never point this at `site/homepage.zettel`. Make a copy:

```bash
cp -R /Users/juliankrispel/projects/zettel/site/homepage.zettel /tmp/presence-check.zettel
node /Users/juliankrispel/projects/zettel/tools/butler/src/index.ts /tmp/presence-check.zettel 4321
```

- [ ] **Step 2: Serve the web app**

```bash
npm --prefix /Users/juliankrispel/projects/zettel/tools/homepage run web
```

- [ ] **Step 3: Open two tabs under different identities**

Open the served page twice: once with `?agent=julian`, once with `?agent=cc/second-session`.

- [ ] **Step 4: Confirm, with a real cascade read, not a source read**

In each tab, confirm: two squares appear; the one matching that tab's `?agent=` carries the double-border and hovers `writing as … — you`; the other does not. Close one tab and confirm the other's row drops to one square. Read `getComputedStyle` on the self square to confirm the `box-shadow` inset actually resolves — the panel slice was bitten twice by rules that looked right in source and lost in the cascade.

- [ ] **Step 5: Confirm the record was not touched**

```bash
git -C /Users/juliankrispel/projects/zettel status --short site/homepage.zettel
```

Expected: no output. Presence wrote nothing.

- [ ] **Step 6: Record the evidence**

Update board row 14's Landed column with the merge commit and one sentence of what was seen in the browser — not "the code exists".

---

## Self-Review

**Spec coverage.** Part A → Tasks 1–2 (derivation, refusal, primary-checkout null, `wx`, shared-seat note). Part B → Task 3 (`?as=`, roster, dedupe-with-earliest-`since`, drop-on-close, anonymous connections, no-record-write gate). Part C → Tasks 4–5 (monogram square, `agentColor`, self mark and title, self-first ordering, house fade, `writing as` removed). Gates 1–4 → Task 2 steps 1/4/6/7 and Task 1. Gates 5–6 → Task 3. Gates 7–9 → Tasks 4–5. Gate 10 → Task 5 step 7. Acceptance → Task 6.

**Deliberately not covered, and why:** the "composing…" state, mentions, `zettel watch`, and the authorship view are all out of scope per the spec. The `war-stories.md` entry for the borrowed-pen incident is flagged in the spec for Julian — it needs his firsthand account, not my reconstruction.

**Type consistency.** `Seat = { agent: string; since: number }` is defined in Task 4's `presence.ts` and matches the butler's emitted shape in Task 3 and the `JSON.parse` cast in Task 5. `renderRoster(host, seats, self)` has the same three-parameter signature in Task 4's tests, its implementation, and Task 5's call site. `deriveAgent`/`readAgent` signatures match between Task 2's tests and implementation; `readAgent`'s second parameter is a cwd in both.

**One judgement call worth flagging to a reviewer:** Task 3 sends a snapshot frame to every newly connected client, which is slightly more than spec gate 5's "emits presence only on change". Without it a client that connects to a quiet document sees an empty row until someone else moves. The change-gate still governs broadcasts to *all* clients; the snapshot goes only to the new one.
