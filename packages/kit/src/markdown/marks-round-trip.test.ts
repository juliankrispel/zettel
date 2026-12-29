// What `toMarkdown` writes reads back with the same marks on every character, however the marks
// were applied: crossing, splitting, nesting, in any order. Documents are built through the real
// path (builders and `addMark`), written with `toMarkdown` and read with `parse`. Seeded, so every
// run asks the same questions.
import { test, expect } from "vitest";
import { addMark, applyOp, attributesAt, createSchema, defineMark, doc, marker, pid, text, type Doc } from "@zettel/model";
import { kitDefinitions } from "@zettel/test-islands";
import { fromDoc, markdownWriter, toMarkdown } from "./from-doc.js";
import { parseMarkdown as parse } from "./parse.js";
import type { Inline } from "./blocks.js";

const kbdDef = defineMark("kbd", { expands: false });
const tagDef = defineMark("tag", { expands: true, value: "string" });
const schema = createSchema({ name: "marks", version: 1, textBlock: "paragraph", use: [kitDefinitions, kbdDef, tagDef] });
const writers = [markdownWriter(kbdDef, () => ["<kbd>", "</kbd>"]), markdownWriter(tagDef, (v) => [`{${v}}`, "{/}"])];
const HOST_DELIMITERS = ["<kbd>", "</kbd>", "{t}", "{/}"];

// mulberry32: a tiny seeded PRNG.
const prng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const BUILT_IN = ["bold", "italic", "underline", "strikethrough", "link", "code"] as const;
const FLANKED = ["bold", "italic", "strikethrough"];
type Mark = readonly [from: number, to: number, name: string, value: string | true];

// One paragraph of 1-12 characters from "ab *_" with no space at either end (a paragraph line is
// trimmed on read, whatever its marks), 1-5 built-in marks over random ranges in random order, and
// 1-2 host marks for the second property. A bold, italic or strikethrough range is drawn with no
// space at either end, as round-trip.test.ts draws its leaves: such a mark has no spelling at all
// (a closing `**` after a space is not a closer, in CommonMark as here), and with ranges drawn
// freely that alone is 15% of cases, crossing or not.
const generate = (seed: number, n: number) => {
  const rnd = prng(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  return Array.from({ length: n }, () => {
    let body = "";
    while (body.length === 0 || body.trim() !== body) body = Array.from({ length: int(1, 12) }, () => "ab *_"[int(0, 4)]).join("");
    const range = (name: string): [number, number] => {
      for (;;) {
        let a = int(0, body.length - 1), b = int(a + 1, body.length);
        if (FLANKED.includes(name)) { while (body[a] === " ") a++; while (b > a && body[b - 1] === " ") b--; }
        if (a < b) return [a, b];
      }
    };
    const marks = Array.from({ length: int(1, 5) }, (): Mark => {
      const name = BUILT_IN[int(0, BUILT_IN.length - 1)]!;
      return [...range(name), name, name === "link" ? "uv"[int(0, 1)]! : true];
    });
    const hosts = Array.from({ length: int(1, 2) }, (): Mark => (int(0, 1) ? [...range("kbd"), "kbd", true] : [...range("tag"), "tag", "t"]));
    return { body, marks, hosts };
  });
};
const CASES = generate(20261203, 4000);
const build = (body: string, marks: readonly Mark[]): Doc => {
  let d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), body));
  marks.forEach(([from, to, name, value], i) => { d = applyOp(d, addMark(d, from + 1, to + 1, name, pid("m", i), value, undefined, schema)); });
  return d;
};
const write = (d: Doc) => toMarkdown(d, { schema, writers });

// The text, and the built-in marks on each character as sorted "type=value" strings: of the
// document (as `attributesAt` resolves it), and of what `parse` reads back.
const inDoc = (d: Doc, body: string) => ({
  text: body,
  marks: Array.from(body, (_, i) => {
    const attrs = attributesAt(d, i + 1);
    return BUILT_IN.flatMap((m) => (attrs[m] === undefined ? [] : [`${m}=${String(attrs[m])}`])).sort().join(" ");
  }),
});
const read = (md: string) => {
  const blocks = parse(md);
  const inline = blocks.length === 1 && blocks[0]!.kind === "paragraph" ? blocks[0]!.inline : { text: `<${blocks.length} blocks>`, spans: [] };
  return {
    text: inline.text,
    marks: Array.from(inline.text, (_, i) =>
      [...new Set(inline.spans.filter((s) => s.from <= i && i < s.to).map((s) => `${s.type}=${s.value ?? true}`))].sort().join(" ")),
  };
};

// The spans `serialize` is handed for the paragraph.
const spansOf = (d: Doc): Inline => {
  const b = fromDoc(d, undefined, schema, writers)[0];
  return b?.kind === "paragraph" ? b.inline : { text: "", spans: [] };
};

// EXCLUSION 1. A bold, italic or strikethrough span that starts or ends on a space has no spelling:
// its opener is not followed by, or its closer not preceded by, a non-space. The generator draws no
// such mark, so these are pieces of a span `nest` cut beside a space. Cutting the other of the two
// crossing spans instead would sometimes avoid it; `nest` does not try.
const emphasisOnSpace = ({ text: t, spans }: Inline) =>
  spans.some((s) => FLANKED.includes(s.type) && (t[s.from] === " " || t[s.to - 1] === " "));

// EXCLUSION 2. An italic that must be spelled `*` (serialize's italicDelim: a letter or digit beside
// it, so `_` would read as intra-word) meeting or overlapping a bold span. Serialize
// has one bold spelling, `**`: where they meet it writes a `***` run, which `parse` reads only as
// bold and italic opening or closing together, and inside a `*` italic a `**` lends `parse` a `*`
// closer. round-trip.test.ts excludes the same family (CROSS_EMPHASIS_ADJACENT). A `__` bold would
// spell it; serialize does not choose one.
const starItalicMeetsBold = ({ text: t, spans }: Inline) => spans.some((i) => {
  if (i.type !== "italic") return false;
  const letter = (at: number, edge: "to" | "from") => !spans.some((s) => s !== i && s[edge] === (edge === "to" ? i.from : i.to)) && /[A-Za-z0-9]/.test(t[at] ?? "");
  return (letter(i.from - 1, "to") || letter(i.to, "from"))
    && spans.some((b) => b.type === "bold" && b.from <= i.to && i.from <= b.to);
});

test("the generator builds crossing marks, marks inside code, and all six types", () => {
  const all = CASES.map((c) => c.marks);
  expect(new Set(all.flat().map((m) => m[2]))).toEqual(new Set(BUILT_IN));
  const crossing = all.filter((ms) => ms.some((a) => ms.some((b) => a[0] < b[0] && b[0] < a[1] && a[1] < b[1])));
  expect(crossing.length).toBeGreaterThan(800);
  expect(all.filter((ms) => ms.some((c) => c[2] === "code" && ms.some((m) => m !== c && c[0] < m[0] && m[1] < c[1]))).length).toBeGreaterThan(100);
});

test("every generated paragraph reads back with the same text and the same marks on every character, outside two counted exclusions", () => {
  const excluded = { emphasisOnSpace: 0, starItalicMeetsBold: 0 };
  const failures: string[] = [];
  for (const c of CASES) {
    const d = build(c.body, c.marks);
    const md = write(d);
    if (JSON.stringify(read(md)) === JSON.stringify(inDoc(d, c.body))) continue;
    const spans = spansOf(d);
    if (emphasisOnSpace(spans)) excluded.emphasisOnSpace++;
    else if (starItalicMeetsBold(spans)) excluded.starItalicMeetsBold++;
    else failures.push(`${JSON.stringify(c.body)} ${JSON.stringify(c.marks)} -> ${JSON.stringify(md)}`);
  }
  expect(failures).toEqual([]);
  // The exclusions cannot swallow the property: together under 4% of cases.
  expect(excluded.emphasisOnSpace + excluded.starItalicMeetsBold).toBeLessThan(160);
});

// EXCLUSION (second property). Stripping a delimiter changes what serialize read beside it, so the
// stripped text is not what serialize checked: an italic span with a host span's edge beside it
// (italicDelim reads the delimiter as its neighbour and may choose `_`; stripped, a letter stands
// there), or a host edge in the first two characters (escapeBlockStart reads the line as written;
// stripped, a `* ` may start it and read as a list item).
const strippingChangesContext = ({ spans }: Inline) => spans.some((h) => h.type === "host"
  && (h.from <= 1 || spans.some((i) => i.type === "italic" && [h.from, h.to].some((e) => e === i.from || e === i.to))));

test("host marks do not change how the built-in marks read back: with their delimiters stripped, the same as without them", () => {
  let excluded = 0;
  const failures: string[] = [];
  for (const c of CASES) {
    const plain = write(build(c.body, c.marks));
    const hosted = build(c.body, [...c.marks, ...c.hosts]);
    const md = write(hosted);
    if (JSON.stringify(read(HOST_DELIMITERS.reduce((s, h) => s.split(h).join(""), md))) === JSON.stringify(read(plain))) continue;
    if (strippingChangesContext(spansOf(hosted))) excluded++;
    else failures.push(`${JSON.stringify(plain)} vs ${JSON.stringify(md)}`);
  }
  expect(failures).toEqual([]);
  expect(excluded).toBeLessThan(120);
});

test("pinned: crossing and splitting marks, now one span per mark and nested", () => {
  const pins: readonly (readonly [string, readonly Mark[], string])[] = [
    ["abcdef", [[0, 6, "bold", true], [2, 4, "italic", true]], "**ab*cd*ef**\n"],
    ["a cd e", [[0, 6, "bold", true], [2, 4, "code", true]], "**a `cd` e**\n"],
    ["press Enter now", [[0, 15, "bold", true], [0, 15, "italic", true], [6, 11, "kbd", true]], "**_press <kbd>Enter</kbd> now_**\n"],
    ["babad", [[1, 5, "link", "v"], [0, 2, "bold", true]], "**b**[**a**bad](v)\n"],
    ["babad", [[0, 2, "bold", true], [1, 5, "link", "v"]], "**b**[**a**bad](v)\n"],
  ];
  for (const [body, marks, md] of pins) {
    const d = build(body, marks);
    expect(write(d)).toBe(md);
    const host = marks.find((m) => m[2] === "kbd");
    expect(read(md.replace("<kbd>", "").replace("</kbd>", ""))).toEqual(inDoc(build(body, marks.filter((m) => m !== host)), body));
  }
  // Bold over all with italic on the first letter: serialize switches bold to `__` so `*` italic
  // does not collide into `***`, and the output round-trips back to the exact marks.
  const d = build("abc", [[0, 3, "bold", true], [0, 1, "italic", true]]);
  expect(write(d)).toBe("__*a*bc__\n");
  expect(read(write(d))).toEqual(inDoc(d, "abc"));
});
