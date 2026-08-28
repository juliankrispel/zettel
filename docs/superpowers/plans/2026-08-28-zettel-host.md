# The Zettel Host (Slice 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Evolve `zettel serve` into the host: a daemon that births app-held records in a host-private directory, exposes a lifecycle API and an MCP surface at `/.well-known/zettel/…`, renders held records live through the unchanged record routes, and exports them byte-faithfully.

**Architecture:** The butler's `serveRoots` router grows a `heldRoot` (scanned into the shelf beside the configured roots) and three unconstructible routes (`/.well-known/zettel/records` GET+POST, `/.well-known/zettel/mcp` POST, plus router-level `POST /<name>/export`). The kernel-touching logic — record birth, export, MCP tools over `Client` verbs — lives CLI-side (`tools/zettel-cli/src/custody.ts`, `mcp.ts`, `mcp-tools.ts`) and is **injected** into `serveRoots` as options, exactly as `seatFor` already is, so the butler stays zero-dependency.

**Tech Stack:** Node ≥22.18 native TS type-stripping, `node:test`, no new npm dependencies anywhere (the MCP endpoint is hand-rolled JSON-RPC — a handful of methods, no SDK).

**Spec:** `docs/superpowers/specs/2026-08-28-zettel-host-design.md` (read it first; its §2 facts and §7 non-goals bound every task).

## Global Constraints

- **Worktree:** all work happens in `.worktrees/zettel-host-spec` on branch `cc/zettel-host-spec`. Never run any `pnpm` command in the worktree (it tries to delete `node_modules`). Task 1 sets up dependencies.
- **Test commands** (run from the worktree — these are the ONLY test commands):
  - Butler: `cd tools/butler; node --test test/*.test.ts` — no tsx, native type-stripping.
  - CLI: `cd tools/zettel-cli; node --import tsx --test test/*.test.ts` (single file: `node --import tsx --test test/<file>.test.ts`).
  - Demand a per-file pass/fail count in the output; an invocation that collects zero tests and exits 0 is a failure of the invocation.
- **Butler zero-dependency law:** `tools/butler/src/*` may import node builtins, its own files, and `tools/zettel-cli/src/*` by relative path (existing practice: `shelf.ts`, `roots.ts`). It must NOT import `@zettel/*` packages. Kernel access arrives injected through `ServeOptions`.
- **Append-only:** every durable write goes through `writeTxn` (`tools/zettel-cli/src/doc-io.ts`). Never write txn JSON by hand, never modify an existing file under any `*.zettel/txns/`.
- **Refusals are sentences** (ADR 021): every error path answers with `{ "error": "<sentence naming the remedy>" }`, never an empty default. Boundaries speak **names**, never offsets or raw paths-as-identity (ADR 024).
- **`PROTOCOL_VERSION` bumps 2 → 3 exactly once**, in Task 4, with a dated comment line in `tools/butler/src/protocol.ts` following the existing v2 comment's style.
- **CLI version + changelog:** Task 7 bumps `tools/zettel-cli/package.json` by one MINOR from whatever it holds at execution time (0.38.2 at plan time → 0.39.0) and adds a `CHANGELOG.md` entry in the same commit. `test/version.test.ts` enforces the pairing.
- **Git:** stage explicit paths only (never `git add -A`/`git add .`). Untracked `*.zettel` directories appearing anywhere are other sessions' records — ignore them. Commit messages end with `Claude-Session: https://claude.ai/code/session_01UbrybJALsK6UeshuvxYB6s`.
- **Wall-clock time** may appear only in txn `meta` (claimed timestamps, `Date.now()` as the CLI already does), never inside Doc content.

---

### Task 1: Worktree toolchain + baseline

The worktree is fresh and has no `node_modules`. Symlinked deps must resolve to the **worktree's** packages for `@zettel/*` (a green run against the primary's packages is not green) and to the primary's store for external deps.

**Files:**
- No repo files change. No commit from this task.

**Interfaces:**
- Consumes: primary checkout at `/Users/juliankrispel/projects/zettel`.
- Produces: a worktree whose butler and CLI suites pass at the merge-base, with recorded counts (the baseline later tasks compare against).

- [ ] **Step 1: Mirror node_modules into the worktree**

```bash
PRIMARY=/Users/juliankrispel/projects/zettel
WT=$PRIMARY/.worktrees/zettel-host-spec
# Root node_modules: symlink to the primary's (external deps + .pnpm store only;
# per-package @zettel links are what decide workspace resolution, fixed below).
ln -s "$PRIMARY/node_modules" "$WT/node_modules"
# Per-package node_modules: copy symlinks as symlinks.
cd "$PRIMARY"
for nm in packages/*/node_modules tools/*/node_modules; do
  [ -d "$nm" ] && cp -R -P "$nm" "$WT/${nm%/node_modules}/"
done
# Force every @zettel/* per-package link to the WORKTREE's own packages.
for scope in "$WT"/packages/*/node_modules/@zettel "$WT"/tools/*/node_modules/@zettel; do
  [ -d "$scope" ] || continue
  for link in "$scope"/*; do
    name=$(basename "$link")
    rm -f "$link" && ln -s "$WT/packages/$name" "$link"
  done
done
```

- [ ] **Step 2: Verify resolution lands inside the worktree**

Run:
```bash
realpath "$WT/tools/zettel-cli/node_modules/@zettel/collaboration" "$WT/tools/zettel-cli/node_modules/@zettel/model"
```
Expected: both paths start with `…/.worktrees/zettel-host-spec/packages/`. If either resolves into the primary, STOP and fix the links before running anything.

- [ ] **Step 3: Baseline both suites**

Run: `cd "$WT/tools/butler" && node --test test/*.test.ts` then `cd "$WT/tools/zettel-cli" && node --import tsx --test test/*.test.ts`
Expected: both fully green. Record the pass counts — they are the baseline. If anything is red at baseline, STOP and report; do not build on a red base.

---

### Task 2: `heldRoot` in `serveRoots` — the shelf union

The router learns about one extra scanned root, private to the host. Nothing else changes: a held record is an ordinary directory served by the ordinary record machinery.

**Files:**
- Modify: `tools/butler/src/serve.ts` (`ServeOptions`, the `build` closure, `helloJson`)
- Test: `tools/butler/test/held-root.test.ts` (new)

**Interfaces:**
- Consumes: `serveRoots(rootsNow, opts)` as it stands; `scan`/`shelve` from `tools/zettel-cli/src/shelf.ts`.
- Produces: `ServeOptions.heldRoot?: string`; an internal `custodyOf(path: string): "held" | "file"` helper (module-level export from `serve.ts` is NOT needed — keep it inside `serveRoots`; Task 4 uses it there). Handshake `documents` includes held names; handshake `roots` stays config-only.

- [ ] **Step 1: Write the failing test**

Create `tools/butler/test/held-root.test.ts` (helpers copied from `well-known.test.ts` — same `bootRoot`/`record`/`serving` shapes):

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serveRoots } from "../src/serve.ts";

// A HELD ROOT IS ONE MORE PLACE THE SHELF LOOKS. Custody is location-and-door,
// not format (spec §3): a held record is an ordinary base.json + txns/ directory
// living under the host's private root, served by the same record machinery.

const record = (dir: string): string => {
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  return dir;
};

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

const serving = async (
  rootsNow: () => { kind: "ok"; roots: readonly string[] },
  opts: Parameters<typeof serveRoots>[1] = {},
): Promise<{ base: string; stop: () => Promise<void> }> => {
  const server: Server = serveRoots(rootsNow, opts);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    stop: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
};

test("a record under heldRoot is on the shelf and served, but heldRoot is not a configured root", async () => {
  const root = tmp("held-root-file-");
  record(join(root, "margin.zettel"));
  const held = tmp("held-root-held-");
  record(join(held, "notebook.zettel"));
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), { heldRoot: held });
  try {
    const hello = await (await fetch(`${base}/.well-known/zettel`)).json() as
      { roots: string[]; documents: string[] };
    assert.deepEqual([...hello.documents].sort(), ["margin", "notebook"], "held records are on the shelf by NAME");
    assert.deepEqual(hello.roots, [root], "the handshake's roots are the CONFIGURED roots; the held root is the host's business");
    assert.equal((await fetch(`${base}/notebook/doc`)).status, 200, "a held record answers the ordinary record routes");
  } finally { await stop(); }
});

test("a missing heldRoot directory is created, not reported unreachable", async () => {
  const root = tmp("held-root-mk-");
  record(join(root, "margin.zettel"));
  const held = join(tmp("held-root-mkbase-"), "held"); // does not exist yet
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), { heldRoot: held });
  try {
    const hello = await (await fetch(`${base}/.well-known/zettel`)).json() as
      { unreachableRoots: { root: string }[] };
    assert.deepEqual(hello.unreachableRoots, [], "the host owns its held root and makes it, silently");
  } finally { await stop(); }
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd tools/butler && node --test test/held-root.test.ts`
Expected: FAIL — `notebook` absent from `documents` (the `heldRoot` option does not exist yet, and unknown options are ignored by the spread).

- [ ] **Step 3: Implement `heldRoot`**

In `tools/butler/src/serve.ts`:

1. Add to `ServeOptions` (after `seatFor`, matching the doc-comment style):

```ts
  /**
   * The host's private custody directory (spec §3). Present, every `*.zettel` under it joins the
   * shelf beside the configured roots — same scan, same record machinery, one lifecycle. It is
   * NOT a configured root: the handshake's `roots` stays what the person configured, because
   * clients compare that list against roots.json and the held root is the host's own business.
   * The directory is created here rather than reported unreachable — the host owns it.
   */
  readonly heldRoot?: string;
```

2. Extend the destructuring line at the top of `serveRoots` so the new option never leaks into `recordOpts` (which is handed to `createRecord`): `const { idleExit: _idleExit, epoch: givenEpoch, onStopRequested: _onStopRequested, seatFor, heldRoot: _heldRoot, ...recordOpts } = opts;` (Tasks 4 and 5 add `custody: _custody` and `mcp: _mcp` to the same line when they add their options.) Then, after `const staticRoot = …`:

```ts
  const heldRoot = opts.heldRoot === undefined ? null : resolvePath(opts.heldRoot);
  if (heldRoot !== null) mkdirSync(heldRoot, { recursive: true });
  const custodyOf = (path: string): "held" | "file" =>
    heldRoot !== null && (path === heldRoot || path.startsWith(heldRoot + sep)) ? "held" : "file";
```

(`mkdirSync` needs adding to the existing `node:fs` imports — the file currently imports only from `node:fs/promises`; add `import { mkdirSync } from "node:fs";`.)

3. Change the ONE place roots become a scan, so every shelf everywhere unions automatically:

```ts
  const build = (roots: readonly string[]): { shelf: Shelf; unreachable: readonly RootTrouble[] } => {
    const scanned = scan(heldRoot === null ? roots : [...roots, heldRoot], { onUnreachableRoot: "report" });
    return { shelf: shelve(scanned.docs), unreachable: scanned.unreachable };
  };
```

`cachedRoots`, `helloJson`'s `roots: [...cachedRoots]`, and `sameRoots` are untouched — they carry configured roots only, which is exactly what the first test asserts.

- [ ] **Step 4: Run the new test and the whole butler suite**

Run: `cd tools/butler && node --test test/held-root.test.ts && node --test test/*.test.ts`
Expected: new file PASS; whole suite green at the Task-1 baseline count + 2.

- [ ] **Step 5: Commit**

```bash
git add tools/butler/src/serve.ts tools/butler/test/held-root.test.ts
git commit -m "feat(butler): serveRoots learns a heldRoot — custody is one more scanned shelf source

Claude-Session: https://claude.ai/code/session_01UbrybJALsK6UeshuvxYB6s"
```

---

### Task 3: The custody module (CLI-side birth + export)

Birth reuses the exact kernel path `cmdInit` uses (`serialize(doc())` base, `Client.birth`, `writeTxn`) minus the console I/O; export is a copy plus a digest-and-count proof, refusing loudly on mismatch and preserving the copy as evidence.

**Files:**
- Create: `tools/zettel-cli/src/custody.ts`
- Test: `tools/zettel-cli/test/custody.test.ts`

**Interfaces:**
- Consumes: `serialize`, `doc` from `@zettel/model`; `Client`, `loadDoc`, `docDigest` from `@zettel/collaboration`; `readDir`, `writeTxn` from `./doc-io.ts`; `recordDirName` from `./shelf.ts`.
- Produces (Tasks 4, 6, 7 import these exact names):

```ts
export interface BirthReceipt { readonly name: string }
export interface ExportReceipt { readonly dest: string; readonly txns: number; readonly digest: string }
export interface CustodyHandlers {
  readonly heldRoot: string;
  readonly birth: (name: string, seat: string) => BirthReceipt;      // throws refusal sentences
  readonly exportTo: (dir: string, dest: string) => ExportReceipt;    // throws refusal sentences
}
export const defaultHeldRoot: (env?: NodeJS.ProcessEnv) => string;
export const custodyHandlers: (heldRoot: string) => CustodyHandlers;
```

- [ ] **Step 1: Write the failing test**

Create `tools/zettel-cli/test/custody.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDoc, docDigest } from "@zettel/collaboration";
import { custodyHandlers, defaultHeldRoot } from "../src/custody.ts";
import { readDir } from "../src/doc-io.ts";

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

test("birth makes a held record shaped exactly like zettel init's", () => {
  const held = tmp("custody-birth-");
  const custody = custodyHandlers(held);
  const receipt = custody.birth("notebook", "julian");
  assert.equal(receipt.name, "notebook");
  const dir = join(held, "notebook.zettel");
  assert.ok(existsSync(join(dir, "base.json")), "an empty serialized base");
  const { baseJson, txns } = readDir(dir);
  assert.equal(txns.length, 1, "one birth transaction, under the caller's seat");
  assert.match(txns[0]!.name, /^julian\.\d+(-\d+)?\.json$/, "range-token filename, allocator rules inherited");
  // The birth must replay: a base that cannot load is a record that cannot live.
  loadDoc(baseJson, txns, (bad) => assert.fail(`quarantined: ${JSON.stringify(bad)}`));
});

test("birth refuses a second record of the same name, a pathy name, and an empty seat", () => {
  const held = tmp("custody-refuse-");
  const custody = custodyHandlers(held);
  custody.birth("notebook", "julian");
  assert.throws(() => custody.birth("notebook", "julian"), /already/);
  assert.throws(() => custody.birth("a/b", "julian"), /single segment/);
  assert.throws(() => custody.birth("elsewhere", ""), /seat/);
});

test("export copies byte-faithfully and proves it by digest and count", () => {
  const held = tmp("custody-export-");
  const custody = custodyHandlers(held);
  custody.birth("notebook", "julian");
  const dir = join(held, "notebook.zettel");
  const dest = join(tmp("custody-dest-"), "notebook.zettel");
  const receipt = custody.exportTo(dir, dest);
  assert.equal(receipt.dest, dest);
  assert.equal(receipt.txns, 1);
  const a = readDir(dir); const b = readDir(dest);
  assert.equal(a.baseJson, b.baseJson, "base.json byte-identical");
  assert.deepEqual(a.txns, b.txns, "every txn file byte-identical");
  assert.equal(docDigest(loadDoc(a.baseJson, a.txns)), docDigest(loadDoc(b.baseJson, b.txns)));
  // The held record REMAINS live and authoritative — export is a snapshot, not a move (spec §5).
  assert.ok(existsSync(join(dir, "base.json")));
  assert.throws(() => custody.exportTo(dir, dest), /already exists/, "export refuses to overwrite");
});

test("defaultHeldRoot honors XDG_DATA_HOME and falls back to ~/.local/share", () => {
  assert.equal(defaultHeldRoot({ XDG_DATA_HOME: "/x/data" }), join("/x/data", "zettel", "held"));
  assert.match(defaultHeldRoot({}), /\.local\/share\/zettel\/held$/);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd tools/zettel-cli && node --import tsx --test test/custody.test.ts`
Expected: FAIL — `Cannot find module '../src/custody.ts'`.

- [ ] **Step 3: Implement `custody.ts`**

Create `tools/zettel-cli/src/custody.ts`:

```ts
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { doc as emptyDocOf, serialize } from "@zettel/model";
import { Client, docDigest, loadDoc } from "@zettel/collaboration";
import { readDir, writeTxn } from "./doc-io.ts";
import { recordDirName } from "./shelf.ts";

// CUSTODY IS LOCATION-AND-DOOR, NOT FORMAT (spec §3). A held record is the same
// base.json + txns/ directory every record is — it just lives under the host's
// private root, where the host's HTTP surface is the only door. Birth therefore
// reuses cmdInit's exact kernel path (serialize(doc()), Client.birth, writeTxn),
// and export is nearly the identity function: copy, then PROVE the copy.

export interface BirthReceipt { readonly name: string }
export interface ExportReceipt { readonly dest: string; readonly txns: number; readonly digest: string }
export interface CustodyHandlers {
  readonly heldRoot: string;
  readonly birth: (name: string, seat: string) => BirthReceipt;
  readonly exportTo: (dir: string, dest: string) => ExportReceipt;
}

/** `$XDG_DATA_HOME/zettel/held`, else `~/.local/share/zettel/held` — data, not state:
 * records outlive the process, unlike the discovery note (see discovery.ts). */
export const defaultHeldRoot = (env: NodeJS.ProcessEnv = process.env): string => {
  const xdg = env["XDG_DATA_HOME"];
  const base = typeof xdg === "string" && xdg.trim() !== "" ? xdg.trim() : join(homedir(), ".local", "share");
  return join(base, "zettel", "held");
};

const digestOf = (json: string): string =>
  "sha256:" + createHash("sha256").update(json).digest("hex").slice(0, 16);

export const custodyHandlers = (heldRoot: string): CustodyHandlers => {
  mkdirSync(heldRoot, { recursive: true });

  const birth = (typed: string, seat: string): BirthReceipt => {
    // A held record's name is a single segment: it is a shelf NAME, never a path (ADR 024).
    if (typed.includes("/") || typed.includes("\\")) {
      throw new Error(`a held record's name is a single segment; ${JSON.stringify(typed)} is not`);
    }
    if (!seat) throw new Error("birth needs a seat to own the birth transaction");
    const named = recordDirName(join(heldRoot, typed));
    if (named.kind === "refused") throw new Error(named.reason);
    const dir = named.path;
    if (existsSync(dir)) throw new Error(`a held record already lives at ${basename(dir)}`);
    const base = serialize(emptyDocOf());
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "base.json"), base);
    const client = new Client(seat, base);
    // time=0: birth has no meaningful wall-time claim — same choice cmdInit makes.
    writeTxn(dir, client.birth("host/records", 0));
    return { name: basename(dir, ".zettel") };
  };

  const exportTo = (dir: string, dest: string): ExportReceipt => {
    if (existsSync(dest)) throw new Error(`export: ${dest} already exists; export refuses to overwrite`);
    cpSync(dir, dest, { recursive: true });
    // PROVE THE COPY, both levels: digest equality (the convergence check, ADR 015)
    // AND txn-count equality (a digest cannot see a file the walk missed).
    const held = readDir(dir);
    const copy = readDir(dest);
    const heldDigest = digestOf(docDigest(loadDoc(held.baseJson, held.txns)));
    const copyDigest = digestOf(docDigest(loadDoc(copy.baseJson, copy.txns)));
    if (copyDigest !== heldDigest || copy.txns.length !== held.txns.length) {
      // The failed copy is PRESERVED — it is evidence, and records are cheap.
      throw new Error(
        `export: the copy at ${dest} does not match the held record ` +
        `(held txns=${held.txns.length} ${heldDigest}, copy txns=${copy.txns.length} ${copyDigest}); ` +
        `the copy is preserved for diagnosis`,
      );
    }
    return { dest, txns: copy.txns.length, digest: copyDigest };
  };

  return { heldRoot, birth, exportTo };
};
```

- [ ] **Step 4: Run the test, then the whole CLI suite**

Run: `cd tools/zettel-cli && node --import tsx --test test/custody.test.ts && node --import tsx --test test/*.test.ts`
Expected: custody file PASS (4 tests); whole suite green at baseline + 4.

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/src/custody.ts tools/zettel-cli/test/custody.test.ts
git commit -m "feat(cli): custody module — held-record birth and proven export, cmdInit's kernel path behind a handler interface

Claude-Session: https://claude.ai/code/session_01UbrybJALsK6UeshuvxYB6s"
```

---

### Task 4: Lifecycle routes + PROTOCOL_VERSION 3

Three routes, all refusal-first. `/.well-known/zettel/records` is matched before the shelf split (unconstructible as a document name, same argument as the handshake); `POST /<name>/export` is router-level beside `/backlinks`.

**Files:**
- Modify: `tools/butler/src/serve.ts`, `tools/butler/src/protocol.ts`
- Test: `tools/butler/test/lifecycle.test.ts` (new)

**Interfaces:**
- Consumes: `CustodyHandlers` (type-only import from `../../zettel-cli/src/custody.ts`); the Task-2 `custodyOf` helper.
- Produces: `ServeOptions.custody?: CustodyHandlers`; routes `GET/POST /.well-known/zettel/records`, `POST /<name>/export`; a `readBody(req, limit)` helper in `serve.ts` that Task 5 reuses. Wire shapes (Task 6/8 parse these): list entry `{ name, custody: "held" | "file", dir? }` (`dir` only when `"file"`); birth 201 `{ name, custody: "held" }`; export 200 `{ dest, txns, digest }`.

- [ ] **Step 1: Write the failing test**

Create `tools/butler/test/lifecycle.test.ts` (reuse the `record`/`tmp`/`serving` helpers verbatim from `held-root.test.ts`):

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serveRoots } from "../src/serve.ts";
import { custodyHandlers } from "../../zettel-cli/src/custody.ts";

const record = (dir: string): string => {
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  return dir;
};
const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));
const serving = async (
  rootsNow: () => { kind: "ok"; roots: readonly string[] },
  opts: Parameters<typeof serveRoots>[1] = {},
): Promise<{ base: string; stop: () => Promise<void> }> => {
  const server: Server = serveRoots(rootsNow, opts);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    stop: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
};

const RECORDS = "/.well-known/zettel/records";
const post = (base: string, path: string, body: unknown): Promise<Response> =>
  fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("birth, list, and serve a held record over the lifecycle API", async () => {
  const root = tmp("life-root-"); record(join(root, "margin.zettel"));
  const held = tmp("life-held-");
  const custody = custodyHandlers(held);
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), { heldRoot: held, custody });
  try {
    const born = await post(base, RECORDS, { name: "notebook", seat: "julian" });
    assert.equal(born.status, 201);
    assert.deepEqual(await born.json(), { name: "notebook", custody: "held" });

    const list = await (await fetch(`${base}${RECORDS}`)).json() as
      { name: string; custody: string; dir?: string }[];
    const byName = new Map(list.map((e) => [e.name, e]));
    assert.deepEqual(byName.get("notebook"), { name: "notebook", custody: "held" }, "a held record's path is private");
    assert.equal(byName.get("margin")?.custody, "file");
    assert.equal(byName.get("margin")?.dir, join(root, "margin.zettel"), "a file-backed record names its directory");

    assert.equal((await fetch(`${base}/notebook/doc`)).status, 200, "born, and immediately served");
  } finally { await stop(); }
});

test("birth refuses a name already on the shelf — either custody — and a server without custody", async () => {
  const root = tmp("life-collide-"); record(join(root, "margin.zettel"));
  const held = tmp("life-collide-held-");
  const custody = custodyHandlers(held);
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), { heldRoot: held, custody });
  try {
    assert.equal((await post(base, RECORDS, { name: "margin", seat: "julian" })).status, 409, "a file-backed name is taken");
    await post(base, RECORDS, { name: "notebook", seat: "julian" });
    assert.equal((await post(base, RECORDS, { name: "notebook", seat: "julian" })).status, 409, "a held name is taken");
    assert.equal((await post(base, RECORDS, { seat: "julian" })).status, 400, "no name");
    assert.equal((await post(base, RECORDS, { name: "x" })).status, 400, "no seat");
  } finally { await stop(); }

  const bare = await serving(() => ({ kind: "ok", roots: [root] }), {});
  try {
    assert.equal((await post(bare.base, RECORDS, { name: "y", seat: "julian" })).status, 503, "no custody, said out loud");
  } finally { await bare.stop(); }
});

test("export materializes a held record and refuses a file-backed one", async () => {
  const root = tmp("life-export-"); record(join(root, "margin.zettel"));
  const held = tmp("life-export-held-");
  const custody = custodyHandlers(held);
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), { heldRoot: held, custody });
  try {
    await post(base, RECORDS, { name: "notebook", seat: "julian" });
    const dest = join(tmp("life-dest-"), "notebook.zettel");
    const res = await post(base, "/notebook/export", { dest });
    assert.equal(res.status, 200);
    const receipt = await res.json() as { dest: string; txns: number; digest: string };
    assert.equal(receipt.dest, dest);
    assert.equal(receipt.txns, 1);
    assert.match(receipt.digest, /^sha256:/, "a replica identity, quoted (docket 012)");
    assert.ok(existsSync(join(dest, "base.json")));
    assert.equal((await post(base, "/margin/export", { dest: join(tmp("x-"), "m.zettel") })).status, 409,
      "a file-backed record needs no export");
  } finally { await stop(); }
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd tools/butler && node --test test/lifecycle.test.ts`
Expected: FAIL — POST to `/.well-known/zettel/records` returns 404-shaped JSON (no such route), asserted 201.

- [ ] **Step 3: Implement the routes**

In `tools/butler/src/serve.ts`:

1. Type-only import at the top: `import type { CustodyHandlers } from "../../zettel-cli/src/custody.ts";` and add to `ServeOptions`:

```ts
  /**
   * The custody module (spec §4) — birth and export for held records. INJECTED, exactly as
   * `seatFor` is and for the same reason: birthing a record needs @zettel/model and the Client,
   * which this zero-dependency relay must not import. Absent, the lifecycle routes refuse with a
   * sentence rather than pretending this server holds anything.
   */
  readonly custody?: CustodyHandlers;
```

2. Beside `STOP`/`WELL_KNOWN`: `const RECORDS = `${WELL_KNOWN}/records`;`

3. A body reader above `serveRoots` (Task 5 reuses it for MCP):

```ts
/** Read a request body, bounded. A body over the cap is a refusal, not a truncation. */
const readBody = (req: IncomingMessage, limit: number): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) { reject(new Error(`body over ${limit} bytes`)); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
```

4. In `route()`, AFTER the `STOP` block and BEFORE the `WELL_KNOWN` block (the async handler carries its own `.catch`, per the backstop's stated limit):

```ts
    // THE LIFECYCLE, under the handshake's namespace for the handshake's reason: `records` is a
    // perfectly good document name, and a root-level route would steal it. Dot-prefixed paths are
    // unconstructible as document names (shelf.ts prunes them), so nothing is stolen here.
    if (pathname === RECORDS) {
      if (req.method === "GET") {
        const entries = refreshed().docs.map((doc) => custodyOf(doc.path) === "held"
          ? { name: doc.name, custody: "held" }
          : { name: doc.name, custody: "file", dir: doc.path });
        return sendJson(res, 200, JSON.stringify(entries));
      }
      if (req.method !== "POST") {
        return sendJson(res, 405, JSON.stringify({ error: `the lifecycle speaks GET and POST at ${RECORDS}; ${req.method} is not answered here` }));
      }
      const custody = opts.custody;
      if (custody === undefined) {
        return sendJson(res, 503, JSON.stringify({ error: "this server holds no custody; it was started without a held root" }));
      }
      void readBody(req, 65536).then((body) => {
        let asked: { name?: unknown; seat?: unknown };
        try { asked = JSON.parse(body) as { name?: unknown; seat?: unknown }; }
        catch { return sendJson(res, 400, JSON.stringify({ error: "the birth request is a JSON object: {\"name\": …, \"seat\": …}" })); }
        if (typeof asked.name !== "string" || asked.name === "") {
          return sendJson(res, 400, JSON.stringify({ error: "a birth names the record: {\"name\": …}" }));
        }
        if (typeof asked.seat !== "string" || asked.seat === "") {
          return sendJson(res, 400, JSON.stringify({ error: "a birth names the seat that owns the birth transaction: {\"seat\": …}" }));
        }
        if (lookUp(asked.name).kind !== "unknown") {
          return sendJson(res, 409, JSON.stringify({ error: `a record named ${JSON.stringify(asked.name)} is already on this shelf` }));
        }
        try {
          const receipt = custody.birth(asked.name, asked.seat);
          return sendJson(res, 201, JSON.stringify({ name: receipt.name, custody: "held" }));
        } catch (err) {
          return sendJson(res, 400, JSON.stringify({ error: (err as Error).message }));
        }
      }).catch((err: Error) => sendJson(res, 400, JSON.stringify({ error: err.message })));
      return;
    }
```

5. In `route()`, immediately after the `/backlinks` block (same router altitude, same reasons):

```ts
    // EXPORT: materialize a held record at a caller-chosen path (spec §5). Router-level like
    // /backlinks — it needs the custody boundary, which only this process knows. A file-backed
    // record refuses: it is already the caller's file.
    if (req.method === "POST" && hit.rest === "/export") {
      const custody = opts.custody;
      if (custody === undefined || custodyOf(doc.path) !== "held") {
        return sendJson(res, 409, JSON.stringify({ error: `${doc.name} is not app-held; a file-backed record needs no export` }));
      }
      void readBody(req, 65536).then((body) => {
        let asked: { dest?: unknown };
        try { asked = JSON.parse(body) as { dest?: unknown }; }
        catch { return sendJson(res, 400, JSON.stringify({ error: "an export names its destination: {\"dest\": …}" })); }
        if (typeof asked.dest !== "string" || asked.dest === "") {
          return sendJson(res, 400, JSON.stringify({ error: "an export names its destination: {\"dest\": …}" }));
        }
        try {
          return sendJson(res, 200, JSON.stringify(custody.exportTo(doc.path, asked.dest)));
        } catch (err) {
          return sendJson(res, 400, JSON.stringify({ error: (err as Error).message }));
        }
      }).catch((err: Error) => sendJson(res, 400, JSON.stringify({ error: err.message })));
      return;
    }
```

6. In `tools/butler/src/protocol.ts`, bump and document (append below the v2 note, then change the constant):

```ts
// v3 (2026-08-28): the lifecycle — GET/POST /.well-known/zettel/records, POST /<name>/export —
// and the MCP endpoint at /.well-known/zettel/mcp (spec: 2026-08-28-zettel-host-design.md).
// New routes a v2 client never asks for, so this is again the "when it is arguable, bump" rule:
// a v3 client that asks a v2 server for the lifecycle would get a 404 it cannot tell from a
// missing document.
export const PROTOCOL_VERSION = 3;
```

- [ ] **Step 4: Run the new test and the whole butler suite**

Run: `cd tools/butler && node --test test/lifecycle.test.ts && node --test test/*.test.ts`
Expected: lifecycle PASS (3 tests); whole suite green. If any existing test pinned `PROTOCOL_VERSION === 2` literally, it compares against the imported constant (they all do — verified in `well-known.test.ts`); a failure here means a hardcoded 2 somewhere — fix the test to import the constant, which is what it should have done.

- [ ] **Step 5: Commit**

```bash
git add tools/butler/src/serve.ts tools/butler/src/protocol.ts tools/butler/test/lifecycle.test.ts
git commit -m "feat(butler): lifecycle routes — birth, list, export under /.well-known/zettel; protocol v3

Claude-Session: https://claude.ai/code/session_01UbrybJALsK6UeshuvxYB6s"
```

---

### Task 5: MCP endpoint — JSON-RPC core and mount

A pure function from request body to reply, injected into the router. No SDK: initialize, tools/list, tools/call, notifications, and the three JSON-RPC error codes are the whole protocol surface slice 1 needs.

**Files:**
- Create: `tools/zettel-cli/src/mcp.ts`
- Modify: `tools/butler/src/serve.ts` (mount)
- Test: `tools/zettel-cli/test/mcp.test.ts`, `tools/butler/test/mcp-mount.test.ts`

**Interfaces:**
- Consumes: `readBody` from Task 4.
- Produces (Task 6/7/8 use these exact names):

```ts
// tools/zettel-cli/src/mcp.ts
export interface McpRecordEntry { readonly name: string; readonly dir: string; readonly custody: "held" | "file" }
export interface McpCtx {
  readonly list: () => readonly McpRecordEntry[];
  readonly resolveDir: (name: string) => McpRecordEntry | null;
}
export interface McpTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly call: (args: Record<string, unknown>, ctx: McpCtx) => Promise<string>;  // returns text content; throws refusal sentences
}
export interface McpReply { readonly status: number; readonly body: string | null }  // body null => empty response (notifications)
export const MCP_PROTOCOL = "2025-06-18";
export const handleMcp: (tools: readonly McpTool[], body: string, ctx: McpCtx) => Promise<McpReply>;
```

- Butler side: `ServeOptions.mcp?: (body: string, ctx: McpCtx) => Promise<McpReply>` (type-only imports of `McpCtx`/`McpReply` from `../../zettel-cli/src/mcp.ts`), mounted at `POST /.well-known/zettel/mcp`.

- [ ] **Step 1: Write the failing core test**

Create `tools/zettel-cli/test/mcp.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp, MCP_PROTOCOL, type McpCtx, type McpTool } from "../src/mcp.ts";

const ctx: McpCtx = { list: () => [], resolveDir: () => null };
const echo: McpTool = {
  name: "echo",
  description: "answers what it was asked",
  inputSchema: { type: "object", properties: { say: { type: "string" } }, required: ["say"] },
  call: (args) => Promise.resolve(String(args["say"])),
};
const grumpy: McpTool = { ...echo, name: "grumpy", call: () => { throw new Error("no, and here is why"); } };

const rpc = (method: string, params: unknown = {}, id: number | null = 1): string =>
  JSON.stringify(id === null ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id, method, params });
const result = async (reply: { status: number; body: string | null }): Promise<Record<string, unknown>> =>
  (JSON.parse(reply.body ?? "{}") as { result: Record<string, unknown> }).result;

test("initialize names the protocol and the tools capability", async () => {
  const reply = await handleMcp([echo], rpc("initialize", { protocolVersion: MCP_PROTOCOL }), ctx);
  assert.equal(reply.status, 200);
  const r = await result(reply);
  assert.equal(r["protocolVersion"], MCP_PROTOCOL);
  assert.deepEqual(r["capabilities"], { tools: {} });
  assert.equal((r["serverInfo"] as { name: string }).name, "zettel-host");
});

test("a notification is accepted with an empty 202", async () => {
  const reply = await handleMcp([echo], rpc("notifications/initialized", {}, null), ctx);
  assert.equal(reply.status, 202);
  assert.equal(reply.body, null);
});

test("tools/list carries each tool's schema; tools/call runs one; a tool's refusal is isError, not a crash", async () => {
  const listed = await result(await handleMcp([echo, grumpy], rpc("tools/list"), ctx));
  assert.deepEqual((listed["tools"] as { name: string }[]).map((t) => t.name), ["echo", "grumpy"]);

  const ran = await result(await handleMcp([echo], rpc("tools/call", { name: "echo", arguments: { say: "hi" } }), ctx));
  assert.deepEqual(ran["content"], [{ type: "text", text: "hi" }]);
  assert.equal(ran["isError"], false);

  const refused = await result(await handleMcp([grumpy], rpc("tools/call", { name: "grumpy", arguments: {} }), ctx));
  assert.equal(refused["isError"], true);
  assert.match((refused["content"] as { text: string }[])[0]!.text, /no, and here is why/);
});

test("parse errors, unknown methods and unknown tools answer as JSON-RPC errors", async () => {
  const bad = await handleMcp([echo], "{not json", ctx);
  assert.equal((JSON.parse(bad.body!) as { error: { code: number } }).error.code, -32700);
  const missing = await handleMcp([echo], rpc("resources/list"), ctx);
  assert.equal((JSON.parse(missing.body!) as { error: { code: number } }).error.code, -32601);
  const noTool = await handleMcp([echo], rpc("tools/call", { name: "nope", arguments: {} }), ctx);
  assert.equal((JSON.parse(noTool.body!) as { error: { code: number } }).error.code, -32602);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd tools/zettel-cli && node --import tsx --test test/mcp.test.ts`
Expected: FAIL — `Cannot find module '../src/mcp.ts'`.

- [ ] **Step 3: Implement `mcp.ts`**

Create `tools/zettel-cli/src/mcp.ts`:

```ts
// THE MCP DOOR, HAND-ROLLED ON PURPOSE. Slice 1 speaks five JSON-RPC methods; an SDK would be
// this repo's first runtime dependency for a protocol whose needed surface fits on one screen.
// Transport is streamable-HTTP's degenerate case: one POST, one JSON reply, no SSE stream —
// enough for `claude mcp add --transport http`.

export interface McpRecordEntry { readonly name: string; readonly dir: string; readonly custody: "held" | "file" }
export interface McpCtx {
  readonly list: () => readonly McpRecordEntry[];
  readonly resolveDir: (name: string) => McpRecordEntry | null;
}
export interface McpTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly call: (args: Record<string, unknown>, ctx: McpCtx) => Promise<string>;
}
export interface McpReply { readonly status: number; readonly body: string | null }

export const MCP_PROTOCOL = "2025-06-18";

type Id = string | number;
const resultOf = (id: Id, result: unknown): McpReply =>
  ({ status: 200, body: JSON.stringify({ jsonrpc: "2.0", id, result }) });
const errorOf = (id: Id | null, code: number, message: string): McpReply =>
  ({ status: 200, body: JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) });

export const handleMcp = async (
  tools: readonly McpTool[], body: string, ctx: McpCtx,
): Promise<McpReply> => {
  let msg: { id?: unknown; method?: unknown; params?: unknown };
  try { msg = JSON.parse(body) as typeof msg; }
  catch { return errorOf(null, -32700, "the body is not JSON"); }
  const method = typeof msg.method === "string" ? msg.method : null;
  const id = typeof msg.id === "string" || typeof msg.id === "number" ? msg.id : null;
  if (method === null) return errorOf(id, -32600, "a request names its method");
  // A notification has no id and expects no answer. 202 with an empty body is the
  // streamable-HTTP shape for "heard".
  if (id === null) return { status: 202, body: null };

  if (method === "initialize") {
    return resultOf(id, {
      protocolVersion: MCP_PROTOCOL,
      capabilities: { tools: {} },
      serverInfo: { name: "zettel-host", version: "0" },
    });
  }
  if (method === "ping") return resultOf(id, {});
  if (method === "tools/list") {
    return resultOf(id, {
      tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    });
  }
  if (method === "tools/call") {
    const params = (msg.params ?? {}) as { name?: unknown; arguments?: unknown };
    const tool = tools.find((t) => t.name === params.name);
    if (tool === undefined) return errorOf(id, -32602, `no tool named ${JSON.stringify(params.name)}`);
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    // A TOOL'S REFUSAL IS A RESULT, NOT A PROTOCOL ERROR (MCP's own distinction): the model
    // reading isError can act on the sentence; a JSON-RPC error would read as a broken server.
    try {
      const text = await tool.call(args, ctx);
      return resultOf(id, { content: [{ type: "text", text }], isError: false });
    } catch (err) {
      return resultOf(id, { content: [{ type: "text", text: (err as Error).message }], isError: true });
    }
  }
  return errorOf(id, -32601, `this host does not speak ${JSON.stringify(method)}`);
};
```

- [ ] **Step 4: Run the core test**

Run: `cd tools/zettel-cli && node --import tsx --test test/mcp.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Write the failing mount test**

Create `tools/butler/test/mcp-mount.test.ts` (helpers as in `lifecycle.test.ts`):

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serveRoots } from "../src/serve.ts";
import { handleMcp, type McpTool } from "../../zettel-cli/src/mcp.ts";

const record = (dir: string): string => {
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  return dir;
};
const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));
const serving = async (
  rootsNow: () => { kind: "ok"; roots: readonly string[] },
  opts: Parameters<typeof serveRoots>[1] = {},
): Promise<{ base: string; stop: () => Promise<void> }> => {
  const server: Server = serveRoots(rootsNow, opts);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    stop: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
};

const shelfNames: McpTool = {
  name: "shelf_names",
  description: "names on the shelf, as the router sees them",
  inputSchema: { type: "object", properties: {} },
  call: (_args, ctx) => Promise.resolve(ctx.list().map((e) => `${e.name}:${e.custody}`).sort().join(",")),
};

test("the MCP endpoint answers under /.well-known/zettel/mcp with the router's own shelf as its ctx", async () => {
  const root = tmp("mcp-mount-"); record(join(root, "margin.zettel"));
  const held = tmp("mcp-mount-held-"); record(join(held, "notebook.zettel"));
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {
    heldRoot: held,
    mcp: (body, ctx) => handleMcp([shelfNames], body, ctx),
  });
  try {
    const res = await fetch(`${base}/.well-known/zettel/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "shelf_names", arguments: {} } }),
    });
    assert.equal(res.status, 200);
    const r = (await res.json()) as { result: { content: { text: string }[] } };
    assert.equal(r.result.content[0]!.text, "margin:file,notebook:held");

    assert.equal((await fetch(`${base}/.well-known/zettel/mcp`)).status, 405, "MCP here is POST-only");
  } finally { await stop(); }
});

test("a server started without an mcp handler refuses with a sentence", async () => {
  const root = tmp("mcp-none-"); record(join(root, "margin.zettel"));
  const { base, stop } = await serving(() => ({ kind: "ok", roots: [root] }), {});
  try {
    const res = await fetch(`${base}/.well-known/zettel/mcp`, { method: "POST", body: "{}" });
    assert.equal(res.status, 503);
  } finally { await stop(); }
});
```

- [ ] **Step 6: Run it to verify it fails, then mount**

Run: `cd tools/butler && node --test test/mcp-mount.test.ts` — expected FAIL (404 body, not a tool result).

In `tools/butler/src/serve.ts`: type-only import `import type { McpCtx, McpReply } from "../../zettel-cli/src/mcp.ts";`, constant `const MCP = `${WELL_KNOWN}/mcp`;`, option:

```ts
  /** The MCP endpoint's handler (spec §6) — injected like `custody`, and for the same law. */
  readonly mcp?: (body: string, ctx: McpCtx) => Promise<McpReply>;
```

Route, beside the `RECORDS` block (before `WELL_KNOWN`'s exact match):

```ts
    if (pathname === MCP) {
      const mcp = opts.mcp;
      if (mcp === undefined) {
        return sendJson(res, 503, JSON.stringify({ error: "this server was started without an MCP surface" }));
      }
      if (req.method !== "POST") {
        return sendJson(res, 405, JSON.stringify({ error: `MCP here is a POST to ${MCP}; ${req.method} is not answered` }));
      }
      // THE CTX IS THE ROUTER'S OWN SHELF — one resolver, not a second one growing in the tools.
      const ctxNow: McpCtx = {
        list: () => refreshed().docs.map((doc) => ({ name: doc.name, dir: doc.path, custody: custodyOf(doc.path) })),
        resolveDir: (name: string) => {
          const found = lookUp(name);
          return found.kind === "one"
            ? { name: found.doc.name, dir: found.doc.path, custody: custodyOf(found.doc.path) }
            : null;
        },
      };
      void readBody(req, 4 * 1024 * 1024).then(async (body) => {
        const reply = await mcp(body, ctxNow);
        if (reply.body === null) { res.writeHead(reply.status); return void res.end(); }
        sendJson(res, reply.status, reply.body);
      }).catch((err: Error) => sendJson(res, 400, JSON.stringify({ error: err.message })));
      return;
    }
```

- [ ] **Step 7: Run both suites**

Run: `cd tools/butler && node --test test/*.test.ts` and `cd tools/zettel-cli && node --import tsx --test test/mcp.test.ts`
Expected: all green.

- [ ] **Step 8: Commit**

```bash
git add tools/zettel-cli/src/mcp.ts tools/zettel-cli/test/mcp.test.ts tools/butler/src/serve.ts tools/butler/test/mcp-mount.test.ts
git commit -m "feat(host): MCP endpoint — hand-rolled JSON-RPC core, injected and mounted at /.well-known/zettel/mcp

Claude-Session: https://claude.ai/code/session_01UbrybJALsK6UeshuvxYB6s"
```

---

### Task 6: The slice-1 MCP tools

Six tools over the same `Client` verbs the CLI uses. Writes serialize per record through a promise-chain lock (two concurrent writes under one seat would otherwise mint the same counter; the second `writeTxn` would refuse on `wx`, which is safe but rude).

**Files:**
- Create: `tools/zettel-cli/src/mcp-tools.ts`
- Test: `tools/zettel-cli/test/mcp-tools.test.ts`

**Interfaces:**
- Consumes: `Client`, `loadDoc` from `@zettel/collaboration`; `readThreads`, `seatsInDoc` from `@zettel/marginalia`; `readDir`, `writeTxn` from `./doc-io.ts`; `bodyReadings`, `blockReading`, `renderBody`, `renderThreads` from `./reading.ts`; `CustodyHandlers` from `./custody.ts`; `McpCtx`, `McpTool` from `./mcp.ts`.
- Produces: `export const zettelTools: (custody: CustodyHandlers | null) => readonly McpTool[]` — tools named `zettel_list_records`, `zettel_create_record`, `zettel_read`, `zettel_comment`, `zettel_reply`, `zettel_export_record`. With `null` custody, the two custody tools refuse with a sentence when called (they still list).

- [ ] **Step 1: Write the failing test**

Create `tools/zettel-cli/test/mcp-tools.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, loadDoc } from "@zettel/collaboration";
import { readThreads } from "@zettel/marginalia";
import { custodyHandlers } from "../src/custody.ts";
import { zettelTools } from "../src/mcp-tools.ts";
import type { McpCtx, McpRecordEntry, McpTool } from "../src/mcp.ts";
import { readDir, writeTxn } from "../src/doc-io.ts";

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

/** A ctx over ONE held root — the router provides the real one; tests provide the same shape. */
const ctxOver = (heldRoot: string): McpCtx => {
  const list = (): McpRecordEntry[] => readdirSync(heldRoot)
    .filter((n) => n.endsWith(".zettel"))
    .map((n) => ({ name: n.slice(0, -".zettel".length), dir: join(heldRoot, n), custody: "held" as const }));
  return { list, resolveDir: (name) => list().find((e) => e.name === name) ?? null };
};

const toolNamed = (tools: readonly McpTool[], name: string): McpTool => {
  const tool = tools.find((t) => t.name === name);
  assert.ok(tool, `no tool named ${name}`);
  return tool;
};

test("create → read → comment → reply → export, end to end over the tools", async () => {
  const held = tmp("tools-held-");
  const custody = custodyHandlers(held);
  const tools = zettelTools(custody);
  const ctx = ctxOver(held);

  await toolNamed(tools, "zettel_create_record").call({ name: "notebook", seat: "cc/host-test" }, ctx);
  const dir = join(held, "notebook.zettel");
  assert.ok(existsSync(join(dir, "base.json")));

  const listed = await toolNamed(tools, "zettel_list_records").call({}, ctx);
  assert.match(listed, /notebook/);
  assert.doesNotMatch(listed, /"dir"/, "a held record's path is private (spec §5)");

  const read1 = await toolNamed(tools, "zettel_read").call({ record: "notebook" }, ctx);
  const handle = read1.trim().split(/\s+/)[0]!;  // renderBody with handles:true leads each row with its handle
  assert.ok(handle.length > 0, `no handle in: ${JSON.stringify(read1)}`);

  // The birth block is EMPTY, and an empty block refuses a comment (the CLI's own rule) —
  // so first give it text via zettel_reply? No: reply targets a thread. Slice-1 comment
  // anchors to the block's range; an empty block therefore refuses. Prove the refusal:
  await assert.rejects(
    toolNamed(tools, "zettel_comment").call({ record: "notebook", handle, text: "hello", seat: "cc/host-test" }, ctx),
    /empty block/,
  );

  // Fixture setup, not a door: grow the empty birth block through the kernel directly.
  // (Appending over MCP is slice-2 surface; the tracer grows it through POST /txn instead.)
  const grown = readDir(dir);
  const author = new Client("cc/host-fixture", grown.baseJson, grown.txns);
  writeTxn(dir, author.append("The first line of the notebook.", "test/fixture"));

  const read2 = await toolNamed(tools, "zettel_read").call({ record: "notebook" }, ctx);
  assert.match(read2, /first line of the notebook/);
  const handle2 = read2.split("\n").find((l) => l.includes("first line"))!.trim().split(/\s+/)[0]!;

  const commented = await toolNamed(tools, "zettel_comment").call(
    { record: "notebook", handle: handle2, text: "A first comment.", seat: "cc/host-test" }, ctx);
  const thread = (JSON.parse(commented) as { thread: string }).thread;
  assert.ok(thread.length > 0);

  await toolNamed(tools, "zettel_reply").call(
    { record: "notebook", handle: thread, markdown: "And a reply.", seat: "cc/host-test" }, ctx);

  const after = readDir(dir);
  const threads = readThreads(loadDoc(after.baseJson, after.txns));
  assert.equal(threads.length, 1);

  const dest = join(tmp("tools-dest-"), "notebook.zettel");
  const receipt = JSON.parse(await toolNamed(tools, "zettel_export_record").call(
    { record: "notebook", dest }, ctx)) as { txns: number; digest: string };
  assert.equal(receipt.txns, after.txns.length);
  assert.match(receipt.digest, /^sha256:/);
});

test("tools refuse the unknown and the unheld with sentences", async () => {
  const held = tmp("tools-refuse-");
  const tools = zettelTools(custodyHandlers(held));
  const ctx = ctxOver(held);
  await assert.rejects(toolNamed(tools, "zettel_read").call({ record: "ghost" }, ctx), /no record named/);
  await assert.rejects(toolNamed(tools, "zettel_create_record").call({ name: "x" }, ctx), /seat/);
  const bare = zettelTools(null);
  await assert.rejects(bare.find((t) => t.name === "zettel_create_record")!.call({ name: "x", seat: "s" }, ctx), /custody/);
});
```

(`Client.append(markdown: string, door: string, time?: number): TxnFile` — verified at `packages/collaboration/src/client-core.ts:737`.)

- [ ] **Step 2: Run it to verify it fails**

Run: `cd tools/zettel-cli && node --import tsx --test test/mcp-tools.test.ts`
Expected: FAIL — `Cannot find module '../src/mcp-tools.ts'`.

- [ ] **Step 3: Implement `mcp-tools.ts`**

Create `tools/zettel-cli/src/mcp-tools.ts`:

```ts
import { Client, loadDoc } from "@zettel/collaboration";
import { readThreads, seatsInDoc } from "@zettel/marginalia";
import { readDir, writeTxn } from "./doc-io.ts";
import { blockReading, bodyReadings, renderBody, renderThreads } from "./reading.ts";
import type { CustodyHandlers } from "./custody.ts";
import type { McpCtx, McpRecordEntry, McpTool } from "./mcp.ts";

// THE FIRST CALLER (spec §6). Every tool is a thin wrapper over the same Client verbs the CLI
// uses — cmdComment's mint-both-then-write-both shape included — so no second write model is
// born here (ADR 026 stays unimplemented, deliberately).

// WRITES SERIALIZE PER RECORD. Two concurrent writes under one seat would mint the same
// counter; the second writeTxn would refuse on wx (safe — the record cannot corrupt), but a
// refusal for a race the host caused is the host's to prevent. A promise chain per dir is the
// whole lock; the map is module-level because the host is one process.
const locks = new Map<string, Promise<unknown>>();
const withLock = <T>(dir: string, act: () => T): Promise<T> => {
  const prev = locks.get(dir) ?? Promise.resolve();
  const next = prev.then(act, act);
  locks.set(dir, next.then(() => undefined, () => undefined));
  return next;
};

const found = (ctx: McpCtx, name: unknown): McpRecordEntry => {
  if (typeof name !== "string" || name === "") throw new Error("name the record: {\"record\": …}");
  const hit = ctx.resolveDir(name);
  if (hit === null) throw new Error(`no record named ${JSON.stringify(name)} on this shelf`);
  return hit;
};
const asString = (args: Record<string, unknown>, key: string): string => {
  const v = args[key];
  if (typeof v !== "string" || v === "") throw new Error(`${key} is required: {"${key}": …}`);
  return v;
};
const clientFor = (dir: string, seat: string): Client => {
  const { baseJson, txns } = readDir(dir);
  return new Client(seat, baseJson, txns);
};

// EVERY `call` IS `async` ON PURPOSE: a refusal thrown before the first await must arrive as a
// rejection, which is the one shape both handleMcp's try/await and a test's assert.rejects see.
export const zettelTools = (custody: CustodyHandlers | null): readonly McpTool[] => [
  {
    name: "zettel_list_records",
    description: "Every record on this host's shelf, with its custody (held = app-held; file = file-backed).",
    inputSchema: { type: "object", properties: {} },
    call: async (_args, ctx) => JSON.stringify(ctx.list().map((e) =>
      e.custody === "held" ? { name: e.name, custody: e.custody } : { name: e.name, custody: e.custody, dir: e.dir })),
  },
  {
    name: "zettel_create_record",
    description: "Birth an app-held record. Refuses a name already on the shelf, either custody.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, seat: { type: "string", description: "the seat that owns the birth transaction, e.g. cc/my-session" } },
      required: ["name", "seat"],
    },
    call: async (args, ctx) => {
      if (custody === null) throw new Error("this host holds no custody; it was started without a held root");
      const name = asString(args, "name");
      const seat = asString(args, "seat");
      if (ctx.resolveDir(name) !== null) throw new Error(`a record named ${JSON.stringify(name)} is already on this shelf`);
      return JSON.stringify({ ...custody.birth(name, seat), custody: "held" });
    },
  },
  {
    name: "zettel_read",
    description: "Read a record: every block with its handle and author, then the comment threads.",
    inputSchema: { type: "object", properties: { record: { type: "string" } }, required: ["record"] },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const { baseJson, txns } = readDir(dir);
      const doc = loadDoc(baseJson, txns);
      const body = renderBody(bodyReadings(doc), { handles: true, authors: true });
      const threads = readThreads(doc);
      return threads.length === 0 ? body : `${body}\n\n${renderThreads(threads)}`;
    },
  },
  {
    name: "zettel_comment",
    description: "Open a comment thread on a block (by handle from zettel_read), with its first reply.",
    inputSchema: {
      type: "object",
      properties: { record: { type: "string" }, handle: { type: "string" }, text: { type: "string" }, seat: { type: "string" } },
      required: ["record", "handle", "text", "seat"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const handle = asString(args, "handle");
      const text = asString(args, "text");
      const seat = asString(args, "seat");
      return withLock(dir, () => {
        const c = clientFor(dir, seat);
        const block = blockReading(c.doc, handle);
        if (block === null) throw new Error(`no block with handle ${JSON.stringify(handle)}; zettel_read lists them`);
        if (block.from === block.to) throw new Error("cannot comment an empty block");
        // MINT BOTH, THEN WRITE BOTH — cmdComment's whole-write shape: a refused reply must
        // not leave a permanent empty thread in an append-only record.
        const { file, handle: thread } = c.comment(block.from, block.to, "mcp/comment", Date.now());
        const reply = c.replyMarkdown(thread, text, "mcp/comment", Date.now(), seatsInDoc(c.doc));
        writeTxn(dir, file);
        writeTxn(dir, reply);
        return JSON.stringify({ thread });
      });
    },
  },
  {
    name: "zettel_reply",
    description: "Reply on an existing thread (by thread handle). Markdown; @mentions of seats present in the doc are linked.",
    inputSchema: {
      type: "object",
      properties: { record: { type: "string" }, handle: { type: "string" }, markdown: { type: "string" }, seat: { type: "string" } },
      required: ["record", "handle", "markdown", "seat"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const handle = asString(args, "handle");
      const markdown = asString(args, "markdown");
      const seat = asString(args, "seat");
      return withLock(dir, () => {
        const c = clientFor(dir, seat);
        writeTxn(dir, c.replyMarkdown(handle, markdown, "mcp/reply", Date.now(), seatsInDoc(c.doc)));
        return JSON.stringify({ replied: handle });
      });
    },
  },
  {
    name: "zettel_export_record",
    description: "Materialize an app-held record as a .zettel directory at dest. The held record stays live; the export is a snapshot.",
    inputSchema: {
      type: "object",
      properties: { record: { type: "string" }, dest: { type: "string" } },
      required: ["record", "dest"],
    },
    call: async (args, ctx) => {
      if (custody === null) throw new Error("this host holds no custody; it was started without a held root");
      const entry = found(ctx, args["record"]);
      if (entry.custody !== "held") throw new Error(`${entry.name} is not app-held; a file-backed record needs no export`);
      return withLock(entry.dir, () => JSON.stringify(custody.exportTo(entry.dir, asString(args, "dest"))));
    },
  },
];
```

- [ ] **Step 4: Run the test, then the whole CLI suite**

Run: `cd tools/zettel-cli && node --import tsx --test test/mcp-tools.test.ts && node --import tsx --test test/*.test.ts`
Expected: all green.

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/src/mcp-tools.ts tools/zettel-cli/test/mcp-tools.test.ts
git commit -m "feat(cli): the six slice-1 MCP tools — Client verbs behind tool schemas, writes locked per record

Claude-Session: https://claude.ai/code/session_01UbrybJALsK6UeshuvxYB6s"
```

---

### Task 7: Wire `cmdServe` — the host by default — plus version + changelog

`zettel serve` becomes the host: held root resolved (override for tests), custody and MCP injected, banner says so. New user-visible surface ⇒ MINOR bump + changelog, same commit.

**Files:**
- Modify: `tools/zettel-cli/src/serve-verb.ts`, `tools/zettel-cli/package.json`, `tools/zettel-cli/CHANGELOG.md`
- Test: extend `tools/zettel-cli/test/serve-verb.test.ts`

**Interfaces:**
- Consumes: `custodyHandlers`, `defaultHeldRoot` from `./custody.ts`; `handleMcp` from `./mcp.ts`; `zettelTools` from `./mcp-tools.ts`.
- Produces: `ServeVerbOpts.heldRoot?: string`; a running `zettel serve` whose handshake shelf includes held records and whose `/.well-known/zettel/{records,mcp}` routes answer.

- [ ] **Step 1: Write the failing test**

Append to `tools/zettel-cli/test/serve-verb.test.ts`, using its existing `sandbox()`/`rootWith()` helpers exactly as its other tests do (each `Sandbox` gains nothing; pass `heldRoot` alongside):

```ts
test("zettel serve is the host: custody and MCP answer on the served origin", async () => {
  const opts = sandbox();
  rootWith(opts, "margin");
  const heldRoot = join(realpathSync(mkdtempSync(join(tmpdir(), "serve-held-"))), "held");
  const { origin, stop } = await cmdServe({ ...opts, heldRoot });
  try {
    const born = await fetch(`${origin}/.well-known/zettel/records`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "notebook", seat: "cc/serve-test" }),
    });
    assert.equal(born.status, 201, await born.text());
    assert.equal((await fetch(`${origin}/notebook/doc`)).status, 200, "born and immediately served");

    const init = await fetch(`${origin}/.well-known/zettel/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    const facts = (await init.json()) as { result: { serverInfo: { name: string } } };
    assert.equal(facts.result.serverInfo.name, "zettel-host");
  } finally { await stop(); }
});
```

(Add `mkdtempSync`, `realpathSync`, `tmpdir`, `join` to the file's imports if not present — they are, per its header.)

- [ ] **Step 2: Run it to verify it fails**

Run: `cd tools/zettel-cli && node --import tsx --test test/serve-verb.test.ts`
Expected: the new test FAILS (503/404 — `cmdServe` injects nothing yet); the file's existing tests stay green.

- [ ] **Step 3: Wire it**

In `tools/zettel-cli/src/serve-verb.ts`:

1. Imports: `import { custodyHandlers, defaultHeldRoot } from "./custody.ts";`, `import { handleMcp } from "./mcp.ts";`, `import { zettelTools } from "./mcp-tools.ts";`

2. `ServeVerbOpts` gains:

```ts
  /** The custody directory. Tests inject a temp dir; the real verb holds records under
   * `$XDG_DATA_HOME/zettel/held` (see custody.ts). */
  readonly heldRoot?: string;
```

3. In `cmdServe`, above the `serveRoots` call:

```ts
  // THE HOST'S CUSTODY AND ITS FIRST CALLER (spec §4). Both injected here, where the CLI's
  // knowledge lives, for the same reason seatFor is: the relay routes, it does not mint.
  const heldRoot = opts.heldRoot ?? defaultHeldRoot(opts.env ?? process.env);
  const custody = custodyHandlers(heldRoot);
  const tools = zettelTools(custody);
```

and add to the `serveRoots` options object:

```ts
    heldRoot,
    custody,
    mcp: (body, ctx) => handleMcp(tools, body, ctx),
```

4. Banner: add one line after the `documents` line in `banner()` — signature change: pass `origin` is already there; add the line

```ts
    `  ${label("mcp")}${ansi("4;36", `${origin}/.well-known/zettel/mcp`)}`,
```

- [ ] **Step 4: Version + changelog (same commit)**

- `tools/zettel-cli/package.json`: bump MINOR from its current value (0.38.2 at plan time → `0.39.0`; if another session moved it, bump minor from what you find).
- `tools/zettel-cli/CHANGELOG.md`: new entry at the top, matching the file's existing entry format exactly, version matching the manifest, with bullets:
  - `zettel serve` is now the host: records can be born **app-held** under `$XDG_DATA_HOME/zettel/held` and served like any record.
  - New lifecycle API on the served origin: `GET/POST /.well-known/zettel/records` (list with custody, birth) and `POST /<name>/export` (materialize a held record; refuses to overwrite; answers with a quoted replica identity).
  - New MCP endpoint at `/.well-known/zettel/mcp` (streamable-HTTP, POST-only) with six tools: `zettel_list_records`, `zettel_create_record`, `zettel_read`, `zettel_comment`, `zettel_reply`, `zettel_export_record`. Connect with `claude mcp add --transport http zettel <origin>/.well-known/zettel/mcp`.
  - Server protocol bumped to v3.

- [ ] **Step 5: Run the CLI suite (version gate included)**

Run: `cd tools/zettel-cli && node --import tsx --test test/*.test.ts`
Expected: green, including `test/version.test.ts` (manifest ↔ changelog pairing) and every pre-existing serve test.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/serve-verb.ts tools/zettel-cli/test/serve-verb.test.ts tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md
git commit -m "feat(cli): zettel serve is the host — custody + MCP wired by default; 0.39.0

Claude-Session: https://claude.ai/code/session_01UbrybJALsK6UeshuvxYB6s"
```

---

### Task 8: The tracer — the slice's definition of done

One test that walks the spec's §1 sentence end to end: birth via MCP → comment via MCP → the SSE `txn` doorbell fires → `/doc` serves the bytes → export → digests and files match. Plus the Newsprint routing half: the editor page and its chrome answer for a held record.

**Files:**
- Test: `tools/zettel-cli/test/host-tracer.test.ts` (new)

**Interfaces:**
- Consumes: everything above, through HTTP only — the tracer talks to the host the way a real caller does.

- [ ] **Step 1: Write the tracer**

Create `tools/zettel-cli/test/host-tracer.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, loadDoc, docDigest } from "@zettel/collaboration";
import { cmdServe } from "../src/serve-verb.ts";
import { addRoot } from "../src/roots.ts";
import { readDir } from "../src/doc-io.ts";

// THE TRACER (spec §1): the host starts; a record is born app-held through MCP; it is edited
// through MCP; the record surface rings the SSE doorbell; it exports byte-faithfully. This test
// is the slice's definition of done.

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));
const MCP = "/.well-known/zettel/mcp";

let nextId = 0;
const call = async (origin: string, method: string, params: unknown): Promise<Record<string, unknown>> => {
  const res = await fetch(`${origin}${MCP}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++nextId, method, params }),
  });
  const parsed = (await res.json()) as { result?: Record<string, unknown>; error?: { message: string } };
  assert.equal(parsed.error, undefined, `MCP error from ${method}: ${parsed.error?.message}`);
  return parsed.result!;
};
const tool = async (origin: string, name: string, args: Record<string, unknown>): Promise<string> => {
  const r = await call(origin, "tools/call", { name, arguments: args });
  const content = (r["content"] as { text: string }[])[0]!.text;
  assert.equal(r["isError"], false, `${name} refused: ${content}`);
  return content;
};

test("the tracer: born app-held over MCP, edited over MCP, doorbell rings, exports byte-faithfully", async () => {
  const base = tmp("tracer-");
  const configDir = join(base, "config");
  const stateDir = join(base, "state");
  const staticDir = join(base, "static");
  mkdirSync(staticDir, { recursive: true });
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>newsprint</title>");
  const root = join(base, "root");
  mkdirSync(root, { recursive: true });
  assert.equal(addRoot(root, { configDir }).kind, "added");
  const heldRoot = join(base, "held");

  const { origin, stop } = await cmdServe({
    configDir, stateDir, staticDir, heldRoot, noBrowser: true, log: () => {},
  });
  try {
    // Birth, through the first caller.
    await tool(origin, "zettel_create_record", { name: "notebook", seat: "cc/tracer" });

    // The doorbell: hold the stream open BEFORE writing, then write, then hear it ring.
    const events = await fetch(`${origin}/notebook/events?as=cc/tracer-ear`);
    assert.equal(events.status, 200);
    const reader = events.body!.getReader();
    const heard = (async (): Promise<string> => {
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        assert.ok(!done, "the stream ended before the doorbell rang");
        buffer += decoder.decode(value, { stream: true });
        const frame = buffer.split("\n\n").find((f) => f.includes("event: txn"));
        if (frame !== undefined) return frame;
      }
    })();

    // The edit path, in three movements: MCP's comment refuses the EMPTY birth block (proving
    // the refusal travels the wire), the block is grown through the record surface's own door
    // (POST /txn — the same door Newsprint uses), and then the comment lands over MCP.
    const read1 = await tool(origin, "zettel_read", { record: "notebook" });
    const handle = read1.trim().split(/\s+/)[0]!;
    const refusal = await call(origin, "tools/call",
      { name: "zettel_comment", arguments: { record: "notebook", handle, text: "hi", seat: "cc/tracer" } });
    assert.equal(refusal["isError"], true, "an empty birth block refuses a comment, over the wire too");

    // Grow the block through the record surface (Newsprint's own door): POST /txn answers 201.
    const held = readDir(join(heldRoot, "notebook.zettel"));
    const author = new Client("cc/tracer", held.baseJson, held.txns);
    const grow = author.append("The first line of the notebook.", "test/tracer");
    const posted = await fetch(`${origin}/notebook/txn?name=${encodeURIComponent(grow.name)}`, {
      method: "POST", body: grow.json,
    });
    assert.equal(posted.status, 201, await posted.text());

    // The doorbell rang for that write.
    assert.match(await heard, /event: txn/);

    // Now the comment lands, over MCP.
    const read2 = await tool(origin, "zettel_read", { record: "notebook" });
    const row = read2.split("\n").find((l) => l.includes("first line"))!;
    const handle2 = row.trim().split(/\s+/)[0]!;
    const thread = (JSON.parse(await tool(origin, "zettel_comment",
      { record: "notebook", handle: handle2, text: "A first comment.", seat: "cc/tracer" })) as { thread: string }).thread;
    await tool(origin, "zettel_reply",
      { record: "notebook", handle: thread, markdown: "And a reply.", seat: "cc/tracer" });

    // The editor page answers for a held record (Newsprint routing, chrome injected).
    const page = await fetch(`${origin}/notebook/`);
    assert.match(await page.text(), /<title>newsprint<\/title>/);

    // Export, and prove it: same digest, same files, and the receipt's numbers are the record's.
    const dest = join(tmp("tracer-dest-"), "notebook.zettel");
    const receipt = JSON.parse(await tool(origin, "zettel_export_record",
      { record: "notebook", dest })) as { txns: number; digest: string };
    const heldNow = readDir(join(heldRoot, "notebook.zettel"));
    const copy = readDir(dest);
    assert.equal(receipt.txns, heldNow.txns.length);
    assert.equal(copy.baseJson, heldNow.baseJson);
    assert.deepEqual(copy.txns, heldNow.txns, "every txn byte-identical — export is the identity function plus proof");
    assert.equal(docDigest(loadDoc(copy.baseJson, copy.txns)), docDigest(loadDoc(heldNow.baseJson, heldNow.txns)));

    await reader.cancel();
  } finally { await stop(); }
});
```

- [ ] **Step 2: Run the tracer**

Run: `cd tools/zettel-cli && node --import tsx --test test/host-tracer.test.ts`
Expected: PASS. If the SSE read hangs, the doorbell did not ring for a held record — that is a real Task-2 defect (fs.watch not attached to the held dir's record closure), not a test problem; debug there.

- [ ] **Step 3: Run everything**

Run: `cd tools/butler && node --test test/*.test.ts`, then `cd tools/zettel-cli && node --import tsx --test test/*.test.ts`, then `cd tools/zettel-cli && npx tsc --noEmit -p tsconfig.json` (the CLI's own typecheck — nothing else runs it; see the repo's history of `tsc -b` gaps).
Expected: all green, typecheck clean.

- [ ] **Step 4: Commit**

```bash
git add tools/zettel-cli/test/host-tracer.test.ts
git commit -m "test(host): the slice-1 tracer — MCP birth, doorbell, editor page, proven export

Claude-Session: https://claude.ai/code/session_01UbrybJALsK6UeshuvxYB6s"
```

---

## After the last task

1. Re-run both suites and the CLI typecheck from the worktree one final time (fix rounds can regress earlier gates).
2. Whole-branch review: read `git diff main...cc/zettel-host-spec` as one diff before requesting review.
3. Manual Newsprint check (requires Julian or an explicitly-approved browser step): `zettel serve` from the branch, create a held record over MCP, open `<origin>/<name>/?as=julian` in a real browser, type a line, confirm it lands in the held record's `txns/` and re-renders. The tracer covers routing; this covers the live surface.
4. Merge decision belongs to the finishing-a-development-branch skill; **no remote push** without Julian's explicit request.
