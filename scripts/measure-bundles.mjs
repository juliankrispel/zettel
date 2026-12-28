#!/usr/bin/env node
// Measures real minified, gzipped, and brotli bundle sizes for Zettel's key entry combinations.
// Uses esbuild + Node's built-in zlib so numbers are exact, reproducible, and offline.
import { build } from "esbuild";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const targets = [
  {
    name: "@zettel/model (headless CRDT engine)",
    code: 'export * from "./packages/model/src/index.ts";',
    external: [],
  },
  {
    name: "@zettel/editor (plain-text CRDT editor + DOM view)",
    code: 'export * from "./packages/editor/src/index.ts";',
    external: [],
  },
  {
    name: "@zettel/editor + @zettel/kit (full rich-text + Markdown)",
    code: 'export * from "./packages/editor/src/index.ts"; export * from "./packages/kit/src/index.ts";',
    external: [],
  },
  {
    name: "@zettel/editor + @zettel/kit + @zettel/sync (rich-text + CRDT sync + presence)",
    code: 'export * from "./packages/editor/src/index.ts"; export * from "./packages/kit/src/index.ts"; export * from "./packages/sync/src/index.ts";',
    external: [],
  },
  {
    name: "@zettel/editor + @zettel/kit + @zettel/sync + @zettel/react (React external)",
    code: 'export * from "./packages/editor/src/index.ts"; export * from "./packages/kit/src/index.ts"; export * from "./packages/sync/src/index.ts"; export * from "./packages/react/src/index.ts";',
    external: ["react", "react-dom", "react/jsx-runtime"],
  },
];

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} kB`;

console.log("\nZettel bundle sizes (esbuild ESM, minify: true, treeShaking: true)\n");
console.log(`${"Bundle".padEnd(74)} ${"Min".padStart(9)} ${"Gzip".padStart(9)} ${"Brotli".padStart(9)}`);
console.log("-".repeat(104));

for (const t of targets) {
  const result = await build({
    stdin: { contents: t.code, resolveDir: ROOT, loader: "ts" },
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    treeShaking: true,
    write: false,
    external: t.external,
  });
  const bytes = result.outputFiles[0].contents;
  const gz = gzipSync(bytes, { level: 9 });
  const br = brotliCompressSync(bytes);
  console.log(`${t.name.padEnd(74)} ${kb(bytes.length).padStart(9)} ${kb(gz.length).padStart(9)} ${kb(br.length).padStart(9)}`);
}
console.log("");
