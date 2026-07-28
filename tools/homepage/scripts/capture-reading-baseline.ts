// One-shot baseline capture for ADR 019's legacy-fidelity gate (board row 10).
//
// Run this against the PRE-change implementation (git checkout the pre-ADR-019 commit's
// marks.ts / record.ts / mark-index.ts / marginalia first) so the fixture it writes is the
// truth the new code must match. A baseline recomputed from the new code is a tautology and
// proves nothing — that is the whole reason this is a separate script rather than an
// assertion the test computes for itself.
//
//   node --import tsx tools/homepage/scripts/capture-reading-baseline.ts <out.json>

import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { serialize } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { registerGlossIsland } from "@zettel/island-gloss";
import { loadDoc, type TxnFile } from "../../collab-proto/src/doc-dir.ts";
import { jsonToBlocks } from "../src/record.ts";

registerCommentIsland();
registerGlossIsland();

const HERE = dirname(fileURLToPath(import.meta.url));
const root = join(HERE, "..", "..", "..");
const dir = join(root, "site", "homepage.zettel");

const readAllTxns = (d: string): TxnFile[] => {
  const txnsDir = join(d, "txns");
  const out: TxnFile[] = [];
  const walk = (dd: string, prefix: string): void => {
    if (!existsSync(dd)) return;
    for (const e of readdirSync(dd, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(dd, e.name), rel);
      else if (e.name.endsWith(".json")) out.push({ name: rel, json: readFileSync(join(dd, e.name), "utf8") });
    }
  };
  walk(txnsDir, "");
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
};

const txns = readAllTxns(dir);
const doc = loadDoc(readFileSync(join(dir, "base.json"), "utf8"), txns);
const json = serialize(doc);
const blocks = jsonToBlocks(json);

const sha = (s: string): string => createHash("sha256").update(s).digest("hex").slice(0, 16);

const out = {
  // Replica identity, per docs/first-principles.md docket 012 — any claim about record state
  // must say WHICH replica it was measured on.
  replica: { txnFiles: txns.length, markOps: doc.markOps.length, digest: `sha256:${sha(json)}` },
  serializeDigest: `sha256:${sha(json)}`,
  // The full published reading: every block's role and inline marks. This is what must not move.
  blocks: blocks.map((b) => ({ role: b.role, text: b.inline.text, marks: b.inline.marks, deleted: b.deleted })),
};

const target = process.argv[2];
if (!target) throw new Error("usage: capture-reading-baseline.ts <out.json>");
writeFileSync(target, JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify(out.replica));
