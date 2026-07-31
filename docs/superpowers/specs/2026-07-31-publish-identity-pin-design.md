# Pinning the publish identity — design

*2026-07-31. Slice: make it structurally impossible for `npm publish` to send this
repo's packages anywhere but `registry.npmjs.org`, under `juliankrispel`, and only
for packages deliberately marked as releasable.*

---

## 0 — The finding that started this

The question asked was "pin down the user we want to use for publishing so that it
never accidentally publishes to a wrong user." Probing the actual configuration found
something worse than a wrong user: a wrong *registry*, live on the machine, today.

Three facts, each verified rather than assumed:

**(1) npm does not walk up the tree for `.npmrc`.** It reads `./.npmrc` in the cwd,
then user config. Probe, run 2026-07-31:

```
/tmp/probe        (.npmrc: registry=https://example.invalid/)  -> https://example.invalid/
/tmp/probe/sub    (no .npmrc)                                  -> falls through to user config
```

**(2) User config now names an employer's private registry as the default.**
`~/.npmrc` was 74 bytes at 12:10 and 2017 bytes at 12:34 — it changed *during the
conversation that produced this spec*, with the signature of `aws codeartifact login
--tool npm` run from a work terminal:

```
//registry.npmjs.org/:_authToken=<redacted>
registry=https://example-corp-000000000000.d.codeartifact.us-east-1.amazonaws.com/npm/npm/
//example-corp-000000000000.d.codeartifact.us-east-1.amazonaws.com/npm/npm/:_authToken=<redacted>
```

It sets the **default** registry, not a scoped one. Every npm operation outside a
directory holding its own `.npmrc` now resolves there.

**(3) The repo's only protection is a file git does not carry.** `.npmrc` at the repo
root pins `registry=https://registry.npmjs.org`, but `.gitignore:2` ignores it. It
exists in the primary checkout and nowhere else — not in worktrees, not in a fresh
clone, not on a second machine.

Composed, as measured:

| cwd | resolves to |
|---|---|
| `projects/zettel` (primary checkout root) | `registry.npmjs.org` |
| `projects/zettel/tools/zettel-cli` | **private CodeArtifact** |
| any worktree, any fresh clone, any other machine | **private CodeArtifact** |

`tools/zettel-cli` is the directory holding the only publishable package, and the
directory a person naturally `cd`s into to publish it. npm states the consequence in
its own voice — `npm publish --dry-run --ignore-scripts`, run there today:

```
npm notice name: zettel
npm notice version: 0.1.0
npm notice Publishing to https://example-corp-000000000000.d.codeartifact.us-east-1.amazonaws.com/npm/npm/ with tag latest and default access (dry-run)
```

**That line is the red baseline for this slice.** The work is done when it reads
`registry.npmjs.org` while `~/.npmrc` still says CodeArtifact.

### The second exposure: the unclaimed scope

A survey of every manifest in the workspace:

| | packages | state |
|---|---|---|
| Publishable, intended | `zettel` (tools/zettel-cli) | `0.1.0`, live on npmjs, maintainer `juliankrispel <julian@jkrsp.com>` |
| Publishable, **not intended** | `@zettel/`{`editor`, `editor-core`, `model`, `projection`, `view-dom`, `marginalia`, `fuzz`, `island-comment`, `island-figure`, `island-gloss`, `island-table`} | 11 packages, `private` unset, version `0.0.0`, no `publishConfig` |
| Fenced already | `@zettel-tools/*` (butler, collab-proto, homepage, md-import, newsprint), `@zettel/test-islands` | `private: true` |

All 11 `@zettel/*` names were checked against npmjs on 2026-07-31: **none exist.** The
scope is unclaimed. This matters because it removes the accident's natural brake — a
wrong account publishing over a name it does not own gets a 403, but a wrong account
publishing an *unclaimed* name succeeds. A stray `npm publish -ws` would create eleven
`0.0.0` packages, and npm does not permit unpublishing after 72 hours.

---

## 1 — What is being built

Four layers, ordered by how hard they are to defeat. The ordering is the design: the
layers that cannot be bypassed carry the load, and the convenient one is explicitly
labelled as a convenience.

### Layer 1 — `publishConfig` (the wall against the wrong registry)

Every manifest that is genuinely publishable gains:

```json
"publishConfig": {
  "registry": "https://registry.npmjs.org/",
  "access": "public"
}
```

Today that is exactly one file, `tools/zettel-cli/package.json`.

Why this is the load-bearing layer: `publishConfig` is **tracked in git**, so it travels
to every worktree, clone and machine; it is applied by npm at publish time and overrides
all `.npmrc` resolution, so cwd stops mattering; and it is **not** a lifecycle script, so
`--ignore-scripts` does not touch it. It fixes the exact defect in § 0 rather than
detecting it.

`access: "public"` is redundant for the unscoped `zettel` name and stated anyway, so the
field means the same thing on the day a scoped package joins the list.

### Layer 2 — `private: true` (the wall against the wrong package)

The 11 `@zettel/*` packages at `0.0.0` gain `"private": true`.

npm hard-refuses to publish a private package. This is not a check that can be argued
with, skipped, or mis-configured, and it is the correct statement of fact: these
packages are not released. When one genuinely ships, deleting its `private` line is a
one-line diff that shows up in review, and Layer 4 will then require it to declare a
`publishConfig` and join the allowlist before it can go anywhere.

Risk to manage: `private: true` must not disturb pnpm workspace linking, `tsc -b`, or
vitest collection. `@zettel/test-islands` and all five `@zettel-tools/*` packages are
already private and work, which is evidence but not proof; the plan verifies by running
the suite (§ 3).

### Layer 3 — `prepublishOnly` preflight (the check against the wrong account)

Two new files:

`scripts/publish-identity.mjs` — the single source of truth, imported by both the
preflight and the gate so the two can never drift:

```js
export const REGISTRY = "https://registry.npmjs.org/";
export const NPM_USER = "juliankrispel";
export const PUBLISHABLE = new Set(["zettel"]);
```

`scripts/preflight-publish.mjs` — run with cwd set to the package being published
(npm's contract for lifecycle scripts). It refuses, with a nonzero exit and a message
naming both the mismatch and the fix, unless all four hold:

1. the manifest's `name` is in `PUBLISHABLE`;
2. its `version` is not `0.0.0`;
3. the manifest's own `publishConfig.registry` is `REGISTRY`;
4. `npm whoami --registry=<REGISTRY>` is `NPM_USER`.

Check 3 reads the **manifest**, not `npm config get registry`. That distinction is
load-bearing: `npm config get` does not apply `publishConfig` — only the publish command
does — so asking npm for the registry would report the ambient CodeArtifact value even
when Layer 1 is correctly in place, and the preflight would refuse every legitimate
publish. What the preflight is actually confirming is that Layer 1's wall is present and
intact in the package about to ship.

Wired in `tools/zettel-cli/package.json` as
`"prepublishOnly": "node ../../scripts/preflight-publish.mjs"`. `prepublishOnly` runs
before `prepack`, so a refusal costs nothing and builds nothing.

Check 4 is the one that answers the question as originally asked. Note what it is worth:
because the `zettel` name is owned by `juliankrispel`, a wrong npmjs account already
gets a 403 from the registry. The preflight's value is that it fails *early and legibly*
— naming the logged-in account — rather than after a build, in a 403 body.

### Layer 4 — the class gate (the wall against the next package)

`scripts/publish-fences.test.ts`, a vitest suite. It walks every `package.json` under
`packages/` and `tools/`, and for each one where `private !== true` asserts that the
name is in `PUBLISHABLE` and that `publishConfig.registry === REGISTRY` and
`publishConfig.access === "public"`.

This is the layer that keeps the slice true after the slice ends. A package added six
months from now cannot silently join the publishable set: it is private, or it is
declared, or the suite is red. `scripts/**/*.test.ts` is already in
`vitest.config.ts`'s `include`, so the gate runs from the command everyone types and
satisfies `test-files-are-reachable.test.ts` without any new wiring.

Following that gate's own precedent: **no allowlist of exceptions.** Ship with zero, so
adding the first one has to be an argued decision.

---

## 2 — What this deliberately does not do

Stated plainly, because a fence whose gaps are undocumented reads as a fence without
gaps.

- **`--ignore-scripts` bypasses Layer 3.** It does not bypass Layers 1, 2 or 4. This is
  why the account check is the *thinnest* layer and not the design's centre.
- **So does `npm publish <tarball>`.** Publishing a packed tarball rather than a directory
  skips lifecycle scripts entirely — verified in npm 10.9.7's source,
  `lib/commands/publish.js:96`, where the lifecycle branch is gated on
  `spec.type === 'directory'`. Neither of these is something a normal `cd` and `npm
  publish` reaches by accident; both require deliberately typing an unusual invocation.
- **An explicit `--registry=` flag beats `publishConfig`.** Also verified in
  `lib/commands/publish.js:216-221`: the CLI filters `publishConfig` keys out of the
  options it applies whenever the same key is also passed as a flag. The preflight would
  not catch this either, because Check 3 reads the registry from the manifest, not from
  what npm is about to actually use.
- **Install-time resolution is not fixed.** A fresh clone or worktree still resolves
  *dependencies* from CodeArtifact, because the root `.npmrc` is gitignored and npm does
  not walk up. That is a real adjacent issue with a different blast radius (what comes
  in, not what goes out) and it is out of scope here. Recorded so it is not mistaken for
  solved.
- **No provenance.** `--provenance` requires CI with OIDC; publishing was decided to stay
  a by-hand act on the laptop. The runbook's Phase 4 note about `--provenance` therefore
  stays a future item, not a gap in this slice.
- **Nothing is published, and no remote is pushed.** Publishing remains Julian's act
  alone, as row 23 records.

### Out-of-band, for the operator

Not code, not this slice, worth doing: enable 2FA for write actions on the npm account
(`npm profile enable-2fa auth-and-writes`). It is the only measure that survives a
stolen token, which no amount of repo configuration can address.

---

## 3 — Verification

The slice is proved by the baseline flipping, not by the tests being green.

**G1 — the registry flips (the red-first proof).** `npm publish --dry-run
--ignore-scripts` in `tools/zettel-cli`, with `~/.npmrc` still naming CodeArtifact,
must print `Publishing to https://registry.npmjs.org/`. The same command printed the
CodeArtifact URL before the change (§ 0), so this gate is proved capable of failing by
the baseline itself rather than by a manufactured red.

**G2 — the fence is proved, not assumed.** Deleting `publishConfig` from
`tools/zettel-cli/package.json` must return G1 to CodeArtifact. Proving the gate red is
not the same as proving it red *for the right reason*.

**G3 — private means refused.** A real publish of a newly-private package must throw
`EPRIVATE`.

**`npm publish --dry-run` cannot prove this, and the first draft of this spec wrongly
said it could.** Read from the installed npm 10.9.7 rather than assumed:
`lib/commands/publish.js:136` throws `EPRIVATE` only under `if (workspace &&
manifest.private)` — the npm-workspaces iteration path, and this repo uses
`pnpm-workspace.yaml`, so `workspace` is falsy. The guard that actually applies is
`libnpmpublish/lib/publish.js:15`, the first statement of `publish()`, which
`lib/commands/publish.js:161` reaches only inside `if (!dryRun)`. A dry run therefore
exits 0 on a private package and prints a normal "Publishing to" notice.

The wall is real — `libnpmpublish` refuses before any network call — but it is invisible
to the cheap observation. G3 is proved instead by calling `libnpmpublish`'s `publish()`
in-process with the real manifest and asserting it throws `EPRIVATE`, which reaches the
guard without reaching the network.

This distinction matters beyond the gate: anyone verifying the fence later will reach for
`--dry-run`, see exit 0, and conclude the fence is broken. Task 6 records the caveat in
the runbook for that reason.

**G4 — the class gate catches a newcomer.** Adding a manifest with `private` unset and
no `publishConfig` turns `scripts/publish-fences.test.ts` red; removing it returns green.

**G5 — the preflight refuses each of its four conditions**, exercised directly rather
than through a publish: a name outside `PUBLISHABLE`, a `0.0.0` version, a manifest whose
`publishConfig.registry` is absent or wrong, and a `whoami` that is not `NPM_USER`.

**G6 — nothing else broke.** Full suite green at the numbers row 23 recorded (vitest
923 pass / 6 skip; zettel-cli 235; butler 30; collab-proto 87; homepage 159 + 1 skip),
plus `tsc -b` showing exactly the two pre-existing errors and no third.

**Verification environment.** This worktree has no `node_modules` at all — not at the
root, not per-package. Nothing can be run here until the primary checkout's links are
additively mirrored; `pnpm install` from a worktree is prohibited (it rewrites the
primary's store links). Establishing a runnable worktree is therefore the plan's first
task, not an assumption inside a later one.

---

## 4 — Files touched

| file | change |
|---|---|
| `tools/zettel-cli/package.json` | + `publishConfig`, + `prepublishOnly` |
| `packages/{editor,editor-core,model,projection,view-dom,marginalia,fuzz,island-comment,island-figure,island-gloss,island-table}/package.json` | + `"private": true` (11 files) |
| `scripts/publish-identity.mjs` | new — the constants, single source of truth |
| `scripts/preflight-publish.mjs` | new — the four refusals |
| `scripts/publish-fences.test.ts` | new — the class gate |
| `docs/publishing-runbook.md` | Phase 4 updated: what is fenced, and how to release a `@zettel/*` package deliberately |
