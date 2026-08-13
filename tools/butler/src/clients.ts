import type { ServerResponse } from "node:http";
import type { IdleWatch } from "./idle.ts";

// SeatBook is THE ONE PLACE the client set and the seat roster change together -- for callers
// that go through it.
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
// `book` bundles the roster's state into one value so a later field (grace-period expiry, say)
// is one more property on this object rather than one more positional parameter threaded
// through every signature that touches the roster -- but it does not encapsulate the
// collections behind methods: `book.clients` and `book.seats` are still exposed, still held by
// reference, and a caller holding that same reference (today, tools/butler/src/server.ts) can
// still `.add` / `.set` / `.delete` directly and skip both the ordering and the idle
// notification. Such a bypass fails SILENTLY: nothing here throws or asserts, because there is
// nothing here to consult -- the guarantee only covers code that calls these functions, not the
// collections themselves. Making it structural would mean encapsulating the collections behind
// this registry so no caller ever holds a raw reference; that is deliberately not done in this
// file. See docs/superpowers/specs/2026-08-11-butler-idle-exit-design.md Pin 1 for why the
// roster clause is pinned rather than carried.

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
  // Membership FIRST: this ordering is what makes the subset invariant structural.
  book.clients.add(res);
  if (seat !== null) book.seats.set(res, seat);
  idle.clientsChanged(book.clients.size);
};

/** Removes the connection from both collections; returns the seat it held, if it held one. */
export const unregisterClient = (book: SeatBook, res: ServerResponse, idle: IdleWatch): string | undefined => {
  const seat = book.seats.get(res);
  book.clients.delete(res);
  book.seats.delete(res);
  idle.clientsChanged(book.clients.size);
  return seat;
};
