// THE KIT: a vocabulary built on `@zettel/editor`'s public surface alone, as a host's own would be.
// `createEditor(kit)` is an editor with paragraphs, headings, lists, quotes, code, details, the
// inline marks, links and mentions, the keys and Markdown typing, and Markdown and todo-aware paste.
import { defaultPaste, docFrom, keymap, schemaOf, type Doc, type Schema, type SkipSink, type Vocabulary } from "@zettel/editor";
import { bindings, todoSiblings } from "./keys.js";
import { landMarkdown, markdownPaste } from "./markdown-paste.js";
import { markdownTyping } from "./markdown-typing.js";
import { toMarkdown as markdownOf, type MarkdownWriter } from "./markdown/index.js";
import { views } from "./views.js";
import { blocks, marks } from "./vocabulary.js";

/** Frozen, and its lists with it: every host shares this one value, and the schema derived from it
 *  below is read once. */
export const kit = Object.freeze({
  textBlock: blocks.paragraph,
  views: Object.freeze([...views]),
  keys: Object.freeze([markdownTyping, keymap(bindings)]),
  paste: Object.freeze([markdownPaste, defaultPaste({ siblingAttrs: todoSiblings })]),
  // The marks no view draws: they are read, not shown.
  definitions: Object.freeze([marks["in-reply-to"], marks["suggest-insert"], marks["suggest-delete"]]),
});
const kitSchema = schemaOf(kit);

export { blocks, marks, inlineObjects } from "./vocabulary.js";
export { safeHref } from "./views.js";
export {
  bindings, indentListItem, outdentListItem, outdentFirstListItem, leaveEmptyListItem, leftOutOfListItem, joinListItem, joinAfterDetails,
  pullIntoListItem, splitListItem, leaveContainer, splitInContainer, toggleList, toggleTodoList, wrapInDetails, setBlockType, promptLink,
  intoList, todoSiblings,
} from "./keys.js";
export { adjacentCompatibleLists, listFamilyOf, type ListFamily, type AdjacentCompatibleLists } from "./adjacent-lists.js";
export { markdownTyping } from "./markdown-typing.js";
export { markdownPaste } from "./markdown-paste.js";
export { markdownWriter, type MarkdownWriter, type BlockWriter, type MarkWriter } from "./markdown/index.js";

/** The document as Markdown, read against `schema` (the kit's when omitted). `writers` spell the
 *  host's own blocks and marks; what has no spelling is told to `onSkip`. Blocks are separated by
 *  a blank line, and the text ends with a newline; with no blocks to write, it is `""`. */
export const toMarkdown = (doc: Doc, opts: { readonly schema?: Schema | undefined; readonly writers?: readonly MarkdownWriter[] | undefined; readonly onSkip?: SkipSink | undefined } = {}): string =>
  markdownOf(doc, { ...opts, schema: opts.schema ?? kitSchema });

/** The document a paste of `markdown` into an empty editor of `vocabulary` makes, read as
 *  `markdownPaste` reads recognised Markdown, whether a paste would recognise it or not. */
export const fromMarkdown = (markdown: string, vocabulary: Vocabulary = kit): Doc => docFrom((state) => landMarkdown(state, markdown), vocabulary);
