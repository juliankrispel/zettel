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

test("parse rejects counters beyond Number.MAX_SAFE_INTEGER rather than silently colliding", () => {
  // Number(counterStr) rounds lossily above 2^53-1: "9007199254740992" (2^53) and
  // "9007199254740993" (2^53+1) would otherwise both parse to counter 9007199254740992 --
  // two distinct tokens colliding on one id, violating serialize(parse(t)) === t.
  const agentB64 = serializePositionId({ agent: "a", counter: 0 }).split(".")[1];
  expect(() => parsePositionId(`9007199254740992.${agentB64}`)).toThrow();
  expect(() => parsePositionId(`9007199254740993.${agentB64}`)).toThrow();
});

test("large counters do not collide on parse: each is rejected independently, not merged into one id", () => {
  const agentB64 = serializePositionId({ agent: "a", counter: 0 }).split(".")[1];
  let firstResult: PositionId | undefined;
  let firstThrew = false;
  try {
    firstResult = parsePositionId(`9007199254740992.${agentB64}`);
  } catch {
    firstThrew = true;
  }
  let secondThrew = false;
  try {
    parsePositionId(`9007199254740993.${agentB64}`);
  } catch {
    secondThrew = true;
  }
  // Both must throw (neither silently resolves to a shared counter value).
  expect(firstThrew).toBe(true);
  expect(secondThrew).toBe(true);
  expect(firstResult).toBeUndefined();
});

test("serialize rejects a counter above Number.MAX_SAFE_INTEGER", () => {
  expect(() => serializePositionId({ agent: "a", counter: Number.MAX_SAFE_INTEGER + 1 })).toThrow();
});

test("serialize/parse round-trip Number.MAX_SAFE_INTEGER itself (a valid safe integer boundary)", () => {
  const id = { agent: "a", counter: Number.MAX_SAFE_INTEGER };
  const t = serializePositionId(id);
  expect(pidEquals(parsePositionId(t), id)).toBe(true);
  expect(serializePositionId(parsePositionId(t))).toBe(t);
});

test("atob failure surfaces as a clean Error, not a bare DOMException", () => {
  // A base64url segment of length ≡ 1 (mod 4) is unpaddable and reaches atob, which
  // throws a DOMException in browsers -- NOT `instanceof Error`. ADR 014's "catch the
  // thrown error" contract requires callers filtering on `instanceof Error` to catch this.
  expect(() => parsePositionId("1.X")).toThrow(Error);
  let caught: unknown;
  try {
    parsePositionId("1.X");
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Error);
});
