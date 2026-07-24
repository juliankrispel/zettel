import { renderInline, jsonToBlocks, type LiveBlock } from "./record.ts";
import { encodeText } from "./html.ts";
import { C_OPEN, C_CLOSE, D_OPEN, D_CLOSE } from "./extract.ts";

// The homepage projection: renderHomepage(record, chrome, opts) -> the full page. The chrome
// template carries content holes (filled from the record's blocks) and derivation holes (the
// section numbers + contents block, computed from the h2 blocks in document order — so the
// numbering never has to be stored, and can never fall out of sync).

export interface RenderOpts { readonly showDeleted?: boolean }

const reC = new RegExp(`${C_OPEN}(\\d+)${C_CLOSE}`, "g");
const reD = new RegExp(`${D_OPEN}([^${D_CLOSE}]*)${D_CLOSE}`, "g");

// A deleted block is rendered struck through, carrying its deleter's agent — the launch
// toggle's plumbing, not its polish.
const renderBlock = (b: LiveBlock, opts: RenderOpts): string => {
  const inner = renderInline(b.inline);
  if (b.deleted && opts.showDeleted) return `<del data-deleted-by="${encodeText(b.deleter ?? "unknown")}">${inner}</del>`;
  return inner;
};

export const renderHomepage = (record: string, chrome: string, opts: RenderOpts = {}): string => {
  const blocks = jsonToBlocks(record, opts.showDeleted === true);
  const byIndex = blocks; // extract preserved document order; hole ids index into it

  // derived numbering: number the h2 blocks 0,1,2,… in document order
  const h2s = blocks.filter((b) => b.role === "h2");
  const h2Number = new Map<number, number>(); // block index -> section number
  {
    let n = 0;
    blocks.forEach((b, i) => { if (b.role === "h2") h2Number.set(i, n++); });
  }

  const contentsHtml = (): string =>
    h2s.map((b, n) => {
      const sectionId = String(b.attrs["sectionId"] ?? "");
      const title = String(b.attrs["shortTitle"] ?? "");
      return `<a href="#${sectionId}"><span class="cno">${n}.</span><span class="cti">${encodeText(title)}</span></a>`;
    }).join("");

  let out = chrome.replace(reC, (_m, id: string) => {
    const b = byIndex[Number(id)];
    return b ? renderBlock(b, opts) : "";
  });
  // § 11 board: a column's cards are all board-card blocks with that column attr, in document
  // order. Regrouping here (not fixed holes) is what lets transactions add/move/remove cards.
  const boardColumn = (key: string): string => {
    const cards = blocks.filter((b) => b.role === "board-card" && String(b.attrs["column"] ?? "") === key);
    if (cards.length === 0) return "";
    return "\n" + cards.map((c) => `        <p>${renderBlock(c, opts)}</p>`).join("\n") + "\n      ";
  };

  out = out.replace(reD, (_m, spec: string) => {
    if (spec === "contents") return contentsHtml();
    if (spec.startsWith("hno:")) return `${h2Number.get(Number(spec.slice(4))) ?? 0}.`;
    if (spec.startsWith("board:")) return boardColumn(spec.slice(6));
    return "";
  });
  return out;
};
