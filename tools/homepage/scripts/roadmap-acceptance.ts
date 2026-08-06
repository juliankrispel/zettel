// Acceptance walk for the containment read-repair: read the LIVE roadmap record (in the
// primary checkout — read-only, never written) with this branch's projection and report
// what the "Ordered roadmap overview" section now reads as.
//
// The defect: `zettel revise` against the ordered-list handle tombstoned marker
// julian-krispel:3888 without reparenting its six items, which then promoted to root as
// bare <li>s escaping the ul/ol width rule.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { loadDoc, type TxnFile } from "../../collab-proto/src/doc-dir.ts";
import { project, CONTAINMENT } from "@zettel/projection";
import type { ChildNode, ProjTree } from "@zettel/projection";

const dir = process.argv[2]!;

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
const doc = loadDoc(readFileSync(join(dir, "base.json"), "utf8"), txns, () => {}, () => {});

// Replica identity, per the house rule: never publish a claim about record state without it.
const digest = createHash("sha256")
  .update(txns.map((t) => `${t.name}\n${t.json}`).join("\n"))
  .digest("hex").slice(0, 16);
let positions = 0;
for (const r of doc.store.runs()) positions += r.kind === "text" ? r.text.length : 1;
console.log(`txns=${txns.length} · positions=${positions} · digest=sha256:${digest}`);

const canContain = (p: string, c: string) => (CONTAINMENT[p] ?? []).includes(c);
const violations = (tree: ProjTree): string[] => {
  const out: string[] = [];
  const walk = (parentType: string, nodes: readonly ChildNode[]) => {
    for (const n of nodes) {
      if (!canContain(parentType, n.blockType)) out.push(`${parentType} > ${n.blockType}`);
      walk(n.blockType, n.children);
    }
  };
  walk("root", tree.children);
  return out;
};

const textOf = (n: ChildNode): string =>
  n.kind === "shadow" ? "" : n.inline.map((i) => ("text" in i ? i.text : "")).join("");

const tree = project(doc);
const v = violations(tree);
console.log(`\nCONTAINMENT violations in the whole record: ${v.length === 0 ? "none" : v.join(", ")}`);

// Locate the overview section and print its shape.
const kids = tree.children;
const idx = kids.findIndex((n) => textOf(n).toLowerCase().includes("ordered roadmap overview"));
console.log(`\n"Ordered roadmap overview" at root index ${idx}`);
for (let i = idx; i < Math.min(idx + 4, kids.length); i++) {
  const n = kids[i]!;
  if (n.kind === "shadow") {
    console.log(`  [${i}] SHADOW <${n.blockType}>  (no record identity)  ${n.children.length} items`);
    for (const item of n.children) console.log(`         - ${item.blockType}: ${textOf(item).slice(0, 72)}`);
  } else {
    console.log(`  [${i}] ${n.blockType}: ${textOf(n).slice(0, 72)}`);
  }
}

const rootListItems = kids.filter((n) => n.blockType === "list-item").length;
console.log(`\nbare list-items left at root: ${rootListItems}`);
