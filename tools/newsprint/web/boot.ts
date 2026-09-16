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
// anywhere downstream. Same one-line registration the repo's other live entry point
// (tools/zettel-cli/src/index.ts) already carries; this just
// moves newsprint's copy from main.ts to the
// module main.ts now imports, so the guarantee holds for a test file importing this module
// too, not only for the shipped page.
import { registerCommentIsland } from "@zettel/island-comment";
import { registerFigureIsland } from "@zettel/island-figure";
registerCommentIsland();
registerFigureIsland();

import { DOCUMENT_FEATURES } from "./surfaces.ts";
import { installFileIngest } from "./file-ingest.ts";
import { createEditor, type Editor } from "@zettel/editor";
import type { QuestionTarget } from "@zettel/view-dom";
import { isBodyBlock } from "@zettel/marginalia";
import { createAllocator, type Allocator, type Doc, type Skip, type SkipCode, type SkipSink } from "@zettel/model";
import type { Decoration } from "@zettel/projection";
import { anchorSummaries, classify, decorationsFor, type ThreadClassification } from "./threads.ts";
import { decorateActiveAnchor, decorateAnchorChips, handleFromClassList, THREAD_CLASS } from "./thread-class.ts";
import { tokenizeCode } from "./code-highlighting.ts";
import { recordLinkDecorations } from "./record-links.ts";
import type { Shelf } from "../../zettel-cli/src/shelf-names.ts";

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
// COUNTS EVENTS, NOT OPS (ADR 021 §6(d), disclosed there in full). `count()`/`summary()` can read
// above the number of distinct capability gaps because `@zettel/editor-core`'s `Store.getDoc()`
// re-derives from a memo prefix -- an out-of-order arrival replays a suffix and re-emits every
// skip that suffix produced, not just the newest one. Does not corrupt the document; does mean
// this collector's numbers grow with editing activity, not only with new capability gaps. Not
// fixed here (a follow-up's shape: dedup the sink on transaction identity + op index, or bucket
// by replay and report only the latest).
//
// The SECOND cause this comment used to name -- double counting, because main.ts folded every
// peer transaction through two integration paths (`client.integrate` AND
// `editor.applyExternal`) -- is GONE (ADR 023). Newsprint has ONE integration path now: the
// Store. Every op-skip this collector sees comes from the one authoritative materializer.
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
// -- Task 3's seam), repainting on every subsequent doc change (`editor.subscribe`, which fires
// after local edits AND after `setDoc` -- the Store's materialization of a peer's txn reaching
// the screen; ADR 023).
export const mountConversation = (opts: {
  readonly agent: string;
  readonly doc: Doc;
  readonly alloc?: Allocator;
  readonly editorHost: HTMLElement;
  /** Older document shells mount their own block menu; Colophon uses the shared caret menu. */
  readonly blockMenu?: boolean;
  // Forwarded to `createEditor`'s own `onSkip` (Task 5b), which threads it to view-dom
  // `mount`'s `onSkip` -> `createTxnLoop`'s `onSkip` -- covering this editor's LOCAL edits and
  // its presentation hooks. Peer transactions are NOT reported here any more: since ADR 023
  // this surface has one integration path, and `main.ts`'s `Client` (Task 3's Store, given the
  // SAME collector's sink) is where every peer op-skip is reported from. Both sinks still point
  // at one collector, so the surface has a single answer to "what could I not do?" rather than
  // two half-instrumented ones.
  readonly onSkip?: SkipSink;
  // The shelf record-link decorations resolve names against — `GET /` roots, shaped by
  // `shelfFromEntries`. Defaults to `null`, which `recordLinkDecorations` treats as
  // UNCONSTRUCTIBLE rather than "no links": see that module's doc comment. Never guessed here.
  readonly shelf?: Shelf | null | (() => Shelf | null);
  readonly extraDecorations?: (doc: Doc) => readonly Decoration[];
  readonly onOpen?: (handle: string) => void;
  // Hands the caller the SAME `openThread` a Comments row uses, so a surface outside this mount
  // (the attention panel) opens a thread by the one path instead of growing a second one.
  // It exists because `activeHandle` lives inside this closure: a caller that sets only its
  // OWN idea of the open thread gets the Study pane but not the active-anchor decoration --
  // a half-opened thread, which reads as a bug. Registration, rather than a changed return
  // type, keeps `mountConversation`'s contract (it returns an `Editor`) intact.
  readonly registerOpenThread?: (open: (handle: string) => void) => void;
  /** Hands the caller the matching path that clears the active thread. */
  readonly registerCloseThread?: (close: () => void) => void;
  // NOTE: `registerLayoutRefresh` retired with the rail. It existed because a CSS-only change
  // (opening the dock, crossing its breakpoint, every frame of a resize drag) moved anchor
  // RECTANGLES without changing `Doc`, and the rail was the only thing here those rectangles
  // could invalidate. Nothing in this assembly is measured now. The floating toolbar still
  // repositions on `LAYOUT_CHANGE_EVENT`, which main.ts dispatches directly.
  // THE ONE REPAINT SEAM for anything else this surface needs redrawn when the doc changes --
  // Task 6's Study pane, today; whatever Task 7's composer needs repainted around it,
  // tomorrow. `paint()` below is already the surface's single "the doc changed, redraw"
  // signal (mount, every `editor.subscribe` firing, and every thread open); `onRepaint` is
  // called from INSIDE that same `paint()`, once per paint, rather than a caller adding its
  // own independent `editor.subscribe(...)`. Two independent subscriptions repainting
  // overlapping DOM is how a surface starts double-firing and how one of them quietly loses --
  // round-1 review finding, Task 6. The classification already made for decorations is passed
  // through so the surrounding chrome does not derive the same thread state again.
  readonly onRepaint?: (threads: ThreadClassification) => void;
  // Forwarded to `createEditor`'s own `onOptionTap` (Task 6), which threads it to view-dom
  // `mount`'s `onOptionTap` -- the tap on a question card's option button, resolved to the
  // QUESTION's and the chosen OPTION's own markers. Omitted -> a tap does nothing beyond the
  // preventDefault mount's own click handler already applies.
  readonly onOptionTap?: (
    question: QuestionTarget,
    option: QuestionTarget,
    optionText: string,
  ) => void;
  readonly onQuestionOther?: (question: QuestionTarget, asker: string, slot: HTMLElement) => void;
  /**
   * Whether a thread's anchor is marked ACTIVE in the prose -- the `--highlight` wash
   * `THREAD_ACTIVE_CLASS` carries (thread-class.ts, document.css).
   *
   * DEFAULTS TO `true`, AND `undefined` MEANS `true`, so the classic shell is untouched by
   * construction: it is the surface the wash was written for, and board PK-0 rules what it means
   * there -- "the thread's card is open, hovered, or focused in the margin".
   *
   * A SURFACE WITH NO CARDS MUST PASS `false`. The zoom reading page has no margin and no cards,
   * so the wash asserts something with no referent. It could never fire there before 0.91.0
   * because a click on marked text zoomed away in the same tick, hiding the washed anchor before
   * the frame painted; making marks editable (passage-door design §2) did not add a listener, it
   * made an old one visible. Same shape and same default as `mountShellLinks`'s `anchorPreview`.
   */
  readonly activeAnchor?: boolean;
}): Editor => {
  let paintedThreads: { readonly doc: Doc; readonly threads: ThreadClassification } | null = null;
  const alloc = opts.alloc ?? createAllocator(opts.agent, 1);
  const editor = createEditor({
    agent: opts.agent,
    doc: opts.doc,
    alloc,
    ...(opts.onSkip !== undefined ? { onSkip: opts.onSkip } : {}),
    ...(opts.onOptionTap !== undefined ? { onOptionTap: opts.onOptionTap } : {}),
    ...(opts.onQuestionOther !== undefined ? { onQuestionOther: opts.onQuestionOther } : {}),
    showBlock: isBodyBlock,
    decorations: (doc) => {
      const threads = classify(doc);
      paintedThreads = { doc, threads };
      return [
        ...decorationsFor(doc, threads),
        ...recordLinkDecorations(doc, (typeof opts.shelf === "function" ? opts.shelf() : opts.shelf) ?? null),
        ...(opts.extraDecorations?.(doc) ?? []),
      ];
    },
  });
  editor.decorate("code", tokenizeCode);
  editor.mount(opts.editorHost);
  opts.editorHost.setAttribute("aria-label", "Record body");

  // Task 6 gives a thread row an `onOpen` path into the pane. Inline anchors use the
  // lighter `selectThread` path below: they mark the text as active but do not summon the pane
  // just because a reader clicked commented prose.
  // Read once: an option that changed mid-life would leave a washed anchor behind with nothing
  // left to clear it.
  const marksActiveAnchor = opts.activeAnchor ?? true;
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
  const closeThread = (): void => {
    activeHandle = null;
    paint();
  };
  opts.registerCloseThread?.(closeThread);
  // WHAT A PAINT IS, NOW THAT THE RAIL IS GONE: mark the open thread's anchor in the prose, and
  // tell the caller the doc changed. The rail's own render -- measuring every anchor's rect and
  // packing cards against them -- went with the column it was for. The Comments root is a list;
  // it needs no geometry, so nothing here is measured any more.
  const paint = (): void => {
    const threads = paintedThreads?.doc === editor.doc
      ? paintedThreads.threads
      : classify(editor.doc);
    if (marksActiveAnchor) decorateActiveAnchor(opts.editorHost, activeHandle);
    // The anchor's own summary (depth, whose turn, person-or-agent). Read off `editor.doc`
    // rather than a doc closed over from before mount, and rather than piggy-backing on the
    // `decorations` callback's argument -- that would make the chip depend on render ORDER,
    // and this is the seam that already means "the doc changed, redraw".
    decorateAnchorChips(opts.editorHost, anchorSummaries(editor.doc, opts.agent, threads));
    opts.onRepaint?.(threads);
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
  if (marksActiveAnchor) opts.editorHost.addEventListener("click", onAnchorClick);
  paint();
  editor.subscribe(paint);

  const detachFiles = installFileIngest(opts.editorHost, editor, alloc, opts.blockMenu ? DOCUMENT_FEATURES : undefined);
  const destroy = editor.destroy.bind(editor);
  editor.destroy = () => {
    opts.editorHost.removeEventListener("click", onAnchorClick);
    detachFiles();
    destroy();
  };

  return editor;
};
