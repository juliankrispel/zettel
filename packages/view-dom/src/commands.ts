import { addMark, attributesAt, offsetOf, removeMark, type AttrTypes, type AttrValue, type AttrValues, type Doc, type MarkDef, type Op, type PositionId, type Schema } from "@zettel/model";
import { rangeFullyMarked } from "./input.js";

// What a host binds to a key. Null: not mine, the next command is asked. `{}`: mine, nothing changes.
export type Command = (state: EditorState) => Edit | null;

// What a command is handed: one surface's document, read at the moment the key arrived.
export interface EditorState {
  readonly doc: Doc;
  readonly schema: Schema;
  readonly selection: Selection;
  /** Set only after a mark was toggled at this cursor: the marks the next typed text gets. */
  readonly nextMarks?: ReadonlySet<string>;
  /** A fresh id for an op. One left unused leaves a harmless gap. */
  id(): PositionId;
}

// One block, as this state reads it. `text` reads an island or inline object as U+FFFC, so its
// length is `length`: positions, not characters.
export interface BlockHandle {
  readonly id: PositionId;
  readonly type: string;
  readonly attrs: AttrValues<AttrTypes>;
  readonly text: string;
  readonly length: number;
  readonly isEmpty: boolean;
}
export interface Point { readonly block: BlockHandle; readonly offset: number }
// `start`/`end` are the range in document order; `anchor`/`focus` are the same two points as the
// user selected them, which is what a command passes back to keep the direction.
export type Selection =
  | { readonly kind: "cursor"; readonly block: BlockHandle; readonly offset: number }
  | { readonly kind: "range"; readonly anchor: Point; readonly focus: Point; readonly start: Point; readonly end: Point }
  | { readonly kind: "island"; readonly island: { readonly id: PositionId; readonly type: string } };

// What a command asks for. Ops are one undo step, and `selection` is where the selection goes
// after them (omitted: it stays as the state had it). Without ops, `nextMarks` arms the marks the
// next typed text gets. In this slice `selection` is read only with ops, `nextMarks` only without.
export interface Edit {
  readonly ops?: readonly Op[];
  readonly selection?: Selection;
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
  const out: Record<string, readonly Command[]> = {};
  for (const [key, commands] of Object.entries(bindings)) {
    const k = spell(key);
    out[k] = [...(Object.hasOwn(out, k) ? out[k] ?? [] : []), ...commands];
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

// A selection as document offsets, `backward` when the focus is before the anchor.
export const offsetsOf = (doc: Doc, s: Selection): { lo: number; hi: number; backward?: boolean } => {
  if (s.kind === "island") {
    const lo = at(doc, s.island.id);
    return { lo, hi: lo + 1 };
  }
  if (s.kind === "cursor") {
    const lo = offsetAt(doc, s);
    return { lo, hi: lo };
  }
  const lo = offsetAt(doc, s.start), hi = offsetAt(doc, s.end);
  return offsetAt(doc, s.anchor) > offsetAt(doc, s.focus) ? { lo, hi, backward: true } : { lo, hi };
};

// Over a range: removes the mark when every position has it, else adds it over all of it. At a
// cursor: toggles it in the marks the next typed text gets.
export const toggleMark = (mark: MarkDef<undefined>): Command => (state) => {
  const { doc, schema, selection: s } = state;
  if (s.kind === "island") return null;
  if (s.kind === "cursor") {
    const on = attributesAt(doc, offsetAt(doc, s));
    const next = new Set(state.nextMarks ?? Object.keys(schema.data.marks).filter((name) => schema.data.marks[name]?.value === undefined && on[name] === true));
    if (!next.delete(mark.name)) next.add(mark.name);
    return { nextMarks: next };
  }
  const lo = offsetAt(doc, s.start), hi = offsetAt(doc, s.end);
  const op = rangeFullyMarked(doc, lo, hi, mark.name)
    ? removeMark(doc, lo, hi, mark.name, state.id(), undefined, schema)
    : addMark(doc, lo, hi, mark.name, state.id(), undefined, undefined, schema);
  return { ops: [op], selection: s };
};

// Over a range: sets the mark's value on all of it, or removes the mark for null.
export const setMark = <V extends "string" | "number" | "boolean">(mark: MarkDef<V>, value: AttrValue<V> | null): Command => (state) => {
  const { doc, schema, selection: s } = state;
  if (s.kind !== "range") return null;
  const lo = offsetAt(doc, s.start), hi = offsetAt(doc, s.end);
  const op = value === null
    ? removeMark(doc, lo, hi, mark.name, state.id(), undefined, schema)
    : addMark(doc, lo, hi, mark.name, state.id(), value, undefined, schema);
  return { ops: [op], selection: s };
};
