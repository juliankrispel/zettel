// M2.5 Task 4 — the exit: a record becomes the `Block[]` that `serialize` writes.
//
// The interesting half is refusal. A record holds things markdown has no words for —
// comment threads, gloss handles, decorations, whole regions of conversation — and an
// export that dropped them silently would be lossy in the way that is hardest to notice:
// the file looks complete. So every one of them goes out through the skip sink instead.
// The prose still exports; what could not come is SAID. (G-11.)
import { attrFits, project, type AttrTypes, type AttrValue, type AttrValues, type BlockDef, type BlockNode, type ChildNode as ProjChild, type Doc, type MarkDef, type Schema, type SkipSink } from "@zettel/editor";
import { serialize } from "./serialize.js";
import { isImageSrc } from "./parse.js";

// The projection's index re-exports TextNode/BlockNode/IslandNode but not the InlineNode
// union itself; deriving it from BlockNode keeps this honest to whatever `inline` holds
// rather than restating the union here and letting the two drift.
type InlineNode = BlockNode["inline"][number];
import type { Block, Inline, ListItem, Span } from "./blocks.js";

// The marks markdown can spell. Anything else on a run — a comment handle, a gloss, a
// decoration class — is reported, never dropped in silence.
const SPELLABLE = new Set(["bold", "italic", "underline", "strikethrough", "link", "code"]);

/** A host's Markdown for its own block. `write` gets the attributes the definition declares that
 *  the block carries with a value that fits, and `body`: the block's own text as a paragraph (when
 *  not empty) and then the blocks inside it, written and separated by a blank line, with no
 *  trailing newline. It returns the whole block's Markdown, written as is. A type Markdown already
 *  spells keeps that spelling; its writer is not asked. */
export interface BlockWriter<A extends AttrTypes = AttrTypes> {
  /** The block type it writes. */
  readonly definition: BlockDef<A>;
  /** The block's whole Markdown, given its attributes and its written `body`. */
  write(attrs: AttrValues<A>, body: string): string;
}
/** A host's Markdown for its own mark. `write` gets `true` (a mark that declares no value) or the
 *  value, and returns the delimiters around the marked text, written as is, or `null` to write
 *  nothing for that text: the text is left out and reported once per block to `onSkip`. A mark
 *  Markdown already spells keeps that spelling; its writer is not asked. */
export interface MarkWriter<V extends MarkDef["value"] = MarkDef["value"]> {
  /** The mark it writes. */
  readonly definition: MarkDef<V>;
  /** The delimiters around text carrying the mark, given its value; null leaves the text out. */
  write(value: V extends undefined ? true : AttrValue<Exclude<V, undefined>>): readonly [open: string, close: string] | null;
}
/** A block writer or a mark writer, as `toMarkdown`'s `writers` lists them. */
export type MarkdownWriter = BlockWriter | MarkWriter;

// The mark overload goes first: a writer with no inferred parameters is typed by the first
// overload it is tried against, and a block's `string` return would make `["==", "=="]` a `string[]`.
/** A writer for the mark `definition`, for `toMarkdown`'s `writers`: `write` gets the mark's
 *  value, typed by the definition, and returns the delimiters around the marked text. */
export function markdownWriter<V extends MarkDef["value"]>(definition: MarkDef<V>, write: MarkWriter<V>["write"]): MarkWriter<V>;
/** A writer for the block `definition`, for `toMarkdown`'s `writers`: `write` gets the block's
 *  attributes, typed by the definition, and its body, and returns the block's Markdown. */
export function markdownWriter<A extends AttrTypes>(definition: BlockDef<A>, write: BlockWriter<A>["write"]): BlockWriter<A>;
export function markdownWriter(definition: MarkdownWriter["definition"], write: MarkdownWriter["write"]): MarkdownWriter {
  return { definition, write } as MarkdownWriter;
}

interface Cx {
  readonly onSkip: SkipSink | undefined;
  readonly blocks: ReadonlyMap<string, BlockWriter>;
  readonly marks: ReadonlyMap<string, MarkWriter>;
}
const isBlockWriter = (w: MarkdownWriter): w is BlockWriter => w.definition.kind === "block";

// Adjacent runs carrying the same mark arrive as separate projection nodes; markdown
// wants one span. Merge each run into the earlier run of the same type and value it touches or
// overlaps (host runs overlap after `outOfCode`), whatever order the marks were applied in, or
// `**a****b**` is what reaches the file. The spans may then cross; `nest` cuts them.
const coalesce = (spans: readonly Span[]): Span[] => {
  const out: Span[] = [];
  for (const s of [...spans].sort((a, b) => a.from - b.from || a.to - b.to)) {
    const i = out.findIndex((p) => p.type === s.type && p.value === s.value && p.to >= s.from);
    if (i >= 0) out[i] = { ...out[i]!, to: Math.max(out[i]!.to, s.to) };
    else out.push(s);
  }
  return out;
};

// The serializer writes a span's open at `from` and its close at `to`, so spans must nest cleanly.
// Links are placed first, so a link is never cut while cutting the mark it crosses works; then
// built-in marks, each cut at the edges of placed spans it crosses; then host marks (cut at built-in
// edges they cross so host delimiters never interleave with `**` or `[...](...)`, without ever
// cutting a built-in mark); then code, cut at every edge inside it, since no delimiter can go
// inside inline code and two code spans with a delimiter between them read back as one.
const nest = (spans: readonly Span[]): Span[] => {
  const rank = (s: Span) => (s.type === "link" ? 0 : s.type === "code" ? 3 : s.type === "host" ? 2 : 1);
  const placed: Span[][] = [];
  for (const i of [...spans.keys()].sort((a, b) => rank(spans[a]!) - rank(spans[b]!))) {
    const s = spans[i]!;
    const edges = placed.flat().flatMap((p) => {
      if (s.type !== "code" && s.type !== "host" && p.type === "host") return [];
      if (s.type !== "code" && s.from <= p.from && p.to <= s.to) return [];
      return [p.from, p.to];
    });
    const cuts = [...new Set(edges)].filter((e) => s.from < e && e < s.to).sort((a, b) => a - b);
    placed[i] = [s.from, ...cuts].map((from, k) => ({ ...s, from, to: cuts[k] ?? s.to }));
  }
  // In the order the spans came, so spans over the same text are written in the order they were before.
  return placed.flat();
};

// Inline code is written literally, so no delimiter can go inside it: a host mark's edge that falls
// inside a code span moves out to that span's edge.
const outOfCode = (spans: readonly Span[]): Span[] => {
  const inCode = (at: number) => spans.find((c) => c.type === "code" && c.from < at && at < c.to);
  return spans.map((s) => (s.type === "host" ? { ...s, from: inCode(s.from)?.from ?? s.from, to: inCode(s.to)?.to ?? s.to } : s));
};

const inlineOf = (node: BlockNode, { onSkip, marks }: Cx): Inline => {
  let text = "";
  const spans: Span[] = [];
  // One report per mark TYPE per block: a comment split across four runs is one thing the
  // export could not say, not four. A sink that repeats itself gets ignored.
  const reported = new Set<string>();
  for (const n of node.inline as readonly InlineNode[]) {
    if (n.kind === "island") {
      onSkip?.({ code: "island-not-exportable", detail: `${n.islandType} island in block '${node.blockType}'` });
      continue;
    }
    if (n.kind === "inline-object") {
      onSkip?.({ code: "no-markdown-spelling", detail: `inline object '${n.objectType}'` });
      continue;
    }
    // As a mark's view is drawn: a plain mark where its value is `true`, a valued one where the value
    // fits and is not "". Any other value is reported below, as a mark with no writer is.
    const written = Object.entries(n.attrs).map(([attr, value]) => {
      const w = SPELLABLE.has(attr) ? undefined : marks.get(attr);
      const declared = w?.definition.value;
      const fit = w === undefined ? undefined : declared === undefined ? (value === true ? true : undefined) : attrFits(value, declared) && value !== "" ? value : undefined;
      return { attr, value, delimiters: fit === undefined ? undefined : w!.write(fit) };
    });
    const dropped = written.find((m) => m.delimiters === null);
    if (dropped !== undefined) {
      if (!reported.has(dropped.attr)) { reported.add(dropped.attr); onSkip?.({ code: "no-markdown-spelling", detail: `text marked '${dropped.attr}', which its writer drops` }); }
      continue;
    }
    const from = text.length;
    text += n.text;
    for (const { attr, value, delimiters } of written) {
      if (delimiters) {
        const [open, close] = delimiters;
        spans.push({ type: "host", from, to: text.length, value: JSON.stringify([attr, value]), open, close });
        continue;
      }
      if (!SPELLABLE.has(attr)) {
        if (!reported.has(attr)) {
          reported.add(attr);
          onSkip?.({ code: "no-markdown-spelling", detail: `mark '${attr}'` });
        }
        continue;
      }
      if (attr === "link") {
        if (typeof value === "string") spans.push({ type: "link", from, to: text.length, value });
        continue;
      }
      if (value === true) spans.push({ type: attr as Exclude<Span["type"], "host">, from, to: text.length });
    }
  }
  return { text, spans: nest(coalesce(outOfCode(coalesce(spans)))) };
};

// A fence's language and a task item's state are block attributes: stored as marks over the
// marker and carried on the node as `attrs`, unvalidated. A value of the wrong kind is not
// exported.
const langOf = (b: BlockNode): string | undefined => {
  const lang = b.attrs?.["lang"];
  return typeof lang === "string" && lang.length > 0 ? lang : undefined;
};

const checkedOf = (b: BlockNode): boolean | undefined => {
  const checked = b.attrs?.["checked"];
  return typeof checked === "boolean" ? checked : undefined;
};

// Structurally typed rather than `BlockNode` so a SHADOW container — the projection's
// synthesized list wrapper, which has a blockType and children but deliberately no id —
// exports through this exact path. A repaired list must serialize as the list it visually
// is, or the reading and the export are two different documents.
const listOf = (b: { readonly blockType: string; readonly children: readonly BlockNode[] }, cx: Cx): Block => ({
  kind: "list",
  ordered: b.blockType === "ordered-list",
  items: b.children.flatMap((item): ListItem[] => {
    // Only a list-item has a spelling inside a list. Any other child (a type the schema does
    // not know keeps its place under the list) is skipped and reported, and its children are
    // not walked.
    if (item.blockType !== "list-item") {
      cx.onSkip?.({ code: "no-markdown-spelling", detail: `block type '${item.blockType}'` });
      return [];
    }
    const checked = checkedOf(item);
    return [{
      ...(checked === undefined ? {} : { checked }),
      inline: inlineOf(item, cx),
      // One level of nesting is the slice's scope; a deeper list simply walks again, and a
      // non-list child of an item (a fence inside a step) exports in place.
      children: blocksOf(item.children, cx),
    }];
  }),
});

// A block's own text as a paragraph. An EMPTY paragraph has no markdown spelling: blank lines are
// separators, so `a\n\n\n\nb` parses back as two paragraphs and the emptiness cannot survive the
// trip anyway. Emitting one put two blank lines at the top of every newly created doc. Not
// reported through the sink — nothing is lost, and an advisory that fires for every record
// teaches readers to ignore advisories.
const paragraphOf = (b: BlockNode, cx: Cx): Block[] => {
  const inline = inlineOf(b, cx);
  return inline.text.length === 0 && inline.spans.length === 0 ? [] : [{ kind: "paragraph", inline }];
};

// Of a block's stored attributes, those its writer's definition declares, where the value fits.
const fitting = (values: Readonly<Record<string, unknown>> = {}, declared: AttrTypes): AttrValues<AttrTypes> =>
  Object.fromEntries(Object.entries(declared).flatMap(([name, type]) => {
    const value = values[name];
    return attrFits(value, type) ? [[name, value] as const] : [];
  }));

const blocksOf = (nodes: readonly ProjChild[], cx: Cx): Block[] => {
  const out: Block[] = [];
  for (const b of nodes) {
    // A shadow container carries no record position (no marker, no offsets), so none of the
    // doc-addressed branches below apply to it — it is exactly and only a list wrapper.
    if (b.kind === "shadow") { out.push(listOf(b, cx)); continue; }
    // A figure exports as an image only when its source has the shape markdown import accepts
    // (parse.ts's isImageSrc). Any other source is skipped and reported, not written as
    // something import cannot read. (The alt text is written unescaped, so an alt holding `]`
    // or a newline still does not read back.)
    const image = b.inline.length === 1 && b.inline[0]?.kind === "island" && b.inline[0].islandType === "figure"
      ? b.inline[0]
      : null;
    const props = image?.props;
    const src = typeof props?.["src"] === "string" ? props["src"] : null;
    if (b.blockType === "paragraph" && src !== null && isImageSrc(src)) {
      out.push({ kind: "image", src, alt: typeof props?.["alt"] === "string" ? props["alt"] : "" });
      continue;
    }
    switch (b.blockType) {
      case "heading": out.push({ kind: "heading", level: 1, inline: inlineOf(b, cx) }); break;
      case "heading-2": out.push({ kind: "heading", level: 2, inline: inlineOf(b, cx) }); break;
      case "heading-3": out.push({ kind: "heading", level: 3, inline: inlineOf(b, cx) }); break;
      case "paragraph": out.push(...paragraphOf(b, cx)); break;
      case "blockquote": out.push({ kind: "blockquote", inline: inlineOf(b, cx) }); break;
      case "code": out.push({ kind: "code", lang: langOf(b), text: inlineOf(b, cx).text }); break;
      case "list":
      case "ordered-list":
        out.push(listOf(b, cx));
        continue; // listOf already walked the items; walking `children` again would double them
      default: {
        // A block type with no markdown spelling is written by its writer, given its own text
        // and everything inside it. With no writer, it is reported and its text and what is
        // inside it are written as usual: nothing a person wrote disappears.
        const w = cx.blocks.get(b.blockType);
        if (!w) cx.onSkip?.({ code: "no-markdown-spelling", detail: `block type '${b.blockType}'` });
        const inner = [...paragraphOf(b, cx), ...blocksOf(b.children, cx)];
        if (w) out.push({ kind: "raw", text: w.write(fitting(b.attrs, w.definition.attrs), serialize(inner).slice(0, -1)) });
        else out.push(...inner);
        continue;
      }
    }
    out.push(...blocksOf(b.children, cx));
  }
  return out;
};

/**
 * The record as markdown blocks, in reading order. `onSkip` receives one report for every
 * thing the markdown vocabulary could not carry; omitting the sink does not make the
 * export lossless, only silent — which is the whole reason the parameter exists.
 * `schema` is the nesting the reading corrects against before export; `writers` spell the
 * host's own blocks and marks.
 */
export const fromDoc = (doc: Doc, onSkip: SkipSink | undefined, schema: Schema, writers: readonly MarkdownWriter[] = []): Block[] =>
  blocksOf(project(doc, undefined, { schema }).children, {
    onSkip,
    blocks: new Map(writers.filter(isBlockWriter).map((w) => [w.definition.name, w])),
    marks: new Map(writers.flatMap((w) => (isBlockWriter(w) ? [] : [[w.definition.name, w] as const]))),
  });

/** The record as Markdown: `fromDoc` written by `serialize`. */
export const toMarkdown = (doc: Doc, { schema, writers = [], onSkip }: {
  readonly schema: Schema; readonly writers?: readonly MarkdownWriter[] | undefined; readonly onSkip?: SkipSink | undefined;
}): string => serialize(fromDoc(doc, onSkip, schema, writers));
