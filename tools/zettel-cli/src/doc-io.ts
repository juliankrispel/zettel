import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import type { TxnFile } from "../../collab-proto/src/doc-dir.ts";

// Doc-directory I/O, extracted from index.ts so it can be unit-tested: index.ts runs a CLI
// dispatch at import time, so nothing defined there is safely importable from a test.

// ---- doc directory on disk -------------------------------------------------

export const readDir = (dir: string): { baseJson: string; txns: TxnFile[] } => {
  const basePath = join(dir, "base.json");
  if (!existsSync(basePath)) throw new Error(`zettel: no base.json in ${dir}`);
  const txnsDir = join(dir, "txns");
  const txns: TxnFile[] = [];
  const walk = (d: string, prefix: string): void => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(d, e.name), rel);
      else if (e.name.endsWith(".json")) txns.push({ name: rel, json: readFileSync(join(d, e.name), "utf8") });
    }
  };
  walk(txnsDir, "");
  return { baseJson: readFileSync(basePath, "utf8"), txns };
};

export const writeTxn = (dir: string, file: TxnFile): void => {
  const target = join(dir, "txns", file.name);
  mkdirSync(dirname(target), { recursive: true });
  try {
    writeFileSync(target, file.json, { flag: "wx" }); // wx => fail if it exists; atomic, unlike existsSync-then-write
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error(`zettel: txn ${file.name} already exists (append-only)`);
    throw err;
  }
};
