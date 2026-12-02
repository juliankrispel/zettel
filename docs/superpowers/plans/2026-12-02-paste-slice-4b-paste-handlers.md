# Paste slice 4b: the `paste` list; capabilities and markdown leave core — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan. Two tasks; steps use checkbox (`- [ ]`) syntax.

**Goal:** A host can replace or extend paste with its own handlers; `mount.ts` names no block type for paste, has no `capabilities` option, and `@zettel/view-dom` no longer depends on `@zettel/markdown`.

**Architecture:** `mount` takes `paste: PasteHandler[]`, asked in order like key commands; each returns an `Edit` or null. Today's rich paste (HTML reading, the landing folds now in `mount.ts` `onInput`, `planEdit`'s structured-paste branch) becomes one handler, `defaultPaste()`, in `@zettel/view-dom`. Markdown reading becomes a second handler, `markdownPaste`, in `@zettel/editor`. Core keeps one type-free last resort: plain text.

**Tech Stack:** TypeScript, vitest (jsdom), Playwright.

**Spec:** `docs/superpowers/specs/2026-11-26-schema-design.md` (line 417 "Paste"; "Paste slice 4a, as built" is the base). Design artifact: "Slice 4b: the `paste` list, details to approve", with "Decided (Julian, 2026-12-02): capabilities and markdown leave core".

## Global Constraints

- Shell: plain single commands only. No `cd` prefix, no `;`, `&&`, pipes, no `node -e`. Typecheck: `node scripts/typecheck-all.mjs`. Tests: `node scripts/with-fresh-tmpdir.mjs npx vitest run` (one file: append ONE path, no `-t`). Never run `pnpm`.
- Edit files with Edit/Write only; no scripted sweeps. `git mv`/`git rm` are fine.
- Stage explicit paths; never `git add -A`, `git add .`, `git add -u`. Never push. Commit on `paste-slice-4b` only. `git commit` takes the whole index: check `git status` first.
- Every commit message ends with `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- Do not dispatch subagents. Do not run Playwright (the controller does).
- Less code is better: delete what a change replaces; report non-test lines added and removed against the base commit. This slice should REMOVE lines from `mount.ts` and `input.ts`.
- Public types are derived from declarations; no `unknown` handed to a host.
- After Task 1, `mount.ts` holds no block, mark or tag name on any paste path (`"blockquote"`, `"list-item"`, `"paragraph"`, `"checked"` at today's lines ~2584–2614 go).
- Behaviour is preserved: every existing paste, list-edges and blockquote test passes unchanged, except tests that set `capabilities` (deleted with the option) and the differences this plan names.
- If a gate's allowlisted count must move, STOP and report old and new counts.

## Public surface after this slice

```ts
// @zettel/view-dom (commands.ts)
export interface Clipboard { readonly text: string; readonly html: string }
export type PasteHandler = (clipboard: Clipboard, state: EditorState) => Edit | null;
export interface EditorState { /* as today, plus */ readonly views: readonly View[] }  // the views this surface draws and reads with

// @zettel/view-dom
export const defaultPaste: () => PasteHandler;      // HTML through the views, landing in lists and quotes, plain text in a list item or quote
mount(host, { paste?: readonly PasteHandler[] })    // omitted: [defaultPaste()]

// @zettel/editor
export const markdownPaste: PasteHandler;
createEditor({ paste?: readonly PasteHandler[] })   // omitted: [markdownPaste, defaultPaste()]
```

**Removed public surface:** `MountCapabilities` and the `capabilities` option of `mount` and `createEditor` (all four fields; not moved anywhere). `planEdit`'s `"paste"` intent keeps only the plain form (`text`, `sibling`); its `html`/`markdown`/`container`/`tail`/`into` fields, `HtmlPaste`, and `intentOf`'s `html`/`views` parameters go if nothing else needs them. `@zettel/view-dom`'s dependency on `@zettel/markdown` (Task 2).

## Decisions (controller's; record disagreements in the report, do not silently diverge)

1. **When handlers are asked.** On a cancelable `beforeinput` of type `insertFromPaste` or `insertFromPasteAsQuotation`, with `clipboard.text`/`clipboard.html` as mount reads them today (including the stashed `text/html` from the `paste` event). Through the same `claim` path a bound key uses (state built at the live selection, contained throws reported as skips, `{}` counted in `bailed`, one undo step, selection from the `Edit`). Not asked when the range covers a region this surface hides (the carve): core's last resort runs, as for Enter. Not asked when both strings are empty: that is reported as an empty clipboard (a skip whose detail says so; reuse the existing skip code).
2. **Core's last resort** when no handler claims: the clipboard's plain text, `\r\n`/`\r` normalised, each further line a new block of the same type and parent as the block the caret is in (`schema.textBlock` at the top level when there is no such block). No type name. This is `planEdit`'s plain paste branch with a generic `sibling`; it keeps the carve.
3. **`defaultPaste()`** owns everything else that paste does today, with the same results: reading HTML through `state.views`; the list landing (`ListLanding`, `listBlocks`), the quote `container`/`sibling`, the `tail`, the empty-block replacement; and the plain-text specifics that name types (lines pasted in a todo item get its box state; lines pasted in a quote become its child paragraphs; leading indentation trimmed in a list item). It returns null when it has nothing type-specific to add (plain text in a plain paragraph), so core's last resort handles that.
4. **`markdownPaste`** (Task 2) reads `clipboard.text` when `markdownPaste`'s recogniser says it is markdown (today's `markdownPaste()` test in `input.ts`), and lands through the SAME landing code `defaultPaste` uses. Export from `@zettel/view-dom` exactly the one function (or two) that landing needs to be shared; name them in the report. Do not copy the landing code. Order `[markdownPaste, defaultPaste()]` reproduces today's preference: rich HTML wins, else recognised markdown, else plain. For that, `markdownPaste` returns null when the clipboard's HTML is rich for the surface's views (`richHtml(clipboard, state)`, exported from `@zettel/view-dom`), so `defaultPaste()`'s type-specific plain handling (quote, todo item, list trim) cannot shadow markdown.
5. **`capabilities` is deleted, not moved.** Delete the option, `MountCapabilities`, the downgrade at `mount.ts` ~2537–2543, both `inheritBlockContextOnPaste` conditions, the pass-through in `createEditor`, and every test that sets a capability. A test in `mount.capabilities.test.ts` that does not set one stays (move it to the file it belongs to if the file would otherwise be misnamed).
6. **A thrown handler** is contained as a thrown key command is. The `ViewThrew`/`pasteContained` machinery from 4a stays only if still needed after that; if a throwing view is now caught by the handler containment with the same visible result (one `hook-threw` skip, the plain text lands, one undo step), delete it.
7. **Undo.** A claimed paste is one undo step and typing right after it starts a new one (today it joins the paste's step: pin on the base first, then fix).
8. **Allocation.** A handler gets ids from `state.id(count)`; the post-edit document for mark offsets from `state.after(ops)`. If the offset-based reader needs an `Allocator`, adapt one over `state.id` inside `defaultPaste`; do not widen `EditorState` beyond `views`.

## Review Focus

- A host handler listed first claims a paste; listed after `defaultPaste()` it is asked only when that returns null; `paste: []` leaves plain text only, with lines as same-type siblings (three lines in a list item → three items, no box logic).
- Every case in `mount.paste.test.ts`, `mount.list-edges.test.ts`, `mount.blockquote.test.ts`, `mount.paste-views.test.ts` and `e2e/paste*.e2e.ts` unchanged.
- Markdown pasted into: a paragraph, an empty paragraph, a list item, a quote, a table cell — same results as the base through `createEditor`; through bare `mount` (no `markdownPaste`) it lands as its literal text.
- A paste over a range that covers a hidden block (`showBlock`): plain text, the hidden block untouched.
- Paste then type then undo once: only the typed text goes.
- A handler that throws; a handler returning `{}`.

## Task 1: the `paste` list, `defaultPaste`, capabilities deleted

**Files:** `packages/view-dom/src/commands.ts`, `mount.ts`, `input.ts`, `clipboard-html.ts`, a new `packages/view-dom/src/default-paste.ts`, `index.ts`; `packages/editor/src/editor.ts`, `index.ts`; tests beside them.

- [ ] **Step 1: Pin on the base, no source change:** typing after a paste joins its undo step; an empty clipboard's skip; a rich paste over a range covering a hidden block (what lands today); markdown into a list item, a quote and a table cell through `mount`. Commit. List which flip.
- [ ] **Step 2:** `PasteHandler`, `Clipboard`, `state.views`, the `paste` option, the asking (decision 1), the last resort (decision 2).
- [ ] **Step 3:** `defaultPaste()` (decision 3). In this task it still reads markdown itself, so behaviour is whole at the task's end. The folds leave `mount.ts`; `planEdit`'s structured branch leaves `input.ts`.
- [ ] **Step 4:** Delete `capabilities` (decision 5). Decisions 6–8.
- [ ] **Step 5:** typecheck clean; full suite green. Commit. Report: status, commits, totals, non-test lines added/removed vs the base per file, pins that flipped, tests deleted (by name) and why, every type name left in `mount.ts`/`input.ts` on a paste path, anything in the plan that was wrong.

## Task 2: markdown paste leaves view-dom

**Files:** `packages/editor/src/markdown-paste.ts` (new) + test, `packages/editor/src/editor.ts`, `index.ts`; `packages/view-dom/src/default-paste.ts`, `input.ts`, `index.ts`, `packages/view-dom/package.json`, tsconfig references if any name `markdown`.

- [ ] **Step 1:** Move the markdown reader (`markdownPaste` recogniser, `markdownContent`) to `@zettel/editor` as the `markdownPaste` handler (decision 4). Tests in `view-dom` that paste markdown through bare `mount` move to `@zettel/editor` and drive `createEditor`; in their place one `view-dom` test that markdown lands as literal text.
- [ ] **Step 2:** Remove `@zettel/markdown` from `packages/view-dom/package.json` and confirm no file under `packages/view-dom/src` imports it. The demo pages that should keep markdown paste must list it; say which pages changed.
- [ ] **Step 3:** typecheck clean; full suite green. Commit. Report as Task 1, plus the function(s) exported for shared landing and what each takes.
