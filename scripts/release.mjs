#!/usr/bin/env node
// Prepares all 12 shipped @zettel/* packages for an npm release:
//   node scripts/release.mjs <version> [--public] [--dry-run]
//
// Example:
//   pnpm release:prepare 0.1.0-alpha.1 --dry-run
//   pnpm release:prepare 0.1.0-alpha.1 --public
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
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

const args = process.argv.slice(2);
const version = args.find((a) => !a.startsWith("--"));
const makePublic = args.includes("--public");
const dryRun = args.includes("--dry-run");

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
if (!version || !SEMVER_RE.test(version)) {
  console.error("Usage: node scripts/release.mjs <semver> [--public] [--dry-run]");
  console.error("Example: pnpm release:prepare 0.1.0-alpha.1 --dry-run");
  process.exit(1);
}

const distTag = version.includes("-") ? version.split("-")[1].split(".")[0] : "latest";

for (const name of SHIPPED) {
  const manifestPath = join(ROOT, "packages", name, "package.json");
  const pkg = JSON.parse(readFileSync(manifestPath, "utf8"));
  const prevVersion = pkg.version;
  pkg.version = version;
  if (makePublic) delete pkg.private;
  const note = `${pkg.name}: ${prevVersion} -> ${version}${makePublic ? " (private removed)" : ""}`;
  if (dryRun) {
    console.log(`[dry-run] would update ${note}`);
  } else {
    writeFileSync(manifestPath, JSON.stringify(pkg, null, 2) + "\n");
    console.log(`updated ${note}`);
  }
}

if (!dryRun) {
  console.log("\nRunning typecheck + packed tarball verification...");
  execFileSync("node", ["scripts/typecheck-all.mjs"], { cwd: ROOT, stdio: "inherit" });
  execFileSync("node", ["scripts/verify-tarballs.mjs"], { cwd: ROOT, stdio: "inherit" });
}

const filters = SHIPPED.map((n) => `--filter @zettel/${n}`).join(" ");
console.log(`\nRelease ${version} ready (${dryRun ? "dry-run" : "verified"}).\n`);
console.log("Next steps:");
console.log(`  1. git commit -am "Release v${version}" && git tag v${version}`);
console.log(`  2. pnpm -r ${filters} publish --tag ${distTag} --access public`);
console.log(`  3. git push origin main --tags   # triggers .github/workflows/real-device-release.yml`);
