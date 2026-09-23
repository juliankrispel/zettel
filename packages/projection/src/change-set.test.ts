import { expect, test } from "vitest";
import { pid } from "@zettel/model";
import { membershipOf, serializeChangeSet } from "./change-set.js";

test("a counter inside a named write is in the set; its neighbours are not", () => {
  const has = membershipOf({ writes: [{ agent: "alex", from: 12, to: 19 }] });
  expect(has(pid("alex", 11))).toBe(false);
  expect(has(pid("alex", 12))).toBe(true);  // `from` is inclusive
  expect(has(pid("alex", 19))).toBe(true);  // `to` is inclusive -- rangeEnd's own semantics
  expect(has(pid("alex", 20))).toBe(false);
});

test("the agent is part of the identity: same counters, different seat, not in the set", () => {
  const has = membershipOf({ writes: [{ agent: "alex", from: 12, to: 19 }] });
  expect(has(pid("nik", 15))).toBe(false);
});

test("an empty set contains nothing", () => {
  const has = membershipOf({ writes: [] });
  expect(has(pid("alex", 12))).toBe(false);
});

// Writes arrive in directory order, which is neither sorted nor disjoint.
test("unsorted, overlapping and adjacent ranges answer the same as one merged range", () => {
  const has = membershipOf({ writes: [
    { agent: "alex", from: 30, to: 39 },
    { agent: "alex", from: 12, to: 19 },
    { agent: "alex", from: 20, to: 29 }, // adjacent to both
  ] });
  for (let c = 12; c <= 39; c++) expect(has(pid("alex", c)), `counter ${c}`).toBe(true);
  expect(has(pid("alex", 11))).toBe(false);
  expect(has(pid("alex", 40))).toBe(false);
});

// A SET WITH A HOLE IN IT MUST KEEP THE HOLE: the merge above is an optimisation, and an
// over-eager one (merging across a gap) would report writes nobody named. Two ranges with a
// genuine gap between them stay two.
test("a gap between two writes is not merged away", () => {
  const has = membershipOf({ writes: [
    { agent: "alex", from: 12, to: 19 },
    { agent: "alex", from: 30, to: 39 },
  ] });
  expect(has(pid("alex", 19))).toBe(true);
  expect(has(pid("alex", 20))).toBe(false);
  expect(has(pid("alex", 29))).toBe(false);
  expect(has(pid("alex", 30))).toBe(true);
});

test("serialization is order-independent, so the memo key is stable", () => {
  const a = { writes: [{ agent: "alex", from: 12, to: 19 }, { agent: "nik", from: 4, to: 4 }] };
  const b = { writes: [{ agent: "nik", from: 4, to: 4 }, { agent: "alex", from: 12, to: 19 }] };
  expect(serializeChangeSet(a)).toBe(serializeChangeSet(b));
});

// Two DIFFERENT sets must not share a key, or the memo in Task 5 serves one reading for both.
test("different sets serialize differently", () => {
  expect(serializeChangeSet({ writes: [{ agent: "alex", from: 12, to: 19 }] }))
    .not.toBe(serializeChangeSet({ writes: [{ agent: "alex", from: 12, to: 20 }] }));
});
