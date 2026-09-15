import { expect, test } from "vitest";
import { Client } from "./client-core.ts";
import { corpus } from "./corpus.ts";
import { registerCommentIsland } from "@zettel/island-comment";
import { readThreads } from "@zettel/marginalia";
import { requireIsland, parsePositionId } from "@zettel/model";

registerCommentIsland();
const asset = `assets/${"a".repeat(64)}.png`;

test("H1-H3 and an asset figure survive a SECOND reply, edit, and replay", () => {
  const c = new Client("writer", corpus("hello-world"), []);
  const { handle } = c.comment(1, 6, "test", 1);
  c.replyMarkdown(handle, "first", "test", 2);
  const first = readThreads(c.doc)[0]!.replies[0]!;
  c.replyMarkdown(handle, `# **One**\n\n## Two\n\n### Three\n\n![A diagram](${asset})`, "test", 3, [], first.handle);
  const replies = readThreads(c.doc)[0]!.replies;
  expect(replies).toHaveLength(2);
  expect(replies[0]!.text).toBe("first");
  const second = replies[1]!;
  expect(second.author).toBe("writer");
  expect(second.inReplyTo?.value).toBe(first.handle);
  expect(second.blocks.map(b => b.kind)).toEqual(["heading", "heading-2", "heading-3", "image"]);
  expect(second.blocks[0]!.marks).toContainEqual({ type: "bold", from: 0, to: 3 });
  expect(second.blocks[3]).toMatchObject({ asset, alt: "A diagram" });
  const body = requireIsland(c.doc, parsePositionId(handle)).island.slots["body"]!;
  expect([...body.store.runs()].filter(r => r.kind === "island").map(r => r.islandType)).toEqual(["figure"]);
  c.editReplyBlocks(handle, second.handle, second.blocks.map(({ marks, caption: _caption, ...b }) => ({ ...b, spans: marks })), "test", 4);
  expect(readThreads(c.doc)[0]!.replies[1]!.blocks).toEqual(second.blocks);
  // AFTER the figure, CARRYING A MARK. The figure is one body position; a reader or builder that
  // miscounts it shifts every later mark by one while the text, kinds and order all still read
  // right -- a mark is the only thing that can see it (a gate without one passed with the island's
  // position count deleted).
  c.replyMarkdown(handle, "after the **image**", "test", 5);
  c.replyMarkdown(handle, "answering the image", "test", 6, [], second.handle);
  const after = readThreads(c.doc)[0]!.replies;
  expect(after.map(r => r.blocks.map(b => b.kind).join("+"))).toEqual([
    "paragraph", "heading+heading-2+heading-3+image", "paragraph", "paragraph",
  ]);
  expect(after[2]!.text).toBe("after the image");
  expect(after[2]!.blocks[0]!.marks).toEqual([{ type: "bold", from: 10, to: 15 }]);
  expect(after[3]!.text).toBe("answering the image");
  expect(after[3]!.inReplyTo?.value).toBe(second.handle);
  expect(after[1]!.blocks[3]).toMatchObject({ asset, alt: "A diagram" });
  const replay = new Client("reader", corpus("hello-world"), c.files());
  expect(readThreads(replay.doc)).toEqual(readThreads(c.doc));
});

test("image paths are record assets; invalid metadata refuses before any file is minted", () => {
  const c = new Client("writer", corpus("hello-world"), []);
  const { handle } = c.comment(1, 6, "test", 1);
  for (const asset of [undefined, "https://example.test/a.png", "assets/../../secret", "data:image/png;base64,x"]) {
    const before = c.files();
    expect(() => c.replyBlocks(handle, [{ text: "", spans: [], kind: "image", ...(asset === undefined ? {} : { asset }) }], "test", 2)).toThrow(/asset/i);
    expect(c.files()).toEqual(before);
  }
});

test("H4-H6 refuse rather than being silently promoted to H1", () => {
  const c = new Client("writer", corpus("hello-world"), []);
  const { handle } = c.comment(1, 6, "test", 1);
  for (const level of [4, 5, 6]) {
    const before = c.files();
    expect(() => c.replyMarkdown(handle, `${"#".repeat(level)} Heading`, "test", 2)).toThrow(`heading-${level}`);
    expect(c.files()).toEqual(before);
  }
});


test("image width survives filing, editing, and replay; invalid widths refuse", () => {
  const c = new Client("writer", corpus("hello-world"), []);
  const { handle } = c.comment(1, 6, "test", 1);
  c.replyBlocks(handle, [{ kind: "image", text: "", spans: [], asset, width: 320 }], "test", 2);
  const reply = readThreads(c.doc)[0]!.replies[0]!;
  expect(reply.blocks[0]!.width).toBe(320);
  c.editReplyBlocks(handle, reply.handle, reply.blocks.map(({ marks, caption: _caption, ...b }) => ({ ...b, spans: marks, width: 240 })), "test", 3);
  const replay = new Client("reader", corpus("hello-world"), c.files());
  expect(readThreads(replay.doc)[0]!.replies[0]!.blocks[0]!.width).toBe(240);
  for (const width of [0, -1, NaN, Infinity, 1.5, 10001, "320"] as const) {
    const before = c.files();
    expect(() => c.replyBlocks(handle, [{ kind: "image", text: "", spans: [], asset, width: width as number }], "test", 4)).toThrow(/width/);
    expect(c.files()).toEqual(before);
  }
});
