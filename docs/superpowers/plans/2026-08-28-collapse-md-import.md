# Collapse `tools/md-import` (Row 77) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Delete `tools/md-import` — the CLI shell, the Builder, the duplicate canonical-JSON
stringifier and the duplicate `LEAF_TARGET` — while the corpus it hardened survives as frozen
data under gates a runner actually reaches, and the two remaining `importMarkdown` callers read
those frozen bytes instead of regenerating them.

**Architecture:** Row 76 already built the mechanism this row needs: `packages/collaboration/src/corpus.ts`
plus seven vendored `*.base.json` files, byte-exact `importMarkdown` output, read by eleven kernel
tests. Row 77 finishes the job in three moves — vendor the eighth fixture (`rich`) and put the
ADR-015 gates on the *whole* corpus rather than two files; swap the last two live callers onto
fixture reads; delete the package. **Nothing is ported or rewritten.** The row's "move useful
behavior behind the maintained modules" clause is discharged by the survey as a no-op: the
maintained `@zettel/markdown` parser is what md-import already consumed, and the importer's extra
grammar (h4–h6, unbounded nesting, the superseded `list{ordered:true}` attribute layout) is
deliberately out of M2.5 scope. **The corpus is never regenerated through a different door** —
`birth + append` diverges from `importMarkdown` on four axes, and the importer's greedy 64-slice
fragmentation is not the store's balanced split (`[64,64,64,8]` vs `[49,51,51,49]` on 200 chars).
The frozen bytes are the artifact; the `.md` sources travel with them as provenance, read by nothing.

**Spec:** Board row 77 (`docs/task-board.md:307`) · survey `docs/superpowers/audits/2026-08-28-md-import-collapse-survey.md` · ADR 015 (canonical serialization) · row 76's precedent (`packages/collaboration/src/corpus.ts`).

## Global Constraints

- Branch `cc/collapse-md-import`, worktree `.worktrees/collapse-md-import` (already created from `main` at `965ac6e2`).
- **Never run `pnpm` in the worktree** — its dep check tries to delete `node_modules`. Test commands below are all non-pnpm.
- **The worktree's links are already mirrored** (done at plan time, 2026-08-28): root `node_modules` is a symlink to the primary's install (third-party tooling only — the primary's root has no `@zettel` entries, so nothing can leak), and 70 per-package `@zettel/*` relative symlinks were recreated so workspace resolution stays inside this tree. Verified: `realpath packages/collaboration/node_modules/@zettel/model` → `.worktrees/collapse-md-import/packages/model`, and `vitest run packages/collaboration/src/gates.test.ts` → 3 passed. **Re-check that `realpath` before trusting any green** — green from the wrong tree is not green.
- **Never regenerate a fixture.** Every byte moved in this slice is moved by `git mv` or `cp`, never by re-running an importer. A fixture whose bytes change is a STOP-AND-REPORT, not a re-record.
- **`docs/**` is a shared write space.** Untracked `*.zettel` directories appearing mid-slice are other sessions' traffic. Do not stage, move, or investigate them. Stage paths explicitly; never `git add -A`.
- No `tools/zettel-cli` version bump or changelog entry: the CLI is not touched, and no reader of its help text has anything to learn or unlearn. (Stated so an executor does not invent one to satisfy the versioning rule.)
- Baselines, measured in the **primary checkout** on `965ac6e2` on 2026-08-28, this session:
  - `./node_modules/.bin/vitest run` → **363 files passed / 1 skipped; 2842 tests passed / 6 skipped**, 42.08s
  - `tools/butler`, `node --test test/*.test.ts` → **160 passed**
  - `tools/zettel-cli`, `npm test` → **1075 passed**
  - `tools/md-import`, `node --import tsx --test test/*.test.ts` → **12 passed**; `node --import tsx --test test/crossval/*.test.ts` → **4 passed**
  - `tools/md-import`, its OWN declared script `npm run test:zero-dep` (`node --test test/*.test.ts`) → **RED**, `ERR_MODULE_NOT_FOUND: packages/model/src/ids.js`. The package gained `@zettel/markdown` as a dependency and the model's `.js` specifiers need `tsx`; the "zero-dep" script has been broken on `main` and nothing noticed, because `scripts/test-files-are-reachable.test.ts` reads a script's *glob* and never that the command exits 0. Recorded as evidence for the row and filed as a new board row in Task 4.
- Byte-identity receipts, verified in the primary checkout on `965ac6e2` on 2026-08-28, this session, by running the real `importMarkdown` against each candidate:
  - `importMarkdown(md-import/test/fixtures/first-principles.md, "import/md")` === `packages/collaboration/src/fixtures/first-principles.base.json` — **OK**, 35944 bytes
  - `importMarkdown(md-import/test/fixtures/rich.md, "import/md")` === `md-import/test/fixtures/rich.json` — **OK**, 2425 bytes
  - `importMarkdown("Hello world paragraph here.\n", "import/md")` === `hello-paragraph.base.json` — **OK**, 230 bytes
  - `importMarkdown("Hello world.\n", "import/md")` === `hello-world.base.json` — **OK**, 215 bytes
- Corpus property receipts, verified the same way against the **real** `@zettel/model` (all 7 vendored fixtures + `rich.json`, 8/8 on every property): `serialize(deserialize(json)) === json` **true**; `canonicalJson(JSON.parse(json)) === json` **true**; markOps ascending by `(agent, counter)` **true**. Two fixtures carry markOps (`first-principles` 39, `rich` 3); the other six carry zero, which is why Task 1's gate needs an anti-vacuous guard.

---

### Task 1: Vendor `rich`, and gate the whole frozen corpus through the real model

The ADR-015 cross-validation coverage that lived in `md-import/test/crossval/` moves here and gets
*wider*: it was two fixtures, it becomes all eight. It is committed green while `tools/md-import`
still exists, so the gate stands on its own before anything dies.

**Files:**
- Move (`git mv`): `tools/md-import/test/fixtures/rich.json` → `packages/collaboration/src/fixtures/rich.base.json`
- Move (`git mv`): `tools/md-import/test/fixtures/rich.md` → `packages/collaboration/src/fixtures/rich.md`
- Move (`git mv`): `tools/md-import/test/fixtures/first-principles.md` → `packages/collaboration/src/fixtures/first-principles.md`
- Create: `packages/collaboration/src/corpus.test.ts`
- Modify: `packages/collaboration/src/corpus.ts` (extend the header comment; no code change)

**Interfaces:**
- Consumes: `corpus(name: string): string` from `./corpus.ts` (existing, unchanged); `serialize`, `deserialize`, `canonicalJson` from `@zettel/model` (all three re-exported by the barrel: `index.ts:28-29`).
- Produces: `packages/collaboration/src/fixtures/rich.base.json` — the eighth frozen fixture, addressable as `corpus("rich")` by any later task.

- [ ] **Step 1: Move the three files, bytes untouched**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/collapse-md-import
git mv tools/md-import/test/fixtures/rich.json packages/collaboration/src/fixtures/rich.base.json
git mv tools/md-import/test/fixtures/rich.md   packages/collaboration/src/fixtures/rich.md
git mv tools/md-import/test/fixtures/first-principles.md packages/collaboration/src/fixtures/first-principles.md
# Prove no byte moved: git must report pure renames (R100), not modifications.
git diff --cached --stat -M
git diff --cached --summary -M | grep -c "rename" # expect 3
```

Expected: three renames, `R100` similarity, zero content lines changed.

- [ ] **Step 2: Write the gate**

Create `packages/collaboration/src/corpus.test.ts`:

```ts
import { test, expect } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { serialize, deserialize, canonicalJson } from "@zettel/model";
import { corpus } from "./corpus.ts";

// THE FROZEN CORPUS IS THE ARTIFACT. These base.json files are the byte-exact output of
// tools/md-import's importMarkdown, vendored by row 76 and completed by row 77 (`rich`), which
// then deleted the importer. Nothing in this repository can regenerate them: `birth + append`
// through the maintained Client diverges on four axes (an extra birth marker, `"deleted":false`
// presence, base-vs-txns shape, and fragmentation — the importer split text greedily at
// LEAF_TARGET=64, the store's sumTree splits balanced: [64,64,64,8] vs [49,51,51,49] on 200
// chars). So a red here is never fixed by re-recording a fixture. It means the MODEL moved, and
// that is the finding.
//
// This file is where md-import's cross-validation gate landed, widened from two fixtures to
// every fixture in the corpus. The half that died with it asserted that md-import's standalone
// stringifier agreed with the model's; there is only one stringifier now, so that assertion has
// no subject. The rejection tests it also carried (NaN/Infinity/undefined/non-plain) died as
// duplicates: `packages/model/src/canonical-json.test.ts:19` covers all five cases against the
// surviving implementation.
const FIXTURES = join(import.meta.dirname, "fixtures");
const names: string[] = readdirSync(FIXTURES)
  .filter((f) => f.endsWith(".base.json"))
  .map((f) => f.slice(0, -".base.json".length))
  .sort();

interface MarkOp { id: { agent: string; counter: number } }
interface Body { v: number; runs: { kind: string }[]; markOps: MarkOp[] }
const parse = (name: string): Body => JSON.parse(corpus(name)) as Body;

// Anti-vacuous. A `readdirSync` walk that finds nothing would make every `for` below a no-op and
// this file a gate that cannot fail — the one failure mode a corpus check must not have. The
// mark-ordering property in particular is vacuous on a fixture with zero markOps, and six of the
// eight have zero, so it is asserted separately that some fixture actually exercises it.
test("the corpus is populated, and something in it carries mark ops", () => {
  expect(names.length, "corpus fixtures found").toBeGreaterThanOrEqual(8);
  expect(names).toContain("rich");
  expect(names).toContain("first-principles");
  const withMarks = names.filter((n) => parse(n).markOps.length > 1);
  expect(withMarks.length, "fixtures that make the ordering property non-vacuous").toBeGreaterThanOrEqual(2);
});

for (const name of names) {
  test(`${name}: serialize(deserialize(fixture)) === fixture (real model round-trip)`, () => {
    const json = corpus(name);
    expect(serialize(deserialize(json))).toBe(json);
  });

  test(`${name}: is a canonical fixpoint of the model's stringifier (ADR 015)`, () => {
    const json = corpus(name);
    expect(canonicalJson(JSON.parse(json))).toBe(json);
  });

  test(`${name}: markOps ascend by id (agent, then counter)`, () => {
    const ops = parse(name).markOps;
    for (let i = 1; i < ops.length; i++) {
      const a = ops[i - 1]!.id;
      const b = ops[i]!.id;
      expect(a.agent < b.agent || (a.agent === b.agent && a.counter < b.counter), `${name} markOps[${i}] follows markOps[${i - 1}]`).toBe(true);
    }
  });
}

// The two corpus documents with real structure, characterized so a regenerated fixture cannot
// slip through looking canonical. These assert about the FROZEN BYTES, not about any importer.
test("first-principles is a valid v1 body carrying the corpus's block vocabulary", () => {
  const body = parse("first-principles");
  expect(body.v).toBe(1);
  expect(body.runs.length).toBeGreaterThan(50);
  expect(body.runs.every((r) => ["text", "marker", "island", "inline-object"].includes(r.kind))).toBe(true);
  const markerTypes = new Set(
    (body.runs as { kind: string; markerType?: string }[])
      .filter((r) => r.kind === "marker")
      .map((m) => m.markerType),
  );
  expect(markerTypes).toContain("heading");
  expect(markerTypes).toContain("list-item");
});

test("rich carries the nested list, the code fence's lang, and the link's href", () => {
  const body = parse("rich") as unknown as {
    runs: { kind: string; markerType?: string; attrs?: Record<string, unknown>; id?: { counter: number }; parent?: { counter: number } }[];
    markOps: { type: string; value?: string }[];
  };
  const markers = body.runs.filter((r) => r.kind === "marker");
  const lists = markers.filter((m) => m.markerType === "list");
  expect(lists.length, "outer list + one nested list").toBe(2);
  const itemCounters = new Set(markers.filter((m) => m.markerType === "list-item").map((i) => i.id!.counter));
  expect(itemCounters.has(lists[1]!.parent!.counter), "nested list parented to a list-item").toBe(true);
  expect(markers.find((m) => m.markerType === "code")!.attrs).toEqual({ lang: "ts" });
  expect(body.markOps.find((o) => o.type === "link")!.value).toBe("https://zettel.test/x");
});
```

- [ ] **Step 3: Run it — expect 27 green**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/collapse-md-import
./node_modules/.bin/vitest run packages/collaboration/src/corpus.test.ts
```

Expected: **27 passed** (8 fixtures × 3 properties, + the anti-vacuous test, + the two structural
tests). If the count is not 27, the fixture walk found the wrong number of files — investigate
before proceeding; do not adjust the expectation.

- [ ] **Step 4: Prove the gate can fail — two mutations, each anchor asserted before it is applied**

A prose claim that a gate protects something is worth nothing. These two mutations prove it fails,
and for the right reasons. **Assert the anchor first**: a substitution that silently fails to apply
returns green and reads exactly like a surviving mutant.

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/collapse-md-import
# --- M1: break canonicality and the round-trip on one fixture ---
F=packages/collaboration/src/fixtures/hello-world.base.json
head -c 2 "$F"                          # expect: {"
perl -0pi -e 's/^\{/\{ /' "$F"
head -c 3 "$F"                          # expect: { "   <- the mutation LANDED
./node_modules/.bin/vitest run packages/collaboration/src/corpus.test.ts
```

Expected: **2 failed** — `hello-world: serialize(deserialize(...))` and `hello-world: is a
canonical fixpoint`. Restore and re-verify green:

```bash
git checkout -- packages/collaboration/src/fixtures/hello-world.base.json
./node_modules/.bin/vitest run packages/collaboration/src/corpus.test.ts   # 27 passed
```

```bash
# --- M2: break mark-op ordering (the property six fixtures cannot exercise) ---
G=packages/collaboration/src/fixtures/rich.base.json
grep -c '"id":{"agent":"import/md","counter":97}' "$G"    # expect: 1
perl -0pi -e 's/"id":\{"agent":"import\/md","counter":97\}/"id":\{"agent":"import\/md","counter":100\}/' "$G"
grep -c '"counter":100' "$G"                              # expect: 1  <- the mutation LANDED
./node_modules/.bin/vitest run packages/collaboration/src/corpus.test.ts
```

Expected: **exactly 2 failed / 25 passed** — `rich: markOps ascend by id` (ids become 100, 98, 99)
and `rich: serialize(deserialize(...))`, because `serialize` re-sorts markOps. **`rich: is a
canonical fixpoint` stays GREEN, and that is correct**: ADR 015 rule 2 preserves array order, so a
re-ordered `markOps` array is still its own canonical fixpoint. Measured 2026-08-28, not assumed —
an earlier draft of this plan predicted all three would red. The ordering gate is therefore the
*only* thing standing between the corpus and an out-of-order markOps array. Restore and re-verify:

```bash
git checkout -- packages/collaboration/src/fixtures/rich.base.json
git diff --stat                                            # expect: empty (both mutations undone)
./node_modules/.bin/vitest run packages/collaboration/src/corpus.test.ts   # 27 passed
```

- [ ] **Step 5: Extend the corpus header comment**

In `packages/collaboration/src/corpus.ts`, replace the existing header comment (lines 4-8) with:

```ts
// The frozen test corpus. These base.json files are the byte-exact output of tools/md-import's
// importMarkdown, vendored by row 76 so the kernel's gates assert on the same documents they
// always did without importing the importer, and completed by row 77 (`rich`), which then deleted
// it. Regenerating a fixture is a deliberate act with a receipt, never a side effect of an import
// — and nothing in this repository can do it any more: the importer is gone and no maintained
// door produces the same bytes (see corpus.test.ts's header for the four axes of divergence).
//
// `first-principles.md` and `rich.md` sit beside their `.base.json` as PROVENANCE — the markdown
// those two documents were imported from, verified byte-for-byte on 2026-08-28 before the
// importer was deleted. They are read by nothing. Keep them: they are the only record of what the
// frozen JSON means.
```

- [ ] **Step 6: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/collapse-md-import
git add packages/collaboration/src/corpus.ts packages/collaboration/src/corpus.test.ts packages/collaboration/src/fixtures/
git commit -m "test(collaboration): the frozen corpus gains rich and an ADR-015 gate over all eight fixtures (row 77)"
```

---

### Task 2: Swap the last two `importMarkdown` callers onto the frozen corpus

After this task the importer has zero callers anywhere in the repository, proven by grep rather
than asserted.

**Files:**
- Modify: `tools/butler/test/branch-routing.test.ts:3` (fs import), `:32` (drop the dynamic import), `:38` (the seed)
- Modify: `tools/newsprint/web/reply-doc.test.ts:6` (drop the import), `:45` (the seed)

**Interfaces:**
- Consumes: `packages/collaboration/src/fixtures/{hello-paragraph,hello-world}.base.json` (already present before this slice; unchanged by Task 1).
- Produces: nothing new. Both edits are byte-neutral substitutions.

- [ ] **Step 1: Prove the substitution is byte-neutral IN THIS WORKTREE, before making it**

The plan carries this receipt from the primary, but the merge base is what matters and it costs
seconds. Prove the fixture before the property.

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/collapse-md-import
cat > /tmp/row77-byte-neutral.ts <<'EOF'
import { readFileSync } from "node:fs";
import { importMarkdown } from "./tools/md-import/src/import.ts";
const rd = (p: string) => readFileSync(p, "utf8");
const F = "packages/collaboration/src/fixtures/";
console.log("hello-paragraph:", importMarkdown("Hello world paragraph here.\n", "import/md") === rd(F + "hello-paragraph.base.json"));
console.log("hello-world:", importMarkdown("Hello world.\n", "import/md") === rd(F + "hello-world.base.json"));
EOF
node --import tsx /tmp/row77-byte-neutral.ts
```

Expected: **both `true`**. If either is `false`, STOP — the swap is not byte-neutral and the whole
slice's premise is wrong. Report; change nothing.

- [ ] **Step 2: Swap the butler consumer**

In `tools/butler/test/branch-routing.test.ts`:

Line 3 — add `readFileSync`:

```ts
import { mkdirSync, writeFileSync, existsSync, rmSync, readFileSync } from "node:fs";
```

Line 32 — **delete** this line entirely:

```ts
const { importMarkdown } = await import("../../md-import/src/import.ts");
```

Line 38 — replace the seed with a fixture read. The butler declares no npm dependencies (gated by
`seat-grammar.test.ts:103`, `assert.equal(pkg["dependencies"], undefined)`), so this must be a
relative path, never a bare `@zettel/collaboration` specifier:

```ts
// The frozen corpus fixture this seed used to regenerate: byte-for-byte the output of
// importMarkdown("Hello world paragraph here.\n", "import/md"), verified before tools/md-import
// was deleted (row 77). A relative read, not a bare specifier — this package declares no
// dependencies and seat-grammar.test.ts gates that.
const SEED_BASE_JSON = readFileSync(
  join(import.meta.dirname, "../../../packages/collaboration/src/fixtures/hello-paragraph.base.json"),
  "utf8",
);
```

- [ ] **Step 3: Run the butler suite**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/collapse-md-import/tools/butler
node --test test/*.test.ts 2>&1 | tail -8
```

Expected: **160 passed, 0 failed** — identical to the baseline. Any change in the count means the
swap was not byte-neutral; STOP and report.

- [ ] **Step 4: Swap the newsprint consumer**

In `tools/newsprint/web/reply-doc.test.ts`, delete line 6 (`import { importMarkdown } from "../../md-import/src/import.ts";`)
and add, following the fixture-read pattern this suite already uses (`specimen.test.ts:26`):

```ts
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// The frozen corpus fixture: byte-for-byte importMarkdown("Hello world.\n", "import/md"),
// verified before tools/md-import was deleted (row 77). Read rather than imported with a JSON
// attribute — this is data, not a module (same reasoning as specimen.test.ts).
const HELLO_WORLD_BASE = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../../../packages/collaboration/src/fixtures/hello-world.base.json"),
  "utf8",
);
```

Line 45 becomes:

```ts
  const client = new Client("writer", HELLO_WORLD_BASE, []);
```

- [ ] **Step 5: Run the newsprint test**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/collapse-md-import
./node_modules/.bin/vitest run tools/newsprint/web/reply-doc.test.ts
```

Expected: green, with the same test count as before the edit.

- [ ] **Step 6: Prove zero callers remain**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/collapse-md-import
grep -rn "md-import" --include="*.ts" --include="*.tsx" --include="*.mjs" --include="*.js" packages/ tools/ scripts/ | grep -v "^tools/md-import/"
```

Expected: **no output.** Any hit is a caller the survey missed — stop and report it.

- [ ] **Step 7: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/collapse-md-import
git add tools/butler/test/branch-routing.test.ts tools/newsprint/web/reply-doc.test.ts
git commit -m "test: the last two importMarkdown callers read the frozen corpus instead (row 77)"
```

---

### Task 3: The deletion — `tools/md-import` dies by name

**Files:**
- Delete (`git rm -r`): `tools/md-import/` — `package.json`, `README.md`, `src/canonical-json.ts` (52 lines, the line-for-line twin of `packages/model/src/canonical-json.ts` down to the error strings), `src/import.ts` (152 lines, carrying the duplicate `LEAF_TARGET = 64` at `:43`), `src/index.ts` (55 lines, the CLI shell — zero invokers), `tsconfig.json`, `test/import.test.ts`, `test/crossval/cross-validate.test.ts`
- Modify: `docs/decisions/016-island-liveness-registers.md:47`
- Untouched, by name and on purpose: `pnpm-lock.yaml` (see Step 4); `docs/collab-proto-report.md`, `docs/blockquote-serialization-finding.md`, `docs/comments-v2-design.md`, `docs/decisions/019-retirement-by-name.md:27` and every `docs/superpowers/plans/*` naming md-import — those are historical evidence and receipts, and the board's own doctrine keeps their original paths and measurements; `tsconfig.json` and `scripts/typecheck-all.mjs` (neither ever referenced this package — verified: the root's 14 references are `packages/*` plus `tools/newsprint`)

**Per-test disposition of the 16 tests (the row's explicit requirement).** Ported to
`packages/collaboration/src/corpus.test.ts` in Task 1, widened from 2 fixtures to 8:

| md-import test | Disposition |
|---|---|
| crossval `serialize(deserialize(out)) === out` ×2 | **PORTED** — now per-fixture over all 8 |
| `output is a canonical fixpoint of the stringifier` | **PORTED** — now per-fixture over all 8, using the model's stringifier |
| `markOps are sorted by id (agent then counter)` | **PORTED** — now per-fixture over all 8, with the anti-vacuous guard the original lacked |
| `the real first-principles.md corpus imports to a valid v1 body` | **PORTED** — asserts about the frozen bytes |
| `rich.md: nested list … link carries its href` | **PORTED** — asserts about the frozen bytes |
| crossval `our canonicalJson is byte-identical to the model's` ×2 | **DIES** — there is one stringifier now; the assertion has no subject |
| `canonicalJson rejects NaN/Infinity and non-plain values` | **DIES as a duplicate** — heir: `packages/model/src/canonical-json.test.ts:19`, which covers `NaN`, `Infinity`, `undefined`, `new Date()` and `{a: undefined}` against the surviving implementation |
| `headings + paragraph + a bold span produce the exact runs and mark op` | **DIES with its subject** — the importer's behaviour on a tiny input |
| `counter space is shared: mark-op ids continue after every position id` | **DIES with its subject** |
| `rich.md imports byte-for-byte to the golden canonical JSON` | **DIES with its subject** — the golden itself survives as `corpus("rich")` |
| `import is deterministic` | **DIES with its subject** |
| `empty input yields an empty canonical body` | **DIES with its subject** |
| `--agent id flows into every minted id` | **DIES with its subject** |
| `an empty agent id is rejected (no silent fallback)` | **DIES with its subject** |

- [ ] **Step 1: Delete the package**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/collapse-md-import
git rm -r tools/md-import
ls tools/                      # md-import must be absent
```

- [ ] **Step 2: Re-point ADR 016 at the maintained heir**

`docs/decisions/016-island-liveness-registers.md:47` currently reads:

```
characterization; the real ones live in the collab md-import golden corpus.
```

It is a live pointer to a location that no longer exists. Replace with:

```
characterization; the real ones live in the frozen corpus at
`packages/collaboration/src/fixtures/` (read via `corpus()`, gated by `corpus.test.ts` — the
golden corpus formerly held under `tools/md-import`, retired by name in row 77).
```

Verify the anchor moved and nothing else did:

```bash
grep -n "md-import" docs/decisions/016-island-liveness-registers.md   # expect: no output
grep -n "frozen corpus" docs/decisions/016-island-liveness-registers.md
```

- [ ] **Step 3: Run every suite the deletion could touch**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/collapse-md-import
./node_modules/.bin/vitest run 2>&1 | tail -6
```

Expected: **364 files passed / 1 skipped; 2869 tests passed / 6 skipped** — baseline 2842 plus
Task 1's 27, and one more test file. The reachability gate
(`scripts/test-files-are-reachable.test.ts`) must be among the green: md-import's two test files
are gone along with the package.json globs that reached them, and `corpus.test.ts` is reached by
vitest's `packages/*/src/**/*.test.ts` include.

```bash
# NOTE: `cd X && cmd` silently runs NOTHING in this repo's shell — the nvm-wrapped `cd`
# exits 1 without a .nvmrc, so the && chain never fires and you read a false green. Use `;`.
(cd tools/butler; node --test test/*.test.ts 2>&1 | tail -8)   # expect 160 passed
```

- [ ] **Step 4: Leave `pnpm-lock.yaml` alone, deliberately**

`pnpm-lock.yaml:253` holds the `tools/md-import` workspace importer entry. **Do not hand-edit it
and do not run `pnpm install`** — `pnpm` in a worktree tries to delete `node_modules`, and the
primary's dep state already wants an interactive install that only Julian can run. Julian already
owes one from row 76's `@zettel/collaboration` relink; this adds nothing new to that debt. Name it
in the receipt (Task 4) so it is a stated hand-off, not a silence.

- [ ] **Step 5: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/collapse-md-import
git add -u tools/md-import docs/decisions/016-island-liveness-registers.md
git commit -m "retire: tools/md-import — the second canonical-JSON stringifier and the second LEAF_TARGET die with it (row 77)"
```

---

### Task 4: Whole-branch verification, the board receipt, and two corrections

**Files:**
- Modify: `docs/task-board.md` — row 77's Landed cell (the receipt), row 64's stale Landed cell, and one new row
- No code changes

- [ ] **Step 1: Read the branch as one diff**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/collapse-md-import
git diff main...HEAD --stat
git diff main...HEAD
```

Check, specifically: no fixture byte changed except by rename; no `pnpm-lock.yaml` edit; no
`site/` path touched; no untracked `*.zettel` directory staged; the three `.md`/`.json` moves show
as renames.

- [ ] **Step 2: Full verification, all four runners**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/collapse-md-import
realpath node_modules/@zettel/model     # must resolve INSIDE this worktree or the primary's packages/model; green from the wrong tree is not green
./node_modules/.bin/vitest run 2>&1 | tail -6
(cd tools/butler; node --test test/*.test.ts 2>&1 | tail -8)
(cd tools/zettel-cli; npm test 2>&1 | tail -8)
npx tsc -b 2>&1 | tail -5
node scripts/typecheck-all.mjs 2>&1 | tail -10
```

Expected: vitest **2869 passed / 6 skipped**; butler **160**; zettel-cli **1075**; `tsc -b` clean;
`typecheck:all` unchanged from its pre-slice count (md-import was never in either project graph,
so this slice must not move that number at all — if it does, something else changed).

- [ ] **Step 3: File the new board row — the reachability gate reads globs, not exit codes**

Append to `docs/task-board.md` as row **86**:

> | 86 | **`test-files-are-reachable` proves a file is NAMED by a runner, never that the runner works.** *(Found 2026-08-28 during row 77's execution, in the package being retired.)* `tools/md-import`'s declared `test:zero-dep` script (`node --test test/*.test.ts`) had been RED on `main` with `ERR_MODULE_NOT_FOUND: packages/model/src/ids.js` — the package gained `@zettel/markdown` as a dependency and the model's `.js` specifiers need `tsx`, so only `test:model` ever ran. The reachability gate counted both files as reached, because it expands a script's glob against the filesystem and never runs the command. Sixteen tests read as covered; four executed. That package is now deleted, so this row is about the CLASS, not the corpse: any package whose test script is broken presents as fully reached. Shape of a fix: the gate (or a sibling) asserts each declared test command exits 0, or at minimum that its runner resolves its own imports. Cost is the whole point — a gate that only reads configuration cannot see a command that does not run. | 77 | `scripts/test-files-are-reachable.test.ts` · row 66's disease, fourth outbreak | — | **OPEN — unclaimed.** |

- [ ] **Step 4: Correct row 64's stale cell**

Row 64 (structured writes slice two) reads `**OPEN — unclaimed.**` but that slice merged to local
`main` as `449c5bdd` on 2026-08-20 (CLI 0.36.3). Replace its Landed cell with:

> **DONE — merged to local `main` as `449c5bdd`** (branch `cc/structured-writes-slice-two-spec`, shipped as `zettel` 0.36.3). Twelve verbs migrated onto the canonical builders, characterized at the merge base; a THIRD accounted normalization (`selfPaths` — receipts embed `cliInvocation()` paths) was forced by cross-checkout replay. The cell said OPEN for eight days; corrected 2026-08-28 by row 77's session.

- [ ] **Step 5: Write row 77's landing receipt**

Replace row 77's Landed cell with:

> **DONE — merged to local `main` as `<MERGE SHA>`.** What died: `tools/md-import` entire — the CLI shell (`src/index.ts`, `bin`, `start`; zero invokers), the Builder (`src/import.ts`, 152 lines) carrying the repo's only second executable copy of the model's private `LEAF_TARGET = 64`, and `src/canonical-json.ts`, a line-for-line twin of `packages/model/src/canonical-json.ts` down to its error strings. Why it was redundant: the survey (`docs/superpowers/audits/2026-08-28-md-import-collapse-survey.md`) found two consumers, both with byte-identical frozen twins, and no external byte contract; the row's "move useful behavior behind the maintained modules" clause discharged as a no-op, since `@zettel/markdown` is what the importer already consumed and its extra grammar (h4–h6, unbounded nesting, the superseded `list{ordered:true}` layout) is deliberately out of M2.5 scope. Where every surviving gate moved: the corpus is `packages/collaboration/src/fixtures/` (eight `*.base.json`, `rich` newly vendored, plus `first-principles.md`/`rich.md` as provenance read by nothing), read by `corpus()`, gated by the new `packages/collaboration/src/corpus.test.ts` — **27 tests**, the crossval round-trip and canonical-fixpoint properties widened from 2 fixtures to 8, with the anti-vacuous guard the original lacked. Two gates died with subjects rather than moving: the two-stringifiers-agree pair (one stringifier now) and the canonical-JSON rejection test (duplicate; heir `packages/model/src/canonical-json.test.ts:19`, all five cases). Seven more died with the importer's behaviour, enumerated in the plan's disposition table. **Nothing was regenerated**: every byte moved by `git mv`, byte-neutrality of both consumer swaps proved in-worktree before the swap. Gate proven red first: two mutations (whitespace after `{`; markOp counter 97→100), each anchor asserted before substitution and after. Verification: vitest **2869 pass / 6 skip** (baseline 2842 + 27), butler **160**, zettel-cli **1075**, `tsc -b` clean, `typecheck:all` unmoved. Findings filed warm: row 86 (the reachability gate reads globs, never exit codes — found because this package's own `test:zero-dep` had been red on `main`). **Owed to Julian:** one interactive `pnpm install` — `pnpm-lock.yaml` still holds the `tools/md-import` importer entry, deliberately un-hand-edited, on top of the same debt from row 76.

- [ ] **Step 6: Commit the board, then merge**

The board row lands on `main` in its own commit, never mixed with code.

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/collapse-md-import
git add docs/task-board.md docs/superpowers/plans/2026-08-28-collapse-md-import.md
git commit -m "docs(board): row 77 landed — md-import retirement receipt; row 86 filed; row 64 corrected"

cd /Users/juliankrispel/projects/zettel
git merge --no-ff cc/collapse-md-import -m "Merge cc/collapse-md-import: tools/md-import retires; the corpus survives frozen under a widened ADR-015 gate (row 77)"
```

Then fill `<MERGE SHA>` into the receipt and amend the board commit, and confirm the primary is
left on `main`. **Do not push** — pushing is Julian-gated.

- [ ] **Step 7: Verify in the primary AFTER the merge**

A branch worktree can be green on state the repository cannot carry.

```bash
cd /Users/juliankrispel/projects/zettel
ls tools/                                          # md-import absent
ls packages/collaboration/src/fixtures/            # 8 base.json + 2 md
./node_modules/.bin/vitest run 2>&1 | tail -6      # 2869 passed / 6 skipped
```

---

## Self-review (performed at plan time)

**Spec coverage.** Row 77's acceptance has five clauses. *Corpus and cross-validation coverage
survive under maintained modules* → Task 1 (`corpus.test.ts` in `packages/collaboration`, gated by
vitest, asserting against the real `@zettel/model`). *Every fixture remains byte-identical* →
Task 1 Step 1 (`git mv` + rename proof), Task 2 Step 1 (in-worktree byte-neutrality proof), and
the Global Constraints' four measured receipts. *No second canonical-JSON or `LEAF_TARGET`
implementation remains* → Task 3 Step 1 deletes both; Task 2 Step 6's grep proves zero references.
*The obsolete seed/demo path is gone* → the CLI shell (`src/index.ts`, `bin`, `start`) dies in
Task 3. *The landing receipt names what died, why it was redundant, and where every surviving gate
moved* → Task 4 Step 5, plus Task 3's per-test disposition table. The row's "stop and narrow if a
real external consumer or intentionally distinct byte contract appears" escape is discharged by
the survey and re-armed as the STOP in Task 2 Step 1.

**Placeholders.** One deliberate: `<MERGE SHA>` in the receipt, which cannot exist before the
merge and is filled in Task 4 Step 6. No TBDs, no "add error handling", no "similar to Task N";
every code step carries its actual content.

**Type consistency.** `corpus(name: string): string` is used identically in Task 1's gate and by
the eleven existing kernel tests. The fixture basename `rich` (from `rich.base.json`) is what
`corpus("rich")` and the `names` walk both produce. `SEED_BASE_JSON` keeps its name and its
`string` type through Task 2, so none of its 33 use sites in `branch-routing.test.ts` change.
`HELLO_WORLD_BASE` is new and used once. The gate's local `Body`/`MarkOp` interfaces are declared
in the one file that uses them and satisfy `noUncheckedIndexedAccess` via the `!` assertions at
each indexed read.
