import { markdownWriter } from "@zettel/editor";
import { calloutDef, highlightDef } from "./definitions.js";

// A callout as a GitHub-style alert; a highlight between `==`.
export const calloutMd = markdownWriter(calloutDef, (attrs, body) =>
  `> [!${attrs.tone ?? "info"}]\n` + body.split("\n").map((l) => (l === "" ? ">" : `> ${l}`)).join("\n"));
export const highlightMd = markdownWriter(highlightDef, () => ["==", "=="]);
