# Margin Editor Parity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the Study pane's reply composer the document's block vocabulary through a feature list both surfaces share, replace its static toolbar with the floating one, fix the space-eating and white-box CSS, and give threads reactions plus true in-place reply editing.

**Architecture:** One `SurfaceFeatures` value declares what a surface may do; a focus-routed registry decides *which* surface a keystroke belongs to, replacing three `document`-level listeners that have the main editor hard-wired into them. The composer becomes a second registered surface with a reduced feature set. On the record side, `buildEditReply` splices over a reply's block range — located fresh at save time from the reply's handle, never from a range captured when the edit opened.

**Tech Stack:** TypeScript, Preact (view layer), vitest + jsdom (unit), Playwright + real Chromium (e2e), `@zettel/editor` / `@zettel/model` / `@zettel/marginalia`.

**Spec:** `docs/superpowers/specs/2026-08-06-margin-editor-parity-design.md`

## Global Constraints

- **Work in the worktree** `/Users/juliankrispel/projects/zettel/.claude/worktrees/margin-editor`, branch `margin-editor`. Never edit the primary checkout.
- **Never run `pnpm install` from the worktree** — it rewrites the primary's links. Prefix pnpm/playwright invocations with `PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false`.
- **Verify the worktree is the tree under test** before trusting any green run: `realpath packages/editor/node_modules/@zettel/model` must contain `margin-editor`. If it names the primary, stop — see the spec § 8.
- **Baselines, established pre-change and identical in both checkouts:** vitest `221 files passed, 1 skipped; 1604 tests passed, 6 skipped`. Newsprint e2e `13 failed / 17 passed`. A new failure outside those 13 is a regression you caused.
- **Never push to any remote.** Merging to local `main` is normal; pushing is Julian's decision alone (CLAUDE.md).
- **No fix claims without a repro.** Spec § 6 governs: the send bug is not reproduced and must not be described as fixed anywhere — commit messages, comments, or the plan's own completion notes.
- Run unit tests with `npx vitest run <path>` from the worktree root.
- Run e2e with `sh /private/tmp/claude-501/-Users-juliankrispel-projects-zettel/4c02e0c2-8d0b-49d4-8818-53397399c111/scratchpad/e2e.sh [-g "<pattern>"]`.
- **Commit after every task.** Frequent commits; no batching.

---

## File Structure

**Created**

| File | Responsibility |
|---|---|
| `tools/newsprint/web/surfaces.ts` | `SurfaceFeatures` types, the two presets, the focus-routed surface registry. Pure — no editor construction, no DOM building. |
| `tools/newsprint/web/surfaces.test.ts` | Registry routing, preset content, leak gates. |
| `tools/newsprint/web/reactions.ts` | `reactionRow` + `PICKER`, newsprint's own copy (see Task 7 for the copy-vs-extract ruling). |
| `tools/newsprint/web/reactions.test.ts` | Chip rendering, toggle semantics, tray. |
| `docs/cli-seat-tty-gate-finding.md` | The § 7 finding with its minimal repro (Task 11). |

**Modified**

| File | Change |
|---|---|
| `packages/editor/src/keybindings.ts` | `matchHeadingBinding` gains a features parameter. |
| `packages/marginalia/src/comments.ts` | `buildEditReply`; `replyBlockRange` exported for reuse. |
| `packages/marginalia/src/index.ts` | Export `buildEditReply`. |
| `tools/collab-proto/src/client-core.ts` | `Client.editReply`. |
| `tools/newsprint/web/floating-toolbar.tsx` | `features` + `surfaceId` options; conditional buttons. |
| `tools/newsprint/web/input-rules-wiring.ts` | `features` in deps; decline non-permitted rules. |
| `tools/newsprint/web/composer.ts` | Static toolbar deleted; floating toolbar attached; surface registered. |
| `tools/newsprint/web/pane.ts` | Keyed turn reconciliation; reaction rows; edit/retract controls. |
| `tools/newsprint/web/writes.ts` | `react`, `retractReply`, `editReply` verbs. |
| `tools/newsprint/web/main.ts` | Route the document keydown through the registry; register the document surface; wire the new verbs. |
| `tools/newsprint/web/newsprint.css` | `pre-wrap`, transparent composer, shared block typography, reaction/turn-control styles. |
| `tools/newsprint/e2e/conversation.e2e.ts` | Repair the inert `toHaveValue` assertions. |

---

## Task 1: The feature vocabulary and the surface registry

**Files:**
- Create: `tools/newsprint/web/surfaces.ts`
- Test: `tools/newsprint/web/surfaces.test.ts`

**Interfaces:**
- Consumes: `Editor` from `@zettel/editor`.
- Produces: `BlockFeature`, `MarkFeature`, `SurfaceFeatures`, `DOCUMENT_FEATURES`, `REPLY_FEATURES`, `RegisteredSurface`, `SurfaceHandle`, `registerSurface(s): SurfaceHandle`, `surfaceAt(node): RegisteredSurface | null`, `registeredSurfaceCount(): number`, `resetSurfaceRegistry(): void`.

`SurfaceHandle` is `{ readonly id: string; unregister(): void }`. The id is what a floating toolbar stamps on its shell so `surfaceAt` can attribute focus that has legitimately left the host (Pin 2 — the link input).

- [ ] **Step 1: Write the failing test**

```ts
// tools/newsprint/web/surfaces.test.ts
import { beforeEach, expect, test } from "vitest";
import {
  DOCUMENT_FEATURES, REPLY_FEATURES, registerSurface, registeredSurfaceCount,
  resetSurfaceRegistry, surfaceAt, SURFACE_ATTR,
} from "./surfaces.ts";

beforeEach(() => { resetSurfaceRegistry(); document.body.replaceChildren(); });

const hostIn = (): HTMLElement => {
  const el = document.createElement("div");
  document.body.append(el);
  return el;
};

test("REPLY_FEATURES has no headings, no comment, no image; DOCUMENT_FEATURES has all three", () => {
  for (const h of ["heading", "heading-2", "heading-3"] as const) {
    expect(REPLY_FEATURES.blocks.has(h), `reply must not offer ${h}`).toBe(false);
    expect(DOCUMENT_FEATURES.blocks.has(h)).toBe(true);
  }
  expect(REPLY_FEATURES.comment).toBe(false);
  expect(REPLY_FEATURES.image).toBe(false);
  expect(DOCUMENT_FEATURES.comment).toBe(true);
});

test("the reply keeps every non-heading block and every mark", () => {
  for (const b of ["list", "ordered-list", "todo-list", "blockquote", "code-block"] as const) {
    expect(REPLY_FEATURES.blocks.has(b), `reply must offer ${b}`).toBe(true);
  }
  for (const m of ["bold", "italic", "code", "link"] as const) {
    expect(REPLY_FEATURES.marks.has(m)).toBe(true);
  }
});

test("surfaceAt routes a node to the surface whose host contains it", () => {
  const docHost = hostIn();
  const replyHost = hostIn();
  registerSurface({ host: docHost, editor: () => null, features: DOCUMENT_FEATURES });
  registerSurface({ host: replyHost, editor: () => null, features: REPLY_FEATURES });

  const inner = document.createElement("span");
  replyHost.append(inner);

  expect(surfaceAt(inner)?.features).toBe(REPLY_FEATURES);
  expect(surfaceAt(docHost)?.features).toBe(DOCUMENT_FEATURES);
  expect(surfaceAt(document.body)).toBe(null);
  expect(surfaceAt(null)).toBe(null);
});

// PIN 2. The floating toolbar's shell is appended to host.parentElement -- OUTSIDE the host.
// Its buttons preventDefault on mousedown so focus never leaves, but the link form's <input>
// deliberately takes focus. Without attribution, a chord typed while that input holds focus
// resolves to NO surface and goes dead.
test("a node inside a stamped toolbar shell attributes to the surface it serves", () => {
  const host = hostIn();
  const handle = registerSurface({ host, editor: () => null, features: REPLY_FEATURES });

  const shell = document.createElement("div"); // sibling of host, as the real toolbar is
  shell.setAttribute(SURFACE_ATTR, handle.id);
  document.body.append(shell);
  const linkInput = document.createElement("input");
  shell.append(linkInput);

  expect(surfaceAt(linkInput)?.features).toBe(REPLY_FEATURES);
});

test("an unregistered surface stops answering, and the count returns to zero", () => {
  const host = hostIn();
  const handle = registerSurface({ host, editor: () => null, features: REPLY_FEATURES });
  expect(registeredSurfaceCount()).toBe(1);
  handle.unregister();
  expect(surfaceAt(host)).toBe(null);
  expect(registeredSurfaceCount()).toBe(0);
});

test("innermost registered surface wins when hosts nest", () => {
  const outer = hostIn();
  const inner = document.createElement("div");
  outer.append(inner);
  registerSurface({ host: outer, editor: () => null, features: DOCUMENT_FEATURES });
  registerSurface({ host: inner, editor: () => null, features: REPLY_FEATURES });
  const leaf = document.createElement("span");
  inner.append(leaf);
  expect(surfaceAt(leaf)?.features).toBe(REPLY_FEATURES);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tools/newsprint/web/surfaces.test.ts`
Expected: FAIL — `Failed to resolve import "./surfaces.ts"`.

- [ ] **Step 3: Write minimal implementation**

```ts
// tools/newsprint/web/surfaces.ts
//
// WHAT A SURFACE MAY DO, and WHICH SURFACE A KEYSTROKE BELONGS TO.
//
// Before this module the newsprint page had one editable surface and three listeners bound on
// `document` with that editor captured in the closure (main.ts's heading chord, the vocabulary
// handler, the floating toolbar). The composer has been a real mounted editor since c39c931,
// which made those closures actively wrong: Cmd/Ctrl+Alt+1 with the caret in the composer
// retyped a block in the DOCUMENT. Two surfaces need routing, not capture.
import type { Editor } from "@zettel/editor";

export type BlockFeature =
  | "heading" | "heading-2" | "heading-3"
  | "list" | "ordered-list" | "todo-list"
  | "blockquote" | "code-block";

export type MarkFeature = "bold" | "italic" | "code" | "link";

export interface SurfaceFeatures {
  readonly blocks: ReadonlySet<BlockFeature>;
  readonly marks: ReadonlySet<MarkFeature>;
  /** "Comment on selection" in the floating toolbar. */
  readonly comment: boolean;
  /** Paste/drop image ingest. */
  readonly image: boolean;
}

// `paragraph` is deliberately NOT a BlockFeature. Every surface has paragraphs; it is the
// ground state, not a grant. setBlockType("paragraph") is how any block is turned back into
// one, so the Pilcrow shows whenever ANY block feature is present.
const ALL_BLOCKS: readonly BlockFeature[] = [
  "heading", "heading-2", "heading-3",
  "list", "ordered-list", "todo-list", "blockquote", "code-block",
];
const ALL_MARKS: readonly MarkFeature[] = ["bold", "italic", "code", "link"];

export const DOCUMENT_FEATURES: SurfaceFeatures = {
  blocks: new Set(ALL_BLOCKS),
  marks: new Set(ALL_MARKS),
  comment: true,
  image: true,
};

// Owner's ruling, 2026-08-06: NO headings in a reply. A thread reply is prose and structure,
// never a titled section. `comment` is false because a draft is not in the record yet, so
// there is nothing to anchor a thread to. `image` is out of scope for this slice, not refused
// on principle.
export const REPLY_FEATURES: SurfaceFeatures = {
  blocks: new Set(ALL_BLOCKS.filter((b) => !b.startsWith("heading"))),
  marks: new Set(ALL_MARKS),
  comment: false,
  image: false,
};

export interface RegisteredSurface {
  readonly host: HTMLElement;
  /** A GETTER, never a captured value: the composer destroys and rebuilds its editor per thread. */
  editor(): Editor | null;
  readonly features: SurfaceFeatures;
}

export interface SurfaceHandle {
  readonly id: string;
  unregister(): void;
}

/** Stamped on a floating toolbar's shell so focus that leaves the host is still attributable. */
export const SURFACE_ATTR = "data-z-surface";

const registry = new Map<string, RegisteredSurface>();
let nextId = 0;

export const registerSurface = (surface: RegisteredSurface): SurfaceHandle => {
  const id = `surface-${++nextId}`;
  registry.set(id, surface);
  return { id, unregister: () => { registry.delete(id); } };
};

export const registeredSurfaceCount = (): number => registry.size;

/** Test-only: drop every registration so one test's surfaces cannot answer another's lookup. */
export const resetSurfaceRegistry = (): void => { registry.clear(); };

// Walk UP from `node`. The first registered host encountered wins, which makes nesting
// innermost-wins without a second pass. An element stamped with SURFACE_ATTR resolves by id --
// that is the toolbar-shell door (the shell is a SIBLING of the host, so containment alone
// would miss it and a chord typed with the link input focused would go nowhere).
export const surfaceAt = (node: Node | null): RegisteredSurface | null => {
  let el: Element | null = node === null
    ? null
    : node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
  for (; el !== null; el = el.parentElement) {
    const stamped = el.getAttribute?.(SURFACE_ATTR);
    if (stamped !== null && stamped !== undefined) {
      const bySt = registry.get(stamped);
      if (bySt) return bySt;
    }
    for (const surface of registry.values()) if (surface.host === el) return surface;
  }
  return null;
};
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tools/newsprint/web/surfaces.test.ts`
Expected: PASS — 6 tests.

- [ ] **Step 5: Prove the routing gate can fail**

Temporarily change `surfaceAt` to `return registry.values().next().value ?? null;` (first-registered wins, ignoring the node). Re-run.
Expected: the routing and innermost tests FAIL. Restore the real implementation and confirm green again. Per `prove-the-gate-red-first`, a gate that has never failed has not been shown to work.

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/surfaces.ts tools/newsprint/web/surfaces.test.ts
git commit -m "surfaces: one feature list, and a registry that knows whose keystroke it is"
```

---

## Task 2: Route the document keydown through the registry

This is the task that fixes the live bug in spec § 1.1. It lands before the composer gains any vocabulary, so the fix is provable on its own.

**Files:**
- Modify: `packages/editor/src/keybindings.ts`
- Modify: `tools/newsprint/web/input-rules-wiring.ts`
- Modify: `tools/newsprint/web/main.ts:906-931`
- Test: `packages/editor/src/keybindings.test.ts`, `tools/newsprint/web/input-rules-wiring.test.ts`

**Interfaces:**
- Consumes: `SurfaceFeatures`, `surfaceAt` (Task 1).
- Produces: `matchHeadingBinding(e, features)`; `InputRuleDeps` gains `readonly features: SurfaceFeatures`.

- [ ] **Step 1: Write the failing tests**

```ts
// append to packages/editor/src/keybindings.test.ts
import { DOCUMENT_BLOCKS_FOR_TEST } from "./keybindings.ts";

const chord = (key: string): KeyboardEvent =>
  new KeyboardEvent("keydown", { key, metaKey: true, altKey: true });

test("a surface without headings gets null for the heading chords, but keeps paragraph", () => {
  const noHeadings = new Set<string>(["list", "blockquote"]);
  expect(matchHeadingBinding(chord("1"), noHeadings)).toBe(null);
  expect(matchHeadingBinding(chord("2"), noHeadings)).toBe(null);
  expect(matchHeadingBinding(chord("3"), noHeadings)).toBe(null);
  // Cmd/Ctrl+Alt+0 turns a block back into a paragraph. Paragraph is the ground state, not a
  // grant, so it survives wherever any block feature does.
  expect(matchHeadingBinding(chord("0"), noHeadings)?.type).toBe("paragraph");
});

test("a surface with headings still gets all three levels", () => {
  const all = new Set<string>(["heading", "heading-2", "heading-3"]);
  expect(matchHeadingBinding(chord("1"), all)?.type).toBe("heading");
  expect(matchHeadingBinding(chord("2"), all)?.type).toBe("heading-2");
  expect(matchHeadingBinding(chord("3"), all)?.type).toBe("heading-3");
});

test("a surface with no block features at all gets nothing, not even paragraph", () => {
  expect(matchHeadingBinding(chord("0"), new Set())).toBe(null);
});
```

```ts
// append to tools/newsprint/web/input-rules-wiring.test.ts
// A rule the surface does not have must be DECLINED, so the characters the author typed
// survive as literal text. Swallowing "- " and giving nothing back is the worst outcome.
test("a blocked block rule is declined and the keystroke is left alone", () => {
  const editor = editorWithText("- ");           // existing helper in this file
  const e = new KeyboardEvent("keydown", { key: " ", cancelable: true });
  const consumed = handleVocabularyKeydown(e, {
    editor: () => editor,
    alloc: testAlloc(),
    composing: () => false,
    features: { ...REPLY_FEATURES, blocks: new Set() },
  });
  expect(consumed).toBe(false);
  expect(e.defaultPrevented, "a declined rule must not swallow the character").toBe(false);
});

test("Cmd/Ctrl+E is declined when the surface has no code mark", () => {
  const editor = editorWithText("x");
  const e = new KeyboardEvent("keydown", { key: "e", metaKey: true, cancelable: true });
  const consumed = handleVocabularyKeydown(e, {
    editor: () => editor,
    alloc: testAlloc(),
    composing: () => false,
    features: { ...REPLY_FEATURES, marks: new Set(["bold"]) },
  });
  expect(consumed).toBe(false);
  expect(e.defaultPrevented).toBe(false);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run packages/editor/src/keybindings.test.ts tools/newsprint/web/input-rules-wiring.test.ts`
Expected: FAIL — `matchHeadingBinding` takes one argument; `features` is not in `InputRuleDeps`.

- [ ] **Step 3: Implement**

In `packages/editor/src/keybindings.ts`, replace `matchHeadingBinding`:

```ts
// `allowed` is the surface's block-feature set (tools/newsprint/web/surfaces.ts's
// SurfaceFeatures.blocks). Typed as ReadonlySet<string> rather than importing BlockFeature
// because @zettel/editor must not depend on a tools/ module -- the package is the library,
// newsprint is one of its consumers.
export const matchHeadingBinding = (
  e: KeyboardEvent,
  allowed: ReadonlySet<string>,
): HeadingBinding | null => {
  if (!e.altKey) return null;
  if (!(e.metaKey || e.ctrlKey)) return null;
  if (e.shiftKey) return null;
  const binding = KEYS[e.key];
  if (binding === undefined) return null;
  // Paragraph is the ground state, not a grant: it is offered wherever ANY block feature is,
  // because it is how a block gets turned back into ordinary prose.
  if (binding.type === "paragraph") return allowed.size > 0 ? binding : null;
  return allowed.has(binding.type) ? binding : null;
};
```

In `tools/newsprint/web/input-rules-wiring.ts`, add to `InputRuleDeps`:

```ts
  /** What this surface may do. A rule outside it is declined, never swallowed. */
  readonly features: SurfaceFeatures;
```

Add the rule-name → feature map and the two gates. `InputRule.blockType` is a RULE name, not a model block type (see `input-rules.ts:5-10`), so the mapping is explicit:

```ts
const RULE_FEATURE: Record<string, BlockFeature> = {
  "list-item": "list",
  "ordered-list-item": "ordered-list",
  "task-list-item": "todo-list",
  blockquote: "blockquote",
  heading: "heading",
  "heading-2": "heading-2",
  "heading-3": "heading-3",
};

const permits = (features: SurfaceFeatures, rule: InputRule): boolean => {
  if (rule.kind === "code") return features.blocks.has("code-block");
  if (rule.kind === "inline-code") return features.marks.has("code");
  const feature = RULE_FEATURE[rule.blockType];
  return feature !== undefined && features.blocks.has(feature);
};
```

Gate the Cmd/Ctrl+E arm:

```ts
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "e") {
    if (!deps.features.marks.has("code")) return false;   // declined: leave the keystroke alone
    e.preventDefault();
    editor.code();
    return true;
  }
```

And decline a blocked rule, before `preventDefault`:

```ts
  const rule = matchInputRule(textBeforeCaret, span.effectiveType, typed, deps.composing());
  if (rule === null) return false;
  if (!permits(deps.features, rule)) return false;   // the characters stay as literal text
```

In `main.ts`, replace the `document` keydown (lines 906-931) with registry routing:

```ts
  // ONE listener, routed. Which surface owns this keystroke is decided by focus
  // (surfaces.ts's surfaceAt), not by a closure -- before this, a heading chord typed in the
  // composer retyped a block in the DOCUMENT, because the editor was captured here.
  document.addEventListener("keydown", (e) => {
    const surface = surfaceAt(document.activeElement);
    if (!surface) return;
    const current = surface.editor();
    if (!current) return;
    const b = matchHeadingBinding(e, surface.features.blocks);
    if (b) {
      e.preventDefault();
      current.setBlockType(b.type);
      return;
    }
    handleVocabularyKeydown(e, {
      editor: () => current,
      alloc,
      composing: () => current.isComposing(),
      features: surface.features,
    });
  });
```

Register the document surface immediately after `editor = mountConversation({...})` returns (`main.ts:779`):

```ts
  registerSurface({ host: $("editor"), editor: () => editor, features: DOCUMENT_FEATURES });
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run packages/editor/src/keybindings.test.ts tools/newsprint/web/input-rules-wiring.test.ts`
Expected: PASS.

- [ ] **Step 5: Full unit suite — no regressions**

Run: `npx vitest run`
Expected: `221 files passed, 1 skipped` and `1604 tests passed` **plus** the tests added in Tasks 1-2. Any other file turning red is yours.

- [ ] **Step 6: Commit**

```bash
git add packages/editor/src/keybindings.ts packages/editor/src/keybindings.test.ts \
        tools/newsprint/web/input-rules-wiring.ts tools/newsprint/web/input-rules-wiring.test.ts \
        tools/newsprint/web/main.ts
git commit -m "surfaces: a keystroke belongs to the focused surface, not to a closure

The heading chord and the vocabulary handler were bound on document with the
main editor captured, so Cmd/Ctrl+Alt+1 typed in the composer retyped a block in
the document. Route both through surfaceAt instead, and let a surface decline a
rule it does not have -- declined, not swallowed: the characters stay."
```

---

## Task 3: Teach the floating toolbar its feature set

**Files:**
- Modify: `tools/newsprint/web/floating-toolbar.tsx`
- Test: `tools/newsprint/web/floating-toolbar.test.ts`

**Interfaces:**
- Consumes: `SurfaceFeatures`, `SURFACE_ATTR` (Task 1).
- Produces: `FloatingToolbarOpts` gains `readonly features: SurfaceFeatures` and `readonly surfaceId?: string`. `onComment` becomes optional.

- [ ] **Step 1: Write the failing test**

```ts
// append to tools/newsprint/web/floating-toolbar.test.ts
test("a reply toolbar offers no headings and no comment button", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const detach = attachFloatingToolbar({
    host, features: REPLY_FEATURES,
    editor: () => null, getSelection: () => null,
  });
  const labels = [...document.querySelectorAll(".floating-toolbar-btn")]
    .map((b) => b.getAttribute("aria-label"));

  expect(labels).not.toContain("Heading 1");
  expect(labels).not.toContain("Heading 2");
  expect(labels).not.toContain("Heading 3");
  expect(labels).not.toContain("Comment on selection");
  expect(labels, "the reply keeps its non-heading blocks").toContain("Code block");
  expect(labels).toContain("Todo list");
  expect(labels).toContain("Paragraph");
  detach();
});

test("a document toolbar keeps headings and the comment button", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const detach = attachFloatingToolbar({
    host, features: DOCUMENT_FEATURES,
    editor: () => null, getSelection: () => null, onComment: () => {},
  });
  const labels = [...document.querySelectorAll(".floating-toolbar-btn")]
    .map((b) => b.getAttribute("aria-label"));
  expect(labels).toContain("Heading 1");
  expect(labels).toContain("Comment on selection");
  detach();
});

// PIN 2, the other half: the shell must carry its surface's id so focus inside the link form
// is still attributable. Task 1 proved surfaceAt reads the stamp; this proves it gets written.
test("the shell is stamped with the surface id it serves", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const detach = attachFloatingToolbar({
    host, features: REPLY_FEATURES, surfaceId: "surface-7",
    editor: () => null, getSelection: () => null,
  });
  const shell = document.querySelector(".floating-toolbar-shell")!;
  expect(shell.getAttribute(SURFACE_ATTR)).toBe("surface-7");
  detach();
});

// PIN 2, the case containment-walking gets wrong, end to end. The stamp is written by
// attachFloatingToolbar PER ATTACH, so proving surfaceAt can read a hand-written stamp
// (Task 1) is not the same as proving a real toolbar writes one a real chord can resolve.
// Open the link form, put focus in its input -- which it takes deliberately -- and confirm a
// chord issued right then still resolves to the surface being edited.
test("a chord issued with focus in the link input resolves to the stamped surface", () => {
  resetSurfaceRegistry();
  const host = document.createElement("div");
  document.body.append(host);
  const handle = registerSurface({ host, editor: () => null, features: REPLY_FEATURES });
  const detach = attachFloatingToolbar({
    host, features: REPLY_FEATURES, surfaceId: handle.id,
    editor: () => null,
    getSelection: () => ({ from: 0, to: 3 }),
  });

  document.querySelector<HTMLButtonElement>('[aria-label="Edit link"]')!.click();
  const input = document.querySelector<HTMLInputElement>(".floating-link-input")!;
  input.focus();
  expect(document.activeElement, "fixture: the link input must actually hold focus").toBe(input);

  // Containment alone answers null here: the shell is a SIBLING of the host, not a child.
  expect(surfaceAt(document.activeElement)?.features).toBe(REPLY_FEATURES);
  detach();
});

test("detach removes the shell", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const detach = attachFloatingToolbar({
    host, features: REPLY_FEATURES, editor: () => null, getSelection: () => null,
  });
  expect(document.querySelectorAll(".floating-toolbar-shell")).toHaveLength(1);
  detach();
  expect(document.querySelectorAll(".floating-toolbar-shell")).toHaveLength(0);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tools/newsprint/web/floating-toolbar.test.ts`
Expected: FAIL — headings render unconditionally; no `SURFACE_ATTR` stamp.

- [ ] **Step 3: Implement**

`FloatingToolbarOpts` gains:

```ts
  readonly features: SurfaceFeatures;
  /** Stamped on the shell so surfaceAt can attribute focus inside the link form (Pin 2). */
  readonly surfaceId?: string;
  onComment?(from: number, to: number): void;
```

`ToolbarProps` gains `readonly features: SurfaceFeatures`. In `FloatingToolbar`, gate each button:

```tsx
      <div className="floating-toolbar-buttons">
        {props.features.blocks.size > 0 ? (
          <IconButton label="Paragraph" onClick={() => props.onFormat("paragraph")}><Pilcrow {...iconProps} /></IconButton>
        ) : null}
        {props.features.blocks.has("heading") ? (
          <IconButton label="Heading 1" onClick={() => props.onFormat("heading")}><Heading1 {...iconProps} /></IconButton>
        ) : null}
        {props.features.blocks.has("heading-2") ? (
          <IconButton label="Heading 2" onClick={() => props.onFormat("heading-2")}><Heading2 {...iconProps} /></IconButton>
        ) : null}
        {props.features.blocks.has("heading-3") ? (
          <IconButton label="Heading 3" onClick={() => props.onFormat("heading-3")}><Heading3 {...iconProps} /></IconButton>
        ) : null}
        {props.features.blocks.has("code-block") ? (
          <IconButton label="Code block" onClick={() => props.onFormat("code")}><SquareCode {...iconProps} /></IconButton>
        ) : null}
        {props.features.blocks.has("todo-list") ? (
          <IconButton label="Todo list" onClick={props.onTodoList}><Check {...iconProps} /></IconButton>
        ) : null}
        {props.features.blocks.has("list") ? (
          <IconButton label="Bulleted list" onClick={props.onList}><List {...iconProps} /></IconButton>
        ) : null}
        {props.features.blocks.has("blockquote") ? (
          <IconButton label="Blockquote" onClick={() => props.onFormat("blockquote")}><Quote {...iconProps} /></IconButton>
        ) : null}
        {props.features.marks.has("code") ? (
          <IconButton label="Inline code" onClick={props.onInlineCode}><Code {...iconProps} /></IconButton>
        ) : null}
        <span className="floating-toolbar-separator" aria-hidden="true" />
        {props.features.marks.has("link") ? (
          <IconButton label="Edit link" onClick={props.onOpenLink}><Link {...iconProps} /></IconButton>
        ) : null}
        {props.features.comment ? (
          <IconButton label="Comment on selection" onClick={props.onComment}><MessageSquarePlus {...iconProps} /></IconButton>
        ) : null}
      </div>
```

Import `List` and `Quote` from `lucide-preact` and add `onList` to `ToolbarProps`, wired in `paint()` as `restoreSelection(); opts.editor()?.toggleList(); scheduleRefresh();`. Stamp the shell in `attachFloatingToolbar`:

```ts
  shell.className = "floating-toolbar-shell";
  if (opts.surfaceId !== undefined) shell.setAttribute(SURFACE_ATTR, opts.surfaceId);
```

Guard `onComment` in `paint()`: `opts.onComment?.(model.from, model.to);`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tools/newsprint/web/floating-toolbar.test.ts`
Expected: PASS.

- [ ] **Step 5: Update main.ts's call site**

`attachFloatingToolbar` at `main.ts:850` gains `features: DOCUMENT_FEATURES` and the `surfaceId` from Task 2's `registerSurface` return value (hoist that handle into a module-scope `let documentSurface: SurfaceHandle | null = null`).

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/floating-toolbar.tsx tools/newsprint/web/floating-toolbar.test.ts tools/newsprint/web/main.ts
git commit -m "floating toolbar: render the surface's vocabulary, not a fixed one"
```

---

## Task 4: The composer becomes a registered surface with a floating toolbar

**Files:**
- Modify: `tools/newsprint/web/composer.ts`
- Test: `tools/newsprint/web/composer.test.ts`

**Interfaces:**
- Consumes: `REPLY_FEATURES`, `registerSurface`, `registeredSurfaceCount`, `attachFloatingToolbar`.
- Produces: no signature change to `createComposer`.

- [ ] **Step 1: Write the failing tests**

```ts
// append to tools/newsprint/web/composer.test.ts
test("the composer has no static toolbar", () => {
  const c = createComposer({ onSend: () => {} });
  expect(c.el.querySelector(".composer-tools")).toBe(null);
  expect(c.el.querySelector(".composer-tool")).toBe(null);
});

test("the composer registers one surface and attaches one floating toolbar", () => {
  resetSurfaceRegistry();
  const c = createComposer({ onSend: () => {} });
  c.setThread("t1");
  expect(registeredSurfaceCount()).toBe(1);
  expect(document.querySelectorAll(".floating-toolbar-shell")).toHaveLength(1);
  const labels = [...document.querySelectorAll(".floating-toolbar-btn")]
    .map((b) => b.getAttribute("aria-label"));
  expect(labels).not.toContain("Heading 1");
  expect(labels).toContain("Code block");
});

// PIN 3 + the toolbar leak, one test with two assertions. replaceDraft destroys and rebuilds
// the draft editor on every thread change; a missed unregister leaves a registry entry
// pointing at a destroyed editor, and a missed detach leaves a toolbar shell behind.
test("N thread switches leak neither a toolbar shell nor a registry entry", () => {
  resetSurfaceRegistry();
  const c = createComposer({ onSend: () => {} });
  for (let i = 0; i < 8; i++) c.setThread(`thread-${i}`);
  expect(document.querySelectorAll(".floating-toolbar-shell"), "toolbar leaked").toHaveLength(1);
  expect(registeredSurfaceCount(), "registry leaked").toBe(1);
});

test("the registered surface always reports the CURRENT draft editor", () => {
  resetSurfaceRegistry();
  const c = createComposer({ onSend: () => {} });
  c.setThread("a");
  const first = surfaceAt(c.el.querySelector(".composer-input"))!.editor();
  c.setThread("b");
  const second = surfaceAt(c.el.querySelector(".composer-input"))!.editor();
  expect(first, "a captured editor would still be the destroyed one").not.toBe(second);
  expect(second).not.toBe(null);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tools/newsprint/web/composer.test.ts`
Expected: FAIL — `.composer-tools` still exists; no registration; no shell.

- [ ] **Step 3: Implement**

Delete from `composer.ts`: the `tools` element and its append, the `applyFormat` function, the `tool`/`render(h(...))` block, `FormatCommand`, and the now-unused `Bold`/`Code`/`Italic`/`Link`/`h`/`render`/`Button` imports. `el.append` becomes:

```ts
  el.append(editorHost, preview, send);
```

Register once, at construction — the entry's `editor()` getter reads the live `draft`, so it needs no re-registration when the draft is replaced:

```ts
  // ONE registration for the composer's whole life. `editor()` is a getter over the live
  // `draft`, so a thread switch that rebuilds the draft editor needs no re-registration --
  // which is also why it cannot leak one. `surfaceHandle.id` stamps the toolbar shell so a
  // chord typed with the link form focused still resolves here (Pin 2).
  const surfaceHandle = registerSurface({
    host: editorHost,
    editor: () => draft.editor,
    features: REPLY_FEATURES,
  });

  const detachToolbar = attachFloatingToolbar({
    host: editorHost,
    features: REPLY_FEATURES,
    surfaceId: surfaceHandle.id,
    editor: () => draft.editor,
    getSelection: () => draft.editor.selectionOffsets(),
  });
```

Add a `destroy()` to the `Composer` interface and its returned object so a consumer can tear the whole thing down without leaking:

```ts
  destroy() {
    detachToolbar();
    surfaceHandle.unregister();
    draft.destroy();
  },
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tools/newsprint/web/composer.test.ts`
Expected: PASS, including the pre-existing 14.

- [ ] **Step 5: Prove the leak gate can fail**

Move `attachFloatingToolbar` and `registerSurface` inside `replaceDraft` without their teardown. Re-run.
Expected: the leak test FAILS with 8 shells and 8 registry entries. Restore.

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/composer.ts tools/newsprint/web/composer.test.ts
git commit -m "composer: the floating toolbar, the reply vocabulary, one registration"
```

---

## Task 5: The CSS — the space fix, the white box, shared block typography

**Files:**
- Modify: `tools/newsprint/web/newsprint.css`
- Test: `tools/newsprint/web/composer.test.ts`

- [ ] **Step 1: Write the failing test**

jsdom does not apply stylesheets, so assert on the rule text — the honest unit-level check. The behavioural proof is Task 6's real-Chromium gate.

```ts
// append to tools/newsprint/web/composer.test.ts
import { readFileSync } from "node:fs";
const css = readFileSync(new URL("./newsprint.css", import.meta.url), "utf8");

const ruleFor = (selector: string): string => {
  const i = css.indexOf(`${selector} {`);
  expect(i, `no rule for ${selector}`).toBeGreaterThan(-1);
  return css.slice(i, css.indexOf("}", i));
};

// THE SPACE BUG (spec 1.2). #editor has carried this rule and its war story since M3.1c;
// .composer-input never got it, so Chromium collapsed every trailing space and
// getTargetRanges() reported the pre-space offset for the next keystroke.
test("the composer sets white-space: pre-wrap, like the document surface", () => {
  expect(ruleFor(".composer-input")).toMatch(/white-space:\s*pre-wrap/);
});

test("the composer is transparent and unboxed", () => {
  const rule = ruleFor(".composer-input");
  expect(rule).toMatch(/background:\s*transparent/);
  expect(rule).not.toMatch(/background:\s*#fffdf8/);
  expect(rule).toMatch(/border:\s*none/);
});

test("block typography is shared, so composer lists cannot drift from document lists", () => {
  expect(css).toMatch(/#editor\s+ul,\s*\.composer-input\s+ul/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tools/newsprint/web/composer.test.ts`
Expected: FAIL on all three.

- [ ] **Step 3: Implement**

Replace the `.composer-input` rule (`newsprint.css:1044-1062`):

```css
.composer-input {
  box-sizing: border-box;
  min-height: 4.8rem;
  max-height: 15rem;
  overflow-y: auto;
  font-family: inherit;
  font-size: 0.94rem;
  line-height: 1.5;
  color: #1a1712;
  background: transparent;
  border: none;
  padding: 0.25rem 0;
  outline: none;
  /* pre-wrap is load-bearing for contenteditable, for the same reason it is on #editor:
     the default `white-space: normal` collapses a trailing space at block-end to zero
     width, and the browser collapses the CARET's rendered position back through it, so
     `getTargetRanges()` reports the pre-space offset for the next keystroke and the space
     is silently dropped. The composer went without it from c39c931 (when it stopped being
     a textarea and became a mounted editor) until now; the whole-scene e2e recorded
     "a reply from the whole-scene gate" as "areplyfromthewhole-scenegate". */
  white-space: pre-wrap;
}
/* The box is gone, so emptiness needs a word instead of an outline. */
.composer-input:empty::before,
.composer-input p:only-child:empty::before {
  content: "Reply…";
  color: #8d867a;
  pointer-events: none;
}
```

Delete the `.composer-input:focus` box-shadow rule and the `.composer-tools` / `.composer-tool-row` / `.composer-tool` rules (their markup is gone as of Task 4).

Replace the `.composer-input p, .composer-input blockquote, …` rule with the shared list, so the two surfaces cannot drift:

```css
/* ONE set of block rules for BOTH editable surfaces. The composer can produce lists,
   blockquotes and fences as of this slice; giving it its own copy is how the two
   surfaces start disagreeing about what a list looks like. */
#editor ul, .composer-input ul,
#editor ol, .composer-input ol,
#editor blockquote, .composer-input blockquote,
#editor pre, .composer-input pre,
#editor p, .composer-input p {
  margin-top: 0;
  margin-bottom: 0.45rem;
}
.composer-input > :last-child { margin-bottom: 0; }
```

Move any list/blockquote/pre presentation currently written as `#editor ul { … }` into the same shared selector form.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tools/newsprint/web/composer.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/newsprint/web/newsprint.css tools/newsprint/web/composer.test.ts
git commit -m "composer css: pre-wrap (the space fix), no white box, shared block typography

The space bug is 1.2 in the spec: without white-space: pre-wrap Chromium collapses
the trailing space and getTargetRanges reports the pre-space offset, so the space
never lands. #editor has carried this rule and its war story since M3.1c. The
composer has been a mounted editor since c39c931 and never got it."
```

---

## Task 6: Revive the inert e2e gate and prove the space fix in real Chromium

The composer's only real-browser gate has asserted `toHaveValue` on a contenteditable `div` since `c39c931`. This restores it and turns it on the bug.

**Files:**
- Modify: `tools/newsprint/e2e/conversation.e2e.ts:175,181,260,621,634,646`

- [ ] **Step 1: Confirm the gate is red for the right reason, before touching it**

Run: `sh <scratchpad>/e2e.sh -g "the whole scene end to end"`
Expected: still FAIL at line 551 — but read the page snapshot in `test-results/*/error-context.md` and confirm the pane now shows `a reply from the whole-scene gate` **with spaces**. The CSS fix has landed; the test is failing on its own stale assertions plus the CLI-seat setup. Record what you see before changing anything.

- [ ] **Step 2: Repair the assertions**

Replace each `toHaveValue(x)` on `.composer-input` with the contenteditable equivalent:

```ts
// .composer-input is a contenteditable div, not a textarea -- it has been since c39c931.
// toHaveValue silently never applied here, which is why the composer's gate went inert.
await expect(composerInput).toHaveText("");            // was toHaveValue("")
await expect(composerInput).toHaveText("x");           // was toHaveValue("x")
await expect(input).toHaveText(`@${watcherSeat} `);    // was toHaveValue(...)
await expect(composerInput).toHaveText("a draft that must not be lost");
```

For the empty case prefer `expect(await composerInput.textContent()).toBe("")` if `toHaveText("")` proves flaky against the editor's empty-paragraph rendering — decide from the actual DOM, and leave a comment saying which and why.

- [ ] **Step 3: Run the whole-scene gate**

Run: `sh <scratchpad>/e2e.sh -g "the whole scene end to end"`
Expected: **PASS.** This is the slice's headline proof — the reply reaches the record with its spaces intact.

If it still fails at line 551, the space fix is incomplete; do not proceed to Task 7. If it fails earlier at a `zettel` setup line, that is the § 7 CLI-seat cause and this test is not recoverable here — say so plainly rather than editing the assertion to pass.

- [ ] **Step 4: Full e2e — no new failures**

Run: `sh <scratchpad>/e2e.sh`
Expected: at most the 13 baseline failures, minus the whole-scene one now passing → **12 failed / 18 passed**. Any different failure is yours.

- [ ] **Step 5: Commit**

```bash
git add tools/newsprint/e2e/conversation.e2e.ts
git commit -m "e2e: the composer's gate has been inert since c39c931 -- turn it back on

toHaveValue does not apply to a contenteditable div. It stopped meaning anything
the moment the composer stopped being a textarea, which is the same commit that
introduced the missing pre-wrap. The gate now proves the space fix in real
Chromium: 'a reply from the whole-scene gate' reaches the record intact."
```

---

## Task 7: Reactions — the copy-vs-extract ruling, and the write-door verb

**PIN 5, ruled: COPY, not extract.** `panel.ts`'s `reactionRow` is 30 lines of DOM building, but it is not free-standing: it closes over `PanelHandlers`, the homepage's affordance matrix (`a.affordances.react`), and the `.rx-row`/`.chip`/`.rx-tray` class vocabulary of the homepage stylesheet. Extracting it would drag `tools/homepage`'s handler types into `tools/newsprint`, coupling two surfaces that ADR 023 deliberately separated (homepage folds peers in arrival order and retires at Revision 4; newsprint derives from the Store). The copy is 30 lines; the coupling would be permanent. Copy — **with a header comment naming the source, the reason, and what to do if it drifts.**

**Files:**
- Create: `tools/newsprint/web/reactions.ts`, `tools/newsprint/web/reactions.test.ts`
- Modify: `tools/newsprint/web/writes.ts`, `tools/newsprint/web/main.ts`

**Interfaces:**
- Consumes: `ReactionSummary` from `@zettel/marginalia`.
- Produces: `reactionRow(agent, target, summaries, onReact): HTMLElement`; `Writer.react(thread, target, emoji, value): void`.

- [ ] **Step 1: Write the failing test**

```ts
// tools/newsprint/web/reactions.test.ts
import { expect, test, vi } from "vitest";
import { reactionRow } from "./reactions.ts";

const summaries = [{ emoji: "👍", count: 2, agents: ["julian", "cc/a"] }];

test("an existing reaction renders as a chip with its count", () => {
  const row = reactionRow("julian", "t1", summaries, () => {});
  const chip = row.querySelector(".chip")!;
  expect(chip.textContent).toBe("👍 2");
  expect(chip.className).toContain("mine");    // julian is among the agents
});

test("clicking my own reaction retracts it", () => {
  const onReact = vi.fn();
  const row = reactionRow("julian", "t1", summaries, onReact);
  row.querySelector<HTMLButtonElement>(".chip")!.click();
  expect(onReact).toHaveBeenCalledWith("t1", "👍", false);
});

test("clicking a reaction I have not given adds it", () => {
  const onReact = vi.fn();
  const row = reactionRow("stranger", "t1", summaries, onReact);
  row.querySelector<HTMLButtonElement>(".chip")!.click();
  expect(onReact).toHaveBeenCalledWith("t1", "👍", true);
});

test("the tray is hidden until the plus is pressed", () => {
  const row = reactionRow("julian", "t1", [], () => {});
  const tray = row.querySelector<HTMLElement>(".rx-tray")!;
  expect(tray.hidden).toBe(true);
  row.querySelector<HTMLButtonElement>(".rx-add .chip.ghost")!.click();
  expect(tray.hidden).toBe(false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tools/newsprint/web/reactions.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

```ts
// tools/newsprint/web/reactions.ts
//
// A COPY of tools/homepage/web/panel.ts's reactionRow + PICKER (which was itself ported from
// seam-demo.ts), not an extraction, and deliberately so.
//
// Extracting would have been the tidier-looking move and the wrong one: panel.ts's version is
// bound to the homepage's affordance matrix (`a.affordances.react`) and its PanelHandlers type,
// so a shared module would drag tools/homepage's types into tools/newsprint -- coupling two
// surfaces ADR 023 separated on purpose (homepage folds peers in ARRIVAL order and retires at
// Revision 4; newsprint derives from the Store). Thirty duplicated lines is the cheaper debt.
//
// IF THIS DRIFTS FROM panel.ts: that is allowed. They answer to different surfaces now. Do not
// "resync" them by extracting a shared module without re-checking the coupling above.
import type { ReactionSummary } from "@zettel/marginalia";

export const PICKER = ["👍", "🎉", "❤️", "👀", "🙏", "🚀"];

export type OnReact = (target: string, emoji: string, value: boolean) => void;

export const reactionRow = (
  agent: string, target: string, summaries: readonly ReactionSummary[], onReact: OnReact,
): HTMLElement => {
  const row = document.createElement("div");
  row.className = "rx-row";
  for (const s of summaries) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip" + (s.agents.includes(agent) ? " mine" : "");
    chip.title = s.agents.join(", ");
    chip.textContent = `${s.emoji} ${s.count}`;
    chip.onclick = (e) => { e.stopPropagation(); onReact(target, s.emoji, !s.agents.includes(agent)); };
    row.appendChild(chip);
  }
  const add = document.createElement("span");
  add.className = "rx-add";
  const plus = document.createElement("button");
  plus.type = "button"; plus.className = "chip ghost"; plus.textContent = "＋";
  plus.setAttribute("aria-label", "add a reaction");
  const tray = document.createElement("span");
  tray.className = "rx-tray"; tray.hidden = true;
  for (const emoji of PICKER) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "chip"; b.textContent = emoji;
    b.onclick = (e) => {
      e.stopPropagation();
      const present = summaries.find((s) => s.emoji === emoji)?.agents.includes(agent) ?? false;
      onReact(target, emoji, !present);
    };
    tray.appendChild(b);
  }
  plus.onclick = (e) => { e.stopPropagation(); tray.hidden = !tray.hidden; };
  add.appendChild(plus); add.appendChild(tray); row.appendChild(add);
  return row;
};
```

Add to `writes.ts`'s `Writer` interface and implementation, following the existing six-step shape exactly:

```ts
  react(thread: string, target: string, emoji: string, value: boolean): void;
  retractReply(thread: string, replyHandle: string): void;
```

```ts
    react(thread, target, emoji, value) {
      ensureFlushed();
      postAndApply(client.react(thread, target, emoji, value));
    },
    retractReply(thread, replyHandle) {
      ensureFlushed();
      postAndApply(client.retractReply(thread, replyHandle));
    },
```

`Client.react` and `Client.retractReply` already exist (`client-core.ts:755,765`) — no client change is needed for this task.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tools/newsprint/web/reactions.test.ts tools/newsprint/web/writes.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/newsprint/web/reactions.ts tools/newsprint/web/reactions.test.ts tools/newsprint/web/writes.ts
git commit -m "reactions: newsprint's own copy of the row, and two write-door verbs

Copy rather than extract, ruled in the plan: panel.ts's version is bound to the
homepage's affordance matrix and PanelHandlers, and sharing it would couple two
surfaces ADR 023 separated. Thirty lines is cheaper than the coupling."
```

---

## Task 8: Keyed turn reconciliation in the pane

The prerequisite for editing in the bubble. `renderPane` currently calls `body.replaceChildren()` on every doc change; an editor mounted in a turn would be destroyed by the next peer arrival — the exact defect `composer.ts:5-11` records from the homepage on 2026-07-26.

**Files:**
- Modify: `tools/newsprint/web/pane.ts`
- Test: `tools/newsprint/web/pane.test.ts`

**Interfaces:**
- Produces: `RenderPaneOpts` gains `readonly editingHandle?: string | null`. Turns carry `data-reply` (the reply handle) and live in a persistent `.pane-replies` container.

- [ ] **Step 1: Write the failing tests**

```ts
// append to tools/newsprint/web/pane.test.ts
test("a repaint with unchanged replies keeps the same turn nodes", () => {
  const paneEl = document.createElement("div");
  const view = viewWith([reply("r1", "first"), reply("r2", "second")]);  // existing helper
  renderPane({ view, paneEl, ...noopHandlers });
  const before = [...paneEl.querySelectorAll(".turn")];
  renderPane({ view, paneEl, ...noopHandlers });
  const after = [...paneEl.querySelectorAll(".turn")];
  expect(after[0], "turn was rebuilt on an identical repaint").toBe(before[0]);
  expect(after[1]).toBe(before[1]);
});

test("a new peer reply is inserted without rebuilding the existing turns", () => {
  const paneEl = document.createElement("div");
  renderPane({ view: viewWith([reply("r1", "first")]), paneEl, ...noopHandlers });
  const first = paneEl.querySelector(".turn")!;
  renderPane({ view: viewWith([reply("r1", "first"), reply("r2", "peer")]), paneEl, ...noopHandlers });
  const turns = [...paneEl.querySelectorAll(".turn")];
  expect(turns).toHaveLength(2);
  expect(turns[0], "the existing turn must survive a peer arrival").toBe(first);
});

// THE ONE THAT MATTERS. This is the homepage's 2026-07-26 defect, expressed for turns: a peer
// arrival landing while a turn is open for editing must not replace the node holding the
// half-typed text.
test("a peer reply arriving mid-edit leaves the edited turn's node untouched", () => {
  const paneEl = document.createElement("div");
  renderPane({ view: viewWith([reply("r1", "mine")]), paneEl, ...noopHandlers, editingHandle: "r1" });
  const editing = paneEl.querySelector('[data-reply="r1"]')!;
  const marker = document.createElement("b");   // stands in for a mounted editor's DOM
  editing.append(marker);

  renderPane({
    view: viewWith([reply("r1", "mine"), reply("r2", "peer")]),
    paneEl, ...noopHandlers, editingHandle: "r1",
  });

  expect(paneEl.querySelector('[data-reply="r1"]'), "the edited turn was rebuilt").toBe(editing);
  expect(marker.isConnected, "the open editor's DOM was thrown away").toBe(true);
  expect(paneEl.querySelectorAll(".turn")).toHaveLength(2);
});

test("a retracted reply's turn is removed", () => {
  const paneEl = document.createElement("div");
  renderPane({ view: viewWith([reply("r1", "a"), reply("r2", "b")]), paneEl, ...noopHandlers });
  renderPane({ view: viewWith([reply("r1", "a")]), paneEl, ...noopHandlers });
  expect(paneEl.querySelectorAll(".turn")).toHaveLength(1);
  expect(paneEl.querySelector('[data-reply="r2"]')).toBe(null);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tools/newsprint/web/pane.test.ts`
Expected: FAIL — every turn is rebuilt, so node identity never survives.

- [ ] **Step 3: Implement**

Give the replies list a persistent host, mirroring `bodyHost`'s existing once-only pattern:

```ts
// `.pane-replies` is created ONCE and reused, for the same reason `#pane-body` is: a turn can
// hold a mounted editor (an in-place reply edit), and replaceChildren() on its parent would
// destroy the node the author is typing into. That is not hypothetical -- it is the defect
// composer.ts's own header records from the homepage surface on 2026-07-26.
const repliesHost = (body: HTMLElement): HTMLElement => {
  const existing = body.querySelector<HTMLElement>(".pane-replies");
  if (existing) return existing;
  const el = document.createElement("div");
  el.className = "pane-replies";
  body.append(el);
  return el;
};

// Reconcile turns by reply handle. Unchanged turns keep their nodes; the turn named by
// `editingHandle` is never rebuilt while it is being edited, whatever else changed.
const syncTurns = (
  host: HTMLElement,
  replies: readonly ThreadView["thread"]["replies"][number][],
  opts: RenderPaneOpts,
): void => {
  const live = replies.filter((r) => !r.deleted);
  const wanted = new Set(live.map((r) => r.handle));
  for (const node of [...host.children]) {
    const handle = (node as HTMLElement).dataset["reply"];
    if (handle === undefined || !wanted.has(handle)) node.remove();
  }
  let cursor: Element | null = host.firstElementChild;
  for (const r of live) {
    const existing = host.querySelector<HTMLElement>(`[data-reply="${CSS.escape(r.handle)}"]`);
    const keep = existing !== null
      && (r.handle === opts.editingHandle || existing.dataset["rev"] === revisionOf(r));
    const node = keep ? existing! : turn(r, opts);
    if (node !== cursor) host.insertBefore(node, cursor);
    cursor = node.nextElementSibling;
  }
};
```

`revisionOf(reply)` is a cheap content fingerprint so an unchanged turn is not rebuilt:

```ts
// A turn is rebuilt only when its CONTENT changed. Reactions are part of that content -- a
// peer's 👍 must repaint the chip row -- so they are in the fingerprint.
const revisionOf = (r: ThreadView["thread"]["replies"][number]): string =>
  JSON.stringify([r.author, r.blocks, r.reactions]);
```

`turn()` stamps both attributes and appends the reaction row and controls:

```ts
const turn = (reply: …, opts: RenderPaneOpts): HTMLElement => {
  const el = document.createElement("div");
  el.className = "turn";
  el.dataset["reply"] = reply.handle;
  el.dataset["rev"] = revisionOf(reply);
  // … existing byline + blocks …
  if (opts.agent !== undefined && opts.onReact) {
    el.append(reactionRow(opts.agent, reply.handle, reply.reactions, opts.onReact));
  }
  return el;
};
```

In `renderPane`, replace the replies block with `syncTurns(repliesHost(body), view.thread.replies, opts)` and — critically — stop `body.replaceChildren()` from eating it. Keep the header/excerpt/notes rebuild but scope it to its own child container:

```ts
  // The header region still rebuilds wholesale (nothing in it holds a caret); the replies
  // list does not. Two children of `#pane-body`, each with its own repaint discipline.
  const head = headHost(body);          // same once-only pattern as repliesHost
  head.replaceChildren(header(view, opts), excerpt(view));
  if (view.orphaned) head.append(orphanNote());
  const workingSeats = opts.workingSeats ?? [];
  if (workingSeats.length > 0) head.append(workingNote(workingSeats));
  syncTurns(repliesHost(body), view.thread.replies, opts);
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tools/newsprint/web/pane.test.ts`
Expected: PASS.

- [ ] **Step 5: Prove the mid-edit gate can fail**

Restore `body.replaceChildren()` at the top of `renderPane`. Re-run.
Expected: the mid-edit test FAILS on `marker.isConnected` — proving the gate detects the actual defect, not merely the absence of a class name. Restore.

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/pane.ts tools/newsprint/web/pane.test.ts
git commit -m "pane: turns are reconciled by reply handle, not rebuilt

replaceChildren on every doc change is fine for inert HTML and fatal for a turn
holding a mounted editor -- the homepage lost a half-typed draft to exactly this
on 2026-07-26. Turns keyed by handle, an edited turn never rebuilt."
```

---

## Task 9: `buildEditReply` — last-writer-wins, from a fresh lookup at save time

**PIN 4.** Two seats can touch one reply's range at once. The policy, now stated: **last-writer-wins over the range.** The record preserves everything either way — this is not a data-loss question — but the outcome must be well-formed and loud, never a silent interleave.

**The ADR 024 constraint is the load-bearing part.** `replyBlockRange` returns `{start, len}` — *offsets*. ADR 024: a reference that crosses a boundary is a name, never an offset, and the boundary here is time — the gap between opening an edit and saving it, during which peer transactions land. **The splice MUST be built at save time from a fresh `replyBlockRange` lookup keyed by the reply handle.** A range captured when the edit opened and used when it saved writes to whatever now occupies those offsets. Nothing in the signature may make the early-capture version expressible.

**Files:**
- Modify: `packages/marginalia/src/comments.ts`, `packages/marginalia/src/index.ts`, `tools/collab-proto/src/client-core.ts`, `tools/newsprint/web/writes.ts`
- Test: `packages/marginalia/src/edit-reply.test.ts` (create)

**Interfaces:**
- Produces: `buildEditReply(doc, agent, alloc, thread, replyHandle, paras: readonly InlinePara[]): Transaction`; `Client.editReply(thread, replyHandle, markdown, time?, seats?): TxnFile`; `Writer.editReply(thread, replyHandle, text): void`.

The signature takes `doc` and `replyHandle` — never a range — so the lookup happens inside, at call time. That is the ADR 024 rule made unexpressible-otherwise rather than merely documented.

**Gate-physics law, applied to an API shape (owner, 2026-08-06):** *enforcing the rule by signature rather than by comment, with the red-first step being "hoist the lookup into a parameter and watch the test fail," is the strongest form available.* A comment asks; a signature refuses; a red-first receipt proves the refusal bites. Do not weaken any of the three.

- [ ] **Step 1: Write the failing tests**

```ts
// packages/marginalia/src/edit-reply.test.ts
import { expect, test } from "vitest";
import { apply } from "@zettel/model";
import { buildEditReply, buildReply, buildReact, readThreads } from "./comments.ts";
// … threadFixture()/alloc() helpers as in retract-honesty.test.ts …

test("an edit replaces the reply's text and keeps its handle", () => {
  let doc = threadFixture();
  doc = apply(doc, buildReply(doc, "julian", alloc(), thread, "lets do it"));
  const before = readThreads(doc)[0]!.replies[0]!;

  doc = apply(doc, buildEditReply(doc, "julian", alloc(), thread, before.handle,
    [{ text: "let's do it", spans: [] }]));

  const after = readThreads(doc)[0]!.replies[0]!;
  expect(after.handle, "the reply must keep its identity").toBe(before.handle);
  expect(after.blocks[0]!.text).toBe("let's do it");
  expect(readThreads(doc)[0]!.replies).toHaveLength(1);
});

test("an edit preserves the reply's reactions", () => {
  let doc = threadFixture();
  doc = apply(doc, buildReply(doc, "julian", alloc(), thread, "lets do it"));
  const handle = readThreads(doc)[0]!.replies[0]!.handle;
  doc = apply(doc, buildReact(doc, "cc/a", alloc(), thread, handle, "👍", true));
  expect(readThreads(doc)[0]!.replies[0]!.reactions[0]!.count).toBe(1);

  doc = apply(doc, buildEditReply(doc, "julian", alloc(), thread, handle,
    [{ text: "let's do it", spans: [] }]));

  const after = readThreads(doc)[0]!.replies[0]!;
  expect(after.reactions[0]!.emoji, "reactions are keyed to the reply id, which survives").toBe("👍");
  expect(after.reactions[0]!.count).toBe(1);
});

test("an edit keeps the reply's position among its siblings", () => {
  let doc = threadFixture();
  doc = apply(doc, buildReply(doc, "a", alloc(), thread, "first"));
  doc = apply(doc, buildReply(doc, "b", alloc(), thread, "second"));
  doc = apply(doc, buildReply(doc, "c", alloc(), thread, "third"));
  const middle = readThreads(doc)[0]!.replies[1]!.handle;

  doc = apply(doc, buildEditReply(doc, "b", alloc(), thread, middle, [{ text: "SECOND", spans: [] }]));

  const texts = readThreads(doc)[0]!.replies.map((r) => r.blocks[0]!.text);
  expect(texts).toEqual(["first", "SECOND", "third"]);
});

// PIN 4. A peer's transaction lands INSIDE the edited reply's range between the moment the
// edit opened and the moment it saves. Last-writer-wins over the range: the save wins, the
// record stays well-formed, and the thread is still readable -- never a half-merged interleave.
test("a peer edit landing inside the range mid-edit yields a well-formed, last-writer-wins record", () => {
  let doc = threadFixture();
  doc = apply(doc, buildReply(doc, "julian", alloc(), thread, "original text"));
  const handle = readThreads(doc)[0]!.replies[0]!.handle;

  // The peer gets there first, changing the very range our edit is about to target.
  doc = apply(doc, buildEditReply(doc, "cc/peer", alloc(), thread, handle,
    [{ text: "peer's version", spans: [] }]));

  // Our save builds its splice NOW, from a fresh lookup -- not from a range captured when
  // the edit opened. This is the ADR 024 rule: the handle is the name, the range is derived.
  doc = apply(doc, buildEditReply(doc, "julian", alloc(), thread, handle,
    [{ text: "my version", spans: [] }]));

  const replies = readThreads(doc)[0]!.replies;
  expect(replies, "the thread must not have grown a phantom reply").toHaveLength(1);
  expect(replies[0]!.handle).toBe(handle);
  expect(replies[0]!.blocks.map((b) => b.text).join("")).toBe("my version");
  expect(replies[0]!.deleted).toBe(false);
});

test("editing a reply that does not exist refuses loudly", () => {
  const doc = threadFixture();
  expect(() => buildEditReply(doc, "julian", alloc(), thread, "0.bm9wZQ",
    [{ text: "x", spans: [] }])).toThrow(/reply block not found/);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run packages/marginalia/src/edit-reply.test.ts`
Expected: FAIL — `buildEditReply` is not exported.

- [ ] **Step 3: Implement**

In `comments.ts`, beside `buildRetractReply`:

```ts
// Edit a reply IN PLACE: one path-scoped splice that replaces the reply's content runs while
// KEEPING its first-block marker. That marker is the reply's identity -- its handle, its
// byline, its reaction target, and its position among siblings all key off it. A
// retract-then-repost would change all four; this changes none.
//
// THE RANGE IS LOOKED UP HERE, FROM `doc`, AT CALL TIME -- never passed in. ADR 024: a
// reference crossing a boundary is a name, never an offset, and the boundary this one crosses
// is TIME. Between an edit opening on screen and its save, peer transactions land in the same
// slot; a range captured at open and used at save writes to whatever now occupies those
// offsets. `replyHandle` is the name; `{start, len}` is derived from it, here, immediately
// before use. Do not add a range parameter, however convenient it looks at a call site.
//
// CONCURRENCY: last-writer-wins over the range. Two seats editing one reply converge on the
// later splice by ordinary splice-over-splice rules; the record keeps both transactions and
// the reading shows the winner. No merge, no interleave.
export const buildEditReply = (
  doc: Doc, agent: AgentId, alloc: Allocator, thread: string, replyHandle: string,
  paras: readonly InlinePara[],
): Transaction => {
  const threadId = parsePositionId(thread);
  const body = bodyDocOf(doc, threadId);
  const markerId = parsePositionId(replyHandle);
  const { start, len } = replyBlockRange(body, markerId);   // fresh, every time
  const path = [{ islandId: threadId, slotId: "body" }];
  // Keep the marker (start), replace everything after it (start + 1 .. start + len).
  const source = paras.length > 0 ? paras : [{ text: "", spans: [] as readonly ReplyMarkSpan[] }];
  // … build `content` from `source` exactly as buildReplyRich does, but WITHOUT the leading
  // REPLY_FIRST marker for the first paragraph (it survives); continuation paragraphs still
  // get REPLY_CONT markers …
  const splice = spliceAt(body, start + 1, len - 1, content, undefined, path);
  const postSlot = applyToSlot(doc, threadId, splice);
  const markOps: MarkChange[] = markSpecs.map((m) =>
    addMark(postSlot, m.from, m.to, m.type, alloc.alloc(1)[0]!, m.value, path));
  return tx(meta("edit-reply", agent), splice, ...markOps);
};
```

Export `replyBlockRange` (it is currently module-private) or keep `buildEditReply` in the same file — prefer the latter; do not widen the module's surface for one caller.

Add to `index.ts`'s exports, then `Client.editReply`:

```ts
  editReply(thread: string, replyHandle: string, markdown: string, time?: number, seats: readonly string[] = []): TxnFile {
    const paras = parseMentions(parseMarkdownToParas(markdown), seats);
    return this.commit((doc, alloc) => ({
      txn: buildEditReply(doc, this.agent, alloc, thread, replyHandle, paras), extra: null,
    }), time).file;
  }
```

And `Writer.editReply`, same six-step shape:

```ts
    editReply(thread, replyHandle, text) {
      ensureFlushed();
      postAndApply(client.editReply(thread, replyHandle, text, undefined, deps.mentionableSeats?.() ?? []));
    },
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run packages/marginalia/src/edit-reply.test.ts`
Expected: PASS — 5 tests.

- [ ] **Step 5: Prove the ADR 024 gate can fail**

Temporarily hoist the `replyBlockRange` call into a parameter (capture it before the peer's transaction, pass it in). Re-run the concurrency test.
Expected: FAIL — the splice lands at stale offsets and the reading shows a malformed or wrongly-truncated reply. Restore. This is the check that the fresh-lookup rule is doing work, not just being asserted in a comment.

- [ ] **Step 6: Commit**

```bash
git add packages/marginalia/src/comments.ts packages/marginalia/src/index.ts \
        packages/marginalia/src/edit-reply.test.ts \
        tools/collab-proto/src/client-core.ts tools/newsprint/web/writes.ts
git commit -m "marginalia: edit a reply in place, from a range looked up at save time

The reply's first-block marker survives, so its handle, byline, reactions and
position all survive with it. The range is derived from the handle inside the
builder, never passed in: ADR 024 says a reference crossing a boundary is a name,
and the boundary here is time. Concurrency is last-writer-wins over the range."
```

---

## Task 10: The in-turn edit affordance

**Files:**
- Modify: `tools/newsprint/web/pane.ts`, `tools/newsprint/web/main.ts`, `tools/newsprint/web/newsprint.css`
- Test: `tools/newsprint/web/pane.test.ts`

**Interfaces:**
- Consumes: `writer.editReply`, `writer.retractReply`, `writer.react`, `syncTurns`' `editingHandle`.
- Produces: `RenderPaneOpts` gains `onEdit(handle)`, `onCancelEdit()`, `onSaveEdit(handle, text)`, `onRetractReply(handle)`.

- [ ] **Step 1: Write the failing tests**

```ts
// append to tools/newsprint/web/pane.test.ts
test("my own reply offers edit and retract; someone else's does not", () => {
  const paneEl = document.createElement("div");
  renderPane({
    view: viewWith([reply("r1", "mine", "julian"), reply("r2", "theirs", "cc/a")]),
    paneEl, agent: "julian", ...noopHandlers,
  });
  const mine = paneEl.querySelector('[data-reply="r1"]')!;
  const theirs = paneEl.querySelector('[data-reply="r2"]')!;
  expect(mine.querySelector('[aria-label="Edit reply"]')).not.toBe(null);
  expect(mine.querySelector('[aria-label="Retract reply"]')).not.toBe(null);
  expect(theirs.querySelector('[aria-label="Edit reply"]'), "only the author may edit").toBe(null);
});

test("the edited turn hosts an editor and a save/cancel pair; the composer is untouched", () => {
  const paneEl = document.createElement("div");
  const composer = document.createElement("div");
  composer.id = "pane-composer";
  paneEl.append(composer);
  renderPane({
    view: viewWith([reply("r1", "mine", "julian")]),
    paneEl, agent: "julian", editingHandle: "r1", ...noopHandlers,
  });
  const editing = paneEl.querySelector('[data-reply="r1"]')!;
  expect(editing.querySelector(".turn-edit-host")).not.toBe(null);
  expect(editing.querySelector('[aria-label="Save reply"]')).not.toBe(null);
  expect(editing.querySelector('[aria-label="Cancel edit"]')).not.toBe(null);
  expect(composer.isConnected, "the composer must stay free for a new reply").toBe(true);
});

test("Save reports the edited text on the reply's own handle", () => {
  const paneEl = document.createElement("div");
  const onSaveEdit = vi.fn();
  renderPane({
    view: viewWith([reply("r1", "mine", "julian")]),
    paneEl, agent: "julian", editingHandle: "r1", ...noopHandlers, onSaveEdit,
  });
  const host = paneEl.querySelector<HTMLElement>(".turn-edit-host")!;
  host.textContent = "edited text";
  paneEl.querySelector<HTMLButtonElement>('[aria-label="Save reply"]')!.click();
  expect(onSaveEdit).toHaveBeenCalledWith("r1", expect.stringContaining("edited"));
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tools/newsprint/web/pane.test.ts`
Expected: FAIL — no controls exist.

- [ ] **Step 3: Implement**

In `turn()`, when `reply.author === opts.agent`, append a controls row with Edit and Retract buttons calling `opts.onEdit?.(reply.handle)` / `opts.onRetractReply?.(reply.handle)`. When `reply.handle === opts.editingHandle`, render `.turn-edit-host` (a `div` the caller mounts an editor into) plus Save/Cancel instead of the static blocks.

In `main.ts`, hold `let editingHandle: string | null = null`, mount an `@zettel/editor` into `.turn-edit-host` after each `renderPane` when `editingHandle` is set and no editor is mounted yet, register it as a surface with `REPLY_FEATURES`, and tear both down on save or cancel. Save calls:

```ts
      try {
        writer?.editReply(activeHandle!, handle, text);
        editingHandle = null;
        paintPane();
      } catch (err) {
        if (!(err instanceof MintRefusedError)) throw err;
        reportRefusal();
      }
```

Add CSS for `.turn-controls`, `.turn-edit-host` (same `white-space: pre-wrap` + transparent treatment as `.composer-input` — add it to the shared selector list from Task 5), `.rx-row`, `.chip`, `.rx-tray`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tools/newsprint/web/pane.test.ts`
Expected: PASS.

- [ ] **Step 5: Full suites**

Run: `npx vitest run` then `sh <scratchpad>/e2e.sh`
Expected: unit green (baseline + everything added); e2e no worse than 12 failed / 18 passed.

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/pane.ts tools/newsprint/web/main.ts tools/newsprint/web/newsprint.css tools/newsprint/web/pane.test.ts
git commit -m "pane: react to a reply, edit it in its own bubble, retract it"
```

---

## Task 11: The dead-button gate, and filing the TTY finding

**PIN 1** (the gate row § 6.2 was missing) and **PIN 6** (file the § 7 finding rather than leaving it in a spec section).

**Files:**
- Modify: `tools/newsprint/web/main.ts`, `tools/newsprint/web/composer.test.ts`
- Create: `docs/cli-seat-tty-gate-finding.md`

- [ ] **Step 1: Write the failing test**

```ts
// append to tools/newsprint/web/composer.test.ts
// PIN 1. "A send that cannot happen must say so" was a comment, and a comment is
// unfalsifiable. This is the counter. The draft survives EITHER WAY -- what changes is that
// the reader is told, instead of clicking a dead button.
test("a send that cannot happen reports a refusal and keeps the draft", () => {
  const refusals: string[] = [];
  const c = createComposer({
    onSend: () => false,                      // the writer===null shape, from main.ts
    onUnavailable: (why) => refusals.push(why),
  });
  c.setThread("t1");
  c.insertText("a draft that must not be lost");

  (c.el.querySelector(".composer-send") as HTMLButtonElement).click();

  expect(refusals, "a refused send must say so, not fail silently").toHaveLength(1);
  expect(c.draftOf("t1")).toContain("a draft that must not be lost");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tools/newsprint/web/composer.test.ts`
Expected: FAIL — `onUnavailable` does not exist; the refusal is silent.

- [ ] **Step 3: Implement**

Add `onUnavailable?(why: string): void` to `createComposer`'s options. In `doSend`:

```ts
    if (opts.onSend(current, text) === false) {
      // The draft stays (it always did). What is new is that the reader hears about it: a
      // button that does nothing and says nothing is indistinguishable from a broken one.
      opts.onUnavailable?.("not connected yet — your reply is still here, try again in a moment");
      return;
    }
```

In `main.ts`, wire `onUnavailable: (why) => reportRefusal(why)` (extend `reportRefusal` to take an optional message, defaulting to its current text).

**This is not a fix for the reported send bug**, which is unreproduced (spec § 6). It closes a silent path that is wrong regardless. Say exactly that in the commit message and nowhere claim item 4 is resolved.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tools/newsprint/web/composer.test.ts`
Expected: PASS.

- [ ] **Step 5: File the TTY finding**

Create `docs/cli-seat-tty-gate-finding.md` with the ADR 021 shape (a promise at one boundary, silently broken at another), containing:

- The claim: `zettel init` prints `seat stored: …/zettel/identity.json (global human default)`, and every non-TTY write verb then refuses to honour it.
- The mechanism: `resolveSeat(dir, ARGV_AGENT, { allowGlobal: process.stdin.isTTY })` — `index.ts:493`, `seat.ts:220`.
- The minimal repro, verbatim and runnable:

```sh
S=$(mktemp -d)
{ sleep 0.4; printf 'Julian Krispel\n'; sleep 0.6; printf '\n'; sleep 0.6; } \
  | ZETTEL_AGENT="" XDG_CONFIG_HOME="$S/xdg" script -q /dev/null \
    node --import "$(node --input-type=module -e "import{fileURLToPath}from'node:url';console.log(fileURLToPath(import.meta.resolve('tsx')))")" \
    tools/zettel-cli/src/index.ts init "$S/r.zettel"
cat "$S/xdg/zettel/identity.json"     # => {"seat":"julian-krispel","chosen":"…"}
ZETTEL_AGENT="" XDG_CONFIG_HOME="$S/xdg" node --import <loader> \
  tools/zettel-cli/src/index.ts comment "$S/r.zettel" <handle> "note"
# => zettel: no agent identity for a write.
```

- The cost: **10 of the 13 newsprint e2e failures**, i.e. a fixture-coverage hole. The suite's "green" says little about the pane until those are revived.
- Explicitly: out of scope for the margin-editor slice; not fixed here.

**The roadmap row is BLOCKED on a fix in another slice's ledger — check before starting this step.**

`zettel read docs/roadmap.zettel` fails with `Cannot read properties of undefined (reading 'agent')`. Diagnosed by the owner, 2026-08-06, and **not this slice's to fix**:

```
TypeError: Cannot read properties of undefined (reading 'agent')
    at serializePositionId
    at walk (bodyReadings)   ← tools/zettel-cli/src/reading.ts:76
    at cmdRead
```

Cause: the shadow-container merge (`096836c`). `bodyReadings` walks `project(doc).children` and calls `serializePositionId(block.id)` on every node — a `ShadowNode` has no id, by design. `roadmap.zettel` is precisely the record the shadow fix heals (seven stranded ordered-list items now project under a shadow), so it is the record that crashes; `margin.zettel` projects no shadows and reads fine, which is why it looked record-specific. `read`, `find` and `since` all route through `bodyReadings`, so agents currently cannot read any record containing a stranded container — and the CLI is the agents' only door.

The fix belongs to the shadow slice: in `bodyReadings`' walk, `if (block.kind === "shadow") { walk(block.children, block.blockType); continue; }` — recurse with the shadow's `blockType` as `parentType` so ordered-list ordinals render, and never emit a row for the shadow itself.

**Dependency:** this step's roadmap row is unblocked the moment that lands. Do not wait on it to start Tasks 1–10; if it has not landed when you reach this step, write the finding doc, leave the row unfiled, and say so.

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/composer.ts tools/newsprint/web/composer.test.ts \
        tools/newsprint/web/main.ts docs/cli-seat-tty-gate-finding.md
git commit -m "composer: a send that cannot happen says so -- and the TTY finding, filed

The refusal counter is Pin 1: 'must say so' was a comment, and a comment is
unfalsifiable. NOT a fix for the reported send bug, which remains unreproduced
(spec 6) -- this closes a silent path that is wrong either way.

The CLI seat/TTY finding gets its own doc with a runnable repro. It is behind 10
of the 13 e2e failures. The roadmap row it deserves could not be filed: the
roadmap record itself currently cannot be read."
```

---

## Self-Review

**Spec coverage.** § 1.1 → Tasks 1, 2. § 1.2 → Tasks 5, 6. § 1.3 → Task 6. § 2 (feature list) → Task 1. § 2.1 (three consumers) → Tasks 2, 3. § 3 (registry) → Task 1, routed in 2. § 4 (composer) → Task 4. § 4.1 (CSS) → Task 5. § 5.1 (reactions) → Task 7. § 5.2 (edit) → Tasks 8, 9, 10. § 6 (send) → Tasks 6, 11. § 7 (TTY) → Task 11. § 8 (verification) → every task's run steps. All six pins: 1 → Task 11; 2 → Tasks 1, 3; 3 → Task 4; 4 → Task 9; 5 → Task 7; 6 → Task 11.

**Placeholder scan.** One deliberate ellipsis remains, in Task 9 Step 3 (`… build content from source exactly as buildReplyRich does …`) — it points at a 20-line loop in the same file that the implementer must mirror rather than re-derive, and re-transcribing it here would invite drift between the plan and `buildReplyRich`. Task 10 Step 3 describes DOM assembly in prose because its tests fully pin the required structure. Everything else carries runnable code.

**Type consistency.** `SurfaceFeatures.blocks` is `ReadonlySet<BlockFeature>` throughout; `matchHeadingBinding`'s second parameter is widened to `ReadonlySet<string>` **on purpose** (Task 2, Step 3), because `@zettel/editor` must not import from `tools/`. `editor()` is a getter in every registry usage. `reply.handle` is the edit/react/retract target everywhere. `Writer` verb names — `react`, `retractReply`, `editReply` — match `Client`'s.

**Known open item.** Task 11's roadmap row is blocked on the roadmap record being unreadable. Flagged in the task, not silently dropped.

---

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-08-06-margin-editor-parity.md`.
