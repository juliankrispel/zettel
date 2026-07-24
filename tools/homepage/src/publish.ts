import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { serialize } from "@zettel/model";
import { loadDoc, type TxnFile } from "../../collab-proto/src/doc-dir.ts";
import { renderHomepage } from "./render.ts";
import { normalizeHtml } from "./html.ts";
import { registerCommentIsland } from "@zettel/island-comment";

// Publish the homepage: integrate the record directory (base + txns), render it through the
// chrome template, and write site/index.html. Golden-gated: if the record is the UNTOUCHED
// extraction (no txns) yet rendering it would not reproduce the current site/index.html, it
// refuses -- a broken projection must never silently overwrite the page. Once there are edits
// (txns), the output legitimately differs and publishing proceeds.

registerCommentIsland();

const readTxns = (dir: string): TxnFile[] => {
  const txnsDir = join(dir, "txns");
  const out: TxnFile[] = [];
  const walk = (d: string, prefix: string): void => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(d, e.name), rel);
      else if (e.name.endsWith(".json")) out.push({ name: rel, json: readFileSync(join(d, e.name), "utf8") });
    }
  };
  walk(txnsDir, "");
  return out;
};

export const publish = (recordDir: string, chromePath: string, indexPath: string): { wrote: boolean; reason?: string } => {
  const base = readFileSync(join(recordDir, "base.json"), "utf8");
  const chrome = readFileSync(chromePath, "utf8");
  const txns = readTxns(recordDir);
  const doc = loadDoc(base, txns);
  const out = renderHomepage(serialize(doc), chrome);

  if (txns.length === 0 && existsSync(indexPath)) {
    const current = readFileSync(indexPath, "utf8");
    if (normalizeHtml(out) !== normalizeHtml(current))
      return { wrote: false, reason: "untouched extraction does not reproduce the current index.html — refusing to overwrite (the golden gate is red)" };
  }
  writeFileSync(indexPath, out);
  return { wrote: true };
};

if (import.meta.url === `file://${process.argv[1]}`) {
  const HERE = dirname(fileURLToPath(import.meta.url));
  const root = join(HERE, "..", "..", "..");
  const res = publish(join(root, "site", "homepage.zettel"), join(HERE, "..", "chrome.html"), join(root, "site", "index.html"));
  if (res.wrote) console.error("publish-homepage: wrote site/index.html");
  else { console.error(`publish-homepage: REFUSED — ${res.reason}`); process.exit(1); }
}
