import { claimed, landPaste, marker, richHtml, text, type Allocator, type Edit, type EditorState, type PasteHandler, type PasteMark, type PositionId, type Run, type Schema, type View } from "@zettel/editor";
import { parse as parseMarkdown, parseInline, type Block as MarkdownBlock, type Inline as MarkdownInline, type ListItem as MarkdownListItem } from "./markdown/index.js";
import { todoSiblings } from "./keys.js";

/** Pastes the clipboard's text as the blocks and marks it writes in Markdown, landing where
 *  `defaultPaste()` lands HTML; lines beside a todo item are todos. Null when the text is not
 *  recognised Markdown, and when the clipboard's HTML is rich for the surface's views: that paste
 *  is left to the handlers after it (`defaultPaste()` reads the HTML; listed alone, core lands the
 *  plain text). List it BEFORE `defaultPaste()`: that handler claims multi-line text in a block
 *  that holds the text block (a quote's own text), or among siblings it gives attributes, so
 *  listed after it, Markdown pasted there is never read. */
export const markdownPaste: PasteHandler = (clipboard, state) => {
  const paste = recognised(clipboard.text);
  if (paste === undefined || richHtml(clipboard, state)) return null;
  return landMarkdown(state, clipboard.text, paste.block);
};

/** `source` read as Markdown, as blocks or (`block` false) as inline text, landed where a paste lands. */
export const landMarkdown = (state: EditorState, source: string, block = true): Edit | null =>
  landPaste(state, block, (alloc, at, parent) => markdownContent({ block }, source, alloc, at, parent, state.schema, state.views), todoSiblings(state));

interface MarkdownPaste { readonly block: boolean }

/** Whether `source` reads as rich Markdown, and whether as blocks; undefined when it is plain text. */
const recognised = (source: string): MarkdownPaste | undefined => {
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
        // Asked as the `<img>` it would be in HTML; unclaimed, it is its line as written, which
        // the parser reads only when the whole line is `![alt](src)`, so this rebuilds it exactly.
        const img = document.implementation.createHTMLDocument("").createElement("img");
        img.setAttribute("src", block.src);
        img.setAttribute("alt", block.alt);
        const found = claimed(img, views, alloc, schema);
        if (found === null) emit(schema.textBlock, { text: `![${block.alt}](${block.src})`, spans: [] }, parent);
        else { content.push(marker(found.host, schema.textBlock, {}, parent), found.run); inserted += 2; }
        return;
      }
      case "table": {
        // Asked as the `<table>` it would be in HTML so any table island view in `views` claims it;
        // unclaimed (no table view registered), keep the raw Markdown lines verbatim.
        const hdoc = document.implementation.createHTMLDocument("");
        const tbl = hdoc.createElement("table");
        const fillCell = (cellEl: HTMLElement, inl: MarkdownInline): void => {
          const p = hdoc.createElement("p");
          const boundaries = [...new Set([0, inl.text.length, ...inl.spans.flatMap((s) => [s.from, s.to])])].sort((a, b) => a - b);
          for (let b = 0; b + 1 < boundaries.length; b++) {
            const from = boundaries[b]!, to = boundaries[b + 1]!;
            const slice = inl.text.slice(from, to);
            if (slice.length === 0) continue;
            let node: Node = hdoc.createTextNode(slice);
            for (const sp of inl.spans) {
              if (!(sp.from <= from && to <= sp.to)) continue;
              const tag = sp.type === "bold" ? "strong"
                : sp.type === "italic" ? "em"
                  : sp.type === "underline" ? "u"
                    : sp.type === "strikethrough" ? "s"
                      : sp.type === "code" ? "code"
                        : sp.type === "link" ? "a"
                          : null;
              if (tag === null) continue;
              const wrap = hdoc.createElement(tag);
              if (tag === "a" && sp.value) wrap.setAttribute("href", sp.value);
              wrap.appendChild(node);
              node = wrap;
            }
            p.appendChild(node);
          }
          cellEl.appendChild(p);
        };
        const appendRow = (cells: readonly MarkdownInline[], tag: "th" | "td"): void => {
          const tr = hdoc.createElement("tr");
          for (const c of cells) {
            const cellEl = hdoc.createElement(tag);
            fillCell(cellEl, c);
            tr.appendChild(cellEl);
          }
          tbl.appendChild(tr);
        };
        appendRow(block.header, "th");
        for (const r of block.rows) appendRow(r, "td");
        const found = claimed(tbl, views, alloc, schema);
        if (found === null) emit(schema.textBlock, { text: block.raw ?? "", spans: [] }, parent);
        else { content.push(marker(found.host, schema.textBlock, {}, parent), found.run); inserted += 2; }
        return;
      }
    }
  };

  if (!paste.block) emitInline((blocks[0] as Extract<MarkdownBlock, { kind: "paragraph" }>).inline);
  else for (const block of blocks) emitBlock(block, parent);
  return { content, marks };
};
