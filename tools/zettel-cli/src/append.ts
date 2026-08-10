import { Client } from "../../collab-proto/src/client-core.ts";
import { readDir, withTxnMessage, writeTxn } from "./doc-io.ts";
import { appendPlacement } from "./structured-writes.ts";

// `zettel append <dir> <markdown>` — the CLI's prose write path (spec § G).
// Append-only at document end; markdown subset via Client.append; seat via
// requireAgent (caller-enforced by the dispatch layer). One txn per call.
export interface AppendOptions {
  readonly before?: string | null;
  readonly after?: string | null;
  readonly message?: string | null;
}

export const cmdAppend = (dir: string, markdown: string, seat: string, opts: AppendOptions = {}): void => {
  if (!markdown || !markdown.trim()) throw new Error("zettel append: empty markdown");
  const { baseJson, txns } = readDir(dir);
  const client = new Client(seat, baseJson, txns);
  const placement = appendPlacement(client.doc, opts.before ?? null, opts.after ?? null);
  const minted = placement.at === undefined
    ? client.append(markdown, Date.now())
    : client.appendAt(markdown, placement.at, placement.parent, Date.now());
  const file = withTxnMessage(minted, opts.message ?? null);
  writeTxn(dir, file);
  // Echo the seat: a seat you cannot see is a seat you cannot notice is wrong, and in an
  // append-only record noticing late is noticing too late.
  const placed = placement.target === null ? "" : ` ${opts.before !== null && opts.before !== undefined ? "before" : "after"} ${placement.target}`;
  console.log(`appended ${file.name} as ${seat}${placed}`);
};
