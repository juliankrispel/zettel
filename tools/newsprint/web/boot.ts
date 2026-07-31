// tools/newsprint/web/boot.ts
//
// The editor+rail assembly, extracted out of main.ts's `load()` so it is IMPORTABLE and
// therefore testable: main.ts cannot be imported by a test (it runs fetch/EventSource/
// location.search at module top level, none of which exist in vitest+jsdom), so nothing
// guarded the three things this task added to it -- the `decorations` option, the paint/
// subscribe wiring, and `registerCommentIsland()`. This module owns exactly those three,
// as one entry point (`mountConversation`) both `main.ts` and its own tests call.
//
// `registerCommentIsland()` runs at MODULE TOP LEVEL, not inside `mountConversation`'s body,
// and this is load-bearing, not a style choice: `mountConversation(opts)`'s `opts.doc`
// argument is evaluated by the CALLER, before `mountConversation` is ever entered (ordinary
// JS argument evaluation) -- so a caller that reads a live `Client`'s `.doc` getter for the
// first time AT THE CALL SITE (`mountConversation({ doc: client.doc, ... })`, exactly what
// main.ts does) would trigger the doc's lazy full replay (`@zettel/editor-core`'s
// `Store.getDoc`, memoized -- computed once, from `base`, on first access) BEFORE a
// registration call inside this function's body ever ran. Registering too late would bake
// the silently-dropped resolve into that memoized doc permanently (packages/model/src/
// ops.ts:65's `if (!facet) return doc;`), which is exactly the defect this call exists to
// prevent. A module-level call is evaluated the moment this file is imported -- which ES
// modules guarantee happens before ANY of the importing module's own top-level code runs,
// let alone a later `load()` invocation -- so it is unconditionally ahead of every doc read
// anywhere downstream. Same one-line registration every other entry point in this repo
// already carries (tools/collab-proto/web/main.ts, tools/homepage/web/main.ts,
// tools/zettel-cli/src/index.ts); this just moves newsprint's copy from main.ts to the
// module main.ts now imports, so the guarantee holds for a test file importing this module
// too, not only for the shipped page.
import { registerCommentIsland } from "@zettel/island-comment";
registerCommentIsland();

import { createEditor, type Editor } from "@zettel/editor";
import { isBodyBlock } from "@zettel/marginalia";
import type { Allocator, Doc } from "@zettel/model";
import { decorationsFor } from "./threads.ts";
import { renderMarginalia } from "./marginalia.ts";

// The one assembly every consumer of this surface (the shipped page, this module's own
// tests) mounts: an @zettel/editor over `opts.doc` with the comment region hidden
// (`showBlock: isBodyBlock`) but its anchored threads painted (`decorations: decorationsFor`
// -- Task 3's seam), plus a rail that paints on mount and repaints on every subsequent doc
// change (`editor.subscribe`, which fires after local edits AND after `applyExternal`, i.e.
// a peer's txn arriving -- see @zettel/editor-core's Store.applyExternal).
export const mountConversation = (opts: {
  readonly agent: string;
  readonly doc: Doc;
  readonly alloc?: Allocator;
  readonly editorHost: HTMLElement;
  readonly railEl: HTMLElement;
  readonly onOpen?: (handle: string) => void;
  // THE ONE REPAINT SEAM for anything else this surface needs redrawn when the doc changes --
  // Task 6's Study pane, today; whatever Task 7's composer needs repainted around it,
  // tomorrow. `paint()` below is already the surface's single "the doc changed, redraw"
  // signal (mount, every `editor.subscribe` firing, and every rail-card open); `onRepaint` is
  // called from INSIDE that same `paint()`, once per paint, rather than a caller adding its
  // own independent `editor.subscribe(...)`. Two independent subscriptions repainting
  // overlapping DOM is how a surface starts double-firing and how one of them quietly loses --
  // round-1 review finding, Task 6. Called with no arguments; a caller that needs the doc
  // reads it off the `Editor` this function returns (main.ts does, via its own module-scope
  // `editor` variable) -- never off a value closed over from before `mount()` returned, which
  // is exactly the reference this call itself cannot supply (the FIRST `paint()` below runs
  // before `mountConversation` has returned to its caller).
  readonly onRepaint?: () => void;
}): Editor => {
  const editor = createEditor({
    agent: opts.agent,
    doc: opts.doc,
    ...(opts.alloc !== undefined ? { alloc: opts.alloc } : {}),
    showBlock: isBodyBlock,
    decorations: decorationsFor,
  }).mount(opts.editorHost);

  // Task 6 gives `onOpen` a real pane; today a click just re-paints (a no-op visually, since
  // nothing about the doc changed) unless the caller supplied its own `onOpen`. Until then,
  // the last-opened handle is the closest honest reading of "active" this seam has, and it
  // is tracked here (not exposed on `mountConversation`'s own options) because nothing
  // upstream of this module has a concept of an open pane yet.
  let activeHandle: string | null = null;
  const paint = (): void => {
    renderMarginalia({
      doc: editor.doc,
      railEl: opts.railEl,
      editorEl: opts.editorHost,
      activeHandle,
      onOpen: (handle) => { activeHandle = handle; opts.onOpen?.(handle); paint(); },
    });
    opts.onRepaint?.();
  };
  paint();
  editor.subscribe(paint);

  return editor;
};
