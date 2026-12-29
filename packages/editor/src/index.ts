export { serialize, deserialize, encodeTransaction, decodeTransaction } from "./serialize.js";
export { createEditor, textBlock, schemaOf, toHtml, fromHtml, docFrom, type Editor, type EditorOptions, type Extension, type DecorationSource, type Vocabulary } from "./editor.js";

export { view, type Block, type BlockCtx, type Island, type IslandView, type IslandRenderCtx, type PasteCtx, type Mark, type InlineObject, type View } from "@zettel/view-dom";
export {
  keymap, toggleMark, setMark, markAt, attrsOf, setAttr, deleteText, insertText, insertBlock, moveBlock, removeBlock, retype, setBlockAttr, markText, islandAt, split, offsetAt, blockBefore, blockAfter, atBlockStart, atBlockEnd, join, backspaceAtLineStart, deleteAtLineEnd, selectedBlocks, stay, combine, defaultPaste, landPaste, richHtml, claimed,
  type EditPoint, type Command, type EditorState, type BlockHandle, type Point, type EditorSelection, type Edit, type Keymap, type Clipboard, type PasteHandler, type PasteMark,
  type Sel, type CommitOrigin, type ActiveSelection, type Grouping, type Rect,
} from "@zettel/view-dom";
export type { Decoration, IslandNode } from "@zettel/projection";
// The document as a tree of blocks, as the surface reads it: what a host's serializer walks.
export { project, attrFits, type ProjTree, type ProjectOpts, type ChildNode, type BlockNode } from "@zettel/projection";
// What a host declares its vocabulary with.
import { anchorAt as modelAnchorAt, type Anchor, type Bias, type Doc } from "@zettel/model";

/** Creates a durable `Anchor` at live `offset` in `doc` with the given expansion `bias`. */
export const anchorAt = (doc: Doc, offset: number, bias: Bias): Anchor => modelAnchorAt(doc, offset, bias);

export {
  defineBlock, defineMark, defineInlineObject, defineIsland, createSchema, ROOT, pidEquals, resolveAnchor, apply,
  type Schema, type Definition, type BlockDef, type MarkDef, type InlineObjectDef, type IslandDef, type AttrTypes, type AttrType, type AttrValues, type PositionId, type Anchor, type Bias, type Doc, type Op, type Skip, type SkipSink,
  type Transaction, type Allocator, type Splice, type MarkChange, type Run, type IslandRun, type Definitions, type AttrValue,
} from "@zettel/model";
// The runs a paste builds for `landPaste`: a block's marker and its text.
export { marker, text, type MarkerRun, type TextRun } from "@zettel/model";
// Winning mark read, for a host that reads who marked what.
export { winningMarkAt, type MarkOp } from "@zettel/model";
