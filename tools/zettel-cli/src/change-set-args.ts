// `--changes alex.12-19` NAMES A WRITE, spelled the way the record spells it: the txn filename,
// with or without its `.json`.
//
// NOT `--since`. That word is taken twice already, and both meanings are cursors rather than sets:
// `read --since <seq>` is a causal before/after reading across a Lamport watermark (since.ts), and
// `zettel_wait`'s `since` is an opaque resume cursor (mcp-wait.ts). A cursor answers "what moved
// after this point"; this answers "what did THESE WRITES do". The two compose in the obvious
// direction -- a cursor yields the set of files that moved, and that set is a `--changes` argument.
import { writeRangeOfName } from "@zettel/collaboration";
import type { ChangeSet, WriteRange } from "@zettel/projection";

/**
 * Turn the names a reader typed into the change set a reading takes.
 *
 * An unknown name REFUSES rather than contributing nothing: in the output, a write that does not
 * exist is indistinguishable from a write that changed nothing, so a typo would read as "nothing
 * happened" — the one answer a diff reading must never give by accident.
 */
export const changeSetFromNames = (
  names: readonly string[], txns: readonly { readonly name: string }[],
): ChangeSet => {
  const known = new Set(txns.map((t) => t.name.replace(/\.json$/, "")));
  const writes: WriteRange[] = [];
  for (const raw of names) {
    const name = raw.replace(/\.json$/, "");
    if (!known.has(name)) {
      throw new Error(
        `read --changes: this record has no write named ${JSON.stringify(name)}. ` +
        `Writes are named <seat>.<counter-range>, exactly as the record's txn files are named.`,
      );
    }
    // The LAST dot, not the first: a seat is namespaced (`cc/perf`, `advisor/claude`), and only
    // the range token is guaranteed dot-free.
    // ONE PARSER, in @zettel/collaboration beside the range helpers: the browser's change walk
    // reads the same names to build the same sets, and two readings of one filename would make
    // "what did these writes do" mean something different at each door.
    const write = writeRangeOfName(name);
    if (write === null) {
      throw new Error(
        `read --changes: ${JSON.stringify(name)} is not a write's name. ` +
        "Writes are named <seat>.<counter-range>, exactly as the record's txn files are named.",
      );
    }
    writes.push(write);
  }
  return { writes };
};
