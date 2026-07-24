import { decodeEntities, encodeText, encodeAttr } from "./html.ts";

// The inline round-trip: a paragraph's inner HTML <-> plain text + a set of marks. This is
// the reusable heart of the homepage projection — every prose block, caption, footnote and
// reference passes through it. Marks are stored in the record; the renderer re-emits them.
//
// Mark types map 1:1 to the page's inline vocabulary (kept distinct so a two-class span like
// `class="xref gloss"` is ONE mark, never two nested spans):
//   gloss / xrefgloss  -> <span class="gloss|xref gloss" data-g="SLIP">…</span>  (value = slip text)
//   xref               -> <span class="xref">…</span>
//   cite               -> <a class="cite" href="#REF">…</a>                        (value = ref id)
//   booklink / link    -> <a class="booklink"? href="URL">…</a>                    (value = url)
//   emkind / em        -> <em class="kind">|<em>…</em>
//   fnref              -> <sup class="fnref">…</sup>

export interface Mark { readonly type: MarkType; readonly from: number; readonly to: number; readonly value?: string }
export type MarkType = "gloss" | "xrefgloss" | "xref" | "cite" | "booklink" | "link" | "emkind" | "em" | "fnref";
export interface Inline { readonly text: string; readonly marks: readonly Mark[] }

// open-tag patterns, tried in order; each yields a mark type, the closing tag name, and value
const OPENERS: { re: RegExp; type: MarkType; tag: string; val?: (m: RegExpExecArray) => string }[] = [
  { re: /^<span class="xref gloss" data-g="([^"]*)">/, type: "xrefgloss", tag: "span", val: (m) => decodeEntities(m[1]!) },
  { re: /^<span class="gloss" data-g="([^"]*)">/, type: "gloss", tag: "span", val: (m) => decodeEntities(m[1]!) },
  { re: /^<span class="xref">/, type: "xref", tag: "span" },
  { re: /^<a class="cite" href="#([^"]*)">/, type: "cite", tag: "a", val: (m) => m[1]! },
  { re: /^<a class="booklink" href="([^"]*)">/, type: "booklink", tag: "a", val: (m) => decodeEntities(m[1]!) },
  { re: /^<a href="([^"]*)">/, type: "link", tag: "a", val: (m) => decodeEntities(m[1]!) },
  { re: /^<em class="kind">/, type: "emkind", tag: "em" },
  { re: /^<em>/, type: "em", tag: "em" },
  { re: /^<sup class="fnref">/, type: "fnref", tag: "sup" },
];

// Parse inline HTML into plain text (entity-decoded) + marks over decoded-text offsets.
export const extractInline = (html: string): Inline => {
  let text = "";
  // `_seq` is the OPEN order — the tiebreak that keeps co-extensive marks (e.g. a link
  // wrapping an xref span over the same text) nested in the source's order. Sorted on, then
  // dropped: the returned marks array order IS the canonical open order.
  const marks: (Mark & { _seq: number })[] = [];
  const stack: { type: MarkType; tag: string; from: number; value?: string; seq: number }[] = [];
  let openSeq = 0;
  let i = 0;
  while (i < html.length) {
    if (html[i] === "<") {
      const rest = html.slice(i);
      const close = /^<\/(span|a|em|sup)>/.exec(rest);
      if (close) {
        const top = stack.pop();
        if (!top) throw new Error(`inline: unbalanced </${close[1]}> at ${i}`);
        marks.push(top.value === undefined
          ? { type: top.type, from: top.from, to: text.length, _seq: top.seq }
          : { type: top.type, from: top.from, to: text.length, value: top.value, _seq: top.seq });
        i += close[0].length;
        continue;
      }
      const opener = OPENERS.find((o) => o.re.test(rest));
      if (opener) {
        const m = opener.re.exec(rest)!;
        stack.push({ type: opener.type, tag: opener.tag, from: text.length, value: opener.val?.(m), seq: openSeq++ });
        i += m[0].length;
        continue;
      }
      throw new Error(`inline: unrecognised tag near ${JSON.stringify(rest.slice(0, 40))}`);
    }
    const next = html.indexOf("<", i);
    const chunk = next === -1 ? html.slice(i) : html.slice(i, next);
    text += decodeEntities(chunk);
    i = next === -1 ? html.length : next;
  }
  if (stack.length) throw new Error(`inline: ${stack.length} unclosed mark(s)`);
  // canonical OPEN order: earlier position first; at a tie, the longer range (outer) first;
  // at an exact-range tie, the earlier-opened (outer) first.
  marks.sort((a, b) => a.from - b.from || b.to - a.to || a._seq - b._seq);
  return { text, marks: marks.map(({ _seq, ...m }) => m) };
};

const OPEN: Record<MarkType, (v: string) => string> = {
  gloss: (v) => `<span class="gloss" data-g="${encodeAttr(v)}">`,
  xrefgloss: (v) => `<span class="xref gloss" data-g="${encodeAttr(v)}">`,
  xref: () => `<span class="xref">`,
  cite: (v) => `<a class="cite" href="#${v}">`,
  booklink: (v) => `<a class="booklink" href="${v}">`,
  link: (v) => `<a href="${v}">`,
  emkind: () => `<em class="kind">`,
  em: () => `<em>`,
  fnref: () => `<sup class="fnref">`,
};
const CLOSE: Record<MarkType, string> = {
  gloss: "</span>", xrefgloss: "</span>", xref: "</span>", cite: "</a>", booklink: "</a>",
  link: "</a>", emkind: "</em>", em: "</em>", fnref: "</sup>",
};

// Re-emit inline HTML from plain text + marks. Marks nest (well-formed by construction); a
// stack closes innermost-first at each boundary and opens outer-first.
export const renderInline = (inline: Inline): string => {
  const { text, marks } = inline;
  // marks arrive in canonical open order (outer-first); preserve it — no re-sort.
  const opensAt = new Map<number, Mark[]>();
  for (const m of marks) (opensAt.get(m.from) ?? opensAt.set(m.from, []).get(m.from)!).push(m);
  const stack: Mark[] = [];
  let out = "";
  const closeEnding = (i: number) => { while (stack.length && stack[stack.length - 1]!.to === i) out += CLOSE[stack.pop()!.type]; };
  for (let i = 0; i <= text.length; i++) {
    closeEnding(i);
    for (const m of opensAt.get(i) ?? []) { out += OPEN[m.type](m.value ?? ""); stack.push(m); }
    if (i < text.length) out += encodeText(text[i]!);
  }
  return out;
};
