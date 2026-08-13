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
  /** Seats holding a grace-period place on the roster after their connection ended. Keyed by
   *  seat, not connection -- a park outlives the connection that produced it by definition. */
  readonly parks: Map<string, Park>;
  /** Per-connection "I am leaving on purpose" marks -- see markLeaving for why this is scoped
   *  to the connection AND time-boxed, not a plain seat-keyed flag. */
  readonly leaving: Map<ServerResponse, number>;
}

export const createSeatBook = (): SeatBook => ({
  clients: new Set(),
  seats: new Map(),
  since: new Map(),
  parks: new Map(),
  leaving: new Map(),
});

/** Every seat currently in the roster. One place, so no caller invents a second answer. */
export const rosterSeats = (book: SeatBook): readonly string[] =>
  [...new Set([...book.seats.values(), ...book.parks.keys()])];

export const registerClient = (book: SeatBook, res: ServerResponse, seat: string | null, idle: IdleWatch): void => {
  // Membership FIRST: this ordering is what makes the subset invariant structural.
  book.clients.add(res);
  if (seat !== null) book.seats.set(res, seat);
  // A fresh claim is never born leaving -- `res` is a brand-new connection object, so any
  // `leaving` entry under it would have to be a stale one from a PRIOR connection that reused
  // the same object identity, which node never does. Deleting anyway costs nothing and removes
  // the need to reason about whether that can happen.
  book.leaving.delete(res);
  idle.reasonsChanged(reasonsToExist(book));
};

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

/** The terms of an ordinary, non-parking disconnect -- the whole of Task 2's production
 *  behaviour. `endConnection` is THE ONE EXIT for any connection; passing these terms is how a
 *  caller says "drop the seat immediately," rather than reaching for a second function that
 *  skips parking altogether and could be got wrong that way. */
export const NO_GRACE: ParkTerms = { graceMs: 0, watermark: 0, onExpire: () => {} };

export const reasonsToExist = (book: SeatBook): number => book.clients.size + book.parks.size;

/** The seat is leaving on purpose. Idempotent; expires any standing park immediately.
 *
 *  Scoped to the CONNECTION (`res`), not the seat, and time-boxed by RELEASE_MARK_TTL_MS.
 *  Scoping alone is not enough: a mark set now would still be sitting there an hour later when
 *  the SAME connection is genuinely severed later on -- the exact case parks exist for -- and
 *  would silently convert that severance into a release. The TTL is what keeps a stale mark
 *  from outliving the moment it was true for. */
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
): string | undefined => {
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
  return seat;
};

/** A returning claim takes the park back. Returns the watermark, or null if there was no park. */
export const adoptPark = (book: SeatBook, seat: string): number | null => {
  const park = book.parks.get(seat);
  if (park === undefined) return null;
  clearTimeout(park.timer);
  book.parks.delete(seat);
  return park.watermark;
};
