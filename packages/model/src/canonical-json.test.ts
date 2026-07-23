import { test, expect } from "vitest";
import { canonicalJson } from "./canonical-json.js";

test("object keys are emitted in sorted (UTF-16 code-unit) order regardless of insertion order", () => {
  expect(canonicalJson({ b: 1, a: 2, Z: 3 })).toBe(canonicalJson({ a: 2, Z: 3, b: 1 }));
  expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
});
test("arrays preserve order; nesting recurses", () => {
  expect(canonicalJson({ x: [{ b: 1, a: 2 }, 3] })).toBe('{"x":[{"a":2,"b":1},3]}');
});
test("finite numbers match ECMAScript Number->String (same as JSON for finite)", () => {
  expect(canonicalJson(1.7777777)).toBe("1.7777777");
  expect(canonicalJson(1e21)).toBe(JSON.stringify(1e21));
  expect(canonicalJson(-0)).toBe("0");
});
test("non-ASCII strings use JSON string escaping (pinned byte behaviour)", () => {
  expect(canonicalJson("café — 日本")).toBe(JSON.stringify("café — 日本"));
});
test("throws (never silently emits) on non-JSON-plain values", () => {
  expect(() => canonicalJson(NaN)).toThrow(/finite|NaN/i);
  expect(() => canonicalJson(Infinity)).toThrow(/finite/i);
  expect(() => canonicalJson(undefined)).toThrow(/JSON-plain|undefined/i);
  expect(() => canonicalJson(() => 0)).toThrow(/JSON-plain|function/i);
  expect(() => canonicalJson(new Date())).toThrow(/plain/i);
  expect(() => canonicalJson(new Map())).toThrow(/plain/i);
  expect(() => canonicalJson({ a: undefined })).toThrow(/undefined/i); // JSON.stringify would drop it silently
});
test("null-prototype dicts are allowed (plain data)", () => {
  const d = Object.create(null); d.a = 1;
  expect(canonicalJson(d)).toBe('{"a":1}');
});
