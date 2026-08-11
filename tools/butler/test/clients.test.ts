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
