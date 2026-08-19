// Task 8 fix round 1, Finding 3: the scheduler+boundary assembly `main.ts`'s `load()` wires
// had zero coverage -- `scheduler.pendingCount()` feeding `boundary.pendingLocalEdits()`,
// `editor.setDoc(client.doc)` as the boundary's `render`, `editor.isComposing()` as its
// `composing` source, and the compositionend drain ordering (scheduler flush BEFORE the
// boundary drains). Task 7's original defect lived precisely in wiring like this, which is
// why a Minor was not enough. `main.ts` itself cannot be imported by a test (it runs fetch/
// EventSource/location.search at module top level); `live-sync.ts` exists so this can be.
import { test, expect } from "vitest";
import { doc, marker, pid, tx, spliceAt, positionCount, type Doc } from "@zettel/model";
import { createLiveSync, type LiveSyncDeps } from "./live-sync.ts";
import { createCommitScheduler } from "./commit-scheduler.ts";

const aDoc: Doc = doc(marker(pid("a", 0), "paragraph"));
const otherDoc: Doc = doc(marker(pid("b", 0), "paragraph"));

// A fake editor/client/scheduler triple, matching LiveSyncDeps's narrow interface exactly --
// no real mount, no real Client, no real network. `calls` records the wiring's own behavior in
// order, which is what every gate below asserts against.
const harness = (opts?: { composing?: () => boolean; pendingCount?: () => number }) => {
  const calls: string[] = [];
  let currentDoc = aDoc;
  let setDocArg: Doc | undefined;
  const editor: LiveSyncDeps["editor"] = {
    isComposing: opts?.composing ?? (() => false),
    setDoc: (d) => { calls.push("setDoc"); setDocArg = d; },
  };
  const client: LiveSyncDeps["client"] = { get doc() { return currentDoc; } };
  const scheduler: LiveSyncDeps["scheduler"] = {
    pendingCount: opts?.pendingCount ?? (() => 0),
    flush: () => { calls.push("flush"); },
  };
  const sync = createLiveSync({ editor, client, scheduler });
  return {
    sync,
    calls,
    setClientDoc: (d: Doc) => { currentDoc = d; },
    setDocArg: () => setDocArg,
  };
};

test("scheduler.pendingCount() feeds the boundary's pendingLocalEdits -- a dirty scheduler flushes before render", () => {
  const h = harness({ pendingCount: () => 2 });
  h.sync.boundary.peerArrived();
  expect(h.calls).toEqual(["flush", "setDoc"]);
});

test("a clean scheduler (pendingCount() === 0) renders without forcing a flush", () => {
  const h = harness({ pendingCount: () => 0 });
  h.sync.boundary.peerArrived();
  expect(h.calls).toEqual(["setDoc"]);
});

test("the render is editor.setDoc(client.doc) -- reads the Client's CURRENT doc, not a stale snapshot", () => {
  const h = harness();
  h.setClientDoc(otherDoc);
  h.sync.boundary.peerArrived();
  expect(h.calls).toEqual(["setDoc"]);
  expect(h.setDocArg()).toBe(otherDoc);
});

test("editor.isComposing() is the boundary's composing source -- a peer arrival mid-composition defers", () => {
  let composing = true;
  const h = harness({ composing: () => composing });
  h.sync.boundary.peerArrived();
  expect(h.calls, "must not render while editor.isComposing() reports true").toEqual([]);
  composing = false;
  h.sync.compositionEnded();
  expect(h.calls).toEqual(["setDoc"]);
});

// The exact ordering main.ts's own compositionend listener uses: `scheduler.setComposing(false)`
// (which flushes whatever burst was pending) FIRST, THEN `liveSync.compositionEnded()`. Uses a
// REAL CommitScheduler (not a fake) so this proves the actual sequencing, not an assumption
// about it -- a pending "edit" commit is folded through `commitLocal`/`post` BEFORE the boundary
// ever drains.
test("compositionend wiring: scheduler.setComposing(false) drains its own burst before the boundary drains", () => {
  const calls: string[] = [];
  const base = doc(marker(pid("a", 0), "paragraph"));
  let clientDoc = base;
  let composing = true;
  const editor: LiveSyncDeps["editor"] = {
    isComposing: () => composing,
    setDoc: () => { calls.push("render"); },
  };
  const client: LiveSyncDeps["client"] = { get doc() { return clientDoc; } };
  const scheduler = createCommitScheduler({
    commitLocal: (t) => {
      calls.push("commitLocal");
      clientDoc = { store: clientDoc.store, markOps: clientDoc.markOps, unplaced: clientDoc.unplaced }; // stand-in doc bump
      return { name: "x", json: JSON.stringify(t) };
    },
    post: () => { calls.push("post"); },
  });
  const sync = createLiveSync({ editor, client, scheduler });

  // A burst committed while composing was already open (mount doesn't intercept IME input, so
  // nothing commits AS A RESULT of composition -- but a prior burst can still be sitting
  // unflushed when composition starts).
  scheduler.onCommit(tx({ origin: "edit", agent: "a" }, spliceAt(base, positionCount(base), 0, [])), { origin: "edit" });

  // A peer arrives mid-composition: must defer, not render.
  sync.boundary.peerArrived();
  expect(calls, "must not render mid-composition").toEqual([]);

  // main.ts's real listener order.
  composing = false;
  scheduler.setComposing(false); // flushes the pending burst: commitLocal, then post
  sync.compositionEnded();       // THEN drains the owed peer render

  expect(calls).toEqual(["commitLocal", "post", "render"]);
});
