// A clock arrives from peers, so it is validated where it is read: anything that is not a
// non-negative safe integer reads as 0 everywhere and is never stored (the stamp's key is absent).
import { describe, expect, test } from "vitest";
import {
  apply, clockOf, deserialize, doc, highClock, isDeleted, island, marker, pid, serialize, sumTree, text, validClock, withClock,
  type Doc, type Transaction,
} from "./index.js";

const P = pid("s", 1);
const base = (): Doc => doc(marker(pid("s", 0), "paragraph"), text(P, "h"));
const del = (agent: string, clock: number | undefined): Transaction => ({
  meta: { origin: "t", agent, ...(clock === undefined ? {} : { clock }) },
  ops: [{ op: "splice", deleteIds: [P], livenessId: pid(agent, 1) }],
});
const rev = (agent: string, clock: number | undefined): Transaction => ({
  meta: { origin: "t", agent, ...(clock === undefined ? {} : { clock }) },
  ops: [{ op: "splice", deleteIds: [], reviveIds: [P], livenessId: pid(agent, 2) }],
});
const permutations = <T>(xs: readonly T[]): T[][] =>
  xs.length <= 1 ? [[...xs]] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));

const INVALID = [NaN, -4, 1.5, 2 ** 53, Infinity, -Infinity];

describe("validClock", () => {
  test("a non-negative safe integer passes; anything else reads as 0", () => {
    expect(validClock(0)).toBe(0);
    expect(validClock(3)).toBe(3);
    expect(validClock(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
    for (const bad of [...INVALID, -0.5, "3", null, undefined, {}]) expect(validClock(bad)).toBe(0);
  });
  test("clockOf and withClock go through it", () => {
    for (const bad of INVALID) {
      expect(clockOf({ agent: "a", counter: 1, clock: bad })).toBe(0);
      expect("clock" in withClock(pid("a", 1), bad)).toBe(false);
    }
  });
});

describe("an invalid transaction clock reads as 0 and is never stored", () => {
  test.each(INVALID)("clock %s stores no clock key, serializes, and leaves highClock at 0", (bad) => {
    const b = base();
    expect(highClock(b)).toBe(0);
    const out = apply(b, del("m", bad));
    expect(isDeleted(out, P)).toBe(true);
    const bytes = serialize(out);
    expect(bytes).not.toContain("clock");
    expect(bytes).toBe(serialize(apply(base(), del("m", undefined))));
    expect(highClock(out)).toBe(0);
    expect(highClock(deserialize(bytes))).toBe(0);
  });

  test.each(INVALID)("the liveness outcome is order-independent under a peer clock of %s", (bad) => {
    const txns = [del("m", bad), rev("a", 5), del("z", 3)];
    const outcomes = new Set(permutations(txns).map((order) =>
      serialize(order.reduce((d, t) => apply(d, t), base()))));
    expect(outcomes.size).toBe(1);
  });

  test("a negative clock ties with a clockless stamp instead of ranking below it", () => {
    // Clockless delete by "a" vs a revive by "zz" at clock -4: both read as clock 0, so the name
    // decides and "zz" wins whichever arrives first.
    for (const order of [[del("a", undefined), rev("zz", -4)], [rev("zz", -4), del("a", undefined)]])
      expect(isDeleted(order.reduce((d, t) => apply(d, t), base()), P)).toBe(false);
  });

  test("an invalid clock in island props does not reach highClock", () => {
    const isl = island(pid("i", 1), "cv-unregistered", { by: { agent: "z", counter: 1, clock: NaN }, n: { clock: 2 ** 53 } }, {});
    expect(highClock(doc(marker(pid("p", 0), "paragraph"), isl))).toBe(0);
  });
});

// An inserted ISLAND run keeps the `livenessId` it arrived with (a text run's is dropped), so an
// invalid clock on it would be stored, and Infinity would make `serialize` throw. Both store
// backends place inserted content through `spliceRunsWith`, which normalizes it there.
describe("an inserted island's own livenessId never stores an invalid clock", () => {
  const stores: [string, (d: Doc) => Doc][] = [
    ["arrayStore", (d) => d],
    ["sumTree", (d) => ({ ...d, store: sumTree([...d.store.runs()]) })],
  ];
  for (const [name, backend] of stores) {
    for (const after of ["doc-start", P] as const) {
      for (const bad of [Infinity, NaN, -3, 2 ** 53]) {
        test(`${name}, inserted after ${after === "doc-start" ? "doc-start" : "a run"}, clock ${bad}`, () => {
          const isl = { ...island(pid("p", 3), "cv-unregistered", {}, {}), livenessId: { agent: "p", counter: 9, clock: bad } };
          const out = apply(backend(base()), {
            meta: { origin: "p", agent: "p", clock: 2 },
            ops: [{ op: "splice", deleteIds: [], insert: { after, content: [isl] } }],
          });
          const stored = [...out.store.runs()].find((r) => r.kind === "island")!;
          expect(stored.livenessId).toEqual({ agent: "p", counter: 9 });
          expect("clock" in stored.livenessId!).toBe(false);
          expect(() => serialize(out)).not.toThrow();
        });
      }
      test(`${name}, inserted after ${after === "doc-start" ? "doc-start" : "a run"}: a valid clock is kept`, () => {
        const isl = { ...island(pid("p", 3), "cv-unregistered", {}, {}), livenessId: withClock(pid("p", 9), 6) };
        const out = apply(backend(base()), {
          meta: { origin: "p", agent: "p", clock: 2 },
          ops: [{ op: "splice", deleteIds: [], insert: { after, content: [isl] } }],
        });
        expect([...out.store.runs()].find((r) => r.kind === "island")!.livenessId).toEqual({ agent: "p", counter: 9, clock: 6 });
      });
    }
  }
});
