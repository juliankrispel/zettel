import { existsSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve as resolvePath, sep } from "node:path";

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
 *
 * `node_modules` is the same mechanism with the same escape hatch, named separately because the
 * reason is different: not a copy-hiding place but a subtree `scan()` should never walk for its
 * own sake (`zettel init node_modules/plainbox` is accepted and births a record no root above
 * `node_modules` can see — the prune, not `recordDirName`, is what makes it unservable). An
 * explicitly configured root still walks into it, exactly as it does for a dot-directory root.
 */
const prunes = (name: string): boolean => name.startsWith(".") || name === "node_modules";

/**
 * THE NAME A RECORD DIRECTORY MUST HAVE, or the reason it cannot have one.
 *
 * `scan()` below finds a record when it is named `*.zettel` AND holds a base.json. Nothing at
 * birth enforced the first half, so `zettel init plainbox` produced a record every CLI verb could
 * reach and no server could ever serve. This is that half, and it lives HERE -- beside
 * RECORD_SUFFIX and `prunes`, the two mechanisms every clause of it derives from -- so birth and
 * discovery are ONE RULE rather than two that agree today and drift tomorrow.
 *
 * CORRECT FIRST, THEN VALIDATE THE CORRECTED NAME. Every check runs against the name that will be
 * CREATED, not the one that was typed; `typed` survives only so a refusal can quote it back. That
 * closes a class instead of enumerating members: `zettel init /` has an empty basename, which
 * corrects to `.zettel`, and is refused without needing a case of its own.
 *
 * Correction NEVER runs on a resolved path. `resolve(".")` is the cwd, so appending to that would
 * create a record BESIDE the cwd while looking like it created one inside it -- a silent
 * reinterpretation of the argument. Resolution appears here exactly once, to feed the nesting
 * CHECK, and never to build the path that gets created.
 */
export type RecordName =
  | { readonly kind: "ok"; readonly path: string; readonly corrected: boolean }
  | { readonly kind: "refused"; readonly reason: string };

/**
 * The segments of a would-be parent directory, REALPATHED as far as the disk allows.
 *
 * `resolve` is lexical and never touches the filesystem; `scan()` realpaths its roots (below). A
 * cwd reached through a symlink into a record directory would pass a lexical nesting check while
 * being inside a record from `scan()`'s point of view -- the two-rules-disagree failure this
 * module exists to close, rebuilt inside the rule. The target does not exist yet, so the nearest
 * EXISTING ancestor is realpathed and the not-yet-existing tail is appended lexically.
 */
const parentSegments = (parent: string): readonly string[] => {
  const pending: string[] = [];
  let cur = resolvePath(parent);
  while (!existsSync(cur)) {
    const up = dirname(cur);
    if (up === cur) break;
    pending.unshift(basename(cur));
    cur = up;
  }
  const real = existsSync(cur) ? realpathSync(cur) : cur;
  return [...real.split(sep).filter((segment) => segment !== ""), ...pending];
};

export const recordDirName = (typed: string): RecordName => {
  const trimmed = typed.replace(/\/+$/u, "");
  const base = basename(trimmed);

  // THE ONE CHECK ON THE TYPED INPUT, deliberately. `Foo.ZETTEL` corrects to `Foo.ZETTEL.zettel`,
  // which passes every result check below -- non-empty, no leading dot, exact suffix -- and would
  // be created and served, so result validation genuinely cannot catch it. Refusing rather than
  // accepting the double suffix is about the FILESYSTEM, not taste: macOS is case-insensitive by
  // default, so `Foo.ZETTEL` and `Foo.zettel` are ONE directory on disk while being two different
  // strings to the case-sensitive `endsWith` in `scan()`. Refusing never constructs the ambiguity.
  if (!base.endsWith(RECORD_SUFFIX) && base.toLowerCase().endsWith(RECORD_SUFFIX)) {
    const meant = `${base.slice(0, base.length - RECORD_SUFFIX.length)}${RECORD_SUFFIX}`;
    return {
      kind: "refused",
      reason:
        `init: a record directory ends in '${RECORD_SUFFIX}' exactly, and ${JSON.stringify(base)} ` +
        `does not — nothing was created. Did you mean ${JSON.stringify(meant)}?`,
    };
  }

  // A SECOND CHECK ON THE TYPED INPUT, beside the case-variant one above, for the same reason:
  // a basename that already ends in the suffix is accepted VERBATIM below (the pass-through half
  // of "append only when it doesn't already end in it"), and one that already ends in it TWICE
  // passes that unchanged. Result validation cannot catch it either -- non-empty, no leading dot,
  // ends in exactly `.zettel` are all true of `Foo.zettel.zettel`. The shelf would find the
  // record and then be unable to name it: `candidatesFor` (`:47`) and `resolve()` (`:114`) each
  // strip exactly ONE `.zettel`, so its shelf name comes out one suffix shorter than its
  // directory name, and no query built from the directory name reaches it. Refusing never
  // constructs the ambiguity.
  if (base.endsWith(RECORD_SUFFIX)) {
    const onceStripped = base.slice(0, base.length - RECORD_SUFFIX.length);
    if (onceStripped.endsWith(RECORD_SUFFIX)) {
      return {
        kind: "refused",
        reason:
          `init: a record directory ends in '${RECORD_SUFFIX}' once, and ${JSON.stringify(base)} ` +
          `ends in it twice — nothing was created. The shelf would find this record and be unable ` +
          `to name it. Did you mean ${JSON.stringify(onceStripped)}?`,
      };
    }
  }

  const corrected = base.endsWith(RECORD_SUFFIX) ? base : `${base}${RECORD_SUFFIX}`;

  // ONE PREDICATE, TWO CAUSES -- and the message is chosen by CAUSE, not by predicate. An empty
  // basename corrects to exactly RECORD_SUFFIX, which the dot check below would also catch; but a
  // caller who typed `/` did not type a dot, and a sentence about pruned dot-directories would be
  // true of the corrected name and baffling about theirs.
  if (corrected === RECORD_SUFFIX) {
    return {
      kind: "refused",
      reason: `init: ${JSON.stringify(typed)} names no record — run 'zettel init <name>'. Nothing was created.`,
    };
  }

  // `prunes` (above) skips ANY dot-named directory, so `.`, `..` and `.notes` fail here for one
  // reason: the record could never be served.
  //
  // SCOPE, DELIBERATE: this is the BASENAME only. A dot-named ANCESTOR is fine, because the prune
  // applies to what is found BELOW a root and an explicitly configured root is exempt -- `zettel
  // roots add ~/.notes` is a supported configuration, and init has no business overruling it.
  // Contrast the nesting check below, which IS ancestor-wide. The two scopes look inconsistent and
  // are not: one configuration is sane, the other is pathological. Do not unify them.
  if (corrected.startsWith(".")) {
    return {
      kind: "refused",
      reason:
        `init: a record directory named ${JSON.stringify(corrected)} could never be served — the ` +
        "shelf skips dot-named directories. Nothing was created; run 'zettel init <name>'.",
    };
  }

  // The third clause of "validate the corrected name" -- ends in exactly RECORD_SUFFIX -- is true
  // by construction here, which is why no check for it exists. A guard would be dead code wearing
  // a gate's clothes.

  // NESTING, ancestor-wide. `scan()` never descends into a matched record (see the walk below), so
  // a record inside a record is invisible to every server.
  //
  // SCOPE, DELIBERATE, and it differs from the dot rule above: a record directory handed to `roots
  // add` IS walked into, so nesting is not absolutely invisible. But a dot-directory as a root is
  // sane and a record directory as a root is pathological -- a judgement about which
  // configurations deserve support, not a claim about mechanism.
  const nested = parentSegments(dirname(trimmed)).find((segment) => segment.endsWith(RECORD_SUFFIX));
  if (nested !== undefined) {
    return {
      kind: "refused",
      reason:
        `init: a record cannot live inside another record, and ${JSON.stringify(nested)} is one — ` +
        "nothing was created. The shelf never looks inside a record, so this one could never be served.",
    };
  }

  return { kind: "ok", path: join(dirname(trimmed), corrected), corrected: corrected !== base };
};

/**
 * The clause that names the door, for a path that is not a record while `<path>.zettel` is.
 *
 * `init` corrects an omitted suffix, so a person can be taught `plainbox` at birth; every open
 * verb takes a filesystem path and would then refuse it. Rather than teach the open verbs a second
 * opinion about names -- a fallback that opens a record the caller did not name is exactly the
 * substitution this codebase refuses -- the refusal NAMES the record it can see. The verb still
 * refuses; the caller still types the real path.
 *
 * Returns "" when there is nothing to point at, so callers concatenate unconditionally.
 */
export const suffixHint = (dir: string): string => {
  const candidate = `${dir.replace(/\/+$/u, "")}${RECORD_SUFFIX}`;
  return existsSync(join(candidate, "base.json")) ? ` — did you mean ${candidate}?` : "";
};

export interface Scan {
  /** Absolute realpaths of every record found, deduplicated. */
  readonly docs: readonly string[];
  /** `*.zettel` directories with no `base.json`. Named, not swallowed. */
  readonly malformed: readonly string[];
  /** Roots that could not be walked. Empty unless `onUnreachableRoot: "report"`. */
  readonly unreachable: readonly RootTrouble[];
}

/** A root the walk could not use, and why. Named rather than dropped. */
export interface RootTrouble {
  readonly root: string;
  /** The errno where there is one, else the message -- so a report can say WHICH failure. */
  readonly reason: string;
}

export interface ScanOpts {
  /**
   * What an unusable root does. `"throw"` (the default) is for STARTUP, where a configuration
   * mistake must stop the person rather than quietly shorten their shelf. `"report"` is for a
   * RUNNING server, where one dead volume must not take the other roots' documents down with it
   * -- and where a throw is an uncaught exception in an http listener, which ends the process.
   */
  readonly onUnreachableRoot?: "throw" | "report";
}

const why = (err: unknown): string =>
  (err as NodeJS.ErrnoException)?.code ?? (err as Error)?.message ?? "unknown error";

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
 *
 * `onUnreachableRoot` decides whether a bad root throws or is reported -- see `ScanOpts`.
 */
export const scan = (roots: readonly string[], opts: ScanOpts = {}): Scan => {
  const docs = new Set<string>();
  const malformed = new Set<string>();
  const unreachable: RootTrouble[] = [];
  const tolerant = opts.onUnreachableRoot === "report";

  const trouble = (root: string, reason: string): void => {
    if (!tolerant) throw new Error(`zettel: root ${JSON.stringify(root)} ${reason}`);
    unreachable.push({ root, reason });
  };

  for (const root of roots) {
    let real: string;
    try {
      real = realpathSync(root);
    } catch (err) {
      trouble(root, `does not exist or cannot be read (${why(err)}).`);
      continue;
    }
    // ROOT-NESS TRAVELS WITH THE DIRECTORY. It used to be implicit in "the first pop", which is
    // true and unsayable at the catch site -- which is exactly how the root's own readdir failure
    // ended up wearing the comment written for subdirectories.
    const stack: { dir: string; isRoot: boolean }[] = [{ dir: real, isRoot: true }];
    while (stack.length > 0) {
      const { dir, isRoot } = stack.pop()!;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch (err) {
        // A SUBDIRECTORY is ordinary filesystem noise on a machine with other people's files on
        // it. THE ROOT IS NOT: a mount point that still resolves while its volume is gone fails
        // HERE rather than at `realpathSync` above, and swallowing it is how a shelf goes quietly
        // short -- the exact silent-skip this module's `malformed` set exists to refuse.
        if (isRoot) trouble(root, `could not be listed (${why(err)}).`);
        continue;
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
        stack.push({ dir: path, isRoot: false });
      }
    }
  }
  return { docs: [...docs].sort(), malformed: [...malformed].sort(), unreachable };
};

/** Roots in, shelf out — the whole of item one in one call. */
export const shelfFor = (roots: readonly string[]): Shelf => shelve(scan(roots).docs);
