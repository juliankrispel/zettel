#!/usr/bin/env node
// Builds a self-contained static showcase playground into `dist/playground/` ready to deploy to
// GitHub Pages, Cloudflare Pages, Netlify, or Vercel with zero backend required.
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(ROOT, "dist", "playground");
mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [join(ROOT, "packages/kitchen-sink/src/showcase.ts")],
  outfile: join(outDir, "showcase.js"),
  bundle: true,
  format: "esm",
  minify: true,
  sourcemap: true,
  target: "es2022",
});

copyFileSync(
  join(ROOT, "packages/kitchen-sink/public/showcase.html"),
  join(outDir, "index.html"),
);

console.log(`Built static playground -> ${outDir}/ (index.html + showcase.js)`);
