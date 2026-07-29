import * as esbuild from "esbuild";

// Bundle the newsprint surface. esbuild resolves the workspace @zettel/* packages through the
// tool's node_modules/@zettel symlinks and inlines render.ts + the collaboration core — all
// DOM-free at the model layer, so the bundle runs in the browser.
export const buildWeb = (opts = {}) =>
  esbuild.build({
    entryPoints: ["web/main.ts"],
    bundle: true,
    format: "esm",
    outfile: "web/dist/bundle.js",
    sourcemap: true,
    logLevel: "info",
    ...opts,
  });

if (import.meta.url === `file://${process.argv[1]}`) buildWeb();
