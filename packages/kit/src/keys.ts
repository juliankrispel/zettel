import { atBlockEnd, atBlockStart, attrsOf, backspaceAtLineStart, blockAfter, blockBefore, combine, deleteAtLineEnd, deleteText, insertBlock, islandAt, join, markAt, moveBlock, offsetAt, pidEquals, removeBlock, retype, ROOT, selectedBlocks, setBlockAttr, setMark, split, toggleMark, type AttrTypes, type AttrValues, type BlockDef, type BlockHandle, type Command, type Edit, type EditorSelection, type EditorState, type EditPoint, type Op, type Point } from "@zettel/editor";
import { adjacentCompatibleLists, type ListFamily } from "./adjacent-lists.js";
import { HEADINGS, blocks as kitBlocks, marks } from "./vocabulary.js";

const bold = toggleMark(marks.bold);
const italic = toggleMark(marks.italic);
const underline = toggleMark(marks.underline);
const strikethrough = toggleMark(marks.strikethrough);

/** Backspace at the start of a list item that is not the first of its list joins it onto the block
 *  before, children and all; where that block cannot hold the children nothing changes. The first
 *  item is left to `outdentFirstListItem`. An item is first when the block before it is its own
 *  list. */
export const joinListItem: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || !atBlockStart(s) || s.block.type !== "list-item") return null;
  const before = blockBefore(state, s.block);
  if (before !== undefined && s.block.parent !== undefined && pidEquals(before.id, s.block.parent.id)) return null;
  if (before !== undefined && islandAtSeam(state, before, s.block)) return null;
  return join(state, s.block) ?? {};
};

/** Backspace at the start of a top-level block, just after the last block inside a details, joins it
 *  onto that block. A block that holds blocks joins its own text there only if it stays, and is
 *  made again around them (Julian 2026-12-24, 'Join it, as a paragraph does'); its empty own line
 *  is `pullUpFirstBlock`'s, and an island at the seam the editor's, which selects it. An empty
 *  block after one that ends in an island a view draws is left to the editor too. */
export const joinAfterDetails: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || !atBlockStart(s) || s.block.parent !== undefined) return null;
  const before = blockBefore(state, s.block);
  if (before === undefined || before.parent?.type !== "details") return null;
  if (s.block.children.length > 0) return s.block.isEmpty || islandAtSeam(state, before, s.block) ? null : joinStaying(state, s.block, before);
  const last = islandAt(state, before, before.length - 1);
  const drawn = last !== undefined && state.views.some(({ definition: d }) => d.kind === "island" && d.name === last.type);
  return s.block.isEmpty && drawn ? null : join(state, s.block);
};

// `host`'s own text joins onto `before`, and a block like it, its attributes kept, is made just
// after that text around the blocks it holds, as the editor makes a block that stays. Null for one
// that does not.
const joinStaying = (state: EditorState, host: BlockHandle, before: BlockHandle): Edit | null => {
  const def = state.schema.block(host.type);
  if (def?.stays !== true) return null;
  const made = insertBlock(state, { block: host, offset: host.length }, def, { parent: host.parent, attrs: attrsOf(host, def) });
  const out = made && combine(made, ...host.children.map((child) => moveBlock(state, child, made.id)), removeBlock(state, host));
  return out && { ...out, selection: { anchor: { block: before.id, offset: before.length } } };
};

/** Backspace at the start of a block right after an empty text block in the same parent deletes
 *  that block and keeps this one as it is, so Enter then Backspace at a heading's start gives the
 *  heading back (Julian 2026-12-21, 'Fix Backspace first'). (A block before this one in the
 *  same parent has no children: the block before would be its last child instead.) */
export const removeEmptyBefore: Command = (state) => {
  const s = state.selection;
  const before = s.kind === "cursor" && atBlockStart(s) ? blockBefore(state, s.block) : undefined;
  if (s.kind !== "cursor" || before === undefined || before.type !== state.schema.textBlock || !before.isEmpty) return null;
  if (before.parent === undefined ? s.block.parent !== undefined : s.block.parent === undefined || !pidEquals(before.parent.id, s.block.parent.id)) return null;
  return removeBlock(state, before);
};

/** Backspace at the start of a details' summary, and Delete at the end of a block just before a
 *  details, change nothing: joined, the details would be gone and its body moved out of it (Julian
 *  2026-12-22, 'Refuse both keys'). With an island at the seam the key is left to the editor, which
 *  selects the island or moves the caret across, as it does without a details. An empty details,
 *  its body only empty lines or none, goes on Backspace, the caret to the end of the block before;
 *  as the document's first block it becomes an empty line (Julian 2026-12-23, 'Remove it only
 *  when empty'). */
export const keepDetailsBack: Command = (state) => {
  const s = state.selection;
  const before = s.kind === "cursor" && atBlockStart(s) && s.block.type === details.name ? blockBefore(state, s.block) : null;
  if (s.kind !== "cursor" || before === null || (before !== undefined && islandAtSeam(state, before, s.block))) return null;
  // The caret, its details gone, falls to the end of the block before.
  const text = state.schema.block(state.schema.textBlock);
  if (!s.block.isEmpty || !s.block.children.every((b) => b.type === text?.name && b.isEmpty) || text === undefined) return {};
  const self = before === undefined ? retype(state, s.block, text) : removeBlock(state, s.block);
  return combine(self, ...s.block.children.map((c) => removeBlock(state, c))) ?? {};
};
// Delete at the end of an empty line just before a details in the same parent removes the line, the
// caret to the summary's start, as Backspace there does (Julian 2026-12-23, 'Remove the empty line').
export const keepDetailsForward: Command = (state) => {
  const s = state.selection;
  const next = s.kind === "cursor" && atBlockEnd(s) ? blockAfter(state, s.block) : undefined;
  if (s.kind !== "cursor" || next?.type !== details.name || islandAtSeam(state, s.block, next)) return null;
  const sibling = s.block.parent === undefined ? next.parent === undefined : next.parent !== undefined && pidEquals(s.block.parent.id, next.parent.id);
  const gone = sibling && s.block.type === state.schema.textBlock && s.block.isEmpty ? removeBlock(state, s.block) : null;
  return gone === null ? {} : { ...gone, selection: { anchor: { block: next.id, offset: 0 } } };
};

/** Backspace at the start of a block whose definition `stays`, its own line empty and blocks inside
 *  it: the first of them, when it has a line of its own, joins up into that line (Julian 2026-12-23,
 *  'Pull the first paragraph up'). Otherwise the block goes and what it holds moves out to its
 *  parent, the caret where the block was (Julian 2026-12-24, 'Let the callout go'). Made again
 *  around what it holds, as the editor makes such a block, it would come back as it was. Bound to
 *  the character delete, so a key and a phone keyboard's delete alike ask it. */
export const pullUpFirstBlock: Command = (state) => {
  const s = state.selection;
  return s.kind === "cursor" && atBlockStart(s) ? emptyLine(state, s.block) : null;
};
/** Delete at the end of the block just before such a block does the same, the caret where it was. */
export const pullUpFirstBlockForward: Command = (state) => {
  const s = state.selection;
  const next = s.kind === "cursor" && atBlockEnd(s) ? blockAfter(state, s.block) : undefined;
  return next === undefined ? null : kept(state, emptyLine(state, next));
};
// What Backspace on `host`'s empty own line does, as above; null for any other block, and where the
// join is refused (an island at the seam is left to the editor).
const emptyLine = (state: EditorState, host: BlockHandle): Edit | null => {
  const first = host.children[0];
  if (state.schema.block(host.type)?.stays !== true || !host.isEmpty || first === undefined) return null;
  // A line of its own: not, itself, an empty line over blocks, as a list always is.
  if (!(first.isEmpty && first.children.length > 0)) return join(state, first);
  return combine(...host.children.map((child) => moveBlock(state, child, host.parent)), removeBlock(state, host));
};

/** Delete at the end of a line just before a list, one that is not inside this line's block, pulls
 *  the list's first item onto the line: the item leaves its list, as Backspace at its start does,
 *  then joins, in one step (Julian 2026-12-22, 'Fix bug B'). Null where either step is refused, and
 *  where a list would change depth: the first item has children, or the list is inside an item. */
export const pullFirstItem: Command = (state) => {
  const s = state.selection;
  const next = s.kind === "cursor" && atBlockEnd(s) ? blockAfter(state, s.block) : undefined;
  const first = next?.children[0];
  if (s.kind !== "cursor" || next === undefined || first === undefined || first.children.length > 0 || next.parent?.type === listItem.name) return null;
  if ((next.parent !== undefined && pidEquals(next.parent.id, s.block.id)) || (next.type !== kitBlocks.list.name && next.type !== kitBlocks["ordered-list"].name)) return null;
  const out = outdent(state, first)?.ops;
  if (out === undefined) return null;
  const after = state.after(out);
  const moved = after.block(first.id);
  const joined = moved === undefined ? null : join(after, moved);
  return joined?.ops === undefined ? null : { ops: [...out, ...joined.ops], ...(joined.selection === undefined ? {} : { selection: joined.selection }) };
};

/** Delete at the end of a list item pulls the block that follows it into it when that block holds
 *  its own text: a list item, paragraph or heading. Before anything else (a nested list, a quote,
 *  a level-2 or level-3 heading) nothing changes. */
export const pullIntoListItem: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || !atBlockEnd(s) || s.block.type !== "list-item") return null;
  const next = blockAfter(state, s.block);
  if (next === undefined || islandAtSeam(state, s.block, next)) return null;
  return ["list-item", "paragraph", "heading"].includes(next.type) ? join(state, next) ?? {} : {};
};

// Whether joining `block` onto `before` would put an island next to text, which `join` refuses (an
// island owns its line): one starts `block` and `before` has text, or one ends `before` and `block`
// has text. The key is then left to the editor, which selects the island or moves the caret across
// the edge.
const islandAtSeam = (state: EditorState, before: BlockHandle, block: BlockHandle): boolean =>
  (islandAt(state, block, 0) !== undefined && !before.isEmpty) || (islandAt(state, before, before.length - 1) !== undefined && !block.isEmpty);

// The block at the selection's start.
const startBlock = (s: EditorSelection): BlockHandle => (s.kind === "range" ? s.start.block : s.block);

const listItem = kitBlocks["list-item"];
const details = kitBlocks.details;
const link = marks.link;
// A numbered list or not, and the kind of list `list` is.
const listOf = (ordered: boolean): BlockDef => (ordered ? kitBlocks["ordered-list"] : kitBlocks.list);
const kindOf = (list: BlockHandle): BlockDef => listOf(list.type === kitBlocks["ordered-list"].name);

// The ops of `edits`, joined with `combine`, naming no selection.
const opsOf = (...edits: readonly (Edit | null)[]): Edit | null => {
  const edit = combine(...edits);
  return edit && { ops: edit.ops ?? [] };
};

// `block` becomes a `type` (the schema's text block when undefined) where it stands, inside
// `under` (the top level when undefined); nothing is deleted, and the caret goes to its start.
const leave = (state: EditorState, block: BlockHandle, type = state.schema.block(state.schema.textBlock), under?: BlockHandle): Edit | null => {
  const edit = type === undefined ? null : combine(retype(state, block, type), moveBlock(state, block, under));
  return edit && { ...edit, selection: { anchor: { block: block.id, offset: 0 } } };
};

// Whether `block` (the top level when undefined) can hold the schema's text block.
const holdsText = (state: EditorState, block: BlockHandle | undefined): boolean => state.schema.canContain(block?.type ?? ROOT, state.schema.textBlock);

// Ends `item`'s place in its list: the items after it go to a new list after it, of its list's
// kind, inside `under` (the top level when undefined), and a list left with no item before it goes.
const splitList = (state: EditorState, item: BlockHandle, list: BlockHandle, under: BlockHandle | undefined): Edit | null => {
  const items = list.children.filter((child) => child.type === listItem.name);
  const i = items.findIndex((child) => pidEquals(child.id, item.id));
  const after = items.slice(i + 1);
  const made = after.length === 0 ? undefined : insertBlock(state, after[0]!, kindOf(list), { parent: under });
  return opsOf(made === undefined ? {} : made && opsOf(made, ...after.map((next) => moveBlock(state, next, made.id))), i === 0 ? removeBlock(state, list) : {});
};

// Takes `item` out of every list: it becomes a top-level `type` where it stands.
const unlist = (state: EditorState, item: BlockHandle, type?: BlockDef): Edit | null =>
  opsOf(leave(state, item, type), item.parent === undefined ? {} : splitList(state, item, item.parent, undefined));

// Moves `item` one level out: an item of a sub-list becomes an item of the list above, and its
// later siblings its children; an item of a list inside a block that can hold the text block
// becomes one there with its children after it (nothing moves when that block cannot hold them
// all), and of a top-level list the text block; its later siblings a list after it, numbered when
// its list was. A list left with no item before it goes. An item drawn in no list becomes the text
// block where it stands.
const outdent = (state: EditorState, item: BlockHandle): Edit | null => {
  const list = item.parent;
  if (list?.parent === undefined) return unlist(state, item);
  const up = list.parent;
  if (!state.schema.canContain(up.parent?.type ?? ROOT, item.type) && holdsText(state, up)) {
    if (item.children.some((child) => !state.schema.canContain(up.type, child.type))) return { ops: [] };
    return opsOf(leave(state, item, undefined, up), ...item.children.map((child) => moveBlock(state, child, up)), splitList(state, item, list, up));
  }
  return opsOf(moveBlock(state, item, up.parent), splitList(state, item, list, item));
};

/** Makes `block` an item of the list of `family` just before it, else of a new list where it
 *  stands, inside `as.parent` (the top level when undefined) and with `as.attrs`; and folds the
 *  lists of that family just after it into the same list. The edit names no selection. Null where
 *  the schema does not allow a step, or a block it names is gone. */
export const intoList = (state: EditorState, block: BlockHandle, family: ListFamily, as?: {
  readonly parent?: BlockHandle | undefined;
  readonly attrs?: AttrValues<AttrTypes> | undefined;
}): Edit | null => {
  const { previous, following } = adjacentCompatibleLists(state.doc, block.id, family, state.schema);
  const made = previous === null ? insertBlock(state, block, listOf(family === "ordered"), as) : { id: previous, ops: [] };
  return made && opsOf(made, retype(state, block, listItem), moveBlock(state, block, made.id), ...following.flatMap((id) => {
    const list = state.block(id);
    return list === undefined ? [null] : [...list.children.map((child) => moveBlock(state, child, made.id)), removeBlock(state, list)];
  }));
};

// Builds each of `blocks` with `build`, as one list of ops. A block `alone` takes is built against
// `state`, and the blocks after it do not see its ops; any other is built against the document
// the others like it left, and skipped when no longer drawn there.
const chain = (state: EditorState, blocks: readonly BlockHandle[], build: (state: EditorState, block: BlockHandle) => readonly Op[], alone = (_block: BlockHandle): boolean => false): Op[] => {
  const ops: Op[] = [];
  let at = state, pending: Op[] = [];
  for (const block of blocks) {
    if (alone(block)) { ops.push(...build(state, block)); continue; }
    if (pending.length > 0) { at = at.after(pending); pending = []; }
    const now = at.block(block.id);
    const built = now === undefined ? [] : build(at, now);
    pending.push(...built);
    ops.push(...built);
  }
  return ops;
};

// Nests `item` under the list item before it, in that item's sub-list of its own list's kind,
// made when it has none; null for a first item or one drawn in no list.
const indent = (state: EditorState, item: BlockHandle): Edit | null => {
  const list = item.parent;
  if (list === undefined) return null;
  const items = list.children.filter((child) => child.type === listItem.name);
  const prev = items[items.findIndex((child) => pidEquals(child.id, item.id)) - 1];
  if (prev === undefined) return null;
  const sub = prev.children.find((child) => child.type === kindOf(list).name);
  if (sub !== undefined) return moveBlock(state, item, sub);
  const made = insertBlock(state, item, kindOf(list), { parent: prev });
  return made && opsOf(made, moveBlock(state, item, made.id));
};

// The selected blocks `keep` takes, in document order, less those inside another one it takes.
const selected = (state: EditorState, keep: (block: BlockHandle) => boolean): readonly BlockHandle[] => {
  const blocks = selectedBlocks(state).filter(keep);
  const inSelected = (block: BlockHandle): boolean => block.parent !== undefined && (blocks.some((b) => pidEquals(b.id, block.parent!.id)) || inSelected(block.parent));
  return blocks.filter((block) => !inSelected(block));
};
const selectedItems = (state: EditorState): readonly BlockHandle[] => selected(state, (block) => block.type === listItem.name);
// The selected blocks that hold text: a list's own block is left out.
const selectedText = (state: EditorState): readonly BlockHandle[] => selected(state, (block) => state.schema.block(block.type)?.text !== false);

// Moves each selected list item with `move`, in `order`, each against the document the last move
// left, as one edit that keeps the selection. Null when no list item is selected; nothing changes
// when none can move.
const moveItems = (state: EditorState, order: (items: readonly BlockHandle[]) => readonly BlockHandle[], move: (state: EditorState, item: BlockHandle) => Edit | null): Edit | null => {
  const items = selectedItems(state);
  if (items.length === 0) return null;
  const ops = chain(state, order(items), (at, item) => move(at, item)?.ops ?? []);
  return ops.length === 0 ? {} : kept(state, { ops });
};

// `edit`, keeping the selection as an edit names it, by block id and offset.
const kept = (state: EditorState, edit: Edit | null = {}): Edit | null => {
  const s = state.selection;
  const point = (p: { readonly block: BlockHandle; readonly offset: number }) => ({ block: p.block.id, offset: p.offset });
  return edit && {
    ...edit,
    selection: s.kind === "island" ? { anchor: point(s), focus: { block: s.block.id, offset: s.offset + 1 } }
      : s.kind === "cursor" ? { anchor: point(s) } : { anchor: point(s.anchor), focus: point(s.focus) },
  };
};

/** Tab nests each selected list item under the item before it; a first item stays. */
export const indentListItem: Command = (state) => moveItems(state, (items) => items, indent);

/** Shift-Tab moves each selected list item one level out, the last first. */
export const outdentListItem: Command = (state) => moveItems(state, (items) => [...items].reverse(), outdent);

// Claims the key and changes nothing in a block inside a list item. Outside a list Tab and
// Shift-Tab are the browser's, so focus can leave the editor.
const inItem = (block: BlockHandle | undefined): boolean => block !== undefined && (block.type === listItem.name || inItem(block.parent));
const stayInList: Command = (state) => (selectedBlocks(state).some(inItem) ? {} : null);

/** Backspace at the start of a list's first item moves it one level out. An item is first when the
 *  block before it is its own list. */
export const outdentFirstListItem: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || !atBlockStart(s) || s.block.type !== "list-item" || s.block.parent === undefined) return null;
  const before = blockBefore(state, s.block);
  return before !== undefined && pidEquals(before.id, s.block.parent.id) ? kept(state, outdent(state, s.block)) : null;
};

/** ArrowLeft at the start of a list item moves the caret to the end of the block just before it, its
 *  own list included; elsewhere the browser moves it. */
export const leftOutOfListItem: Command = (state) => {
  const s = state.selection;
  const before = s.kind === "cursor" && atBlockStart(s) && s.block.type === listItem.name ? blockBefore(state, s.block) : undefined;
  return before === undefined ? null : { selection: { anchor: { block: before.id, offset: before.length } } };
};

/** Delete at the end of a details' summary does what Delete does at a line's end, open or closed:
 *  the body's first line joins onto the summary. Left to WebKit, its target range from a closed
 *  summary ran past the hidden body, which it deleted, and pulled the next block's text into the
 *  summary (Julian 2026-12-25, 'Join, as when open'). */
export const deleteAtSummaryEnd: Command = (state) => (state.selection.kind === "cursor" && state.selection.block.type === details.name ? deleteAtLineEnd(state) : null);

// The start of the body's first line, from the end of a details' summary.
const pastSummary = (p: Point): EditPoint | undefined => {
  const first = p.block.type === details.name && p.offset === p.block.length ? firstLine(p.block) : undefined;
  return first === undefined ? undefined : { block: first.id, offset: 0 };
};
// The end of the summary, from the start of its body's first line.
const intoSummary = (p: Point): EditPoint | undefined => {
  let summary = p.offset === 0 ? p.block.parent : undefined;
  while (summary !== undefined && summary.type !== details.name) summary = summary.parent;
  const line = summary === undefined ? undefined : firstLine(summary);
  return summary === undefined || line === undefined || !pidEquals(line.id, p.block.id) ? undefined : { block: summary.id, offset: summary.length };
};
// A caret moves to `to`'s point; with Shift, the selection's focus does and its anchor stays.
const across = (to: (p: Point) => EditPoint | undefined, extend: boolean): Command => (state) => {
  const s = state.selection;
  const [anchor, focus] = s.kind === "cursor" ? [s, s] : s.kind === "range" && extend ? [s.anchor, s.focus] : [];
  const target = focus === undefined ? undefined : to(focus);
  if (target === undefined || anchor === undefined) return null;
  return { selection: extend ? { anchor: { block: anchor.block.id, offset: anchor.offset }, focus: target } : { anchor: target } };
};
/** ArrowRight at the end of a details' summary moves the caret to the start of its body's first
 *  line, inside a list or a quote around blocks the first line in it, opening a closed details as
 *  any caret in its body does; ArrowLeft at that line's start moves it back to the summary's end.
 *  Left to Chromium, the toggle after the summary's text cost two presses each way that moved
 *  nothing (Julian 2026-12-25, 'Kit binds the two arrows', 'Bind it, open or closed'). */
export const rightOutOfSummary: Command = across(pastSummary, false);
export const leftIntoSummary: Command = across(intoSummary, false);
/** With Shift the two arrows extend the selection the same way: Chromium's first Shift+ArrowRight
 *  past the summary's end selected nothing (measured 2026-12-25; Julian, 'Bind Shift only'). */
export const extendOutOfSummary: Command = across(pastSummary, true);
export const extendIntoSummary: Command = across(intoSummary, true);
/** While a selection runs over a details' summary into a block outside it, or from a block outside
 *  it into the summary, Shift+ArrowRight and Shift+ArrowLeft move its focus one character, across a
 *  line's edge to the next or last line. Chromium cannot move it there: past the seam every press left
 *  it where it was, on a bare page too, and from the line above it threw the focus back beside the
 *  anchor (measured 2026-12-25; Julian, 'Kit steps the focus too'); from the code block above it sat
 *  on the summary's start for four presses (measured 2026-12-26; Julian, 'Kit steps it too'). An
 *  island is one character. */
export const stepFocusForward: Command = (state) => stepFocus(state, true, step);
export const stepFocusBack: Command = (state) => stepFocus(state, false, step);
/** With Alt, the word keys on macOS, the focus goes to the end of the next word or back to the start
 *  of the last one, as WebKit's own, in every engine: Chromium's Shift+Alt+ArrowRight from the code
 *  block above jumped past the details onto the callout's label, and its Shift+Alt+ArrowLeft from the
 *  body stuck on the summary, and Firefox's stopped at more punctuation and at a line's end (measured
 *  2026-12-26; Julian, 'Chromium word keys', 'Kit's, as WebKit'). The binding is Alt-Shift on every
 *  platform, where only macOS makes it the word key. */
export const stepWordForward: Command = (state) => stepFocus(state, true, wordStep);
export const stepWordBack: Command = (state) => stepFocus(state, false, wordStep);
type At = { readonly block: BlockHandle; readonly offset: number };
const stepFocus = (state: EditorState, forward: boolean, by: (state: EditorState, p: At, forward: boolean) => At | undefined): Edit | null => {
  const s = state.selection;
  if (s.kind !== "cursor" && s.kind !== "range") return null;
  const [anchor, focus] = s.kind === "cursor" ? [s, s] : [s.anchor, s.focus];
  const to = by(state, focus, forward);
  // A range over a summary's edge, or a step that takes the focus over one from the anchor's block.
  const over = s.kind === "range" && selectedBlocks(state).some((b) => b.type === details.name && !(pidEquals(b.id, s.start.block.id) && pidEquals(b.id, s.end.block.id)));
  const onto = to !== undefined && !pidEquals(to.block.id, anchor.block.id) && (to.block.type === details.name || anchor.block.type === details.name);
  return to === undefined || !(over || onto) ? null : { selection: { anchor: { block: anchor.block.id, offset: anchor.offset }, focus: { block: to.block.id, offset: to.offset } } };
};
// The next or last block with a line of its own.
const nextLine = (state: EditorState, block: BlockHandle, forward: boolean): BlockHandle | undefined => {
  let next = forward ? blockAfter(state, block) : blockBefore(state, block);
  while (next !== undefined && noLine.has(next.type) && next.isEmpty && next.children.length > 0) next = forward ? blockAfter(state, next) : blockBefore(state, next);
  return next;
};
// One grapheme on from `p`, or at its block's edge the edge of the next or last block with a line.
const step = (state: EditorState, p: At, forward: boolean): At | undefined => {
  const { block, offset } = p;
  if (forward ? offset < block.length : offset > 0) {
    const starts = [...new Intl.Segmenter().segment(block.text)].map((g) => g.index);
    const to = forward ? (starts.find((i) => i > offset) ?? block.length) : starts.filter((i) => i < offset).at(-1);
    return to === undefined ? undefined : { block, offset: to };
  }
  const next = nextLine(state, block, forward);
  return next === undefined ? undefined : { block: next, offset: forward ? 0 : next.length };
};
// The end of the next word from `p`, or the start of the last one, on in the next or last block with
// a line when this one has none left; with no word left at all, the last line's edge.
const wordStep = (state: EditorState, p: At, forward: boolean): At | undefined => {
  for (let { block, offset } = p; ; ) {
    const words = [...new Intl.Segmenter(undefined, { granularity: "word" }).segment(block.text)].filter((w) => w.isWordLike);
    const word = forward ? words.find((w) => w.index + w.segment.length > offset) : words.filter((w) => w.index < offset).at(-1);
    if (word !== undefined) return { block, offset: forward ? word.index + word.segment.length : word.index };
    const next = nextLine(state, block, forward);
    if (next === undefined) return offset === (forward ? block.length : 0) ? undefined : { block, offset: forward ? block.length : 0 };
    [block, offset] = [next, forward ? 0 : next.length];
  }
};
// The first block in a details' body with a line of its own. A list, or a quote around blocks,
// draws none: the caret goes to its first child. An emptied list item or summary draws one, as its
// view names its text's host.
const noLine = new Set([kitBlocks.list.name, kitBlocks["ordered-list"].name, kitBlocks.blockquote.name]);
const firstLine = (summary: BlockHandle): BlockHandle | undefined => {
  let first = summary.children[0];
  while (first !== undefined && noLine.has(first.type) && first.isEmpty && first.children.length > 0) first = first.children[0];
  return first;
};

// Whether the selection starts in a block declared multiline, where Enter is a line.
const inLines = (state: EditorState): boolean => state.schema.block(startBlock(state.selection).type)?.multiline === true;

/** Enter or Shift-Enter at a cursor on the empty last line of a block declared multiline (its last
 *  position a newline, the cursor after it) deletes that newline and makes the schema's text block
 *  after the block: inside the block's parent when that can hold one, else at the top level. The
 *  cursor goes to its start. Anywhere else null, so the editor adds the newline. */
export const leaveMultiline: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || !inLines(state) || !atBlockEnd(s) || s.block.text.at(-1) !== "\n") return null;
  const t = state.schema.block(state.schema.textBlock);
  if (t === undefined) return null;
  const parent = holdsText(state, s.block.parent) ? s.block.parent : undefined;
  return combine(deleteText(state, s.block, s.offset - 1, s.offset), split(state, { block: t, parent }));
};

/** Enter at a cursor in an empty list item moves it one level out. Null in a block declared
 *  multiline, as for each Enter command below: there Enter is a line. */
export const leaveEmptyListItem: Command = (state) => {
  const s = state.selection;
  return s.kind === "cursor" && !inLines(state) && s.block.type === "list-item" && s.block.isEmpty ? kept(state, outdent(state, s.block)) : null;
};

/** Enter in a list item makes another item of its list, unchecked in a todo list, and the item's
 *  children follow the new one. An empty item over a range leaves the list. An item drawn outside
 *  any list is left to the plain split. */
export const splitListItem: Command = (state) => {
  const block = startBlock(state.selection);
  if (inLines(state) || block.type !== "list-item" || block.parent === undefined) return null;
  if (block.isEmpty) return state.selection.kind === "cursor" ? null : leave(state, block);
  return split(state, {
    block: listItem, parent: block.parent, takeChildren: true,
    ...(attrsOf(block, listItem)?.checked !== undefined ? { attrs: { checked: false } } : {}),
  });
};

/** Enter at a caret in an empty block with nothing inside removes structure, and deletes nothing. A
 *  block that can hold the schema's text block becomes one where it stands, at the top level when
 *  its parent cannot hold one. The empty last block of a block that can hold one becomes one after
 *  it, in the nearest block above that can hold one, else at the top level, when every block it
 *  climbs out of on the way is the last in its parent; otherwise null. */
export const leaveContainer: Command = (state) => {
  const s = state.selection;
  if (s.kind !== "cursor" || inLines(state) || !s.block.isEmpty || s.block.children.length > 0) return null;
  const block = s.block, parent = block.parent;
  if (holdsText(state, block)) return leave(state, block, undefined, holdsText(state, parent) ? parent : undefined);
  if (parent === undefined || !holdsText(state, parent)) return null;
  let b: BlockHandle = block, up: BlockHandle | undefined = parent;
  do {
    const last = up.children.at(-1);
    if (last === undefined || !pidEquals(last.id, b.id)) return null;
    b = up;
    up = up.parent;
  } while (up !== undefined && !holdsText(state, up));
  return leave(state, block, undefined, up);
};

/** Enter at a caret at the start of a heading's text keeps the heading: an empty text block goes
 *  before it, in its parent, and the caret stays where it is (Julian 2026-12-21, 'Enter at a
 *  heading's start'). Null for an empty heading, and where the parent cannot hold the text block. */
export const enterBeforeHeading: Command = (state) => {
  const s = state.selection, t = state.schema.block(state.schema.textBlock);
  if (s.kind !== "cursor" || !atBlockStart(s) || s.block.isEmpty || !(HEADINGS as readonly string[]).includes(s.block.type)) return null;
  const made = t === undefined || !holdsText(state, s.block.parent) ? null : insertBlock(state, s.block, t, { parent: s.block.parent });
  return made === null ? null : { ops: made.ops, selection: { anchor: { block: s.block.id, offset: 0 } } };
};

/** Enter in a block that can hold the schema's text block makes one first inside it, of what
 *  follows the caret, after an empty one when the caret is at the start of its own text; in a block
 *  inside one, one after it there. Elsewhere it is left to the plain split. */
export const splitInContainer: Command = (state) => {
  const s = state.selection, block = startBlock(s), t = state.schema.block(state.schema.textBlock);
  const parent = holdsText(state, block) ? block : block.parent;
  if (t === undefined || inLines(state) || parent === undefined || !holdsText(state, parent)) return null;
  const edit = split(state, { block: t, parent });
  const atStart = parent === block && !block.isEmpty && (s.kind === "range" ? s.start.offset : s.kind === "cursor" ? s.offset : 1) === 0;
  return atStart && edit !== null ? combine(insertBlock(state, { block, offset: 0 }, t, { parent: block }), edit) : edit;
};

// Each selected block that holds text and is not a list item becomes an item of a list of
// `family`; for a task list, each without a checked attribute gets an unchecked one. One edit that
// keeps the selection; null when nothing changes.
const listEach = (state: EditorState, family: "bullet" | "task"): Edit | null => {
  const ops = chain(state, selectedText(state), (at, block) => {
    const made = block.type === listItem.name ? {} : intoList(at, block, family);
    // The block as the item it becomes: a checked attribute it holds is read as the item's.
    const item = family !== "task" || made?.ops === undefined ? block : at.after(made.ops).block(block.id);
    const box = family === "task" && typeof item?.attrs["checked"] !== "boolean";
    return combine(made, box ? setBlockAttr(at, block, listItem, "checked", false) : {})?.ops ?? [];
  });
  return ops.length === 0 ? null : kept(state, { ops });
};

/** A list item at the selection's start leaves every list for the top level, as the text block; any
 *  other block becomes a bullet item. */
export const toggleList: Command = (state) => {
  const block = startBlock(state.selection);
  return kept(state, block.type === listItem.name ? unlist(state, block) : intoList(state, block, "bullet"));
};

/** The selected blocks become todo items, unchecked. */
export const toggleTodoList: Command = (state) => listEach(state, "task");

/** Each selected block that holds text becomes `block`; a list item leaves every list for the top
 *  level. `list-item` makes bullet items. Null on a schema without `block`. A plain type change
 *  names its block by id, so only list items leaving a list are built on the ones before. */
export const setBlockType = <A extends AttrTypes>(block: BlockDef<A>): Command => (state) => {
  if (state.schema.block(block.name) === undefined) return null;
  if (block.name === listItem.name) return listEach(state, "bullet");
  const ops = chain(state, selectedText(state), (at, b) =>
    (b.type === block.name ? null : b.type === listItem.name ? unlist(at, b, block) : retype(at, b, block))?.ops ?? [],
  (b) => b.type !== listItem.name);
  return ops.length === 0 ? null : kept(state, { ops });
};

/** The selected blocks, under their common parent, go inside a new details whose summary reads
 *  "Details", selected. Nothing changes at a cursor, or where the schema does not allow it. */
export const wrapInDetails: Command = (state) => {
  const { doc, schema, selection } = state;
  const blocks = selectedText(state);
  if (selection.kind === "cursor" || blocks.length === 0) return {};
  // `block`, or its ancestor drawn directly inside `parent` (undefined: the top level).
  const under = (block: BlockHandle, parent: BlockHandle | undefined): BlockHandle | undefined => {
    for (let b: BlockHandle | undefined = block; b !== undefined; b = b.parent) {
      if (parent === undefined ? b.parent === undefined : b.parent !== undefined && pidEquals(b.parent.id, parent.id)) return b;
    }
    return undefined;
  };
  let parent = blocks[0]!.parent, roots = blocks.map((block) => under(block, parent));
  while (parent !== undefined && roots.includes(undefined)) {
    parent = parent.parent;
    roots = blocks.map((block) => under(block, parent));
  }
  const at = (block: BlockHandle): number => offsetAt(doc, { block, offset: 0 }) - 1;
  const wrapped = (roots as BlockHandle[]).filter((root, i) => roots.findIndex((r) => pidEquals(r!.id, root.id)) === i).sort((a, b) => at(a) - at(b));
  if (!schema.canContain(parent?.type ?? ROOT, details.name) || wrapped.some((root) => !schema.canContain(details.name, root.type))) return {};
  const summary = "Details";
  const made = insertBlock(state, wrapped[0]!, details, { parent, text: summary });
  const edit = made && combine(made, ...wrapped.map((root) => moveBlock(state, root, made.id)));
  return made === null || edit === null ? {} : { ...edit, selection: { anchor: { block: made.id, offset: 0 }, focus: { block: made.id, offset: summary.length } } };
};

/** Asks for a URL, showing the current one, and links to it; an empty answer removes the link.
 *  Over a range it acts on the range. At a cursor inside a link it acts on that whole link, and
 *  the cursor stays put; a cursor at a link's edge is not inside it, since text typed there is not
 *  linked. Nothing changes when the person cancels, at any other cursor or an island, or on a
 *  schema without the link mark. */
export const promptLink = (ask: (current: string | undefined) => string | null = (current) => window.prompt("Link URL:", current ?? "")): Command => (state) => {
  if (state.selection.kind === "island" || state.schema.mark(link.name)?.value !== "string") return {};
  const current = markAt(state, link);
  if (state.selection.kind === "cursor" && current === undefined) return {};
  const url = ask(current);
  return url === null ? {} : setMark(link, url || null)(state);
};

const backspace = [joinListItem, outdentFirstListItem, removeEmptyBefore, keepDetailsBack, joinAfterDetails];
const del = [pullFirstItem, pullIntoListItem, keepDetailsForward];
// What a delete no key claimed asks at a details' edges and seams, as the keys do there.
const keylessBack = [keepDetailsBack, joinAfterDetails];
const keylessForward = [keepDetailsForward, deleteAtSummaryEnd];
/** The kit's keys (`kit.keys` holds them as `keymap(bindings)`, after `markdownTyping`). A host drops
 *  one with `keymap({ ...bindings, Tab: [], "Shift-Tab": [] })`. */
export const bindings = {
  "Mod-b": [bold],
  "Mod-i": [italic],
  "Mod-u": [underline],
  "Mod-Shift-x": [strikethrough],
  "input:formatBold": [bold],
  "input:formatItalic": [italic],
  "input:formatUnderline": [underline],
  "input:formatStrikeThrough": [strikethrough],
  Tab: [indentListItem, stayInList],
  "Shift-Tab": [outdentListItem, stayInList],
  Backspace: backspace,
  "Shift-Backspace": backspace,
  Delete: del,
  "Shift-Delete": del,
  // At a line's edge the word and line deletes do what Backspace and Delete do there, the key's
  // commands, then the character delete's, then the editor's own (Julian 2026-12-24, 'Join only,
  // everywhere'): left to the browser, Firefox and WebKit took the word across the line break as
  // they joined, a details' last body word too. Mid-line they are the browser's.
  "Alt-Backspace": [...backspace, pullUpFirstBlock, backspaceAtLineStart],
  "Alt-Shift-Backspace": [...backspace, pullUpFirstBlock, backspaceAtLineStart],
  "Mod-Backspace": [...backspace, pullUpFirstBlock, backspaceAtLineStart],
  "Mod-Shift-Backspace": [...backspace, pullUpFirstBlock, backspaceAtLineStart],
  "Alt-Delete": [...del, pullUpFirstBlockForward, deleteAtLineEnd],
  "Alt-Shift-Delete": [...del, pullUpFirstBlockForward, deleteAtLineEnd],
  "Mod-Delete": [...del, pullUpFirstBlockForward, deleteAtLineEnd],
  "Mod-Shift-Delete": [...del, pullUpFirstBlockForward, deleteAtLineEnd],
  // The character delete, after the keys above: Backspace and Delete with no command claiming them,
  // and a phone keyboard's delete. At a details' edges and seams it does what the keys do, asked at
  // the caret: left to the browser, a target from the summary's end would take the hidden body
  // (Julian 2026-12-24, 'Bind the join to them'), and Control+D just before a closed details pulled
  // its summary's text onto that line (2026-12-25, 'Refuse it as the key does').
  "input:deleteContentBackward": [...keylessBack, pullUpFirstBlock],
  "input:deleteContentForward": [keepDetailsForward, pullUpFirstBlockForward, deleteAtSummaryEnd],
  // A word or line delete no key claimed, as Ctrl+K or iOS's held delete, the same at the details
  // (Julian 2026-12-25, 'Fix it on jsdom evidence', 'Bind them to the join').
  "input:deleteWordBackward": keylessBack,
  "input:deleteSoftLineBackward": keylessBack,
  "input:deleteHardLineBackward": keylessBack,
  "input:deleteWordForward": keylessForward,
  "input:deleteSoftLineForward": keylessForward,
  "input:deleteHardLineForward": keylessForward,
  Enter: [leaveMultiline, leaveEmptyListItem, splitListItem, leaveContainer, enterBeforeHeading, splitInContainer],
  "Shift-Enter": [leaveMultiline],
  ArrowLeft: [leftIntoSummary, leftOutOfListItem],
  ArrowRight: [rightOutOfSummary],
  "Shift-ArrowLeft": [extendIntoSummary, stepFocusBack],
  "Shift-ArrowRight": [extendOutOfSummary, stepFocusForward],
  "Alt-Shift-ArrowLeft": [stepWordBack],
  "Alt-Shift-ArrowRight": [stepWordForward],
  "Mod-k": [promptLink()],
} as const satisfies Record<string, readonly Command[]>;

/** What a paste makes beside a todo item is todos, each with an empty box unless it brings its own:
 *  `defaultPaste({ siblingAttrs: todoSiblings })`, or `landPaste`'s last argument. */
export const todoSiblings = (state: EditorState): AttrValues<AttrTypes> => {
  const s = state.selection;
  return attrsOf(s.kind === "range" ? s.start.block : s.block, listItem)?.checked !== undefined ? { checked: false } : {};
};
