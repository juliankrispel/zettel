---
status: accepted
---

# ADR-0002: Render editable `details` blocks as `<div>` disclosure containers, not native `<details>`/`<summary>`

Inside `contenteditable`, native `<details>`/`<summary>` elements exhibit severe, divergent selection, caret-navigation, Shift+Arrow, Shift+click, mouse-drag, and deletion bugs across Chromium, Firefox, and WebKit — which previously required ~400 lines of global `document` event shims in `packages/kit/src/views.ts` (including permanent capture-phase listener leaks) and custom `Intl.Segmenter` selection-stepping commands in `packages/kit/src/keys.ts`. Using the existing `ctx.editable` seam, `@zettel/kit` now renders editable details as `<div class="z-details" data-z-details="true">` containing a dedicated `<div class="z-details-summary">` text host and a sibling `<button class="z-details-toggle" contenteditable="false">` (hiding body children via CSS when `data-open` is absent), while `!ctx.editable` (`toHtml`) continues to emit semantic `<details><summary>…</summary>…</details>` and `fromHtml` accepts both.

## Consequences

- Deletes ~350 lines of cross-engine arrow/drag/Shift+click workarounds from `packages/kit/src/views.ts` and `stepFocus*`/`stepWord*` from `packages/kit/src/keys.ts`.
- Replaces permanent global `document` listeners with a ref-counted `liveDetails` reveal tracker that detaches cleanly when no editable details remains connected.
- `render.ts` stamps `data-z-text="true"` on named text hosts in editable mode (stripped by `toHtml`) so `clipboard-html.ts` round-trips copied editable details — and any host block view using `ctx.text(host)` — without hardcoding block type names in core.
- Hosts using `@zettel/kit`'s details view include `detailsCss` (`.z-details:not([data-open]) > :not(.z-details-summary):not(.z-details-toggle) { display: none; }`).
