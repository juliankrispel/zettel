# Paste slice 4a: views read their own HTML — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan. Two tasks; steps use checkbox (`- [ ]`) syntax.

**Goal:** A host's own block and mark paste from HTML (foreign, or this editor's own copy) because the view that draws a thing also reads it back.

**Architecture:** `Block` and `Mark` views gain an optional `fromHtml`, as `Island` has. The HTML reader (`clipboard-html.ts`) asks the listed views, in list order, for each pasted element; the first answer wins. Task 1 adds the mechanism beside the built-in tag table. Task 2 moves the default vocabulary's tag rules out of the reader into `default-views.ts` and deletes the table. Where pasted blocks land (lists, quotes, empty blocks, the tail) does not change in this slice.

**Tech Stack:** TypeScript, vitest (jsdom), Playwright.

**Spec:** `docs/superpowers/specs/2026-11-26-schema-design.md` (line 417 "Paste"; "slice 3c, as built" is the model for the as-built section). Proposal approved by Julian 2026-12-02 ("sounds great lets go"): design artifact, "Slice 4 proposal: paste".

## Global Constraints

- Shell: plain single commands only. No `cd` prefix, no `;`, `&&`, pipes, no `node -e`. Typecheck: `node scripts/typecheck-all.mjs`. Tests: `node scripts/with-fresh-tmpdir.mjs npx vitest run` (one file: append ONE path, no `-t`). Never run `pnpm`.
- Edit files with Edit/Write only; no scripted sweeps. `git mv`/`git rm` are fine.
- Stage explicit paths; never `git add -A`, `git add .`, `git add -u`. Never push. Commit on `keys-slice-4a` only. `git commit` takes the whole index: check `git status` first.
- Every commit message ends with `Claude-Session: https://claude.ai/code/session_01JSx8iy38p9iJUAGpNdaAzW`.
- Do not dispatch subagents. Do not run Playwright (the controller does).
- Less code is better: delete what a change replaces; report non-test lines added and removed against the base commit.
- Public types are derived from declarations; no `unknown` handed to a host; a block or mark is named by its definition.
- `mount.ts` gains no block, mark or tag name. `capabilities` is not touched: its three markdown fields keep governing a paste exactly as today.
- Where pasted blocks land does not change: `listBlocks`, the folds in `mount.ts` `onInput`, `planEdit`'s landing/tail/replace-empty logic keep their behaviour and may keep the type names they use.
- If a gate's allowlisted count must move, STOP and report old and new counts.

## Facts measured on the base (Chromium, the `paste-views` demo page)

The page draws `paragraph "before"`, `callout {tone: "warn"}` reading "note text" with `highlight` on "text", `paragraph "after"`; callout is `<aside class="callout" data-tone="warn">`, highlight is `<mark>`. Copied `text/html` (long computed `style` attributes shortened to `style="…"`; every element carries one, including `font-weight: 400`):

- **Across blocks** (from inside "before" to inside "after"): `<p data-z="base:0" id="…" style="…">fore</p><aside class="callout" data-tone="warn" data-z="base:10" id="…" style="…">note <mark>text</mark></aside><p data-z="base:30" id="…" style="…">aft</p>`
- **Inside the callout's text** ("ote te"): `<span style="…">ote </span><mark style="…">te</mark>` — no block element.
- **The callout's whole contents:** `<span style="…">note </span><mark style="…">text</mark>` — no block element.
- **Inside the highlighted text only** ("ex"): `<span style="…; background-color: rgb(255, 255, 0); …">ex</span>` — no `<mark>` element at all.

So a block round-trips only when the selection crosses its edge, and a mark copied from wholly inside itself arrives as a styled `span`. Both are browser facts; pin them, do not work around them.

Also measured by reading: `mount` throws `… is listed twice` for two views of one definition, so "first answer wins" orders views of DIFFERENT definitions; a host replaces a default view by leaving it out and listing its own.

## Public surface after this slice

```ts
// @zettel/view-dom/island-view
export interface Block<A> { definition; view?; fromHtml?: (el: HTMLElement) => { readonly [K in keyof A]?: string | number | boolean | undefined } | null }
export interface Mark<V>  { definition; view;  fromHtml?: (el: HTMLElement) => V extends undefined ? boolean : AttrValue<Exclude<V, undefined>> | null }
view(blockDef, draw, { fromHtml })   // the block and mark overloads take the third argument, as the island overload does
view(markDef, draw, { fromHtml })
```

A block's `fromHtml` names its attributes by the declaration's keys; values come from untrusted HTML, so they are typed loosely and core keeps only those that fit the declared type (`attrFits`, `packages/projection/src/segment.ts`). This must compile, in a test file, with `tone` declared as `["info", "warn"]`:

```ts
view(callout, draw, { fromHtml: (el) => el.matches("aside.callout") ? { tone: el.dataset["tone"] } : null });
view(highlight, () => document.createElement("mark"), { fromHtml: (el) => el.tagName === "MARK" });
```

Signature changes (all in `@zettel/view-dom`): `planEdit`'s last parameter `islands: readonly Island[] = []` becomes `views: readonly View[] = defaultViews`; `intentOf` and `htmlPasteOf` gain a trailing `views: readonly View[] = defaultViews`; `claimed` takes views. `mount` passes the views it draws with.

## Decisions (controller's; record disagreements in the report, do not silently diverge)

1. **Who is asked, in what order.** For a pasted element at block level: islands first (as today), then block views with a `fromHtml`, in list order; the first non-null answer wins. For an inline element: every mark view with a `fromHtml` is asked, and each that answers contributes its mark (an element can carry several marks, as `<b><i>` styles do today).
2. **One "is this block level" predicate.** Today the question is answered by tag in `blocks`, `inlineOf`, `wrapsBlocks`, `listItem`, `listBlocks` and `htmlPasteOf`. Make it one predicate that is true for the structural tags and for any element a block view claims. `htmlPasteOf`'s "is this rich at all" test must also be true when any view claims any element: a lone `<mark>x</mark>` must not be discarded as plain text.
3. **How a claimed block's content is read (the generic rule).** From the definition: with `text: true`, the element's direct inline nodes are the block's own text; block-level children are read as its children when the definition's `contains` is non-empty, else as the blocks after it under the same parent. With `text: false`, there is no own text and every child node is read as its children.
4. **What a claim's answer becomes.** Block attributes: each declared name whose value fits (`attrFits`) is written; others are dropped silently. Valueless mark: written when the answer is `true`. Valued mark: written when the answer fits the declared type and is not `""`.
5. **Undeclared types are not written.** After either reader (HTML or markdown) has built, in `planEdit`: a block marker whose type the schema does not know is written as `schema.textBlock`; a mark or attribute the schema does not declare is dropped. The reader's `"paragraph"` literals become `schema.textBlock`.
6. **A reader that throws is contained.** A throw from any `fromHtml` (block, mark, island) or an island's builder: reported to the skip sink, and that paste lands as its plain text, as one undo step; nothing escapes `mount`'s input handler. Use an existing skip kind if one fits; if a new kind is needed, name it in the report.
7. **Task 2: which rules move.** Every type name and attribute in `marksFor` and in `element()`'s switch moves to a `fromHtml` on the matching default view: `p, address` → paragraph; `h1`; `h2`; `h3, h4, h5, h6`; `blockquote`; `ul`; `ol` (with `start`); `li` (with `checked` from the box or `data-z-checked`); `pre` (with `lang`); `details`; the six marks with their style rules (`code` not inside `pre`; `a[href]`). What stays in the reader, keyed by TAG and naming no type: a `p` holding only an image, `pre` read verbatim with its newlines (replace `type === "code"` in `Builder.block` by an argument), `details` taking its text from `summary`, the `ul/ol/li` structure reading, and the unclaimed fallbacks (`figure`, `img`, `table`, `hr`, `div/article/aside/section`). If a literal type name must remain in the reader outside the landing code, list it in the report with the reason.
8. **Code language round trip.** The default `pre` view writes `data-lang` when the block has a `lang`; its `fromHtml` reads `data-lang`, else an inner `code.language-…` class.
9. **Views not listed read nothing.** After Task 2, a surface whose `views` leave out `defaultViews` no longer makes bold from a pasted `<strong>`. `mount` with no `views` uses the default views, as it draws with them.

## Review Focus

- A lone `<mark>te</mark>` with plain text "te", pasted mid-paragraph on the demo's views: the text lands with `highlight`; without the highlight view listed: plain text.
- The "across blocks" capture above pasted at the end of "after": a second callout with `tone: "warn"` and `highlight` on "text".
- `data-tone="loud"` (not a member): a callout with no tone.
- A host block pasted into a list item, into a quote, and into a table cell: lands as an unclaimed `<aside>` does on the base (pin base behaviour first, with the view not yet reading).
- A `fromHtml` that throws, and an island builder that throws: plain text lands, one skip reported, one undo step.
- A custom schema without `heading`, pasting `<h1>x</h1>`: a text block reading "x"; pasting markdown `# x`: the same.
- Every existing paste suite passes unchanged in Task 2 except where decision 8 or 9 says otherwise; list each changed assertion.

## Task 1: the mechanism

**Files:**
- Modify: `packages/view-dom/src/islands/island-view.ts`, `clipboard-html.ts`, `input.ts`, `mount.ts`, `packages/view-dom/demo/paste-views.ts`
- Rewrite: `packages/view-dom/e2e/paste-views.e2e.ts` (today a capture script)
- Test: `packages/view-dom/src/mount.paste.test.ts` or a new `mount.paste-views.test.ts`; `mount.capabilities.test.ts`

- [ ] **Step 1: Pin on the base, no source change.** (a) Three tests of what `capabilities.markdownHeadings`, `markdownImages` and `nestedMarkdown: false` each do to an HTML paste and to a markdown paste today. (b) With the demo's two views (no `fromHtml`): the across-blocks capture pasted, the lone `<mark>`, and the host `<aside>` pasted into a list item, a quote and a table cell. (c) An island `fromHtml` that throws and an island builder that throws: what happens today. (d) A custom schema without `heading`: `<h1>x</h1>` and `# x` pasted. Commit. List which pins flip in Step 3.
- [ ] **Step 2: Types.** `fromHtml` on `Block` and `Mark`, the two `view` overloads, and a type test holding the two sample lines above plus two that must NOT compile (`// @ts-expect-error`): a key the block does not declare; a valueless mark's `fromHtml` returning a string.
- [ ] **Step 3: The reader asks views** (decisions 1–6), threading views through `intentOf`/`htmlPasteOf`, `planEdit`, `claimed` and the nested reader in `pasteCtx.slot`. The built-in table stays as the fallback for elements no view claims.
- [ ] **Step 4: Demo and browser tests.** Add the two `fromHtml`s to `demo/paste-views.ts`. Replace the capture file with three tests following `paste.e2e.ts`: (1) select from inside "before" to inside "after", copy with the real key, caret at the end of "after", paste with the real key: the editor holds two `aside.callout[data-tone="warn"]`, the second containing `mark` reading "text"; `escapes()` and `bailed()` are 0. (2) Write `text/html` `<aside class="callout" data-tone="info">hi <mark>there</mark></aside>` with `text/plain` "hi there" to the clipboard (`navigator.clipboard.write` with a `ClipboardItem`), paste: one more callout with `data-tone="info"`. (3) Copy from wholly inside the highlighted text, paste into "before": the text lands with no `mark` (the browser fact above).
- [ ] **Step 5:** `node scripts/typecheck-all.mjs` clean; full suite green. Commit. Report (status, commits, totals, non-test lines added/removed vs the base, pins that flipped, anything in the plan that was wrong).

## Task 2: the default vocabulary's rules move to its views

**Files:**
- Modify: `packages/view-dom/src/default-views.ts`, `clipboard-html.ts`, any test whose assertion decision 8 or 9 changes

- [ ] **Step 1: Pin on Task 1's head:** a code block with `lang` copied as this editor draws it (`<pre>` and its text) pasted back loses `lang` today; a surface with `views: []` pasting `<strong>x</strong>` makes bold today.
- [ ] **Step 2: Move the rules** (decision 7), then delete `marksFor` and the type names in `element()`. Decision 8.
- [ ] **Step 3:** typecheck clean; full suite green; every existing paste, list-edges, blockquote and capabilities test unchanged except those listed. Commit. Report as in Task 1, plus every literal type name left in `clipboard-html.ts` and `input.ts`'s paste half, each with its reason.
