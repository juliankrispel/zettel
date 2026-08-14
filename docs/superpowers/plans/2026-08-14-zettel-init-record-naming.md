# `zettel init` record naming — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `zettel init plainbox` creates `plainbox.zettel/` and says so; a name that correction cannot make servable is refused with nothing written.

**Architecture:** One new pure-ish function, `recordDirName()`, added to `tools/zettel-cli/src/shelf.ts` beside `RECORD_SUFFIX` and `prunes` — the two mechanisms it derives from — so the birth rule and the discovery rule are the same rule rather than two that happen to agree. `cmdInit` calls it as its first act and returns the corrected path. A second small export from the same module, `suffixHint()`, makes three existing "no base.json" refusals name `<dir>.zettel` when that is the record the caller meant, so the CLI does not teach a name at birth that it refuses at open.

**Tech Stack:** TypeScript (Node native type-stripping via `tsx`), `node:test` + `node:assert/strict` (this package does **not** use vitest), pnpm workspace.

**Spec:** `docs/superpowers/specs/2026-08-14-zettel-init-record-naming-design.md` — read it first; it carries the reasoning this plan only executes.

## Global Constraints

- **Branch/worktree:** all work happens on branch `init-record-naming` in `.worktrees/init-record-naming`. Do **not** merge to `main`, and do **not** push — both are Julian's calls (`AGENTS.md`, `CLAUDE.md`).
- **Test command** (verified 2026-08-14): `cd <worktree>/tools/zettel-cli` then `npm test` — i.e. `node --import tsx --test test/*.test.ts`. Use `;` between `cd` and the command, never `&&`: the nvm-wrapped `cd` in this shell exits non-zero without a `.nvmrc` and silently skips the rest of an `&&` chain.
- **Single-file run** (seconds, not minutes): `node --import tsx --test test/<file>.test.ts` from `tools/zettel-cli`.
- **Baseline, measured on this branch before any code change:** `727 tests, 727 pass, 0 fail` (~158s). One earlier run showed a single failure that did not reproduce across two subsequent full runs. If you see exactly one unrelated red, re-run before investigating it.
- **Worktree package resolution is already mirrored** (a fresh worktree has no `node_modules` and fails `ERR_MODULE_NOT_FOUND`). It was fixed additively — never run an install from a worktree. If it breaks, re-verify with `realpath tools/zettel-cli/node_modules/@zettel/model`, which **must** print a path inside `.worktrees/init-record-naming`.
- **Version and changelog:** `tools/zettel-cli/package.json` goes `0.14.1` → **`0.15.0`** with a `CHANGELOG.md` entry, in the same commit (Task 5). Minor, not patch: `zettel init plainbox` now means something different, there is a new receipt line, and there are four new refusals — a reader of the help has something to unlearn.
- **Staging:** stage explicit paths. Never `git add -A` or `git add .` — record files from other live seats can appear at any moment.
- **Refusal strings carry no `zettel: ` prefix.** `index.ts`'s top-level handler adds one (`src/index.ts:1528`); two reads as a stutter.

---

### Task 1: `recordDirName()` — the rule

**Files:**
- Modify: `tools/zettel-cli/src/shelf.ts` (imports at `:1-2`; new code after `prunes` at `:154`)
- Test: `tools/zettel-cli/test/record-dir-name.test.ts` (create)

**Interfaces:**
- Consumes: `RECORD_SUFFIX` and `prunes` (module-private, `shelf.ts:139` / `:154`).
- Produces: `export type RecordName = {kind:"ok"; path:string; corrected:boolean} | {kind:"refused"; reason:string}` and `export const recordDirName = (typed: string): RecordName`. Task 2 consumes both.

- [ ] **Step 1: Write the failing tests**

Create `tools/zettel-cli/test/record-dir-name.test.ts`. Every refusal row asserts **which reason came back**, not merely that something was refused — otherwise an implementation that answers `/` with the dot-directory message passes the whole file.

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordDirName } from "../src/shelf.ts";

// tools/zettel-cli runs its tests via `node --test` (see package.json), not vitest.

const refusal = (typed: string): string => {
  const r = recordDirName(typed);
  assert.equal(r.kind, "refused", `expected ${JSON.stringify(typed)} to be refused, got ${JSON.stringify(r)}`);
  return r.kind === "refused" ? r.reason : "";
};

const accepted = (typed: string): { path: string; corrected: boolean } => {
  const r = recordDirName(typed);
  assert.equal(r.kind, "ok", `expected ${JSON.stringify(typed)} to be accepted, got ${JSON.stringify(r)}`);
  return r.kind === "ok" ? { path: r.path, corrected: r.corrected } : { path: "", corrected: false };
};

// ---- correction ------------------------------------------------------------

test("a bare name gains the suffix, and says it was corrected", () => {
  assert.deepEqual(accepted("plainbox"), { path: "plainbox.zettel", corrected: true });
});

test("a name that already carries the suffix is untouched, and is NOT reported as corrected", () => {
  assert.deepEqual(accepted("plainbox.zettel"), { path: "plainbox.zettel", corrected: false });
});

test("a trailing slash is stripped before the suffix is considered", () => {
  assert.deepEqual(accepted("plainbox/"), { path: "plainbox.zettel", corrected: true });
  assert.deepEqual(accepted("plainbox.zettel/"), { path: "plainbox.zettel", corrected: false });
});

test("correction keeps the parent the caller typed, and stays relative if they were", () => {
  assert.deepEqual(accepted("notes/plainbox"), { path: "notes/plainbox.zettel", corrected: true });
  assert.deepEqual(accepted("/srv/notes/plainbox"), { path: "/srv/notes/plainbox.zettel", corrected: true });
});

// ---- refusals, each asserted on its OWN reason ------------------------------

test("an empty basename is refused as naming no record — NOT as a dot-name", () => {
  const why = refusal("/");
  assert.match(why, /names no record/);
  assert.doesNotMatch(why, /dot-named/, "one predicate catches both, but the message is chosen by cause");
  assert.match(refusal(""), /names no record/);
});

test("`.` and `..` are refused as dot-names, naming the mechanism", () => {
  assert.match(refusal("."), /dot-named/);
  assert.match(refusal(".."), /dot-named/);
});

test("a hidden name is refused for the same reason as `.`", () => {
  assert.match(refusal(".notes"), /dot-named/);
});

test("a case-variant suffix is refused with the name the caller meant", () => {
  const why = refusal("Foo.ZETTEL");
  assert.match(why, /ends in '\.zettel' exactly/);
  assert.match(why, /"Foo\.zettel"/);
});

// ---- nesting (touches the filesystem, because `scan()` does) ----------------

test("a record inside a record is refused, naming the enclosing record", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-name-nest-"));
  try {
    mkdirSync(join(root, "outer.zettel"), { recursive: true });
    const why = refusal(join(root, "outer.zettel", "notes"));
    assert.match(why, /cannot live inside another record/);
    assert.match(why, /outer\.zettel/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("nesting is caught THROUGH A SYMLINK — the check realpaths, because scan() does", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-name-link-"));
  try {
    mkdirSync(join(root, "outer.zettel"), { recursive: true });
    symlinkSync(join(root, "outer.zettel"), join(root, "link"));
    // Lexically `<root>/link/notes` has no `.zettel` ancestor. On disk it is inside one, which is
    // the only view `scan()` has.
    assert.match(refusal(join(root, "link", "notes")), /cannot live inside another record/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an ordinary parent that merely EXISTS is not mistaken for nesting", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-name-plain-"));
  try {
    assert.deepEqual(accepted(join(root, "plainbox")), { path: join(root, "plainbox.zettel"), corrected: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run (from `tools/zettel-cli`): `node --import tsx --test test/record-dir-name.test.ts`

Expected: FAIL — `The requested module '../src/shelf.ts' does not provide an export named 'recordDirName'`.

- [ ] **Step 3: Implement the rule**

In `tools/zettel-cli/src/shelf.ts`, widen the `node:path` import (line 2) to include `dirname` and `resolve`:

```ts
import { basename, dirname, join, resolve, sep } from "node:path";
```

Then add, immediately after `const prunes = …` (`:154`):

```ts
/**
 * THE NAME A RECORD DIRECTORY MUST HAVE, or the reason it cannot have one.
 *
 * `scan()` below finds a record when it is named `*.zettel` AND holds a base.json. Nothing at
 * birth enforced the first half, so `zettel init plainbox` produced a record every CLI verb could
 * reach and no server could ever serve. This is that half, and it lives HERE -- beside
 * RECORD_SUFFIX and `prunes`, the two mechanisms every clause of it derives from -- so birth and
 * discovery are ONE RULE rather than two that agree today and drift tomorrow.
 *
 * CORRECT FIRST, THEN VALIDATE THE CORRECTED NAME. Every check runs against the name that will be
 * CREATED, not the one that was typed; `typed` survives only so a refusal can quote it back. That
 * closes a class instead of enumerating members: `zettel init /` has an empty basename, which
 * corrects to `.zettel`, and is refused without needing a case of its own.
 *
 * Correction NEVER runs on a resolved path. `resolve(".")` is the cwd, so appending to that would
 * create a record BESIDE the cwd while looking like it created one inside it -- a silent
 * reinterpretation of the argument. Resolution appears here exactly once, to feed the nesting
 * CHECK, and never to build the path that gets created.
 */
export type RecordName =
  | { readonly kind: "ok"; readonly path: string; readonly corrected: boolean }
  | { readonly kind: "refused"; readonly reason: string };

/**
 * The segments of a would-be parent directory, REALPATHED as far as the disk allows.
 *
 * `resolve` is lexical and never touches the filesystem; `scan()` realpaths its roots (below). A
 * cwd reached through a symlink into a record directory would pass a lexical nesting check while
 * being inside a record from `scan()`'s point of view -- the two-rules-disagree failure this
 * module exists to close, rebuilt inside the rule. The target does not exist yet, so the nearest
 * EXISTING ancestor is realpathed and the not-yet-existing tail is appended lexically.
 */
const parentSegments = (parent: string): readonly string[] => {
  const pending: string[] = [];
  let cur = resolve(parent);
  while (!existsSync(cur)) {
    const up = dirname(cur);
    if (up === cur) break;
    pending.unshift(basename(cur));
    cur = up;
  }
  const real = existsSync(cur) ? realpathSync(cur) : cur;
  return [...real.split(sep).filter((segment) => segment !== ""), ...pending];
};

export const recordDirName = (typed: string): RecordName => {
  const trimmed = typed.replace(/\/+$/u, "");
  const base = basename(trimmed);

  // THE ONE CHECK ON THE TYPED INPUT, deliberately. `Foo.ZETTEL` corrects to `Foo.ZETTEL.zettel`,
  // which passes every result check below -- non-empty, no leading dot, exact suffix -- and would
  // be created and served, so result validation genuinely cannot catch it. Refusing rather than
  // accepting the double suffix is about the FILESYSTEM, not taste: macOS is case-insensitive by
  // default, so `Foo.ZETTEL` and `Foo.zettel` are ONE directory on disk while being two different
  // strings to the case-sensitive `endsWith` in `scan()`. Refusing never constructs the ambiguity.
  if (!base.endsWith(RECORD_SUFFIX) && base.toLowerCase().endsWith(RECORD_SUFFIX)) {
    const meant = `${base.slice(0, base.length - RECORD_SUFFIX.length)}${RECORD_SUFFIX}`;
    return {
      kind: "refused",
      reason:
        `init: a record directory ends in '${RECORD_SUFFIX}' exactly, and ${JSON.stringify(base)} ` +
        `does not — nothing was created. Did you mean ${JSON.stringify(meant)}?`,
    };
  }

  const corrected = base.endsWith(RECORD_SUFFIX) ? base : `${base}${RECORD_SUFFIX}`;

  // ONE PREDICATE, TWO CAUSES -- and the message is chosen by CAUSE, not by predicate. An empty
  // basename corrects to exactly RECORD_SUFFIX, which the dot check below would also catch; but a
  // caller who typed `/` did not type a dot, and a sentence about pruned dot-directories would be
  // true of the corrected name and baffling about theirs.
  if (corrected === RECORD_SUFFIX) {
    return {
      kind: "refused",
      reason: `init: ${JSON.stringify(typed)} names no record — run 'zettel init <name>'. Nothing was created.`,
    };
  }

  // `prunes` (above) skips ANY dot-named directory, so `.`, `..` and `.notes` fail here for one
  // reason: the record could never be served.
  //
  // SCOPE, DELIBERATE: this is the BASENAME only. A dot-named ANCESTOR is fine, because the prune
  // applies to what is found BELOW a root and an explicitly configured root is exempt -- `zettel
  // roots add ~/.notes` is a supported configuration, and init has no business overruling it.
  // Contrast the nesting check below, which IS ancestor-wide. The two scopes look inconsistent and
  // are not: one configuration is sane, the other is pathological. Do not unify them.
  if (corrected.startsWith(".")) {
    return {
      kind: "refused",
      reason:
        `init: a record directory named ${JSON.stringify(corrected)} could never be served — the ` +
        "shelf skips dot-named directories. Nothing was created; run 'zettel init <name>'.",
    };
  }

  // The third clause of "validate the corrected name" -- ends in exactly RECORD_SUFFIX -- is true
  // by construction here, which is why no check for it exists. A guard would be dead code wearing
  // a gate's clothes.

  // NESTING, ancestor-wide. `scan()` never descends into a matched record (see the walk below), so
  // a record inside a record is invisible to every server.
  //
  // SCOPE, DELIBERATE, and it differs from the dot rule above: a record directory handed to `roots
  // add` IS walked into, so nesting is not absolutely invisible. But a dot-directory as a root is
  // sane and a record directory as a root is pathological -- a judgement about which
  // configurations deserve support, not a claim about mechanism.
  const nested = parentSegments(dirname(trimmed)).find((segment) => segment.endsWith(RECORD_SUFFIX));
  if (nested !== undefined) {
    return {
      kind: "refused",
      reason:
        `init: a record cannot live inside another record, and ${JSON.stringify(nested)} is one — ` +
        "nothing was created. The shelf never looks inside a record, so this one could never be served.",
    };
  }

  return { kind: "ok", path: join(dirname(trimmed), corrected), corrected: corrected !== base };
};
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --import tsx --test test/record-dir-name.test.ts`
Expected: PASS, 11/11.

- [ ] **Step 5: Prove the per-row gates are individually live**

Each mutation below must red **only** its own row. Run the file after each, then revert the mutation before the next.

| Mutation in `recordDirName` | Must red | Must stay green |
| --- | --- | --- |
| delete the case-variant `if` block | the case-variant test only | every other test |
| delete the nesting `if` block | both nesting tests only | every other test |
| replace the empty-basename reason with the dot reason | the empty-basename test only | every other test |
| use `resolve(parent)` segments instead of `parentSegments(parent)` | the symlink nesting test only | the plain nesting test, and the rest |

Record the observed pass/fail counts in the commit message. If a mutation reds more rows than its own, the rows are entangled — fix the test file, not the table.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/shelf.ts tools/zettel-cli/test/record-dir-name.test.ts
git commit -m "feat(cli): recordDirName — the name a record directory must have, or why it cannot"
```

---

### Task 2: `cmdInit` uses the rule

**Files:**
- Modify: `tools/zettel-cli/src/init.ts` (`cmdInit`, `:24-52`)
- Modify: `tools/zettel-cli/src/index.ts:1428` (`cmdInit(dir, read.seat, message)` → keep the created path)
- Modify: `tools/zettel-cli/test/init.test.ts` (`tmp()` at `:11`; G-B2 at `:26-34`)
- Modify: `tools/zettel-cli/test/init-reload-continue.test.ts:15`, `test/init-zero-run.test.ts:22`, `test/read-markdown.test.ts:42`, `test/revise-adopts-children.test.ts:110`

**Interfaces:**
- Consumes: `recordDirName`, `RecordName` (Task 1).
- Produces: `cmdInit(dir: string, seat: string, message?: string | null): string` — **now returns the created path**, so callers do not have to re-derive the correction. Task 4 does not use it; `index.ts` does.

- [ ] **Step 1: Write the failing tests**

In `tools/zettel-cli/test/init.test.ts`, change the helper at `:11` so the suite's own fixtures obey the rule (a suffixless fixture would now be silently corrected, and the test would be measuring the correction rather than what it means to measure):

```ts
const tmp = () => `/tmp/zettel-init-test-${Math.random().toString(36).slice(2)}.zettel`;
```

Re-point G-B2 and add its missing sibling. **Both are needed.** G-B2 keeps the not-empty refusal honest; without G-B2b nothing witnesses the new behaviour, because the scenario G-B2 used to occupy — a populated directory whose *corrected* name is free — is exactly what now succeeds.

```ts
test("G-B2: a non-empty target refuses and writes nothing", () => {
  const dir = tmp(); // already `*.zettel`, so correction is a no-op and the refusal is the subject
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "sentinel.txt"), "already here");
  assert.throws(() => cmdInit(dir, "cc/test"), /not empty/);
  assert.equal(existsSync(join(dir, "base.json")), false);
  assert.deepEqual(readdirSync(dir), ["sentinel.txt"]);
  rmSync(dir, { recursive: true, force: true });
});

test("G-B2b: a populated NON-record directory does not block the corrected name", () => {
  const dir = `/tmp/zettel-init-test-${Math.random().toString(36).slice(2)}`; // deliberately bare
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "sentinel.txt"), "already here");
  const lines: string[] = [];
  const log = console.log;
  console.log = (line: string) => { lines.push(line); };
  try {
    const created = cmdInit(dir, "cc/test");
    assert.equal(created, `${dir}.zettel`);
    assert.equal(existsSync(join(`${dir}.zettel`, "base.json")), true);
    // the typed directory is left exactly as it was
    assert.deepEqual(readdirSync(dir), ["sentinel.txt"]);
    // and the receipt says the name changed
    assert.ok(lines.some((l) => /^ {2}named {8}: /.test(l)), `no 'named' line in receipt:\n${lines.join("\n")}`);
  } finally {
    console.log = log;
    rmSync(dir, { recursive: true, force: true });
    rmSync(`${dir}.zettel`, { recursive: true, force: true });
  }
});

test("G-B2c: a record born with the suffix typed gets NO 'named' line", () => {
  const dir = tmp();
  const lines: string[] = [];
  const log = console.log;
  console.log = (line: string) => { lines.push(line); };
  try {
    cmdInit(dir, "cc/test");
    assert.ok(!lines.some((l) => /^ {2}named {8}: /.test(l)), `unexpected 'named' line:\n${lines.join("\n")}`);
  } finally {
    console.log = log;
    rmSync(dir, { recursive: true, force: true });
  }
});
```

Add the refusal gate — the claim is "creates nothing", so assert the filesystem, **recursively**, so something landing inside an existing parent cannot pass:

```ts
test("G-B4: every refusal leaves the filesystem byte-identical", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-init-refuse-"));
  try {
    mkdirSync(join(root, "outer.zettel"), { recursive: true });
    const before = readdirSync(root, { recursive: true }).sort();
    for (const [typed, why] of [
      ["/", /names no record/],
      [join(root, "."), /dot-named/],
      [join(root, ".notes"), /dot-named/],
      [join(root, "Foo.ZETTEL"), /ends in '\.zettel' exactly/],
      [join(root, "outer.zettel", "notes"), /cannot live inside another record/],
    ] as Array<[string, RegExp]>) {
      assert.throws(() => cmdInit(typed, "cc/test"), why, `wrong or missing refusal for ${typed}`);
    }
    assert.deepEqual(readdirSync(root, { recursive: true }).sort(), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
```

`init.test.ts` needs `mkdtempSync` and `tmpdir` added to its imports:

```ts
import { mkdirSync, mkdtempSync, rmSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
```

Then fix the four other suffixless fixtures — same one-line shape in each:

- `test/init-reload-continue.test.ts:15` → `` const tmp = () => `/tmp/zettel-init-reload-${Math.random().toString(36).slice(2)}.zettel`; ``
- `test/init-zero-run.test.ts:22` → `` const tmp = () => `/tmp/zettel-init-zero-${Math.random().toString(36).slice(2)}.zettel`; ``
- `test/read-markdown.test.ts:42` → `const dir = join(mkdtempSync(join(tmpdir(), \`zettel-${label}-\`)), "record.zettel");`
- `test/revise-adopts-children.test.ts:110` → `const dir = join(root, "record.zettel");`

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --import tsx --test test/init.test.ts`
Expected: FAIL — G-B2b fails on `created` being `undefined` (`cmdInit` returns `void` today) and on the missing `named` line; G-B4 fails because no refusal is thrown.

- [ ] **Step 3: Implement**

In `tools/zettel-cli/src/init.ts`, add the import and rewrite the head and receipt of `cmdInit`:

```ts
import { recordDirName } from "./shelf.ts";
```

```ts
export const cmdInit = (typed: string, seat: string, message: string | null = null): string => {
  // THE NAME IS SETTLED BEFORE ANYTHING TOUCHES THE DISK. `recordDirName` is this function's first
  // act and `mkdirSync` is downstream of it, which is what makes "a refusal creates nothing"
  // structural rather than a promise -- see G-B4, which keeps it true after someone reorders this.
  const named = recordDirName(typed);
  if (named.kind === "refused") throw new Error(named.reason);
  const dir = named.path;

  if (!seat) throw new Error("zettel init: no agent identity for the birth transaction");
  if (existsSync(dir) && readdirSync(dir).length > 0) {
    // NAMED BY ITS REAL PATH: the caller may have typed `plainbox`, and the directory that is not
    // empty is `plainbox.zettel`.
    throw new Error(`zettel init: ${dir} is not empty`);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "base.json"), EMPTY_BASE);
```

The body between there and the receipt is unchanged. In the receipt block, add one line after the seat line and return the path at the end:

```ts
  console.log(`zettel init ${dir}`);
  console.log(`  seat        : ${seat}`);
  // Only when the name actually moved. Saying it every time would train people to skim the one
  // line that reports a surprise.
  if (named.corrected) {
    console.log(`  named       : you typed '${typed}' — records are '*.zettel', so this is '${basename(dir)}'`);
  }
  console.log(`  txns=1 · positions=${positionCount(doc)} · digest=${digestOf(serialize(doc))}`);
  console.log("  note        : if this record misbehaves, keep the directory -- it's evidence, and records are cheap");
  return dir;
};
```

`init.ts` imports `join` from `node:path` already; widen it:

```ts
import { basename, join } from "node:path";
```

In `tools/zettel-cli/src/index.ts:1428`, keep the created path so nothing downstream re-derives the correction:

```ts
    const created = cmdInit(dir, read.seat, message);
    persistSeat(created, read);
```

(`persistSeat` writes per-user config and ignores its `dir` argument today — passing the corrected path is future-proofing, not a fix, and costs nothing.)

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --import tsx --test test/init.test.ts test/init-reload-continue.test.ts test/init-zero-run.test.ts test/read-markdown.test.ts test/revise-adopts-children.test.ts`
Expected: PASS, all files.

- [ ] **Step 5: Prove the refusal gate is live**

Move `const named = recordDirName(typed)` and its refusal below the `mkdirSync` call. Expected: **G-B4 reds** (a directory was created for a name that must create nothing) while the refusal-reason assertions still pass — that is the point of asserting the filesystem separately from the message. Revert.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/init.ts tools/zettel-cli/src/index.ts \
  tools/zettel-cli/test/init.test.ts tools/zettel-cli/test/init-reload-continue.test.ts \
  tools/zettel-cli/test/init-zero-run.test.ts tools/zettel-cli/test/read-markdown.test.ts \
  tools/zettel-cli/test/revise-adopts-children.test.ts
git commit -m "feat(cli): zettel init corrects an omitted .zettel suffix, or refuses"
```

---

### Task 3: the property gate — birth and discovery are one rule

**Files:**
- Test: `tools/zettel-cli/test/init-names-record.test.ts` (create)

**Interfaces:**
- Consumes: `cmdInit` (Task 2), `scan` (`shelf.ts`, already exported).
- Produces: nothing — this task is the gate that stops the two rules drifting apart.

- [ ] **Step 1: Write the failing test**

Both arms are required. The positive arm alone passes if `scan()` is later broadened to match any directory; the negative arm alone passes if correction is deleted.

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cmdInit } from "../src/init.ts";
import { scan } from "../src/shelf.ts";

// THE PROPERTY: a record `zettel init` creates is a record the shelf can find, and a directory
// born any other way is not. Two arms, because either alone is satisfiable by a broken rule.
//
// `scan()` realpaths its roots, so a mkdtemp root under /var comes back as /private/var on macOS.
// Compare realpath'd paths or the positive arm false-reds on every Mac.

const root = (): string => realpathSync(mkdtempSync(join(tmpdir(), "zettel-names-record-")));

test("positive: a record born from a bare name is on the shelf", () => {
  const dir = root();
  const silence = console.log;
  console.log = () => {};
  try {
    cmdInit(join(dir, "plainbox"), "cc/test");
    assert.deepEqual(scan([dir]).docs, [join(dir, "plainbox.zettel")]);
  } finally {
    console.log = silence;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("negative: a base.json in a bare directory is NOT on the shelf, and is not 'malformed' either", () => {
  const dir = root();
  try {
    mkdirSync(join(dir, "plainbox2", "txns"), { recursive: true });
    writeFileSync(join(dir, "plainbox2", "base.json"), '{"v":1,"runs":[],"markOps":[]}');
    const found = scan([dir]);
    assert.deepEqual(found.docs, [], "a suffixless directory must not be discoverable");
    assert.deepEqual(found.malformed, [], "'found but broken' must not pass for 'not found'");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Run it to verify it passes, then prove it can fail**

Run: `node --import tsx --test test/init-names-record.test.ts`
Expected: PASS, 2/2. (It passes immediately — Task 2 already landed the behaviour. That is exactly why the next step is not optional: a gate that has never been observed red is not yet a gate.)

- [ ] **Step 3: Prove each arm reds for the right reason**

| Mutation | Must red | Must stay green |
| --- | --- | --- |
| in `recordDirName`, return `base` instead of `corrected` (delete the append) | positive arm | negative arm |
| in `scan()`, replace `entry.name.endsWith(RECORD_SUFFIX)` with `true` | negative arm | positive arm |

Revert each mutation before the next. Record the observed counts in the commit message.

- [ ] **Step 4: Commit**

```bash
git add tools/zettel-cli/test/init-names-record.test.ts
git commit -m "test(cli): pin that a born record is a discoverable record, both ways"
```

---

### Task 4: the open verbs name the door

**Files:**
- Modify: `tools/zettel-cli/src/shelf.ts` (add `suffixHint` after `recordDirName`)
- Modify: `tools/zettel-cli/src/doc-io.ts:14`, `tools/zettel-cli/src/edit.ts:125-127`, `tools/zettel-cli/src/watch/index.ts:477`
- Test: `tools/zettel-cli/test/suffix-hint.test.ts` (create)

**Interfaces:**
- Consumes: `RECORD_SUFFIX` (module-private).
- Produces: `export const suffixHint = (dir: string): string` — returns `" — did you mean <dir>.zettel?"` when that path holds a `base.json`, and `""` otherwise. Callers concatenate it.

- [ ] **Step 1: Write the failing tests**

Create `tools/zettel-cli/test/suffix-hint.test.ts`. One positive case per site, plus the negative arm — which matters more, because it is what stops the clause leaking into every ordinary "no base.json" refusal.

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDir } from "../src/doc-io.ts";
import { cmdEdit } from "../src/edit.ts";
import { runWatch } from "../src/watch/index.ts";

// A record beside a bare path of the same name: `<dir>` holds nothing, `<dir>.zettel` is real.
const fixture = (): { root: string; bare: string } => {
  const root = mkdtempSync(join(tmpdir(), "zettel-hint-"));
  const bare = join(root, "plainbox");
  mkdirSync(join(`${bare}.zettel`, "txns"), { recursive: true });
  writeFileSync(join(`${bare}.zettel`, "base.json"), '{"v":1,"runs":[],"markOps":[]}');
  return { root, bare };
};

test("readDir names the record the caller meant", () => {
  const { root, bare } = fixture();
  try {
    assert.throws(() => readDir(bare), /did you mean .*plainbox\.zettel\?/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("edit names the record the caller meant — before it ever looks for a server", async () => {
  const { root, bare } = fixture();
  try {
    await assert.rejects(cmdEdit(bare, "cc/test", { argv: [] }), /did you mean .*plainbox\.zettel\?/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("watch names the record the caller meant", () => {
  const { root, bare } = fixture();
  try {
    assert.throws(() => runWatch(bare, "cc/test"), /did you mean .*plainbox\.zettel\?/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// THE ARM THAT KEEPS IT CONTAINED. With no record beside it, every message must be exactly what it
// was before this clause existed -- a hint that fires on ordinary absence is noise on every miss.
test("with no record beside it, the refusals are unchanged", async () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-hint-none-"));
  const bare = join(root, "nothing-here");
  try {
    assert.throws(() => readDir(bare), (err: Error) => {
      assert.equal(err.message, `zettel: no base.json in ${bare}`);
      return true;
    });
    await assert.rejects(cmdEdit(bare, "cc/test", { argv: [] }), (err: Error) => {
      assert.equal(err.message, `edit: no base.json in ${bare}. Run 'zettel init ${bare}' first.`);
      return true;
    });
    assert.throws(() => runWatch(bare, "cc/test"), (err: Error) => {
      assert.equal(err.message, `no base.json in ${bare} — not a record directory`);
      return true;
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
```

Note for the implementer: `cmdEdit` checks for `base.json` **before** it calls `ensureServer` (`edit.ts:124-127`), so these cases need no butler and start no process. If a test here ever hangs or opens a browser, the check has been reordered — that is a finding, not a flake.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --import tsx --test test/suffix-hint.test.ts`
Expected: FAIL on the three positive cases (messages carry no hint); the negative-arm test PASSES already, which is correct — it describes today's behaviour and must keep passing throughout.

- [ ] **Step 3: Implement**

In `tools/zettel-cli/src/shelf.ts`, after `recordDirName`:

```ts
/**
 * The clause that names the door, for a path that is not a record while `<path>.zettel` is.
 *
 * `init` corrects an omitted suffix, so a person can be taught `plainbox` at birth; every open
 * verb takes a filesystem path and would then refuse it. Rather than teach the open verbs a second
 * opinion about names -- a fallback that opens a record the caller did not name is exactly the
 * substitution this codebase refuses -- the refusal NAMES the record it can see. The verb still
 * refuses; the caller still types the real path.
 *
 * Returns "" when there is nothing to point at, so callers concatenate unconditionally.
 */
export const suffixHint = (dir: string): string => {
  const candidate = `${dir.replace(/\/+$/u, "")}${RECORD_SUFFIX}`;
  return existsSync(join(candidate, "base.json")) ? ` — did you mean ${candidate}?` : "";
};
```

In `tools/zettel-cli/src/doc-io.ts`, import it and widen the throw at `:14`:

```ts
import { suffixHint } from "./shelf.ts";
```

```ts
  if (!existsSync(basePath)) throw new Error(`zettel: no base.json in ${dir}${suffixHint(dir)}`);
```

In `tools/zettel-cli/src/edit.ts` (already imports from `./shelf.ts` at `:6` — add `suffixHint` to that import), replace the throw at `:125-127`. The `Run 'zettel init …'` advice is **dropped when the hint fires**: advising someone to create a record they already have is worse than saying nothing.

```ts
  if (!existsSync(join(named, "base.json"))) {
    const hint = suffixHint(named);
    throw new Error(hint === ""
      ? `edit: no base.json in ${named}. Run 'zettel init ${named}' first.`
      : `edit: no base.json in ${named}${hint}`);
  }
```

In `tools/zettel-cli/src/watch/index.ts`, import `suffixHint` from `"../shelf.ts"` and replace the throw at `:477`:

```ts
  if (!existsSync(join(dir, "base.json"))) {
    const hint = suffixHint(dir);
    throw new Error(hint === ""
      ? `no base.json in ${dir} — not a record directory`
      : `no base.json in ${dir}${hint}`);
  }
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node --import tsx --test test/suffix-hint.test.ts`
Expected: PASS, 4/4.

- [ ] **Step 5: Prove the clause is live and contained**

| Mutation | Must red | Must stay green |
| --- | --- | --- |
| make `suffixHint` return `""` unconditionally | the three positive cases | the negative-arm test |
| make `suffixHint` skip the `base.json` check (hint whenever the string is formable) | the negative-arm test | the three positive cases |

The second mutation is the one worth running carefully: it is the failure a positive-only test would have shipped.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/shelf.ts tools/zettel-cli/src/doc-io.ts \
  tools/zettel-cli/src/edit.ts tools/zettel-cli/src/watch/index.ts \
  tools/zettel-cli/test/suffix-hint.test.ts
git commit -m "feat(cli): a refusal names the record beside the path you typed"
```

---

### Task 5: help, version, changelog, and the whole-suite pass

**Files:**
- Modify: `tools/zettel-cli/src/help.ts` (the `init` entry, `:100-110`)
- Modify: `tools/zettel-cli/package.json:3`
- Modify: `tools/zettel-cli/CHANGELOG.md` (new entry at the top of the version list)

**Interfaces:**
- Consumes: everything above.
- Produces: the shipped surface.

- [ ] **Step 1: Add the help sentence**

In `tools/zettel-cli/src/help.ts`, in the `init` entry's `prose`, append a sentence. Keep the `example` as `zettel init thesis.zettel` — **do not** change it to `zettel init thesis`: `test/help-examples.test.ts:162` substitutes on the literal token `"thesis.zettel"`, so a bare `thesis` would go unsubstituted, run against the CLI directory's cwd, and drop a `thesis.zettel` into the repo, and the `EXAMPLE_PLACEHOLDERS` guard at `:187-193` would need a second token taught to it first.

```
      "A record directory is named '*.zettel' — that is how a server finds it. If\n" +
      "you leave the suffix off, init adds it and says so; a name it cannot correct\n" +
      "into a servable one (a dot-name, or a record inside a record) is refused.\n"
```

- [ ] **Step 2: Bump the version and write the changelog entry**

`tools/zettel-cli/package.json`: `"version": "0.15.0"`.

`tools/zettel-cli/CHANGELOG.md`, immediately above `## 0.14.1`:

```markdown
## 0.15.0

- **`zettel init` names the record.** A record directory is `*.zettel` — that is what makes it
  findable by a server — and nothing at birth used to enforce it, so `zettel init plainbox`
  produced a record every CLI verb could reach and `zettel edit` could never open. It now creates
  `plainbox.zettel` and tells you it did, on a new `named :` receipt line that appears only when
  the name actually moved.
- **Four refusals, none of which create anything.** A name with no record in it (`zettel init /`),
  a dot-name (`.`, `..`, `.notes` — the shelf skips dot-directories), a case-variant suffix
  (`Foo.ZETTEL`, which on a case-insensitive filesystem is the same directory as `Foo.zettel`
  while being a different string to the shelf), and a record inside another record (never
  discoverable, because the shelf does not look inside a record).
- **A refusal now names the record beside the path you typed.** `read`, `edit` and `watch` still
  refuse a directory that holds no `base.json`, but when `<path>.zettel` is a real record they say
  so instead of leaving you to guess.
- Existing records without the suffix are untouched and keep working exactly as before. Nothing is
  renamed and nothing is migrated.
```

- [ ] **Step 3: Run the version gate and the full suite**

Run: `node --import tsx --test test/version.test.ts`
Expected: PASS — it fails when the newest entry's version is not the manifest's, or when that entry has no bullets.

Then, from `tools/zettel-cli`: `npm test`
Expected: **all green**, against the measured baseline of `727 tests, 727 pass, 0 fail`.

Do not accept "roughly the same total". The suite's total does not decompose cleanly into files
plus `test()` calls, so a target number would be a guess wearing a gate's clothes. Check the two
things that are deterministic instead:

1. **Zero failures**, and a total **greater than 727** — these tasks add 20 cases (11 + 3 + 2 + 4)
   and remove none.
2. **Each new file collected the cases you wrote**, counted per file rather than inferred from the
   sum:

```
node --import tsx --test test/record-dir-name.test.ts   # expect 11
node --import tsx --test test/init-names-record.test.ts # expect 2
node --import tsx --test test/suffix-hint.test.ts       # expect 4
node --import tsx --test test/init.test.ts              # expect 3 more than before your change
```

A command that collects **zero** files still exits 0. Demand a count, never just "it passed".

- [ ] **Step 4: Typecheck**

Run: `npm run typecheck`
Expected: clean. (`tsc -b` at the repo root skips packages the root tsconfig does not reference — this package's own `typecheck` script is the one that actually covers it.)

- [ ] **Step 5: Verify the shipped behaviour by hand, once**

The suite drives `cmdInit` directly in most places; run the real binary once so the dispatch path is exercised end to end:

```bash
cd /tmp; rm -rf handcheck; mkdir handcheck
node --import tsx <worktree>/tools/zettel-cli/src/index.ts --agent cc/handcheck init handcheck/plainbox
node --import tsx <worktree>/tools/zettel-cli/src/index.ts --agent cc/handcheck init /
echo "exit=$?"
```

Expected: the first prints a receipt whose first line ends `handcheck/plainbox.zettel` and carries a `named :` line; the second prints `zettel: init: "/" names no record …` and exits **1**.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/help.ts tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md
git commit -m "feat(cli): 0.15.0 — init names the record

Help sentence, version bump and changelog for the naming rule."
```

- [ ] **Step 7: Report, do not merge**

Do **not** merge to `main` and do **not** push. Report: the full-suite count and result, the typecheck result, the hand-check output, and every mutation row from Tasks 1, 3 and 4 with what actually went red. Merging is Julian's call.

---

## Self-Review

**Spec coverage.** Every section of the spec maps to a task: the rule and its four refusals → Task 1; correct-then-validate ordering, the receipt line, the not-empty refusal naming the real path → Task 2; the two-armed property and its macOS realpath trap → Task 3; the symmetry fix with its per-site positives and containment arm → Task 4; version, changelog, help, and the refused help-example change → Task 5. The blast radius (five files) is folded into Task 2, where the behaviour that breaks them lands, so the suite is never left red between tasks. The spec's "named follow-up" (a notice from `read`/`append` on an old suffixless record) is deliberately **not** a task.

**Placeholders.** None: every step carries the actual code, the actual command, and the expected result.

**Type consistency.** `RecordName`, `recordDirName`, `suffixHint`, and `cmdInit`'s new `string` return are used in later tasks exactly as Task 1 and Task 2 define them. `parentSegments` is module-private and referenced only inside `recordDirName`.

**One thing the executor should know.** Task 3's gate passes the moment it is written, because Task 2 already landed the behaviour. Its Step 3 mutations are therefore not a formality — an unfalsified gate is a claim, not a test.
