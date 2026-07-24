import * as esbuild from "esbuild";

// Bundle the browser client. esbuild resolves the workspace `@zettel/*` packages through
// this tool's node_modules/@zettel symlinks (main: ./src/index.ts) and inlines the model +
// projection source — all DOM-free, so the bundle runs in the browser. No view-dom `mount`
// is used (rung 2), so nothing drags in a DOM-coupled build.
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
