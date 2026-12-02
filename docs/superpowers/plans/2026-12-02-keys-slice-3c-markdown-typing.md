# Keys slice 3c: markdown typing rules as a keymap — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan. One task; steps use checkbox (`- [ ]`) syntax.

**Goal:** Typing `# `, `- `, `1. `, `[ ] `, `> `, a fence, or `` `code` `` and a space converts the block or text, through a keymap a host can drop, extend or replace.

**Architecture:** Core gains one key form, `text:<typed>`, asked when text is about to be typed. The rules in `packages/editor/src/input-rules.ts` and `input-rule-ops.ts` (called by nothing today) become commands in one keymap, `markdownTyping`, exported from `@zettel/editor` and on by default in `createEditor`. The two old files and their exports are deleted.

**Tech Stack:** TypeScript, vitest (jsdom), Playwright.

**Spec:** `docs/superpowers/specs/2026-11-26-schema-design.md` (phase 3; "slice 3a, as built" and "slice 3b, as built" are the model). Proposal approved by Julian 2026-12-02.

## Global Constraints

- Shell: plain single commands only. No `cd` prefix, no `;`, `&&`, pipes, no `node -e`. Typecheck: `node scripts/typecheck-all.mjs`. Tests: `node scripts/with-fresh-tmpdir.mjs npx vitest run` (one file: append ONE path, no `-t`). Never run `pnpm`.
- Edit files with Edit/Write only; no scripted sweeps. `git mv`/`git rm` are fine.
- Stage explicit paths; never `git add -A`, `git add .`, `git add -u`. Never push. Commit on `keys-slice-3c` only. `git commit` takes the whole index: check `git status` first.
- Every commit message ends with `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- Do not dispatch subagents. Do not run Playwright (the controller does).
- Less code is better: delete what a change replaces; report non-test lines added and removed against the base commit.
- Public types are derived from declarations; no `unknown` handed to a host; a block or mark is named by its definition.
- Core (`mount.ts`, `input.ts`, `commands.ts`) must not gain a block, mark or key name. `text:` is a key form, like `input:`.
- If a gate's allowlisted count must move, STOP and report old and new counts.

## Public surface after this slice

```ts
// @zettel/view-dom (commands.ts): a new key form
keymap({ "text: ": [command] })     // asked when " " is about to be typed at the selection

// @zettel/editor
export const markdownTyping: Keymap  // "text: " and Enter bindings
// createEditor with no `keys`: [markdownTyping, ...defaultKeys]. A host passing `keys` gets exactly its own.
```

**Removed public surface:** `matchInputRule`, `inputRuleOps`, the `InputRule` type, and the files `input-rules.ts`, `input-rule-ops.ts` with their tests (cases move to the new test file).

## Decisions (controller's; record disagreements in the report, do not silently diverge)

1. **The key form.** `text:` followed by one or more characters, spelled exactly (not lowercased). On a cancelable `beforeinput` of type `insertText` whose `data` is a non-empty string, outside composition (the same condition the bound-key path uses), core asks `boundTo("text:" + data)` through `claim`, with the range the typing path would use, before the typing edit is planned. A claimed one is prevented and the text is not typed; an unclaimed one types as today. A surface with no `text:` binding does no extra work per keystroke (check the bindings before resolving a range). `handle.insertText` does not ask.
2. **What a rule's edit is.** One edit, one undo step: the trigger characters deleted, the block or text converted, the caret where typing continues. The typed space is never inserted. Undo gives back the trigger characters as typed, without the space (the old `input-rule-ops.test.ts` contract).
3. **The rules, and when each fires** are those of `matchInputRule` + `inputRuleOps`, case for case: block rules only when the text before a cursor is the whole trigger; nothing inside a `code` block; `#`/`##`/`###`; `-`/`*`/`+`; `N.` with the list's `start`; `[ ]`/`[x]`/`[X]` (also on an existing list item, where it only sets `checked`); `>`; a fence with its lang on space or Enter; `` `x` `` then space (backticks removed, a plain space typed after, `code` mark between). A refusal the old function made by returning null (containment, a block with children, a list item) is a command returning null, so the space is typed.
4. **A range selection, or an island:** every rule returns null.
5. **Where the code lives.** `packages/editor/src/markdown-typing.ts`, built on the public command surface (`EditorState`, `BlockHandle`, `Edit`, `offsetAt`) and the model's and projection's public functions. Joining and folding neighbouring lists must be the same code the list commands use: if that needs `default-keys.ts`'s `listOps` generalised to the ordered family and exported, export exactly one function for it and say so in the report. Do not copy it.
6. **Enter for the fence** is an `Enter` binding in `markdownTyping`, asked before `defaultKeys`' Enter commands because `markdownTyping` comes first.
7. **Bare `mount` does not get the rules**; only `createEditor`'s default does.

## Review Focus

- Each rule typed with real `beforeinput` events into a `createEditor` surface: the document after, the caret after, and after one undo.
- `# ` typed in the middle of a paragraph's text, in a list item, in a code block, in a table cell.
- `- ` in a paragraph between two bullet lists: one list results.
- `2. ` starts a list at two; a number too large to hold exactly converts nothing.
- A space typed during composition: no rule is asked.
- A host passing `keys: defaultKeys`: nothing converts, the space is typed.
- A space typed over a range selection replaces the range as today.
- A claimed space, then the next typed character: one caret, text lands in the converted block (the `handled` flag must not swallow the next input).

## Task 1

**Files:**
- Create: `packages/editor/src/markdown-typing.ts`, `packages/editor/src/markdown-typing.test.ts`, `packages/view-dom/demo/typing.html`, `packages/view-dom/demo/typing.ts`, `packages/view-dom/e2e/typing.e2e.ts`
- Modify: `packages/view-dom/src/commands.ts`, `packages/view-dom/src/mount.ts`, `packages/editor/src/editor.ts`, `packages/editor/src/index.ts`
- Delete: `packages/editor/src/input-rules.ts`, `input-rule-ops.ts`, `input-rules.test.ts`, `input-rule-ops.test.ts`

- [ ] **Step 1: Pin on the base, no source change:** with `createEditor`, typing each trigger and a space leaves the literal text (nothing converts today); a `keymap` with a `text:` key throws today. These flip in Step 3; list them.
- [ ] **Step 2: The key form.** `spell` accepts `text:` + at least one character; `mount`'s binding check allows it; `onInput` asks it (decision 1). Unit tests in view-dom with a host command bound to `"text: "` and to `"text:x"`: claimed (prevented, not typed, edit applied, one undo step), unclaimed (typed), composition (not asked), `{}` (prevented, counted in `bailed`), a throwing command (skipped, reported, the text typed), a table cell, and that the next typed character after a claim is not swallowed.
- [ ] **Step 3: `markdownTyping`.** Port every case of `input-rules.test.ts` and `input-rule-ops.test.ts` to `markdown-typing.test.ts`, driven by real events on a `createEditor` surface where the old test's property can be seen there; say which cases could not be ported and why. Then delete the four old files and their exports. `createEditor` defaults to `[markdownTyping, ...defaultKeys]`.
- [ ] **Step 4: Browser test.** `typing.html` + `typing.ts`: a page mounting `createEditor` (imported by relative path from `packages/editor/src/index.ts`) on one empty paragraph, exposing the editor on `window.__editor` as the other demos do. `typing.e2e.ts`, three tests with real keyboard typing: `# Title` gives a heading reading "Title"; `- a`, Enter, `b` gives one list of two items; `# ` then the undo key gives a paragraph reading "#". Follow `task-checkbox.e2e.ts` for structure. The controller builds `typing.bundle.js` and runs it.
- [ ] **Step 5:** `node scripts/typecheck-all.mjs` clean; full suite green. Commit. Report (status, commits, totals, non-test lines added/removed vs the base, deliberate differences from the old rules, cases not ported, anything in the plan that was wrong).
