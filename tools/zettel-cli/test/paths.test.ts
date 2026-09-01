import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { BUNDLED, linksSweeperEntry, stateSweeperEntry, newsprintStaticDir, cliInvocation, spawnArgsFor } from "../src/paths.ts";

const PATHS_MODULE = fileURLToPath(new URL("../src/paths.ts", import.meta.url));
// tools/zettel-cli/src/paths.ts -> src -> zettel-cli -> tools -> repo root. Genuinely a
// different directory from the package root, so it exposes any derivation that goes through
// process.cwd() at import time (see the test below).
const REPO_ROOT = dirname(dirname(dirname(dirname(PATHS_MODULE))));

// Running from source (node --import tsx), so BUNDLED must be false: __BUNDLE__ is a
// build-time define that only esbuild injects. This is the branch under test here; the
// bundled branch is proven end-to-end by the tarball gate (pack-install.test.ts), which is
// the only place it can be proven honestly.
test("source mode: __BUNDLE__ is undefined, so BUNDLED is false", () => {
  assert.equal(BUNDLED, false);
});

test("source mode resolves the real sibling tool trees, which exist on disk", () => {
  // No butler or surface ENTRY is asserted here any more: there is no second server process to
  // spawn (row 73 retired the per-document launcher). What survives is the static DIRECTORY,
  // because `zettel serve` hands those files out itself.
  assert.ok(newsprintStaticDir().endsWith("tools/newsprint/web"));
  assert.ok(existsSync(newsprintStaticDir()));
  // The link sweeper is spawned by `zettel serve`, so a rename that leaves this accessor behind
  // is a server that answers every backlinks request with "could not be started" -- at runtime,
  // on the one route nothing else covers.
  assert.ok(linksSweeperEntry().endsWith("src/links-sweeper-child.ts"), linksSweeperEntry());
  assert.ok(existsSync(linksSweeperEntry()), `links sweeper entry must exist: ${linksSweeperEntry()}`);
  // The state sweeper's own build entry. Fix-round-1 (2026-09-01) found `stateSweeperEntry()`
  // pointing at a file `build.mjs` never produced -- this assertion is DECORATIVE against that
  // failure: in source mode BUNDLED is false, so it only proves the .ts sibling exists, which is
  // true whether or not `build.mjs` ever emits anything. The gate that actually proves the
  // tarball ships the built sibling is `test/pack-install.test.ts` -- it packs a real tarball and
  // installs it into a directory with no repo checkout, no tsx, no workspace node_modules, and
  // fix-round-2 (2026-09-01) added the assertion there after this one alone shipped Critical 2
  // uncaught. This still earns its place for a narrower reason: it catches a RENAME that leaves
  // the accessor behind, at the speed of the unit suite rather than the pack-install suite's pack
  // + install round trip.
  assert.ok(stateSweeperEntry().endsWith("src/state-sweeper-child.ts"), stateSweeperEntry());
  assert.ok(existsSync(stateSweeperEntry()), `state sweeper entry must exist: ${stateSweeperEntry()}`);
});

// The cwd pin. A cwd-derived path WORKS whenever cwd happens to be right, so asserting from
// the package root proves nothing at all (spec, Gates summary: gate 2). Move cwd somewhere
// unrelated and demand the same answers.
//
// This must chdir BEFORE the module is ever imported, not after: HERE/TOOLS_DIR are
// module-scope consts evaluated once at import time, so a chdir() from inside this process
// (after the static `import` at the top of this file has already run paths.ts) cannot
// exercise a cwd-at-import-time bug -- both "before" and "after" would read the same
// already-computed value regardless of what the derivation does. A subprocess launched with
// its OWN unrelated cwd is the only way to make an import-time cwd read visible.
test("paths never derive from cwd — a subprocess launched from an unrelated cwd gets the same answers", () => {
  const script = `
    import { linksSweeperEntry, newsprintStaticDir } from ${JSON.stringify(PATHS_MODULE)};
    process.stdout.write(JSON.stringify({ b: linksSweeperEntry(), d: newsprintStaticDir() }));
  `;
  const out = execFileSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", script],
    { cwd: REPO_ROOT },
  ).toString();
  const got = JSON.parse(out);
  assert.equal(got.b, linksSweeperEntry());
  assert.equal(got.d, newsprintStaticDir());
});

test("source mode spawns through the tsx loader; the entry is last", () => {
  const args = spawnArgsFor("/x/entry.ts");
  assert.equal(args[0], "--import");
  // Bound first: under noUncheckedIndexedAccess `args[1]` is `string | undefined`, which is a
  // legal receiver for `?.` but NOT a legal `assert.ok` message (that parameter is
  // `string | Error`). Naming it also makes the failure message say what was actually there.
  const loader = args[1];
  assert.ok(loader?.includes("tsx"), `the loader argument must be tsx, got: ${loader}`);
  assert.equal(args[2], "/x/entry.ts");
});

test("source mode's CLI invocation runs the TS entry through tsx", () => {
  assert.ok(cliInvocation().startsWith("node --import "), cliInvocation());
  assert.ok(cliInvocation().endsWith("index.ts"), cliInvocation());
});
