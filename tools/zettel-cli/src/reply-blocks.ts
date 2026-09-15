import { isFileProps } from "@zettel/island-figure";
import type { ReplyBlock, ReplyMarkSpan } from "@zettel/marginalia";
import { REPLY_LIST_FAMILY, imageMarkdown, isReplyImageAsset } from "@zettel/marginalia";
import { serialize } from "@zettel/markdown";

const expandMentions = (block: ReplyBlock): { text: string; spans: ReplyMarkSpan[] } => {
  const objects = [...(block.objects ?? [])].sort((a, b) => a.offset - b.offset);
  let text = "";
  let plainOffset = 0;
  let objectIndex = 0;
  for (const object of objects) {
    const nextPlainOffset = object.offset - objectIndex;
    text += `${block.text.slice(plainOffset, nextPlainOffset)}@${object.seat}`;
    plainOffset = nextPlainOffset;
    objectIndex += 1;
  }
  text += block.text.slice(plainOffset);
  const expandedOffset = (offset: number): number => {
    let shift = 0;
    for (const object of objects) {
      if (object.offset >= offset) break;
      shift += object.seat.length;
    }
    return offset + shift;
  };
  return {
    text,
    spans: block.marks.map((span) => ({
      ...span,
      from: expandedOffset(span.from),
      to: expandedOffset(span.to),
    })),
  };
};

const inlineMarkdown = (text: string, spans: readonly ReplyMarkSpan[]): string =>
  serialize([{ kind: "paragraph", inline: { text, spans: spans as never } }]).slice(0, -1);

const sameList = (a: ReplyBlock, b: ReplyBlock): boolean =>
  REPLY_LIST_FAMILY[a.kind] !== null && REPLY_LIST_FAMILY[a.kind] === REPLY_LIST_FAMILY[b.kind];

/** Markdown is a CLI presentation concern here; it never feeds a structured browser editor. */
export const renderReplyBlocks = (blocks: readonly ReplyBlock[]): string => {
  const lines: string[] = [];
  let ordinal = 0;
  blocks.forEach((block, index) => {
    const expanded = expandMentions(block);
    const body = block.kind === "code" ? expanded.text : inlineMarkdown(expanded.text, expanded.spans);
    const previous = blocks[index - 1];
    if (index > 0 && !(previous !== undefined && sameList(block, previous))) lines.push("");
    if (block.kind !== "ordered-list-item") ordinal = 0;
    switch (block.kind) {
      case "heading": lines.push(`# ${body}`); break;
      case "heading-2": lines.push(`## ${body}`); break;
      case "heading-3": lines.push(`### ${body}`); break;
      case "file":
        lines.push(isFileProps(block) ? inlineMarkdown(block.name, [{ type: "link", from: 0, to: block.name.length, value: block.asset }]) : "File unavailable: invalid attachment");
        break;
      case "image":
        lines.push(isReplyImageAsset(block.asset) ? imageMarkdown(block.asset, block.alt ?? "") : "Image unavailable: invalid asset reference");
        if (block.caption !== undefined) lines.push(renderReplyBlocks(block.caption));
        break;
      case "paragraph": lines.push(body); break;
      case "list-item": lines.push(`- ${body}`); break;
      case "ordered-list-item": lines.push(`${++ordinal}. ${body}`); break;
      case "task-list-item": lines.push(`- [${block.checked === true ? "x" : " "}] ${body}`); break;
      case "blockquote": lines.push(`> ${body}`); break;
      case "code": lines.push(`\`\`\`${block.lang ?? ""}`, body, "```"); break;
      // margin-questions Task 7 (spec §2, §4, §7.5 — "readable everywhere, tickable where the
      // pane is new enough"): the honest-degradation rendering. `question` reads as the plain
      // sentence; `option` reads as a two-space list line with a `(recommended)` suffix on the
      // flagged one; `ruling` reads as `ruled: "<quote>" (option <n>)`.
      //
      // The ruling's quote is `block.text` VERBATIM, never `body` (the mention-expanded,
      // markdown-serialized form): spec §4's law is "the decided paint renders from the
      // RULING'S OWN quoted text, always" and `questionCardOf` (question-card.ts) reads that
      // same `quote = block.text` — the CLI must quote the identical string the fold does, not
      // a presentation-layer derivative carrying an `@asker` mention stitched in at offset 0
      // (`zettel_rule`'s margin arm mints that mention purely to summon the asker; it is not
      // part of the testimony). The "— the options have since changed" honesty suffix needs the
      // enclosing Thread to look up the target question turn's current slate, so it is not
      // decided here — reading.ts's `renderReply` appends it once, at the one call site that
      // has that context.
      case "question": lines.push(body); break;
      case "option": lines.push(`  - ${body}${block.recommended === true ? " (recommended)" : ""}`); break;
      // The fold quarantines a ruling whose ordinal isn't a readable non-negative integer out of
      // the candidate set entirely (question-card.ts's `hasReadableOrdinal`) -- it never decides
      // a card. This reader must not fabricate an `(option undefined)` clause for exactly that
      // block: same shape, same distrust.
      case "ruling": lines.push(
        Number.isInteger(block.ordinal) && (block.ordinal as number) >= 0
          ? `ruled: "${block.text}" (option ${block.ordinal})`
          : `ruled: "${block.text}"`,
      ); break;
      default: { const unhandled: never = block.kind; throw new Error(`render reply: unhandled block kind ${String(unhandled)}`); }
    }
  });
  return lines.join("\n");
};
