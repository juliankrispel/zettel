import { test, expect } from "vitest";
import { parseMentions, MENTION_SENTINEL } from "./mentions.js";
import type { InlinePara } from "./index.js";

const SEATS = ["julian", "cc/foo", "cc/foo-bar", "advisor/claude"];
const para = (text: string, spans: InlinePara["spans"] = []): InlinePara => ({ text, spans });

test("a bare @seat becomes one sentinel plus one object", () => {
  const [p] = parseMentions([para("hey @julian look")], SEATS);
  expect(p!.text).toBe(`hey ${MENTION_SENTINEL} look`);
  expect(p!.objects).toEqual([{ offset: 4, seat: "julian" }]);
});

test("an unknown @token is left exactly as typed", () => {
  const [p] = parseMentions([para("hey @some-agent look")], SEATS);
  expect(p!.text).toBe("hey @some-agent look");
  expect(p!.objects ?? []).toEqual([]);
});

test("an email address never triggers: @ must follow a non-alphanumeric", () => {
  const [p] = parseMentions([para("write to julian@julian please")], SEATS);
  expect(p!.text).toBe("write to julian@julian please");
  expect(p!.objects ?? []).toEqual([]);
});

test("longest match wins: @cc/foo-bar is not @cc/foo plus '-bar'", () => {
  const [p] = parseMentions([para("ping @cc/foo-bar")], SEATS);
  expect(p!.objects).toEqual([{ offset: 5, seat: "cc/foo-bar" }]);
  expect(p!.text).toBe(`ping ${MENTION_SENTINEL}`);
});

test("trailing punctuation stays text", () => {
  const [p] = parseMentions([para("ok @julian, thanks")], SEATS);
  expect(p!.text).toBe(`ok ${MENTION_SENTINEL}, thanks`);
});

test("two mentions in one paragraph both mint, offsets in final space", () => {
  const [p] = parseMentions([para("@julian and @cc/foo")], SEATS);
  expect(p!.text).toBe(`${MENTION_SENTINEL} and ${MENTION_SENTINEL}`);
  expect(p!.objects).toEqual([{ offset: 0, seat: "julian" }, { offset: 6, seat: "cc/foo" }]);
});

test("a user-typed sentinel is stripped and mints nothing", () => {
  const [p] = parseMentions([para(`a${MENTION_SENTINEL}b`)], SEATS);
  expect(p!.text).toBe("ab");
  expect(p!.objects ?? []).toEqual([]);
});

// --- the decisive pin: all three arms of the same arithmetic -------------------------------

test("ARM 1 — a mark AFTER a mention shifts with the text", () => {
  const [p] = parseMentions([para("hey @julian bold here", [{ type: "bold", from: 12, to: 16 }])], SEATS);
  expect(p!.text).toBe(`hey ${MENTION_SENTINEL} bold here`);
  expect(p!.text.slice(p!.spans[0]!.from, p!.spans[0]!.to)).toBe("bold");
});

test("ARM 2 — a mark COVERING a mention shrinks by the same amount", () => {
  const [p] = parseMentions([para("a @julian b", [{ type: "bold", from: 0, to: 11 }])], SEATS);
  expect(p!.text).toBe(`a ${MENTION_SENTINEL} b`);
  expect(p!.spans[0]).toMatchObject({ type: "bold", from: 0, to: 5 });
});

test("ARM 3 — a mark that STARTS INSIDE the token clamps to the sentinel", () => {
  // bold opens mid-token (offset 6, inside "@julian" at 2..9) and closes after it.
  const [p] = parseMentions([para("a @julian b", [{ type: "bold", from: 6, to: 11 }])], SEATS);
  expect(p!.text).toBe(`a ${MENTION_SENTINEL} b`);
  expect(p!.spans[0]).toMatchObject({ type: "bold", from: 2, to: 5 });
  expect(p!.text.slice(p!.spans[0]!.from, p!.spans[0]!.to)).toBe(`${MENTION_SENTINEL} b`);
});

test("ARM 3b — a mark that ENDS INSIDE the token clamps to the sentinel's end", () => {
  const [p] = parseMentions([para("a @julian b", [{ type: "bold", from: 0, to: 6 }])], SEATS);
  expect(p!.spans[0]).toMatchObject({ type: "bold", from: 0, to: 3 });
});

test("mark values survive the remap", () => {
  const [p] = parseMentions([para("see @julian docs", [{ type: "link", from: 12, to: 16, value: "https://x" }])], SEATS);
  expect(p!.spans[0]).toMatchObject({ type: "link", value: "https://x" });
  expect(p!.text.slice(p!.spans[0]!.from, p!.spans[0]!.to)).toBe("docs");
});

test("no seats known → the text is returned untouched", () => {
  const [p] = parseMentions([para("hey @julian")], []);
  expect(p!.text).toBe("hey @julian");
});
