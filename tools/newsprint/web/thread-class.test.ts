import { test, expect } from "vitest";
import { classFor, selectorFor, handleFromClassList, THREAD_CLASS } from "./thread-class.ts";

// The record's own grammar: a handle is `${counter}.${base64url(agent)}`, so a seat's slash
// never survives into the handle — `cc/m2-probe` becomes `Y2MvbTItcHJvYmU`. The dot is the
// only hostile character, and whitespace is unrepresentable. Both halves are asserted here
// so a future encoding change cannot quietly widen the alphabet.
const DOT_HANDLE = "379.anVsaWFu";              // real: from the homepage record
const SLASH_SEAT_HANDLE = "149.Y2MvbTItcHJvYmU"; // real: minted by `zettel comment` as cc/m2-probe

test("the generic class is separate from the identity token", () => {
  const cls = classFor(DOT_HANDLE);
  expect(cls.split(" ")[0]).toBe(THREAD_CLASS);
  expect(cls.split(" ")).toContain(`zthread-${DOT_HANDLE}`);
});

test("the handle rides verbatim — dot and all — and round-trips", () => {
  for (const h of [DOT_HANDLE, SLASH_SEAT_HANDLE]) {
    const tokens = classFor(h).split(" ");
    expect(handleFromClassList(tokens)).toBe(h);
  }
});

test("selection is attribute-word matching, never a .-form selector", () => {
  const sel = selectorFor(DOT_HANDLE);
  expect(sel).toBe('[class~="zthread-379.anVsaWFu"]');
  expect(sel.startsWith(".")).toBe(false);
});

// The property that makes the boring encoding SAFE: `[class~=]` splits on whitespace, so a
// handle containing whitespace would silently match the wrong element. The grammar forbids
// it; this asserts the code refuses rather than trusting the grammar to stay put.
test("a handle that could break word-matching is refused, not encoded", () => {
  expect(() => classFor("12 34.anVsaWFu")).toThrow(/handle/i);
  expect(() => classFor("not-a-handle")).toThrow();
});

test("a class list with no thread token yields null", () => {
  expect(handleFromClassList(["measure", "zthread"])).toBe(null);
});
