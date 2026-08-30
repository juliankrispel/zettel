import type { ReplyBlock, ReplyMarkSpan } from "@zettel/marginalia";
import { REPLY_LIST_FAMILY } from "@zettel/marginalia";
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
      case "paragraph": lines.push(body); break;
      case "list-item": lines.push(`- ${body}`); break;
      case "ordered-list-item": lines.push(`${++ordinal}. ${body}`); break;
      case "task-list-item": lines.push(`- [${block.checked === true ? "x" : " "}] ${body}`); break;
      case "blockquote": lines.push(`> ${body}`); break;
      case "code": lines.push(`\`\`\`${block.lang ?? ""}`, body, "```"); break;
      // margin-questions Task 1: plain-text placeholder degradation (spec §2, §7.5 — "readable
      // everywhere, tickable where the pane is new enough"). `question`/`ruling` read as an
      // ordinary paragraph; `option` reads as a list line, since it IS one choice among several.
      // Real card presentation (recommended label, decided state) is Task 7/8's, not this one's.
      case "question": lines.push(body); break;
      case "option": lines.push(`- ${body}${block.recommended === true ? " (recommended)" : ""}`); break;
      case "ruling": lines.push(body); break;
      default: { const unhandled: never = block.kind; throw new Error(`render reply: unhandled block kind ${String(unhandled)}`); }
    }
  });
  return lines.join("\n");
};
