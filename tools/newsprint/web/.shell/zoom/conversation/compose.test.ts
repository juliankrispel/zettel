import { expect, test } from "vitest";
import { apply, createAllocator, doc, marker, pid, serialize, text } from "@zettel/model";
import { buildRecordThread, buildReplyRich, buildResolve, parseMentions, readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "@zettel/collaboration";
import type { ReplyBlock } from "@zettel/marginalia";
import { replyBlocksToDoc } from "../../../reply-doc.ts";
import {
  blocksFromDraft, canResolve, composerOwed, draftIsEmpty, grantOffers, linkableSeats, mentionVocabulary,
  unlinkedKnownRefusal, unlinkedKnownSeats,
} from "./compose.ts";

registerCommentIsland();

/**
 * A draft editor's Doc, built from the blocks a reader would have produced by typing.
 *
 * `replyBlocksToDoc` is the same seeding function the composer uses to restore a stored draft, so
 * these tests exercise the ROUND TRIP -- blocks in, Doc, blocks out -- rather than asserting
 * against a hand-built Doc that only this file knows how to make.
 */
const draftOf = (...blocks: readonly Omit<ReplyBlock, "kind">[]) =>
  replyBlocksToDoc(blocks.map((block) => ({ kind: "paragraph" as const, ...block })));

test("blocksFromDraft reads one paragraph of plain prose back out", () => {
  const [block] = blocksFromDraft(draftOf({ text: "hello there", marks: [] }), []);
  expect(block!.text).toBe("hello there");
  expect(block!.spans).toEqual([]);
  expect(block!.kind).toBe("paragraph");
});

// THE WHOLE POINT OF THE SLICE, AS ONE ASSERTION. A textarea could carry "hello **there**"; only a
// span reaches `buildReplyRich`'s `addMark`. If this comes back with asterisks in `text` and an
// empty `spans`, the composer is drawing a bold button over a field that cannot be bold.
test("blocksFromDraft carries bold and italic through as SPANS, not as punctuation in the text", () => {
  const [block] = blocksFromDraft(draftOf({
    text: "one two three",
    marks: [{ type: "bold", from: 0, to: 3 }, { type: "italic", from: 4, to: 7 }],
  }), []);
  expect(block!.text, "no source punctuation anywhere in the text").toBe("one two three");
  expect(block!.spans).toEqual(expect.arrayContaining([
    { type: "bold", from: 0, to: 3 },
    { type: "italic", from: 4, to: 7 },
  ]));
});

// A LINK IS A SPAN WITH A VALUE, and the value is the half a mark-type-only reader loses. A span
// list that carried `{type:"link"}` and dropped the URL would satisfy any assertion counting spans.
test("blocksFromDraft carries a link's address, not just the fact of a link", () => {
  const [block] = blocksFromDraft(draftOf({
    text: "read the spec",
    marks: [{ type: "link", from: 9, to: 13, value: "https://example.test/spec" }],
  }), []);
  expect(block!.spans).toEqual([
    { type: "link", from: 9, to: 13, value: "https://example.test/spec" },
  ]);
});

test("blocksFromDraft turns a known seat's @token into a mention object", () => {
  const [block] = blocksFromDraft(draftOf({ text: "ping @nik please", marks: [] }), ["nik"]);
  expect(block!.text).toBe("ping  please");
  expect(block!.objects).toEqual([{ offset: 5, seat: "nik" }]);
});

test("blocksFromDraft leaves an unlisted @token as plain text", () => {
  const [block] = blocksFromDraft(draftOf({ text: "email julian@example.com", marks: [] }), ["nik"]);
  expect(block!.objects ?? []).toHaveLength(0);
});

// A MARK THAT OVERLAPS A MENTION SURVIVES THE REWRITE. `parseMentions` replaces `@nik` (four
// characters) with one object position and remaps every span around it (`mentions.ts`'s
// `mapOffset`). A composer that applied marks and mentions in the other order, or that rebuilt
// blocks from scratch after tokenizing, would land this span on the wrong words silently.
test("a bold span keeps covering its own words after a mention is minted out of the text", () => {
  const [block] = blocksFromDraft(draftOf({
    text: "hey @nik urgent please",
    marks: [{ type: "bold", from: 9, to: 15 }],
  }), ["nik"]);
  expect(block!.text).toBe("hey  urgent please");
  expect(block!.objects).toEqual([{ offset: 4, seat: "nik" }]);
  // CONTENT SPACE IS CHARACTERS PLUS OBJECTS, and the span moved from 9 to 6 because four typed
  // characters (`@nik`) became one object position. Spelling the reverse mapping out is the point:
  // the object sits at content 4, so every content offset past it is one ahead of its plain-text
  // index, and "urgent" at content [6,12) is `text.slice(5, 11)`.
  expect(block!.text.slice(5, 11)).toBe("urgent");
  expect(block!.spans).toEqual([{ type: "bold", from: 6, to: 12 }]);
});

// THE EMPTINESS TEST THAT `text.trim() === ""` GETS WRONG. After `parseMentions` lifts the token
// out, a draft of exactly `@nik` has NO text at all -- so a text-only guard would silently refuse
// to send the one reply whose entire content is a summons.
test("a draft holding only a mention is not empty", () => {
  const blocks = blocksFromDraft(draftOf({ text: "@nik", marks: [] }), ["nik"]);
  expect(blocks[0]!.text).toBe("");
  expect(draftIsEmpty(blocks)).toBe(false);
});

test("a draft holding only whitespace is empty", () => {
  expect(draftIsEmpty(blocksFromDraft(draftOf({ text: "   ", marks: [] }), []))).toBe(true);
});

test("composerOwed is null before anyone has spoken", () => {
  const nik = createAllocator("nik", 100);
  let current = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "old wording"));
  const opened = buildRecordThread(current, nik.agent, nik);
  current = apply(current, opened.txn);
  expect(composerOwed(current, "julian", opened.handle, () => undefined)).toBeNull();
});

// THE PARTICIPATION TRAP. `julian` never replies in this thread at all -- only nik does, twice --
// so a future mention-only `unansweredFor` (page.ts:12-15) agrees with this test unchanged. The
// point is the SECOND reply: the last turn names nobody, even though the first one did.
test("composerOwed is null when the LAST turn does not mention self, even if an earlier one did", () => {
  const nik = createAllocator("nik", 100);
  let current = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "old wording"));
  const opened = buildRecordThread(current, nik.agent, nik);
  current = apply(current, opened.txn);
  current = apply(current, buildReplyRich(current, nik.agent, nik, opened.handle,
    [{ text: "@julian a question for you", spans: [] }]));
  current = apply(current, buildReplyRich(current, nik.agent, nik, opened.handle,
    [{ text: "never mind, answered myself", spans: [] }]));
  expect(composerOwed(current, "julian", opened.handle, () => undefined)).toBeNull();
});

test("composerOwed carries the reason sentence when the last turn names self", () => {
  const nik = createAllocator("nik", 100);
  let current = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "old wording"));
  const opened = buildRecordThread(current, nik.agent, nik);
  current = apply(current, opened.txn);
  current = apply(current, buildReplyRich(current, nik.agent, nik, opened.handle,
    [{ text: "@julian what do you think?", spans: [] }]));
  const lastHandle = readThreads(current).find((t) => t.handle === opened.handle)!.replies.at(-1)!.handle;
  const now = 1_785_000_300_000;
  const owed = composerOwed(
    current, "julian", opened.handle,
    (h) => (h === lastHandle ? now - 2 * 60 * 60 * 1000 : undefined),
    now,
  );
  expect(owed).toEqual({ reason: "nik named you 2h ago" });
});

test("composerOwed is null for a thread that resolves to no row (unknown handle)", () => {
  const nik = createAllocator("nik", 100);
  let current = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "old wording"));
  const opened = buildRecordThread(current, nik.agent, nik);
  current = apply(current, opened.txn);
  current = apply(current, buildReplyRich(current, nik.agent, nik, opened.handle,
    [{ text: "@julian ping", spans: [] }]));
  expect(composerOwed(current, "julian", "999.bm9ib2R5", () => undefined)).toBeNull();
});

// ---- the vocabulary: written ∪ granted ∪ roster ∪ working, minus self (2026-09-14) ----------------
//
// The doors were widened on 2026-09-13 to link an `@token` against written ∪ granted ∪ roster
// (row 141). This page's menu kept the three-way union WITHOUT grants, so a seat Julian had just
// granted in "Guru Board" was unofferable until it spoke -- and a typed `@cc/perf` landed as prose.
// The menu must never offer what send refuses, and must offer what the door accepts.

test("mentionVocabulary offers a granted seat that has never written and is not connected", () => {
  const seats = mentionVocabulary({ roster: [], working: [], authors: ["julian"], granted: ["cc/perf"], self: "julian" });
  expect(seats.map((s) => s.seat)).toEqual(["cc/perf"]);
  expect(seats[0]!.present, "granted is not the same as here").toBe(false);
});

test("mentionVocabulary never offers self, even when self is granted and connected", () => {
  const seats = mentionVocabulary({ roster: ["julian"], working: [], authors: [], granted: ["julian", "nik"], self: "julian" });
  expect(seats.map((s) => s.seat)).toEqual(["nik"]);
});

test("linkableSeats is the union the doors use, so a typed @granted-seat links at send", () => {
  const [block] = blocksFromDraft(draftOf({ text: "over to @cc/perf now", marks: [] }), linkableSeats(["julian"], ["cc/perf"]));
  expect(block!.text).toBe("over to  now");
  expect(block!.objects).toEqual([{ offset: 8, seat: "cc/perf" }]);
});

test("zoom send links connected and waiting seats from the same shared set as its menu", () => {
  const seats = linkableSeats([], [], ["cc/connected"], ["cc/waiting"]);
  const blocks = blocksFromDraft(draftOf({ text: "@cc/connected and @cc/waiting", marks: [] }), seats);
  expect(blocks[0]!.objects).toEqual([{ offset: 0, seat: "cc/connected" }, { offset: 6, seat: "cc/waiting" }]);
});

test("zoom draft and MCP parser emit byte-identical mention objects for a granted seat", () => {
  const source = "@archivist/claude please look at this.";
  const seats = linkableSeats([], ["archivist/claude"]);
  const zoom = blocksFromDraft(draftOf({ text: source, marks: [] }), seats);
  const door = parseMentions([{ text: source, spans: [] }], seats);
  expect(JSON.stringify(zoom[0]!.objects)).toBe(JSON.stringify(door[0]!.objects));
});

// ---- ROW 139: grant and mention ----------------------------------------------------------------
//
// The `@` menu's LAST ROW offers a seat the host has MET (introduced or hired) but the record has
// not granted: "grant and mention cc/x". Not arbitrary text -- a mention spawns a process, so only
// a seat the host already knows may be offered. And Send REFUSES a known seat typed raw and left
// unlinked, rather than landing it as prose that wakes nobody (absence refuses; it never
// substitutes).

test("grantOffers: a host-known seat the record has not granted becomes a grant row carrying its purpose; granted seats and self never do", () => {
  const vocabulary = mentionVocabulary({ roster: [], working: [], authors: ["julian"], granted: ["cc/perf"], self: "julian" });
  const known = [
    { seat: "cc/perf", purpose: "webapp performance" },
    { seat: "cc/rafyo-payments", purpose: "the VAT briefing" },
    { seat: "julian", purpose: "" },
  ];
  expect(grantOffers(known, vocabulary, "julian")).toEqual([
    { seat: "cc/rafyo-payments", present: false, grant: "the VAT briefing" },
  ]);
});

test("unlinkedKnownSeats: a raw @seat the host knows but this record cannot link is named; pending grants and unknown names are not", () => {
  const known = ["cc/rafyo-payments", "cc/other", "archivist/claude"];
  const linkable = ["julian", "cc/perf"];
  expect(unlinkedKnownSeats("ping @cc/rafyo-payments and @cc/other and @nobody", known, linkable, ["cc/other"]))
    .toEqual(["cc/rafyo-payments"]);
  expect(unlinkedKnownSeats("ping @cc/perf only", known, linkable, [])).toEqual([]);
  expect(unlinkedKnownRefusal(["cc/rafyo-payments"])).toBe(
    'cc/rafyo-payments is known here but holds no grant in this record — pick "grant and mention" from the @ menu, or leave the name out.',
  );
});

// ---- canResolve (moved here from foot.ts with the act, 2026-09-21) ---------------------------
//
// Who may finish a conversation. These walked through the foot row's Resolve button until the act
// moved into the composer's send menu; they are the RULE's tests, so they live beside the rule and
// both surfaces inherit them.

const resolvable = () => {
  const base = serialize(doc(marker(pid("nik", 0), "paragraph"), text(pid("nik", 1), "Insulin is a peptide hormone.")));
  const client = new Client("nik", base);
  const thread = client.comment(1, 8, "nik", 1_785_000_000_000).handle;
  return { client, thread };
};

test("the seat that opened the conversation may resolve it", () => {
  const { client, thread } = resolvable();
  expect(canResolve(client.doc, thread, "nik")).toBe(true);
});

test("an unrelated viewer may not", () => {
  const { client, thread } = resolvable();
  expect(canResolve(client.doc, thread, "mara")).toBe(false);
});

test("the record's founder may resolve another seat's unaddressed conversation", () => {
  const { client, thread } = resolvable();
  client.replyMarkdown(thread, "The suggested wording is accepted.", "test", 1_785_000_000_005);
  expect(canResolve(client.doc, thread, "julian", "julian")).toBe(true);
  expect(canResolve(client.doc, thread, "mara", "julian")).toBe(false);
});

test("a seat the last turn named may resolve it", () => {
  const { client, thread } = resolvable();
  client.replyMarkdown(thread, "@julian please finish this", "test", 1_785_000_000_005);
  expect(canResolve(client.doc, thread, "julian")).toBe(true);
});

// A CONVERSATION THAT IS FINISHED OFFERS NOTHING TO FINISH: the control disappearing is the only
// feedback a resolve gets, and an act over a resolved thread would write a value the record holds.
test("an already-resolved conversation may not be resolved again", () => {
  const { client, thread } = resolvable();
  const resolved = apply(client.doc, buildResolve(client.doc, "nik", createAllocator("nik", 901), thread));
  expect(canResolve(resolved, thread, "nik")).toBe(false);
});

test("a handle no thread holds is not resolvable", () => {
  const { client } = resolvable();
  expect(canResolve(client.doc, "999.bm9ib2R5", "nik")).toBe(false);
});
