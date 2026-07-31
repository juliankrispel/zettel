# M2 — "The Conversation" Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make comment threads visible, openable, answerable and resolvable inside the
newsprint editor, so a human can see and answer the thread a summoned agent replied to.

**Architecture:** Threads are read from the doc with `readThreads` and painted as inline
decorations through the EXISTING `createEditor({ decorations })` seam (no core edit). Each
thread's identity rides in its own class token; the rail measures the *union* of that thread's
painted spans and places indicators with `layoutRail`. Writes go through the existing `Client`
(`comment`/`reply`/`resolve`), are POSTed by newsprint's existing undelivered/drain queue, and
are fed back into the mount with `editor.applyExternal` — which is also what keeps the two
allocators under one seat from colliding.

**Tech Stack:** TypeScript (no build step for tests — Node type-stripping + vitest), jsdom for
structure, real Chromium via Playwright for anything geometric, esbuild for the browser bundle.

## Global Constraints

Copied verbatim from the spec (`docs/superpowers/specs/2026-07-31-m2-conversation-design.md`);
every task's requirements implicitly include this section.

- **Six items, nothing else.** Anything discovered en route is BOARDED as a row on
  `docs/task-board.md`, never absorbed into a task (P5).
- **Zero core edits.** No change to `packages/model`, `packages/projection`,
  `packages/view-dom`, or `packages/editor`. If a task appears to need one, stop and board it.
- **`tools/homepage/**` is untouched.** `git diff --stat <base>..HEAD -- tools/homepage/` must
  be empty at every commit, and the homepage golden gate stays byte-identical.
- **The live record is never written.** All browser work runs against a COPY. Quote a replica
  identity (`txns=… · atoms=… · markOps=…`) with any claim about record state.
- **Red-first, then mutation.** Every gate is proven to fail before the fix; every gate whose
  claim names a specific line is proven to fail *for the right reason* by deleting that line.
  Prove the fixture before the property (assert the record really holds the shape you think).
- **The word is "orphaned"** — never `detached`, `dead`, `lost`, or `broken` in user-visible
  text (`docs/discourse.md:220`, published).
- **Class selection is `[class~="…"]`.** A `.`-form selector for a per-thread class is banned.
- **The orphan sentence** is exactly: `the text this thread pointed at was deleted`.
- **The group line** reads exactly: `N resolved · M orphaned` (middle dot U+00B7, spaces
  around it), counts are PROPERTY counts — a thread that is both is listed once, counted twice.
- **Every new test file must be reachable by a script CI runs.** `vitest.config.ts` globs
  `tools/newsprint/web/**/*.test.ts`; Playwright globs `tools/newsprint/e2e/**/*.e2e.ts` via
  the `newsprint` project. A test file outside both is caught by
  `scripts/test-files-are-reachable.test.ts` — do not add allowlist entries.

**Commands:**

```bash
pnpm vitest run tools/newsprint/web            # newsprint unit gates
pnpm test:e2e --project=newsprint              # real-Chromium gates
pnpm vitest run                                # everything vitest reaches
```

---

## File Structure

**Create:**

| file | responsibility |
|---|---|
| `tools/newsprint/web/thread-class.ts` | the identity channel: handle ⇄ class token ⇄ selector. Pure. |
| `tools/newsprint/web/threads.ts` | doc → `{ open, group, counts }` + the `Decoration[]`. Pure. |
| `tools/newsprint/web/rail.ts` | union-rect measurement, `layoutRail` call, indicator elements. |
| `tools/newsprint/web/pane.ts` | the Study pane: header, excerpt, replies, lifecycle actions. |
| `tools/newsprint/web/composer.ts` | draft-then-submit; built once, never rebuilt (shape (b)). |
| `tools/newsprint/web/selection-comment.ts` | mouseup affordance → `selectionOffsets()` → mint. |
| `tools/newsprint/web/marginalia.ts` | the one render entry the surface calls: read → paint → place. |
| `tools/newsprint/e2e/conversation.e2e.ts` | the geometric + caret gates, real Chromium. |

**Modify:** `tools/newsprint/web/main.ts` (wire decorations, writes, render), `index.html`
(rail + pane hosts), `newsprint.css` (rail/pane/indicator styles),
`tools/zettel-cli/test/append-reload.test.ts` + `test/edit.test.ts` (Task 1),
`docs/task-board.md` (Task 12).

---

### Task 1: Row 25 — the two pre-existing `tsc` errors (the round's warm-up)

Board row 25. These predate `9c70edd` and nothing surfaces them: `tools/zettel-cli` is absent
from the root tsconfig references, so `tsc -b` never compiles it. Fix both AND make them
visible, or "pre-existing" decays into "permanent".

**Files:**
- Modify: `tools/zettel-cli/test/append-reload.test.ts:49`
- Modify: `tools/zettel-cli/test/edit.test.ts:90`
- Modify: `tools/zettel-cli/package.json` (add a `typecheck` script)

**Interfaces:**
- Consumes: nothing.
- Produces: nothing consumed by later tasks. This task is independent and lands first.

- [ ] **Step 1: See both errors, and record the baseline**

```bash
cd tools/zettel-cli && npx tsc --noEmit -p tsconfig.json 2>&1 | tee /tmp/m2-task1-before.txt
```

Expected: exactly two errors — `append-reload.test.ts(49,24): error TS18048: 'from' is
possibly 'undefined'` and `edit.test.ts(90,3): error TS2559`. **If a third appears, stop:**
that is a new error, not a pre-existing one, and per the war story
(`docs/war-stories.md` § "'Pre-existing' is a provenance claim") it must be attributed with
`git cat-file -e` at the merge-base before anything is touched.

- [ ] **Step 2: Fix TS18048 — narrow rather than assert**

Read the surrounding block first. `from` comes from a destructured range whose type admits
`undefined`; the fix is a guard that also makes the test's intent explicit, NOT a `!`:

```typescript
// tools/zettel-cli/test/append-reload.test.ts, around line 49
const range = rangeOf(name);
if (range === undefined) throw new Error(`append-reload: ${name} has no counter range`);
const { from } = range;
```

- [ ] **Step 3: Fix TS2559 — the async callback shape**

`test("…", async () => {…})` was passed where vitest expects `TestOptions`. The call has its
arguments in the wrong order (a timeout number and the function transposed) or an extra
argument; make it the two-argument form:

```typescript
// tools/zettel-cli/test/edit.test.ts, around line 90
test("SIGINT propagates to the child within ~100ms", async () => {
  // …unchanged body…
}, 30_000);
```

- [ ] **Step 4: Verify both are gone**

```bash
cd tools/zettel-cli && npx tsc --noEmit -p tsconfig.json
```

Expected: no output, exit 0.

- [ ] **Step 5: Make them impossible to regress silently**

Add to `tools/zettel-cli/package.json` scripts: `"typecheck": "tsc --noEmit -p tsconfig.json"`.
Then verify the CLI's own test command still passes:

```bash
cd tools/zettel-cli && pnpm test
```

Expected: 235 passing (the M1.5 number), 0 failing.

- [ ] **Step 6: Commit**

```bash
git add tools/zettel-cli/test/append-reload.test.ts tools/zettel-cli/test/edit.test.ts tools/zettel-cli/package.json
git commit -m "fix(zettel-cli): row 25 — the two pre-existing tsc errors, and a script that shows them"
```

---

### Task 2: `thread-class.ts` — the identity channel

Spec § 4.3 and Julian's pin 2. `Decoration` carries only `className`, so identity travels in
the class token. A handle is `` `${counter}.${toBase64Url(agent)}` `` — base64url, so the dot
is the only hostile character and whitespace is unrepresentable.

**Files:**
- Create: `tools/newsprint/web/thread-class.ts`
- Test: `tools/newsprint/web/thread-class.test.ts`

**Interfaces:**
- Consumes: `parsePositionId` from `@zettel/model`.
- Produces:
  - `THREAD_CLASS = "zthread"` (the generic class every style rule targets)
  - `classFor(handle: string): string` → `"zthread zthread-<handle>"`
  - `selectorFor(handle: string): string` → `'[class~="zthread-<handle>"]'`
  - `handleFromClassList(list: DOMTokenList | readonly string[]): string | null`

- [ ] **Step 1: Write the failing test**

```typescript
// tools/newsprint/web/thread-class.test.ts
import { test, expect } from "vitest";
import { classFor, selectorFor, handleFromClassList, THREAD_CLASS } from "./thread-class.ts";

// The record's own grammar: a handle is `${counter}.${base64url(agent)}`, so a seat's slash
// never survives into the handle — `cc/m2-probe` becomes `Y2MvbTItcHJvYmU`. The dot is the
// only hostile character, and whitespace is unrepresentable. Both halves are asserted here
// so a future encoding change cannot quietly widen the alphabet.
const DOT_HANDLE = "379.anVsaWFu";              // real: from the homepage record
const SLASH_SEAT_HANDLE = "149.Y2MvbTItcHJvYmU"; // real: minted by `zettel comment` as cc/m2-probe

test("the generic class is separate from the identity token", () => {
  const cls = classFor(DOT_HANDLE);
  expect(cls.split(" ")[0]).toBe(THREAD_CLASS);
  expect(cls.split(" ")).toContain(`zthread-${DOT_HANDLE}`);
});

test("the handle rides verbatim — dot and all — and round-trips", () => {
  for (const h of [DOT_HANDLE, SLASH_SEAT_HANDLE]) {
    const tokens = classFor(h).split(" ");
    expect(handleFromClassList(tokens)).toBe(h);
  }
});

test("selection is attribute-word matching, never a .-form selector", () => {
  const sel = selectorFor(DOT_HANDLE);
  expect(sel).toBe('[class~="zthread-379.anVsaWFu"]');
  expect(sel.startsWith(".")).toBe(false);
});

// The property that makes the boring encoding SAFE: `[class~=]` splits on whitespace, so a
// handle containing whitespace would silently match the wrong element. The grammar forbids
// it; this asserts the code refuses rather than trusting the grammar to stay put.
test("a handle that could break word-matching is refused, not encoded", () => {
  expect(() => classFor("12 34.anVsaWFu")).toThrow(/handle/i);
  expect(() => classFor("not-a-handle")).toThrow();
});

test("a class list with no thread token yields null", () => {
  expect(handleFromClassList(["measure", "zthread"])).toBe(null);
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm vitest run tools/newsprint/web/thread-class.test.ts`
Expected: FAIL — `Failed to resolve import "./thread-class.ts"`.

- [ ] **Step 3: Implement**

```typescript
// tools/newsprint/web/thread-class.ts
import { parsePositionId } from "@zettel/model";

// THE IDENTITY CHANNEL. A `Decoration` is `{from, to, className}` and nothing else -- there is
// no attribute channel from a decoration through view-dom (row 12's finding, unchanged). So a
// thread's identity travels in its own class TOKEN, and the generic class carries every style
// rule.
//
// This is boring on purpose, and the record's grammar is what makes it boring: a thread handle
// is an ADR-014 position id, `${counter}.${toBase64Url(agent)}` (packages/model/src/ids.ts),
// so the alphabet is [0-9]+ "." [A-Za-z0-9_-]+. A seat's slash never survives into the handle;
// the dot is the only character hostile to CSS, and it is hostile ONLY to `.`-form selectors,
// which is why this module emits `[class~="..."]` instead. Whitespace -- the one character
// that would break word-matching -- is unrepresentable in a handle.
export const THREAD_CLASS = "zthread";
const PREFIX = `${THREAD_CLASS}-`;

// Refuse rather than encode. `parsePositionId` is the record's own validator (it throws on a
// malformed token), and the whitespace check is belt-and-braces for the ONE property
// `[class~=]` depends on -- if the handle grammar ever widens, this fails loudly here rather
// than silently matching a neighbouring thread's span.
const assertUsable = (handle: string): void => {
  if (/\s/.test(handle)) throw new Error(`thread-class: handle contains whitespace, which [class~=] cannot address: ${JSON.stringify(handle)}`);
  parsePositionId(handle); // throws on a malformed handle
};

export const classFor = (handle: string): string => {
  assertUsable(handle);
  return `${THREAD_CLASS} ${PREFIX}${handle}`;
};

// Attribute-WORD matching: no CSS escaping, and never the `.379\.anVsaWFu` problem.
export const selectorFor = (handle: string): string => {
  assertUsable(handle);
  return `[class~="${PREFIX}${handle}"]`;
};

export const handleFromClassList = (list: DOMTokenList | readonly string[]): string | null => {
  const tokens = Array.isArray(list) ? list : [...(list as DOMTokenList)];
  for (const t of tokens) if (t.startsWith(PREFIX) && t.length > PREFIX.length) return t.slice(PREFIX.length);
  return null;
};
```

- [ ] **Step 4: Run to green**

Run: `pnpm vitest run tools/newsprint/web/thread-class.test.ts`
Expected: 5 passed.

- [ ] **Step 5: Mutation — prove the selector test guards the selector**

Temporarily change `selectorFor` to `` `.${PREFIX}${handle}` ``. Run the file.
Expected: the "selection is attribute-word matching" test FAILS and the other four pass.
Revert the mutation.

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/thread-class.ts tools/newsprint/web/thread-class.test.ts
git commit -m "feat(newsprint): the thread identity channel — a class token, not an attribute"
```

---

### Task 3: `threads.ts` — states, counts, decorations

Spec § 4.5. All three states come from `readThreads`; the counts are PROPERTY counts.

**Files:**
- Create: `tools/newsprint/web/threads.ts`
- Test: `tools/newsprint/web/threads.test.ts`

**Interfaces:**
- Consumes: `classFor` (Task 2); `readThreads`, `type Thread` from `@zettel/marginalia`;
  `type Decoration` from `@zettel/projection`.
- Produces:
  - `interface ThreadView { thread: Thread; open: boolean; orphaned: boolean; resolved: boolean }`
  - `classify(doc: Doc): { open: ThreadView[]; group: ThreadView[]; counts: { resolved: number; orphaned: number } }`
  - `decorationsFor(doc: Doc): Decoration[]`
  - `groupLine(counts: { resolved: number; orphaned: number }): string`
  - `ORPHAN_SENTENCE = "the text this thread pointed at was deleted"`

- [ ] **Step 1: Write the failing test**

```typescript
// tools/newsprint/web/threads.test.ts
import { test, expect } from "vitest";
import { doc, marker, pid, text, serialize } from "@zettel/model";
import { Client } from "../../collab-proto/src/client-core.ts";
import { classify, decorationsFor, groupLine, ORPHAN_SENTENCE } from "./threads.ts";

const PROSE = "Zettel is a rich text editing framework that is different.";

// A record with three threads: one open, one resolved-with-live-anchor, one that is BOTH
// resolved and orphaned -- the shape the real record actually holds (379.anVsaWFu).
const seeded = () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const open = c.comment(1, 7, 1_785_000_000_000).handle;              // "Zettel"
  const resolved = c.comment(13, 17, 1_785_000_000_001).handle;        // "rich"
  c.resolve(resolved, 1_785_000_000_002);
  const both = c.comment(18, 22, 1_785_000_000_003).handle;            // "text"
  c.resolve(both, 1_785_000_000_004);
  // Kill the third thread's anchored text -- the orphan-making edit, through the Client's own
  // delete verb (never a hand-forged txn). The verb is `deleteRange`, NOT `delete`.
  c.deleteRange(18, 4, 1_785_000_000_005);
  return { c, open, resolved, both };
};

test("the fixture really produces a collapsed anchor — prove the fixture first", () => {
  const { c, both } = seeded();
  const t = classify(c.doc).group.find((v) => v.thread.handle === both)!;
  expect(t.thread.anchor).not.toBe(null);
  expect(t.thread.anchor!.to, "an orphan is zero-width, not null (F2)").toBe(t.thread.anchor!.from);
  expect(t.thread.anchorText).toBe("");
});

test("open threads are in the rail; resolved and orphaned are in the group", () => {
  const { c, open, resolved, both } = seeded();
  const r = classify(c.doc);
  expect(r.open.map((v) => v.thread.handle)).toEqual([open]);
  expect(r.group.map((v) => v.thread.handle).sort()).toEqual([resolved, both].sort());
});

// THE NON-OBVIOUS ONE. A thread that is resolved AND orphaned is listed ONCE and counted in
// BOTH numbers. Under a partition with resolved winning, the real record's line would read
// "0 orphaned" while an orphan sat in the list -- the lie of omission the ruling exists to
// prevent.
test("counts are property counts, not a partition", () => {
  const { c } = seeded();
  const r = classify(c.doc);
  expect(r.group.length, "listed once").toBe(2);
  expect(r.counts).toEqual({ resolved: 2, orphaned: 1 });
  expect(groupLine(r.counts)).toBe("2 resolved · 1 orphaned");
});

test("the group line uses the published word", () => {
  expect(groupLine({ resolved: 3, orphaned: 1 })).toBe("3 resolved · 1 orphaned");
  for (const banned of ["detached", "dead", "lost", "broken"]) {
    expect(groupLine({ resolved: 1, orphaned: 1 })).not.toContain(banned);
    expect(ORPHAN_SENTENCE).not.toContain(banned);
  }
});

test("only open, anchored threads paint — a zero-width anchor paints nothing", () => {
  const { c, open } = seeded();
  const decs = decorationsFor(c.doc);
  expect(decs.length).toBe(1);
  expect(decs[0]!.className).toContain(`zthread-${open}`);
  expect(decs[0]!.to).toBeGreaterThan(decs[0]!.from);
});

test("a retracted thread is in neither list", () => {
  const { c, open } = seeded();
  c.retractThread(open, 1_785_000_000_006);
  const r = classify(c.doc);
  expect(r.open).toEqual([]);
  expect(r.group.some((v) => v.thread.handle === open)).toBe(false);
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm vitest run tools/newsprint/web/threads.test.ts`
Expected: FAIL — cannot resolve `./threads.ts`.

- [ ] **Step 3: Implement**

```typescript
// tools/newsprint/web/threads.ts
import type { Doc } from "@zettel/model";
import type { Decoration } from "@zettel/projection";
import { readThreads, type Thread } from "@zettel/marginalia";
import { classFor } from "./thread-class.ts";

// THE THREE STATES, one predicate each, all from `readThreads`.
//
// An ORPHAN is ZERO-WIDTH, not null: readThreads resolves a dead anchor to its collapse point
// (measured on the real record -- thread 379.anVsaWFu, {from:1125,to:1125}, anchorText ""), so
// the predicate is `to === from` and never `anchor === null`.
export interface ThreadView {
  readonly thread: Thread;
  readonly open: boolean;
  readonly orphaned: boolean;
  readonly resolved: boolean;
}

export const ORPHAN_SENTENCE = "the text this thread pointed at was deleted";

const viewOf = (t: Thread): ThreadView => {
  const orphaned = t.anchor === null || t.anchor.to === t.anchor.from;
  return { thread: t, orphaned, resolved: t.resolved, open: !t.resolved && !orphaned };
};

export const classify = (d: Doc): {
  open: ThreadView[];
  group: ThreadView[];
  counts: { resolved: number; orphaned: number };
} => {
  // `readThreads` already hides retracted threads by default; that default is the policy.
  const views = readThreads(d).map(viewOf);
  const group = views.filter((v) => !v.open);
  return {
    open: views.filter((v) => v.open),
    group,
    // PROPERTY counts, not a partition: a thread that is both resolved and orphaned is listed
    // ONCE (above) and counted TWICE (here). A partition with resolved winning would report
    // "0 orphaned" on a record that holds an orphan -- see threads.test.ts.
    counts: {
      resolved: group.filter((v) => v.resolved).length,
      orphaned: group.filter((v) => v.orphaned).length,
    },
  };
};

// "3 resolved · 1 orphaned" -- the published word (docs/discourse.md:220), never "detached".
export const groupLine = (counts: { resolved: number; orphaned: number }): string =>
  `${counts.resolved} resolved · ${counts.orphaned} orphaned`;

export const decorationsFor = (d: Doc): Decoration[] =>
  classify(d).open.flatMap((v) =>
    v.thread.anchor ? [{ from: v.thread.anchor.from, to: v.thread.anchor.to, className: classFor(v.thread.handle) }] : [],
  );
```

- [ ] **Step 4: Run to green**

Run: `pnpm vitest run tools/newsprint/web/threads.test.ts`
Expected: 6 passed. The Client verbs used here are `comment`, `resolve`, `deleteRange` and
`retractThread` — those exact names, verified against `tools/collab-proto/src/client-core.ts`.

- [ ] **Step 5: Mutation — prove the counts test guards the counts**

Change `counts` to a partition (`orphaned: group.filter((v) => v.orphaned && !v.resolved).length`).
Expected: "counts are property counts" FAILS (`1` → `0`); every other test passes. Revert.

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/threads.ts tools/newsprint/web/threads.test.ts
git commit -m "feat(newsprint): thread states — an orphan is zero-width, and the counts are properties"
```

---

### Task 4: Threads become VISIBLE — the inversion of `marginalia-invisible` (G1)

P2: the gate that hides becomes the gate that shows, and it must be **proven red against
current newsprint before the fix**.

**Files:**
- Create: `tools/newsprint/web/marginalia.ts`
- Create: `tools/newsprint/web/marginalia-visible.test.ts`
- Modify: `tools/newsprint/web/main.ts`
- Modify: `tools/newsprint/web/index.html`
- Modify: `tools/newsprint/web/newsprint.css`

**Interfaces:**
- Consumes: `decorationsFor`, `classify`, `groupLine` (Task 3); `selectorFor` (Task 2).
- Produces: `renderMarginalia(opts: { doc: Doc; host: HTMLElement; railEl: HTMLElement; onOpen(handle: string): void }): void`
  — reads the doc, fills the rail, and returns nothing. Task 5 replaces its placement with
  measured geometry; Task 6 gives `onOpen` a real pane.

- [ ] **Step 1: Write the failing gate FIRST, and run it against untouched newsprint**

```typescript
// @vitest-environment jsdom
// tools/newsprint/web/marginalia-visible.test.ts
import { test, expect } from "vitest";
import { createEditor } from "@zettel/editor";
import { doc, marker, pid, text, serialize } from "@zettel/model";
import { isBodyBlock } from "@zettel/marginalia";
import { Client } from "../../collab-proto/src/client-core.ts";
import { decorationsFor } from "./threads.ts";
import { selectorFor } from "./thread-class.ts";

// THE INVERSION OF marginalia-invisible.test.ts. That file gates the comment REGION staying
// out of the body text, and every one of its assertions still holds -- hiding the region is
// not the same claim as hiding the conversation. This gates the other half: an anchored
// thread is VISIBLE in the reading column, and addressable by its own handle.
const PROSE = "Zettel is a rich text editing framework that is different.";

const commented = () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1 + PROSE.indexOf("rich"), 1 + PROSE.indexOf("rich") + 4, 1_785_000_000_000);
  c.reply(handle, "a reply from a summoned agent", 1_785_000_000_001);
  return { c, handle };
};

test("an anchored thread paints a span carrying its own handle", () => {
  const { c, handle } = commented();
  const root = document.createElement("div");
  document.body.appendChild(root);
  // The SAME options main.ts mounts with, plus the decorations seam.
  const ed = createEditor({ agent: "julian", doc: c.doc, showBlock: isBodyBlock, decorations: decorationsFor }).mount(root);
  try {
    const painted = root.querySelectorAll(selectorFor(handle));
    expect(painted.length, "the thread's anchor is painted and addressable").toBeGreaterThan(0);
    expect([...painted].map((e) => e.textContent).join("")).toBe("rich");
    // The hiding gates' own claims, restated here so this file cannot drift from them.
    expect(root.textContent).toBe(PROSE);
    expect(root.textContent).not.toContain("￼");
  } finally {
    ed.destroy();
    root.remove();
  }
});
```

- [ ] **Step 2: Run it — it must be RED for the right reason**

Run: `pnpm vitest run tools/newsprint/web/marginalia-visible.test.ts`
Expected: FAIL at `painted.length` (`0` is not greater than `0`) — **not** an import error and
**not** a crash. If it fails any other way, the gate is not yet testing what it claims.

- [ ] **Step 3: Make it pass by wiring the seam into the real surface**

In `tools/newsprint/web/main.ts`, add the import and one option:

```typescript
import { decorationsFor } from "./threads.ts";
// …
  editor = createEditor({
    agent: AGENT, doc: client.doc, alloc, showBlock: isBodyBlock,
    // The comment REGION still does not render (showBlock, above) -- but the conversation
    // anchored in the body now does. `decorations` is view-dom's own existing option, re-read
    // on every project() call, so an anchor keeps painting across edits without any
    // book-keeping here.
    decorations: decorationsFor,
  }).mount($("editor"));
```

- [ ] **Step 4: Run to green**

Run: `pnpm vitest run tools/newsprint/web`
Expected: the new gate passes; **all eight** of `marginalia-invisible.test.ts` still pass.

- [ ] **Step 5: Add the rail host and the group line**

`index.html` — add beside the measure (the rail is a sibling of the editor, never inside it,
or the mount would reconcile it away):

```html
    <!-- The rail: indicators for open threads, and the group line for the rest. Outside
         #editor by construction -- anything inside the mount host belongs to the model. -->
    <aside id="rail" aria-label="conversation"></aside>
```

`marginalia.ts` — the one render entry:

```typescript
// tools/newsprint/web/marginalia.ts
import type { Doc } from "@zettel/model";
import { classify, groupLine, type ThreadView } from "./threads.ts";

// The rail's DOM, rebuilt per render. This is safe for the RAIL (it holds no user input); the
// composer is the opposite case and is never rebuilt -- see composer.ts.
const indicator = (v: ThreadView, onOpen: (handle: string) => void): HTMLElement => {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "rail-card";
  el.dataset["thread"] = v.thread.handle;
  const excerpt = document.createElement("span");
  excerpt.className = "rail-excerpt";
  excerpt.textContent = v.thread.anchorText;
  const meta = document.createElement("span");
  meta.className = "rail-meta";
  const n = v.thread.replies.length;
  meta.textContent = `${v.thread.replies[0]?.author ?? ""} · ${n} ${n === 1 ? "reply" : "replies"}`;
  el.append(excerpt, meta);
  el.addEventListener("click", () => onOpen(v.thread.handle));
  return el;
};

export const renderMarginalia = (opts: {
  doc: Doc;
  railEl: HTMLElement;
  onOpen: (handle: string) => void;
}): void => {
  const { open, group, counts } = classify(opts.doc);
  opts.railEl.replaceChildren();
  for (const v of open) opts.railEl.append(indicator(v, opts.onOpen));
  if (group.length === 0) return;

  // The group EXPANDS. A line reading "1 orphaned" that cannot open is the marginalia-invisible
  // sin at one remove: the surface admits the record holds something and still will not show
  // it. Flat list, dimming as the only per-state treatment -- no pagination, no reordering.
  const details = document.createElement("details");
  details.className = "rail-group";
  const summary = document.createElement("summary");
  summary.textContent = groupLine(counts);
  details.append(summary);
  for (const v of group) {
    const el = indicator(v, opts.onOpen);
    el.classList.add(v.resolved ? "is-resolved" : "is-orphaned");
    if (v.orphaned) el.querySelector(".rail-excerpt")!.textContent = "";
    details.append(el);
  }
  opts.railEl.append(details);
};
```

Wire it in `main.ts` after mount, and on every change:

```typescript
import { renderMarginalia } from "./marginalia.ts";
// …after `editor = createEditor(...).mount($("editor"))`:
  const paint = (): void => renderMarginalia({
    doc: editor!.doc,
    railEl: $("rail"),
    onOpen: (handle) => { openThread = handle; paint(); }, // Task 6 gives this a pane
  });
  paint();
  // `subscribe` fires on every doc change, local or applied-from-a-peer, AFTER the DOM is
  // reconciled -- which is exactly when a rect is measurable (F3: no rAF needed).
  editor.subscribe(paint);
```

Add the CSS in `newsprint.css` (rail column beside `.measure`, `.zthread` a quiet underline,
`.rail-group[open]` fading its children in — the house fade).

- [ ] **Step 6: Test the rail renders both halves**

Add to `marginalia-visible.test.ts`:

```typescript
test("open threads are indicators; resolved and orphaned are behind the group line", () => {
  const { c, handle } = commented();
  const second = c.comment(1, 7, 1_785_000_000_002).handle;
  c.resolve(second, 1_785_000_000_003);
  const railEl = document.createElement("aside");
  document.body.appendChild(railEl);
  const opened: string[] = [];
  renderMarginalia({ doc: c.doc, railEl, onOpen: (h) => opened.push(h) });
  try {
    expect(railEl.querySelectorAll(":scope > .rail-card").length, "one open indicator").toBe(1);
    const details = railEl.querySelector("details.rail-group")!;
    expect(details.querySelector("summary")!.textContent).toBe("1 resolved · 0 orphaned");
    // EVERY entry opens, exactly as any thread does -- the expansion is item 6's floor.
    (details.querySelector(".rail-card") as HTMLElement).click();
    expect(opened).toEqual([second]);
    (railEl.querySelector(":scope > .rail-card") as HTMLElement).click();
    expect(opened).toEqual([second, handle]);
  } finally { railEl.remove(); }
});
```

Run: `pnpm vitest run tools/newsprint/web` — expected: green.

- [ ] **Step 7: Commit**

```bash
git add tools/newsprint/web/marginalia.ts tools/newsprint/web/marginalia-visible.test.ts tools/newsprint/web/main.ts tools/newsprint/web/index.html tools/newsprint/web/newsprint.css
git commit -m "feat(newsprint): threads are visible — the gate that hid them now shows them"
```

---

### Task 5: The rail measures the UNION of a thread's spans (F1, G3)

19 of 26 anchors on the real record paint as several adjacent spans (max 11), because other
marks split the run. Measuring the first span alone is wrong on 73% of that record.

**Files:**
- Create: `tools/newsprint/web/rail.ts`
- Test: `tools/newsprint/web/rail.test.ts`
- Modify: `tools/newsprint/web/marginalia.ts`

**Interfaces:**
- Consumes: `selectorFor` (Task 2); `layoutRail`, `type Card`, `type Placed` from `@zettel/marginalia`.
- Produces:
  - `interface Box { readonly top: number; readonly bottom: number }`
  - `unionBox(rects: readonly { top: number; bottom: number; height: number }[]): Box | null`
  - `measureAnchors(host: HTMLElement, handles: readonly string[], scrollY: number): Map<string, Box>`
  - `placeCards(boxes: Map<string, Box>, order: readonly string[], heights: Map<string, number>, active: string | null, gap: number): Placed[]`

- [ ] **Step 1: Write the failing test**

```typescript
// tools/newsprint/web/rail.test.ts
import { test, expect } from "vitest";
import { unionBox, placeCards } from "./rail.ts";

// F1, as a pure function: an anchor split across 11 sibling spans has ONE box, and it is the
// union. jsdom reports every rect as zero, so the geometry itself is gated in Chromium
// (e2e/conversation.e2e.ts) -- what is testable here is the arithmetic, fed the numbers a real
// browser produced on the homepage record.
test("the union spans every painted fragment, not the first", () => {
  const rects = [
    { top: 924, bottom: 947, height: 23 },
    { top: 947, bottom: 970, height: 23 },
    { top: 970, bottom: 993, height: 23 },
  ];
  expect(unionBox(rects)).toEqual({ top: 924, bottom: 993 });
});

// A whitespace-only span paints no box in Blink (row 16's failure class, met again in the
// probe). A zero-height rect must not drag the union up.
test("zero-height fragments are ignored, not averaged in", () => {
  expect(unionBox([{ top: 0, bottom: 0, height: 0 }, { top: 500, bottom: 523, height: 23 }]))
    .toEqual({ top: 500, bottom: 523 });
});

test("no measurable fragment yields null — never 0", () => {
  expect(unionBox([])).toBe(null);
  expect(unionBox([{ top: 0, bottom: 0, height: 0 }])).toBe(null);
});

test("cards are placed from their union tops, in order, without overlapping", () => {
  const boxes = new Map([["a", { top: 100, bottom: 120 }], ["b", { top: 110, bottom: 130 }]]);
  const heights = new Map([["a", 60], ["b", 60]]);
  const placed = placeCards(boxes, ["a", "b"], heights, null, 8);
  expect(placed[0]!.y).toBe(100);
  expect(placed[1]!.y).toBeGreaterThanOrEqual(placed[0]!.y + 60 + 8);
});

test("an unmeasurable thread is not placed at 0 — it is not placed at all", () => {
  const placed = placeCards(new Map([["a", { top: 300, bottom: 320 }]]), ["ghost", "a"], new Map([["a", 40], ["ghost", 40]]), null, 8);
  expect(placed.map((p) => p.id)).toEqual(["a"]);
});
```

- [ ] **Step 2: Run and watch it fail**

Run: `pnpm vitest run tools/newsprint/web/rail.test.ts` — expected: cannot resolve `./rail.ts`.

- [ ] **Step 3: Implement**

```typescript
// tools/newsprint/web/rail.ts
import { layoutRail, type Card, type Placed } from "@zettel/marginalia";
import { selectorFor } from "./thread-class.ts";

export interface Box { readonly top: number; readonly bottom: number }

// MEASURE A SPAN, NEVER A COLLAPSED RANGE (row 16), and measure ALL of them (F1): 19 of 26
// anchors on the real record paint as adjacent siblings because other marks split the run --
// max 11 fragments for one anchor. A zero-height fragment is a whitespace-only span, which
// paints no box in Blink; it is dropped rather than allowed to drag the union to the top.
export const unionBox = (rects: readonly { top: number; bottom: number; height: number }[]): Box | null => {
  const real = rects.filter((r) => r.height > 0);
  if (real.length === 0) return null;
  return { top: Math.min(...real.map((r) => r.top)), bottom: Math.max(...real.map((r) => r.bottom)) };
};

export const measureAnchors = (host: HTMLElement, handles: readonly string[], scrollY: number): Map<string, Box> => {
  const out = new Map<string, Box>();
  for (const h of handles) {
    const els = [...host.querySelectorAll<HTMLElement>(selectorFor(h))];
    const box = unionBox(els.map((e) => e.getBoundingClientRect()));
    if (box) out.set(h, { top: box.top + scrollY, bottom: box.bottom + scrollY });
  }
  return out;
};

// `layoutRail` (packages/marginalia) is the packing pass, already pure and already tested. Its
// contract: input MUST be sorted ascending by anchorY, and at most one card is `active`.
export const placeCards = (
  boxes: Map<string, Box>, order: readonly string[], heights: Map<string, number>,
  active: string | null, gap: number,
): Placed[] => {
  const cards: Card[] = order
    .flatMap((id) => { const b = boxes.get(id); return b ? [{ id, anchorY: b.top, height: heights.get(id) ?? 0, ...(id === active ? { active: true } : {}) }] : []; })
    .sort((a, b) => a.anchorY - b.anchorY);
  return layoutRail(cards, gap);
};
```

- [ ] **Step 4: Run to green**

Run: `pnpm vitest run tools/newsprint/web/rail.test.ts` — expected: 5 passed.

- [ ] **Step 5: Use it in `marginalia.ts`**

After appending the indicators, measure and position them absolutely:

```typescript
  // Placement happens AFTER the cards are in the DOM (their heights are needed) and in the
  // SAME turn as the render -- mount re-renders synchronously, so a rect measured now is the
  // rect the reader sees (F3).
  const handles = open.map((v) => v.thread.handle);
  const boxes = measureAnchors(opts.editorEl, handles, window.scrollY);
  const heights = new Map(handles.map((h) => [h, (opts.railEl.querySelector(`[data-thread="${h}"]`) as HTMLElement | null)?.offsetHeight ?? 0]));
  for (const p of placeCards(boxes, handles, heights, opts.activeHandle, 8)) {
    const el = opts.railEl.querySelector<HTMLElement>(`[data-thread="${p.id}"]`)!;
    el.style.position = "absolute";
    el.style.top = `${p.y}px`;
  }
  // An open thread with no measurable anchor is not placed at 0 (row 16's defect was a 0 that
  // looked like a position). It falls back to the group's own honesty: it is hidden from the
  // rail's absolute layer, and its conversation stays reachable through the group list.
  for (const h of handles) if (!boxes.has(h)) opts.railEl.querySelector<HTMLElement>(`[data-thread="${h}"]`)!.hidden = true;
```

`renderMarginalia`'s options gain `editorEl: HTMLElement` and `activeHandle: string | null`;
update `main.ts`'s call site.

- [ ] **Step 6: Run everything**

Run: `pnpm vitest run tools/newsprint/web` — expected: green (jsdom rects are all zero, so
every indicator is `hidden` there; the visible-rail assertions in Task 4 query the DOM, not
visibility, and still pass).

- [ ] **Step 7: Commit**

```bash
git add tools/newsprint/web/rail.ts tools/newsprint/web/rail.test.ts tools/newsprint/web/marginalia.ts tools/newsprint/web/main.ts
git commit -m "feat(newsprint): the rail measures the union of an anchor's spans, never the first"
```

---

### Task 6: The pane — Study, one mode

**Files:**
- Create: `tools/newsprint/web/pane.ts`
- Test: `tools/newsprint/web/pane.test.ts`
- Modify: `tools/newsprint/web/index.html`, `main.ts`, `newsprint.css`

**Interfaces:**
- Consumes: `ThreadView` (Task 3), `ORPHAN_SENTENCE` (Task 3); `blockToHtml` from `@zettel/marginalia`.
- Produces: `renderPane(opts: { view: ThreadView | null; paneEl: HTMLElement; onResolve(handle: string): void; onReopen(handle: string): void; onClose(): void }): void`
  — renders header + excerpt + replies ONLY. It must never touch `#composer` (Task 7).

- [ ] **Step 1: Write the failing test**

```typescript
// @vitest-environment jsdom
// tools/newsprint/web/pane.test.ts
import { test, expect } from "vitest";
import { doc, marker, pid, text, serialize } from "@zettel/model";
import { Client } from "../../collab-proto/src/client-core.ts";
import { classify, ORPHAN_SENTENCE } from "./threads.ts";
import { renderPane } from "./pane.ts";

const PROSE = "Zettel is a rich text editing framework that is different.";
const paneEl = (): HTMLElement => { const el = document.createElement("div"); document.body.append(el); return el; };

test("a thread's replies are readable in the pane, in order, with their authors", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, 1_785_000_000_000);
  c.reply(handle, "Is this the strongest form?", 1_785_000_000_001);
  const el = paneEl();
  const view = classify(c.doc).open.find((v) => v.thread.handle === handle)!;
  renderPane({ view, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(el.querySelector(".pane-excerpt")!.textContent).toBe("“Zettel”");
  expect(el.textContent).toContain("Is this the strongest form?");
  expect(el.textContent).toContain("julian");
});

// THE PIN: an orphan's pane must say something TRUE about what its anchor pointed at. The
// record stores no excerpt (CommentProps is {resolved, resolvedBy, reactions}), so the
// sentence is not a fallback -- it is the only honest thing available, and it must never be
// silence and never an invented location.
test("an orphan's pane says what happened, and shows no location", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(13, 17, 1_785_000_000_000);
  c.reply(handle, "this one outlives its text", 1_785_000_000_001);
  c.deleteRange(13, 4, 1_785_000_000_002);
  const view = classify(c.doc).group.find((v) => v.thread.handle === handle)!;
  expect(view.orphaned, "fixture first: the anchor really collapsed").toBe(true);
  const el = paneEl();
  renderPane({ view, paneEl: el, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(el.textContent).toContain(ORPHAN_SENTENCE);
  expect(el.textContent).toContain("this one outlives its text");
  expect(el.querySelector(".pane-excerpt")!.textContent).toBe("");
});

test("a resolved thread offers Reopen, an open one offers Resolve", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const c = new Client("julian", base);
  const { handle } = c.comment(1, 7, 1_785_000_000_000);
  c.reply(handle, "x", 1_785_000_000_001);
  const openEl = paneEl();
  renderPane({ view: classify(c.doc).open[0]!, paneEl: openEl, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(openEl.textContent).toContain("Resolve");
  expect(openEl.textContent).not.toContain("Reopen");

  c.resolve(handle, 1_785_000_000_002);
  const resolvedEl = paneEl();
  renderPane({ view: classify(c.doc).group[0]!, paneEl: resolvedEl, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(resolvedEl.textContent).toContain("Reopen");
});
```

- [ ] **Step 2: Run and watch it fail** — `pnpm vitest run tools/newsprint/web/pane.test.ts`.

- [ ] **Step 3: Implement `pane.ts`**

Render into `paneEl`: a header (`Thread` + the lifecycle action + a close control), a
`.pane-excerpt` (`“…”` when anchored, empty string when orphaned), the orphan sentence in a
`.pane-note` when `view.orphaned`, then one `.turn` per reply — byline (`reply.author`) and
body via `blockToHtml(block)` for each of `reply.blocks`. Skip `reply.deleted` replies.
`view === null` empties the pane and hides it.

- [ ] **Step 4: Run to green**, then **Step 5: mutation** — delete the `view.orphaned` branch;
expected: only the orphan test fails. Revert.

- [ ] **Step 6: Wire into `main.ts`** — `#pane` host in `index.html` (a sibling of `#rail`),
`activeHandle` state, `onOpen` sets it and repaints, `onClose` clears it.

- [ ] **Step 7: Commit**

```bash
git add tools/newsprint/web/pane.ts tools/newsprint/web/pane.test.ts tools/newsprint/web/main.ts tools/newsprint/web/index.html tools/newsprint/web/newsprint.css
git commit -m "feat(newsprint): the Study pane — and an orphan that says what happened"
```

---

### Task 7: The composer — draft-then-submit, never rebuilt (P3, G5)

Row 15 shape (b). The failure this prevents was observed in the wild: a render landed
mid-compose and the node holding a half-typed draft was replaced; the draft was simply gone.

**Files:**
- Create: `tools/newsprint/web/composer.ts`
- Test: `tools/newsprint/web/composer.test.ts`
- Modify: `tools/newsprint/web/pane.ts` (must NOT own the composer node), `main.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces:
  - `interface Composer { el: HTMLElement; setThread(handle: string | null): void; draftOf(handle: string): string; focus(): void }`
  - `createComposer(opts: { onSend(handle: string, text: string): void }): Composer`

- [ ] **Step 1: Write the failing test**

```typescript
// @vitest-environment jsdom
// tools/newsprint/web/composer.test.ts
import { test, expect } from "vitest";
import { createComposer } from "./composer.ts";

const mounted = () => {
  const sent: { handle: string; text: string }[] = [];
  const c = createComposer({ onSend: (handle, text) => sent.push({ handle, text }) });
  document.body.append(c.el);
  c.setThread("149.anVsaWFu");
  return { c, sent, ta: c.el.querySelector("textarea")! };
};

// THE ONE THAT MATTERS. A remote txn arriving mid-compose triggers a full repaint of the
// surface; the composer subtree must be untouched by it, because the draft lives in that node
// and nowhere else. Shape (a) -- refocus after rebuild -- would not have saved the text.
test("a repaint mid-compose does not touch the draft or the caret", () => {
  const { c, ta } = mounted();
  ta.value = "half a thought";
  ta.focus();
  ta.setSelectionRange(4, 4);
  const node = c.el.querySelector("textarea");

  c.setThread("149.anVsaWFu"); // the repaint: same thread, re-rendered surface

  expect(c.el.querySelector("textarea"), "the SAME node, not a replacement").toBe(node);
  expect(ta.value).toBe("half a thought");
  expect(document.activeElement).toBe(ta);
  expect(ta.selectionStart).toBe(4);
});

test("after Send the caret is still in the composer and the field is empty", () => {
  const { c, sent, ta } = mounted();
  ta.value = "a reply";
  ta.focus();
  (c.el.querySelector(".composer-send") as HTMLElement).click();
  expect(sent).toEqual([{ handle: "149.anVsaWFu", text: "a reply" }]);
  expect(ta.value).toBe("");
  expect(document.activeElement, "the next reply costs a word, not a click").toBe(ta);
});

test("drafts are per-thread and survive switching away and back", () => {
  const { c, ta } = mounted();
  ta.value = "draft for A";
  c.setThread("222.anVsaWFu");
  expect(ta.value).toBe("");
  c.setThread("149.anVsaWFu");
  expect(ta.value).toBe("draft for A");
});

test("Enter sends, Shift+Enter makes a newline", () => {
  const { c, sent, ta } = mounted();
  ta.value = "one";
  ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }));
  expect(sent).toEqual([]);
  ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(sent).toEqual([{ handle: "149.anVsaWFu", text: "one" }]);
});

test("an empty draft sends nothing", () => {
  const { c, sent, ta } = mounted();
  ta.value = "   ";
  (c.el.querySelector(".composer-send") as HTMLElement).click();
  expect(sent).toEqual([]);
});
```

- [ ] **Step 2: Run and watch it fail.**

- [ ] **Step 3: Implement** — build the subtree ONCE in `createComposer`; `setThread` only
swaps `textarea.value` (saving the outgoing thread's draft into a `Map<string,string>`) and
never re-creates a node. Restore focus and selection only when the node already had focus.
`onSend` fires with the trimmed value; the field clears; focus stays.

- [ ] **Step 4: Run to green.**

- [ ] **Step 5: Mutation — prove the survival test guards the right line.** Change `setThread`
to `this.el.replaceChildren(buildSubtree())`. Expected: the repaint test fails on the SAME-node
assertion; the others may still pass. Revert.

- [ ] **Step 6: Wire into `main.ts`** — the composer is created once at boot, appended INSIDE
`#pane` but rendered independently: `renderPane` writes only into `#pane-body`, never
`#pane-composer`. Add an assertion to `pane.test.ts` that `renderPane` leaves a pre-existing
`#pane-composer` child untouched (same node identity after a render).

- [ ] **Step 7: Commit**

```bash
git add tools/newsprint/web/composer.ts tools/newsprint/web/composer.test.ts tools/newsprint/web/pane.ts tools/newsprint/web/pane.test.ts tools/newsprint/web/main.ts
git commit -m "feat(newsprint): the composer keeps the pen — the subtree is never rebuilt"
```

---

### Task 8: The write path — one door, and the allocator gate (G6, G9)

Two allocators under one seat is the collision class M1's `seatAllocator` exists to prevent.
`applyExternal` feeds ids to `alloc.observe` (`packages/view-dom/src/mount.ts:114`), which
closes it — **provided every client-minted txn goes through it**.

**Files:**
- Create: `tools/newsprint/web/writes.ts`
- Test: `tools/newsprint/web/writes.test.ts`
- Modify: `tools/newsprint/web/main.ts`

**Interfaces:**
- Consumes: `Client` (`comment(from,to,time?) → {file,handle}`, `reply(handle,markdown,time?,seats?) → TxnFile`,
  `resolve(handle,time?) → TxnFile`); `txnFromJson`, `txnOf` from `tools/collab-proto/src/txn-io.ts`;
  `CommitScheduler` (`flush()`, `pendingCount()`).
- Produces:
  - `interface WriteDeps { client: Client; editor: Editor; scheduler: CommitScheduler; post(file: {name:string;json:string}): void }`
  - `createWriter(deps: WriteDeps)` → `{ comment(from,to): string; reply(handle,text): void; resolve(handle): void; reopen(handle): void }`

- [ ] **Step 1: Write the failing test**

```typescript
// tools/newsprint/web/writes.test.ts
import { test, expect } from "vitest";
import { doc, marker, pid, text, serialize, materialize } from "@zettel/model";
import { createEditor } from "@zettel/editor";
import { isBodyBlock } from "@zettel/marginalia";
import { Client } from "../../collab-proto/src/client-core.ts";
import { createWriter } from "./writes.ts";

// THE COLLISION CLASS. Under M1 only the editor minted ids for the seat. M2 makes the Client
// mint too (thread islands, reply blocks, mark ids) -- two allocators, one agent. The editor's
// allocator learns about the Client's ids ONLY through applyExternal's clock advance, so a
// write path that posts without applying is a duplicate-id generator with a latency fuse.
// EVERY position id the seat has consumed. A TextRun carries `startId` and spans one counter
// PER CHARACTER (packages/model/src/runs.ts:10) -- a helper that reads `.id` off every run
// would crash on text and, worse, would compare only the run's first counter, missing exactly
// the overlap this gate exists to catch.
const idsUnder = (d: import("@zettel/model").Doc, agent: string): string[] => {
  const out: string[] = [];
  for (const r of d.store.runs()) {
    if (r.kind === "text") {
      if (r.startId.agent !== agent) continue;
      for (let i = 0; i < r.text.length; i++) out.push(`${agent}/${r.startId.counter + i}`);
    } else if (r.id.agent === agent) out.push(`${agent}/${r.id.counter}`);
  }
  return out;
};

test("minting a thread then typing produces no duplicate ids under the seat", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "Zettel is different.")));
  const client = new Client("julian", base);
  const root = document.createElement("div");
  const editor = createEditor({ agent: "julian", doc: client.doc, showBlock: isBodyBlock }).mount(root);
  const posted: { name: string }[] = [];
  const writer = createWriter({
    client, editor, post: (f) => posted.push(f),
    scheduler: { flush: () => {}, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
  });

  writer.comment(1, 7);
  editor.type("!");

  const ids = idsUnder(editor.doc, "julian");
  expect(new Set(ids).size, `duplicate ids under one seat: ${ids.length - new Set(ids).size}`).toBe(ids.length);
  expect(posted.length, "the write reached the wire").toBe(1);
  expect(materialize(editor.doc)).toContain("!");
  editor.destroy();
});

// The other half of the same seam: a write built against a STALE client doc anchors the wrong
// text. The scheduler batches local edits for ~500ms, so the client's doc can lag the editor's
// by a burst of typing -- the writer must flush before it mints.
test("a pending local burst is flushed before a thread is minted", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "Zettel is different.")));
  const client = new Client("julian", base);
  const root = document.createElement("div");
  const editor = createEditor({ agent: "julian", doc: client.doc, showBlock: isBodyBlock }).mount(root);
  let flushed = 0;
  const writer = createWriter({
    client, editor, post: () => {},
    scheduler: { flush: () => { flushed++; }, pendingCount: () => 0, onCommit: () => {}, setComposing: () => {} },
  });
  writer.comment(1, 7);
  expect(flushed, "flush precedes every mint").toBe(1);
  editor.destroy();
});

test("a mint is refused while an IME composition is open, rather than anchored against a stale doc", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "Zettel is different.")));
  const client = new Client("julian", base);
  const root = document.createElement("div");
  const editor = createEditor({ agent: "julian", doc: client.doc, showBlock: isBodyBlock }).mount(root);
  const writer = createWriter({
    client, editor, post: () => {},
    // flush() is a deliberate no-op while composing (commit-scheduler.ts), so pending work
    // survives the flush -- which is exactly the signal that the doc is not safe to anchor to.
    scheduler: { flush: () => {}, pendingCount: () => 1, onCommit: () => {}, setComposing: () => {} },
  });
  expect(() => writer.comment(1, 7)).toThrow(/composition|pending/i);
  editor.destroy();
});
```

- [ ] **Step 2: Run and watch it fail.**

- [ ] **Step 3: Implement `writes.ts`** — every verb: `scheduler.flush()`, then throw if
`scheduler.pendingCount() > 0`, then call the `Client` verb, then `post(file)`, then
`editor.applyExternal(txnOf(txnFromJson(file.json)))`. `reopen` uses the Client's resolve-false
verb if one exists; if it does not, add `Client.reopen` mirroring `resolve` with
`setResolved(..., false)` in `@zettel/marginalia` as `buildReopen` — **that is D2's "if free";
if it needs more than a sibling builder plus its gate, stop and board it.**

- [ ] **Step 4: Run to green.**

- [ ] **Step 5: Mutation** — delete the `applyExternal` call. Expected: the duplicate-id test
FAILS; the others pass. Revert.

- [ ] **Step 6: Wire into `main.ts`** — replace the placeholder handlers with the writer's
verbs; `onSend` from the composer calls `writer.reply`.

- [ ] **Step 7: Commit**

```bash
git add tools/newsprint/web/writes.ts tools/newsprint/web/writes.test.ts tools/newsprint/web/main.ts
git commit -m "feat(newsprint): one write door — and the gate against two allocators on one seat"
```

---

### Task 9: Open a thread from a selection (item 2, G7)

**Files:**
- Create: `tools/newsprint/web/selection-comment.ts`
- Test: `tools/newsprint/web/selection-comment.test.ts`
- Modify: `tools/newsprint/web/main.ts`, `newsprint.css`

**Interfaces:**
- Consumes: `editor.selectionOffsets(): {from,to}|null`; `createWriter` (Task 8).
- Produces: `attachSelectionAffordance(opts: { host: HTMLElement; getSelection(): {from:number;to:number} | null; onComment(from:number,to:number): void }): () => void`
  (returns a detach function).

- [ ] **Step 1: Write the failing test** — assert on the pure decision, not the browser:
a mouseup with a collapsed selection shows nothing; a mouseup with a real range shows ONE
affordance whose click calls `onComment` with exactly those offsets; a second mouseup replaces
rather than accumulates; detaching removes it. Include a case where the selection is inside the
hidden marginalia region (`getSelection()` returns null) → no affordance.

- [ ] **Step 2: Run and watch it fail.**

- [ ] **Step 3: Implement** — one `mouseup` listener on the host; build a single button
element; position it from the selection's own rect (measured, not guessed); `Comment` only (no
`Gloss` — glosses are CUT).

- [ ] **Step 4: Run to green.**

- [ ] **Step 5: Commit**

```bash
git add tools/newsprint/web/selection-comment.ts tools/newsprint/web/selection-comment.test.ts tools/newsprint/web/main.ts tools/newsprint/web/newsprint.css
git commit -m "feat(newsprint): open a thread from a selection"
```

---

### Task 10: The specimen — the real record, end to end (G10)

Julian's pin: open the record's actual orphan from the expanded group and read its
conversation end to end.

**Files:**
- Create: `tools/newsprint/web/specimen.test.ts`
- Create (fixture, committed): `tools/newsprint/web/fixtures/specimen.json`

**Interfaces:**
- Consumes: `classify` (Task 3), `renderMarginalia` (Task 4/5), `renderPane` (Task 6).

- [ ] **Step 1: Build the fixture from a COPY of the real record**

```bash
cp -R site/homepage.zettel /tmp/m2-specimen.zettel   # a COPY; the live record is never read into a test
node --import tsx tools/zettel-cli/src/index.ts read /tmp/m2-specimen.zettel --comments | grep 379
```

Expected: `● [resolved] "(deleted)"  379.anVsaWFu`. Extract just that thread's txn files into
`fixtures/specimen.json` as `{base, txns:[{name,json}]}` — the smallest set that reproduces the
thread and its replies. Record the replica identity in a comment at the top of the test.

- [ ] **Step 2: Write the failing test**

```typescript
// @vitest-environment jsdom
// tools/newsprint/web/specimen.test.ts
//
// THE RECORD'S OWN ORPHAN. Thread 379.anVsaWFu is RESOLVED AND ORPHANED -- a gate that hunts
// it under "orphaned only" fails for the wrong reason. Fixture replica: txns=177 · atoms=12925
// · markOps=158 (a COPY; the live record was never written).
import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "../../collab-proto/src/client-core.ts";
import { classify, groupLine, ORPHAN_SENTENCE } from "./threads.ts";
import { renderMarginalia } from "./marginalia.ts";
import { renderPane } from "./pane.ts";

const HANDLE = "379.anVsaWFu";
// Read rather than `import ... with { type: "json" }`: import attributes are a portability bet
// across the loader/vitest/tsc trio, and this fixture is data, not a module.
const specimen = JSON.parse(
  readFileSync(fileURLToPath(new URL("./fixtures/specimen.json", import.meta.url)), "utf8"),
) as { base: unknown; txns: { name: string; json: string }[] };

test("the specimen is a resolved orphan — prove the fixture before the property", () => {
  const c = new Client("cc/m2-reader", JSON.stringify(specimen.base), specimen.txns);
  const v = classify(c.doc).group.find((x) => x.thread.handle === HANDLE)!;
  expect(v.orphaned).toBe(true);
  expect(v.resolved).toBe(true);
  expect(v.thread.anchor!.to).toBe(v.thread.anchor!.from);
  expect(v.thread.replies.length, "there is a conversation to read").toBeGreaterThan(0);
});

test("it is reachable from the expanded group, and reads end to end", () => {
  const c = new Client("cc/m2-reader", JSON.stringify(specimen.base), specimen.txns);
  const railEl = document.createElement("aside");
  const paneEl = document.createElement("div");
  document.body.append(railEl, paneEl);
  const r = classify(c.doc);

  // It is counted in BOTH numbers, and listed once.
  expect(groupLine(r.counts)).toMatch(/ 1 orphaned$/);
  expect(r.group.filter((v) => v.thread.handle === HANDLE).length).toBe(1);

  renderMarginalia({ doc: c.doc, railEl, editorEl: document.createElement("div"), activeHandle: null, onOpen: () => {} });
  const entry = railEl.querySelector<HTMLElement>(`details.rail-group [data-thread="${HANDLE}"]`);
  expect(entry, "the orphan is IN the expanded group, not merely counted").not.toBe(null);

  const view = r.group.find((v) => v.thread.handle === HANDLE)!;
  renderPane({ view, paneEl, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(paneEl.textContent).toContain(ORPHAN_SENTENCE);
  for (const reply of view.thread.replies.filter((x) => !x.deleted)) {
    expect(paneEl.textContent, "every turn of the conversation is readable").toContain(reply.text.slice(0, 24));
  }
  expect(paneEl.textContent).not.toMatch(/detached|dead|lost|broken/);
});
```

- [ ] **Step 3: Run, fix what it finds, run to green.**

- [ ] **Step 4: Commit**

```bash
git add tools/newsprint/web/specimen.test.ts tools/newsprint/web/fixtures/specimen.json
git commit -m "test(newsprint): the record's own orphan, opened from the group and read end to end"
```

---

### Task 11: The Chromium gates (G3, G5-ii, G7)

jsdom reports every rect as zero, so geometry and caret behaviour are only claims until a real
browser runs them. Five consecutive slices' decisive defects were invisible to jsdom.

**Files:**
- Create: `tools/newsprint/e2e/conversation.e2e.ts`

**Interfaces:**
- Consumes: the existing e2e harness in `tools/newsprint/e2e/surface.e2e.ts` (free-port helper,
  `zettel` spawner, butler + surface startup) — import or copy those helpers; do not invent a
  second harness shape.

- [ ] **Step 1: Write the three gates**

- **G3 — union geometry:** seed a record whose anchor is split by a bold mark into ≥3 spans
  (assert `document.querySelectorAll(selector).length >= 3` first — prove the fixture), then
  assert the indicator's `top` equals the MINIMUM span top ±2px, and that the first-span-only
  value would differ (compute both, assert they differ, so the gate cannot pass on a record
  where the distinction is invisible).
- **G5-ii — the caret after Send:** type a draft, click Send, then `page.keyboard.type("x")`
  and assert the `x` landed in the textarea, not in the document.
- **G7 — selection → comment:** select a phrase with the mouse, click `Comment`, then read the
  record with `zettel read <dir> --comments` and assert the printed excerpt is exactly the
  selected phrase.

- [ ] **Step 2: Run them**

```bash
pnpm test:e2e --project=newsprint
```

Expected: all pass; the existing surface e2e gates still pass.

- [ ] **Step 3: Commit**

```bash
git add tools/newsprint/e2e/conversation.e2e.ts
git commit -m "test(newsprint): the geometry and caret gates, in a real browser"
```

---

### Task 12: Acceptance rehearsal, suites, and the board

- [ ] **Step 1: Full suites**

```bash
pnpm vitest run
pnpm test:e2e
cd tools/zettel-cli && pnpm test && pnpm typecheck
git diff --stat $(git merge-base HEAD main)..HEAD -- tools/homepage/
```

Expected: green; the homepage diff is EMPTY.

- [ ] **Step 2: Rehearse the lived scene against a COPY** — `cp -R` a record, `zettel edit` it,
open a thread on a sentence, `zettel summon`, paste the line in a second terminal, let the
agent reply, and check the reply lands in the pane while a half-typed draft survives. Quote the
replica identity before and after and confirm the LIVE record is untouched.

- [ ] **Step 3: Board row 26 as DONE** — with what shipped, what did not, the numbers, and any
row spun off (P5). Update `docs/editor-lane.md`'s M2 section to shipped.

- [ ] **Step 4: Commit**

```bash
git add docs/task-board.md docs/editor-lane.md
git commit -m "board: row 26 DONE — M2 The Conversation"
```

---

## Self-Review

**Spec coverage:** item 1 → Tasks 4+5; item 2 → Task 9; item 3 → Task 6; item 4 → Task 7;
item 5 → Tasks 6+8; item 6 → Tasks 3, 4, 6, 10. G1→T4, G2→T2, G3→T11, G4→T3, G5→T7+T11,
G6→T8, G7→T9+T11, G8→T6+T8, G9→T8, G10→T10, G11→T3. Row 25 → Task 1. D1 → Task 6's pane host,
D2 → Task 8 step 3 (with its "stop and board it" escape), D3 → not built.

**Placeholders:** none. Tasks 6, 9 and 11 describe implementations in prose rather than full
code because they are DOM assembly against interfaces fixed in earlier tasks; each names its
exact elements, classes and assertions. If an implementer finds a decision unmade there, that
is a plan defect — board it and ask.

**Type consistency:** `classFor`/`selectorFor`/`handleFromClassList` (T2) are used with those
names in T3/T5/T11. `classify`/`decorationsFor`/`groupLine`/`ORPHAN_SENTENCE` (T3) are used in
T4/T6/T10. `unionBox`/`measureAnchors`/`placeCards` (T5) are used in T5's own wiring only.
`renderMarginalia` gains `editorEl` + `activeHandle` in T5 and every call site in T4/T10 uses
the full shape. `createWriter` (T8) is consumed by T9's `onComment`.
