// A small, dependency-free CommonMark-SUBSET parser: exactly the constructs the
// Zettel documentation uses (docs/sneakernet-collab.md §6c). Not a full CommonMark
// engine — headings, paragraphs, blockquotes, tight lists (nested by indent),
// fenced code, and inline bold / italic / underline / strikethrough / links / inline-code. Its
// output feeds import.ts, which lays it out as a document.

import type { Span, Inline, Block, ListItem } from "./blocks.js";
import { canonicalizeSpans } from "./span-order.js";

// ---- inline ---------------------------------------------------------------

const isSpace = (c: string | undefined): boolean => c === undefined || c === " " || c === "\t";
const isAlnum = (c: string | undefined): boolean => c !== undefined && /[A-Za-z0-9]/.test(c);
const isEscaped = (s: string, at: number): boolean => {
  let slashes = 0;
  for (let i = at - 1; i >= 0 && s[i] === "\\"; i--) slashes++;
  return slashes % 2 === 1;
};

// Skip an entire backtick-delimited code span (opening run at `k`), returning the index right
// after its closing run — or, if no closing run exists, right after the opening run alone (so
// the caller's scan still makes forward progress). Used by nextUnescaped below: a code span's
// content is opaque to ANY outer delimiter search (G-1 — nothing formats inside code, and
// symmetrically nothing OUTSIDE can see in either), so a literal `]`/`` ` `` etc. sitting inside
// one must never be mistaken for an enclosing construct's own delimiter.
const skipCodeSpan = (s: string, k: number): number => {
  let len = 0;
  while (s[k + len] === "`") len++;
  let j = k + len;
  while (j < s.length) {
    if (s[j] === "\\") { j += 2; continue; }
    if (s[j] !== "`") { j++; continue; }
    const runStart = j;
    let runLength = 0;
    while (s[j] === "`") { j++; runLength++; }
    if (runLength === len) return j;
    j = runStart + runLength; // not a match; keep scanning past this (differently-sized) run
  }
  return k + len; // unterminated — only the opening run was consumed
};

// FIX ROUND 1, Important 5 / Critical 2: every "search forward for a delimiter" scan in this
// file must (a) skip escaped `\X` pairs as a unit — otherwise the byte value of an ESCAPED
// character (meant to be inert literal text) can still be found and mistaken for a real
// delimiter (found via a link label of escaped text "\]a": `s.indexOf("]", ...)` found the
// escaped bracket's own byte before the label's real closing one) — and (b) skip embedded code
// spans wholesale — otherwise a literal `]` sitting INSIDE a code span nested in a link's label
// (`` [`]`](u) ``) gets found by the link's own `]` search before the code span's closing fence
// even runs, breaking the link on a bracket that was never meant to be visible to it.
// `nextUnescaped` is the shared primitive; findCloser and the link scans below all apply it.
const nextUnescaped = (s: string, ch: string, from: number): number => {
  let k = from;
  while (k < s.length) {
    if (s[k] === "\\") { k += 2; continue; }
    if (s[k] === "`") { k = skipCodeSpan(s, k); continue; }
    if (s[k] === ch) return k;
    k++;
  }
  return -1;
};

const matchingTagClose = (s: string, open: string, close: string, from: number): number => {
  let depth = 1;
  let k = from;
  while (k < s.length) {
    if (s[k] === "\\") { k += 2; continue; }
    if (s[k] === "`") { k = skipCodeSpan(s, k); continue; }
    if (s.startsWith(open, k)) { depth++; k += open.length; continue; }
    if (s.startsWith(close, k)) {
      depth--;
      if (depth === 0) return k;
      k += close.length;
      continue;
    }
    k++;
  }
  return -1;
};

// Find the first closing delimiter run of `ch` repeated `len` times at or after
// `start`, whose left edge is not preceded by whitespace (right-flanking). For
// `_`, the closer must also not sit intra-word. Returns the run's start index, or -1.
const findCloser = (s: string, start: number, ch: string, len: number): number => {
  const needle = ch.repeat(len);
  for (let j = start; j + len <= s.length; j++) {
    if (s[j] === "\\") { j++; continue; } // skip an escape pair as a unit (loop's own j++ covers the 2nd char)
    if (s[j] === "`") { j = skipCodeSpan(s, j) - 1; continue; } // -1: the loop's own j++ lands exactly past it
    if (s.slice(j, j + len) !== needle) continue;
    if (ch === "~" && s[j - 1] === ch && !isEscaped(s, j - 1)) continue; // do not consume the tail of a longer tilde run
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

    // FIX ROUND 1, Important 5: a backslash before any character makes that character literal
    // and consumes the backslash. This is checked FIRST, before code/link/emphasis, so an
    // escaped special character never reaches those branches at all — it is exactly the inverse
    // of serialize.ts's escapeBlockStart / inlineText backslash-insertion, and is what makes
    // "export -> reparse" the identity for text that merely LOOKS like markup (a leading `-`,
    // a literal `**b**`, ...).
    if (c === "\\" && i + 1 < s.length) {
      text += s[i + 1];
      i += 2;
      continue;
    }

    // inline code — literal inner, no nested parsing. CommonMark: an opening run of N
    // backticks is closed by the next run of EXACTLY N backticks (not part of a longer
    // run) — this is what lets a code span's interior contain a shorter backtick run
    // literally (e.g. `` `x ` y` `` fenced with two). A naive "next single backtick
    // closes" match (the prior form of this branch) mis-closes on that interior
    // backtick, producing a spurious zero-width span.
    if (c === "`") {
      let len = 0;
      while (s[i + len] === "`") len++;
      let close = -1;
      let j = i + len;
      while (j < s.length) {
        if (s[j] === "\\") { j += 2; continue; } // an escaped char can't start (or be) a closing run
        if (s[j] !== "`") { j++; continue; }
        const runStart = j;
        let runLength = 0;
        while (s[j] === "`") { j++; runLength++; }
        if (runLength === len) { close = runStart; break; }
      }
      if (close !== -1) {
        let content = s.slice(i + len, close);
        // FIX ROUND 1, Important 4: CommonMark's strip rule, the necessary other half of
        // serialize.ts's codeFence pad. If content both begins AND ends with a space, and isn't
        // ALL spaces, exactly one space is removed from each end. This exists so a body that
        // itself starts/ends with a backtick (or with real edge-space) can be fenced without the
        // fence's own delimiter — or the reader's own whitespace-collapsing — eating content;
        // codeFence pads with exactly one space whenever it needs this rule to fire, so one
        // round of pad-then-strip is an exact inverse regardless of which reason triggered it.
        if (content.startsWith(" ") && content.endsWith(" ") && content.trim() !== "") {
          content = content.slice(1, -1);
        }
        const from = text.length;
        text += content;
        spans.push({ type: "code", from, to: text.length });
        i = close + len;
        continue;
      }
    }

    // Underline has no portable CommonMark delimiter, so the canonical spelling is the exact,
    // deliberately-small inline HTML form <u>...</u>. The body is still parsed recursively so
    // underline composes with every other mark. A backslash-escaped '<' was consumed by the
    // literal branch above and can never arrive here, which gives the serializer a lossless way
    // to preserve prose that merely contains the tag-shaped text.
    if (s.startsWith("<u>", i)) {
      const close = matchingTagClose(s, "<u>", "</u>", i + 3);
      if (close > i + 3) {
        const inner = parseInline(s.slice(i + 3, close));
        const from = text.length;
        text += inner.text;
        spans.push({ type: "underline", from, to: text.length });
        shift(inner, from);
        i = close + 4;
        continue;
      }
    }

    // GFM-style strikethrough. Exactly two tildes form each delimiter; longer runs remain
    // literal so a user's punctuation is not partially consumed. findCloser already skips
    // escapes and code spans and applies the same flanking rule as emphasis.
    if (s.startsWith("~~", i)
      && (s[i - 1] !== "~" || isEscaped(s, i - 1))
      && s[i + 2] !== "~"
      && !isSpace(s[i + 2])) {
      const closer = findCloser(s, i + 2, "~", 2);
      if (closer !== -1) {
        const inner = parseInline(s.slice(i + 2, closer));
        const from = text.length;
        text += inner.text;
        spans.push({ type: "strikethrough", from, to: text.length });
        shift(inner, from);
        i = closer + 2;
        continue;
      }
    }

    // link [label](href) — label parsed recursively
    if (c === "[") {
      const close = nextUnescaped(s, "]", i + 1);
      if (close !== -1 && s[close + 1] === "(") {
        const paren = nextUnescaped(s, ")", close + 2);
        if (paren !== -1) {
          const inner = parseInline(s.slice(i + 1, close));
          const from = text.length;
          text += inner.text;
          // Push the OUTER span (this link) before merging in the recursively-parsed inner
          // spans — canonical span order (span-order.ts) is a stable sort that leaves same-
          // range ties in construction order, so "outer first" here is what makes serialize's
          // opens-loop (array order) emit "[" before the inner span's own opener.
          spans.push({ type: "link", from, to: text.length, value: s.slice(close + 2, paren) });
          shift(inner, from);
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
          // Same "outer before inner" push order as the link branch above.
          for (const sp of emphasisSpans(len, from, text.length)) spans.push(sp);
          shift(inner, from);
          i = closer + len;
          continue;
        }
      }
    }

    text += c;
    i++;
  }
  // Canonical span order (span-order.ts), applied once per call. The construction above already
  // pushes outer-before-inner for real nesting, so this is a stable no-op reorder for the
  // common case — it earns its keep on the SIMULTANEOUS case (`***x***`'s literal
  // [bold, italic] from emphasisSpans) and as a safety net for any future branch that doesn't
  // maintain the invariant by construction.
  return { text, spans: canonicalizeSpans(spans) };
};

// ---- blocks ---------------------------------------------------------------

const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
// FIX ROUND 1, Critical 2 (widened round-trip property): CommonMark's optional ATX closing
// sequence ("# Title #", "# Title ###") must be preceded by a space/tab — a trailing `#` with
// NO preceding space is just part of the content. The prior `\s*#*\s*$` made that space
// optional, so a heading whose content genuinely ENDS in `#` (e.g. a heading whose text is
// exactly "#") had its trailing hash silently stripped as if it were a closing decoration —
// found the moment the widened generator's alphabet could produce a `#` at all. `(?:\s+#+)?`
// requires the mandatory space before any trailing run is treated as decoration.
const HEADING_RE = /^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
// CommonMark §4.5: a backtick code fence's info string cannot contain backtick characters. That
// also prevents a paragraph starting with a 3+-backtick inline code span (e.g. "``` `` ```") from
// being misread as an opening code fence.
const FENCE_RE = /^```([^`]*)$/;
const TABLE_DELIM_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;

const splitTableRow = (line: string): string[] => {
  const trimmed = line.trim();
  const inner = (trimmed.startsWith("|") ? trimmed.slice(1) : trimmed);
  const body = inner.endsWith("|") && !isEscaped(inner, inner.length - 1) ? inner.slice(0, -1) : inner;
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "\\" && body[i + 1] === "|") { cur += "|"; i++; continue; }
    if (body[i] === "|") { cells.push(cur.trim()); cur = ""; continue; }
    cur += body[i];
  }
  cells.push(cur.trim());
  return cells;
};

const isTableStart = (lines: readonly string[], at: number): boolean => {
  const header = lines[at];
  const delim = lines[at + 1];
  if (header === undefined || delim === undefined) return false;
  if (!header.includes("|") || !TABLE_DELIM_RE.test(delim)) return false;
  const hCols = splitTableRow(header).length;
  const dCols = splitTableRow(delim).length;
  return hCols > 0 && hCols === dCols;
};
const QUOTE_RE = /^>\s?(.*)$/;
// Deliberately block-only for the first image slice. Inline images would make a text cursor
// carry a replaced element through every editing and selection seam; a standalone image is an
// opaque figure island instead. Its source is any run with no whitespace and no parenthesis; the
// export (from-doc.ts) writes an image only when `isImageSrc` holds, so what it writes reads back.
const IMAGE_SRC = String.raw`[^\s()]+`;
const IMAGE_RE = new RegExp(String.raw`^!\[([^\]]*)\]\((${IMAGE_SRC})\)$`);
const IMAGE_SRC_RE = new RegExp(`^${IMAGE_SRC}$`);
export const isImageSrc = (src: string): boolean => IMAGE_SRC_RE.test(src);

// FIX ROUND 2 (review amendment): the parser's line-start dispatch table, exported as DATA
// instead of living only in the shape of the `if`s below. Each `test` calls the SAME regex
// object the dispatch (and the paragraph-continuation check further down) uses — never a
// re-implementation — so this list cannot silently drift from what the parser actually
// recognizes. `probe` is a minimal literal string that trips `test`, for anything (a test, a
// generator) that needs a concrete example of "text that would be misread as this construct if
// it opened a bare paragraph line."
//
// This is load-bearing, not documentation: `parseMarkdown`'s paragraph-gathering loop stops on
// `BLOCK_START_CONSTRUCTS`, not on its own hand-written copy of these four regex checks (that
// hand-written copy is exactly what this replaces — see git history). So a construct added to
// the top dispatch WITHOUT a matching entry here doesn't just under-count test coverage: a
// paragraph immediately followed by that construct's line will silently SWALLOW it instead of
// stopping, which is a real, observable parsing bug any reasonable test for the new construct is
// likely to trip over (`parse.test.ts`'s "each construct terminates a preceding paragraph" test,
// below, is exactly that trip-wire, made explicit).
export interface BlockStartConstruct {
  readonly name: string;
  readonly test: (line: string) => boolean;
  readonly probe: string;
}

export const BLOCK_START_CONSTRUCTS: readonly BlockStartConstruct[] = [
  { name: "image", test: (line) => IMAGE_RE.test(line), probe: "![alt](x.png)" },
  { name: "fence", test: (line) => FENCE_RE.test(line), probe: "```ts" },
  { name: "heading", test: (line) => HEADING_RE.test(line), probe: "# heading" },
  { name: "blockquote", test: (line) => QUOTE_RE.test(line), probe: "> quote" },
  { name: "list-dash", test: (line) => LIST_RE.test(line), probe: "- item" },
  { name: "list-star", test: (line) => LIST_RE.test(line), probe: "* item" },
  { name: "list-plus", test: (line) => LIST_RE.test(line), probe: "+ item" },
  { name: "list-ordered-dot", test: (line) => LIST_RE.test(line), probe: "1. item" },
  { name: "list-ordered-paren", test: (line) => LIST_RE.test(line), probe: "1) item" },
];

// Used by the paragraph-gathering loop further down, in place of a hand-written copy of the
// four checks above.
const startsNewBlock = (line: string): boolean => BLOCK_START_CONSTRUCTS.some((c) => c.test(line));

interface ListLine {
  readonly indent: number;
  readonly ordered: boolean;
  readonly checked?: boolean;
  readonly content: string;
}

// EXPORTED for the same reason BLOCK_START_CONSTRUCTS is (see its comment): serialize.ts has to
// know when a list item's rendered content would be re-read as a task marker, and a hand-written
// copy of this regex over there is exactly the drift that let a leading "```" go unescaped for a
// whole fix round. One regex, one reading — a change to what counts as a marker cannot now be
// made on the read side alone.
export const TASK_ITEM_RE = /^\[([ xX])\](?:\s+(.*))?$/;

const taskItemOf = (content: string): { checked?: boolean; content: string } => {
  const m = TASK_ITEM_RE.exec(content);
  if (!m) return { content };
  return { checked: m[1]!.toLowerCase() === "x", content: m[2] ?? "" };
};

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
    const checked = line.checked === undefined ? {} : { checked: line.checked };
    const item = { ...checked, inline: parseInline(line.content), children: [] as Block[] };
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

    const image = IMAGE_RE.exec(line);
    if (image) {
      blocks.push({ kind: "image", alt: image[1]!, src: image[2]! });
      i++;
      continue;
    }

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
        const item = taskItemOf(m[3]!);
        listLines.push({ indent: m[1]!.length, ordered: /\d/.test(m[2]!), ...item });
        i++;
      }
      blocks.push(buildList(listLines));
      continue;
    }

    if (isTableStart(lines, i)) {
      const start = i;
      const header = splitTableRow(lines[i]!).map(parseInline);
      i += 2; // consume header + delimiter row
      const rows: (readonly Inline[])[] = [];
      while (i < lines.length && lines[i]!.trim() !== "" && lines[i]!.includes("|") && !startsNewBlock(lines[i]!)) {
        const parsed = splitTableRow(lines[i]!).map(parseInline);
        while (parsed.length < header.length) parsed.push({ text: "", spans: [] });
        rows.push(parsed.slice(0, header.length));
        i++;
      }
      blocks.push({ kind: "table", header, rows, raw: lines.slice(start, i).join("\n") });
      continue;
    }

    // paragraph: gather consecutive plain lines; CommonMark hard line breaks (trailing `\` or
    // two+ trailing spaces) join with "\n" instead of collapsing to a space.
    let para = "";
    while (i < lines.length && lines[i]!.trim() !== "" && !startsNewBlock(lines[i]!) && !isTableStart(lines, i)) {
      const raw = lines[i]!;
      const leadTrimmed = raw.trimStart();
      const hardSlash = leadTrimmed.endsWith("\\") && !isEscaped(leadTrimmed, leadTrimmed.length - 1);
      const hardSpaces = !hardSlash && /  +$/.test(leadTrimmed);
      const content = hardSlash ? leadTrimmed.slice(0, -1) : leadTrimmed.trimEnd();
      const hasNext = i + 1 < lines.length && lines[i + 1]!.trim() !== "" && !startsNewBlock(lines[i + 1]!) && !isTableStart(lines, i + 1);
      para += content;
      if (hasNext) para += hardSlash || hardSpaces ? "\n" : " ";
      i++;
    }
    blocks.push({ kind: "paragraph", inline: parseInline(para) });
  }
  return blocks;
};
