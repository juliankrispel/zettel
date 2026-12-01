import { addMark, applyOp, attributesAt, indent, offsetOf, pidEquals, removeMark, spliceAt, text, type AttrTypes, type AttrValue, type AttrValues, type Doc, type MarkDef, type Op, type PositionId, type Schema } from "@zettel/model";
import { rangeFullyMarked } from "./input.js";

// What a host binds to a key. Null: not mine, the next command is asked. `{}`: mine, nothing changes.
export type Command = (state: EditorState) => Edit | null;

// What a command is handed: one surface's document, read at the moment the key arrived.
export interface EditorState {
  readonly doc: Doc;
  readonly schema: Schema;
  readonly selection: EditorSelection;
  /** The blocks at the top level, as the surface draws them. */
  readonly blocks: readonly BlockHandle[];
  /** Set only after a mark was toggled at this cursor: the marks the next typed text gets. */
  readonly nextMarks?: ReadonlySet<string>;
  /** A fresh id for an op. One left unused leaves a harmless gap. */
  id(): PositionId;
}

// One block, as this state reads it. `text` reads an island or inline object as U+FFFC, so its
// length is `length`: positions, not characters. `parent` and `children` are where the surface
// draws it, which can differ from where it is stored; a container the reading made up to repair
// the document has no id and is skipped.
export interface BlockHandle {
  readonly id: PositionId;
  readonly type: string;
  readonly attrs: AttrValues<AttrTypes>;
  readonly text: string;
  readonly length: number;
  readonly isEmpty: boolean;
  /** The block it is drawn inside; undefined at the top level. */
  readonly parent: BlockHandle | undefined;
  /** The blocks drawn inside it, in order. */
  readonly children: readonly BlockHandle[];
}
export interface Point { readonly block: BlockHandle; readonly offset: number }
// `start`/`end` are the range in document order; `anchor`/`focus` are the same two points as the
// user selected them, which is what a command passes back to keep the direction.
export type EditorSelection =
  | { readonly kind: "cursor"; readonly block: BlockHandle; readonly offset: number }
  | { readonly kind: "range"; readonly anchor: Point; readonly focus: Point; readonly start: Point; readonly end: Point }
  | { readonly kind: "island"; readonly island: { readonly id: PositionId; readonly type: string } };

// A place in the document after an edit, named by block so it can name a block the edit's ops
// moved. `offset` counts positions in that block.
export interface EditPoint { readonly block: PositionId; readonly offset: number }

// What a command asks for. Ops are one undo step, and `selection` is where the selection goes
// after them (omitted, or naming a block the document no longer holds: it stays as the state had
// it), a caret when `focus` is omitted; without ops, `selection` only moves it. With neither,
// `nextMarks` arms the schema's plain marks it names for the next typed text.
export interface Edit {
  readonly ops?: readonly Op[];
  readonly selection?: { readonly anchor: EditPoint; readonly focus?: EditPoint };
  readonly nextMarks?: ReadonlySet<string>;
}

export interface Keymap { readonly bindings: Readonly<Record<string, readonly Command[]>> }

const MODIFIERS = ["Mod", "Alt", "Shift"] as const;

// A key string in its one spelling: `Mod-`, `Alt-`, `Shift-` in that order, then the key, lowercased
// when it is one character; or `input:` and a beforeinput type.
const spell = (key: string): string => {
  if (key.startsWith("input:")) {
    if (key.length > "input:".length) return key;
  } else {
    let rest = key;
    for (const m of MODIFIERS) if (rest.startsWith(`${m}-`) && rest.length > m.length + 1) rest = rest.slice(m.length + 1);
    if (rest === "-" || (rest !== "" && !rest.includes("-"))) return key.slice(0, key.length - rest.length) + (rest.length === 1 ? rest.toLowerCase() : rest);
  }
  throw new Error(`keymap: cannot read the key "${key}": write Mod-, Alt-, Shift- in that order, then the key, or input: and a beforeinput type`);
};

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

// A point's offset in its document.
export const offsetAt = (doc: Doc, p: Point): number => at(doc, p.block.id) + 1 + p.offset;

// The drawn block nearest `block` in document order on one side, containers included.
const nearest = (state: EditorState, block: BlockHandle, side: 1 | -1): BlockHandle | undefined => {
  const here = at(state.doc, block.id);
  let best: { block: BlockHandle; distance: number } | undefined;
  const visit = (blocks: readonly BlockHandle[]): void => {
    for (const b of blocks) {
      const distance = (at(state.doc, b.id) - here) * side;
      if (distance > 0 && (best === undefined || distance < best.distance)) best = { block: b, distance };
      visit(b.children);
    }
  };
  visit(state.blocks);
  return best?.block;
};
export const blockBefore = (state: EditorState, block: BlockHandle): BlockHandle | undefined => nearest(state, block, -1);
export const blockAfter = (state: EditorState, block: BlockHandle): BlockHandle | undefined => nearest(state, block, 1);

// A cursor at its block's first or last position.
export const atBlockStart = (s: EditorSelection): boolean => s.kind === "cursor" && s.offset === 0;
export const atBlockEnd = (s: EditorSelection): boolean => s.kind === "cursor" && s.offset === s.block.length;

// Joins `block` onto the block before it: its text follows that block's text, its children become
// that block's children, and the caret lands at the join. Null when nothing is before it, when
// a block the surface does not draw is between them, when the block before holds no text of its
// own, or when the schema does not let that block hold the children.
export const join = (state: EditorState, block: BlockHandle): Edit | null => {
  const { doc, schema } = state;
  const before = blockBefore(state, block);
  const stored = doc.store.blockAt(at(doc, block.id));
  if (before === undefined || stored === null || !pidEquals(stored, before.id) || schema.block(before.type)?.text === false) return null;
  if (block.children.some((child) => !schema.canContain(before.type, child.type))) return null;
  return {
    ops: [...block.children.map((child) => indent(doc, child.id, before.id, state.id())), spliceAt(doc, at(doc, block.id), 1, [], undefined, undefined, state.id())],
    selection: { anchor: { block: before.id, offset: before.length } },
  };
};

// Over a range: removes the mark when every position has it, else adds it over all of it. At a
// cursor: toggles it in the marks the next typed text gets.
export const toggleMark = (mark: MarkDef<undefined>): Command => (state) => {
  const { doc, schema, selection: s } = state;
  if (s.kind === "island") return null;
  if (s.kind === "cursor") {
    // The marks a character typed at the caret would get anyway, read off one typed in a copy.
    const at = offsetAt(doc, s);
    const typed = attributesAt(applyOp(doc, spliceAt(doc, at, 0, [text(state.id(), "x")])), at);
    const next = new Set(state.nextMarks ?? Object.keys(schema.data.marks).filter((name) => schema.data.marks[name]?.value === undefined && typed[name] === true));
    if (!next.delete(mark.name)) next.add(mark.name);
    return { nextMarks: next };
  }
  const lo = offsetAt(doc, s.start), hi = offsetAt(doc, s.end);
  const op = rangeFullyMarked(doc, lo, hi, mark.name)
    ? removeMark(doc, lo, hi, mark.name, state.id(), undefined, schema)
    : addMark(doc, lo, hi, mark.name, state.id(), undefined, undefined, schema);
  return { ops: [op] };
};

// Over a range: sets the mark's value on all of it, or removes the mark for null.
export const setMark = <V extends "string" | "number" | "boolean">(mark: MarkDef<V>, value: AttrValue<V> | null): Command => (state) => {
  const { doc, schema, selection: s } = state;
  if (s.kind !== "range") return null;
  const lo = offsetAt(doc, s.start), hi = offsetAt(doc, s.end);
  const op = value === null
    ? removeMark(doc, lo, hi, mark.name, state.id(), undefined, schema)
    : addMark(doc, lo, hi, mark.name, state.id(), value, undefined, schema);
  return { ops: [op] };
};
