import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { defaultConfigDir } from "./seat.ts";

// WHERE YOUR DOCUMENTS ARE — given once, not per invocation.
//
// The server serves every `*.zettel` under these folders, and a document's NAME is derived from
// them (`shelf.ts`), so this file decides both what exists and what it is called. That is why it
// lives beside `seats.json` in the user's config rather than in any record: it is a fact about
// this machine and this person, not about any document, and no record should carry it.
//
// Roots are stored REALPATHED. `shelf.ts` realpaths what it scans, names are derived from what it
// finds, and a symlinked root would otherwise produce a different name for the same document
// depending on which spelling was configured.

const ROOTS_FILE = "roots.json";

export interface RootsOpts { readonly configDir?: string | null }

export const rootsPath = (opts?: RootsOpts): string =>
  join(opts?.configDir ?? defaultConfigDir(), ROOTS_FILE);

/** `~/notes` rather than the absolute path, when it is under $HOME — this is text for a person. */
export const displayRoot = (p: string): string => {
  const home = homedir();
  return home !== "" && p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p;
};

export const readRoots = (opts?: RootsOpts): readonly string[] => {
  const file = rootsPath(opts);
  if (!existsSync(file)) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    // A corrupt file degrades to "no roots", the same way a corrupt seats.json degrades to "no
    // seats": one bad byte must not make every verb refuse. An empty shelf is visible and
    // fixable; a crash on startup is neither.
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((r): r is string => typeof r === "string" && r.trim() !== "");
  } catch {
    return [];
  }
};

const writeRoots = (roots: readonly string[], opts?: RootsOpts): void => {
  const file = rootsPath(opts);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify([...roots], null, 2)}\n`);
};

/** `a` contains `b` (or is `b`). Compared on realpaths, with a separator so `/a` misses `/ab`. */
const covers = (a: string, b: string): boolean => a === b || b.startsWith(a + sep);

export type AddOutcome =
  | { readonly kind: "added"; readonly root: string; readonly roots: readonly string[] }
  | { readonly kind: "already"; readonly root: string }
  | { readonly kind: "covered"; readonly root: string; readonly by: string }
  | { readonly kind: "covers"; readonly root: string; readonly existing: readonly string[] };

/**
 * Add a folder to the shelf's roots.
 *
 * Refuses rather than accepting a root that OVERLAPS an existing one, in either direction, and
 * says which. An overlapping root is not merely redundant: the shelf would walk the same tree
 * twice, and every name would be derived from a set containing each document once — so the answer
 * would be right and the reason would be luck. Worse, removing the outer root later would silently
 * change what the inner one is called. Naming the overlap lets the person choose which folder they
 * actually meant.
 */
export const addRoot = (path: string, opts?: RootsOpts): AddOutcome => {
  const real = realpathSync(resolve(path));
  const current = readRoots(opts);
  if (current.includes(real)) return { kind: "already", root: real };
  const by = current.find((root) => covers(root, real));
  if (by !== undefined) return { kind: "covered", root: real, by };
  const inside = current.filter((root) => covers(real, root));
  if (inside.length > 0) return { kind: "covers", root: real, existing: inside };
  const roots = [...current, real].sort();
  writeRoots(roots, opts);
  return { kind: "added", root: real, roots };
};

export type RemoveOutcome =
  | { readonly kind: "removed"; readonly root: string; readonly roots: readonly string[] }
  | { readonly kind: "absent"; readonly root: string; readonly roots: readonly string[] };

export const removeRoot = (path: string, opts?: RootsOpts): RemoveOutcome => {
  // NOT realpathed through the filesystem: a root whose folder has been deleted or unmounted must
  // still be removable, and `realpathSync` throws on one. Removing is how you fix a stale entry,
  // so it cannot require the entry to be valid.
  const target = resolve(path);
  const current = readRoots(opts);
  const match = current.find((root) => root === target || safeReal(root) === safeReal(target));
  if (match === undefined) return { kind: "absent", root: target, roots: current };
  const roots = current.filter((root) => root !== match);
  writeRoots(roots, opts);
  return { kind: "removed", root: match, roots };
};

const safeReal = (p: string): string => {
  try { return realpathSync(p); } catch { return p; }
};

/** Whether a stored root still names a readable directory — `roots` says so rather than hiding it. */
export const rootIsLive = (root: string): boolean => {
  try { return statSync(root).isDirectory(); } catch { return false; }
};
