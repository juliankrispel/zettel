import { addMark, apply, doc, marker, text, tx, type Allocator, type BlockDef, type IslandRun, type PositionId, type Run, type Schema } from "@zettel/model";
import { attrFits } from "@zettel/projection";
import { defaultViews } from "./default-views.js";
import type { Block, Island, Mark, PasteCtx, View } from "./islands/island-view.js";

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
const TEXT_BLOCKS = new Set(["P", "ADDRESS", "H1", "H2", "H3", "H4", "H5", "H6"]);
const RICH_SELECTOR = "p,div,address,article,aside,section,strong,b,em,i,u,ins,s,strike,del,code,a[href],[style],details,h1,h2,h3,h4,h5,h6,blockquote,ul,ol,pre,figure,img,table";

/** A throw from a view's own paste code (`fromHtml`, an island's builder). mount contains it: the
 *  paste lands as its plain text. Any other throw is core's, and escapes. */
export class ViewThrew extends Error {}
const asked = <T>(ask: () => T): T => {
  try { return ask(); }
  catch (e) { throw e instanceof ViewThrew ? e : new ViewThrew(e instanceof Error ? e.message : String(e)); }
};

const parsedBody = (source: string): HTMLElement | null => {
  try { return new DOMParser().parseFromString(source, "text/html").body; }
  catch { return null; }
};

const meaningful = (node: Node): boolean => node.nodeType !== Node.TEXT_NODE || (node.nodeValue ?? "").trim().length > 0;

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

interface BlockClaim { readonly definition: BlockDef; readonly attrs: Readonly<Record<string, unknown>> }

/**
 * The listed views, read the way paste asks them, and the one answer to "is this element a block":
 * a structural tag, or an element a block view claims. Each view is asked at most once per element.
 */
class Reader {
  readonly islands: readonly Island[];
  private readonly blockViews: readonly Block[];
  private readonly markViews: readonly Mark[];
  private readonly claims = new WeakMap<Element, BlockClaim | null>();
  private readonly marked = new WeakMap<Element, readonly { type: string; value?: unknown }[]>();

  constructor(views: readonly View[]) {
    this.islands = views.filter((v): v is Island => v.definition.kind === "island");
    this.blockViews = views.filter((v): v is Block => v.definition.kind === "block" && (v as Block).fromHtml !== undefined);
    this.markViews = views.filter((v): v is Mark => v.definition.kind === "mark" && (v as Mark).fromHtml !== undefined);
  }

  /** The first block view, in list order, to answer for `el`, with each declared attribute whose value fits. */
  block(el: Element): BlockClaim | null {
    if (!(el instanceof HTMLElement)) return null;
    let found = this.claims.get(el);
    if (found !== undefined) return found;
    found = null;
    for (const { definition, fromHtml } of this.blockViews) {
      const answer = asked(() => fromHtml!(el));
      if (answer === null) continue;
      const attrs = Object.entries(definition.attrs).filter(([name, type]) => attrFits(answer[name], type));
      found = { definition, attrs: Object.fromEntries(attrs.map(([name]) => [name, answer[name]])) };
      break;
    }
    this.claims.set(el, found);
    return found;
  }

  /** Every mark a listed mark view puts on `el`'s text. */
  marks(el: HTMLElement): readonly { type: string; value?: unknown }[] {
    let found = this.marked.get(el);
    if (found !== undefined) return found;
    found = this.markViews.flatMap(({ definition: { name, value: type }, fromHtml }) => {
      const answer = asked(() => fromHtml!(el));
      if (type === undefined) return answer === true ? [{ type: name }] : [];
      return answer !== "" && attrFits(answer, type) ? [{ type: name, value: answer }] : [];
    });
    this.marked.set(el, found);
    return found;
  }

  blockLevel(node: Node): boolean {
    return node instanceof HTMLElement && (BLOCK_TAGS.has(node.tagName) || this.block(node) !== null);
  }

  holdsBlocks(el: Element): boolean {
    return el.querySelector(BLOCK_SELECTOR) !== null || (this.blockViews.length > 0 && [...el.querySelectorAll("*")].some((child) => this.block(child) !== null));
  }

  // An inline element that WRAPS blocks is a wrapper, not a run of text. Google Docs puts its whole
  // clipboard inside `<b style="font-weight:normal" id="docs-internal-guid-…">`; read as inline,
  // every list and paragraph inside it would be skipped and the paste would land nothing.
  wrapsBlocks(node: Node): boolean {
    return node instanceof HTMLElement && !this.blockLevel(node) && this.holdsBlocks(node);
  }

  inline(nodes: Iterable<Node>): InlineContent {
    let value = "";
    const marks: { from: number; to: number; type: string; value?: unknown }[] = [];
    const walk = (node: Node): void => {
      if (node.nodeType === Node.TEXT_NODE) { value += node.nodeValue ?? ""; return; }
      if (!(node instanceof HTMLElement)) return;
      if (node.matches("script,style,meta,input,button,[data-z-card-part]")) return;
      if (node.tagName === "BR") { value += "\n"; return; }
      if (this.blockLevel(node) && node.tagName !== "DIV") return;
      const from = value.length;
      for (const child of node.childNodes) walk(child);
      const to = value.length;
      if (to > from) for (const mark of [...marksFor(node), ...this.marks(node)]) marks.push({ from, to, ...mark });
    };
    for (const node of nodes) walk(node);
    return { text: value, marks };
  }

  blockInline(nodes: Iterable<Node>): InlineContent {
    const values = [...nodes];
    const fillerOnly = values.every((node) =>
      (node.nodeType === Node.TEXT_NODE && (node.nodeValue ?? "").trim().length === 0) ||
      (node instanceof HTMLElement && node.tagName === "BR"),
    );
    return fillerOnly ? { text: "", marks: [] } : this.inline(values);
  }

  directInlineNodes(el: HTMLElement): Node[] {
    return [...el.childNodes].filter((node) => !this.blockLevel(node));
  }

  /** Whether anything in `body` is claimed by a block or mark view. */
  claimsAny(body: HTMLElement): boolean {
    return [...body.querySelectorAll<HTMLElement>("*")].some((el) => this.block(el) !== null || this.marks(el).length > 0);
  }
}

export const htmlPasteOf = (source: string, plain: string, views: readonly View[] = defaultViews): HtmlPaste | undefined => {
  if (source.length === 0) return undefined;
  const body = parsedBody(source);
  if (body === null) return undefined;
  const reader = new Reader(views);
  if (!body.querySelector(RICH_SELECTOR) && !reader.claimsAny(body)) return undefined;
  const top = [...body.childNodes].filter(meaningful);
  // A <br> outside code is a line break the author made: it means what Enter means, so the
  // paste is block content even when no block element carries it ("one<br>two").
  const breaks = [...body.querySelectorAll("br")].some((br) => br.closest("pre") === null);
  const block = breaks || top.some((node) => reader.blockLevel(node) || reader.wrapsBlocks(node));
  return {
    source,
    plain,
    block,
    headings: body.querySelector("h1,h2,h3,h4,h5,h6") !== null,
    images: body.querySelector("figure,img") !== null,
    nested: body.querySelector("li ul,li ol,blockquote > p,details > :not(summary)") !== null,
  };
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

/** What a reader built, kept to what `schema` declares: a block of a type it does not know is its
 *  text block, and a mark or attribute it does not declare is dropped. */
export const declared = <T extends { readonly content: Run[]; readonly marks: PasteMark[] }>(built: T, schema: Schema): T => ({
  ...built,
  content: built.content.map((run) => run.kind === "marker" && !schema.knowsBlock(run.markerType) ? { ...run, markerType: schema.textBlock } : run),
  marks: built.marks.filter((mark) => schema.mark(mark.type) !== undefined || schema.isAttr(mark.type)),
});

/** What paste hands an island's `fromHtml`: `slot` reads nodes into a slot document by this
 *  file's rules, asking the same views. */
const pasteCtx = (alloc: Allocator, schema: Schema, reader: Reader): PasteCtx => ({
  alloc,
  slot: (nodes) => {
    const nested = new Builder(alloc, 0, schema, reader);
    const values = [...nodes];
    if (values.some((node) => reader.blockLevel(node))) nested.blocks(values);
    else nested.block(schema.textBlock, reader.inline(values));
    const { content, marks } = declared(nested, schema);
    let result = doc(...content);
    if (marks.length > 0) {
      const ops = marks.map((mark) => addMark(result, mark.from, mark.to, mark.type, alloc.alloc(1)[0]!, mark.value, undefined, schema));
      result = apply(result, tx({ origin: "paste", peer: alloc.peer }, ...ops));
    }
    return result;
  },
});

/** The first listed island, in list order, that decides to build for `el`: its run, and the id of
 *  the empty text block that hosts it; null when none does. Inserted ids must ascend in document
 *  order, so once an island decides, `before` places what precedes it, the host's id is minted,
 *  and only then does the island's builder allocate. */
const claimedBy = (el: HTMLElement, reader: Reader, alloc: Allocator, schema: Schema, before: () => void): { host: PositionId; run: IslandRun } | null => {
  for (const { definition, fromHtml } of reader.islands) {
    const build = asked(() => fromHtml?.(el) ?? null);
    if (build === null) continue;
    before();
    const host = alloc.alloc(1)[0]!;
    const run = asked(() => build(pasteCtx(alloc, schema, reader)));
    if (run.islandType !== definition.name) throw new Error(`paste: island "${definition.name}" built a "${run.islandType}"`);
    return { host, run };
  }
  return null;
};

export const claimed = (el: HTMLElement, views: readonly View[], alloc: Allocator, schema: Schema, before = (): void => {}): { host: PositionId; run: IslandRun } | null =>
  claimedBy(el, new Reader(views), alloc, schema, before);

class Builder {
  readonly content: Run[] = [];
  readonly marks: PasteMark[] = [];
  inserted = 0;

  constructor(readonly alloc: Allocator, readonly at: number, readonly schema: Schema, readonly r: Reader) {}

  /** Asks the islands for `el`. On a claim: pending loose inline first, then the empty host
   *  text block under `parent`, then the island. */
  private claim(el: HTMLElement, parent: PositionId | undefined, flush: () => void): boolean {
    const found = claimedBy(el, this.r, this.alloc, this.schema, flush);
    if (found === null) return false;
    this.content.push(marker(found.host, this.schema.textBlock, {}, parent), found.run);
    this.inserted += 2;
    return true;
  }

  /** Asks the block views for `el`. A claimed block that holds text takes `el`'s inline nodes as
   *  its own; its block-level children are its children when it may contain any, else the blocks
   *  after it. One that holds no text reads every child node as its children. */
  private claimBlock(el: HTMLElement, parent: PositionId | undefined, flush: () => void): boolean {
    const found = this.r.block(el);
    if (found === null) return false;
    flush();
    const { definition, attrs } = found;
    const own = definition.text ? this.r.directInlineNodes(el) : [];
    const id = this.block(definition.name, this.r.blockInline(own), parent, attrs);
    const rest = [...el.childNodes].filter((node) => !own.includes(node));
    this.blocks(rest, !definition.text || definition.contains.length > 0 ? id : parent);
    return true;
  }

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
  block(type: string, value: InlineContent = { text: "", marks: [] }, parent?: PositionId, attrs: Readonly<Record<string, unknown>> = {}): PositionId {
    if (type === "code" || !value.text.includes("\n")) return this.oneBlock(type, value, parent, attrs);
    let id: PositionId | undefined;
    for (const [i, line] of linesOf(value).entries()) id = this.oneBlock(type, line, parent, i === 0 ? attrs : {});
    return id!;
  }

  private oneBlock(type: string, value: InlineContent, parent?: PositionId, attrs: Readonly<Record<string, unknown>> = {}): PositionId {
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
      if (loose.some(meaningful)) this.block(this.schema.textBlock, this.r.inline(loose), parent);
      loose.length = 0;
    };
    for (const node of nodes) {
      if (node instanceof HTMLElement && (this.claim(node, parent, flush) || this.claimBlock(node, parent, flush))) continue;
      if (node instanceof HTMLElement && this.r.blockLevel(node)) {
        flush();
        this.element(node, parent);
      } else if (this.r.wrapsBlocks(node)) {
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
      case "H1": this.block("heading", this.r.blockInline(el.childNodes), parent); return;
      case "H2": this.block("heading-2", this.r.blockInline(el.childNodes), parent); return;
      case "H3": case "H4": case "H5": case "H6": this.block("heading-3", this.r.blockInline(el.childNodes), parent); return;
      case "P": case "ADDRESS": {
        const image = el.querySelector(":scope > img");
        if (image && [...el.childNodes].every((node) => node === image || !meaningful(node))) this.blocks([image], parent);
        else this.block(this.schema.textBlock, this.r.blockInline(el.childNodes), parent);
        return;
      }
      case "PRE": {
        const lang = /(?:^|\s)language-([^\s]+)/.exec(el.querySelector("code")?.className ?? "")?.[1];
        this.block("code", { text: el.textContent ?? "", marks: [] }, parent, lang ? { lang } : {});
        return;
      }
      case "BLOCKQUOTE": case "DETAILS": {
        const summary = el.tagName === "DETAILS" ? el.querySelector(":scope > summary") : null;
        const own = summary ? this.r.blockInline(summary.childNodes) : this.r.blockInline(this.r.directInlineNodes(el));
        const id = this.block(el.tagName === "DETAILS" ? "details" : "blockquote", own, parent);
        const children = el.tagName === "DETAILS"
          ? [...el.childNodes].filter((node) => node !== summary)
          : [...el.childNodes].filter((node) => !this.r.directInlineNodes(el).includes(node));
        this.blocks(children, id);
        return;
      }
      case "UL": case "OL": {
        const attrs = el.tagName === "OL" && el.hasAttribute("start") ? { start: Number(el.getAttribute("start")) } : {};
        const id = this.block(el.tagName === "OL" ? "ordered-list" : "list", { text: "", marks: [] }, parent, attrs);
        this.listChildren(el, id);
        return;
      }
      // Unclaimed by any view: a figure is its caption, else its image's alt text; an image
      // is its alt text; a table is each cell's content in document order.
      case "FIGURE": case "IMG": {
        const caption = el.querySelector("figcaption");
        const alt = (el.tagName === "IMG" ? el : el.querySelector("img"))?.getAttribute("alt");
        if (caption) this.blocks(caption.childNodes, parent);
        else if (alt) this.block(this.schema.textBlock, { text: alt, marks: [] }, parent);
        return;
      }
      case "TABLE": {
        const cells = el.querySelectorAll(":scope > * > tr > :is(th, td), :scope > tr > :is(th, td)");
        if (cells.length === 0) this.block(this.schema.textBlock, this.r.inline([el]), parent);
        for (const cell of cells) this.blocks(cell.childNodes, parent);
        return;
      }
      case "DIV": case "ARTICLE": case "ASIDE": case "SECTION":
        if ([...el.children].some((child) => this.r.blockLevel(child))) this.blocks(el.childNodes, parent);
        else this.block(this.schema.textBlock, this.r.blockInline(el.childNodes), parent);
        return;
      case "HR": this.block(this.schema.textBlock, { text: "---", marks: [] }, parent); return;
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
    const own = this.r.blockInline(this.r.directInlineNodes(el));
    const blockKids = ([...el.children] as HTMLElement[]).filter((child) => this.r.blockLevel(child) || this.r.wrapsBlocks(child));
    let id: PositionId | null = null;
    const textOf = (child: HTMLElement): InlineContent | null =>
      TEXT_BLOCKS.has(child.tagName) || (child.tagName === "DIV" && !this.r.holdsBlocks(child))
        ? this.r.blockInline(child.childNodes)
        : null;
    if (own.text.trim().length > 0 || blockKids.length === 0) id = make(trimmed(own), attrs);
    for (const child of blockKids) {
      const lifted = textOf(child);
      if (lifted !== null) { id = id === null ? make(trimmed(lifted), attrs) : this.block("list-item", trimmed(lifted), parent); continue; }
      if (this.r.wrapsBlocks(child) || child.tagName === "DIV") { this.listItemBlocks(child, parent, () => id, (next) => { id = next; }, make, attrs); continue; }
      id ??= make({ text: "", marks: [] }, attrs);
      this.blocks([child], id);
    }
    return id ?? make({ text: "", marks: [] }, attrs);
  }

  /** A wrapper inside an `<li>` (`<div>`, or an inline element around blocks): its blocks read as the item's. */
  private listItemBlocks(el: HTMLElement, parent: PositionId, current: () => PositionId | null, set: (id: PositionId) => void, make: (value: InlineContent, attrs: Record<string, unknown>) => PositionId, attrs: Record<string, unknown>): void {
    for (const child of el.children as HTMLCollectionOf<HTMLElement>) {
      if (TEXT_BLOCKS.has(child.tagName)) {
        const value = trimmed(this.r.blockInline(child.childNodes));
        set(current() === null ? make(value, attrs) : this.block("list-item", value, parent));
      } else if (this.r.blockLevel(child)) {
        const id = current() ?? make({ text: "", marks: [] }, attrs);
        set(id);
        this.blocks([child], id);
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
      if (loose.some(meaningful)) item(trimmed(this.r.inline(loose)));
      loose.length = 0;
    };
    const visit = (node: Node): void => {
      if (!(node instanceof HTMLElement)) { loose.push(node); return; }
      if (this.claim(node, list, flush)) return;
      if (!this.r.blockLevel(node)) {
        if (this.r.wrapsBlocks(node)) { flush(); for (const child of node.childNodes) visit(child); }
        else loose.push(node);
        return;
      }
      flush();
      // An element only a view makes a block reads here as a <div> does: where pasted blocks land
      // in a list is not the views' to change.
      switch (BLOCK_TAGS.has(node.tagName) ? node.tagName : "DIV") {
        case "UL": case "OL":
          this.listChildren(node, list, item);
          return;
        case "DIV": case "ARTICLE": case "ASIDE": case "SECTION":
          if ([...node.children].some((child) => this.r.blockLevel(child))) for (const child of node.childNodes) visit(child);
          else item(trimmed(this.r.blockInline(node.childNodes)));
          return;
        case "BLOCKQUOTE": case "DETAILS":
          for (const child of node.childNodes) visit(child);
          return;
        case "PRE": item({ text: node.textContent ?? "", marks: [] }); return;
        case "HR": return;
        default:
          if (TEXT_BLOCKS.has(node.tagName)) { item(trimmed(this.r.blockInline(node.childNodes))); return; }
          this.element(node, list);
      }
    };
    for (const node of nodes) visit(node);
    flush();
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
  paste: HtmlPaste, alloc: Allocator, at: number, parent: PositionId | undefined, list: ListLanding | undefined,
  schema: Schema, views: readonly View[],
): { content: Run[]; marks: PasteMark[]; inserted: number } | null => {
  const body = parsedBody(paste.source);
  if (body === null) return null;
  const builder = new Builder(alloc, at, schema, new Reader(views));
  if (paste.block && list !== undefined) builder.listBlocks(body.childNodes, list.list, list.join, list.checked);
  else if (paste.block) builder.blocks(body.childNodes, parent);
  else {
    let rich = builder.r.inline(body.childNodes);
    if (rich.text !== paste.plain && rich.text.trim() === paste.plain.trim()) {
      const shift = paste.plain.indexOf(rich.text.trim()) - rich.text.indexOf(rich.text.trim());
      rich = { text: paste.plain, marks: rich.marks.map((mark) => ({ ...mark, from: mark.from + shift, to: mark.to + shift })) };
    }
    builder.inline(rich);
  }
  return { content: builder.content, marks: builder.marks, inserted: builder.inserted };
};
