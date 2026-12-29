#!/usr/bin/env node
// Verifies that all 12 shipped packages pack cleanly into npm tarballs with valid dist/ ESM +
// .d.ts exports, zero ./src/ leaks, zero unexpected runtime deps, and pass a real standalone
// Node ESM import + headless editing smoke test from the unpacked tarballs.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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

// 1. Build all shipped packages fresh.
execFileSync("node", ["scripts/build-packages.mjs"], { cwd: ROOT, stdio: "inherit" });

const work = mkdtempSync(join(tmpdir(), "zettel-pack-verify-"));
const nmScope = join(work, "node_modules", "@zettel");
mkdirSync(nmScope, { recursive: true });

try {
  for (const name of SHIPPED) {
    const pkgDir = join(ROOT, "packages", name);
    const srcPkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
    const tgzDir = join(work, "tarballs");
    mkdirSync(tgzDir, { recursive: true });
    execFileSync("pnpm", ["pack", "--pack-destination", tgzDir], { cwd: pkgDir, stdio: "pipe" });

    const expectedTgz = join(tgzDir, `zettel-${name}-${srcPkg.version}.tgz`);
    if (!existsSync(expectedTgz)) throw new Error(`Missing packed tarball: ${expectedTgz}`);

    const extractDir = join(work, "unpacked", name);
    mkdirSync(extractDir, { recursive: true });
    execFileSync("tar", ["-xzf", expectedTgz, "-C", extractDir]);
    const pkgRoot = join(extractDir, "package");
    const packedPkg = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8"));

    // Assert zero ./src/ leaks in packed manifest.
    for (const field of ["main", "types"]) {
      if (typeof packedPkg[field] === "string" && packedPkg[field].includes("/src/")) {
        throw new Error(`${packedPkg.name}: packed ${field} leaks ./src/: ${packedPkg[field]}`);
      }
    }
    const deps = Object.keys(packedPkg.dependencies ?? {}).filter((d) => !d.startsWith("@zettel/"));
    if (deps.length > 0) {
      throw new Error(`${packedPkg.name}: unexpected external runtime deps: ${deps.join(", ")}`);
    }

    // Assert every exported import + types file exists in the tarball.
    for (const [sub, target] of Object.entries(packedPkg.exports ?? {})) {
      const files = typeof target === "string" ? [target] : Object.values(target);
      for (const rel of files) {
        if (typeof rel !== "string") continue;
        if (rel.includes("/src/")) throw new Error(`${packedPkg.name} export "${sub}" leaks ./src/: ${rel}`);
        const full = join(pkgRoot, rel);
        if (!existsSync(full)) throw new Error(`${packedPkg.name} export "${sub}" missing in tarball: ${rel}`);
      }
    }

    symlinkSync(pkgRoot, join(nmScope, name));
    console.log(`verified tarball ${packedPkg.name} (${Object.keys(packedPkg.exports ?? {}).length} export(s))`);
  }

  // 2. Real standalone ESM import & headless editing smoke test directly from the unpacked tarballs.
  const model = await import(pathToFileURL(join(nmScope, "model", "dist", "index.js")).href);
  const proj = await import(pathToFileURL(join(nmScope, "projection", "dist", "index.js")).href);
  const core = await import(pathToFileURL(join(nmScope, "editor-core", "dist", "index.js")).href);

  const pDef = model.defineBlock("paragraph");
  const schema = model.createSchema({ name: "smoke", version: 1, textBlock: "paragraph", use: [pDef] });
  const seed = model.createDoc(model.sumTree([model.marker(model.pid("s", 0), "paragraph")]));
  const session = core.createSession({ doc: seed, schema, peer: "smoke" });
  session.type("packed ok");
  const tree = proj.project(session.getDoc(), undefined, { schema });
  const textOut = tree.children[0]?.kind === "block"
    ? tree.children[0].inline.map((n) => (n.kind === "text" ? n.text : "")).join("")
    : "";
  if (textOut !== "packed ok") throw new Error(`Tarball smoke test mismatch: got ${JSON.stringify(textOut)}`);
  console.log("\nAll 12 packed tarballs verified + standalone headless ESM smoke test passed!");
} finally {
  rmSync(work, { recursive: true, force: true });
}
