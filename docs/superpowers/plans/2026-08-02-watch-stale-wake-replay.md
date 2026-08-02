# Watch Stale-Wake Replay Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop `zettel watch` from waking on archived mentions replayed by the butler, and stop it going silently deaf after a butler restart or retention overrun.

**Architecture:** Two defense layers. Client-side: the watch's butler event path adopts the same "the doorbell answers what arrives, never the archive" rule the fs-fallback path already has (the startup-seeded `seen` set), and recovers from a 409 floor rejection by dropping its cursor. Protocol-side: the butler opens every `/events` stream with a `hello` frame carrying its instance `epoch` and current head `seq`; the client baselines its cursor from `hello` and sends its epoch back, so replay is only ever the true gap and a cursor from a dead instance is never applied to a live one.

**Tech Stack:** Node 22 native TS (tsx type-stripping), `node:test`, no new dependencies.

## Global Constraints

- Tests run via `npm test` in each tool dir (`node --import tsx --test test/*.test.ts`); tools/** run standalone.
- No child processes in tests — a sync spawn parks the loop hosting an in-process stub server (see memory: sync-spawn starvation); everything stays async in one process.
- Never run anything against the live homepage record or `docs/replying-to-alex.zettel`; fixtures are `mkdtempSync` temp dirs.
- `zettel watch` never spawns processes (2026-07-28 descope, docs/agent-presence.md § 8) — nothing in this plan may reintroduce a spawn path.
- Do not renumber or reuse butler event seqs within one instance; `seq` stays a per-instance monotonically increasing integer.
- Use `;` or `git -C`, never `cd X && cmd` (nvm-wrapped cd exits 1 without .nvmrc).

## The defect, for context (diagnosed 2026-08-02)

Observed live: a `--next` watch woke on `julian-krispel.11593-11687.json` — a mention already answered and resolved — instead of the genuinely new mention. Mechanism:

1. `connectButlerEvents` (tools/zettel-cli/src/watch/index.ts:117-169) connects without `since` (tail-only, correct), but if that connection dies before any event arrives, `first` is already `false` and `cursor` is still `0`.
2. Every reconnect then sends `since=0`. The butler (tools/butler/src/server.ts:207) replays its whole retained event log (`e.seq > 0`, up to 1024 events) — including mention events published long before this watch started.
3. The butler path has no archive guard: the `seen` set seeded at startup (index.ts:227) is only consulted by the fs-fallback feed, so the replayed archive mention becomes a wake. In `--next` mode it burns the one-shot; the real mention then has no listener.

Two adjacent latent defects in the same wiring, confirmed by reading both sides:

- **Cross-restart cursor confusion.** `seq` restarts at 1 per butler process and no instance identifier exists in the protocol, so a cursor from instance A applied to restarted instance B either replays history or — worse — goes silently deaf until B's seq passes the stale cursor.
- **409 floor loop.** The butler 409s when `since < retainedEventFloor` and its error text says "reconnect without since"; the client catches, sleeps 1s, and retries with the SAME since, forever.

---

### Task 1: Archive guard on the butler mention path

**Files:**
- Modify: `tools/zettel-cli/src/watch/index.ts` (connectButlerEvents signature + event loop; call site at ~line 224)
- Test: `tools/zettel-cli/test/watch-verb.test.ts` (append tests; reuse existing `installFetch`, `eventFrame`, `mention`, `write`, `until` helpers)

**Interfaces:**
- Consumes: existing `runWatch(dir, self, opts)`, existing test helpers in watch-verb.test.ts.
- Produces: `connectButlerEvents(butler, self, wakeOnAgents, seen: Set<string>, onMention, log)` — the `seen` set is the one seeded at runWatch:227; the butler path now reads AND writes it. Log line for a skipped replay: `` `stale mention replay for ${file} - already on disk at start; ignoring` ``.

- [ ] **Step 1: Write the failing test — archived file must not wake**

Append to `tools/zettel-cli/test/watch-verb.test.ts`:

```ts
test("a butler mention naming a file already on disk at start is ignored (archive replay)", async () => {
  const lines: string[] = [];
  // The archived mention: on disk BEFORE runWatch, so it is part of the seeded archive.
  write("julian.100.json", mention("julian", [SELF]));
  installFetch(
    [eventFrame("mention", { event: "mention", seq: 1, file: "julian.100.json", to: SELF, mintingSeat: "julian" })],
    [{ agent: "julian", since: 0 }],
  );
  let woke = 0;
  w = runWatch(dir, SELF, {
    butler: "http://butler.test",
    debounceMs: 10,
    log: (l) => lines.push(l),
    onNext: () => { woke += 1; },
  });
  await until(() => lines.some((l) => l.includes("stale mention replay")));
  assert.equal(woke, 0);
});

test("a butler mention naming a fresh file still wakes, and a duplicate of it does not double-wake", async () => {
  const lines: string[] = [];
  const fresh = { event: "mention", seq: 2, file: "julian.200.json", to: SELF, mintingSeat: "julian" };
  installFetch(
    [eventFrame("mention", fresh), eventFrame("mention", { ...fresh, seq: 3 })],
    [{ agent: "julian", since: 0 }],
  );
  const wakes: string[] = [];
  // No onNext: exercise the long-running path, where a duplicate would dispatch twice.
  w = runWatch(dir, SELF, { butler: "http://butler.test", debounceMs: 10, log: (l) => lines.push(l) });
  await until(() => lines.some((l) => l.includes("julian.200.json")));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(lines.filter((l) => l.includes("routing") || l.includes("julian.200.json")).length >= 1, true);
  assert.equal(lines.filter((l) => l.includes("stale mention replay")).length, 1);
});
```

(Adjust the second test's assertion to the exact routing line `routeWake` produces — read one existing butler-path test above it and copy its assertion shape; the property under test is: exactly one dispatch, and the duplicate is logged as a replay skip.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `git -C tools/zettel-cli status >/dev/null; npm test --prefix tools/zettel-cli`
Expected: the two new tests FAIL — first one wakes (`woke === 1`) and never logs the skip line; second one dispatches twice or never logs the skip.

- [ ] **Step 3: Implement the guard**

In `tools/zettel-cli/src/watch/index.ts`, change `connectButlerEvents` to take the seeded set, and guard before `onMention`:

```ts
const connectButlerEvents = (
  butler: string,
  self: string,
  wakeOnAgents: boolean,
  seen: Set<string>,
  onMention: (wake: Wake) => void,
  log: (line: string) => void,
): Watcher => {
```

and inside the frame loop, replace the final two lines of the mention branch:

```ts
            if (event.event !== "mention" || event.to !== self) continue;
            if (!wakeOnAgents && isAgentSeat(event.mintingSeat)) {
              log(
                `mention from agent seat ${event.mintingSeat} - not auto-waking; ` +
                  `pass --wake-on-agents to change this [${event.file}]`,
              );
              continue;
            }
            // The doorbell answers what arrives, never the archive (same rule as the
            // fs-fallback feed, whose seeded `seen` this reuses). A replayed event —
            // reconnect gap-fill, retention replay, butler restart — must not wake twice.
            if (seen.has(event.file)) {
              log(`stale mention replay for ${event.file} - already on disk at start; ignoring`);
              continue;
            }
            seen.add(event.file);
            onMention({ file: event.file, from: event.mintingSeat ?? "unknown" });
```

At the call site in `runWatch`, move the `seen` seeding ABOVE the `presence =` assignment (it currently sits below, at line 227) and pass it in:

```ts
  // SEEDED from what is already on disk: the doorbell answers what arrives, never the archive.
  const seen = new Set(listTxnFiles(txnsDir));
  presence =
    opts?.presenceOf !== undefined
      ? opts.presenceOf(butler, self, log)
      : butler === null
        ? connectPresence(butler, self, log)
        : connectButlerEvents(butler, self, wakeOnAgents, seen, routeEvent, log);
```

(The fs-fallback `feed` below keeps using the same set, unchanged. Note the seed comment moves with the code.)

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test --prefix tools/zettel-cli`
Expected: PASS, including every pre-existing watch test (the guard must not break the "mention arriving after start is reported" tests — those files are not in the archive).

- [ ] **Step 5: Commit**

```bash
git -C . add tools/zettel-cli/src/watch/index.ts tools/zettel-cli/test/watch-verb.test.ts
git -C . commit -m "watch: never wake on archived mentions replayed by the butler"
```

---

### Task 2: 409 floor recovery — drop the cursor instead of looping

**Files:**
- Modify: `tools/zettel-cli/src/watch/index.ts` (`responseError`, `connectButlerEvents` catch path)
- Test: `tools/zettel-cli/test/watch-verb.test.ts`

**Interfaces:**
- Consumes: Task 1's `connectButlerEvents` signature.
- Produces: `responseError` returns `Error & { status?: number }` with `status` set from `res.status`. On a 409 from `/events`, the client clears its cursor state (`cursor = 0; first = true`) so the next attempt omits `since` — which is exactly what the butler's 409 body instructs.

- [ ] **Step 1: Write the failing test**

The stub must vary by call: reject `since` carriers with 409, stream for since-less connects, and record every `/events` URL. Append:

```ts
test("a 409 events-floor rejection drops the cursor instead of looping", async () => {
  const lines: string[] = [];
  const eventUrls: string[] = [];
  const real = globalThis.fetch;
  restoreFetch = () => { globalThis.fetch = real; };
  let call = 0;
  globalThis.fetch = (async (url: string | URL | Request) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    if (href.includes("/roster")) return new Response("[]", { status: 200 });
    if (!href.includes("/events")) return new Response("not found", { status: 404 });
    eventUrls.push(href);
    call += 1;
    if (call === 1) {
      // First connect: deliver one txn event to advance the cursor, then die.
      return new Response(new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(eventFrame("txn", { event: "txn", seq: 7, file: "julian.1.json", mintingSeat: "julian" })));
          c.close();
        },
      }), { status: 200 });
    }
    if (href.includes("since=")) {
      return new Response(JSON.stringify({ error: "events cursor 7 is older than retained event floor 90; reconnect without since to avoid a silent gap" }), { status: 409 });
    }
    return new Response(new ReadableStream({ start(c) { c.close(); } }), { status: 200 });
  }) as typeof fetch;

  w = runWatch(dir, SELF, { butler: "http://butler.test", debounceMs: 10, log: (l) => lines.push(l) });
  await until(() => eventUrls.length >= 3);
  const afterFirst = eventUrls.slice(1);
  assert.ok(afterFirst.some((u) => u.includes("since=7")), "reconnect carried the cursor");
  assert.ok(afterFirst.some((u) => !u.includes("since=")), "409 must force a since-less reconnect");
});
```

Note: the reconnect delay is 1000ms and `until`'s default deadline is 3000ms — enough for connect → 409 → since-less connect. If flaky on CI, raise `until`'s ms to 8000; do not shorten the client's backoff for the test's sake.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --prefix tools/zettel-cli`
Expected: FAIL — every reconnect after the first carries `since=7`; the since-less assertion times out in `until`.

- [ ] **Step 3: Implement**

In `responseError`, attach the status:

```ts
const responseError = async (res: Response): Promise<Error & { status?: number }> => {
  let err: Error & { status?: number };
  try {
    const body = await res.json() as { error?: unknown };
    err = typeof body.error === "string" ? new Error(`HTTP ${res.status}: ${body.error}`) : new Error(`HTTP ${res.status}`);
  } catch {
    err = new Error(`HTTP ${res.status}`);
  }
  err.status = res.status;
  return err;
};
```

In `connectButlerEvents`'s catch:

```ts
      } catch (err) {
        if (!ac.signal.aborted) {
          log(`events unavailable at ${butler}: ${(err as Error).message}`);
          // The butler's 409 says our cursor predates its retained floor (or its seq
          // space entirely). Its own error text is the instruction: reconnect without
          // since. Keeping the cursor here loops on 409 forever — a deaf doorbell.
          if ((err as { status?: number }).status === 409) {
            cursor = 0;
            first = true;
          }
        }
      }
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test --prefix tools/zettel-cli`
Expected: PASS, all watch tests green.

- [ ] **Step 5: Commit**

```bash
git -C . add tools/zettel-cli/src/watch/index.ts tools/zettel-cli/test/watch-verb.test.ts
git -C . commit -m "watch: recover from events-floor 409 by dropping the cursor"
```

---

### Task 3: Butler `hello` frame — epoch + head seq on every /events connect

**Files:**
- Modify: `tools/butler/src/server.ts` (`createButler` state, `handleEvents`, `/events` route)
- Test: `tools/butler/test/butler.test.ts` (append; copy the listen-on-port-0 + AddressInfo pattern from roster.test.ts)

**Interfaces:**
- Consumes: existing `createButler(docDir, opts): Server`.
- Produces: wire frame `event: hello\ndata: {"event":"hello","seq":<head>,"epoch":"<uuid>"}` written FIRST on every `/events` connection, before any replay. `<head>` is the highest seq published so far (`nextEventSeq - 1`), `epoch` is minted once per `createButler` via `randomUUID()`. New `/events` query param `epoch`: when present and ≠ the butler's own, `since` is ignored (tail-only) instead of replaying or 409ing — a cursor from another instance's seq space is meaningless, not an error.

- [ ] **Step 1: Write the failing test**

Append to `tools/butler/test/butler.test.ts` (using that file's existing temp-dir/server setup helpers; the SSE read pattern below is self-contained):

```ts
const readFirstFrame = async (url: string): Promise<{ event: string; data: Record<string, unknown> }> => {
  const res = await fetch(url);
  assert.equal(res.ok, true);
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const end = buf.indexOf("\n\n");
    if (end !== -1) {
      void reader.cancel();
      const frame = buf.slice(0, end);
      const event = frame.split("\n").find((l) => l.startsWith("event: "))!.slice(7).trim();
      const data = JSON.parse(frame.split("\n").find((l) => l.startsWith("data: "))!.slice(6));
      return { event, data };
    }
  }
  assert.fail("no frame before stream end");
};

test("every /events connection opens with a hello frame carrying epoch and head seq", async () => {
  // setup: temp record dir + createButler on port 0, as in this file's other tests
  const a = await readFirstFrame(`${base}/events`);
  assert.equal(a.event, "hello");
  assert.equal(typeof a.data.epoch, "string");
  assert.equal(typeof a.data.seq, "number");
  const b = await readFirstFrame(`${base}/events`);
  assert.equal(b.data.epoch, a.data.epoch); // stable within one instance
});

test("a since cursor from a different epoch is ignored, not replayed and not 409ed", async () => {
  // publish at least one event first (write a txn file into the temp record's txns/ and
  // wait for the sweep), so the retained log is non-empty
  const res = await fetch(`${base}/events?since=0&epoch=not-this-instance`);
  assert.equal(res.status, 200); // 409 would be wrong: a foreign cursor is meaningless, not floored
  // read frames for ~250ms; assert ONLY the hello frame arrived (no replay of the published event)
});
```

(Flesh the second test's frame-collection loop with the same reader pattern as `readFirstFrame`, collecting until a 250ms deadline.)

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --prefix tools/butler`
Expected: FAIL — first frame is a `txn`/`presence` frame or the stream is bare; no `hello`.

- [ ] **Step 3: Implement**

In `createButler`: add `const epoch = randomUUID();` (import from `node:crypto`) beside `nextEventSeq`. In `handleEvents`, immediately after the SSE headers are written and before the replay loop:

```ts
  res.write(`event: hello\ndata: ${JSON.stringify({ event: "hello", seq: nextEventSeqRef() - 1, epoch })}\n\n`);
```

(`handleEvents` is a standalone function today — thread `epoch` and a `nextEventSeqRef: () => number` through its parameters from the route, or inline the handler into `createButler`'s closure if that reads better; follow the file's existing style.)

In the `/events` route, parse `epoch` and neutralize a foreign cursor before the floor check:

```ts
      const clientEpoch = url.searchParams.get("epoch");
      const sinceSeq =
        clientEpoch !== null && clientEpoch !== epoch
          ? null // foreign seq space: meaningless, not an error — tail-only
          : parsedSince !== null && Number.isInteger(parsedSince) && parsedSince >= 0 ? parsedSince : null;
```

(The existing 409 floor check stays, now reachable only for same-epoch cursors.)

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test --prefix tools/butler`
Expected: PASS, including all pre-existing butler tests (the hello frame precedes replay; existing tests that read specific frames may need their first-frame expectations bumped past the hello — if any fail, update them to skip a leading hello frame, which is the honest new contract).

- [ ] **Step 5: Commit**

```bash
git -C . add tools/butler/src/server.ts tools/butler/test/butler.test.ts
git -C . commit -m "butler: open /events with a hello frame (epoch + head seq); ignore foreign-epoch cursors"
```

---

### Task 4: Watch consumes `hello` — cursor baselined, epoch echoed

**Files:**
- Modify: `tools/zettel-cli/src/watch/index.ts` (`ButlerEvent` types, `eventPayload`, `parseFrame` pass-through, `connectButlerEvents`)
- Test: `tools/zettel-cli/test/watch-verb.test.ts`

**Interfaces:**
- Consumes: Task 3's `hello` frame `{event:"hello", seq:number, epoch:string}`; Task 1's guarded loop; Task 2's 409 reset.
- Produces: client behavior — on `hello`: store `epoch`; if it differs from the previously stored epoch (or none was stored), set `cursor = hello.seq`. Reconnects send `since=<cursor>&epoch=<epoch>` once a hello has been seen; never `since` without `epoch`.

- [ ] **Step 1: Write the failing test**

```ts
test("watch baselines its cursor from hello, so a reconnect asks only for the gap", async () => {
  const eventUrls: string[] = [];
  const real = globalThis.fetch;
  restoreFetch = () => { globalThis.fetch = real; };
  let call = 0;
  globalThis.fetch = (async (url: string | URL | Request) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    if (href.includes("/roster")) return new Response("[]", { status: 200 });
    if (!href.includes("/events")) return new Response("not found", { status: 404 });
    eventUrls.push(href);
    call += 1;
    const frames = call === 1
      ? [eventFrame("hello", { event: "hello", seq: 41, epoch: "epoch-A" })] // head is 41; no events delivered
      : [];
    return new Response(new ReadableStream({
      start(c) { for (const f of frames) c.enqueue(new TextEncoder().encode(f)); c.close(); },
    }), { status: 200 });
  }) as typeof fetch;

  w = runWatch(dir, SELF, { butler: "http://butler.test", debounceMs: 10, log: () => {} });
  await until(() => eventUrls.length >= 2);
  assert.ok(eventUrls[1]!.includes("since=41") && eventUrls[1]!.includes("epoch=epoch-A"),
    `second connect must carry since=41&epoch=epoch-A, got ${eventUrls[1]}`);
});

test("an epoch change rebases the cursor instead of applying the dead instance's", async () => {
  const eventUrls: string[] = [];
  const real = globalThis.fetch;
  restoreFetch = () => { globalThis.fetch = real; };
  let call = 0;
  globalThis.fetch = (async (url: string | URL | Request) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    if (href.includes("/roster")) return new Response("[]", { status: 200 });
    if (!href.includes("/events")) return new Response("not found", { status: 404 });
    eventUrls.push(href);
    call += 1;
    const frames = call === 1
      ? [eventFrame("hello", { event: "hello", seq: 900, epoch: "epoch-A" })]
      : call === 2
        ? [eventFrame("hello", { event: "hello", seq: 3, epoch: "epoch-B" })] // restarted butler
        : [];
    return new Response(new ReadableStream({
      start(c) { for (const f of frames) c.enqueue(new TextEncoder().encode(f)); c.close(); },
    }), { status: 200 });
  }) as typeof fetch;

  w = runWatch(dir, SELF, { butler: "http://butler.test", debounceMs: 10, log: () => {} });
  await until(() => eventUrls.length >= 3);
  assert.ok(eventUrls[2]!.includes("since=3") && eventUrls[2]!.includes("epoch=epoch-B"),
    `third connect must carry the NEW instance's baseline, got ${eventUrls[2]}`);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test --prefix tools/zettel-cli`
Expected: FAIL — hello frames are dropped by `eventPayload` (unknown event), so the second connect carries no `since` at all (cursor never advanced) and no `epoch` param exists.

- [ ] **Step 3: Implement**

Add the type and accept it in `eventPayload`:

```ts
interface ButlerHelloEvent {
  readonly event: "hello";
  readonly seq: number;
  readonly epoch: string;
}

type ButlerEvent = ButlerTxnEvent | ButlerMentionEvent | ButlerHelloEvent;

const eventPayload = (event: string, data: string): ButlerEvent | null => {
  if (event !== "txn" && event !== "mention" && event !== "hello") return null;
  try {
    const payload = JSON.parse(data) as Partial<ButlerEvent>;
    if (payload.event !== event) return null;
    if (typeof payload.seq !== "number" || !Number.isInteger(payload.seq)) return null;
    if (event === "hello") {
      return typeof (payload as Partial<ButlerHelloEvent>).epoch === "string" ? payload as ButlerHelloEvent : null;
    }
    if (typeof (payload as Partial<ButlerTxnEvent>).file !== "string") return null;
    const seat = (payload as Partial<ButlerTxnEvent>).mintingSeat;
    if (seat !== null && typeof seat !== "string") return null;
    if (event === "mention") {
      if (typeof (payload as Partial<ButlerMentionEvent>).to !== "string") return null;
      return payload as ButlerMentionEvent;
    }
    return payload as ButlerTxnEvent;
  } catch {
    return null;
  }
};
```

In `connectButlerEvents`, replace the `first` flag with epoch-gated cursor state:

```ts
  let cursor = 0;
  let epoch: string | null = null;

  void (async () => {
    while (!ac.signal.aborted) {
      const params = new URLSearchParams({ as: self });
      if (epoch !== null) {
        params.set("since", String(cursor));
        params.set("epoch", epoch);
      }
```

and in the frame loop, handle hello before the cursor advance:

```ts
            if (event.event === "hello") {
              // A cursor only means anything inside one instance's seq space. New epoch
              // (or first hello ever): adopt the instance's head as the baseline, so the
              // next reconnect replays exactly the gap and nothing older than this watch.
              if (epoch !== event.epoch) {
                epoch = event.epoch;
                cursor = event.seq;
              }
              continue;
            }
            cursor = Math.max(cursor, event.seq);
```

Task 2's 409 branch becomes `cursor = 0; epoch = null;` (drop both — the next connect is since-less and the following hello re-baselines).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test --prefix tools/zettel-cli`
Expected: PASS. The Task 2 test still passes: its stub sends no hello, so no `since` is ever sent after implementation... which breaks that test's `since=7` premise — UPDATE the Task 2 test in the same change: its first-call frames become `[hello(seq:7, epoch:"epoch-A"), txn(seq:7)]` and its 409-matcher keys on `since=`. The test's property (409 → since-less reconnect) is unchanged.

- [ ] **Step 5: Commit**

```bash
git -C . add tools/zettel-cli/src/watch/index.ts tools/zettel-cli/test/watch-verb.test.ts
git -C . commit -m "watch: baseline the events cursor from the butler hello frame, scoped by epoch"
```

---

### Task 5: Integration regression — real butler, real restart, exactly-once wakes

**Files:**
- Create: `tools/zettel-cli/test/watch-butler-restart.test.ts`
- Test: itself

**Interfaces:**
- Consumes: `createButler` from `../../butler/src/server.ts` (same-repo import, runs under tsx like the CLI's other cross-tool imports), `runWatch` from `../src/watch/index.ts`, the `mention` fixture shape from watch-verb.test.ts (copy it in — this file must stand alone).
- Produces: the regression gate for the whole failure class.

- [ ] **Step 1: Write the failing-by-construction test (it must FAIL if any of Tasks 1–4 is reverted)**

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createButler } from "../../butler/src/server.ts";
import { runWatch, type Watcher } from "../src/watch/index.ts";

const SELF = "cc/restart-probe";

const mention = (agent: string, seats: string[], counter = 800): string =>
  JSON.stringify({
    tv: 0, agent, range: "0", seq: 1, meta: { agent, origin: "reply", time: 0 },
    ops: [{ insert: { content: seats.map((seat, i) => ({
      id: { agent, counter: counter + i }, kind: "inline-object", objectType: "mention", props: { seat },
    })) } }],
  });

const until = async (cond: () => boolean, ms = 8000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { if (cond()) return; await new Promise((r) => setTimeout(r, 25)); }
  assert.fail("condition not met in time");
};

const listen = (dir: string, port: number): Promise<{ server: Server; port: number }> =>
  new Promise((resolve) => {
    const server = createButler(dir, { eventSweepMs: 50 });
    server.listen(port, "127.0.0.1", () => resolve({ server, port: (server.address() as AddressInfo).port }));
  });

test("watch survives a butler restart: no wake from the archive, one wake for the fresh mention", async () => {
  const dir = mkdtempSync(join(tmpdir(), "watch-restart-"));
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), '{"markOps":[],"runs":[],"v":1}');
  // The archive: an already-answered mention, on disk before anything starts.
  writeFileSync(join(dir, "txns", "julian.100.json"), mention("julian", [SELF]));

  const first = await listen(dir, 0);
  const butlerUrl = `http://127.0.0.1:${first.port}`;
  const wakes: string[] = [];
  const lines: string[] = [];
  let w: Watcher | null = null;
  try {
    w = runWatch(dir, SELF, {
      butler: butlerUrl, debounceMs: 10, log: (l) => lines.push(l),
      onNext: (wake) => wakes.push(wake.file),
    });
    // Let the watch connect and receive the first hello.
    await until(() => lines.some((l) => l.includes("watching")) || true, 500).catch(() => {});
    await new Promise((r) => setTimeout(r, 200));

    // Restart the butler on the SAME port: new epoch, archive re-seeded from disk.
    await new Promise<void>((resolve) => first.server.close(() => resolve()));
    const second = await listen(dir, first.port);
    try {
      // Fresh mention arrives only now.
      writeFileSync(join(dir, "txns", "julian.200.json"), mention("julian", [SELF], 900));
      await until(() => wakes.length >= 1);
      assert.deepEqual(wakes, ["julian.200.json"]); // exactly the fresh one; never julian.100.json
    } finally {
      await new Promise<void>((resolve) => second.server.close(() => resolve()));
    }
  } finally {
    w?.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Prove the gate can fail for the right reason**

Temporarily revert Task 1's guard (comment out the `seen.has` check) and run:
`npm test --prefix tools/zettel-cli -- --test-name-pattern restart`
Expected: FAIL with `wakes` containing `julian.100.json` (the archive replayed by the restarted butler's sweep→publish? — note: the restarted butler seeds `seenEvents` from disk, so the stale wake in this scenario must come through a replayed cursor path; if the reverted run does NOT fail, tighten the scenario by having the watch's first connection drop before any event, per the live-defect mechanism, instead of weakening the assertion). Restore the guard.

- [ ] **Step 3: Run the full suites**

Run: `npm test --prefix tools/zettel-cli; npm test --prefix tools/butler`
Expected: all PASS.

- [ ] **Step 4: Commit**

```bash
git -C . add tools/zettel-cli/test/watch-butler-restart.test.ts
git -C . commit -m "watch: integration regression for butler-restart stale wakes and deafness"
```

---

## Self-Review Notes

- **Spec coverage:** the three diagnosed defects map to tasks — archive replay → Task 1 (guard) + Tasks 3/4 (protocol), 409 loop → Task 2, cross-restart cursor → Tasks 3/4; Task 5 gates the class. The deafness variant (stale high cursor against a fresh instance) is covered by Task 3's foreign-epoch-ignores-since plus Task 4's rebase test.
- **Known interlock:** Task 4 Step 4 explicitly updates Task 2's test (its stub predates hello frames). This is deliberate sequencing, not an accident — implementers of Task 4 must read that step.
- **Types:** `connectButlerEvents(butler, self, wakeOnAgents, seen, onMention, log)` is introduced in Task 1 and consumed unchanged after; `ButlerHelloEvent {event, seq, epoch}` matches the wire shape Task 3 emits.
- **Out of scope (log, don't do):** butler event-log persistence across restarts; `zettel answer` reporting answered-state back to the butler so replays can be filtered by thread-state rather than file-arrival; both are heavier designs the seen-set rule makes unnecessary today.
