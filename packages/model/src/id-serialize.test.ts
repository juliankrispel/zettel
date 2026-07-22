import { test, expect } from "vitest";
import fc from "fast-check";
import { serializePositionId, parsePositionId, pidEquals, type PositionId } from "./ids.js";

// Hostile agent strings: unicode, ".", ":", emoji, whitespace, empty (invalid),
// and a multi-kilobyte agent (exercises the chunked fromCharCode path).
const hostileAgent = fc.oneof(
  fc.string(),
  fc.constantFrom("a.b", "a:b", "  ", "\n\t", "😀🚀", "über", "a/b+c=d", "."),
  fc.string({ minLength: 3000, maxLength: 5000 }), // multi-KB
);
const arbId = fc.record({ agent: hostileAgent.filter((s) => s.length > 0), counter: fc.nat() });

test("round-trip: parse(serialize(id)) deep-equals id, over hostile agents", () => {
  fc.assert(fc.property(arbId, (id: PositionId) => {
    expect(pidEquals(parsePositionId(serializePositionId(id)), id)).toBe(true);
  }), { numRuns: 2000 });
});

test("canonicality: serialize(parse(token)) string-equals token (canonical form)", () => {
  fc.assert(fc.property(arbId, (id: PositionId) => {
    const t = serializePositionId(id);
    expect(serializePositionId(parsePositionId(t))).toBe(t);
  }), { numRuns: 2000 });
});

test("token equality mirrors id equality (map-key contract)", () => {
  fc.assert(fc.property(arbId, arbId, (a, b) => {
    const eq = pidEquals(a, b);
    expect(serializePositionId(a) === serializePositionId(b)).toBe(eq);
  }), { numRuns: 2000 });
});

test("serialize rejects an empty agent and a non-integer/negative counter", () => {
  expect(() => serializePositionId({ agent: "", counter: 1 })).toThrow();
  expect(() => serializePositionId({ agent: "a", counter: -1 })).toThrow();
  expect(() => serializePositionId({ agent: "a", counter: 1.5 })).toThrow();
});

test("parse rejects reserved (non-digit-start), leading-zero counter, missing dot, empty agent, non-canonical base64", () => {
  const good = serializePositionId({ agent: "user", counter: 42 });
  expect(() => parsePositionId("z" + good)).toThrow();      // non-digit start = reserved future format
  expect(() => parsePositionId("042.dXNlcg")).toThrow();    // leading-zero counter
  expect(() => parsePositionId("42dXNlcg")).toThrow();       // no dot
  const emptyAgentTok = "1." + ""; // "1."
  expect(() => parsePositionId(emptyAgentTok)).toThrow();    // empty agent
  // padded base64 is non-canonical (serialize emits unpadded):
  expect(() => parsePositionId("42.dXNlcg==")).toThrow();
});

test("serialize rejects lone (unpaired) UTF-16 surrogates rather than silently colliding", () => {
  // TextEncoder.encode maps every lone surrogate to the same U+FFFD replacement bytes,
  // so without this guard "\uD800", "\uDC00", "\uDFFF" would all serialize to the same
  // token despite being distinct agents -- a silent map-key collision. Each must throw.
  expect(() => serializePositionId({ agent: "\uD800", counter: 1 })).toThrow(/surrogate/i);
  expect(() => serializePositionId({ agent: "\uDC00", counter: 1 })).toThrow(/surrogate/i);
  expect(() => serializePositionId({ agent: "\uDFFF", counter: 1 })).toThrow(/surrogate/i);
});

test("serialize does not over-reject a valid surrogate pair (emoji agent round-trips)", () => {
  const id = { agent: "😀", counter: 7 }; // U+1F600, a valid high+low surrogate pair
  const t = serializePositionId(id);
  expect(pidEquals(parsePositionId(t), id)).toBe(true);
});

test("large agent exercises the chunked fromCharCode path (crosses V8's ~131k spread-arg limit)", () => {
  const big = "a".repeat(200_000); // 200K ASCII bytes > CHUNK-spread-limit threshold
  const id = { agent: big, counter: 7 };
  expect(pidEquals(parsePositionId(serializePositionId(id)), id)).toBe(true);
});

test("digit-start canonical token round-trips a known value", () => {
  const id = { agent: "user-a1b2", counter: 42 };
  const t = serializePositionId(id);
  expect(/^[0-9]/.test(t)).toBe(true);   // digit-start = this format
  expect(t.includes(".")).toBe(true);
  expect(pidEquals(parsePositionId(t), id)).toBe(true);
});
