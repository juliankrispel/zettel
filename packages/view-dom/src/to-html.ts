import type { Doc, Schema } from "@zettel/model";
import { project } from "@zettel/projection";
import { renderInert } from "./render.js";
import type { View } from "./islands/island-view.js";

// What render.ts writes for editing: the block's keys (`id` beside `data-z`), a shadow's and a
// slot's keys, an island's key, and editability. An attribute a view wrote stays.
const BOOKKEEPING = ["data-z", "data-z-shadow", "data-z-slot", "data-z-island", "data-z-text", "contenteditable"];

// Block-level elements that HTML forbids inside `<p>`. When a host `<p>` holds ONLY one such
// island element, unwrapping the redundant `<p>` yields valid HTML that roundtrips via `fromHtml`
// without generating empty paragraphs before and after the island.
const BLOCK_ISLAND_TAGS = new Set([
  "TABLE", "FIGURE", "DIV", "SECTION", "ARTICLE", "ASIDE", "BLOCKQUOTE", "PRE", "UL", "OL", "HR", "DETAILS",
]);

/** The document as HTML: what the views (none when omitted), read against `schema`,
 *  draw when told they draw output (`ctx.editable` false), less render.ts's own attributes. Needs a
 *  `document`. NOT sanitised: the HTML is what the views draw, and a view that writes attributes or
 *  elements from document data is responsible for them. */
export const toHtml = (doc: Doc, { schema, views }: { schema: Schema; views?: readonly View[] | undefined }): string => {
  const root = renderInert(project(doc, undefined, { schema }), { views, editable: false });
  // Unwrap `<p><table data-z-island>...</table></p>` and `<p><figure data-z-island>...</figure></p>`
  // before stripping `data-z-island`.
  for (const p of [...root.querySelectorAll("p")]) {
    if (p.childNodes.length !== 1) continue;
    const only = p.firstChild;
    if (only instanceof Element && only.hasAttribute("data-z-island") && BLOCK_ISLAND_TAGS.has(only.tagName)) {
      p.replaceWith(only);
    }
  }
  for (const el of root.querySelectorAll("*")) {
    if (el.hasAttribute("data-z")) el.removeAttribute("id");
    for (const name of BOOKKEEPING) el.removeAttribute(name);
    // A parser drops a newline straight after <pre>: write one more, so the text keeps its own.
    if (el.tagName === "PRE" && el.firstChild instanceof Text && el.firstChild.data.startsWith("\n")) el.prepend("\n");
  }
  return root.innerHTML;
};
