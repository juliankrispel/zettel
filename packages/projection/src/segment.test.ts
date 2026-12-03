import { expect, test } from "vitest";
import { pid, text, marker, doc } from "@zettel/model";
import { segment } from "@zettel/test-islands/bound";

test("segment yields marker + inline items in document order with effective blockType", () => {
  const d = doc(marker(pid("b", 0), "paragraph"), text(pid("b", 1), "hi"));
  const { items } = segment(d);
  expect(items.map((i) => i.kind)).toEqual(["marker", "inline", "inline"]); // 'h','i' are 2 inline text nodes pre-merge
  expect(items[0]).toMatchObject({ kind: "marker", block: { id: pid("b", 0), blockType: "paragraph" } });
});

test("segment skips tombstoned runs (no live item, no offset advance)", () => {
  const base = doc(text(pid("b", 0), "abc"));
  const d = { ...base, store: base.store.applySplice([pid("b", 1)], [], pid("del", 0), pid("b", 0), []) }; // delete 'b'
  const chars = segment(d).items.filter((i) => i.kind === "inline");
  expect(chars).toHaveLength(2); // 'a','c'
});
