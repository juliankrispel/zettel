// Commands and types live in the DOM-free @zettel/editor-core (ADR-0003); this module specializes
// the view-carrying types to DOM `View` so public signatures name `EditorState` (not `EditorState<V>`),
// and provides the 2-line DOM `KeyboardEvent` spelling helper.
import type { AttrTypes, AttrValue, AttrValues, BlockDef, MarkDef, Op, PositionId } from "@zettel/model";
import {
  keymap as coreKeymap,
  stay as coreStay,
  backspaceAtLineStart as coreBackspaceAtLineStart,
  deleteAtLineEnd as coreDeleteAtLineEnd,
  setAttr as coreSetAttr,
  toggleMark as coreToggleMark,
  setMark as coreSetMark,
  markAt as coreMarkAt,
  blockBefore as coreBlockBefore,
  blockAfter as coreBlockAfter,
  selectedBlocks as coreSelectedBlocks,
  join as coreJoin,
  split as coreSplit,
  deleteText as coreDeleteText,
  insertText as coreInsertText,
  insertBlock as coreInsertBlock,
  moveBlock as coreMoveBlock,
  removeBlock as coreRemoveBlock,
  retype as coreRetype,
  setBlockAttr as coreSetBlockAttr,
  markText as coreMarkText,
  islandAt as coreIslandAt,
  type BlockHandle,
  type Command as CoreCommand,
  type Edit,
  type EditorState as CoreEditorState,
  type Keymap as CoreKeymap,
  type PasteHandler as CorePasteHandler,
  type Point,
} from "@zettel/editor-core";
import type { View } from "./islands/island-view.js";

export type Command = CoreCommand<View>;
export type EditorState = CoreEditorState<View>;
export type Keymap = CoreKeymap<View>;
export type PasteHandler = CorePasteHandler<View>;

export const keymap = (bindings: Record<string, readonly Command[]>): Keymap => coreKeymap(bindings);
export const stay: Command = coreStay;
export const backspaceAtLineStart: Command = coreBackspaceAtLineStart;
export const deleteAtLineEnd: Command = coreDeleteAtLineEnd;
export const blockBefore = (state: EditorState, block: BlockHandle): BlockHandle | undefined => coreBlockBefore(state, block);
export const blockAfter = (state: EditorState, block: BlockHandle): BlockHandle | undefined => coreBlockAfter(state, block);
export const selectedBlocks = (state: EditorState): readonly BlockHandle[] => coreSelectedBlocks(state);
export const join = (state: EditorState, block: BlockHandle): Edit | null => coreJoin(state, block);
export const split = <A extends AttrTypes = {}>(state: EditorState, as?: {
  readonly block: BlockDef<A>;
  readonly attrs?: Partial<AttrValues<A>> | undefined;
  readonly parent?: BlockHandle | undefined;
  readonly takeChildren?: boolean | undefined;
}): Edit | null => coreSplit(state, as);
export const deleteText = (state: EditorState, block: BlockHandle, from: number, to: number): Edit | null => coreDeleteText(state, block, from, to);
export const insertText = (state: EditorState, block: BlockHandle, offset: number, text: string): Edit | null => coreInsertText(state, block, offset, text);
export const insertBlock = <A extends AttrTypes>(state: EditorState, where: BlockHandle | Point, def: BlockDef<A>, as?: {
  readonly parent?: BlockHandle | PositionId | undefined;
  readonly attrs?: ([keyof A] extends [never] ? never : AttrValues<A>) | undefined;
  readonly text?: string | undefined;
}): (Edit & { readonly id: PositionId; readonly ops: readonly Op[] }) | null => coreInsertBlock(state, where, def, as);
export const moveBlock = (state: EditorState, block: BlockHandle, parent: BlockHandle | PositionId | undefined): Edit | null => coreMoveBlock(state, block, parent);
export const removeBlock = (state: EditorState, block: BlockHandle): Edit | null => coreRemoveBlock(state, block);
export const retype = (state: EditorState, block: BlockHandle, def: BlockDef): Edit | null => coreRetype(state, block, def);
export const setBlockAttr = <A extends AttrTypes, K extends keyof A & string>(state: EditorState, block: BlockHandle, def: BlockDef<A>, name: K, value: AttrValue<A[K]>): Edit | null => coreSetBlockAttr(state, block, def, name, value);
export function markText(state: EditorState, block: BlockHandle, from: number, to: number, mark: MarkDef<undefined>): Edit | null;
export function markText<V extends "string" | "number" | "boolean">(state: EditorState, block: BlockHandle, from: number, to: number, mark: MarkDef<V>, value: AttrValue<V>): Edit | null;
export function markText(state: EditorState, block: BlockHandle, from: number, to: number, mark: MarkDef, value?: unknown): Edit | null {
  return value === undefined
    ? coreMarkText(state, block, from, to, mark as MarkDef<undefined>)
    : coreMarkText(state, block, from, to, mark as MarkDef<"string" | "number" | "boolean">, value as never);
}
export const islandAt = (state: EditorState, block: BlockHandle, offset: number): { readonly id: PositionId; readonly type: string } | undefined => coreIslandAt(state, block, offset);
export const setAttr = <A extends AttrTypes, K extends keyof A & string>(
  block: BlockDef<A>,
  name: K,
  value: AttrValue<A[K]>,
): Command => coreSetAttr(block, name, value);
export function toggleMark(mark: MarkDef<undefined>): Command;
export function toggleMark<V extends "string" | "number" | "boolean">(mark: MarkDef<V>, value: AttrValue<V>): Command;
export function toggleMark(mark: MarkDef, value?: unknown): Command {
  return value === undefined ? coreToggleMark(mark as MarkDef<undefined>) : coreToggleMark(mark as MarkDef<"string" | "number" | "boolean">, value as never);
}
export const setMark = <V extends "string" | "number" | "boolean">(
  mark: MarkDef<V>,
  value: AttrValue<V> | null,
): Command => coreSetMark(mark, value);
export function markAt(state: EditorState, mark: MarkDef<undefined>): boolean;
export function markAt<V extends "string" | "number" | "boolean">(state: EditorState, mark: MarkDef<V>): AttrValue<V> | undefined;
export function markAt(state: EditorState, mark: MarkDef): unknown {
  return mark.value === undefined
    ? coreMarkAt(state, mark as MarkDef<undefined>)
    : coreMarkAt(state, mark as MarkDef<"string" | "number" | "boolean">);
}

// A keydown in the spelling `keymap` reads.
export const keyOf = (e: KeyboardEvent): string =>
  `${e.metaKey || e.ctrlKey ? "Mod-" : ""}${e.altKey ? "Alt-" : ""}${e.shiftKey ? "Shift-" : ""}${e.key.length === 1 ? e.key.toLowerCase() : e.key}`;

export {
  attrsOf,
  offsetAt,
  combine,
  atBlockStart,
  atBlockEnd,
  type Clipboard,
  type BlockHandle,
  type Point,
  type EditorSelection,
  type EditPoint,
  type Edit,
} from "@zettel/editor-core";
