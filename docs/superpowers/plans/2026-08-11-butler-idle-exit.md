# Butler Idle-Exit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A butler that was spawned by `zettel edit` exits 0 once nobody has been connected to it for N seconds, so an impolite parent death can no longer leave one running forever.

**Architecture:** Invert the requirement — continued existence needs an ongoing reason (a connected SSE client) instead of termination needing someone to remember. A new `idleWatch` module owns one timer; a new `clients` registry module owns the single place where the client set and the seat roster change together, so the timer can never be forgotten and `seats ⊆ clients` holds by construction. `butler <dir> <port> --idle-exit <secs>` arms it; without the flag the butler's contract is byte-identical to today. `zettel edit` always passes it. Shipping alongside: the roster-absence message stops blaming slowness for a refused connection and names the escape.

**Tech Stack:** TypeScript run through Node's native type-stripping / `tsx`; `node:http`; Node's native test runner (`node --test`) for `tools/butler` and `tools/zettel-cli`; Playwright for the one real-browser measurement.

**Spec:** `docs/superpowers/specs/2026-08-11-butler-idle-exit-design.md` (status: accepted). Read it before Task 1 — this plan implements it and does not restate its reasoning.

## Global Constraints

- **The bare butler's contract is preserved byte-identical.** With no `--idle-exit`, `butler <docDir> [port]` behaves exactly as it does today — same stdout lines, same lifetime, no timer created. Acceptance walk item 3 is the gate.
- **Idle means no connected SSE clients.** Not "no recent requests": `/working`, `/working/clear`, `/selection`, `/txn`, `/doc`, `/roster` are fire-and-forget or one-shot and must never extend a life.
- **The timer arms at readiness (`listening`), never at spawn.** Cold `tsx` compile and bundle work happen before the socket binds, so one N covers both first spawn and steady state. No separate initial grace period, no second constant.
- **Tests in `tools/butler` and `tools/zettel-cli` use `node --test`, never vitest.** `vitest run tools/butler` collects ZERO files and exits 0 — a green that means nothing. Every verification step below names an exact command; run that one and read the count it prints.
- **Red-first, then mutation, for every gate.** Run the new test before the fix and watch it fail; then, once green, delete the specific line the gate claims to guard and watch it fail again. A gate that passes both ways guards nothing.
- **`console.error` for butler diagnostics, never `console.log`.** `zettel edit` parses butler's stdout for the bound-port line (`edit.ts` reads `server.address()` output); a new stdout line risks that parse.
- **Commit code and record files separately.** Never `git add -A` / `git add .` in this repo — stage paths explicitly. `*.zettel/txns/*.json` files may appear at any moment from other live seats.
- **Never push to any remote.** Merging to local `main` is normal; pushing is Julian's call alone.
- **Branch:** `claude/butler-idle-exit`, cut from `main`. `main` lives in the primary checkout — if a worktree is used, branch from main (`git worktree add .worktrees/butler-idle-exit -b claude/butler-idle-exit main`) and verify with `realpath` that `node_modules/tsx` resolves inside the worktree before trusting any green.

## Open question for Julian — flagged, not silently decided

The spec's Pin 3 message names an escape that **does not exist**: there is no `zettel butler` verb. Verified — `zettel --help` lists 20 verbs and `butler` is not among them; `tools/zettel-cli/package.json` exposes exactly one bin (`zettel`), and the butler is bundled as an internal entry (`paths.ts:40`), not published as a binary. The only user-facing door to a butler is `zettel edit <dir>`, and that butler is precisely the one that idle-exits.

**This plan writes the escape as `zettel edit <dir>` only** (true in both source and bundle mode) and drops the "one that outlives the session" clause rather than shipping a message naming a command a reader cannot run. Task 8 records the deviation in the spec's follow-ups. If Julian wants the long-lived escape to be real, that is a `zettel edit --keep-butler` (or `--butler-idle-exit 0`) follow-up slice — named in Task 8, not built here.

---

## File structure

| File | Responsibility |
|---|---|
| `tools/butler/src/idle.ts` (create) | The idle countdown. One timer, armed only when ready AND client count is zero. Absent option ⇒ every method is a no-op, which is the bare butler's specified contract, not a substitution for a missing value. |
| `tools/butler/src/clients.ts` (create) | The single place the client set and seat map change together. Establishes `seats ⊆ clients` by construction and notifies the idle watch, so neither can be forgotten at a call site. |
| `tools/butler/src/server.ts` (modify) | `ButlerOptions.idleExit`; construct the watch; route `handleEvents`'s add/remove through the registry; `ready()` on `listening`, `stop()` on `close`. |
| `tools/butler/src/index.ts` (modify) | Parse `--idle-exit <secs>`; refuse a bad value loudly; wire `onExit` to a reported `process.exit(0)`. |
| `tools/zettel-cli/src/edit.ts` (modify) | Export `butlerSpawnArgs()`; always pass `--idle-exit`. |
| `tools/zettel-cli/src/watch/dispatch.ts` (modify) | `RosterRead.failure` — refused / timeout / unusable / no-butler, instead of one undifferentiated `unreachable`. |
| `tools/zettel-cli/src/index.ts` (modify) | The absence message: name the cause and the escape; state what was and was not written. |
| `tools/butler/test/clients.test.ts` (create) | The `seats ⊆ clients` invariant pin. |
| `tools/butler/test/idle-exit.test.ts` (create) | Unit gates on the watch + in-process gates through `createButler` + process-level gates through the real CLI. |
| `tools/zettel-cli/test/roster-absence.test.ts` (create) | Cause classification and the user-facing message, including "the write still happened". |
| `tools/zettel-cli/test/edit.test.ts` (modify) | `butlerSpawnArgs` carries the flag; a resident `zettel watch` keeps a butler alive past N. |
| `tools/newsprint/e2e/reconnect-gap.e2e.ts` (create) | Task 1's measurement, kept as a permanent ceiling gate on the reconnect gap. |
| `tools/butler/README.md`, `docs/task-board.md`, the spec (modify) | Documentation, board row 36, and the receipt for N. |

---

### Task 1: Measure the real reconnect gap and choose N

Pin 4 says N must exceed the worst honest reconnect gap by a wide margin, and that the constants already in the tree (`watch` 1000 ms fixed backoff at `watch/index.ts:206`; browser `EventSource` default ~3 s at `main.ts:919`; heartbeat 15 000 ms at `server.ts:231`) are the floor, not the answer. The missing number is a real page reload against the real surface, bundle parse included. This task produces it. Nothing else in the plan can honestly pick N first, so this task runs first.

The measurement is taken against an **unmodified** butler — it measures the browser's behaviour, not ours.

**Files:**
- Create: `tools/newsprint/e2e/reconnect-gap.e2e.ts`
- Read: `tools/newsprint/e2e/harness.ts` (exports `startSession`, `waitUntilReady`, `Session`)

**Interfaces:**
- Consumes: nothing.
- Produces: the constant `BUTLER_IDLE_EXIT_SECS` (a number, seconds) used verbatim by Tasks 5 and 6, and a measured receipt line recorded in the spec by Task 8.

- [ ] **Step 1: Write the measurement gate**

Create `tools/newsprint/e2e/reconnect-gap.e2e.ts`:

```ts
import { test, expect } from "@playwright/test";
import { startSession, waitUntilReady, type Session } from "./harness.ts";

// PIN 4's OWED MEASUREMENT, kept as a gate rather than thrown away after one reading.
//
// Butler idle-exit kills a butler that has no connected SSE client for N seconds. The one way
// that can be wrong is a live reader whose client is briefly gone: a page reload drops the
// EventSource and re-opens it after the bundle parses. If that gap ever approaches N, a butler
// dies under a reader who never left. So the gap is measured HERE, against the real surface with
// a real bundle, and asserted to stay far below N.
//
// The butler is UNMODIFIED in this file. What is measured is the browser's behaviour.
//
// Method: poll /roster. The page connects with `?as=<seat>&doc=<rec>`, so it appears in the
// roster (server.ts's `rosterJson` lists seated clients); no other client exists in this scene,
// so roster length goes 1 -> 0 -> 1 across a reload. Polling is an ordinary GET and never joins
// the client set, so the observer cannot perturb what it observes.
const POLL_MS = 10;

const rosterSize = async (butlerUrl: string): Promise<number> => {
  const res = await fetch(`${butlerUrl}/roster`);
  const seats = (await res.json()) as unknown[];
  return seats.length;
};

/** Poll until `pred(size)`, returning the wall-clock ms at which it first held. */
const until = async (butlerUrl: string, pred: (n: number) => boolean, timeoutMs: number): Promise<number> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred(await rosterSize(butlerUrl))) return Date.now();
    if (Date.now() >= deadline) throw new Error(`roster never satisfied predicate within ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
};

test("a page reload's disconnect-to-reconnect gap stays far below the idle-exit budget", async ({ page }) => {
  test.setTimeout(180_000);
  let session: Session | undefined;
  try {
    session = await startSession({ prefix: "reconnect-gap-" });
    await page.goto(session.url);
    await waitUntilReady(page);
    await until(session.butlerUrl, (n) => n === 1, 30_000);

    const gaps: number[] = [];
    for (let i = 0; i < 5; i++) {
      const reload = page.reload();
      const gone = await until(session.butlerUrl, (n) => n === 0, 30_000);
      const back = await until(session.butlerUrl, (n) => n === 1, 60_000);
      gaps.push(back - gone);
      await reload;
      await waitUntilReady(page);
    }

    const worst = Math.max(...gaps);
    console.log(`reconnect gap ms: ${gaps.join(", ")} | worst ${worst}`);

    // The ceiling, not the reading. If a future change makes reconnection an order of magnitude
    // slower, this fails while there is still an enormous margin to N -- which is the point.
    expect(worst).toBeLessThan(15_000);
  } finally {
    session?.stop();
  }
});
```

- [ ] **Step 2: Run it and record the numbers**

Run: `pnpm exec playwright test tools/newsprint/e2e/reconnect-gap.e2e.ts --reporter=list`
Expected: PASS, and stdout contains a line `reconnect gap ms: ...`. **Copy that line verbatim** — it is the receipt Task 8 records. If it fails to reach a roster of 1 at all, the scene is broken, not the measurement: check that the butler and surface both started (`session.url` in the failure output) before changing anything.

- [ ] **Step 3: Choose N and write it down**

Rule from the spec: N must exceed the worst honest reconnect gap **by a wide margin**. Take the worst reading from Step 2 and choose:

- If worst < 10 s: **N = 120** (the spec's proposed starting point — ~40× the browser default retry, 8× the heartbeat, and >12× the measured worst).
- If worst ≥ 10 s: N = the smallest multiple of 60 that is at least 20× worst, and say so in the receipt.

Write the chosen number here before continuing, so Tasks 5 and 6 quote a decided value rather than re-deriving it:

> **N = ______ seconds.** Worst measured reload gap: ______ ms (5 reloads: ______). Ratio: ______×.

- [ ] **Step 4: Commit**

```bash
git add tools/newsprint/e2e/reconnect-gap.e2e.ts
git commit -m "test(newsprint): measure the page-reload reconnect gap, and cap it

Pin 4 of the butler idle-exit spec owes a measured disconnect-to-reconnect
gap on the real surface before N can be chosen. This takes it against an
unmodified butler and keeps it as a ceiling gate."
```

---

### Task 2: The client registry — `seats ⊆ clients` by construction

Pin 1 removed a clause instead of adding one: *"no clients AND empty roster"* is logically just *"no clients"*, because `seats.set(res, as)` runs only after `clients.add(res)`. That is true today by the accident of two adjacent statements. This task makes it true by construction and pins it, so a future non-SSE presence path fails loudly instead of quietly letting a resident agent be reaped.

**Files:**
- Create: `tools/butler/src/clients.ts`
- Test: `tools/butler/test/clients.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `registerClient(clients, seats, res, seat, idle)` and `unregisterClient(clients, seats, res, idle): string | undefined` — used by `handleEvents` in Task 4. The `idle` parameter is typed `IdleWatch` from Task 3; write Task 3 first if you prefer the file to typecheck as you go, or write this file with the import and expect one `tsc` error until Task 3 lands.

- [ ] **Step 1: Write the failing test**

Create `tools/butler/test/clients.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import { registerClient, unregisterClient } from "../src/clients.ts";
import { idleWatch } from "../src/idle.ts";

// THE INVARIANT: every seat in the roster belongs to a connection in the client set.
//
// It matters because idle-exit is defined as "no connected clients" and DOES NOT carry a
// second "and the roster is empty" clause -- the spec removed that clause as redundant rather
// than keeping it as a safety net. Redundant is a property of the code, not of the universe:
// if a later presence path ever seats an entry without adding a client, a resident agent
// becomes invisible to the idle check and gets reaped mid-doorbell. This test is the tripwire
// that fires the moment that becomes possible.

const res = (n: number) => ({ id: n }) as unknown as ServerResponse;
const OFF = idleWatch(undefined);

const seatsSubsetOfClients = (clients: Set<ServerResponse>, seats: Map<ServerResponse, string>): boolean =>
  [...seats.keys()].every((r) => clients.has(r));

test("a seated client is in the client set, and the roster is never larger than it", () => {
  const clients = new Set<ServerResponse>();
  const seats = new Map<ServerResponse, string>();

  registerClient(clients, seats, res(1), "cc/one", OFF);
  registerClient(clients, seats, res(2), null, OFF); // anonymous observer: client, no seat

  assert.equal(clients.size, 2);
  assert.equal(seats.size, 1);
  assert.ok(seatsSubsetOfClients(clients, seats), "seats must be a subset of clients");
});

test("the invariant holds across an arbitrary register/unregister sequence", () => {
  const clients = new Set<ServerResponse>();
  const seats = new Map<ServerResponse, string>();
  const handles = [res(1), res(2), res(3), res(4)];

  const script: readonly (readonly [number, string | null])[] = [
    [0, "cc/a"], [1, null], [2, "cc/b"], [3, "cc/c"],
  ];
  for (const [i, seat] of script) {
    registerClient(clients, seats, handles[i]!, seat, OFF);
    assert.ok(seatsSubsetOfClients(clients, seats), `subset broken after registering ${i}`);
  }
  for (const i of [2, 0, 3, 1]) {
    unregisterClient(clients, seats, handles[i]!, OFF);
    assert.ok(seatsSubsetOfClients(clients, seats), `subset broken after unregistering ${i}`);
  }
  assert.equal(clients.size, 0);
  assert.equal(seats.size, 0);
});

test("unregisterClient returns the seat it removed, and undefined for an anonymous client", () => {
  const clients = new Set<ServerResponse>();
  const seats = new Map<ServerResponse, string>();
  const named = res(1);
  const anon = res(2);
  registerClient(clients, seats, named, "cc/named", OFF);
  registerClient(clients, seats, anon, null, OFF);

  assert.equal(unregisterClient(clients, seats, named, OFF), "cc/named");
  assert.equal(unregisterClient(clients, seats, anon, OFF), undefined);
});
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node --test tools/butler/test/clients.test.ts`
Expected: FAIL — `Cannot find module '../src/clients.ts'`.

- [ ] **Step 3: Write the implementation**

Create `tools/butler/src/clients.ts`:

```ts
import type { ServerResponse } from "node:http";
import type { IdleWatch } from "./idle.ts";

// THE ONE PLACE the client set and the seat roster change together.
//
// Two facts depend on that being one place rather than two. First, `seats ⊆ clients`: idle-exit
// asks only "is anyone connected", and it is allowed to ask only that because a seat cannot
// exist without a connection. Second, the idle countdown: it must be re-evaluated on EVERY
// membership change, and a notification you have to remember at each call site is a
// notification that eventually gets forgotten at one of them.
//
// So neither is a rule written in a comment -- both are consequences of there being a single
// function to call. See tools/butler/test/clients.test.ts for the invariant, and
// docs/superpowers/specs/2026-08-11-butler-idle-exit-design.md Pin 1 for why the roster clause
// is pinned rather than carried.

export const registerClient = (
  clients: Set<ServerResponse>,
  seats: Map<ServerResponse, string>,
  res: ServerResponse,
  seat: string | null,
  idle: IdleWatch,
): void => {
  // Membership FIRST: this ordering is what makes the subset invariant structural.
  clients.add(res);
  if (seat !== null) seats.set(res, seat);
  idle.clientsChanged(clients.size);
};

/** Removes the connection from both collections; returns the seat it held, if it held one. */
export const unregisterClient = (
  clients: Set<ServerResponse>,
  seats: Map<ServerResponse, string>,
  res: ServerResponse,
  idle: IdleWatch,
): string | undefined => {
  const seat = seats.get(res);
  clients.delete(res);
  seats.delete(res);
  idle.clientsChanged(clients.size);
  return seat;
};
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test tools/butler/test/clients.test.ts`
Expected: PASS, `# pass 3`. (This requires Task 3's `idle.ts` to exist. If you are working strictly in order, do Task 3's Steps 1–3 first, then return here.)

- [ ] **Step 5: Mutation — prove the gate fails for the right reason**

Delete the line `clients.add(res);` from `registerClient` and re-run.
Expected: FAIL on "seats must be a subset of clients".
Restore the line, re-run, confirm PASS.

- [ ] **Step 6: Commit**

```bash
git add tools/butler/src/clients.ts tools/butler/test/clients.test.ts
git commit -m "refactor(butler): one registry for clients and seats

Makes 'seats is a subset of clients' a consequence of there being one
function rather than two adjacent statements, and gives the idle
countdown a single membership-change site it cannot be forgotten at."
```

---

### Task 3: The idle countdown

**Files:**
- Create: `tools/butler/src/idle.ts`
- Test: `tools/butler/test/idle-exit.test.ts` (first half; Task 4 adds to the same file)

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `interface IdleExit { readonly afterMs: number; readonly onExit: () => void }`
  - `interface IdleWatch { readonly ready: () => void; readonly clientsChanged: (count: number) => void; readonly stop: () => void; readonly armed: () => boolean }`
  - `idleWatch(exit: IdleExit | undefined): IdleWatch`

- [ ] **Step 1: Write the failing tests**

Create `tools/butler/test/idle-exit.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { idleWatch } from "../src/idle.ts";

// Unit gates on the countdown itself. Real timers at tiny values rather than mocked ones: the
// thing under test IS a timer, and a mocked clock would gate the arithmetic around an
// abstraction instead of the behaviour that keeps a butler alive.

test("an absent idle-exit option arms nothing -- the bare butler's contract", async () => {
  let exited = false;
  const w = idleWatch(undefined);
  w.ready();
  w.clientsChanged(0);
  assert.equal(w.armed(), false);
  await delay(60);
  assert.equal(exited, false);
});

test("the countdown arms at readiness, not at construction", async () => {
  let exited = 0;
  const w = idleWatch({ afterMs: 40, onExit: () => { exited++; } });
  assert.equal(w.armed(), false, "constructed but not ready: nothing should be counting");
  await delay(80);
  assert.equal(exited, 0, "a butler that never bound a socket must not exit on a timer");
  w.ready();
  assert.equal(w.armed(), true);
  await delay(120);
  assert.equal(exited, 1);
  w.stop();
});

test("a connected client disarms the countdown; the last one to leave re-arms it", async () => {
  let exited = 0;
  const w = idleWatch({ afterMs: 40, onExit: () => { exited++; } });
  w.ready();
  w.clientsChanged(1);
  assert.equal(w.armed(), false, "someone is connected: nothing should be counting");
  await delay(120);
  assert.equal(exited, 0, "a butler with a live client must never idle-exit");

  w.clientsChanged(0);
  assert.equal(w.armed(), true);
  await delay(120);
  assert.equal(exited, 1);
  w.stop();
});

test("a reconnection inside the window resets the countdown rather than shortening it", async () => {
  let exited = 0;
  const w = idleWatch({ afterMs: 100, onExit: () => { exited++; } });
  w.ready();
  w.clientsChanged(1);
  w.clientsChanged(0);          // client leaves: 100ms starts
  await delay(60);              // 60ms elapsed
  w.clientsChanged(1);          // client returns inside the window
  await delay(80);              // past the ORIGINAL deadline
  assert.equal(exited, 0, "the reconnect must cancel the countdown, not merely pause it");
  w.clientsChanged(0);
  await delay(60);
  assert.equal(exited, 0, "and the new countdown must start from zero, not from 60ms in");
  await delay(80);
  assert.equal(exited, 1);
  w.stop();
});

test("stop() disarms, so a closed server cannot exit a process that outlived it", async () => {
  let exited = 0;
  const w = idleWatch({ afterMs: 40, onExit: () => { exited++; } });
  w.ready();
  assert.equal(w.armed(), true);
  w.stop();
  assert.equal(w.armed(), false);
  await delay(120);
  assert.equal(exited, 0);
});

test("onExit fires exactly once", async () => {
  let exited = 0;
  const w = idleWatch({ afterMs: 30, onExit: () => { exited++; } });
  w.ready();
  await delay(200);
  assert.equal(exited, 1);
  w.stop();
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test tools/butler/test/idle-exit.test.ts`
Expected: FAIL — `Cannot find module '../src/idle.ts'`.

- [ ] **Step 3: Write the implementation**

Create `tools/butler/src/idle.ts`:

```ts
// IDLE-EXIT: continued existence requires an ongoing reason.
//
// The defect this exists to remove (2026-08-11: 38 butlers alive, 35 serving directories that
// no longer existed, oldest up twelve days) is not a missing signal handler. SIGKILL cannot be
// caught, so no enumeration of signals can close it -- the parent will always sometimes die
// impolitely. The assumption being deleted is that someone remembers to kill the butler.
//
// IDLE = NO CONNECTED SSE CLIENTS. Deliberately not "no recent requests": /working, /selection
// and /txn are fire-and-forget, and letting them extend a life would keep a butler alive for a
// writer who is not reading. A resident `zettel watch --butler` IS a real SSE client
// (watch/index.ts's connectPresence holds /events open with a blocking reader loop), so the
// doorbell is safe under this definition -- that verification is the spec's Pin 1.
//
// Spec: docs/superpowers/specs/2026-08-11-butler-idle-exit-design.md

export interface IdleExit {
  /** How long with nobody connected before this butler stops existing. */
  readonly afterMs: number;
  /** What "exit" means. The process-level meaning lives at the CLI, not here. */
  readonly onExit: () => void;
}

export interface IdleWatch {
  /** The socket is bound and serving. PIN 2: the countdown starts here, never at spawn. */
  readonly ready: () => void;
  /** The client set changed size. Call on every add and every remove. */
  readonly clientsChanged: (count: number) => void;
  /** The server is closing; stop counting. */
  readonly stop: () => void;
  /** Whether a countdown is currently running. Introspection for the gates. */
  readonly armed: () => boolean;
}

const NEVER: IdleWatch = {
  ready: () => {},
  clientsChanged: () => {},
  stop: () => {},
  armed: () => false,
};

export const idleWatch = (exit: IdleExit | undefined): IdleWatch => {
  // No flag, no timer, no behaviour. This is not a fallback standing in for a missing value --
  // "runs until killed" is the bare butler's SPECIFIED contract, and a butler nobody armed is
  // one whose owner is a human who knows it exists.
  if (exit === undefined) return NEVER;

  let timer: NodeJS.Timeout | null = null;
  let serving = false;
  let clients = 0;

  const disarm = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  // Always disarm-then-decide. A reconnection must RESET the countdown, not resume a partially
  // spent one: a reader who leaves at t=0, returns at t=59 and leaves again at t=60 has been
  // present, and must buy a full new window rather than one second of grace.
  const reassess = (): void => {
    disarm();
    if (!serving || clients > 0) return;
    timer = setTimeout(() => {
      timer = null;
      exit.onExit();
    }, exit.afterMs);
  };

  return {
    ready: () => { serving = true; reassess(); },
    clientsChanged: (count: number) => { clients = count; reassess(); },
    stop: () => { serving = false; disarm(); },
    armed: () => timer !== null,
  };
};
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --test tools/butler/test/idle-exit.test.ts`
Expected: PASS, `# pass 6`.

- [ ] **Step 5: Mutation — prove two gates fail for the right reason**

1. In `reassess`, change `if (!serving || clients > 0) return;` to `if (clients > 0) return;` (drops Pin 2's readiness condition). Re-run.
   Expected: FAIL on "constructed but not ready: nothing should be counting".
2. Restore, then change `reassess` so it only arms when no timer exists (`if (timer !== null) return;` before `disarm()`), which turns a reconnect into a pause rather than a reset. Re-run.
   Expected: FAIL on "the reconnect must cancel the countdown, not merely pause it".
3. Restore both, re-run, confirm `# pass 6`.

- [ ] **Step 6: Run Task 2's test now that `idle.ts` exists**

Run: `node --test tools/butler/test/clients.test.ts`
Expected: PASS, `# pass 3`.

- [ ] **Step 7: Commit**

```bash
git add tools/butler/src/idle.ts tools/butler/test/idle-exit.test.ts
git commit -m "feat(butler): the idle countdown

One timer, armed only once the socket is serving and nobody is connected.
No flag means no timer at all -- the bare butler's contract is untouched."
```

---

### Task 4: Wire the countdown into `createButler`

**Files:**
- Modify: `tools/butler/src/server.ts` (options at `:223-228`, `handleEvents` at `:289-352`, `createButler` at `:354`, the returned server at `:612` and `:681`)
- Test: `tools/butler/test/idle-exit.test.ts` (append)

**Interfaces:**
- Consumes: `idleWatch`, `IdleExit`, `IdleWatch` (Task 3); `registerClient`, `unregisterClient` (Task 2).
- Produces: `ButlerOptions.idleExit?: IdleExit`, consumed by `tools/butler/src/index.ts` in Task 5.

- [ ] **Step 1: Write the failing tests**

Append to `tools/butler/test/idle-exit.test.ts`:

```ts
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createButler } from "../src/server.ts";

// In-process gates through the real server. These are the acceptance walk's items 1, 2, 4 and 5
// at unit speed; item 3 (the hand-started butler) is Task 5's process-level gate.

const bootDoc = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "butler-idle-"));
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), '{"markOps":[],"runs":[],"v":1}');
  return dir;
};

const listen = (srv: Server): Promise<number> =>
  new Promise((res) => srv.listen(0, "127.0.0.1", () => res((srv.address() as AddressInfo).port)));

/** An SSE client held open exactly the way a browser or `zettel watch` holds one. */
const connect = async (port: number, as?: string): Promise<{ close: () => void }> => {
  const ac = new AbortController();
  const qs = as === undefined ? "" : `?as=${encodeURIComponent(as)}`;
  const res = await fetch(`http://127.0.0.1:${port}/events${qs}`, { signal: ac.signal });
  // Drain in the background; without a reader the socket can stay unestablished.
  void res.body?.getReader().read().catch(() => {});
  await delay(50); // let the server register the connection before anyone asserts on it
  return { close: () => ac.abort() };
};

test("a butler with no client exits after the idle window, and says why", { timeout: 15_000 }, async () => {
  const dir = bootDoc();
  let exits = 0;
  const server = createButler(dir, { idleExit: { afterMs: 200, onExit: () => { exits++; } } });
  try {
    await listen(server);
    assert.equal(exits, 0);
    await delay(600);
    assert.equal(exits, 1, "nobody ever connected: this butler has no reason to exist");
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a connected client keeps the butler alive indefinitely", { timeout: 15_000 }, async () => {
  const dir = bootDoc();
  let exits = 0;
  const server = createButler(dir, { idleExit: { afterMs: 150, onExit: () => { exits++; } } });
  let client: { close: () => void } | undefined;
  try {
    const port = await listen(server);
    client = await connect(port, "cc/resident");
    await delay(700); // several windows
    assert.equal(exits, 0, "a resident agent must never be reaped out from under its doorbell");
  } finally {
    client?.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an anonymous client (no ?as=) also counts as a reason to exist", { timeout: 15_000 }, async () => {
  const dir = bootDoc();
  let exits = 0;
  const server = createButler(dir, { idleExit: { afterMs: 150, onExit: () => { exits++; } } });
  let client: { close: () => void } | undefined;
  try {
    const port = await listen(server);
    client = await connect(port); // a reader that never claimed a seat is still a reader
    await delay(500);
    assert.equal(exits, 0);
  } finally {
    client?.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the last client leaving starts the countdown", { timeout: 15_000 }, async () => {
  const dir = bootDoc();
  let exits = 0;
  const server = createButler(dir, { idleExit: { afterMs: 200, onExit: () => { exits++; } } });
  try {
    const port = await listen(server);
    const client = await connect(port, "cc/leaving");
    await delay(300);
    assert.equal(exits, 0);
    client.close();
    await delay(700);
    assert.equal(exits, 1);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// PIN 4's GATE, at unit scale: a reconnect inside the window must not cost the butler its life.
test("a client that disconnects and returns inside the window finds the butler serving", { timeout: 15_000 }, async () => {
  const dir = bootDoc();
  let exits = 0;
  const server = createButler(dir, { idleExit: { afterMs: 1000, onExit: () => { exits++; } } });
  try {
    const port = await listen(server);
    const first = await connect(port, "cc/refresher");
    first.close();
    await delay(200); // well inside the 1000ms window -- a page reload's gap
    const second = await connect(port, "cc/refresher");
    await delay(1200); // past the ORIGINAL deadline
    assert.equal(exits, 0, "the reconnect renews the reason to exist");
    const res = await fetch(`http://127.0.0.1:${port}/doc`);
    assert.equal(res.ok, true, "and the butler is still serving, not merely un-exited");
    second.close();
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("without idleExit, createButler arms nothing at all", { timeout: 15_000 }, async () => {
  const dir = bootDoc();
  const server = createButler(dir);
  try {
    const port = await listen(server);
    await delay(400);
    const res = await fetch(`http://127.0.0.1:${port}/doc`);
    assert.equal(res.ok, true, "the bare butler's contract is unchanged");
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Run to verify the new tests fail**

Run: `node --test tools/butler/test/idle-exit.test.ts`
Expected: FAIL — the `idleExit` option is not read, so "a butler with no client exits after the idle window" fails with `exits` 0 ≠ 1.

- [ ] **Step 3: Add the option**

In `tools/butler/src/server.ts`, add the import near the other local imports:

```ts
import { idleWatch, type IdleExit } from "./idle.ts";
import { registerClient, unregisterClient } from "./clients.ts";
```

Extend `ButlerOptions` (currently `:223-228`):

```ts
interface ButlerOptions {
  readonly eventSweepMs?: number;
  readonly eventWatch?: boolean;
  readonly eventRetentionLimit?: number;
  readonly eventHeartbeatMs?: number;
  // Absent means "runs until killed" -- see idle.ts. The CLI decides what exiting means;
  // the server only decides when there is no longer a reason not to.
  readonly idleExit?: IdleExit;
}
```

- [ ] **Step 4: Route membership through the registry and notify the watch**

In `handleEvents`, add one parameter after `clients` and `seats`:

```ts
  clients: Set<ServerResponse>,
  seats: Map<ServerResponse, string>,
  idle: IdleWatch,
```

(and `import type { IdleWatch } from "./idle.ts";` — fold it into the import added in Step 3.)

Replace the membership lines (currently `:322-324`):

```ts
  clients.add(res);
  if (claimsSeat) {
    seats.set(res, as);
    if (!since.has(as)) since.set(as, Date.now());
  }
```

with:

```ts
  registerClient(clients, seats, res, claimsSeat ? as : null, idle);
  if (claimsSeat && !since.has(as)) since.set(as, Date.now());
```

Replace the close handler's first three lines (currently `:337-341`):

```ts
  req.on("close", () => {
    const agent = seats.get(res);
    clearInterval(heartbeat);
    clients.delete(res);
    seats.delete(res);
```

with:

```ts
  req.on("close", () => {
    clearInterval(heartbeat);
    const agent = unregisterClient(clients, seats, res, idle);
```

Pass `idle` at the single call site (`:657-658` area, in the `/events` route):

```ts
        clients,
        seats,
        idle,
```

- [ ] **Step 5: Construct the watch and bind it to the server's life**

In `createButler`, next to the collections (around `:357`):

```ts
  const idle = idleWatch(opts.idleExit);
```

Then change the return (currently `:612` `return createServer((req, res) => {` … `:681` `}).on("close", () => {`) so the server is named and both lifecycle hooks are attached:

```ts
  const server = createServer((req, res) => {
    // ... unchanged body ...
  });
  // PIN 2: the countdown starts when the socket is SERVING, not when the process started. Cold
  // tsx compilation and the esbuild bundle happen before this fires, so one N covers both first
  // spawn and steady state -- there is no separate initial grace period to get wrong.
  server.on("listening", () => idle.ready());
  server.on("close", () => {
    eventWatcher?.close();
    if (eventTimer) clearInterval(eventTimer);
    idle.stop();
  });
  return server;
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `node --test tools/butler/test/idle-exit.test.ts`
Expected: PASS, `# pass 12`.

- [ ] **Step 7: Run butler's whole suite — nothing else may change**

Run: `node --test tools/butler/test/*.test.ts`
Expected: PASS. Record the counts; `butler.test.ts`, `roster.test.ts`, `seat-grammar.test.ts` and `single-instance.test.ts` all exercise the code just refactored, and every one of them must be green without edits.

- [ ] **Step 8: Mutation — prove the wiring gate fails for the right reason**

Delete `server.on("listening", () => idle.ready());` and re-run `node --test tools/butler/test/idle-exit.test.ts`.
Expected: FAIL on "a butler with no client exits after the idle window" (nothing ever arms).
Restore it. Then delete `idle.clientsChanged(clients.size);` from `unregisterClient` in `clients.ts` and re-run.
Expected: FAIL on "the last client leaving starts the countdown".
Restore, re-run, confirm `# pass 12`.

- [ ] **Step 9: Typecheck and commit**

Run: `pnpm exec tsc -b`
Expected: clean.

```bash
git add tools/butler/src/server.ts tools/butler/test/idle-exit.test.ts
git commit -m "feat(butler): arm the idle countdown from the server's own lifecycle

Ready at 'listening' (pin 2), re-assessed on every membership change
through the registry, stopped on close. Without the option nothing is
constructed."
```

---

### Task 5: `butler --idle-exit <secs>`

**Files:**
- Modify: `tools/butler/src/index.ts` (argv parse at `:9`, usage at `:11-14`, `createButler` call at `:45`)
- Test: `tools/butler/test/idle-exit.test.ts` (append process-level gates)

**Interfaces:**
- Consumes: `ButlerOptions.idleExit` (Task 4).
- Produces: the CLI contract `butler <docDir> [port] [--idle-exit <secs>]`, consumed by `tools/zettel-cli/src/edit.ts` in Task 6.

- [ ] **Step 1: Write the failing tests**

Append to `tools/butler/test/idle-exit.test.ts`:

```ts
import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as net from "node:net";

// Process-level gates. The flag parse and the exit live in index.ts's startup sequence, which
// createButler-based tests never reach -- the same reason single-instance.test.ts exists.

const HERE = dirname(fileURLToPath(import.meta.url));
const BUTLER_ENTRY = join(HERE, "..", "src", "index.ts");
const TSX = fileURLToPath(import.meta.resolve("tsx"));

const freePort = (): Promise<number> =>
  new Promise((res) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as AddressInfo;
      srv.close(() => res(port));
    });
  });

const exitOf = (proc: ReturnType<typeof spawn>): Promise<{ code: number | null; stderr: string }> =>
  new Promise((res) => {
    let stderr = "";
    proc.stderr?.on("data", (b) => { stderr += String(b); });
    proc.on("exit", (code) => res({ code, stderr }));
  });

const startButler = async (dir: string, port: number, args: string[] = []) => {
  const proc = spawn("node", ["--import", TSX, BUTLER_ENTRY, dir, String(port), ...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const done = exitOf(proc);
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/doc`)).ok) break;
    } catch { /* not up yet */ }
    await delay(100);
  }
  return { proc, done };
};

test("a spawned butler with --idle-exit exits 0 when nobody ever connects", { timeout: 30_000 }, async () => {
  const dir = bootDoc();
  const port = await freePort();
  const { proc, done } = await startButler(dir, port, ["--idle-exit", "1"]);
  try {
    const { code, stderr } = await Promise.race([
      done,
      delay(10_000).then(() => { throw new Error("butler never exited"); }),
    ]);
    assert.equal(code, 0, "an idle-exit is an ordinary end, not a failure");
    assert.match(stderr, /idle/i, "the exit must say why it happened");
    assert.match(stderr, /zettel edit/, "and must name the way back");
    // The lock is released on the way out, so the next butler need not wait to discover it.
    assert.equal(existsSync(butlerLockPath(dir)), false);
  } finally {
    proc.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a hand-started butler (no flag) is still running after two idle windows", { timeout: 30_000 }, async () => {
  const dir = bootDoc();
  const port = await freePort();
  const { proc } = await startButler(dir, port);
  try {
    await delay(3000); // 2N against the 1s used above, and 25x the largest value in these tests
    assert.equal(proc.exitCode, null, "nothing armed a countdown, so nothing may end it");
    assert.equal((await fetch(`http://127.0.0.1:${port}/doc`)).ok, true);
  } finally {
    proc.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--idle-exit refuses a value that is not a positive number, loudly and non-zero", { timeout: 30_000 }, async () => {
  const dir = bootDoc();
  const port = await freePort();
  for (const bad of ["0", "-5", "soon", ""]) {
    const proc = spawn("node", ["--import", TSX, BUTLER_ENTRY, dir, String(port), "--idle-exit", bad], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const { code, stderr } = await exitOf(proc);
    assert.equal(code, 1, `--idle-exit ${JSON.stringify(bad)} must refuse, not guess`);
    assert.match(stderr, /--idle-exit/);
  }
  rmSync(dir, { recursive: true, force: true });
});
```

Add to this file's imports: `existsSync` from `node:fs` and `butlerLockPath` from `../src/lock.ts`.

- [ ] **Step 2: Run to verify they fail**

Run: `node --test tools/butler/test/idle-exit.test.ts`
Expected: FAIL — with the flag unparsed, `--idle-exit` lands in the positional slots, so the butler either never exits (first test times out) or exits 1 for the wrong reason.

- [ ] **Step 3: Parse the flag**

In `tools/butler/src/index.ts`, replace `const [, , docArg, portArg] = process.argv;` with:

```ts
// FLAGS BEFORE POSITIONALS. `--idle-exit` is stripped out first so that `<docDir> [port]` keeps
// meaning exactly what it meant before this flag existed -- including `PORT` in the environment
// beating the positional.
const argv = process.argv.slice(2);
const positional: string[] = [];
let idleExitSecs: number | null = null;

for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]!;
  const inline = arg.startsWith("--idle-exit=");
  if (arg === "--idle-exit" || inline) {
    const raw = inline ? arg.slice("--idle-exit=".length) : argv[++i];
    const secs = Number(raw);
    // Refuse rather than guess: a mistyped budget that silently became a default would be a
    // lifetime nobody chose, which is the whole defect this flag exists to remove.
    if (raw === undefined || raw === "" || !Number.isFinite(secs) || secs <= 0) {
      console.error(
        `butler: --idle-exit wants a positive number of seconds, got ${JSON.stringify(raw ?? "")}`,
      );
      process.exit(1);
    }
    idleExitSecs = secs;
    continue;
  }
  positional.push(arg);
}

const [docArg, portArg] = positional;
```

Update the usage line:

```ts
if (!docArg || docArg === "-h" || docArg === "--help") {
  console.error(
    "usage: butler <docDir> [port] [--idle-exit <secs>]\n" +
    "  env PORT overrides [port]; default 4321\n" +
    "  --idle-exit <secs>  exit 0 after <secs> with no connected client. `zettel edit` passes\n" +
    "                      this; a butler you start by hand runs until you stop it.",
  );
  process.exit(docArg ? 0 : 1);
}
```

- [ ] **Step 4: Wire the exit**

Replace `const server = createButler(docDir);` with:

```ts
const server = createButler(docDir, {
  idleExit: idleExitSecs === null ? undefined : {
    afterMs: idleExitSecs * 1000,
    onExit: () => {
      // Say it, and say the way back. An absence a reader has to infer is the failure mode this
      // whole slice is fixing -- a butler that vanishes without a word is a butler whose absence
      // gets diagnosed as something else.
      console.error(
        `butler: nobody has been connected for ${idleExitSecs}s — exiting. ` +
        `Nothing was lost; the record is on disk at ${docDir}. ` +
        `Start another with 'zettel edit ${docDir}'.`,
      );
      process.exit(0); // 'exit' releases the lock -- see the process.on("exit") handler above.
    },
  },
});
```

- [ ] **Step 5: Run to verify they pass**

Run: `node --test tools/butler/test/idle-exit.test.ts`
Expected: PASS, `# pass 15`.

- [ ] **Step 6: Mutation**

Change `secs <= 0` to `secs < 0` in the validation and re-run.
Expected: FAIL on `--idle-exit "0"` (a zero-second budget would exit the instant it binds).
Restore, re-run, confirm `# pass 15`.

- [ ] **Step 7: Confirm nothing else moved**

Run: `node --test tools/butler/test/*.test.ts`
Expected: PASS across all files. `single-instance.test.ts` in particular spawns the real CLI with positional args only — it proves the argv rewrite left the old grammar intact.

- [ ] **Step 8: Commit**

```bash
git add tools/butler/src/index.ts tools/butler/test/idle-exit.test.ts
git commit -m "feat(butler): --idle-exit <secs>

The spawn site decides the lifetime, because it is the only party that
ever knew which kind of butler this is. No flag, no countdown."
```

---

### Task 6: `zettel edit` always passes the flag, and a resident watcher survives it

**Files:**
- Modify: `tools/zettel-cli/src/edit.ts` (spawn at `:138-145`)
- Test: `tools/zettel-cli/test/edit.test.ts` (append)

**Interfaces:**
- Consumes: the `--idle-exit <secs>` CLI contract (Task 5); `BUTLER_IDLE_EXIT_SECS` from Task 1 Step 3.
- Produces: `export const butlerSpawnArgs = (docDir: string, port: number): string[]`.

- [ ] **Step 1: Write the failing tests**

Append to `tools/zettel-cli/test/edit.test.ts`:

```ts
import { butlerSpawnArgs, BUTLER_IDLE_EXIT_SECS } from "../src/edit.ts";

// The spawn ARGUMENTS are the testable seam. Whether a butler `zettel edit` started actually
// dies N seconds later is butler's own gate (idle-exit.test.ts); what belongs here is that this
// spawn site is the one that decides the lifetime, and never forgets to.
test("zettel edit spawns its butler with an idle-exit budget", () => {
  const args = butlerSpawnArgs("/tmp/some.zettel", 4321);
  assert.ok(args.includes("--idle-exit"), "a spawned butler must own its own lifetime");
  const value = args[args.indexOf("--idle-exit") + 1];
  assert.equal(value, String(BUTLER_IDLE_EXIT_SECS));
  assert.ok(Number(value) > 0);
  // The positional grammar butler still parses, in order, after the entry args.
  assert.deepEqual(args.slice(-4, -2), ["/tmp/some.zettel", "4321"]);
});

// ACCEPTANCE WALK ITEM 4, with the real client rather than a stand-in. The doorbell dying
// silently is the worst thing idle-exit could do, so the gate uses `zettel watch` itself --
// the spec's Pin 1 verified that watch holds a real SSE connection, and this is that
// verification made executable.
test("a resident `zettel watch --butler` keeps a butler alive past its idle window", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "watch-keeps-alive-"));
  const rec = join(dir, "r.zettel");
  const port = 14322;
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", rec], { env: seat("julian") });
  const butler = spawn(
    "node",
    ["--import", TSX_LOADER, BUTLER_ENTRY, rec, String(port), "--idle-exit", "2"],
    { stdio: "ignore" },
  );
  const watcher = spawn(
    "node",
    ["--import", TSX_LOADER, CLI_ENTRY, "--agent", "cc/resident", "watch", rec, "--butler", `http://127.0.0.1:${port}`, "--next", "--json"],
    { stdio: "ignore", env: seat("cc/resident") },
  );
  try {
    await delay(1500);            // let the watcher connect
    await delay(6000);            // 3x the idle window
    assert.equal(butler.exitCode, null, "the butler must not have exited under a live watcher");
    const roster = await (await fetch(`http://127.0.0.1:${port}/roster`)).json();
    assert.ok(
      (roster as { agent: string }[]).some((s) => s.agent === "cc/resident"),
      "and the watcher must still be holding its seat",
    );
  } finally {
    watcher.kill("SIGKILL");
    butler.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
});
```

Add `BUTLER_ENTRY` to this file's constants if it is not already present:

```ts
const BUTLER_ENTRY = join(CLI_DIR, "..", "butler", "src", "index.ts");
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --import tsx --test tools/zettel-cli/test/edit.test.ts`
Expected: FAIL — `butlerSpawnArgs` is not exported from `edit.ts`.

- [ ] **Step 3: Extract the seam and pass the flag**

In `tools/zettel-cli/src/edit.ts`, near the other module constants:

```ts
// N, chosen in the butler idle-exit slice against a measured page-reload reconnect gap -- see
// docs/superpowers/specs/2026-08-11-butler-idle-exit-design.md Pin 4 for the reading and the
// ratio. It is deliberately enormous relative to any honest reconnect: the cost of being too
// large is one stale butler for a few minutes, and the cost of being too small is a butler
// dying under a reader who never left.
export const BUTLER_IDLE_EXIT_SECS = <N from Task 1 Step 3>;

// A SPAWNED butler owns its own lifetime, because the process that spawned it can die by
// SIGKILL and no signal handler can catch that. A butler someone starts BY HAND gets no flag
// and runs until they stop it -- its owner is a human who knows it exists.
export const butlerSpawnArgs = (docDir: string, port: number): string[] =>
  [...spawnArgsFor(butlerEntry()), docDir, String(port), "--idle-exit", String(BUTLER_IDLE_EXIT_SECS)];
```

Replace the spawn call's argument array (`:140-143`):

```ts
    : spawnChild(
        "butler",
        butlerSpawnArgs(docDir, bport),
        { ...process.env, PORT: String(bport) },
      );
```

- [ ] **Step 4: Run to verify they pass**

Run: `node --import tsx --test tools/zettel-cli/test/edit.test.ts`
Expected: PASS. Note the count and compare it to the pre-change count of this file plus 2.

- [ ] **Step 5: Mutation**

Delete `"--idle-exit", String(BUTLER_IDLE_EXIT_SECS)` from `butlerSpawnArgs` and re-run.
Expected: FAIL on "a spawned butler must own its own lifetime".
Restore, re-run, confirm PASS.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/edit.ts tools/zettel-cli/test/edit.test.ts
git commit -m "feat(edit): a spawned butler owns its own lifetime

zettel edit always passes --idle-exit, because it is the spawn site that
knows this butler's parent can die by SIGKILL. Gated with a real resident
`zettel watch`, which must survive it."
```

---

### Task 7: The absence names its cause and its escape (Pin 3)

Idle-exit makes "nothing is listening there" the common case rather than the rare one, so this ships with it, not after it. Row 19 already closed the silent half — the stderr warning fires and `summoned(...)` reports what actually minted. What remains is that the message **misattributes the cause**: "unavailable within 100ms" frames a connection refused in under a millisecond as slowness, and names no way back.

**Measured on this machine, Node v22.22.2** (probe run 2026-08-11 — do not re-derive these, but do confirm the tests below pass on the running Node):
- Connection refused → `TypeError("fetch failed")` with `cause.code === "ECONNREFUSED"`. Confirmed for both `127.0.0.1` (cause is `Error`) and `localhost` (cause is `AggregateError`, whose own `.code` is still `ECONNREFUSED`), so **one check covers both**.
- Timeout → the thrown error's `name === "TimeoutError"` (from `AbortSignal.timeout`), no `cause`.

**Files:**
- Modify: `tools/zettel-cli/src/watch/dispatch.ts` (`RosterRead` at `:26-29`, `unreachable` at `:31`, `fetchRoster` at `:33-53`)
- Modify: `tools/zettel-cli/src/index.ts` (`mintableSeats` at `:273-286`)
- Create: `tools/zettel-cli/test/roster-absence.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `type RosterFailure = "no-butler" | "refused" | "timeout" | "unusable"`; `RosterRead` gains `readonly failure: RosterFailure | null`.

- [ ] **Step 1: Write the failing tests**

Create `tools/zettel-cli/test/roster-absence.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import * as net from "node:net";
import { fetchRoster } from "../src/watch/dispatch.ts";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const seat = (s: string) => ({ ...process.env, ZETTEL_AGENT: s, ZETTEL_NO_BROWSER: "1" });

const closedPort = (): Promise<number> =>
  new Promise((res) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => res(port)); // free it again: nothing is listening there now
    });
  });

// WHY THE CAUSE MATTERS. Under idle-exit, "no butler at that address" stops being unusual, and
// an agent reading "unavailable within 100ms" reasonably concludes "slow, maybe retry" when the
// truth is "nothing is listening, and here is how to get one back". A wrong diagnosis that
// arrives promptly is still a wrong diagnosis.

test("a refused connection is reported as refused, not as slow", async () => {
  const port = await closedPort();
  const read = await fetchRoster(`http://127.0.0.1:${port}`, 100);
  assert.equal(read.reachable, false);
  assert.equal(read.failure, "refused");
});

test("a butler that accepts but never answers is reported as a timeout", async () => {
  const srv = net.createServer(() => { /* accept, never respond */ });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const { port } = srv.address() as net.AddressInfo;
  try {
    const read = await fetchRoster(`http://127.0.0.1:${port}`, 100);
    assert.equal(read.reachable, false);
    assert.equal(read.failure, "timeout");
  } finally {
    srv.close();
  }
});

test("a butler that answers with something unusable is neither refused nor slow", async () => {
  for (const [label, handler] of [
    ["500", (_: unknown, res: any) => { res.writeHead(500); res.end("no"); }],
    ["not an array", (_: unknown, res: any) => { res.writeHead(200, { "content-type": "application/json" }); res.end('{"seats":[]}'); }],
  ] as const) {
    const srv = createServer(handler as never);
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    const { port } = srv.address() as net.AddressInfo;
    try {
      const read = await fetchRoster(`http://127.0.0.1:${port}`, 500);
      assert.equal(read.reachable, false, label);
      assert.equal(read.failure, "unusable", label);
    } finally {
      srv.close();
    }
  }
});

test("no butler configured is its own answer, not a failed read", async () => {
  const read = await fetchRoster(null, 100);
  assert.equal(read.reachable, false);
  assert.equal(read.failure, "no-butler");
});

test("a reply against an idle-exited butler is still written, and says what was not minted", async () => {
  const home = mkdtempSync(join(tmpdir(), "roster-absence-"));
  const rec = join(home, "r.zettel");
  const port = await closedPort();
  try {
    execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", rec], { env: seat("julian") });
    const before = readdirSync(join(rec, "txns")).length;
    const thread = execFileSync(
      "node",
      ["--import", TSX_LOADER, CLI_ENTRY, "read", rec, "--handles"],
      { env: seat("julian"), encoding: "utf8" },
    );
    const handle = thread.match(/block=(\S+)/)?.[1];
    assert.ok(handle, "the fixture must actually produce a block handle before it is used");

    const run = spawnSync(
      "node",
      ["--import", TSX_LOADER, CLI_ENTRY, "--agent", "cc/writer", "comment", rec, handle,
       "hello @cc/never-written", "--butler", `http://127.0.0.1:${port}`],
      { env: seat("cc/writer"), encoding: "utf8" },
    );

    assert.equal(run.status, 0, "a dead butler costs a mention, never the write");
    assert.ok(readdirSync(join(rec, "txns")).length > before, "the comment must be on disk");

    assert.match(run.stderr, /connection refused/, "name the cause");
    assert.match(run.stderr, /zettel edit/, "name the escape");
    assert.match(run.stderr, /NOT be minted/, "state what was lost, rather than leaving an absence to infer");
    assert.doesNotMatch(run.stderr, /within 100ms/, "a refused connection never approached the budget");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --import tsx --test tools/zettel-cli/test/roster-absence.test.ts`
Expected: FAIL — `read.failure` is `undefined` (the field does not exist), and the CLI's stderr still says "within 100ms".

- [ ] **Step 3: Classify the failure in `fetchRoster`**

In `tools/zettel-cli/src/watch/dispatch.ts`, replace the `RosterRead` block and `unreachable` const:

```ts
/**
 * WHY the roster could not be read, kept separate from the fact that it could not.
 *
 * `reachable: false` alone was enough while a missing butler was unusual. Idle-exit makes
 * "nothing is listening" the ordinary case, and the three ways to fail want three different
 * things from the caller: `refused` wants a butler started, `timeout` wants patience or a look
 * at the server, `unusable` wants a bug report. Folding them together hands an agent one
 * sentence that is wrong for two of the three.
 */
export type RosterFailure = "no-butler" | "refused" | "timeout" | "unusable";

export interface RosterRead {
  readonly reachable: boolean;
  readonly seats: ReadonlySet<string>;
  readonly failure: RosterFailure | null;
}

const failed = (failure: RosterFailure): RosterRead => ({ reachable: false, seats: new Set(), failure });
```

Rewrite the body of `fetchRoster`:

```ts
export const fetchRoster = async (butler: string | null, timeoutMs = 1500): Promise<RosterRead> => {
  if (butler === null) return failed("no-butler"); // we never got to ask
  try {
    const res = await fetch(`${butler.replace(/\/$/, "")}/roster`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return failed("unusable");
    const seats = (await res.json()) as unknown;
    if (!Array.isArray(seats)) return failed("unusable");
    return {
      reachable: true,
      failure: null,
      seats: new Set(
        seats
          .map((s) => (s as { agent?: unknown } | null)?.agent)
          .filter((a): a is string => typeof a === "string"),
      ),
    };
  } catch (err) {
    // MEASURED on Node v22.22.2, not assumed: a refused connection arrives as
    // TypeError("fetch failed") whose `cause.code` is ECONNREFUSED -- for a 127.0.0.1 host
    // (cause: Error) and for a dual-stack `localhost` (cause: AggregateError) alike. A timeout
    // from AbortSignal.timeout arrives as a TimeoutError with no cause.
    if ((err as Error)?.name === "TimeoutError") return failed("timeout");
    const code = (err as { cause?: { code?: unknown } })?.cause?.code;
    if (code === "ECONNREFUSED") return failed("refused");
    return failed("unusable");
  }
};
```

- [ ] **Step 4: Say it, at the call site**

In `tools/zettel-cli/src/index.ts`, replace the single `console.error` inside `mintableSeats` (`:280-283`):

```ts
  const roster = await fetchRoster(butler, 100);
  if (!roster.reachable) {
    for (const line of rosterAbsenceLines(butler, roster.failure)) console.error(line);
    return inDoc;
  }
```

and add above `mintableSeats`:

```ts
// The absence, spoken. Three properties, in order of how often each is what the reader needed:
// the CAUSE (a refused connection is not a slow one -- it never approached the budget), the
// ESCAPE (there is exactly one supported way to get a butler back, and it is `zettel edit`),
// and the CONSEQUENCE stated rather than left as a missing ` · summoned` suffix to notice.
//
// Tense matters here: this runs BEFORE the write, so it says what will happen, not what did.
const rosterAbsenceLines = (butler: string, failure: RosterFailure | null): readonly string[] => {
  const cause =
    failure === "refused" ? `no butler at ${butler} (connection refused) — it may have idle-exited`
    : failure === "timeout" ? `butler at ${butler} did not answer within 100ms`
    : `butler at ${butler} answered, but its roster was unreadable`;
  return [
    `zettel: ${cause}.`,
    `zettel: Start one with 'zettel edit <dir>'.`,
    `zettel: This write proceeds. An @mention naming a seat that has never written here will`,
    `zettel: NOT be minted — only seats already in the record can be addressed without a roster.`,
  ];
};
```

Import `RosterFailure` alongside `fetchRoster` at `index.ts:20`.

- [ ] **Step 5: Run to verify they pass**

Run: `node --import tsx --test tools/zettel-cli/test/roster-absence.test.ts`
Expected: PASS, `# pass 5`.

- [ ] **Step 6: Mutation — prove the classification gate fails for the right reason**

Change `if (code === "ECONNREFUSED") return failed("refused");` to `return failed("timeout");` and re-run.
Expected: FAIL on "a refused connection is reported as refused, not as slow" AND on the CLI message test's `doesNotMatch(/within 100ms/)`… confirm it is the *first* that fails on `failure` and the message test that fails on the wrong cause line.
Restore, re-run, confirm `# pass 5`.

- [ ] **Step 7: Confirm the other consumer of `RosterRead` still holds**

Run: `node --import tsx --test tools/zettel-cli/test/*.test.ts`
Expected: PASS. `watch/index.ts:231` uses `fetchRoster` through `rosterOf` and reads `reachable`/`seats`; the dispatch tests must be green without edits. Record the total count.

Run: `pnpm exec tsc -b`
Expected: clean.

- [ ] **Step 8: Commit**

```bash
git add tools/zettel-cli/src/watch/dispatch.ts tools/zettel-cli/src/index.ts tools/zettel-cli/test/roster-absence.test.ts
git commit -m "fix(zettel-cli): a missing butler names its cause and its escape

'unavailable within 100ms' framed a connection refused in under a
millisecond as slowness. Idle-exit makes that the common case, so the
message distinguishes refused from slow, names the way back, and states
what will not be minted instead of leaving an absent suffix to notice."
```

---

### Task 8: Documentation, the receipt, and the board

**Files:**
- Modify: `docs/superpowers/specs/2026-08-11-butler-idle-exit-design.md` (Pin 4's owed measurement; Follow-ups)
- Modify: `tools/butler/README.md`
- Modify: `docs/task-board.md` (new row 36; the highest existing row number is 35)

- [ ] **Step 1: Record the measurement receipt in the spec**

Under Pin 4, replace the "**Owed before N lands**" paragraph's demand with the reading, keeping the original sentence visible as the thing that was owed:

```markdown
**PAID, 2026-08-11.** Measured on the real newsprint surface (bundle parse included), five
consecutive page reloads, gap defined as roster-drops-to-zero → roster-returns-to-one:
`<gaps from Task 1 Step 2>` — worst `<worst>` ms. **N = <N> s**, a ratio of `<ratio>×`.
The measurement is kept as a gate rather than discarded: `tools/newsprint/e2e/reconnect-gap.e2e.ts`
fails if the gap ever exceeds 15 s, which is still an enormous margin below N.
```

- [ ] **Step 2: Record the escape-command deviation in the spec's Follow-ups**

Append to `## Follow-ups`:

```markdown
- **Pin 3's escape names one command, not two — deviation from this spec's own draft text.**
  The message drafted above offers `zettel butler <dir> <port>` "for one that outlives the
  session". No such verb exists: `zettel --help` lists 20 verbs and `butler` is not among them,
  and `tools/zettel-cli/package.json` publishes exactly one bin (`zettel`) with the butler as an
  internal bundled entry (`paths.ts:40`). Shipping a message naming an unrunnable command would
  be a new instance of the class this pin exists to close, so the implemented message names
  `zettel edit <dir>` alone. **If a long-lived butler should be reachable from the published
  CLI, that is a `zettel edit --keep-butler` (or `--butler-idle-exit 0`) slice** — named here so
  the absence is a decision rather than an oversight.
```

- [ ] **Step 3: Document the flag in butler's README**

Add to `tools/butler/README.md`, under its usage section:

```markdown
### `--idle-exit <secs>`

Exit 0 once `<secs>` have passed with no connected SSE client. `zettel edit` always passes it;
a butler you start by hand gets no flag and runs until you stop it.

The asymmetry is the point. A spawned butler's parent can die by SIGKILL, which no signal
handler can catch, so it must own its own lifetime — otherwise it reparents to init and runs
forever (measured 2026-08-11: 38 butlers alive, 35 serving directories that no longer existed).
A hand-started butler's owner is a human who knows it exists.

"Idle" means no connected clients, not no recent requests: one-shot POSTs like `/working` are
fire-and-forget and must not extend a life. A resident `zettel watch --butler` holds a real SSE
connection and therefore keeps its butler alive.
```

- [ ] **Step 4: Add board row 36**

Append a row to the table in `docs/task-board.md` (after row 35's line):

```markdown
| 36 | **Butler idle-exit — continued existence must require a reason.** 38 butlers alive on one machine, 35 serving directories that no longer existed, oldest up twelve days; every one spawned and orphaned to `ppid 1`. Signal handlers cannot close it — SIGKILL is uncatchable — so the assumption removed is that someone remembers to kill it. `butler <dir> <port> --idle-exit <secs>`, passed always by `zettel edit`, never by a hand-started butler. Ships with Pin 3: a missing butler now names its cause (refused ≠ slow) and its escape. | — | [2026-08-11-butler-idle-exit-design.md](superpowers/specs/2026-08-11-butler-idle-exit-design.md) · [plan](superpowers/plans/2026-08-11-butler-idle-exit.md) | cc/butler-idle-exit | — |
```

**Per the board's own rule, the claim commits to `main` at claim time, in its own commit, before the work starts.** If you are executing this plan, do Step 4 FIRST, on `main`, then return to Task 1 — a claim that lives only on the branch is invisible to every other session. Update the Landed cell with the merge commit when the branch lands.

- [ ] **Step 5: Full verification before the branch is offered**

Run each and record the counts — a step that prints no count proves nothing:

```bash
node --test tools/butler/test/*.test.ts
node --import tsx --test tools/zettel-cli/test/*.test.ts
pnpm exec tsc -b
pnpm exec playwright test tools/newsprint/e2e/reconnect-gap.e2e.ts --reporter=list
```

Expected: all green. Compare the butler and zettel-cli totals against the pre-change baselines captured before Task 2.

- [ ] **Step 6: Walk the acceptance list by hand**

The spec's six items, run for real rather than inferred from unit gates. Items 1–3 and 6 are quick; 4 and 5 are covered by automated gates (Task 6 Step 1 and Task 4 Step 1) and only need a sanity look.

1. `zettel edit <dir>`, close the browser, wait N → butler exits 0, lock released, port free.
2. `zettel edit <dir>`, `kill -9` the parent while the browser is open → butler survives; close the browser, wait N → it exits.
3. Start a butler by hand with no flag, no client, wait 2N → still running.
6. `zettel comment --butler <dead-url>` → the write lands, and the refusal names the restart and the un-minted mention.

Record what you observed, with real timings, in the commit message or the branch's handoff — "walked it" without numbers is not a receipt.

- [ ] **Step 7: Commit the docs**

```bash
git add docs/superpowers/specs/2026-08-11-butler-idle-exit-design.md tools/butler/README.md docs/task-board.md
git commit -m "docs: butler idle-exit — the measured N, the escape deviation, board row 36"
```

- [ ] **Step 8: Offer the branch**

Do NOT merge or push unprompted. Report to Julian: the measured gap and chosen N, the test counts, the acceptance walk observations, and the one open question (the `--keep-butler` follow-up). Merging to local `main` is normal slice work once he has seen it; **pushing to any remote is his call alone.**

---

## Self-review

**Spec coverage:**

| Spec element | Task |
|---|---|
| `butler <dir> <port> [--idle-exit <secs>]`, `zettel edit` always passes it | 5, 6 |
| Bare butler byte-identical | 3 (`NEVER` watch), 4 Step 1 (last test), 5 Step 1 (second test) |
| Exit through `process.on("exit", () => claim.release())` | 5 Step 4 + its lock-file assertion in Step 1 |
| Pin 1 — idle = no connected SSE clients; one-shot POSTs do not extend a life | 3, 4 (only `handleEvents` touches the registry) |
| Pin 1 — resident `zettel watch` is safe | 4 Step 1 (in-process), 6 Step 1 (the real watcher) |
| Pin 1 — `seats ⊆ clients` invariant test | 2 |
| Pin 2 — timer arms at readiness | 3 (unit), 4 Step 5 (`listening`), 4 Step 8 (mutation) |
| Pin 3 — refused vs slow, named escape, stated consequence | 7 |
| Pin 4 — measured reconnect gap, receipt, N | 1, 8 Step 1 |
| Pin 4 — disconnect/reconnect gate, red-first | 4 Step 1 (last-but-one test), 4 Step 8 |
| Acceptance walk 1–6 | 8 Step 6, with 4 and 5 automated |
| Follow-ups (edit-startup reaper, newsprint-server idle-exit) | Left as spec follow-ups; explicitly out of scope here |

**Deviations, both stated rather than silent:** the escape command (Task 8 Step 2, and the "Open question" block at the top), and the message's tense — the spec's draft says "The reply WAS written" at a point in the code that runs *before* the write, so the implemented text says "This write proceeds" (Task 7 Step 4).

**Type consistency:** `IdleExit`/`IdleWatch`/`idleWatch` are defined in Task 3 and used with those exact names in Tasks 2 and 4. `registerClient`/`unregisterClient` are defined in Task 2 with a five-parameter signature and called with five arguments in Task 4. `RosterFailure` is defined in Task 7 and used in the same task's `rosterAbsenceLines`. `BUTLER_IDLE_EXIT_SECS` and `butlerSpawnArgs` are defined in Task 6 and imported by the same task's test.

**One ordering note:** Task 2's test imports `idle.ts`, which Task 3 creates. Task 2 Step 4 says so and points at Task 3; if you prefer a clean typecheck at every commit, run Task 3 Steps 1–3 before Task 2 Step 4.
