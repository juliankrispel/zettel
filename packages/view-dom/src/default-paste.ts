import { addMark, marker, offsetOf, ROOT, runLength, setIslandAttr, spliceAt, text, type Allocator, type AttrTypes, type AttrValues, type PositionId, type Run, type Schema } from "@zettel/model";
import { declared, htmlContent, htmlPasteOf, type PasteMark } from "./clipboard-html.js";
import { offsetAt, type BlockHandle, type Clipboard, type EditPoint, type Edit, type EditorState, type PasteHandler } from "./commands.js";
import { lineBeside, planEdit } from "./input.js";

/** THE DEFAULT PASTE: what pasting does beyond core's plain text, for any schema.
 *
 *  Clipboard HTML is read through the surface's views and lands where `landPaste` says. Plain text
 *  needs this handler only where the place decides it: lines in a block that holds the text block
 *  are its text blocks, lines among siblings get `siblingAttrs` (none when omitted), and a line's
 *  leading indentation among siblings of the caret's own type is dropped. Anything else is null,
 *  and core lands it. */
export const defaultPaste = (opts?: {
  /** The attributes each block of the caret block's type a paste makes among its siblings gets, where it brings none. */
  readonly siblingAttrs?: ((state: EditorState) => AttrValues<AttrTypes>) | undefined;
}): PasteHandler => (clipboard, state) => {
  const siblingAttrs = opts?.siblingAttrs?.(state) ?? {};
  const html = htmlPasteOf(clipboard.html, clipboard.text, state.views, state.schema.textBlock);
  const read = html && landPaste(state, html.block, (alloc, at, parent) => htmlContent(html, alloc, at, parent, state.schema, state.views), siblingAttrs);
  // HTML that builds no content at all (markup with nothing this editor can place) is not a
  // paste of nothing: the plain text beside it still holds the words. An empty transaction is
  // refused by the client ("transaction allocated no ids") -- measured in WebKit on a Google Docs list.
  return read ?? plain(state, clipboard.text, siblingAttrs);
};

/** Whether the clipboard's HTML is rich for the surface's views: what `defaultPaste()` reads
 *  before any text. */
export const richHtml = (clipboard: Clipboard, state: EditorState): boolean =>
  htmlPasteOf(clipboard.html, clipboard.text, state.views, state.schema.textBlock) !== undefined;

/** Lands pasted content at the selection. `build` writes the content at document offset `at`, its
 *  top-level blocks under `parent`; what it builds is then fitted to the place, by the schema alone.
 *  Where the caret block's parent cannot hold the text block, pasted blocks are its siblings, of its
 *  type, the first joining it; where the caret block holds text and the text block, they are its
 *  children, after its own text; else they are beside it: at the start of a line, before its block,
 *  which keeps its id, type and attributes. An empty block is replaced (not one that takes its paste
 *  as children), and so is a block beside which a paste would leave nothing or which a range from
 *  its start leaves for a later block. The text after a range is a text block under the range's last
 *  block when that block holds text and the text block, else a block of the last block's type
 *  beside it; the caret ends the pasted content. `block` says whether the content is blocks or inline text. Each block
 *  of the caret block's type the paste makes among its siblings gets `siblingAttrs` (none when omitted), where it
 *  brings none of its own. Null when `build` returns null or builds nothing. */
export const landPaste = (
  state: EditorState,
  block: boolean,
  build: (alloc: Allocator, at: number, parent: PositionId | undefined) => { content: Run[]; marks: PasteMark[] } | null,
  siblingAttrs: AttrValues<AttrTypes> = {},
): Edit | null => {
  const { doc, schema } = state;
  const { lo, hi, first, last, start, offAt, mode, attrs } = placeOf(state, siblingAttrs);
  const alloc = allocatorOf(state);
  const inside = mode === "inside";
  const tail = block && hi - offAt(last) - 1 < last.length
    ? (modeOf(last, schema) === "inside" ? { type: schema.textBlock, parent: last.id } : { type: last.type, parent: last.parent?.id })
    : undefined;
  // Blocks pasted at the start of a line go in before its block (Julian 2026-12-19), and replace it
  // when they would leave it with nothing, or when the range reaches into a later block, whose rest
  // keeps that block's type (Julian 2026-12-20); an empty list item is replaced too.
  const atStart = block && mode === "beside" && lo === offAt(first) + 1;
  const replace = (atStart || (block && mode === "siblings" && lo === hi && first.isEmpty))
    && (tail === undefined || offAt(last) !== offAt(first)) && first.children.length === 0;
  const front = atStart && !replace;

  const lid = replace || hi > lo ? alloc.alloc(1)[0]! : undefined;
  const at = replace || front ? offAt(first) : lo;
  // Beside the caret block, pasted blocks go under its parent only when that parent holds the text block.
  const home = inside ? first
    : mode === "siblings" || (first.parent !== undefined && schema.canContain(first.parent.type, schema.textBlock)) ? first.parent : undefined;
  // Inline content next to an island gets a block of its own (input.ts), its id taken first when it
  // comes first.
  const line = block ? null : lineBeside(doc, schema, lo, hi);
  const opened = line?.first ? marker(alloc.alloc(1)[0]!, line.type, {}, line.parent) : undefined;
  const from = opened ? at + 1 : at;
  const read = build(alloc, from, home?.id);
  const built = read && fit(declared(read, schema), from, schema, {
    home: home?.id, type: home?.type ?? ROOT, attrs,
    becomes: mode === "siblings" ? first.type : schema.textBlock,
    join: mode === "siblings" && !replace ? first.id : undefined,
  });
  if (built === null || built.content.length === 0) return null;
  if (opened) built.content.unshift(opened);
  // The caret ends the pasted content, before the tail.
  const caret = endOf(built.content, start);
  if (line && !line.first) built.content.push(marker(alloc.alloc(1)[0]!, line.type, {}, line.parent));
  if (tail && !front) {
    const end = at + built.content.reduce((n, run) => n + runLength(run), 0);
    if (tail.type === first.type) for (const [type, value] of attrs) built.marks.push({ from: end, to: end + 1, type, value });
    built.content.push(marker(alloc.alloc(1)[0]!, tail.type, {}, tail.parent));
  }
  const removed = replace ? hi - lo + 1 : hi - lo;
  // In front of a block, the range [lo, hi) goes in a splice of its own.
  const ops = [spliceAt(doc, at, front ? 0 : removed, built.content, undefined, undefined, lid)];
  if (front && removed > 0) ops.push(spliceAt(doc, lo, removed, undefined, undefined, undefined, lid));
  const cut = front ? lo : at;
  // The marks are placed on the document the paste makes, read without making it: the pasted
  // content holds [at, end), and the document's own positions sit either side, those from `cut`
  // on shifted past the removed range.
  const starts: number[] = [];
  let end = at;
  for (const run of built.content) { starts.push(end); end += runLength(run); }
  const pastedIdAt = (o: number): PositionId => {
    let i = 0, j = starts.length - 1;
    while (i < j) { const m = (i + j + 1) >> 1; if (starts[m]! <= o) i = m; else j = m - 1; }
    const run = built.content[i]!;
    return run.kind === "text" ? { peer: run.startId.peer, counter: run.startId.counter + o - starts[i]! } : run.id;
  };
  const made = { store: {
    liveLength: () => doc.store.liveLength() + end - at - removed,
    positionIdAt: (o: number) => {
      if (o < at) return doc.store.positionIdAt(o);
      if (o < end) return pastedIdAt(o);
      const q = o - (end - at);
      return doc.store.positionIdAt(q < cut ? q : q + removed);
    },
  } };
  const markOps = built.marks.map((mark) => addMark(made, mark.from, mark.to, mark.type, alloc.alloc(1)[0]!, mark.value, undefined, schema));
  return { ops: [...ops, ...markOps], selection: { anchor: caret } };
};

interface Place {
  /** The block pasted blocks land under (undefined: the top level), its type, and the type a block it cannot hold becomes. */
  readonly home: PositionId | undefined;
  readonly type: string;
  readonly becomes: string;
  /** The block the first pasted block joins. */
  readonly join: PositionId | undefined;
  /** The attributes every block of `becomes` type the paste makes at the home (retyped, kept, split
   *  out of a newline, or the tail) gets where it brings none of its own. */
  readonly attrs: readonly Attr[];
}
type Attr = readonly [name: string, value: string | number | boolean];

// What a reader built, fitted to `place`. Each block at the top of the paste is kept when the home
// can hold it; unwrapped when it cannot and has children but no text of its own (its children take
// its place, each fitted); else retyped, keeping the children its new type can hold and fitting the
// rest after it. The first block left joins `join`, unless it hosts an island. An attribute its
// type does not declare goes, and every mark after a dropped marker moves back one.
const fit = ({ content, marks }: { content: Run[]; marks: PasteMark[] }, at: number, schema: Schema, place: Place): { content: Run[]; marks: PasteMark[] } => {
  const key = (id: PositionId | undefined): string => id === undefined ? "" : `${id.peer}:${id.counter}`;
  const parents = new Set(content.flatMap((run) => run.kind === "marker" ? [key(run.parent)] : []));
  // Where a fitted block's children now go, and what holds them there; undefined when kept as built.
  const holders = new Map<string, { id: PositionId | undefined; type: string } | undefined>();
  const out: Run[] = [];
  const dropped: number[] = [];
  const retyped = new Map<number, string>();
  const made: number[] = [];
  let joinable = place.join !== undefined;
  // A block that kept its newlines (a code block's) and is now of another type: each newline in its
  // text becomes a block of that type, on the newline's own id, so offsets and id order hold.
  let split: { type: string; parent: PositionId | undefined } | undefined;
  let pos = at;
  for (const [i, run] of content.entries()) {
    const here = pos;
    pos += runLength(run);
    if (run.kind === "text" && split !== undefined) {
      const { peer, counter } = run.startId;
      let n = 0;
      for (const [j, part] of run.text.split("\n").entries()) {
        if (j > 0) {
          made.push(here + n);
          out.push(marker({ peer, counter: counter + n++ }, split.type, {}, split.parent));
        }
        if (part.length > 0) out.push(text({ peer, counter: counter + n }, part));
        n += part.length;
      }
      continue;
    }
    if (run.kind !== "marker") { out.push(run); continue; }
    split = undefined;
    const holder = holders.get(key(run.parent));
    const stays = holder === undefined ? key(run.parent) !== key(place.home)
      : key(holder.id) !== key(place.home) && schema.canContain(holder.type, run.markerType);
    if (stays) {
      out.push(holder === undefined ? run : marker(run.id, run.markerType, run.attrs, holder.id));
      holders.set(key(run.id), undefined);
      continue;
    }
    // A child its holder cannot keep goes to the home, and its later siblings follow it, so the
    // blocks keep their order.
    if (holder !== undefined) holders.set(key(run.parent), { id: place.home, type: place.type });
    const next = content[i + 1];
    const canHold = schema.canContain(place.type, run.markerType);
    if (!canHold && (next === undefined || next.kind === "marker") && parents.has(key(run.id))) {
      dropped.push(here);
      holders.set(key(run.id), { id: place.home, type: place.type });
      continue;
    }
    if (joinable && next?.kind !== "island") {
      dropped.push(here);
      holders.set(key(run.id), { id: place.join, type: place.becomes });
      split = { type: place.becomes, parent: place.home };
      joinable = false;
      continue;
    }
    joinable = false;
    const type = canHold ? run.markerType : place.becomes;
    if (!canHold) {
      retyped.set(here, type);
      split = { type, parent: place.home };
    }
    if (type === place.becomes) made.push(here);
    holders.set(key(run.id), canHold ? undefined : { id: run.id, type });
    out.push(marker(run.id, type, run.attrs, place.home));
  }
  const shift = (x: number): number => x - dropped.filter((d) => d < x).length;
  const gone = (mark: PasteMark): boolean => schema.isAttr(mark.type) &&
    (dropped.includes(mark.from) || (retyped.has(mark.from) && !(mark.type in schema.block(retyped.get(mark.from)!)!.attrs)));
  const fitted = marks.filter((mark) => !gone(mark)).map((mark) => ({ ...mark, from: shift(mark.from), to: shift(mark.to) }));
  const own = new Set(marks.map((mark) => `${mark.from} ${mark.type}`));
  for (const b of made) for (const [type, value] of place.attrs) if (!own.has(`${b} ${type}`)) fitted.push({ from: shift(b), to: shift(b) + 1, type, value });
  return { content: out, marks: fitted };
};

// Where a paste lands from the caret block B: among B's siblings when B's parent holds B's type
// but not the text block; inside B when B holds text and the text block; else beside B.
const modeOf = (b: BlockHandle, schema: Schema): "siblings" | "inside" | "beside" =>
  b.parent !== undefined && !schema.canContain(b.parent.type, schema.textBlock) && schema.canContain(b.parent.type, b.type) ? "siblings"
  : schema.block(b.type)?.text === true && schema.canContain(b.type, schema.textBlock) ? "inside"
  : "beside";

// The selection as a paste reads it: the document range [lo, hi) it covers, its first and last
// blocks, where in the first it starts, where pasted blocks land, and the attributes of
// `siblingAttrs` the blocks it makes among siblings get.
const placeOf = (state: EditorState, siblingAttrs: AttrValues<AttrTypes>) => {
  const { doc, selection: s } = state;
  const offAt = (block: BlockHandle): number => offsetOf(doc, block.id)!;
  const lo = s.kind === "island" ? offsetOf(doc, s.island.id)! : offsetAt(doc, s.kind === "range" ? s.start : s);
  const hi = s.kind === "island" ? lo + 1 : s.kind === "range" ? offsetAt(doc, s.end) : lo;
  const first = s.kind === "range" ? s.start.block : s.block;
  const last = s.kind === "range" ? s.end.block : s.block;
  const mode = modeOf(first, state.schema);
  return {
    lo, hi, first, last, offAt, mode,
    start: { block: first.id, offset: lo - offAt(first) - 1 } satisfies EditPoint,
    attrs: mode === "siblings" ? Object.entries(siblingAttrs).flatMap(([name, value]): Attr[] => value === undefined ? [] : [[name, value]]) : [],
  };
};

// Plain text where the place decides it; null where core's own lines are the same.
const plain = (state: EditorState, source: string, siblingAttrs: AttrValues<AttrTypes>): Edit | null => {
  const { lo, hi, first, start, mode, attrs } = placeOf(state, siblingAttrs);
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  // Among siblings, a pasted line's leading indentation is the SOURCE's list formatting (a tab or
  // four spaces before a sub-item), never text the author wants kept in the block.
  const trims = mode === "siblings" && lines.some((line, i) => i > 0 && line !== line.trimStart());
  if (lines.length < 2 || !(mode === "inside" || attrs.length > 0 || trims)) return null;
  const alloc = allocatorOf(state);
  const sibling = mode === "inside" ? { type: state.schema.textBlock, parent: first.id } : { type: first.type, parent: first.parent!.id };
  const text = mode === "siblings" ? lines.map((line, i) => i > 0 ? line.trimStart() : line).join("\n") : lines.join("\n");
  const plan = planEdit(state.doc, alloc, { kind: "paste", lo, hi, text, sibling }, undefined, state.schema);
  if (plan === null) return null;
  const content = plan.txn.ops.flatMap((op) => op.op === "splice" ? op.insert?.content ?? [] : []);
  // Each pasted line among siblings is a sibling, as Enter there makes one, and gets their attributes.
  const given = content.flatMap((run) => run.kind === "marker" ? attrs.map(([name, value]) => setIslandAttr(run.id, name, value, alloc.alloc(1)[0]!)) : []);
  return { ops: [...plan.txn.ops, ...given], selection: { anchor: endOf(content, start) } };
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
