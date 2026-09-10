import { expect, test } from "vitest";
import { mentionedSeats, readThreads, type ReplyBlock } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import type { Run } from "@zettel/model";
import { Client } from "@zettel/collaboration";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { txnFromJson, txnOf } from "@zettel/collaboration";
import { replyBlocksFromDoc, replyBlocksToDoc } from "./reply-doc.ts";

registerCommentIsland();

// The frozen corpus fixture: byte-for-byte importMarkdown("Hello world.\n", "import/md"),
// verified before tools/md-import was deleted (row 77). Read rather than imported with a JSON
// attribute — this is data, not a module (same reasoning as specimen.test.ts).
const HELLO_WORLD_BASE = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../../../packages/collaboration/src/fixtures/hello-world.base.json"),
  "utf8",
);

test("saved reply blocks seed and leave the browser editor structurally", () => {
  const saved: ReplyBlock[] = [
    {
      text: "ask  now",
      marks: [
        { type: "bold", from: 0, to: 5 }, // includes the mention object's content position
        { type: "italic", from: 5, to: 8 },
      ],
      objects: [{ offset: 4, seat: "cc/reviewer" }],
      kind: "list-item",
    },
    { text: "ship", marks: [], kind: "task-list-item", checked: true },
  ];

  const draft = replyBlocksToDoc(saved, "draft/local");
  expect(replyBlocksFromDoc(draft)).toEqual([
    {
      text: "ask  now",
      spans: [
        { type: "bold", from: 0, to: 5 },
        { type: "italic", from: 5, to: 8 },
      ],
      objects: [{ offset: 4, seat: "cc/reviewer" }],
      kind: "list-item",
    },
    { text: "ship", spans: [], kind: "task-list-item", checked: true },
  ]);
  expect([...draft.store.runs()].every((run) =>
    (run.kind === "text" ? run.startId : run.id).agent === "draft/local",
  )).toBe(true);
});

// Final review wave, Important #1/#2: `ordinal` (ruling) and `recommended` (option) are
// block-level marks exactly like `lang`/`checked` (comments.ts's blockKindMarks) -- the browser
// editor's local Doc round-trip must carry them the same way, or a legal edit of a question/
// ruling turn silently drops the field it read in with.
test("a ruling's ordinal and an option's recommended flag survive the browser editor round-trip", () => {
  const saved: ReplyBlock[] = [
    { text: "Ship now, or wait?", marks: [], kind: "question" },
    { text: "Ship now", marks: [], kind: "option" },
    { text: "Wait", marks: [], kind: "option", recommended: true },
  ];
  const draft = replyBlocksToDoc(saved, "draft/local");
  expect(replyBlocksFromDoc(draft)).toEqual([
    { text: "Ship now, or wait?", spans: [], kind: "question" },
    { text: "Ship now", spans: [], kind: "option" },
    { text: "Wait", spans: [], kind: "option", recommended: true },
  ]);

  const ruling: ReplyBlock[] = [
    { text: "Wait", marks: [], kind: "ruling", ordinal: 1, objects: [{ offset: 0, seat: "cc/asker" }] },
  ];
  const rulingDraft = replyBlocksToDoc(ruling, "draft/local");
  expect(replyBlocksFromDoc(rulingDraft)).toEqual([
    { text: "Wait", spans: [], kind: "ruling", ordinal: 1, objects: [{ offset: 0, seat: "cc/asker" }] },
  ]);
});

test("browser draft ids are source-only; one reply transaction clone-and-remints every run", () => {
  const client = new Client("writer", HELLO_WORLD_BASE, []);
  const { handle } = client.comment(1, 6, "test", 1000);
  const before = client.files().length;
  const draft = replyBlocksToDoc([{
    text: "ask  now",
    marks: [],
    objects: [{ offset: 4, seat: "cc/reviewer" }],
    kind: "paragraph",
  }], "draft/local");

  const file = client.replyBlocks(handle, replyBlocksFromDoc(draft), "test", 1001);

  const txn = txnOf(txnFromJson(file.json));
  const freshAgents: string[] = [];
  const visit = (run: Run): void => {
    freshAgents.push(run.kind === "text" ? run.startId.agent : run.id.agent);
    if (run.kind === "island") {
      for (const slot of Object.values(run.slots)) for (const nested of slot.store.runs()) visit(nested);
    }
  };
  for (const op of txn.ops) {
    if (op.op === "splice") for (const run of op.insert?.content ?? []) visit(run);
    if (op.op === "mark") freshAgents.push(op.markOp.id.agent);
  }

  expect(client.files()).toHaveLength(before + 1);
  expect(freshAgents.length).toBeGreaterThan(0);
  expect(new Set(freshAgents)).toEqual(new Set(["writer"]));
  expect(mentionedSeats(txn)).toEqual(["cc/reviewer"]);
  expect(file.name).toMatch(/^writer\./);
});

test("headings and a figure survive the draft and Send, with disposable island ids", () => {
  const asset = `assets/${"a".repeat(64)}.png`;
  const saved = [
    { text: "One", marks: [], kind: "heading" },
    { text: "Two", marks: [], kind: "heading-2" },
    { text: "Three", marks: [], kind: "heading-3" },
    { text: "", marks: [], kind: "image", asset, alt: "diagram" },
  ] as unknown as ReplyBlock[];
  const blocks = replyBlocksFromDoc(replyBlocksToDoc(saved));
  const client = new Client("writer", HELLO_WORLD_BASE, []);
  const { handle } = client.comment(1, 6, "test", 1);
  client.replyMarkdown(handle, "first", "test", 2);
  client.replyBlocks(handle, blocks, "test", 3);
  expect(blocks).toEqual(saved.map(({ marks, ...b }) => ({ ...b, spans: marks })));
});

test("a figure caption stays in its slot through draft, Send, edit, and a later reply", () => {
  const asset = `assets/${"c".repeat(64)}.png`;
  const saved: ReplyBlock[] = [
    { kind: "image", asset, alt: "figure", text: "", marks: [], caption: [
      { kind: "paragraph", text: "caption", marks: [{ type: "bold", from: 0, to: 7 }] },
      { kind: "list-item", text: "source", marks: [] },
    ] },
    { kind: "heading-3", text: "After image", marks: [] },
  ];
  const client = new Client("writer", HELLO_WORLD_BASE, []);
  const { handle } = client.comment(1, 6, "test", 1);
  client.replyMarkdown(handle, "first", "test", 2);
  client.replyBlocks(handle, replyBlocksFromDoc(replyBlocksToDoc(saved)), "test", 3);
  const before = readThreads(client.doc)[0]!.replies[1]!;
  expect(before.blocks).toEqual(saved);
  client.editReplyBlocks(handle, before.handle, replyBlocksFromDoc(replyBlocksToDoc(before.blocks)), "test", 4);
  client.replyMarkdown(handle, "## Third reply", "test", 5);
  const replies = readThreads(client.doc)[0]!.replies;
  expect(replies).toHaveLength(3);
  expect(replies[1]!.blocks).toEqual(saved);
  expect(replies[2]!.blocks).toEqual([{ kind: "heading-2", text: "Third reply", marks: [] }]);
  client.retractReply(handle, before.handle, "test", 6);
  expect(readThreads(client.doc)[0]!.replies.at(-1)!.blocks[0]!.kind).toBe("heading-2");
});
