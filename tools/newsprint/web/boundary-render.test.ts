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
