#!/usr/bin/env node
// Builds the complete static launch website for `https://zettel.software` into `dist/site/`:
//   - Copies `site/` (landing page `/`, `/docs/`, `/playground/`, and CSS)
//   - Bundles the live interactive CRDT playground into `dist/site/assets/showcase.js`
//   - Writes `dist/site/CNAME` (`zettel.software`) and `.nojekyll` for GitHub Pages / Cloudflare Pages
import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(ROOT, "dist", "site");

rmSync(outDir, { recursive: true, force: true });
mkdirSync(join(outDir, "assets"), { recursive: true });
cpSync(join(ROOT, "site"), outDir, { recursive: true });

await build({
  entryPoints: [join(ROOT, "packages/kitchen-sink/src/showcase.ts")],
  outfile: join(outDir, "assets", "showcase.js"),
  bundle: true,
  format: "esm",
  minify: true,
  sourcemap: true,
  target: "es2022",
});

writeFileSync(join(outDir, "CNAME"), "zettel.software\n");
writeFileSync(join(outDir, ".nojekyll"), "");

console.log(`Built static website -> ${outDir}/ (/, /docs/, /playground/, CNAME=zettel.software)`);
