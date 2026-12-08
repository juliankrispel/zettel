// THE README'S TABLE OF WHAT THE KIT'S BLOCKS MAY CONTAIN IS READ FROM `schemaOf(kit)`.
//
// The table follows the line `<!-- kit-contains -->` in README.md and runs to its last `|` line.
// It must equal the table this test makes from the schema: a row for the top level and one per
// block, in the schema's order, each listing the blocks `canContain` allows there, in the same order.
import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineBlock, ROOT, schemaOf } from "@zettel/editor";
import { kit } from "./index.js";

const README = fileURLToPath(new URL("../../../README.md", import.meta.url));

const made = (): string => {
  const schema = schemaOf(kit), names = Object.keys(schema.data.blocks);
  const row = (label: string, parent: string): string => {
    const held = names.filter((child) => schema.canContain(parent, child));
    return `| ${label} | ${held.length === 0 ? "nothing" : held.map((n) => `\`${n}\``).join(", ")} |`;
  };
  return ["| Block | May contain |", "|---|---|", row("the top level", ROOT), ...names.map((n) => row(`\`${n}\``, n))].join("\n");
};

const written = (): string => {
  const lines = readFileSync(README, "utf8").split("\n");
  const at = lines.indexOf("<!-- kit-contains -->");
  if (at === -1) throw new Error("README.md has no <!-- kit-contains --> line");
  const table: string[] = [];
  for (let i = at + 1; i < lines.length && lines[i]!.startsWith("|"); i++) table.push(lines[i]!);
  return table.join("\n");
};

test("the README's table of what the kit's blocks may contain is what schemaOf(kit) says", () => {
  expect(written()).toBe(made());
});

test("a host block goes where the kit lists a block only when its group is that block's name", () => {
  const own = defineBlock("aside", { text: true }), grouped = defineBlock("note", { text: true, group: "paragraph" });
  const schema = schemaOf({ ...kit, definitions: [...kit.definitions, own, grouped] });
  expect(schema.canContain("blockquote", "aside")).toBe(false);
  expect(schema.canContain("blockquote", "note")).toBe(true);
});
