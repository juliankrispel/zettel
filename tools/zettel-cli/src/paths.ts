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
export const butlerEntry = (): string =>
  BUNDLED ? join(HERE, "butler.js") : join(TOOLS_DIR, "butler", "src", "index.ts");

export const newsprintServerEntry = (): string =>
  BUNDLED ? join(HERE, "newsprint-server.js") : join(TOOLS_DIR, "newsprint", "web", "serve.mjs");

export const newsprintStaticDir = (): string =>
  BUNDLED ? join(HERE, "newsprint-static") : join(TOOLS_DIR, "newsprint", "web");

// How to spawn one of the entries above.
export const spawnArgsFor = (entry: string): string[] =>
  BUNDLED ? [entry] : ["--import", tsxLoader(), entry];

// How this CLI is invoked BY NAME, for text we hand to a human or a spawned session.
//
// `npx zettel` in bundle mode, and the `npx` is load-bearing.
//
// This used to say bare `zettel`, on the reasoning that "in a tarball `zettel` is a real binary
// on PATH". It is not. An install -- local tarball or `npx zettel`, the install method this
// milestone is named for -- puts the binary at ./node_modules/.bin/zettel, which npm adds to
// PATH only INSIDE its own shells (`npx`, `npm run`). A summon line is pasted into a SECOND,
// PLAIN terminal, which is exactly the shell that does not have it: measured, the summoned
// session got `zettel: command not found` from the one line whose whole job is telling it how
// to answer. `npx` resolves the same local install from any shell, and is the dialect the rest
// of the product already speaks -- the runsheet, the README and the front page all say
// `npx zettel`; the pointer was the only voice assuming a different install mode.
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
