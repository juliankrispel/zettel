// ADR 023 amendment, refinement 2. The boundary rule, extracted so it is testable: main.ts
// cannot be imported by a test (fetch/EventSource/location.search run at module top level),
// and this decision is too load-bearing to live only where no test can reach it.
//
// The rule: a peer transaction has already been folded into the Store by the caller. What
// this decides is WHEN the screen may show it. Rendering is only safe once pending local
// keystrokes have been folded in too -- otherwise the render overwrites the user's typing with
// a Store that does not contain it yet. So: flush first when dirty, then render. While
// composing, both wait for compositionend, which is always a boundary.
export interface PeerRenderBoundaryOptions {
  readonly pendingLocalEdits: () => number;
  readonly composing: () => boolean;
  readonly flush: () => void;
  readonly render: () => void;
}

export interface PeerRenderBoundary {
  // A peer transaction has landed in the Store. Render it now if that is safe, otherwise
  // remember that a render is owed and take the next boundary.
  peerArrived(): void;
  // Task 8 fix round 1, Finding 1: THIS seat's own write-door mint (writes.ts -- comment/
  // reply/resolve/reopen) has landed in the Store. Same rule, same shared `owed` state as
  // `peerArrived` -- a write door mint racing an open composition must defer exactly like a
  // peer's would, for exactly the same reason (a `setDoc` mid-composition reconciles the DOM
  // out from under a live IME session). `writes.ts` used to call `editor.setDoc` directly,
  // consulting no composition gate at all: `ensureFlushed`'s `pendingCount() > 0` check is a
  // proxy for "unsafe to render" that has a false negative here, because IME input commits
  // nothing until compositionend -- a composition can be open with the scheduler already
  // clean. Routing through this SAME boundary instance (not a second one) fixes this by
  // construction, and coalesces with any peer arrival racing the same composition window into
  // one owed render rather than two.
  writeArrived(): void;
  // A PRESENCE frame (a peer's caret/selection) wants the screen repainted. Same rule, same
  // shared `owed` state as `peerArrived`/`writeArrived` -- three call sites, one piece of state,
  // so they cannot fall out of sync. Board row 36: an unconditional repaint on presence arrival
  // reconciles the DOM under a live IME composition, which is the hazard class that minted a
  // duplicate `PositionId` (war-stories.md, 2026-08-04).
  presenceArrived(): void;
  // compositionend -- always a boundary. Drains an owed render.
  compositionEnded(): void;
  // Test hook: is a render currently owed?
  pending(): boolean;
}

export const createPeerRenderBoundary = (opts: PeerRenderBoundaryOptions): PeerRenderBoundary => {
  let owed = false;

  const drain = (): void => {
    if (!owed) return;
    // Expedite: fold the user's pending keystrokes in FIRST, so the Store we are about to
    // render already contains them. This is what makes data loss unconstructible rather than
    // merely unlikely.
    if (opts.pendingLocalEdits() > 0) opts.flush();
    owed = false;
    opts.render();
  };

  // peerArrived, writeArrived, and presenceArrived are the SAME entry point under three names:
  // all three mean "the screen may need to change, a render is owed, honor the same safety
  // rule" -- naming them separately documents the three real call sites (an SSE txn arrival,
  // this seat's own write door, and an SSE presence frame) without giving them independent
  // `owed` state to fall out of sync.
  const arrived = (): void => { owed = true; if (!opts.composing()) drain(); };

  return {
    peerArrived: arrived,
    writeArrived: arrived,
    presenceArrived: arrived,
    compositionEnded: () => drain(),
    pending: () => owed,
  };
};
