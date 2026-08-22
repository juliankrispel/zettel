import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// THE OLD TOPOLOGY MUST NOT COME BACK. One process per document meant a launcher, a per-document
// lock, a single-name router, a CLI-side hold, and a bundled entry; serve.ts named that shape
// transitional so it would be removed rather than settle in, and row 73 removed it. This gate
// reads SOURCE, not behaviour: the defect it guards is the EXISTENCE of a second lifecycle,
// which no behavioural probe can see until two routers disagree about which document a request
// means. Run red against the pre-deletion tree before the deletion landed.

const BUTLER_SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const CLI = join(BUTLER_SRC, "..", "..", "zettel-cli");

test("no per-document launcher or lock exists", () => {
  assert.ok(!existsSync(join(BUTLER_SRC, "index.ts")), "butler/src/index.ts is the retired launcher");
  assert.ok(!existsSync(join(BUTLER_SRC, "lock.ts")), "butler/src/lock.ts is the retired per-document lock");
});

test("server.ts holds no createButler — serveRoots owns the only name-splitting router", () => {
  const src = readFileSync(join(BUTLER_SRC, "server.ts"), "utf8");
  assert.ok(
    !src.includes("createButler"),
    "a second router deciding which document a request means is the defect serve.ts named",
  );
});

test("the butler package offers no process of its own", () => {
  const pkg = JSON.parse(readFileSync(join(BUTLER_SRC, "..", "package.json"), "utf8")) as {
    bin?: unknown; scripts?: Record<string, string>;
  };
  assert.equal(pkg.bin, undefined, "no bin: nothing launches a per-document butler");
  assert.equal(pkg.scripts?.["start"], undefined, "no start script either");
});

test("the CLI neither bundles nor holds a butler entry or hold", () => {
  assert.ok(
    !readFileSync(join(CLI, "build.mjs"), "utf8").includes("butler.js"),
    "build.mjs must not produce dist/butler.js",
  );
  assert.ok(
    !readFileSync(join(CLI, "src", "paths.ts"), "utf8").includes("butlerEntry"),
    "paths.ts must not point at a butler entry",
  );
  assert.ok(!existsSync(join(CLI, "src", "butler-hold.ts")), "the hold died with the lifecycle");
});
