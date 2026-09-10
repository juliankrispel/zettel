import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// WHERE THINGS LIVE — the single module that knows, so nothing else has to guess.
//
// The CLI runs two ways: from source in this repo (sibling `tools/*` trees, loaded through
// tsx) and from an installed tarball (siblings inside `dist/`, plain JS). Every path that
// differs between those two worlds is resolved HERE, through an accessor, and nowhere else.

declare const __BUNDLE__: boolean | undefined;

// Bundle mode is a FACT STAMPED AT BUILD TIME, never an inference from the filesystem.
//
// The tempting alternative -- checking whether this module's path contains "/dist/" -- is
// wrong in a way that is invisible until it bites: any checkout living under a directory
// named `dist` (say /home/ci/dist/zettel/...) puts every SOURCE-mode run into bundle mode,
// where it looks for butler.js beside a .ts file and fails with a missing-module error that
// names nothing relevant. It also drifts silently the moment the dist layout changes.
//
// esbuild's `define` replaces the identifier with the literal `true` in bundled output. In
// source mode the identifier genuinely does not exist, which is why the `typeof` guard is
// load-bearing rather than defensive: a bare reference would throw ReferenceError at import.
export const BUNDLED: boolean = typeof __BUNDLE__ !== "undefined" && __BUNDLE__ === true;

declare const __BUILD_SHA__: string | undefined;

// WHICH BUILD THIS IS — stamped the same way and for the same reason as BUNDLED above.
//
// The defect that made this necessary, 2026-08-12: the installed CLI predated `main` and
// nothing could tell. `package.json` said `0.1.0` in both the checkout and the install, so the
// one field built to distinguish them could not, and `zettel --version` did not exist at all —
// the question fell through to the front page and exited 0. An agent verifying whether a fix
// had shipped ran `zettel revise --help`, read help text older than the fix, and correctly
// reported a defect that had already been closed. Worse: the anchor-damage receipt that fix
// added was not in the binary either, so the safety mechanism the repository believed it had
// was absent at the only place anyone types.
//
// A hand-bumped semver cannot fix this, because the failure IS someone not remembering. A
// commit sha is derived from the thing it describes, so it cannot be forgotten — only wrong,
// and only if the build itself is wrong.
//
// `"source"` is the truth in source mode, not a fallback: there is no build, so there is no
// build to name.
export const BUILD_SHA: string = typeof __BUILD_SHA__ === "string" ? __BUILD_SHA__ : "source";

declare const __PKG_VERSION__: string | undefined;

// Stamped rather than read from package.json at runtime: in bundle mode package.json sits
// outside `dist/` and resolving up out of the bundle is exactly the filesystem inference the
// BUNDLED comment above rejects. In source mode the file is a known sibling, so read it.
export const PKG_VERSION: string = typeof __PKG_VERSION__ === "string"
  ? __PKG_VERSION__
  : (JSON.parse(
      readFileSync(join(dirname(dirname(fileURLToPath(import.meta.url))), "package.json"), "utf8"),
    ) as { version: string }).version;

// This module's own directory. NEVER process.cwd() -- `zettel edit` is run from wherever the
// operator happens to be standing, and in bundle mode that is a directory with no relationship
// to the package at all.
const HERE = dirname(fileURLToPath(import.meta.url));
// src/ -> zettel-cli/ -> tools/
const TOOLS_DIR = dirname(dirname(HERE));

// tsx as an --import LOADER (not the `tsx` binary) so no wrapper process sits between us and
// the child: SIGINT sent to the child handle lands on the actual server process. Resolved
// lazily -- in bundle mode tsx is not installed, and a top-level resolve would throw at import.
const tsxLoader = (): string => fileURLToPath(import.meta.resolve("tsx"));

// Accessors, not constants, so the branch is evaluated at the call site. A module-level
// constant would freeze one branch at import time and make the other untestable.

// THIS CLI'S OWN ENTRY, for the one thing that starts a copy of itself: `ensureServer` spawns
// `zettel serve` when no server is running. It cannot go through `cliInvocation()` -- that is a
// STRING FOR A HUMAN TO PASTE (and in bundle mode deliberately says `npx zettel`, which resolves
// through npm rather than through the filesystem). A spawn needs the file, argv-shaped, so it can
// be handed to `spawnArgsFor` like every other entry here.
export const cliEntry = (): string =>
  BUNDLED ? join(HERE, "zettel.js") : join(HERE, "index.ts");

// The LINK SWEEPER, the one thing a server starts that is not a server: `links-sweeper.ts` spawns
// it so that "what links here" -- seconds of CRDT replay, not I/O -- never runs on the thread
// holding everybody's seats. It sits in `src/` beside its client in source mode and beside
// `zettel.js` in a tarball, and is started through the same `spawnArgsFor` as `cliEntry`, so
// there is one story about how this package starts a copy of itself.
export const linksSweeperEntry = (): string =>
  BUNDLED ? join(HERE, "links-sweeper-child.js") : join(HERE, "links-sweeper-child.ts");

// The STATE SWEEPER, the second thing a server starts that is not a server. Same reason as the
// link sweeper above and the same story about how this package starts a copy of itself: the
// shipped route's cold sweep measured 13.6s across this repository's own shelf (measured
// 2026-09-01, 42 records) -- 3.31s of that is CRDT replay proper, the rest is `readDir` +
// `readRecord`'s JSON parsing plus this child's own tsx boot, none of which an in-process `await`
// would avoid either. node is single-threaded, so all of it blocks whichever thread runs it.
export const stateSweeperEntry = (): string =>
  BUNDLED ? join(HERE, "state-sweeper-child.js") : join(HERE, "state-sweeper-child.ts");

// THERE IS NO `newsprintServerEntry`, AND THAT IS THE POINT. A second process used to serve the
// page — `web/serve.mjs` from source, `newsprint-server.js` from a tarball — and `zettel edit`
// spawned it per document. It held no connection, so it could never tell that nobody was there:
// 55 orphaned surface processes were measured on one laptop, the oldest ten days old. The page is
// now served by the one server, from `newsprintStaticDir()` below, at `/<name>/`.
//
// The ASSETS still ship, which is why the accessor under this comment survives the process that
// used to hand them out.
export const newsprintStaticDir = (): string =>
  BUNDLED ? join(HERE, "newsprint-static") : join(TOOLS_DIR, "newsprint", "web");

// The newsprint PACKAGE, for the one thing that has to run INSIDE it: the source-mode build of the
// browser surface (`web/build.mjs`, driven by serve-verb.ts).
//
// SOURCE MODE ONLY, and it is not defensive to say so -- in bundle mode the surface is already
// built and shipped, there is no esbuild to build it with, and no `tools/newsprint` to build from.
// A BUNDLED branch here would be a path that cannot exist, which is worse than no branch: it turns
// a caller's mistake into a missing-file error naming a directory that was never supposed to be
// consulted. The one caller asks `BUNDLED` first.
export const newsprintPackageDir = (): string => join(TOOLS_DIR, "newsprint");

// How to spawn one of the entries above.
export const spawnArgsFor = (entry: string): string[] =>
  BUNDLED ? [entry] : ["--import", tsxLoader(), entry];

// How this CLI is invoked BY NAME, for text we hand to a human or a live session.
//
// `npx zettel` in bundle mode, and the `npx` is load-bearing.
//
// This used to say bare `zettel`, on the reasoning that "in a tarball `zettel` is a real binary
// on PATH". It is not. An install -- local tarball or `npx zettel`, the install method this
// milestone is named for -- puts the binary at ./node_modules/.bin/zettel, which npm adds to
// PATH only INSIDE its own shells (`npx`, `npm run`). A briefing command can run from a plain
// terminal, which is exactly the shell that does not have it. `npx` resolves the same local
// install from any shell, and is the dialect the rest of the product already speaks -- the
// runsheet, the README and the front page all say `npx zettel`.
//
// An absolute path to dist/zettel.js is REJECTED, not overlooked: this milestone's walk was
// largely about absolute paths not surviving into `dist`, and emitting one inside a copyable
// command would reintroduce that class in its most shareable form.
//
// From source there is no binary at all (the workspace package is private and nothing links
// it), so a briefing saying `zettel read ...` would name a command that does not exist on this
// machine -- a defect caught once already, in row 4's Task 7.
export const cliInvocation = (): string =>
  BUNDLED ? "npx zettel" : `node --import ${tsxLoader()} ${join(HERE, "index.ts")}`;
