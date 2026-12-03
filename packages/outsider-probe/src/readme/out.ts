import { builtinViews, toHtml, toMarkdown, type Editor } from "@zettel/editor";
import { callout, calloutMd, highlight, highlightMd } from "../index.js";

// The document of an editor made by `createCalloutEditor`, out. HTML is drawn by the same views
// the editor draws with; Markdown spells the callout and the highlight with their writers.
export const save = (editor: Editor): { html: string; markdown: string } => ({
  html: toHtml(editor.doc, { schema: editor.schema, views: [...builtinViews, callout, highlight] }),
  markdown: toMarkdown(editor.doc, { schema: editor.schema, writers: [calloutMd, highlightMd] }),
});
