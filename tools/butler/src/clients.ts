import type { ServerResponse } from "node:http";
import { isMintableSeat } from "../../../packages/collaboration/src/seat-grammar.ts";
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
  /** Only connections that explicitly opted in may share a live seat. */
  readonly shared: Set<ServerResponse>;
  /** When a seat was first seen, so a roster entry keeps its age. Keyed by seat, not connection. */
  readonly since: Map<string, number>;
  /** Seats holding a grace-period place on the roster after their connection ended. Keyed by
   *  seat, not connection -- a park outlives the connection that produced it by definition. */
  readonly parks: Map<string, Park>;
  /** Per-connection "I am leaving on purpose" marks -- see markLeaving for why this is scoped
   *  to the connection AND time-boxed, not a plain seat-keyed flag. */
  readonly leaving: Map<ServerResponse, number>;
  /** Resident CLI seats whose next delivered wake must be acknowledged. The timer is armed by
   *  a wake, never by idle time: an idle doorbell has made no claim about anybody reading it. */
  readonly leases: Map<ServerResponse, AttentionLease>;
}

export const createSeatBook = (): SeatBook => ({
  clients: new Set(),
  seats: new Map(),
  shared: new Set(),
  since: new Map(),
  parks: new Map(),
  leaving: new Map(),
  leases: new Map(),
});

/** Every seat currently in the roster. One place, so no caller invents a second answer. */
export const rosterSeats = (book: SeatBook): readonly string[] =>
  [...new Set([...book.seats.values(), ...book.parks.keys()])];

export interface AttentionLeaseTerms {
  readonly windowMs: number;
  readonly wakeOnAgents: boolean;
  readonly onExpire: (seat: string, file: string, seq: number) => void;
}

interface AttentionLease extends AttentionLeaseTerms {
  readonly seat: string;
  pendingFile: string | null;
  pendingSeq: number | null;
  timer: ReturnType<typeof setTimeout> | null;
}

export const MAX_ATTENTION_LEASE_MS = 300_000;

export const registerClient = (
  book: SeatBook,
  res: ServerResponse,
  seat: string | null,
  idle: IdleWatch,
  lease: AttentionLeaseTerms | null = null,
  shared = false,
): void => {
  // Membership FIRST: this ordering is what makes the subset invariant structural.
  book.clients.add(res);
  if (seat !== null) book.seats.set(res, seat);
  if (seat !== null && shared) book.shared.add(res);
  // A fresh claim is never born leaving -- `res` is a brand-new connection object, so any
  // `leaving` entry under it would have to be a stale one from a PRIOR connection that reused
  // the same object identity, which node never does. Deleting anyway costs nothing and removes
  // the need to reason about whether that can happen.
  book.leaving.delete(res);
  if (seat !== null && lease !== null) {
    book.leases.set(res, { ...lease, seat, pendingFile: null, pendingSeq: null, timer: null });
  }
  idle.reasonsChanged(reasonsToExist(book));
};

/** Arm (or advance) the acknowledgement window after a wake was actually written to this
 *  resident connection. Agent-minted wakes suppressed by the client never arm it. */
export const noteWakeDelivered = (
  book: SeatBook,
  res: ServerResponse,
  wake: { readonly seq: number; readonly file: string; readonly to: string; readonly mintingSeat: string | null },
): void => {
  const lease = book.leases.get(res);
  if (lease === undefined || wake.to !== lease.seat || wake.mintingSeat === lease.seat) return;
  if (
    !lease.wakeOnAgents &&
    wake.mintingSeat !== null &&
    wake.mintingSeat.includes("/") &&
    isMintableSeat(wake.mintingSeat)
  ) return;
  if (lease.pendingSeq !== null && wake.seq <= lease.pendingSeq) return;
  if (lease.timer !== null) clearTimeout(lease.timer);
  lease.pendingFile = wake.file;
  lease.pendingSeq = wake.seq;
  lease.timer = setTimeout(() => {
    const current = book.leases.get(res);
    if (current !== lease || current.pendingFile === null || current.pendingSeq === null) return;
    // Expiry removes the CLAIM before ending the stream. Its close handler therefore cannot
    // turn this into a park: a watcher that nobody acknowledged must not remain green by grace.
    book.seats.delete(res);
    if (!rosterSeats(book).includes(current.seat)) book.since.delete(current.seat);
    book.leases.delete(res);
    current.onExpire(current.seat, current.pendingFile, current.pendingSeq);
  }, lease.windowMs);
  lease.timer.unref?.();
};

export type LeaseAck = "acknowledged" | "idle" | "behind" | "absent";

/** A session acted on a wake. Match the lease's own outstanding file rather than looking it up
 *  in the bounded replay log: a busy import must not evict a wake whose lease is still live.
 *  Acknowledging an older item never hides a newer outstanding wake. */
export const acknowledgeLease = (book: SeatBook, seat: string, file: string): LeaseAck => {
  for (const [res, held] of book.seats) {
    if (held !== seat) continue;
    const lease = book.leases.get(res);
    if (lease === undefined) return "absent";
    if (lease.pendingSeq === null) return "idle";
    if (file !== lease.pendingFile) return "behind";
    if (lease.timer !== null) clearTimeout(lease.timer);
    lease.timer = null;
    lease.pendingFile = null;
    lease.pendingSeq = null;
    return "acknowledged";
  }
  return "absent";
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
  const lease = book.leases.get(res);
  if (lease?.timer !== null && lease?.timer !== undefined) clearTimeout(lease.timer);
  book.leases.delete(res);
  const leavingUntil = book.leaving.get(res);
  const leaving = leavingUntil !== undefined && now <= leavingUntil;
  book.leaving.delete(res);
  book.clients.delete(res);
  book.seats.delete(res);
  book.shared.delete(res);
  if (seat !== undefined && [...book.seats.values()].includes(seat)) {
    idle.reasonsChanged(reasonsToExist(book));
    return seat;
  }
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
