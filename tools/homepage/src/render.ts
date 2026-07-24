import { renderInline, jsonToBlocks, type LiveBlock } from "./record.ts";
import { encodeText } from "./html.ts";
import { serializePositionId } from "@zettel/model";
import { C_OPEN, C_CLOSE, D_OPEN, D_CLOSE } from "./extract.ts";

// The homepage projection: renderHomepage(record, chrome, opts) -> the full page. The chrome
// template carries content holes (filled from the record's blocks) and derivation holes (the
// section numbers + contents block, computed from the h2 blocks in document order — so the
// numbering never has to be stored, and can never fall out of sync).

export interface RenderOpts {
  readonly showDeleted?: boolean;
  // Addressability (the collaboration surface): wrap each content-hole's content in a
  // <span data-pos="<block handle>"> so the browser can map a DOM range back to record
  // offsets. OFF by default — the publish/node path is byte-identical to today's.
  readonly addressable?: boolean;
}

const reC = new RegExp(`${C_OPEN}(\\d+)${C_CLOSE}`, "g");
const reD = new RegExp(`${D_OPEN}([^${D_CLOSE}]*)${D_CLOSE}`, "g");

// A deleted block is rendered struck through, carrying its deleter's agent — the launch
// toggle's plumbing, not its polish. When `addressable`, the content is wrapped in a
// data-pos span carrying the block's ADR-014 handle (its marker id).
const renderBlock = (b: LiveBlock, opts: RenderOpts): string => {
  let inner = renderInline(b.inline);
  if (b.deleted && opts.showDeleted) inner = `<del data-deleted-by="${encodeText(b.deleter ?? "unknown")}">${inner}</del>`;
  if (opts.addressable) inner = `<span data-pos="${serializePositionId(b.marker)}">${inner}</span>`;
  return inner;
};

export const renderHomepage = (record: string, chrome: string, opts: RenderOpts = {}): string => {
  const blocks = jsonToBlocks(record, opts.showDeleted === true);
  // holes resolve by STABLE holeKey (a marker attr), so inserting blocks never misaligns them
  const byKey = new Map<number, (typeof blocks)[number]>();
  for (const b of blocks) { const k = b.attrs["holeKey"]; if (typeof k === "number") byKey.set(k, b); }

  // derived numbering: number the h2 blocks 0,1,2,… in document order; map each h2's holeKey
  const h2s = blocks.filter((b) => b.role === "h2");
  const h2Number = new Map<number, number>(); // h2 holeKey -> section number
  h2s.forEach((b, n) => { const k = b.attrs["holeKey"]; if (typeof k === "number") h2Number.set(k, n); });

  const contentsHtml = (): string =>
    h2s.map((b, n) => {
      const sectionId = String(b.attrs["sectionId"] ?? "");
      const title = String(b.attrs["shortTitle"] ?? "");
      return `<a href="#${sectionId}"><span class="cno">${n}.</span><span class="cti">${encodeText(title)}</span></a>`;
    }).join("");

  let out = chrome.replace(reC, (_m, id: string) => {
    const b = byKey.get(Number(id));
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
