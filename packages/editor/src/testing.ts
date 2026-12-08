// For a host's tests: build a starting document, send keys, and read the document back as text.
import { project, type ChildNode } from "@zettel/projection";
import { doc as modelDoc, marker as modelMarker, text as modelText, pid as modelPid, type Attrs, type Doc, type MarkerRun, type PositionId, type Run, type TextRun } from "@zettel/model";
import type { Editor } from "./editor.js";

export { island, inlineObject } from "@zettel/model";

/** A position id: `peer`, the name of the peer that made it, and `counter`, that peer's count. No
 *  two positions in a document may share one, and a `text` of n characters takes its id's counter
 *  and the n - 1 after it, so space the counters of the runs that follow. */
export const pid = (peer: string, counter: number): PositionId => modelPid(peer, counter);

/** A document holding `runs` in order: each block is a `marker`, then its `text`. */
export const doc = (...runs: Run[]): Doc => modelDoc(...runs);

/** A block: `id`, its `type`, and `parent`, the id of the block it sits in (omit it for the top
 *  level). Leave `attrs` out: the block's attributes are not read from it (they are operations,
 *  made by `setAttr` or `setBlockAttr`), so pass `{}` when you give a `parent`. */
export const marker = (id: PositionId, type: string, attrs?: Attrs, parent?: PositionId): MarkerRun =>
  modelMarker(id, type, attrs, parent);

/** `s`, the text of the block whose marker comes before it, its first character at `id`. Leave
 *  `attrs` out: marks are operations too. */
export const text = (id: PositionId, s: string, attrs?: Attrs): TextRun => modelText(id, s, attrs);

/** The editor's document as it is read, one line per block as `type[attr=value] "text"`, children
 *  indented. A container the reading supplies for a block stored where it may not sit is `(type)`. */
export const outline = (editor: Editor): string => {
  const lines: string[] = [];
  const walk = (b: ChildNode, depth: number): void => {
    const attrs = b.kind === "block" ? Object.entries(b.attrs ?? {}).map(([k, v]) => `${k}=${String(v)}`).join(",") : "";
    const own = b.kind === "block" ? b.inline.map((n) => n.kind === "text" ? n.text : `{${n.kind === "island" ? n.islandType : n.objectType}}`).join("") : "";
    lines.push(`${"  ".repeat(depth)}${b.kind === "shadow" ? `(${b.blockType})` : b.blockType}${attrs && `[${attrs}]`}${own && ` "${own}"`}`);
    for (const c of b.children) walk(c, depth + 1);
  };
  for (const c of project(editor.doc, undefined, { schema: editor.schema }).children) walk(c, 0);
  return lines.join("\n");
};

const MODIFIERS = ["Mod", "Alt", "Shift"] as const;

/** Presses `key` in the editor mounted in `el`, as a browser does: a `keydown`, then, unless that
 *  keydown was default-prevented, the `beforeinput` the key makes. `key` is written as `keymap`
 *  writes it: `Mod-`, `Alt-`, `Shift-` in that order, then the key (`"Enter"`, `"Mod-b"`,
 *  `"Shift-Tab"`). `Mod` is sent as Ctrl; the editor reads Cmd or Ctrl as `Mod` on every platform.
 *  With Shift, a letter is sent as a capital (`"Mod-Shift-h"` sends `"H"`), as a browser sends it;
 *  a binding matches either case.
 *  The `beforeinput` is `insertParagraph` for Enter, `insertLineBreak` for Shift-Enter,
 *  `deleteContentBackward` for Backspace and `deleteContentForward` for Delete, each without `Mod`
 *  or `Alt`; any other key sends only the keydown. Type text with `editor.type`. Put the
 *  selection first, with `editor.select`.
 *
 *  Await it before the next key. The editor takes the events of one key press as one gesture until
 *  a microtask has run, so a key sent in the same tick as a key a command claimed is dropped. */
export const press = async (el: HTMLElement, key: string): Promise<void> => {
  const on = { Mod: false, Alt: false, Shift: false };
  let name = key;
  for (const m of MODIFIERS) if (name.startsWith(`${m}-`) && name.length > m.length + 1) { on[m] = true; name = name.slice(m.length + 1); }
  const down = new KeyboardEvent("keydown", { key: on.Shift && name.length === 1 ? name.toUpperCase() : name, ctrlKey: on.Mod, altKey: on.Alt, shiftKey: on.Shift, bubbles: true, cancelable: true });
  const inputType = on.Mod || on.Alt ? undefined
    : name === "Enter" ? (on.Shift ? "insertLineBreak" : "insertParagraph")
    : name === "Backspace" ? "deleteContentBackward" : name === "Delete" ? "deleteContentForward" : undefined;
  if (el.dispatchEvent(down) && inputType !== undefined) el.dispatchEvent(new InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true }));
  await Promise.resolve();
};
