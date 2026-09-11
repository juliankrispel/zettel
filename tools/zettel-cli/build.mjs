import * as esbuild from "esbuild";
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Bundle the zettel CLI into a self-contained package: no tsx at runtime, no workspace
// symlinks, no @zettel/* on npm. `packages: "bundle"` inlines every workspace dependency;
// only node built-ins stay external.

const HERE = dirname(fileURLToPath(import.meta.url));
const TOOLS = dirname(HERE);
const DIST = join(HERE, "dist");

// __BUNDLE__ is how paths.ts learns it is running from a tarball. Stamped at BUILD time
// rather than sniffed from the filesystem at runtime -- see the comment in src/paths.ts.
//
// __BUILD_SHA__ rides the same mechanism, for the reason spelled out beside BUILD_SHA in
// paths.ts: an installed CLI that predates the checkout must be able to say so, and a
// hand-bumped version field cannot, because the failure mode is someone not remembering.
// A dirty tree is stamped as such -- a sha alone would name a commit whose contents are not
// what was actually built.
// SCOPED TO WHAT A BUILD IS MADE OF, which is `tools/` and `packages/` and nothing else.
//
// The first version asked `git status --porcelain` repo-wide and stamped `-dirty` on any
// answer. In THIS repository that is always dirty: record transaction files land under
// `docs/**/*.zettel/txns/` constantly from live sessions, and AGENTS.md says in as many words
// that a tree dirty with only those is normal and never a signal. So every build was stamped
// dirty, every invocation printed the warning, and a warning that always fires is one nobody
// reads -- the exact failure this whole change exists to prevent, reintroduced by the fix.
//
// Same scope as the staleness comparison in src/version.ts, deliberately: the question there
// is "did anything that changes what this binary does move?", and it must be the same question
// here or the two disagree about what a relevant change is.
export const BUILD_SCOPE = ["tools", "packages"];

export const buildSha = (cwd = HERE) => {
  try {
    const at = (args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    const sha = at(["rev-parse", "--short", "HEAD"]);
    // `--` before the pathspecs guards a repository that ever grows a path called `HEAD`.
    const dirt = at(["status", "--porcelain", "--", ...BUILD_SCOPE]);
    return dirt === "" ? sha : `${sha}-dirty`;
  } catch {
    // Building from an exported tarball with no git around is legitimate. "unknown" is honest;
    // it is not "source", which would claim this is not a build at all.
    return "unknown";
  }
};

const pkgVersion = JSON.parse(await readFile(join(HERE, "package.json"), "utf8")).version;
const define = {
  __BUNDLE__: "true",
  __BUILD_SHA__: JSON.stringify(buildSha()),
  __PKG_VERSION__: JSON.stringify(pkgVersion),
};

const nodeEntry = async (entryPoint, outfile, banner) => {
  await esbuild.build({
    entryPoints: [entryPoint],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    packages: "bundle",
    define,
    logLevel: "info",
  });

  if (banner) {
    // esbuild preserves a leading shebang from the ENTRY SOURCE verbatim (e.g.
    // index.ts's `#!/usr/bin/env -S node --import tsx`, needed only for tsx
    // source-mode) rather than replacing it with `banner`, which just prepends --
    // producing two `#!` lines, and a second line starting with `#!` is a syntax
    // error. Strip any such leading shebang before stamping the bundle's own, or the
    // published bin script re-invokes a loader (tsx) that is never shipped.
    const code = await readFile(outfile, "utf8");
    const body = code.startsWith("#!") ? code.slice(code.indexOf("\n") + 1) : code;
    await writeFile(outfile, `${banner}\n${body}`);
  }
};

export const build = async () => {
  await rm(DIST, { recursive: true, force: true });
  await mkdir(join(DIST, "newsprint-static"), { recursive: true });
  // `newsprint-static/dist/` -- the SAME shape as tools/newsprint/web/, on purpose. See the
  // browser-bundle entry below.
  await mkdir(join(DIST, "newsprint-static/dist"), { recursive: true });
  await mkdir(join(DIST, "newsprint-static/.shell/dist"), { recursive: true });

  await Promise.all([
    nodeEntry(join(HERE, "src/index.ts"), join(DIST, "zettel.js"), "#!/usr/bin/env node"),
    // The link sweeper (links-sweeper-child.ts): a third node entry, and the only one with no
    // shebang, because nothing ever runs it by name. A server spawns it through
    // `linksSweeperEntry()` with an IPC channel; started any other way it refuses and exits 2.
    nodeEntry(join(HERE, "src/links-sweeper-child.ts"), join(DIST, "links-sweeper-child.js")),
    // The state sweeper (state-sweeper-child.ts): same shape, same reason, a different question.
    // Spawned through `stateSweeperEntry()`; omitting this entry left `dist/state-sweeper-child.js`
    // unbuilt while `stateSweeperEntry()` still pointed at it, so every `conversationsFor` in an
    // installed CLI failed to spawn and rejected -- caught by fix-round-1 (2026-09-01), before it
    // ever shipped. `test/paths.test.ts` asserts the file this produces exists (source-mode only);
    // `test/pack-install.test.ts` is the gate that actually proves the tarball ships it.
    nodeEntry(join(HERE, "src/state-sweeper-child.ts"), join(DIST, "state-sweeper-child.js")),
    // NO `newsprint-server.js`. The tarball used to ship a second node entry whose only job was to
    // static-serve `newsprint-static/`; `zettel serve` serves that directory itself now, from the
    // same process that holds the records. The ASSETS below still ship — only the process that
    // used to hand them out is gone.
    // The BROWSER bundle, at newsprint-static/dist/bundle.js -- BESIDE a copy of index.html,
    // laid out exactly as tools/newsprint/web/ lays it out.
    //
    // THIS PATH IS LOAD-BEARING, and it used to be `newsprint-static/bundle.js`. index.html
    // says `src="./dist/bundle.js"`, which is true in the source tree and was false here, so
    // the packaged page 404'd its only script on every load and a stranger got a surface that
    // rendered, accepted typing, and saved nothing. The copy step below was written to make the
    // packaged assets byte-identical to the source ones; byte-identity is worth nothing if the
    // two trees resolve the same reference differently, so the LAYOUT is now identical too and
    // index.html is one file with one meaning. (Flattening the source tree instead would have
    // worked equally well, but `web/` is the shape the repo's retired sibling surfaces also
    // used, and the repo's `dist` .gitignore rule covers it for free.)
    esbuild.build({
      entryPoints: [join(TOOLS, "newsprint/web/main.ts")],
      outfile: join(DIST, "newsprint-static/dist/bundle.js"),
      bundle: true,
      format: "esm",
      platform: "browser",
      sourcemap: true,
      logLevel: "info",
      // Ruling 7 (SDD ledger, kasten-identity slice): this call duplicates buildWeb's options
      // (tools/newsprint/web/build.mjs) and never saw its node:crypto alias — same stub, third site.
      alias: { "node:crypto": join(TOOLS, "newsprint/web/crypto-stub.ts") },
    }),
    esbuild.build({
      entryPoints: [join(TOOLS, "newsprint/web/.shell/zoom/main.ts")],
      outfile: join(DIST, "newsprint-static/.shell/zoom/dist/bundle.js"),
      bundle: true,
      format: "esm",
      platform: "browser",
      sourcemap: true,
      logLevel: "info",
      alias: { "node:crypto": join(TOOLS, "newsprint/web/crypto-stub.ts") },
    }),
    esbuild.build({
      entryPoints: [join(TOOLS, "newsprint/web/.shell/main.ts")],
      outfile: join(DIST, "newsprint-static/.shell/dist/bundle.js"),
      bundle: true,
      format: "esm",
      platform: "browser",
      sourcemap: true,
      logLevel: "info",
      alias: { "node:crypto": join(TOOLS, "newsprint/web/crypto-stub.ts") },
    }),
    esbuild.build({
      entryPoints: [join(TOOLS, "newsprint/web/.shell/staff.ts")],
      outfile: join(DIST, "newsprint-static/.shell/dist/staff.js"),
      bundle: true,
      format: "esm",
      platform: "browser",
      sourcemap: true,
      logLevel: "info",
      alias: { "node:crypto": join(TOOLS, "newsprint/web/crypto-stub.ts") },
    }),
  ]);

  // Assets are COPIED, not inlined through esbuild's text loader: they stay real files in the
  // tarball -- inspectable, and byte-comparable against tools/newsprint/web/, which is what
  // catches a silent divergence between what ships and what the golden gate tests.
  for (const f of ["index.html", "newsprint.css"]) {
    await cp(join(TOOLS, "newsprint/web", f), join(DIST, "newsprint-static", f));
  }
  for (const f of ["index.html", "tokens.css", "shell.css", "document.css", "toolbar.css", "minimap.css", "margin.css", "changes.css", "suggestions.css", "staff.html", "staff.css", "transient.js", "zoom.css"]) {
    await cp(join(TOOLS, "newsprint/web/.shell", f), join(DIST, "newsprint-static/.shell", f));
  }
  // The zoom page is its own directory, so its scaffold copies separately from the flat list
  // above. Its stylesheets are the shared ones, reached as ../tokens.css and ../document.css.
  await cp(join(TOOLS, "newsprint/web/.shell/zoom/index.html"),
    join(DIST, "newsprint-static/.shell/zoom/index.html"));

  // The Colophon chrome (manifest + icons) rides beside the page it installs — served at
  // /.app/ from <staticDir>/app in both source and bundle mode, so the layouts stay identical.
  await cp(join(TOOLS, "newsprint/web/app"), join(DIST, "newsprint-static/app"), { recursive: true });
};

if (import.meta.url === `file://${process.argv[1]}`) await build();
