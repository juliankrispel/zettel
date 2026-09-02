import { test, expect, beforeAll } from "vitest";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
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
