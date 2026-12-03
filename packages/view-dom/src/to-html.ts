import { defaultSchema, type Doc, type Schema } from "@zettel/model";
import { project } from "@zettel/projection";
import { renderInert } from "./render.js";
import type { View } from "./islands/island-view.js";

// What render.ts writes for editing: the block's keys (`id` beside `data-z`), a shadow's and a
// slot's keys, an island's key, and editability. An attribute a view wrote stays.
const BOOKKEEPING = ["data-z", "data-z-shadow", "data-z-slot", "data-z-island", "contenteditable"];

/** The document as HTML: what the views (`defaultViews` when omitted, read against `defaultSchema`)
 *  draw when told they draw output (`ctx.editable` false), less render.ts's own attributes. Needs a
 *  `document`. NOT sanitised: the HTML is what the views draw, and a view that writes attributes or
 *  elements from document data is responsible for them. */
export const toHtml = (doc: Doc, { schema = defaultSchema, views }: { schema?: Schema | undefined; views?: readonly View[] | undefined } = {}): string => {
  const root = renderInert(project(doc, undefined, { schema }), { views, editable: false });
  for (const el of root.querySelectorAll("*")) {
    if (el.hasAttribute("data-z")) el.removeAttribute("id");
    for (const name of BOOKKEEPING) el.removeAttribute(name);
    // A parser drops a newline straight after <pre>: write one more, so the text keeps its own.
    if (el.tagName === "PRE" && el.firstChild instanceof Text && el.firstChild.data.startsWith("\n")) el.prepend("\n");
  }
  return root.innerHTML;
};
