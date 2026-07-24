import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { decodeEntities } from "./html.ts";
import { extractInline } from "./inline.ts";
import { blocksToJson, type Block } from "./record.ts";

// Extract site/index.html into a homepage record (content) + a chrome template (design).
// The content/chrome split, decided (docs/sneakernet-collab lineage + the Phase-3 brief):
//   CONTENT (-> the record, agent import/html): h1, subtitle, dateline, abstract, every
//     paragraph (prose, quiet lines, captions, board copy, footnotes, references), h2 headings
//     (kind word + title; the NUMBER is derived), footer lines — all with their inline marks
//     (gloss slip text, cites, xrefs, emphasis, links, footnote refs).
//   CHROME (-> the template, renderer-owned): all CSS/JS, the section scaffolding, the figure
//     holders + their drawing JS, both tables, the status board, the two code listings, the
//     ornament. The CONTENTS block and the section NUMBERS are derived from the record's h2
//     blocks — extracted as holes, reproduced by render (this kills the renumbering cascade).
//
// Anything the record can't yet express cleanly is left in the chrome verbatim and named in the
// report: figure captions/numbers (generated inside the drawing JS), the two tables' and the
// board's structured cells, the listing interiors.

export const C_OPEN = String.fromCharCode(0xf700), C_CLOSE = String.fromCharCode(0xf701); // content-hole delimiters (private-use)
export const D_OPEN = String.fromCharCode(0xf702), D_CLOSE = String.fromCharCode(0xf703); // derivation-hole delimiters

export interface Extraction { readonly record: string; readonly chrome: string }

const roleOf = (attrs: string): string => {
  const m = /class="([^"]*)"/.exec(attrs);
  const cls = m?.[1] ?? "";
  for (const r of ["subtitle", "dateline", "quiet", "listingcap", "tablecap"]) if (cls.split(" ").includes(r)) return r;
  return "para";
};

export const extract = (html: string): Extraction => {
  const blocks: Block[] = [];
  // Holes reference a STABLE key stored on the block (a marker attr), not its array index --
  // so a later transaction that inserts blocks (e.g. board cards) can't shift the mapping.
  let holeKey = 0;
  const hole = (b: Block): string => {
    const k = holeKey++;
    blocks.push({ ...b, attrs: { ...b.attrs, holeKey: k } });
    return `${C_OPEN}${k}${C_CLOSE}`;
  };

  // Correlate the contents entries (in document = section order) so each h2 can carry its
  // section anchor + short title as content; the number is derived.
  const contents = [...html.matchAll(/<a href="#([^"]*)"><span class="cno">([^<]*)<\/span><span class="cti">([^<]*)<\/span><\/a>/g)]
    .map((m) => ({ sectionId: m[1]!, shortTitle: decodeEntities(m[3]!) }));
  let h2i = 0;

  let s = html;

  // 0 · the § 11 status board: each column's <p> cards become board-card blocks carrying their
  //     column as an attr; the cards region becomes a derivation hole. The <h3> headers + grid
  //     stay chrome. This makes the board record-driven — cards can be added, moved (delete +
  //     insert), and removed by transactions, and the renderer regroups by column.
  const COLKEYS = ["built", "inprogress", "next", "deferred"];
  let colIdx = 0;
  s = s.replace(/(<div class="col">\s*<h3>[^<]*<\/h3>)([\s\S]*?)(<\/div>)/g, (_m, head: string, cards: string, close: string) => {
    const key = COLKEYS[colIdx++] ?? `col${colIdx}`;
    for (const cm of cards.matchAll(/<p>(.*?)<\/p>/g))
      blocks.push({ role: "board-card", attrs: { column: key }, inline: extractInline(cm[1]!) });
    return `${head}${D_OPEN}board:${key}${D_CLOSE}${close}`;
  });

  // 1 · every paragraph's inner -> a content hole (the <p …> wrapper stays chrome)
  s = s.replace(/<p( [^>]*)?>(.*?)<\/p>/g, (_m, attrs: string | undefined, inner: string) =>
    `<p${attrs ?? ""}>${hole({ role: roleOf(attrs ?? ""), attrs: {}, inline: extractInline(inner) })}</p>`);

  // 2 · h1
  s = s.replace(/<h1>(.*?)<\/h1>/g, (_m, inner: string) =>
    `<h1>${hole({ role: "h1", attrs: {}, inline: extractInline(inner) })}</h1>`);

  // 3 · h2: number -> derivation hole; kind + title -> content hole; anchor + short title stored
  s = s.replace(/<h2>(?:<span class="hno">(.*?)<\/span>)?(.*?)<\/h2>/g, (_m, _hno: string, rest: string) => {
    const c = contents[h2i] ?? { sectionId: "", shortTitle: "" };
    const k = holeKey++;
    blocks.push({ role: "h2", attrs: { sectionId: c.sectionId, shortTitle: c.shortTitle, order: h2i, holeKey: k }, inline: extractInline(rest) });
    h2i++;
    return `<h2><span class="hno">${D_OPEN}hno:${k}${D_CLOSE}</span>${C_OPEN}${k}${C_CLOSE}</h2>`;
  });

  // 4 · the contents list -> a single derivation hole (rebuilt from the h2 blocks)
  s = s.replace(/(<div class="list">)([\s\S]*?)(<\/div>)/, (_m, open: string, _inner: string, close: string) =>
    `${open}${D_OPEN}contents${D_CLOSE}${close}`);

  // 5 · footer lines (split on <br>) -> content holes; the <br> scaffolding stays chrome
  s = s.replace(/(<footer>)([\s\S]*?)(<\/footer>)/, (_m, open: string, inner: string, close: string) => {
    // Preserve the source whitespace AROUND each line (the normalizer collapses it to one
    // space, so render must reproduce it) and hole out only the line's text.
    const filled = inner.split(/<br>/).map((line) => {
      const mm = /^(\s*)([\s\S]*?)(\s*)$/.exec(line)!;
      const [, lead, text, trail] = mm;
      return text ? `${lead}${hole({ role: "footer", attrs: {}, inline: extractInline(text!) })}${trail}` : line;
    }).join("<br>");
    return `${open}${filled}${close}`;
  });

  return { record: blocksToJson(blocks), chrome: s };
};

// CLI: `extract [<index.html>] [<record-dir>] [<chrome-out>]`
if (import.meta.url === `file://${process.argv[1]}`) {
  const [, , inArg, dirArg, chromeArg] = process.argv;
  const input = inArg ?? "../../site/index.html";
  const dir = dirArg ?? "../../site/homepage.zettel";
  const chromeOut = chromeArg ?? "chrome.html";
  const { record, chrome } = extract(readFileSync(input, "utf8"));
  mkdirSync(dirname(`${dir}/base.json`), { recursive: true });
  writeFileSync(`${dir}/base.json`, record);
  writeFileSync(chromeOut, chrome);
  console.error(`extract: wrote ${dir}/base.json + ${chromeOut}`);
}
