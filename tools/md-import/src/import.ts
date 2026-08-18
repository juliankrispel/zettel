import { canonicalJson } from "./canonical-json.ts";
import { parse as parseMarkdown, type Block, type Inline, type ListItem, type Span } from "@zettel/markdown";

// Turn a parsed markdown Block[] into an ADR-015 v1 document body, built by hand
// (no @zettel/model runtime). Every position id is minted `{agent, counter}` from
// one sequential counter space; mark-op ids share it. Block structure becomes
// marker runs (headings/paragraphs/blockquotes/list containers/items/code);
// inline bold/italic/underline/strikethrough/link/code become anchored mark ops. Output is canonical per
// ADR 015 — sorted keys, markOps ordered by id, no undefined/NaN.

interface PositionId { readonly agent: string; readonly counter: number }
type AnchorRef = PositionId | "doc-start" | "doc-end";
interface Anchor { readonly ref: AnchorRef; readonly bias: "before" | "after" }
interface MarkOp {
  readonly id: PositionId;
  readonly type: string;
  readonly action: "add";
  readonly start: Anchor;
  readonly end: Anchor;
  readonly value?: string;
}
interface MarkSpec { readonly type: Span["type"]; readonly from: number; readonly to: number; readonly value?: string }

// Mark expansion config, mirroring @zettel/model/marks.ts markConfig: `link` is
// non-expanding; every boolean presentation mark is the expanding default.
const markConfig: Record<string, { startBias: "before" | "after"; endBias: "before" | "after" }> = {
  link: { startBias: "before", endBias: "after" },
};
const configFor = (type: string) => markConfig[type] ?? { startBias: "after" as const, endBias: "before" as const };
const TYPE_ORDER: Record<string, number> = {
  bold: 0, italic: 1, underline: 2, strikethrough: 3, link: 4, code: 5,
};

const pidCompare = (a: PositionId, b: PositionId): number =>
  a.agent < b.agent ? -1 : a.agent > b.agent ? 1 : a.counter - b.counter;

// The store (packages/model/src/sumtree.ts) fragments text runs longer than
// LEAF_TARGET full positions into ≤LEAF_TARGET pieces at position boundaries. ADR 015
// v1 emits runs AS-STORED (rule 6 coalescing is reserved/inactive), so a byte-canonical
// document must already carry that fragmentation — the importer mirrors LEAF_TARGET so
// `serialize(deserialize(out)) === out` holds. This coupling to a store constant is the
// ADR-015 ambiguity flagged in the report; rule 6 (coalescing) would remove it.
const LEAF_TARGET = 64;

class Builder {
  private counter = 0;
  private readonly runs: object[] = [];
  private readonly positions: PositionId[] = []; // id at each live offset
  private readonly marks: MarkSpec[] = [];
  private readonly agent: string;

  constructor(agent: string) {
    this.agent = agent;
  }

  private alloc(): PositionId {
    return { agent: this.agent, counter: this.counter++ };
  }

  private emitMarker(markerType: string, attrs: Record<string, unknown>, parent?: PositionId): PositionId {
    const id = this.alloc();
    this.runs.push(parent ? { kind: "marker", id, markerType, attrs, parent } : { kind: "marker", id, markerType, attrs });
    this.positions.push(id);
    return id;
  }

  // Emit one text run for a block's inline content, recording its spans as global
  // mark specs. Empty text emits no run (a marker with no following text is a valid
  // empty block).
  private emitInline(inline: Inline): void {
    const len = inline.text.length;
    if (len === 0) return;
    const base = this.positions.length;
    const startId = this.alloc();
    for (let k = 1; k < len; k++) this.alloc(); // reserve the run's remaining per-char counters
    // Emit as ≤LEAF_TARGET text-run pieces (store fragmentation) so output is byte-canonical.
    for (let off = 0; off < len; off += LEAF_TARGET)
      this.runs.push({
        kind: "text",
        startId: { agent: this.agent, counter: startId.counter + off },
        text: inline.text.slice(off, off + LEAF_TARGET),
        attrs: {},
      });
    for (let k = 0; k < len; k++) this.positions.push({ agent: this.agent, counter: startId.counter + k });
    for (const sp of inline.spans)
      this.marks.push({ type: sp.type, from: base + sp.from, to: base + sp.to, value: sp.value });
  }

  private emitBlock(block: Block, parent?: PositionId): void {
    switch (block.kind) {
      case "heading":
        this.emitMarker("heading", { level: block.level }, parent);
        this.emitInline(block.inline);
        return;
      case "paragraph":
        this.emitMarker("paragraph", {}, parent);
        this.emitInline(block.inline);
        return;
      case "blockquote":
        this.emitMarker("blockquote", {}, parent);
        this.emitInline(block.inline);
        return;
      case "code":
        this.emitMarker("code", block.lang === undefined ? {} : { lang: block.lang }, parent);
        this.emitInline({ text: block.text, spans: [] }); // code is literal — no inline marks
        return;
      case "list": {
        const listId = this.emitMarker("list", { ordered: block.ordered }, parent);
        for (const item of block.items) this.emitItem(item, listId);
        return;
      }
    }
  }

  private emitItem(item: ListItem, listId: PositionId): void {
    const itemId = this.emitMarker("list-item", {}, listId);
    this.emitInline(item.inline);
    for (const child of item.children) this.emitBlock(child, itemId);
  }

  private anchorAt(offset: number, bias: "before" | "after"): Anchor {
    const count = this.positions.length;
    if (bias === "after") return offset === 0 ? { ref: "doc-start", bias } : { ref: this.positions[offset - 1]!, bias };
    return offset >= count ? { ref: "doc-end", bias } : { ref: this.positions[offset]!, bias };
  }

  build(blocks: readonly Block[]): string {
    for (const b of blocks) this.emitBlock(b);

    // Allocate mark-op ids AFTER all positions, deterministically ordered.
    const ordered = [...this.marks].sort(
      (a, b) => a.from - b.from || a.to - b.to || (TYPE_ORDER[a.type]! - TYPE_ORDER[b.type]!),
    );
    const markOps: MarkOp[] = ordered.map((m) => {
      const cfg = configFor(m.type);
      const id = this.alloc();
      const start = this.anchorAt(m.from, cfg.startBias);
      const end = this.anchorAt(m.to, cfg.endBias);
      return m.value === undefined
        ? { id, type: m.type, action: "add", start, end }
        : { id, type: m.type, action: "add", start, end, value: m.value };
    });
    markOps.sort((a, b) => pidCompare(a.id, b.id)); // canonical log order (ADR 015 rule 3)

    return canonicalJson({ v: 1, runs: this.runs, markOps });
  }
}

export const importMarkdown = (src: string, agent = "import/md"): string => {
  if (agent.length === 0) throw new Error("md-import: agent id must be non-empty");
  return new Builder(agent).build(parseMarkdown(src));
};
