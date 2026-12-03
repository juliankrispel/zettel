import { builtinViews, createEditor, defaultKeys, markdownTyping, type Editor } from "@zettel/editor";
import { callout, highlight } from "./views.js";
import { calloutKeys } from "./keys.js";
import { calloutTypingKeys } from "./typing.js";

export { calloutDef, highlightDef } from "./definitions.js";
export { callout, highlight } from "./views.js";
export { calloutMd, highlightMd } from "./markdown.js";
export { calloutKeys, toggleCallout, unwrapEmptyCallout, toggleHighlight, flipTone } from "./keys.js";
export { calloutTyping, calloutTypingKeys } from "./typing.js";

// The editor with the callout and highlight added: the views extend the built-ins (the schema is
// derived from them), and the keys go before the defaults, which `keys` otherwise replaces.
export const createCalloutEditor = (opts: Parameters<typeof createEditor>[0] = {}): Editor => createEditor({
  views: [...builtinViews, callout, highlight],
  keys: [calloutKeys, calloutTypingKeys, markdownTyping, ...defaultKeys],
  ...opts,
});
