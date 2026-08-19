import { cellKey, registerTableIsland, tableIsland } from "@zettel/island-table";
import { buildQuestionRuling, readThreads } from "@zettel/marginalia";
import { apply, attributesAt, createAllocator, doc, docAtPath, marker, offsetOf, pid, text } from "@zettel/model";
import { expect, test } from "vitest";

registerTableIsland();

test("ruling a question in a table cell path-scopes its marks and anchors the discussion to the table", () => {
  const alloc = createAllocator("julian", 100);
  const table = pid("table", 0), row = pid("row", 0), column = pid("column", 0);
  const slotId = cellKey(row, column);
  const q = pid("asker", 0), list = pid("asker", 4), option = pid("asker", 5);
  const cell = doc(
    marker(q, "list-item"), text(pid("asker", 1), "Pick one"),
    marker(list, "list", {}, q), marker(option, "list-item", {}, list), text(pid("asker", 6), "Yes"),
  );
  const outer = doc(marker(pid("outer", 0), "paragraph"), tableIsland(table, [row], [column], { [slotId]: cell }));
  const path = [{ islandId: table, slotId }];
  const { txn, thread } = buildQuestionRuling(outer, "julian", alloc, {
    question: { markerId: q, markerOffset: 0, path },
    option: { markerId: option, markerOffset: 10_000, path }, // deliberately stale; id wins
    asker: "asker",
    optionText: "Yes",
  });
  const after = apply(outer, txn);
  const afterCell = docAtPath(after, path);

  expect(attributesAt(afterCell, offsetOf(afterCell, q)!)["status"]).toBe("decided");
  expect(attributesAt(afterCell, offsetOf(afterCell, option)!)["chosen"]).toBe(true);
  expect(offsetOf(after, q)).toBeNull();
  const discussion = readThreads(after).find((candidate) => candidate.handle === thread)!;
  expect(discussion.anchor?.from).toBe(offsetOf(after, table));
  expect(discussion.replies[0]!.blocks[0]!.objects?.[0]?.seat).toBe("asker");
});
