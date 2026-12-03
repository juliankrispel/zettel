export { serialize, deserialize } from "./serialize.js";
export { createEditor, editorSchema, builtinViews, toHtml, toMarkdown, fromHtml, fromMarkdown, walkBlocks, blockKeyAt, boundaryAfterBlock, type Editor, type BlockSpan, type Tokenize, type TokenRange } from "./editor.js";

export { view, type Block, type BlockCtx, type Island, type IslandView, type IslandRenderCtx, type PasteCtx, type Mark, type InlineObject, type View } from "@zettel/view-dom";
export {
  keymap, toggleMark, setMark, markAt, setAttr, deleteText, insertText, insertBlock, moveBlock, removeBlock, retype, setBlockAttr, markText, islandAt, split, offsetAt, blockBefore, blockAfter, atBlockStart, atBlockEnd, join, selectedBlocks, stay, defaultKeys, defaultBindings, indentListItem, outdentListItem, outdentFirstListItem, leaveEmptyListItem, joinListItem, joinAfterDetails, pullIntoListItem, splitListItem, leaveContainer, splitInContainer, toggleList, toggleTodoList, wrapInDetails, setBlockType, promptLink, intoList, todoSiblings, defaultPaste, landPaste, richHtml, claimed,
  type EditPoint, type Command, type EditorState, type BlockHandle, type Point, type EditorSelection, type Edit, type Keymap, type Clipboard, type PasteHandler, type PasteMark,
  type Sel, type CommitOrigin, type ActiveMarks, type ActiveSelection,
} from "@zettel/view-dom";
export type { Decoration, ListFamily, IslandNode } from "@zettel/projection";
// The document as a tree of blocks, as the surface reads it: what a host's serializer walks.
export { project, attrFits, type ProjTree, type ProjectOpts, type ChildNode, type BlockNode } from "@zettel/projection";
// What a host declares its own vocabulary with, and the default one to build on.
export {
  defineBlock, defineMark, defineInlineObject, defineIsland, createSchema, ROOT, defaultBlocks, defaultMarks, defaultInlineObjects, defaultDefinitions, pidEquals,
  type Schema, type Definition, type BlockDef, type MarkDef, type InlineObjectDef, type IslandDef, type AttrTypes, type AttrType, type AttrValues, type PositionId, type Doc, type Op, type Skip, type SkipSink,
  type Transaction, type Allocator, type Splice, type MarkChange, type Run, type IslandRun, type Definitions, type AttrValue,
} from "@zettel/model";
// The runs a paste builds for `landPaste`: a block's marker and its text.
export { marker, text, type MarkerRun, type TextRun } from "@zettel/model";
export { markdownWriter, type MarkdownWriter, type BlockWriter, type MarkWriter } from "@zettel/markdown";
export { markdownTyping } from "./markdown-typing.js";
export { markdownPaste } from "./markdown-paste.js";
