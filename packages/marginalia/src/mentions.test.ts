import { test, expect, beforeAll } from "vitest";
import { parseMentions, MENTION_SENTINEL } from "./mentions.js";
import { doc, marker, text, createAllocator, apply, parsePositionId } from "@zettel/model";
import type { Doc, Run } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { buildComment, buildReplyRich, readThreads } from "./index.js";
import type { InlinePara } from "./index.js";

beforeAll(() => registerCommentIsland());

// A seeded doc with one comment thread, mirroring marginalia.test.ts's own `seed`.
const seed = () => {
  const alloc = createAllocator("julian", 0);
  const ids = alloc.alloc(12); // 1 marker + 11 chars ("hello world")
  const base = doc(marker(ids[0]!, "paragraph"), text(ids[1]!, "hello world"));
  const { txn, handle } = buildComment(base, "julian", alloc, 1, 6);
  return { doc: apply(base, txn), alloc, handle };
};

// Every run inside the thread's body slot, in order. `handle` is the thread island's serialized
// PositionId, so parse it and match the island by id — never "the first comment-thread island",
// which would quietly read the wrong thread the day a test seeds two.
const bodyRuns = (d: Doc, handle: string): Run[] => {
  const id = parsePositionId(handle);
  for (const r of d.store.runs())
    if (r.kind === "island" && r.id.agent === id.agent && r.id.counter === id.counter)
      return [...(r.slots["body"]?.store.runs() ?? [])];
  return [];
};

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

// --- the builder: mentions become inline-object runs ----------------------------------------

test("buildReplyRich emits an inline-object run for each mention, text split around it", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "hey @julian ok", spans: [] }], ["julian"]);
  const after = apply(d, buildReplyRich(d, "julian", alloc, handle, paras));
  const runs = bodyRuns(after, handle).filter((r) => !r.deleted);
  expect(runs.map((r) => r.kind)).toEqual(["marker", "text", "inline-object", "text"]);
  expect((runs[1] as { text: string }).text).toBe("hey ");
  expect(runs[2]).toMatchObject({ kind: "inline-object", objectType: "mention", props: { seat: "julian" } });
  expect((runs[3] as { text: string }).text).toBe(" ok");
});

test("a mention at the very start emits no leading text run", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "@julian hi", spans: [] }], ["julian"]);
  const after = apply(d, buildReplyRich(d, "julian", alloc, handle, paras));
  const runs = bodyRuns(after, handle).filter((r) => !r.deleted);
  expect(runs.map((r) => r.kind)).toEqual(["marker", "inline-object", "text"]);
});

test("buildReplyRich refuses an object offset that is not the sentinel", () => {
  const { doc: d, alloc, handle } = seed();
  expect(() => buildReplyRich(d, "julian", alloc, handle, [{ text: "plain text", spans: [], objects: [{ offset: 2, seat: "julian" }] }]))
    .toThrow(/sentinel/);
});

// --- the reader: objects come back out ------------------------------------------------------

const replyOf = (d: Doc, handle: string) => readThreads(d).find((t) => t.handle === handle)!.replies[0]!;

test("round trip: the block carries a sentinel and an object; the joined text reads @seat", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "hey @julian ok", spans: [] }], ["julian"]);
  const after = apply(d, buildReplyRich(d, "julian", alloc, handle, paras));
  const reply = replyOf(after, handle);
  expect(reply.blocks[0]!.text).toBe(`hey ${MENTION_SENTINEL} ok`);
  expect(reply.blocks[0]!.objects).toEqual([{ offset: 4, seat: "julian" }]);
  expect(reply.text).toBe("hey @julian ok");
});

test("a mark AFTER a mention still covers its own words when read back", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "hey @julian bold here", spans: [{ type: "bold", from: 12, to: 16 }] }], ["julian"]);
  const after = apply(d, buildReplyRich(d, "julian", alloc, handle, paras));
  const block = replyOf(after, handle).blocks[0]!;
  const bold = block.marks.find((m) => m.type === "bold")!;
  expect(block.text.slice(bold.from, bold.to)).toBe("bold");
});

test("a reply with no mention has no `objects` key at all (existing readers unchanged)", () => {
  const { doc: d, alloc, handle } = seed();
  const after = apply(d, buildReplyRich(d, "julian", alloc, handle, [{ text: "plain", spans: [] }]));
  expect(replyOf(after, handle).blocks[0]!.objects).toBeUndefined();
});

test("a mention in a continuation paragraph lands in that paragraph's block", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "first", spans: [] }, { text: "then @julian", spans: [] }], ["julian"]);
  const after = apply(d, buildReplyRich(d, "julian", alloc, handle, paras));
  const reply = replyOf(after, handle);
  expect(reply.blocks.length).toBe(2);
  expect(reply.blocks[0]!.objects).toBeUndefined();
  expect(reply.blocks[1]!.objects).toEqual([{ offset: 5, seat: "julian" }]);
});

// The gate for `block.end += 1` in the reader's inline-object branch. It has to be a mark that
// reaches the block's LAST character: `block.end` bounds blockMarks' scan, so a missing +1 does
// not shift marks — it truncates the final position out of the scan. A mark sitting mid-block
// (the test above) passes either way, which is how a vacuous pin gets written.
test("a mark running to the END of a block containing a mention keeps its last character", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "hey @julian bold", spans: [{ type: "bold", from: 12, to: 16 }] }], ["julian"]);
  const after = apply(d, buildReplyRich(d, "julian", alloc, handle, paras));
  const block = replyOf(after, handle).blocks[0]!;
  const bold = block.marks.find((m) => m.type === "bold")!;
  expect(block.text.slice(bold.from, bold.to)).toBe("bold");
});
