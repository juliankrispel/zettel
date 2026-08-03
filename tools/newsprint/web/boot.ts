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
import { registerFigureIsland } from "@zettel/island-figure";
registerCommentIsland();
registerFigureIsland();

import { createEditor, type Editor } from "@zettel/editor";
import { isBodyBlock } from "@zettel/marginalia";
import type { Allocator, Doc, Skip, SkipCode, SkipSink } from "@zettel/model";
import type { Decoration } from "@zettel/projection";
import { decorationsFor } from "./threads.ts";
import { renderMarginalia } from "./marginalia.ts";
import { handleFromClassList, THREAD_CLASS } from "./thread-class.ts";
import { tokenizeCode } from "./code-highlighting.ts";

// THE COLLECTION POINT (ADR 021 §5). Row 27's scenario was a human reading a resolved thread as
// unresolved; a skip that only reaches a devtools console makes that diagnosable, not answered.
// This aggregates so the pane can eventually say "2 ops skipped: unregistered island type" as a
// ONE-LINE surface change rather than a re-plumbing.
//
// It lives here rather than in main.ts for the same reason `registerCommentIsland()` does:
// main.ts runs fetch/EventSource/location.search at module top level and cannot be imported by
// a test, so anything that only exists there is ungated by construction.
//
// V1 still only warns. What is load-bearing is that the aggregate EXISTS and is askable.
//
// COUNTS EVENTS, NOT OPS (ADR 021 §6(d), disclosed there in full). Two independent causes inflate
// `count()`/`summary()` above the number of distinct capability gaps: (1) `@zettel/editor-core`'s
// `Store.getDoc()` is a memoized FULL REPLAY -- every mutation invalidates it, and the next read
// re-derives the whole doc from `base`, re-emitting every skip the log has EVER produced, not just
// the newest one; (2) this module's own caller (`main.ts`) deliberately folds every fresh peer
// transaction through BOTH of this surface's integration paths (`client.integrate`, which drives
// the Store above, and `editor.applyExternal`) into this SAME collector, so one op is also counted
// once per path. Neither corrupts the document; both mean this collector's numbers grow with
// editing/reading activity, not with new capability gaps. Not fixed here (a follow-up's shape:
// dedup the sink on transaction identity + op index, or bucket by replay and report only the
// latest).
export interface SkipCollector {
  readonly sink: SkipSink;
  count(): number;
  codes(): ReadonlyMap<SkipCode, number>;
  summary(): string;
}

export const skipCollector = (): SkipCollector => {
  const all: Skip[] = [];
  const codes = new Map<SkipCode, number>();
  return {
    sink: (s) => {
      all.push(s);
      codes.set(s.code, (codes.get(s.code) ?? 0) + 1);
      console.warn(`newsprint: op skipped — ${s.code}: ${s.detail}`);
    },
    count: () => all.length,
    codes: () => codes,
    // `hook-threw` (ADR 021 §5's containment code) is NOT a model op that got skipped -- it is a
    // presentation hook (`afterApply`/`restoreCaret`) that threw while the doc mutation above it
    // already stood. "N ops skipped: hook threw" would describe something that did not happen
    // (nothing was skipped; a repaint failed). The other three `SkipCode`s ARE ops the model
    // declined to apply, so they keep the sentence the spec specifies
    // (skip-collector.test.ts pins it).
    summary: () => {
      const parts = [...codes].map(([code, n]) =>
        code === "hook-threw"
          ? `${n} repaint${n === 1 ? "" : "s"} failed: hook threw`
          : `${n} ops skipped: ${code.split("-").join(" ")}`,
      );
      return parts.join("; ");
    },
  };
};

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
  // Forwarded to `createEditor`'s own `onSkip` (Task 5b), which threads it to view-dom
  // `mount`'s `onSkip` -> `createTxnLoop`'s `onSkip` -- covering BOTH this editor's local
  // edits and every peer transaction folded in through `editor.applyExternal` (main.ts's SSE
  // handler). Supplement to Task 6: main.ts's `Client` construction is the OTHER integration
  // path (a separate replay engine, Task 3's Store) -- both must be given the SAME collector's
  // sink, or one path reports a peer's undecodable op while the other stays silent for the
  // identical op, which is worse than uniform silence (an instrumented-looking surface that
  // still misses half its own traffic).
  readonly onSkip?: SkipSink;
  readonly extraDecorations?: (doc: Doc) => readonly Decoration[];
  readonly onOpen?: (handle: string) => void;
  // Hands the caller the SAME `openThread` a rail card uses, so a surface outside this mount
  // (the attention panel) opens a thread by the one path instead of growing a second one.
  // It exists because `activeHandle` lives inside this closure: a caller that sets only its
  // OWN idea of the open thread gets the Study pane but not the active-anchor decoration --
  // a half-opened thread, which reads as a bug. Registration, rather than a changed return
  // type, keeps `mountConversation`'s contract (it returns an `Editor`) intact.
  readonly registerOpenThread?: (open: (handle: string) => void) => void;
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
    ...(opts.onSkip !== undefined ? { onSkip: opts.onSkip } : {}),
    showBlock: isBodyBlock,
    decorations: (doc) => [...decorationsFor(doc), ...(opts.extraDecorations?.(doc) ?? [])],
  });
  editor.decorate("code", tokenizeCode);
  editor.mount(opts.editorHost);

  // Task 6 gives rail cards an `onOpen` path into the Study pane. Inline anchors use the
  // lighter `selectThread` path below: they mark the text as active but do not summon the pane
  // just because a reader clicked commented prose.
  let activeHandle: string | null = null;
  const openThread = (handle: string): void => {
    activeHandle = handle;
    opts.onOpen?.(handle);
    paint();
  };
  const selectThread = (handle: string): void => {
    activeHandle = handle;
    paint();
  };
  opts.registerOpenThread?.(openThread);
  const paint = (): void => {
    renderMarginalia({
      doc: editor.doc,
      railEl: opts.railEl,
      editorEl: opts.editorHost,
      activeHandle,
      onOpen: openThread,
    });
    opts.onRepaint?.();
  };
  const onAnchorClick = (event: MouseEvent): void => {
    const selected = window.getSelection();
    if (selected && !selected.isCollapsed) return;
    const start = event.target instanceof Element
      ? event.target
      : event.target instanceof Node ? event.target.parentElement : null;
    const anchor = start?.closest(`.${THREAD_CLASS}`);
    if (!anchor || !opts.editorHost.contains(anchor)) return;
    const handle = handleFromClassList(anchor.classList);
    if (handle === null) return;
    selectThread(handle);
  };
  opts.editorHost.addEventListener("click", onAnchorClick);
  paint();
  editor.subscribe(paint);

  const destroy = editor.destroy.bind(editor);
  editor.destroy = () => {
    opts.editorHost.removeEventListener("click", onAnchorClick);
    destroy();
  };

  return editor;
};
