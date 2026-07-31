import { Client } from "../../collab-proto/src/client-core.ts";
import { readDir, writeTxn } from "./doc-io.ts";

// `zettel append <dir> <markdown>` — the CLI's prose write path (spec § G).
// Append-only at document end; markdown subset via Client.append; seat via
// requireAgent (caller-enforced by the dispatch layer). One txn per call.
export const cmdAppend = (dir: string, markdown: string, seat: string): void => {
  if (!markdown || !markdown.trim()) throw new Error("zettel append: empty markdown");
  const { baseJson, txns } = readDir(dir);
  const client = new Client(seat, baseJson, txns);
  const file = client.append(markdown, Date.now());
  writeTxn(dir, file);
  // Echo the seat: a seat you cannot see is a seat you cannot notice is wrong, and in an
  // append-only record noticing late is noticing too late.
  console.log(`appended ${file.name} as ${seat}`);
};
