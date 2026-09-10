import { test } from "node:test";
import assert from "node:assert/strict";
import type { ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import {
  createSeatBook,
  registerClient,
  endConnection,
  adoptPark,
  markLeaving,
  rosterSeats,
  NO_GRACE,
  type SeatBook,
} from "../src/clients.ts";
import { idleWatch, type IdleWatch } from "../src/idle.ts";

// THE INVARIANT: every seat in the roster belongs to a connection in the client set.
//
// It matters because idle-exit is defined as "no connected clients" and DOES NOT carry a
// second "and the roster is empty" clause -- the spec removed that clause as redundant rather
// than keeping it as a safety net. Redundant is a property of the code, not of the universe:
// if a later presence path ever seats an entry without adding a client, a resident agent
// becomes invisible to the idle check and gets reaped mid-doorbell. This test is the tripwire
// that fires the moment that becomes possible.

// Memoized by id: `res(1)` called twice must hand back the SAME object, not two lookalikes --
// several gates below (e.g. "graceMs of 0 drops the seat outright") name a connection by number
// at registerClient and again at endConnection, the same way a real caller holds one `res`
// across a connection's lifetime. Without memoizing, the second call mints an unrelated object
// that was never a key in `book.seats`, and endConnection silently no-ops on it.
const resById = new Map<number, ServerResponse>();
const res = (n: number): ServerResponse => {
  let r = resById.get(n);
  if (r === undefined) {
    r = ({ id: n }) as unknown as ServerResponse;
    resById.set(n, r);
  }
  return r;
};
const OFF = idleWatch(undefined);

const seatsSubsetOfClients = (book: SeatBook): boolean =>
  [...book.seats.keys()].every((r) => book.clients.has(r));

// A recording stand-in for IdleWatch: `reasonsChanged` appends every count it receives, in
// order, so a test can assert the exact sequence rather than merely "was called."
const recordingIdleWatch = (): { readonly idle: IdleWatch; readonly calls: number[] } => {
  const calls: number[] = [];
  const idle: IdleWatch = {
    ready: () => {},
    reasonsChanged: (count: number) => { calls.push(count); },
    stop: () => {},
    armed: () => false,
  };
  return { idle, calls };
};

test("a seated client is in the client set, and the roster is never larger than it", () => {
  const book = createSeatBook();
  registerClient(book, res(1), "cc/one", OFF);
  registerClient(book, res(2), null, OFF); // anonymous observer: client, no seat
  assert.equal(book.clients.size, 2);
  assert.equal(book.seats.size, 1);
  assert.ok(seatsSubsetOfClients(book), "seats must be a subset of clients");
  assert.deepEqual(rosterSeats(book), ["cc/one"]);
});

test("the invariant holds across an arbitrary register/unregister sequence", () => {
  const book = createSeatBook();
  const handles = [res(1), res(2), res(3), res(4)];

  const script: readonly (readonly [number, string | null])[] = [
    [0, "cc/a"], [1, null], [2, "cc/b"], [3, "cc/c"],
  ];
  for (const [i, seat] of script) {
    registerClient(book, handles[i]!, seat, OFF);
    assert.ok(seatsSubsetOfClients(book), `subset broken after registering ${i}`);
  }
  for (const i of [2, 0, 3, 1]) {
    endConnection(book, handles[i]!, OFF, NO_GRACE);
    assert.ok(seatsSubsetOfClients(book), `subset broken after unregistering ${i}`);
  }
  assert.equal(book.clients.size, 0);
  assert.equal(book.seats.size, 0);
});

test("endConnection returns the seat it removed, and undefined for an anonymous client", () => {
  const book = createSeatBook();
  const named = res(1);
  const anon = res(2);
  registerClient(book, named, "cc/named", OFF);
  registerClient(book, anon, null, OFF);

  assert.equal(endConnection(book, named, OFF, NO_GRACE), "cc/named");
  assert.equal(endConnection(book, anon, OFF, NO_GRACE), undefined);
});

test("idle.reasonsChanged is notified with the live count on every membership change, in order", () => {
  // This is the module's SECOND load-bearing property, alongside seats-subset-of-clients: the
  // idle countdown must be re-evaluated on every add and every remove, with the exact live
  // count -- not merely "called at least once." A wrong-but-nonzero count is the failure mode
  // that would let a butler with two live readers believe it has one and arm a countdown early;
  // only asserting the full sequence (not just the final value) catches that, because the final
  // value in this script is 0 either way.
  const book = createSeatBook();
  const { idle, calls } = recordingIdleWatch();
  const handles = [res(1), res(2), res(3)];

  registerClient(book, handles[0]!, "cc/a", idle);
  registerClient(book, handles[1]!, null, idle);
  registerClient(book, handles[2]!, "cc/c", idle);

  endConnection(book, handles[2]!, idle, NO_GRACE);
  endConnection(book, handles[1]!, idle, NO_GRACE);
  endConnection(book, handles[0]!, idle, NO_GRACE);

  assert.deepEqual(
    calls,
    [1, 2, 3, 2, 1, 0],
    "idle.reasonsChanged must fire with the exact live count on every membership change -- " +
      "a dropped or miscounted notification here means the countdown either arms on a still-" +
      "occupied butler or never arms on a truly idle one, and the final 0 is the exact " +
      "condition the countdown is defined to arm on",
  );
});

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

test("a leaving mark belongs to one connection, not to the seat", () => {
  // Every gate above marks, ends, and (re)registers at most one connection per seat per book --
  // so a `leaving` map keyed by seat name, instead of by the connection that actually said
  // goodbye, would satisfy every one of them. This is the test that would not: it marks A,
  // severs A (an ordinary release -- already covered above), then reconnects the SAME SEAT on
  // a fresh connection B that never said anything, and requires B's own severance to park.
  const book = createSeatBook();
  const connA = res(101);
  registerClient(book, connA, "cc/a", OFF);
  markLeaving(book, "cc/a", 1_000);
  // A's own severance consumes its mark -- an ordinary release, already covered elsewhere.
  endConnection(book, connA, OFF, { graceMs: 50_000, watermark: 1, onExpire: () => {} }, 1_000);
  assert.deepEqual(rosterSeats(book), [], "A's marked severance is an ordinary release");

  // The SAME SEAT reconnects on a FRESH connection -- B never said it was leaving.
  const connB = res(102);
  registerClient(book, connB, "cc/a", OFF);

  // B is severed normally, well inside A's mark's TTL window. If `leaving` were keyed by the
  // seat string rather than by the connection that said it, A's mark would still be sitting
  // there (nothing about B's registration or severance touches a seat-keyed entry) and would
  // wrongly suppress B's park.
  endConnection(book, connB, OFF, { graceMs: 50_000, watermark: 2, onExpire: () => {} }, 1_200);
  assert.deepEqual(
    rosterSeats(book),
    ["cc/a"],
    "B's severance must park -- A's goodbye was not B's to inherit",
  );
});

test("idle counts reasons to exist: clients plus parks, on every change", () => {
  const book = createSeatBook();
  const { idle, calls } = recordingIdleWatch();   // records reasonsChanged
  registerClient(book, res(1), "cc/a", idle);     // 1 client, 0 parks
  endConnection(book, res(1), idle, { graceMs: 50_000, watermark: 1, onExpire: () => {} }); // 0 clients, 1 park
  assert.deepEqual(calls, [1, 1], "a parked seat is still a reason to exist");
});

test("only the last shared connection parks the seat and preserves its age", () => {
  const book = createSeatBook();
  const { idle, calls } = recordingIdleWatch();
  registerClient(book, res(301), "julian", idle);
  registerClient(book, res(302), "julian", idle);
  book.since.set("julian", 123);
  const terms = { graceMs: 50_000, watermark: 8, onExpire: () => {} };
  endConnection(book, res(301), idle, terms);
  assert.equal(book.parks.size, 0, "another tab still holds the seat");
  assert.equal(book.since.get("julian"), 123);
  assert.deepEqual(rosterSeats(book), ["julian"]);
  endConnection(book, res(302), idle, terms);
  assert.equal(book.parks.size, 1);
  assert.deepEqual(calls, [1, 2, 1, 1]);
  adoptPark(book, "julian");
});

test("closing one shared connection without grace keeps the surviving seat's age", () => {
  const book = createSeatBook();
  registerClient(book, res(401), "julian", OFF);
  registerClient(book, res(402), "julian", OFF);
  book.since.set("julian", 123);
  endConnection(book, res(401), OFF, NO_GRACE);
  assert.equal(book.since.get("julian"), 123);
  assert.deepEqual(rosterSeats(book), ["julian"]);
  endConnection(book, res(402), OFF, NO_GRACE);
  assert.deepEqual(rosterSeats(book), []);
});
