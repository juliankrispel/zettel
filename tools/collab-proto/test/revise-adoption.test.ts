import { test } from "node:test";
import assert from "node:assert/strict";
import { attributesAt, doc, marker, offsetOf, pid, serialize, text } from "@zettel/model";
import { Client } from "../src/client-core.ts";

test("orphan adoption stops at a deleted ancestor and writes the child to root", () => {
  const deadAncestor = pid("seed", 0);
  const replaced = pid("seed", 1);
  const child = pid("seed", 2);
  const base = doc(
    { ...marker(deadAncestor, "list"), deleted: true },
    marker(replaced, "ordered-list", {}, deadAncestor),
    marker(child, "list-item", {}, replaced),
    text(pid("seed", 3), "survivor"),
  );
  const client = new Client("agent/editor", serialize(base));

  const result = client.replaceBlockMarkdown(
    0, 1, 1, "ordered-list", deadAncestor, "", "replacement prose", "test",
  );

  const childOffset = offsetOf(client.doc, child);
  assert.notEqual(childOffset, null);
  assert.equal(attributesAt(client.doc, childOffset!)["parent"], "root");
  assert.equal(result.adopted?.hostType, "root");
});
