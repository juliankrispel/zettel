import { createEditor, type Editor } from "@zettel/editor";
import { kit } from "@zettel/kit";
import { callout, highlight } from "./views.js";
import { calloutKeys } from "./keys.js";
import { calloutTypingKeys } from "./typing.js";

export { calloutDef, highlightDef } from "./definitions.js";
export { callout, highlight } from "./views.js";
export { calloutMd, highlightMd } from "./markdown.js";
export { calloutKeys, toggleCallout, unwrapEmptyCallout, toggleHighlight, flipTone } from "./keys.js";
export { calloutTyping, calloutTypingKeys } from "./typing.js";

// The kit's editor with the callout and highlight added: the views extend the kit's (the schema is
// derived from them), and the keys go before the kit's, which `keys` otherwise replaces.
export const createCalloutEditor = (opts: Parameters<typeof createEditor>[0] = {}): Editor => createEditor({
  ...kit,
  views: [...kit.views, callout, highlight],
  keys: [calloutKeys, calloutTypingKeys, ...kit.keys],
  ...opts,
});
