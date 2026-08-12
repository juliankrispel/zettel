# `zettel edit` holds its own butler — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `zettel edit` learn which butler it is using by *holding a client against it*, so the window between choosing a butler and giving it a reason to keep existing stops existing.

**Architecture:** One new client-side module (`tools/zettel-cli/src/butler-hold.ts`) opens a **seatless** SSE connection to butler's `/events` and resolves only when the `hello` frame arrives — which is the receipt that `registerClient` ran and the idle countdown was re-assessed. `cmdEdit` holds against both the reused and the spawned butler (one rule, no second case), routes a failed hold through a pure decision function, and reports four absences that are silent today. **No butler-side changes.**

**Tech Stack:** TypeScript (ESM, `.ts` extensions in imports), Node ≥22.18, `node:http` for the hold, `node:test` + `tsx` for `tools/zettel-cli` tests (**not vitest** — vitest collects zero files in this package), pnpm workspaces.

**Spec:** [`docs/superpowers/specs/2026-08-11-edit-holds-its-butler-design.md`](../specs/2026-08-11-edit-holds-its-butler-design.md). Read it before Task 1; this plan implements it and does not restate its reasoning.

**Board:** row 39, claimed `cc/edit-holds-its-butler`. Branch `claude/edit-holds-its-butler`, worktree `.worktrees/edit-holds-its-butler`.

## Global Constraints

- **Work in the worktree `.worktrees/edit-holds-its-butler`, never the primary checkout.** Before trusting any test result from it, run `realpath node_modules/tsx` and confirm the path is inside the worktree. Green from the wrong tree is not green.
- **Never `git add -A` or `git add .`.** Stage explicit paths only. `*.zettel` record files may appear at any moment from other live seats.
- **Never push to any remote.** Pushes are Julian-gated, in his own words, per invocation.
- **Test command for this package:** `pnpm --filter zettel test` (which is `node --import tsx --test test/*.test.ts`). A single file: `pnpm --filter zettel exec node --import tsx --test test/<file>.test.ts`. `vitest run tools/zettel-cli` collects **zero** files and exits 0 — it is a decorative gate, never use it.
- **Typecheck command for this package:** `pnpm --filter zettel typecheck` (`tsc --noEmit -p tsconfig.json`). **`pnpm exec tsc -b` at the root does NOT cover `tools/zettel-cli`** — the root tsconfig does not reference it, and it has shipped a genuinely red package as green. Run the filtered command.
- **Butler's suite (must stay green, is not modified):** `pnpm --filter @zettel-tools/butler test`.
- **Never `cd X && cmd`** — the nvm-wrapped `cd` exits 1 without a `.nvmrc` and the `&&` chain silently runs nothing. Use `pnpm --filter`, `git -C`, or `;`.
- **Measure every baseline by running it, never by assuming.** Record the pre-change pass count before Task 1 and quote it in the final report.
- **Async `spawn` only when an in-process stub server must answer the child.** `spawnSync`/`execFileSync` park the parent's event loop — the loop hosting the stub — for the child's whole lifetime; the stub never receives the request and the symptom is a clean, lying timeout. Observed 3/3 in this package (`test/roster-absence.test.ts`, and `docs/cli-roster-flake-finding.md` § Addendum 2026-08-11).
- **Every spawn of `zettel edit` in a test sets `ZETTEL_NO_BROWSER=1`** (the `seat()` helper in `test/edit.test.ts` already does). Without it a test run pops a real browser tab on the machine running the suite. This has already happened once against Julian's live Chrome.
- **Ports:** tests in `edit.test.ts` use non-default ports so they never collide with a real `zettel edit`. Existing file uses `14321`/`15174`, and `14322` is taken by the watch-keeps-alive test. This plan uses **`14323`, `14324`, `14325`** — one per new test — and `--port 0` for every surface.

## File Structure

| File | Responsibility |
|---|---|
| `tools/zettel-cli/src/butler-hold.ts` **(create)** | The hold: open a seatless `/events` client, resolve on `hello`, classify failure, report loss. Plus `decideAfterFailedHold`, the pure branch taken when a hold fails. ~110 lines. |
| `tools/zettel-cli/test/butler-hold.test.ts` **(create)** | G-4 and G-5. Unit-level, in-process stub servers, no `zettel edit` process. |
| `tools/zettel-cli/test/hold-unref-driver.ts` **(create)** | A three-line driver spawned by one G-5 test to prove the hold's socket is `unref`'d — expressed as "this process exits on its own". Not a test file; the `test/*.test.ts` glob does not collect it. |
| `tools/zettel-cli/src/edit.ts` **(modify)** | Hold on both paths; the four messages; `release()` on shutdown. |
| `tools/zettel-cli/test/edit.test.ts` **(modify, append)** | G-1, G-2, G-3 — the process-level gates. |
| `docs/task-board.md` **(modify, on `main`)** | Row 39's Landed cell, at the end. |

`butler-hold.ts` holds both the I/O and the pure decision because they are one concern read together (a failed hold and what to do about it) and the file stays small. The decision is exported separately so G-4 can drive it with no process and no timing.

---

### Task 1: The hold — `butler-hold.ts` and its unit gates (G-5)

**Files:**
- Create: `tools/zettel-cli/src/butler-hold.ts`
- Create: `tools/zettel-cli/test/butler-hold.test.ts`
- Create: `tools/zettel-cli/test/hold-unref-driver.ts`

**Interfaces:**
- Consumes: nothing from other tasks. `node:http`'s `get`, `ClientRequest`, `IncomingMessage`.
- Produces:
  - `HOLD_TIMEOUT_MS: number` (5000)
  - `type HoldFailure = "refused" | "vanished" | "timeout" | "unusable"`
  - `interface Held { release(): void; onLost(cb: (reason: string) => void): void }`
  - `type Hold = {ok: true, held: Held} | {ok: false, failure: HoldFailure, reason: string}`
  - `holdButler(butlerUrl: string, timeoutMs?: number): Promise<Hold>`

- [ ] **Step 1: Record the pre-change baseline**

Run and write the number down — you will quote it in the final report:

```bash
pnpm --filter zettel test 2>&1 | tail -5
pnpm --filter zettel typecheck
realpath node_modules/tsx
```

Expected: a `# pass <N>` line (record N), typecheck clean, and a `tsx` path **inside** `.worktrees/edit-holds-its-butler`.

- [ ] **Step 2: Write the failing tests**

Create `tools/zettel-cli/test/butler-hold.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type ServerResponse } from "node:http";
import * as net from "node:net";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { holdButler } from "../src/butler-hold.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const DRIVER = join(HERE, "hold-unref-driver.ts");

// The frame butler actually writes, byte for byte: `eventFrame` in tools/butler/src/server.ts:282
// is `event: ${e.event}\ndata: ${JSON.stringify(e)}\n\n`. The stub must not paraphrase it -- a
// stub that emits a shape butler never emits would let the parser be wrong and the gate be green.
const HELLO = `event: hello\ndata: {"event":"hello","seq":0,"epoch":"stub"}\n\n`;

/** A stub butler. `onConnect` decides what (if anything) it says on /events. */
const stub = async (
  onConnect: (res: ServerResponse) => void,
): Promise<{ port: number; close: () => Promise<void> }> => {
  const open = new Set<ServerResponse>();
  const srv = createServer((_req, res) => {
    open.add(res);
    res.on("close", () => open.delete(res));
    onConnect(res);
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const { port } = srv.address() as net.AddressInfo;
  return {
    port,
    close: () => new Promise<void>((r) => {
      for (const res of open) res.destroy();
      srv.close(() => r());
    }),
  };
};

const sse = (res: ServerResponse): void => {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  res.write(HELLO);
};

/** A port nothing is listening on: bind one, read it, give it back. */
const closedPort = (): Promise<number> =>
  new Promise((res) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => res(port));
    });
  });

test("a hello frame is what makes the hold ok", async () => {
  const s = await stub(sse);
  try {
    const hold = await holdButler(`http://127.0.0.1:${s.port}`);
    assert.equal(hold.ok, true, hold.ok ? "" : `${hold.failure}: ${hold.reason}`);
  } finally {
    await s.close();
  }
});

test("a butler that accepts and never speaks is a bounded timeout, not a hang", async () => {
  const s = await stub(() => { /* accept, write nothing, ever */ });
  const started = Date.now();
  try {
    const hold = await holdButler(`http://127.0.0.1:${s.port}`, 150);
    assert.equal(hold.ok, false);
    if (hold.ok) return;
    assert.equal(hold.failure, "timeout");
    assert.match(hold.reason, /hello/, "the reason must name what did not arrive");
    // The point of the gate is BOUNDED, not fast: the upper bound is loose on purpose so load
    // cannot make it lie. Without the timeout this test does not fail, it never returns.
    assert.ok(Date.now() - started < 5_000, `the hold ran ${Date.now() - started}ms past a 150ms budget`);
  } finally {
    await s.close();
  }
});

test("a refused connection is refused, and never mistaken for slow", async () => {
  const hold = await holdButler(`http://127.0.0.1:${await closedPort()}`);
  assert.equal(hold.ok, false);
  if (hold.ok) return;
  assert.equal(hold.failure, "refused");
});

test("a butler that answers with something other than an event stream is unusable", async () => {
  const s = await stub((res) => { res.writeHead(500); res.end("no"); });
  try {
    const hold = await holdButler(`http://127.0.0.1:${s.port}`);
    assert.equal(hold.ok, false);
    if (hold.ok) return;
    assert.equal(hold.failure, "unusable");
    assert.match(hold.reason, /500/, "the reason must name what it answered");
  } finally {
    await s.close();
  }
});

test("a stream that ends after hello is a loss, reported exactly once", async () => {
  let cut: (() => void) | null = null;
  const s = await stub((res) => { sse(res); cut = () => res.destroy(); });
  try {
    const hold = await holdButler(`http://127.0.0.1:${s.port}`);
    assert.equal(hold.ok, true);
    if (!hold.ok) return;
    const reasons: string[] = [];
    hold.held.onLost((r) => reasons.push(r));
    cut!();
    // `end` and `close` can both fire for one dropped stream; the caller must hear one loss.
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(reasons.length, 1, `expected exactly one loss, got ${reasons.length}: ${reasons.join(" | ")}`);
  } finally {
    await s.close();
  }
});

test("a connection WE closed is not a loss", async () => {
  const s = await stub(sse);
  try {
    const hold = await holdButler(`http://127.0.0.1:${s.port}`);
    assert.equal(hold.ok, true);
    if (!hold.ok) return;
    const reasons: string[] = [];
    hold.held.onLost((r) => reasons.push(r));
    hold.held.release();
    hold.held.release(); // idempotent
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(reasons, [], "release() must not be reported to the caller as the butler vanishing");
  } finally {
    await s.close();
  }
});

test("the hold's socket is unref'd: a process holding one still exits on its own", async () => {
  const s = await stub(sse);
  try {
    const child = spawn("node", ["--import", TSX_LOADER, DRIVER, `http://127.0.0.1:${s.port}`], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (b) => { out += String(b); });
    child.stderr.on("data", (b) => { out += String(b); });
    const code = await new Promise<number | null>((r) => {
      // If the socket were ref'd the child would never exit; kill it so this reports a FAILURE
      // rather than the suite's own timeout, which says nothing about why.
      const bomb = setTimeout(() => child.kill("SIGKILL"), 15_000);
      child.on("exit", (c) => { clearTimeout(bomb); r(c); });
    });
    assert.equal(code, 0, `the driver did not exit cleanly on its own (code ${code}):\n${out}`);
    assert.match(out, /held/);
  } finally {
    await s.close();
  }
});
```

Create `tools/zettel-cli/test/hold-unref-driver.ts`:

```ts
// Driver for the unref gate in butler-hold.test.ts. It holds a butler and then simply RETURNS.
// If `holdButler`'s socket were ref'd, node would stay alive on it and this process would never
// exit -- so "this process exited by itself" IS the assertion. That property is what makes G-2
// (a SIGKILLed `zettel edit` hands the butler back its countdown) true by construction rather
// than by remembering to call release().
import { holdButler } from "../src/butler-hold.ts";

const url = process.argv[2];
if (url === undefined) throw new Error("usage: hold-unref-driver.ts <butlerUrl>");

const hold = await holdButler(url);
if (!hold.ok) {
  console.error(`hold failed: ${hold.failure}: ${hold.reason}`);
  process.exit(3);
}
console.log("held");
```

- [ ] **Step 3: Run the tests to verify they fail**

```bash
pnpm --filter zettel exec node --import tsx --test test/butler-hold.test.ts
```

Expected: FAIL — `Cannot find module '../src/butler-hold.ts'` (every test errors at import). This is the right failure: nothing exists yet.

- [ ] **Step 4: Write the implementation**

Create `tools/zettel-cli/src/butler-hold.ts`:

```ts
import { get, type ClientRequest, type IncomingMessage } from "node:http";
import type { ButlerLockInfo } from "../../butler/src/lock.ts";

// THE HOLD. `zettel edit` used to DECIDE which butler it would use (a PID-only lock read) and
// then, seconds later -- surface spawn, esbuild bundle, browser launch -- something else would
// finally connect. Row 38 gave butlers an idle countdown, so those seconds became a window in
// which the chosen butler could exit, leaving `edit` printing a URL for a process that was gone.
//
// This module deletes the window rather than shrinking it: the reuse decision IS the connection.
// `edit` learns which butler it is using by successfully holding a client against it, so there is
// no earlier moment at which it could have "decided" and no later moment at which holding begins.
//
// Spec: docs/superpowers/specs/2026-08-11-edit-holds-its-butler-design.md

/**
 * How long to wait for `hello` before giving up.
 *
 * Justified, not picked. `hello` is written in the same synchronous block as `registerClient`
 * (tools/butler/src/server.ts:326-328), so a healthy butler's hello latency is the local
 * round-trip -- milliseconds. 5s is margin over a mechanism-bounded quantity, three orders of
 * magnitude clear of it, not a tuning guess about a variable load. It is a backstop for a
 * process wedged mid-startup or a non-butler squatting the port, and `timeoutMs` is a parameter
 * so tests can drive it rather than sleep through it.
 */
export const HOLD_TIMEOUT_MS = 5_000;

/**
 * Why a hold could not be taken. Deliberately the same four words `RosterFailure`
 * (src/watch/dispatch.ts) uses for the same four states, so the two absences read alike to a
 * human meeting them. It is a separate type rather than an import because the wire paths differ
 * -- the roster reads with `fetch` (errors arrive wrapped in `cause`), the hold with `node:http`
 * (errors arrive as `err.code`) -- and a shared type would imply a shared classifier that does
 * not exist. `no-butler` has no analogue here: a hold is only ever attempted against a URL.
 */
export type HoldFailure = "refused" | "vanished" | "timeout" | "unusable";

export interface Held {
  /** Close our client. Idempotent, and never reported through `onLost`. */
  readonly release: () => void;
  /** Register the one callback for "the butler went away". Fires at most once. */
  readonly onLost: (cb: (reason: string) => void) => void;
}

export type Hold =
  | { readonly ok: true; readonly held: Held }
  | { readonly ok: false; readonly failure: HoldFailure; readonly reason: string };

// ECONNRESET is not ECONNREFUSED and must not be rendered as it: a connection the kernel already
// accepted, then torn down, is a different wire-level fact from one refused at connect time. The
// same distinction dispatch.ts draws between `refused` and `vanished`, for the same reason.
const causeOf = (err: NodeJS.ErrnoException): HoldFailure =>
  err.code === "ECONNREFUSED" ? "refused"
  : err.code === "ECONNRESET" || err.code === "ECONNABORTED" ? "vanished"
  : "unusable";

/**
 * Open a SEATLESS client against `butlerUrl`'s /events and resolve once butler has counted it.
 *
 * Seatless is load-bearing, not incidental: `handleEvents` passes `claimsSeat ? as : null` to
 * `registerClient` (server.ts:328), so a connection with no `?as=` counts toward the client set
 * that gates idle-exit while taking no roster seat. `zettel watch`'s dispatch routes on the
 * presence roster, so a seat held by something that will never read makes the watcher stand down
 * and spawn nobody -- presence as a black hole that reports success. `edit`'s hold must never
 * become a presence. The seat in `edit`'s URL belongs to the browser page.
 */
export const holdButler = (butlerUrl: string, timeoutMs: number = HOLD_TIMEOUT_MS): Promise<Hold> =>
  new Promise<Hold>((resolveHold) => {
    const url = `${butlerUrl.replace(/\/$/, "")}/events`;

    let settled = false;
    let released = false;
    let lostFired = false;
    let lostCb: ((reason: string) => void) | null = null;

    // Nothing on `req` can fire before this executor returns, so every handler below is attached
    // after all of these are initialised.
    const req: ClientRequest = get(url, { headers: { accept: "text/event-stream" } });

    const fail = (failure: HoldFailure, reason: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      resolveHold({ ok: false, failure, reason });
    };

    const succeed = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveHold({ ok: true, held: { release, onLost } });
    };

    // At most once, ever, and never for a connection we closed ourselves. Both guarantees live
    // here rather than at each call site, because a dropped stream can raise `end`, `close` and
    // `error` for one event and a caller must hear one loss.
    const lose = (reason: string): void => {
      if (released || lostFired || !settled) return;
      lostFired = true;
      lostCb?.(reason);
    };

    const release = (): void => {
      if (released) return;
      released = true;
      req.destroy();
    };

    const onLost = (cb: (reason: string) => void): void => { lostCb = cb; };

    const timer = setTimeout(
      () => fail("timeout", `no hello frame from ${url} within ${timeoutMs}ms`),
      timeoutMs,
    );
    timer.unref();

    // THE UNREF. The hold must never be the reason `zettel edit` is still running: a SIGKILLed
    // `edit` then takes this socket down with the process, butler sees the close, and the idle
    // countdown resumes. That is row 38's property surviving by construction rather than by
    // anyone remembering to call release() on the way out.
    req.on("socket", (s) => s.unref());

    req.on("error", (err) => {
      const e = err as NodeJS.ErrnoException;
      if (settled) return void lose(`${e.code ?? e.name}: ${e.message}`);
      fail(causeOf(e), `${url}: ${e.message}`);
    });

    req.on("response", (res: IncomingMessage) => {
      if (res.statusCode !== 200) {
        res.resume(); // drain, or the socket lingers
        return void fail("unusable", `${url} answered ${res.statusCode}, not an event stream`);
      }
      res.setEncoding("utf8");
      let seen = "";
      res.on("data", (chunk: string) => {
        if (settled) return;
        seen += chunk;
        // `registerClient` runs in the same synchronous block that writes this frame, so the
        // frame ARRIVING is the receipt that we are counted and the countdown was re-assessed.
        // Resolving on TCP connect, or on headers alone, would be a receipt for a weaker fact.
        if (/^event: hello$/m.test(seen)) succeed();
      });
      res.on("end", () => lose(`the event stream from ${url} ended`));
      res.on("close", () => {
        if (!settled) return void fail("vanished", `${url} closed the stream before a hello frame`);
        lose(`the connection to ${url} closed`);
      });
      res.on("error", (err) => lose(`${url}: ${(err as Error).message}`));
    });
  });

/**
 * What to do when a hold against a butler named by a LIVE lock fails.
 *
 * Extracted from the I/O so the judgment can be gated with no process and no timing. Two arms --
 * the third outcome, reuse, is the `ok` path and never reaches here.
 */
export type ReuseOutcome =
  | { readonly kind: "spawn"; readonly note: string }
  | { readonly kind: "refuse"; readonly message: string };

export const decideAfterFailedHold = (
  docDir: string,
  lock: ButlerLockInfo,
  reread: ButlerLockInfo | null,
  reason: string,
): ReuseOutcome =>
  // The pid is gone: the butler exited between our lock read and our hold -- this row's own race.
  // It self-heals, because a dead holder's lock is stale and `claimButlerLock` reclaims it. NOTE
  // this branch is narrow by construction: a cleanly idle-exiting butler releases its own lock on
  // the way out, so `liveButlerLock` would have returned null and there would have been no reuse
  // decision at all. Only an exit landing INSIDE the window gets here.
  reread === null
    ? {
        kind: "spawn",
        note:
          `zettel edit: the butler holding ${docDir} (pid ${lock.pid}, port ${lock.port}) exited ` +
          `before this invocation could connect (${reason}). Starting a fresh one.`,
      }
    // Still alive, and not accepting: mid-startup (the lock is claimed BEFORE the socket binds --
    // butler/src/index.ts:65 vs :142), or wedged. Name the pid the RE-READ found, not the one we
    // first saw: in the time we spent failing, a different process may have taken the claim, and
    // sending someone to `kill` a pid that no longer owns this record is worse than saying nothing.
    : {
        kind: "refuse",
        message:
          `zettel edit: a butler (pid ${reread.pid}) claims ${docDir} on port ${reread.port} but is ` +
          `not accepting connections (${reason}). Nothing was started. Stop that process, or wait ` +
          `for it to finish starting and try again.`,
      };
```

- [ ] **Step 5: Run the tests to verify they pass**

```bash
pnpm --filter zettel exec node --import tsx --test test/butler-hold.test.ts
pnpm --filter zettel typecheck
```

Expected: `# pass 7`, `# fail 0`, typecheck clean.

- [ ] **Step 6: Prove two of the gates can fail, for the reason they name**

A green gate proves nothing until you have seen it red. Make each mutation, run the file, confirm the **named** test fails, then revert it:

1. Neuter the timeout while keeping the handle valid (`clearTimeout(timer)` is called in two places, so do **not** delete the declaration): change the callback to a no-op —
   ```ts
   const timer = setTimeout(() => {}, timeoutMs);
   ```
   → *"a butler that accepts and never speaks is a bounded timeout, not a hang"* must fail by the
   suite's own **timeout**, not by an assertion. That is exactly the shape the gate exists to
   prevent, and seeing it once is why the gate's upper bound is loose: a hang and a slow pass must
   not be able to look alike. Note it in the commit message.
2. Change `req.on("socket", (s) => s.unref())` to `req.on("socket", () => {})` → *"the hold's socket is unref'd"* must fail with `code 137/null` (the bomb killed a child that would never exit). If it still passes, the driver is not actually holding and the gate is decorative.
3. Change `if (released || lostFired || !settled) return;` to `if (lostFired || !settled) return;` → *"a connection WE closed is not a loss"* must fail with one unexpected reason.

Revert all three. Confirm `# pass 7` again.

- [ ] **Step 7: Commit**

```bash
git add tools/zettel-cli/src/butler-hold.ts tools/zettel-cli/test/butler-hold.test.ts tools/zettel-cli/test/hold-unref-driver.ts
git commit -m "feat(zettel-cli): a hold is a receipt of being counted, not of being connected

holdButler opens a seatless /events client and resolves on the hello frame
-- which butler writes in the same synchronous block as registerClient, so
the frame arriving proves the idle countdown was re-assessed. The socket is
unref'd, which is what will make a SIGKILLed edit hand the butler back its
countdown by construction rather than by cleanup code.

Nothing consumes it yet."
```

---

### Task 2: The decision's own gate (G-4)

**Files:**
- Modify: `tools/zettel-cli/test/butler-hold.test.ts` (append)

**Interfaces:**
- Consumes: `decideAfterFailedHold`, `ReuseOutcome` from Task 1.
- Produces: nothing consumed later.

`decideAfterFailedHold` was written in Task 1 (it lives in the same file and is read with the hold). This task gates it. It is a separate task because a reviewer could reject these assertions while approving the module, and because the judgment being gateable without a process is the whole reason it was extracted.

- [ ] **Step 1: Write the failing tests**

Append to `tools/zettel-cli/test/butler-hold.test.ts` (and extend the existing import line to `import { holdButler, decideAfterFailedHold } from "../src/butler-hold.ts";`):

```ts
// G-4. No process, no timing, no sleeps -- the judgment was extracted from the I/O precisely so
// it could be driven like this.
const LOCK = { pid: 111, port: 14321, startedAt: 1_700_000_000_000 };

test("a lock whose pid is gone means the butler exited in the gap: spawn, and say so", () => {
  const out = decideAfterFailedHold("/tmp/r.zettel", LOCK, null, "ECONNREFUSED");
  assert.equal(out.kind, "spawn");
  if (out.kind !== "spawn") return;
  assert.match(out.note, /pid 111/, "name the butler that went away");
  assert.match(out.note, /14321/, "and the port it was on");
  assert.match(out.note, /\/tmp\/r\.zettel/, "and the record, since a user may have several open");
  assert.match(out.note, /ECONNREFUSED/, "and why we could not reach it");
  assert.match(out.note, /Starting a fresh one/, "and what happens next, in this invocation");
});

test("a lock whose pid is alive means something is there and mute: refuse, and start nothing", () => {
  const out = decideAfterFailedHold("/tmp/r.zettel", LOCK, LOCK, "no hello frame within 5000ms");
  assert.equal(out.kind, "refuse");
  if (out.kind !== "refuse") return;
  assert.match(out.message, /pid 111/);
  assert.match(out.message, /Nothing was started/, "the consequence, stated rather than inferred");
  assert.match(out.message, /wait for it to finish starting/, "the honest half of the ambiguity");
});

test("the refusal names the pid that holds the claim NOW, not the one we first read", () => {
  // Between our lock read and our failed hold, a different butler may have taken the claim.
  // Sending a human to kill 111 when 222 owns the record is worse than saying nothing.
  const now = { pid: 222, port: 14999, startedAt: 1_700_000_009_000 };
  const out = decideAfterFailedHold("/tmp/r.zettel", LOCK, now, "no hello frame within 5000ms");
  assert.equal(out.kind, "refuse");
  if (out.kind !== "refuse") return;
  assert.match(out.message, /pid 222/);
  assert.match(out.message, /14999/);
  assert.doesNotMatch(out.message, /pid 111/, "the stale pid must not appear at all");
});

test("neither message leaks a raw exception shape at a human", () => {
  const ugly = "Error: connect ECONNREFUSED 127.0.0.1:14321\n    at TCPConnectWrap.afterConnect";
  for (const out of [
    decideAfterFailedHold("/tmp/r.zettel", LOCK, null, ugly),
    decideAfterFailedHold("/tmp/r.zettel", LOCK, LOCK, ugly),
  ]) {
    const text = out.kind === "spawn" ? out.note : out.message;
    assert.doesNotMatch(text, /\n\s+at /, "a stack frame reached a sentence meant for a person");
  }
});
```

- [ ] **Step 2: Run to verify the last one fails**

```bash
pnpm --filter zettel exec node --import tsx --test test/butler-hold.test.ts
```

Expected: the first three PASS (Task 1 already satisfies them); **"neither message leaks a raw exception shape at a human" FAILS** — `reason` is interpolated verbatim, so a multi-line stack passes straight through. Do not skip this observation: it is a real defect the gate just found, and Step 3 fixes it.

- [ ] **Step 3: Make it pass — flatten the reason at the boundary**

In `tools/zettel-cli/src/butler-hold.ts`, add above `decideAfterFailedHold`:

```ts
// A reason is a clause inside somebody's sentence. Anything multi-line arriving here is a stack
// or a dump, and a human meeting a stack in the middle of an explanation reads it as a crash.
const asClause = (reason: string): string => reason.split("\n")[0]!.trim();
```

and use it in both arms: `(${asClause(reason)})` in place of `(${reason})`.

- [ ] **Step 4: Run to verify all pass**

```bash
pnpm --filter zettel exec node --import tsx --test test/butler-hold.test.ts
pnpm --filter zettel typecheck
```

Expected: `# pass 11`, `# fail 0`, typecheck clean.

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/src/butler-hold.ts tools/zettel-cli/test/butler-hold.test.ts
git commit -m "test(zettel-cli): the branch after a failed hold, driven without a process

Both arms, and the two properties that are easy to get wrong: the refusal
names the pid holding the claim NOW rather than the stale one we first read,
and neither sentence carries a stack frame into a human's terminal. The
second assertion was red on arrival and is fixed here by flattening the
reason at the boundary."
```

---

### Task 3: `cmdEdit` holds on both paths, and says what happened (G-1)

**Files:**
- Modify: `tools/zettel-cli/src/edit.ts` (imports; the reuse block at :132-152; the URL block at ~:196; `kill` at ~:245; the exits await at ~:255)
- Modify: `tools/zettel-cli/test/edit.test.ts` (append G-1)

**Interfaces:**
- Consumes: `holdButler`, `decideAfterFailedHold`, `type Held` from Task 1.
- Produces: no new exports. Behaviour other tasks gate: `edit` holds a client for the life of the invocation on both the reused and spawned paths; `(reusing running butler, …)` is printed only when a hold actually succeeded.

- [ ] **Step 1: Write the failing test**

Append to `tools/zettel-cli/test/edit.test.ts`:

```ts
// G-1 -- THE ROW'S OWN REPRO. `liveButlerLock` is a PID-only check, and under row 38 a live pid
// can be part-way through an idle countdown. Reuse decided at t, port dead at t+Δ, `edit`
// printing a URL for a butler that is gone. The hold removes the window: the reuse decision IS
// the connection. Mirrors the watch-keeps-alive gate above -- same mechanism, other client.
test(
  "G-1: edit's hold keeps a reused butler alive past its idle window",
  { timeout: 60_000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "zettel-edit-hold-"));
    const rec = join(root, "r.zettel");
    const env = { ...seat("julian"), XDG_CONFIG_HOME: join(root, "xdg") };
    const bport = 14323;
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", rec], { env, stdio: "pipe" });

    // --idle-exit 2, not the shipped 120: the gate has to be able to observe the failure mode it
    // guards, and a 120s window cannot be watched inside a test's lifetime.
    const butler = spawn(
      "node",
      ["--import", TSX_LOADER, BUTLER_ENTRY, rec, String(bport), "--idle-exit", "2"],
      { stdio: "ignore" },
    );
    let edit: ReturnType<typeof spawn> | undefined;
    let buf = "";
    try {
      assert.equal(await waitUntil(() => isListening(bport), 20_000), true, "butler never bound");

      edit = spawn(
        "node",
        ["--import", TSX_LOADER, CLI_ENTRY, "edit", rec, "--port", "0", "--butler-port", "0", "--no-browser"],
        { env, stdio: "pipe" },
      );
      edit.stdout?.on("data", (d: Buffer) => { buf += d.toString(); });
      edit.stderr?.on("data", (d: Buffer) => { buf += d.toString(); });

      assert.equal(
        await waitUntil(async () => /reusing running butler/.test(buf), 40_000), true,
        `edit never reported reusing the running butler:\n${buf}`,
      );
      // Nothing else is connected -- --no-browser means no page. If the hold is not real, this
      // butler has 2 seconds to live.
      await delay(6_000);
      assert.equal(
        butler.exitCode, null,
        `the reused butler idle-exited under a live 'zettel edit' (3x its window):\n${buf}`,
      );
      assert.equal(await isListening(bport), true, "and its port must still answer");
    } finally {
      if (edit && edit.exitCode === null && edit.signalCode === null) edit.kill("SIGKILL");
      butler.kill("SIGKILL");
      await delay(300);
      freePort(bport);
      for (const m of buf.matchAll(/on http:\/\/127\.0\.0\.1:(\d+)/g)) freePort(Number(m[1]));
      rmSync(root, { recursive: true, force: true });
    }
  },
);
```

- [ ] **Step 2: Run to verify it fails**

```bash
pnpm --filter zettel exec node --import tsx --test test/edit.test.ts
```

Expected: G-1 FAILS on `butler.exitCode` — the assertion message shows a non-null exit code, because the butler idle-exited at ~2s while `edit` was still bundling. **This is the row's defect, reproduced in a test.** Record the observed exit code in the commit message; it is the evidence the gate is not decorative.

- [ ] **Step 3: Wire the hold into `cmdEdit`**

In `tools/zettel-cli/src/edit.ts`:

(a) Add to the imports at the top:

```ts
import { holdButler, decideAfterFailedHold, type Held } from "./butler-hold.ts";
```

(b) Replace the reuse block — from `const reused = liveButlerLock(docDir);` through the `const butler: Child | ReusedButler = reused !== null ? … ;` assignment — with:

```ts
  const reused = liveButlerLock(docDir);
  // An explicit, SPECIFIC --butler-port cannot be honoured once we're reusing someone else's
  // socket — say so rather than silently act on a different port than the one asked for. `0`
  // ("any free port") is exempt: it names no port in particular, and the reused butler already
  // satisfies "some free port was used" without a second process to hold one.
  if (reused !== null && opts.butlerPort !== undefined && opts.butlerPort !== 0 && opts.butlerPort !== reused.port) {
    console.log(
      `  butler  : ignoring --butler-port ${opts.butlerPort} — a butler is already serving ` +
      `${docDir} on port ${reused.port}; reusing it rather than starting a second one`,
    );
  }

  const spawnButler = (): Child =>
    spawnChild("butler", butlerSpawnArgs(docDir, bport), { ...process.env, PORT: String(bport) });

  // REUSE IS NOT A DECISION FOLLOWED BY A CONNECTION -- IT IS THE CONNECTION.
  //
  // `liveButlerLock` only proves a pid is running. Since row 38 that pid may be part-way through
  // an idle countdown, and the seconds this invocation spends next (surface spawn, esbuild
  // bundle, browser launch) are seconds in which it can reach zero: `edit` printed a URL, the
  // page never connected, and the only recovery was Ctrl+C. Holding a client HERE means there is
  // no window between choosing this butler and giving it a reason to exist -- not a narrower one,
  // none. A narrowed race is a race you stop being able to reproduce, which is worse than one
  // you can.
  //
  // The note is written from the HOLD, not from the lock: it now means "we are connected to it",
  // not "a file said it was there".
  let held: Held | null = null;
  let butlerNote = "";
  let butler: Child | ReusedButler;
  if (reused === null) {
    butler = spawnButler();
  } else {
    const hold = await holdButler(`http://127.0.0.1:${reused.port}`);
    if (hold.ok) {
      held = hold.held;
      butler = { proc: null, serving: Promise.resolve(reused.port) };
      butlerNote = ` (reusing running butler, pid ${reused.pid}, started ${new Date(reused.startedAt).toISOString()})`;
    } else {
      const outcome = decideAfterFailedHold(docDir, reused, liveButlerLock(docDir), hold.reason);
      if (outcome.kind === "refuse") throw new Error(outcome.message);
      console.error(outcome.note);
      butler = spawnButler();
    }
  }
```

(c) Immediately after `const butlerUrl = \`http://127.0.0.1:${boundButler}\`;`, insert:

```ts
  // The spawned path holds too. ONE RULE: the butler `zettel edit` is using stays alive for the
  // life of the invocation -- no second case for a reader to work out. This is the earliest it
  // can happen; the child has just told us the port it bound.
  if (held === null) {
    const hold = await holdButler(butlerUrl);
    if (!hold.ok) {
      butler.proc?.kill("SIGINT");
      surface.proc.kill("SIGINT");
      throw new Error(
        `zettel edit: the butler this invocation started on ${butlerUrl} did not accept a client ` +
        `(${hold.reason}). Nothing was opened.`,
      );
    }
    held = hold.held;
  }
  // Narrowed once, here, so the shutdown closures below read a constant rather than re-deriving
  // "is there a hold?" at every use — from this line on there is always exactly one.
  const heldButler: Held = held;
  // A butler exiting 0 under a live `edit` printed NOTHING before this: the child-exit relay
  // below reports non-zero codes only, and an idle-exit is a clean one. So the terminal kept
  // showing a URL for a record nothing could reach, and the absence had to be inferred.
  heldButler.onLost((reason) => {
    console.error(
      `zettel edit: the butler on ${butlerUrl} is gone (${reason}). The surface is still up but ` +
      `cannot reach the record. Nothing was lost — the record is on disk at ${docDir}. ` +
      `Ctrl+C and run 'zettel edit ${docDir}' again.`,
    );
  });
```

(d) In the existing `catch` around `Promise.all([butler.serving, surface.serving])` — the "Nothing
was opened" path — release the reuse hold before rethrowing, so a failed invocation stops being a
reason for someone else's butler to stay up. Add as the first line of the catch block:

```ts
    held?.release();
```

(`held?`, not `heldButler`, because this catch runs *before* the narrowing line in (c).)

(e) In `kill`, release first:

```ts
  const kill = (): void => {
    heldButler.release();
    butler.proc?.kill("SIGINT");
    surface.proc.kill("SIGINT");
  };
```

(f) After the final `await Promise.all(exits);`, add:

```ts
  // Every spawned child is gone; stop being a reason for a butler we did not spawn to stay up.
  heldButler.release();
```

- [ ] **Step 4: Run to verify it passes**

```bash
pnpm --filter zettel exec node --import tsx --test test/edit.test.ts
pnpm --filter zettel typecheck
```

Expected: G-1 PASSES, and **every pre-existing test in the file still passes** — in particular `zettel edit reuses a running butler already serving the same record` and `an occupied surface port refuses and opens nothing`. If the reuse test now fails on the `reusing running butler` string, the note is being computed before the hold; re-check (b).

- [ ] **Step 5: Prove the wiring, not just the module**

Run `test/edit.test.ts` after each mutation, confirm the named test reds, revert:

1. **Do not** mutate by dropping the reuse-path `held = hold.held` assignment — under the one-rule
   design that only *moves* the hold to the spawned-path block a few lines later, which still holds
   the same butler at the same URL, and G-1 stays green for a correct reason. The mutation that
   proves G-1 gates the hold rather than the message is to make the hold a lie: insert at the top of
   `holdButler`'s body
   ```ts
   return Promise.resolve({ ok: true, held: { release: () => {}, onLost: () => {} } });
   ```
   → nothing ever connects, `edit` prints `reusing running butler` exactly as before, and **G-1 must
   fail on `butler.exitCode` at ~2s**. Green here would mean G-1 is gating the printed line.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/edit.ts tools/zettel-cli/test/edit.test.ts
git commit -m "fix(zettel-cli): edit holds the butler it is using, on both paths

The reuse decision becomes the connection: edit learns which butler it is
using by holding a seatless client against it, so the window between
choosing and holding no longer exists as a place. The spawned path holds
too -- one rule, not two -- which also closes the --no-browser case where
a butler edit started had nothing connected to it at all.

'(reusing running butler, ...)' is now written from the hold rather than
from the lock file, so it means we are connected to it.

Row 39."
```

---

### Task 4: The two gates that stop a wrong-reason green (G-2, G-3)

**Files:**
- Modify: `tools/zettel-cli/test/edit.test.ts` (append)

**Interfaces:**
- Consumes: Task 3's wiring. No new exports.

- [ ] **Step 1: Write the failing tests**

Append to `tools/zettel-cli/test/edit.test.ts`:

```ts
// G-2 -- THE FIX MUST NOT BE A LEAK, AND THE BUTLER MUST DIE FOR THE RIGHT REASON.
//
// Row 38 exists because 38 butlers were alive and 35 served directories that no longer existed.
// A hold that outlived its holder would rebuild exactly that. The unref'd socket is what makes
// this true by construction -- SIGKILL cannot be caught, but the OS closes the fd regardless.
//
// The second assertion is the one that matters: without a LOWER bound this gate goes green if
// killing `edit` somehow crashes the butler instantly, which is a different defect wearing this
// gate's colour. Note the asymmetry -- the lower bound is the load-safe direction (a timer can
// fire late, never early), and the upper bound is a generous poll.
test(
  "G-2: killing zettel edit hands the butler back its countdown — a resumed window, not a propagated death",
  { timeout: 60_000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "zettel-edit-hold-leak-"));
    const rec = join(root, "r.zettel");
    const env = { ...seat("julian"), XDG_CONFIG_HOME: join(root, "xdg") };
    const bport = 14324;
    const idleSecs = 3;
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", rec], { env, stdio: "pipe" });

    const butler = spawn(
      "node",
      ["--import", TSX_LOADER, BUTLER_ENTRY, rec, String(bport), "--idle-exit", String(idleSecs)],
      { stdio: "ignore" },
    );
    let exitedAt: number | null = null;
    butler.on("exit", () => { exitedAt = Date.now(); });

    let edit: ReturnType<typeof spawn> | undefined;
    let buf = "";
    try {
      assert.equal(await waitUntil(() => isListening(bport), 20_000), true, "butler never bound");
      edit = spawn(
        "node",
        ["--import", TSX_LOADER, CLI_ENTRY, "edit", rec, "--port", "0", "--butler-port", "0", "--no-browser"],
        { env, stdio: "pipe" },
      );
      edit.stdout?.on("data", (d: Buffer) => { buf += d.toString(); });
      edit.stderr?.on("data", (d: Buffer) => { buf += d.toString(); });
      assert.equal(
        await waitUntil(async () => /reusing running butler/.test(buf), 40_000), true,
        `edit never reported reusing the running butler:\n${buf}`,
      );
      assert.equal(butler.exitCode, null, "precondition: the butler is alive and held");

      const t0 = Date.now();
      edit.kill("SIGKILL"); // uncatchable: no handler of ours runs, the OS closes the socket

      assert.equal(
        await waitUntil(async () => exitedAt !== null, 30_000), true,
        "the butler must idle-exit once edit's hold drops — a hold that outlives its holder is row 38 again",
      );
      const elapsed = exitedAt! - t0;
      assert.ok(
        elapsed >= 1_500,
        `the butler died ${elapsed}ms after the kill — that is a death propagating, not a ${idleSecs}s countdown resuming`,
      );
      assert.equal(butler.exitCode, 0, "and it must exit cleanly, the way idle-exit does");
    } finally {
      if (edit && edit.exitCode === null && edit.signalCode === null) edit.kill("SIGKILL");
      butler.kill("SIGKILL");
      await delay(300);
      freePort(bport);
      for (const m of buf.matchAll(/on http:\/\/127\.0\.0\.1:(\d+)/g)) freePort(Number(m[1]));
      rmSync(root, { recursive: true, force: true });
    }
  },
);

// G-3 -- THE HOLD IS ANONYMOUS.
//
// Holding a seat means accepting delivery: `zettel watch`'s dispatch routes on the presence
// roster, so a seat held by something that will never read makes the watcher stand down and
// spawn nobody. `edit`'s hold must never become a presence.
//
// THE POSITIVE CONTROL IS THE POINT. An empty roster is also what a broken roster endpoint
// returns, so "the roster is empty" alone asserts nothing about the hold -- it is the
// structurally-blind shape. A seated probe in the same fixture, read from the same endpoint,
// is what makes the emptiness mean something.
test(
  "G-3: edit's hold takes no seat — and the roster can still see one",
  { timeout: 60_000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "zettel-edit-hold-seat-"));
    const rec = join(root, "r.zettel");
    const env = { ...seat("julian"), XDG_CONFIG_HOME: join(root, "xdg") };
    const bport = 14325;
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", rec], { env, stdio: "pipe" });

    const butler = spawn(
      "node",
      // No --idle-exit: this gate is about the roster, and a countdown would add a second reason
      // for it to go red. One gate, one subject.
      ["--import", TSX_LOADER, BUTLER_ENTRY, rec, String(bport)],
      { stdio: "ignore" },
    );
    const roster = async (): Promise<{ agent: string }[]> =>
      (await (await fetch(`http://127.0.0.1:${bport}/roster`)).json()) as { agent: string }[];

    let edit: ReturnType<typeof spawn> | undefined;
    let probe: ReturnType<typeof httpGet> | undefined;
    let buf = "";
    try {
      assert.equal(await waitUntil(() => isListening(bport), 20_000), true, "butler never bound");
      edit = spawn(
        "node",
        ["--import", TSX_LOADER, CLI_ENTRY, "edit", rec, "--port", "0", "--butler-port", "0", "--no-browser"],
        { env, stdio: "pipe" },
      );
      edit.stdout?.on("data", (d: Buffer) => { buf += d.toString(); });
      edit.stderr?.on("data", (d: Buffer) => { buf += d.toString(); });
      assert.equal(
        await waitUntil(async () => /reusing running butler/.test(buf), 40_000), true,
        `edit never reported reusing the running butler:\n${buf}`,
      );

      assert.deepEqual(await roster(), [], "edit's hold must not appear in the presence roster");

      // The control. `sameDoc` requires the SAME path string edit passed, or the seat is ignored
      // and this control would silently prove nothing.
      probe = httpGet(
        `http://127.0.0.1:${bport}/events?as=${encodeURIComponent("probe/g3")}&doc=${encodeURIComponent(rec)}`,
      );
      assert.equal(
        await waitUntil(async () => (await roster()).length > 0, 15_000), true,
        "the control never appeared — this roster read cannot see a seat at all, so its emptiness above proved nothing",
      );
      const seats = await roster();
      assert.equal(seats.length, 1, `exactly one seat, the control's: ${JSON.stringify(seats)}`);
      assert.equal(seats[0]?.agent, "probe/g3");
    } finally {
      probe?.destroy();
      if (edit && edit.exitCode === null && edit.signalCode === null) edit.kill("SIGKILL");
      butler.kill("SIGKILL");
      await delay(300);
      freePort(bport);
      for (const m of buf.matchAll(/on http:\/\/127\.0\.0\.1:(\d+)/g)) freePort(Number(m[1]));
      rmSync(root, { recursive: true, force: true });
    }
  },
);
```

And add the tiny helper near the top of `edit.test.ts`, beside `isListening`:

```ts
// A raw held SSE connection, used as G-3's positive control. `fetch` would work too, but its
// response body has to be actively consumed to stay open, and an unconsumed one is a subtle way
// for a control to stop controlling anything.
const httpGet = (url: string) => {
  const req = httpRequest(url, { headers: { accept: "text/event-stream" } });
  req.on("error", () => { /* the test destroys this in its finally block */ });
  req.on("response", (res) => { res.resume(); });
  req.end();
  return req;
};
```

with `import { request as httpRequest } from "node:http";` added to the file's imports.

- [ ] **Step 2: Run to verify they pass**

```bash
pnpm --filter zettel exec node --import tsx --test test/edit.test.ts
```

Expected: both PASS. (Unlike G-1 these are not red-before-fix gates — Task 3 already landed. Step 3 is how they earn their keep.)

- [ ] **Step 3: Prove each can fail, for the reason it names**

Mutate, run, confirm the **named** test reds with the **stated** message, revert:

1. **G-2 cannot be reddened by mutating this codebase, and that is a fact about the gate, not a
   gap.** It asserts butler's countdown composed with the OS's fd cleanup; `unref` is irrelevant to
   it (SIGKILL closes descriptors either way — see the spec's §1 note). Prove it can fail by
   injecting a fault into its **fixture**, twice, reverting each:
   - Start G-2's butler **without** `--idle-exit` → the *upper* bound must fail at *"the butler must
     idle-exit once edit's hold drops"*. This proves the gate observes a real exit rather than
     assuming one.
   - Start it with `--idle-exit 0.05` (butler accepts fractional seconds — `Number.isFinite(secs) && secs > 0`,
     `index.ts:22-31`) → the *lower* bound must fail at *"that is a death propagating, not a … countdown
     resuming"*. This proves the two-sided clause is live rather than decorative, which is the whole
     reason it was added.
2. **The seat mutation, spelled out — because the obvious version does not work.** Appending only
   `?as=zettel-edit` does **not** red G-3: `claimsSeat` is `as !== null && as !== "" && sameDoc(servedDocDir, doc)`
   (`server.ts:314`), so a seat with no matching `doc` parameter is ignored and no roster entry
   appears. Worth knowing in its own right — the accidental-seat risk is smaller than it looks, and
   what G-3 actually guards is the *deliberate* version. To mutate faithfully: temporarily give
   `holdButler` a third parameter `docDir: string`, build the URL as
   `` `${base}/events?as=zettel-edit&doc=${encodeURIComponent(docDir)}` ``, and pass `docDir` from both
   call sites in `edit.ts`. Run → **G-3** must fail at *"edit's hold must not appear in the presence
   roster"*. Revert all three edits, parameter included.
3. In G-3, comment out the `probe = httpGet(...)` line → the test must fail at *"the control never appeared"*, **not** pass. If commenting out the control leaves the test green, the control is decorative and the gate is blind.

- [ ] **Step 4: Commit**

```bash
git add tools/zettel-cli/test/edit.test.ts
git commit -m "test(zettel-cli): the hold is not a leak, and it is anonymous

G-2 is two-sided against the kill instant: the butler must exit, and must
not exit before a full window has elapsed -- an instant death is a
propagated one, which is a different defect wearing this gate's colour.

G-3 carries a positive control, because an empty roster is also what a
broken roster endpoint returns. Verified by deleting the control and
watching the gate go red rather than green."
```

---

### Task 5: Whole-suite verification, the acceptance walk, and the board

**Files:**
- Modify: `docs/task-board.md` — **on `main`, not on this branch** (the board is shared coordination state)
- Modify: `docs/superpowers/specs/2026-08-11-edit-holds-its-butler-design.md` (a Follow-ups section, only if the slice found anything)

- [ ] **Step 1: Run every suite this branch can affect**

```bash
pnpm --filter zettel test 2>&1 | tail -8
pnpm --filter @zettel-tools/butler test 2>&1 | tail -8
pnpm --filter zettel typecheck
```

Expected: the CLI suite is the Task 1 baseline **+ 14** (7 from Task 1, 4 from Task 2, 1 from Task 3, 2 from Task 4 — recount against what you actually wrote and reconcile any difference rather than rounding). Butler's suite unchanged — this branch does not touch it. Typecheck clean. **Quote real numbers; a suite that collected zero files also exits 0.**

- [ ] **Step 2: The acceptance walk, by hand**

Not a test — the lived version of the row's own reproduction:

```bash
# terminal 1 — create the record first, then a butler with a short fuse, the way the row reproduced it
pnpm --filter zettel exec node --import tsx src/index.ts init /tmp/accept.zettel
pnpm --filter @zettel-tools/butler exec node src/index.ts /tmp/accept.zettel 14399 --idle-exit 3
```

```bash
# terminal 2
ZETTEL_NO_BROWSER=1 pnpm --filter zettel exec node --import tsx src/index.ts edit /tmp/accept.zettel --port 0 --butler-port 0
```

Confirm, and write down what you saw: `edit` says it is reusing the butler; **the butler is still alive a minute later**; then Ctrl+C the `edit` and confirm the butler idle-exits ~3s afterwards saying so. Then, with `edit` running, `kill -9` the butler from a third terminal and confirm `edit` prints the "is gone" line naming the port and the record path rather than going quiet.

- [ ] **Step 3: Read the branch as one diff**

```bash
git -C . diff main...HEAD
```

Read it as a single change rather than as five commits — per-commit review inspects intentions, whole-branch review inspects compositions. Look specifically for: a message that names a variable that is no longer in scope where it prints; the `butlerNote` path when the hold falls through to spawn (it must be empty, not stale); and any place `held` can be non-null while `butler` is a `Child` that failed.

- [ ] **Step 4: Fill in the board row — on `main`**

The board is shared coordination state and lands on `main` in its own commit, branch or no branch. From the primary checkout (`/Users/juliankrispel/projects/zettel`, which is on `main`), edit row 39's **Landed** cell to carry: the branch and commit range, the gate names and what each proved, the mutations run and which test each reddened, the measured suite counts before and after, the acceptance-walk result, and an explicit statement of whether this is merged to `main` (merging is Julian's call; **nothing is pushed**).

```bash
git -C /Users/juliankrispel/projects/zettel add docs/task-board.md
git -C /Users/juliankrispel/projects/zettel commit -m "board: row 39 — zettel edit holds the butler it is using"
```

- [ ] **Step 5: Record follow-ups in the spec, if any**

If the slice found anything it did not fix, append a `## Follow-ups (<date>)` section to the spec naming each one, what is and is not affected, and whether it is pre-existing. Two are already known and must appear whatever else you find:

- `handleEvents`'s 18 positional parameters (`tools/butler/src/server.ts:294`) — untouched by this slice, wants its own row.
- Whether `test/butler-hold.test.ts`'s stub is reusable for row 37 follow-up (c) (`watch --next --json`'s `reply` field has no butler-free door). A note, not a promise.

```bash
git add docs/superpowers/specs/2026-08-11-edit-holds-its-butler-design.md
git commit -m "docs: row 39's follow-ups, recorded where the spec's readers are"
```

---

## Self-Review

**Spec coverage.** §1 the hold → Task 1. §1's bounded `hello` wait → Task 1 (impl) + Task 1 Step 2 test 2 + Step 6 mutation 1. §1's seatless property → Task 1 (impl) + Task 4 G-3. §1's unref → Task 1's driver gate + Task 4 G-2. §2 `decideAfterFailedHold` → Task 1 (impl), Task 2 (G-4). §3 sequencing, both paths → Task 3. §4's four messages → Task 3 (b), (c) — message 1 in `decideAfterFailedHold`'s spawn arm, message 2 in its refuse arm, message 3 in the spawned-hold failure throw, message 4 in `onLost`. §4's pre-existing silence → Task 3 (c)'s comment + the `onLost` line that covers both paths. G-1…G-5 → Tasks 1, 2, 3, 4. Acceptance → Task 5 Step 2. **No gap found.**

**Type consistency.** `Hold`/`Held`/`HoldFailure`/`ReuseOutcome`/`holdButler`/`decideAfterFailedHold`/`HOLD_TIMEOUT_MS` are spelled identically in Tasks 1-4. `decideAfterFailedHold`'s four parameters are `(docDir, lock, reread, reason)` at both its definition and its one call site in Task 3 (b). `ButlerLockInfo` is imported from `../../butler/src/lock.ts`, the same relative path `edit.ts` already uses for `liveButlerLock`. `Held` is imported as a type in Task 3 and used as `Held | null`.

**Two things a fresh implementer will hit that the plan states rather than hides:** Task 2 Step 2 expects one of its four new tests to be **red on arrival** (the stack-frame assertion) and Step 3 fixes it — that is deliberate, not a mistake in the plan. And Task 4 Step 3 mutation 2 is awkward to write faithfully; if a clean minimal mutation cannot be made, say so in the report rather than skipping the proof silently.
