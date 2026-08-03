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
  // compositionend -- always a boundary. Drains an owed render.
  compositionEnded(): void;
  // Test hook: is a peer render currently owed?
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

  return {
    peerArrived: () => { owed = true; if (!opts.composing()) drain(); },
    compositionEnded: () => drain(),
    pending: () => owed,
  };
};
