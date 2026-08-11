// ENTERING AND LEAVING THE PAST.
//
// Three boundaries, and each is a hazard the surface has already paid for once:
//
// (1) FLUSH FIRST. Teardown with buffered keystrokes is data loss wearing a feature.
//     `CommitScheduler.flush`'s own docstring names teardown as a caller.
// (2) NEVER MID-COMPOSITION. `flush()` is a deliberate no-op while composing
//     (commit-scheduler.ts:49), so a "flush then teardown" that ignored composition would tear the
//     editor down with the composed run still buffered -- and would reconcile the DOM out from
//     under a live IME session, the hazard class that minted a duplicate PositionId
//     (war-stories.md, 2026-08-04). `pendingCount() > 0` is NOT a sufficient test: IME commits
//     nothing until compositionend, so a composition can be open with the scheduler clean.
//     boundary-render.ts:26-30 records exactly this. Refusal is the honest answer -- the caller
//     re-offers at compositionend.
// (3) PRESENCE PAUSES, AND SAYS SO. `selectionFrame(doc, from, to)`
//     (selection-presence.ts:69) resolves anchors AGAINST A DOC, so broadcasting from a past doc
//     hands peers at head anchors that resolve to the wrong text. We stop broadcasting and clear
//     the frame we already published. Per ADR 021 the absence is announced by the chrome, not left
//     to be discovered.
//
// Teardown, not hiding: a hidden editable root is still an editable root to everything but the eye.
//
// `clampPosition` is IMPORTED, not re-derived (final whole-branch review, E): this file used to
// hand-copy its two-line body, while `main.ts` -- this module's only caller -- already imports
// `stepPosition` from the very same module. The dependency existed; only the agreement was
// optional. "A scrub position is a count in [0, count]" now has exactly one definition.
import { clampPosition } from "@zettel/marginalia";

export interface ScrubModeOptions {
  readonly composing: () => boolean;
  readonly pendingLocalEdits: () => number;
  readonly flush: () => void;
  readonly destroyEditor: () => void;
  readonly remountEditor: () => void;
  readonly clearPresence: () => void;
  /** Render the document as of `count` applied transactions. */
  readonly renderAt: (count: number) => void;
  readonly logLength: () => number;
}

export interface ScrubMode {
  /** Returns false when entry was refused (a composition is open). */
  enter(): boolean;
  exit(): void;
  active(): boolean;
  positionTo(count: number): void;
  /** The current position, or null when not scrubbing. */
  position(): number | null;
}

export const createScrubMode = (opts: ScrubModeOptions): ScrubMode => {
  let on = false;
  let pos = 0;

  const enter = (): boolean => {
    if (on) return true;
    if (opts.composing()) return false;           // (2) -- refuse, do not defer silently
    if (opts.pendingLocalEdits() > 0) opts.flush(); // (1) -- before any teardown
    opts.destroyEditor();
    opts.clearPresence();                          // (3)
    on = true;
    pos = opts.logLength();                        // enter AT HEAD, so the first frame is "now"
    opts.renderAt(pos);
    return true;
  };

  const exit = (): void => {
    if (!on) return;
    on = false;
    // Selection is deliberately NOT preserved across the mode change (spec § 4.2): one behaviour to
    // build and one to gate, rather than a conditional. The chrome says so.
    opts.remountEditor();
  };

  const positionTo = (count: number): void => {
    if (!on) return;
    pos = clampPosition(count, opts.logLength());
    opts.renderAt(pos);
  };

  return { enter, exit, active: () => on, positionTo, position: () => (on ? pos : null) };
};
