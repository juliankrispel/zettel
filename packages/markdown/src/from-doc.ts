// M2.5 Task 4 — the exit: a record becomes the `Block[]` that `serialize` writes.
//
// The interesting half is refusal. A record holds things markdown has no words for —
// comment threads, gloss handles, decorations, whole regions of conversation — and an
// export that dropped them silently would be lossy in the way that is hardest to notice:
// the file looks complete. So every one of them goes out through ADR 021's sink instead.
// The prose still exports; what could not come is SAID. (G-11.)
import { attributesAt, offsetOf, type Doc, type SkipSink } from "@zettel/model";
import { project, type BlockNode, type ChildNode as ProjChild } from "@zettel/projection";

// The projection's index re-exports TextNode/BlockNode/IslandNode but not the InlineNode
// union itself; deriving it from BlockNode keeps this honest to whatever `inline` holds
// rather than restating the union here and letting the two drift.
type InlineNode = BlockNode["inline"][number];
import type { Block, Inline, ListItem, Span } from "./blocks.js";

// The marks markdown can spell. Anything else on a run — a comment handle, a gloss, a
// decoration class — is reported, never dropped in silence.
const SPELLABLE = new Set(["bold", "italic", "underline", "strikethrough", "link", "code"]);

// Adjacent runs carrying the same mark arrive as separate projection nodes; markdown
// wants one span. Merge [a,b)+[b,c) of the same type and value into [a,c), or `**a****b**`
// is what reaches the file.
const coalesce = (spans: readonly Span[]): Span[] => {
  const out: Span[] = [];
  for (const s of [...spans].sort((a, b) => a.from - b.from || a.to - b.to)) {
    const prev = out[out.length - 1];
    if (prev && prev.type === s.type && prev.value === s.value && prev.to === s.from) {
      out[out.length - 1] = { ...prev, to: s.to };
    } else out.push(s);
  }
  return out;
};

const inlineOf = (node: BlockNode, onSkip?: SkipSink): Inline => {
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
    // A PENDING PROPOSAL'S WORDS ARE NOT THE DOCUMENT (spec §4): the export is the current text.
    if (typeof n.attrs["suggest-insert"] === "string") {
      if (!reported.has("suggest-insert")) { reported.add("suggest-insert"); onSkip?.({ code: "no-markdown-spelling", detail: "proposed text (pending suggestion)" }); }
      continue;
    }
    const from = text.length;
    text += n.text;
    for (const [attr, value] of Object.entries(n.attrs)) {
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
      if (value === true) spans.push({ type: attr as Span["type"], from, to: text.length });
    }
  }
  return { text, spans: coalesce(spans) };
};

// A fence's language. It lives as a MARK over the marker's own position (M2.5 Task 8) —
// the same mechanism `blockType` and `parent` use — because `turnInto` sets only the block
// type and `BlockNode` carries no attributes at all. So it is read from the Doc here
// rather than from the tree: this is the first consumer the language has ever had.
const langOf = (doc: Doc, b: BlockNode): string | undefined => {
  const off = offsetOf(doc, b.id);
  if (off === null) return undefined;
  const lang = attributesAt(doc, off)["lang"];
  return typeof lang === "string" && lang.length > 0 ? lang : undefined;
};

const checkedOf = (doc: Doc, b: BlockNode): boolean | undefined => {
  const off = offsetOf(doc, b.id);
  if (off === null) return undefined;
  const checked = attributesAt(doc, off)["checked"];
  return typeof checked === "boolean" ? checked : undefined;
};

// Structurally typed rather than `BlockNode` so a SHADOW container — the projection's
// synthesized list wrapper, which has a blockType and children but deliberately no id —
// exports through this exact path. A repaired list must serialize as the list it visually
// is, or the reading and the export are two different documents.
const listOf = (doc: Doc, b: { readonly blockType: string; readonly children: readonly BlockNode[] }, onSkip?: SkipSink): Block => ({
  kind: "list",
  ordered: b.blockType === "ordered-list",
  items: b.children.map((item): ListItem => {
    const checked = checkedOf(doc, item);
    return {
      ...(checked === undefined ? {} : { checked }),
      inline: inlineOf(item, onSkip),
      // One level of nesting is the slice's scope; a deeper list simply walks again, and a
      // non-list child of an item (a fence inside a step) exports in place.
      children: blocksOf(doc, item.children, onSkip),
    };
  }),
});

// The serializer writes `![alt](src)` unescaped, so a source with whitespace, a control character
// or a bracket would end the destination early or inject structure: refuse it rather than mangle.
const isSpellableDestination = (src: string): boolean => src.length > 0 && !/[\s\x00-\x1f\x7f()<>]/.test(src);

const blocksOf = (doc: Doc, nodes: readonly ProjChild[], onSkip?: SkipSink): Block[] => {
  const out: Block[] = [];
  for (const b of nodes) {
    // A shadow container carries no record position (no marker, no offsets), so none of the
    // doc-addressed branches below apply to it — it is exactly and only a list wrapper.
    if (b.kind === "shadow") { out.push(listOf(doc, b, onSkip)); continue; }
    // Images are figures with an `asset` source, whatever its path. Treat exactly the one-island
    // paragraph shape as markdown; a figure with no source retains the honest skip path rather
    // than being guessed into an image.
    const image = b.inline.length === 1 && b.inline[0]?.kind === "island" && b.inline[0].islandType === "figure"
      ? b.inline[0]
      : null;
    const props = image?.props;
    const asset = typeof props?.["asset"] === "string" && isSpellableDestination(props["asset"]) ? props["asset"] : null;
    if (b.blockType === "paragraph" && asset !== null) {
      out.push({ kind: "image", src: asset, alt: typeof props?.["alt"] === "string" ? props["alt"] : "" });
      continue;
    }
    switch (b.blockType) {
      case "heading": out.push({ kind: "heading", level: 1, inline: inlineOf(b, onSkip) }); break;
      case "heading-2": out.push({ kind: "heading", level: 2, inline: inlineOf(b, onSkip) }); break;
      case "heading-3": out.push({ kind: "heading", level: 3, inline: inlineOf(b, onSkip) }); break;
      case "paragraph": {
        // An EMPTY paragraph has no markdown spelling: blank lines are separators, so
        // `a\n\n\n\nb` parses back as two paragraphs and the emptiness cannot survive the
        // trip anyway. Emitting one put two blank lines at the top of every record born
        // from `zettel init`. Not reported through the sink — nothing is lost, and an
        // advisory that fires for every record teaches readers to ignore advisories.
        const inline = inlineOf(b, onSkip);
        if (inline.text.length === 0 && inline.spans.length === 0) break;
        out.push({ kind: "paragraph", inline });
        break;
      }
      case "blockquote": out.push({ kind: "blockquote", inline: inlineOf(b, onSkip) }); break;
      case "code": out.push({ kind: "code", lang: langOf(doc, b), text: inlineOf(b, onSkip).text }); break;
      case "list":
      case "ordered-list":
        out.push(listOf(doc, b, onSkip));
        continue; // listOf already walked the items; walking `children` again would double them
      default:
        // A block type with no markdown spelling — a side region, an island host.
        // Its CHILDREN are deliberately NOT walked: exporting a thread's body as prose
        // would put the conversation about the document into the document.
        onSkip?.({ code: "no-markdown-spelling", detail: `block type '${b.blockType}'` });
        continue;
    }
    out.push(...blocksOf(doc, b.children, onSkip));
  }
  return out;
};

/**
 * The record as markdown blocks, in reading order. `onSkip` receives one report for every
 * thing the markdown vocabulary could not carry; omitting the sink does not make the
 * export lossless, only silent — which is the whole reason the parameter exists.
 */
export const fromDoc = (doc: Doc, onSkip?: SkipSink): Block[] =>
  blocksOf(doc, project(doc).children, onSkip);
