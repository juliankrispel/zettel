import { expect, test } from "vitest";
import { pid, pidEquals, pidCompare, createAllocator, serializePositionId, parsePositionId } from "./ids.js";

// Counts `new TextEncoder()` while `body` runs. serializePositionId's base64url
// encoder is the only construction site in this module, so the count IS the
// number of un-memoized encodes.
const countingEncoders = (body: () => void): number => {
  const real = globalThis.TextEncoder;
  let built = 0;
  globalThis.TextEncoder = class extends real { constructor() { super(); built++; } };
  try { body(); } finally { globalThis.TextEncoder = real; }
  return built;
};

// KEYPRESS ADR gate. blockMarks resolves marks per LIVE OFFSET, so a single
// classify() on the roadmap record serializes ~20k position ids across a
// handful of agents. Encoding the agent once per call made toBase64Url 53% of
// a 1.9s keydown. The agent->token map is pure and its key space is the record's
// agent set (5 on that record), so one encode per DISTINCT agent is the bar.
test("serializePositionId encodes each distinct agent once, however many ids carry it", () => {
  const agent = "gate/encode-once";
  const built = countingEncoders(() => {
    for (let i = 0; i < 100; i++) serializePositionId(pid(agent, i));
  });
  expect(built).toBe(1);
});

test("memoizing the agent encode keeps distinct agents distinct and round-tripping", () => {
  const agents = ["gate/a", "gate/b", "gate/ünïcode", "gate/a"]; // repeat proves a cache hit returns the same token
  const tokens = agents.map((a, i) => serializePositionId(pid(a, i)));
  expect(new Set(tokens.map((t) => t.split(".")[1])).size).toBe(3); // 4 ids, 3 distinct agents
  for (const [i, token] of tokens.entries()) expect(parsePositionId(token)).toEqual(pid(agents[i]!, i));
});

test("pidEquals compares agent and counter", () => {
  expect(pidEquals(pid("a", 1), pid("a", 1))).toBe(true);
  expect(pidEquals(pid("a", 1), pid("a", 2))).toBe(false);
  expect(pidEquals(pid("a", 1), pid("b", 1))).toBe(false);
});

test("pidCompare is a total order: agent then counter", () => {
  expect(pidCompare(pid("a", 5), pid("a", 6))).toBeLessThan(0);
  expect(pidCompare(pid("a", 9), pid("b", 0))).toBeLessThan(0);
  expect(pidCompare(pid("b", 0), pid("a", 9))).toBeGreaterThan(0);
  expect(pidCompare(pid("a", 1), pid("a", 1))).toBe(0);
});

test("allocator hands out sequential ids", () => {
  const alloc = createAllocator("a");
  expect(alloc.alloc(3)).toEqual([pid("a", 0), pid("a", 1), pid("a", 2)]);
  expect(alloc.alloc(2)).toEqual([pid("a", 3), pid("a", 4)]);
});

test("observe bumps the high-water mark past a same-agent id, so subsequent alloc()s strictly dominate it", () => {
  const alloc = createAllocator("a", 1);
  alloc.observe(pid("a", 500));
  expect(alloc.alloc(1)).toEqual([pid("a", 501)]);
});

test("observe is a no-op for a lower-or-equal same-agent counter (never rewinds)", () => {
  const alloc = createAllocator("a", 1);
  alloc.alloc(10); // next is now 11
  alloc.observe(pid("a", 3)); // strictly behind -- must not rewind
  alloc.observe(pid("a", 10)); // still behind -- must not rewind
  expect(alloc.alloc(1)).toEqual([pid("a", 11)]);
});

test("observe is a no-op for a different agent (this allocator only ever mints under its own agent)", () => {
  const alloc = createAllocator("a", 1);
  alloc.observe(pid("peer", 9_999));
  expect(alloc.alloc(1)).toEqual([pid("a", 1)]);
});
