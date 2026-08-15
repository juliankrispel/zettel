# Record Links and Backlinks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every `[[name]]` already written by hand light up as a link — resolved, dangling, or ambiguous — and make "what links here" a derived reading, with zero record bytes changed.

**Architecture:** A link is text; nothing is ever written. A pure scanner finds `[[name]]` occurrences and translates them from display coordinates into record coordinates; the shelf's existing `resolve()` says what each name means; a decoration provider paints the outcome in newsprint and a CLI verb prints both directions. The one structural change is an extraction: the naming half of `shelf.ts` moves to a filesystem-free module so the browser can call the *same* resolver instead of a copy.

**Tech Stack:** TypeScript, Node 22+ native test runner (`tools/zettel-cli`), Vitest (`packages/*`, `tools/newsprint/web`), esbuild (newsprint bundle), Preact (newsprint chrome).

**Spec:** `docs/superpowers/specs/2026-08-14-record-links-design.md`. Read it before Task 1 — particularly § *THE SPACE*, which is the defect this whole plan is shaped to avoid.

## Global Constraints

- **Never mint an op for a link.** `[[name]]` is text. No parse-, commit-, or serialize-time conversion. If a step seems to need one, the step is wrong.
- **Reading never writes.** No task may add a write to any render, sweep, hover, or resolution path.
- **`tools/zettel-cli/src/links.ts` must stay browser-bundleable.** No `node:*` imports, directly or transitively. Task 2 installs a gate for this; do not defeat it by moving filesystem work into it.
- **Display offsets ≠ record offsets.** The scanner matches in display space and emits record space via `recordRangeIn`. Never `block.from + matchIndex`. Never fall back to display offsets when translation refuses.
- **Object-axis fixtures are mandatory** wherever a decoration range is asserted: a block whose link is preceded by an inline object (mention/island). An object-free block is `textOnly`, both spaces coincide, and the bug cannot fire.
- **Version:** `tools/zettel-cli` `0.15.0` → `0.16.0` with a `CHANGELOG.md` entry, in the same commit as the new verb (Task 5). Minor, per AGENTS.md novelty test: a new verb is something a help-text reader must learn.
- **Never `git add -A`.** Stage explicit paths. Untracked `*.zettel` directories under `docs/` belong to other sessions; leave them.
- **Work stays in this worktree** (`.worktrees/record-links`, branch `record-links`). Do not push.

## Test commands

Different surfaces use different runners. Using the wrong one collects zero files and exits 0.

| Surface | Command | Runner |
| --- | --- | --- |
| `tools/zettel-cli` | `pnpm --filter zettel test` | node native (`node --import tsx --test test/*.test.ts`) |
| `packages/*`, `tools/newsprint/web` | `npx vitest run <path>` | vitest |
| Whole repo | `pnpm test` (vitest) **and** `pnpm --filter zettel test` | both — neither covers the other |
| Types | `pnpm typecheck` | `tsc -b` |

The CLI package is named `zettel`, not `@zettel/zettel-cli`. Its tests live in `tools/zettel-cli/test/*.test.ts` — a flat glob; a test file anywhere else in that package runs nowhere. `scripts/test-files-are-reachable.test.ts` fails the build if any `*.test.ts` is reached by no runner.

## File Structure

**Created:**
- `tools/zettel-cli/src/shelf-names.ts` — the naming half of the shelf, filesystem-free: `candidatesFor`, `shelve`, `resolve`, `refusalFor`, and the `Shelved`/`Shelf`/`Resolution` types. Bundles for the browser.
- `tools/zettel-cli/src/links.ts` — the scanner and the outcome mapping. Pure, browser-safe, shared by CLI and newsprint. **The single source of link semantics.**
- `tools/zettel-cli/src/links-verb.ts` — `cmdLinks`: filesystem I/O, sweep cache, and the printed reading. Node-only; kept out of `links.ts` so that file stays bundleable.
- `tools/zettel-cli/test/links-scan.test.ts` — scanner + coordinate-space gates.
- `tools/zettel-cli/test/links-resolve.test.ts` — gate 1, the route/link differential.
- `tools/zettel-cli/test/links-verb.test.ts` — the verb, the cache (gate 6), replies (gate 7), reading-never-writes (gate 5).
- `tools/zettel-cli/test/links-bundles.test.ts` — the browser-bundleability gate.
- `tools/zettel-cli/test/links-round-trip.test.ts` — gate 4, against a copy of the real specimen.
- `tools/newsprint/web/record-links.ts` — the decoration provider (pure; `Doc` + `Shelf` → `Decoration[]`).
- `tools/newsprint/web/record-links.test.ts` — gates 2 and 3 at the rendering level, with the object axis.
- `tools/newsprint/web/record-links-adapter.ts` — hover/click DOM adapter keyed off the decoration classes.
- `tools/newsprint/web/record-links-adapter.test.ts` — hover text and the create-offer's negative arm.
- `tools/newsprint/web/backlinks-view.tsx` — the "Referenced by" foot.
- `tools/newsprint/web/backlinks-view.test.ts` — the foot renders from a snapshot; not a pane.

**Modified:**
- `tools/zettel-cli/src/shelf.ts` — loses the extracted functions, re-exports them; keeps `scan`, `shelfFor`, `recordDirName`, `suffixHint`, `prunes`.
- `tools/zettel-cli/src/find.ts:31` — export `snippetAround` for reuse.
- `tools/zettel-cli/src/index.ts:1362` — dispatch `links` beside `find`.
- `tools/zettel-cli/src/help.ts:211` — the `links` VERBS entry.
- `tools/zettel-cli/package.json`, `tools/zettel-cli/CHANGELOG.md` — version and entry.
- `tools/butler/src/serve.ts:328` — the `/backlinks` route.
- `tools/newsprint/web/boot.ts:154` — compose the link decorations into the existing provider list.

---

## Task 1: Extract the naming half of the shelf

The browser must call the *same* `resolve()` the butler routes with, and `shelf.ts` cannot be bundled: it imports `node:fs` and `node:path`. Verified with esbuild — `Could not resolve "node:fs"`. This task moves the pure functions out, byte-for-byte in behaviour, so every existing caller is untouched.

**Files:**
- Create: `tools/zettel-cli/src/shelf-names.ts`
- Modify: `tools/zettel-cli/src/shelf.ts:1-131`
- Test: existing `tools/zettel-cli/test/*.test.ts` (must stay green — this is a refactor with no new behaviour)

**Interfaces:**
- Consumes: nothing.
- Produces: `candidatesFor(path: string): readonly string[]`, `shelve(paths: readonly string[]): Shelf`, `resolve(shelf: Shelf, query: string): Resolution`, `refusalFor(resolution: Resolution): string | null`, and types `Shelved {path, name, candidates}`, `Shelf {docs, byCandidate}`, `Resolution = {kind:"one",doc} | {kind:"ambiguous",query,candidates} | {kind:"unknown",query}`. All re-exported from `shelf.ts`, so existing import sites keep working unchanged.

- [ ] **Step 1: Capture the pre-change baseline**

The blast radius is every caller of the shelf, which includes the butler. Get a real baseline before touching anything — "it fails without my changes" is only knowable if you looked.

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/record-links
pnpm --filter zettel test 2>&1 | tail -20
npx vitest run 2>&1 | tail -20
```

Record the pass/fail counts. If anything is already red, note it and do not attribute it to this task later.

- [ ] **Step 2: Prove `candidatesFor`'s node-free rewrite is equivalent before relying on it**

`candidatesFor` is the only extracted function using `node:path` — `sep` on line 45 and `basename(x, ".zettel")` on line 47. Everything else is string work. Write this as a test in `tools/zettel-cli/test/links-bundles.test.ts` (created here, extended in Task 2):

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { basename } from "node:path";

// The extracted candidatesFor drops node:path. This pins that the replacement for
// `basename(x, ".zettel")` is EXACTLY node's, including the edge nobody guesses right:
// basename(".zettel", ".zettel") === "" (node does NOT keep the dotfile).
const stripSuffix = (s: string): string =>
  s.endsWith(".zettel") ? s.slice(0, -".zettel".length) : s;

test("stripSuffix matches node's basename(x, '.zettel') on every shape the shelf can see", () => {
  for (const value of [
    ".zettel", "margin.zettel", "margin", "a.zettel.zettel", "",
    ".zettel.zettel", "x.ZETTEL", "zettel", "margin.zettel.md",
  ]) {
    assert.equal(stripSuffix(value), basename(value, ".zettel"), `mismatch for ${JSON.stringify(value)}`);
  }
});
```

- [ ] **Step 3: Run it to confirm the equivalence holds**

```bash
pnpm --filter zettel test 2>&1 | grep -A3 "stripSuffix"
```

Expected: PASS. (If it fails, the extraction below is unsafe — stop and re-derive the replacement.)

- [ ] **Step 4: Create `shelf-names.ts` with the extracted functions**

Move lines 25–131 of `shelf.ts` verbatim — `Shelved`, `candidatesFor`, `Shelf`, `shelve`, `Resolution`, `resolve`, `refusalFor`, **including all their comments**, which carry the reasoning and must not be left behind. The only edit is inside `candidatesFor`:

```ts
// tools/zettel-cli/src/shelf-names.ts
//
// THE NAMING HALF OF THE SHELF, WITH NO FILESYSTEM AND NO node:path.
//
// Split out of shelf.ts so the browser can call the SAME resolver the butler routes with.
// shelf.ts imports node:fs and node:path and cannot be bundled (verified: esbuild reports
// `Could not resolve "node:fs"`), and a link-local copy of resolution is exactly the defect
// the record-links design exists to prevent. shelf.ts re-exports everything here, so every
// existing caller is unchanged.
//
// Path separators: "/" only, deliberately. This module already produced "/"-joined candidates
// (the absolute terminator below), so "/" was the shelf's path grammar before this split; making
// the input match the output is coherence, not a new assumption. Windows was never supported
// here and is no worse for the change.

export interface Shelved {
  /** Absolute realpath of the `*.zettel` directory. */
  readonly path: string;
  /** The shortest candidate no other document on this shelf answers to. */
  readonly name: string;
  /** Every string that resolves to this document, shortest first. */
  readonly candidates: readonly string[];
}

/**
 * Every string a path answers to, shortest first: the suffixes of its own segments with
 * `.zettel` stripped, ending with the absolute path itself.
 *
 * The absolute form is the terminator, and it has to carry its leading slash to be one. Without
 * it, `/a/margin.zettel` and `/b/a/margin.zettel` both end at `a/margin` — the shorter document
 * would run out of candidates with every one of them shared, and would have no name at all.
 * With it, the last candidate is the path, and distinct paths are distinct strings.
 */
export const candidatesFor = (path: string): readonly string[] => {
  const segments = path.split("/").filter((segment) => segment !== "");
  if (segments.length === 0) return [];
  const last = segments[segments.length - 1]!;
  // Exactly `basename(last, ".zettel")`: node returns "" for basename(".zettel", ".zettel"),
  // and so does this. Pinned by links-bundles.test.ts.
  segments[segments.length - 1] = last.endsWith(".zettel") ? last.slice(0, -".zettel".length) : last;
  const out: string[] = [];
  for (let from = segments.length - 1; from >= 0; from--) out.push(segments.slice(from).join("/"));
  out.push(`/${segments.join("/")}`);
  return out;
};
```

Then `Shelf`, `shelve`, `Resolution`, `resolve`, `refusalFor` copied across **unchanged**, comments and all.

- [ ] **Step 5: Make `shelf.ts` re-export instead of define**

Delete the moved definitions from `shelf.ts` and add the re-export at the top. Drop `basename` and `sep` from the `node:path` import **only if nothing below still uses them** — `recordDirName` and `scan` do use `basename`, `dirname`, `join`, `resolvePath`, `sep`, so check each before removing.

```ts
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve as resolvePath, sep } from "node:path";

// The naming half lives in shelf-names.ts, with no filesystem, so the browser can call the same
// resolver. Re-exported here so every caller that already imports it from `shelf.ts` is unchanged.
export {
  candidatesFor, shelve, resolve, refusalFor,
  type Shelved, type Shelf, type Resolution,
} from "./shelf-names.ts";
```

`shelf.ts` keeps `RECORD_SUFFIX`, `prunes`, `recordDirName`, `suffixHint`, `Scan`, `scan`, `shelfFor`. `shelfFor` still calls `shelve` — import it explicitly for its own use, since a re-export is not a binding:

```ts
import { shelve } from "./shelf-names.ts";
```

- [ ] **Step 6: Run the full baseline again — every existing caller must be untouched**

```bash
pnpm --filter zettel test 2>&1 | tail -20
npx vitest run 2>&1 | tail -20
pnpm typecheck
```

Expected: identical counts to Step 1. This is a refactor; a single new failure means the extraction changed behaviour.

- [ ] **Step 7: Commit**

```bash
git add tools/zettel-cli/src/shelf-names.ts tools/zettel-cli/src/shelf.ts tools/zettel-cli/test/links-bundles.test.ts
git commit -m "shelf: split the naming half out of the filesystem half

The browser must call the same resolve() the butler routes with, and
shelf.ts cannot be bundled — it imports node:fs and node:path. The pure
functions move to shelf-names.ts; shelf.ts re-exports them so every
existing caller is unchanged. candidatesFor drops node:path, with the
basename edge case pinned by test."
```

---

## Task 2: The scanner, in record coordinates

**This is the task the spec's § THE SPACE was written for.** Everything downstream consumes these ranges; if they are in the wrong space, every gate below passes on prose and fails silently on any block containing a mention.

**Files:**
- Create: `tools/zettel-cli/src/links.ts`
- Create: `tools/zettel-cli/test/links-scan.test.ts`
- Modify: `tools/zettel-cli/src/find.ts:31` (export `snippetAround`)
- Modify: `tools/zettel-cli/test/links-bundles.test.ts` (add the bundle gate)

**Interfaces:**
- Consumes: `bodyReadings(doc): readonly BlockReading[]` and `recordRangeIn(block, displayFrom, displayTo): {from, to} | null` from `./reading.ts`; `readThreads(doc)` from `@zettel/marginalia`; `snippetAround(value, query)` from `./find.ts`.
- Produces:
  - `type LinkSite = {kind:"block", handle: string, block: PositionId, from: number, to: number} | {kind:"reply", handle: string, thread: string}`
  - `interface LinkOccurrence { name: string; site: LinkSite; snippet: string }`
  - `linkMatches(text: string): readonly {name: string; from: number; to: number}[]` — display-space matches
  - `linksInBlock(block: BlockReading): readonly LinkOccurrence[]`
  - `linksIn(doc: Doc): readonly LinkOccurrence[]`

- [ ] **Step 1: Write the failing scanner tests, object axis included**

Note the fixture shape: `island()` puts an inline object in the block, which is what makes display and record space diverge. Check `packages/test-islands` and existing `mount.*.test.ts` fixtures for the exact island constructor in use, and mirror it.

```ts
// tools/zettel-cli/test/links-scan.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, text, pid, applyOp, addMark } from "@zettel/model";
import { bodyReadings } from "../src/reading.ts";
import { linkMatches, linksInBlock, linksIn } from "../src/links.ts";

test("linkMatches finds a name and its display extent, brackets included", () => {
  const found = linkMatches("see [[margin]] for more");
  assert.deepEqual(found, [{ name: "margin", from: 4, to: 14 }]);
});

test("linkMatches refuses the empty name rather than yielding a nameless link", () => {
  assert.deepEqual(linkMatches("[[]] and [[   ]]"), []);
});

test("a name may contain a slash, because collided names lengthen", () => {
  assert.deepEqual(linkMatches("[[docs/margin]]").map((m) => m.name), ["docs/margin"]);
});

test("unclosed brackets are not a link; nesting yields the inner name", () => {
  assert.deepEqual(linkMatches("[[open and [[a[[b]]").map((m) => m.name), ["b"]);
});

// The URL `link` MARK (Cmd+K, packages/editor/src/link-door.test.ts) is a different thing and
// they do not interact: the scan reads a block's TEXT, never its marks. Stated as a test so
// nobody unifies them later on the grounds that both are "links".
test("a [[name]] carrying a URL link mark is still exactly one record-link occurrence", () => {
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "see [[margin]] x"));
  d = applyOp(d, addMark(d, 4, 14, "link", pid("base", 90), "https://example.com"));
  const found = linksInBlock(bodyReadings(d)[0]!);
  assert.equal(found.length, 1);
  assert.equal(found[0]!.name, "margin");
});

test("a link in a plain block lands on the brackets in RECORD space", () => {
  const d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "see [[margin]] x"));
  const block = bodyReadings(d)[0]!;
  const [link] = linksInBlock(block);
  assert.equal(link!.name, "margin");
  assert.equal(link!.site.kind, "block");
  // "see " is 4 chars, "[[margin]]" is 10 — and with no inline object the two spaces coincide.
  assert.deepEqual([link!.site.from, link!.site.to], [4, 14]);
});
```

- [ ] **Step 2: Write the object-axis test — the one that can actually fail**

This is the gate that distinguishes a correct implementation from `block.from + matchIndex`. Build a block with an inline object **before** the link. Use the same island helper the view-dom tests use; the assertion is that the record range is **shorter** than the display range by (placeholder width − 1).

```ts
// tools/zettel-cli/test/links-scan.test.ts (continued)
// THE OBJECT AXIS. An island displays as a 2-code-unit emoji and occupies ONE record position,
// so a link after it sits at a DIFFERENT record offset than its display index. A scanner that
// skips recordRangeIn is green on every test above and wrong here. Board row 46, rebuilt.
test("a link preceded by an inline object lands in record space, not display space", () => {
  const d = withIslandThenText("[[margin]]"); // helper: island, then the literal link text
  const block = bodyReadings(d)[0]!;
  const [link] = linksInBlock(block);

  const displayIndex = block.text.indexOf("[[margin]]");
  assert.ok(displayIndex > 0, "fixture must place the object BEFORE the link");
  assert.notEqual(link!.site.kind === "block" && link!.site.from, displayIndex,
    "record offset must differ from the display index — if these are equal the fixture has no object in it");

  // The island is one record position; the link starts immediately after it.
  assert.deepEqual(
    [link!.site.kind === "block" ? link!.site.from : -1, link!.site.kind === "block" ? link!.site.to : -1],
    [1, 11],
  );
});
```

Write `withIslandThenText` as a local helper in this file, constructing a doc whose first block is `[island, text("[[margin]]")]`. Copy the island construction from an existing view-dom or marginalia test rather than inventing it.

- [ ] **Step 3: Run the tests to verify they fail**

```bash
pnpm --filter zettel test 2>&1 | grep -E "links-scan|fail"
```

Expected: FAIL — `Cannot find module '../src/links.ts'`.

- [ ] **Step 4: Export `snippetAround` from `find.ts`**

One-word change at `tools/zettel-cli/src/find.ts:31`:

```ts
export const snippetAround = (value: string, query: string, limit = 160): string => {
```

Two snippet algorithms would drift; the spec calls for reuse.

- [ ] **Step 5: Write `links.ts`**

```ts
// tools/zettel-cli/src/links.ts
//
// THE LINK SCANNER. One scanner, by construction — the CLI sweep and newsprint's decoration
// provider are two reads of the same thing, and two scanners would drift exactly as two
// resolvers would.
//
// NO node:* IMPORTS, EVER. This module is bundled into the browser surface; links-bundles.test.ts
// fails the build if that stops being true. Filesystem work belongs in links-verb.ts.
//
// THE SPACE. Matching happens in DISPLAY coordinates (block.text). Everything emitted is in
// RECORD coordinates, via recordRangeIn. An inline object displays as one-or-two code units and
// occupies ONE record position, so the two diverge in any block containing one, and a range
// built from the match index lands on the wrong characters. See the design spec, § THE SPACE.
import type { Doc, PositionId } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { bodyReadings, recordRangeIn, type BlockReading } from "./reading.ts";
import { snippetAround } from "./find.ts";

/**
 * Where an occurrence sits.
 *
 * A reply site carries NO record range, deliberately: replies are rendered by the pane, not by
 * the body's decoration provider, so a range there would be a number nobody can use and
 * everybody would assume. Absence refuses; it never substitutes.
 */
export type LinkSite =
  | { readonly kind: "block"; readonly handle: string; readonly block: PositionId; readonly from: number; readonly to: number }
  | { readonly kind: "reply"; readonly handle: string; readonly thread: string };

export interface LinkOccurrence {
  /** The name as typed, whitespace-trimmed. */
  readonly name: string;
  readonly site: LinkSite;
  /** The sentence around the link, for a human reading. */
  readonly snippet: string;
}

// `[^\[\]]*` rather than a lazy `.*?`: a name cannot contain a bracket (no shelf name can — they
// are path segments), which makes the scan unambiguous with no lookahead and makes `[[a[[b]]`
// yield exactly one link.
const LINK = /\[\[([^\[\]]*)\]\]/gu;

/** Display-space matches. `from`/`to` are indices into `text`, brackets included. */
export const linkMatches = (text: string): readonly { name: string; from: number; to: number }[] => {
  const out: { name: string; from: number; to: number }[] = [];
  for (const match of text.matchAll(LINK)) {
    const name = match[1]!.trim();
    if (name === "") continue; // `[[]]` is not a link; it is the text it looks like.
    out.push({ name, from: match.index, to: match.index + match[0].length });
  }
  return out;
};

export const linksInBlock = (block: BlockReading): readonly LinkOccurrence[] => {
  const out: LinkOccurrence[] = [];
  for (const match of linkMatches(block.text)) {
    const range = recordRangeIn(block, match.from, match.to);
    // recordRangeIn refuses a range touching an inline object. A genuine link never does — an
    // object breaks the character run, so a matched [[name]] is pure text. If it refuses anyway,
    // the scan disagrees with the syntax rule: emit nothing. NEVER fall back to display offsets.
    if (range === null) continue;
    out.push({
      name: match.name,
      site: { kind: "block", handle: block.handle, block: block.markerId, from: range.from, to: range.to },
      snippet: snippetAround(block.text, block.text.slice(match.from, match.to)),
    });
  }
  return out;
};

export const linksIn = (doc: Doc): readonly LinkOccurrence[] => {
  const out: LinkOccurrence[] = [];
  for (const block of bodyReadings(doc)) out.push(...linksInBlock(block));
  // Replies and comments are link sources — a citation in the margin is a citation.
  for (const thread of readThreads(doc)) {
    for (const reply of thread.replies) {
      for (const match of linkMatches(reply.text)) {
        out.push({
          name: match.name,
          site: { kind: "reply", handle: `reply=${reply.handle}`, thread: thread.handle },
          snippet: snippetAround(reply.text, reply.text.slice(match.from, match.to)),
        });
      }
    }
  }
  return out;
};
```

- [ ] **Step 6: Run the scanner tests to verify they pass**

```bash
pnpm --filter zettel test 2>&1 | grep -E "links-scan|# (pass|fail)"
```

Expected: all `links-scan` tests PASS.

- [ ] **Step 7: Prove the object-axis test is not decorative — mutate and watch it go red alone**

Temporarily replace the `recordRangeIn` call in `linksInBlock` with the naive form:

```ts
const range = { from: match.from, to: match.to }; // MUTATION — revert after observing
```

```bash
pnpm --filter zettel test 2>&1 | grep -E "links-scan|# (pass|fail)"
```

Expected: the object-axis test FAILS; the plain-block tests still PASS. **That split is the proof.** If everything stays green, the fixture has no inline object in it and the axis is not doing its job — fix the fixture before continuing. Revert the mutation.

- [ ] **Step 8: Add the browser-bundleability gate**

Append to `tools/zettel-cli/test/links-bundles.test.ts`. This is what stops someone adding a `node:fs` import to `links.ts` six months from now and silently breaking the newsprint build.

```ts
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

// links.ts is bundled into the browser surface. A node:* import anywhere in its transitive graph
// breaks the newsprint build — and would break it at BUILD time in a different package, which is
// a long way from the edit that caused it. Fail here instead.
test("links.ts and shelf-names.ts bundle for the browser", () => {
  const bundle = (entry: string): void => {
    execFileSync("npx", [
      "esbuild", join(CLI_DIR, "src", entry),
      "--bundle", "--format=esm", "--platform=browser", "--outfile=/dev/null",
    ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  };
  assert.doesNotThrow(() => bundle("links.ts"), "links.ts must not reach any node: builtin");
  assert.doesNotThrow(() => bundle("shelf-names.ts"), "shelf-names.ts must not reach any node: builtin");
});
```

- [ ] **Step 9: Prove the bundle gate fails for the right reason**

Temporarily add `import { existsSync } from "node:fs";` to the top of `links.ts` and use it in a no-op.

```bash
pnpm --filter zettel test 2>&1 | grep -E "bundle|# (pass|fail)"
```

Expected: the bundle test FAILS with a `node:fs` resolution error. Revert.

- [ ] **Step 10: Commit**

```bash
git add tools/zettel-cli/src/links.ts tools/zettel-cli/src/find.ts tools/zettel-cli/test/links-scan.test.ts tools/zettel-cli/test/links-bundles.test.ts
git commit -m "links: scan [[name]] and emit record coordinates

Matching is display-space; everything emitted is record-space via
recordRangeIn. The object-axis fixture is the gate that can fail: with a
mention before the link the two spaces diverge, and a scanner built from
the match index is wrong there and right everywhere else. Also gates that
links.ts stays browser-bundleable."
```

---

## Task 3: Outcomes, and the one-resolver differential

**Files:**
- Modify: `tools/zettel-cli/src/links.ts` (append the outcome mapping)
- Create: `tools/zettel-cli/test/links-resolve.test.ts`

**Interfaces:**
- Consumes: `resolve`, `Shelf`, `Shelved` from `./shelf-names.ts` (Task 1); `shelfFor` from `./shelf.ts`; `serveRoots` from `../../butler/src/serve.ts`.
- Produces:
  - `type LinkOutcome = {kind:"resolved", doc: Shelved} | {kind:"dangling"} | {kind:"ambiguous", candidates: readonly Shelved[]}`
  - `outcomeFor(shelf: Shelf, name: string): LinkOutcome`
  - `CLASS_FOR: Record<LinkOutcome["kind"], string>` — `resolved`→`record-link`, `dangling`→`record-link-dangling`, `ambiguous`→`record-link-ambiguous`

- [ ] **Step 1: Write the failing differential gate**

This is gate 1. It asserts through the **real router** — an in-process `serveRoots` — rather than against a second copy of the naming logic. Use `fetch`, never `execFileSync`: a synchronous spawn parks the event loop hosting the in-process server and the symptom is a clean timeout.

```ts
// tools/zettel-cli/test/links-resolve.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { serveRoots } from "../../butler/src/serve.ts";
import { shelfFor } from "../src/shelf.ts";
import { outcomeFor } from "../src/links.ts";

// REALPATH THE FIXTURE ROOT. mkdtemp says /var, the shelf says /private/var, and a comparison
// of the two fails on the shelf being right. Every server fixture in this package does this —
// see handshake.test.ts, which says the same thing in the same words.
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "zettel-links-resolve-")));

/**
 * A record, made by writing the two things `scan()` looks for.
 *
 * No CLI spawn: `execFileSync` would park the event loop that hosts the in-process server, and
 * the symptom of that is a clean timeout that looks like a server bug. Nothing here needs the
 * CLI's birth logic — `scan()` finds a directory named `*.zettel` holding a `base.json`.
 */
const record = (path: string): string => {
  mkdirSync(join(path, "txns"), { recursive: true });
  writeFileSync(join(path, "base.json"), JSON.stringify({ blocks: [] }));
  return path;
};

/** `serveRoots` returns a listenable server directly — no wrapper, no `handle` plumbing. */
const listen = async (roots: string[]) => {
  const server = serveRoots(roots);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
};
```

> **Implementer note:** this harness mirrors `tools/zettel-cli/test/handshake.test.ts:50-60`, which already proves it works. `close()` is async — `await` it in the `finally`. Every assertion uses `fetch`; never `execFileSync` while the server is up.

```ts
test("GATE 1: every name that routes also links, and to the same record", async () => {
  record(join(ROOT, "alpha.zettel"));
  record(join(ROOT, "beta.zettel"));

  const shelf = shelfFor([ROOT]);
  const server = await listen([ROOT]);
  try {
    for (const shelved of shelf.docs) {
      const routed = await fetch(`${server.origin}/${shelved.name}/`, { redirect: "manual" });
      assert.ok(routed.status !== 404, `${shelved.name} routes`);

      const linked = outcomeFor(shelf, shelved.name);
      assert.equal(linked.kind, "resolved", `${shelved.name} links`);
      assert.equal(linked.kind === "resolved" ? linked.doc.path : null, shelved.path,
        `${shelved.name} links to the SAME record it routes to`);
    }
  } finally { await server.close(); }
});

test("GATE 1: the lengthening case — a colliding root makes both names grow, in both readings", async () => {
  // Two records that both want the bare name `margin`. The shelf lengthens each to `<parent>/margin`.
  const left = join(ROOT, "left"); const right = join(ROOT, "right");
  record(join(left, "margin.zettel"));
  record(join(right, "margin.zettel"));

  const shelf = shelfFor([left, right]);
  const names = shelf.docs.map((d) => d.name).sort();
  assert.deepEqual(names, ["left/margin", "right/margin"], "the collision lengthened both names");

  const server = await listen([left, right]);
  try {
    // The LENGTHENED names route and link.
    for (const shelved of shelf.docs) {
      assert.ok((await fetch(`${server.origin}/${shelved.name}/`, { redirect: "manual" })).status !== 404);
      assert.equal(outcomeFor(shelf, shelved.name).kind, "resolved");
    }
    // And the bare name refuses in BOTH readings — 409 on the route, ambiguous on the link.
    assert.equal((await fetch(`${server.origin}/margin/`, { redirect: "manual" })).status, 409);
    const bare = outcomeFor(shelf, "margin");
    assert.equal(bare.kind, "ambiguous");
    assert.equal(bare.kind === "ambiguous" ? bare.candidates.length : 0, 2);
  } finally { await server.close(); }
});

test("a name no record answers to is dangling, and names nothing", () => {
  const shelf = shelfFor([ROOT]);
  assert.deepEqual(outcomeFor(shelf, "no-such-record"), { kind: "dangling" });
});
```

- [ ] **Step 2: Run to verify it fails**

```bash
pnpm --filter zettel test 2>&1 | grep -E "GATE 1|# (pass|fail)"
```

Expected: FAIL — `outcomeFor` is not exported.

- [ ] **Step 3: Append the outcome mapping to `links.ts`**

```ts
// tools/zettel-cli/src/links.ts (appended)
import { resolve, type Shelf, type Shelved } from "./shelf-names.ts";

/**
 * What a name means, on this shelf.
 *
 * ONE RESOLVER. This is a pure re-shaping of `resolve()`'s answer and contains no resolution
 * logic of its own — that is the whole point, and gate 1 in links-resolve.test.ts is what keeps
 * it true. If you find yourself adding a condition here that inspects a name, stop: it belongs
 * in `resolve()` or nowhere.
 */
export type LinkOutcome =
  | { readonly kind: "resolved"; readonly doc: Shelved }
  | { readonly kind: "dangling" }
  | { readonly kind: "ambiguous"; readonly candidates: readonly Shelved[] };

export const outcomeFor = (shelf: Shelf, name: string): LinkOutcome => {
  const resolution = resolve(shelf, name);
  if (resolution.kind === "one") return { kind: "resolved", doc: resolution.doc };
  if (resolution.kind === "ambiguous") return { kind: "ambiguous", candidates: resolution.candidates };
  return { kind: "dangling" };
};

/** The class a decoration carries. The className is the ONLY channel a Decoration has. */
export const CLASS_FOR: Record<LinkOutcome["kind"], string> = {
  resolved: "record-link",
  dangling: "record-link-dangling",
  ambiguous: "record-link-ambiguous",
};
```

- [ ] **Step 4: Run to verify it passes**

```bash
pnpm --filter zettel test 2>&1 | grep -E "GATE 1|# (pass|fail)"
```

Expected: PASS.

- [ ] **Step 5: Prove gate 1 can fail — fork the resolver**

Temporarily replace `outcomeFor`'s body with a link-local copy that diverges in one case:

```ts
// MUTATION — revert after observing
export const outcomeFor = (shelf: Shelf, name: string): LinkOutcome => {
  const found = shelf.byCandidate.get(name);          // a local copy: skips resolve()'s
  if (found === undefined || found.length === 0) return { kind: "dangling" };  // .zettel/slash
  return { kind: "resolved", doc: found[0]! };        // normalization, and picks the first
};
```

```bash
pnpm --filter zettel test 2>&1 | grep -E "GATE 1|# (pass|fail)"
```

Expected: the lengthening gate FAILS (the bare `margin` now resolves-to-first instead of refusing). **Nothing else in the suite should go red** — measure at gate granularity; a neighbour absorbing the failure means the gate is not isolating what it claims. Revert.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/src/links.ts tools/zettel-cli/test/links-resolve.test.ts
git commit -m "links: outcomes are a pure reshaping of resolve()

Gate 1 asserts the differential through the real router: every name that
routes links to the same record, the collision lengthens both readings
together, and the bare name refuses in both (409 / ambiguous). Forking
the resolver into a local copy reds this gate and nothing else."
```

---

## Task 4: The sweep and its counted cache

**Files:**
- Create: `tools/zettel-cli/src/links-verb.ts` (the sweep half; the verb lands in Task 5)
- Create: `tools/zettel-cli/test/links-verb.test.ts` (cache and replies; the verb's own tests land in Task 5)

**Interfaces:**
- Consumes: `linksIn`, `outcomeFor`, `LinkOccurrence`, `LinkSite` from `./links.ts`; `Shelf`, `Shelved` from `./shelf-names.ts`; `readDir` from `./doc-io.ts`; `loadDoc` from `../../collab-proto/src/doc-dir.ts`.
- Produces:
  - `interface Sweep { outboundFor(shelved: Shelved): readonly LinkOccurrence[]; sweeps(): number }`
  - `createSweep(io: { countTxns(path: string): number; loadDoc(path: string): Doc }): Sweep`
  - `diskIo: { countTxns; loadDoc }` — the real filesystem implementation
  - `interface Backlink { from: Shelved; site: LinkSite; snippet: string }`
  - `backlinksTo(shelf: Shelf, target: Shelved, sweep: Sweep): readonly Backlink[]`

- [ ] **Step 1: Write the failing cache gate — counted, not remembered**

Gate 6. The trap this avoids: asserting the *answer* is unchanged, which is true whether or not the cache works. Inject the I/O so the test can count.

```ts
// tools/zettel-cli/test/links-verb.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, text, pid, type Doc } from "@zettel/model";
import { createSweep, backlinksTo } from "../src/links-verb.ts";
import { shelve } from "../src/shelf-names.ts";

const docWithLink = (name: string): Doc =>
  doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), `points at [[${name}]] here`));

test("GATE 6: a record that gains a txn is re-swept; one that has not is not", () => {
  const shelf = shelve(["/r/source.zettel", "/r/target.zettel"]);
  const source = shelf.docs.find((d) => d.name === "source")!;

  let txns = 1;
  const io = { countTxns: () => txns, loadDoc: () => docWithLink("target") };
  const sweep = createSweep(io);

  sweep.outboundFor(source);
  assert.equal(sweep.sweeps(), 1, "first read sweeps");

  sweep.outboundFor(source);
  assert.equal(sweep.sweeps(), 1, "an unchanged record is NOT re-swept");

  txns = 2; // the record gained a transaction
  sweep.outboundFor(source);
  assert.equal(sweep.sweeps(), 2, "a changed record IS re-swept");
});

test("GATE 6: the cache does not load a doc it is not going to scan", () => {
  const shelf = shelve(["/r/source.zettel"]);
  const source = shelf.docs[0]!;
  let loads = 0;
  const sweep = createSweep({ countTxns: () => 1, loadDoc: () => { loads++; return docWithLink("x"); } });

  sweep.outboundFor(source);
  sweep.outboundFor(source);
  assert.equal(loads, 1, "the expensive load is what the cache is for — a hit must not pay it");
});
```

- [ ] **Step 2: Write the failing replies gate**

Gate 7. A reply containing a link must reach backlinks with its thread handle.

**Build this fixture with the CLI, on disk** — not by hand. A comment thread is an island plus reply blocks plus marks, and hand-assembling one produces a shape that only resembles what `readThreads` reads. `tools/zettel-cli/test/find-replies.test.ts` already proves the CLI route works; mirror it. No server runs in this file, so `execFileSync` is safe here.

```ts
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { shelfFor } from "../src/shelf.ts";
import { diskIo } from "../src/links-verb.ts";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const REPLY_ROOT = mkdtempSync(join(tmpdir(), "zettel-links-reply-"));
const REPLY_ENV = {
  ...process.env, ZETTEL_AGENT: "julian",
  XDG_CONFIG_HOME: join(REPLY_ROOT, "config"), ZETTEL_NO_BROWSER: "1",
};
const zettel = (args: string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args],
    { cwd: REPLY_ROOT, env: REPLY_ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const SOURCE_DIR = join(REPLY_ROOT, "source.zettel");
const TARGET_DIR = join(REPLY_ROOT, "target.zettel");
zettel(["init", SOURCE_DIR]);
zettel(["init", TARGET_DIR]);
// The BODY carries no link — only the reply does, so a body-only sweep finds nothing.
zettel(["append", SOURCE_DIR, "The argument begins here."]);
// `zettel init` leaves one deliberately-empty birth block that --handles prints FIRST, so a bare
// handle regex grabs the empty one. Requiring a space + non-space after the handle selects the
// row that actually has text. (Lifted from find-replies.test.ts, where it is load-bearing.)
const BLOCK = /^(\d+\.[A-Za-z0-9_-]+) \S/m.exec(zettel(["read", SOURCE_DIR, "--handles"]))![1]!;
zettel(["comment", SOURCE_DIR, BLOCK, "Opening remark."]);
const THREAD = /thread=(\S+)/.exec(zettel(["read", SOURCE_DIR, "--comments"]))![1]!;
zettel(["reply", SOURCE_DIR, THREAD, "This bears on [[target]] directly."]);

test("GATE 7: a [[name]] in a margin reply appears in the target's backlinks with its thread handle", () => {
  const shelf = shelfFor([REPLY_ROOT]);
  const target = shelf.docs.find((d) => d.name === "target")!;
  const found = backlinksTo(shelf, target, createSweep(diskIo));

  assert.equal(found.length, 1, "the reply is a link source");
  assert.equal(found[0]!.from.name, "source");
  assert.equal(found[0]!.site.kind, "reply");
  assert.ok(found[0]!.site.kind === "reply" && found[0]!.site.thread.length > 0, "carries its thread handle");
  assert.match(found[0]!.snippet, /\[\[target\]\]/, "the sentence around the citation");
});
```

This gate is also what first exercises `linksIn`'s reply arm end to end — Task 2 built it but only tested the block arm.

- [ ] **Step 3: Run to verify both fail**

```bash
pnpm --filter zettel test 2>&1 | grep -E "GATE 6|GATE 7|# (pass|fail)"
```

Expected: FAIL — `Cannot find module '../src/links-verb.ts'`.

- [ ] **Step 4: Write the sweep**

```ts
// tools/zettel-cli/src/links-verb.ts
//
// The filesystem half of the links reading. Kept OUT of links.ts, which is bundled into the
// browser and must never reach a node: builtin.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { Doc } from "@zettel/model";
import { loadDoc as loadFromDir } from "../../collab-proto/src/doc-dir.ts";
import { readDir } from "./doc-io.ts";
import { linksIn, outcomeFor, type LinkOccurrence, type LinkSite } from "./links.ts";
import type { Shelf, Shelved } from "./shelf-names.ts";

export interface Sweep {
  outboundFor(shelved: Shelved): readonly LinkOccurrence[];
  /** How many records have actually been scanned. Instrumentation for gate 6 — counted, not remembered. */
  sweeps(): number;
}

/**
 * Per-record outbound links, cached by TRANSACTION COUNT.
 *
 * Records are append-only, so a count that has not moved means content that has not moved. The
 * count is read on every call and is cheap (a directory listing); the DOC LOAD and the scan are
 * what the cache exists to skip, so the count is checked BEFORE loading. In memory only: nothing
 * on disk, so there is no cache file to invalidate, corrupt, or gitignore — and reading never
 * writes.
 *
 * The I/O is injected so the gate can count sweeps. A test that asserted the ANSWER was stable
 * would pass whether or not the cache worked at all.
 */
export const createSweep = (io: {
  countTxns(path: string): number;
  loadDoc(path: string): Doc;
}): Sweep => {
  const cache = new Map<string, { readonly txns: number; readonly links: readonly LinkOccurrence[] }>();
  let sweeps = 0;
  return {
    outboundFor: (shelved) => {
      const txns = io.countTxns(shelved.path);
      const hit = cache.get(shelved.path);
      if (hit !== undefined && hit.txns === txns) return hit.links;
      sweeps++;
      const links = linksIn(io.loadDoc(shelved.path));
      cache.set(shelved.path, { txns, links });
      return links;
    },
    sweeps: () => sweeps,
  };
};

/** The real filesystem. Separated from createSweep so the cache is testable without a disk. */
export const diskIo = {
  countTxns: (path: string): number => {
    try {
      return (readdirSync(join(path, "txns"), { recursive: true }) as string[])
        .filter((name) => name.endsWith(".json")).length;
    } catch {
      return 0; // no txns directory yet — a freshly born record. Not an error.
    }
  },
  loadDoc: (path: string): Doc => {
    const { baseJson, txns } = readDir(path);
    return loadFromDir(baseJson, txns);
  },
};

export interface Backlink {
  readonly from: Shelved;
  readonly site: LinkSite;
  readonly snippet: string;
}

/** Every occurrence, anywhere on the shelf, whose name resolves to `target`. */
export const backlinksTo = (shelf: Shelf, target: Shelved, sweep: Sweep): readonly Backlink[] => {
  const out: Backlink[] = [];
  for (const source of shelf.docs) {
    for (const link of sweep.outboundFor(source)) {
      const outcome = outcomeFor(shelf, link.name);
      // Only a RESOLVED link is a backlink. A dangling name points at nothing and an ambiguous
      // one points at several — neither is a citation of this record.
      if (outcome.kind !== "resolved" || outcome.doc.path !== target.path) continue;
      out.push({ from: source, site: link.site, snippet: link.snippet });
    }
  }
  return out;
};
```

> **Implementer note:** confirm `loadDoc`'s real signature in `tools/collab-proto/src/doc-dir.ts` before writing `diskIo` — `readDir` returns `{baseJson, txns}` and `loadDoc` may take them in a different shape. Match the call `tools/zettel-cli/test/help-examples.test.ts` already makes.

- [ ] **Step 5: Run to verify both gates pass**

```bash
pnpm --filter zettel test 2>&1 | grep -E "GATE 6|GATE 7|# (pass|fail)"
```

Expected: PASS.

- [ ] **Step 6: Prove both gates can fail**

Mutation A — make the cache key constant:

```ts
const hit = cache.get(shelved.path);
if (hit !== undefined) return hit.links;  // MUTATION: ignores txns
```

Expected: the "changed record IS re-swept" assertion fails. Revert.

Mutation B — scan body blocks only, in `links.ts`'s `linksIn` (delete the `readThreads` loop).

Expected: GATE 7 fails. Revert.

```bash
pnpm --filter zettel test 2>&1 | grep -E "GATE 6|GATE 7|# (pass|fail)"
```

- [ ] **Step 7: Commit**

```bash
git add tools/zettel-cli/src/links-verb.ts tools/zettel-cli/test/links-verb.test.ts
git commit -m "links: the sweep, cached by txn count and counted by test

The cache is keyed on transaction count because records are append-only,
and the count is checked before the doc load so a hit skips the expensive
half. I/O is injected so gate 6 can count sweeps rather than infer them
from a stable answer."
```

---

## Task 5: `zettel links`

**Files:**
- Modify: `tools/zettel-cli/src/links-verb.ts` (add `cmdLinks`)
- Modify: `tools/zettel-cli/src/index.ts:1362` (dispatch)
- Modify: `tools/zettel-cli/src/help.ts:211` (VERBS entry)
- Modify: `tools/zettel-cli/package.json` (`0.15.0` → `0.16.0`)
- Modify: `tools/zettel-cli/CHANGELOG.md`
- Create: `tools/zettel-cli/test/txn-digest.ts` (shared byte-identity helper, reused by Tasks 6 and 9)
- Modify: `tools/zettel-cli/test/links-verb.test.ts` (verb output + gate 5)

**Interfaces:**
- Consumes: `createSweep`, `diskIo`, `backlinksTo` (Task 4); `shelfFor` from `./shelf.ts`; `rootsFromConfig` — read `tools/zettel-cli/src/roots.ts` for the actual accessor name and use it rather than inventing one.
- Produces: `cmdLinks(dir: string, json: boolean): void`.

- [ ] **Step 1: Write the failing verb tests, including gate 5**

```ts
// tools/zettel-cli/test/links-verb.test.ts (appended)
// Uses the same execFileSync harness as find.test.ts — no server is running, so nothing starves.

test("links prints outbound occurrences, each labelled with its outcome", () => {
  const out = run(["links", SOURCE]);
  assert.match(out, /resolved\s+target/);
  assert.match(out, /dangling\s+no-such-record/);
});

test("links --json emits one object per line, both directions", () => {
  const rows = run(["links", SOURCE, "--json"]).trim().split("\n").map((l) => JSON.parse(l));
  const outbound = rows.filter((r) => r.direction === "outbound");
  assert.ok(outbound.some((r) => r.name === "target" && r.outcome === "resolved"));
  assert.ok(outbound.some((r) => r.outcome === "dangling"));
});

test("links on the target shows the source as inbound", () => {
  const rows = run(["links", TARGET, "--json"]).trim().split("\n").map((l) => JSON.parse(l));
  const inbound = rows.filter((r) => r.direction === "inbound");
  assert.equal(inbound.length, 1);
  assert.equal(inbound[0].record, "source");
  assert.ok(inbound[0].snippet.includes("[[target]]"));
});

test("GATE 5: reading never writes — a full links reading leaves every txn directory byte-identical", () => {
  const digest = (): string => digestOf(SOURCE) + digestOf(TARGET);
  const before = digest();
  run(["links", SOURCE]);
  run(["links", TARGET, "--json"]);
  assert.equal(digest(), before, "a links reading wrote to a record");
});

// Carried from Task 4's review: backlinksTo excludes non-resolved names by construction, and
// nothing exercised that. A dangling name points at nothing and an ambiguous one points at
// several; neither is a citation of this record.
test("only a RESOLVED link is a backlink — dangling and ambiguous names cite nothing", () => {
  const rows = run(["links", TARGET, "--json"]).trim().split("\n").map((l) => JSON.parse(l));
  const inbound = rows.filter((r) => r.direction === "inbound");
  // SOURCE contains a dangling [[no-such-record]] alongside its resolving [[target]]. If
  // exclusion were broken, the dangling name would surface as an inbound row here too.
  assert.equal(inbound.length, 1, "exactly the one resolving citation, not the dangling one");
  assert.equal(inbound[0].record, "source");
});
```

**First create the shared helper**, `tools/zettel-cli/test/txn-digest.ts`. Tasks 6 and 9 both assert byte-identity too, and three copies of this would be three chances to hash a different set of files and call it the same evidence:

```ts
// tools/zettel-cli/test/txn-digest.ts
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * A record's bytes, as one digest: base.json plus every transaction file, name-sorted.
 *
 * Shared by every "reading never writes" gate. Names ride into the hash alongside contents, so
 * a file that appears or vanishes changes the digest even if the remaining bytes are identical.
 */
export const digestOf = (record: string): string => {
  const parts: string[] = [];
  const txns = join(record, "txns");
  for (const name of (readdirSync(txns, { recursive: true }) as string[]).sort()) {
    const full = join(txns, name);
    if (statSync(full).isDirectory()) continue;
    parts.push(`${name}:${createHash("sha256").update(readFileSync(full)).digest("hex")}`);
  }
  parts.push(`base.json:${createHash("sha256").update(readFileSync(join(record, "base.json"))).digest("hex")}`);
  return createHash("sha256").update(parts.join("\n")).digest("hex");
};
```

`txn-digest.ts` is not a `*.test.ts` file, so it is a helper rather than a suite and the reachability gate does not demand it run on its own — the same shape as the existing `test/shell-words.ts` and `test/stub-routes.ts` helpers.
```

- [ ] **Step 2: Run to verify they fail**

```bash
pnpm --filter zettel test 2>&1 | grep -E "links|GATE 5|# (pass|fail)"
```

Expected: FAIL — unknown verb `links` (the CLI prints usage and exits non-zero).

- [ ] **Step 3: Write `cmdLinks`**

```ts
// tools/zettel-cli/src/links-verb.ts (appended)
import { resolve as resolvePath } from "node:path";
import { shelfFor } from "./shelf.ts";
import { readRoots } from "./roots.ts";

/**
 * The links reading: outbound and inbound, in one verb.
 *
 * `--json` is the agent surface, and it is the point — an agent asked to revise a claim reads
 * its backlinks first and discovers who cites the thing it is about to change. One object per
 * line, matching `find`'s shape.
 */
export const cmdLinks = (dir: string, json: boolean): void => {
  const target = resolvePath(dir);
  const shelf = shelfFor(readRoots());
  const self = shelf.docs.find((doc) => doc.path === target);
  const sweep = createSweep(diskIo);

  // The record's own outbound links come from the record itself, whether or not the shelf can
  // see it — `zettel links` on a record outside the configured roots still reads its own links.
  const outbound = self === undefined
    ? linksIn(diskIo.loadDoc(target))
    : sweep.outboundFor(self);

  const rows: string[] = [];
  for (const link of outbound) {
    const outcome = outcomeFor(shelf, link.name);
    if (json) {
      rows.push(JSON.stringify({
        direction: "outbound",
        name: link.name,
        outcome: outcome.kind,
        handle: link.site.handle,
        snippet: link.snippet,
        ...(outcome.kind === "ambiguous" ? { candidates: outcome.candidates.map((c) => c.name) } : {}),
      }));
    } else {
      rows.push(`${outcome.kind}\t${link.name}\t${link.site.handle}\t${link.snippet}`);
    }
  }

  // Inbound needs this record to be ON the shelf: "what links here" is a question about the
  // corpus, and a record the shelf cannot see is not in anyone's corpus. Say so rather than
  // printing an empty section that reads like "nothing links here".
  if (self === undefined) {
    if (!json) rows.push(`\n(this record is not under your configured roots, so inbound links cannot be read — 'zettel roots add' to include it)`);
  } else {
    for (const back of backlinksTo(shelf, self, sweep)) {
      if (back.from.path === self.path && back.site.kind === "block") continue; // a record citing itself is not news
      rows.push(json
        ? JSON.stringify({ direction: "inbound", record: back.from.name, handle: back.site.handle, snippet: back.snippet })
        : `inbound\t${back.from.name}\t${back.site.handle}\t${back.snippet}`);
    }
  }

  console.log(rows.join("\n"));
};
```

> **Implementer note:** `readRoots()` (`tools/zettel-cli/src/roots.ts:30`) is the configured-roots accessor, called bare exactly as `index.ts:850` does. It honours `XDG_CONFIG_HOME`, which is what lets the tests point it at a fixture. Do not add a second roots-reading path.

- [ ] **Step 4: Dispatch the verb**

In `tools/zettel-cli/src/index.ts`, beside the `find` arm at `:1362`:

```ts
  else if (verb === "links") {
    warnIfUnbootstrapped(verb, dir);
    if (rest.length !== 0) usage();
    else cmdLinks(dir, flags.has("json"));
  }
```

- [ ] **Step 5: Add the help entry**

In `tools/zettel-cli/src/help.ts`, beside `find` at `:211`. **The example is executed against a real record by `help-examples.test.ts`** — it must work as written.

```ts
  links: {
    usage: "zettel links <dir> [--json]",
    example: `zettel links thesis.zettel`,
    additionalExamples: [`zettel links thesis.zettel --json`],
    prose:
      "Reads the [[name]] links in a record, both directions. Outbound rows are\n" +
      "labelled resolved, dangling, or ambiguous: a dangling name is one no record\n" +
      "on your shelf answers to — an invitation, not an error — and an ambiguous one\n" +
      "names several, which you resolve by lengthening the name. Inbound rows are\n" +
      "the records that link here, each with the handle and the sentence around the\n" +
      "citation. Nothing is written: links are ordinary text, and this is a reading.\n" +
      "--json prints one object per line, with a direction field; that is the surface\n" +
      "to read before revising a claim other records cite.",
  },
```

- [ ] **Step 6: Run the verb tests and the example gate**

```bash
pnpm --filter zettel test 2>&1 | tail -25
```

Expected: the new `links` tests PASS, `help-examples` still PASSES (it now executes `zettel links thesis.zettel` too), gate 5 PASSES.

- [ ] **Step 7: Bump the version and write the changelog entry**

A new verb is novelty under the AGENTS.md test — a help-text reader has something new to learn. **Minor**, in this same commit.

`tools/zettel-cli/package.json`: `"version": "0.16.0"`.

`tools/zettel-cli/CHANGELOG.md`, newest entry at the top:

```markdown
## 0.16.0

- New verb: `zettel links <dir> [--json]` reads the `[[name]]` links in a record, both
  directions. Outbound rows are labelled `resolved`, `dangling`, or `ambiguous`; inbound rows
  name the records that cite this one, with the handle and the surrounding sentence.
- `[[name]]` links are ordinary text and always have been. Nothing in a record changes, and no
  record written before this release needs migrating — the links already written now read as
  links.
```

- [ ] **Step 8: Verify the version gate**

```bash
pnpm --filter zettel test 2>&1 | grep -E "version|# (pass|fail)"
```

Expected: PASS — `test/version.test.ts` requires the newest entry's version to match the manifest and to carry bullets.

- [ ] **Step 9: Commit**

```bash
git add tools/zettel-cli/src/links-verb.ts tools/zettel-cli/src/index.ts tools/zettel-cli/src/help.ts \
        tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md tools/zettel-cli/test/links-verb.test.ts
git commit -m "links: zettel links <dir> [--json], both directions (0.16.0)

One reading verb. Outbound rows carry their outcome, inbound rows carry
the citing record, handle and sentence. Gate 5 pins that a full reading
leaves every txn directory byte-identical."
```

---

## Task 6: The butler serves backlinks

Newsprint's "Referenced by" foot needs inbound links, which requires sweeping the shelf — filesystem work the browser cannot do. Resolution stays in the browser (Task 1's extraction); only the *sweep* is served.

**Files:**
- Modify: `tools/butler/src/serve.ts:328` (the route, after `const doc = hit.found.doc;`)
- Test: `tools/zettel-cli/test/links-resolve.test.ts` (extend — it already stands a `serveRoots` up)
- Consumes the shared `digestOf` helper from `tools/zettel-cli/test/txn-digest.ts` (created in Task 5) — import it, do not redefine it

**Interfaces:**
- Consumes: `createSweep`, `diskIo`, `backlinksTo` from `../../zettel-cli/src/links-verb.ts`.
- Produces: `GET /<name>/backlinks` → `{"backlinks":[{"record":string,"name":string,"handle":string,"snippet":string}]}`.

- [ ] **Step 1: Write the failing route test**

```ts
test("GET /<name>/backlinks lists the records that cite this one", async () => {
  const server = await listen([ROOT]);
  try {
    const res = await fetch(`${server.origin}/target/backlinks`);
    assert.equal(res.status, 200);
    const body = await res.json() as { backlinks: { record: string; snippet: string }[] };
    assert.equal(body.backlinks.length, 1);
    assert.equal(body.backlinks[0]!.record, "source");
    assert.ok(body.backlinks[0]!.snippet.includes("[[target]]"));
  } finally { await server.close(); }
});

test("the backlinks route does not write", async () => {
  const before = digestOf(ROOT);
  const server = await listen([ROOT]);
  try { await fetch(`${server.origin}/target/backlinks`); } finally { await server.close(); }
  assert.equal(digestOf(ROOT), before, "serving backlinks wrote to a record");
});
```

- [ ] **Step 2: Run to verify it fails**

```bash
pnpm --filter zettel test 2>&1 | grep -E "backlinks|# (pass|fail)"
```

Expected: FAIL — 404, no such route.

- [ ] **Step 3: Add the route**

In `tools/butler/src/serve.ts`, immediately after `const doc = hit.found.doc;` (`:328`) and **before** the static-file and record delegation below it. One sweep per server, so the cache lives across requests — that is what makes it worth having.

```ts
// Hoisted beside the shelf, at serveRoots scope — one cache per process, so a second request
// for a record nothing has touched costs nothing. See createSweep: keyed by txn count.
const linkSweep = createSweep(diskIo);
```

```ts
    // BACKLINKS ARE A READING, SERVED WHERE THE FILESYSTEM IS. The browser resolves names
    // itself (shelf-names.ts bundles), but "what links here" needs every record on the shelf,
    // which only this process can read. Nothing is written.
    if (req.method === "GET" && hit.rest === "/backlinks") {
      const found = backlinksTo(shelf, doc, linkSweep).filter((back) => back.from.path !== doc.path);
      return sendJson(res, 200, JSON.stringify({
        backlinks: found.map((back) => ({
          record: back.from.name,
          handle: back.site.handle,
          snippet: back.snippet,
        })),
      }));
    }
```

Import at the top of `serve.ts`:

```ts
import { backlinksTo, createSweep, diskIo } from "../../zettel-cli/src/links-verb.ts";
```

- [ ] **Step 4: Run to verify it passes**

```bash
pnpm --filter zettel test 2>&1 | grep -E "backlinks|# (pass|fail)"
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/butler/src/serve.ts tools/zettel-cli/test/links-resolve.test.ts
git commit -m "butler: GET /<name>/backlinks

The browser resolves names itself, but 'what links here' needs the whole
shelf, which only the server can read. One sweep per process, so the
cache spans requests. Pinned as non-writing."
```

---

## Task 7: The decoration provider

**Files:**
- Create: `tools/newsprint/web/record-links.ts`
- Create: `tools/newsprint/web/record-links.test.ts`
- Modify: `tools/newsprint/web/boot.ts:154`

**Interfaces:**
- Consumes: `linksIn`, `outcomeFor`, `CLASS_FOR` from `../../zettel-cli/src/links.ts`; `Shelf`, `shelve` from `../../zettel-cli/src/shelf-names.ts`; `Decoration` from `@zettel/projection`.
- Produces: `recordLinkDecorations(doc: Doc, shelf: Shelf | null): readonly Decoration[]`; `shelfFromEntries(entries: readonly {path: string}[]): Shelf`.

- [ ] **Step 1: Write the failing rendering tests, object axis included**

Vitest, jsdom. Gate 2 and gate 3 at the rendering level.

```ts
// @vitest-environment jsdom
// tools/newsprint/web/record-links.test.ts
import { expect, test } from "vitest";
import { doc, marker, text, pid } from "@zettel/model";
import { project } from "@zettel/projection";
import { render } from "@zettel/view-dom";
import { shelve } from "../../zettel-cli/src/shelf-names.ts";
import { recordLinkDecorations } from "./record-links.ts";

const shelf = shelve(["/r/margin.zettel", "/r/left/dup.zettel", "/r/right/dup.zettel"]);
const bodyOf = (d: ReturnType<typeof doc>) => {
  const { root } = render(d, project(d, [...recordLinkDecorations(d, shelf)]));
  return (root.children[0] as HTMLElement).innerHTML;
};

test("GATE 2: a resolving link renders as a link, and NOT with the dangling treatment", () => {
  const d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "see [[margin]]"));
  const html = bodyOf(d);
  expect(html).toContain('class="record-link"');
  expect(html).not.toContain("record-link-dangling");
});

test("GATE 2: a dangling link renders visibly as dangling, never as plain text", () => {
  const d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "see [[nowhere]]"));
  const html = bodyOf(d);
  expect(html).toContain('class="record-link-dangling"');
  // The negative arm that matters: it must not fall through to undecorated prose.
  expect(html).not.toBe("see [[nowhere]]");
});

test("GATE 3: an ambiguous link renders as ambiguous and picks nothing", () => {
  const d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "see [[dup]]"));
  const html = bodyOf(d);
  expect(html).toContain('class="record-link-ambiguous"');
  expect(html).not.toContain('class="record-link"');
});

test("the decoration wraps exactly the brackets, name included", () => {
  const d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "see [[margin]] x"));
  expect(bodyOf(d)).toBe('see <span class="record-link">[[margin]]</span> x');
});
```

- [ ] **Step 2: Write the object-axis rendering test**

```ts
// THE OBJECT AXIS, at the rendering level. With an island before the link, display and record
// offsets diverge; a provider that emits display offsets highlights the wrong characters here
// and the right ones in every test above.
test("GATE 2 (object axis): a link after an inline object is decorated on the brackets, not beside them", () => {
  const d = docWithIslandThenText("see [[margin]] x"); // island first, then this text
  const { root } = render(d, project(d, [...recordLinkDecorations(d, shelf)]));
  const span = (root.children[0] as HTMLElement).querySelector(".record-link");
  expect(span).not.toBeNull();
  expect(span!.textContent).toBe("[[margin]]");
});
```

> **Implementer note:** build `docWithIslandThenText` with the same island helper `packages/view-dom/src/mount.*.test.ts` uses. Assert `span!.textContent` — checking the *text the span covers* is what catches an off-by-N; checking only that a span exists does not.

- [ ] **Step 3: Run to verify they fail**

```bash
npx vitest run tools/newsprint/web/record-links.test.ts 2>&1 | tail -20
```

Expected: FAIL — module not found.

- [ ] **Step 4: Write the provider**

```ts
// tools/newsprint/web/record-links.ts
//
// Record-link decorations. The reading's ONLY output is a class name — Decoration carries
// {from, to, className} and nothing else — which is exactly why this cannot touch the record.
// Hover text and click behaviour are an imperative adapter keyed off these classes; see
// record-links-adapter.ts.
import type { Doc } from "@zettel/model";
import type { Decoration } from "@zettel/projection";
import { CLASS_FOR, linksIn, outcomeFor } from "../../zettel-cli/src/links.ts";
import { shelve, type Shelf } from "../../zettel-cli/src/shelf-names.ts";

/** Build a Shelf from what `GET /` ships: one entry per document, carrying its path. */
export const shelfFromEntries = (entries: readonly { readonly path: string }[]): Shelf =>
  shelve(entries.map((entry) => entry.path));

/**
 * A NULL SHELF YIELDS NO DECORATIONS, deliberately, and it is not a fallback.
 *
 * A process that cannot see a shelf cannot tell a dangling name from a resolvable one, and
 * rendering "no record by this name" there would assert something nobody checked. On the served
 * path this never happens — `zettel edit` spawns `zettel serve`, which is serveRoots and always
 * holds a shelf — so this arm exists to make the shelf-less case UNCONSTRUCTIBLE rather than
 * wrong. Absence refuses; it never substitutes.
 */
export const recordLinkDecorations = (doc: Doc, shelf: Shelf | null): readonly Decoration[] => {
  if (shelf === null) return [];
  const out: Decoration[] = [];
  for (const link of linksIn(doc)) {
    // Only body blocks carry a record range — a reply site has none by construction, because
    // replies are rendered by the pane rather than by this provider.
    if (link.site.kind !== "block") continue;
    out.push({
      block: link.site.block,
      from: link.site.from,
      to: link.site.to,
      className: CLASS_FOR[outcomeFor(shelf, link.name).kind],
    });
  }
  return out;
};
```

- [ ] **Step 5: Run to verify they pass**

```bash
npx vitest run tools/newsprint/web/record-links.test.ts 2>&1 | tail -20
```

Expected: all PASS.

- [ ] **Step 6: Prove the object axis is load-bearing**

In `tools/zettel-cli/src/links.ts`, temporarily swap `linksInBlock`'s translation for `{from: match.from, to: match.to}`.

```bash
npx vitest run tools/newsprint/web/record-links.test.ts 2>&1 | tail -20
```

Expected: **the object-axis test FAILS; the other rendering tests PASS.** If the whole file stays green, the island fixture is wrong. Revert.

- [ ] **Step 7: Wire into boot.ts**

At `tools/newsprint/web/boot.ts:154`, extend the existing composition. Build the shelf with `shelfFromEntries(await (await fetch("/")).json())` at boot — `GET /` returns `[{name, path}]` per document — and thread it through `mountConversation`'s options the way `extraDecorations` already is, defaulting to `null`.

```ts
    decorations: (doc) => [
      ...decorationsFor(doc),
      ...recordLinkDecorations(doc, opts.shelf ?? null),
      ...(opts.extraDecorations?.(doc) ?? []),
    ],
```

- [ ] **Step 8: Run newsprint's suite**

```bash
npx vitest run tools/newsprint/web 2>&1 | tail -20
```

Expected: no regressions against the Task 1 baseline.

- [ ] **Step 9: Commit**

```bash
git add tools/newsprint/web/record-links.ts tools/newsprint/web/record-links.test.ts tools/newsprint/web/boot.ts
git commit -m "newsprint: paint record links through the decoration seam

The provider's only output is a class name, which is what makes the
reading structurally unable to touch the record. A null shelf yields no
decorations rather than a false 'dangling'. Object-axis fixture included:
with an island before the link, display offsets are wrong and record
offsets are right."
```

---

## Task 8: Hover, the create-offer, the "Referenced by" foot — and the live shelf

**Files:**
- Create: `tools/newsprint/web/record-links-adapter.ts`
- Create: `tools/newsprint/web/record-links-adapter.test.ts`
- Create: `tools/newsprint/web/backlinks-view.tsx`
- Create: `tools/newsprint/web/backlinks-view.test.ts`
- Modify: `tools/newsprint/web/main.ts` — thread the live shelf into `mountConversation`

### Step 0: close Task 7's gap — the feature is currently dark

Task 7 built the decoration seam and left it unwired: `main.ts` passes no shelf, `opts.shelf ?? null` resolves to `null`, and `recordLinkDecorations` correctly returns `[]`. So **in the running application no `[[name]]` renders as anything at all today.** The seam was reviewed as correct and needing no redesign; what is missing is the wiring, and it belongs here because this task is already threading live data (the backlinks fetch) through the same file.

**Reuse the fetch that already exists.** `fetchDocDir()` (`tools/newsprint/web/main.ts:177`) already does `GET /` and parses `readonly {name: string; path: string}[]` — exactly the shape `shelfFromEntries` consumes. Do not add a second `GET /`. Widen that existing call so its parsed array is available to build the shelf, keeping its current `null`-on-failure behaviour: a failed fetch must leave the shelf `null` (no decorations), never a partial or guessed shelf.

Mount ordering is the one real decision. `mountEditor` is a named, re-callable function and its own comment (`main.ts:1959-1961`) anticipates remounting. Either await the shelf before the first mount, or mount with `null` and repaint once it lands — **pick one, state which in your report, and say what a reader sees in the gap.** A reader who sees plain `[[name]]` for a moment and then styled links is acceptable; a reader who sees links flicker to plain text is not.

**Prove it end to end.** Add a test that a shelf reaching `mountConversation` produces decorated links in the mounted DOM — the assertion Task 7 could not make, because nothing supplied a shelf. Without it, "wired" is a claim rather than a fact.

**Interfaces:**
- Consumes: `outcomeFor`, `CLASS_FOR` from `../../zettel-cli/src/links.ts`; `refusalFor` from `../../zettel-cli/src/shelf-names.ts`; the `/backlinks` route from Task 6.
- Produces: `installRecordLinks(host: HTMLElement, opts: {shelf: () => Shelf | null; navigate: (name: string) => void; offerCreate: (offer: {name: string; sameNamedFile: string | null}) => void}): () => void` (returns a teardown); `BacklinksFoot(props: {backlinks: readonly {record: string; handle: string; snippet: string}[]})`.

- [ ] **Step 1: Write the failing adapter tests**

The create-offer is **injected**, not a native `confirm()` — a native modal blocks every subsequent event and cannot be asserted on.

```ts
// @vitest-environment jsdom
// tools/newsprint/web/record-links-adapter.test.ts
import { expect, test, vi } from "vitest";
import { shelve } from "../../zettel-cli/src/shelf-names.ts";
import { installRecordLinks } from "./record-links-adapter.ts";

const shelf = shelve(["/r/margin.zettel", "/r/left/dup.zettel", "/r/right/dup.zettel"]);
const hostWith = (html: string) => {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.append(host);
  return host;
};

test("hovering a resolved link titles it with the record it names", () => {
  const host = hostWith('<span class="record-link">[[margin]]</span>');
  installRecordLinks(host, { shelf: () => shelf, navigate: () => {}, offerCreate: () => {} });
  const span = host.querySelector(".record-link") as HTMLElement;
  span.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(span.title).toContain("margin");
});

test("hovering a dangling link says no record answers to the name — not a 404", () => {
  const host = hostWith('<span class="record-link-dangling">[[nowhere]]</span>');
  installRecordLinks(host, { shelf: () => shelf, navigate: () => {}, offerCreate: () => {} });
  const span = host.querySelector(".record-link-dangling") as HTMLElement;
  span.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(span.title).toMatch(/no record by this name/i);
  expect(span.title).not.toMatch(/404/);
});

test("hovering an ambiguous link names the candidates", () => {
  const host = hostWith('<span class="record-link-ambiguous">[[dup]]</span>');
  installRecordLinks(host, { shelf: () => shelf, navigate: () => {}, offerCreate: () => {} });
  const span = host.querySelector(".record-link-ambiguous") as HTMLElement;
  span.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(span.title).toContain("left/dup");
  expect(span.title).toContain("right/dup");
});

test("GATE 2 negative arm: clicking a dangling link OFFERS, and creates nothing on its own", () => {
  const offerCreate = vi.fn();
  const host = hostWith('<span class="record-link-dangling">[[nowhere]]</span>');
  installRecordLinks(host, { shelf: () => shelf, navigate: () => {}, offerCreate });
  (host.querySelector(".record-link-dangling") as HTMLElement).click();

  expect(offerCreate).toHaveBeenCalledTimes(1);
  expect(offerCreate.mock.calls[0]![0]).toMatchObject({ name: "nowhere" });
  // Birth is a deliberate act: the adapter's job ends at the offer.
});

test("clicking an ambiguous link does nothing — the hover is the answer", () => {
  const navigate = vi.fn(); const offerCreate = vi.fn();
  const host = hostWith('<span class="record-link-ambiguous">[[dup]]</span>');
  installRecordLinks(host, { shelf: () => shelf, navigate, offerCreate });
  (host.querySelector(".record-link-ambiguous") as HTMLElement).click();
  expect(navigate).not.toHaveBeenCalled();
  expect(offerCreate).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Run to verify they fail**

```bash
npx vitest run tools/newsprint/web/record-links-adapter.test.ts 2>&1 | tail -20
```

Expected: FAIL — module not found.

- [ ] **Step 3: Write the adapter**

Delegated listeners on the host, so spans replaced by a re-render need no re-binding. The name is read back out of the span's own text and re-resolved — a pure `resolve()` call, touching nothing.

```ts
// tools/newsprint/web/record-links-adapter.ts
//
// Hover and click for record links. A Decoration carries only a className, so everything richer
// than "which of three treatments" lives here — and that constraint is exactly what keeps the
// reading unable to write: the only thing this does is re-resolve a name against an in-memory
// shelf and set a title.
import { CLASS_FOR, outcomeFor } from "../../zettel-cli/src/links.ts";
import { refusalFor, resolve, type Shelf } from "../../zettel-cli/src/shelf-names.ts";

const NAME = /^\[\[(.*)\]\]$/su;

const nameOf = (span: HTMLElement): string | null => {
  const matched = NAME.exec(span.textContent ?? "");
  return matched === null ? null : matched[1]!.trim();
};

const titleFor = (shelf: Shelf, name: string): string => {
  const outcome = outcomeFor(shelf, name);
  if (outcome.kind === "resolved") return outcome.doc.name;
  if (outcome.kind === "dangling") return "no record by this name";
  // One refusal text, shared with the CLI and the server, so all three say the same thing.
  return refusalFor(resolve(shelf, name)) ?? "several records answer to this name";
};

export const installRecordLinks = (host: HTMLElement, opts: {
  shelf: () => Shelf | null;
  navigate: (name: string) => void;
  /** Offers to create. Never creates — birth is a deliberate act. */
  offerCreate: (offer: { name: string; sameNamedFile: string | null }) => void;
}): (() => void) => {
  const linkUnder = (target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof Element)) return null;
    return target.closest(`.${CLASS_FOR.resolved}, .${CLASS_FOR.dangling}, .${CLASS_FOR.ambiguous}`) as HTMLElement | null;
  };

  const onOver = (event: Event): void => {
    const span = linkUnder(event.target);
    const shelf = opts.shelf();
    if (span === null || shelf === null) return;
    const name = nameOf(span);
    if (name === null) return;
    span.title = titleFor(shelf, name);
  };

  const onClick = (event: Event): void => {
    const span = linkUnder(event.target);
    const shelf = opts.shelf();
    if (span === null || shelf === null) return;
    const name = nameOf(span);
    if (name === null) return;
    const outcome = outcomeFor(shelf, name);
    if (outcome.kind === "resolved") { event.preventDefault(); opts.navigate(outcome.doc.name); return; }
    // Ambiguous picks nothing, and the hover already named the candidates.
    if (outcome.kind === "ambiguous") return;
    event.preventDefault();
    opts.offerCreate({ name, sameNamedFile: null });
  };

  host.addEventListener("mouseover", onOver);
  host.addEventListener("click", onClick);
  return () => {
    host.removeEventListener("mouseover", onOver);
    host.removeEventListener("click", onClick);
  };
};
```

> **Implementer note on `sameNamedFile`:** the spec requires the create-offer to say *"`probe-template.md` exists here; creating `probe-template.zettel` is a new record, not an import"* when a same-stem file sits beside the target. The browser cannot stat the filesystem, so the caller supplies it — pass `null` here and have whatever renders the offer ask the butler. If the butler cannot answer it cheaply, **say so and leave `sameNamedFile` null rather than guessing**; the sentence is a safeguard against a wrong belief, and a wrong sentence is worse than none.

- [ ] **Step 4: Run to verify they pass**

```bash
npx vitest run tools/newsprint/web/record-links-adapter.test.ts 2>&1 | tail -20
```

Expected: all PASS.

- [ ] **Step 5: Write the failing "Referenced by" foot test**

```ts
// @vitest-environment jsdom
// tools/newsprint/web/backlinks-view.test.ts
import { expect, test } from "vitest";
import { render } from "preact";
import { BacklinksFoot } from "./backlinks-view.tsx";

test("the foot lists citing records with their sentences", () => {
  const host = document.createElement("div");
  render(<BacklinksFoot backlinks={[{ record: "source", handle: "h1", snippet: "points at [[target]] here" }]} />, host);
  expect(host.textContent).toContain("Referenced by");
  expect(host.textContent).toContain("source");
  expect(host.textContent).toContain("points at [[target]] here");
});

test("no backlinks renders nothing at all — not an empty heading", () => {
  const host = document.createElement("div");
  render(<BacklinksFoot backlinks={[]} />, host);
  expect(host.textContent).toBe("");
});

test("THE THREE-PANE LAW: the foot is document furniture, not a pane root", () => {
  const host = document.createElement("div");
  render(<BacklinksFoot backlinks={[{ record: "source", handle: "h1", snippet: "x" }]} />, host);
  expect(host.querySelector('[class*="pane"]')).toBeNull();
  expect(host.querySelector('[role="complementary"]')).toBeNull();
});
```

- [ ] **Step 6: Run to verify it fails, then write the view**

```bash
npx vitest run tools/newsprint/web/backlinks-view.test.ts 2>&1 | tail -20
```

Expected: FAIL. Then write `backlinks-view.tsx` as a declarative view module — **no `createElement`, `innerHTML`, `replaceChildren`, or `textContent`**, per `tools/newsprint/ARCHITECTURE.md`; `ui-ownership.test.ts` enforces this.

```tsx
// tools/newsprint/web/backlinks-view.tsx
//
// A quiet foot under the document. READING FURNITURE, NOT A FOURTH PANE — the three-pane law
// (docs/superpowers/specs/2026-08-13-three-pane-chrome-design.md) stands, and backlinks are a
// reading of the corpus rather than a surface of their own.

export interface BacklinkRow {
  readonly record: string;
  readonly handle: string;
  readonly snippet: string;
}

export const BacklinksFoot = ({ backlinks }: { backlinks: readonly BacklinkRow[] }) => {
  // Nothing to say, so nothing is said. An empty "Referenced by" heading is a claim that the
  // question was asked and answered emptily, which reads as absence of citations rather than
  // absence of display.
  if (backlinks.length === 0) return null;
  return (
    <footer class="backlinks-foot">
      <h2 class="backlinks-foot-title">Referenced by</h2>
      <ul>
        {backlinks.map((row) => (
          <li key={`${row.record}:${row.handle}`}>
            <a href={`/${row.record}/`}>{row.record}</a>
            <span class="backlinks-foot-snippet">{row.snippet}</span>
          </li>
        ))}
      </ul>
    </footer>
  );
};
```

- [ ] **Step 7: Run the whole newsprint suite**

```bash
npx vitest run tools/newsprint/web 2>&1 | tail -20
```

Expected: all PASS, including `ui-ownership.test.ts` and `three-panes.test.ts`.

- [ ] **Step 8: Commit**

```bash
git add tools/newsprint/web/record-links-adapter.ts tools/newsprint/web/record-links-adapter.test.ts \
        tools/newsprint/web/backlinks-view.tsx tools/newsprint/web/backlinks-view.test.ts
git commit -m "newsprint: link hover, the create-offer, and the Referenced by foot

Hover re-resolves the name out of the span's own text — a pure call, so
the reading still touches nothing. A dangling click OFFERS and creates
nothing; an ambiguous click does nothing, because the hover already named
the candidates. The foot is document furniture, not a fourth pane."
```

---

## Task 9: Gate 4 — the real record, byte-for-byte

The whole design's first property, asserted against the corpus that already exists.

**Files:**
- Create: `tools/zettel-cli/test/links-round-trip.test.ts`

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Confirm the specimen is present, and check whether it has the object axis**

```bash
SPECIMEN=~/projects/games/Terradon/docs/zettel/weird-machines-thesis.zettel
ls -d $SPECIMEN && find $SPECIMEN/txns -name '*.json' | wc -l
grep -o "\[\[[a-z0-9-]*\]\]" -r $SPECIMEN/ | sed 's/.*://' | sort | uniq -c
```

Expected: the directory exists, 45 transaction files, and four distinct names (`terradon-game-thesis` ×3, `probe-template` ×2, `probe-09-embodied-arm`, `finding-fun-framework`).

**If the specimen is missing** (it lives outside this repo and may have moved), do not fake it: skip the real-record arm, say so in the commit message, and keep the synthetic arm below. A gate that silently passes on a fixture that isn't there is worse than an absent gate.

- [ ] **Step 2: Write the round-trip gate**

```ts
// tools/zettel-cli/test/links-round-trip.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { shelfFor } from "../src/shelf.ts";
import { linksIn, outcomeFor } from "../src/links.ts";
import { createSweep, diskIo } from "../src/links-verb.ts";
import { digestOf } from "./txn-digest.ts"; // created in Task 5 — do not redefine it here

const SPECIMEN = join(homedir(), "projects/games/Terradon/docs/zettel/weird-machines-thesis.zettel");

test("GATE 4: the corpus that exists today reads as linked, with zero record bytes changed", { skip: !existsSync(SPECIMEN) && "specimen not present on this machine" }, () => {
  // A COPY. The specimen is a real record in another repo and this test must not be able to
  // touch it, whatever it does wrong.
  const root = mkdtempSync(join(tmpdir(), "zettel-links-roundtrip-"));
  const copy = join(root, "weird-machines-thesis.zettel");
  cpSync(SPECIMEN, copy, { recursive: true });

  const before = digestOf(copy);

  const shelf = shelfFor([root]);
  const self = shelf.docs.find((d) => d.path.endsWith("weird-machines-thesis.zettel"))!;
  const sweep = createSweep(diskIo);
  const links = sweep.outboundFor(self);

  // The links that were written by hand, years before anything could read them, are read.
  const names = [...new Set(links.map((l) => l.name))].sort();
  assert.deepEqual(names, [
    "finding-fun-framework", "probe-09-embodied-arm", "probe-template", "terradon-game-thesis",
  ], "every hand-written [[name]] in the real record is found");
  assert.equal(links.length, 7, "all seven occurrences, not just the distinct names");

  // Alone on a shelf, every one of them dangles — and that is the honest reading, not a failure:
  // the neighbours are .md files, which the shelf has never heard of.
  for (const link of links) {
    assert.equal(outcomeFor(shelf, link.name).kind, "dangling", `${link.name} dangles on a shelf of one`);
  }

  assert.equal(digestOf(copy), before, "reading the record changed its bytes");
});
```

- [ ] **Step 3: Add the resolved arm, so the gate covers more than dangling**

Copy the sibling record in too, so at least one name resolves and the "zero bytes changed" claim covers a resolving read as well.

```ts
test("GATE 4: with its sibling on the shelf, the link resolves — still zero bytes changed", { skip: !existsSync(SPECIMEN) && "specimen not present on this machine" }, () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-links-roundtrip-pair-"));
  const thesis = join(root, "weird-machines-thesis.zettel");
  const game = join(root, "terradon-game-thesis.zettel");
  cpSync(SPECIMEN, thesis, { recursive: true });
  cpSync(join(SPECIMEN, ".."), root, { recursive: true, filter: (src) => src.endsWith("terradon-game-thesis.zettel") || statSync(src).isDirectory() });

  const before = [digestOf(thesis), digestOf(game)];
  const shelf = shelfFor([root]);
  const self = shelf.docs.find((d) => d.path === thesis)!;
  const sweep = createSweep(diskIo);

  const resolved = sweep.outboundFor(self).filter((l) => outcomeFor(shelf, l.name).kind === "resolved");
  assert.equal(resolved.length, 3, "[[terradon-game-thesis]] resolves, all three occurrences");

  assert.deepEqual([digestOf(thesis), digestOf(game)], before, "a resolving read changed bytes");
});
```

> **Implementer note:** the `cpSync` filter above is fiddly; if it fights you, copy the two record directories individually with two plain `cpSync` calls. The assertion is the point, not the copying.

- [ ] **Step 4: Run the gate**

```bash
pnpm --filter zettel test 2>&1 | grep -E "GATE 4|# (pass|fail)"
```

Expected: PASS (or SKIP with the stated reason if the specimen is absent).

- [ ] **Step 5: Prove gate 4 can fail**

Temporarily make the scanner normalize what it finds — e.g. in `linkMatches`, `out.push({ name: name.toUpperCase(), ... })`.

```bash
pnpm --filter zettel test 2>&1 | grep -E "GATE 4|# (pass|fail)"
```

Expected: the name assertion FAILS. Revert.

Then temporarily make `diskIo.loadDoc` write a file into the record's `txns/` before returning.

Expected: the digest assertion FAILS. Revert. **Both arms must be shown to fail — the digest arm is the one that would otherwise pass forever without ever being exercised.**

- [ ] **Step 6: Run everything**

```bash
pnpm --filter zettel test 2>&1 | tail -20
npx vitest run 2>&1 | tail -20
pnpm typecheck
```

Compare against the Task 1 baseline. Every pre-existing test must still pass.

- [ ] **Step 7: Commit**

```bash
git add tools/zettel-cli/test/links-round-trip.test.ts
git commit -m "links: gate 4 — the real corpus reads as linked, unchanged

Against a copy of weird-machines-thesis.zettel: all seven hand-written
occurrences over four names are found, they dangle alone and resolve with
their sibling present, and both readings leave base.json and every txn
byte-identical."
```

---

## Self-review notes

**Spec coverage.** Decision 1 (a link is text) — no task mints an op; the Global Constraints forbid it and gate 4 catches it. Decision 2 (one resolver) — Tasks 1 and 3, gate 1. Decision 3 (three outcomes) — Task 3 for the mapping, Task 7 for the rendering, Task 8 for hover/click; gates 2 and 3. Decision 4 (derived, cached, stored nowhere) — Task 4, gates 5 and 6. Decision 5 (one CLI verb) — Task 5. Decision 6 (a foot, not a pane) — Task 8. The syntax rules are Task 2. The link-mark non-interaction is covered by construction (the scanner never reads marks) and pinned by a test in Task 2.

**Deviation from the spec, flagged rather than absorbed.** The spec says the browser resolves against a shipped shelf. That turned out to require extracting the pure half of `shelf.ts`, because it imports `node:fs`/`node:path` and cannot bundle — verified with esbuild. Task 1 is that extraction, chosen over the alternative (a butler resolve route) because it keeps decorations synchronous and keeps resolution literally one function. The spec's § *Open for the plan* is thereby answered: **no fourth state is needed.** `zettel edit` spawns `zettel serve` → `serveRoots`, which always holds a shelf; `createButler` — the shelf-less single-record server — is reached only by running `tools/butler/src/index.ts` directly and is documented in its own source (`serve.ts:21-27`) as scheduled to die with the two-process shape. The null-shelf arm in Task 7 exists to make that case *unconstructible*, not to render it.

**Known v1 boundary.** Links inside replies are counted as backlink *sources* (gate 7) but are not decorated in the margin — the decoration provider paints the body only, and a reply site carries no record range by construction. So a `[[name]]` typed into a reply reads as plain text in the pane while counting as a citation. This is a deliberate v1 line, not an oversight; decorating reply text is a follow-up that needs the pane's own rendering path. **Worth confirming before Task 7 lands** — if it should be in v1, it is a task of its own, not a widening of Task 7.

---

## Task 10: Make the links visible and reachable

Tasks 7 and 8 built every piece of the newsprint surface and wired exactly one of them. After Task 8, `recordLinkDecorations` runs against a live shelf and emits real classes — but **there is no CSS for those classes, and nothing mounts the adapter or the foot.** So a reader on the newsprint surface sees `[[margin]]` as plain unstyled text, hovering says nothing, clicking does nothing, and no "Referenced by" appears.

This task closes that. It is the difference between the feature existing and the feature being *delivered*.

**Files:**
- Modify: `tools/newsprint/web/newsprint.css` — the three link states
- Modify: `tools/newsprint/web/index.html` — a host for the foot
- Modify: `tools/newsprint/web/main.ts` — mount the adapter, fetch backlinks, render the foot
- Create: `tools/newsprint/web/record-links-offer.tsx` — the create-offer surface
- Create: `tools/newsprint/web/record-links-offer.test.ts`
- Create: `tools/newsprint/web/record-links-live.test.ts` — the end-to-end assertions

**Interfaces consumed** (all built and tested already; none needs redesign):
- `installRecordLinks(host, {shelf, navigate, offerCreate}): () => void` — `tools/newsprint/web/record-links-adapter.ts`
- `BacklinksFoot({backlinks: readonly {record, handle, snippet}[]})` — `tools/newsprint/web/backlinks-view.tsx`
- `GET /<name>/backlinks` → `{"backlinks":[{"record","handle","snippet"}]}` — Task 6
- `CLASS_FOR` — `resolved`→`record-link`, `dangling`→`record-link-dangling`, `ambiguous`→`record-link-ambiguous`

### Step 1: the three link states, in both palettes

`newsprint.css` reads from a semantic palette and `theme-css.test.ts` **fails if any surface is defined in only one of light and dark** (`:root` and `:root[data-color-scheme="dark"]`). Use the existing tokens (`--ink`, `--ink-soft`, `--ink-muted`, `--accent`, `--accent-strong`); do not introduce raw hex.

The three states must be **distinguishable from each other and from ordinary prose**, and the distinction must not rest on colour alone — a reader who cannot separate the accent hue from body ink still has to see which is which:

- `.record-link` — reads as a link. `a.floating-link-target` (`newsprint.css:937`) is the established precedent; match its restraint.
- `.record-link-dangling` — reads as *a question*, not an error. Not red, not a strikethrough: the unwritten note is the point of a zettelkasten, and this is an invitation. A dotted or dashed underline carries "not yet" better than a colour does.
- `.record-link-ambiguous` — reads as unresolved, and visibly not clickable.

Give the resolved and dangling states a pointer cursor and the ambiguous state a default one, so the affordance matches the behaviour Task 8 built.

### Step 2: the create-offer surface

`offerCreate` receives `{name, sameNamedFile}`. A native `confirm()` is forbidden — it blocks every subsequent event and cannot be asserted on. Build a small non-modal surface (a banner or toast) as a declarative `*-view.tsx` module: `tools/newsprint/ARCHITECTURE.md` forbids `createElement` / `innerHTML` / `replaceChildren` / `textContent` in view modules, and `ui-ownership.test.ts` enforces it by scanning `*-view.tsx`.

It must:

- name the record that would be created,
- **offer, never create** — birth is a deliberate act, so the record appears only after the reader confirms, and dismissing must leave nothing behind,
- when `sameNamedFile` is non-null, say so in the words the spec fixes: *"`<file>` exists here; creating `<name>.zettel` is a new record, not an import."* This prevents the one genuinely bad outcome available here — someone minting an empty record while believing they imported their notes.

**`sameNamedFile` has no source yet.** The browser cannot stat the filesystem, and no route reports it. Pass `null` and render the offer without that sentence, rather than inventing a value. If you judge a route worth adding, say so in your report and leave it for a follow-up — a wrong sentence here is worse than an absent one, because the sentence exists to correct a wrong belief.

Confirming should route to the same place `zettel init` would: creating the record is **out of scope for this task** unless a write path already exists. If none does, the confirm action may surface the exact command to run. State plainly in your report what confirming does.

### Step 3: mount the adapter

Call `installRecordLinks` against the editor host once the editor is mounted and the shelf has settled. Keep its teardown — it returns one, and a surface that installs listeners twice is how double-firing starts.

- `shelf` is a getter (`() => Shelf | null`) so the adapter always reads the current value rather than one captured at mount.
- `navigate` goes to `/<name>/`, the route the butler already serves.
- `offerCreate` opens the Step 2 surface.

### Step 4: the foot

`index.html` has no host for it. `#image-uploads` (`index.html:133`) is the precedent: a sibling immediately after `#editor`, at the same visual destination, deliberately outside the collaborative editor DOM. Add the foot's host the same way — **never inside `#editor`**, which `@zettel/editor` owns and reconciles.

Fetch `GET <butler>/<name>/backlinks` after mount and render `BacklinksFoot` into that host. With zero backlinks it renders nothing at all — an empty "Referenced by" heading claims the question was asked and answered emptily.

**A failed fetch must not render an empty foot.** "I could not ask" and "nothing links here" are different facts and must not share a rendering. Absence refuses; it never substitutes.

### Step 5: prove it end to end

`record-links-live.test.ts` must assert the things no existing test can, because every prior test stopped at a seam:

1. A mounted document containing a resolving, a dangling, and an ambiguous link produces all three classes in the DOM **and** the stylesheet defines a rule for each — a class nothing styles is invisible, which is exactly the state this task exists to fix.
2. Hovering a mounted resolved link sets a title; hovering a dangling one says no record by that name.
3. Clicking a mounted dangling link opens the offer and **creates nothing**.
4. Clicking a mounted ambiguous link does nothing.
5. Backlinks arriving render the foot; **zero backlinks render nothing**; a **failed fetch renders nothing and is distinguishable from zero**.

For (1), read the CSS rather than trusting it exists — `theme-css.test.ts` already shows the pattern for asserting against the stylesheet's text.

### Step 6: mutations

- Delete the `.record-link-dangling` rule from the CSS → assertion (1) must fail. This is the gate that a class without a style is a bug.
- Make `offerCreate` create instead of offer → assertion (3) must fail.

Report which tests went red for each, then revert both and confirm with `git diff`.

### Step 7: commit

```bash
git add tools/newsprint/web/newsprint.css tools/newsprint/web/index.html tools/newsprint/web/main.ts \
        tools/newsprint/web/record-links-offer.tsx tools/newsprint/web/record-links-offer.test.ts \
        tools/newsprint/web/record-links-live.test.ts
git commit -m "newsprint: links you can see, hover, follow, and be offered

Tasks 7 and 8 built the surface and wired one piece of it: decorations ran
against a live shelf and emitted classes nothing styled, into a page that
mounted neither the adapter nor the foot. A reader saw plain text. This
styles the three states in both palettes, mounts the adapter with its
teardown, adds the foot's host outside the editor's DOM, and offers to
create a dangling record without ever creating one."
```
