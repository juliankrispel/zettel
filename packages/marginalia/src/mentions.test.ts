import { test, expect, beforeAll } from "vitest";
import {
  parseMentions, mentionedSeats, seatsInDoc, seatsFromEnvelopes,
  mentionableSeats, unlinkedMentions, unlinkedMentionRefusal,
} from "./mentions.js";
import { doc, marker, text, createAllocator, apply, invert, parsePositionId, findIsland } from "@zettel/model";
import type { Doc, Run } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { buildComment, buildReplyRich, readThreads, blockToHtml, agentColor } from "./index.js";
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
// PositionId, so parse it and resolve THROUGH THE SEAM (spec §2) — `buildComment` now files
// unplaced, so the island may live in `d.unplaced` rather than `d.store.runs()`, exactly like
// comments.ts's own `bodyDocOf`.
const bodyRuns = (d: Doc, handle: string): Run[] =>
  [...(findIsland(d, parsePositionId(handle))?.island.slots["body"]?.store.runs() ?? [])];

const SEATS = ["julian", "cc/foo", "cc/foo-bar", "advisor/claude"];
const para = (text: string, spans: InlinePara["spans"] = []): InlinePara => ({ text, spans });
const plainSlice = (block: { text: string; objects?: readonly { offset: number }[] }, from: number, to: number): string => {
  const objects = block.objects ?? [];
  const plain = (offset: number) => offset - objects.filter((object) => object.offset < offset).length;
  return block.text.slice(plain(from), plain(to));
};

test("a bare @seat becomes one structural object", () => {
  const [p] = parseMentions([para("hey @julian look")], SEATS);
  expect(p!.text).toBe("hey  look");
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
  expect(p!.text).toBe("ping ");
});

test("trailing punctuation stays text", () => {
  const [p] = parseMentions([para("ok @julian, thanks")], SEATS);
  expect(p!.text).toBe("ok , thanks");
});

test("two mentions in one paragraph both mint, offsets in final space", () => {
  const [p] = parseMentions([para("@julian and @cc/foo")], SEATS);
  expect(p!.text).toBe(" and ");
  expect(p!.objects).toEqual([{ offset: 0, seat: "julian" }, { offset: 6, seat: "cc/foo" }]);
});

// --- the decisive pin: all three arms of the same arithmetic -------------------------------

test("ARM 1 — a mark AFTER a mention shifts with the text", () => {
  const [p] = parseMentions([para("hey @julian bold here", [{ type: "bold", from: 12, to: 16 }])], SEATS);
  expect(p!.text).toBe("hey  bold here");
  expect(plainSlice(p!, p!.spans[0]!.from, p!.spans[0]!.to)).toBe("bold");
});

test("ARM 2 — a mark COVERING a mention shrinks by the same amount", () => {
  const [p] = parseMentions([para("a @julian b", [{ type: "bold", from: 0, to: 11 }])], SEATS);
  expect(p!.text).toBe("a  b");
  expect(p!.spans[0]).toMatchObject({ type: "bold", from: 0, to: 5 });
});

test("ARM 3 — a mark that STARTS INSIDE the token clamps to the sentinel", () => {
  // bold opens mid-token (offset 6, inside "@julian" at 2..9) and closes after it.
  const [p] = parseMentions([para("a @julian b", [{ type: "bold", from: 6, to: 11 }])], SEATS);
  expect(p!.text).toBe("a  b");
  expect(p!.spans[0]).toMatchObject({ type: "bold", from: 2, to: 5 });
  expect(plainSlice(p!, p!.spans[0]!.from, p!.spans[0]!.to)).toBe(" b");
});

test("ARM 3b — a mark that ENDS INSIDE the token clamps to the sentinel's end", () => {
  const [p] = parseMentions([para("a @julian b", [{ type: "bold", from: 0, to: 6 }])], SEATS);
  expect(p!.spans[0]).toMatchObject({ type: "bold", from: 0, to: 3 });
});

test("mark values survive the remap", () => {
  const [p] = parseMentions([para("see @julian docs", [{ type: "link", from: 12, to: 16, value: "https://x" }])], SEATS);
  expect(p!.spans[0]).toMatchObject({ type: "link", value: "https://x" });
  expect(plainSlice(p!, p!.spans[0]!.from, p!.spans[0]!.to)).toBe("docs");
});

test("no seats known → the text is returned untouched", () => {
  const [p] = parseMentions([para("hey @julian")], []);
  expect(p!.text).toBe("hey @julian");
});

test("an existing mention survives even when its seat is no longer currently mentionable", () => {
  const [p] = parseMentions([{
    text: "ping  later",
    spans: [],
    objects: [{ offset: 5, seat: "departed/seat" }],
  }], []);
  expect(p).toEqual({
    text: "ping  later",
    spans: [],
    objects: [{ offset: 5, seat: "departed/seat" }],
  });
});

test("an existing mention does not make a newly typed token for that departed seat mintable", () => {
  const [p] = parseMentions([{
    text: "ping  then @departed/seat",
    spans: [],
    objects: [{ offset: 5, seat: "departed/seat" }],
  }], []);
  expect(p).toEqual({
    text: "ping  then @departed/seat",
    spans: [],
    objects: [{ offset: 5, seat: "departed/seat" }],
  });
});

// --- the CROSS-PRODUCT: a mention inside a NON-paragraph block ------------------------------
//
// `parseMentions` sits between the block parser and `buildReplyRich` on BOTH write paths
// (`Client.replyMarkdown` and `Client.editReplyMarkdown`). It rewrites text and spans; it has no claim on the
// block's TYPE. Every test above this line uses a bare paragraph and every block-kind test
// elsewhere uses mention-free text, so this cross-product is the gap that let a rebuilt-from-
// scratch return value silently demote a list item to prose. The control (the second case) is
// what proves the carry-through, not the `edits.length === 0` fast path, is doing the work.

test("a mention inside a list item does not demote it to a paragraph", () => {
  const paras = parseMentions(
    [{ text: "hi @advisor/claude", spans: [], kind: "list-item" }, { text: "plain two", spans: [], kind: "list-item" }],
    ["advisor/claude"],
  );
  expect(paras.map((p) => p.kind)).toEqual(["list-item", "list-item"]);
  expect(paras[0]!.objects).toEqual([{ offset: 3, seat: "advisor/claude" }]); // the rewrite still happened
});

test("a fenced block with a mention keeps BOTH its kind and its lang", () => {
  const [p] = parseMentions([{ text: "ask @julian", spans: [], kind: "code", lang: "python" }], ["julian"]);
  expect(p).toMatchObject({ kind: "code", lang: "python" });
  expect(p!.text).toBe("ask ");
});

test("a task item with a mention keeps its checked state, false included", () => {
  const [done] = parseMentions([{ text: "@julian ship it", spans: [], kind: "task-list-item", checked: true }], ["julian"]);
  const [open] = parseMentions([{ text: "@julian ship it", spans: [], kind: "task-list-item", checked: false }], ["julian"]);
  expect(done).toMatchObject({ kind: "task-list-item", checked: true });
  expect(open).toMatchObject({ kind: "task-list-item", checked: false });
});

// AT THE RECORD, not at the return value: the kinds a mention-bearing list actually stores.
test("a mention-bearing list reaches the record as list items", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions(
    [{ text: "hi @julian", spans: [], kind: "list-item" }, { text: "plain two", spans: [], kind: "list-item" }],
    ["julian"],
  );
  const after = apply(d, buildReplyRich(d, "julian", alloc, handle, paras));
  const reply = readThreads(after).find((t) => t.handle === handle)!.replies[0]!;
  expect(reply.blocks.map((b) => b.kind)).toEqual(["list-item", "list-item"]);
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

test("buildReplyRich refuses an object offset outside structural content", () => {
  const { doc: d, alloc, handle } = seed();
  expect(() => buildReplyRich(d, "julian", alloc, handle, [{ text: "plain text", spans: [], objects: [{ offset: 11, seat: "julian" }] }]))
    .toThrow(/object offset/);
});

// --- the reader: objects come back out ------------------------------------------------------

const replyOf = (d: Doc, handle: string) => readThreads(d).find((t) => t.handle === handle)!.replies[0]!;

test("round trip: the block carries text plus an object; the joined text reads @seat", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "hey @julian ok", spans: [] }], ["julian"]);
  const after = apply(d, buildReplyRich(d, "julian", alloc, handle, paras));
  const reply = replyOf(after, handle);
  expect(reply.blocks[0]!.text).toBe("hey  ok");
  expect(reply.blocks[0]!.objects).toEqual([{ offset: 4, seat: "julian" }]);
  expect(reply.text).toBe("hey @julian ok");
});

test("a mark AFTER a mention still covers its own words when read back", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "hey @julian bold here", spans: [{ type: "bold", from: 12, to: 16 }] }], ["julian"]);
  const after = apply(d, buildReplyRich(d, "julian", alloc, handle, paras));
  const block = replyOf(after, handle).blocks[0]!;
  const bold = block.marks.find((m) => m.type === "bold")!;
  expect(plainSlice(block, bold.from, bold.to)).toBe("bold");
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
  expect(plainSlice(block, bold.from, bold.to)).toBe("bold");
});

// --- the wake contract (what `zettel watch`, board row 4, imports) ---------------------------

test("mentionedSeats returns the seats a reply summons", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "hey @julian", spans: [] }], ["julian"]);
  expect(mentionedSeats(buildReplyRich(d, "julian", alloc, handle, paras))).toEqual(["julian"]);
});

// PIN: the doorbell's idempotence is a property of this contract, not an accident of the walk.
test("mentionedSeats is UNIQUE — three mentions of one seat wake it once", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "@julian @julian and @julian", spans: [] }], ["julian"]);
  expect(mentionedSeats(buildReplyRich(d, "julian", alloc, handle, paras))).toEqual(["julian"]);
});

test("two distinct seats come back in first-appearance order", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "@cc/foo then @julian", spans: [] }], ["julian", "cc/foo"]);
  expect(mentionedSeats(buildReplyRich(d, "julian", alloc, handle, paras))).toEqual(["cc/foo", "julian"]);
});

// PIN: a summons that re-fires whenever someone undoes near it is the doorbell's worst failure
// mode. An inverse splice carries deleteIds and NO insert content; a redo/revive carries
// reviveIds and no content either (creation is not a liveness assertion) — so neither can wake.
test("INVERSE transactions never wake — undo yields [], and so does redo/revive", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "hey @julian", spans: [] }], ["julian"]);
  const forward = buildReplyRich(d, "julian", alloc, handle, paras);
  const applied = apply(d, forward);
  const undo = invert(forward, d, createAllocator("julian", 900));
  // Assert the inverse is REAL before asserting it is quiet: `Inverted` is
  // {barrier:false, tx} | {barrier:true}, and a misspelled field would hand mentionedSeats
  // `undefined`, which returns [] for the wrong reason and pins nothing.
  expect(undo.barrier).toBe(false);
  const undoTx = (undo as { barrier: false; tx: typeof forward }).tx;
  expect(undoTx.ops.some((op) => "deleteIds" in op && (op as { deleteIds: readonly unknown[] }).deleteIds.length > 0)).toBe(true);
  expect(mentionedSeats(undoTx)).toEqual([]);

  const redo = invert(undoTx, applied, createAllocator("julian", 950));
  expect(redo.barrier).toBe(false);
  const redoTx = (redo as { barrier: false; tx: typeof forward }).tx;
  expect(redoTx.ops.some((op) => "reviveIds" in op && (op as { reviveIds?: readonly unknown[] }).reviveIds!.length > 0)).toBe(true);
  expect(mentionedSeats(redoTx)).toEqual([]);
});

test("mentionedSeats quarantines garbage instead of throwing", () => {
  for (const junk of [undefined, null, {}, { ops: "nope" }, { ops: [null] }, { ops: [{ op: "splice" }] },
                      { ops: [{ op: "splice", insert: { content: [{ kind: "inline-object", objectType: "mention", props: {} }] } }] },
                      { ops: [{ op: "splice", insert: { content: [{ kind: "inline-object", objectType: "mention", props: { seat: 7 } }] } }] }])
    expect(mentionedSeats(junk)).toEqual([]);
});

// THE SHAPE HERE IS DELIBERATE — do not "fix" it toward the wire format. The doorbell reads txn
// FILES but parses them through txn-io (`txnOf(txnFromJson(json))`) BEFORE calling this, so what
// mentionedSeats actually receives is an in-memory Transaction whose island slots are real Docs —
// hence `slots.body.store.runs()` as a FUNCTION. A future session that sees plain `runs` arrays
// in the JSON on disk and rewrites the walker toward that shape would break the real path.
// The other half of this contract is packages/collaboration/src/mentions.test.ts's "survives
// serialize → parse of the txn file", which drives the actual wire round trip; read them together.
test("mentionedSeats finds a mention nested in an island slot's content", () => {
  const nested = { ops: [{ op: "splice", insert: { content: [
    { kind: "island", islandType: "comment-thread", slots: { body: { store: { runs: () => [
      { kind: "inline-object", objectType: "mention", props: { seat: "advisor/claude" } },
    ] } } } },
  ] } }] };
  expect(mentionedSeats(nested)).toEqual(["advisor/claude"]);
});

// --- seatsInDoc: the record half of the mentionable set --------------------------------------

test("seatsInDoc lists every seat that has written, including reply-only seats", () => {
  const { doc: d, alloc, handle } = seed();               // julian wrote the base + the comment
  void alloc;
  const sam = createAllocator("sam", 0);
  const after = apply(d, buildReplyRich(d, "sam", sam, handle, [{ text: "only ever replied", spans: [] }]));
  const seats = seatsInDoc(after);
  expect(seats).toContain("julian");
  expect(seats).toContain("sam");                          // reply lives inside the thread's body SLOT
  expect(seats).toEqual([...seats].sort());                // stable order for a menu
  expect(new Set(seats).size).toBe(seats.length);
});

test("seatsFromEnvelopes matches seatsInDoc for reply-only authors", () => {
  const { doc: d, alloc, handle } = seed();
  void alloc;
  const sam = createAllocator("sam", 0);
  const after = apply(d, buildReplyRich(d, "sam", sam, handle, [{ text: "only ever replied", spans: [] }]));
  expect(seatsFromEnvelopes(["julian", "sam"])).toEqual(seatsInDoc(after));
});

// --- rendering: the chip ---------------------------------------------------------------------

const mentionBlock = () => {
  const p = parseMentions([{ text: "hi @julian!", spans: [] }], ["julian"])[0]!;
  return { text: p.text, marks: [], objects: p.objects!, kind: "paragraph" as const };
};

test("a mention renders as a coloured chip carrying its seat", () => {
  const html = blockToHtml(mentionBlock());
  expect(html).toContain(`data-seat="julian"`);
  expect(html).toContain(`color: ${agentColor("julian")}`);
  expect(html).toContain(">@julian<");
  expect(html).toContain("hi ");
  expect(html).toContain("!");
});

test("data-self appears only for the reading seat, and never without opts", () => {
  expect(blockToHtml(mentionBlock(), { selfSeat: "julian" })).toContain(`data-self="true"`);
  expect(blockToHtml(mentionBlock(), { selfSeat: "sam" })).not.toContain("data-self");
  expect(blockToHtml(mentionBlock())).not.toContain("data-self");
});

test("a seat with HTML in it is escaped in both the attribute and the text", () => {
  const html = blockToHtml({ text: "", marks: [], objects: [{ offset: 0, seat: `x"<b>` }], kind: "paragraph" });
  expect(html).toContain("&quot;");
  expect(html).toContain("&lt;b&gt;");
  expect(html).not.toContain("<b>");
});

test("a mark covering a mention wraps the chip rather than interleaving with it", () => {
  const p = parseMentions([{ text: "a @julian b", spans: [{ type: "bold", from: 0, to: 11 }] }], ["julian"])[0]!;
  const html = blockToHtml({ text: p.text, marks: p.spans, objects: p.objects!, kind: "paragraph" });
  expect(html).toMatch(/<strong>.*<span class="mention".*<\/span>.*<\/strong>/s);
});

test("mentions in a figure caption retain their structural reference", () => {
  const blocks = parseMentions([{
    kind: "image", text: "", spans: [], asset: `assets/${"a".repeat(64)}.png`, alt: "@sam is alt text",
    caption: [{ kind: "paragraph", text: "ask @sam", spans: [] }],
  }], ["sam"]);
  expect(blocks[0]!.caption?.[0]).toMatchObject({ text: "ask ", objects: [{ offset: 4, seat: "sam" }] });
  expect(blocks[0]!.objects).toBeUndefined();
});

// --- who a door may link to, and what it owes when it cannot (board row 141) ------------------

// The bug this set exists to end: a staff seat GRANTED in a record it has never written in was
// invisible to every MCP door, so `@archivist/claude` landed as prose, nothing dispatched, and
// every layer returned ok. Granted is the half `seatsInDoc` cannot see.
test("the mentionable set is written UNION granted UNION roster", () => {
  const { doc: d } = seed();
  expect(seatsInDoc(d)).toContain("julian");
  expect(seatsInDoc(d)).not.toContain("archivist/claude");

  const linkable = mentionableSeats(seatsInDoc(d), ["archivist/claude"]);
  expect(linkable).toContain("archivist/claude");
  expect(linkable).toContain("julian");

  // A seat that is granted AND has written appears once, not twice — the union is a set.
  expect(mentionableSeats(seatsInDoc(d), ["julian"]).filter((s) => s === "julian")).toHaveLength(1);
  // Roster is a third source, and absent by default because no CLI door can see who is connected.
  expect(mentionableSeats(seatsInDoc(d), [], ["nik"])).toContain("nik");
  expect(mentionableSeats(seatsInDoc(d), [], [], ["cc/waiting"])).toContain("cc/waiting");
  expect(mentionableSeats(seatsInDoc(d))).not.toContain("nik");
});

test("a granted seat's mention actually links, and so actually wakes it", () => {
  const { doc: d, alloc, handle } = seed();
  const linkable = mentionableSeats(seatsInDoc(d), ["archivist/claude"]);
  const paras = parseMentions([{ text: "@archivist/claude please look", spans: [] }], linkable);
  // The dispatcher's own question, asked of the transaction the door would write.
  expect(mentionedSeats(buildReplyRich(d, "julian", alloc, handle, paras))).toEqual(["archivist/claude"]);
});

test("an unlinked mention of a KNOWN seat is found, and named", () => {
  // What the door checks after building: the seat was linkable, the text names it, and the
  // transaction carries no mention object for it.
  expect(unlinkedMentions("@archivist/claude please look", ["archivist/claude"], [])).toEqual(["archivist/claude"]);
  expect(unlinkedMentions("@archivist/claude please look", ["archivist/claude"], ["archivist/claude"])).toEqual([]);
  expect(unlinkedMentionRefusal("reply/mcp", ["archivist/claude"]))
    .toContain("archivist/claude is granted here but was not linked");
});

test("ordinary prose is not a mention, and a longer name is not a shorter one", () => {
  // The arm that keeps this from making text unwritable. An @ in front of a word nobody is
  // called must stay prose, or every email address and every "@ the time" becomes a refusal.
  expect(unlinkedMentions("mail me at me@example.com about @ the time", ["julian"], [])).toEqual([]);
  // `@nik` inside `@nikolai` names nobody: a seat must end where its token ends.
  expect(unlinkedMentions("ask @nikolai", ["nik"], [])).toEqual([]);
  expect(unlinkedMentions("ask @nik", ["nik"], [])).toEqual(["nik"]);
  // And a seat is not reported merely because a longer seat containing it was.
  expect(unlinkedMentions("ask @nik/claude", ["nik", "nik/claude"], [])).toEqual(["nik/claude"]);
});
