import { defaultSchema, type Doc, type Schema } from "@zettel/model";
import { project } from "@zettel/projection";
import { renderInert, viewOwned } from "./render.js";
import type { View } from "./islands/island-view.js";

// What render.ts writes for editing: the block's keys (`id` beside `data-z`), a shadow's and a
// slot's keys, an island's key, and editability. An attribute a view wrote stays.
const BOOKKEEPING = ["data-z", "data-z-shadow", "data-z-slot", "data-z-island", "contenteditable"];

/** The document as HTML, drawn by the views that draw the editor (`defaultViews` when omitted,
 *  read against `defaultSchema`), less the editing: render.ts's own attributes, and every node a
 *  block view drew around its text (its controls). Islands stay whole. Needs a `document`. */
export const toHtml = (doc: Doc, { schema = defaultSchema, views }: { schema?: Schema | undefined; views?: readonly View[] | undefined } = {}): string => {
  const root = renderInert(project(doc, undefined, { schema }), { views });
  const nodes: Node[] = [];
  const walker = document.createTreeWalker(root);
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) nodes.push(n);
  for (const node of nodes) {
    if (viewOwned.has(node)) node.parentNode?.removeChild(node);
    else if (node instanceof Element) {
      if (node.hasAttribute("data-z")) node.removeAttribute("id");
      for (const name of BOOKKEEPING) node.removeAttribute(name);
    }
  }
  return root.innerHTML;
};
