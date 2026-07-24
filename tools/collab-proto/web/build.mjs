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

// Bundle the seam acceptance demo — a SECOND, separate consumer (web/seam-demo.ts +
// web/seam-demo.html) that mounts the real editor (@zettel/editor's createEditor) over
// ADR 017's mount transaction seam, instead of web/main.ts's headless-Client/projection
// pipeline. Same esbuild shape as `buildWeb`, own entry point and own outfile so the two
// pages ship independent bundles and never collide.
export const buildSeamDemo = (opts = {}) =>
  esbuild.build({
    entryPoints: ["web/seam-demo.ts"],
    bundle: true,
    format: "esm",
    outfile: "web/dist/seam-demo.bundle.js",
    sourcemap: true,
    logLevel: "info",
    ...opts,
  });

if (import.meta.url === `file://${process.argv[1]}`) await Promise.all([buildWeb(), buildSeamDemo()]);
