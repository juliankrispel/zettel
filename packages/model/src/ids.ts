export type PeerId = string;
/** The identity of one position (a block, a character, an island), stable across edits and peers.
 *  A host names blocks and points by it, and compares two with `pidEquals`, never `===`. */
export interface PositionId {
  /** The peer that made the position. */
  readonly peer: PeerId;
  /** Its number among that peer's ids. */
  readonly counter: number;
}

export const pid = (peer: PeerId, counter: number): PositionId => ({ peer, counter });

/** Whether `a` and `b` name the same position: same peer, same counter. A stamp's clock is not
 *  compared. */
export const pidEquals = (a: PositionId, b: PositionId): boolean =>
  a.peer === b.peer && a.counter === b.counter;

export const pidCompare = (a: PositionId, b: PositionId): number =>
  a.peer < b.peer ? -1 : a.peer > b.peer ? 1 : a.counter - b.counter;

// Counter first, then peer. Allocators mint above every counter they have seen, so a higher
// rank is never causally before a lower one; this orders concurrent inserts at one anchor.
export const rankCompare = (a: PositionId, b: PositionId): number =>
  a.counter - b.counter || (a.peer < b.peer ? -1 : a.peer > b.peer ? 1 : 0);

// A clock of 0 is the same as no clock, so the key is omitted rather than written as 0.
/** A position id carrying a Lamport clock, which names a change: the clock decides which of two
 *  concurrent changes wins before the writer's name does. Identity (`pidEquals`) ignores it. */
export type Stamp = PositionId & { readonly clock?: number };

// A clock arrives from peers, so every read of one goes through here: a clock is a non-negative
// safe integer, and anything else (negative, fractional, NaN, infinite, beyond 2^53 - 1, not a
// number) reads as 0. `clockOf`, `withClock` and `apply`'s read of `meta.clock` all use it, so an
// invalid clock ranks as no clock everywhere, and a stamp written through `withClock` never
// stores one.
// The highest clock there is: the largest safe integer. At this ceiling editor-core's txn-loop
// stamps its writes WITH it, so they tie on clock and the writer's name decides (`nextClock`).
export const MAX_CLOCK = Number.MAX_SAFE_INTEGER;

export const validClock = (n: unknown): number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : 0;

export const clockOf = (s: Stamp | undefined): number => validClock(s?.clock);

// AUTHORITATIVE: the result's clock is exactly `validClock(clock)`, whatever clock `id` itself
// carried. Ids arrive from peers, so a `clock` that rode in on one (a clockless transaction whose
// change id says `clock: 50`, or JSON `1e999` read as Infinity) is replaced, never kept: kept, it
// would put a stored stamp above the high-water mark `apply` carries, and Infinity would make
// `serialize` throw. At clock 0 the result has NO `clock` key; it is `id` itself only when `id`
// already has none (no allocation, byte-stable). Every other field of `id` is kept.
export const withClock = <T extends PositionId>(id: T, clock: number | undefined): T & Stamp => {
  const valid = validClock(clock);
  if (valid !== 0) return { ...id, clock: valid };
  if (!("clock" in id)) return id;
  const { clock: _dropped, ...bare } = id as T & { clock?: unknown };
  return bare as T & Stamp;
};

/** Orders two stamps as a race between their changes is decided: by clock (an invalid or absent
 *  clock reads as 0), then by peer name, then counter. Negative when `a` loses to `b`. */
export const stampCompare = (a: Stamp, b: Stamp): number =>
  clockOf(a) - clockOf(b) || pidCompare(a, b);

export const stampEquals = (a: Stamp | undefined, b: Stamp | undefined): boolean =>
  a === undefined || b === undefined
    ? a === b
    : pidEquals(a, b) && clockOf(a) === clockOf(b);

/** Mints the position ids of one peer, `peer`. */
export interface Allocator {
  /** The peer whose ids it mints. */
  readonly peer: PeerId;
  /** `n` new ids of `peer`. */
  alloc(n: number): PositionId[];
  /** Moves this allocator past `id`, of any peer, minting nothing: every id `alloc` makes after
   *  it has a higher counter. A host calls it with the ids it receives from other peers. */
  observe(id: PositionId): void;
}

// THE COUNTER CEILING. A counter is a safe integer, so the largest one an allocator can hand out
// is `MAX_COUNTER`; stepping past it is not representable (`next++` sticks at 2^53 and mints the
// same id forever). An allocator therefore EXHAUSTS instead: it is exhausted once it has observed
// an id at or past `MAX_COUNTER` (a range tail included, an overflowing one too),
// or once an `alloc(n)` could not hand out n counters all at or below it. Exhausted, every
// `alloc` THROWS `noIdsLeft` and hands out nothing (never a partial batch); observation never
// throws. A missing id is refused, never substituted: IGNORING a too-large id is no fix, because
// its neighbours stay reachable and the allocator would silently re-mint live or claimed ids.
//
// The consequence, stated plainly: a transaction carrying an id with the maximum counter
// exhausts every allocator that sees it, and those peers can no longer write. This is a
// documented limit (ids are not authenticated).
export const MAX_COUNTER = Number.MAX_SAFE_INTEGER;
// `next` of an exhausted allocator: one past the ceiling (2^53, exactly representable).
const EXHAUSTED_COUNTER = MAX_COUNTER + 1;
const noIdsLeft = (peer: PeerId): Error => new Error(`allocator: peer ${peer} has no ids left`);

// How an allocator reads a counter that arrived from a peer: a non-negative integer, with any
// value at or past the ceiling (2^53, 1e300, Infinity) read AS the ceiling, so it exhausts.
// Malformed counters (negative, fractional, NaN, not a number) are not ids: `undefined`.
export const readCounter = (c: unknown): number | undefined => {
  if (typeof c !== "number" || Number.isNaN(c) || c < 0) return undefined;
  if (c >= MAX_COUNTER) return MAX_COUNTER;
  return Number.isInteger(c) ? c : undefined;
};

// Whether `alloc(n)` from `next` must refuse: already exhausted, or the batch would cross the
// ceiling. `n - 1` first, so the sum cannot round back under it.
const allocRefused = (next: number, n: number): boolean =>
  next > MAX_COUNTER || next + (n - 1) > MAX_COUNTER;

export const createAllocator = (peer: PeerId, start = 0): Allocator => {
  let next = start;
  return {
    peer,
    alloc: (n) => {
      if (allocRefused(next, n)) { next = EXHAUSTED_COUNTER; throw noIdsLeft(peer); }
      return Array.from({ length: n }, () => pid(peer, next++));
    },
    observe: (id) => {
      const c = readCounter(id.counter);
      if (c !== undefined && c >= next) next = c + 1;
    },
  };
};

// Ambient globals for TextEncoder/TextDecoder/btoa/atob: this package targets
// "ES2022" lib only (no "DOM", no Node @types) so it stays environment-agnostic
// (browser + Node both provide these as globals; we must not assume either's
// full ambient lib, and must NOT use Node's `Buffer`).
declare const TextEncoder: new () => { encode(input: string): Uint8Array };
declare const TextDecoder: new () => { decode(input: Uint8Array): string };
declare function btoa(data: string): string;
declare function atob(data: string): string;

// URL-safe, CANONICAL serialization of a PositionId. Format:
// `${counter}.${base64urlUnpadded(utf8(peer))}`. Canonical so token
// string-equality === id equality (tokens are map keys: backlink indexes,
// anchor caches). Digit-start identifies this format; non-digit-start tokens
// are reserved for future formats (version dispatch, no prefix today).
// Memoized because serializePositionId is on the keypress path: resolving marks
// over a large document serializes tens of thousands of ids drawn from a handful of
// peers (see ids.test.ts). Keys are peer strings the caller's document already
// holds -- every PositionId carries one -- so the map is bounded by data already
// resident, never by call count. Only the encode is cached: serializePositionId's
// validation still runs per call, so rejection behaviour is unchanged.
const base64UrlCache = new Map<string, string>();
const toBase64Url = (s: string): string => {
  const hit = base64UrlCache.get(s);
  if (hit !== undefined) return hit;
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  const CHUNK = 0x8000; // chunk fromCharCode to avoid arg-count limits on large peers
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  const token = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  base64UrlCache.set(s, token);
  return token;
};
const fromBase64Url = (t: string): string => {
  const b64 = t.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  // atob throws a DOMException (not `instanceof Error` in browsers) on malformed input
  // (e.g. a base64url segment of length ≡ 1 mod 4). Re-throw as a clean Error so callers
  // filtering on `instanceof Error` per the "catch the thrown error" contract don't
  // miss this failure mode.
  let bin: string;
  try { bin = atob(padded); } catch { throw new Error("parsePositionId: invalid base64url encoding"); }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
};

// Detects unpaired UTF-16 surrogates (a non-well-formed string). TextEncoder.encode
// silently maps every lone surrogate to the U+FFFD replacement bytes (ef bf bd), so
// e.g. "\uD800", "\uDC00", "\uDFFF" would all encode identically -- a silent token
// collision that breaks the token<->id canonicality contract. Reject rather
// than let that collapse happen. A manual scan is used instead of the newer
// String.prototype.isWellFormed, which isn't guaranteed available on all targets.
const hasLoneSurrogate = (s: string): boolean => {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) { // high surrogate: must be followed by a low
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i++; // valid pair -- skip the low half
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true; // low surrogate not preceded by a high
    }
  }
  return false;
};

export const serializePositionId = (id: PositionId): string => {
  if (id.peer.length === 0) throw new Error("serializePositionId: empty peer id is invalid");
  if (!Number.isInteger(id.counter) || id.counter < 0 || id.counter > Number.MAX_SAFE_INTEGER) throw new Error(`serializePositionId: counter must be a non-negative safe integer, got ${id.counter}`);
  if (hasLoneSurrogate(id.peer)) throw new Error("serializePositionId: peer id must be well-formed Unicode (no unpaired surrogates)");
  return `${id.counter}.${toBase64Url(id.peer)}`; // String(counter) is canonical decimal (no leading zeros)
};

export const parsePositionId = (token: string): PositionId => {
  if (!/^[0-9]/.test(token)) throw new Error(`parsePositionId: non-digit-start token is a reserved/unknown format: ${JSON.stringify(token)}`);
  const dot = token.indexOf("."); // split on the FIRST dot; base64url never contains "."
  if (dot === -1) throw new Error(`parsePositionId: missing separator in ${JSON.stringify(token)}`);
  const counterStr = token.slice(0, dot);
  const peerB64 = token.slice(dot + 1);
  if (!/^(0|[1-9][0-9]*)$/.test(counterStr)) throw new Error(`parsePositionId: non-canonical counter ${JSON.stringify(counterStr)}`);
  // Shape alone isn't enough: Number(counterStr) rounds lossily above 2^53-1, so e.g.
  // "9007199254740992" and "9007199254740993" would both parse to the same counter --
  // a collision that breaks token<->id canonicality, mirroring the
  // toBase64Url(peer) !== peerB64 re-encode check below for the peer segment. The
  // round-trip check alone is NOT sufficient: 2^53 itself (9007199254740992) is evenly
  // representable as a double, so it round-trips through String(Number(_)) despite being
  // > MAX_SAFE_INTEGER -- parsing it would then hand back a counter that
  // serializePositionId's own MAX_SAFE_INTEGER bound refuses to re-emit, breaking
  // serialize(parse(t)) === t for that token. The explicit magnitude check closes that gap.
  const counterNum = Number(counterStr);
  if (String(counterNum) !== counterStr || counterNum > Number.MAX_SAFE_INTEGER) throw new Error(`parsePositionId: counter out of safe-integer range: ${counterStr}`);
  if (peerB64.length === 0) throw new Error("parsePositionId: empty peer segment");
  if (!/^[A-Za-z0-9_-]+$/.test(peerB64)) throw new Error(`parsePositionId: invalid base64url in peer segment`);
  const peer = fromBase64Url(peerB64);
  if (peer.length === 0) throw new Error("parsePositionId: empty peer id is invalid");
  if (toBase64Url(peer) !== peerB64) throw new Error("parsePositionId: non-canonical base64url (padding/encoding)");
  return { peer, counter: counterNum };
};
