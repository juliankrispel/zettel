// @zettel/editor-core -- the DOM-free editing core: transaction loop, intent planner, commands,
// anchor-backed undo selection, and headless EditingSession. Zero DOM surface
// (enforced by txn-loop.purity.test.ts).
export {
  createTxnLoop,
  type TxnLoop,
  type CommitOrigin,
  type CommitListener,
  type CaretAnchorSpan,
  type ApplyExternalHooks,
} from "./txn-loop.js";

export { OBJECT_REPLACEMENT, blockModelTextOf } from "./block-text.js";

export {
  clampSel,
  anchorsOf,
  resolveAnchors,
  type Sel,
  type AnchorSel,
  type ActiveSelection,
} from "./selection-model.js";

export {
  createUndoSelectionStore,
  lastTargetUnit,
  lastCommitUnit,
  type UndoSelectionRecord,
  type UndoSelectionStore,
} from "./undo-selection.js";

export {
  kindAt,
  keptMarker,
  lineBeside,
  planEdit,
  intentOf,
  rangeFullyMarked,
  isComposition,
  type SplitSibling,
  type Intent,
} from "./input.js";

export {
  keymap,
  attrsOf,
  offsetAt,
  blockBefore,
  blockAfter,
  selectedBlocks,
  stay,
  combine,
  atBlockStart,
  atBlockEnd,
  join,
  backspaceAtLineStart,
  deleteAtLineEnd,
  split,
  deleteText,
  insertText,
  insertBlock,
  moveBlock,
  removeBlock,
  retype,
  setBlockAttr,
  markText,
  islandAt,
  setAttr,
  markAt,
  toggleMark,
  setMark,
  type Command,
  type Clipboard,
  type PasteHandler,
  type EditorState,
  type BlockHandle,
  type Point,
  type EditorSelection,
  type EditPoint,
  type Edit,
  type Keymap,
} from "./commands.js";

export {
  createBlockHandles,
  selectionAt,
  buildStateWith,
  buildEditorState,
  selOfEditSelection,
  pointsOfSel,
  pendingMarkOpsFor,
  createSession,
  type BuildStateOpts,
  type SessionOptions,
  type EditingSession,
} from "./session.js";
