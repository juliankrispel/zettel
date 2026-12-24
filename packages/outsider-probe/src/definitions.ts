import { defineBlock, defineMark } from "@zettel/editor";
import { blocks } from "@zettel/kit";

export const calloutDef = defineBlock("callout", {
  contains: [blocks.paragraph.name, blocks.list.name, blocks["ordered-list"].name],
  attrs: { tone: ["info", "warn"] },
  stays: true,
});

export const highlightDef = defineMark("highlight", { expands: true, value: "string" });
