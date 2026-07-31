import { test, expect } from "vitest";
import { globSync, readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { REGISTRY, PUBLISHABLE } from "./publish-identity.mjs";

// A PACKAGE IS PUBLISHABLE BY DEFAULT. That is npm's rule, not a choice this repo made,
// and it is how eleven 0.0.0 packages sat one `npm publish -ws` away from claiming an
// unclaimed scope forever. This gate inverts the default: a manifest is either private,
// or it is declared — allowlisted AND pinned to a registry. There is no third state and
// deliberately no exceptions list.
//
// Reads configuration; re-implements none of it. The globs below are the same shape the
// pnpm workspace and the repo layout already use.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function manifests() {
  return globSync(["packages/*/package.json", "tools/*/package.json"], { cwd: repoRoot }).sort();
}

test("every manifest is either private or fully declared", () => {
  const offenders: string[] = [];

  for (const rel of manifests()) {
    const pkg = JSON.parse(readFileSync(resolve(repoRoot, rel), "utf8"));
    if (pkg.private === true) continue;

    if (!PUBLISHABLE.has(pkg.name)) {
      offenders.push(
        `${rel}: "${pkg.name}" is publishable (private is not true) but is not in PUBLISHABLE. ` +
          `Either add "private": true, or add it to scripts/publish-identity.mjs deliberately.`,
      );
      continue;
    }
    if (pkg.publishConfig?.registry !== REGISTRY) {
      offenders.push(`${rel}: publishConfig.registry is ${JSON.stringify(pkg.publishConfig?.registry)}, expected ${JSON.stringify(REGISTRY)}`);
    }
    if (pkg.publishConfig?.access !== "public") {
      offenders.push(`${rel}: publishConfig.access is ${JSON.stringify(pkg.publishConfig?.access)}, expected "public"`);
    }
    if (pkg.scripts?.prepublishOnly !== "node ../../scripts/preflight-publish.mjs") {
      offenders.push(
        `${rel}: scripts.prepublishOnly is ${JSON.stringify(pkg.scripts?.prepublishOnly)}, expected ` +
          `"node ../../scripts/preflight-publish.mjs". A declared package with publishConfig but no ` +
          `prepublishOnly ships without the account preflight — add the script tools/zettel-cli has.`,
      );
    }
  }

  expect(offenders).toEqual([]);
});

test("the packages glob actually found manifests (not silently empty)", () => {
  // The test above only inspects what manifests() returns. If packages/*/package.json ever
  // matched nothing — repo reorganized, glob typo'd — that test would pass having checked
  // zero files. PUBLISHABLE's one member lives under tools/, which the "every name in
  // PUBLISHABLE is a real manifest" test below already exercises; this guards the other half.
  // Floor, not an exact count: 12 manifests exist under packages/ today, but a legitimate new
  // or removed package shouldn't break this test the way a hardcoded 12 would.
  const packageManifests = manifests().filter((rel) => rel.startsWith("packages/"));
  expect(packageManifests.length).toBeGreaterThanOrEqual(10);
});

test("every name in PUBLISHABLE is a real manifest in this repo", () => {
  const names = manifests().map((rel) => JSON.parse(readFileSync(resolve(repoRoot, rel), "utf8")).name);
  for (const publishable of PUBLISHABLE) {
    expect(names).toContain(publishable);
  }
});

test("the eleven @zettel packages are fenced, not merely absent from the allowlist", () => {
  // Named explicitly: a package silently deleted or renamed should fail this, because the
  // fence being "satisfied" by a manifest that no longer exists is not the same as fenced.
  const fenced = [
    "editor", "editor-core", "model", "projection", "view-dom", "marginalia",
    "fuzz", "island-comment", "island-figure", "island-gloss", "island-table",
  ];
  const actual = fenced.map((short) => {
    const pkg = JSON.parse(readFileSync(resolve(repoRoot, `packages/${short}/package.json`), "utf8"));
    return { pkg: short, private: pkg.private };
  });
  expect(actual).toEqual(fenced.map((short) => ({ pkg: short, private: true })));
});
