import { isImageWidth, isFileProps } from "@zettel/island-figure";
import {
  addMark, attributesAt, createAllocator, doc, inlineObject, island, marker, offsetOf, text, requireIsland,
  type Doc, type MarkOp, type PositionId, type Run,
} from "@zettel/model";
import { project, type BlockNode, type ChildNode, type ShadowNode } from "@zettel/projection";
import {
  MENTION_OBJECT, REPLY_LIST_FAMILY,
  type ReplyBlock, type ReplyInputBlock, type ReplyListFamily, type ReplyMarkSpan,
} from "@zettel/marginalia";

type ProjectionInline = BlockNode["inline"][number];

const sameMark = (a: ReplyMarkSpan, b: ReplyMarkSpan): boolean =>
  a.type === b.type && a.value === b.value;

const coalesce = (spans: readonly ReplyMarkSpan[]): ReplyMarkSpan[] => {
  const out: ReplyMarkSpan[] = [];
  for (const span of [...spans].sort((a, b) => a.from - b.from || a.to - b.to || a.type.localeCompare(b.type))) {
    const previous = out[out.length - 1];
    if (previous && sameMark(previous, span) && previous.to === span.from) {
      out[out.length - 1] = { ...previous, to: span.to };
    } else out.push(span);
  }
  return out;
};

const appendAttrs = (
  spans: ReplyMarkSpan[], attrs: Readonly<Record<string, unknown>>, from: number, to: number,
): void => {
  for (const [type, raw] of Object.entries(attrs)) {
    if (raw !== true && typeof raw !== "string") continue;
    spans.push({ type, from, to, ...(typeof raw === "string" ? { value: raw } : {}) });
  }
};

const inlineFrom = (
  draft: Doc, inline: readonly ProjectionInline[],
): Pick<ReplyInputBlock, "text" | "spans" | "objects"> & { unsupported?: string } => {
  let plain = "";
  let contentOffset = 0;
  const spans: ReplyMarkSpan[] = [];
  const objects: { offset: number; seat: string }[] = [];
  let unsupported: string | undefined;

  for (const node of inline) {
    if (node.kind === "text") {
      const from = contentOffset;
      plain += node.text;
      contentOffset += node.text.length;
      appendAttrs(spans, node.attrs, from, contentOffset);
      continue;
    }
    if (node.kind === "inline-object" && node.objectType === MENTION_OBJECT
      && typeof node.props["seat"] === "string" && node.props["seat"].length > 0) {
      const objectOffset = offsetOf(draft, node.id);
      if (objectOffset !== null) appendAttrs(spans, attributesAt(draft, objectOffset), contentOffset, contentOffset + 1);
      objects.push({ offset: contentOffset, seat: node.props["seat"] });
      contentOffset += 1;
      continue;
    }
    unsupported = node.kind === "island"
      ? `island '${node.islandType}'`
      : `inline object '${node.objectType}'`;
    contentOffset += 1;
  }

  return {
    text: plain,
    spans: coalesce(spans),
    ...(objects.length > 0 ? { objects } : {}),
    ...(unsupported === undefined ? {} : { unsupported }),
  };
};

const langAt = (draft: Doc, id: PositionId): string | undefined => {
  const offset = offsetOf(draft, id);
  if (offset === null) return undefined;
  const value = attributesAt(draft, offset)["lang"];
  return typeof value === "string" ? value : undefined;
};

// `recommended` (option) and `ordinal` (ruling) are marker-level marks exactly like `lang` above
// -- neither is a first-class BlockNode field the projection special-cases (unlike `checked`),
// so each needs its own attributesAt read here, same shape as langAt. Final review wave,
// Important #1/#2: dropping these silently strips a ruling's decided ordinal or an option's
// recommendation on any local edit round-trip through this Doc.
const recommendedAt = (draft: Doc, id: PositionId): boolean | undefined => {
  const offset = offsetOf(draft, id);
  if (offset === null) return undefined;
  const value = attributesAt(draft, offset)["recommended"];
  return value === true ? true : undefined;
};

const ordinalAt = (draft: Doc, id: PositionId): number | undefined => {
  const offset = offsetOf(draft, id);
  if (offset === null) return undefined;
  const value = attributesAt(draft, offset)["ordinal"];
  return typeof value === "number" ? value : undefined;
};

/** Read a browser-local reply Doc without routing it through Markdown. */
export const replyBlocksFromDoc = (draft: Doc): ReplyInputBlock[] => {
  const out: ReplyInputBlock[] = [];

  const emitBlock = (block: BlockNode, family: ReplyListFamily | null, nested: boolean): void => {
    const figure = block.inline.length === 1 ? block.inline[0] : undefined;
    if (figure?.kind === "island" && figure.islandType === "file") {
      const props = figure.props;
      out.push({ kind: "file", text: "", spans: [],
        ...(isFileProps(props) ? { asset: props.asset, name: props.name, bytes: props.bytes } : { unsupported: "file metadata" }),
        ...(nested || family !== null || block.children.length > 0 ? { nested: true } : {}),
      });
      return;
    }
    if (figure?.kind === "island" && figure.islandType === "figure") {
      const saved = requireIsland(draft, figure.id).island;
      const caption = saved.slots["caption"] === undefined ? [] : replyBlocksFromDoc(saved.slots["caption"]);
      out.push({
        text: "", spans: [], kind: "image",
        ...(isImageWidth(saved.props["width"]) ? { width: saved.props["width"] } : {}),
        ...(typeof saved.props["asset"] === "string" ? { asset: saved.props["asset"] } : {}),
        alt: typeof saved.props["alt"] === "string" ? saved.props["alt"] : "",
        ...(caption.every(b => b.kind === "paragraph" && b.text === "" && b.spans.length === 0
          && !b.objects?.length && !b.nested && b.unsupported === undefined) ? {} : { caption }),
        ...(nested || family !== null || block.children.length > 0 ? { nested: true } : {}),
      });
      return;
    }
    const inline = inlineFrom(draft, block.inline);
    const kind = family === "ordered"
      ? "ordered-list-item"
      : family === "bullet"
        ? (block.checked === undefined ? "list-item" : "task-list-item")
        : block.blockType;
    out.push({
      ...inline,
      kind,
      ...(kind === "code" && langAt(draft, block.id) !== undefined ? { lang: langAt(draft, block.id) } : {}),
      ...(kind === "task-list-item" ? { checked: block.checked ?? false } : {}),
      ...(kind === "option" && recommendedAt(draft, block.id) !== undefined ? { recommended: true } : {}),
      ...(kind === "ruling" && ordinalAt(draft, block.id) !== undefined ? { ordinal: ordinalAt(draft, block.id) } : {}),
      ...(nested || block.children.length > 0 ? { nested: true } : {}),
    });
  };

  const walkList = (container: BlockNode | ShadowNode, nested: boolean): void => {
    const family: ReplyListFamily = container.blockType === "ordered-list" ? "ordered" : "bullet";
    for (const child of container.children) emitBlock(child, family, nested);
  };

  const walk = (nodes: readonly ChildNode[], nested = false): void => {
    for (const node of nodes) {
      if (node.blockType === "list" || node.blockType === "ordered-list") {
        walkList(node, nested);
        continue;
      }
      if (node.kind === "shadow") {
        for (const child of node.children) emitBlock(child, null, true);
        continue;
      }
      emitBlock(node, null, nested);
    }
  };

  walk(project(draft).children);
  return out;
};

const appendInline = (
  runs: Run[], block: ReplyBlock, alloc: ReturnType<typeof createAllocator>,
): void => {
  let plainOffset = 0;
  let objectCount = 0;
  for (const object of block.objects ?? []) {
    const nextPlainOffset = object.offset - objectCount;
    const chunk = block.text.slice(plainOffset, nextPlainOffset);
    if (chunk.length > 0) runs.push(text(alloc.alloc(chunk.length)[0]!, chunk));
    runs.push(inlineObject(alloc.alloc(1)[0]!, MENTION_OBJECT, { seat: object.seat }));
    plainOffset = nextPlainOffset;
    objectCount += 1;
  }
  const tail = block.text.slice(plainOffset);
  if (tail.length > 0) runs.push(text(alloc.alloc(tail.length)[0]!, tail));
};

/** Seed a local browser editor. Every id is disposable and freshly minted under `agent`. */
export const replyBlocksToDoc = (blocks: readonly ReplyBlock[], agent = "reply/draft"): Doc =>
  blocksToDoc(blocks, createAllocator(agent));

const blocksToDoc = (blocks: readonly ReplyBlock[], alloc: ReturnType<typeof createAllocator>): Doc => {
  const runs: Run[] = [];
  const marks: { from: number; to: number; type: string; value?: unknown }[] = [];
  let offset = 0;
  let family: ReplyListFamily | null = null;
  let containerId: PositionId | null = null;

  for (const block of blocks) {
    const nextFamily = REPLY_LIST_FAMILY[block.kind] ?? null;
    if (nextFamily !== family || nextFamily === null) {
      family = nextFamily;
      containerId = null;
    }
    if (nextFamily !== null && containerId === null) {
      containerId = alloc.alloc(1)[0]!;
      runs.push(marker(containerId, nextFamily === "ordered" ? "ordered-list" : "list"));
      offset += 1;
    }

    const markerId = alloc.alloc(1)[0]!;
    const markerType = nextFamily === null ? ((block.kind === "image" || block.kind === "file") ? "paragraph" : block.kind) : "list-item";
    runs.push(containerId === null ? marker(markerId, markerType) : marker(markerId, markerType, {}, containerId));
    const markerOffset = offset;
    offset += 1;
    for (const span of block.marks) {
      marks.push({ from: offset + span.from, to: offset + span.to, type: span.type, value: span.value });
    }
    if (block.kind === "code" && block.lang !== undefined) {
      marks.push({ from: markerOffset, to: markerOffset + 1, type: "lang", value: block.lang });
    }
    if (block.kind === "task-list-item") {
      marks.push({ from: markerOffset, to: markerOffset + 1, type: "checked", value: block.checked ?? false });
    }
    if (block.kind === "option" && block.recommended === true) {
      marks.push({ from: markerOffset, to: markerOffset + 1, type: "recommended", value: true });
    }
    if (block.kind === "ruling" && block.ordinal !== undefined) {
      marks.push({ from: markerOffset, to: markerOffset + 1, type: "ordinal", value: block.ordinal });
    }
    if (block.kind === "file") {
      runs.push(island(alloc.alloc(1)[0]!, "file", { asset: block.asset, name: block.name, bytes: block.bytes }, {}));
      offset += 1;
      continue;
    }
    if (block.kind === "image") {
      runs.push(island(alloc.alloc(1)[0]!, "figure", { asset: block.asset, alt: block.alt ?? "", ...(block.width === undefined ? {} : { width: block.width }) }, {
        caption: blocksToDoc(block.caption ?? [{ kind: "paragraph", text: "", marks: [] }], alloc),
      }));
      offset += 1;
      continue;
    }
    appendInline(runs, block, alloc);
    offset += block.text.length + (block.objects?.length ?? 0);
  }

  const base = doc(...runs);
  const markOps: MarkOp[] = marks.map((spec) =>
    addMark(base, spec.from, spec.to, spec.type, alloc.alloc(1)[0]!, spec.value).markOp,
  );
  return { store: base.store, markOps, unplaced: base.unplaced };
};

/** Textual source for mention discovery only; never used to write or seed an editor. */
export const replyBlocksText = (blocks: readonly ReplyInputBlock[]): string => blocks.map((block) => {
  let text = "";
  let plainOffset = 0;
  let objectsBefore = 0;
  for (const object of block.objects ?? []) {
    const nextPlainOffset = object.offset - objectsBefore;
    text += `${block.text.slice(plainOffset, nextPlainOffset)}@${object.seat}`;
    plainOffset = nextPlainOffset;
    objectsBefore += 1;
  }
  return text + block.text.slice(plainOffset);
}).join("\n");

export const replyBlocksAreEmpty = (blocks: readonly ReplyInputBlock[]): boolean =>
  blocks.every((block) => block.kind !== "image" && block.kind !== "file" && block.text.trim() === "" && (block.objects?.length ?? 0) === 0);
