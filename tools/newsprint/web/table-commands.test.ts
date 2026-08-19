// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { createEditor, type Editor } from "@zettel/editor";
import { cellKey, liveRowIds, resolveMerges, tableIsland, type TableProps } from "@zettel/island-table";
import { createAllocator, doc, marker, materialize, pid, serialize, text, type IslandRun } from "@zettel/model";
import { Client } from "../../collab-proto/src/client-core.ts";
import { createCommitScheduler } from "./commit-scheduler.ts";
import { createTableStructureCommands } from "./table-commands.ts";

let editor: Editor | null = null;

afterEach(() => {
  editor?.destroy();
  editor = null;
  document.body.replaceChildren();
});

test("merge and split are visible editor history units with every cell document still editable", () => {
  const island = pid("seed-table", 0);
  const row = pid("seed-row", 0);
  const left = pid("seed-column", 0);
  const right = pid("seed-column", 1);
  const cell = (agent: string, value: string) => doc(marker(pid(agent, 0), "paragraph"), text(pid(agent, 1), value));
  const seed = doc(
    marker(pid("seed", 0), "paragraph"),
    tableIsland(island, [row], [left, right], {
      [cellKey(row, left)]: cell("left", "Alpha"),
      [cellKey(row, right)]: cell("right", "Beta"),
    }),
  );
  const alloc = createAllocator("me", 0);
  const host = document.createElement("div");
  document.body.append(host);
  editor = createEditor({ agent: "me", doc: seed, alloc }).mount(host);
  const commands = createTableStructureCommands({ editor: () => editor, alloc });

  const merge = commands.mergeTableCells(island, [row], [left, right]);
  expect(host.querySelectorAll("td")).toHaveLength(1);
  expect(host.querySelector("td")?.textContent).toBe("AlphaBeta");
  expect(host.querySelectorAll("td [data-z-slot]")).toHaveLength(2);

  editor.undo();
  expect(host.querySelectorAll("td")).toHaveLength(2);
  editor.redo();
  expect(host.querySelectorAll("td")).toHaveLength(1);
  expect(host.querySelector("td")?.textContent).toBe("AlphaBeta");

  commands.splitTableMerge(island, merge);
  expect(host.querySelectorAll("td")).toHaveLength(2);
  editor.undo();
  expect(host.querySelectorAll("td")).toHaveLength(1);
  editor.redo();
  expect(host.querySelectorAll("td")).toHaveLength(2);
  expect([...host.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual(["Alpha", "Beta"]);
});

test("structural table history is persisted with the exact newly minted counter range", () => {
  const island = pid("seed-table", 0);
  const row = pid("seed-row", 0);
  const left = pid("seed-column", 0);
  const right = pid("seed-column", 1);
  const seed = doc(marker(pid("seed", 0), "paragraph"), tableIsland(island, [row], [left, right]));
  const client = new Client("me", serialize(seed));
  const alloc = createAllocator("me", 0);
  const host = document.createElement("div");
  document.body.append(host);
  editor = createEditor({ agent: "me", doc: client.doc, alloc }).mount(host);
  const posted: { name: string; json: string }[] = [];
  const scheduler = createCommitScheduler({
    commitLocal: (txn, door) => client.commitLocal(txn, door, 1_785_000_000_000),
    post: (file) => { posted.push(file); },
  });
  editor.onCommit((txn, meta) => scheduler.onCommit(txn, meta));
  const commands = createTableStructureCommands({ editor: () => editor, alloc });

  expect(() => commands.removeTableRow(island, row)).toThrow(/at least one row/i);
  const added = commands.addTableRow(island, row);
  const table = (): IslandRun => client.doc.store.runsFrom(island)[Symbol.iterator]().next().value as IslandRun;

  expect(liveRowIds(table())).toContainEqual(added);
  expect(posted[0]?.name).toBe("me.0.json");
  expect(JSON.parse(posted[0]!.json).meta.door).toBe("editor/dispatch");

  const merge = commands.mergeTableCells(island, [row], [left, right]);
  expect(resolveMerges(table().props as unknown as TableProps).merges).toHaveLength(1);
  editor.undo();
  expect(resolveMerges(table().props as unknown as TableProps).merges).toHaveLength(0);
  editor.redo();
  expect(resolveMerges(table().props as unknown as TableProps).merges).toHaveLength(1);
  commands.splitTableMerge(island, merge);
  expect(resolveMerges(table().props as unknown as TableProps).merges).toHaveLength(0);
  expect(posted.map((file) => file.name)).toEqual([
    "me.0.json",
    "me.1.json",
    "me.2.json",
    "me.3.json",
    "me.4.json",
  ]);
  expect(posted.map((file) => JSON.parse(file.json).meta.door)).toEqual(Array(5).fill("editor/dispatch"));
});

test("table deletion and paragraph insertion are structural undo units", () => {
  const island = pid("seed-table", 0);
  const row = pid("seed-row", 0);
  const column = pid("seed-column", 0);
  const seed = doc(
    marker(pid("before", 0), "paragraph"), text(pid("before", 1), "Before"),
    marker(pid("owner", 0), "paragraph"), tableIsland(island, [row], [column]),
  );
  const alloc = createAllocator("me", 0);
  const host = document.createElement("div");
  document.body.append(host);
  editor = createEditor({ agent: "me", doc: seed, alloc }).mount(host);
  const commands = createTableStructureCommands({ editor: () => editor, alloc });

  const paragraph = commands.insertParagraphAfterTable(island);
  expect(host.querySelector(`[data-z="${paragraph.agent}:${paragraph.counter}"]`)).not.toBeNull();
  expect(host.querySelectorAll("p")).toHaveLength(4);
  editor.undo();
  expect(host.querySelectorAll("p")).toHaveLength(3);
  editor.redo();
  expect(host.querySelectorAll("p")).toHaveLength(4);

  commands.deleteTable(island);
  expect(host.querySelector("table")).toBeNull();
  expect(materialize(editor.doc)).toContain("Before");
  editor.undo();
  expect(host.querySelector("table")).not.toBeNull();
  editor.redo();
  expect(host.querySelector("table")).toBeNull();
});
