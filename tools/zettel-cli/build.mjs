import * as esbuild from "esbuild";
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
const define = { __BUNDLE__: "true" };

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

  await Promise.all([
    nodeEntry(join(HERE, "src/index.ts"), join(DIST, "zettel.js"), "#!/usr/bin/env node"),
    nodeEntry(join(TOOLS, "butler/src/index.ts"), join(DIST, "butler.js"), "#!/usr/bin/env node"),
    nodeEntry(join(HERE, "src/newsprint-server.ts"), join(DIST, "newsprint-server.js")),
    // The BROWSER bundle. Same shape as the root package.json demo:build:* scripts.
    esbuild.build({
      entryPoints: [join(TOOLS, "newsprint/web/main.ts")],
      outfile: join(DIST, "newsprint-static/bundle.js"),
      bundle: true,
      format: "esm",
      platform: "browser",
      sourcemap: true,
      logLevel: "info",
    }),
  ]);

  // Assets are COPIED, not inlined through esbuild's text loader: they stay real files in the
  // tarball -- inspectable, and byte-comparable against tools/newsprint/web/, which is what
  // catches a silent divergence between what ships and what the golden gate tests.
  for (const f of ["index.html", "newsprint.css"]) {
    await cp(join(TOOLS, "newsprint/web", f), join(DIST, "newsprint-static", f));
  }
};

if (import.meta.url === `file://${process.argv[1]}`) await build();
