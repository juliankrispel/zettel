import { addMark, apply, defaultSchema, doc, island, marker, text, tx, type Allocator, type Doc, type PositionId, type Run, type Schema } from "@zettel/model";

export interface HtmlPaste {
  readonly source: string;
  readonly plain: string;
  readonly block: boolean;
  readonly headings: boolean;
  readonly images: boolean;
  readonly nested: boolean;
  readonly replaceEmptyAt?: number;
}

export interface PasteMark {
  readonly from: number;
  readonly to: number;
  readonly type: string;
  readonly value?: unknown;
}

const BLOCK_TAGS = new Set(["ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DETAILS", "DIV", "FIGURE", "H1", "H2", "H3", "H4", "H5", "H6", "HR", "IMG", "OL", "P", "PRE", "SECTION", "TABLE", "UL"]);
const BLOCK_SELECTOR = [...BLOCK_TAGS].join(",");
// An inline element that WRAPS blocks is a wrapper, not a run of text. Google Docs puts its whole
// clipboard inside `<b style="font-weight:normal" id="docs-internal-guid-…">`; read as inline,
// every list and paragraph inside it would be skipped and the paste would land nothing.
const wrapsBlocks = (node: Node): boolean =>
  node instanceof HTMLElement && !BLOCK_TAGS.has(node.tagName) && node.querySelector(BLOCK_SELECTOR) !== null;
const TEXT_BLOCKS = new Set(["P", "ADDRESS", "H1", "H2", "H3", "H4", "H5", "H6"]);
const RICH_SELECTOR = "p,div,address,article,aside,section,strong,b,em,i,u,ins,s,strike,del,code,a[href],[style],details,h1,h2,h3,h4,h5,h6,blockquote,ul,ol,pre,figure,img,table";

const parsedBody = (source: string): HTMLElement | null => {
  try { return new DOMParser().parseFromString(source, "text/html").body; }
  catch { return null; }
};

const meaningful = (node: Node): boolean => node.nodeType !== Node.TEXT_NODE || (node.nodeValue ?? "").trim().length > 0;

export const htmlPasteOf = (source: string, plain: string): HtmlPaste | undefined => {
  if (source.length === 0) return undefined;
  const body = parsedBody(source);
  if (body === null || !body.querySelector(RICH_SELECTOR)) return undefined;
  const top = [...body.childNodes].filter(meaningful);
  // A <br> outside code is a line break the author made: it means what Enter means, so the
  // paste is block content even when no block element carries it ("one<br>two").
  const breaks = [...body.querySelectorAll("br")].some((br) => br.closest("pre") === null);
  const block = breaks || top.some((node) => (node instanceof HTMLElement && BLOCK_TAGS.has(node.tagName)) || wrapsBlocks(node));
  return {
    source,
    plain,
    block,
    headings: body.querySelector("h1,h2,h3,h4,h5,h6") !== null,
    images: body.querySelector("figure,img") !== null,
    nested: body.querySelector("li ul,li ol,blockquote > p,details > :not(summary)") !== null,
  };
};

interface InlineContent {
  readonly text: string;
  readonly marks: readonly { readonly from: number; readonly to: number; readonly type: string; readonly value?: unknown }[];
}

const marksFor = (el: HTMLElement): { type: string; value?: unknown }[] => {
  const tag = el.tagName;
  const out: { type: string; value?: unknown }[] = [];
  const weight = el.style.fontWeight.toLowerCase();
  const decoration = `${el.style.textDecorationLine} ${el.style.textDecoration}`.toLowerCase();
  if (tag === "STRONG" || tag === "B" || weight === "bold" || Number.parseInt(weight, 10) >= 600) out.push({ type: "bold" });
  if (tag === "EM" || tag === "I" || /italic|oblique/.test(el.style.fontStyle)) out.push({ type: "italic" });
  if (tag === "U" || tag === "INS" || decoration.includes("underline")) out.push({ type: "underline" });
  if (tag === "S" || tag === "STRIKE" || tag === "DEL" || decoration.includes("line-through")) out.push({ type: "strikethrough" });
  if (tag === "CODE" && el.parentElement?.tagName !== "PRE") out.push({ type: "code" });
  if (tag === "A") {
    const href = el.getAttribute("href");
    if (href) out.push({ type: "link", value: href });
  }
  return out;
};

const inlineOf = (nodes: Iterable<Node>): InlineContent => {
  let value = "";
  const marks: { from: number; to: number; type: string; value?: unknown }[] = [];
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) { value += node.nodeValue ?? ""; return; }
    if (!(node instanceof HTMLElement)) return;
    if (node.matches("script,style,meta,input,button,[data-z-card-part]")) return;
    if (node.tagName === "BR") { value += "\n"; return; }
    if (BLOCK_TAGS.has(node.tagName) && node.tagName !== "DIV") return;
    const from = value.length;
    for (const child of node.childNodes) walk(child);
    const to = value.length;
    if (to > from) for (const mark of marksFor(node)) marks.push({ from, to, ...mark });
  };
  for (const node of nodes) walk(node);
  return { text: value, marks };
};

const blockInlineOf = (nodes: Iterable<Node>): InlineContent => {
  const values = [...nodes];
  const fillerOnly = values.every((node) =>
    (node.nodeType === Node.TEXT_NODE && (node.nodeValue ?? "").trim().length === 0) ||
    (node instanceof HTMLElement && node.tagName === "BR"),
  );
  return fillerOnly ? { text: "", marks: [] } : inlineOf(values);
};

// Leading and trailing whitespace inside a pasted block is source formatting (indentation,
// "<li>\n  red\n</li>", a GitHub task's " red" after its checkbox), never the author's text.
const trimmed = (value: InlineContent): InlineContent => {
  const start = value.text.length - value.text.trimStart().length;
  const text = value.text.trim();
  if (text === value.text) return value;
  return {
    text,
    marks: value.marks
      .map((mark) => ({ ...mark, from: Math.max(0, mark.from - start), to: Math.min(text.length, mark.to - start) }))
      .filter((mark) => mark.to > mark.from),
  };
};

/** `value` cut at each "\n" into lines, each with the marks that fall inside it. */
const linesOf = (value: InlineContent): InlineContent[] => {
  const out: InlineContent[] = [];
  let from = 0;
  for (const text of value.text.split("\n")) {
    const to = from + text.length;
    out.push({
      text,
      marks: value.marks
        .map((mark) => ({ ...mark, from: Math.max(mark.from, from) - from, to: Math.min(mark.to, to) - from }))
        .filter((mark) => mark.to > mark.from),
    });
    from = to + 1;
  }
  return out;
};

/** The inverse of `linesOf`, for lines that stay together in one `block` call. */
const joinLines = (lines: readonly InlineContent[]): InlineContent => {
  let text = "";
  const marks: InlineContent["marks"][number][] = [];
  for (const [i, line] of lines.entries()) {
    if (i > 0) text += "\n";
    for (const mark of line.marks) marks.push({ ...mark, from: mark.from + text.length, to: mark.to + text.length });
    text += line.text;
  }
  return { text, marks };
};

const directInlineNodes = (el: HTMLElement): Node[] => [...el.childNodes].filter((node) =>
  !(node instanceof HTMLElement) || (!BLOCK_TAGS.has(node.tagName) && node.tagName !== "BR") || node.tagName === "BR",
);

class Builder {
  readonly content: Run[] = [];
  readonly marks: PasteMark[] = [];
  inserted = 0;

  constructor(readonly alloc: Allocator, readonly at: number, readonly schema: Schema) {}

  inline(value: InlineContent): void {
    const start = this.at + this.inserted;
    for (const mark of value.marks) this.marks.push({ from: start + mark.from, to: start + mark.to, type: mark.type, value: mark.value });
    if (value.text.length > 0) {
      this.content.push(text(this.alloc.alloc(value.text.length)[0]!, value.text));
      this.inserted += value.text.length;
    }
  }

  /** A block, split at its line breaks into same-type blocks (the model holds no in-block
   *  newline; a pasted <br> means Enter). Code keeps its newlines. Returns the LAST block, so a
   *  nested list after "a<br>b" in an item follows "b". */
  block(type: string, value: InlineContent = { text: "", marks: [] }, parent?: PositionId, attrs: Record<string, unknown> = {}): PositionId {
    if (type === "code" || !value.text.includes("\n")) return this.oneBlock(type, value, parent, attrs);
    let id: PositionId | undefined;
    for (const [i, line] of linesOf(value).entries()) id = this.oneBlock(type, line, parent, i === 0 ? attrs : {});
    return id!;
  }

  private oneBlock(type: string, value: InlineContent, parent?: PositionId, attrs: Record<string, unknown> = {}): PositionId {
    const id = this.alloc.alloc(1)[0]!;
    this.content.push(marker(id, type, {}, parent));
    const off = this.at + this.inserted++;
    for (const [name, markValue] of Object.entries(attrs)) this.marks.push({ from: off, to: off + 1, type: name, value: markValue });
    this.inline(value);
    return id;
  }

  blocks(nodes: Iterable<Node>, parent?: PositionId): void {
    const loose: Node[] = [];
    const flush = (): void => {
      if (loose.some(meaningful)) this.block("paragraph", inlineOf(loose), parent);
      loose.length = 0;
    };
    for (const node of nodes) {
      if (node instanceof HTMLElement && BLOCK_TAGS.has(node.tagName)) {
        flush();
        this.element(node, parent);
      } else if (wrapsBlocks(node)) {
        flush();
        this.blocks(node.childNodes, parent);
      } else {
        loose.push(node);
      }
    }
    flush();
  }

  element(el: HTMLElement, parent?: PositionId): void {
    switch (el.tagName) {
      case "H1": this.block("heading", blockInlineOf(el.childNodes), parent); return;
      case "H2": this.block("heading-2", blockInlineOf(el.childNodes), parent); return;
      case "H3": case "H4": case "H5": case "H6": this.block("heading-3", blockInlineOf(el.childNodes), parent); return;
      case "P": case "ADDRESS": {
        const image = el.querySelector(":scope > img");
        if (image && [...el.childNodes].every((node) => node === image || !meaningful(node))) this.figure(image as HTMLElement, parent);
        else this.block("paragraph", blockInlineOf(el.childNodes), parent);
        return;
      }
      case "PRE": {
        const lang = /(?:^|\s)language-([^\s]+)/.exec(el.querySelector("code")?.className ?? "")?.[1];
        this.block("code", { text: el.textContent ?? "", marks: [] }, parent, lang ? { lang } : {});
        return;
      }
      case "BLOCKQUOTE": case "DETAILS": {
        const summary = el.tagName === "DETAILS" ? el.querySelector(":scope > summary") : null;
        const own = summary ? blockInlineOf(summary.childNodes) : blockInlineOf(directInlineNodes(el));
        const id = this.block(el.tagName === "DETAILS" ? "details" : "blockquote", own, parent);
        const children = el.tagName === "DETAILS"
          ? [...el.childNodes].filter((node) => node !== summary)
          : [...el.childNodes].filter((node) => !directInlineNodes(el).includes(node));
        this.blocks(children, id);
        return;
      }
      case "UL": case "OL": {
        const attrs = el.tagName === "OL" && el.hasAttribute("start") ? { start: Number(el.getAttribute("start")) } : {};
        const id = this.block(el.tagName === "OL" ? "ordered-list" : "list", { text: "", marks: [] }, parent, attrs);
        this.listChildren(el, id);
        return;
      }
      case "FIGURE": this.figure(el, parent); return;
      case "IMG": this.figure(el, parent); return;
      case "TABLE": this.table(el, parent); return;
      case "DIV": case "ARTICLE": case "ASIDE": case "SECTION":
        if ([...el.children].some((child) => BLOCK_TAGS.has(child.tagName))) this.blocks(el.childNodes, parent);
        else this.block("paragraph", blockInlineOf(el.childNodes), parent);
        return;
      case "HR": this.block("paragraph", { text: "---", marks: [] }, parent); return;
      default: this.blocks(el.childNodes, parent);
    }
  }

  /**
   * A list's children. Google Docs (and some other exporters) write a sub-list as a `<ul>`
   * directly inside the parent `<ul>`, beside the `<li>`s rather than inside one: that sub-list
   * belongs to the item before it. Reading only `:scope > li` dropped every nested item.
   */
  listChildren(el: HTMLElement, list: PositionId, make?: (value: InlineContent, attrs: Record<string, unknown>) => PositionId): void {
    let last: PositionId | null = null;
    for (const child of el.children as HTMLCollectionOf<HTMLElement>) {
      if (child.tagName === "LI") {
        last = this.listItem(child, list, make);
      } else if (child.tagName === "UL" || child.tagName === "OL") {
        if (last === null) last = make ? make({ text: "", marks: [] }, {}) : this.block("list-item", { text: "", marks: [] }, list);
        this.element(child, last);
      }
    }
  }

  /**
   * One `<li>`. A list item holds text and nested lists, never paragraphs, so text that arrives
   * wrapped in a block (`<li><p>red</p></li>`, which Google Docs and many editors emit) is the
   * item's own text; a second text block in the same `<li>` becomes the next item. `make` is how
   * an item is minted, so a paste into a list can join its first item to the caret's item.
   */
  listItem(el: HTMLElement, parent: PositionId, make = (value: InlineContent, attrs: Record<string, unknown>): PositionId => this.block("list-item", value, parent, attrs)): PositionId {
    // A todo's state: its own box when the copy brought one, else the state this editor writes on
    // the item itself (render.ts's appendTaskCheckbox), which survives a copy that began mid-text.
    const box = el.querySelector(":scope > input[type=checkbox]") as HTMLInputElement | null;
    const stated = el.getAttribute("data-z-checked");
    const attrs = box ? { checked: box.checked } : stated === "true" || stated === "false" ? { checked: stated === "true" } : {};
    const own = blockInlineOf(directInlineNodes(el));
    const blockKids = ([...el.children] as HTMLElement[]).filter((child) => BLOCK_TAGS.has(child.tagName) || wrapsBlocks(child));
    let id: PositionId | null = null;
    const textOf = (child: HTMLElement): InlineContent | null =>
      TEXT_BLOCKS.has(child.tagName) || (child.tagName === "DIV" && !child.querySelector(BLOCK_SELECTOR))
        ? blockInlineOf(child.childNodes)
        : null;
    if (own.text.trim().length > 0 || blockKids.length === 0) id = make(trimmed(own), attrs);
    for (const child of blockKids) {
      const lifted = textOf(child);
      if (lifted !== null) { id = id === null ? make(trimmed(lifted), attrs) : this.block("list-item", trimmed(lifted), parent); continue; }
      if (wrapsBlocks(child) || child.tagName === "DIV") { this.listItemBlocks(child, parent, () => id, (next) => { id = next; }, make, attrs); continue; }
      id ??= make({ text: "", marks: [] }, attrs);
      this.element(child, id);
    }
    return id ?? make({ text: "", marks: [] }, attrs);
  }

  /** A wrapper inside an `<li>` (`<div>`, or an inline element around blocks): its blocks read as the item's. */
  private listItemBlocks(el: HTMLElement, parent: PositionId, current: () => PositionId | null, set: (id: PositionId) => void, make: (value: InlineContent, attrs: Record<string, unknown>) => PositionId, attrs: Record<string, unknown>): void {
    for (const child of el.children as HTMLCollectionOf<HTMLElement>) {
      if (TEXT_BLOCKS.has(child.tagName)) {
        const value = trimmed(blockInlineOf(child.childNodes));
        set(current() === null ? make(value, attrs) : this.block("list-item", value, parent));
      } else if (BLOCK_TAGS.has(child.tagName)) {
        const id = current() ?? make({ text: "", marks: [] }, attrs);
        set(id);
        this.element(child, id);
      }
    }
  }

  /**
   * Blocks pasted INTO a list item. Pasting into a list means what typing there means: every
   * pasted block becomes an item of the caret's list, in place. Without this a pasted `<ul>` was a
   * list inside a list and a pasted `<p>` a paragraph inside one -- both uncontainable, so both
   * were carried to after the whole list. The first pasted block's text joins the caret's own
   * item (`join`), exactly as the first line of a plain multi-line paste does; with no `join`
   * (the caret's item was empty and is being replaced) it is minted like the rest.
   */
  listBlocks(nodes: Iterable<Node>, list: PositionId, join?: PositionId, checked?: boolean): void {
    let joined = join === undefined;
    const item = (value: InlineContent, attrs: Record<string, unknown> = {}): PositionId => {
      const box = "checked" in attrs || checked === undefined ? attrs : { ...attrs, checked };
      if (!joined) {
        joined = true;
        const [first, ...rest] = linesOf(value);
        this.inline(first!);
        return rest.length === 0 ? join! : this.block("list-item", joinLines(rest), list, box);
      }
      return this.block("list-item", value, list, box);
    };
    const loose: Node[] = [];
    const flush = (): void => {
      if (loose.some(meaningful)) item(trimmed(inlineOf(loose)));
      loose.length = 0;
    };
    const visit = (node: Node): void => {
      if (!(node instanceof HTMLElement)) { loose.push(node); return; }
      if (!BLOCK_TAGS.has(node.tagName)) {
        if (wrapsBlocks(node)) { flush(); for (const child of node.childNodes) visit(child); }
        else loose.push(node);
        return;
      }
      flush();
      switch (node.tagName) {
        case "UL": case "OL":
          this.listChildren(node, list, item);
          return;
        case "DIV": case "ARTICLE": case "ASIDE": case "SECTION":
          if ([...node.children].some((child) => BLOCK_TAGS.has(child.tagName))) for (const child of node.childNodes) visit(child);
          else item(trimmed(blockInlineOf(node.childNodes)));
          return;
        case "BLOCKQUOTE": case "DETAILS":
          for (const child of node.childNodes) visit(child);
          return;
        case "PRE": item({ text: node.textContent ?? "", marks: [] }); return;
        case "HR": return;
        default:
          if (TEXT_BLOCKS.has(node.tagName)) { item(trimmed(blockInlineOf(node.childNodes))); return; }
          this.element(node, list);
      }
    };
    for (const node of nodes) visit(node);
    flush();
  }

  private slot(nodes: Iterable<Node>): Doc {
    const nested = new Builder(this.alloc, 0, this.schema);
    const values = [...nodes];
    if (values.some((node) => node instanceof HTMLElement && BLOCK_TAGS.has(node.tagName))) nested.blocks(values);
    else nested.block("paragraph", inlineOf(values));
    let result = doc(...nested.content);
    if (nested.marks.length > 0) {
      const ops = nested.marks.map((mark) => addMark(result, mark.from, mark.to, mark.type, this.alloc.alloc(1)[0]!, mark.value, undefined, this.schema));
      result = apply(result, tx({ origin: "paste", agent: this.alloc.agent }, ...ops));
    }
    return result;
  }

  figure(el: HTMLElement, parent?: PositionId): void {
    const image = el.matches("img") ? el as HTMLImageElement : el.querySelector("img");
    const raw = image?.getAttribute("src") ?? "";
    const caption = el.querySelector("figcaption");
    const asset = /^(?:https?:\/\/[^/]+\/|\/)?(assets\/[a-f0-9]{64}\.(?:png|jpg|gif|webp))(?:[?#].*)?$/i.exec(raw)?.[1];
    if (!asset) {
      if (caption) this.blocks(caption.childNodes, parent);
      else if (image?.alt) this.block("paragraph", { text: image.alt, marks: [] }, parent);
      return;
    }
    this.block("paragraph", { text: "", marks: [] }, parent);
    this.content.push(island(
      this.alloc.alloc(1)[0]!,
      "figure",
      { asset, ...(image?.alt ? { alt: image.alt } : {}) },
      { caption: this.slot(caption?.childNodes ?? []), media: doc() },
    ));
    this.inserted++;
  }

  table(el: HTMLElement, parent?: PositionId): void {
    const rows = [...el.querySelectorAll(":scope > tbody > tr, :scope > thead > tr, :scope > tfoot > tr, :scope > tr")];
    const placed: { el: HTMLElement; row: number; col: number; rows: number; cols: number }[] = [];
    const occupied = new Set<string>();
    let width = 0;
    rows.forEach((row, r) => {
      let c = 0;
      for (const cell of row.querySelectorAll(":scope > th, :scope > td")) {
        while (occupied.has(`${r}:${c}`)) c++;
        const rowSpan = Math.max(1, Number((cell as HTMLTableCellElement).rowSpan) || 1);
        const colSpan = Math.max(1, Number((cell as HTMLTableCellElement).colSpan) || 1);
        placed.push({ el: cell as HTMLElement, row: r, col: c, rows: rowSpan, cols: colSpan });
        for (let rr = r; rr < r + rowSpan; rr++) for (let cc = c; cc < c + colSpan; cc++) occupied.add(`${rr}:${cc}`);
        c += colSpan;
        width = Math.max(width, c);
      }
    });
    if (rows.length === 0 || width === 0) { this.block("paragraph", inlineOf([el]), parent); return; }
    this.block("paragraph", { text: "", marks: [] }, parent);
    const rowIds = rows.map(() => this.alloc.alloc(1)[0]!);
    const colIds = Array.from({ length: width }, () => this.alloc.alloc(1)[0]!);
    const slots: Record<string, Doc> = {};
    const merges: { id: PositionId; anchorRow: PositionId; anchorCol: PositionId; rows: PositionId[]; cols: PositionId[] }[] = [];
    const key = (r: number, c: number): string => `${rowIds[r]!.agent}:${rowIds[r]!.counter}|${colIds[c]!.agent}:${colIds[c]!.counter}`;
    for (const cell of placed) {
      const internal = [...cell.el.querySelectorAll(":scope > [data-z-slot]")];
      if (internal.length > 0) {
        let i = 0;
        for (let rr = cell.row; rr < cell.row + cell.rows; rr++) for (let cc = cell.col; cc < cell.col + cell.cols; cc++) {
          slots[key(rr, cc)] = this.slot(internal[i++]?.childNodes ?? []);
        }
      } else {
        slots[key(cell.row, cell.col)] = this.slot(cell.el.childNodes);
      }
      if (cell.rows > 1 || cell.cols > 1) merges.push({
        id: this.alloc.alloc(1)[0]!, anchorRow: rowIds[cell.row]!, anchorCol: colIds[cell.col]!,
        rows: rowIds.slice(cell.row, cell.row + cell.rows), cols: colIds.slice(cell.col, cell.col + cell.cols),
      });
    }
    this.content.push(island(this.alloc.alloc(1)[0]!, "table", { rowIds, colIds, ...(merges.length ? { merges } : {}) }, slots));
    this.inserted++;
  }
}

/** Where a block paste lands when the caret is in a list item: that item's list, and the item the
 *  first pasted block joins (absent when the caret's item is empty and is replaced instead). */
export interface ListLanding {
  readonly list: PositionId;
  readonly join?: PositionId;
  /** The box an item gets when it brings none of its own: pasting into a todo list makes todos. */
  readonly checked?: boolean;
}

export const htmlContent = (
  paste: HtmlPaste, alloc: Allocator, at: number, parent?: PositionId, list?: ListLanding,
  schema: Schema = defaultSchema,
): { content: Run[]; marks: PasteMark[]; inserted: number } | null => {
  const body = parsedBody(paste.source);
  if (body === null) return null;
  const builder = new Builder(alloc, at, schema);
  if (paste.block && list !== undefined) builder.listBlocks(body.childNodes, list.list, list.join, list.checked);
  else if (paste.block) builder.blocks(body.childNodes, parent);
  else {
    let rich = inlineOf(body.childNodes);
    if (rich.text !== paste.plain && rich.text.trim() === paste.plain.trim()) {
      const shift = paste.plain.indexOf(rich.text.trim()) - rich.text.indexOf(rich.text.trim());
      rich = { text: paste.plain, marks: rich.marks.map((mark) => ({ ...mark, from: mark.from + shift, to: mark.to + shift })) };
    }
    builder.inline(rich);
  }
  return { content: builder.content, marks: builder.marks, inserted: builder.inserted };
};
