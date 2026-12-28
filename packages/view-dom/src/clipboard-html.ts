import { addMark, apply, arrayStore, createDoc, marker, text, type Allocator, type Doc, type BlockDef, type IslandRun, type PositionId, type Run, type Schema } from "@zettel/model";
import { attrFits } from "@zettel/projection";
import type { Block, Island, Mark, PasteCtx, View } from "./islands/island-view.js";
import { elementsOf, kidsOf } from "./render.js";
import { GROUP } from "./groups.js";

export interface HtmlPaste {
  readonly source: string;
  readonly plain: string;
  readonly block: boolean;
}

/** A mark (or block attribute) a paste's `build` puts on what it builds, `landPaste` writing it once
 *  the content is placed. */
export interface PasteMark {
  /** Where it starts: a document offset, counting the content from `at`. */
  readonly from: number;
  /** Where it ends, as `from`. */
  readonly to: number;
  /** The mark's or attribute's name. */
  readonly type: string;
  /** Its value; a mark without one leaves it out. */
  readonly value?: Value | undefined;
}
// What a pasted mark or attribute carries: the values a schema can declare.
type Value = string | number | boolean;

// The tags that are block boundaries in HTML, whether or not a view claims them.
const BLOCK_TAGS = new Set(["ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DETAILS", "DIV", "FIGURE", "H1", "H2", "H3", "H4", "H5", "H6", "HR", "IMG", "OL", "P", "PRE", "SECTION", "TABLE", "UL"]);
// An item in a list, or a summary in a details, that no view claims still ends where it ends,
// rather than gluing onto its neighbour. Elsewhere they are inline.
const boundary = (el: HTMLElement): boolean =>
  BLOCK_TAGS.has(el.tagName) ||
  (el.tagName === "LI" && el.parentElement?.matches("ul,ol") === true) ||
  (el.tagName === "SUMMARY" && el.parentElement?.tagName === "DETAILS");
const BLOCK_SELECTOR = [...BLOCK_TAGS].join(",");
// The block tags that only group what they hold: one around a lone paragraph is no block of its own.
const WRAPPERS = new Set(["DIV", "SECTION", "ARTICLE"]);
const TEXT_BLOCKS = new Set(["P", "ADDRESS", "H1", "H2", "H3", "H4", "H5", "H6"]);
const IGNORED = "script,style,meta,input,button,[data-z-card-part]";
const RICH_SELECTOR = "p,div,address,article,aside,section,strong,b,em,i,u,ins,s,strike,del,code,a[href],[style],details,h1,h2,h3,h4,h5,h6,blockquote,ul,ol,pre,figure,img,table";

// The pasted body, with every group (groups.ts) a native copy across a grouped mount carried
// replaced by its children: a group is this editor's drawing, not the document's, so no view may
// read it as a block. A bare empty <p> in a group is dropped: WebKit closes a group its copy ends
// inside with a stray </p>, which parses as one (Julian 2026-12-20); a copied empty line carries data-z.
// The <br> Chromium and WebKit end a copy with when it ends at a paragraph's end says where the
// copy ended, not a line the author made (Julian 2026-12-23): a triple-clicked paragraph is one.
const parsedBody = (source: string): HTMLElement | null => {
  let body: HTMLElement;
  try { body = new DOMParser().parseFromString(source, "text/html").body; }
  catch { return null; }
  for (const g of body.querySelectorAll(`[${GROUP}]`)) g.replaceWith(...kidsOf(g).filter((n) => !(n instanceof HTMLParagraphElement && n.attributes.length === 0 && !n.hasChildNodes())));
  for (const br of body.querySelectorAll("br.Apple-interchange-newline")) br.remove();
  return body;
};

// An element, or text that is not only whitespace. A comment (Word's <!--StartFragment-->) is neither.
const meaningful = (node: Node): boolean => node instanceof Element || (node.nodeType === Node.TEXT_NODE && (node.nodeValue ?? "").trim().length > 0);

/** The image a paragraph holds and nothing else: that paragraph is read as the image. */
const soleImage = (node: Node): HTMLElement | null => {
  if (!(node instanceof HTMLElement) || (node.tagName !== "P" && node.tagName !== "ADDRESS")) return null;
  const image = node.querySelector<HTMLElement>(":scope > img");
  return image && kidsOf(node).every((child) => child === image || !meaningful(child)) ? image : null;
};

/** The one paragraph a paste is, if it is one: a <p> read as the text block with no attributes,
 *  holding no block, image or island, alone or in wrappers holding nothing else (a page's <div>,
 *  <section> or <article>, Google Docs' <b>) that no view claims. Such a paste lands in the line as
 *  text, as plain text does (Julian 2026-12-23, 'Join one paragraph'): read as a block, mid-line it
 *  split the line in three. A <p> whose white-space keeps newlines has lines, and stays blocks. */
const soleParagraph = (body: HTMLElement, reader: Reader, textBlock: string): HTMLElement | undefined => {
  const wrapper = (el: HTMLElement): boolean => (WRAPPERS.has(el.tagName) || reader.wrapsBlocks(el)) && reader.block(el) === null && reader.island(el) === null;
  let p: Node | undefined = body;
  while (p instanceof HTMLElement && !(p instanceof HTMLParagraphElement) && (p === body || wrapper(p))) {
    const top: Node[] = kidsOf(p).filter(meaningful);
    p = top.length === 1 ? top[0] : undefined;
  }
  if (!(p instanceof HTMLParagraphElement) || p.style.whiteSpace.startsWith("pre") || reader.holdsBlocks(p)) return undefined;
  const claim = reader.block(p);
  if (claim !== null && (claim.definition.name !== textBlock || Object.keys(claim.attrs).length > 0)) return undefined;
  return [p, ...p.querySelectorAll<HTMLElement>("*")].some((el) => reader.island(el) !== null) ? undefined : p;
};

interface InlineContent {
  readonly text: string;
  readonly marks: readonly { readonly from: number; readonly to: number; readonly type: string; readonly value?: Value }[];
}

interface BlockClaim { readonly definition: BlockDef; readonly attrs: Readonly<Record<string, Value>> }
interface IslandClaim { readonly island: Island; readonly build: (ctx: PasteCtx) => IslandRun }

/**
 * The listed views, read the way paste asks them, and the one answer to "is this element a block":
 * a structural tag, or an element a block view claims. Each view is asked at most once per element.
 */
class Reader {
  readonly islands: readonly Island[];
  private readonly blockViews: readonly Block[];
  private readonly markViews: readonly Mark[];
  private readonly claims = new WeakMap<Element, BlockClaim | null>();
  private readonly builds = new WeakMap<Element, IslandClaim | null>();
  private readonly marked = new WeakMap<Element, readonly { type: string; value?: Value }[]>();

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
      const answer = fromHtml!(el);
      if (!answer) continue; // null, and from an untyped host undefined or false, passes
      found = { definition, attrs: Object.fromEntries(Object.entries(definition.attrs).flatMap(([name, type]) => {
        const value = answer[name];
        return attrFits(value, type) ? [[name, value]] : [];
      })) };
      break;
    }
    this.claims.set(el, found);
    return found;
  }

  /** The first island, in list order, to decide to build for `el`, and its builder. */
  island(el: HTMLElement): IslandClaim | null {
    let found = this.builds.get(el);
    if (found !== undefined) return found;
    found = null;
    for (const island of this.islands) {
      const build = island.fromHtml?.(el);
      if (build) { found = { island, build }; break; } // null, and from an untyped host undefined or false, passes
    }
    this.builds.set(el, found);
    return found;
  }

  /** Every mark a listed mark view puts on `el`'s text. */
  marks(el: HTMLElement): readonly { type: string; value?: Value }[] {
    let found = this.marked.get(el);
    if (found !== undefined) return found;
    found = this.markViews.flatMap(({ definition: { name, value: type }, fromHtml }) => {
      const answer = fromHtml!(el);
      if (type === undefined) return answer === true ? [{ type: name }] : [];
      // false passes here too, as it does for a block or an island, even for a boolean value.
      return answer !== "" && answer !== false && attrFits(answer, type) ? [{ type: name, value: answer }] : [];
    });
    this.marked.set(el, found);
    return found;
  }

  blockLevel(node: Node): boolean {
    return node instanceof HTMLElement && (boundary(node) || this.block(node) !== null);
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
    const marks: { from: number; to: number; type: string; value?: Value }[] = [];
    const walk = (node: Node): void => {
      if (node.nodeType === Node.TEXT_NODE) { value += node.nodeValue ?? ""; return; }
      if (!(node instanceof HTMLElement)) return;
      if (node.matches(IGNORED)) return;
      if (node.tagName === "BR") { value += "\n"; return; }
      if (this.blockLevel(node) && node.tagName !== "DIV") return;
      const from = value.length;
      for (const child of kidsOf(node)) walk(child);
      const to = value.length;
      if (to > from) for (const mark of this.marks(node)) marks.push({ from, to, ...mark });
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
    return kidsOf(el).filter((node) => !this.blockLevel(node));
  }

  /** Whether anything in `body` is claimed by a block or mark view. */
  claimsAny(body: HTMLElement): boolean {
    return [...body.querySelectorAll<HTMLElement>("*")].some((el) => this.block(el) !== null || this.marks(el).length > 0);
  }
}

export const htmlPasteOf = (source: string, plain: string, views: readonly View[], textBlock: string): HtmlPaste | undefined => {
  if (source.length === 0) return undefined;
  const body = parsedBody(source);
  if (body === null) return undefined;
  const reader = new Reader(views);
  if (!body.querySelector(RICH_SELECTOR) && !reader.claimsAny(body)) return undefined;
  const top = kidsOf(body).filter(meaningful);
  // A <br> outside code is a line break the author made: it means what Enter means, so the
  // paste is block content even when no block element carries it ("one<br>two").
  const breaks = [...body.querySelectorAll("br")].some((br) => br.closest("pre") === null);
  const block = breaks || (soleParagraph(body, reader, textBlock) === undefined && top.some((node) => reader.blockLevel(node) || reader.wrapsBlocks(node)));
  return { source, plain, block };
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

// In a paragraph pasted into a line, a newline is source formatting ("<p>\n  one\n  two\n</p>"):
// as HTML draws it, it and the spaces about it are one space. A <br> never reaches here.
const unwrapped = (value: InlineContent): InlineContent => {
  const cuts: (readonly [at: number, gone: number])[] = [];
  const text = value.text.replace(/[ \t]*\n\s*/g, (found, at: number) => { cuts.push([at, found.length - 1]); return " "; });
  const moved = (x: number): number => x - cuts.reduce((n, [at, gone]) => n + Math.max(0, Math.min(gone, x - at - 1)), 0);
  return { text, marks: value.marks.map((mark) => ({ ...mark, from: moved(mark.from), to: moved(mark.to) })).filter((mark) => mark.to > mark.from) };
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
    let result: Doc = createDoc(arrayStore(content));
    if (marks.length > 0) {
      const ops = marks.map((mark) => addMark(result, mark.from, mark.to, mark.type, alloc.alloc(1)[0]!, mark.value, undefined, schema));
      result = apply(result, { ops, meta: { origin: "paste", peer: alloc.peer } });
    }
    return result;
  },
});

/** The first listed island, in list order, that decides to build for `el`: its run, and the id of
 *  the empty text block that hosts it; null when none does. Inserted ids must ascend in document
 *  order, so once an island decides, `before` places what precedes it, the host's id is minted,
 *  and only then does the island's builder allocate. */
const claimedBy = (el: HTMLElement, reader: Reader, alloc: Allocator, schema: Schema, before: () => void): { host: PositionId; run: IslandRun } | null => {
  const found = reader.island(el);
  if (found === null) return null;
  const { island: { definition }, build } = found;
  before();
  const host = alloc.alloc(1)[0]!;
  const run = build(pasteCtx(alloc, schema, reader));
  if (run.islandType !== definition.name) throw new Error(`paste: island "${definition.name}" built a "${run.islandType}"`);
  return { host, run };
};

/** The first of `views`' islands, in list order, whose paste reader claims `el`: the island run it
 *  builds, and the id of the empty text block minted to host it (`before` runs first, so what
 *  precedes the island gets lower ids); null when none claims it. Throws when an island builds a
 *  run of another type. */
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

  /** Asks the block views for `el`. A claimed block that holds text and may contain no blocks
   *  reads every child inline, except a child an island or block view claims, which is a block
   *  after it; one that may contain blocks takes its inline nodes as its own text and its
   *  block-level children as its children. One that holds no text reads every child node as its
   *  children. Whichever view claims them, a <pre> is read verbatim, a list whose block may
   *  contain one that holds text by its items, each of the first such block unless a view claims
   *  the `<li>` as a block the list may contain, and a <details> takes its text from its <summary>. */
  private claimBlock(el: HTMLElement, parent: PositionId | undefined, flush: () => void): boolean {
    const found = this.r.block(el);
    if (found === null) return false;
    flush();
    const { definition: { name, text, contains }, attrs } = found;
    if (el.tagName === "PRE") { this.block(name, { text: el.textContent ?? "", marks: [] }, parent, attrs, true); return true; }
    const item = this.schema.block(name)?.contains.find((type) => this.schema.block(type)?.text === true);
    if ((el.tagName === "UL" || el.tagName === "OL") && item !== undefined) { this.listChildren(el, this.block(name, undefined, parent, attrs), name, item); return true; }
    const summary = el.querySelector(":scope > [data-z-text]") ?? (el.tagName === "DETAILS" ? el.querySelector(":scope > summary") : null);
    const viewClaims = (node: Node): boolean => node instanceof HTMLElement && (this.r.island(node) !== null || this.r.block(node) !== null);
    const own: Node[] = summary ? kidsOf(summary)
      : !text ? []
      : contains.length === 0 ? kidsOf(el).filter((node) => !viewClaims(node))
      : this.r.directInlineNodes(el);
    const id = this.block(name, trimmed(this.r.blockInline(own)), parent, attrs);
    const rest = kidsOf(el).filter((node) => node !== summary && !own.includes(node));
    this.blocks(rest, !text || contains.length > 0 ? id : parent);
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
   *  newline; a pasted <br> means Enter). `verbatim` text keeps its newlines. Returns the LAST
   *  block, so a nested list after "a<br>b" in an item follows "b". */
  block(type: string, value: InlineContent = { text: "", marks: [] }, parent?: PositionId, attrs: Readonly<Record<string, Value>> = {}, verbatim = false): PositionId {
    if (verbatim || !value.text.includes("\n")) return this.oneBlock(type, value, parent, attrs);
    let id: PositionId | undefined;
    for (const [i, line] of linesOf(value).entries()) id = this.oneBlock(type, line, parent, i === 0 ? attrs : {});
    return id!;
  }

  private oneBlock(type: string, value: InlineContent, parent?: PositionId, attrs: Readonly<Record<string, Value>> = {}): PositionId {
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
      if (loose.some(meaningful)) this.block(this.schema.textBlock, trimmed(this.r.inline(loose)), parent);
      loose.length = 0;
    };
    for (const each of nodes) {
      const node = soleImage(each) ?? each;
      if (node instanceof HTMLElement && (this.claim(node, parent, flush) || this.claimBlock(node, parent, flush))) continue;
      if (node instanceof HTMLElement && node.matches("[data-z-card-part]")) continue;
      if (node instanceof HTMLElement && this.r.blockLevel(node)) {
        flush();
        this.element(node, parent);
      } else if (this.r.wrapsBlocks(node)) {
        flush();
        this.blocks(kidsOf(node), parent);
      } else {
        loose.push(node);
      }
    }
    flush();
  }

  /** An element no view claims. */
  element(el: HTMLElement, parent?: PositionId): void {
    switch (el.tagName) {
      // A figure is its caption, else its image's alt text; an image is its alt text; a table is
      // each cell's content in document order.
      case "FIGURE": case "IMG": {
        const caption = el.querySelector("figcaption");
        const alt = (el.tagName === "IMG" ? el : el.querySelector("img"))?.getAttribute("alt");
        if (caption) this.blocks(kidsOf(caption), parent);
        else if (alt) this.block(this.schema.textBlock, { text: alt, marks: [] }, parent);
        return;
      }
      case "TABLE": {
        const cells = el.querySelectorAll(":scope > * > tr > :is(th, td), :scope > tr > :is(th, td)");
        if (cells.length === 0) this.block(this.schema.textBlock, this.r.inline([el]), parent);
        for (const cell of cells) this.blocks(kidsOf(cell), parent);
        return;
      }
      case "HR": this.block(this.schema.textBlock, { text: "---", marks: [] }, parent); return;
      // Anything else is its blocks when it holds any, else one text block of its inline content.
      default:
        if (elementsOf(el).some((child) => this.r.blockLevel(child))) this.blocks(kidsOf(el), parent);
        else this.block(this.schema.textBlock, trimmed(this.r.blockInline(kidsOf(el))), parent);
    }
  }

  /**
   * A list's children. Google Docs (and some other exporters) write a sub-list as a `<ul>`
   * directly inside the parent `<ul>`, beside the `<li>`s rather than inside one: that sub-list
   * belongs to the item before it. Reading only `:scope > li` dropped every nested item.
   * An `<li>` is the block of the view that claims it where a `type` list may contain that block,
   * else an `item`; an item made to hold a sub-list that comes before any `<li>` is an `item`.
   */
  listChildren(el: HTMLElement, list: PositionId, type: string, item: string): void {
    let last: PositionId | null = null;
    for (const child of elementsOf(el) as HTMLElement[]) {
      if (child.tagName === "LI") {
        const claimed = this.r.block(child)?.definition.name;
        last = this.listItem(child, list, claimed !== undefined && this.schema.canContain(type, claimed) ? claimed : item);
      } else if (child.tagName === "UL" || child.tagName === "OL") {
        last ??= this.block(item, undefined, list);
        this.blocks([child], last);
      }
    }
  }

  /**
   * One `<li>`. A list item holds text and nested lists, never paragraphs, so text that arrives
   * wrapped in a block (`<li><p>red</p></li>`, which Google Docs and many editors emit) is the
   * item's own text; a second text block in the same `<li>` becomes the next item, a `type` as it
   * is. `make` mints the item that carries the `<li>`'s attributes.
   */
  listItem(el: HTMLElement, parent: PositionId, type: string): PositionId {
    const attrs = { ...this.r.block(el)?.attrs };
    const make = (value: InlineContent = { text: "", marks: [] }): PositionId => this.block(type, value, parent, attrs);
    const own = this.r.blockInline(this.r.directInlineNodes(el));
    const blockKids = (elementsOf(el) as HTMLElement[]).filter((child) => this.r.blockLevel(child) || this.r.wrapsBlocks(child));
    let id: PositionId | null = null;
    const textOf = (child: HTMLElement): InlineContent | null =>
      TEXT_BLOCKS.has(child.tagName) || (child.tagName === "DIV" && !this.r.holdsBlocks(child))
        ? this.r.blockInline(kidsOf(child))
        : null;
    if (own.text.trim().length > 0 || blockKids.length === 0) id = make(trimmed(own));
    for (const child of blockKids) {
      const lifted = textOf(child);
      if (lifted !== null) { id = id === null ? make(trimmed(lifted)) : this.block(type, trimmed(lifted), parent); continue; }
      if (this.r.wrapsBlocks(child) || child.tagName === "DIV") { this.listItemBlocks(child, parent, type, () => id, (next) => { id = next; }, make); continue; }
      id ??= make();
      this.blocks([child], id);
    }
    return id ?? make();
  }

  /** A wrapper inside an `<li>` (`<div>`, or an inline element around blocks): its blocks read as the item's. */
  private listItemBlocks(el: HTMLElement, parent: PositionId, type: string, current: () => PositionId | null, set: (id: PositionId) => void, make: (value?: InlineContent) => PositionId): void {
    for (const child of elementsOf(el) as HTMLElement[]) {
      if (TEXT_BLOCKS.has(child.tagName)) {
        const value = trimmed(this.r.blockInline(kidsOf(child)));
        set(current() === null ? make(value) : this.block(type, value, parent));
      } else if (this.r.blockLevel(child)) {
        const id = current() ?? make();
        set(id);
        this.blocks([child], id);
      }
    }
  }
}

export const htmlContent = (
  paste: HtmlPaste, alloc: Allocator, at: number, parent: PositionId | undefined,
  schema: Schema, views: readonly View[],
): { content: Run[]; marks: PasteMark[]; inserted: number } | null => {
  const body = parsedBody(paste.source);
  if (body === null) return null;
  const builder = new Builder(alloc, at, schema, new Reader(views));
  const sole = paste.block ? undefined : soleParagraph(body, builder.r, schema.textBlock);
  if (paste.block) builder.blocks(kidsOf(body), parent);
  // One paragraph is read as a block is, its edge whitespace and newlines source formatting.
  else if (sole) builder.inline(trimmed(unwrapped(builder.r.blockInline(kidsOf(sole)))));
  else {
    let rich = builder.r.inline(kidsOf(body));
    if (rich.text !== paste.plain && rich.text.trim() === paste.plain.trim()) {
      const shift = paste.plain.indexOf(rich.text.trim()) - rich.text.indexOf(rich.text.trim());
      rich = { text: paste.plain, marks: rich.marks.map((mark) => ({ ...mark, from: mark.from + shift, to: mark.to + shift })) };
    }
    builder.inline(rich);
  }
  return { content: builder.content, marks: builder.marks, inserted: builder.inserted };
};
