// tools/zettel-cli/src/links-verb.ts
//
// The filesystem half of the links reading. Kept OUT of links.ts, which is bundled into the
// browser and must never reach a node: builtin.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { Doc } from "@zettel/model";
import { loadDoc as loadFromDir } from "../../collab-proto/src/doc-dir.ts";
import { readDir } from "./doc-io.ts";
import { linksIn, outcomeFor, type LinkOccurrence, type LinkSite } from "./links.ts";
import type { Shelf, Shelved } from "./shelf-names.ts";

export interface Sweep {
  outboundFor(shelved: Shelved): readonly LinkOccurrence[];
  /** How many records have actually been scanned. Instrumentation for gate 6 — counted, not remembered. */
  sweeps(): number;
}

/**
 * Per-record outbound links, cached by TRANSACTION COUNT.
 *
 * Records are append-only, so a count that has not moved means content that has not moved. The
 * count is read on every call and is cheap (a directory listing); the DOC LOAD and the scan are
 * what the cache exists to skip, so the count is checked BEFORE loading. In memory only: nothing
 * on disk, so there is no cache file to invalidate, corrupt, or gitignore — and reading never
 * writes.
 *
 * The I/O is injected so the gate can count sweeps. A test that asserted the ANSWER was stable
 * would pass whether or not the cache worked at all.
 */
export const createSweep = (io: {
  countTxns(path: string): number;
  loadDoc(path: string): Doc;
}): Sweep => {
  const cache = new Map<string, { readonly txns: number; readonly links: readonly LinkOccurrence[] }>();
  let sweeps = 0;
  return {
    outboundFor: (shelved) => {
      const txns = io.countTxns(shelved.path);
      const hit = cache.get(shelved.path);
      if (hit !== undefined && hit.txns === txns) return hit.links;
      sweeps++;
      const links = linksIn(io.loadDoc(shelved.path));
      cache.set(shelved.path, { txns, links });
      return links;
    },
    sweeps: () => sweeps,
  };
};

/**
 * `ENOENT` and `ENOTDIR` are the same fact under two codes: there is no `txns` directory at this
 * path, which is true and unremarkable for a freshly-born record. Anything else — `EACCES`, a
 * transient I/O error, a half-mounted volume — is a real failure, and READING IT AS ZERO WOULD BE
 * WORSE THAN THROWING: the count is the cache's key, so a zero that is actually "I couldn't tell"
 * caches as `{txns: 0, links: []}` and every later call reads the same failing zero, matches the
 * cached zero, and hits FOREVER — a record with real content permanently and silently reporting
 * no links. Absence refuses; it never substitutes. Narrow before reading `.code` because the
 * caught value is `unknown`, not `NodeJS.ErrnoException`, until proven otherwise.
 */
const isMissingDir = (err: unknown): boolean =>
  err instanceof Error && "code" in err && (err.code === "ENOENT" || err.code === "ENOTDIR");

/** The real filesystem. Separated from createSweep so the cache is testable without a disk. */
export const diskIo = {
  countTxns: (path: string): number => {
    try {
      return (readdirSync(join(path, "txns"), { recursive: true }) as string[])
        .filter((name) => name.endsWith(".json")).length;
    } catch (err) {
      if (isMissingDir(err)) return 0; // no txns directory yet — a freshly born record.
      throw err; // a real failure (EACCES, I/O, ...) — surface it, never read it as zero.
    }
  },
  loadDoc: (path: string): Doc => {
    const { baseJson, txns } = readDir(path);
    return loadFromDir(baseJson, txns);
  },
};

export interface Backlink {
  readonly from: Shelved;
  readonly site: LinkSite;
  readonly snippet: string;
}

/** Every occurrence, anywhere on the shelf, whose name resolves to `target`. */
export const backlinksTo = (shelf: Shelf, target: Shelved, sweep: Sweep): readonly Backlink[] => {
  const out: Backlink[] = [];
  for (const source of shelf.docs) {
    for (const link of sweep.outboundFor(source)) {
      const outcome = outcomeFor(shelf, link.name);
      // Only a RESOLVED link is a backlink. A dangling name points at nothing and an ambiguous
      // one points at several — neither is a citation of this record.
      if (outcome.kind !== "resolved" || outcome.doc.path !== target.path) continue;
      out.push({ from: source, site: link.site, snippet: link.snippet });
    }
  }
  return out;
};
