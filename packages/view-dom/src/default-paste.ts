import { addMark, apply, highClock, marker, MAX_CLOCK, offsetOf, runLength, setIslandAttr, spliceAt, text, tx, type Allocator, type PositionId, type Run, type Schema } from "@zettel/model";
import { parse as parseMarkdown, parseInline, type Block as MarkdownBlock, type Inline as MarkdownInline, type ListItem as MarkdownListItem } from "@zettel/markdown";
import { claimed, declared, htmlContent, htmlPasteOf, type ListLanding, type PasteMark } from "./clipboard-html.js";
import { offsetAt, type BlockHandle, type EditPoint, type Edit, type EditorState, type PasteHandler } from "./commands.js";
import { planEdit } from "./input.js";
import type { View } from "./islands/island-view.js";

// THE DEFAULT PASTE: what pasting does with the default vocabulary, beyond core's plain text.
//
// Clipboard HTML is read through the surface's views; recognised Markdown when there is no rich
// HTML. Where it lands follows the caret: into a list item every pasted block is an item of that
// list, the first joining the caret's own; into a quote, blocks are the quote's paragraphs; an
// empty block is replaced; the text after a range stays in its own block. Plain text needs this
// handler only where a name decides it: lines in a todo item are todos, lines in a quote are its
// paragraphs, and a line's leading indentation in a list item is dropped. Anything else is null,
// and core lands it.
export const defaultPaste = (): PasteHandler => (clipboard, state) => {
  const { doc, schema, views, selection: s } = state;
  const lo = s.kind === "island" ? offsetOf(doc, s.island.id)! : offsetAt(doc, s.kind === "range" ? s.start : s);
  const hi = s.kind === "island" ? lo + 1 : s.kind === "range" ? offsetAt(doc, s.end) : lo;
  const first = s.kind === "range" ? s.start.block : s.block;
  const last = s.kind === "range" ? s.end.block : s.block;
  const offAt = (block: BlockHandle): number => offsetOf(doc, block.id)!;
  const start: EditPoint = { block: first.id, offset: lo - offAt(first) - 1 };
  const quote = first.type === "blockquote";
  const list = first.type === "list-item" ? first.parent : undefined;
  const box = list !== undefined && typeof first.attrs["checked"] === "boolean";
  const alloc = allocatorOf(state);

  const html = htmlPasteOf(clipboard.html, clipboard.text, views);
  const markdown = html === undefined ? markdownPaste(clipboard.text) : undefined;
  const rich = html ?? markdown;
  if (rich === undefined) return plain(state, clipboard.text, lo, hi, start, first, quote, list, box, alloc);

  // Where the pasted blocks are written: in the quote, in the list, or beside the caret's block
  // when its container takes paragraphs; else at the top level.
  const parent = quote ? first.id : list !== undefined ? list.id
    : first.parent !== undefined && schema.canContain(first.parent.type, "paragraph") ? first.parent.id : undefined;
  // Pasted blocks inside a quote go after a paragraph holding the quote's own text before the caret.
  const container = rich.block && quote && lo > offAt(first) + 1;
  // The text after the range keeps its own block, of its own type.
  const endOffset = hi - offAt(last) - 1;
  const tail = rich.block && endOffset < last.length
    ? (last.type === "blockquote" ? { type: "paragraph", parent: last.id } : { type: last.type, parent: last.parent?.id })
    : undefined;
  const replaceEmpty = rich.block && !quote && lo === hi && first.isEmpty && first.children.length === 0;

  const lid = replaceEmpty || hi > lo ? alloc.alloc(1)[0]! : undefined;
  const at = replaceEmpty ? offAt(first) : lo;
  const prefixId = container ? alloc.alloc(1)[0]! : undefined;
  const prefix = prefixId === undefined ? undefined : spliceAt(doc, offAt(first) + 1, 0, [marker(prefixId, "paragraph", {}, first.id)]);
  const insertedAt = at + (prefix ? 1 : 0);
  // Into a list item, every pasted block becomes an item of that list (see `listBlocks`): joining
  // the caret's own item, unless that item is empty and being replaced.
  const landing: ListLanding | undefined = rich.block && list !== undefined
    ? { list: list.id, ...(replaceEmpty ? {} : { join: first.id }), ...(box ? { checked: false } : {}) }
    : undefined;
  const read = html !== undefined
    ? htmlContent(html, alloc, insertedAt, parent, landing, schema, views)
    : markdownContent(markdown!, clipboard.text, alloc, insertedAt, parent, landing, schema, views);
  const built = read && declared(read, schema);
  // HTML that builds no content at all (markup with nothing this editor can place) is not a
  // paste of nothing: the plain text beside it still holds the words. An empty transaction is
  // refused by the client ("transaction allocated no ids") -- measured in WebKit on a Google Docs list.
  if (built === null || built.content.length === 0) return plain(state, clipboard.text, lo, hi, start, first, quote, list, box, alloc);
  // The caret ends the pasted content, before the tail.
  const caret = endOf(built.content, prefixId === undefined ? start : { block: prefixId, offset: lo - offAt(first) - 1 });
  if (tail) built.content.push(marker(alloc.alloc(1)[0]!, tail.type, {}, tail.parent));
  const ops = [spliceAt(doc, at, replaceEmpty ? 1 : hi - lo, built.content, undefined, undefined, lid)];
  if (prefix) ops.unshift(prefix);
  // The marks are placed on the document the paste makes, applied at the clock the commit will
  // carry (txn-loop.ts's `nextClock`), so the trial resolves every register as the commit will.
  const after = apply(doc, tx({ origin: "user", peer: alloc.peer, clock: Math.min(highClock(doc) + 1, MAX_CLOCK) }, ...ops));
  const markOps = built.marks.map((mark) => addMark(after, mark.from, mark.to, mark.type, alloc.alloc(1)[0]!, mark.value, undefined, schema));
  return { ops: [...ops, ...markOps], selection: { anchor: caret } };
};

// Plain text where a name decides it; null where core's own lines are the same.
const plain = (
  state: EditorState, source: string, lo: number, hi: number, start: EditPoint, first: BlockHandle,
  quote: boolean, list: BlockHandle | undefined, box: boolean, alloc: Allocator,
): Edit | null => {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  // Into a list, a pasted line's leading indentation is the SOURCE's list formatting (a tab or
  // four spaces before a sub-item), never text the author wants kept in the item.
  const trims = list !== undefined && lines.some((line, i) => i > 0 && line !== line.trimStart());
  if (lines.length < 2 || !(quote || box || trims)) return null;
  const sibling = quote ? { type: "paragraph", parent: first.id } : { type: "list-item", parent: list!.id };
  const text = list === undefined ? lines.join("\n") : lines.map((line, i) => i > 0 ? line.trimStart() : line).join("\n");
  const plan = planEdit(state.doc, alloc, { kind: "paste", lo, hi, text, sibling }, undefined, undefined, 0, state.schema);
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
    const id = state.id(n);
    peer = id.peer;
    return Array.from({ length: n }, (_, i) => ({ peer: id.peer, counter: id.counter + i }));
  };
  return { get peer() { return peer ?? alloc(1)[0]!.peer; }, alloc, observe: () => {} };
};

// ---------------------------------------------------------------- Markdown

const TABLE_DELIMITER = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|\s*$/;

interface MarkdownPaste { readonly block: boolean }

/** Whether `source` reads as rich Markdown, and whether as blocks; undefined when it is plain text. */
const markdownPaste = (source: string): MarkdownPaste | undefined => {
  // Unsupported constructs stay on the old literal path; partial conversion would lose data.
  if (source.split("\n").some((line) => TABLE_DELIMITER.test(line))) return undefined;
  const blocks = parseMarkdown(source);
  if (blocks.some((b) => b.kind === "heading" && b.level > 3)) return undefined;
  if (!source.includes("\n") && blocks.length === 1 && blocks[0]?.kind === "paragraph") {
    return parseInline(source).spans.length > 0 ? { block: false } : undefined;
  }
  if (!blocks.some((b) => b.kind !== "paragraph" || b.inline.spans.length > 0)) return undefined;
  return { block: blocks.length !== 1 || blocks[0]?.kind !== "paragraph" };
};

const markdownContent = (
  paste: MarkdownPaste,
  source: string,
  alloc: Allocator,
  at: number,
  parent: PositionId | undefined,
  list: ListLanding | undefined,
  schema: Schema,
  views: readonly View[],
): { content: Run[]; marks: PasteMark[]; inserted: number } => {
  const content: Run[] = [];
  const marks: PasteMark[] = [];
  let inserted = 0;
  const blocks = paste.block
    ? parseMarkdown(source)
    : [{ kind: "paragraph" as const, inline: parseInline(source) }];

  const emitInline = (inline: MarkdownInline): void => {
    for (const span of inline.spans) {
      marks.push({ from: at + inserted + span.from, to: at + inserted + span.to, type: span.type, value: span.value });
    }
    if (inline.text.length > 0) {
      content.push(text(alloc.alloc(inline.text.length)[0]!, inline.text));
      inserted += inline.text.length;
    }
  };

  const emit = (type: string, inline: MarkdownInline, parent?: PositionId, attrs: { checked?: boolean; lang?: string } = {}): PositionId => {
    const id = alloc.alloc(1)[0]!;
    content.push(marker(id, type, {}, parent));
    const markerOffset = at + inserted;
    inserted += 1;
    if (attrs.checked !== undefined) marks.push({ from: markerOffset, to: markerOffset + 1, type: "checked", value: attrs.checked });
    if (attrs.lang !== undefined) marks.push({ from: markerOffset, to: markerOffset + 1, type: "lang", value: attrs.lang });
    emitInline(inline);
    return id;
  };

  const emitListItem = (item: MarkdownListItem, parent: PositionId): void => {
    const id = emit("list-item", item.inline, parent, item.checked === undefined ? {} : { checked: item.checked });
    for (const child of item.children) emitBlock(child, id);
  };

  const emitBlock = (block: MarkdownBlock, parent?: PositionId): void => {
    switch (block.kind) {
      case "heading":
        emit(block.level === 1 ? "heading" : block.level === 2 ? "heading-2" : "heading-3", block.inline, parent);
        return;
      case "paragraph": emit(schema.textBlock, block.inline, parent); return;
      case "blockquote": emit("blockquote", block.inline, parent); return;
      case "code": emit("code", { text: block.text, spans: [] }, parent, block.lang === undefined ? {} : { lang: block.lang }); return;
      case "list": {
        const id = emit(block.ordered ? "ordered-list" : "list", { text: "", spans: [] }, parent);
        for (const item of block.items) emitListItem(item, id);
        return;
      }
      case "image": {
        // Asked as the `<img>` it would be in HTML; unclaimed, it is its alt text.
        const img = document.implementation.createHTMLDocument("").createElement("img");
        img.setAttribute("src", block.src);
        img.setAttribute("alt", block.alt);
        const found = claimed(img, views, alloc, schema);
        if (found === null) emit(schema.textBlock, { text: block.alt, spans: [] }, parent);
        else { content.push(marker(found.host, schema.textBlock, {}, parent), found.run); inserted += 2; }
        return;
      }
    }
  };

  // Into a list item: the same rule clipboard-html.ts's `listBlocks` states -- every pasted block
  // becomes an item of the caret's list, and the first joins the caret's own item.
  const intoList = (landing: ListLanding): void => {
    let joined = landing.join === undefined;
    const item = (inline: MarkdownInline, checked?: boolean): PositionId => {
      if (!joined) { joined = true; emitInline(inline); return landing.join!; }
      const box = checked ?? landing.checked;
      return emit("list-item", inline, landing.list, box === undefined ? {} : { checked: box });
    };
    for (const block of blocks) {
      switch (block.kind) {
        case "list":
          for (const entry of block.items) {
            const id = item(entry.inline, entry.checked);
            for (const child of entry.children) emitBlock(child, id);
          }
          break;
        case "code": item({ text: block.text, spans: [] }); break;
        case "image": emitBlock(block, landing.list); break;
        default: item(block.inline);
      }
    }
  };

  if (!paste.block) emitInline((blocks[0] as Extract<MarkdownBlock, { kind: "paragraph" }>).inline);
  else if (list !== undefined) intoList(list);
  else for (const block of blocks) emitBlock(block, parent);
  return { content, marks, inserted };
};
