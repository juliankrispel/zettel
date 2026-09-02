// tools/zettel-cli/src/links-verb.ts
//
// The filesystem half of the links reading. Kept OUT of links.ts, which is bundled into the
// browser and must never reach a node: builtin.
import { readdirSync, realpathSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";
import type { Doc } from "@zettel/model";
import { defaultKeysRoot } from "./keystore.ts";
import { readRecord } from "./read-record.ts";
import { linksIn, outcomeFor, type LinkOccurrence, type LinkSite } from "./links.ts";
import type { Shelf, Shelved } from "./shelf-names.ts";
import { shelfFor } from "./shelf.ts";
import { readRoots } from "./roots.ts";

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
  /** Named `docAt`, not `loadDoc`: `read-record.test.ts`'s structural gate forbids the word
   *  `loadDoc(` anywhere in `src/` but the one reader, and an injected member that shadows the
   *  banned name is exactly the kind of second door that gate exists to keep closed. */
  docAt(path: string): Doc;
}): Sweep => {
  const cache = new Map<string, { readonly txns: number; readonly links: readonly LinkOccurrence[] }>();
  let sweeps = 0;
  return {
    outboundFor: (shelved) => {
      const txns = io.countTxns(shelved.path);
      const hit = cache.get(shelved.path);
      if (hit !== undefined && hit.txns === txns) return hit.links;
      sweeps++;
      const links = linksIn(io.docAt(shelved.path));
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
  docAt: (path: string): Doc => readRecord(path, { keysRoot: defaultKeysRoot() }).doc,
};

export interface Backlink {
  readonly from: Shelved;
  readonly site: LinkSite;
  readonly snippet: string;
}

/**
 * Every occurrence, anywhere on the shelf, whose name resolves to `target`.
 *
 * SYNCHRONOUS, WHICH IS RIGHT HERE AND WRONG IN A SERVER. A cold sweep loads and replays every
 * record on the shelf: measured on this repository's own shelf (20 records) it is 9.1 SECONDS,
 * 4.5s of which is one record — and none of that time is I/O it could await, it is CRDT replay
 * burning a core. `zettel links` owns its process and has nothing else to serve, so blocking
 * blocks only the person who asked. A process holding other people's seats must never call this
 * on its own thread; `links-sweeper.ts` is the door that keeps that structural rather than
 * remembered.
 */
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

/**
 * The links reading: outbound and inbound, in one verb.
 *
 * `--json` is the agent surface, and it is the point — an agent asked to revise a claim reads
 * its backlinks first and discovers who cites the thing it is about to change. One object per
 * line, matching `find`'s shape.
 */
export const cmdLinks = (dir: string, json: boolean): void => {
  // Realpathed, not merely resolved: `shelf.ts` stores every discovered document's path
  // realpathed (roots.ts does the same for a configured root), so a lexically-resolved `dir`
  // that reaches the same record through a symlink (macOS's tmpdir is one — /var -> /private/var)
  // would never match `self` below, and `zettel links` would wrongly report the record as off
  // the shelf.
  //
  // But `realpathSync` throws a raw ENOENT/lstat error for a path that does not exist AT ALL,
  // before this verb gets any chance to explain why — every sibling verb instead reaches
  // `readDir`'s `existsSync` check and gets the CLI's normal "no base.json in <dir>" refusal
  // (with its `suffixHint`). So on that ONE failure (reusing `isMissingDir`, same narrowing
  // `countTxns` uses above), fall through to `dir` UNRESOLVED — exactly the string `find` passes
  // to `readDir` via `clientFor` — so `self` correctly comes back undefined and the outbound
  // branch below reaches `diskIo.docAt`, which throws that same friendly refusal with the same
  // path the caller typed. Any other realpath failure (EACCES, a half-mounted volume, ...) is
  // real and must still surface.
  let target: string;
  try {
    target = realpathSync(resolvePath(dir));
  } catch (err) {
    if (isMissingDir(err)) target = dir;
    else throw err;
  }
  const shelf = shelfFor(readRoots());
  const self = shelf.docs.find((doc) => doc.path === target);
  const sweep = createSweep(diskIo);

  // The record's own outbound links come from the record itself, whether or not the shelf can
  // see it — `zettel links` on a record outside the configured roots still reads its own links.
  const outbound = self === undefined
    ? linksIn(diskIo.docAt(target))
    : sweep.outboundFor(self);

  const rows: string[] = [];
  for (const link of outbound) {
    const outcome = outcomeFor(shelf, link.name);
    if (json) {
      rows.push(JSON.stringify({
        direction: "outbound",
        name: link.name,
        outcome: outcome.kind,
        handle: link.site.handle,
        snippet: link.snippet,
        ...(outcome.kind === "ambiguous" ? { candidates: outcome.candidates.map((c) => c.name) } : {}),
      }));
    } else {
      rows.push(`${outcome.kind}\t${link.name}\t${link.site.handle}\t${link.snippet}`);
    }
  }

  // Inbound needs this record to be ON the shelf: "what links here" is a question about the
  // corpus, and a record the shelf cannot see is not in anyone's corpus. Say so rather than
  // printing an empty section that reads like "nothing links here" — in EITHER mode. A `--json`
  // consumer that only ever sees zero inbound rows cannot tell "off your shelf, so inbound is
  // unknown" from "on your shelf and genuinely has none" apart, and for an off-shelf record with
  // no outbound links either this used to mean `zettel links x.zettel --json` exited 0 with
  // completely empty stdout — an empty answer standing in for "I could not tell", the exact
  // substitution `isMissingDir`'s comment above refuses. `unknown: true` on an `inbound` row is
  // the marker: no `record` field, because there is none to report, but a row a script can match
  // on (`r.direction === "inbound" && r.unknown`) rather than an absence it has to interpret.
  if (self === undefined) {
    if (json) {
      rows.push(JSON.stringify({
        direction: "inbound",
        unknown: true,
        reason: "this record is not under your configured roots, so inbound links cannot be read",
      }));
    } else {
      rows.push(`\n(this record is not under your configured roots, so inbound links cannot be read — 'zettel roots add' to include it)`);
    }
  } else {
    for (const back of backlinksTo(shelf, self, sweep)) {
      if (back.from.path === self.path && back.site.kind === "block") continue; // a record citing itself is not news
      rows.push(json
        ? JSON.stringify({ direction: "inbound", record: back.from.name, handle: back.site.handle, snippet: back.snippet })
        : `inbound\t${back.from.name}\t${back.site.handle}\t${back.snippet}`);
    }
  }

  console.log(rows.join("\n"));
};
