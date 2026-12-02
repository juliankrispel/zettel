import { marker, text, type Allocator, type PositionId, type Run, type Schema } from "@zettel/model";
import { parse as parseMarkdown, parseInline, type Block as MarkdownBlock, type Inline as MarkdownInline, type ListItem as MarkdownListItem } from "@zettel/markdown";
import { claimed, landPaste, richHtml, type ListLanding, type PasteHandler, type PasteMark, type View } from "@zettel/view-dom";

/** Pastes the clipboard's text as the blocks and marks it writes in Markdown, landing where
 *  `defaultPaste()` lands HTML. Null when the text is not recognised Markdown, and when the
 *  clipboard's HTML is rich for the surface's views: that paste is left to the handlers after it
 *  (`defaultPaste()` reads the HTML; listed alone, core lands the plain text).
 *  List it BEFORE `defaultPaste()`: that handler claims multi-line text in a quote or a todo
 *  item, so listed after it, Markdown pasted there is never read. */
export const markdownPaste: PasteHandler = (clipboard, state) => {
  const paste = recognised(clipboard.text);
  if (paste === undefined || richHtml(clipboard, state)) return null;
  return landPaste(state, paste.block, (alloc, at, parent, landing) =>
    markdownContent(paste, clipboard.text, alloc, at, parent, landing, state.schema, state.views));
};

const TABLE_DELIMITER = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|\s*$/;

interface MarkdownPaste { readonly block: boolean }

/** Whether `source` reads as rich Markdown, and whether as blocks; undefined when it is plain text. */
const recognised = (source: string): MarkdownPaste | undefined => {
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
): { content: Run[]; marks: PasteMark[] } => {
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

  // Into a list item: the rule `defaultPaste()` follows for HTML -- every pasted block becomes an
  // item of the caret's list, and the first joins the caret's own item.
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
  return { content, marks };
};
