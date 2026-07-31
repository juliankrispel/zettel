# Publish Identity Pin — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make it structurally impossible for `npm publish` to send this repo's packages anywhere but `registry.npmjs.org`, under `juliankrispel`, and only for packages deliberately marked releasable.

**Architecture:** Four layers ordered by how hard they are to defeat — `publishConfig` (tracked in git, applied by npm itself, survives `--ignore-scripts`), `private: true` (refused by npm itself), a `prepublishOnly` preflight (legible early failure, bypassable), and a vitest class gate (keeps the fence true after this slice ends). The preflight splits into a **pure decision function** and a thin I/O shell so its four refusals can be tested without touching the network.

**Tech Stack:** Node 22.22.2 / npm 10.9.7, pnpm workspaces (`packages/*` only), vitest 4.1.10, ESM throughout (`"type": "module"`).

**Spec:** `docs/superpowers/specs/2026-07-31-publish-identity-pin-design.md`

## Global Constraints

- **Never run `pnpm install` from this worktree.** It rewrites the primary checkout's store links. Task 1 mirrors links additively instead.
- **Never run a real `npm publish`.** Every publish command in this plan carries `--dry-run`. Publishing is Julian's act alone (task board row 23).
- **Never push to any remote.** Merging to local main is normal slice work; pushing is Julian-gated (CLAUDE.md).
- Exact constant values, copied verbatim from the spec: registry `https://registry.npmjs.org/`, npm user `juliankrispel`, publishable set `{ "zettel" }`.
- `~/.npmrc` currently defaults to `https://guru-495243515911.d.codeartifact.us-west-2.amazonaws.com/npm/npm/`. **Do not edit `~/.npmrc`** — its wrongness is the test fixture. Every gate below is meaningful only while it stays wrong. If it changes mid-slice, re-establish the baseline in Task 2 Step 1 before trusting Task 2's result.
- `tools/*` are **not** pnpm workspace members. `tools/zettel-cli` is standalone; `packages/*` are the workspace.

---

## File Structure

| file | responsibility |
|---|---|
| `scripts/publish-identity.mjs` | **new.** The constants (registry, user, publishable set) and one pure function `checkPublish(manifest, whoami)`. No I/O. Imported by the preflight *and* the gate, so they cannot drift. |
| `scripts/preflight-publish.mjs` | **new.** The I/O shell: read `./package.json`, run `npm whoami`, call `checkPublish`, print, exit 0/1. Wired as `prepublishOnly`. |
| `scripts/publish-identity.test.ts` | **new.** Unit gates for the pure function — the four refusals, no network. |
| `scripts/publish-fences.test.ts` | **new.** The class gate: every non-private manifest must be allowlisted and declare `publishConfig`. |
| `tools/zettel-cli/package.json` | **modify.** `+ publishConfig`, `+ prepublishOnly`. |
| `packages/{11}/package.json` | **modify.** `+ "private": true`. |
| `docs/publishing-runbook.md` | **modify.** Phase 4 rewritten: what is fenced, and the deliberate procedure for releasing a `@zettel/*` package. |

`scripts/**/*.test.ts` is already in `vitest.config.ts`'s `include`, so both new suites run from `pnpm test` and satisfy `scripts/test-files-are-reachable.test.ts` with no new wiring.

---

## Task 1: Make the worktree runnable, and record the baselines

This worktree has **no `node_modules` at all** — not at the root, not per-package. Tasks 3–6 cannot run a single test until this is done. Every workspace symlink in the primary checkout is **relative**, which is what makes an additive mirror safe: replayed inside the worktree, the same relative paths resolve to the *worktree's* packages, not the primary's.

The failure this task must not produce: a mirror whose `@zettel/*` links resolve into the **primary** checkout, which would silently test the wrong source tree. Step 4 exists solely to catch that.

**Files:**
- Create: `/private/tmp/claude-501/-Users-juliankrispel-projects-zettel/ef900a6d-612b-4fd5-9cbd-e08c02779cc5/scratchpad/mirror-node-modules.sh` (scratchpad, deliberately not tracked — see the follow-up note at the end of this plan)
- No repo files change in this task.

**Interfaces:**
- Consumes: nothing.
- Produces: a worktree where `pnpm test`, `pnpm typecheck` and `node --import tsx` all work; plus the recorded pre-change baseline numbers that Task 6 compares against.

- [ ] **Step 1: Write the mirror script**

Create the scratchpad file with exactly this content:

```bash
#!/usr/bin/env bash
# Additively mirror the primary checkout's node_modules into a worktree.
# Third-party packages are ABSOLUTE links to the primary's copies (shared, read-only).
# Workspace (@zettel/*) links are RELATIVE, replayed so they resolve inside the worktree.
# Never run `pnpm install` from a worktree: it rewrites the primary's store links.
set -euo pipefail

PRIMARY=/Users/juliankrispel/projects/zettel
WT=/Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin

cd "$WT"
mkdir -p node_modules/@zettel

# 1. third-party top-level entries + .bin + .pnpm -> absolute links into the primary
for entry in "$PRIMARY"/node_modules/*; do
  name=$(basename "$entry")
  [ "$name" = "@zettel" ] && continue
  ln -sfn "$entry" "node_modules/$name"
done
ln -sfn "$PRIMARY/node_modules/.bin"  node_modules/.bin
ln -sfn "$PRIMARY/node_modules/.pnpm" node_modules/.pnpm

# 2. workspace links at the root -> relative, into THIS worktree's packages
for pkg in packages/*; do
  ln -sfn "../../$pkg" "node_modules/@zettel/$(basename "$pkg")"
done

# 3. per-package links: replay the primary's structure verbatim (all relative already)
cd "$PRIMARY"
find packages/*/node_modules tools/*/node_modules -maxdepth 2 -type l 2>/dev/null |
while read -r link; do
  target=$(readlink "$link")
  mkdir -p "$WT/$(dirname "$link")"
  ln -sfn "$target" "$WT/$link"
done

echo "mirror complete"
```

- [ ] **Step 2: Run it**

```bash
bash /private/tmp/claude-501/-Users-juliankrispel-projects-zettel/ef900a6d-612b-4fd5-9cbd-e08c02779cc5/scratchpad/mirror-node-modules.sh
```

Expected: prints `mirror complete`, no errors.

- [ ] **Step 3: Verify the links resolve INSIDE the worktree**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin
readlink -f node_modules/@zettel/model
readlink -f packages/view-dom/node_modules/@zettel/model
readlink -f node_modules/vitest
```

Expected: the first two paths **must contain `publish-identity-pin`**. The third must point into the primary (`/Users/juliankrispel/projects/zettel/node_modules/...`) — third-party is shared on purpose.

If either of the first two lands in the primary checkout, STOP: the mirror is wrong and every later test result would be a lie about the wrong source tree. Delete `node_modules` in the worktree and re-derive.

- [ ] **Step 4: Prove the mirror with a real run**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin
pnpm test 2>&1 | tail -20
```

Expected: the suite runs to completion. Record the exact pass/skip/fail counts — this is the **pre-change baseline** Task 6 compares against. Row 23 recorded `923 pass / 6 skip` at the time it merged; this worktree is based on `a5c6a2e`, so the number may legitimately differ. **Trust the number you measure here, not the number in the board row.**

- [ ] **Step 5: Record the typecheck baseline**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin
pnpm typecheck 2>&1 | tail -20
```

Expected: exactly two pre-existing errors (task board row 25), no third. Record them verbatim.

- [ ] **Step 6: No commit**

Nothing in the repo changed. `git status --short` must be empty apart from ignored paths. Do not commit `node_modules`; confirm it is ignored:

```bash
git status --short
git check-ignore -v node_modules
```

---

## Task 2: Layer 1 — pin the registry in the manifest

The load-bearing layer. This is the one that fixes the defect rather than detecting it.

**Files:**
- Modify: `tools/zettel-cli/package.json`
- Test: none yet — the gate here is npm's own dry-run output. Task 5 adds the automated gate.

**Interfaces:**
- Consumes: nothing.
- Produces: `tools/zettel-cli/package.json` gains `publishConfig: { registry: "https://registry.npmjs.org/", access: "public" }`, which Task 4's preflight and Task 5's gate both assert on.

- [ ] **Step 1: Establish the red baseline**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin/tools/zettel-cli
npm publish --dry-run --ignore-scripts 2>&1 | grep "Publishing to"
```

Expected — and this is the whole point of the slice:

```
npm notice Publishing to https://guru-495243515911.d.codeartifact.us-west-2.amazonaws.com/npm/npm/ with tag latest and default access (dry-run)
```

If it already says `registry.npmjs.org`, something changed `~/.npmrc`. Check with `npm config get registry` from that directory. Do not proceed on a green baseline — the gate would prove nothing.

- [ ] **Step 2: Add publishConfig**

In `tools/zettel-cli/package.json`, insert after the `"license"` line:

```json
  "publishConfig": {
    "registry": "https://registry.npmjs.org/",
    "access": "public"
  },
```

The full field order becomes: `name`, `version`, `type`, `description`, `license`, `publishConfig`, `bin`, `files`, `scripts`, `engines`.

- [ ] **Step 3: Verify the flip (G1)**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin/tools/zettel-cli
npm config get registry
npm publish --dry-run --ignore-scripts 2>&1 | grep "Publishing to"
```

Expected: `npm config get registry` **still** prints the CodeArtifact URL — ambient config is untouched — while the publish line now prints:

```
npm notice Publishing to https://registry.npmjs.org/ with tag latest and public access (dry-run)
```

That divergence is the proof: the manifest overrode the environment.

- [ ] **Step 4: Prove the gate fails for the right reason (G2)**

Temporarily delete the `publishConfig` block, re-run the dry-run, confirm it returns to CodeArtifact, then restore it and confirm it returns to npmjs.

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin/tools/zettel-cli
# after deleting publishConfig:
npm publish --dry-run --ignore-scripts 2>&1 | grep "Publishing to"   # expect CodeArtifact
# after restoring it:
npm publish --dry-run --ignore-scripts 2>&1 | grep "Publishing to"   # expect registry.npmjs.org
```

Proving a gate can fail is not the same as proving it fails for the right reason. This step is the difference.

- [ ] **Step 5: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin
git add tools/zettel-cli/package.json
git commit -m "fix(publish): pin zettel's registry in the manifest, where cwd cannot reach it

npm does not walk up for .npmrc and ~/.npmrc defaults to a private CodeArtifact
registry, so \`npm publish\` from tools/zettel-cli named the wrong company as its
destination. publishConfig is tracked, applied by npm at publish time, and immune
to --ignore-scripts. Proved by npm's own dry-run flipping from CodeArtifact to
registry.npmjs.org with ambient config unchanged."
```

---

## Task 3: Layer 2 — mark the eleven unreleased packages private

**Files:**
- Modify (11 files): `packages/editor/package.json`, `packages/editor-core/package.json`, `packages/model/package.json`, `packages/projection/package.json`, `packages/view-dom/package.json`, `packages/marginalia/package.json`, `packages/fuzz/package.json`, `packages/island-comment/package.json`, `packages/island-figure/package.json`, `packages/island-gloss/package.json`, `packages/island-table/package.json`
- Do **not** touch: `packages/test-islands/package.json` and all five `tools/*/package.json` — already `private: true`.

**Interfaces:**
- Consumes: nothing.
- Produces: eleven manifests with `"private": true`, which Task 5's class gate skips and npm refuses to publish.

- [ ] **Step 1: Establish the red baseline on one package**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin/packages/model
npm publish --dry-run --ignore-scripts 2>&1 | tail -5
```

Expected: it **succeeds** as a dry run, reporting `name: @zettel/model`, `version: 0.0.0`, publishing to the CodeArtifact URL. That is the hazard, demonstrated. (`@zettel/model` does not exist on npmjs — checked 2026-07-31 — so a real run would create it.)

- [ ] **Step 2: Add `"private": true` to all eleven**

In each of the eleven files, add the line immediately after `"name"`. For example `packages/model/package.json` becomes:

```json
{
  "name": "@zettel/model",
  "private": true,
  ...
}
```

Apply the identical edit to all eleven. Do not change versions, exports, or any other field.

- [ ] **Step 3: Verify npm now refuses (G3)**

**CORRECTED MID-SLICE — the original text of this step was wrong.** It expected `npm
publish --dry-run` to fail on a private package. It does not, and the plan's author
assumed rather than checked. Verified against the installed npm 10.9.7:
`lib/commands/publish.js:136` throws `EPRIVATE` only under `if (workspace &&
manifest.private)` — the npm-workspaces path, which is dead here because this repo uses
`pnpm-workspace.yaml`. The guard that applies is `libnpmpublish/lib/publish.js:15`,
reached from `lib/commands/publish.js:161` only inside `if (!dryRun)`. So a dry run exits
0 and prints a normal notice.

The fence is real; the cheap observation just cannot see it. Prove it by reaching the
guard in-process, which stops before any network call:

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin/packages/model
node -e '
const { readFileSync } = require("node:fs");
const publish = require("/Users/juliankrispel/.nvm/versions/node/v22.22.2/lib/node_modules/npm/node_modules/libnpmpublish/lib/publish.js");
const manifest = JSON.parse(readFileSync("./package.json", "utf8"));
publish(manifest, Buffer.alloc(0), {}).then(
  () => { console.log("NOT REFUSED — fence is broken"); process.exit(1); },
  (err) => { console.log("refused with code:", err.code); process.exit(err.code === "EPRIVATE" ? 0 : 1); },
);
'; echo "exit=$?"
```

Expected: `refused with code: EPRIVATE` and `exit=0`.

Then record, for the report, what the misleading cheap check actually does:

```bash
npm publish --dry-run --ignore-scripts >/dev/null 2>&1; echo "dry-run exit=$?"
```

Expected: `dry-run exit=0` — documented precisely so nobody later reads it as a broken fence.

- [ ] **Step 4: Verify nothing in the workspace broke**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin
pnpm test 2>&1 | tail -20
pnpm typecheck 2>&1 | tail -20
```

Expected: identical to the Task 1 Step 4 / Step 5 baselines. `private: true` must not disturb pnpm workspace linking, vitest collection, or `tsc -b`. If any count moved, stop and diagnose before continuing — this is the one step in the slice with a real chance of collateral damage.

- [ ] **Step 5: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin
git add packages/*/package.json
git commit -m "fix(publish): the eleven unreleased @zettel packages say so in their manifests

All eleven sit at 0.0.0 and none exists on npmjs — the scope is unclaimed, so a
stray \`npm publish -ws\` would not 403, it would SUCCEED, creating eleven 0.0.0
packages that npm will not let anyone unpublish after 72 hours. private:true is
refused by npm itself, so unlike a lifecycle script it cannot be skipped.

Releasing one later is a deliberate one-line diff, which the class gate then
requires to declare a publishConfig and join PUBLISHABLE."
```

---

## Task 4: Layer 3 — the preflight, split pure from I/O

**Files:**
- Create: `scripts/publish-identity.mjs`
- Create: `scripts/preflight-publish.mjs`
- Test: `scripts/publish-identity.test.ts`
- Modify: `tools/zettel-cli/package.json` (add `prepublishOnly`)

**Interfaces:**
- Consumes: `tools/zettel-cli/package.json`'s `publishConfig` from Task 2.
- Produces, for Task 5 to import:
  - `REGISTRY: string` = `"https://registry.npmjs.org/"`
  - `NPM_USER: string` = `"juliankrispel"`
  - `PUBLISHABLE: Set<string>` = `new Set(["zettel"])`
  - `checkPublish(manifest, whoami) -> {ok: true} | {ok: false, reasons: string[]}` where `manifest` is a parsed `package.json` object and `whoami` is a handle string or `null`.

- [ ] **Step 1: Write the failing tests**

Create `scripts/publish-identity.test.ts`:

```ts
import { test, expect } from "vitest";
import { REGISTRY, NPM_USER, PUBLISHABLE, checkPublish } from "./publish-identity.mjs";

// A manifest that satisfies every condition; each test spoils exactly one field, so a
// failure names the condition that broke rather than "something is wrong".
const GOOD = {
  name: "zettel",
  version: "0.1.0",
  publishConfig: { registry: REGISTRY, access: "public" },
};

test("the real publishable manifest passes as the right user", () => {
  expect(checkPublish(GOOD, NPM_USER)).toEqual({ ok: true });
});

test("refuses a package that is not on the publishable list", () => {
  const verdict = checkPublish({ ...GOOD, name: "@zettel/model" }, NPM_USER);
  expect(verdict.ok).toBe(false);
  expect(verdict.reasons.join(" ")).toMatch(/not a publishable package/);
});

test("refuses the 0.0.0 workspace placeholder version", () => {
  const verdict = checkPublish({ ...GOOD, version: "0.0.0" }, NPM_USER);
  expect(verdict.ok).toBe(false);
  expect(verdict.reasons.join(" ")).toMatch(/0\.0\.0/);
});

test("refuses a manifest with no publishConfig at all", () => {
  const { publishConfig, ...noConfig } = GOOD;
  const verdict = checkPublish(noConfig, NPM_USER);
  expect(verdict.ok).toBe(false);
  expect(verdict.reasons.join(" ")).toMatch(/publishConfig\.registry is absent/);
});

test("refuses a manifest pinned at some other registry", () => {
  const verdict = checkPublish(
    { ...GOOD, publishConfig: { registry: "https://guru-495243515911.d.codeartifact.us-west-2.amazonaws.com/npm/npm/" } },
    NPM_USER,
  );
  expect(verdict.ok).toBe(false);
  expect(verdict.reasons.join(" ")).toMatch(/codeartifact/i);
});

test("refuses the wrong npm account", () => {
  const verdict = checkPublish(GOOD, "some-other-handle");
  expect(verdict.ok).toBe(false);
  expect(verdict.reasons.join(" ")).toMatch(/expected "juliankrispel"/);
});

test("refuses when npm whoami failed entirely", () => {
  const verdict = checkPublish(GOOD, null);
  expect(verdict.ok).toBe(false);
  expect(verdict.reasons.join(" ")).toMatch(/not logged in/);
});

test("reports every broken condition at once, not just the first", () => {
  const verdict = checkPublish({ name: "@zettel/model", version: "0.0.0" }, null);
  expect(verdict.ok).toBe(false);
  expect(verdict.reasons).toHaveLength(4);
});

test("PUBLISHABLE holds exactly the one package this repo releases today", () => {
  expect([...PUBLISHABLE]).toEqual(["zettel"]);
});
```

- [ ] **Step 2: Run to verify it fails**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin
pnpm vitest run scripts/publish-identity.test.ts
```

Expected: FAIL — cannot resolve `./publish-identity.mjs`.

- [ ] **Step 3: Write the pure module**

Create `scripts/publish-identity.mjs`:

```js
// The single source of truth for WHO may publish this repo's packages, WHERE to, and
// WHICH packages are releasable at all. Imported by both the prepublishOnly preflight
// (scripts/preflight-publish.mjs) and the class gate (scripts/publish-fences.test.ts),
// so the check a human runs and the check CI runs cannot drift apart.
//
// Why this exists, in one sentence: npm does NOT walk up the tree for .npmrc, and
// ~/.npmrc on the operator's machine defaults to an employer's CodeArtifact registry,
// so `npm publish` from tools/zettel-cli targeted the wrong company's registry until
// publishConfig pinned it. Full account:
// docs/superpowers/specs/2026-07-31-publish-identity-pin-design.md

export const REGISTRY = "https://registry.npmjs.org/";
export const NPM_USER = "juliankrispel";
export const PUBLISHABLE = new Set(["zettel"]);

/**
 * Pure — no I/O, no network. The caller reads the manifest and runs `npm whoami`; this
 * function only decides. That split is what lets every refusal below be tested without
 * a registry, a login, or a network.
 *
 * @param {{name?: string, version?: string, publishConfig?: {registry?: string}}} manifest
 *        a parsed package.json
 * @param {string|null} whoami the handle `npm whoami` reported, or null if it failed
 * @returns {{ok: true} | {ok: false, reasons: string[]}}
 */
export function checkPublish(manifest, whoami) {
  const reasons = [];
  const name = manifest?.name;
  const version = manifest?.version;
  const registry = manifest?.publishConfig?.registry;

  if (!PUBLISHABLE.has(name)) {
    reasons.push(
      `"${name}" is not a publishable package. Publishable: ${[...PUBLISHABLE].join(", ")}. ` +
        `If it is genuinely ready to release, add it to PUBLISHABLE in scripts/publish-identity.mjs ` +
        `and give it a publishConfig — deliberately, in a reviewable commit.`,
    );
  }

  if (!version || version === "0.0.0") {
    reasons.push(
      `version is ${version ? `"${version}"` : "missing"} — 0.0.0 is the workspace placeholder, not a release.`,
    );
  }

  if (registry !== REGISTRY) {
    reasons.push(
      `publishConfig.registry is ${registry === undefined ? "absent" : `"${registry}"`}, expected "${REGISTRY}". ` +
        `Without it npm resolves the registry from .npmrc — which on this machine defaults to a private ` +
        `CodeArtifact registry, and npm does NOT walk up the tree to find the repo root's .npmrc.`,
    );
  }

  if (whoami !== NPM_USER) {
    reasons.push(
      `npm whoami is ${whoami === null ? "not logged in (or the registry was unreachable)" : `"${whoami}"`}, ` +
        `expected "${NPM_USER}". Run: npm login --registry=${REGISTRY}`,
    );
  }

  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}
```

- [ ] **Step 4: Run to verify it passes**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin
pnpm vitest run scripts/publish-identity.test.ts
```

Expected: 9 passed.

- [ ] **Step 5: Write the I/O shell**

Create `scripts/preflight-publish.mjs`:

```js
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
```

- [ ] **Step 6: Wire it, and see it pass on the real package**

Add to `tools/zettel-cli/package.json`'s `scripts` block, before `"build"`:

```json
    "prepublishOnly": "node ../../scripts/preflight-publish.mjs",
```

Then run it exactly as npm would:

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin/tools/zettel-cli
node ../../scripts/preflight-publish.mjs; echo "exit=$?"
```

Expected: `publish preflight OK — zettel@0.1.0 → https://registry.npmjs.org/ as juliankrispel` and `exit=0`. If `npm whoami` reports something else, that is a true finding, not a bug — report it rather than adjusting the constant.

- [ ] **Step 7: See it refuse on a package that must never publish**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin/packages/model
node ../../scripts/preflight-publish.mjs; echo "exit=$?"
```

Expected: `exit=1`, with refusals naming both the non-publishable name and the `0.0.0` version.

- [ ] **Step 8: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin
git add scripts/publish-identity.mjs scripts/preflight-publish.mjs scripts/publish-identity.test.ts tools/zettel-cli/package.json
git commit -m "feat(publish): a preflight that refuses, and says which of the four things is wrong

Pure decision function + thin I/O shell, so all four refusals — wrong name,
placeholder version, wrong registry, wrong account — are tested without a
network, a login, or a registry. The account check is the one that answers the
question as originally asked; it is also the thinnest layer, since
--ignore-scripts skips it. The comment in the file says so."
```

---

## Task 5: Layer 4 — the class gate

The layer that keeps the fence true after this slice ends. Following the precedent of `scripts/test-files-are-reachable.test.ts`: **no allowlist of exceptions**, so adding the first one has to be an argued decision.

**Files:**
- Create: `scripts/publish-fences.test.ts`

**Interfaces:**
- Consumes: `REGISTRY` and `PUBLISHABLE` from `scripts/publish-identity.mjs` (Task 4).
- Produces: nothing consumed downstream.

- [ ] **Step 1: Write the failing test**

Create `scripts/publish-fences.test.ts`:

```ts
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
  }

  expect(offenders).toEqual([]);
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
```

- [ ] **Step 2: Run to verify it passes on the current tree**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin
pnpm vitest run scripts/publish-fences.test.ts
```

Expected: 3 passed. (Tasks 2 and 3 already put the tree in the state this asserts — the red proof is Step 3, not this step.)

- [ ] **Step 3: Prove the gate is capable of failing (G4)**

Create a decoy manifest with `private` unset and no `publishConfig`:

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin
mkdir -p packages/decoy
printf '{\n  "name": "@zettel/decoy",\n  "version": "0.0.0",\n  "type": "module"\n}\n' > packages/decoy/package.json
pnpm vitest run scripts/publish-fences.test.ts
```

Expected: FAIL, with an offender line naming `packages/decoy/package.json` and `"@zettel/decoy" is publishable ... but is not in PUBLISHABLE`.

Then prove it goes green for the right reason — add `"private": true` to the decoy and re-run (expect PASS) — and finally remove the decoy entirely:

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin
rm -rf packages/decoy
pnpm vitest run scripts/publish-fences.test.ts
git status --short   # must be clean of any decoy trace
```

Expected: 3 passed, no `packages/decoy` anywhere.

- [ ] **Step 4: Confirm the gate is reached by the runner everyone types**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin
pnpm vitest run scripts/test-files-are-reachable.test.ts
```

Expected: PASS — both new suites are under `scripts/**/*.test.ts`, which `vitest.config.ts` already includes. A gate no runner reaches is documentation wearing a test's clothes.

- [ ] **Step 5: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin
git add scripts/publish-fences.test.ts
git commit -m "test(publish): a package is either private or declared — no third state

npm makes packages publishable by DEFAULT, which is how eleven 0.0.0 packages sat
one command away from claiming an unclaimed scope. This gate inverts that default
for every manifest under packages/ and tools/, and ships with no exceptions list
so the first exception has to be argued. Red-proved with a decoy manifest, then
proved green for the right reason by fencing the decoy rather than deleting it."
```

---

## Task 6: The runbook, and the whole-slice verification

**Files:**
- Modify: `docs/publishing-runbook.md` (Phase 4)

**Interfaces:**
- Consumes: everything above.
- Produces: the slice's final numbers.

- [ ] **Step 1: Rewrite Phase 4 of the runbook**

Replace the existing `## Phase 4 — npm **[operator, slice boundary]**` section (lines 57–65) with:

````markdown
## Phase 4 — npm **[operator, slice boundary]**

**The fence is in place** (2026-07-31, `docs/superpowers/specs/2026-07-31-publish-identity-pin-design.md`).
What it guarantees, and what it does not:

- `tools/zettel-cli/package.json` carries `publishConfig` pinning
  `https://registry.npmjs.org/` and `access: public`. This is tracked in git, so it holds
  in worktrees, fresh clones and on other machines — unlike the repo root's `.npmrc`,
  which is gitignored and which npm does not walk up the tree to find anyway.
- All eleven `@zettel/*` packages are `private: true`. A real publish throws `EPRIVATE`
  from `libnpmpublish`, before any network call.
  **Do not try to verify this with `npm publish --dry-run` — it exits 0 and prints a
  normal "Publishing to" notice.** npm's private guard sits inside `libnpmpublish`, which
  `lib/commands/publish.js` only calls when NOT dry-running; the check in the command
  itself is gated on npm-workspaces, which this repo does not use (it uses
  `pnpm-workspace.yaml`). The fence is real, the cheap check just cannot see it.
- `prepublishOnly` runs `scripts/preflight-publish.mjs`, which refuses unless the package
  is allowlisted, its version is not `0.0.0`, its registry is pinned, and
  `npm whoami` is `juliankrispel`. **`npm publish --ignore-scripts` skips this.**
- `scripts/publish-fences.test.ts` fails the suite if any manifest becomes publishable
  without being declared.

**To publish `zettel`:**

```sh
cd tools/zettel-cli
npm publish          # preflight runs; publishConfig picks the registry
```

**To release a `@zettel/*` package for the first time**, deliberately, in one reviewable commit:

1. remove `"private": true` from its `package.json`;
2. add the same `publishConfig` block `tools/zettel-cli` has;
3. set a real version (not `0.0.0`);
4. add its name to `PUBLISHABLE` in `scripts/publish-identity.mjs`;
5. `pnpm vitest run scripts/publish-fences.test.ts` must be green before you publish.

- [ ] Still open: `--provenance`. It needs CI with OIDC, and publishing was decided to
      stay a by-hand act on the laptop. Revisit only if publishing moves to GitHub Actions.
- [ ] Still open: the fate of bare `zettel@0.0.1` from 2019 — leave as a historical marker
      (recommended; it is part of the provenance story). Do not unpublish.
- [ ] Still open, different blast radius: a fresh clone or worktree resolves *dependencies*
      from CodeArtifact too, for the same gitignored-`.npmrc` reason. Not fixed here.
- [ ] Operator, out of band: `npm profile enable-2fa auth-and-writes`. It is the only
      measure that survives a stolen token, which no repo configuration can address.
````

Keep the existing Phase 4 bullet about `repository`/`homepage`/`bugs` fields — it is unrelated to this slice and still open.

- [ ] **Step 2: Full verification against the Task 1 baselines**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin
pnpm test 2>&1 | tail -20
pnpm typecheck 2>&1 | tail -20
```

Expected: the Task 1 counts **plus** the 12 new tests (9 from `publish-identity.test.ts`, 3 from `publish-fences.test.ts`), zero failures; typecheck showing exactly the two pre-existing errors and no third.

- [ ] **Step 3: Re-prove the headline gate end to end**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin/tools/zettel-cli
npm config get registry
npm publish --dry-run 2>&1 | grep -E "preflight|Publishing to"
```

Expected: `npm config get registry` still prints the CodeArtifact URL; the preflight prints OK; the publish line prints `Publishing to https://registry.npmjs.org/`. Note this run **omits** `--ignore-scripts`, so it exercises the preflight and the build together — the real path.

- [ ] **Step 4: Confirm the record was never touched**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin
git status --short
ls site/homepage.zettel/txns | wc -l
```

Expected: no changes under `site/`, and the txn count unchanged from the start of the slice.

- [ ] **Step 5: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/publish-identity-pin
git add docs/publishing-runbook.md
git commit -m "docs(runbook): Phase 4 says what is fenced, and how to unfence deliberately

Plus the three things the fence does not do, written down where the person about
to publish will read them: --ignore-scripts skips the preflight, install-time
resolution still reaches CodeArtifact, and 2FA is the operator's own step."
```

---

## Self-Review

**Spec coverage.** § 0's finding → Task 2 Step 1 (baseline) and Task 6 Step 3 (final proof). § 1 Layer 1 → Task 2. Layer 2 → Task 3. Layer 3 → Task 4. Layer 4 → Task 5. § 2's "what this does not do" → Task 6 Step 1, written into the runbook rather than left in the spec. § 3's G1 → Task 2 Step 3; G2 → Task 2 Step 4; G3 → Task 3 Step 3; G4 → Task 5 Step 3; G5 → Task 4 Steps 1–4, 7; G6 → Task 6 Step 2. § 3's verification-environment note → Task 1. § 4's file table → the File Structure table above, matching row for row.

**Placeholder scan.** No TBDs, no "add error handling", no "similar to Task N". Every code step carries the literal content. The only deliberately-unspecified value is the Task 1 baseline test count, which is *measured* rather than asserted — with an explicit instruction to trust the measurement over the board row, because asserting a number the plan's author guessed is how a plan becomes a defect source.

**Type consistency.** `checkPublish(manifest, whoami)` is defined in Task 4 Step 3 and called with that arity in Task 4 Step 1's tests and Task 4 Step 5's shell. `REGISTRY`, `NPM_USER`, `PUBLISHABLE` are exported once (Task 4 Step 3) and imported in Task 4 Step 1 and Task 5 Step 1 under those exact names. The verdict shape `{ok: true} | {ok: false, reasons: string[]}` is consumed consistently in both the tests and the shell.

---

## Follow-up, deliberately not in this slice

`scripts/mirror-worktree-node-modules.sh` (Task 1) lives in the scratchpad rather than the repo. It is genuinely reusable — this is at least the second time a worktree's missing or stale `node_modules` has blocked a slice — but committing it is scope the spec does not cover. Worth its own small slice, together with the install-time registry issue, since both are about making a fresh checkout behave.
