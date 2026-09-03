import { test, expect, beforeAll } from "vitest";
import { doc, marker, pid, serialize, text, tx } from "@zettel/model";
import { commentThreadIsland, registerCommentIsland, setResolved } from "@zettel/island-comment";
import { readThreads } from "@zettel/marginalia";
import { Client } from "./client-core.js";

beforeAll(() => registerCommentIsland());

test("Client.recordThread files one island-file under the client's seat and the reply lands on it", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "prose")));
  const c = new Client("cc/x", base);
  const { file, handle } = c.recordThread("post", 1_785_000_000_000);
  const env = JSON.parse(file.json) as { ops: { op: string }[]; meta: { origin: string; agent: string } };
  expect(env.ops.map((o) => o.op)).toEqual(["island-file"]);
  expect(env.meta).toMatchObject({ origin: "comment", agent: "cc/x" });
  c.replyMarkdown(handle, "hello @julian", "post", 1_785_000_000_001, ["julian"]);
  const row = readThreads(c.doc).find((t) => t.handle === handle)!;
  expect(row.scope).toBe("record");
  expect(row.replies[0]!.text).toBe("hello @julian");
});

test("commitLocal keeps the placed comment-thread resolve bytes unchanged", () => {
  const thread = pid("thread", 0);
  const c = new Client("cc/x", serialize(doc(commentThreadIsland(thread, doc()))));
  const file = c.commitLocal(
    tx({ origin: "user", agent: "cc/x" }, setResolved(thread, pid("cc/x", 0), true)),
    "editor/dispatch",
    17,
  );

  expect(file.json).toBe('{"agent":"cc/x","meta":{"agent":"cc/x","door":"editor/dispatch","origin":"user","time":17},"ops":[{"change":{"id":{"agent":"cc/x","counter":0},"kind":"setResolved","value":true},"islandId":{"agent":"thread","counter":0},"op":"island"}],"range":"0","seq":1,"tv":0}');
});

test("commitLocal finds ownership for an unplaced record-thread resolve", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "prose")));
  const c = new Client("cc/x", base);
  const { handle } = c.recordThread("post", 16);
  const file = c.commitLocal(
    tx({ origin: "user", agent: "cc/x" }, setResolved(pid("cc/x", 0), pid("cc/x", 1), true)),
    "editor/dispatch",
    17,
  );

  expect(handle).toBe("0.Y2MveA");
  expect(file.json).toBe('{"agent":"cc/x","meta":{"agent":"cc/x","door":"editor/dispatch","origin":"user","time":17},"ops":[{"change":{"id":{"agent":"cc/x","counter":1},"kind":"setResolved","value":true},"islandId":{"agent":"cc/x","counter":0},"op":"island"}],"range":"1","seq":2,"tv":0}');
});
