import { expect, test } from "vitest";
import { twoSeatInterleaving, shuffleArrivals } from "./concurrency-fixture.js";

test("the fixture produces two seats' transactions from one base", () => {
  const { base, arrivals } = twoSeatInterleaving({ steps: 10, coincident: true, seed: 1 });
  expect(base).toBeDefined();
  expect(arrivals).toHaveLength(10);
  expect(new Set(arrivals.map((a) => a.order.agent))).toEqual(new Set(["seat-a", "seat-b"]));
});

test("shuffleArrivals preserves each seat's own order (a causal delivery)", () => {
  const { arrivals } = twoSeatInterleaving({ steps: 20, coincident: true, seed: 2 });
  const seatOrder = (xs: readonly { order: { agent: string; counter: number } }[], seat: string) =>
    xs.filter((x) => x.order.agent === seat).map((x) => x.order.counter);
  for (let seed = 0; seed < 5; seed++) {
    const shuffled = shuffleArrivals(arrivals, seed);
    expect(shuffled).toHaveLength(arrivals.length);
    for (const seat of ["seat-a", "seat-b"])
      expect(seatOrder(shuffled, seat), `seed ${seed} broke ${seat}'s causal order`)
        .toEqual(seatOrder(arrivals, seat));
  }
});
