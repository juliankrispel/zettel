import { attrFits, type BlockNode } from "@zettel/projection";
import { addMark, applyOp, attributesAt, findIsland, indent, isDeleted, marker, offsetOf, pidEquals, positionCount, positionIdAt, removeMark, ROOT, setIslandAttr, spliceAt, text as textRun, turnInto, type AttrType, type AttrTypes, type AttrValue, type AttrValues, type Allocator, type BlockDef, type Doc, type MarkDef, type Op, type PositionId, type Run, type Schema } from "@zettel/model";
import type { View } from "./islands/island-view.js";
import { keptMarker, kindAt, planEdit } from "./input.js";

/** What a host binds to a key. Null: not mine, the next command is asked. `{}`: mine, nothing changes. */
export type Command = (state: EditorState) => Edit | null;

/** What a paste carries: its plain text and its HTML, each "" when the clipboard holds none. */
export interface Clipboard {
  /** The plain text. */
  readonly text: string;
  /** The HTML. */
  readonly html: string;
}
/** What a host lists to handle a paste, asked as a command is: null passes to the next. */
export type PasteHandler = (clipboard: Clipboard, state: EditorState) => Edit | null;

/** What a command is handed: one surface's document, read at the moment the key arrived. */
export interface EditorState {
  /** The document. */
  readonly doc: Doc;
  /** The schema it is read by. */
  readonly schema: Schema;
  /** The views this surface draws and reads with. */
  readonly views: readonly View[];
  /** The selection, by drawn block and offset. */
  readonly selection: EditorSelection;
  /** A handle for a block the surface draws; undefined for any other id. */
  block(id: PositionId): BlockHandle | undefined;
  /** Set only after marks were armed at this cursor: the WHOLE set of value-less marks the next
   *  typed text gets. A value-less mark it does not name comes off that text. */
  readonly nextMarks?: ReadonlySet<string>;
  /** A fresh id; with `count`, the first of that many consecutive ids, as inserted text needs.
   *  One left unused leaves a harmless gap. */
  id(count?: number): PositionId;
  /** This state once `ops` are applied: the same selection, by block id and offset. A command
   *  that moves several blocks builds each move against the result of the last, calling `after`
   *  on the latest state of the chain (two calls on one state are correct, but each rebuilds the
   *  reading). Throws when a
   *  block of the selection is no longer drawn. */
  after(ops: readonly Op[]): EditorState;
}

/** One block, as this state reads it. `text` reads an island or inline object as U+FFFC, so its
 *  length is `length`: positions, not characters. `parent` and `children` are where the surface
 *  draws it, which can differ from where it is stored; a container the reading made up to repair
 *  the document has no id and is skipped. */
export interface BlockHandle {
  /** The block's id. */
  readonly id: PositionId;
  /** Its type, as its definition names it. */
  readonly type: string;
  /** The attributes its type declares that it carries with a value that fits; `attrsOf` types them. */
  readonly attrs: AttrValues<AttrTypes>;
  /** Its own text, children's excluded. */
  readonly text: string;
  /** How many positions its text holds. */
  readonly length: number;
  /** Whether its text is empty; it may still have children. */
  readonly isEmpty: boolean;
  /** The block it is drawn inside; undefined at the top level. */
  readonly parent: BlockHandle | undefined;
  /** The blocks drawn inside it, in order. */
  readonly children: readonly BlockHandle[];
}
/** The attributes `def` declares that `node` carries with a value that fits, typed by `def`;
 *  undefined when `node` is not a `def`. A host reads a block's attributes with it, off a node of
 *  `project`'s tree or a block of `editor.state`. A stored value of another type is left out, never
 *  converted. */
export const attrsOf = <A extends AttrTypes>(node: BlockNode | BlockHandle, def: BlockDef<A>): AttrValues<A> | undefined => {
  if (("blockType" in node ? node.blockType : node.type) !== def.name) return undefined;
  const out: Record<string, string | number | boolean> = {};
  for (const [name, type] of Object.entries(def.attrs)) {
    const value = node.attrs !== undefined && Object.hasOwn(node.attrs, name) ? node.attrs[name] : undefined;
    if (attrFits(value, type)) out[name] = value;
  }
  return out as AttrValues<A>;
};

/** One end of a selected range: a block and a position in its text. */
export interface Point {
  /** The block. */
  readonly block: BlockHandle;
  /** Positions from the start of its text. */
  readonly offset: number;
}
/** `start`/`end` are the range in document order; `anchor`/`focus` are the same two points as the
 *  user selected them, which is what a command passes back to keep the direction. A selected
 *  island is the one position at `offset` of `block`. */
export type EditorSelection =
  | { readonly kind: "cursor"; readonly block: BlockHandle; readonly offset: number }
  | { readonly kind: "range"; readonly anchor: Point; readonly focus: Point; readonly start: Point; readonly end: Point }
  | { readonly kind: "island"; readonly island: { readonly id: PositionId; readonly type: string }; readonly block: BlockHandle; readonly offset: number };

/** A place in the document after an edit, named by block so it can name a block the edit's ops
 *  moved. `offset` counts positions in that block. */
export interface EditPoint {
  /** The block's id. */
  readonly block: PositionId;
  /** Positions from the start of its text. */
  readonly offset: number;
}

/** What a command asks for. Ops are one undo step, and `selection` is where the selection goes
 *  after them, a caret when `focus` is omitted. With `selection` omitted, each end of the
 *  selection stays at its offset in its block, held inside that block's text, while the block is
 *  live; when an end's block is gone after the ops (removed, or joined into another), both ends
 *  follow the characters they were beside, so a caret in a joined block lands where its text went.
 *  When `selection` names a block the document no longer holds, both ends keep their document
 *  offsets, which an insert before them shifts. Without ops, `selection` only moves the
 *  selection. With neither,
 *  `nextMarks` arms, at the caret, the WHOLE set of value-less marks the next typed text carries:
 *  each it names is put on that text, and each value-less mark it does not name comes off it, even
 *  one the text would carry from its neighbours. `toggleMark` builds the set from what typed text
 *  would carry, so it changes only its one mark. Moving the selection drops the armed set. */
export interface Edit {
  /** The changes, applied as one undo step. */
  readonly ops?: readonly Op[];
  /** Where the selection goes after them; a caret at `anchor` when `focus` is omitted. */
  readonly selection?: { readonly anchor: EditPoint; readonly focus?: EditPoint };
  /** The value-less marks the next typed text carries, when there are neither ops nor a selection. */
  readonly nextMarks?: ReadonlySet<string>;
}

/** Keys bound to commands, as `keymap` makes them; a host lists keymaps in `createEditor`'s `keys`. */
export interface Keymap {
  /** Each key, in its one spelling, and its commands in the order they are asked. */
  readonly bindings: Readonly<Record<string, readonly Command[]>>;
}

const MODIFIERS = ["Mod", "Alt", "Shift"] as const;

// A key string in its one spelling: `Mod-`, `Alt-`, `Shift-` in that order, then the key, lowercased
// when it is one character; `input:` and a beforeinput type; or `text:` and the text, asked when
// that text is about to be typed at the selection.
const spell = (key: string): string => {
  if (key.startsWith("input:") || key.startsWith("text:")) {
    if (key.length > key.indexOf(":") + 1) return key;
  } else {
    let rest = key;
    for (const m of MODIFIERS) if (rest.startsWith(`${m}-`) && rest.length > m.length + 1) rest = rest.slice(m.length + 1);
    if (rest === "-" || (rest !== "" && !rest.includes("-"))) return key.slice(0, key.length - rest.length) + (rest.length === 1 ? rest.toLowerCase() : rest);
  }
  throw new Error(`keymap: cannot read the key "${key}": write Mod-, Alt-, Shift- in that order, then the key, input: and a beforeinput type, or text: and the typed text`);
};

/** Binds each key to its commands, asked in order until one returns an edit. A key is `Mod-`,
 *  `Alt-`, `Shift-` in that order, then the key as `KeyboardEvent.key` names it (`"Enter"`,
 *  `"Mod-b"`); `input:` and a `beforeinput` type; or `text:` and the text about to be typed. `Mod`
 *  is Cmd or Ctrl: a keydown with either held reads as `Mod`, on every platform. A one-character
 *  key matches in either case, so `"Mod-Shift-h"` matches the `"H"` a browser sends. Throws for a key
 *  written any other way. */
export const keymap = (bindings: Record<string, readonly Command[]>): Keymap => {
  const out: Record<string, readonly Command[]> = Object.create(null);
  for (const [key, commands] of Object.entries(bindings)) {
    const k = spell(key);
    out[k] = [...(out[k] ?? []), ...commands];
  }
  return { bindings: Object.freeze(out) };
};

// A keydown in the spelling `keymap` reads.
export const keyOf = (e: KeyboardEvent): string =>
  `${e.metaKey || e.ctrlKey ? "Mod-" : ""}${e.altKey ? "Alt-" : ""}${e.shiftKey ? "Shift-" : ""}${e.key.length === 1 ? e.key.toLowerCase() : e.key}`;

const at = (doc: Doc, id: PositionId): number => {
  const off = offsetOf(doc, id);
  if (off === null) throw new Error(`commands: the document holds no position ${id.peer}:${id.counter}`);
  return off;
};

// Where `id` stands in `doc`; null when `doc` never held it or has deleted it.
const liveAt = (doc: Doc, id: PositionId): number | null => {
  const off = offsetOf(doc, id);
  return off === null || isDeleted(doc, id) ? null : off;
};

/** A point's offset in its document. */
export const offsetAt = (doc: Doc, p: Point): number => at(doc, p.block.id) + 1 + p.offset;

/** The block just before `block` in the document, containers included; undefined when there is
 *  none or the surface does not draw it. */
export const blockBefore = (state: EditorState, block: BlockHandle): BlockHandle | undefined => {
  const id = state.doc.store.blockAt(at(state.doc, block.id));
  return id === null ? undefined : state.block(id);
};
/** The block just after `block`'s own text in the document, containers included; undefined when
 *  there is none or the surface does not draw it. */
export const blockAfter = (state: EditorState, block: BlockHandle): BlockHandle | undefined => {
  const next = at(state.doc, block.id) + 1 + block.length;
  return next < positionCount(state.doc) ? state.block(positionIdAt(state.doc, next)) : undefined;
};

/** The blocks the selection touches, in document order, as drawn: the start block, then each block
 *  after it up to and including the end block. Containers are included. */
export const selectedBlocks = (state: EditorState): readonly BlockHandle[] => {
  const s = state.selection;
  if (s.kind !== "range") return [s.block];
  const out: BlockHandle[] = [];
  for (let id: PositionId | null = s.end.block.id; id !== null; id = state.doc.store.blockAt(at(state.doc, id))) {
    const block = state.block(id);
    if (block !== undefined) out.push(block);
    if (pidEquals(id, s.start.block.id)) break;
  }
  return out.reverse();
};

/** Claims a key and changes nothing. */
export const stay: Command = () => ({});

/** Edits made from the same `state`, applied together as one undo step: each edit's ops, in the
 *  order given. Null when any edit is null. The selection is that of the last edit that names
 *  one, and the armed marks those of the last edit that arms them; none when none does. */
export const combine = (...edits: readonly (Edit | null)[]): Edit | null => {
  if (edits.includes(null)) return null;
  let selection: Edit["selection"], nextMarks: Edit["nextMarks"];
  for (const e of edits) {
    if (e?.selection !== undefined) selection = e.selection;
    if (e?.nextMarks !== undefined) nextMarks = e.nextMarks;
  }
  return { ops: edits.flatMap((e) => e?.ops ?? []), ...(selection === undefined ? {} : { selection }), ...(nextMarks === undefined ? {} : { nextMarks }) };
};

/** A cursor at its block's first position. */
export const atBlockStart = (s: EditorSelection): boolean => s.kind === "cursor" && s.offset === 0;
/** A cursor at its block's last position. */
export const atBlockEnd = (s: EditorSelection): boolean => s.kind === "cursor" && s.offset === s.block.length;

/** Joins `block` onto the block before it: its text follows that block's text, its children become
 *  that block's children, and the caret lands at the join. Null for a block the document has
 *  deleted, when no drawn block is before it, when the block before holds no text of its own, when
 *  the join would put an island next to text (an island owns its line), or when the schema does
 *  not let that block hold the children. */
export const join = (state: EditorState, block: BlockHandle): Edit | null => {
  const { doc, schema } = state;
  const off = liveAt(doc, block.id);
  if (off === null || keptMarker(doc, off, off + 1) !== null) return null;
  const before = blockBefore(state, block);
  if (before === undefined || schema.block(before.type)?.text === false) return null;
  if (block.children.some((child) => !schema.canContain(before.type, child.type))) return null;
  return {
    ops: [...block.children.map((child) => indent(doc, child.id, before.id, state.id())), spliceAt(doc, at(doc, block.id), 1, [], undefined, undefined, state.id())],
    selection: { anchor: { block: before.id, offset: before.length } },
  };
};

/** What Backspace does at the start of a line when no command claims it, planned as the editor
 *  plans it: the line joins the one before, and a block that `stays` is made again around what it
 *  holds. Toward an island it selects the island, and away from one the caret moves to the end of
 *  the line before; at the surface's first line, or beside a block
 *  that holds no text, nothing changes. Null anywhere but a cursor at a line's start. A host binds
 *  it to the keys that should delete there as Backspace does, the word and line deletes say. */
export const backspaceAtLineStart: Command = (state) => deleteAtLineEdge(state, true);
/** What Delete does at the end of a line, as `backspaceAtLineStart` does at its start: the next
 *  line joins this one; toward an island it selects it, and away from one the caret moves into the
 *  next line. */
export const deleteAtLineEnd: Command = (state) => deleteAtLineEdge(state, false);
const deleteAtLineEdge = (state: EditorState, backward: boolean): Edit | null => {
  const { doc, schema, selection: s } = state;
  if (s.kind !== "cursor" || s.offset !== (backward ? 0 : s.block.length)) return null;
  const other = backward ? blockBefore(state, s.block) : blockAfter(state, s.block);
  if (other === undefined) return {};
  const [before, after] = backward ? [other, s.block] : [s.block, other];
  if (schema.block(before.type)?.text === false || schema.block(after.type)?.text === false) return {};
  const lo = at(doc, after.id), hi = lo + 1;
  if (keptMarker(doc, lo, hi)?.at === lo) {
    const island = backward ? kindAt(doc, lo - 1) === "island" : kindAt(doc, hi) === "island";
    const [block, offset] = backward ? [before, before.length - (island ? 1 : 0)] : [after, 0];
    return { selection: { anchor: { block: block.id, offset }, ...(island ? { focus: { block: block.id, offset: offset + 1 } } : {}) } };
  }
  const alloc: Allocator = { peer: state.id().peer, alloc: (n) => Array.from({ length: n }, () => state.id()), observe: () => {} };
  const plan = planEdit(doc, alloc, { kind: "delete", lo, hi }, undefined, schema);
  return plan === null ? {} : { ops: plan.txn.ops };
};

/** Splits at the selection: a range, or a selected island, is deleted first, then what follows the
 *  caret in its block moves into a new block, and the caret lands at that block's start. The new
 *  block is the schema's text block at the top level unless `as` says otherwise: its definition,
 *  attributes and parent, and whether the split block's children move under it. Null when the
 *  schema does not let the parent hold the new block, or the new block hold those children. */
export const split = <A extends AttrTypes = {}>(state: EditorState, as?: {
  readonly block: BlockDef<A>;
  readonly attrs?: Partial<AttrValues<A>> | undefined;
  readonly parent?: BlockHandle | undefined;
  readonly takeChildren?: boolean | undefined;
}): Edit | null => {
  const { doc, schema, selection: s } = state;
  const type = as?.block.name ?? schema.textBlock;
  const children = as?.takeChildren === true ? (s.kind === "range" ? s.start.block : s.block).children : [];
  if (!schema.canContain(as?.parent?.type ?? ROOT, type) || children.some((child) => !schema.canContain(type, child.type))) return null;
  const lo = s.kind === "island" ? at(doc, s.island.id) : offsetAt(doc, s.kind === "range" ? s.start : s);
  const hi = s.kind === "island" ? lo + 1 : s.kind === "range" ? offsetAt(doc, s.end) : lo;
  const lid = hi > lo ? state.id() : undefined;
  const id = state.id();
  const ops: Op[] = [spliceAt(doc, lo, hi - lo, [marker(id, type, {}, as?.parent?.id)], undefined, undefined, lid)];
  for (const [name, value] of Object.entries(as?.attrs ?? {})) if (value !== undefined) ops.push(setIslandAttr(id, name, value, state.id()));
  for (const child of children) ops.push(indent(doc, child.id, id, state.id()));
  return { ops, selection: { anchor: { block: id, offset: 0 } } };
};

/** Deletes positions `from` to `to` of `block`'s own text; the caret lands at `from`. Null for an
 *  empty range or one outside the block, and for a block the document has deleted. */
export const deleteText = (state: EditorState, block: BlockHandle, from: number, to: number): Edit | null => {
  const off = liveAt(state.doc, block.id);
  if (off === null || from < 0 || to > block.length || from >= to) return null;
  return {
    ops: [spliceAt(state.doc, off + 1 + from, to - from, [], undefined, undefined, state.id())],
    selection: { anchor: { block: block.id, offset: from } },
  };
};

/** Inserts `text` at position `offset` of `block`'s own text; the caret lands after it. It takes the
 *  marks text typed there takes from the text around it; marks armed for the next typed text are
 *  not applied. Null for empty text, an offset that is not a whole position inside the block, a
 *  block whose definition holds no text or that the document has deleted, or a line break in a
 *  block not declared multiline. */
export const insertText = (state: EditorState, block: BlockHandle, offset: number, text: string): Edit | null => {
  const def = state.schema.block(block.type), off = liveAt(state.doc, block.id);
  if (off === null || !Number.isInteger(offset) || offset < 0 || offset > block.length || text.length === 0 || def?.text !== true || (text.includes("\n") && def.multiline !== true)) return null;
  return {
    ops: [spliceAt(state.doc, off + 1 + offset, 0, [textRun(state.id(text.length), text)])],
    selection: { anchor: { block: block.id, offset: offset + text.length } },
  };
};

// The helpers below change blocks. Each builds its ops against `state`, naming blocks by id, so
// the ops of several, built against one state, make one edit in the order they are listed; a block
// one of them makes is named by the `id` `insertBlock` returns. The schema's nesting is not
// checked: the edit as a whole is what must fit it. Each is null for a block the document has
// deleted.
const idOf = (b: BlockHandle | PositionId): PositionId => ("id" in b ? b.id : b);
// Whether a parent is one the document has deleted: a handle not live, or an id it deleted. An id
// it never held names a block this edit makes.
const deleted = (doc: Doc, b: BlockHandle | PositionId): boolean => ("id" in b ? liveAt(doc, b.id) === null : offsetOf(doc, b) !== null && isDeleted(doc, b));
// Whether `value` is one the schema's attribute `name` of `attrs` takes.
const takes = (attrs: AttrTypes | undefined, name: string, value: unknown): boolean =>
  attrs !== undefined && Object.hasOwn(attrs, name) && attrFits(value, attrs[name]!);

/** A new block of type `def` just before `where`, or at a point of a block's text, what follows the
 *  point moving into it; inside `as.parent` (the top level when undefined), with `as.attrs` and
 *  `as.text`. The caret lands at the end of its text. Null when the schema does not declare `def`
 *  or one of `as.attrs` as given, for text in a block that holds none or a line break in one not
 *  multiline, for a point that is not a whole position of its block, and for a `where` or `parent`
 *  the document has deleted. */
export const insertBlock = <A extends AttrTypes>(state: EditorState, where: BlockHandle | Point, def: BlockDef<A>, as?: {
  readonly parent?: BlockHandle | PositionId | undefined;
  readonly attrs?: ([keyof A] extends [never] ? never : AttrValues<A>) | undefined;
  readonly text?: string | undefined;
}): (Edit & { readonly id: PositionId; readonly ops: readonly Op[] }) | null => {
  const { doc } = state, d = state.schema.block(def.name), text = as?.text ?? "";
  const attrs = Object.entries<AttrValue<AttrType> | undefined>(as?.attrs ?? {}).filter(([, value]) => value !== undefined);
  const off = liveAt(doc, "offset" in where ? where.block.id : where.id);
  if (d === undefined || off === null || (as?.parent !== undefined && deleted(doc, as.parent)) || attrs.some(([name, value]) => !takes(d.attrs, name, value))) return null;
  if (text !== "" && (!d.text || (text.includes("\n") && d.multiline !== true))) return null;
  if ("offset" in where && (!Number.isInteger(where.offset) || where.offset < 0 || where.offset > where.block.length)) return null;
  const id = state.id();
  const content: Run[] = [marker(id, def.name, {}, as?.parent === undefined ? undefined : idOf(as.parent))];
  if (text !== "") content.push(textRun(state.id(text.length), text));
  const ops: Op[] = [spliceAt(doc, "offset" in where ? off + 1 + where.offset : off, 0, content)];
  for (const [name, value] of attrs) ops.push(setIslandAttr(id, name, value, state.id()));
  return { id, ops, selection: { anchor: { block: id, offset: text.length } } };
};

/** Moves `block` inside `parent` (the top level when undefined), a block this edit may make. Null
 *  when `parent`, by handle or by the id of a block the state draws, is the block or drawn inside
 *  it, and when the document has deleted either. */
export const moveBlock = (state: EditorState, block: BlockHandle, parent: BlockHandle | PositionId | undefined): Edit | null => {
  const inside = (b: BlockHandle | undefined): boolean => b !== undefined && (pidEquals(b.id, block.id) || inside(b.parent));
  const drawn = parent === undefined || "id" in parent ? parent : state.block(parent);
  if (liveAt(state.doc, block.id) === null || (parent !== undefined && (deleted(state.doc, parent) || pidEquals(idOf(parent), block.id) || inside(drawn)))) return null;
  return { ops: [indent(state.doc, block.id, parent === undefined ? ROOT : idOf(parent), state.id())] };
};

/** Deletes `block`'s marker: its text joins the block before it. Its children, if any are left,
 *  keep naming it as their parent, and the reading draws them where it draws a block whose parent
 *  is gone. Null when it holds text and the block before it is not drawn or holds no text (the
 *  document's first block included), and for a block the document has deleted. */
export const removeBlock = (state: EditorState, block: BlockHandle): Edit | null => {
  const off = liveAt(state.doc, block.id);
  const before = block.length > 0 && off !== null ? blockBefore(state, block) : undefined;
  if (off === null || (block.length > 0 && state.schema.block(before?.type ?? "")?.text !== true)) return null;
  return { ops: [spliceAt(state.doc, off, 1, [], undefined, undefined, state.id())] };
};

/** `block` becomes a `def` where it stands, its text, attributes and children kept. The edit names
 *  no selection, so the caret stays where it was, in the same block. Null when the schema does not
 *  declare `def`, and for a block the document has deleted. */
export const retype = (state: EditorState, block: BlockHandle, def: BlockDef): Edit | null =>
  state.schema.block(def.name) === undefined || liveAt(state.doc, block.id) === null ? null : { ops: [turnInto(state.doc, block.id, def.name, state.id())] };

/** Sets attribute `name` of `block`, checked against what `def` declares, not against the block's
 *  own type; it never changes the block's type. On a block of another type the attribute is
 *  stored but not shown, and nothing visible changes, until the block becomes a `def`: to make
 *  it one and set the attribute in one step, join this edit and `retype`'s, both made from the
 *  same state, with `combine`. Null when the schema's `def` declares no such attribute or does not
 *  take `value`, and for a block the document has deleted. */
export const setBlockAttr = <A extends AttrTypes, K extends keyof A & string>(state: EditorState, block: BlockHandle, def: BlockDef<A>, name: K, value: AttrValue<A[K]>): Edit | null =>
  takes(state.schema.block(def.name)?.attrs, name, value) && liveAt(state.doc, block.id) !== null ? { ops: [setIslandAttr(block.id, name, value, state.id())] } : null;

// Whether the schema declares `mark`, and `value` is of the type it declares (`true` for a plain mark).
const declares = (state: EditorState, mark: MarkDef, value: unknown): boolean => {
  const declared = state.schema.mark(mark.name);
  return declared !== undefined && (declared.value === undefined ? value === true : attrFits(value, declared.value));
};

/** Marks positions `from` to `to` of `block`'s own text with `mark`, a mark that declares no
 *  value. Null unless `from` and `to` are whole positions of the block with `from` before `to`,
 *  for a mark the schema does not declare, and for a block the document has deleted. */
export function markText(state: EditorState, block: BlockHandle, from: number, to: number, mark: MarkDef<undefined>): Edit | null;
/** Marks positions `from` to `to` of `block`'s own text with `mark` at `value`. Null unless `from`
 *  and `to` are whole positions of the block with `from` before `to`, for a mark the schema does
 *  not declare or a value of another type than it declares, and for a block the document has
 *  deleted. */
export function markText<V extends "string" | "number" | "boolean">(state: EditorState, block: BlockHandle, from: number, to: number, mark: MarkDef<V>, value: AttrValue<V>): Edit | null;
export function markText(state: EditorState, block: BlockHandle, from: number, to: number, mark: MarkDef, value: unknown = true): Edit | null {
  const off = liveAt(state.doc, block.id);
  if (off === null || !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > block.length || from >= to) return null;
  if (!declares(state, mark, value)) return null;
  return { ops: [addMark(state.doc, off + 1 + from, off + 1 + to, mark.name, state.id(), value, undefined, state.schema)] };
}

/** The island at position `offset` of `block`'s text; undefined when there is none, and for a block
 *  the document has deleted. */
export const islandAt = (state: EditorState, block: BlockHandle, offset: number): { readonly id: PositionId; readonly type: string } | undefined => {
  const off = liveAt(state.doc, block.id);
  if (off === null || !Number.isInteger(offset) || offset < 0 || offset >= block.length) return undefined;
  const hit = findIsland(state.doc, positionIdAt(state.doc, off + 1 + offset))?.island;
  return hit && { id: hit.id, type: hit.islandType };
};

/** Sets attribute `name` on each selected block of type `block`, or on the nearest block of that
 *  type a selected block is drawn inside. Null when there is none, or the schema declares no such
 *  attribute on it. */
export const setAttr = <A extends AttrTypes, K extends keyof A & string>(block: BlockDef<A>, name: K, value: AttrValue<A[K]>): Command => (state) => {
  if (!Object.hasOwn(state.schema.block(block.name)?.attrs ?? {}, name)) return null;
  const found = new Map<string, BlockHandle>();
  for (const selected of selectedBlocks(state)) {
    for (let b: BlockHandle | undefined = selected; b !== undefined; b = b.parent) {
      if (b.type !== block.name) continue;
      found.set(`${b.id.peer}:${b.id.counter}`, b);
      break;
    }
  }
  if (found.size === 0) return null;
  return { ops: [...found.values()].filter((b) => b.attrs[name] !== value).map((b) => setIslandAttr(b.id, name, value, state.id())) };
};

// The marks a character typed at the cursor would get, read off one typed in a copy.
const typedAt = (state: EditorState, cursor: Point): Readonly<Record<string, unknown>> => {
  const at = offsetAt(state.doc, cursor);
  return attributesAt(applyOp(state.doc, spliceAt(state.doc, at, 0, [textRun(state.id(), "x")])), at);
};

/** Whether the selection carries `mark`, a mark that declares no value: over a range, whether
 *  every position has it; at a cursor, whether the next typed text gets it. */
export function markAt(state: EditorState, mark: MarkDef<undefined>): boolean;
/** The value of `mark` the selection carries: over a range, the one value every position has; at
 *  a cursor, the value the next typed text gets. Undefined when there is none. */
export function markAt<V extends "string" | "number" | "boolean">(state: EditorState, mark: MarkDef<V>): AttrValue<V> | undefined;
export function markAt(state: EditorState, mark: MarkDef): unknown {
  const value = carried(state, mark);
  return mark.value === undefined ? value === true : typeof value === mark.value ? value : undefined;
}
const carried = (state: EditorState, mark: MarkDef): unknown => {
  const { doc, selection: s } = state, declared = state.schema.mark(mark.name);
  if (s.kind === "island" || declared === undefined || declared.value !== mark.value) return undefined;
  if (s.kind === "cursor") return mark.value === undefined && state.nextMarks ? state.nextMarks.has(mark.name) : typedAt(state, s)[mark.name];
  const lo = offsetAt(doc, s.start), hi = offsetAt(doc, s.end);
  const first: unknown = attributesAt(doc, lo)[mark.name];
  for (let o = lo + 1; o < hi; o++) if (attributesAt(doc, o)[mark.name] !== first) return undefined;
  return first;
};

// The text around a cursor, in its block, carrying the value `markAt` reads there (the value text
// typed at the cursor would get), as document offsets; undefined when it reads none.
const extentAt = (state: EditorState, s: EditorSelection & { kind: "cursor" }, mark: MarkDef): readonly [number, number] | undefined => {
  const value = carried(state, mark);
  if (value === undefined) return undefined;
  const first = offsetAt(state.doc, { block: s.block, offset: 0 }), end = first + s.block.length;
  let lo = offsetAt(state.doc, s), hi = lo;
  while (lo > first && attributesAt(state.doc, lo - 1)[mark.name] === value) lo--;
  while (hi < end && attributesAt(state.doc, hi)[mark.name] === value) hi++;
  return lo < hi ? [lo, hi] : undefined;
};

/** Toggles `mark`, a mark that declares no value: over a range, removed when every position has
 *  it, else added over all of it; at a cursor, toggled in the marks the next typed text gets. Null
 *  for a mark the schema does not declare, or declares with a value. */
export function toggleMark(mark: MarkDef<undefined>): Command;
/** Toggles `mark` at `value` over a range: removed when all of it carries `value`, else set to it.
 *  Null at a cursor, and for a mark the schema does not declare or declares with another value
 *  type. */
export function toggleMark<V extends "string" | "number" | "boolean">(mark: MarkDef<V>, value: AttrValue<V>): Command;
export function toggleMark(mark: MarkDef, value?: unknown): Command {
  return (state) => {
    const { doc, schema, selection: s } = state;
    if (s.kind === "island" || (s.kind === "cursor" && value !== undefined) || !declares(state, mark, value ?? true)) return null;
    if (s.kind === "cursor") {
      const typed = typedAt(state, s);
      const next = new Set(state.nextMarks ?? Object.keys(schema.data.marks).filter((name) => schema.data.marks[name]?.value === undefined && typed[name] === true));
      if (!next.delete(mark.name)) next.add(mark.name);
      return { nextMarks: next };
    }
    const lo = offsetAt(doc, s.start), hi = offsetAt(doc, s.end);
    const op = carried(state, mark) === (value ?? true)
      ? removeMark(doc, lo, hi, mark.name, state.id(), undefined, schema)
      : addMark(doc, lo, hi, mark.name, state.id(), value, undefined, schema);
    return { ops: [op] };
  };
}

/** Sets the mark's value, or removes the mark for null: over a range, on all of it; at a cursor
 *  where `markAt` reads a value, on the text around the cursor in its block that carries that
 *  value. Null at any other cursor, for a mark the schema does not declare, or a value of another
 *  type than it declares. */
export const setMark = <V extends "string" | "number" | "boolean">(mark: MarkDef<V>, value: AttrValue<V> | null): Command => (state) => {
  const { doc, schema, selection: s } = state;
  if (s.kind === "island" || (value === null ? state.schema.mark(mark.name) === undefined : !declares(state, mark, value))) return null;
  const span = s.kind === "range" ? [offsetAt(doc, s.start), offsetAt(doc, s.end)] as const : extentAt(state, s, mark);
  if (span === undefined) return null;
  const [lo, hi] = span;
  const op = value === null
    ? removeMark(doc, lo, hi, mark.name, state.id(), undefined, schema)
    : addMark(doc, lo, hi, mark.name, state.id(), value, undefined, schema);
  return { ops: [op] };
};
