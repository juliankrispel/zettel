import type { Block, Inline, ListItem, Span } from "./blocks.ts";

// The canonical spellings this project's export path commits to (spec § 6). Chosen once, here,
// so a re-parse of our own output is the identity — the round-trip property in
// round-trip.test.ts is only meaningful because there is exactly ONE spelling per construct.
const BOLD = "**";
const ITALIC = "_";

// A code span is fenced with the SHORTEST backtick run that does not appear inside it, per
// CommonMark. `x` needs one; a body containing a backtick needs two, and so on.
const codeFence = (body: string): string => {
  let n = 1;
  while (body.includes("`".repeat(n))) n++;
  const pad = body.startsWith("`") || body.endsWith("`") ? " " : "";
  return `${"`".repeat(n)}${pad}${body}${pad}${"`".repeat(n)}`;
};

// Rebuild marked-up text from plain text + spans. Spans are emitted OUTERMOST-first at each
// offset, and a `code` span's interior is copied verbatim: nothing formats inside code, which
// is exactly what G-1 pins.
const inlineText = (inline: Inline): string => {
  const opens = new Map<number, Span[]>();
  const closes = new Map<number, Span[]>();
  for (const s of inline.spans) {
    (opens.get(s.from) ?? opens.set(s.from, []).get(s.from)!).push(s);
    (closes.get(s.to) ?? closes.set(s.to, []).get(s.to)!).push(s);
  }
  const codeSpans = inline.spans.filter((s) => s.type === "code");
  let out = "";
  for (let i = 0; i <= inline.text.length; i++) {
    // A code span swallows its own interior — emit it whole and skip past it.
    const code = codeSpans.find((s) => s.from === i);
    if (code) {
      out += codeFence(inline.text.slice(code.from, code.to));
      i = code.to - 1;
      continue;
    }
    for (const s of (closes.get(i) ?? []).slice().reverse()) {
      out += s.type === "bold" ? BOLD : s.type === "italic" ? ITALIC : s.type === "link" ? `](${s.value ?? ""})` : "";
    }
    for (const s of opens.get(i) ?? []) {
      out += s.type === "bold" ? BOLD : s.type === "italic" ? ITALIC : s.type === "link" ? "[" : "";
    }
    if (i < inline.text.length) out += inline.text[i];
  }
  return out;
};

const listLines = (items: readonly ListItem[], ordered: boolean, depth: number, out: string[]): void => {
  items.forEach((item, i) => {
    // Renumbering is a READING (spec § 6, Julian's note): the source's own numbers are not
    // carried, so the serializer never has to hold source-number trivia.
    const bullet = ordered ? `${i + 1}. ` : "- ";
    out.push(`${"  ".repeat(depth)}${bullet}${inlineText(item.inline)}`);
    for (const child of item.children) {
      if (child.kind !== "list") throw new Error(`unsupported block inside a list item: ${child.kind}`);
      listLines(child.items, child.ordered, depth + 1, out);
    }
  });
};

const blockText = (b: Block): string => {
  switch (b.kind) {
    case "heading": return `${"#".repeat(b.level)} ${inlineText(b.inline)}`;
    case "paragraph": return inlineText(b.inline);
    case "blockquote": return `> ${inlineText(b.inline)}`;
    case "code": return `\`\`\`${b.lang ?? ""}\n${b.text}\n\`\`\``;
    case "list": { const out: string[] = []; listLines(b.items, b.ordered, 0, out); return out.join("\n"); }
    default: {
      // Refusal over mangling (spec § 10): a silent lossy exit is worse than a refused one,
      // and the round-trip property is only meaningful if the exit cannot lie.
      const kind = (b as { kind: string }).kind;
      throw new Error(`serialize: unsupported block kind '${kind}'`);
    }
  }
};

export const serialize = (blocks: readonly Block[]): string =>
  blocks.length === 0 ? "" : blocks.map(blockText).join("\n\n") + "\n";
