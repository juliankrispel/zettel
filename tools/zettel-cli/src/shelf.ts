import { existsSync, readdirSync, realpathSync } from "node:fs";
import { basename, join, sep } from "node:path";

// WHAT DO YOU CALL A DOCUMENT? — the naming half of one-window-many-documents.
//
// Today a document is addressed by its absolute path, shipped through a query parameter, and the
// URL is an apology:
//
//   http://127.0.0.1:5174/?butler=http%3A%2F%2F127.0.0.1%3A4321&doc=%2FUsers%2F...%2Fmargin.zettel
//
// One server serving many documents needs each of them at a path a person can type, so it needs a
// NAME. Two properties decide the whole design, and they pull against each other:
//
//   1. Short, because it is typed and read.
//   2. Still, because a URL that means a different document tomorrow is worse than a long one.
//
// Names are COMPUTED FROM THE ROOTS, never stored. There is no registry, so there is nothing to
// migrate, nothing to garbage-collect, and nothing that can disagree with the disk. The cost is
// the one thing this module must be honest about: adding a root can lengthen an existing name,
// because the set it had to be unique within just grew. That is the only way a short name moves,
// and it is deliberate — deriving names from the roots rather than from whatever happens to be
// open is exactly what makes `margin` mean one document all day instead of one document until you
// open another called margin.

/** A document the shelf can see, and everything it answers to. */
export interface Shelved {
  /** Absolute realpath of the `*.zettel` directory. */
  readonly path: string;
  /** The shortest candidate no other document on this shelf answers to. */
  readonly name: string;
  /** Every string that resolves to this document, shortest first. */
  readonly candidates: readonly string[];
}

/**
 * Every string a path answers to, shortest first: the suffixes of its own segments with
 * `.zettel` stripped, ending with the absolute path itself.
 *
 * The absolute form is the terminator, and it has to carry its leading slash to be one. Without
 * it, `/a/margin.zettel` and `/b/a/margin.zettel` both end at `a/margin` — the shorter document
 * would run out of candidates with every one of them shared, and would have no name at all.
 * With it, the last candidate is the path, and distinct paths are distinct strings.
 */
export const candidatesFor = (path: string): readonly string[] => {
  const segments = path.split(sep).filter((segment) => segment !== "");
  if (segments.length === 0) return [];
  segments[segments.length - 1] = basename(segments[segments.length - 1]!, ".zettel");
  const out: string[] = [];
  for (let from = segments.length - 1; from >= 0; from--) out.push(segments.slice(from).join("/"));
  out.push(`/${segments.join("/")}`);
  return out;
};

/** A shelf: the documents, and the index from every string they answer to. */
export interface Shelf {
  readonly docs: readonly Shelved[];
  readonly byCandidate: ReadonlyMap<string, readonly Shelved[]>;
}

/**
 * Name a set of documents against each other.
 *
 * Deduplicates by path first, and that is load-bearing rather than tidy: overlapping roots
 * (`~` and `~/notes`) discover the same directory twice, and a document that collides with
 * ITSELF would be unique at no candidate but its absolute path — every name in the shelf would
 * silently grow to a full path the moment someone added a root above an existing one.
 */
export const shelve = (paths: readonly string[]): Shelf => {
  const staged = [...new Set(paths)].sort().map((path) => ({ path, candidates: candidatesFor(path) }));

  // Count every candidate across the WHOLE set before naming anything. Naming as we go would
  // name the first document against a shelf that does not yet contain the second.
  const shared = new Map<string, number>();
  for (const doc of staged) {
    for (const candidate of doc.candidates) shared.set(candidate, (shared.get(candidate) ?? 0) + 1);
  }

  const docs: Shelved[] = staged.map((doc) => ({
    path: doc.path,
    candidates: doc.candidates,
    // The absolute candidate is unique by construction, so the find never falls off the end.
    name: doc.candidates.find((candidate) => shared.get(candidate) === 1) ?? doc.path,
  }));
  docs.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const byCandidate = new Map<string, Shelved[]>();
  for (const doc of docs) {
    for (const candidate of doc.candidates) {
      const bucket = byCandidate.get(candidate);
      if (bucket === undefined) byCandidate.set(candidate, [doc]);
      else bucket.push(doc);
    }
  }
  return { docs, byCandidate };
};

export type Resolution =
  | { readonly kind: "one"; readonly doc: Shelved }
  | { readonly kind: "ambiguous"; readonly query: string; readonly candidates: readonly Shelved[] }
  | { readonly kind: "unknown"; readonly query: string };

/**
 * A query is anything the document answers to: its name, any longer suffix, or its full path —
 * with or without the `.zettel` suffix and a trailing slash, because both are what you get from
 * tab completion.
 *
 * Ambiguity REFUSES. It does not pick the first, the newest, or the nearest to the cwd: a name
 * that resolves to different documents depending on where you were standing is precisely the
 * instability this whole scheme exists to avoid, and a wrong guess here writes into the wrong
 * record.
 */
export const resolve = (shelf: Shelf, query: string): Resolution => {
  const trimmed = query.replace(/\/+$/u, "");
  const normalized = trimmed.endsWith(".zettel") ? trimmed.slice(0, -".zettel".length) : trimmed;
  // Absence refuses; it never substitutes. `?? []` here would read the same and would be the
  // shape of the bug this codebase has already paid for once -- a missing thing quietly becoming
  // an empty thing that the next line treats as an answer.
  const found = shelf.byCandidate.get(normalized);
  if (found === undefined || found.length === 0) return { kind: "unknown", query };
  if (found.length === 1) return { kind: "one", doc: found[0]! };
  return { kind: "ambiguous", query, candidates: found };
};

/** The refusal text, so the CLI and the server say the same thing. */
export const refusalFor = (resolution: Resolution): string | null => {
  if (resolution.kind === "one") return null;
  if (resolution.kind === "unknown") {
    return `no document named ${JSON.stringify(resolution.query)} in your roots.`;
  }
  const named = resolution.candidates.map((doc) => `  ${doc.name}  (${doc.path})`).join("\n");
  return `${JSON.stringify(resolution.query)} names ${resolution.candidates.length} documents:\n${named}\n` +
    "Use one of the longer names above.";
};

// ---------------------------------------------------------------------------------------------
// Finding them on disk.

/** A directory is a record when it is named `*.zettel` and holds a `base.json`. */
const RECORD_SUFFIX = ".zettel";

/**
 * Pruned like `node_modules`, and for the same reason: these hold COPIES, not documents.
 *
 * Measured on this repo 2026-08-13 — 335 `*.zettel` directories, of which 321 were copies living
 * under `.worktrees/`, `.claude/`, and `.cursor/`. Fourteen documents, 321 duplicates of them.
 * A shelf that listed all 335 would be unusable, and every one of those copies would collide with
 * the real document and lengthen its name.
 *
 * Any dot-directory, rather than a list of the three we happen to have: the tools that make these
 * copies keep inventing new hiding places, and every one of them so far has hidden. An explicitly
 * configured root is exempt — the prune applies to what is found BELOW a root, so `zettel roots
 * add ~/.notes` still works.
 */
const prunes = (name: string): boolean => name.startsWith(".") || name === "node_modules";

export interface Scan {
  /** Absolute realpaths of every record found, deduplicated. */
  readonly docs: readonly string[];
  /** `*.zettel` directories with no `base.json`. Named, not swallowed. */
  readonly malformed: readonly string[];
}

/**
 * Walk the roots.
 *
 * COST, measured 2026-08-13 on this machine: a chosen root is 10ms (this repo — 14 documents out
 * of 335 `*.zettel` directories, the other 321 pruned as copies). `$HOME` is 30 SECONDS, even with
 * the prune. That is the number that decides the shelf is built from roots you name rather than
 * from wherever you happen to be: "worked out from disk each time, nothing stored" is free at 10ms
 * and impossible at 30s, so `zettel roots add` has to stay a deliberate act and must never quietly
 * default to the home directory.
 *
 * A root that does not exist THROWS, while an unreadable directory found underneath one is
 * skipped. The asymmetry is the point: a bad root is a configuration mistake the person must be
 * told about, and a shelf that silently omitted it would look like an empty shelf. An unreadable
 * subdirectory is ordinary filesystem noise on a machine with other people's files on it.
 */
export const scan = (roots: readonly string[]): Scan => {
  const docs = new Set<string>();
  const malformed = new Set<string>();
  for (const root of roots) {
    let real: string;
    try {
      real = realpathSync(root);
    } catch {
      throw new Error(`zettel: root ${JSON.stringify(root)} does not exist or cannot be read.`);
    }
    const stack: string[] = [real];
    while (stack.length > 0) {
      const dir = stack.pop()!;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue; // unreadable subdirectory -- noise, not a mistake
      }
      for (const entry of entries) {
        // `isDirectory()` is lstat-based, so it is FALSE for a symlink to a directory -- which is
        // what stops the walk following links, and is the whole guard. An explicit
        // `isSymbolicLink()` check beside it looks like the protection and is dead code: removing
        // it changed no test. Symlinks staying unfollowed matters twice over -- they make the walk
        // cyclic, and a link into a worktree reintroduces exactly the copies `prunes` removes.
        if (!entry.isDirectory() || prunes(entry.name)) continue;
        const path = join(dir, entry.name);
        if (entry.name.endsWith(RECORD_SUFFIX)) {
          // Never descended into: `txns/` is not a shelf of documents.
          if (existsSync(join(path, "base.json"))) docs.add(path);
          else malformed.add(path);
          continue;
        }
        stack.push(path);
      }
    }
  }
  return { docs: [...docs].sort(), malformed: [...malformed].sort() };
};

/** Roots in, shelf out — the whole of item one in one call. */
export const shelfFor = (roots: readonly string[]): Shelf => shelve(scan(roots).docs);
