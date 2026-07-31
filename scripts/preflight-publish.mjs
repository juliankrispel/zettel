#!/usr/bin/env node
// prepublishOnly hook. npm runs lifecycle scripts with cwd set to the package directory,
// so "./package.json" here is always the package about to ship.
//
// HONEST LIMIT, stated where the code is rather than only in the spec: `npm publish
// --ignore-scripts` skips this file entirely. That is why the load-bearing fences are
// publishConfig (tracked, applied by npm itself) and private:true (refused by npm
// itself). This script is the legible early failure, not the wall.

import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { REGISTRY, checkPublish } from "./publish-identity.mjs";

const manifestPath = resolve(process.cwd(), "package.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

// --registry is passed explicitly: the ambient default is the employer's CodeArtifact
// registry, and asking IT who we are would answer a question nobody asked.
let whoami = null;
try {
  whoami = execFileSync("npm", ["whoami", "--registry", REGISTRY], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
} catch {
  whoami = null; // not logged in, or the registry is unreachable — both are refusals
}

const verdict = checkPublish(manifest, whoami);

if (verdict.ok) {
  console.log(`publish preflight OK — ${manifest.name}@${manifest.version} → ${REGISTRY} as ${whoami}`);
  process.exit(0);
}

console.error(`\npublish REFUSED — ${manifestPath}\n`);
for (const reason of verdict.reasons) console.error(`  ✗ ${reason}\n`);
process.exit(1);
