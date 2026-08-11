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
