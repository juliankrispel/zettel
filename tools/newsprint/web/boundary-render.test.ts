// ADR 023 amendment: the four scenarios the Task 7 review uncovered. Gates 1, 2 and 4 are red
// against the original "setDoc(client.doc) on arrival" shape -- that is the point of them.
import { test, expect } from "vitest";
import { createPeerRenderBoundary } from "./boundary-render.ts";

// A fake scheduler + editor pair, so the boundary rule is tested without a live DOM surface.
const harness = () => {
  const calls: string[] = [];
  let dirty = 0, composing = false;
  const boundary = createPeerRenderBoundary({
    pendingLocalEdits: () => dirty,
    composing: () => composing,
    flush: () => { calls.push("flush"); dirty = 0; },
    render: () => { calls.push("render"); },
  });
  return {
    calls,
    type: () => { dirty++; },
    startComposing: () => { composing = true; },
    endComposing: () => { composing = false; boundary.compositionEnded(); },
    peerArrived: () => boundary.peerArrived(),
    presenceArrived: () => boundary.presenceArrived(),
    pending: () => boundary.pending(),
  };
};

// GATE 1 -- the data-loss case. Unflushed keystrokes, a peer txn arrives, a render happens.
// Every typed character must survive, which means the flush MUST precede the render.
test("a peer arriving with unflushed local edits flushes BEFORE rendering", () => {
  const h = harness();
  h.type(); h.type();
  h.peerArrived();
  expect(h.calls, "render before flush would discard the user's typing").toEqual(["flush", "render"]);
});

// GATE 2 -- IME. A peer arriving mid-composition must not interrupt it; the render lands after
// compositionend, and only after the flush that folds the composed run in.
test("a peer arriving mid-composition defers to compositionend, flush first", () => {
  const h = harness();
  h.startComposing();
  h.type();
  h.peerArrived();
  expect(h.calls, "composition must not be interrupted").toEqual([]);
  h.endComposing();
  expect(h.calls).toEqual(["flush", "render"]);
});

// GATE 4 -- the starvation bound, asserted by COUNT not time. Under continuous typing, peer ink
// must render within one expedited-flush boundary, not "whenever the typist rests".
test("continuous typing cannot starve peer ink beyond one boundary", () => {
  const h = harness();
  for (let i = 0; i < 50; i++) {
    h.type();
    if (i === 10) h.peerArrived();
  }
  const firstRender = h.calls.indexOf("render");
  expect(firstRender, "peer ink never rendered under continuous typing").toBeGreaterThanOrEqual(0);
  expect(h.calls.slice(0, firstRender + 1).filter((c) => c === "flush").length,
    "peer ink must render within ONE expedited flush").toBe(1);
});

// A clean arrival needs no flush -- batching is only paid under actual concurrency.
test("a peer arriving with nothing pending renders without forcing a flush", () => {
  const h = harness();
  h.peerArrived();
  expect(h.calls).toEqual(["render"]);
});

// GATE 5 (final review, Important 1) -- a PRESENCE frame is a real arrival, not decoration.
// `presence-duel.test.ts`'s row-36 gate cannot see this: a peer TRANSACTION arrives earlier in
// that fixture and has already set `owed`, so a presenceArrived that does nothing at all is
// masked -- the drain fires and the peer selection paints anyway. Probed and confirmed during the
// final review: stubbing `presenceArrived: () => {}` left the whole row-36 test GREEN. Here the
// presence frame is the ONLY arrival, so swallowing it is observable: nothing is owed, and
// compositionend renders nothing.
test("a presence frame arriving mid-composition is OWED, and drains at compositionend", () => {
  const h = harness();
  h.startComposing();
  h.presenceArrived();
  expect(h.calls, "a presence repaint must not reconcile the DOM under a live composition").toEqual([]);
  expect(h.pending(), "a swallowed presence frame is indistinguishable from a deferred one without this").toBe(true);
  h.endComposing();
  expect(h.calls, "the deferred presence repaint must drain at the boundary, not be dropped").toEqual(["render"]);
});
