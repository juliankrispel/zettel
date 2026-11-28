// The two-seat concurrency fixture. Built for the Store's concurrency gates, and deliberately
// general enough that the Duel slice EXTENDS it rather than birthing its own: Duel's gates stop
// needing equivalence machinery once the editor derives from the Store, so what it needs from
// here is scripted interleavings, not a second harness.
import { apply, doc, marker, pid, spliceAt, text, tx, type Doc, type Transaction } from "@zettel/model";
import { counterAbove } from "./arbitraries.js";

export interface OrderKey { readonly seq: number; readonly peer: string; readonly counter: number }
export interface Arrival { readonly txn: Transaction; readonly order: OrderKey; readonly consumed: number }

// mulberry32, same deterministic PRNG the store-oracle differential uses -- any failure
// reproduces from its seed, and no Math.random ever enters a gate.
const rng = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const SEATS = ["seat-a", "seat-b"] as const;
const CHARS = "abcXYZ.";

export const fixtureBase = (): Doc =>
  doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "the quick brown fox"));

// `base` added 2026-08-04 by `peer/fallback-observability`, EXTENDING this fixture rather than
// birthing a second one -- which is what the header above asks of any second consumer, and what
// `op-corpus.ts`'s `two-seat-duel` member needed to stop being `pending`. It is optional and
// defaults to `fixtureBase()`, so both existing callers (`concurrency-fixture.test.ts`,
// `order-free.test.ts`) are untouched in behaviour as well as in source.
//
// WHY A SECOND CONSUMER NEEDS IT. The op corpus's contract is `steps: (d: Doc) => readonly Doc[]`
// -- every gate primes on ITS OWN fixture doc and then drives the member's generations against it.
// Arrivals anchored to `fixtureBase()`'s position ids would be unresolvable in the gate's doc, and
// `spliceRuns` (`packages/model/src/ops.ts`) DROPS insert content on an unresolvable `after`
// rather than throwing -- so the member would apply nothing at all. MEASURED, by undoing this
// threading: generation 1 comes back byte-identical to the input and no seat content lands
// anywhere in the final doc. Threading the base through is what makes the arrivals anchor in the
// doc the gate actually primed on. `op-corpus.test.ts` pins the consequence directly.
export const twoSeatInterleaving = (
  opts: { steps: number; coincident: boolean; seed: number; base?: Doc },
): { base: Doc; arrivals: Arrival[] } => {
  const rand = rng(opts.seed);
  const base = opts.base ?? fixtureBase();
  const arrivals: Arrival[] = [];
  // Each seat edits against ITS OWN view (base plus only its own prior edits) -- that is what
  // makes these genuinely concurrent rather than sequential.
  const seatDoc: Record<string, Doc> = { "seat-a": base, "seat-b": base };
  // Each seat's ids start above everything in the base it has seen, as a real allocator's would.
  const start = counterAbove(base);
  const counter: Record<string, number> = { "seat-a": start, "seat-b": start };

  for (let i = 0; i < opts.steps; i++) {
    const seat = SEATS[Math.floor(rand() * SEATS.length)]!;
    // coincident: both seats aim at the SAME offset -- the shape that produced "heBAllo" vs
    // "heABllo". Otherwise spread them, which must stay order-free either way.
    const at = opts.coincident ? 3 : 1 + Math.floor(rand() * 8);
    const c = counter[seat]!;
    const t = tx(
      { origin: seat, peer: seat },
      spliceAt(seatDoc[seat]!, at, 0, [text(pid(seat, c), CHARS[Math.floor(rand() * CHARS.length)]!)]),
    );
    seatDoc[seat] = apply(seatDoc[seat]!, t);
    counter[seat] = c + 1;
    arrivals.push({ txn: t, order: { seq: i + 1, peer: seat, counter: c }, consumed: c });
  }
  return { base, arrivals };
};

// A causal delivery permutation: each seat's own transactions keep their relative order,
// cross-seat interleaving is free. Merges the two per-seat queues by coin flip.
export const shuffleArrivals = (arrivals: readonly Arrival[], seed: number): Arrival[] => {
  const rand = rng(seed);
  const queues = new Map<string, Arrival[]>();
  for (const a of arrivals) {
    const q = queues.get(a.order.peer) ?? [];
    q.push(a);
    queues.set(a.order.peer, q);
  }
  const out: Arrival[] = [];
  while (out.length < arrivals.length) {
    const live = [...queues.values()].filter((q) => q.length > 0);
    out.push(live[Math.floor(rand() * live.length)]!.shift()!);
  }
  return out;
};
