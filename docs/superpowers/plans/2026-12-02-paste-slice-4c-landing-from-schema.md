# Paste slice 4c: where pasted blocks land, from the schema — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. One task; steps use checkbox (`- [ ]`) syntax.

**Goal:** `landPaste` decides where pasted blocks land, and what each becomes there, from `schema.canContain` alone, so a host's containers and list-like blocks get correct paste with no host code. `default-paste.ts` stops naming `blockquote` and `list-item`; the readers lose their list-landing paths.

**Architecture:** `landPaste` computes a *place* from the caret block and the schema, hands the reader only `(alloc, at, parent)`, then *fits* what the reader built to that place in one pass (retype, reparent, unwrap, join), adjusting mark offsets for any marker it drops.

**Tech Stack:** TypeScript, vitest (jsdom), Playwright.

**Spec:** `docs/superpowers/specs/2026-11-26-schema-design.md` ("Paste slice 4b, as built" is the base). Design artifact section "Slice 4c: where pasted blocks land, proposal". Approved by Julian 2026-12-02 ("Sounds good"): approach A; a block the place cannot hold becomes the block that place holds.

## Global Constraints

- Shell: plain single commands only. No `cd` prefix, no `;`, `&&`, pipes, no `node -e`. Typecheck: `node scripts/typecheck-all.mjs`. Tests: `node scripts/with-fresh-tmpdir.mjs npx vitest run` (one file: append ONE path, no `-t`). Never run `pnpm`.
- Edit files with Edit/Write only; no scripted sweeps. `git mv`/`git rm` are fine.
- Stage explicit paths; never `git add -A`, `git add .`, `git add -u`. Never push. Commit on `paste-slice-4c` only. `git commit` takes the whole index: check `git status` first.
- Every commit message ends with `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- Do not dispatch subagents. Do not run Playwright (the controller does).
- **Less code is the point.** Report non-test lines added and removed against the base. If the slice cannot end with fewer non-test lines than it started with, STOP and report before finishing.
- No `unknown` in anything a host is handed or returns.
- After this slice `default-paste.ts` names only `checked`; `clipboard-html.ts` no longer has `listBlocks` or `ListLanding`; `markdown-paste.ts` no longer has `intoList`.
- A pinned test whose expectation must change is changed in its own commit-visible hunk and listed in the report with old and new value. Never weaken a test to pass.

## The rule

"Caret block" B is the block the paste starts in (`first`); P its parent (or the top level); T is `schema.textBlock`.

**Place** (first match):

| Mode | When | Home | A block the home cannot hold becomes |
|---|---|---|---|
| siblings | P is not the top level and `!canContain(P.type, T)` | P | `B.type`; the first pasted block joins B (no join when B is empty and replaced) |
| inside | B holds text and `canContain(B.type, T)` | B, after its own text | T |
| beside | otherwise | P | T |

**Fit**, for each block the reader built at the top of the paste, against the home:
- the home can hold its type → unchanged;
- it holds no text (`text: false`, e.g. a list) → its marker is dropped and its children take its place, each fitted;
- otherwise → retyped as the table says; attributes the new type does not declare are dropped; its children are kept under it when the new type can hold them, else fitted after it.

**Tail** (text after the range, block pastes only): in *inside* mode a T under B; otherwise a block of the last block's type under its parent, as today.

**Own text in inside mode:** B's text before the caret stays B's own text. No block is made for it (today a quote moves it into a new paragraph; that goes).

**Plain lines** (`plain`): claimed when the mode is *inside* (lines after the first are T under B), or *siblings* with leading indentation to trim, or a todo box. Core's last resort is unchanged.

**Todo box** stays named (`checked`): every item this paste makes in a todo's list, the tail item included (today it gets none: fix), starts unchecked unless it carries its own value.

## Public surface

```ts
// before
landPaste(state, block, build: (alloc, at, parent, landing: ListLanding | undefined) => { content; marks } | null): Edit | null
// after
landPaste(state, block, build: (alloc, at, parent) => { content: Run[]; marks: PasteMark[] } | null): Edit | null
```

`ListLanding` is removed from `@zettel/view-dom` and `@zettel/editor`.

## Review Focus

- Every existing list test (`mount.list-edges.test.ts`, `markdown-paste.test.ts`): nested lists stay nested under their items, a `<br>` makes items, the first block joins, a pasted todo keeps its own box state.
- Mark offsets after a dropped marker: a bold word in the second item of a pasted list, pasted into a list item, is bold on the right characters (root and table cell).
- Ids still ascend in document order after fit.
- Host `steps > step` (pins 11): R gives steps in order; tail after the paste.
- A paste into an empty B in each mode.
- A range paste that starts in one mode and ends in another (list item → paragraph; quote text → paragraph).

## Task 1: place and fit

**Files:** `packages/view-dom/src/default-paste.ts`, `clipboard-html.ts`, `index.ts`; `packages/editor/src/markdown-paste.ts`, `index.ts`; tests beside them (`mount.paste-landing-pins.test.ts` holds 34 pins of today's behaviour).

- [ ] **Step 1:** Before any source change, write down for each of the 34 pins, and for each existing quote/list paste test, what the rule above gives. Any case where the rule gives something worse than today that the plan does not name (text lost, order broken, a type lost that today survives) → STOP and report it with the case.
- [ ] **Step 2:** Place + fit in `landPaste`; `build` loses `landing`. Delete `listBlocks`/`ListLanding` use from the HTML reader and `intoList` from the markdown reader: both build plain blocks under `parent`.
- [ ] **Step 3:** `plain` by mode; the todo tail box.
- [ ] **Step 4:** Update pins that the rule changes (expected: details summary, callout own text, step, Q into a quote, quote own-text prefix, todo tail). Add the Review Focus tests. Red-prove the new ones where practical.
- [ ] **Step 5:** typecheck clean; full suite green. Commit. Report: status, commits, totals, non-test lines added/removed vs base per file, every pin or existing test whose expectation changed (old → new), every case that differs from the plan's rule, names left in `default-paste.ts`, anything in the plan that was wrong.
