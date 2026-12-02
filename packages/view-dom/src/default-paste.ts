import { addMark, apply, highClock, marker, MAX_CLOCK, offsetOf, runLength, setIslandAttr, spliceAt, tx, type Allocator, type PositionId, type Run } from "@zettel/model";
import { declared, htmlContent, htmlPasteOf, type ListLanding, type PasteMark } from "./clipboard-html.js";
import { offsetAt, type BlockHandle, type Clipboard, type EditPoint, type Edit, type EditorState, type PasteHandler } from "./commands.js";
import { planEdit } from "./input.js";

// THE DEFAULT PASTE: what pasting does with the default vocabulary, beyond core's plain text.
//
// Clipboard HTML is read through the surface's views and lands where `landPaste` says. Plain text
// needs this handler only where a name decides it: lines in a todo item are todos, lines in a
// quote are its paragraphs, and a line's leading indentation in a list item is dropped. Anything
// else is null, and core lands it.
export const defaultPaste = (): PasteHandler => (clipboard, state) => {
  const html = htmlPasteOf(clipboard.html, clipboard.text, state.views);
  const read = html && landPaste(state, html.block, (alloc, at, parent, landing) => htmlContent(html, alloc, at, parent, landing, state.schema, state.views));
  // HTML that builds no content at all (markup with nothing this editor can place) is not a
  // paste of nothing: the plain text beside it still holds the words. An empty transaction is
  // refused by the client ("transaction allocated no ids") -- measured in WebKit on a Google Docs list.
  return read ?? plain(state, clipboard.text);
};

/** Whether the clipboard's HTML is rich for the surface's views: what `defaultPaste()` reads
 *  before any text. */
export const richHtml = (clipboard: Clipboard, state: EditorState): boolean =>
  htmlPasteOf(clipboard.html, clipboard.text, state.views) !== undefined;

/** Lands pasted content at the selection. `build` writes the content at document offset `at`,
 *  its top-level blocks under `parent`, or, when `landing` is given, as items of the caret's list.
 *  Into a list item every pasted block is an item of that list, the first joining the caret's own;
 *  into a quote, blocks are the quote's paragraphs; an empty block is replaced; the text after a
 *  range stays in its own block; the caret ends the pasted content. `block` says whether the
 *  content is blocks or inline text. Null when `build` returns null or builds nothing. */
export const landPaste = (
  state: EditorState,
  block: boolean,
  build: (alloc: Allocator, at: number, parent: PositionId | undefined, landing: ListLanding | undefined) => { content: Run[]; marks: PasteMark[] } | null,
): Edit | null => {
  const { doc, schema } = state;
  const { lo, hi, first, last, start, quote, list, box, offAt } = placeOf(state);
  const alloc = allocatorOf(state);
  // Where the pasted blocks are written: in the quote, in the list, or beside the caret's block
  // when its container takes the text block; else at the top level.
  const parent = quote ? first.id : list !== undefined ? list.id
    : first.parent !== undefined && schema.canContain(first.parent.type, schema.textBlock) ? first.parent.id : undefined;
  // Pasted blocks inside a quote go after a text block holding the quote's own text before the caret.
  const container = block && quote && lo > offAt(first) + 1;
  // The text after the range keeps its own block, of its own type.
  const endOffset = hi - offAt(last) - 1;
  const tail = block && endOffset < last.length
    ? (last.type === "blockquote" ? { type: schema.textBlock, parent: last.id } : { type: last.type, parent: last.parent?.id })
    : undefined;
  const replaceEmpty = block && !quote && lo === hi && first.isEmpty && first.children.length === 0;

  const lid = replaceEmpty || hi > lo ? alloc.alloc(1)[0]! : undefined;
  const at = replaceEmpty ? offAt(first) : lo;
  const prefixId = container ? alloc.alloc(1)[0]! : undefined;
  const prefix = prefixId === undefined ? undefined : spliceAt(doc, offAt(first) + 1, 0, [marker(prefixId, schema.textBlock, {}, first.id)]);
  // Into a list item, every pasted block becomes an item of that list: joining the caret's own
  // item, unless that item is empty and being replaced.
  const landing: ListLanding | undefined = block && list !== undefined
    ? { list: list.id, ...(replaceEmpty ? {} : { join: first.id }), ...(box ? { checked: false } : {}) }
    : undefined;
  const read = build(alloc, at + (prefix ? 1 : 0), parent, landing);
  const built = read && declared(read, schema);
  if (built === null || built.content.length === 0) return null;
  // The caret ends the pasted content, before the tail.
  const caret = endOf(built.content, prefixId === undefined ? start : { block: prefixId, offset: start.offset });
  if (tail) built.content.push(marker(alloc.alloc(1)[0]!, tail.type, {}, tail.parent));
  const ops = [spliceAt(doc, at, replaceEmpty ? 1 : hi - lo, built.content, undefined, undefined, lid)];
  if (prefix) ops.unshift(prefix);
  // The marks are placed on the document the paste makes, applied at the clock the commit will
  // carry (txn-loop.ts's `nextClock`), so the trial resolves every register as the commit will.
  const after = apply(doc, tx({ origin: "user", peer: alloc.peer, clock: Math.min(highClock(doc) + 1, MAX_CLOCK) }, ...ops));
  const markOps = built.marks.map((mark) => addMark(after, mark.from, mark.to, mark.type, alloc.alloc(1)[0]!, mark.value, undefined, schema));
  return { ops: [...ops, ...markOps], selection: { anchor: caret } };
};

// The selection as a paste reads it: the document range [lo, hi) it covers, its first and last
// blocks, where in the first it starts, and the names that decide where a paste lands.
const placeOf = (state: EditorState) => {
  const { doc, selection: s } = state;
  const offAt = (block: BlockHandle): number => offsetOf(doc, block.id)!;
  const lo = s.kind === "island" ? offsetOf(doc, s.island.id)! : offsetAt(doc, s.kind === "range" ? s.start : s);
  const hi = s.kind === "island" ? lo + 1 : s.kind === "range" ? offsetAt(doc, s.end) : lo;
  const first = s.kind === "range" ? s.start.block : s.block;
  const last = s.kind === "range" ? s.end.block : s.block;
  const list = first.type === "list-item" ? first.parent : undefined;
  return {
    lo, hi, first, last, offAt, list,
    start: { block: first.id, offset: lo - offAt(first) - 1 } satisfies EditPoint,
    quote: first.type === "blockquote",
    box: list !== undefined && typeof first.attrs["checked"] === "boolean",
  };
};

// Plain text where a name decides it; null where core's own lines are the same.
const plain = (state: EditorState, source: string): Edit | null => {
  const { lo, hi, first, start, quote, list, box } = placeOf(state);
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  // Into a list, a pasted line's leading indentation is the SOURCE's list formatting (a tab or
  // four spaces before a sub-item), never text the author wants kept in the item.
  const trims = list !== undefined && lines.some((line, i) => i > 0 && line !== line.trimStart());
  if (lines.length < 2 || !(quote || box || trims)) return null;
  const alloc = allocatorOf(state);
  const sibling = quote ? { type: state.schema.textBlock, parent: first.id } : { type: "list-item", parent: list!.id };
  const text = list === undefined ? lines.join("\n") : lines.map((line, i) => i > 0 ? line.trimStart() : line).join("\n");
  const plan = planEdit(state.doc, alloc, { kind: "paste", lo, hi, text, sibling }, undefined, undefined, state.schema);
  if (plan === null) return null;
  const content = plan.txn.ops.flatMap((op) => op.op === "splice" ? op.insert?.content ?? [] : []);
  // A todo's pasted lines are todos, as Enter there makes one: each new item gets an empty box.
  const boxes = box ? content.flatMap((run) => run.kind === "marker" ? [setIslandAttr(run.id, "checked", false, alloc.alloc(1)[0]!)] : []) : [];
  return { ops: [...plan.txn.ops, ...boxes], selection: { anchor: endOf(content, start) } };
};

// Where the caret lands once `content` is inserted at `from`: the end of its last block.
const endOf = (content: readonly Run[], from: EditPoint): EditPoint => {
  let point = from;
  for (const run of content) point = run.kind === "marker" ? { block: run.id, offset: 0 } : { block: point.block, offset: point.offset + runLength(run) };
  return point;
};

// The readers allocate as an `Allocator` does, from `state.id`.
const allocatorOf = (state: EditorState): Allocator => {
  let peer: string | undefined;
  const alloc = (n: number): PositionId[] => {
    if (n === 0) return [];
    const id = state.id(n);
    peer = id.peer;
    return Array.from({ length: n }, (_, i) => ({ peer: id.peer, counter: id.counter + i }));
  };
  return { get peer() { return peer ?? alloc(1)[0]!.peer; }, alloc, observe: () => {} };
};
