import { defaultBlocks, defineBlock, defineMark } from "@zettel/editor";

export const calloutDef = defineBlock("callout", {
  contains: [defaultBlocks.paragraph.name, defaultBlocks.list.name, defaultBlocks["ordered-list"].name],
  attrs: { tone: ["info", "warn"] },
});

export const highlightDef = defineMark("highlight", { expands: true, value: "string" });
