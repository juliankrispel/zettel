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
