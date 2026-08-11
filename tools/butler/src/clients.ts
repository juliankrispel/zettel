import type { ServerResponse } from "node:http";
import type { IdleWatch } from "./idle.ts";

// THE ONE PLACE the client set and the seat roster change together -- for callers that go
// through it.
//
// Two facts depend on that being one place rather than two. First, `seats ⊆ clients`: idle-exit
// asks only "is anyone connected", and it is allowed to ask only that because a seat cannot
// exist without a connection. Second, the idle countdown: it must be re-evaluated on EVERY
// membership change, and a notification you have to remember at each call site is a
// notification that eventually gets forgotten at one of them.
//
// Inside these two functions the ordering is airtight: membership is added before the seat, so
// a call that goes through registerClient cannot produce a seat without a client. That is what
// tools/butler/test/clients.test.ts pins.
//
// But `clients` and `seats` are passed in by reference, not owned here -- this file does not
// encapsulate them. A caller holding those same references (today, tools/butler/src/server.ts)
// can still `.add` / `.set` / `.delete` directly and skip both the ordering and the idle
// notification. Such a bypass fails SILENTLY: nothing here throws or asserts, because there is
// nothing here to consult -- the guarantee only covers code that calls these functions, not the
// collections themselves. Making it structural would mean encapsulating `clients`/`seats`
// behind this registry so no caller ever holds a raw reference; that is deliberately not done
// in this file. See docs/superpowers/specs/2026-08-11-butler-idle-exit-design.md Pin 1 for why
// the roster clause is pinned rather than carried.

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
