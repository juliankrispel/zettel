# New shell slice 2a — document dress plan

**Status:** inventory for `advisor/claude` before implementation. Branch
`cc/shell-document-dress`, worktree `.worktrees/shell-document-dress`. Do not merge without
Julian's explicit word.

**Sources:** the complete ruled `2026-09-02-quiet-chrome-audit.md`,
`2026-09-03-new-shell-skeleton.md`, the Paper "Colophon quiet" boards as stated by the kickoff,
and the shipped editor DOM produced through `editor-mount.ts`.

## Cut

This slice gives the real EditorMount's document DOM a shell-native dress. It creates
`.shell/document.css`; `newsprint.css` remains legacy input for this inventory only and is never
loaded, imported, or edited. Shell chrome stays in `shell.css`; editor host, document content and
the 660px centred measure move to `document.css`.

Colors, faces and radii come only from `tokens.css`. `document.css` may use dimensions and
typographic scale directly, but may not mint a color, font stack, or radius. The editor host has
no browser focus outline; real controls keep an action-token `:focus-visible` ring.

## Complete legacy selector inventory

The table enumerates every `newsprint.css` rule that reaches the editor host, its reconciled DOM,
or the legacy `.measure`, plus the unscoped decoration selectors that EditorMount can place inside
the host. In shared legacy rules, only the `#editor` branch is editor-owned; `.composer-input` and
`.turn-edit-host` branches are listed as skipped rather than silently inherited.

| legacy selector(s) | decision | reason |
|---|---|---|
| `.measure` (base and `min-width: 760px`); narrow `.measure`; `body.is-left-collapsed .measure`; `body.is-left-open .measure`; `body.is-dock-open .measure`; `body.is-resizing-left-pane .measure`; reduced-motion `.measure` | **skip** | Legacy pane/outline arithmetic does not exist in the shell. Replace it with `#document-region`, `min(100% - 2rem, 660px)`, centred. |
| `#editor h1`; `#editor h2`; `#editor h3`; `#editor h1, #editor h2, #editor h3`; `#editor h1:first-child, #editor h2:first-child, #editor h3:first-child` | **port** | Core document hierarchy, retaining the Literata scale and rhythm. |
| `#editor p`; `#editor p + p` | **port** | Core prose rhythm inside the new 660px column. |
| `#editor details[data-z]`; `#editor details[data-z] > summary`; `#editor details[data-z] > summary::-webkit-details-marker`; `#editor .z-details-toggle`; `#editor .z-details-toggle::before`; `#editor details[open] > summary > .z-details-toggle::before` | **port** | W8 says collapsibles inherit; the toggle remains an action-token control with a visible keyboard ring. |
| `#editor table[data-z-island]`; `#editor table[data-z-island] td`; `#editor table[data-z-island] td:hover`; `#editor table[data-z-island] td:focus, #editor table[data-z-island] td:focus-within`; `#editor table[data-z-island] td > p, #editor table[data-z-island] .z-table-merged-slot > p`; `#editor table[data-z-island] .z-table-merged-slot` | **port** | Tables are editor-owned structural islands and row 24 retains them. |
| `#editor table[data-z-island] td.is-cell-selected`; `#editor table[data-z-island] td.is-cell-selected [contenteditable]`; `#editor table[data-z-island] td.is-cell-active`; `#editor table[data-z-island].is-table-selected`; `#editor table[data-z-island].is-table-selected *` | **port** | Selection and active-cell states are necessary editing feedback; use action-token mixes only. |
| `#editor ul, #editor ol`; `#editor li`; `#editor li::marker`; `#editor ol`; `#editor ol ol`; `#editor ol ol ol`; `#editor ol ol ol ol`; `#editor ul`; `#editor li > ul, #editor li > ol` | **port** | Core list structure. The co-listed `.composer-input` and `.turn-edit-host` branches are **skip** because those panes are outside this slice. |
| `#editor li.z-task-list-item`; `#editor li.z-task-list-item > .z-task-checkbox`; `#editor li.z-task-list-item > .z-task-checkbox:hover`; `#editor li.z-task-list-item > .z-task-checkbox:checked`; `#editor li.z-task-list-item > .z-task-checkbox:focus-visible` | **port** | Todo is editor-owned and interactive. Native checkbox accent plus the action-token ring replaces the legacy embedded-color SVG. |
| `#editor li.z-question-card`; `#editor li.z-question-card::marker`; `#editor li.z-question-card > ul::marker`; `#editor li.z-question-card > ol::marker`; `#editor li.z-question-card > [data-z-question-asked]`; `#editor li.z-question-card > [data-z-question-ruled]`; `#editor li.z-question-card[data-z-question-contested] > [data-z-question-ruled]`; `#editor li.z-question-card > ul`; `#editor li.z-question-card > ol`; `#editor li.z-question-card [data-z-option="true"]`; `#editor li.z-question-card [data-z-option="true"]:focus-within`; `#editor li.z-question-card[data-z-question="decided"] [data-z-option="true"]:not([data-z-chosen])`; `#editor li.z-question-card [data-z-chosen="true"]`; `#editor .z-option-recommended-label` | **port** | W8 preserves existing cards as quiet read-only testimony. Use ink/paper/action/warning roles only. |
| `#editor .z-option-tap`; `#editor .z-question-other`; `#editor .z-question-other-slot:empty`; `#editor .z-question-other-slot`; `#editor .question-other-form`; `#editor .question-other-form input`; `#editor .question-other-form input:focus`; `#editor .question-other-form button`; `#editor .question-other-form button[type="submit"]`; `#editor .question-other-form button:disabled`; `#editor .z-option-tap:hover`; `#editor .z-option-tap:focus-visible`; `#editor .z-question-other:hover`; `#editor .z-question-other:focus-visible`; `#editor .z-option-tap:disabled` | **skip** | W8 ditches question writing in the new shell. Do not copy the legacy treatment; a small shell guard hides renderer-born write controls until their retirement slice removes them structurally. |
| `#editor li p`; `#editor blockquote p + p` | **port** | Prevent paragraph-indent behavior inside list and quotation structure. Co-listed composer branches are **skip**. |
| `#editor blockquote` | **port** | Core blockquote voice and rule. Co-listed composer and turn-edit branches are **skip**. |
| `#editor pre`; `#editor pre .zcode-keyword`; `#editor pre .zcode-string`; `#editor pre .zcode-number`; `#editor pre .zcode-comment`; `#editor pre .zcode-punctuation`; `#editor code`; `#editor :not(pre) > code` | **port** | Core code and the already-live tokenizer. Co-listed composer/turn-edit branches are **skip**; syntax roles reuse ruled tokens rather than legacy extra hues. |
| `#editor`; `#editor:focus` | **port** | Preserve load-bearing `white-space: pre-wrap`, minimum editing height and deliberate host-outline suppression. |
| `body[data-writes="failing"] #editor` | **skip** | The shell's row-15 refusal is the single loud write-failure surface; it does not use the legacy body state. |
| `#editor [data-lane-mark]`; `#editor [data-lane-mark][data-lane-lit]::after`; `#editor [data-lane-mark]::before`; `#editor [data-lane-mark].zattrib-hover::before`; `#editor blockquote[data-lane-mark]::before`; `#editor blockquote[data-lane-mark][data-lane-lit]::after`; narrow-media `#editor [data-lane-mark]::before`; narrow-media `#editor [data-lane-mark][data-lane-lit]::after` | **skip** | Audit W4/row 37 sends fresh-ink/lane furniture quiet until the delta-reading slice returns worded, reader-local marks. |
| `#editor.is-image-dragover` | **skip** | Image ingest is a named long-tail slice and the current EditorMount does not install it. No speculative state style. |
| `#editor figure`; `#editor figure:focus`; `#editor .fig-media`; `#editor .fig-media img`; `#editor figure figcaption`; `#editor figure figcaption > p`; `#editor figure figcaption:has(> p:only-child > br:only-child)`; `#editor figure.is-caption-intent > figcaption:has(> p:only-child > br:only-child)`; `#editor figure figcaption:has(> p:only-child > br:only-child)::before`; `#editor figure figcaption:focus-within` | **port** | Figure, image and caption DOM come from the registered figure island. Responsive image size and keyboard focus must work before the long-tail tools arrive. |
| `#editor .image-zoom-door`; `#editor figure:hover > .image-zoom-door`; `#editor figure:focus > .image-zoom-door`; `#editor figure:focus-within > .image-zoom-door`; `#editor .image-zoom-door:focus-visible`; `#editor .image-zoom-door:hover`; `#editor .figure-caption-door`; `#editor figure > figcaption:has(> p:only-child > br:only-child) + .figure-caption-door`; `#editor figure:hover > figcaption:has(> p:only-child > br:only-child) + .figure-caption-door`; `#editor .figure-caption-door:focus-visible`; `#editor figure.is-caption-intent > .figure-caption-door`; `#editor .figure-caption-door:hover` | **skip** | These presentation doors are injected by legacy `main.ts`, not the importable EditorMount. Their later behavior slice owns their dress. |
| `#editor ::selection` | **port** | Local selection is core editing feedback and uses an action-token mix. |
| `.remote-selection`; `.remote-caret` | **skip** | Audit row 30 sends other readers' selection presence quiet; presence returns in the named long-tail slice. |
| `.zthread`; `.zthread.zthread-active`; `.zthread[data-thread-turn="theirs"]`; `.zthread[data-thread-turn="yours"]`; `.zthread.zthread-active[data-thread-turn="none"]`; `.zthread.zthread-active[data-thread-turn="theirs"]`; `.zthread[data-thread-count]::after`; `.zthread[data-thread-turn="yours"]::after`; `.zthread[data-thread-kind="agent"]::after`; `.zthread[data-thread-turn="none"]::after` | **skip** | Thread indicators wait for row 8's real margin destination; this slice does not invent half-connected comment chrome. |
| `ins.zsuggest`; `del.zsuggest` | **skip** | Slice 3d owns suggested-edit presentation and its decision surfaces. |
| `.record-link`; `.record-link:hover, .record-link:focus-visible`; `.record-link-dangling`; its hover/focus rule; `.record-link-ambiguous` | **port** | Row 25 is CORE and record-link decorations are already emitted by the real mount. Focus gains a designed action ring instead of legacy `outline: none`. |
| `::highlight(passage-arrival)` | **skip** | Exact passage-arrival painting is a named long-tail behavior; row 28's removed-passage host already remains loud. |

## Implementation and red-first gates

1. Extend `css-contract.test.ts` over both shell stylesheets: no raw hue, no literal/foreign
   radius, no literal font stack, and pinned document semantics for measure, selection, controls,
   figures and question testimony.
2. Extend `static-shell.test.ts`: `document.css` is linked, `newsprint.css` is absent, row 12 owns
   `#theme-control-host`, the title has no underline, and the audit-row set remains exact.
3. Extend `boot.test.ts` with an injected history boundary proving Back hidden at length 1 and
   visible/working above 1.
4. Add `document.css`, move only document/measure rules out of `shell.css`, link and package the
   new stylesheet, and bump the CLI patch version plus changelog because the shipped static
   surface visibly changes.
5. Extend the existing real-seam browser gate to measure a centred ~660px document and computed
   editor/control styles. Run focused shell tests red first, then focused green, full Newsprint,
   typecheck, packaging/version closure and the browser gate. Report counted results to the
   advisor and ask Julian explicitly before merging.
