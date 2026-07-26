# `zettel watch` — the doorbell — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `watch` verb in `tools/zettel-cli` that notices a txn mentioning its own seat and either leaves it for the live session holding that seat or spawns `claude -p` to answer it.

**Architecture:** Four small pure-ish modules behind one verb — `decide` (is this a wake?), `seen` (notice new files without replaying history), `queue` (collapse a burst into one dispatch, keeping every summons), `dispatch` (route on the presence roster, build the pointer). The watcher holds **no document**: every decision is made from the txn JSON alone, so it cannot drift from the record. The spawn is injected as a function, so no test ever launches a process.

**Tech Stack:** Node 22 (native TS type-stripping via `--import tsx`), `node:test` + `node:assert/strict`, `node:fs` (`fs.watch`), `@zettel/marginalia` (`mentionedSeats`), the existing `tools/zettel-cli` argument and doc-io layers.

**Spec:** `docs/superpowers/specs/2026-07-26-zettel-watch-design.md`. Read it first — particularly Part B (dispatch routes on the roster) and the latency ledger.

## Global Constraints

- **The watcher never loads a document.** Every decision uses the parsed txn envelope only. No `loadDoc`, no `Client`, no projection.
- **Append-only record.** Nothing in this plan writes to `site/homepage.zettel`. Tests use `mkdtempSync` tmp dirs exclusively.
- **Identity is structural.** `watch` resolves its seat through the existing `requireAgent()` chain (`--agent` → `ZETTEL_AGENT` → derived `cc/<worktree>`) and refuses without one. There is no shared default seat.
- **The log line must never claim `delivered`.** `watch` knows a seat is *held*, not that anyone is reading. Wording is `awaiting <seat> (holder owns the poll)` (spec gate 13).
- **Dedupe the session, never the summons.** A collapsed batch carries *every* waking filename (spec gate 5).
- **Envelope shape** (verified against the live record): flat `{ tv, agent, range, seq, meta, ops }`. `mentionedSeats` reads `.ops`, so the parsed envelope is passed to it directly — there is no nested `txn` key.
- **Test runner:** `node --import tsx --test tools/zettel-cli/test/<file>` from the repo root, or `npm test` inside `tools/zettel-cli`.
- Comment density and voice: match the surrounding CLI modules (`args.ts`, `doc-io.ts`) — explain *why*, not *what*.

---

### Task 1: `GET /roster` on the butler

**Files:**
- Modify: `tools/butler/src/server.ts` (routing block ~line 214-224)
- Test: `tools/butler/test/roster.test.ts` (create)

**Interfaces:**
- Consumes: nothing.
- Produces: `GET /roster` → `200 application/json`, body identical to the `presence` frame payload: a JSON array of `{ agent: string, since: number }`, sorted by `since` then `agent`. Task 5's `fetchRoster` consumes this.

The butler already builds exactly this string in `rosterJson()` (server.ts ~line 176). This task exposes it as a one-shot read so `watch` can stay connectionless.

- [ ] **Step 1: Write the failing test**

Create `tools/butler/test/roster.test.ts`. Follow the existing integration style in `tools/butler/test/` — real tmp dirs, `listen(srv)` on port 0.

```ts
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createButler } from "../src/server.ts";

let docDir: string;
let server: Server;
let port: number;

const listen = (srv: Server): Promise<number> =>
  new Promise((res) => srv.listen(0, () => res((srv.address() as AddressInfo).port)));

beforeEach(async () => {
  docDir = mkdtempSync(join(tmpdir(), "roster-"));
  mkdirSync(join(docDir, "txns"), { recursive: true });
  writeFileSync(join(docDir, "base.json"), '{"markOps":[],"runs":[],"v":1}');
  server = createButler(docDir);
  port = await listen(server);
});

afterEach(() => {
  server.close();
  rmSync(docDir, { recursive: true, force: true });
});

test("GET /roster is empty when nobody is connected", async () => {
  const res = await fetch(`http://127.0.0.1:${port}/roster`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type")?.includes("application/json"), true);
  assert.deepEqual(await res.json(), []);
});

test("GET /roster names a connected seat, and drops it when the connection closes", async () => {
  const ctl = new AbortController();
  const ev = await fetch(`http://127.0.0.1:${port}/events?as=cc/probe`, { signal: ctl.signal });
  // The roster is populated as the SSE handler registers; read one frame to be sure it has.
  const reader = ev.body!.getReader();
  await reader.read();

  const seats = (await (await fetch(`http://127.0.0.1:${port}/roster`)).json()) as { agent: string }[];
  assert.deepEqual(seats.map((s) => s.agent), ["cc/probe"]);

  ctl.abort();
  // The butler clears the seat on the connection's `close` event; poll briefly rather than sleep
  // a fixed amount, so this does not become a timing-flaky test on a loaded machine.
  for (let i = 0; i < 50; i++) {
    const now = (await (await fetch(`http://127.0.0.1:${port}/roster`)).json()) as unknown[];
    if (now.length === 0) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail("seat was still in the roster one second after the connection closed");
});

// § 5 fence, asserted rather than assumed — the form row 14 used for presence.
test("GET /roster writes no record byte", async () => {
  const before = readdirSync(join(docDir, "txns")).length;
  await fetch(`http://127.0.0.1:${port}/roster`);
  assert.equal(readdirSync(join(docDir, "txns")).length, before);
});
```

Add `readdirSync` to the `node:fs` import list at the top of the file.

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --import tsx --test tools/butler/test/roster.test.ts`
Expected: FAIL. The first test fails on `assert.equal(res.status, 200)` receiving `404`, because there is no `/roster` route yet.

- [ ] **Step 3: Add the route**

In `tools/butler/src/server.ts`, inside the `createServer` callback, add the route immediately after the `/txns` line:

```ts
    if (req.method === "GET" && path === "/txns") return handleGetTxns(res, txnsDir, url.searchParams.get("since"));
    // A one-shot read of the SAME in-memory roster the `presence` frames carry. `zettel watch`
    // routes its dispatch on this (spec Part B) and must stay connectionless: holding an SSE
    // stream open purely to learn who is connected would reintroduce the reconnect concern the
    // directory-watch transport exists to delete. Reads butler state only — never a record byte
    // (§ 5: presence is ephemeral).
    if (req.method === "GET" && path === "/roster") {
      res.writeHead(200, { ...CORS, "content-type": "application/json" });
      return void res.end(rosterJson());
    }
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --import tsx --test tools/butler/test/roster.test.ts`
Expected: PASS, 3/3.

Then the whole butler suite, to confirm nothing regressed:
Run: `node --import tsx --test tools/butler/test/*.test.ts`
Expected: PASS. Baseline before this task is 20 tests; expect 23.

- [ ] **Step 5: Commit**

```bash
git add tools/butler/src/server.ts tools/butler/test/roster.test.ts
git commit -m "feat(butler): GET /roster — a one-shot snapshot of the presence roster

zettel watch routes its dispatch on the roster (spec Part B) and must stay
connectionless; holding /events open just to learn who is connected would
reintroduce the reconnect concern the directory-watch transport deletes.
Reads butler state only — the § 5 fence is asserted, not assumed."
```

---

### Task 2: `decideWake` — is this txn a summons?

**Files:**
- Create: `tools/zettel-cli/src/watch/decide.ts`
- Test: `tools/zettel-cli/test/watch-decide.test.ts`

**Interfaces:**
- Consumes: `mentionedSeats` from `@zettel/marginalia` (already a dependency of `@zettel-tools/zettel-cli`).
- Produces:
  ```ts
  export interface Wake { readonly file: string; readonly from: string }
  export const decideWake: (file: string, json: string, self: string) => Wake | null
  ```
  Tasks 4, 5 and 6 consume `Wake`.

Covers spec gates 2 (self-skip), 3 (other-seat skip), 4 (mention wakes), 9 (malformed quarantined).

- [ ] **Step 1: Write the failing test**

Create `tools/zettel-cli/test/watch-decide.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { decideWake } from "../src/watch/decide.ts";

const SELF = "cc/confident-pasteur-d734d6";

// The envelope is flat — { tv, agent, range, seq, meta, ops } — verified against the live
// record. `mentionedSeats` reads `.ops`, so the parsed envelope is what it receives.
const envelope = (agent: string, mentions: string[]): string =>
  JSON.stringify({
    tv: 0,
    agent,
    range: "0",
    seq: 1,
    meta: { agent, origin: "reply", time: 0 },
    ops: [
      {
        insert: {
          content: mentions.map((seat) => ({
            kind: "object",
            objectType: "mention",
            props: { seat },
          })),
        },
      },
    ],
  });

test("a txn mentioning my seat is a wake, and names who summoned me", () => {
  const got = decideWake("julian.800-817.json", envelope("julian", [SELF]), SELF);
  assert.deepEqual(got, { file: "julian.800-817.json", from: "julian" });
});

test("my OWN txn is never a wake, even when it mentions me — or I answer myself in a loop", () => {
  assert.equal(decideWake("cc/mine.0.json", envelope(SELF, [SELF]), SELF), null);
});

test("a txn mentioning a different seat is not my summons", () => {
  assert.equal(decideWake("julian.9.json", envelope("julian", ["advisor/claude"]), SELF), null);
});

test("a txn mentioning several seats including mine is a wake", () => {
  const got = decideWake("julian.9.json", envelope("julian", ["advisor/claude", SELF]), SELF);
  assert.equal(got?.from, "julian");
});

test("a txn mentioning nobody is not a wake", () => {
  assert.equal(decideWake("julian.9.json", envelope("julian", []), SELF), null);
});

// Loader-quarantine posture (row 2): a hostile or truncated file must be skipped, never throw —
// one bad file must not stop the doorbell answering the next one.
test("malformed JSON is quarantined, not thrown", () => {
  assert.equal(decideWake("bad.json", "{ this is not json", SELF), null);
});

test("an envelope with no string agent is quarantined", () => {
  assert.equal(decideWake("bad.json", JSON.stringify({ ops: [] }), SELF), null);
});

test("an envelope whose ops are not an array is quarantined", () => {
  assert.equal(decideWake("bad.json", JSON.stringify({ agent: "julian", ops: "nope" }), SELF), null);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --import tsx --test tools/zettel-cli/test/watch-decide.test.ts`
Expected: FAIL — `Cannot find module '../src/watch/decide.ts'`.

- [ ] **Step 3: Write the implementation**

Create `tools/zettel-cli/src/watch/decide.ts`:

```ts
import { mentionedSeats } from "@zettel/marginalia";

/** A txn that summons this seat: which file it was, and who wrote it. */
export interface Wake {
  readonly file: string;
  readonly from: string;
}

// Is this txn file a summons for `self`? Decided from the ENVELOPE ALONE — no document is
// loaded, which is the whole architectural point (spec, § "Decide, cheaply"): a watcher that
// holds no document gets convergence for free and cannot drift from the record.
//
// Two skips, for different reasons:
//   - `agent === self` — a reply this seat wrote is itself a new file, so answering it would
//     loop forever. This is the only rule standing between the doorbell and a runaway.
//   - anything unparseable — one hostile or half-written file must never stop the doorbell
//     answering the next one (the loader-quarantine posture of row 2). `fs.watch` can also fire
//     on a file that is still being written, so a parse failure here is EXPECTED traffic, not an
//     error condition; the reconcile sweep will see the completed file and re-offer it.
export const decideWake = (file: string, json: string, self: string): Wake | null => {
  let env: unknown;
  try {
    env = JSON.parse(json);
  } catch {
    return null;
  }
  const agent = (env as { agent?: unknown } | null)?.agent;
  if (typeof agent !== "string") return null;
  if (agent === self) return null;
  // mentionedSeats is defensive by contract (unique, and `[]` for anything it cannot read),
  // so a malformed `ops` needs no separate guard here — it simply mentions nobody.
  if (!mentionedSeats(env).includes(self)) return null;
  return { file, from: agent };
};
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --import tsx --test tools/zettel-cli/test/watch-decide.test.ts`
Expected: PASS, 8/8.

- [ ] **Step 5: Prove the self-skip is load-bearing (mutation check)**

Temporarily delete the line `if (agent === self) return null;` and re-run.
Expected: the test *"my OWN txn is never a wake"* FAILS. Restore the line and confirm 8/8 again.

This is the house's standing discipline (`docs/task-board.md`, "Gates: red-first, then mutation"): red-first proves a gate can fail, deleting the guarded line proves it fails for the *right* reason.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/watch/decide.ts tools/zettel-cli/test/watch-decide.test.ts
git commit -m "feat(zettel-cli): decideWake — a summons is decided from the envelope alone

No document is loaded: the watcher holds no state, so it cannot drift. Skips
its own txns (or it answers itself in a loop) and quarantines anything
unparseable — fs.watch fires on half-written files, so a parse failure is
expected traffic, not an error. Self-skip mutation-checked."
```

---

### Task 3: `seen` — notice new files without replaying history

**Files:**
- Create: `tools/zettel-cli/src/watch/seen.ts`
- Test: `tools/zettel-cli/test/watch-seen.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces:
  ```ts
  export const listTxnFiles: (txnsDir: string) => string[]   // repo-relative to txns/, .json only, recursive
  export interface Feed { stop(): void }
  export const startFeed: (
    txnsDir: string,
    seen: Set<string>,
    onNew: (file: string) => void,
    opts?: { sweepMs?: number },
  ) => Feed
  ```
  Task 6 consumes both.

Covers spec gates 1 (seeded start), 7 (duplicate event is a no-op), 8 (sweep finds what `fs.watch` missed).

- [ ] **Step 1: Write the failing test**

Create `tools/zettel-cli/test/watch-seen.test.ts`:

```ts
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listTxnFiles, startFeed, type Feed } from "../src/watch/seen.ts";

let dir: string;
let txns: string;
let feed: Feed | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "watch-seen-"));
  txns = join(dir, "txns");
  mkdirSync(join(txns, "cc"), { recursive: true });
});

afterEach(() => {
  feed?.stop();
  feed = null;
  rmSync(dir, { recursive: true, force: true });
});

const write = (rel: string, body = "{}"): void => writeFileSync(join(txns, rel), body);

// Poll for a condition instead of sleeping a fixed amount — fs.watch latency varies by
// platform and load, and a fixed sleep is how this suite would become flaky.
const until = async (cond: () => boolean, ms = 2000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail("condition not met in time");
};

test("listTxnFiles finds nested agent directories and ignores non-json", () => {
  write("julian.1.json");
  write("cc/agent.2.json");
  write("notes.txt");
  assert.deepEqual(listTxnFiles(txns).sort(), ["cc/agent.2.json", "julian.1.json"]);
});

// THE gate that matters most: the live record holds 165 txns, several mentioning a live seat.
// A watcher that replays history answers all of them at once.
test("a feed seeded from the directory reports NOTHING for files that already existed", async () => {
  write("julian.1.json");
  write("cc/agent.2.json");
  const seen = new Set(listTxnFiles(txns));
  const got: string[] = [];
  feed = startFeed(txns, seen, (f) => got.push(f), { sweepMs: 20 });
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(got, []);
});

test("a file created after the feed starts is reported exactly once", async () => {
  const seen = new Set(listTxnFiles(txns));
  const got: string[] = [];
  feed = startFeed(txns, seen, (f) => got.push(f), { sweepMs: 20 });
  write("julian.3.json");
  await until(() => got.length > 0);
  await new Promise((r) => setTimeout(r, 150)); // let the sweep run several times over
  assert.deepEqual(got, ["julian.3.json"], "the sweep must not re-report a file fs.watch already reported");
});

test("a file in a nested agent directory is reported too", async () => {
  const seen = new Set(listTxnFiles(txns));
  const got: string[] = [];
  feed = startFeed(txns, seen, (f) => got.push(f), { sweepMs: 20 });
  write("cc/agent.4.json");
  await until(() => got.length > 0);
  assert.deepEqual(got, ["cc/agent.4.json"]);
});

// The missed-event path: the sweep is the reason fs.watch's unreliability is survivable.
// Simulated by starting a feed with watching disabled, so ONLY the sweep can find the file.
test("the reconcile sweep reports a file fs.watch never announced", async () => {
  const seen = new Set(listTxnFiles(txns));
  const got: string[] = [];
  feed = startFeed(txns, seen, (f) => got.push(f), { sweepMs: 20, watch: false });
  write("julian.5.json");
  await until(() => got.length > 0);
  assert.deepEqual(got, ["julian.5.json"]);
});

test("stop() ends the sweep — no reports after it returns", async () => {
  const seen = new Set(listTxnFiles(txns));
  const got: string[] = [];
  const f = startFeed(txns, seen, (x) => got.push(x), { sweepMs: 20 });
  f.stop();
  write("julian.6.json");
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(got, []);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --import tsx --test tools/zettel-cli/test/watch-seen.test.ts`
Expected: FAIL — `Cannot find module '../src/watch/seen.ts'`.

- [ ] **Step 3: Write the implementation**

Create `tools/zettel-cli/src/watch/seen.ts`:

```ts
import { readdirSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";

export interface Feed {
  stop(): void;
}

// Every `.json` under `txns/`, as paths relative to it. Recursive because slash-prefixed agent
// ids nest on disk: `cc/confident-pasteur-d734d6.0-252.json` is a FILE inside a `cc/` directory,
// not a flat name. A non-recursive listing silently ignores every agent whose id has a prefix.
export const listTxnFiles = (txnsDir: string): string[] => {
  const out: string[] = [];
  const walk = (abs: string, rel: string): void => {
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return; // a directory that vanished mid-walk is not an error worth stopping for
    }
    for (const e of entries) {
      if (e.isDirectory()) walk(join(abs, e.name), rel ? `${rel}/${e.name}` : e.name);
      else if (e.name.endsWith(".json")) out.push(rel ? `${rel}/${e.name}` : e.name);
    }
  };
  walk(txnsDir, "");
  return out;
};

// Reports every txn file that appears AFTER the feed starts, exactly once.
//
// `seen` is supplied by the caller, already seeded from the directory — that seeding is what
// stops a watcher answering years of history on startup, and it is the caller's job precisely so
// it cannot be forgotten silently inside here.
//
// Two sources, one set. `fs.watch` is the fast path and is unreliable in both directions: it
// fires duplicates (often twice per write) and it misses events on some filesystems and network
// mounts. The periodic sweep is the honest floor. Because both go through the same `seen` set,
// a duplicate is a no-op and a miss is merely late — neither needs special handling.
export const startFeed = (
  txnsDir: string,
  seen: Set<string>,
  onNew: (file: string) => void,
  opts?: { sweepMs?: number; watch?: boolean },
): Feed => {
  let stopped = false;

  const offer = (file: string): void => {
    if (stopped || seen.has(file)) return;
    seen.add(file);
    onNew(file);
  };

  const sweep = (): void => {
    for (const f of listTxnFiles(txnsDir)) offer(f);
  };

  let watcher: FSWatcher | undefined;
  if (opts?.watch !== false) {
    try {
      watcher = watch(txnsDir, { recursive: true }, (_event, name) => {
        if (typeof name !== "string" || !name.endsWith(".json")) return;
        offer(name.split("\\").join("/")); // normalise the separator win32 reports
      });
    } catch {
      // Recursive watching is unavailable on this platform/filesystem. Not fatal: the sweep
      // alone is a complete implementation, just a slower one.
    }
  }

  const timer = setInterval(sweep, opts?.sweepMs ?? 2000);
  timer.unref?.(); // never hold the process open on the sweep alone

  return {
    stop: (): void => {
      stopped = true;
      clearInterval(timer);
      watcher?.close();
    },
  };
};
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --import tsx --test tools/zettel-cli/test/watch-seen.test.ts`
Expected: PASS, 6/6.

- [ ] **Step 5: Prove the seeding gate is load-bearing (mutation check)**

In the test *"a feed seeded from the directory reports NOTHING"*, temporarily change
`const seen = new Set(listTxnFiles(txns));` to `const seen = new Set<string>();`.
Expected: that test FAILS, reporting the two pre-existing files. Restore it.

This proves the gate is watching the seeding rather than passing because nothing was written.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/watch/seen.ts tools/zettel-cli/test/watch-seen.test.ts
git commit -m "feat(zettel-cli): the txn feed — seeded start, fs.watch plus a reconcile sweep

Seeding from the directory at startup is what stops a watcher answering years
of history at once; the caller owns it so it cannot be silently forgotten.
fs.watch is unreliable in both directions (duplicates AND misses), so a sweep
shares the same seen-set: a duplicate is a no-op, a miss is merely late.
Recursive because slash-prefixed agent ids nest on disk."
```

---

### Task 4: `queue` — collapse the burst, keep every summons

**Files:**
- Create: `tools/zettel-cli/src/watch/queue.ts`
- Test: `tools/zettel-cli/test/watch-queue.test.ts`

**Interfaces:**
- Consumes: `Wake` from `./decide.ts`.
- Produces:
  ```ts
  export interface Queue {
    add(wake: Wake): void;
    drained(): Promise<void>;   // resolves when no batch is pending or in flight (tests only)
  }
  export const createQueue: (
    dispatch: (wakes: readonly Wake[]) => Promise<void>,
    opts?: { debounceMs?: number },
  ) => Queue
  ```
  Task 6 consumes `createQueue`.

Covers spec gates 5 (one dispatch, **all** filenames) and 6 (serialized, never concurrent).

- [ ] **Step 1: Write the failing test**

Create `tools/zettel-cli/test/watch-queue.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createQueue } from "../src/watch/queue.ts";
import type { Wake } from "../src/watch/decide.ts";

const wake = (n: number): Wake => ({ file: `julian.${n}.json`, from: "julian" });

test("five files landing together produce ONE dispatch that names all five", async () => {
  const batches: string[][] = [];
  const q = createQueue(async (wakes) => { batches.push(wakes.map((w) => w.file)); }, { debounceMs: 20 });

  for (let n = 1; n <= 5; n++) q.add(wake(n));
  await q.drained();

  assert.equal(batches.length, 1, "the SESSION is deduplicated");
  assert.deepEqual(batches[0], [
    "julian.1.json", "julian.2.json", "julian.3.json", "julian.4.json", "julian.5.json",
  ], "the SUMMONS never is — dropping four here would reproduce the 668s failure inside the fix");
});

test("dispatches never overlap: a wake arriving mid-flight waits its turn", async () => {
  let inFlight = 0;
  let maxConcurrent = 0;
  const order: string[][] = [];
  const q = createQueue(async (wakes) => {
    inFlight++;
    maxConcurrent = Math.max(maxConcurrent, inFlight);
    order.push(wakes.map((w) => w.file));
    await new Promise((r) => setTimeout(r, 40));
    inFlight--;
  }, { debounceMs: 10 });

  q.add(wake(1));
  await new Promise((r) => setTimeout(r, 25)); // first batch is now in flight
  q.add(wake(2));
  q.add(wake(3));
  await q.drained();

  assert.equal(maxConcurrent, 1, "at most one dispatch in flight");
  assert.deepEqual(order, [["julian.1.json"], ["julian.2.json", "julian.3.json"]]);
});

test("a wake with no others still dispatches", async () => {
  const batches: string[][] = [];
  const q = createQueue(async (w) => { batches.push(w.map((x) => x.file)); }, { debounceMs: 10 });
  q.add(wake(7));
  await q.drained();
  assert.deepEqual(batches, [["julian.7.json"]]);
});

test("the same file added twice is dispatched once", async () => {
  const batches: string[][] = [];
  const q = createQueue(async (w) => { batches.push(w.map((x) => x.file)); }, { debounceMs: 10 });
  q.add(wake(1));
  q.add(wake(1));
  await q.drained();
  assert.deepEqual(batches, [["julian.1.json"]]);
});

// A dispatch that throws must not wedge the queue — the doorbell has to survive one bad answer.
test("a failing dispatch does not stop the next batch", async () => {
  const seen: string[][] = [];
  const q = createQueue(async (w) => {
    seen.push(w.map((x) => x.file));
    if (seen.length === 1) throw new Error("spawn blew up");
  }, { debounceMs: 10 });

  q.add(wake(1));
  await q.drained();
  q.add(wake(2));
  await q.drained();

  assert.deepEqual(seen, [["julian.1.json"], ["julian.2.json"]]);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --import tsx --test tools/zettel-cli/test/watch-queue.test.ts`
Expected: FAIL — `Cannot find module '../src/watch/queue.ts'`.

- [ ] **Step 3: Write the implementation**

Create `tools/zettel-cli/src/watch/queue.ts`:

```ts
import type { Wake } from "./decide.ts";

export interface Queue {
  add(wake: Wake): void;
  /** Resolves when nothing is pending or in flight. Exists for tests; the verb never awaits it. */
  drained(): Promise<void>;
}

// Debounce a burst into ONE dispatch, and run dispatches one at a time.
//
// The distinction this module exists to hold: **the session is deduplicated, the summons never
// is.** Five files that each mention this seat must produce one spawn — five sessions would race
// each other's counters and waste four model calls — but that one spawn is told about all five
// files. Collapsing to a single filename would mark four mentions seen and surface them to
// nobody, reproducing the 668 s failure inside the machinery built to prevent it.
//
// Serializing is NOT about lost writes: `writeTxn` has used `{ flag: "wx" }` since row 14, so a
// collision fails loudly with EEXIST. It is about not burning two model sessions on one wake,
// and not handing a spawned session a counter that is already doomed.
export const createQueue = (
  dispatch: (wakes: readonly Wake[]) => Promise<void>,
  opts?: { debounceMs?: number },
): Queue => {
  const debounceMs = opts?.debounceMs ?? 250;
  const pending = new Map<string, Wake>(); // keyed by file: the same file twice is one summons
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let idleWaiters: (() => void)[] = [];

  const settle = (): void => {
    if (running || pending.size > 0 || timer !== undefined) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const w of waiters) w();
  };

  const run = async (): Promise<void> => {
    if (running || pending.size === 0) return;
    running = true;
    const batch = [...pending.values()];
    pending.clear();
    try {
      await dispatch(batch);
    } catch (err) {
      // One failed answer must never wedge the doorbell for every later one.
      console.error(`zettel watch: dispatch failed for ${batch.map((w) => w.file).join(", ")}:`, err);
    } finally {
      running = false;
      if (pending.size > 0) void run();
      else settle();
    }
  };

  return {
    add: (wake: Wake): void => {
      pending.set(wake.file, wake);
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void run();
      }, debounceMs);
      timer.unref?.();
    },
    drained: (): Promise<void> =>
      new Promise((resolve) => {
        idleWaiters.push(resolve);
        settle();
      }),
  };
};
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --import tsx --test tools/zettel-cli/test/watch-queue.test.ts`
Expected: PASS, 5/5.

- [ ] **Step 5: Prove the batch-carries-all gate is load-bearing (mutation check)**

Temporarily change `const batch = [...pending.values()];` to `const batch = [[...pending.values()].pop()!];` (carry only the last, the naive debounce).
Expected: the test *"five files landing together produce ONE dispatch that names all five"* FAILS — one filename where five were expected — while the "one dispatch" count still passes. That asymmetry is the point: the old design would have passed a gate that only counted dispatches. Restore the line.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/watch/queue.ts tools/zettel-cli/test/watch-queue.test.ts
git commit -m "feat(zettel-cli): debounce the session, never the summons

Five files mentioning this seat produce ONE dispatch that names all five.
Collapsing to a single filename would mark four mentions seen and surface them
to nobody — the 668s failure reproduced inside the fix for it. Serializing is
about not burning two sessions on one wake, not about lost writes: writeTxn has
been atomic since row 14. A failing dispatch never wedges the queue."
```

---

### Task 5: `dispatch` — route on the roster, build the pointer

**Files:**
- Create: `tools/zettel-cli/src/watch/dispatch.ts`
- Test: `tools/zettel-cli/test/watch-dispatch.test.ts`

**Interfaces:**
- Consumes: `Wake` from `./decide.ts`.
- Produces:
  ```ts
  export const fetchRoster: (butler: string | null, timeoutMs?: number) => Promise<ReadonlySet<string>>
  export type Route =
    | { readonly kind: "await"; readonly seat: string; readonly line: string }
    | { readonly kind: "spawn"; readonly line: string };
  export const routeWake: (self: string, roster: ReadonlySet<string>, wakes: readonly Wake[]) => Route
  export const buildPointer: (dir: string, self: string, wakes: readonly Wake[]) => string
  ```
  Task 6 consumes all three.

Covers spec gates 10 (routing) and 13 (the log line never claims `delivered`), and the pointer half of gate 5.

- [ ] **Step 1: Write the failing test**

Create `tools/zettel-cli/test/watch-dispatch.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPointer, fetchRoster, routeWake } from "../src/watch/dispatch.ts";
import type { Wake } from "../src/watch/decide.ts";

const SELF = "cc/confident-pasteur-d734d6";
const wakes: Wake[] = [
  { file: "julian.800-817.json", from: "julian" },
  { file: "julian.818.json", from: "julian" },
];

test("a seat somebody is holding is left for them — no spawn", () => {
  const r = routeWake(SELF, new Set([SELF, "julian"]), wakes);
  assert.equal(r.kind, "await");
  assert.equal(r.kind === "await" && r.seat, SELF);
});

// Gate 13. `watch` knows the seat is HELD, not that anyone is reading it. A line claiming
// delivery asserts a fact not in evidence — strictly worse than the 668s incident, where at
// least nothing claimed the mention had been picked up.
test("the roster-present log line names the duty and NEVER claims delivery", () => {
  const r = routeWake(SELF, new Set([SELF]), wakes);
  assert.equal(r.line, `awaiting ${SELF} (holder owns the poll)`);
  assert.equal(/deliver/i.test(r.line), false, "watch cannot observe whether the holder looks");
});

test("a seat nobody holds is spawned for", () => {
  const r = routeWake(SELF, new Set(["julian"]), wakes);
  assert.equal(r.kind, "spawn");
});

// No butler, therefore no live sessions connected through one — always-spawn matches the state
// of the world, and the line has to say WHICH branch and WHY.
test("an empty roster spawns, and says why", () => {
  const r = routeWake(SELF, new Set(), wakes);
  assert.equal(r.kind, "spawn");
  assert.match(r.line, /spawn/);
  assert.match(r.line, /roster/);
});

test("fetchRoster returns an empty set when no butler is configured", async () => {
  assert.deepEqual([...(await fetchRoster(null))], []);
});

test("fetchRoster returns an empty set when the butler is unreachable", async () => {
  // Port 1 is reliably closed; the point is that failure is defined, not thrown.
  assert.deepEqual([...(await fetchRoster("http://127.0.0.1:1", 200))], []);
});

// The pointer half of gate 5: the session must know every door it was called to.
test("the pointer names the record dir and EVERY waking file with its sender", () => {
  const p = buildPointer("/rec/homepage.zettel", SELF, wakes);
  assert.match(p, /\/rec\/homepage\.zettel/);
  assert.match(p, /julian\.800-817\.json/);
  assert.match(p, /julian\.818\.json/);
  assert.match(p, /julian/);
  assert.match(p, new RegExp(SELF.replace(/\//g, "\\/")));
});

test("the pointer tells the session to read and reply through the CLI, not to guess", () => {
  const p = buildPointer("/rec", SELF, [wakes[0]!]);
  assert.match(p, /zettel read/);
  assert.match(p, /zettel reply/);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --import tsx --test tools/zettel-cli/test/watch-dispatch.test.ts`
Expected: FAIL — `Cannot find module '../src/watch/dispatch.ts'`.

- [ ] **Step 3: Write the implementation**

Create `tools/zettel-cli/src/watch/dispatch.ts`:

```ts
import type { Wake } from "./decide.ts";

// The presence roster IS the dispatch table (spec Part B). A one-shot read: `watch` stays
// connectionless, because holding an SSE stream open purely to learn who is connected would
// reintroduce the reconnect concern the directory-watch transport exists to delete.
//
// Failure is DEFINED, not incidental: no butler configured, unreachable, slow, or malformed all
// mean "empty roster", which routes to always-spawn. That is the correct unattended behaviour and
// it matches the state of the world — no butler, therefore no live sessions connected through one.
export const fetchRoster = async (butler: string | null, timeoutMs = 1500): Promise<ReadonlySet<string>> => {
  if (butler === null) return new Set();
  try {
    const res = await fetch(`${butler.replace(/\/$/, "")}/roster`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return new Set();
    const seats = (await res.json()) as unknown;
    if (!Array.isArray(seats)) return new Set();
    return new Set(
      seats
        .map((s) => (s as { agent?: unknown } | null)?.agent)
        .filter((a): a is string => typeof a === "string"),
    );
  } catch {
    return new Set();
  }
};

export type Route =
  | { readonly kind: "await"; readonly seat: string; readonly line: string }
  | { readonly kind: "spawn"; readonly line: string };

// Dispatch rule: roster-present → leave it for the holder; roster-absent → spawn.
//
// This dissolves two-writers-on-one-seat STRUCTURALLY rather than by discipline — `watch` never
// starts a second session on an occupied seat, so the state cannot be reached by this path.
//
// The wording of `line` is a gate, not a detail (spec gate 13). `watch` knows the seat is HELD;
// it cannot observe whether the holder ever looks. Saying "delivered" would assert a fact not in
// evidence and would be worse than saying nothing — a black hole that reports success. The
// residual risk is real and named in the spec: v0's present branch is only as good as the
// holder's manners (CLAUDE.md carries the covenant), which is exactly why the v1 `event: mention`
// frame exists.
export const routeWake = (self: string, roster: ReadonlySet<string>, wakes: readonly Wake[]): Route => {
  const files = wakes.map((w) => w.file).join(", ");
  if (roster.has(self)) {
    return { kind: "await", seat: self, line: `awaiting ${self} (holder owns the poll)` };
  }
  const why = roster.size === 0 ? "roster empty or unreachable" : `${self} not in roster`;
  return { kind: "spawn", line: `spawn for ${self} — ${why} [${files}]` };
};

// What the spawned session is told: WHERE the record is, EVERY file that woke us, and who sent
// each. Nothing else — no thread text, no projection. Building a txn → thread-handle mapping
// would require loading the document, the exact coupling this design deletes; the session runs
// `zettel read` itself, exactly as an operator session would.
export const buildPointer = (dir: string, self: string, wakes: readonly Wake[]): string => {
  const summons = wakes.map((w) => `  - ${w.file} (from ${w.from})`).join("\n");
  return [
    `You are ${self}, answering a mention in the Zettel record at ${dir}.`,
    ``,
    `You were summoned by ${wakes.length === 1 ? "this transaction" : `these ${wakes.length} transactions`}:`,
    summons,
    ``,
    `Read CLAUDE.md first. Then find the thread(s) with:`,
    `  zettel read ${dir} --comments`,
    `and answer in your own voice with:`,
    `  zettel reply ${dir} <thread-handle> <markdown>`,
    ``,
    `Reply to every thread you were summoned to, then stop. Do not resolve threads you did not`,
    `open. If a mention does not actually ask you anything, it is fine to answer briefly.`,
  ].join("\n");
};
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --import tsx --test tools/zettel-cli/test/watch-dispatch.test.ts`
Expected: PASS, 8/8.

- [ ] **Step 5: Prove the routing gate is load-bearing (mutation check)**

Temporarily change `if (roster.has(self))` to `if (false)`.
Expected: *"a seat somebody is holding is left for them"* and the gate-13 wording test both FAIL. Restore.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/watch/dispatch.ts tools/zettel-cli/test/watch-dispatch.test.ts
git commit -m "feat(zettel-cli): dispatch routes on the roster; the pointer names every summons

roster-present -> leave it for the holder, roster-absent -> spawn. This makes
two-writers-on-one-seat structurally unreachable rather than guarded against.
The log line says 'awaiting <seat> (holder owns the poll)' and never
'delivered': watch knows a seat is HELD, not that anyone is reading, and a
black hole that reports success is worse than one that doesn't. Roster failure
is defined — unconfigured, unreachable or malformed all mean empty, therefore
spawn, and the line says which branch and why."
```

---

### Task 6: The `watch` verb — wiring, `--dry-run`, and the async error posture

**Files:**
- Create: `tools/zettel-cli/src/watch/index.ts`
- Modify: `tools/zettel-cli/src/index.ts` (usage text ~line 213-222; dispatch block ~line 226-237)
- Test: `tools/zettel-cli/test/watch-verb.test.ts`

**Interfaces:**
- Consumes: `decideWake`/`Wake` (Task 2), `listTxnFiles`/`startFeed` (Task 3), `createQueue` (Task 4), `fetchRoster`/`routeWake`/`buildPointer` (Task 5).
- Produces:
  ```ts
  export interface WatchOpts {
    readonly butler?: string | null;
    readonly dryRun?: boolean;
    readonly debounceMs?: number;
    readonly sweepMs?: number;
    readonly log?: (line: string) => void;
    readonly spawn?: (prompt: string) => Promise<void>;
    readonly rosterOf?: (butler: string | null) => Promise<ReadonlySet<string>>;
  }
  export interface Watcher { stop(): void }
  export const runWatch: (dir: string, self: string, opts?: WatchOpts) => Watcher
  ```
  `spawn` and `rosterOf` are injected so **no test ever launches a process or needs a butler**.

Covers spec gate 11 (identity refusal) and wires gates 1–10, 13 end to end.

- [ ] **Step 1: Write the failing test**

Create `tools/zettel-cli/test/watch-verb.test.ts`:

```ts
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWatch, type Watcher } from "../src/watch/index.ts";

const SELF = "cc/confident-pasteur-d734d6";

let dir: string;
let w: Watcher | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "watch-verb-"));
  mkdirSync(join(dir, "txns", "cc"), { recursive: true });
  writeFileSync(join(dir, "base.json"), '{"markOps":[],"runs":[],"v":1}');
});

afterEach(() => {
  w?.stop();
  w = null;
  rmSync(dir, { recursive: true, force: true });
});

const mention = (agent: string, seats: string[]): string =>
  JSON.stringify({
    tv: 0, agent, range: "0", seq: 1,
    meta: { agent, origin: "reply", time: 0 },
    ops: [{ insert: { content: seats.map((seat) => ({ kind: "object", objectType: "mention", props: { seat } })) } }],
  });

const write = (rel: string, body: string): void => writeFileSync(join(dir, "txns", rel), body);

const until = async (cond: () => boolean, ms = 2000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail("condition not met in time");
};

test("a mention arriving after start spawns, with a pointer naming the file", async () => {
  const prompts: string[] = [];
  w = runWatch(dir, SELF, {
    spawn: async (p) => { prompts.push(p); },
    rosterOf: async () => new Set(),        // nobody holds the seat
    debounceMs: 10, sweepMs: 20,
  });
  write("julian.5.json", mention("julian", [SELF]));
  await until(() => prompts.length > 0);
  assert.match(prompts[0]!, /julian\.5\.json/);
  assert.match(prompts[0]!, new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

// The gate that matters most, end to end.
test("mentions ALREADY in the record when the watcher starts spawn nothing", async () => {
  write("julian.1.json", mention("julian", [SELF]));
  write("cc/other.2.json", mention("cc/other", [SELF]));
  const prompts: string[] = [];
  w = runWatch(dir, SELF, {
    spawn: async (p) => { prompts.push(p); },
    rosterOf: async () => new Set(),
    debounceMs: 10, sweepMs: 20,
  });
  await new Promise((r) => setTimeout(r, 250));
  assert.deepEqual(prompts, []);
});

test("a txn this seat wrote itself never spawns, even mentioning itself", async () => {
  const prompts: string[] = [];
  w = runWatch(dir, SELF, {
    spawn: async (p) => { prompts.push(p); },
    rosterOf: async () => new Set(),
    debounceMs: 10, sweepMs: 20,
  });
  write("cc/self.9.json", mention(SELF, [SELF]));
  await new Promise((r) => setTimeout(r, 250));
  assert.deepEqual(prompts, []);
});

test("when the seat is HELD, nothing spawns and the log does not claim delivery", async () => {
  const prompts: string[] = [];
  const lines: string[] = [];
  w = runWatch(dir, SELF, {
    spawn: async (p) => { prompts.push(p); },
    rosterOf: async () => new Set([SELF]),   // a live session holds it
    log: (l) => lines.push(l),
    debounceMs: 10, sweepMs: 20,
  });
  write("julian.5.json", mention("julian", [SELF]));
  await until(() => lines.some((l) => l.includes("awaiting")));
  assert.deepEqual(prompts, [], "the holder answers; watch must not start a second session");
  assert.equal(lines.some((l) => /deliver/i.test(l)), false);
});

test("--dry-run decides and logs but never spawns", async () => {
  const prompts: string[] = [];
  const lines: string[] = [];
  w = runWatch(dir, SELF, {
    spawn: async (p) => { prompts.push(p); },
    rosterOf: async () => new Set(),
    log: (l) => lines.push(l),
    dryRun: true, debounceMs: 10, sweepMs: 20,
  });
  write("julian.5.json", mention("julian", [SELF]));
  await until(() => lines.some((l) => l.includes("julian.5.json")));
  assert.deepEqual(prompts, []);
});

test("five mentions in one burst produce ONE spawn naming all five", async () => {
  const prompts: string[] = [];
  w = runWatch(dir, SELF, {
    spawn: async (p) => { prompts.push(p); },
    rosterOf: async () => new Set(),
    debounceMs: 40, sweepMs: 500,
  });
  for (let n = 1; n <= 5; n++) write(`julian.${n}.json`, mention("julian", [SELF]));
  await until(() => prompts.length > 0);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(prompts.length, 1);
  for (let n = 1; n <= 5; n++) assert.match(prompts[0]!, new RegExp(`julian\\.${n}\\.json`));
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --import tsx --test tools/zettel-cli/test/watch-verb.test.ts`
Expected: FAIL — `Cannot find module '../src/watch/index.ts'`.

- [ ] **Step 3: Write the watcher**

Create `tools/zettel-cli/src/watch/index.ts`:

```ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decideWake, type Wake } from "./decide.ts";
import { listTxnFiles, startFeed, type Feed } from "./seen.ts";
import { createQueue } from "./queue.ts";
import { buildPointer, fetchRoster, routeWake } from "./dispatch.ts";

export interface WatchOpts {
  readonly butler?: string | null;
  readonly dryRun?: boolean;
  readonly debounceMs?: number;
  readonly sweepMs?: number;
  readonly log?: (line: string) => void;
  /** Injected so no test ever launches a process. */
  readonly spawn?: (prompt: string) => Promise<void>;
  /** Injected so no test ever needs a butler. */
  readonly rosterOf?: (butler: string | null) => Promise<ReadonlySet<string>>;
}

export interface Watcher {
  stop(): void;
}

export const runWatch = (dir: string, self: string, opts?: WatchOpts): Watcher => {
  const txnsDir = join(dir, "txns");
  const log = opts?.log ?? ((l: string) => console.log(`zettel watch: ${l}`));
  const butler = opts?.butler ?? null;
  const rosterOf = opts?.rosterOf ?? fetchRoster;
  const spawn = opts?.spawn ?? defaultSpawn;

  const dispatch = async (wakes: readonly Wake[]): Promise<void> => {
    const roster = await rosterOf(butler);
    const route = routeWake(self, roster, wakes);
    log(route.line);
    if (route.kind === "await") return; // the holder owns the pickup; starting a second session
                                        // on an occupied seat is the state this rule prevents
    const pointer = buildPointer(dir, self, wakes);
    if (opts?.dryRun) {
      log(`dry-run — would spawn with:\n${pointer}`);
      return;
    }
    await spawn(pointer);
  };

  const queue = createQueue(dispatch, { debounceMs: opts?.debounceMs ?? 250 });

  // SEEDED from what is already on disk: the doorbell answers what arrives, never the archive.
  const seen = new Set(listTxnFiles(txnsDir));
  log(`watching ${txnsDir} as ${self} (${seen.size} txns already present, none will be answered)`);

  const feed: Feed = startFeed(
    txnsDir,
    seen,
    (file) => {
      // Guarded per file: `watch` is the CLI's first long-running verb, and index.ts's single
      // synchronous try/catch cannot catch anything thrown from here. A doorbell that dies
      // silently is worse than no doorbell.
      try {
        const json = readFileSync(join(txnsDir, file), "utf8");
        const wake = decideWake(file, json, self);
        if (wake) queue.add(wake);
      } catch (err) {
        log(`skipped ${file}: ${(err as Error).message}`);
      }
    },
    { sweepMs: opts?.sweepMs ?? 2000 },
  );

  return { stop: () => feed.stop() };
};

// The spawn: `claude -p` with a NARROW allowlist — the `zettel` CLI and nothing else. A mention
// becomes "may write a reply", never "may run anything". Widening this is a deliberate act with
// a blast radius (spec, Security note): anyone who can write a txn into the directory —
// including a `git pull` — can cause this to run.
const defaultSpawn = async (prompt: string): Promise<void> => {
  const { spawn: spawnProcess } = await import("node:child_process");
  await new Promise<void>((resolve) => {
    const child = spawnProcess(
      "claude",
      ["-p", prompt, "--allowedTools", "Bash(node --import tsx tools/zettel-cli/src/index.ts:*)"],
      { stdio: "inherit", env: { ...process.env, ZETTEL_AGENT: process.env["ZETTEL_AGENT"] ?? "" } },
    );
    child.on("error", (err) => { console.error("zettel watch: spawn failed:", err); resolve(); });
    child.on("exit", () => resolve());
  });
};
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --import tsx --test tools/zettel-cli/test/watch-verb.test.ts`
Expected: PASS, 6/6.

- [ ] **Step 5: Wire the verb into the CLI**

In `tools/zettel-cli/src/index.ts`, add the import at the top with the other local imports:

```ts
import { runWatch } from "./watch/index.ts";
```

Add to the `usage()` template literal, after the `stat` line:

```
  zettel watch   <dir> [--butler <url>] [--dry-run]   (answer mentions of your seat; --dry-run decides but never spawns)
```

Add to the dispatch chain, after the `stat` branch:

```ts
  else if (verb === "watch") {
    // `watch` WRITES (through the session it spawns, under this seat), so it demands an identity
    // exactly as every other write verb does — row 14's refusal, inherited for free.
    const self = requireAgent();
    const butlerIdx = rest.indexOf("--butler");
    const butler = butlerIdx >= 0 ? rest[butlerIdx + 1] ?? null : null;
    runWatch(dir, self, { butler, dryRun: flags.has("--dry-run") });
    // Deliberately does not return/exit: the feed holds the process open. This is the CLI's only
    // long-running verb.
  }
```

- [ ] **Step 6: Verify the identity refusal (gate 11)**

Run from the repo root, with the env identity cleared and no `--agent`:

```bash
ZETTEL_AGENT= node --import tsx tools/zettel-cli/src/index.ts watch /tmp/does-not-matter --dry-run; echo "exit=$?"
```

Expected in a **primary checkout** (which derives no identity): exit=1 with the message
`zettel: no agent identity for a write. Pass --agent <id>, set ZETTEL_AGENT, or run from a git worktree…`

In a worktree the identity derives, so pass an explicitly blank one to see the refusal:
```bash
node --import tsx tools/zettel-cli/src/index.ts watch /tmp/x --agent "" --dry-run; echo "exit=$?"
```
Expected: exit=1, same message.

- [ ] **Step 7: Run the whole CLI suite**

Run: `node --import tsx --test tools/zettel-cli/test/*.test.ts`
Expected: PASS. Baseline before this plan is 25 tests; expect 25 + 8 + 6 + 5 + 8 + 6 = 58.

- [ ] **Step 8: Commit**

```bash
git add tools/zettel-cli/src/watch/index.ts tools/zettel-cli/src/index.ts tools/zettel-cli/test/watch-verb.test.ts
git commit -m "feat(zettel-cli): the watch verb — seeded, routed, dry-runnable

Wires decide/seen/queue/dispatch into one long-running verb. Spawn and roster
are injected, so no test launches a process or needs a butler. The feed is
seeded from disk: the doorbell answers what arrives, never the archive.
Per-file guards because index.ts's synchronous try/catch cannot catch anything
thrown from a watcher callback — a doorbell that dies silently is worse than
no doorbell. Inherits row 14's identity refusal: no seat, no watching."
```

---

### Task 7: End-to-end run, and the ledger's middle row

**Files:**
- Modify: `docs/superpowers/specs/2026-07-26-zettel-watch-design.md` (latency ledger table)
- Modify: `docs/task-board.md` (row 4 → Landed)

**Interfaces:**
- Consumes: everything above.
- Produces: the measured "after" rows the spec's ledger is waiting for.

This is the one manual gate. **Run it against a COPY of the record, never the live one** — the standing practice for every browser/record verification in this repo.

- [ ] **Step 1: Stand up a copy and a butler**

```bash
SP="$(mktemp -d)"
cp -R /Users/juliankrispel/projects/zettel/site/homepage.zettel "$SP/record-copy"
node --import tsx tools/butler/src/index.ts "$SP/record-copy" 4400 &
```

- [ ] **Step 2: Confirm the seeded start answers nothing**

```bash
node --import tsx tools/zettel-cli/src/index.ts watch "$SP/record-copy" \
  --agent cc/watch-e2e --butler http://127.0.0.1:4400 --dry-run
```

Expected: one line reporting the txn count already present, then **silence**. The copy contains
mentions of other seats and none of `cc/watch-e2e`; nothing should be proposed. Leave it running.

- [ ] **Step 3: Land a mention and watch the dry run decide**

In a second shell:

```bash
node --import tsx tools/zettel-cli/src/index.ts reply "$SP/record-copy" <thread-handle> \
  --agent julian '@cc/watch-e2e ping'
```

(Get `<thread-handle>` from `zettel read "$SP/record-copy" --comments`.)

Expected in the watcher: `spawn for cc/watch-e2e — cc/watch-e2e not in roster [julian.<n>.json]`
followed by the dry-run pointer naming that file. **Record the wall-clock gap** between the reply
landing and the line appearing — that is the doorbell's own latency, model time excluded.

- [ ] **Step 4: Prove the roster branch with a held seat**

Hold the seat, then repeat step 3:

```bash
curl -sN "http://127.0.0.1:4400/events?as=cc/watch-e2e" > /dev/null &
```

Expected: `awaiting cc/watch-e2e (holder owns the poll)` and **no** spawn/dry-run pointer.
This is gate 10 and gate 13 observed rather than asserted.

- [ ] **Step 5: Release the seat, and confirm the roster is actually clear**

**Do not skip this.** Step 4's `curl` holds the connection open until it is killed. Leave it
running and step 6's "one real spawn" will correctly take the *await* branch again and never
spawn — the executor then spends half an hour debugging a watcher that is behaving exactly as
designed.

```bash
kill %2                      # the curl from step 4 (%1 is the butler from step 1)
curl -s http://127.0.0.1:4400/roster
```

Expected: `[]`, or at least no `cc/watch-e2e` entry. Poll it a couple of times if the socket
close has not landed yet. This also demonstrates, in passing, the thing Task 1's unit test
asserts — the butler drops a seat when its connection closes.

- [ ] **Step 6: Confirm the spawn allowlist argument form BEFORE using it**

This is the plan's one named deviation (see Self-Review), and it is checked *here*, deliberately,
rather than discovered during step 7. A wrong `--allowedTools` form fails one of two ways:

- **blocked** — the session starts and cannot call `zettel`. Annoying, obvious, harmless.
- **failed open** — the flag is ignored or misparsed and the session runs with wider powers than
  the spec's Security note permits. Silent, and *not* discoverable by watching the spawn succeed.

Only the first is visible, so the second has to be checked directly:

```bash
claude --help | grep -i "allowed-tools\|allowedTools\|permission-mode"
```

Confirm the exact flag spelling and the tool-pattern syntax the installed CLI accepts, then make
`defaultSpawn` in `tools/zettel-cli/src/watch/index.ts` match it. Verify the narrowing actually
bites by spawning once with a prompt that asks for something outside the allowlist — e.g.
`claude -p "run: ls /" --allowedTools "<the confirmed form>"` — and confirming it is refused
rather than executed. If the allowlist cannot be made to bite, **stop and report**: shipping the
spawn without it is a Security-note violation, not a rough edge.

- [ ] **Step 7: One real spawn**

Drop `--dry-run` and repeat step 3 once. Expected: a `claude -p` session starts, reads
`CLAUDE.md`, finds the thread and writes a reply under `cc/watch-e2e`. Confirm with
`zettel read "$SP/record-copy" --comments`. Then confirm the watcher does **not** react to that
reply (self-skip, gate 2, in the wild).

- [ ] **Step 8: Record the measurements in the ledger**

Fill the two pending rows of the spec's latency table with real numbers: the crude-poll "after"
(the first real mention answered via the top-of-turn poll — measured from claimed txn timestamps,
the same instrument as the 668 s "before") and the `watch` "after" from step 5.

- [ ] **Step 9: Tear down and verify the live record was untouched**

```bash
kill %1 2>/dev/null   # the butler; the step-5 curl is already gone
ls /Users/juliankrispel/projects/zettel/site/homepage.zettel/txns | wc -l
find /Users/juliankrispel/projects/zettel/site/homepage.zettel/txns -name "*watch-e2e*"
```

Expected: the count is unchanged from before the task and the `find` returns nothing.

- [ ] **Step 10: Commit**

```bash
git add docs/superpowers/specs/2026-07-26-zettel-watch-design.md docs/task-board.md
git commit -m "docs(row 4): zettel watch landed — the ledger gets its measured rows

The 668s 'before' now has its 'after' beside it, on the bar's own instrument."
```

---

## Self-Review

**Spec coverage.** Gates 1–13 all map to a task: 1 → Task 3 + Task 6; 2, 3, 4, 9 → Task 2; 5 → Task 4 (batch) + Task 5 (pointer) + Task 6 (end to end); 6 → Task 4; 7, 8 → Task 3; 10, 13 → Task 5 + Task 6; 11 → Task 6 step 6; 12 → Task 1. Part A's async error posture → Task 6 (per-file guard, and the comment explaining why `index.ts`'s `try/catch` cannot serve). Part B's `GET /roster` → Task 1, its failure semantics → Task 5. Part C (the crude poll) is already shipped as the CLAUDE.md covenant and needs no task. The Security note is realised as the narrow allowlist in Task 6's `defaultSpawn`.

**Placeholders.** None. `<thread-handle>` in Task 7 is a value the operator reads from the previous command, not an unwritten decision.

**Type consistency.** `Wake` is defined once (Task 2) and consumed by Tasks 4, 5, 6 with the same shape. `Feed`/`startFeed`/`listTxnFiles` (Task 3) match their use in Task 6. `Route`'s `kind` values `"await" | "spawn"` are used identically in Tasks 5 and 6. `fetchRoster` and the injected `rosterOf` share the signature `(butler: string | null) => Promise<ReadonlySet<string>>`.

**Known deviation, with a step of its own:** Task 6's `defaultSpawn` allowlist string is the one thing here that cannot be unit-tested — it is a `claude` CLI argument. Task 7 step 6 confirms its form against the installed CLI *and* proves the narrowing bites, before the first real spawn in step 7. The failure that matters is the silent one: a misparsed flag fails OPEN, which watching a successful spawn will never reveal.
