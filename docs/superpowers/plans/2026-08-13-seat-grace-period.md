# Seat grace period — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A one-shot `zettel watch --next` that delivers a wake no longer drops its seat off the presence roster, and the mentions that arrive while it answers are delivered on its return instead of being silently suppressed as archive.

**Architecture:** The butler keeps a **park** — a seat it still owes — for a bounded window after a connection that *declared grace* is severed. A returning claim for a parked seat is admitted (no 423), cancels the timer, and drains the retained event log from an anchor. The anchor is the client's own word when it has one (`--resume <epoch>.<seq>`, which expands to the `since=`/`epoch=` query parameters that already exist), and the park's watermark otherwise. On the CLI side, an *anchored* drain outranks the disk seed that normally suppresses on-disk mentions — without that rule the butler's redelivery is invisible.

**Tech Stack:** TypeScript run through Node's native type-stripping (no build step for `tools/**`), `node:test` + `node:assert/strict`, `node:http`. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-08-13-seat-grace-period-design.md` — read it before Task 1; it carries the four amendments that this plan implements, and the reasoning behind every gate.

**Branch/worktree:** `claude/seat-grace-period` in `.worktrees/seat-grace-period`, based on `a2a3b13`.

## Global Constraints

- **`MAX_GRACE_MS = 300_000`** — butler-side ceiling on a requested grace window. Exact value.
- **`RELEASE_MARK_TTL_MS = 5_000`** — how long a "leaving" mark stays valid. Exact value.
- **`DEFAULT_GRACE_MS = 120_000`** — what the CLI requests. Exact value.
- **No grace requested ⇒ no park.** Every existing behaviour must be byte-identical for connections that omit `grace=`. This is gate 6 and it applies to every task.
- **The resume token is an opaque string under the key `resume`.** Never `seq`: `Wake.seq` already means the transaction's *Lamport* seq (`tools/zettel-cli/src/watch/decide.ts`), and the resume token's number is the *butler event-stream* seq. Two counters, two names.
- **Records are never touched.** Parks, marks and watermarks live in butler memory and die with the process. No task in this plan writes a record byte.
- **`cd X && cmd` silently runs nothing in this repo's shell** (the nvm-wrapped `cd` exits 1 without a `.nvmrc`). Use `(cd X; cmd)` — every command below already does.
- **Run tests with the package's own runner.** `tools/butler` and `tools/zettel-cli` use `node --test`, NOT vitest — `pnpm --filter` will not find them by those directory names either. Use the exact commands printed in each task; a command that collects zero files and exits 0 is a green light for nothing.
- **Verify the worktree's own packages.** Before trusting any run, `realpath tools/zettel-cli/node_modules/@zettel/marginalia` from the worktree must resolve inside `.worktrees/seat-grace-period`, not the primary checkout.

---

## File Structure

| File | Responsibility after this plan |
|---|---|
| `tools/butler/src/clients.ts` | **The one place the roster changes.** Owns `SeatBook` (clients, seats, parks, leaving marks, `since`), and every transition between them |
| `tools/butler/src/idle.ts` | Countdown over *reasons to exist* (clients **+** parks), renamed to say so |
| `tools/butler/src/server.ts` | Wire: `grace=` at the door, clamp + echo, anchored drain, `POST /seat/release`, roster union |
| `tools/butler/test/clients.test.ts` | Unit gates on the book: the widened invariant, park/adopt/expire, the leaving mark |
| `tools/butler/test/parks.test.ts` | **New.** HTTP-level gates: roster never blinks, resume admitted, clamp+echo, anchors, release, idle deferral |
| `tools/zettel-cli/src/watch/index.ts` | Declare grace, release on leaving, expose the resume token, lift suppression on an anchored drain |
| `tools/zettel-cli/src/index.ts` | `--resume` flag; `resume` in `--next --json` |
| `tools/zettel-cli/test/watch-resume.test.ts` | **New.** End-to-end: a mention during the park wakes the returning watcher |

**Deliberately not done:** `clients.ts`'s header laments that callers hold raw references to `clients`/`seats` and can bypass the registry silently. `SeatBook` narrows that (one object, one import) but does **not** encapsulate the collections behind methods. Full encapsulation is a separate slice; this plan takes the bounded win and leaves the header's note accurate.

---

### Task 1: `SeatBook` — one object for the roster's state (pure refactor, no behaviour change)

**Files:**
- Modify: `tools/butler/src/clients.ts`
- Modify: `tools/butler/src/server.ts` (call sites; `handleEvents`' parameter list shrinks)
- Test: `tools/butler/test/clients.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `SeatBook`, `createSeatBook()`, `registerClient(book, res, seat, idle)`, `unregisterClient(book, res, idle)`, `rosterSeats(book)`. Tasks 2–5 extend these; Tasks 6–7 do not import them.

**Why first:** `handleEvents` currently takes eighteen positional parameters, five of which are roster state. Parks would make it twenty. Bundling first means every later task adds a field to one object instead of a parameter to six signatures.

- [ ] **Step 1: Rewrite the invariant test to speak of the book** (this is gate 9's first half — the assertion must keep its teeth through the refactor)

```ts
// tools/butler/test/clients.test.ts — replace the direct Set/Map construction in every test
import { createSeatBook, registerClient, unregisterClient, rosterSeats } from "../src/clients.ts";

const seatsSubsetOfClients = (book: SeatBook): boolean =>
  [...book.seats.keys()].every((r) => book.clients.has(r));

test("a seated client is in the client set, and the roster is never larger than it", () => {
  const book = createSeatBook();
  registerClient(book, res(1), "cc/one", OFF);
  registerClient(book, res(2), null, OFF); // anonymous observer: client, no seat
  assert.equal(book.clients.size, 2);
  assert.equal(book.seats.size, 1);
  assert.ok(seatsSubsetOfClients(book), "seats must be a subset of clients");
  assert.deepEqual(rosterSeats(book), ["cc/one"]);
});
```

Apply the same substitution to the other three tests in the file — pass `book` where they passed `clients, seats`. Do **not** change any assertion's meaning in this task.

- [ ] **Step 2: Run it and watch it fail**

Run: `(cd tools/butler; node --test test/clients.test.ts)`
Expected: FAIL — `createSeatBook` is not exported.

- [ ] **Step 3: Introduce the book**

```ts
// tools/butler/src/clients.ts
export interface SeatBook {
  readonly clients: Set<ServerResponse>;
  readonly seats: Map<ServerResponse, string>;
  /** When a seat was first seen, so a roster entry keeps its age. Keyed by seat, not connection. */
  readonly since: Map<string, number>;
}

export const createSeatBook = (): SeatBook => ({
  clients: new Set(),
  seats: new Map(),
  since: new Map(),
});

/** Every seat currently in the roster. One place, so no caller invents a second answer. */
export const rosterSeats = (book: SeatBook): readonly string[] => [...new Set(book.seats.values())];

export const registerClient = (book: SeatBook, res: ServerResponse, seat: string | null, idle: IdleWatch): void => {
  book.clients.add(res);
  if (seat !== null) book.seats.set(res, seat);
  idle.clientsChanged(book.clients.size);
};

export const unregisterClient = (book: SeatBook, res: ServerResponse, idle: IdleWatch): string | undefined => {
  const seat = book.seats.get(res);
  book.clients.delete(res);
  book.seats.delete(res);
  idle.clientsChanged(book.clients.size);
  return seat;
};
```

- [ ] **Step 4: Wire `server.ts` to the book**

In `createButler`: replace `const clients = new Set…` / `const seats = new Map…` / the existing `since` map with `const book = createSeatBook();`. Then:
- `rosterJson()` builds from `rosterSeats(book)` and `book.since`.
- `broadcastPresence`/`broadcastWorking`/`broadcastSelection` iterate `book.clients`.
- `publish()` iterates `book.clients`.
- `handleEvents(...)` loses the `clients`, `seats`, `idle`, `since` parameters and gains a single `book` parameter plus `idle`. Keep the remaining parameters in their current order.

- [ ] **Step 5: Run the whole butler suite — this is a refactor, so everything must still be green**

Run: `(cd tools/butler; node --test test/*.test.ts)`
Expected: PASS, same test count as before the change. Record the count.

- [ ] **Step 6: Typecheck**

Run: `node --experimental-strip-types --test tools/butler/test/clients.test.ts` then `(cd tools/butler; npx tsc --noEmit -p tsconfig.json)`
Expected: no errors. (`tsc -b` from the root will NOT compile `tools/butler` — the root tsconfig does not reference it. Use the explicit `-p`.)

- [ ] **Step 7: Commit**

```bash
git add tools/butler/src/clients.ts tools/butler/src/server.ts tools/butler/test/clients.test.ts
git commit -m "refactor(butler): one SeatBook for the roster's state"
```

---

### Task 2: Parks in the book, and idle counts reasons to exist

**Files:**
- Modify: `tools/butler/src/clients.ts`
- Modify: `tools/butler/src/idle.ts`
- Test: `tools/butler/test/clients.test.ts`

**Interfaces:**
- Consumes: `SeatBook`, `registerClient`, `unregisterClient` from Task 1.
- Produces: `Park`, `ParkTerms`, `endConnection(book, res, idle, terms?)` (RENAMES `unregisterClient` — one exit, not two), `adoptPark(book, seat)`, `markLeaving(book, seat, now)`, `reasonsToExist(book)`; `IdleWatch.reasonsChanged` replacing `clientsChanged`.

- [ ] **Step 1: Write the failing unit gates**

```ts
// tools/butler/test/clients.test.ts — append

test("gate 9: the roster is seats ∪ parks, and a seat in neither never appears", () => {
  const book = createSeatBook();
  registerClient(book, res(1), "cc/live", OFF);
  registerClient(book, res(2), "cc/parked", OFF);
  endConnection(book, res(2), OFF, { graceMs: 50_000, watermark: 7, onExpire: () => {} });

  assert.deepEqual([...rosterSeats(book)].sort(), ["cc/live", "cc/parked"]);
  // The negative arm: absence from BOTH sets is the only way out of the roster.
  assert.equal(rosterSeats(book).includes("cc/never-seated"), false);
  assert.equal(book.seats.size, 1, "a parked seat is not a live seat");
});

test("a park is adopted by the returning claim: timer cancelled, watermark handed back, since kept", () => {
  const book = createSeatBook();
  registerClient(book, res(1), "cc/a", OFF);
  book.since.set("cc/a", 111);
  endConnection(book, res(1), OFF, { graceMs: 50_000, watermark: 9, onExpire: () => {} });

  assert.equal(adoptPark(book, "cc/a"), 9, "the returning claim gets the watermark");
  assert.equal(book.parks.size, 0, "the park is consumed, not left to expire later");
  assert.equal(book.since.get("cc/a"), 111, "the holder's age survives the park");
  assert.equal(adoptPark(book, "cc/a"), null, "a second adopt has nothing to adopt");
});

test("graceMs of 0 drops the seat outright — no grace, no park", () => {
  const book = createSeatBook();
  registerClient(book, res(1), "cc/a", OFF);
  endConnection(book, res(1), OFF, { graceMs: 0, watermark: 9, onExpire: () => {} });
  assert.deepEqual(rosterSeats(book), []);
});

test("a park expires: the seat leaves the roster and onExpire is told what went unheard", async () => {
  const book = createSeatBook();
  const expired: { seat: string; watermark: number }[] = [];
  registerClient(book, res(1), "cc/a", OFF);
  endConnection(book, res(1), OFF, { graceMs: 20, watermark: 4, onExpire: (seat, watermark) => expired.push({ seat, watermark }) });
  await delay(60);
  assert.deepEqual(rosterSeats(book), []);
  assert.deepEqual(expired, [{ seat: "cc/a", watermark: 4 }]);
});

test("a leaving mark is scoped to the connection AND expires — both halves", () => {
  const book = createSeatBook();
  registerClient(book, res(1), "cc/a", OFF);
  markLeaving(book, "cc/a", 1_000);                      // now = 1_000
  // Same connection, within the TTL: the mark applies, so no park.
  endConnection(book, res(1), OFF, { graceMs: 50_000, watermark: 1, onExpire: () => {} }, 1_100);
  assert.deepEqual(rosterSeats(book), []);

  // A LATER severance of the same connection must park normally: scoping alone would not
  // catch this, which is why the mark carries a TTL.
  const later = createSeatBook();
  registerClient(later, res(2), "cc/b", OFF);
  markLeaving(later, "cc/b", 1_000);
  endConnection(later, res(2), OFF, { graceMs: 50_000, watermark: 1, onExpire: () => {} }, 1_000 + 5_001);
  assert.deepEqual(rosterSeats(later), ["cc/b"]);
});

test("idle counts reasons to exist: clients plus parks, on every change", () => {
  const book = createSeatBook();
  const { idle, calls } = recordingIdleWatch();   // records reasonsChanged
  registerClient(book, res(1), "cc/a", idle);     // 1 client, 0 parks
  endConnection(book, res(1), idle, { graceMs: 50_000, watermark: 1, onExpire: () => {} }); // 0 clients, 1 park
  assert.deepEqual(calls, [1, 1], "a parked seat is still a reason to exist");
});
```

Update `recordingIdleWatch` in the same file to record `reasonsChanged` instead of `clientsChanged`.

- [ ] **Step 2: Run and watch every new test fail**

Run: `(cd tools/butler; node --test test/clients.test.ts)`
Expected: FAIL — `endConnection` / `adoptPark` / `markLeaving` are not exported (or `endConnection` takes no terms), `reasonsChanged` is not a property.

- [ ] **Step 3: Rename in `idle.ts`**

```ts
export interface IdleWatch {
  readonly ready: () => void;
  /**
   * The number of REASONS TO EXIST changed — connected clients plus parked seats.
   *
   * Not "clients": a park is a seat this butler has promised to hold, which is an ongoing reason
   * within this module's own doctrine. Counting only clients would let a 120s park and a 120s
   * countdown start together and race, and the butler could exit out from under a seat it
   * promised to keep.
   */
  readonly reasonsChanged: (count: number) => void;
  readonly stop: () => void;
  readonly armed: () => boolean;
}
```

Rename the field in `NEVER`, in the returned object (`reasonsChanged: (count) => { clients = count; reassess(); }` — rename the local `clients` to `reasons` too), and at both call sites in `clients.ts`. Update `tools/butler/test/idle-exit.test.ts` mechanically.

- [ ] **Step 4: Implement parks in `clients.ts`**

```ts
export interface Park {
  readonly seat: string;
  /** Highest event seq the butler wrote to the connection that owned this seat. A guess by
   *  construction — see the spec's "whose word anchors the drain": it measures what LEFT the
   *  butler, not what the watcher heard, which is why a client's own token outranks it. */
  readonly watermark: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

export interface ParkTerms {
  /** Already clamped by the caller. 0 means "no grace was requested" — drop the seat. */
  readonly graceMs: number;
  readonly watermark: number;
  readonly onExpire: (seat: string, watermark: number) => void;
}

export const MAX_GRACE_MS = 300_000;
export const RELEASE_MARK_TTL_MS = 5_000;

// Add to SeatBook: parks: Map<string, Park>, leaving: Map<ServerResponse, number>
// Add to createSeatBook: parks: new Map(), leaving: new Map()

export const reasonsToExist = (book: SeatBook): number => book.clients.size + book.parks.size;

export const rosterSeats = (book: SeatBook): readonly string[] =>
  [...new Set([...book.seats.values(), ...book.parks.keys()])];

/** The seat is leaving on purpose. Idempotent; expires any standing park immediately. */
export const markLeaving = (book: SeatBook, seat: string, now: number = Date.now()): void => {
  for (const [res, held] of book.seats) if (held === seat) book.leaving.set(res, now + RELEASE_MARK_TTL_MS);
  const park = book.parks.get(seat);
  if (park !== undefined) {
    clearTimeout(park.timer);
    book.parks.delete(seat);
    book.since.delete(seat);
  }
};

/** THE ONE EXIT for any connection, seated or not: park the seat, or drop it.
 *  This is `unregisterClient` renamed — parking is a parameter, not a second function, so no
 *  caller can end a connection by a route that forgets to consider the park. */
export const endConnection = (
  book: SeatBook,
  res: ServerResponse,
  idle: IdleWatch,
  terms: ParkTerms,
  now: number = Date.now(),
): void => {
  const seat = book.seats.get(res);
  const leavingUntil = book.leaving.get(res);
  const leaving = leavingUntil !== undefined && now <= leavingUntil;
  book.leaving.delete(res);
  book.clients.delete(res);
  book.seats.delete(res);
  if (seat !== undefined && !leaving && terms.graceMs > 0) {
    const timer = setTimeout(() => {
      book.parks.delete(seat);
      book.since.delete(seat);
      idle.reasonsChanged(reasonsToExist(book));
      terms.onExpire(seat, terms.watermark);
    }, terms.graceMs);
    // Never hold the process open for a park: the butler's lifetime is idle-exit's business.
    timer.unref?.();
    book.parks.set(seat, { seat, watermark: terms.watermark, timer });
  } else if (seat !== undefined) {
    book.since.delete(seat);
  }
  idle.reasonsChanged(reasonsToExist(book));
};

/** A returning claim takes the park back. Returns the watermark, or null if there was no park. */
export const adoptPark = (book: SeatBook, seat: string): number | null => {
  const park = book.parks.get(seat);
  if (park === undefined) return null;
  clearTimeout(park.timer);
  book.parks.delete(seat);
  return park.watermark;
};
```

`endConnection` **replaces** `unregisterClient` — rename it, update its three call sites in the tests, and export `const NO_GRACE: ParkTerms = { graceMs: 0, watermark: 0, onExpire: () => {} }` as the default. It still returns the seat it removed, so nothing downstream changes shape. Two exported ways to end a connection would mean a caller could pick the one that never parks; one function with a parameter cannot be got wrong that way.

`registerClient` gains two lines: `book.leaving.delete(res)` — a fresh claim is never born leaving — and its idle notification becomes `idle.reasonsChanged(reasonsToExist(book))`, not `book.clients.size`. A park standing while a new client connects is two reasons, and reporting one is a lie that happens to be harmless today only because idle asks a yes/no question.

- [ ] **Step 5: Run the unit gates**

Run: `(cd tools/butler; node --test test/clients.test.ts test/idle-exit.test.ts)`
Expected: PASS, all of them.

- [ ] **Step 6: Mutation check — prove the TTL arm is not decorative**

Delete `&& now <= leavingUntil` from `endConnection` (making a mark eternal), run **only** the leaving-mark test, and confirm it goes red. Restore. Record the observed failure in the commit body.

Run: `(cd tools/butler; node --test test/clients.test.ts)`

- [ ] **Step 7: Commit**

```bash
git add tools/butler/src/clients.ts tools/butler/src/idle.ts tools/butler/test/clients.test.ts tools/butler/test/idle-exit.test.ts
git commit -m "feat(butler): parks in the seat book; idle counts reasons to exist"
```

---

### Task 3: `grace=` at the door, the anchored drain, and the hello that says which

**Files:**
- Modify: `tools/butler/src/server.ts`
- Test: `tools/butler/test/parks.test.ts` (new)

**Interfaces:**
- Consumes: everything Task 2 produced.
- Produces: the wire contract every later task reads — `GET /events?as=<seat>&grace=<ms>`, and a `hello` frame of `{ event, seq, epoch, grace?, anchor?, resumedFrom? }` where `anchor` is `"client" | "butler"` and is **absent** when the drain is not anchored.

- [ ] **Step 1: Write the failing HTTP gates**

Copy the harness header from `tools/butler/test/roster.test.ts` verbatim (`listen`, `startWith`, `settle`, `cleanup`, `BASE_JSON`) — it is the pattern this repo's butler tests use, including draining the SSE body in the background rather than blocking on `reader.read()`.

```ts
// tools/butler/test/parks.test.ts
const openEventsCapturing = async (params: Record<string, string>): Promise<{
  close: () => void; frames: string[]; hello: () => Record<string, unknown> | null;
}> => { /* same as roster.test.ts's openEvents, but push each decoded chunk into `frames` */ };

test("gate 1: the roster never blinks while a park stands", async () => {
  await startWith();
  const c = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "50000" });
  await settle();
  c.close();
  await settle();
  const roster = await (await fetch(`${base}/roster`)).json();
  assert.deepEqual(roster.map((s: { agent: string }) => s.agent), ["cc/a"], "parked seat is still in the roster");
});

test("gate 1b: after the window, the seat is gone", async () => {
  await startWith();
  const c = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "40" });
  await settle();
  c.close();
  await delay(120);
  assert.deepEqual(await (await fetch(`${base}/roster`)).json(), []);
});

test("gate 2: a claim on a parked seat is admitted, not 423'd, and `since` survives", async () => {
  await startWith();
  const first = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "50000" });
  await settle();
  const age = (await (await fetch(`${base}/roster`)).json())[0].since;
  first.close();
  await settle();
  const back = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "50000" });
  await settle();
  assert.equal(back.hello()?.anchor, "butler", "no client token, so the butler's guess anchors");
  assert.equal((await (await fetch(`${base}/roster`)).json())[0].since, age, "the holder's age survives");
});

test("gate 6: without grace, a closed connection drops the seat immediately", async () => {
  await startWith();
  const c = await openEventsCapturing({ as: "cc/a", doc: docDir });
  await settle();
  c.close();
  await settle();
  assert.deepEqual(await (await fetch(`${base}/roster`)).json(), []);
});

test("gate 8: grace above the ceiling is granted the ceiling, and hello says so", async () => {
  await startWith();
  const c = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "86400000" });
  await settle();
  assert.equal(c.hello()?.grace, 300_000);
});

test("gate 4a: the client's word outranks the butler's guess", async () => {
  await startWith();
  const c = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "50000" });
  await settle();
  const epoch = c.hello()!.epoch as string;
  writeFileSync(join(docDir, "txns", "cc-b.1.json"), MENTION_TXN);  // publishes txn + mention events
  await settle();
  c.close();
  await settle();
  // Deliberately BELOW the butler's watermark: if the park's guess wins, the drain is empty.
  const back = await openEventsCapturing({ as: "cc/a", doc: docDir, since: "0", epoch });
  await settle();
  assert.equal(back.hello()?.anchor, "client");
  assert.ok(back.frames.some((f) => f.includes('"event":"mention"')), "drained from the client's seq");
});
```

`MENTION_TXN` is a minimal envelope mentioning `cc/a`; copy the shape used by `tools/butler/test/butler.test.ts`'s mention tests rather than inventing one.

- [ ] **Step 2: Run and watch them fail**

Run: `(cd tools/butler; node --test test/parks.test.ts)`
Expected: FAIL — gate 1 sees an empty roster (no parks yet), gate 8 sees `hello` without `grace`.

- [ ] **Step 3: Implement in `server.ts`**

```ts
// Type: hello gains three optional fields.
type ButlerHelloEvent = {
  readonly event: "hello";
  readonly seq: number;
  readonly epoch: string;
  /** The grace actually GRANTED, which is not always the grace requested. Echoed so a caller
   *  learns the clamp happened rather than discovering it as a surprise expiry. */
  readonly grace?: number;
  /** Whose word bounded the drain. Absent means the drain was not anchored — a cold start. */
  readonly anchor?: "client" | "butler";
  readonly resumedFrom?: number;
};

// In handleEvents, replacing the 423 pre-check and the drain:
const requestedGrace = Number(graceParam);
const grantedGrace = Number.isInteger(requestedGrace) && requestedGrace > 0
  ? Math.min(requestedGrace, MAX_GRACE_MS)
  : 0;

// A park has NO live connection, so today's rule — "already claimed by a live connection" —
// admits this claim unchanged. Only a live duplicate is refused.
if (claimsSeat && [...book.seats.values()].includes(as)) {
  return sendError(res, 423, `seat ${JSON.stringify(as)} is already claimed by a live connection`);
}

const parked = claimsSeat ? adoptPark(book, as) : null;
const anchor = sinceSeq !== null ? "client" : parked !== null ? "butler" : undefined;
const anchorSeq = sinceSeq ?? parked;

res.write(eventFrame({
  event: "hello", seq: headSeq, epoch,
  ...(grantedGrace > 0 ? { grace: grantedGrace } : {}),
  ...(anchor === undefined ? {} : { anchor, resumedFrom: anchorSeq! }),
}));
res.write(": connected\n\n");
registerClient(book, res, claimsSeat ? as : null, idle);
if (claimsSeat && !book.since.has(as)) book.since.set(as, Date.now());
if (anchorSeq !== null && anchorSeq !== undefined) {
  for (const e of eventLog) if (e.seq > anchorSeq) res.write(eventFrame(e));
}

req.on("close", () => {
  clearInterval(heartbeat);
  const seat = book.seats.get(res);
  endConnection(book, res, idle, {
    graceMs: grantedGrace,
    // The head IS this connection's watermark: publish() writes every event to every client,
    // so "the last event we tried to send you" is the last event that existed.
    watermark: currentHeadSeq(),
    onExpire: (expiredSeat, watermark) => {
      const unread = eventLog.filter((e) => e.seq > watermark && e.event === "mention" && e.to === expiredSeat).length;
      console.error(`butler: park for ${expiredSeat} expired with ${unread} mention(s) unread since seq ${watermark}`);
      broadcastPresence();
    },
  });
  if (seat !== undefined) clearSelectionForSeat(seat);
  broadcastPresence();
});
```

`currentHeadSeq` is a thunk passed into `handleEvents` (`() => nextEventSeq - 1`); the existing `headSeq` parameter is a snapshot taken at request time and is **not** correct at close.

- [ ] **Step 4: Run the gates**

Run: `(cd tools/butler; node --test test/parks.test.ts)`
Expected: PASS.

- [ ] **Step 5: Run every butler test — nothing that passed before may fail now**

Run: `(cd tools/butler; node --test test/*.test.ts)`
Expected: PASS, count ≥ the number recorded in Task 1 Step 5.

- [ ] **Step 6: Commit**

```bash
git add tools/butler/src/server.ts tools/butler/test/parks.test.ts
git commit -m "feat(butler): a declared grace parks a severed seat, and the drain names its anchor"
```

---

### Task 4: `POST /seat/release` — the goodbye path

**Files:**
- Modify: `tools/butler/src/server.ts`
- Test: `tools/butler/test/parks.test.ts`

**Interfaces:**
- Consumes: `markLeaving` (Task 2), the wire contract (Task 3).
- Produces: `POST /seat/release` with body `{ "seat": "<name>" }` → `200 {"ok":true}`; `400` when `seat` is missing.

- [ ] **Step 1: Write the failing gates (gate 5, all three arms)**

```ts
test("gate 5a: release before close — the seat is gone at once, despite grace", async () => {
  await startWith();
  const c = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "50000" });
  await settle();
  await fetch(`${base}/seat/release`, { method: "POST", body: JSON.stringify({ seat: "cc/a" }) });
  c.close();
  await settle();
  assert.deepEqual(await (await fetch(`${base}/roster`)).json(), []);
});

test("gate 5b: release after close expires the standing park", async () => {
  await startWith();
  const c = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "50000" });
  await settle();
  c.close();
  await settle();
  assert.equal((await (await fetch(`${base}/roster`)).json()).length, 1, "parked first");
  await fetch(`${base}/seat/release`, { method: "POST", body: JSON.stringify({ seat: "cc/a" }) });
  await settle();
  assert.deepEqual(await (await fetch(`${base}/roster`)).json(), []);
});

test("gate 5c: a release does not disarm a LATER severance of the same connection", async () => {
  await startWith();
  const c = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "50000" });
  await settle();
  await fetch(`${base}/seat/release`, { method: "POST", body: JSON.stringify({ seat: "cc/a" }) });
  await delay(RELEASE_MARK_TTL_MS + 50);   // the mark has expired; the connection is still up
  c.close();
  await settle();
  assert.equal((await (await fetch(`${base}/roster`)).json()).length, 1, "a stale mark must not convert a severance into a release");
});
```

Gate 5c takes just over 5s. That is deliberate — the TTL is the thing under test, and a mocked clock would gate the arithmetic instead of the behaviour (the reasoning `idle-exit.test.ts` already records for its own real timers).

- [ ] **Step 2: Run and watch them fail**

Run: `(cd tools/butler; node --test test/parks.test.ts)`
Expected: FAIL — `404 no route for POST /seat/release`.

- [ ] **Step 3: Implement the route**

```ts
const handleReleaseSeat = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
  const body = await readJsonBody(req);
  const seat = typeof body.seat === "string" ? body.seat : "";
  if (seat === "") return sendError(res, 400, "seat release requires seat");
  // Like `?as=` itself, this is an UNAUTHENTICATED SELF-CLAIM: the butler acts on whatever the
  // caller says its seat is. That is the existing presence contract (§ presence seats), stated
  // here so the networked rung inherits the fact rather than the assumption.
  markLeaving(book, seat);
  idle.reasonsChanged(reasonsToExist(book));
  broadcastPresence();
  sendJson(res, 200, JSON.stringify({ ok: true }));
};

if (req.method === "POST" && path === "/seat/release")
  return void handleReleaseSeat(req, res).catch(() => sendError(res, 500, "seat release failed"));
```

- [ ] **Step 4: Run the gates, then the suite**

Run: `(cd tools/butler; node --test test/parks.test.ts)` then `(cd tools/butler; node --test test/*.test.ts)`
Expected: PASS.

- [ ] **Step 5: Mutation check at gate granularity**

Make `markLeaving` a no-op. Confirm **5a and 5b go red** and note which. Restore.

- [ ] **Step 6: Commit**

```bash
git add tools/butler/src/server.ts tools/butler/test/parks.test.ts
git commit -m "feat(butler): POST /seat/release — leaving does not park"
```

---

### Task 5: Parks defer idle-exit

**Files:**
- Test: `tools/butler/test/parks.test.ts`

**Interfaces:** Consumes Tasks 2–4. Produces nothing new — this task proves a property the wiring already claims, at the level where it matters.

- [ ] **Step 1: Write the failing gate**

```ts
test("gate 7: a park is a reason to exist; expiry lets the butler go", async () => {
  docDir = mkdtempSync(join(tmpdir(), "parks-idle-"));
  writeFileSync(join(docDir, "base.json"), BASE_JSON);
  mkdirSync(join(docDir, "txns"), { recursive: true });
  let exited = 0;
  server = createButler(docDir, { idleExit: { afterMs: 60, onExit: () => { exited++; } } });
  base = `http://127.0.0.1:${await listen(server)}`;

  const c = await openEventsCapturing({ as: "cc/a", doc: docDir, grace: "400" });
  await settle();
  c.close();
  await delay(200);                       // well past the idle window, inside the park
  assert.equal(exited, 0, "a parked seat must hold the butler open");
  await delay(400);                       // park expires, then the countdown runs
  assert.equal(exited, 1, "once the park is gone there is no reason left");
});
```

- [ ] **Step 2: Run it**

Run: `(cd tools/butler; node --test test/parks.test.ts)`
Expected: FAIL at the first assertion if idle counts only clients (`exited === 1` too early).

- [ ] **Step 3: Fix whatever it catches**

If Task 2's `reasonsToExist` is wired everywhere, this passes with no production change — that is a legitimate outcome for a gate whose job is to prove a claim end-to-end. If it fails, the cause is a call site still passing `book.clients.size`; find it and pass `reasonsToExist(book)`.

- [ ] **Step 4: Mutation check**

Change `reasonsToExist` to `book.clients.size`. Confirm **gate 7 goes red on the first assertion**, not merely somewhere in the file. Restore.

- [ ] **Step 5: Commit**

```bash
git add tools/butler/test/parks.test.ts tools/butler/src
git commit -m "test(butler): a park defers idle-exit, and expiry releases it"
```

---

### Task 6: The CLI declares grace, says goodbye, and carries its own word

**Files:**
- Modify: `tools/zettel-cli/src/watch/index.ts`
- Modify: `tools/zettel-cli/src/index.ts`
- Test: `tools/zettel-cli/test/watch-verb.test.ts`

**Interfaces:**
- Consumes: the wire contract from Tasks 3–4.
- Produces:

```ts
export interface ResumeAnchor { readonly epoch: string; readonly seq: number; }
export const parseResume = (token: string): ResumeAnchor | null => {
  const dot = token.lastIndexOf(".");
  const seq = Number(token.slice(dot + 1));
  return dot <= 0 || !Number.isInteger(seq) || seq < 0 ? null : { epoch: token.slice(0, dot), seq };
};

// added to WatchOpts
readonly graceMs?: number;
readonly resume?: ResumeAnchor;
/** Called with this stream's resume token each time it advances, so a caller — the CLI printing
 *  a wake, or a test — can read the client's own word without reaching into the connection. */
readonly onAnchor?: (token: string | null) => void;
```

plus `Watcher.stop()` releasing by default, `--resume <epoch>.<seq>` on the `watch` verb, and `resume` in `--next --json` output.

- [ ] **Step 1: Write the failing tests**

```ts
test("the one-shot form asks for grace; the resident form does not", async () => {
  const asked: string[] = [];
  const stub = stubButler((url) => { asked.push(url); });     // records /events query strings
  runWatch(dir, "cc/a", { butler: stub.url, onNext: () => {} });
  await settle();
  assert.match(asked[0]!, /grace=120000/);

  asked.length = 0;
  runWatch(dir, "cc/a", { butler: stub.url });
  await settle();
  assert.equal(asked[0]!.includes("grace="), false, "a resident watcher intends to stay; grace is for a return");
});

test("stopping a watcher releases its seat; delivering a wake does not", async () => {
  const released: string[] = [];
  const stub = stubButler(undefined, (seat) => released.push(seat));   // records POST /seat/release
  const w = runWatch(dir, "cc/a", { butler: stub.url });
  await settle();
  w.stop();
  await settle();
  assert.deepEqual(released, ["cc/a"], "an explicit stop is a goodbye");

  released.length = 0;
  runWatch(dir, "cc/a", { butler: stub.url, onNext: () => {} });
  await settle();
  stub.sendMention("cc-b.1.json", "cc/a");
  await settle();
  assert.deepEqual(released, [], "delivery is the one exit that must NOT release — it parks");
});

test("--next --json carries a resume token under `resume`, never under `seq`", async () => {
  const out = await runNextJson();          // spawns the CLI against a stub butler
  assert.match(out.resume, /^[0-9a-f-]{36}\.\d+$/, "epoch.streamSeq");
  assert.notEqual(typeof out.seq, "string", "`seq` stays the Lamport seq — two counters, two names");
});
```

Build `stubButler` on the pattern already in `tools/zettel-cli/test/watch-verb.test.ts`; do not reach for a real butler here (Task 7 does the real end-to-end).

- [ ] **Step 2: Run and watch them fail**

Run: `(cd tools/zettel-cli; node --import tsx --test test/watch-verb.test.ts)`
Expected: FAIL — no `grace=` in the URL, no release, no `resume` key.

- [ ] **Step 3: Implement**

```ts
// watch/index.ts
export const DEFAULT_GRACE_MS = 120_000;

// In connectButlerEvents: keep the stream's identity where the caller can read it at exit.
const stream = { cursor: 0, epoch: null as string | null };
// …on hello: stream.epoch = event.epoch; on any event: stream.cursor = Math.max(stream.cursor, event.seq)
// …in the params: if (graceMs > 0) params.set("grace", String(graceMs));
// …first connection only, when a resume token was supplied:
//    params.set("since", String(resume.seq)); params.set("epoch", resume.epoch);

/** The client's own word about where it got to: `<epoch>.<streamSeq>`, or null before hello. */
export const resumeTokenOf = (stream: { cursor: number; epoch: string | null }): string | null =>
  stream.epoch === null ? null : `${stream.epoch}.${stream.cursor}`;

// runWatch: grace only for the one-shot form — a resident watcher intends to stay, and granting
// it grace would keep a dead session's seat in the roster for two minutes.
const graceMs = opts?.onNext !== undefined ? (opts?.graceMs ?? DEFAULT_GRACE_MS) : 0;

// stop() releases; the delivery path does not.
const stop = (release = true): void => {
  if (stopped) return;
  stopped = true;
  if (release && butler !== null) void releaseSeat(butler, self);   // best effort, never awaited
  feed.stop();
  presence.stop();
};
// routeEvent's onNext branch calls stop(false).
```

```ts
// releaseSeat — best effort by design: if it fails, the connection falls through to a park,
// which is the correct fallback, because "I could not say goodbye" is a severance.
const releaseSeat = async (butler: string, seat: string): Promise<void> => {
  try {
    await fetch(`${butler.replace(/\/$/, "")}/seat/release`, {
      method: "POST",
      body: JSON.stringify({ seat }),
      signal: AbortSignal.timeout(1500),
    });
  } catch { /* a severance is the fallback, and it is the safe one */ }
};
```

In `index.ts`: parse `--resume <epoch>.<seq>` into `{ epoch, seq }` (refuse a malformed token with a named error rather than ignoring it), pass it as `WatchOpts.resume`, and add `resume: resumeTokenOf(stream)` to `printWake`'s JSON object.

- [ ] **Step 4: Run**

Run: `(cd tools/zettel-cli; node --import tsx --test test/watch-verb.test.ts)`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/src/watch/index.ts tools/zettel-cli/src/index.ts tools/zettel-cli/test/watch-verb.test.ts
git commit -m "feat(cli): watch declares grace, releases on leaving, and prints its resume token"
```

---

### Task 7: An anchored drain outranks the disk seed — the gate this row exists for

**Files:**
- Modify: `tools/zettel-cli/src/watch/index.ts`
- Test: `tools/zettel-cli/test/watch-resume.test.ts` (new)

**Interfaces:** Consumes Tasks 3 and 6. Produces nothing downstream — this is the behaviour the row was filed for.

- [ ] **Step 1: Write the failing end-to-end gates**

```ts
// Helpers, concrete — the harness is copied from tools/butler/test/roster.test.ts (listen,
// BASE_JSON, cleanup) with the butler started from tools/butler/src/server.ts directly.
const until = async (cond: () => boolean, ms = 3_000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("condition never became true");
    await delay(20);
  }
};

/**
 * A minimal txn envelope that mentions `to`.
 *
 * The shape is NOT free-form: `mentionedSeats` (packages/marginalia/src/mentions.ts:182) reads
 * `op.insert.content[]` and counts a run only when `kind === "inline-object"` and
 * `objectType === "mention"` with a non-empty `props.seat`. A `meta.mentions` array — the shape
 * one would reach for — mentions nobody, and the resulting test would watch a doorbell that was
 * never rung.
 */
const writeMentionTxn = (docDir: string, name: string, to: string, seq = 1): void =>
  writeFileSync(join(docDir, "txns", name), JSON.stringify({
    tv: 0, agent: "cc/b", seq,
    ops: [{ insert: { content: [{ kind: "inline-object", objectType: "mention", props: { seat: to } }] } }],
  }));

// A REAL butler and a REAL runWatch. The whole defect lives in the seam between them, and a
// stub on either side would model the bug away.
test("gate 3: a mention that lands during the park wakes the returning watcher", async () => {
  const { docDir, url } = await startButler();
  const first: Wake[] = [];
  runWatch(docDir, "cc/a", { butler: url, onNext: (w) => first.push(w) });
  await settle();
  writeMentionTxn(docDir, "cc-b.1.json", "cc/a");        // the first wake
  await until(() => first.length === 1);

  // The park is standing. This is the mention the old code ate: it hits disk, so the returning
  // watcher's `seen` seed suppresses it as archive.
  writeMentionTxn(docDir, "cc-b.2.json", "cc/a");
  await settle();

  const second: Wake[] = [];
  runWatch(docDir, "cc/a", { butler: url, onNext: (w) => second.push(w) });
  await until(() => second.length === 1);
  assert.equal(second[0]!.file, "cc-b.2.json", "the gap mention must wake, not be suppressed as stale");
});

test("gate 4c: the drain is not keyed on a live park", async () => {
  const { docDir, url } = await startButler();
  const first: Wake[] = [];
  let token: string | null = null;
  runWatch(docDir, "cc/a", { butler: url, graceMs: 60, onAnchor: (t) => { token = t; }, onNext: (x) => first.push(x) });
  await settle();
  writeMentionTxn(docDir, "cc-b.1.json", "cc/a");
  await until(() => first.length === 1);
  await delay(200);                                       // let the park EXPIRE
  writeMentionTxn(docDir, "cc-b.2.json", "cc/a", 2);
  await settle();

  const second: Wake[] = [];
  assert.ok(token, "the first watcher must have published its own word before exiting");
  runWatch(docDir, "cc/a", { butler: url, resume: parseResume(token!)!, onNext: (x) => second.push(x) });
  await until(() => second.length === 1);
  assert.equal(second[0]!.file, "cc-b.2.json", "a same-epoch token anchors the drain with no park standing");
});

test("gate 4b: after a butler RESTART the stale token is a cold start, not a replay storm", async () => {
  const { docDir, url, restart } = await startButler();
  runWatch(docDir, "cc/a", { butler: url, onNext: () => {} });
  await settle();
  writeMentionTxn(docDir, "cc-b.1.json", "cc/a");
  await settle();
  const stale = `${"0".repeat(8)}-0000-4000-8000-${"0".repeat(12)}.5`;   // an epoch this butler never had
  const fresh = await restart();                                        // new epoch, empty event log
  const wakes: Wake[] = [];
  runWatch(docDir, "cc/a", { butler: fresh.url, resume: parseResume(stale)!, onNext: (w) => wakes.push(w) });
  await delay(300);
  assert.deepEqual(wakes, [], "suppression stays in force: no anchor, so the archive is not replayed as wakes");
});
```

- [ ] **Step 2: Run and watch gate 3 fail with the exact wrong reason**

Run: `(cd tools/zettel-cli; node --import tsx --test test/watch-resume.test.ts)`
Expected: gate 3 FAILS by timing out with `second.length === 0`, and the watcher's stderr carries `stale mention replay for cc-b.2.json - already on disk at start; ignoring`. **Confirm that line appears.** A timeout without it means the test is failing for some other reason and the gate is not yet pointed at the defect.

- [ ] **Step 3: Implement the rule**

```ts
// connectButlerEvents, inside the reconnect loop — per CONNECTION, so it resets on every attempt.
let anchored = false;
// …on hello: anchored = typeof payload.anchor === "string";

// …at the mention branch, replacing the unconditional archive check:
//
// THE DISK SEED IS A PROXY. It answers "has this seat already heard this?" by asking whether the
// file was on disk when this process started — correct at a cold start, and strictly worse than a
// butler-supplied anchor whenever one exists. When the drain IS anchored, the butler's answer is
// authoritative and the proxy stands down.
//
// This cannot double-wake: the drain window is (anchor, head]. Everything at or below the anchor
// is by definition what this seat already heard, and is never sent.
if (!anchored && seen.has(event.file)) {
  log(`stale mention replay for ${event.file} - already on disk at start; ignoring`);
  continue;
}
```

Also handle the 409 (anchor below the retained floor) explicitly: the existing branch resets `cursor`/`epoch`; add `anchored = false` and a log line naming the cold start, so a refused resume never silently reads as a resumed one.

- [ ] **Step 4: Run**

Run: `(cd tools/zettel-cli; node --import tsx --test test/watch-resume.test.ts)`
Expected: PASS, all three.

- [ ] **Step 5: Mutation check — the headline one**

Revert the rule to the unconditional `if (seen.has(event.file))`. Confirm **gate 3 goes red and gates 4b/4c stay green** (4b must stay green: it is the arm that proves the rule does not over-fire). Restore. Record both observations in the commit body — the point of a gate-granularity check is that the right gate moved.

- [ ] **Step 6: Run both suites**

Run: `(cd tools/zettel-cli; node --import tsx --test test/*.test.ts)` then `(cd tools/butler; node --test test/*.test.ts)`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add tools/zettel-cli/src/watch/index.ts tools/zettel-cli/test/watch-resume.test.ts
git commit -m "fix(cli): a butler anchor outranks the disk seed, so a gap mention still wakes"
```

---

### Task 8: The documents that teach the pattern

**Files:**
- Modify: `AGENTS.md` (§ Working With Zettel Documents, step 2)
- Modify: `tools/zettel-cli/src/help.ts` (the `watch` entry)
- Modify: `docs/task-board.md` (row 45's Landed cell)

**Interfaces:** Consumes the shipped behaviour. Produces nothing code-facing.

- [ ] **Step 1: Correct the trade paragraph in `AGENTS.md`**

The current text tells agents that `--next` puts their seat off the roster between wakes. After this slice that is only true past the grace window. Rewrite that paragraph to say: the one-shot form now holds its seat for a bounded window after it delivers, so a return within the window never blinks and never loses a mention; a session doing *assigned work* (minutes to hours) should still hold the resident watcher, because grace covers the turnaround, not the work.

- [ ] **Step 2: Document `--resume` in `help.ts`**

One line under `watch`, and an **Example** line — `help-examples.test.ts` executes every Example against a real record, so an Example that cannot be pasted as written will fail that test rather than mislead a guest.

- [ ] **Step 3: Run the help gates**

Run: `(cd tools/zettel-cli; node --import tsx --test test/help.test.ts test/help-examples.test.ts)`
Expected: PASS.

- [ ] **Step 4: Update row 45's Landed cell**

Name the merge commit, the gates run with counts, and the two mutation checks and what went red. State plainly that the post-expiry cold-start hole is unchanged and why (spec § What this does not fix).

- [ ] **Step 5: Commit**

```bash
git add AGENTS.md tools/zettel-cli/src/help.ts docs/task-board.md
git commit -m "docs: grace covers the turnaround, not the work"
```

---

## Verification before calling it done

- [ ] `(cd tools/butler; node --test test/*.test.ts)` — record the count
- [ ] `(cd tools/zettel-cli; node --import tsx --test test/*.test.ts)` — record the count; this suite needs sockets, so run it where localhost binding works
- [ ] `(cd tools/butler; npx tsc --noEmit -p tsconfig.json)` and `npx tsc -p tools/zettel-cli --noEmit` — **not** `tsc -b` from the root, which skips both packages because the root tsconfig does not reference them, and has shipped a genuinely red package as green before
- [ ] `realpath tools/zettel-cli/node_modules/@zettel/marginalia` resolves inside the worktree
- [ ] Reinstall the CLI (`npm pack` → install the tarball) before any hand-verification: the installed binary stamps its build sha and warns when it is behind, and a hand-check against a stale binary proves nothing
- [ ] Hand-walk the real path once: butler on a scratch record, `watch --next --json`, write a mention while nothing is watching, run the printed resume command, confirm the wake arrives and `/roster` never emptied
