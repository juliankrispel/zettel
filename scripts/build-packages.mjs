#!/usr/bin/env node
// Builds publishable ESM bundles + TypeScript declaration files for all shipped Zettel packages.
// Each package's workspace and peer dependencies are kept external so downstream bundlers
// deduplicate cleanly without pulling internal duplicates.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const SHIPPED = [
  "model",
  "text-diff",
  "projection",
  "editor-core",
  "view-dom",
  "editor",
  "kit",
  "review",
  "sync",
  "react",
  "island-table",
  "island-figure",
];

// 1. Emit .d.ts declarations across the full composite project graph.
execFileSync("npx", ["tsc", "-b"], { cwd: ROOT, stdio: "inherit" });

// 2. Emit clean ESM .js files per declared export entry in each shipped package.
for (const name of SHIPPED) {
  const pkgDir = join(ROOT, "packages", name);
  const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  const externals = [
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
    "react/jsx-runtime",
  ];
  const entries = new Set();
  const collect = (val) => {
    if (typeof val === "string" && val.startsWith("./src/")) entries.add(val);
    else if (val && typeof val === "object") for (const v of Object.values(val)) collect(v);
  };
  collect(pkg.exports ?? pkg.main);
  for (const entry of entries) {
    const out = entry.replace(/^\.\/src\//, "./dist/").replace(/\.tsx?$/, ".js");
    const isNodeEntry = entry.endsWith("/server.ts");
    await build({
      entryPoints: [join(pkgDir, entry)],
      outfile: join(pkgDir, out),
      bundle: true,
      format: "esm",
      platform: isNodeEntry ? "node" : "neutral",
      target: "es2022",
      sourcemap: true,
      external: isNodeEntry ? [...externals, "node:*"] : externals,
    });
  }
  copyFileSync(join(ROOT, "LICENSE"), join(pkgDir, "LICENSE"));
  if (name === "editor") copyFileSync(join(ROOT, "README.md"), join(pkgDir, "README.md"));
  console.log(`built ${pkg.name} (${[...entries].length} entrypoint${entries.size === 1 ? "" : "s"})`);
}
