import { apply, createAllocator, positionCount, type Doc } from "@zettel/model";
import { projector } from "@zettel/projection";
import { reconcile, type NodeMap } from "./reconcile.js";
import { offsetToDomPoint } from "./selection.js";
import { intentOf, planEdit, isComposition } from "./input.js";
import { targetRangeToModel, type StaticRangeLike } from "./range.js";
import { chooseRange } from "./valve.js";
import type { OffsetMap } from "./render.js";

export interface MountHandle {
  getDoc(): Doc;
  escapes(): number;
  bailed(): number;
  fallbacks(): number;
  multiRange(): number;
  touched(): number;
  removed(): number;
  destroy(): void;
}

// The model-authoritative beforeinput loop. Every controlled input event is
// preventDefault()'d and replayed as a model transaction (planEdit); the DOM
// is then made to match the new doc via reconcile — the browser's own
// (uncontrolled) DOM mutation for that keystroke never happens. A
// MutationObserver on rootEl watches for mutations we did NOT author (i.e.
// the browser slipping a change past preventDefault, or an event we chose
// not to intercept) — see the escape-counting comment below for how our own
// reconcile writes are excluded from that count.
export const mount = (rootEl: HTMLElement, initialDoc: Doc, opts?: { agent?: string }): MountHandle => {
  let doc = initialDoc;
  const alloc = createAllocator(opts?.agent ?? "user", 1); // distinct agent -> no id collision with base doc
  // One session projector() per mount() call: it caches per-chunk projection
  // state across every project(doc) call in this loop (initial mount +
  // every onInput edit below), preserving BlockNode reference identity for
  // unchanged blocks -- the incremental signal a later task's reconcile()
  // will consume. Sound because `doc` here is forward-lineage: each apply()
  // builds the next doc directly on the previous one, which is exactly what
  // the projector requires to trust its cache instead of falling back to a
  // full recompute.
  const p = projector();

  // rootEl (not a fresh element) is the editing host: make it contenteditable,
  // clear any prior content, and populate it via reconcile against an empty
  // root -- reconcile treats "no existing keyed children" as "render every
  // block fresh", making the initial mount and every subsequent edit go
  // through the exact same code path.
  rootEl.setAttribute("contenteditable", "true");
  while (rootEl.firstChild) rootEl.removeChild(rootEl.firstChild);
  // Two-generation NodeMap discipline (see reconcile.ts's NodeMap doc comment): `nodeMap` here
  // is always exactly THIS generation's map. Each reconcile call below is handed the current
  // `nodeMap` as `prev` and its return immediately REPLACES this binding -- the old generation's
  // reference is dropped right here, never retained alongside the new one.
  let gen = reconcile(rootEl, p.project(doc), undefined);
  let map: OffsetMap = gen.offsetMap;
  let nodeMap: NodeMap = gen.nodeMap;
  let lastTouched = gen.touched;
  let lastRemoved = gen.removed;

  let escapes = 0;
  // `escapes` must mean exactly one thing: DOM mutations the browser made
  // that slipped past our preventDefault control. The MutationObserver below
  // is its SOLE source — see the comment on the bail branches in onInput for
  // why those paths must NOT also increment `escapes` directly (that would
  // double-count when the browser's un-prevented default goes on to mutate
  // the DOM, since the observer would then count that very same mutation).
  //
  // The MutationObserver callback is async (queued as a microtask), so a
  // boolean "self" flag toggled around the reconcile call and read inside
  // the callback would race: the callback always runs AFTER onInput returns,
  // by which point the flag would already be back to false, and it can't
  // distinguish "our mutations from this call" from "a genuine escape
  // queued right after". Instead, immediately after our own reconcile() call
  // (still synchronously, inside onInput) we call observer.takeRecords() —
  // this drains and DISCARDS every mutation record queued so far, which at
  // that point is exactly the set reconcile() just produced. Anything the
  // observer callback below ever sees was queued AFTER that drain, i.e.
  // authored by the browser (or some other actor), not by us — that's what
  // makes a nonzero `escapes` count meaningful.
  const observer = new MutationObserver((muts) => {
    escapes += muts.length;
  });

  // Informational counter, separate from `escapes`: events we chose not to
  // intercept at all (composition, non-cancelable, or an unhandled
  // inputType). These MAY or may not go on to mutate the DOM — that fact is
  // captured by `escapes` via the observer, not here. Kept apart so the
  // verdict can report "N events declined" independently from "M DOM
  // mutations escaped."
  let bailed = 0;

  // Counted by the valve (chooseRange, valve.ts): `fallbacks` is every
  // beforeinput event where getTargetRanges() reported no ranges at all, so
  // onInput fell back to the live Selection instead; `multiRange` is every
  // event where getTargetRanges() reported MORE than one range (a multi-range
  // Selection), where v1 takes just the first and drops the rest. Both are
  // informational, same spirit as `bailed` -- they don't affect correctness
  // of the edit itself, just how the span was obtained.
  let fallbacks = 0;
  let multiRange = 0;

  // The current live Selection's range, as a StaticRangeLike -- the valve's
  // fallback source when getTargetRanges() reports nothing (jsdom always;
  // some real browsers for some event types). Unlike the old readCaret, this
  // is NOT collapsed to a single offset here: a non-collapsed Selection must
  // survive into targetRangeToModel as a real [lo,hi) span, not get flattened
  // to a caret before the valve even sees it.
  const readSelectionRange = (): StaticRangeLike | null => {
    const s = window.getSelection();
    if (!s || s.rangeCount === 0) return null;
    const r = s.getRangeAt(0);
    return { startContainer: r.startContainer, startOffset: r.startOffset, endContainer: r.endContainer, endOffset: r.endOffset };
  };

  const writeCaret = (offset: number): void => {
    const p = offsetToDomPoint(doc, map, offset);
    const s = window.getSelection();
    if (!s) return;
    const r = document.createRange();
    r.setStart(p.node, p.offset);
    r.collapse(true);
    s.removeAllRanges();
    s.addRange(r);
  };

  const onInput = (e: InputEvent): void => {
    if (isComposition(e.inputType) || !e.cancelable) {
      // Composition must not be intercepted (would break IME); a
      // non-cancelable event can't be preventDefault()'d at all. Either way
      // we don't control what the browser is about to do to the DOM. This is
      // NOT counted in `escapes` directly -- if the browser's un-prevented
      // default goes on to mutate the DOM, the MutationObserver (still
      // attached and un-drained on this path) will count it there. Counting
      // it here too would double-count the same mutation.
      bailed++;
      return;
    }
    // THE VALVE (valve.ts's chooseRange): getTargetRanges() is the primary
    // source -- it's the browser's own account of what DOM span this edit
    // will affect, authoritative for non-collapsed selections, word-deletes,
    // line-deletes, anything. jsdom's InputEvent has no getTargetRanges
    // method at all (hence the typeof guard, not just an empty-array return
    // value), so jsdom-driven tests always fall through to the getSelection
    // fallback below -- that's expected, not a gap: the real getTargetRanges
    // plumbing is proven against a real browser in the e2e suite.
    const targetRanges: readonly StaticRangeLike[] =
      typeof e.getTargetRanges === "function" ? e.getTargetRanges() : [];
    const selRange = readSelectionRange();
    const { range, source } = chooseRange(targetRanges, selRange);
    if (source === "fallback") fallbacks++;
    else if (source === "multi-first") multiRange++;
    if (range === null) return; // no target range and no live selection -> no-op, not an escape

    let lo: number;
    let hi: number;
    try {
      ({ lo, hi } = targetRangeToModel(range, doc, map));
    } catch {
      return; // container-addressed range (M3.1 territory) -> degrade to no-op, not a throw
    }

    // FALLBACK-ARM DEGRADATION (pin 5): when the valve had to fall back to
    // getSelection() (no getTargetRanges() span), a collapsed selection maps
    // to lo === hi. planEdit's delete case treats hi-lo === 0 as "nothing
    // selected, no-op" (by design -- see input.ts), which would silently swallow
    // every Backspace/Delete on a browser (or jsdom) that reports no target
    // ranges -- mount had already preventDefault()'d the event (intent itself
    // is non-null), so nothing would happen at all. To honor at least a
    // single-char delete in this degraded case, synthesize a directional
    // 1-char span around the collapsed offset -- exactly the character
    // M3.0/M3.1a's caret+direction model used to delete -- guarded at the doc
    // boundary so a boundary Backspace/Delete still degrades to a genuine
    // no-op (not a lost keystroke) instead of going out of range. This ONLY
    // applies on the fallback arm: when getTargetRanges() gives a real range
    // (source "target"), it's used as-is -- the browser's own span, including
    // non-collapsed selections and word/line deletes, is authoritative and
    // must not be second-guessed here.
    if (source === "fallback" && lo === hi) {
      const isBackwardDelete =
        e.inputType === "deleteContentBackward" ||
        e.inputType === "deleteWordBackward" ||
        e.inputType === "deleteHardLineBackward" ||
        e.inputType === "deleteSoftLineBackward";
      const isForwardDelete =
        e.inputType === "deleteContentForward" ||
        e.inputType === "deleteWordForward" ||
        e.inputType === "deleteHardLineForward" ||
        e.inputType === "deleteSoftLineForward";
      if (isBackwardDelete) {
        lo = lo - 1;
      } else if (isForwardDelete) {
        hi = hi + 1;
      }
    }

    const intent = intentOf(e.inputType, e.data, lo, hi);
    if (!intent) {
      bailed++; // unhandled inputType: we let the browser's default happen uncontrolled (see note above)
      return;
    }
    const plan = planEdit(doc, alloc, intent);
    if (!plan) return; // genuine no-op (e.g. Backspace/Delete at a doc boundary) -- browser default stays uncontrolled, nothing was promised
    e.preventDefault();
    doc = apply(doc, plan.txn);
    gen = reconcile(rootEl, p.project(doc), nodeMap); // `nodeMap` here is still the PREVIOUS generation
    map = gen.offsetMap;
    nodeMap = gen.nodeMap; // replace, not merge -- the old generation's map is now unreachable
    lastTouched = gen.touched;
    lastRemoved = gen.removed;
    // Drain mutation records generated by our own reconcile call above so
    // the observer callback never sees (and never counts) them as escapes —
    // this synchronous drain runs before the observer's microtask callback
    // ever fires, so any records queued here are removed from the queue
    // before they can reach the callback.
    observer.takeRecords();
    // plan.caretAfter is already an AFTER-doc offset (planEdit computes it
    // against the post-transaction position space -- e.g. caret + inserted
    // length for insertText/split). Nothing mutates `doc` between apply()
    // above and here (this loop is fully synchronous), so `doc` and `map`
    // are already the after-doc/after-map: no anchor round-trip is needed,
    // just resolve the offset directly. (An anchor-based scheme to keep the
    // caret durable across a re-project from another source is unnecessary
    // for this synchronous loop and is deferred to a later slice once
    // async/concurrent editing is in play.)
    const clamped = Math.max(0, Math.min(plan.caretAfter, positionCount(doc)));
    writeCaret(clamped);
  };

  rootEl.addEventListener("beforeinput", onInput as EventListener);
  observer.observe(rootEl, { childList: true, subtree: true, characterData: true, attributes: true });

  return {
    getDoc: () => doc,
    escapes: () => escapes,
    bailed: () => bailed,
    fallbacks: () => fallbacks,
    multiRange: () => multiRange,
    touched: () => lastTouched,
    removed: () => lastRemoved,
    destroy: () => {
      observer.disconnect();
      rootEl.removeEventListener("beforeinput", onInput as EventListener);
    },
  };
};
