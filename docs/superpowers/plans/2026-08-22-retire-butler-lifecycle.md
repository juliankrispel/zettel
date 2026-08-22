# Retire the Per-Document Butler Lifecycle (Row 73) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Delete the old one-process-per-document Butler lifecycle (launcher, lock, `createButler` router, CLI hold/decision module, bundled `butler.js`, package bin/start) with every G-1–G-7 temporal-law gate either argued dead or ported to `serveRoots`, and a structural gate that keeps the old topology from returning.

**Architecture:** `serveRoots` (`tools/butler/src/serve.ts:134`) is the only server; `createRecord` (`tools/butler/src/server.ts:625`) is the shared per-record machinery and survives untouched. Everything that existed only to give one document its own process dies. Tests whose *subject* survives (record wire, parks, roster, seat grammar, branch routing, idle countdown, watch transport, sneakernet gates, newsprint recovery) are ported onto `serveRoots` **before** the deletion commit; tests whose subject is the old lifecycle itself die with it, each named in the ledger.

**Tech Stack:** Node `node --test` native runner (butler: bare node type-stripping, NO tsx; zettel-cli and collab-proto: `node --import tsx --test`), Playwright for the one newsprint e2e file, pnpm workspace (never run pnpm inside the worktree).

**Spec:** Task board row 73 (`docs/task-board.md:303`) is the spec; `docs/superpowers/specs/2026-08-11-edit-holds-its-butler-design.md` defines G-1–G-5; `docs/superpowers/plans/2026-08-13-one-window-test-translation.md:186` records the prior disposition ("G-1 dies, G-2 inverts, G-6 needs a new seam, G-7 translates"); `tools/butler/src/serve.ts:26-32` is the death warrant ("TRANSITIONAL DUPLICATION, NAMED SO IT GETS REMOVED").

## Global Constraints

- One branch only: `cc/retire-butler-lifecycle`, worktree `.worktrees/retire-butler-lifecycle` (absolute path on `git worktree add` — a relative path nests under a persisted cwd).
- Never run any `pnpm` verb inside the worktree (it deletes node_modules). Mirror node_modules additively from the primary; verify with `realpath` that workspace packages under test resolve **inside the worktree** before trusting any green.
- `git rm` only in this branch. Never `git add -A`/`git add .` — stage explicit paths.
- Rows 78–82 stay frozen: anything this slice uncovers is reported, not fixed.
- Suite counts are **measured at the merge base first**, and every expected deletion is counted, so shrinkage is asserted, never inferred.
- The dateline of any record is Julian's; no records are touched by this slice at all.
- zettel-cli user-visible change (the shipped `dist/butler.js` disappears from the tarball) ⇒ **minor** version bump + CHANGELOG entry in the same commit (`test/version.test.ts` enforces entry/version agreement).
- Nothing is merged without Julian's word; nothing is pushed, ever.

## Known baselines and counts (measured 2026-08-22 during planning, re-measure at merge base in Task 0)

- butler: 16 test files, 177 `test(` calls, `node --test test/*.test.ts`.
- zettel-cli: `node --import tsx --test test/*.test.ts` (recent main: 1065 pass — re-measure).
- collab-proto: `node --import tsx --test test/*.test.ts`; `gates.test.ts` = 3 tests on `createButler`.
- newsprint e2e: `surface.e2e.ts` only, with `ZETTEL_NO_BROWSER=1` exported (row 70's four known reds live in OTHER spec files; do not adopt them).

---

### Task 0: Worktree, node_modules mirror, counted baselines, board claim

**Files:**
- Create: worktree `.worktrees/retire-butler-lifecycle` on branch `cc/retire-butler-lifecycle` from `main`
- Modify (on `main`, primary checkout, its own commit): `docs/task-board.md` row 73 Claimed column → `cc/retire-butler-lifecycle`

- [ ] **Step 1: Claim the row on main.** In the primary checkout, edit `docs/task-board.md` row 73's Claimed cell from `—` to `cc/retire-butler-lifecycle`, commit exactly that path: `git commit -m "docs(board): claim row 73 — cc/retire-butler-lifecycle"` — board coordination lives on main by the board's own rule.
- [ ] **Step 2: Create the worktree** with an absolute path: `git -C /Users/juliankrispel/projects/zettel worktree add /Users/juliankrispel/projects/zettel/.worktrees/retire-butler-lifecycle -b cc/retire-butler-lifecycle main`.
- [ ] **Step 3: Mirror node_modules additively.** For each of `tools/butler`, `tools/zettel-cli`, `tools/collab-proto`, `tools/newsprint`, and the repo root: create `node_modules` in the worktree package and symlink each entry of the primary's corresponding `node_modules` into it, EXCEPT `@zettel/*` workspace links, which must be re-created pointing at the worktree's own `packages/*`. Then verify: `realpath` of `tools/zettel-cli/node_modules/@zettel/*` (and any workspace link used by butler/collab-proto) resolves under `.worktrees/retire-butler-lifecycle`, not the primary.
- [ ] **Step 4: Measure counted baselines in the worktree** (all from the worktree, `;` not `&&`):
  - butler: `node --test test/*.test.ts` in `tools/butler` — record pass/fail/total.
  - zettel-cli: `node --import tsx --test test/*.test.ts` in `tools/zettel-cli` — record totals (known flake: `reply-mentions.test.ts` under contention; re-run isolated if it fails).
  - collab-proto: `node --import tsx --test test/*.test.ts` in `tools/collab-proto`.
  - newsprint: `ZETTEL_NO_BROWSER=1 npx playwright test --project=newsprint e2e/surface.e2e.ts` from `tools/newsprint` — record count.
  - typecheck: `pnpm --filter zettel typecheck` and butler's typecheck **from the primary only if pnpm is required**; otherwise run `tsc` per package from the worktree with the package's own tsconfig. Record the result per package (root `tsc -b` skips unreferenced packages — do not trust it alone).
- [ ] **Step 5: Record the baseline numbers** in a scratch note (they go verbatim into the landing receipt).

### Task 1: The G-1–G-7 ledger, verified against the running gates (before any code moves)

**Files:**
- Create: `docs/superpowers/audits/2026-08-22-butler-lifecycle-gate-ledger.md`

**Interfaces:**
- Produces: the ledger document Task 7's receipt cites; every later task that deletes a test names its ledger row.

- [ ] **Step 1: Run the three gate files and record counts:** in `tools/zettel-cli`: `node --import tsx --test test/edit.test.ts test/ensure-server.test.ts test/butler-hold.test.ts`. Expected: all pass (13 + 11 + 12).
- [ ] **Step 2: Read the four named translations and confirm each asserts what it claims** (do not infer from names):
  - seatless request trace — `edit.test.ts:668` ("zettel edit claims no seat — it never asks for one, and the roster is empty afterwards"): confirm it reads a recording front's complete request log (handshake + page, nothing else) AND a roster read with a positive control.
  - server-survives-interrupted-edit — `edit.test.ts:724` ("killing zettel edit in flight leaves the server serving — same process, same epoch"): confirm it asserts same-epoch survival, not merely a live port.
  - handshake-to-open loss refusal — `edit.test.ts:601`: confirm non-zero exit, no banner, no opener invocation.
  - SIGINT-during-startup process count — `edit.test.ts:791`: confirm it counts survivors in edit's own process group, not port liveness.
- [ ] **Step 3: Write the ledger** with this exact disposition table, one row per gate, each row carrying either the removed mechanism (dies) or the named successor gate (ports):

| Gate | Original claim (row 39) | Disposition |
|---|---|---|
| G-1 | edit's hold keeps a reused butler alive past its idle window | **Dies.** Mechanisms removed: the hold (`butler-hold.ts`), the PID-lock reuse decision (`lock.ts`/`liveButlerLock`, zero production callers), and the per-document idle countdown tied to `edit` (the shared server `zettel serve` passes no `idleExit`; it has no countdown to outlive). The reuse decision IS `ensureServer`'s handshake now, and the residual window — a server dying between handshake and open — is gated by G-6's translation (`edit.test.ts:601`). Defect unconstructible: there is no per-document process to idle-exit under `edit`. |
| G-2 | killing `zettel edit` hands the butler back its countdown | **Inverted, rewritten from scratch** (its own header says so): `edit.test.ts:724` — killing edit leaves the shared server serving, same process, same epoch. |
| G-3 | edit's hold takes no roster seat | **Ports (translated to an absence gate):** `edit.test.ts:668` — complete request trace through a recording front + empty roster. |
| G-4 | `decideAfterFailedHold`'s two arms (dead-pid → spawn naming pid+port; live-pid → refuse naming reason; no stack leak) | **Dies with the module** (`butler-hold.ts:199`, zero production importers). The successor's spawn/refuse decision is `ensureServer`, gated by `ensure-server.test.ts`: stale discovery falls through to spawn (`:235`), dead `--server`/`ZETTEL_SERVER` refuse rather than falling through (`:133`, `:154`), version mismatch refuses naming both protocols (`:173`), refusal names what was waited for and how long (`:306`). |
| G-5 | the hold's I/O: loss reported once, mute butler resolves `{ok:false}` in budget, unref'd socket | **Dies with the hold socket** (no hold exists to lose, unref, or time out). The surviving claim — a mute server cannot hang the CLI — ports to `ensure-server.test.ts:306` (bounded wait, named refusal). The 8 hold gates + `hold-unref-driver.ts` die. |
| G-6 | a reused butler that dies before the banner refuses, opens nothing, says why | **Ports (claim survives its mechanism):** `edit.test.ts:601`. |
| G-7 | SIGINT during startup kills both spawned children | **Ports (translated to a count):** `edit.test.ts:791` — no extra process in edit's group after SIGINT; the server deliberately survives (it is shared). |

  Also list the non-G test surfaces and their fates (from the inventory): dies wholesale — `lock.test.ts` (9), `single-instance.test.ts` (3), `name-prefix.test.ts` (6, the single-name router `serve.ts:26` names; `many-documents.test.ts` gates the successor split), `butler-hold.test.ts` (12), idle-exit's spawned-launcher half (argv parse + lock release, subject unconstructible); ports — `butler.test.ts` (34), `parks.test.ts` (15), `roster.test.ts` (13), `seat-grammar.test.ts` (5), `branch-routing.test.ts` (6), idle-exit's countdown half, `watch-resume/leave/butler-restart` (4+2+1), `collab-proto/test/gates.test.ts` (3), newsprint `reviveAt`.
- [ ] **Step 4: Record findings, not fixes:** `ServeOptions.idleExit` will have no production caller after this slice (only ported gates use it) — a candidate for a future row, NOT this one.
- [ ] **Step 5: Commit** `docs/superpowers/audits/2026-08-22-butler-lifecycle-gate-ledger.md`: `git commit -m "docs(audit): G-1..G-7 ledger for the butler lifecycle retirement (row 73)"`.

### Task 2: One-record harness on serveRoots + port butler's five harness-borrowing suites

**Files:**
- Create: `tools/butler/test/one-record.ts`
- Modify: `tools/butler/test/butler.test.ts`, `parks.test.ts`, `roster.test.ts`, `seat-grammar.test.ts`, `branch-routing.test.ts`

**Interfaces:**
- Produces: `recordDir(name?: string): string` (a `<tmp-root>/<name>.zettel` dir with `txns/`, no base.json — callers write it), `serveOne(docDir: string, opts?: Parameters<typeof serveRoots>[1]): Promise<{ server: Server; base: string; stop: () => Promise<void> }>` where `base` = `http://127.0.0.1:<port>/<name>` exactly as `createButler` used to give it. Tasks 3–4 import the same helper.

- [ ] **Step 1: Write the helper** at `tools/butler/test/one-record.ts` (bare-node compatible — type-only imports, no tsx-isms):

```ts
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { serveRoots } from "../src/serve.ts";

// createButler's test seat, re-hosted: one record, served by the SAME serveRoots that owns
// production. The shelf finds a record when it is named `*.zettel` and holds a base.json
// (shelf.ts:19), so fixtures move from bare temp dirs to a root holding one `.zettel` dir;
// the base URL keeps createButler's shape, `http://127.0.0.1:<port>/<name>`.

/** A `<root>/<name>.zettel` directory with `txns/`. The caller writes base.json as the test needs. */
export const recordDir = (name = "rec"): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "one-record-")));
  const dir = join(root, `${name}.zettel`);
  mkdirSync(join(dir, "txns"), { recursive: true });
  return dir;
};

/** serveRoots over the record's parent; addresses the record exactly as createButler did. */
export const serveOne = async (
  docDir: string,
  opts: Parameters<typeof serveRoots>[1] = {},
): Promise<{ server: Server; base: string; stop: () => Promise<void> }> => {
  const server = serveRoots(() => ({ kind: "ok", roots: [dirname(docDir)] }), opts);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    server,
    base: `http://127.0.0.1:${port}/${basename(docDir, ".zettel")}`,
    stop: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
};
```

- [ ] **Step 2: Port `butler.test.ts` (34 tests):** `beforeEach` `docDir = mkdtempSync(...)` → `docDir = recordDir()`; `startWith`'s `server = createButler(docDir, opts); port = await listen(server); base = ...` → `({ server, base } = await serveOne(docDir, opts))`; drop the local `nameOf` where the helper's base subsumes it. The `GET /doc returns 404 when base.json is missing` test keeps its 404 assertion — under serveRoots the 404 comes from the shelf never naming a base-less dir (shelf.ts:19) rather than from the record handler; update that test's comment to say so. Keep every assertion otherwise byte-for-byte.
- [ ] **Step 3: Run** `node --test test/butler.test.ts` in `tools/butler`. Expected: 34/34. Investigate ANY behavioural difference as a finding first (differences in route shape between the two routers are exactly what this slice exists to surface) — report, don't paper over.
- [ ] **Step 4: Port the other four the same way:** `parks.test.ts` (15 — includes the `idleExit` arming at `:276`, which serveRoots accepts identically), `roster.test.ts` (13), `seat-grammar.test.ts` (5 — also fix its `:105` comment naming the bundled artifact), `branch-routing.test.ts` (6). Run each file, then the whole butler suite: expected 177/177 (nothing deleted yet).
- [ ] **Step 5: Commit** the helper + five files: `git commit -m "test(butler): re-host record-wire/parks/roster/seat/branch gates on serveRoots — subject survives, harness dies later"`.

### Task 3: Split idle-exit.test.ts — port the countdown half, mark the launcher half for death

**Files:**
- Modify: `tools/butler/test/idle-exit.test.ts`

- [ ] **Step 1: Port the `createButler`-armed countdown gates** (calls at `:205,220,245,271,306,335,352,378,401`) to `serveOne(dir, { idleExit: ... })` — `ServeOptions.idleExit` is wired through `idleWatch(opts.idleExit)` at `serve.ts:135`, so the countdown claims (exits when idle, connected client holds it, disconnect restarts the SAME countdown — the liveness-proof clause stays) port with the harness swap. Fixtures move to `recordDir()` + explicit base.json writes.
- [ ] **Step 2: Run** `node --test test/idle-exit.test.ts`. Expected: all pass, count unchanged. If a countdown gate reds because serveRoots's idle semantics differ from createButler's (e.g. the shelf page or well-known routes count as activity), STOP and report — that is a real behavioural difference between the two lifecycles, not a port bug.
- [ ] **Step 3:** Leave the spawned-launcher half (`:417` on: `--idle-exit` argv parse, lock release on exit) in place and green — it dies in Task 7 with `index.ts`, named in the ledger. Add no code.
- [ ] **Step 4: Commit:** `git commit -m "test(butler): idle countdown gates re-armed through serveRoots; launcher half awaits the deletion commit"`.

### Task 4: Port the zettel-cli watch transports and collab-proto's gates

**Files:**
- Modify: `tools/zettel-cli/test/watch-resume.test.ts`, `watch-leave.test.ts`, `watch-butler-restart.test.ts`, `tools/collab-proto/test/gates.test.ts`

- [ ] **Step 1: Watch tests (4+2+1):** replace each file's `createButler(dir, { eventSweepMs: 50 })`-based `listen` helper with `serveOne` imported from `../../butler/test/one-record.ts` (cross-package src imports are already this suite's idiom), passing `{ eventSweepMs: 50 }` through. Fixtures become `recordDir()`-shaped. `watch-butler-restart` closes and re-serves the same dir — `serveOne(dir)` again on the same `docDir` gives a new process-equivalent (fresh epoch, same record), which is the property the test wants; it must still address the SAME base URL, so re-listen on the recorded port: for that file only, add a `port` parameter by calling `server.listen(port, ...)` — extend `serveOne` with an optional `port` argument (`serveOne(docDir, opts, port = 0)`) rather than duplicating the helper.
- [ ] **Step 2: Run** the three files: `node --import tsx --test test/watch-resume.test.ts test/watch-leave.test.ts test/watch-butler-restart.test.ts` in `tools/zettel-cli`. Expected: 7/7.
- [ ] **Step 3: collab-proto `gates.test.ts` (3):** `startButler` builds a bare temp dir + `createButler` and notes "these fixtures are bare temp dirs rather than `*.zettel`, so the name is the basename as-is" — move to `recordDir("gate")` + `serveOne` (import from `../../butler/test/one-record.ts`), base URL from the helper; delete the stale comment. Run: `node --import tsx --test test/gates.test.ts` in `tools/collab-proto`. Expected: 3/3.
- [ ] **Step 4: Run both full suites** (zettel-cli, collab-proto) — counts must equal Task 0 baselines. **Commit:** `git commit -m "test: watch transports and sneakernet gates ride serveRoots — createButler has no test tenants left"`.

### Task 5: Translate newsprint's reviveAt to serveRoots

**Files:**
- Create: `tools/newsprint/e2e/revive-roots.ts`
- Modify: `tools/newsprint/e2e/surface.e2e.ts` (`:7` import, `:55-69` comment + `reviveAt`), `tools/newsprint/e2e/harness.ts` (`:44` remove `BUTLER_ENTRY`)

- [ ] **Step 1: Write the driver** — a different PROCESS at the same ADDRESS, which `zettel serve` cannot give (it binds port 0 by design):

```ts
// Spawned by surface.e2e.ts's recovery gate: serveRoots on a CHOSEN port, so the page's open
// tab reconnects to a different process at the same address. `zettel serve` deliberately cannot
// do this (it binds 127.0.0.1:0); the gate's subject is the PAGE's recovery, not the launcher.
import { serveRoots } from "../../butler/src/serve.ts";
import { newsprintStaticDir } from "../../zettel-cli/src/paths.ts";

const [root, port] = process.argv.slice(2);
serveRoots(() => ({ kind: "ok", roots: [root] }), { staticDir: newsprintStaticDir() })
  .listen(Number(port), "127.0.0.1");
```

- [ ] **Step 2: Rewrite `reviveAt`:** `spawn("node", ["--import", TSX_LOADER, REVIVE_ENTRY, dirname(s.rec), String(s.port)], { stdio: "ignore", env: { ...process.env } })` where `REVIVE_ENTRY = join(HERE, "revive-roots.ts")`; update the block comment above it (the "single-document butler can, because it takes the port" paragraph) to describe the driver. Remove `BUTLER_ENTRY` from `harness.ts:44` and its import in `surface.e2e.ts`.
- [ ] **Step 3: Run** `ZETTEL_NO_BROWSER=1 npx playwright test --project=newsprint e2e/surface.e2e.ts` from `tools/newsprint` in the worktree. Expected: same count as Task 0's baseline, all green. If the recovery gate fails because the revived server names the record differently than the killed one (shelf name vs `candidatesFor`), STOP and report.
- [ ] **Step 4: Commit:** `git commit -m "test(newsprint): recovery gate revives via serveRoots on the same port — last spawner of the single-record launcher retired"`.

### Task 6: Structural gate, written red

**Files:**
- Create: `tools/butler/test/retired-lifecycle.test.ts`

- [ ] **Step 1: Write the gate** (4 tests):

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// THE OLD TOPOLOGY MUST NOT COME BACK. One process per document meant a launcher, a per-document
// lock, a single-name router, a CLI-side hold, and a bundled entry; serve.ts named that shape
// transitional so it would be removed rather than settle in (row 73 removed it). This gate reads
// SOURCE, not behaviour: the defect it guards is the EXISTENCE of a second lifecycle, which no
// behavioural probe can see until two routers disagree about which document a request means.

const BUTLER_SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const CLI = join(BUTLER_SRC, "..", "..", "zettel-cli");

test("no per-document launcher or lock exists", () => {
  assert.ok(!existsSync(join(BUTLER_SRC, "index.ts")), "butler/src/index.ts is the retired launcher");
  assert.ok(!existsSync(join(BUTLER_SRC, "lock.ts")), "butler/src/lock.ts is the retired per-document lock");
});

test("server.ts holds no createButler — serveRoots owns the only name-splitting router", () => {
  const src = readFileSync(join(BUTLER_SRC, "server.ts"), "utf8");
  assert.ok(!src.includes("createButler"), "a second router deciding which document a request means is the defect serve.ts named");
});

test("the butler package offers no process of its own", () => {
  const pkg = JSON.parse(readFileSync(join(BUTLER_SRC, "..", "package.json"), "utf8")) as {
    bin?: unknown; scripts?: Record<string, string>;
  };
  assert.equal(pkg.bin, undefined, "no bin: nothing launches a per-document butler");
  assert.equal(pkg.scripts?.start, undefined, "no start script either");
});

test("the CLI neither bundles nor holds a butler entry or hold", () => {
  assert.ok(!readFileSync(join(CLI, "build.mjs"), "utf8").includes("butler.js"), "build.mjs must not produce dist/butler.js");
  assert.ok(!readFileSync(join(CLI, "src", "paths.ts"), "utf8").includes("butlerEntry"), "paths.ts must not point at a butler entry");
  assert.ok(!existsSync(join(CLI, "src", "butler-hold.ts")), "the hold died with the lifecycle");
});
```

- [ ] **Step 2: Run it and record RED:** `node --test test/retired-lifecycle.test.ts` — expected: all 4 fail against the still-present code, each failure naming the artifact it found. Capture the output verbatim for the receipt (this is the gate's red-first proof; it goes green only when Task 7 deletes the right things). Do NOT commit yet — the gate commits with the deletion so no commit on the branch is red.

### Task 7: The deletion — retirement by name

**Files:**
- Delete: `tools/butler/src/index.ts`, `tools/butler/src/lock.ts`, `tools/zettel-cli/src/butler-hold.ts`, `tools/butler/test/lock.test.ts`, `tools/butler/test/single-instance.test.ts`, `tools/butler/test/name-prefix.test.ts`, `tools/zettel-cli/test/butler-hold.test.ts`, `tools/zettel-cli/test/hold-unref-driver.ts`, idle-exit.test.ts's launcher half, `createButler` (`server.ts:1193-1243`), `butlerEntry` (`paths.ts:72-73`), local `tools/zettel-cli/dist/butler.js` if present (untracked artifact — plain `rm`)
- Modify: `tools/butler/package.json` (drop `bin`, `start`), `tools/zettel-cli/build.mjs:93` (drop the butler entry), `tools/zettel-cli/test/paths.test.ts` (drop the `butlerEntry` assertions at `:24,25,49,50,58`), `tools/butler/README.md:37,43-51` (rewrite to `zettel serve`), `tools/butler/src/serve.ts:15-32` (retire the transitional-duplication note: state that serveRoots is the only router and name row 73), `serve.ts:227` and `server.ts:43` comments, `tools/collab-proto/src/seat-grammar.ts:37` comment, `tools/newsprint/e2e/changes-pane.e2e.ts:194` comment, `tools/zettel-cli/test/stub-routes.ts:34` + `watch-resume.test.ts:17,221` + `single-instance` references in comments, `tools/zettel-cli/package.json` version + `tools/zettel-cli/CHANGELOG.md`
- Commit: `tools/butler/test/retired-lifecycle.test.ts` (from Task 6, now green)

- [ ] **Step 1: `git rm`** the eight dead files; edit `server.ts` to remove `createButler` (and every comment naming it); edit `idle-exit.test.ts` to remove the launcher half (`:417` on) and its now-unused imports.
- [ ] **Step 2: Strip the package surface:** butler `package.json` `bin`/`start`; `build.mjs` butler entry; `paths.ts` `butlerEntry`; `paths.test.ts` assertions; README; the comment sweep listed above. `rm -f tools/zettel-cli/dist/butler.js` (untracked).
- [ ] **Step 3: Version + changelog, same commit:** bump `tools/zettel-cli/package.json` minor (read current version first; expected 0.37.x → 0.38.0) and add the CHANGELOG entry: the published tarball no longer ships `dist/butler.js`; `zettel` starts no per-document butler anywhere; the one server is `zettel serve`. (Minor, not patch: a reader has something to unlearn — a shipped entrypoint is gone.)
- [ ] **Step 4: Run the structural gate:** `node --test test/retired-lifecycle.test.ts` — expected: 4/4 GREEN. Grep sweep for survivors: `grep -rn "createButler\|butler-hold\|butlerEntry\|liveButlerLock\|claimButlerLock" tools/ --include="*.ts" --include="*.mjs" --include="*.json"` — expected: zero hits outside this plan/ledger's own docs.
- [ ] **Step 5: Run all touched suites** with counted expectations: butler = 177 − 9 (lock) − 3 (single-instance) − 6 (name-prefix) − N_launcher (count the idle-exit launcher-half tests when deleting them; state N) + 4 (structural gate), measured; zettel-cli = Task 0 baseline − 12 (butler-hold) − N_paths (state how many paths tests died vs shrank), measured; collab-proto = baseline, unchanged.
- [ ] **Step 6: Commit** (explicit paths, one commit): `git commit -m "retire: the per-document butler lifecycle — launcher, lock, createButler, hold, bundle, bin (row 73, 0.38.0)"`.

### Task 8: Whole-branch verification and the landing receipt

- [ ] **Step 1: Full suites in the worktree**, counted against Task 0 and Task 7's arithmetic: butler, zettel-cli, collab-proto, newsprint `surface.e2e.ts`; per-package typechecks for butler and zettel-cli (NOT root `tsc -b` alone).
- [ ] **Step 2: Whole-branch review** — read the branch as ONE diff (`git diff main...HEAD`), hunting: assertions weakened during ports; a ported test now passing for the wrong reason (spot-check by re-breaking one mechanism per ported file — e.g. neuter serveRoots's `idleWatch` arming and confirm the ported countdown gate reds; revert); comments that still describe the two-process world.
- [ ] **Step 3: Update the ledger** with final measured counts and any port-time discoveries.
- [ ] **Step 4: Write the landing receipt** (chat + ready for the board row on merge): what died (each file/export by name), why (serve.ts:26's own warrant), where every surviving gate moved (the ledger table), the counted arithmetic ("butler 177 → X, minus 18+N_launcher named deletions plus 4 structural, measured"), the structural gate's red-first evidence, and the frozen findings (idleExit callerless; anything else uncovered).
- [ ] **Step 5: STOP.** Report to Julian. No merge without his word; nothing pushed.
