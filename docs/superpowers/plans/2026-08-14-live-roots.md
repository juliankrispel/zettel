# Live Roots Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A running `zettel` server picks up `zettel roots add` without a restart, without ever serving less than it was serving a moment before.

**Architecture:** `serveRoots` stops taking a frozen root array and starts taking a reader (`() => RootsRead`). The shelf cache invalidates when the root list actually changes, on hits as well as misses. An unreadable `roots.json` holds the last good roots; an unreachable root is reported rather than thrown. Boot stays strict.

**Tech Stack:** TypeScript, Node 22 (native test runner — **not** vitest for `tools/*`), pnpm workspace.

**Spec:** `docs/superpowers/specs/2026-08-14-live-roots-design.md`. Read it first; every task cites a section.

## Global Constraints

- **Branch:** `live-roots`. **Worktree:** `.worktrees/live-roots`. All work happens there.
- **NEVER run `pnpm` in this worktree.** `node_modules` is a symlink to the primary's, and pnpm's dep-status check tries to *purge the modules directory* — it aborted only because there is no TTY. Drive `node` directly. (`pnpm --filter zettel test` fails this way before running a single test.)
- **`cd X && cmd` silently runs nothing in this repo** — the nvm-wrapped `cd` exits non-zero without a `.nvmrc`. Use `cd X; cmd` or `git -C`.
- **Test commands** (measured green on this branch before any change):
  - zettel-cli — `cd tools/zettel-cli; node --import tsx --test test/*.test.ts` → **750 pass, 0 fail**
  - butler — `cd tools/butler; node --test test/*.test.ts` → **157 pass, 0 fail** (no `--import tsx`; native type-stripping)
  - reachability gate — `npx vitest run scripts/test-files-are-reachable.test.ts` → **1 pass**
  - CLI typecheck — `cd tools/zettel-cli; npx tsc --noEmit -p tsconfig.json` → **clean**. Run this, not `tsc -b`: `tsc -b` skips packages the root tsconfig does not reference and has shipped a red `tools/zettel-cli` as green.
- **A test count is the evidence, not the word "passed".** Every verification step below names the number to expect.
- **Never `git add -A` or `git add .`** — stage paths explicitly. Other seats write `*.zettel` records into this tree at any moment.
- **Targeted edits only.** No `sed`/`perl` batch substitution across test files: a `perl -0pi` sweep has previously inverted assertions in this repo while looking like a rename.
- **Version:** `tools/zettel-cli/package.json` 0.15.0 → **0.16.0**, with a `CHANGELOG.md` entry, in the same commit (Task 8).
- **`PROTOCOL_VERSION`:** 1 → **2** (Task 5).
- **Out of scope, report rather than fix:** nested/duplicate roots, `ServedRecord` eviction on root removal, the ephemeral port. If one surfaces, say so; do not absorb it.

---

## File Structure

| File | Responsibility | Task |
|---|---|---|
| `tools/zettel-cli/src/roots.ts` | add `RootsRead` + `readRootsChecked`; `readRoots` becomes a wrapper | 1 |
| `tools/zettel-cli/test/roots-read.test.ts` | **create** — absent vs empty vs corrupt | 1 |
| `tools/zettel-cli/src/shelf.ts` | `RootTrouble`, `Scan.unreachable`, `onUnreachableRoot`, root-vs-subdir readdir split | 2 |
| `tools/zettel-cli/test/shelf-unreachable.test.ts` | **create** — 3a and 3b | 2 |
| `tools/butler/src/serve.ts` | thunk signature, `currentShelf` with last-good, backstop, wire fields | 3, 4, 5 |
| `tools/butler/test/live-roots.test.ts` | **create** — gates 1–5, 9 | 3, 4 |
| `tools/butler/src/shelf-page.ts` | render unreachable roots and config problem | 5 |
| `tools/zettel-cli/src/handshake.ts` | accept the two new fields | 5 |
| `tools/butler/src/protocol.ts` | version 2 | 5 |
| `tools/zettel-cli/src/serve-control.ts` | print them in `--status` | 5 |
| `tools/zettel-cli/src/serve-verb.ts` | strict boot, pass the reader | 6 |
| `tools/zettel-cli/src/discovery.ts` | stop requiring `roots`; rewrite its comment | 7 |
| `tools/zettel-cli/src/edit.ts` | drop "restart the server" | 8 |

---

### Task 1: `RootsRead` — a read that tells absent from corrupt

**Spec:** §2, "The failure this introduces, which is not the one it looks like".

**Why:** `readRoots` degrades a corrupt `roots.json` to `[]` (`roots.ts:38`, `:40`). That is right for CLI verbs and catastrophic as a server input — the server would build an empty shelf and 404 everything while reporting success.

**Files:**
- Modify: `tools/zettel-cli/src/roots.ts:30-43`
- Test: `tools/zettel-cli/test/roots-read.test.ts` (create)

**Interfaces:**
- Produces: `RootsRead` (`{kind:"ok", roots} | {kind:"unreadable", reason}`), `readRootsChecked(opts?: RootsOpts): RootsRead`. `readRoots` keeps its exact current signature and behaviour.

- [ ] **Step 1: Write the failing test**

Create `tools/zettel-cli/test/roots-read.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRoots, readRootsChecked, rootsPath } from "../src/roots.ts";

// ABSENT, EMPTY AND CORRUPT ARE THREE STATES, NOT ONE.
//
// `readRoots` folds all three to `[]`, which is right for a CLI verb ("one bad byte must not make
// every verb refuse") and wrong for a server that would build an empty shelf out of a half-saved
// file and answer 404 to every document while reporting success.

const sandbox = (): { configDir: string } => ({
  configDir: mkdtempSync(join(tmpdir(), "roots-read-")),
});

test("no file at all is no roots configured -- ok, not unreadable", () => {
  const opts = sandbox();
  const read = readRootsChecked(opts);
  assert.equal(read.kind, "ok");
  assert.deepEqual(read.kind === "ok" ? [...read.roots] : null, []);
});

test("an empty array is a REAL answer -- ok with no roots, never unreadable", () => {
  const opts = sandbox();
  writeFileSync(rootsPath(opts), "[]\n");
  const read = readRootsChecked(opts);
  assert.equal(read.kind, "ok", "'no roots configured' is an ordinary first-run state");
  assert.deepEqual(read.kind === "ok" ? [...read.roots] : null, []);
});

test("a stored list reads back", () => {
  const opts = sandbox();
  writeFileSync(rootsPath(opts), JSON.stringify(["/a", "/b"]));
  const read = readRootsChecked(opts);
  assert.equal(read.kind, "ok");
  assert.deepEqual(read.kind === "ok" ? [...read.roots] : null, ["/a", "/b"]);
});

test("a half-saved file is UNREADABLE, and the reason names the file", () => {
  const opts = sandbox();
  writeFileSync(rootsPath(opts), '["/a", "/b"');
  const read = readRootsChecked(opts);
  assert.equal(read.kind, "unreadable", "a truncated write must not read as 'no roots'");
  assert.match(read.kind === "unreadable" ? read.reason : "", /roots\.json/u);
});

test("valid JSON of the wrong shape is unreadable, not empty", () => {
  const opts = sandbox();
  writeFileSync(rootsPath(opts), JSON.stringify({ roots: ["/a"] }));
  const read = readRootsChecked(opts);
  assert.equal(read.kind, "unreadable");
});

test("readRoots still degrades to [] for every unreadable case -- the CLI contract is unchanged", () => {
  const opts = sandbox();
  writeFileSync(rootsPath(opts), "{ not json at all");
  assert.deepEqual([...readRoots(opts)], []);
});
```

- [ ] **Step 2: Run it and watch it fail**

```
cd tools/zettel-cli; node --import tsx --test test/roots-read.test.ts
```
Expected: FAIL — `SyntaxError: The requested module '../src/roots.ts' does not provide an export named 'readRootsChecked'`.

- [ ] **Step 3: Implement**

In `tools/zettel-cli/src/roots.ts`, replace the body of `readRoots` (lines 30-43) with:

```ts
/**
 * ABSENT, EMPTY, AND CORRUPT ARE THREE ANSWERS.
 *
 * `readRoots` below folds them to two, and is right to: one bad byte must not make every verb
 * refuse. But a SERVER that re-reads this file cannot use that folding -- an unreadable file
 * would become zero roots, and zero roots is a well-formed empty shelf that 404s every document
 * while reporting success. Silence is the one failure this file must not manufacture.
 *
 * A MISSING FILE AND A LITERAL `[]` ARE BOTH `ok`. "No roots are configured" is a true and
 * ordinary first-run state, and calling it a problem would make the first run look broken.
 */
export const readRootsChecked = (opts?: RootsOpts): RootsRead => {
  const file = rootsPath(opts);
  if (!existsSync(file)) return { kind: "ok", roots: [] };
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (err) {
    return { kind: "unreadable", reason: `${file} could not be read: ${(err as Error).message}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { kind: "unreadable", reason: `${file} is not valid JSON: ${(err as Error).message}` };
  }
  if (!Array.isArray(parsed)) {
    return { kind: "unreadable", reason: `${file} must hold a JSON array of folder paths.` };
  }
  return {
    kind: "ok",
    roots: parsed.filter((r): r is string => typeof r === "string" && r.trim() !== ""),
  };
};

/**
 * The CLI's read: unreadable degrades to "no roots", exactly as it always has.
 *
 * A corrupt file degrades the way a corrupt seats.json degrades to "no seats": one bad byte must
 * not make every verb refuse. An empty shelf is visible and fixable; a crash on startup is
 * neither. ONE PARSER, TWO POLICIES -- the server's is `readRootsChecked`.
 */
export const readRoots = (opts?: RootsOpts): readonly string[] => {
  const read = readRootsChecked(opts);
  return read.kind === "ok" ? read.roots : [];
};
```

And add above them, beside `RootsOpts`:

```ts
/** A read of `roots.json` that has not thrown away why it failed. */
export type RootsRead =
  | { readonly kind: "ok"; readonly roots: readonly string[] }
  | { readonly kind: "unreadable"; readonly reason: string };
```

- [ ] **Step 4: Run the new test**

```
cd tools/zettel-cli; node --import tsx --test test/roots-read.test.ts
```
Expected: `# pass 6`, `# fail 0`.

- [ ] **Step 5: Run the whole CLI suite — `readRoots` must be untouched in behaviour**

```
cd tools/zettel-cli; node --import tsx --test test/*.test.ts
```
Expected: `# pass 756`, `# fail 0` (750 baseline + 6 new). If `roots.test.ts` or `discovery.test.ts` reds, the wrapper changed behaviour — fix the wrapper, not the test.

- [ ] **Step 6: Prove the gate is not decorative**

Temporarily change `readRootsChecked`'s non-array branch to `return { kind: "ok", roots: [] }`. Re-run `test/roots-read.test.ts`. Expected: the "wrong shape" test FAILS. Revert.

- [ ] **Step 7: Commit**

```bash
git add tools/zettel-cli/src/roots.ts tools/zettel-cli/test/roots-read.test.ts
git commit -m "feat(roots): a read that distinguishes absent, empty and corrupt"
```

---

### Task 2: `scan` reports unreachable roots instead of throwing — and stops swallowing the root

**Spec:** §3, both 3a and 3b.

**Why:** 3a — `scan` throws from inside the request handler, killing the process. 3b — `readdirSync`'s `catch { continue }` is commented "unreadable subdirectory — noise", but the **first** `stack.pop()` is the root, so a volume that resolves and cannot be listed is silently skipped.

**Files:**
- Modify: `tools/zettel-cli/src/shelf.ts:341-372`
- Modify: `tools/zettel-cli/test/shelf.test.ts:183` (the existing throw assertion)
- Test: `tools/zettel-cli/test/shelf-unreachable.test.ts` (create)

**Interfaces:**
- Consumes: nothing from Task 1.
- Produces: `RootTrouble {root: string; reason: string}`; `Scan` gains `readonly unreachable: readonly RootTrouble[]`; `scan(roots, opts?: {onUnreachableRoot?: "throw" | "report"})`. Default stays `"throw"`, so `shelfFor` and every existing caller are unchanged.

- [ ] **Step 1: Write the failing test**

Create `tools/zettel-cli/test/shelf-unreachable.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scan } from "../src/shelf.ts";

// A ROOT CAN FAIL IN TWO PLACES, AND ONLY ONE OF THEM USED TO BE VISIBLE.
//
// `realpathSync` catches the volume that is gone. `readdirSync` catches the volume that is still
// mounted and cannot be listed -- and that one was swallowed by the catch meant for unreadable
// SUBdirectories, because the first thing the walk pops is the root itself.

const record = (dir: string): void => {
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
};

const bootRoot = (...names: readonly string[]): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "unreachable-")));
  for (const name of names) record(join(root, `${name}.zettel`));
  return root;
};

test("strict is the DEFAULT -- an absent root still throws, so no existing caller shifts", () => {
  assert.throws(() => scan(["/no/such/root"]), /does not exist or cannot be read/u);
});

test("report: an absent root is named with a reason instead of thrown", () => {
  const good = bootRoot("margin");
  const out = scan([good, "/no/such/root"], { onUnreachableRoot: "report" });
  assert.equal(out.docs.length, 1, "the reachable root still yields its document");
  assert.equal(out.unreachable.length, 1);
  assert.equal(out.unreachable[0]!.root, "/no/such/root");
  assert.match(out.unreachable[0]!.reason, /ENOENT|does not exist/u);
});

test("report: a root that RESOLVES but cannot be LISTED is reported, not silently skipped", () => {
  const good = bootRoot("margin");
  const blind = realpathSync(mkdtempSync(join(tmpdir(), "blind-")));
  record(join(blind, "hidden.zettel"));
  chmodSync(blind, 0o000); // resolves, refuses to list -- the unmounted-volume shape
  try {
    const out = scan([good, blind], { onUnreachableRoot: "report" });
    assert.equal(out.docs.length, 1, "only the readable root's document is found");
    assert.equal(out.unreachable.length, 1, "the unlistable ROOT must not read as ordinary noise");
    assert.equal(out.unreachable[0]!.root, blind);
  } finally {
    chmodSync(blind, 0o700);
  }
});

test("a subdirectory that cannot be listed stays NOISE -- that judgement is unchanged", () => {
  const root = bootRoot("margin");
  const deaf = join(root, "deaf");
  mkdirSync(deaf, { recursive: true });
  chmodSync(deaf, 0o000);
  try {
    const out = scan([root], { onUnreachableRoot: "report" });
    assert.equal(out.unreachable.length, 0, "only the ROOT is a mistake; below it is noise");
    assert.equal(out.docs.length, 1);
  } finally {
    chmodSync(deaf, 0o700);
  }
});

test("strict throws for the unlistable root too, not only the absent one", () => {
  const blind = realpathSync(mkdtempSync(join(tmpdir(), "blind-strict-")));
  chmodSync(blind, 0o000);
  try {
    assert.throws(() => scan([blind]), /could not be listed/u);
  } finally {
    chmodSync(blind, 0o700);
  }
});
```

> **If you are running as root**, `chmod 000` does not deny you and the two `blind` tests will not
> fail as written. Do not delete them and do not weaken them — run the suite as an ordinary user.
> Report the situation instead.

- [ ] **Step 2: Run it and watch it fail**

```
cd tools/zettel-cli; node --import tsx --test test/shelf-unreachable.test.ts
```
Expected: FAIL. The `report` tests throw (`scan` takes no options yet); the unlistable-root test fails on `unreachable.length` being 0.

- [ ] **Step 3: Implement**

In `tools/zettel-cli/src/shelf.ts`, replace the `Scan` interface and the whole `scan` function:

```ts
/** A root the walk could not use, and why. Named rather than dropped. */
export interface RootTrouble {
  readonly root: string;
  /** The errno where there is one, else the message -- so a report can say WHICH failure. */
  readonly reason: string;
}

export interface Scan {
  /** Absolute realpaths of every record found, deduplicated. */
  readonly docs: readonly string[];
  /** `*.zettel` directories with no `base.json`. Named, not swallowed. */
  readonly malformed: readonly string[];
  /** Roots that could not be walked. Empty unless `onUnreachableRoot: "report"`. */
  readonly unreachable: readonly RootTrouble[];
}

export interface ScanOpts {
  /**
   * What an unusable root does. `"throw"` (the default) is for STARTUP, where a configuration
   * mistake must stop the person rather than quietly shorten their shelf. `"report"` is for a
   * RUNNING server, where one dead volume must not take the other roots' documents down with it
   * -- and where a throw is an uncaught exception in an http listener, which ends the process.
   */
  readonly onUnreachableRoot?: "throw" | "report";
}

const why = (err: unknown): string =>
  (err as NodeJS.ErrnoException)?.code ?? (err as Error)?.message ?? "unknown error";

export const scan = (roots: readonly string[], opts: ScanOpts = {}): Scan => {
  const docs = new Set<string>();
  const malformed = new Set<string>();
  const unreachable: RootTrouble[] = [];
  const tolerant = opts.onUnreachableRoot === "report";

  const trouble = (root: string, reason: string): void => {
    if (!tolerant) throw new Error(`zettel: root ${JSON.stringify(root)} ${reason}`);
    unreachable.push({ root, reason });
  };

  for (const root of roots) {
    let real: string;
    try {
      real = realpathSync(root);
    } catch (err) {
      trouble(root, `does not exist or cannot be read (${why(err)}).`);
      continue;
    }
    // ROOT-NESS TRAVELS WITH THE DIRECTORY. It used to be implicit in "the first pop", which is
    // true and unsayable at the catch site -- which is exactly how the root's own readdir failure
    // ended up wearing the comment written for subdirectories.
    const stack: { dir: string; isRoot: boolean }[] = [{ dir: real, isRoot: true }];
    while (stack.length > 0) {
      const { dir, isRoot } = stack.pop()!;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch (err) {
        // A SUBDIRECTORY is ordinary filesystem noise on a machine with other people's files on
        // it. THE ROOT IS NOT: a mount point that still resolves while its volume is gone fails
        // HERE rather than at `realpathSync` above, and swallowing it is how a shelf goes quietly
        // short -- the exact silent-skip this module's `malformed` set exists to refuse.
        if (isRoot) trouble(root, `could not be listed (${why(err)}).`);
        continue;
      }
      for (const entry of entries) {
        // `isDirectory()` is lstat-based, so it is FALSE for a symlink to a directory -- which is
        // what stops the walk following links, and is the whole guard. Symlinks staying unfollowed
        // matters twice over -- they make the walk cyclic, and a link into a worktree reintroduces
        // exactly the copies `prunes` removes.
        if (!entry.isDirectory() || prunes(entry.name)) continue;
        const path = join(dir, entry.name);
        if (entry.name.endsWith(RECORD_SUFFIX)) {
          // Never descended into: `txns/` is not a shelf of documents.
          if (existsSync(join(path, "base.json"))) docs.add(path);
          else malformed.add(path);
          continue;
        }
        stack.push({ dir: path, isRoot: false });
      }
    }
  }
  return { docs: [...docs].sort(), malformed: [...malformed].sort(), unreachable };
};
```

Leave the long doc comment above `scan` in place; add one line to it:

```
 * `onUnreachableRoot` decides whether a bad root throws or is reported -- see `ScanOpts`.
```

- [ ] **Step 4: Run the new test**

```
cd tools/zettel-cli; node --import tsx --test test/shelf-unreachable.test.ts
```
Expected: `# pass 5`, `# fail 0`.

- [ ] **Step 5: Run the whole CLI suite**

```
cd tools/zettel-cli; node --import tsx --test test/*.test.ts
```
Expected: `# pass 761`, `# fail 0` (756 + 5). `shelf.test.ts:183` should still pass unchanged — strict is the default. If it reds, the default flipped; fix the default.

- [ ] **Step 6: Prove 3b's gate is not decorative**

Change `if (isRoot) trouble(...)` to `if (false) trouble(...)`. Re-run `test/shelf-unreachable.test.ts`. Expected: the unlistable-root test FAILS and the subdirectory-noise test still PASSES — that pair is what proves the split is real rather than a blanket. Revert.

- [ ] **Step 7: Commit**

```bash
git add tools/zettel-cli/src/shelf.ts tools/zettel-cli/test/shelf-unreachable.test.ts
git commit -m "feat(shelf): report unreachable roots, and stop swallowing the root's own readdir"
```

---

### Task 3: `serveRoots` takes a reader; the shelf invalidates on a roots change

**Spec:** §1, §2 ("The cache", "At construction there is no last good").

**Why:** the frozen array is the defect. This is also where gates 1–5 live.

**Files:**
- Modify: `tools/butler/src/serve.ts:130-185`
- Modify (call sites, targeted, one at a time): `tools/butler/test/{stop-route,well-known,serves-the-page,shelf-page,many-documents}.test.ts`, `tools/zettel-cli/test/{handshake,edit,ensure-server}.test.ts`
- Modify: `tools/zettel-cli/src/serve-verb.ts:163` (minimal — full strict boot is Task 6)
- Test: `tools/butler/test/live-roots.test.ts` (create)

**Interfaces:**
- Consumes: `RootsRead`, `readRootsChecked` (Task 1); `scan`, `RootTrouble` (Task 2).
- Produces: `serveRoots(rootsNow: () => RootsRead, opts?: ServeOptions): Server`. Internal to `serve.ts`: `currentShelf(): Shelf`, `built: {shelf, unreachable}`, `rootsProblem: string | null`, `cachedRoots: readonly string[]` — Task 5 reads all three.

- [ ] **Step 1: Write the failing test**

Create `tools/butler/test/live-roots.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serveRoots } from "../src/serve.ts";
import type { RootsRead } from "../../zettel-cli/src/roots.ts";

// THE ROOTS ARE A QUESTION, NOT A VALUE.
//
// Every gate here is unconstructible while `serveRoots` holds a frozen array: there is no second
// answer for it to notice. That also makes them the whole risk surface -- a reader that is read
// once, or only on a miss, fails exactly here.

// REALPATHED, because `shelfFor` is: on macOS mkdtemp hands back /var/... for /private/var/...
const bootRoot = (prefix: string, ...names: readonly string[]): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  for (const name of names) record(join(root, `${name}.zettel`));
  return root;
};

const record = (dir: string): string => {
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  return dir;
};

const serving = async (rootsNow: () => RootsRead): Promise<{ base: string; stop: () => Promise<void> }> => {
  const server: Server = serveRoots(rootsNow);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    stop: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
};

const names = async (base: string): Promise<string[]> => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  return ((await res.json()) as { name: string }[]).map((d) => d.name);
};

test("GATE 1: a root added while the server runs is served, with no restart", async () => {
  const first = bootRoot("live-a-", "margin");
  const second = bootRoot("live-b-", "roadmap");
  let roots = [first];
  const { base, stop } = await serving(() => ({ kind: "ok", roots }));
  try {
    assert.deepEqual(await names(base), ["margin"]);
    assert.equal((await fetch(`${base}/roadmap/doc`)).status, 404, "not yet on the shelf");
    roots = [first, second];                       // <- `zettel roots add`
    assert.deepEqual((await names(base)).sort(), ["margin", "roadmap"]);
    assert.notEqual((await fetch(`${base}/roadmap/doc`)).status, 404, "and now it routes");
  } finally { await stop(); }
});

test("GATE 2: a root removed while the server runs stops being served", async () => {
  const first = bootRoot("live-c-", "margin");
  const second = bootRoot("live-d-", "roadmap");
  let roots = [first, second];
  const { base, stop } = await serving(() => ({ kind: "ok", roots }));
  try {
    assert.deepEqual((await names(base)).sort(), ["margin", "roadmap"]);
    roots = [first];                                // <- `zettel roots remove`
    assert.deepEqual(await names(base), ["margin"]);
    assert.equal((await fetch(`${base}/roadmap/doc`)).status, 404);
  } finally { await stop(); }
});

test("GATE 3: a new document under an EXISTING root still appears with no restart", async () => {
  const root = bootRoot("live-e-", "margin");
  const roots = [root];
  const { base, stop } = await serving(() => ({ kind: "ok", roots }));
  try {
    assert.deepEqual(await names(base), ["margin"]);
    record(join(root, "later.zettel"));            // the roots did NOT change
    assert.notEqual((await fetch(`${base}/later/doc`)).status, 404, "the miss-refresh must survive");
    assert.deepEqual((await names(base)).sort(), ["later", "margin"]);
  } finally { await stop(); }
});

test("GATE 4: a colliding root lengthens the name, and the OLD short name stops resolving on a HIT", async () => {
  const first = bootRoot("live-f-", "margin");
  const second = realpathSync(mkdtempSync(join(tmpdir(), "live-g-")));
  record(join(second, "margin.zettel"));           // a second document called margin
  let roots = [first];
  const { base, stop } = await serving(() => ({ kind: "ok", roots }));
  try {
    assert.equal((await fetch(`${base}/margin/doc`)).status, 200, "unique, so it resolves");
    roots = [first, second];
    // Miss-only invalidation passes every other gate here and fails this one: `margin` still HITS
    // the stale shelf, and would be served as though it named one document.
    assert.equal((await fetch(`${base}/margin/doc`)).status, 409, "ambiguity refuses, never guesses");
  } finally { await stop(); }
});

test("GATE 5: an unreadable roots.json holds the LAST GOOD roots -- never an empty shelf", async () => {
  const root = bootRoot("live-h-", "margin");
  let read: RootsRead = { kind: "ok", roots: [root] };
  const { base, stop } = await serving(() => read);
  try {
    assert.deepEqual(await names(base), ["margin"]);
    read = { kind: "unreadable", reason: "roots.json is not valid JSON: Unexpected end of input" };
    assert.deepEqual(await names(base), ["margin"], "a half-saved config must not empty the shelf");
    assert.equal((await fetch(`${base}/margin/doc`)).status, 200, "and documents keep resolving");
    read = { kind: "ok", roots: [root] };
    assert.deepEqual(await names(base), ["margin"], "and it recovers when the file is whole again");
  } finally { await stop(); }
});

test("construction is STRICT -- there is no last good yet, so an unreadable config refuses to bind", () => {
  assert.throws(
    () => serveRoots(() => ({ kind: "unreadable", reason: "roots.json is not valid JSON" })),
    /roots\.json/u,
    "an empty shelf at boot is the silent degradation this whole change exists to prevent",
  );
});
```

- [ ] **Step 2: Run it and watch it fail**

```
cd tools/butler; node --test test/live-roots.test.ts
```
Expected: FAIL — `serveRoots` receives a function where it expects an array, so `scan` throws or every gate 404s.

- [ ] **Step 3: Implement the reader and the cache**

In `tools/butler/src/serve.ts`, change the import line 7 to bring in what Task 2 produced:

```ts
import {
  refusalFor, resolve as resolveName, scan, shelve, type RootTrouble, type Shelf,
} from "../../zettel-cli/src/shelf.ts";
import type { RootsRead } from "../../zettel-cli/src/roots.ts";
```

Replace the signature and the shelf block (lines 130, 141-152, 182):

```ts
export const serveRoots = (rootsNow: () => RootsRead, opts: ServeOptions = {}): Server => {
```

```ts
  /** Everything one walk produces: the names, and the roots that could not be walked. */
  const build = (roots: readonly string[]): { shelf: Shelf; unreachable: readonly RootTrouble[] } => {
    const scanned = scan(roots, { onUnreachableRoot: "report" });
    return { shelf: shelve(scanned.docs), unreachable: scanned.unreachable };
  };

  const sameRoots = (a: readonly string[], b: readonly string[]): boolean =>
    a.length === b.length && a.every((root, i) => root === b[i]);

  // AT CONSTRUCTION THERE IS NO LAST GOOD, SO CONSTRUCTION IS STRICT. An empty shelf built from
  // an unreadable config is precisely the silent degradation the last-good rule below exists to
  // prevent, and at boot there is no previous state to hold. This throws BEFORE `listen`, so
  // nothing is ever bound behind it.
  const boot = rootsNow();
  if (boot.kind === "unreadable") throw new Error(`serve: ${boot.reason}`);
  let cachedRoots: readonly string[] = boot.roots;
  let built = build(cachedRoots);
  let rootsProblem: string | null = null;

  /**
   * The shelf, against the roots as they are NOW.
   *
   * THE READ IS CHEAP AND THE WALK IS NOT, which is what makes it affordable to check on every
   * consultation including hits -- a `stat` plus ~200 bytes, against a 10ms directory walk that
   * only runs when the list actually differs.
   *
   * INVALIDATING ON HITS IS LOAD-BEARING. Adding a root can LENGTHEN an existing document's name
   * (see shelf.ts), so a request for `/margin/` can still HIT a stale shelf while `margin` has
   * already become ambiguous -- and would be answered confidently with a document the shelf no
   * longer names.
   *
   * AN UNREADABLE CONFIG HOLDS THE LAST GOOD ROOTS. Reading once made this server immune to
   * everything `roots.json` can do wrong; live reads spend that immunity, so it is bought back
   * here. A server that was serving correctly a second ago must not serve LESS because a text
   * editor is mid-save. The problem is reported (see `rootsProblem`), never silent.
   */
  const currentShelf = (): Shelf => {
    const read = rootsNow();
    if (read.kind === "unreadable") { rootsProblem = read.reason; return built.shelf; }
    rootsProblem = null;
    if (!sameRoots(read.roots, cachedRoots)) {
      cachedRoots = read.roots;
      built = build(read.roots);
    }
    return built.shelf;
  };

  const lookUp = (name: string): ReturnType<typeof resolveName> => {
    const first = resolveName(currentShelf(), name);
    if (first.kind !== "unknown") return first;
    // A miss is exactly the moment the cache might be wrong about DOCUMENTS -- a record created
    // under a root that has not itself changed. Hits pay nothing for this.
    built = build(cachedRoots);
    return resolveName(built.shelf, name);
  };

  /** Re-read the roots and re-walk. Every answer that LISTS documents is worked out from disk. */
  const refreshed = (): Shelf => {
    currentShelf();
    built = build(cachedRoots);
    return built.shelf;
  };
```

Then replace the two remaining uses of the old `roots` parameter with `cachedRoots`:
- in `helloJson`: `roots: [...cachedRoots],`
- in the `prefersHtml` branch: `return void res.end(shelfPage(docs, cachedRoots));`

- [ ] **Step 4: Update the call sites — one edit each, no batch substitution**

Nine call sites take a bare array. Change each to a reader:

| File:line | From | To |
|---|---|---|
| `tools/butler/test/stop-route.test.ts:39` | `serveRoots([root], opts)` | `serveRoots(() => ({ kind: "ok", roots: [root] }), opts)` |
| `tools/butler/test/well-known.test.ts:37` | same | same |
| `tools/butler/test/serves-the-page.test.ts:39` | `serveRoots([root], { staticDir: STATIC })` | `serveRoots(() => ({ kind: "ok", roots: [root] }), { staticDir: STATIC })` |
| `tools/butler/test/shelf-page.test.ts:31` | `serveRoots(roots)` | `serveRoots(() => ({ kind: "ok", roots }))` |
| `tools/butler/test/shelf-page.test.ts:141` | `serveRoots([root], { seatFor: … })` | `serveRoots(() => ({ kind: "ok", roots: [root] }), { seatFor: … })` |
| `tools/butler/test/many-documents.test.ts:34` | `serveRoots([root], opts)` | `serveRoots(() => ({ kind: "ok", roots: [root] }), opts)` |
| `tools/zettel-cli/test/handshake.test.ts:57` | `serveRoots([root])` | `serveRoots(() => ({ kind: "ok", roots: [root] }))` |
| `tools/zettel-cli/test/edit.test.ts:104` | `serveRoots(roots, { staticDir: …, epoch })` | `serveRoots(() => ({ kind: "ok", roots }), { staticDir: …, epoch })` |
| `tools/zettel-cli/test/ensure-server.test.ts:39` | `serveRoots([root])` | `serveRoots(() => ({ kind: "ok", roots: [root] }))` |

And the production call site, `tools/zettel-cli/src/serve-verb.ts:163`:

```ts
  const server = serveRoots(() => readRootsChecked(opts), {
```

with the import at line 14 becoming:

```ts
import { displayRoot, readRoots, readRootsChecked, type RootsOpts } from "./roots.ts";
```

- [ ] **Step 5: Run the butler suite**

```
cd tools/butler; node --test test/*.test.ts
```
Expected: `# pass 163`, `# fail 0` (157 baseline + 6 new).

- [ ] **Step 6: Run the CLI suite**

```
cd tools/zettel-cli; node --import tsx --test test/*.test.ts
```
Expected: `# pass 761`, `# fail 0`.

- [ ] **Step 7: Prove gate 4 is not decorative — this is the one that justifies the design**

In `currentShelf`, move the roots re-read so it only happens on a miss: temporarily change `lookUp` to `resolveName(built.shelf, name)` for its first attempt (skipping `currentShelf()`). Re-run:

```
cd tools/butler; node --test test/live-roots.test.ts
```
Expected: GATE 4 FAILS (200, not 409) and gates 1, 2, 3, 5 still PASS. That asymmetry is the evidence that hit-invalidation earns its cost. Revert.

- [ ] **Step 8: Typecheck**

```
cd tools/zettel-cli; npx tsc --noEmit -p tsconfig.json
```
Expected: clean.

- [ ] **Step 9: Commit**

```bash
git add tools/butler/src/serve.ts tools/butler/test/live-roots.test.ts \
  tools/butler/test/stop-route.test.ts tools/butler/test/well-known.test.ts \
  tools/butler/test/serves-the-page.test.ts tools/butler/test/shelf-page.test.ts \
  tools/butler/test/many-documents.test.ts tools/zettel-cli/src/serve-verb.ts \
  tools/zettel-cli/test/handshake.test.ts tools/zettel-cli/test/edit.test.ts \
  tools/zettel-cli/test/ensure-server.test.ts
git commit -m "feat(serve): roots are a question, not a value -- live reads with last-good"
```

---

### Task 4: the backstop — a throw under the shelf must not end the process

**Spec:** §3, "Plus a `try` around the request-path refresh". Gate 9.

**Why:** guards the failure *class*. After Tasks 1–3 no known path throws here, which is exactly why it is proven by an injected throw rather than by a reproduction.

**Files:**
- Modify: `tools/butler/src/serve.ts` (the `createServer` callback)
- Modify: `tools/butler/test/live-roots.test.ts` (append)

**Interfaces:**
- Consumes: `currentShelf`, `sendJson` (Task 3).
- Produces: nothing new.

- [ ] **Step 1: Write the failing test**

Append to `tools/butler/test/live-roots.test.ts`:

```ts
test("GATE 9: a throw from the roots reader answers 503 and leaves the process alive", async () => {
  const root = bootRoot("live-i-", "margin");
  let calls = 0;
  // Succeeds for CONSTRUCTION, throws for every request after -- an injected fault, not a
  // reproduction. A backstop proven by "we could not make it fire" is decoration.
  const { base, stop } = await serving(() => {
    if (calls++ > 0) throw new Error("injected: the shelf could not be read");
    return { kind: "ok", roots: [root] };
  });
  try {
    const first = await fetch(`${base}/`);
    assert.equal(first.status, 503, "a shelf that cannot be read is unavailable, not fatal");
    assert.match(JSON.stringify(await first.json()), /injected/u, "and it says why");
    const second = await fetch(`${base}/`);
    assert.equal(second.status, 503, "the process is still here to answer a second time");
  } finally { await stop(); }
});
```

- [ ] **Step 2: Run it and watch it fail**

```
cd tools/butler; node --test test/live-roots.test.ts
```
Expected: FAIL — the uncaught throw kills the test process (`ERR_TEST_FAILURE` / an unhandled `injected` error), rather than a 503.

- [ ] **Step 3: Implement**

In `tools/butler/src/serve.ts`, rename the existing `createServer` callback body into a named function and wrap it:

```ts
  const route = (req: IncomingMessage, res: ServerResponse): void => {
    // ... the entire existing callback body, unchanged ...
  };

  /**
   * THE BACKSTOP, AND WHY IT GUARDS A CLASS RATHER THAN A CORPSE.
   *
   * `shelfFor` used to throw from inside this callback on an unusable root, and a throw in an http
   * listener is an uncaught exception -- one dead volume ended the process and took every other
   * document with it. Tasks 1-3 close every known path to that. This closes the CLASS: whatever
   * the next person adds under `currentShelf()`, a server that cannot work out its shelf answers
   * "unavailable" and stays up.
   *
   * `headersSent` matters: a throw halfway through a response cannot be re-headed, so the only
   * honest move is to end the socket rather than write a second status line into it.
   */
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    try {
      route(req, res);
    } catch (err) {
      if (res.headersSent) return void res.end();
      sendJson(res, 503, JSON.stringify({
        error: `this server could not work out its shelf: ${(err as Error).message}`,
      }));
    }
  });
```

- [ ] **Step 4: Run the test**

```
cd tools/butler; node --test test/live-roots.test.ts
```
Expected: `# pass 7`, `# fail 0`.

- [ ] **Step 5: Run the butler suite**

```
cd tools/butler; node --test test/*.test.ts
```
Expected: `# pass 164`, `# fail 0`.

- [ ] **Step 6: Prove it is not decorative**

Delete the `try`/`catch`, keeping the `route(req, res)` call. Re-run `test/live-roots.test.ts`. Expected: GATE 9 FAILS. Restore.

- [ ] **Step 7: Commit**

```bash
git add tools/butler/src/serve.ts tools/butler/test/live-roots.test.ts
git commit -m "feat(serve): a shelf that cannot be read is 503, never a dead process"
```

---

### Task 5: report unreachable roots and config trouble — handshake, shelf page, `--status`

**Spec:** §3 "Reported in three places"; §5 protocol bump. Gates 6, 7.

**Files:**
- Modify: `tools/butler/src/protocol.ts:20`
- Modify: `tools/butler/src/serve.ts` (`helloJson`, the `/` HTML branch)
- Modify: `tools/butler/src/shelf-page.ts:206`
- Modify: `tools/zettel-cli/src/handshake.ts:27,132-138`
- Modify: `tools/zettel-cli/src/serve-control.ts:213-219`
- Modify: `tools/zettel-cli/test/handshake.test.ts:101,112,175`
- Modify: `tools/butler/test/well-known.test.ts:50,67`
- Modify: `tools/butler/test/live-roots.test.ts` (append gates 6, 7)

**Interfaces:**
- Consumes: `built.unreachable`, `rootsProblem` (Task 3); `RootTrouble` (Task 2).
- Produces: wire fields `unreachableRoots: {root: string; reason: string}[]` and `rootsProblem: string | null` on `/.well-known/zettel`; `ServerFacts` gains both with the same types; `shelfPage(docs, roots, trouble)` where `trouble = {unreachable: readonly RootTrouble[]; rootsProblem: string | null}`.

- [ ] **Step 1: Write the failing test**

Append to `tools/butler/test/live-roots.test.ts`:

```ts
test("GATE 6+7: an unreachable root is NAMED by the handshake while the others keep serving", async () => {
  const good = bootRoot("live-j-", "margin");
  const gone = join(realpathSync(mkdtempSync(join(tmpdir(), "live-k-"))), "vanished");
  mkdirSync(gone, { recursive: true });
  record(join(gone, "ghost.zettel"));
  const roots = [good, gone];
  const { base, stop } = await serving(() => ({ kind: "ok", roots }));
  try {
    assert.deepEqual((await names(base)).sort(), ["ghost", "margin"], "both, while both are there");
    rmSync(gone, { recursive: true, force: true });          // the volume goes away
    assert.deepEqual(await names(base), ["margin"], "the reachable root keeps serving");
    const facts = (await (await fetch(`${base}/.well-known/zettel`)).json()) as {
      unreachableRoots: { root: string; reason: string }[];
      rootsProblem: string | null;
    };
    assert.equal(facts.unreachableRoots.length, 1, "an absence must never be unexplained");
    assert.equal(facts.unreachableRoots[0]!.root, gone);
    assert.match(facts.unreachableRoots[0]!.reason, /ENOENT|does not exist/u);
    assert.equal(facts.rootsProblem, null, "the CONFIG is fine; a FOLDER is not -- different lines");
  } finally { await stop(); }
});

test("an unreadable roots.json is reported as rootsProblem, distinct from an unreachable root", async () => {
  const root = bootRoot("live-l-", "margin");
  let read: RootsRead = { kind: "ok", roots: [root] };
  const { base, stop } = await serving(() => read);
  try {
    read = { kind: "unreadable", reason: "roots.json is not valid JSON: Unexpected end of input" };
    const facts = (await (await fetch(`${base}/.well-known/zettel`)).json()) as {
      unreachableRoots: unknown[]; rootsProblem: string | null; documents: string[];
    };
    assert.deepEqual(facts.documents, ["margin"], "still serving from last good");
    assert.equal(facts.unreachableRoots.length, 0, "no FOLDER is unreachable");
    assert.match(facts.rootsProblem ?? "", /not valid JSON/u, "the CONFIG is what is wrong");
  } finally { await stop(); }
});
```

- [ ] **Step 2: Run it and watch it fail**

```
cd tools/butler; node --test test/live-roots.test.ts
```
Expected: FAIL — `facts.unreachableRoots` is `undefined`.

- [ ] **Step 3: Bump the protocol**

`tools/butler/src/protocol.ts` — change the constant and add a line to its comment:

```ts
// v2 (2026-08-14): `/.well-known/zettel` gained `unreachableRoots` and `rootsProblem`. An addition
// rather than a removal, so this bump is the "when it is arguable, bump" rule rather than a forced
// one -- the new client insists on both fields, which a v1 server cannot supply.
export const PROTOCOL_VERSION = 2;
```

- [ ] **Step 4: Serve the fields**

In `tools/butler/src/serve.ts`, replace `helloJson`:

```ts
  const helloJson = (): string => {
    const docs = refreshed().docs.map((doc) => doc.name);
    return JSON.stringify({
      protocol: PROTOCOL_VERSION,
      epoch,
      pid: process.pid,
      roots: [...cachedRoots],
      documents: docs,
      // TWO DIFFERENT PROBLEMS WITH TWO DIFFERENT REMEDIES, so two fields rather than one list.
      // A folder that cannot be walked is fixed by fixing the folder; a config that cannot be read
      // is fixed by fixing the file. Folding them together would make the shelf page say one
      // sentence about two situations.
      unreachableRoots: built.unreachable.map((t) => ({ root: t.root, reason: t.reason })),
      rootsProblem,
    });
  };
```

And the `/` HTML branch — pass the trouble through:

```ts
        return void res.end(shelfPage(docs, cachedRoots, {
          unreachable: built.unreachable,
          rootsProblem,
        }));
```

- [ ] **Step 5: Render them on the shelf page**

In `tools/butler/src/shelf-page.ts`, change the signature at line 206 and render a block. Add near the top:

```ts
import type { RootTrouble } from "../../zettel-cli/src/shelf.ts";

/** What is wrong with the shelf's INPUTS, as opposed to what is on it. */
export interface ShelfTrouble {
  readonly unreachable: readonly RootTrouble[];
  readonly rootsProblem: string | null;
}
```

Change the signature to:

```ts
export const shelfPage = (
  docs: readonly ShelfDoc[],
  roots: readonly string[],
  trouble: ShelfTrouble = { unreachable: [], rootsProblem: null },
): string => {
```

and insert, immediately before the document list is emitted:

```ts
  // AN ABSENCE MUST NEVER BE UNEXPLAINED. A shelf that is short because a volume is gone looks
  // exactly like a shelf that is short because nothing is there, and the second is the hardest
  // thing in this tool to diagnose.
  const troubles: string[] = [];
  if (trouble.rootsProblem !== null) {
    troubles.push(
      `<li><strong>Your roots file could not be read.</strong> ${escape(trouble.rootsProblem)} ` +
      "The documents below are the last ones this server could see.</li>",
    );
  }
  for (const t of trouble.unreachable) {
    troubles.push(
      `<li><strong>${escape(displayRoot(t.root))}</strong> could not be read — ${escape(t.reason)} ` +
      "Anything under it is missing from this list.</li>",
    );
  }
  const troubleBlock = troubles.length === 0
    ? ""
    : `    <ul class="trouble">\n      ${troubles.join("\n      ")}\n    </ul>\n`;
```

and include `troubleBlock` in the returned HTML immediately above the document list.

- [ ] **Step 6: Teach the client the fields**

In `tools/zettel-cli/src/handshake.ts`, extend `ServerFacts` (line 27 area):

```ts
  readonly roots: readonly string[];
  readonly unreachableRoots: readonly { readonly root: string; readonly reason: string }[];
  readonly rootsProblem: string | null;
```

and the validation (lines 132-138):

```ts
  const { epoch, pid, roots, documents, unreachableRoots, rootsProblem } = said;
  if (typeof epoch !== "string" || epoch === "") return notUs(`${origin} answered without an "epoch"`);
  if (typeof pid !== "number" || !Number.isInteger(pid)) return notUs(`${origin} answered without a numeric "pid"`);
  if (!isStringArray(roots)) return notUs(`${origin} answered without a "roots" array of strings`);
  if (!isStringArray(documents)) return notUs(`${origin} answered without a "documents" array of strings`);
  if (!isTroubleArray(unreachableRoots)) {
    return notUs(`${origin} answered without an "unreachableRoots" array of {root, reason}`);
  }
  if (rootsProblem !== null && typeof rootsProblem !== "string") {
    return notUs(`${origin} answered with a "rootsProblem" that is neither a string nor null`);
  }
  return { ok: true, facts: { protocol: theirs, epoch, pid, roots, documents, unreachableRoots, rootsProblem } };
```

with the predicate beside `isStringArray`:

```ts
const isTroubleArray = (
  v: unknown,
): v is { root: string; reason: string }[] =>
  Array.isArray(v) && v.every((t) =>
    typeof t === "object" && t !== null &&
    typeof (t as { root?: unknown }).root === "string" &&
    typeof (t as { reason?: unknown }).reason === "string");
```

- [ ] **Step 7: Print them in `--status`**

In `tools/zettel-cli/src/serve-control.ts`, after the document list (around line 218):

```ts
  // SAID OUT LOUD, in the one command whose job is "what is this server doing". A shelf that is
  // short for a reason must say the reason here, or the person is left comparing a list against
  // their memory.
  if (facts.rootsProblem !== null) {
    log(`  ! your roots file could not be read — ${facts.rootsProblem}`);
    log("    the documents above are the last ones this server could see");
  }
  for (const t of facts.unreachableRoots) {
    log(`  ! ${displayRoot(t.root)} could not be read — ${t.reason}`);
  }
```

Add `displayRoot` to the imports from `./roots.ts` if it is not already there.

- [ ] **Step 8: Update the two fixtures that pin the old shape**

- `tools/zettel-cli/test/handshake.test.ts:101` — extend `whole`:
  ```ts
  const whole = {
    protocol: PROTOCOL_VERSION, epoch: "e", pid: 7, roots: ["/r"], documents: ["margin"],
    unreachableRoots: [], rootsProblem: null,
  };
  ```
  Add two rows to the omission table at line 112:
  ```ts
  ["unreachableRoots", { ...whole, unreachableRoots: "nope" }],
  ["rootsProblem", { ...whole, rootsProblem: 7 }],
  ```
  and extend the line-175 fixture the same way as `whole`.
- `tools/butler/test/well-known.test.ts:50` — add the two fields to the `WellKnown` interface.

- [ ] **Step 9: Run everything**

```
cd tools/butler; node --test test/*.test.ts
```
Expected: `# pass 166`, `# fail 0`.

```
cd tools/zettel-cli; node --import tsx --test test/*.test.ts
```
Expected: `# pass 763`, `# fail 0` (761 + 2 new handshake omission rows).

- [ ] **Step 10: Prove gate 6/7 is not decorative**

In `build()`, drop the reported troubles: `return { shelf: shelve(scanned.docs), unreachable: [] }`. Re-run `test/live-roots.test.ts`. Expected: GATE 6+7 FAILS on `unreachableRoots.length`, and gate 5 still PASSES — the two are genuinely separate reports. Revert.

- [ ] **Step 11: Typecheck and commit**

```
cd tools/zettel-cli; npx tsc --noEmit -p tsconfig.json
```

```bash
git add tools/butler/src/protocol.ts tools/butler/src/serve.ts tools/butler/src/shelf-page.ts \
  tools/butler/test/live-roots.test.ts tools/butler/test/well-known.test.ts \
  tools/zettel-cli/src/handshake.ts tools/zettel-cli/src/serve-control.ts \
  tools/zettel-cli/test/handshake.test.ts
git commit -m "feat(serve): name the unreachable root and the unreadable config, protocol 2"
```

---

### Task 6: strict boot — tolerance must not leak into startup

**Spec:** §3, "`zettel serve` startup stays strict". Gate 8.

**Why:** boot strictness is currently a free side effect of the eager `shelfFor(roots)` at the old `serve.ts:145`. Task 3 made that construction tolerant for roots, so the refusal has to be put back deliberately — with a message naming `roots.json` rather than a stack from inside the butler.

**Files:**
- Modify: `tools/zettel-cli/src/serve-verb.ts:130-140`
- Test: `tools/zettel-cli/test/serve-verb.test.ts` (append)

**Interfaces:**
- Consumes: `readRootsChecked` (Task 1), `scan` (Task 2).
- Produces: nothing.

- [ ] **Step 1: Write the failing test**

Append to `tools/zettel-cli/test/serve-verb.test.ts`, reusing that file's existing sandbox helpers (`opts`, `configDir`) rather than inventing new ones:

```ts
test("GATE 8: an unreachable root refuses at STARTUP -- nothing is bound", async () => {
  const opts = sandbox();
  rootWith(opts, "margin");                                  // a real root, so roots.json exists
  writeFileSync(rootsPath(opts), JSON.stringify(["/no/such/root"]));
  await assert.rejects(
    () => cmdServe(opts),
    /does not exist or cannot be read/u,
    "tolerance is for a RUNNING server; a bad root at boot is a mistake to be told about",
  );
  assert.equal(boundServers(), 0, "a refusal must never leave a socket bound behind it");
});

test("GATE 8: an unreadable roots.json refuses at startup, naming the file", async () => {
  const opts = sandbox();
  mkdirSync(opts.configDir, { recursive: true });
  writeFileSync(rootsPath(opts), "[ truncated");
  await assert.rejects(
    () => cmdServe(opts),
    /roots\.json/u,
    "a typo must not become a server that quietly serves less than you asked for",
  );
});
```

`sandbox()` already carries `configDir`, `stateDir`, `staticDir` and a capturing `log`, so
`cmdServe(opts)` needs nothing added. `rootWith(opts, "margin")` is this file's existing helper —
it creates a folder of records AND calls `addRoot`. Add `rootsPath` to the `../src/roots.ts`
import; `writeFileSync` and `mkdirSync` are already imported from `node:fs`. `boundServers()` is
this file's existing helper for the "nothing was left listening" assertion.

- [ ] **Step 2: Run it and watch it fail**

```
cd tools/zettel-cli; node --import tsx --test test/serve-verb.test.ts
```
Expected: FAIL — no rejection; `cmdServe` starts a server with an empty or partial shelf.

- [ ] **Step 3: Implement**

In `tools/zettel-cli/src/serve-verb.ts`, replace lines 132-140 (`const roots = readRoots(opts);` through the no-roots refusal) with:

```ts
  // THE STRICT READ, AND WHY IT IS HERE RATHER THAN IN THE BUTLER.
  //
  // `serveRoots` is TOLERANT by design: a running server must not die because a volume went away.
  // That tolerance must not reach startup, or a typo in `roots.json` becomes a server that quietly
  // serves less than the person asked for -- and boot is the one moment they are watching a
  // terminal and can fix it. `serveRoots` refuses an unreadable config too (there is no last good
  // at construction); this exists so the sentence names the file instead of arriving as a stack
  // from inside the relay.
  const read = readRootsChecked(opts);
  if (read.kind === "unreadable") {
    // NO `zettel: ` PREFIX -- the top-level handler in index.ts adds one.
    throw new Error(`serve: ${read.reason} Nothing was started.`);
  }
  const roots = read.roots;
  // A REFUSAL WITH NO DOOR IS A WALL. "No roots" is not an error state so much as an unfinished
  // setup, and the one command that finishes it is the only useful thing this can say.
  if (roots.length === 0) {
    throw new Error(
      "serve: no folders are configured, so there is nothing to serve. " +
      "Run 'zettel roots add <dir>' to name a folder your documents live in — " +
      "the server then serves every *.zettel under it.",
    );
  }
  // STRICT: throws naming the root that cannot be walked. The walk it costs is the same one the
  // banner does below, on a shelf this size (10ms for a chosen root), and it buys the refusal.
  scan(roots);
```

Add to the imports: `readRootsChecked` from `./roots.ts` (done in Task 3) and `scan` alongside `shelfFor` from `./shelf.ts`.

- [ ] **Step 4: Run the test**

```
cd tools/zettel-cli; node --import tsx --test test/serve-verb.test.ts
```
Expected: PASS, with 2 more tests than before.

- [ ] **Step 5: Run the CLI suite**

```
cd tools/zettel-cli; node --import tsx --test test/*.test.ts
```
Expected: `# pass 765`, `# fail 0`.

- [ ] **Step 6: Prove it is not decorative**

Delete the bare `scan(roots);` line. Re-run `test/serve-verb.test.ts`. Expected: the unreachable-root gate FAILS, the unreadable-config gate still PASSES (that one is `readRootsChecked`'s). Restore.

- [ ] **Step 7: Commit**

```bash
git add tools/zettel-cli/src/serve-verb.ts tools/zettel-cli/test/serve-verb.test.ts
git commit -m "feat(serve): boot stays strict -- tolerance is for a running server"
```

---

### Task 7: the discovery reader stops requiring `roots`

**Spec:** §4, "The two-step". Gate 10.

**Why:** an already-installed older CLI that meets a `roots`-less file returns `null`, reads it as "no server", spawns one, and reaches `replaceServer` — overwriting a live server's note and orphaning it. **Deleting the write is the breaking act, so the write stays.** This task only relaxes the reader and corrects the comment that tells the next person to trust the field.

**Files:**
- Modify: `tools/zettel-cli/src/discovery.ts:52-55` (the comment), `:100-104` (the validation)
- Test: `tools/zettel-cli/test/discovery.test.ts` (append)

**Interfaces:**
- Consumes: nothing.
- Produces: `readServer` returns a `ServerRecord` whose `roots` is `[]` when the field is absent or malformed, rather than `null` for the whole record. `ServerRecord.roots` keeps its type.

- [ ] **Step 1: Write the failing test**

Append to `tools/zettel-cli/test/discovery.test.ts`, using that file's existing sandbox helper:

```ts
test("GATE 10: a record with no 'roots' field is still a usable hint", () => {
  const opts = sandbox();
  writeFileSync(discoveryPath(opts), JSON.stringify({
    protocol: PROTOCOL_VERSION, port: 4321, pid: 99, epoch: "e", startedAt: "2026-08-14T00:00:00Z",
  }));
  const note = readServer(opts);
  // A future build stops writing this field. If absence poisoned the whole record, THIS build
  // would read "no server", spawn a second one, and `replaceServer` would overwrite a live
  // server's note -- two servers on one shelf, which is the defect this shape exists to abolish.
  assert.notEqual(note, null, "an absent compatibility field must not poison the record");
  assert.equal(note?.port, 4321);
  assert.deepEqual([...(note?.roots ?? ["!"])], []);
});

test("a malformed 'roots' is treated as absent, not as a reason to discard the address", () => {
  const opts = sandbox();
  writeFileSync(discoveryPath(opts), JSON.stringify({
    protocol: PROTOCOL_VERSION, port: 4321, pid: 99, epoch: "e",
    startedAt: "2026-08-14T00:00:00Z", roots: "not-an-array",
  }));
  assert.notEqual(readServer(opts), null);
});

test("a half-record with no PORT is still a lie, and still refused", () => {
  const opts = sandbox();
  writeFileSync(discoveryPath(opts), JSON.stringify({
    protocol: PROTOCOL_VERSION, pid: 99, epoch: "e", startedAt: "2026-08-14T00:00:00Z", roots: [],
  }));
  assert.equal(readServer(opts), null, "relaxing ONE compatibility field is not relaxing the rule");
});
```

`sandbox()` in that file already realpaths a fresh `mkdtemp` state dir, so no `mkdirSync` is
needed — match the idiom at `discovery.test.ts:74`. Add one import that file does not yet have:

```ts
import { PROTOCOL_VERSION } from "../../butler/src/protocol.ts";
```

- [ ] **Step 2: Run it and watch it fail**

```
cd tools/zettel-cli; node --import tsx --test test/discovery.test.ts
```
Expected: FAIL — the first two assert `notEqual(null)` and get `null`.

- [ ] **Step 3: Implement**

In `tools/zettel-cli/src/discovery.ts`, replace the `roots` field comment (lines 52-55):

```ts
  /**
   * The roots this server was STARTED with. **Compatibility field — do not read it for a decision.**
   *
   * It was once "so a caller can tell whether it serves the document at hand", and that is no
   * longer true: roots are live, so this is a snapshot that goes stale the moment somebody runs
   * `zettel roots add`. THE LIVE ANSWER IS THE HANDSHAKE (`/.well-known/zettel`), which is what
   * `serve-control.ts` already insists on -- "every fact from the handshake, none from the note".
   *
   * It is still WRITTEN because deleting the write is the breaking act: an already-installed
   * older `zettel` requires this field, and a record without it reads to that build as "no
   * server" -- it spawns one, `claimServer` says taken, `readServer` says null, and
   * `replaceServer` overwrites a live server's note. Two servers on one shelf. The reader below
   * no longer requires it; the write goes a version later, once such readers are gone.
   */
  readonly roots: readonly string[];
```

and the validation (lines 100-104):

```ts
  // NOT REQUIRED -- see the field's comment. Absent or malformed reads as "the writer did not say",
  // which is a true statement about a compatibility field and not grounds to discard a perfectly
  // good address. Every OTHER field stays required: a half-record is still a lie, and relaxing one
  // deliberately-deprecated field is not relaxing the rule.
  const roots = r["roots"];
  const known = Array.isArray(roots) && roots.every(isString) ? [...roots] : [];
  return {
    protocol: r["protocol"], port: r["port"], pid: r["pid"],
    epoch: r["epoch"], startedAt: r["startedAt"], roots: known,
  };
```

- [ ] **Step 4: Run the test**

```
cd tools/zettel-cli; node --import tsx --test test/discovery.test.ts
```
Expected: PASS, 3 more tests than before.

- [ ] **Step 5: Run the CLI suite**

```
cd tools/zettel-cli; node --import tsx --test test/*.test.ts
```
Expected: `# pass 768`, `# fail 0`. If an existing discovery test asserted that a missing `roots` yields `null`, it encoded the old contract — update it and say so in the commit body.

- [ ] **Step 6: Prove it is not decorative**

Restore the old line `if (!Array.isArray(roots) || !roots.every(isString)) return null;`. Re-run `test/discovery.test.ts`. Expected: the first two new gates FAIL, the half-record gate still PASSES. Revert.

- [ ] **Step 7: Commit**

```bash
git add tools/zettel-cli/src/discovery.ts tools/zettel-cli/test/discovery.test.ts
git commit -m "fix(discovery): stop requiring the deprecated roots field; keep writing it"
```

---

### Task 8: the sentence that taught the restart, and the version

**Spec:** §4 closing line; §5 version.

**Files:**
- Modify: `tools/zettel-cli/src/edit.ts:155-157`
- Modify: `tools/zettel-cli/src/help.ts` (only if it names a restart — grep first)
- Modify: `tools/zettel-cli/package.json:3`
- Modify: `tools/zettel-cli/CHANGELOG.md`

**Interfaces:** none.

- [ ] **Step 1: Find every sentence that teaches a restart**

```
cd tools/zettel-cli; grep -rn "restart the server\|restart" src/ | grep -v "watcher\|butler restarts\|a restart rebuilds"
```
Expected: `src/edit.ts:156`. If `help.ts` also names one, fix it in this task.

- [ ] **Step 2: Write the failing test**

There is already a test for this refusal — `tools/zettel-cli/test/edit.test.ts:498`,
*"a record outside the server's roots refuses, names the remedy, and opens nothing"*. It spawns a
real CLI against a standing server and already asserts the `zettel roots add` door at line 516.
**Add the assertion there; do not build a second 120-second fixture.**

Immediately after the existing `zettel roots add` assertion, insert:

```ts
  // ROOTS ARE LIVE, so the door no longer has a restart behind it. This asserts on the SAME
  // captured output as the door assertion above -- a second fixture for one sentence would cost
  // another two minutes of spawned CLI for nothing.
  assert.doesNotMatch(
    both,
    /restart/iu,
    `roots take effect immediately; the refusal must not teach a restart:\n${both}`,
  );
```

- [ ] **Step 3: Run it and watch it fail**

```
cd tools/zettel-cli; node --import tsx --test test/edit.test.ts
```
Expected: FAIL on `doesNotMatch` — the refusal still says "restart the server". This file's tests
carry 120s timeouts because they spawn real CLIs; the run is slow, not hung.

- [ ] **Step 4: Implement**

`tools/zettel-cli/src/edit.ts`, the tail of the refusal:

```ts
      `Run 'zettel roots add ${dirname(docDir)}' to put this record on the shelf — the running ` +
      "server picks it up immediately.",
```

- [ ] **Step 5: Bump the version**

`tools/zettel-cli/package.json` — `"version": "0.16.0"`.

Prepend to `tools/zettel-cli/CHANGELOG.md`, under the header prose:

```markdown
## 0.16.0

- `zettel roots add` and `zettel roots remove` now take effect **immediately** on a running
  server. Previously the server read `roots.json` once at startup, so a new folder was invisible
  until somebody restarted it — and `zettel edit` said so, in a help string that has now gone.
- `zettel serve --status` and the shelf page now name a root the server **could not read**, with
  the reason, instead of leaving the shelf silently short. A root that has gone away no longer
  takes the whole server down with it.
- A `roots.json` that cannot be read no longer empties a running server's shelf. It keeps serving
  the last roots it read successfully and says what is wrong with the file.
- `zettel serve` still **refuses at startup** for an unreadable `roots.json` or an unreachable
  root. Tolerance is for a server already running, not for a mistake you can still see.
- Wire protocol 1 → 2: `/.well-known/zettel` gained `unreachableRoots` and `rootsProblem`. A
  `zettel` of a different version will refuse to talk to this server rather than degrade quietly.
```

- [ ] **Step 6: Run everything**

```
cd tools/zettel-cli; node --import tsx --test test/*.test.ts
```
Expected: `# pass 768`, `# fail 0` — unchanged from Task 7, because this task adds an assertion to
an existing test rather than a new test. A count of 769 here means a second fixture was built.

```
cd tools/butler; node --test test/*.test.ts
```
Expected: `# pass 166`, `# fail 0`.

```
npx vitest run scripts/test-files-are-reachable.test.ts
```
Expected: 1 pass — the two new test files are reached by the packages' own `test` scripts.

```
cd tools/zettel-cli; npx tsc --noEmit -p tsconfig.json
```
Expected: clean.

- [ ] **Step 7: Commit**

```bash
git add tools/zettel-cli/src/edit.ts tools/zettel-cli/test/edit.test.ts \
  tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md
git commit -m "feat(cli): roots are live -- 0.16.0"
```

---

## Final verification

Run all of these from the worktree root and record the numbers:

```
cd tools/zettel-cli; node --import tsx --test test/*.test.ts     # expect 768 pass / 0 fail
cd tools/butler;     node --test test/*.test.ts                  # expect 166 pass / 0 fail
npx vitest run                                                   # the repo-level gates
npx vitest run scripts/test-files-are-reachable.test.ts           # expect 1 pass
cd tools/zettel-cli; npx tsc --noEmit -p tsconfig.json            # expect clean
```

**Compare `npx vitest run` against the merge base, not against zero.** A red repo-level gate that
was already red on `main` is not this branch's to fix, and a red one that was green is.

**Do not push.** Merging to local `main` is normal slice work; pushing is Julian's call alone.
