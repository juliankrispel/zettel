// THE KIT: a vocabulary built on `@zettel/editor`'s public surface alone, as a host's own would be.
// `createEditor(kit)` is an editor with paragraphs, headings, lists, quotes, code, details, the
// inline marks and links, the keys and Markdown typing, and Markdown and todo-aware paste.
import { defaultPaste, docFrom, keymap, schemaOf, type Doc, type Schema, type SkipSink, type Vocabulary } from "@zettel/editor";
import { bindings, todoSiblings } from "./keys.js";
import { landMarkdown, markdownPaste } from "./markdown-paste.js";
import { markdownTyping } from "./markdown-typing.js";
import { toMarkdown as markdownOf, type MarkdownWriter } from "./markdown/index.js";
import { views } from "./views.js";
import { blocks } from "./vocabulary.js";

/** The kit's vocabulary: paragraphs, headings, lists, quotes, code, details, the inline marks and
 *  links, with their keys, Markdown typing and paste. Pass it to `createEditor(kit)`, or spread it
 *  into a vocabulary of your own to add or drop parts; it is frozen. */
export const kit = Object.freeze({
  textBlock: blocks.paragraph,
  views: Object.freeze([...views]),
  keys: Object.freeze([markdownTyping, keymap(bindings)]),
  paste: Object.freeze([markdownPaste, defaultPaste({ siblingAttrs: todoSiblings })]),
});
const kitSchema = schemaOf(kit);

export { blocks, marks } from "./vocabulary.js";
export { safeHref } from "./views.js";
export {
  bindings, indentListItem, outdentListItem, outdentFirstListItem, leaveMultiline, leaveEmptyListItem, leftOutOfListItem, leftIntoSummary, rightOutOfSummary, extendIntoSummary, extendOutOfSummary, deleteAtSummaryEnd, joinListItem, joinAfterDetails, removeEmptyBefore, keepDetailsBack, keepDetailsForward, pullUpFirstBlock, pullUpFirstBlockForward, pullFirstItem,
  pullIntoListItem, splitListItem, leaveContainer, enterBeforeHeading, splitInContainer, toggleList, toggleTodoList, wrapInDetails, setBlockType, promptLink,
  intoList, todoSiblings,
} from "./keys.js";
export { adjacentCompatibleLists, listFamilyOf, type ListFamily, type AdjacentCompatibleLists } from "./adjacent-lists.js";
export { markdownTyping } from "./markdown-typing.js";
export { markdownPaste } from "./markdown-paste.js";
export { markdownWriter, type MarkdownWriter, type BlockWriter, type MarkWriter } from "./markdown/index.js";

/** The CSS a host adds to its page beside an editor made with `groups: { size: 100 }`: every group
 *  the caret is not near (core marks the caret's group and its neighbours `data-z-near`) skips its
 *  rendering until it scrolls into view, except the first and the last, which Cmd+Up and Cmd+Down
 *  need drawn to put the caret in (in a skipped last group, Chromium left it on the group). A group
 *  never drawn is taken to be 3000px tall; once drawn, its own height is kept. A skipped group's
 *  text stays in the accessibility tree in Chrome on macOS (checked 2026-12-12 through the native
 *  tree; headless Chromium's CDP tree hides it); VoiceOver speech and other platforms are not
 *  checked. */
export const groupCss = "[data-z-group]:not([data-z-near], :first-child, :last-child) { content-visibility: auto; contain-intrinsic-size: auto 3000px; }";

/** The CSS a host adds beside an editor using the kit's details view: hides a closed editable
 *  details' body (`data-open` absent) while keeping its summary line and toggle visible. */
export const detailsCss = ".z-details:not([data-open]) > :not(.z-details-summary):not(.z-details-toggle) { display: none; }";

/** The document as Markdown, read against `schema` (the kit's when omitted). `writers` spell the
 *  host's own blocks and marks; what has no spelling is told to `onSkip`. Blocks are separated by
 *  a blank line, and the text ends with a newline; with no blocks to write, it is `""`. */
export const toMarkdown = (doc: Doc, opts: { readonly schema?: Schema | undefined; readonly writers?: readonly MarkdownWriter[] | undefined; readonly onSkip?: SkipSink | undefined } = {}): string =>
  markdownOf(doc, { ...opts, schema: opts.schema ?? kitSchema });

/** The document a paste of `markdown` into an empty editor of `vocabulary` makes, read as
 *  `markdownPaste` reads recognised Markdown, whether a paste would recognise it or not. */
export const fromMarkdown = (markdown: string, vocabulary: Vocabulary = kit): Doc => docFrom((state) => landMarkdown(state, markdown), vocabulary);
