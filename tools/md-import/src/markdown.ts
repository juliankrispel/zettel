// A small, dependency-free CommonMark-SUBSET parser: exactly the constructs the
// Zettel documentation uses (docs/sneakernet-collab.md §6c). Not a full CommonMark
// engine — headings, paragraphs, blockquotes, tight lists (nested by indent),
// fenced code, and inline bold / italic / bold-italic / links / inline-code. Its
// output feeds import.ts, which lays it out as an ADR-015 document.

export interface Span {
  readonly type: "bold" | "italic" | "link" | "code";
  readonly from: number; // inclusive, in the block's local plain-text offset space
  readonly to: number; // exclusive
  readonly value?: string; // link href
}
export interface Inline {
  readonly text: string; // formatting stripped to plain text
  readonly spans: readonly Span[];
}

export type Block =
  | { readonly kind: "heading"; readonly level: number; readonly inline: Inline }
  | { readonly kind: "paragraph"; readonly inline: Inline }
  | { readonly kind: "blockquote"; readonly inline: Inline }
  | { readonly kind: "code"; readonly lang: string | undefined; readonly text: string }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: readonly ListItem[] };

export interface ListItem {
  readonly inline: Inline; // the item's own one-line content
  readonly children: readonly Block[]; // nested lists
}

// ---- inline ---------------------------------------------------------------

const isSpace = (c: string | undefined): boolean => c === undefined || c === " " || c === "\t";
const isAlnum = (c: string | undefined): boolean => c !== undefined && /[A-Za-z0-9]/.test(c);

// Find the first closing delimiter run of `ch` repeated `len` times at or after
// `start`, whose left edge is not preceded by whitespace (right-flanking). For
// `_`, the closer must also not sit intra-word. Returns the run's start index, or -1.
const findCloser = (s: string, start: number, ch: string, len: number): number => {
  const needle = ch.repeat(len);
  for (let j = start; j + len <= s.length; j++) {
    if (s.slice(j, j + len) !== needle) continue;
    if (s[j + len] === ch) continue; // part of a longer run; keep scanning
    if (isSpace(s[j - 1])) continue; // not right-flanking
    if (ch === "_" && isAlnum(s[j + len])) continue; // intra-word underscore
    return j;
  }
  return -1;
};

const runLen = (s: string, i: number, ch: string): number => {
  let n = 0;
  while (s[i + n] === ch && n < 3) n++;
  return n;
};

const emphasisSpans = (len: number, from: number, to: number): Span[] =>
  len === 1
    ? [{ type: "italic", from, to }]
    : len === 2
      ? [{ type: "bold", from, to }]
      : [{ type: "bold", from, to }, { type: "italic", from, to }];

export const parseInline = (s: string): Inline => {
  let text = "";
  const spans: Span[] = [];
  let i = 0;
  const shift = (inner: Inline, base: number): void => {
    for (const sp of inner.spans) spans.push({ ...sp, from: sp.from + base, to: sp.to + base });
  };

  while (i < s.length) {
    const c = s[i]!;

    // inline code — literal inner, no nested parsing
    if (c === "`") {
      const close = s.indexOf("`", i + 1);
      if (close !== -1) {
        const from = text.length;
        text += s.slice(i + 1, close);
        spans.push({ type: "code", from, to: text.length });
        i = close + 1;
        continue;
      }
    }

    // link [label](href) — label parsed recursively
    if (c === "[") {
      const close = s.indexOf("]", i + 1);
      if (close !== -1 && s[close + 1] === "(") {
        const paren = s.indexOf(")", close + 2);
        if (paren !== -1) {
          const inner = parseInline(s.slice(i + 1, close));
          const from = text.length;
          text += inner.text;
          shift(inner, from);
          spans.push({ type: "link", from, to: text.length, value: s.slice(close + 2, paren) });
          i = paren + 1;
          continue;
        }
      }
    }

    // emphasis * / ** / *** and _ / __ / ___
    if (c === "*" || c === "_") {
      const len = runLen(s, i, c);
      const leftOk = !isSpace(s[i + len]) && s[i + len] !== c && !(c === "_" && isAlnum(s[i - 1]));
      if (leftOk) {
        const closer = findCloser(s, i + len, c, len);
        if (closer !== -1) {
          const inner = parseInline(s.slice(i + len, closer));
          const from = text.length;
          text += inner.text;
          shift(inner, from);
          for (const sp of emphasisSpans(len, from, text.length)) spans.push(sp);
          i = closer + len;
          continue;
        }
      }
    }

    text += c;
    i++;
  }
  return { text, spans };
};

// ---- blocks ---------------------------------------------------------------

const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE_RE = /^```(.*)$/;
const QUOTE_RE = /^>\s?(.*)$/;

interface ListLine {
  readonly indent: number;
  readonly ordered: boolean;
  readonly content: string;
}

// Build a nested list Block from a run of list-item lines, nesting by indent.
const buildList = (lines: readonly ListLine[]): Block => {
  type Frame = { indent: number; list: { kind: "list"; ordered: boolean; items: ListItem[] }; last: { inline: Inline; children: Block[] } | null };
  const first = lines[0]!;
  const root: Frame = { indent: first.indent, list: { kind: "list", ordered: first.ordered, items: [] }, last: null };
  const stack: Frame[] = [root];

  for (const line of lines) {
    while (stack.length > 1 && line.indent < stack[stack.length - 1]!.indent) stack.pop();
    let top = stack[stack.length - 1]!;
    if (line.indent > top.indent) {
      // deeper: open a nested list under the enclosing item
      const nested: Frame = { indent: line.indent, list: { kind: "list", ordered: line.ordered, items: [] }, last: null };
      top.last?.children.push(nested.list);
      stack.push(nested);
      top = nested;
    }
    const item = { inline: parseInline(line.content), children: [] as Block[] };
    top.list.items.push(item);
    top.last = item;
  }
  return root.list;
};

export const parseMarkdown = (src: string): Block[] => {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") { i++; continue; }

    const fence = FENCE_RE.exec(line);
    if (fence) {
      const lang = fence[1]!.trim();
      const body: string[] = [];
      i++;
      while (i < lines.length && !FENCE_RE.test(lines[i]!)) body.push(lines[i++]!);
      i++; // consume the closing fence (if present)
      blocks.push({ kind: "code", lang: lang === "" ? undefined : lang, text: body.join("\n") });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", level: heading[1]!.length, inline: parseInline(heading[2]!) });
      i++;
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const parts: string[] = [];
      while (i < lines.length && QUOTE_RE.test(lines[i]!)) parts.push(QUOTE_RE.exec(lines[i++]!)![1]!);
      blocks.push({ kind: "blockquote", inline: parseInline(parts.join(" ").trim()) });
      continue;
    }

    if (LIST_RE.test(line)) {
      const listLines: ListLine[] = [];
      while (i < lines.length) {
        const m = LIST_RE.exec(lines[i]!);
        if (!m) break;
        listLines.push({ indent: m[1]!.length, ordered: /\d/.test(m[2]!), content: m[3]! });
        i++;
      }
      blocks.push(buildList(listLines));
      continue;
    }

    // paragraph: gather consecutive plain lines
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() !== "" &&
      !FENCE_RE.test(lines[i]!) &&
      !HEADING_RE.test(lines[i]!) &&
      !QUOTE_RE.test(lines[i]!) &&
      !LIST_RE.test(lines[i]!)
    ) {
      para.push(lines[i]!.trim());
      i++;
    }
    blocks.push({ kind: "paragraph", inline: parseInline(para.join(" ")) });
  }
  return blocks;
};
