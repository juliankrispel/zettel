// packages/marginalia/src/reply-markdown.ts
//
// ONE spelling of "reply blocks -> editable markdown", owned by the DOM-free package so both
// the browser edit box (tools/newsprint/web/turn-editor.ts, re-exporting this) and the CLI's
// thread renderer (Task 8) read a saved reply's kinds the same way. Two implementations of one
// fact is exactly the bug class this slice exists to remove: the browser's old local copy
// hardcoded every block to `kind: "paragraph"`, so opening a list reply for edit and saving it
// UNCHANGED silently retyped every block to a paragraph -- the original defect, arriving again
// through the edit door instead of the write door. `readThreads` (comments.ts) is the ONLY
// producer of `ReplyBlock.kind`, and `kind` is REQUIRED there precisely so this reader cannot
// silently ignore it the way the old hardcode did.
import type { ReplyBlock, ReplyMarkSpan } from "./comments.js";
import { REPLY_LIST_FAMILY } from "./comments.js";
import { MENTION_SENTINEL } from "./mentions.js";
import { serialize } from "@zettel/markdown";

// A mention is stored as an inline OBJECT with a U+FFFC sentinel in the block's `text`. Serializing
// that sentinel straight through would put an invisible character in the edit box, and saving
// would file a reply whose mention had become a glyph nobody typed. Expand it back to its `@seat`
// SOURCE text -- the write path's own `parseMentions` re-mints the object on the way back in.
// Source in, source out. Mark spans are offsets into the SAME text, so an expansion that grows
// the string (`@seat` is longer than the one-character sentinel it replaces) must shift every
// span offset past the insertion point, or a mark ends up covering the wrong word.
const expandMentions = (block: ReplyBlock): { text: string; spans: ReplyMarkSpan[] } => {
  const objects = [...(block.objects ?? [])].sort((a, b) => a.offset - b.offset);
  let text = block.text;
  let spans = block.marks.map((m) => ({ ...m }));
  // Right to left, so an earlier offset is still valid after a later expansion.
  for (const o of [...objects].reverse()) {
    const token = `@${o.seat}`;
    const grew = token.length - 1;
    text = text.slice(0, o.offset) + token + text.slice(o.offset + 1);
    spans = spans.map((s) => ({
      ...s,
      from: s.from > o.offset ? s.from + grew : s.from,
      to: s.to > o.offset ? s.to + grew : s.to,
    }));
  }
  // Defensive: a sentinel without a matching `objects` entry (shouldn't happen) is dropped
  // rather than left as an invisible character in the edit box.
  return { text: text.split(MENTION_SENTINEL).join(""), spans };
};

// The inline half only -- bold/italic/code-span/link spelling and escaping, exactly as
// `@zettel/markdown`'s own paragraph/blockquote/list-item content does. Wrapping in a
// single-element "paragraph" array borrows that machinery without borrowing its block-level
// framing: `serialize` always ends its output in one trailing "\n" (even for one block), which
// this strips before the caller applies its OWN block prefix (`- `, `1. `, `> `, ...).
const inlineMarkdown = (text: string, spans: readonly ReplyMarkSpan[]): string =>
  serialize([{ kind: "paragraph", inline: { text, spans: spans as never } }]).slice(0, -1);

// Two blocks are items of ONE list only when they share a list FAMILY (`REPLY_LIST_FAMILY`,
// comments.ts). Treating all three list kinds as one family is what made `- a` / `1. b` come out
// tight, which the parser reads back as one bullet list -- so an untouched save retyped the
// ordered item. The blank line is not cosmetic: it is what keeps two lists two lists.
const sameList = (a: ReplyBlock, b: ReplyBlock): boolean =>
  REPLY_LIST_FAMILY[a.kind] !== null && REPLY_LIST_FAMILY[a.kind] === REPLY_LIST_FAMILY[b.kind];

export const replyToMarkdown = (blocks: readonly ReplyBlock[]): string => {
  const lines: string[] = [];
  let ordinal = 0;
  blocks.forEach((block, i) => {
    const expanded = expandMentions(block);
    // A fenced code block's content is LITERAL (matching `@zettel/markdown`'s own `blockText`,
    // which uses `b.text` verbatim for `kind: "code"` rather than routing it through the inline
    // escaper) -- running code text through mark/escape logic meant for prose could mangle
    // characters (e.g. `_`) that are perfectly ordinary inside a code fence.
    const text = block.kind === "code" ? expanded.text : inlineMarkdown(expanded.text, expanded.spans);
    const prev = blocks[i - 1];
    // A blank line separates paragraph-ish blocks; consecutive items of ONE list stay tight.
    if (i > 0 && !(prev !== undefined && sameList(block, prev))) lines.push("");
    if (block.kind !== "ordered-list-item") ordinal = 0;
    // EXHAUSTIVE over `ReplyBlockKind`, deliberately: `paragraph` has its own arm and the
    // `default` is a `never` check, so a kind added to `REPLY_BLOCK_KINDS` is a COMPILE error
    // here rather than a block silently emitted as bare prose. The old `default: lines.push(text)`
    // was a paragraph arm wearing a catch-all's clothes — it would have swallowed a new kind and
    // an untouched save would have retyped it, which is this file's whole subject.
    switch (block.kind) {
      case "paragraph": lines.push(text); break;
      case "list-item": lines.push(`- ${text}`); break;
      case "ordered-list-item": lines.push(`${++ordinal}. ${text}`); break;
      case "task-list-item": lines.push(`- [${block.checked === true ? "x" : " "}] ${text}`); break;
      case "blockquote": lines.push(`> ${text}`); break;
      case "code": lines.push(`\`\`\`${block.lang ?? ""}`, text, "```"); break;
      default: { const unhandled: never = block.kind; throw new Error(`replyToMarkdown: unhandled block kind ${String(unhandled)}`); }
    }
  });
  return lines.join("\n");
};
