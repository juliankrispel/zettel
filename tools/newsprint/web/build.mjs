import * as esbuild from "esbuild";
import { fileURLToPath } from "node:url";

// Bundle the newsprint surface. esbuild resolves the workspace @zettel/* packages through the
// tool's node_modules/@zettel symlinks and inlines render.ts + the collaboration core — all
// DOM-free at the model layer, so the bundle runs in the browser.
//
// SDD ledger Ruling 7 (kasten-identity slice, task-3 fix round 1): the collaboration barrel now
// re-exports `identity.ts` (tv:1 signing/verification), which imports `node:crypto` — a Node
// built-in esbuild cannot resolve for a browser bundle. Signing/verifying is Kasten's job, never
// the browser's (spec §4: verification happens at the door; the browser trusts loopback), so the
// alias below substitutes a same-directory stub that throws loudly if anything browser-side ever
// calls it, instead of leaving the whole bundle — and every `zettel edit`/`zettel serve` caller
// that builds it on startup — unable to resolve at all. Resolved via `import.meta.url` (not a bare
// relative path) so it is correct regardless of `absWorkingDir`/cwd at call time.
const cryptoStub = fileURLToPath(new URL("./crypto-stub.ts", import.meta.url));

export const buildWeb = (opts = {}) => Promise.all(
  [
    ["main.ts", "dist/bundle.js"],
    [".shell/main.ts", ".shell/dist/bundle.js"],
    [".shell/zoom/main.ts", ".shell/zoom/dist/bundle.js"],
    [".shell/staff.ts", ".shell/dist/staff.js"],
  ].map(([entry, output]) => esbuild.build({
    entryPoints: [`web/${entry}`],
    bundle: true,
    format: "esm",
    outfile: `web/${output}`,
    sourcemap: true,
    logLevel: "info",
    ...opts,
    alias: { "node:crypto": cryptoStub, ...opts.alias },
  })),
);

if (import.meta.url === `file://${process.argv[1]}`) buildWeb();
