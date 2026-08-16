# Structured Writes v2, Slice One — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a write door that is not markdown — `append --blocks` (flat blocks with explicit parents, able to name a block that already exists) and `revise --batch` (N surgical edits, one attributed act) — plus `meta.door` provenance on every write path in the system.

**Architecture:** Both new doors are *syntax conversion only*. They terminate in one canonical validator that reads the record's own vocabulary tables (`CONTAINMENT`, `APPEND_ALLOWED_MARKS`) and owns every refusal, so a door cannot learn one rule while another learns a different one. This is the shape the reply door already proved (`parseMarkdownToParas` "deliberately does NOT validate or refuse", `tools/collab-proto/src/client-core.ts:333`). Provenance is a separate additive concern: a `meta.door` field stamped at each posting site, counted by `zettel stat`.

**Tech Stack:** TypeScript, Node ≥22.18 native type-stripping via `tsx`. Tests are `node:test` + `node:assert/strict`. No test framework in `tools/zettel-cli` — **`vitest` collects zero files there and exits 0.**

**Spec:** [`docs/superpowers/specs/2026-08-15-structured-writes-v2-design.md`](../specs/2026-08-15-structured-writes-v2-design.md) (`bfdd738`). Read § Gates before Task 4.

---

## Global Constraints

- **Branch/worktree:** `structured-writes-v2`, in `.worktrees/structured-writes-v2`. Never check out `main` here.
- **Run tests from the repo root.** `node --import tsx --test tools/zettel-cli/test/<file>.test.ts` — verified working (20/20 on `args.test.ts`). Do **not** write `cd tools/zettel-cli && …`: the nvm-wrapped `cd` exits non-zero without a `.nvmrc` and the `&&` chain silently runs nothing.
- **Whole suite:** `node --import tsx --test tools/zettel-cli/test/*.test.ts`. **Take this baseline BEFORE task 1** and record pass/fail counts in the branch notes; compare against the merge base, not against a memory of green.
- **Never `git add -A` or `git add .`.** Stage explicit paths. Record files may appear from other live seats at any moment.
- **Refusals are whole-write.** Validation completes before the first id is allocated. In an append-only record a half-written refusal is permanent.
- **Cite tests by name, never by line.** A wrong name is detectable; a wrong line is not.
- **Help text lands with the flag that needs it** (owner ruling, 2026-08-15). A working flag that
  `--help` denies exists is wrong the moment it is committed, so every task adding surface updates
  `help.ts` in its own commit. **The version bump and `CHANGELOG.md` entry are deferred to Task 10**
  — one bump for the whole slice, because a version number names a RELEASE and 0.16→0.17→0.18
  inside one unmerged branch would be three numbers nobody can install. This departs from AGENTS.md's
  "same commit" wording deliberately and with the owner's ruling; do not ‘correct’ it back per task.
- **No apply-to-all flag, ever.** Two edits means two batch entries, never a wildcard.
- **Every task must name the gates it could break, not only the ones it adds.** Two cross-task
  regressions in this slice were invisible to the task's own tests AND its reviewer, because both
  looked only at the code the task touched. Task 4's convergence gate and Task 5's door stamp are
  each correct and jointly contradictory; nothing in either brief mentioned the other. Before
  committing, ask: *which existing gate asserts something my change makes deliberately untrue?*
  A gate broken that way is repaired by STRIP AND ASSERT — teach it the new distinction and assert
  the distinction positively — never by loosening the comparison until it passes.

---

## File structure

| file | responsibility |
|---|---|
| `tools/zettel-cli/src/structured-input.ts` | **new.** The one reader for `- \| PATH`, shared by `--blocks` and `--batch`. Nothing else. |
| `tools/zettel-cli/src/block-input.ts` | **new.** The block-format validator: labels, parents, kinds, spans. Pure; allocates nothing. |
| `tools/zettel-cli/src/batch-input.ts` | **new.** Batch entry parsing and shape validation. Pure. |
| `tools/zettel-cli/src/doc-io.ts` | **modify.** Gains `withTxnDoor`, beside `withTxnMessage`. |
| `tools/zettel-cli/src/append.ts` | **modify.** `--blocks` path; door stamp threaded as a parameter. |
| `tools/zettel-cli/src/index.ts` | **modify.** `cmdBatchRevise`; door stamps at each `writeTxn` site; `stat`'s `doors`. |
| `tools/zettel-cli/src/args.ts` | **modify.** `blocks` and `batch` in `CLI_OPTIONS.value`. |
| `tools/zettel-cli/src/help.ts` | **modify.** Prose + Examples for both flags. |
| `tools/collab-proto/src/client-core.ts` | **modify.** `appendBlocks` over the same `buildAppendOps`. |
| `tools/newsprint/web/commit-scheduler.ts` | **modify.** `editor/commit`, `editor/dispatch`. |
| `tools/newsprint/web/writes.ts` | **modify.** `editor/<verb>` per writer verb. |

Tests are one file per task deliverable, named for the behaviour, in `tools/zettel-cli/test/`.

---

## A finding this plan carries, for the reviewer's attention

**The spec's per-verb table under-enumerates the browser.** It has 13 CLI rows and *one* row for "editor (browser)". The browser actually has ~10 write paths: two in the commit scheduler (coalesced `edit` bursts; immediate `dispatch`/`undo`/`redo`) and eight verbs in `createWriter` (`comment`, `replyBlocks`, `resolve`, `reopen`, `image`, `react`, `retractReply`, `editReplyBlocks` — `tools/newsprint/web/writes.ts:99`). By the spec's own rule — *fine grain where the mechanism distinguishes*, and *a blank cell must never mean nobody enumerated this path* — those are eight distinguishable paths, not one. Task 6 stamps them `editor/<verb>`, which also makes the count directly comparable across surfaces: `comment` vs `editor/comment` answers "how many comments come from the browser rather than the CLI", which is the denominator question the provenance exists for.

---

## Task 1: The one reader for `- | PATH`

**Files:**
- Create: `tools/zettel-cli/src/structured-input.ts`
- Test: `tools/zettel-cli/test/structured-input.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `readStructuredInput(value: string, flag: string): string` — returns raw text; throws on a JSON-looking value or an unreadable path. `flag` is the flag's name without dashes (`"blocks"`, `"batch"`), used in the refusal.

- [ ] **Step 1: Write the failing test**

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readStructuredInput } from "../src/structured-input.ts";

test("a JSON-looking value refuses and names both spellings", () => {
  for (const value of ['[{"kind":"paragraph"}]', '{"kind":"paragraph"}', '  [1]']) {
    assert.throws(
      () => readStructuredInput(value, "blocks"),
      (err: Error) => {
        assert.match(err.message, /--blocks takes '-' \(stdin\) or a file path/);
        assert.match(err.message, /not JSON on the command line/);
        assert.match(err.message, /Nothing was written\./);
        return true;
      },
    );
  }
});

test("a path is read from disk", () => {
  const dir = mkdtempSync(join(tmpdir(), "zettel-structured-input-"));
  try {
    const file = join(dir, "blocks.json");
    writeFileSync(file, '[{"kind":"paragraph","text":"hi"}]');
    assert.equal(readStructuredInput(file, "blocks"), '[{"kind":"paragraph","text":"hi"}]');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing path refuses naming the path and the flag", () => {
  assert.throws(
    () => readStructuredInput("/nope/missing.json", "batch"),
    /zettel: --batch could not read \/nope\/missing\.json/,
  );
});
```

- [ ] **Step 2: Run it, expect FAIL**

Run: `node --import tsx --test tools/zettel-cli/test/structured-input.test.ts`
Expected: FAIL — `Cannot find module '../src/structured-input.ts'`.

- [ ] **Step 3: Implement**

```ts
import { readFileSync } from "node:fs";

// THE ONE reader for every `- | PATH` flag. Two flags each hand-rolling "does this look like
// JSON on argv" would rebuild, at the flag layer, the duplication this slice exists to end.
// A value that starts `[` or `{` is a caller who pasted JSON where a path goes: refusing by
// NAME beats letting it become a not-found error about a filename nobody typed.
const looksLikeJson = (value: string): boolean => /^\s*[[{]/.test(value);

export const readStructuredInput = (value: string, flag: string): string => {
  if (looksLikeJson(value)) {
    throw new Error(
      `zettel: --${flag} takes '-' (stdin) or a file path, not JSON on the command line. ` +
      `Pipe it — '--${flag} -' — or write it to a file. Nothing was written.`,
    );
  }
  if (value === "-") {
    try {
      return readFileSync(0, "utf8");
    } catch {
      throw new Error(`zettel: --${flag} - could not read stdin. Nothing was written.`);
    }
  }
  try {
    return readFileSync(value, "utf8");
  } catch {
    throw new Error(`zettel: --${flag} could not read ${value}. Nothing was written.`);
  }
};
```

- [ ] **Step 4: Run it, expect PASS**

Run: `node --import tsx --test tools/zettel-cli/test/structured-input.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Mutation check.** Delete the `looksLikeJson` guard. Expected: the first test reds *specifically* — not the whole file. Restore.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/structured-input.ts tools/zettel-cli/test/structured-input.test.ts
git commit -m "cli: one reader for every '- | PATH' flag"
```

---

## Task 2: The block-format validator

**Files:**
- Create: `tools/zettel-cli/src/block-input.ts`
- Test: `tools/zettel-cli/test/block-input.test.ts`

**Interfaces:**
- Consumes: `CONTAINMENT`/`canContain` from `@zettel/projection`; `APPEND_ALLOWED_MARKS` from `tools/collab-proto/src/client-core.ts`.
- Produces:
  ```ts
  export interface InputBlock {
    readonly kind: string;          // record marker type; defaults to "paragraph"
    readonly text: string;
    readonly spans: readonly { type: string; from: number; to: number; value?: string }[];
    readonly id?: string;           // local label, this write only, never stored
    readonly parent?: string;       // earlier label, or a live BLOCK-HANDLE
    readonly checked?: boolean;
    readonly lang?: string;
  }
  export const parseBlocks: (json: string) => readonly InputBlock[];
  export const validateBlocks: (
    blocks: readonly InputBlock[],
    typeOfHandle: (handle: string) => string | null,   // null = not a live block
    placementParentType: string | null,
  ) => void;   // throws on the first violation; returns void on success
  ```

**Vocabulary is READ, never copied.** The legal `kind` set is derived from `CONTAINMENT` — every key plus every value, de-duplicated. A literal list here is the drift this task exists to prevent.

**Two owner rulings amend this task (pre-flight, 2026-08-15). They are binding.**

**Ruling A — `marginalia` is RESERVED, not writable.** The derived set is `blockquote, code, heading, heading-2, heading-3, list, list-item, marginalia, ordered-list, paragraph` (measured, not guessed). `marginalia` is the comments region the system mints for itself via `ensureMarginalia`; a second one at root is not something a person may author. So:

```ts
// Derivation answers "what may contain what". It cannot answer "what may a PERSON author",
// and marginalia is the case where those two questions have different answers.
const RESERVED_KINDS: ReadonlySet<string> = new Set(["marginalia"]);
const WRITABLE_KINDS: ReadonlySet<string> = new Set([...LEGAL_KINDS].filter((k) => !RESERVED_KINDS.has(k)));
```

plus a test that forces the classification, so a type added to `CONTAINMENT` later cannot drift in as authorable:

```ts
test("every derived kind is either writable or reserved, and nothing is both", () => {
  for (const kind of LEGAL_KINDS) {
    assert.equal(
      WRITABLE_KINDS.has(kind) !== RESERVED_KINDS.has(kind), true,
      `${kind} is neither writable nor reserved — classify it before it ships`,
    );
  }
});
test("marginalia refuses, naming it as a region the record mints for itself", () => {
  assert.throws(() => ok(parseBlocks('[{"kind":"marginalia","text":""}]')), /marginalia/);
});
```

**Ruling B — containment is checked for EVERY parent, including a live handle.** The original text took `isLiveHandle` and returned `null` for that branch, which the `parentType !== null` guard then silently skipped — so a `heading-2` parented to a live `list` handle would have been accepted and landed as invalid nesting for the projection to paper over with a shadow container. `typeOfHandle` returns the parent's actual marker type, and every parent kind reaches the same `canContain` check. There is no branch that skips containment. Add:

```ts
test("a live handle parent is containment-checked like any other parent", () => {
  const typeOf = (h: string) => (h === "1204.anVsaWFu" ? "list" : null);
  assert.throws(
    () => validateBlocks(parseBlocks('[{"kind":"heading-2","text":"x","parent":"1204.anVsaWFu"}]'), typeOf, null),
    /list cannot contain heading-2/,
  );
});
```

The `live` helper in the tests below therefore becomes `const live = (h: string) => (h === "1204.anVsaWFu" ? "list" : null);` — a function returning a TYPE, not a boolean.

- [ ] **Step 1: Write the failing test — labels, parents, kinds**

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBlocks, validateBlocks } from "../src/block-input.ts";

const live = (h: string) => (h === "1204.anVsaWFu" ? "list" : null);   // RULING B: returns a TYPE
const ok = (blocks: unknown) => validateBlocks(blocks as never, live, null);

test("a parent label defined earlier resolves", () => {
  ok(parseBlocks('[{"id":"a","kind":"list-item","text":"x"},{"text":"y","parent":"a"}]'));
});

test("a forward parent reference refuses, naming the label", () => {
  assert.throws(
    () => ok(parseBlocks('[{"text":"y","parent":"a"},{"id":"a","kind":"list-item","text":"x"}]')),
    /block 1 names parent 'a', which is not defined above it/,
  );
});

test("a refusal names a labelled block by label, not by index", () => {
  assert.throws(
    () => ok(parseBlocks('[{"id":"detail","kind":"nonsense","text":"x"}]')),
    /block 'detail' has unsupported kind 'nonsense'/,
  );
});

test("a containment violation speaks canContain's terms", () => {
  assert.throws(
    () => ok(parseBlocks('[{"id":"l","kind":"list","text":""},{"kind":"heading-2","text":"x","parent":"l"}]')),
    /list cannot contain heading-2/,
  );
});

test("a label shaped like a handle refuses", () => {
  assert.throws(
    () => ok(parseBlocks('[{"id":"9.anVsaWFu","kind":"paragraph","text":"x"}]')),
    /block 1 has label '9.anVsaWFu', which is shaped like a block handle/,
  );
});

test("a duplicate label refuses", () => {
  assert.throws(
    () => ok(parseBlocks('[{"id":"a","text":"x"},{"id":"a","text":"y"}]')),
    /block 2 reuses label 'a'/,
  );
});

test("a parent handle that is not live refuses", () => {
  assert.throws(
    () => ok(parseBlocks('[{"text":"x","parent":"9999.anVsaWFu"}]')),
    /block 1 names parent '9999.anVsaWFu', which is not a live block/,
  );
});

test("checked on a non-list-item, and lang on a non-code, each refuse", () => {
  assert.throws(() => ok(parseBlocks('[{"text":"x","checked":true}]')), /block 1 has 'checked'/);
  assert.throws(() => ok(parseBlocks('[{"text":"x","lang":"ts"}]')), /block 1 has 'lang'/);
});

test("an out-of-range span and an unknown mark each refuse", () => {
  assert.throws(
    () => ok(parseBlocks('[{"text":"ab","spans":[{"type":"bold","from":0,"to":9}]}]')),
    /block 1 has an invalid 'bold' mark range/,
  );
  assert.throws(
    () => ok(parseBlocks('[{"text":"ab","spans":[{"type":"sparkle","from":0,"to":1}]}]')),
    /block 1 has unsupported mark 'sparkle'/,
  );
});

test("a link without a destination refuses", () => {
  assert.throws(
    () => ok(parseBlocks('[{"text":"ab","spans":[{"type":"link","from":0,"to":1}]}]')),
    /block 1 has a link without a destination/,
  );
});

test("malformed JSON refuses as a schema error, not a parser guess", () => {
  assert.throws(() => parseBlocks("not json"), /--blocks: could not parse JSON/);
  assert.throws(() => parseBlocks('{"kind":"paragraph"}'), /--blocks: expected a JSON array of blocks/);
});

test("the legal kind set is derived from CONTAINMENT, not hand-kept", async () => {
  const { CONTAINMENT } = await import("@zettel/projection");
  const derived = new Set([...Object.keys(CONTAINMENT), ...Object.values(CONTAINMENT).flat()]);
  derived.delete("root");
  for (const kind of derived) {
    ok(parseBlocks(JSON.stringify([{ kind, text: "x", ...(kind === "list-item" ? { parent: "1204.anVsaWFu" } : {}) }])));
  }
});
```

- [ ] **Step 2: Run it, expect FAIL** — module not found.

- [ ] **Step 3: Implement `block-input.ts`**

```ts
import { CONTAINMENT, canContain } from "@zettel/projection";
import { parsePositionId } from "@zettel/model";
import { APPEND_ALLOWED_MARKS } from "../../collab-proto/src/client-core.ts";

export interface InputBlock {
  readonly kind: string;
  readonly text: string;
  readonly spans: readonly { type: string; from: number; to: number; value?: string }[];
  readonly id?: string;
  readonly parent?: string;
  readonly checked?: boolean;
  readonly lang?: string;
}

// DERIVED, never copied. A literal list here would drift from the record's own containment
// table the first time that table gained a type, and the drift would be invisible until the
// day the two spellings disagreed about a document that already existed.
const LEGAL_KINDS: ReadonlySet<string> = new Set(
  [...Object.keys(CONTAINMENT), ...Object.values(CONTAINMENT).flat()].filter((k) => k !== "root"),
);

// A handle is `${counter}.${base64url(agent)}` (ADR 014 / serializePositionId), e.g.
// `1204.anVsaWFu` -- NOT `<seat>:<counter>`. Read through the model's own parser rather than
// restated as a second regex, so this can never drift from what `read --handles --json` actually
// prints. A label that parses as a position id is refused rather than resolved by precedence:
// one namespace, no shadowing, nothing to remember.
const isHandleShaped = (token: string): boolean => {
  try { parsePositionId(token); return true; } catch { return false; }
};

export const parseBlocks = (json: string): readonly InputBlock[] => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    throw new Error(`zettel append --blocks: could not parse JSON — ${(err as Error).message}. Nothing was written.`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error("zettel append --blocks: expected a JSON array of blocks. Nothing was written.");
  }
  return parsed.map((raw) => {
    const o = (raw ?? {}) as Record<string, unknown>;
    return {
      kind: typeof o["kind"] === "string" ? o["kind"] : "paragraph",
      text: typeof o["text"] === "string" ? o["text"] : "",
      spans: Array.isArray(o["spans"]) ? (o["spans"] as InputBlock["spans"]) : [],
      ...(typeof o["id"] === "string" ? { id: o["id"] } : {}),
      ...(typeof o["parent"] === "string" ? { parent: o["parent"] } : {}),
      ...(typeof o["checked"] === "boolean" ? { checked: o["checked"] } : {}),
      ...(typeof o["lang"] === "string" ? { lang: o["lang"] } : {}),
    };
  });
};

export const validateBlocks = (
  blocks: readonly InputBlock[],
  typeOfHandle: (handle: string) => string | null,   // RULING B: the TYPE, not just liveness
  placementParentType: string | null,
): void => {
  if (blocks.length === 0) {
    throw new Error("zettel append --blocks: no blocks. Nothing was written.");
  }
  // label -> kind, for blocks seen SO FAR. Built as we go, which is what makes a forward
  // reference structurally impossible rather than merely detected.
  const seen = new Map<string, string>();

  blocks.forEach((block, index) => {
    const name = block.id === undefined ? `block ${index + 1}` : `block '${block.id}'`;
    const fail = (msg: string): never => {
      throw new Error(`zettel append --blocks: ${msg}. Nothing was written.`);
    };

    if (RESERVED_KINDS.has(block.kind)) {
      fail(`${name} has kind '${block.kind}', a region this record mints for itself and no writer may author`);
    }
    if (!WRITABLE_KINDS.has(block.kind)) {
      fail(`${name} has unsupported kind '${block.kind}'. Legal kinds: ${[...WRITABLE_KINDS].sort().join(", ")}`);
    }
    if (block.id !== undefined) {
      if (isHandleShaped(block.id)) {
        fail(`block ${index + 1} has label '${block.id}', which is shaped like a block handle`);
      }
      if (seen.has(block.id)) fail(`block ${index + 1} reuses label '${block.id}'`);
    }

    const parentType = ((): string | null => {
      if (block.parent === undefined) return placementParentType;
      const local = seen.get(block.parent);
      if (local !== undefined) return local;
      if (isHandleShaped(block.parent)) {
        // RULING B: the handle's ACTUAL type, so it reaches the same canContain check every
        // other parent reaches. Returning null here would skip containment for exactly the
        // parent kind that points at a block this write did not create -- the one case where
        // the writer has the least idea what it is parenting into.
        const type = typeOfHandle(block.parent);
        if (type === null) {
          fail(`${name} names parent '${block.parent}', which is not a live block in this record`);
        }
        return type;
      }
      return fail(`${name} names parent '${block.parent}', which is not defined above it`);
    })();

    if (parentType !== null && !canContain(parentType, block.kind)) {
      fail(`${parentType} cannot contain ${block.kind}, so ${name} is not a valid child`);
    }

    if (block.checked !== undefined && block.kind !== "list-item") {
      fail(`${name} has 'checked', which only a list-item may carry`);
    }
    if (block.lang !== undefined && block.kind !== "code") {
      fail(`${name} has 'lang', which only a code block may carry`);
    }

    for (const span of block.spans) {
      if (!APPEND_ALLOWED_MARKS.has(span.type as never)) {
        fail(`${name} has unsupported mark '${span.type}'. Legal marks: ${[...APPEND_ALLOWED_MARKS].sort().join(", ")}`);
      }
      if (!Number.isInteger(span.from) || !Number.isInteger(span.to)
        || span.from < 0 || span.to <= span.from || span.to > block.text.length) {
        fail(`${name} has an invalid '${span.type}' mark range`);
      }
      if (span.type === "link" && (typeof span.value !== "string" || span.value.length === 0)) {
        fail(`${name} has a link without a destination`);
      }
    }

    if (block.id !== undefined) seen.set(block.id, block.kind);
  });
};
```

- [ ] **Step 4: Run it, expect PASS** — 11 tests.

- [ ] **Step 5: Mutation check, one per property.** Each mutation must red the *named* test and no other:
  - Replace `LEGAL_KINDS` with a literal `new Set(["paragraph"])` → *"the legal kind set is derived from CONTAINMENT"* reds.
  - Move `seen.set(...)` to the top of the loop body → *"a forward parent reference refuses"* reds.
  - Drop the `isHandleShaped` label check → *"a label shaped like a handle refuses"* reds.

  A mutation that reds *nothing* means the property is untested; a mutation that reds *everything* means the tests are coupled. Both are findings.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/block-input.ts tools/zettel-cli/test/block-input.test.ts
git commit -m "cli: the block format validator, reading the record's own vocabulary"
```

---

## Task 3: `append --blocks`, end to end

**Files:**
- Modify: `tools/collab-proto/src/client-core.ts` (add `appendBlocks`)
- Modify: `tools/zettel-cli/src/append.ts`, `tools/zettel-cli/src/args.ts`, `tools/zettel-cli/src/index.ts`
- Test: `tools/zettel-cli/test/append-blocks.test.ts`

**Interfaces:**
- Consumes: `readStructuredInput` (Task 1); `parseBlocks`, `validateBlocks` (Task 2).
- Produces: `Client.appendBlocks(blocks, at, parent, time): TxnFile`, and `AppendOptions.blocks?: string | null`.

**The parse-order constraint, which is not optional:** `TEXT_AFTER.append = 2` (`args.ts:243`), so every argument after `<dir>` is free text. **`--blocks` must precede `<dir>`**, exactly as v1's structured revise options do. A `--blocks` appearing after `<dir>` becomes prose; the refusal must say so and show the reordering, mirroring revise's existing treatment.

- [ ] **Step 1: Write the failing test — the founding defect**

```ts
test("a new item joins an EXISTING ordered list rather than starting a second one", () => {
  const dir = init();
  try {
    cli(dir, ["append", dir, "1. first\n2. second"]);
    const handles = cli(dir, ["read", dir, "--handles", "--json"]).toString().trim().split("\n").map((l) => JSON.parse(l));
    const list = handles.find((h) => h.blockType === "ordered-list");
    assert.ok(list, "the markdown append minted an ordered-list container");

    cli(dir, ["append", "--blocks", "-", dir], {
      input: JSON.stringify([{ kind: "list-item", text: "third", parent: list.handle }]),
    });

    const after = cli(dir, ["read", dir, "--handles", "--json"]).toString().trim().split("\n").map((l) => JSON.parse(l));
    // ONE container, three items -- the defect was six containers each restarting at 1.
    assert.equal(after.filter((h) => h.blockType === "ordered-list").length, 1);
    assert.equal(after.filter((h) => h.blockType === "list-item").length, 3);
    assert.match(cli(dir, ["read", dir]).toString(), /3\.\s+third/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a block parents to a label defined earlier in the same write", () => {
  const dir = init();
  try {
    cli(dir, ["append", "--blocks", "-", dir], {
      input: JSON.stringify([
        { id: "l", kind: "list", text: "" },
        { kind: "list-item", text: "the point", parent: "l" },
        { kind: "paragraph", text: "elaboration", parent: "l" },
      ]),
    });
    const rows = cli(dir, ["read", dir, "--handles", "--json"]).toString().trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(rows.filter((r) => r.blockType === "list").length, 1);
    assert.equal(rows.filter((r) => r.blockType === "list-item").length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--blocks and the markdown positional together refuse, naming which to drop", () => {
  const dir = init();
  try {
    assert.throws(
      () => cli(dir, ["append", "--blocks", "-", dir, "some prose"], { input: "[]" }),
      /--blocks and markdown text are two doors to one verb; pass one/,
    );
    assert.equal(txnCount(dir), 1, "nothing was written");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--blocks after <dir> is prose, and the refusal shows the reordering", () => {
  const dir = init();
  try {
    assert.throws(
      () => cli(dir, ["append", dir, "--blocks", "-"], { input: "[]" }),
      /--blocks must come before <dir>/,
    );
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a refused write leaves the txns directory byte-for-byte as it was", () => {
  const dir = init();
  try {
    const before = readdirSync(join(dir, "txns")).sort();
    assert.throws(() => cli(dir, ["append", "--blocks", "-", dir], { input: '[{"kind":"nonsense","text":"x"}]' }));
    assert.deepEqual(readdirSync(join(dir, "txns")).sort(), before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--blocks composes with --after: placement sets the offset, parent sets containment", () => {
  const dir = init();
  try {
    cli(dir, ["append", dir, "# One\n\nlast"]);
    const rows = cli(dir, ["read", dir, "--handles", "--json"]).toString().trim().split("\n").map((l) => JSON.parse(l));
    const heading = rows.find((r) => r.blockType === "heading");
    cli(dir, ["append", "--after", heading.handle, "--blocks", "-", dir], {
      input: JSON.stringify([{ kind: "paragraph", text: "inserted" }]),
    });
    const text = cli(dir, ["read", dir]).toString();
    assert.ok(text.indexOf("inserted") < text.indexOf("last"), "placed after the heading, before the tail");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
```

Test-file preamble (copied verbatim from `append.test.ts`'s pattern — the engineer should not invent one):

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const seat = (s: string) => ({ ...process.env, ZETTEL_AGENT: s });

const cli = (_dir: string, args: readonly string[], opts: { input?: string } = {}) =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    env: seat("julian"), stdio: "pipe", ...(opts.input === undefined ? {} : { input: opts.input }),
  });

const init = (): string => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-append-blocks-")), "record.zettel");
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "init", dir], { env: seat("julian"), stdio: "pipe" });
  return dir;
};
const txnCount = (dir: string): number => readdirSync(join(dir, "txns")).length;
```

- [ ] **Step 2: Run it, expect FAIL** — `--blocks` is not a known option, so `parseArgv` reports a usage error.

- [ ] **Step 3: Declare the options.** In `args.ts`, add `"blocks"` and `"batch"` to `CLI_OPTIONS.value` (line ~224). Nothing else in that file changes.

- [ ] **Step 4: Add `Client.appendBlocks`** in `client-core.ts`, beside `appendAt`. It shares `buildAppendOps` — the SAME builder markdown reaches — and differs only in how it obtains its block list and in resolving `parent` to a `PositionId`:

```ts
appendBlocks(
  blocks: readonly InputBlockSpec[],
  at: number | undefined,
  parent: PositionId | undefined,
  time?: number,
): TxnFile {
  return this.commit((doc, alloc) => ({
    txn: tx(
      { origin: "append", agent: this.agent },
      ...buildBlocksOps(doc, this.agent, alloc, blocks, {
        ...(at === undefined ? {} : { at }),
        ...(parent === undefined ? {} : { parent }),
      }).ops,
    ),
    extra: null,
  }), time).file;
}
```

`buildBlocksOps` is `buildAppendOps`'s sibling: same `emit` helper, same mark-spec accumulation, same single contiguous content run — it differs only in taking already-validated `InputBlock`s with resolved parents instead of `MdBlock[]`. **Factor `emit` and the mark accumulation out of `buildAppendOps` and have both call it**; two copies of the run-emitting loop is the duplication this slice exists to end.

- [ ] **Step 5: Wire the CLI.** In `append.ts`, `AppendOptions` gains `blocks?: string | null`. When present: read via `readStructuredInput`, `parseBlocks`, resolve the placement parent's type, `validateBlocks`, then `client.appendBlocks`. When both `blocks` and non-empty markdown are given, refuse before `readDir`. The receipt is `appendConfirmation`'s, unchanged — block handles are block handles whichever door minted them.

- [ ] **Step 6: Run the test file, expect PASS** — 6 tests.

- [ ] **Step 7: Mutation check.** Ignore `parent` in `buildBlocksOps` (always parent to the placement parent). Expected: *"a new item joins an EXISTING ordered list"* and *"a block parents to a label defined earlier"* both red; the refusal tests stay green. Restore.

- [ ] **Step 8: Run the whole CLI suite** — `node --import tsx --test tools/zettel-cli/test/*.test.ts`. Expected: the Global-Constraints baseline, plus this file's 6.

- [ ] **Step 9: Commit**

```bash
git add tools/zettel-cli/src/append.ts tools/zettel-cli/src/args.ts tools/zettel-cli/src/index.ts \
        tools/collab-proto/src/client-core.ts tools/zettel-cli/test/append-blocks.test.ts
git commit -m "cli: append --blocks, the door that can name a block that already exists"
```

---

## Task 4: The convergence gate

**Files:**
- Test: `tools/zettel-cli/test/doors-converge.test.ts`

**Interfaces:** consumes both doors from Task 3. Produces nothing.

**Never compare bytes.** Two invocations mint different counters by construction, so the transactions always differ in bytes; a gate written on byte-identity fails on day one for the correct reason and gets weakened by hand into whatever comparison happens to pass. Compare **readings after apply**, plus op lists normalized by id substitution.

- [ ] **Step 1: Write the gate**

```ts
// Normalize by substituting each minted PositionId for its ORDER OF FIRST APPEARANCE, so two
// runs that differ only in which counters they drew compare equal, while a difference in
// structure, text, parentage or order still differs.
const normalizeOps = (txnJson: string): string => {
  const seen = new Map<string, string>();
  return txnJson.replace(/"[^"\s:]+:\d+"/g, (raw) => {
    if (!seen.has(raw)) seen.set(raw, `"#${seen.size}"`);
    return seen.get(raw)!;
  });
};

const readingOf = (dir: string) =>
  cli(dir, ["read", dir, "--handles", "--json"]).toString().trim().split("\n").map((l) => {
    const { handle: _h, ...rest } = JSON.parse(l);   // handles carry the minted counter
    return rest;
  });

for (const [name, markdown, blocks] of CASES) {
  test(`both doors converge: ${name}`, () => {
    const a = init(), b = init();
    try {
      cli(a, ["append", a, markdown]);
      cli(b, ["append", "--blocks", "-", b], { input: JSON.stringify(blocks) });
      assert.deepEqual(readingOf(b), readingOf(a), "readings after apply must be identical");
      assert.equal(normalizeOps(lastTxn(b)), normalizeOps(lastTxn(a)), "ops modulo minted ids must be identical");
    } finally { rmSync(a, { recursive: true, force: true }); rmSync(b, { recursive: true, force: true }); }
  });
}
```

`CASES` covers the overlap both doors can express — the structured door is strictly more expressive, so convergence is asserted on the intersection, not on everything:

```ts
const CASES: readonly (readonly [string, string, unknown[]])[] = [
  ["a paragraph", "hello", [{ kind: "paragraph", text: "hello" }]],
  ["a heading", "## Two", [{ kind: "heading-2", text: "Two" }]],
  ["a blockquote", "> quoted", [{ kind: "blockquote", text: "quoted" }]],
  ["a fenced code block", "```ts\nconst x = 1;\n```", [{ kind: "code", text: "const x = 1;", lang: "ts" }]],
  ["a bullet list of two", "- one\n- two", [
    { id: "l", kind: "list", text: "" },
    { kind: "list-item", text: "one", parent: "l" },
    { kind: "list-item", text: "two", parent: "l" },
  ]],
  ["an ordered list of two", "1. one\n2. two", [
    { id: "l", kind: "ordered-list", text: "" },
    { kind: "list-item", text: "one", parent: "l" },
    { kind: "list-item", text: "two", parent: "l" },
  ]],
  ["inline bold", "a **b** c", [{ kind: "paragraph", text: "a b c", spans: [{ type: "bold", from: 2, to: 3 }] }]],
  ["a link", "see [here](http://x)", [
    { kind: "paragraph", text: "see here", spans: [{ type: "link", from: 4, to: 8, value: "http://x" }] },
  ]],
];
```

- [ ] **Step 2: Run it.** Some cases will fail on first run; each failure is a **real divergence between the doors**, not a test bug. Fix the door, not the fixture. If a case turns out to be genuinely inexpressible in one door, delete the case and say so in the commit message — do not weaken the comparison.

- [ ] **Step 3: Mutation check.** Make the blocks door emit a different parent for one block (e.g. parent list items to root). Expected: the two list cases red; the paragraph and heading cases stay green.

- [ ] **Step 4: Second mutation, on the gate itself.** Change `normalizeOps` to strip the ids entirely rather than number them by first appearance. Expected: the mutation in Step 3 now goes **undetected** by the ops assertion. This proves the gate's normalization is load-bearing rather than decorative. Restore.

- [ ] **Step 5: Commit**

```bash
git add tools/zettel-cli/test/doors-converge.test.ts
git commit -m "test(cli): the two doors converge, modulo minted ids"
```

---

## Task 5: `meta.door` on every CLI write path, and the counter

**Files:**
- Modify: `tools/zettel-cli/src/doc-io.ts`, `tools/zettel-cli/src/index.ts`, `tools/zettel-cli/src/append.ts`, `tools/zettel-cli/src/init.ts`
- Test: `tools/zettel-cli/test/door-provenance.test.ts`

**Interfaces:**
- Produces: `withTxnDoor(file: TxnFile, door: string): TxnFile`, mirroring `withTxnMessage`; and `stat`'s `doors: Record<string, number>`.

- [ ] **Step 1: Write the failing test**

```ts
test("every CLI write path stamps its door", () => {
  const dir = init();
  try {
    cli(dir, ["append", dir, "hello"]);
    cli(dir, ["append", "--blocks", "-", dir], { input: '[{"kind":"paragraph","text":"b"}]' });
    const rows = cli(dir, ["read", dir, "--handles", "--json"]).toString().trim().split("\n").map((l) => JSON.parse(l));
    cli(dir, ["comment", dir, rows[0].handle, "a note"]);

    const doors = readdirSync(join(dir, "txns"))
      .map((f) => JSON.parse(readFileSync(join(dir, "txns", f), "utf8")).meta.door);
    assert.ok(doors.includes("append/markdown"));
    assert.ok(doors.includes("append/blocks"));
    assert.ok(doors.includes("comment"));
    assert.ok(doors.includes("init"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the image door is not absorbed into append's", () => {
  // image reaches the record THROUGH cmdAppend; a door stamped inside cmdAppend would
  // label every image write append/markdown and the count would silently eat a door.
  const dir = init();
  try {
    const png = join(dirname(dir), "x.png");
    writeFileSync(png, Buffer.from("89504e470d0a1a0a", "hex"));
    cli(dir, ["image", dir, png, "alt text"]);
    const doors = readdirSync(join(dir, "txns"))
      .map((f) => JSON.parse(readFileSync(join(dir, "txns", f), "utf8")).meta.door);
    assert.ok(doors.includes("image"), `expected an image door, got ${JSON.stringify(doors)}`);
    assert.ok(!doors.includes("append/markdown"), "image must not be counted as a markdown append");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("stat counts doors, excludes derived origins, and reports pre-instrument separately", () => {
  const dir = init();
  try {
    cli(dir, ["append", dir, "hello"]);
    // A pre-instrument txn: a hand-written file with no `door` key at all.
    const [sample] = readdirSync(join(dir, "txns"));
    const env = JSON.parse(readFileSync(join(dir, "txns", sample), "utf8"));
    delete env.meta.door;
    env.meta.origin = "invert(append)";
    writeFileSync(join(dir, "txns", "julian.900-901.json"), JSON.stringify({ ...env, seq: 99, range: "900-901" }));

    const stat = JSON.parse(cli(dir, ["stat", dir]).toString());
    assert.equal(stat.doors["append/markdown"], 1);
    assert.ok(!("invert(append)" in stat.doors), "derived origins are not door writes");
    assert.equal(stat.doors["(pre-instrument)"], undefined, "an invert( txn is excluded, not counted as pre-instrument");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
```

- [ ] **Step 2: Run it, expect FAIL** — `meta.door` is undefined everywhere.

- [ ] **Step 3: Implement `withTxnDoor`** in `doc-io.ts`, beside `withTxnMessage`, spreading `...env.meta` in the same order:

```ts
// The DOOR is which surface wrote; `meta.origin` is which builder built. One fact per field,
// and additive: a txn with no `door` is PRE-INSTRUMENT, structurally, with no ambiguity for a
// count to inherit. Spreads `...env.meta` first so it composes with `withTxnMessage` in either
// order rather than clobbering whichever ran first.
export const withTxnDoor = (file: TxnFile, door: string): TxnFile => {
  const env = txnFromJson(file.json);
  return { name: file.name, json: txnToJson({ ...env, meta: { ...env.meta, door } }) };
};
```

- [ ] **Step 4: Stamp all 15 CLI sites.** Walk every `writeTxn` call (17 sites, 13 paths — re-derive them; the spec's line numbers are from `b6ae83f` and decay). **The door is a parameter of the call, never a constant read off the function it passes through** — `cmdImage` passes `"image"` into `cmdAppend`'s options beside the `placementDoor` it already threads.

- [ ] **Step 5: Add `doors` to `stat`.** In `cmdStat`, read each txn's `meta`, skip any whose `origin` begins `invert(` or `compose(`, and bucket by `meta.door ?? "(pre-instrument)"`.

- [ ] **Step 6: Run it, expect PASS** — 3 tests.

- [ ] **Step 7: Mutation check.** Stamp the door inside `cmdAppend` as a constant instead of taking it as a parameter. Expected: *"the image door is not absorbed into append's"* reds, and it is the ONLY one that reds. Restore.

- [ ] **Step 8: Commit**

```bash
git add tools/zettel-cli/src/doc-io.ts tools/zettel-cli/src/index.ts tools/zettel-cli/src/append.ts \
        tools/zettel-cli/src/init.ts tools/zettel-cli/test/door-provenance.test.ts
git commit -m "cli: every write path stamps its door, and stat counts them"
```

---

## Task 6: The browser stamps its doors

**Files:**
- Modify: `tools/newsprint/web/commit-scheduler.ts`, `tools/newsprint/web/writes.ts`
- Test: `tools/newsprint/web/door-provenance.test.ts`

**Interfaces:** consumes `withTxnDoor`'s shape (the browser posts `{name, json}` files, so it stamps the `Transaction`'s meta before `commitLocal`, not the file after).

**Ten paths, not one.** The scheduler distinguishes two (`meta.origin === "edit"` coalesced bursts vs. immediate `dispatch`/`undo`/`redo` — `commit-scheduler.ts:100`), and `createWriter` distinguishes eight verbs (`writes.ts:99`). Fine grain **only** where the mechanism distinguishes: these ten are ten code paths, so they are ten stamps. Do not invent an eleventh.

- [ ] **Step 1: Write the failing test** — for each of the ten paths, drive the seam and assert the posted file's `meta.door`:

```ts
test("a coalesced edit burst posts as editor/commit", () => { /* … scheduler.onCommit(editTxn) ×3, flush */ });
test("a dispatched gesture posts as editor/dispatch", () => { /* … onCommit(txn, {origin:"dispatch"}) */ });
test("each writer verb stamps editor/<verb>", () => {
  for (const verb of ["comment", "reply", "resolve", "reopen", "image", "react", "retractReply", "editReply"]) {
    assert.equal(doorOfLastPost(verb), `editor/${verb}`);
  }
});
```

- [ ] **Step 2: Run it, expect FAIL** — `meta.door` undefined.

- [ ] **Step 3: Implement.** In `flush()`, stamp the merged transaction's meta `door: "editor/commit"`; in the non-`edit` branch, `door: "editor/dispatch"`. In `createWriter`, each verb stamps its own before `postAndApply`.

- [ ] **Step 4: Run it, expect PASS.**

- [ ] **Step 5: Mutation check.** Stamp `editor` flatly in one place for all ten. Expected: the writer-verb test reds naming the verbs; the two scheduler tests red. Restore.

- [ ] **Step 6: Run the newsprint suite** — `npx vitest run tools/newsprint` (newsprint DOES use vitest; the CLI does not). Baseline: 75 files / 671 tests.

- [ ] **Step 7: Commit**

```bash
git add tools/newsprint/web/commit-scheduler.ts tools/newsprint/web/writes.ts tools/newsprint/web/door-provenance.test.ts
git commit -m "newsprint: the browser stamps the door it wrote through"
```

---

## Task 6b: An unstamped write becomes unconstructible

*(Added mid-slice, 2026-08-15, on the owner's ruling. Runs BEFORE Task 7, because Task 7 gates
`withTxnDoor`/`withTxnMessage` composition — the post-hoc stamping this task retires.)*

**Why this exists.** Three live write surfaces were found one at a time (newsprint, then
`collab-proto/web/main.ts`, then `seam-demo.ts`), each by a reviewer looking one layer wider than the
brief specified. Enumeration did not converge. The design's central claim — *no `door` field means
pre-instrument, full stop* — was false after each of the first two rounds, and nothing could have
shown it: a surface that does not stamp produces no failing assertion, only a slightly wrong number
that looks fine.

**The ruling:** make an unstamped write a **type error**, not a silent gap. `envelopeOf` takes a
required `door`, so a fourth surface cannot hide, now or later.

**Files:**
- Modify: `tools/collab-proto/src/txn-io.ts` (`envelopeOf` signature), `tools/collab-proto/src/client-core.ts`
- Modify: every caller that must now name a door — CLI, newsprint, collab-proto web surfaces
- Delete or reduce: the post-hoc stampers (`withTxnDoor`, newsprint's `withDoor`, `doors.ts`'s
  wrappers) wherever setting the door at birth makes them redundant

**Measured size, so nobody rediscovers it:** `envelopeOf` has exactly **2** non-test callers
(`seam-demo.ts`, `client-core.ts`), but `client-core.ts` has **21** `this.commit()` sites and 21
public `TxnFile` methods whose callers must each name a door, plus **38** references to the
post-hoc stampers.

- [ ] **Step 1 — Make `door` required at the envelope**, and run `tsc -b`. **The type errors are
  the work-list**, and they are the point of the task: every one is a write path that was not
  naming its door. Record the count before fixing any of them — that number is the honest answer
  to "how many surfaces were there really", and it is the only time it can be measured.
- [ ] **Step 2 — Thread the door to each site.** Prefer passing it where the verb is known; a
  default parameter anywhere reintroduces the silent gap this task exists to close.
- [ ] **Step 3 — Retire the post-hoc stampers** that are now redundant. Say in the report which
  survive and why.
- [ ] **Step 4 — Prove it is unconstructible.** Add a write path that omits its door and confirm
  `tsc` rejects it. A test cannot express this; the compiler is the gate.
- [ ] **Step 5 — Full suites** (controller runs them): CLI, collab-proto, newsprint.
- [ ] **Step 6 — Commit.** `feat: a write without a door does not compile`

---

## Task 7: Meta tolerance, so version skew stays boring

**Amended mid-slice (2026-08-15).** Task 6b deleted `web/doors.ts` and with it the only test asserting
that stamping a door is **additive** — collab-proto's count went 144→143 and no reviewer caught it until a
cardinality check did. That property now lives in `envelopeOf`'s `meta: {...txn.meta, door}`
(`tools/collab-proto/src/txn-io.ts:104`) and is verified only by reading. Task 7 must assert it, because
Task 7 is where meta composition lives. Three specific mutations must be caught:
- `meta: { door }` — drops `origin`/`agent`/`message` entirely
- `meta: { door, ...txn.meta }` — spread order reversed, so a STALE door wins over the fresh one
- mutating the input transaction's `meta` in place rather than building a new object

**Files:**
- Test: `tools/zettel-cli/test/meta-tolerance.test.ts`

The Nik collaboration runs over git with no protocol between machines, so an older binary reading a newer record is ordinary traffic. If any reader validated `meta`'s shape strictly, a `door`-stamped record would quarantine on the older binary and read as a broken merge.

- [ ] **Step 1: Write the gate**

```ts
test("an unknown meta key survives txnFromJson -> txnToJson -> loadDoc intact", () => {
  const file = someTxnFile();
  const stamped = withTxnDoor(file, "append/blocks");
  const round = txnToJson(txnFromJson(stamped.json));
  assert.equal(JSON.parse(round).meta.door, "append/blocks");
  assert.doesNotThrow(() => loadDoc(baseJson, [{ name: stamped.name, json: round }]));
});

test("door and message compose rather than clobber, in EITHER order", () => {
  const file = someTxnFile();
  for (const [a, b] of [["door", "message"], ["message", "door"]] as const) {
    const first = a === "door" ? withTxnDoor(file, "append/blocks") : withTxnMessage(file, "the intent");
    const both = b === "door" ? withTxnDoor(first, "append/blocks") : withTxnMessage(first, "the intent");
    const meta = JSON.parse(both.json).meta;
    assert.equal(meta.door, "append/blocks", `order ${a} then ${b} lost the door`);
    assert.equal(meta.message, "the intent", `order ${a} then ${b} lost the message`);
  }
});
```

- [ ] **Step 2: Run it, expect PASS immediately.** `txnFromJson` validates `meta` with one check — `o["meta"] === null || typeof o["meta"] !== "object"` — then passes the object through whole, and `withTxnMessage` already spreads `...env.meta` first. **A gate that passes on the first run is not yet proven**, so:

- [ ] **Step 3: Prove the gate can fail.** Change `withTxnDoor` to `meta: { door }` (dropping the spread). Expected: the second test reds naming the lost field. Restore. Then add a key whitelist to `txnFromJson`. Expected: the first test reds. Restore.

- [ ] **Step 4: Commit**

```bash
git add tools/zettel-cli/test/meta-tolerance.test.ts
git commit -m "test(cli): meta tolerates an unknown key, and door composes with message"
```

---

## Task 8: `revise --batch`

**Files:**
- Create: `tools/zettel-cli/src/batch-input.ts`
- Modify: `tools/zettel-cli/src/index.ts`, `tools/zettel-cli/src/help.ts`
- Test: `tools/zettel-cli/test/revise-batch.test.ts`

**Interfaces:**
- Consumes: `readStructuredInput` (Task 1); `resolveReading`, `quotedTarget`, `tokenTarget`, `alreadyApplied`, `targetFullyDeleted`, `touchingAgents` (`structured-writes.ts`).
- Produces: `parseBatch(json): readonly BatchEntry[]` where `BatchEntry = {block?, old?, at?, new: string, expect?}`.

**One reading for the whole call, and one snapshot for every entry.** `bodyReadings` memoizes on `doc.store` + `doc.markOps` (`reading.ts:183`), so N entries resolving against the **one frozen** `reading.doc` all hit the memo. Resolving a fresh reading per entry misses it and makes the batch a whole-document reading per entry — the shape that cost minutes on a 77-block section (`index.ts`, `cmdRemove`'s header).

**Merge stays the default.** A door does syntax conversion and never sets policy, and a batch is a door. Refusal *conditions* are v1's, unchanged: a fully-deleted span always refuses; a touched-but-live span refuses only under `--require-fresh`, which applies to the whole act. What the batch adds is that **one refusal stops everything**.

- [ ] **Step 1: Write the failing tests**

```ts
test("two corrections land as ONE transaction, one attributed act", () => {
  const dir = seeded("teh cat sat on teh mat");
  try {
    const before = txnCount(dir);
    const reading = readingToken(dir);
    cli(dir, ["revise", "--reading", reading, "--batch", "-", dir], {
      input: JSON.stringify([
        { block: blockHandle(dir), old: "teh cat", new: "the cat" },
        { block: blockHandle(dir), old: "teh mat", new: "the mat" },
      ]),
    });
    assert.equal(txnCount(dir), before + 1, "one act, one transaction");
    assert.match(cli(dir, ["read", dir]).toString(), /the cat sat on the mat/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a refusing entry refuses the WHOLE act, and names the entry", () => {
  const dir = seeded("alpha beta");
  try {
    const before = readdirSync(join(dir, "txns")).sort();
    assert.throws(
      () => cli(dir, ["revise", "--reading", readingToken(dir), "--batch", "-", dir], {
        input: JSON.stringify([
          { block: blockHandle(dir), old: "alpha", new: "ALPHA" },
          { block: blockHandle(dir), old: "nowhere", new: "x" },
        ]),
      }),
      /entry 2 .*"nowhere" does not occur/s,
    );
    // Directory LISTING equality, not merely the count: a refused act that wrote one file and
    // removed another would satisfy a count and still be a catastrophe.
    assert.deepEqual(readdirSync(join(dir, "txns")).sort(), before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a duplicate match inside a batch prints v1's span tokens, prefixed by the entry", () => {
  const dir = seeded("one one");
  try {
    assert.throws(
      () => cli(dir, ["revise", "--reading", readingToken(dir), "--batch", "-", dir], {
        input: JSON.stringify([{ block: blockHandle(dir), old: "one", new: "1" }]),
      }),
      /entry 1 .*occurs 2 times.*span=/s,
    );
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("already-applied entries are DROPPED and named, and the rest still land", () => {
  const dir = seeded("aaa bbb ccc");
  try {
    const reading = readingToken(dir);
    cli(dir, ["revise", "--reading", reading, "--old", "bbb", "--new", "BBB", dir, blockHandle(dir)]);
    const out = cli(dir, ["revise", "--reading", readingToken(dir), "--batch", "-", dir], {
      input: JSON.stringify([
        { block: blockHandle(dir), old: "aaa", new: "AAA" },
        { block: blockHandle(dir), old: "bbb", new: "BBB" },
      ]),
    }).toString();
    assert.match(out, /entry 2 already applied/, "names WHICH entry, never a bare count");
    assert.doesNotMatch(out, /1 already applied\b/, "a count alone is a blind receipt");
    assert.match(cli(dir, ["read", dir]).toString(), /AAA BBB ccc/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an all-already-applied batch inherits v1 verbatim: no file, no empty transaction", () => {
  const dir = seeded("zzz");
  try {
    cli(dir, ["revise", "--reading", readingToken(dir), "--old", "zzz", "--new", "ZZZ", dir, blockHandle(dir)]);
    const before = readdirSync(join(dir, "txns")).sort();
    const out = cli(dir, ["revise", "--reading", readingToken(dir), "--batch", "-", dir], {
      input: JSON.stringify([{ block: blockHandle(dir), old: "zzz", new: "ZZZ" }]),
    }).toString();
    assert.match(out, /already applied/);
    assert.deepEqual(readdirSync(join(dir, "txns")).sort(), before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("merge is the default in a batch, exactly as it is for one revise", () => {
  const dir = seeded("head middle tail");
  try {
    const stale = readingToken(dir);
    cli(dir, ["append", dir, "an unrelated peer write"]);   // moves the record on
    cli(dir, ["revise", "--reading", stale, "--batch", "-", dir], {
      input: JSON.stringify([{ block: blockHandle(dir), old: "middle", new: "MIDDLE" }]),
    });
    assert.match(cli(dir, ["read", dir]).toString(), /head MIDDLE tail/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--require-fresh applies to the whole act and names the touching seat", () => {
  const dir = seeded("head middle tail");
  try {
    const stale = readingToken(dir);
    cliAs("peer", dir, ["revise", "--reading", stale, "--old", "middle", "--new", "MIDDLE", dir, blockHandle(dir)]);
    assert.throws(
      () => cli(dir, ["revise", "--reading", stale, "--require-fresh", "--batch", "-", dir], {
        input: JSON.stringify([{ block: blockHandle(dir), old: "middle", new: "CENTRE" }]),
      }),
      /entry 1 .*peer/s,
    );
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an entry with neither addressing form, or with both, refuses", () => {
  const dir = seeded("x");
  try {
    for (const entry of [{ new: "y" }, { block: blockHandle(dir), old: "x", at: "span:z", new: "y" }]) {
      assert.throws(
        () => cli(dir, ["revise", "--reading", readingToken(dir), "--batch", "-", dir], { input: JSON.stringify([entry]) }),
        /entry 1 .*exactly one of/s,
      );
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
```

- [ ] **Step 2: Run it, expect FAIL** — `--batch` is declared (Task 3, Step 3) but nothing dispatches on it.

- [ ] **Step 3: Implement `parseBatch`** in `batch-input.ts` — pure shape validation only, no record access: array-of-objects, exactly one addressing form per entry, `new` present and a string, `expect` optional. Every refusal prefixed `entry N`.

- [ ] **Step 4: Implement `cmdBatchRevise`** in `index.ts`, modelled on `cmdSurgicalRevise` (`index.ts`, the `--old`/`--at` path) and on `cmdRemove`'s one-reading discipline:
  1. Resolve **one** reading from `--reading`.
  2. For each entry, build its `EditTarget` against `reading.doc` via `quotedTarget`/`tokenTarget`. Prefix any throw with `entry N: `.
  3. Partition: already-applied entries (dropped, remembered by position) versus live ones.
  4. If any live entry is fully deleted — or, under `--require-fresh`, touched — throw, prefixed by entry.
  5. If no live entries remain: print v1's `already applied` and **return without writing**.
  6. Build every op, mint **one** transaction, `withTxnMessage`, `withTxnDoor(…, "revise/batch")`, one `writeTxn`.
  7. Receipt names written entries and dropped entries **by position or label, never by count**.

- [ ] **Step 5: Run it, expect PASS** — 8 tests.

- [ ] **Step 6: Mutation check, three of them, each reddening a different named test:**
  - Write each entry as its own transaction → *"two corrections land as ONE transaction"* reds.
  - Let a refusing entry skip rather than abort → *"a refusing entry refuses the WHOLE act"* reds.
  - Replace the dropped-entry list with a count → *"already-applied entries are DROPPED and named"* reds.

- [ ] **Step 7: Commit**

```bash
git add tools/zettel-cli/src/batch-input.ts tools/zettel-cli/src/index.ts tools/zettel-cli/test/revise-batch.test.ts
git commit -m "cli: revise --batch, N edits as one attributed act"
```

---

## Task 9: The per-verb mutation table

**Files:**
- Create: `docs/superpowers/audits/2026-08-15-builder-refusal-table.md`
- Test: `tools/zettel-cli/test/builder-is-the-only-refuser.test.ts`

**This is the instrument that decides whether the consolidation is real.** A verb that keeps one private validation branch is the old shape wearing the new name, and a prose rule does not prevent the thing it names.

- [ ] **Step 1: Fill the table** with the 13 CLI paths + 10 browser paths, re-deriving every site (the spec's are `b6ae83f`-era). For the paths migrated in this slice — `append/markdown`, `append/blocks`, `revise/flags`, `revise/batch` — name the gate. Leave the other rows' gate cells **visibly blank**: they are slice two's to-do list, and a blank must never mean *nobody enumerated this path*, which is why the `stamps its door` column is filled for every row.

- [ ] **Step 2: Write the liveness gate** — for each migrated path, a test asserting that path refuses on a vocabulary violation:

```ts
const MIGRATED = [
  { path: "append/markdown", run: (dir: string) => cli(dir, ["append", dir, "| a | b |\n|---|---|"]) },
  { path: "append/blocks",   run: (dir: string) => cli(dir, ["append", "--blocks", "-", dir], { input: '[{"kind":"nonsense","text":"x"}]' }) },
  // … one row per migrated path
];
for (const { path, run } of MIGRATED) {
  test(`${path} refuses through the canonical builder`, () => {
    const dir = init();
    try { assert.throws(() => run(dir), /Nothing was written\./); } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}
```

- [ ] **Step 3: Plant the mutation.** In the canonical builder's refusal path, replace the throw with a silent skip. Run only this file.

- [ ] **Step 4: Read the result as the finding it is.** **Every** migrated row must red. A green row is a private door — record it in the table with the file and line of the private branch, and fix it in this task. This step is the whole point; a table filled without running Step 3 is a claim, not an enumeration.

- [ ] **Step 5: Restore the builder, re-run, expect PASS.**

- [ ] **Step 6: Commit**

```bash
git add docs/superpowers/audits/2026-08-15-builder-refusal-table.md tools/zettel-cli/test/builder-is-the-only-refuser.test.ts
git commit -m "test(cli): the builder is the only refuser, for every migrated path"
```

---

## Task 10: Help, Examples, version, changelog

**Files:**
- Modify: `tools/zettel-cli/src/help.ts`, `tools/zettel-cli/package.json`, `tools/zettel-cli/CHANGELOG.md`

- [ ] **Step 1: Add Examples.** `append` and `revise` gain `additionalExamples` for the new flags. `help-examples.test.ts` **executes every Example against a real record**, so an Example that cannot be pasted as written fails the suite. A stdin-reading Example must be a form that test can run — prefer the `PATH` spelling in the Example and document `-` in the prose.

- [ ] **Step 2: Update the prose** for both verbs: `--blocks` must precede `<dir>`; `--blocks` takes `-` or a path; `--batch` carries one `--reading` for the whole act; merge stays the default and `--require-fresh` applies to the act.

- [ ] **Step 3: Run** `node --import tsx --test tools/zettel-cli/test/help-examples.test.ts` and `…/help.test.ts`. Expected: PASS, with the new Examples executed.

- [ ] **Step 4: Bump and log.** `package.json` 0.15.0 → **0.16.0** (new flags = new surface a reader of the help text must learn = minor, per AGENTS.md's novelty test). Add the `CHANGELOG.md` entry with bullets for: `append --blocks`, `revise --batch`, `meta.door` + `stat.doors`.

- [ ] **Step 5: Run** `node --import tsx --test tools/zettel-cli/test/version.test.ts`. Expected: PASS (it fails when the newest entry's version is not the manifest's, or when that entry has no bullets).

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/help.ts tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md
git commit -m "feat(cli): 0.16.0 — a write door that is not markdown"
```

---

## Task 11: The whole-branch pass

- [ ] **Step 1: Read the branch as one diff**, not commit by commit. Per-commit review inspects intentions; whole-branch review inspects compositions.

- [ ] **Step 2: Liveness sweep at GATE granularity.** For every gate added in this slice, remove the mechanism it exists for and confirm **that gate** reds — not that the suite does. A neighbouring gate absorbing the failure has happened here before: a fix's own mechanism was removed and 34/36 stayed green, including both gates written for it.

- [ ] **Step 3: Full suites, against the merge base, not against memory.**
  - `node --import tsx --test tools/zettel-cli/test/*.test.ts`
  - `npx vitest run tools/newsprint` (baseline 75 files / 671 tests)
  - `npx tsc -b` — and verify the CLI package is actually in the build graph; `tsc -b` skips any package the root tsconfig does not reference, and has shipped a genuinely red `tools/zettel-cli` as green.
  - `npx playwright test tools/newsprint` (baseline 57/58; the one failure is `links.e2e.ts`'s floating link preview, pre-existing on `main`)

- [ ] **Step 4: Walk the door from a cold start**, as a stranger: `zettel append --help`, then paste the Example, then `zettel stat`. Receipts prove existence, not operability.

- [ ] **Step 5: Update the board.** Row 59's Landed cell: what shipped, what slice two carries, and the merge commit.

- [ ] **Step 6: Report.** Name what the slice makes possible that was impossible, with the founding-evidence receipt (one ordered list continued rather than six restarted), and name explicitly what did **not** land: the eleven unmigrated write paths, whose blank gate cells are slice two's to-do list.

---

## Self-review

**Spec coverage.** § Public surface → Tasks 1, 3, 8. § One reader for `- | PATH` → Task 1. § The block format → Task 2. § Refusals → Task 2 Step 1, Task 3 Step 1. § The founding defect → Task 3 Step 1, first test. § Batches → Task 8. § Merge stays the default → Task 8, tests 6–7. § Already-applied → Task 8, tests 4–5. § The consolidation → Task 9. § Door provenance → Tasks 5, 6. § Granularity → Task 6. § Version skew → Task 7. § Gates 1–8 → Tasks 4, 9, 8 (gate 3), 8 (gate 4), 5 (gate 5), 11 (gate 6), 10 (gate 7), 7 (gate 8). **No gap found.**

**Placeholder scan.** No "TBD", no "add appropriate error handling", no "similar to Task N". Task 6's test bodies are sketched at one line each — deliberate, because the ten seams are enumerated by name and the assertion is identical in shape; the engineer has the door values and the two call sites.

**Type consistency.** `readStructuredInput(value, flag)` — Tasks 1, 3, 8. `parseBlocks`/`validateBlocks` — Tasks 2, 3. `withTxnDoor(file, door)` — Tasks 5, 6, 7. `parseBatch` — Task 8. `InputBlock` is defined once (Task 2) and consumed as `InputBlockSpec` in Task 3's `client-core.ts` signature — **these are the same type**; the engineer exports `InputBlock` from `block-input.ts` and imports it under that name. Corrected here rather than left as two names for one thing.
