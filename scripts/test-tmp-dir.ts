import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Temp directories for tests, that remove themselves.
 *
 * USE THESE INSTEAD OF `mkdtempSync(join(tmpdir(), …))`. Every fixture in this repo used to make a
 * directory and none removed it: on 2026-09-25 the machine's temp held 73,508 entries (2.1 GB), of
 * which 38,911 matched prefixes our own sources pass to `mkdtempSync`, across 266 prefixes and
 * 1,279 families. One full run leaked 1,242. The CLI suite eventually stopped running and started
 * HANGING — twenty minutes at 0.01s of CPU, parked in `kevent`, because `mkdtempSync` was groping
 * that directory for a free name.
 *
 * `scripts/with-fresh-tmpdir.mjs` is what makes that harmless: the suite runs under a temp
 * directory of its own, removed at exit, so a leak costs one run instead of months. This module is
 * the other half — it keeps a live run's temp readable, so when something goes wrong the listing is
 * the failing test's fixtures rather than a thousand strangers'.
 *
 * THREE SIGNATURES, ONE IMPLEMENTATION. The repo has three call shapes, so there are three ways in
 * — but `makeDir` is the only thing that creates a directory and `removeDir` the only thing that
 * destroys one, so a change to how cleanup works (a retry on EBUSY, say) lands exactly once.
 * `tmpDirFactory` is literally `tmpDirMaker` with the prefix bound.
 */

/** The one way a fixture directory is made. */
const makeDir = (prefix: string): string =>
  mkdtempSync(join(tmpdir(), prefix.endsWith("-") ? prefix : `${prefix}-`));

/**
 * The one way a fixture directory is destroyed.
 *
 * `force` so a test that already removed it does not fail its own teardown, and never throws: a
 * green test must not go red because its rubbish resisted collection, and the suite wrapper sweeps
 * whatever survives anyway.
 */
const removeDir = (dir: string): void => {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* the wrapper sweeps it */ }
};

/** Just enough of node:test's TestContext to register teardown. Structural, so this module needs no
 *  dependency on the runner and can be imported from any package's tests. */
interface Teardownable { after(fn: () => void): void }

/**
 * A temp directory removed when the TEST that asked for it finishes — on failure as well as
 * success, and nesting correctly with subtests.
 *
 * The finest grain, for a test that takes its context. Prefer it when you have `t` in hand.
 */
export const tmpDirFor = (t: Teardownable, prefix: string): string => {
  const dir = makeDir(prefix);
  t.after(() => removeDir(dir));
  return dir;
};

/**
 * A maker whose directories are all removed when the FILE finishes.
 *
 * For files that call `mkdtempSync` inline with a different prefix each time —
 * `agent-supervisor.test.ts` has twenty such sites, the most of any file here. Migrating those to
 * `tmpDirFor` would mean threading `t` through every test signature in the file: a large mechanical
 * diff for a smaller win, and mechanical diffs are how this repo has previously introduced defects
 * nobody was looking for. This way the migration is one wrapping per call site and no signature
 * changes.
 *
 * Coarser than `tmpDirFor`, and enough: the leak this closes is measured in months, not in the
 * seconds between two tests.
 */
export const tmpDirMaker = (after: (fn: () => void) => void): ((prefix: string) => string) => {
  const made: string[] = [];
  after(() => { for (const dir of made) removeDir(dir); });
  return (prefix) => {
    const dir = makeDir(prefix);
    made.push(dir);
    return dir;
  };
};

/**
 * `tmpDirMaker` with the prefix bound — for a file with ONE fixture prefix, where the existing
 * `const fixture = () => mkdtempSync(…)` becomes `const fixture = tmpDirFactory(after, "…")` and
 * every call site stays exactly as it was.
 */
export const tmpDirFactory = (
  after: (fn: () => void) => void,
  prefix: string,
): (() => string) => {
  const make = tmpDirMaker(after);
  return () => make(prefix);
};
