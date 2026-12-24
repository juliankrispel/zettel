export { serialize, deserialize, encodeTransaction, decodeTransaction } from "./serialize.js";
export { createEditor, textBlock, schemaOf, toHtml, fromHtml, docFrom, type Editor, type EditorOptions, type Vocabulary } from "./editor.js";

export { view, type Block, type BlockCtx, type Island, type IslandView, type IslandRenderCtx, type PasteCtx, type Mark, type InlineObject, type View } from "@zettel/view-dom";
export {
  keymap, toggleMark, setMark, markAt, attrsOf, setAttr, deleteText, insertText, insertBlock, moveBlock, removeBlock, retype, setBlockAttr, markText, islandAt, split, offsetAt, blockBefore, blockAfter, atBlockStart, atBlockEnd, join, backspaceAtLineStart, deleteAtLineEnd, selectedBlocks, stay, combine, defaultPaste, landPaste, richHtml, claimed,
  type EditPoint, type Command, type EditorState, type BlockHandle, type Point, type EditorSelection, type Edit, type Keymap, type Clipboard, type PasteHandler, type PasteMark,
  type Sel, type CommitOrigin, type ActiveSelection, type Grouping,
} from "@zettel/view-dom";
export type { Decoration, IslandNode } from "@zettel/projection";
// The document as a tree of blocks, as the surface reads it: what a host's serializer walks.
export { project, attrFits, type ProjTree, type ProjectOpts, type ChildNode, type BlockNode } from "@zettel/projection";
// What a host declares its vocabulary with.
export {
  defineBlock, defineMark, defineInlineObject, defineIsland, createSchema, ROOT, pidEquals,
  type Schema, type Definition, type BlockDef, type MarkDef, type InlineObjectDef, type IslandDef, type AttrTypes, type AttrType, type AttrValues, type PositionId, type Doc, type Op, type Skip, type SkipSink,
  type Transaction, type Allocator, type Splice, type MarkChange, type Run, type IslandRun, type Definitions, type AttrValue,
} from "@zettel/model";
// The runs a paste builds for `landPaste`: a block's marker and its text.
export { marker, text, type MarkerRun, type TextRun } from "@zettel/model";
// The mark fold's parts, for a host that reads who changed what.
export { resolveAnchor, retiredSet, isLiveClaim, stampCompare, type MarkOp, type Anchor, type Stamp } from "@zettel/model";
