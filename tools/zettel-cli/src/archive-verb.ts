import { existsSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { Client } from "@zettel/collaboration";
import { archivesIn } from "./archive.ts";
import { readDir, withTxnMessage, writeTxn } from "./doc-io.ts";
import { cmdInit } from "./init.ts";
import { readRootsChecked } from "./roots.ts";
import { defaultHeldRoot } from "./custody.ts";
import { shelfFor, resolve, refusalFor } from "./shelf.ts";

export const cmdArchive = (
  query: string,
  archived: boolean,
  requireSeat: (dir: string) => string,
  message: string | null = null,
): void => {
  const verb = archived ? "archive" : "unarchive";
  const read = readRootsChecked();
  if (read.kind === "unreadable") throw new Error(read.reason);
  const held = defaultHeldRoot();
  const roots = [...read.roots, ...(existsSync(held) ? [realpathSync(held)] : [])];
  const shelf = shelfFor(roots);
  const found = resolve(shelf, existsSync(query) ? realpathSync(query) : query);
  if (found.kind !== "one") throw new Error(`${verb}: ${refusalFor({ ...found, query })}`);
  const root = roots.filter((root) => found.doc.path.startsWith(root.endsWith(sep) ? root : root + sep))
    .sort((a, b) => b.length - a.length)[0];
  if (root === undefined) throw new Error(`${verb}: no shelf root for ${JSON.stringify(query)}.`);
  const dir = join(root, "shelf.zettel");
  const record = relative(root, found.doc.path);
  const seat = requireSeat(dir);
  if (!existsSync(join(dir, "base.json"))) {
    if (!archived) {
      console.log(`unarchive: ${JSON.stringify(found.doc.name)} is already unarchived.`);
      return;
    }
    cmdInit(dir, seat);
  }
  const { baseJson, txns } = readDir(dir);
  const client = new Client(seat, baseJson, txns);
  const current = archivesIn(client.doc).find((claim) => claim.record === record);
  if ((current?.archived ?? false) === archived) {
    console.log(`${verb}: ${JSON.stringify(found.doc.name)} is already ${archived ? "archived" : "unarchived"}.`);
    return;
  }
  const time = Date.now();
  // Escape brackets so even an unusual filename cannot become a group member via [[...]].
  const claim = JSON.stringify({ record, archived, at: new Date(time).toISOString() }).replaceAll("[", "\\u005b");
  const file = withTxnMessage(client.appendBlocks([
    { kind: "code", spans: [], text: `shelf-archive ${claim}` },
  ], undefined, undefined, verb, time), message);
  writeTxn(dir, file);
  console.log(`${archived ? "archived" : "unarchived"} ${JSON.stringify(found.doc.name)} as ${seat}  txn=${file.name}`);
};
