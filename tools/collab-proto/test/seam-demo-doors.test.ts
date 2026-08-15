import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { doc, marker, pid, spliceAt, text, type Doc, type Allocator, type Op, type Transaction } from "@zettel/model";
import { createEditor } from "@zettel/editor";
import {
  nextDoor, withDoor, nativeDoorFor, dispatchWithDoor, SEAM_DEMO_DOORS, type DoorState,
} from "../web/seam-demo-doors.ts";

// Task 6, fix round 2 (found the surface) + round 3 (fixed a real leak + a wrong granularity
// claim). `tools/collab-proto/web/seam-demo.ts` is a THIRD live browser surface (after
// newsprint and web/main.ts) whose six write verbs post through exactly ONE choke point
// (`broadcastLocal`, `editor.onCommit`'s only listener), and whose `editor.dispatch(...)`
// commits all arrive tagged with the generic `CommitOrigin` "dispatch" -- indistinguishable
// from each other by looking at the arrived Transaction alone. `seam-demo-doors.ts`'s
// `DoorState`/`nextDoor`/`withDoor`/`dispatchWithDoor`/`nativeDoorFor` thread the door in from
// each call site instead; these gates prove that mechanism, both in isolation (pure, no DOM)
// and end-to-end against a REAL mounted `@zettel/editor`.
//
// Every assertion below reads `SEAM_DEMO_DOORS` and calls `dispatchWithDoor`/`nativeDoorFor` --
// the SAME exported functions seam-demo.ts's six call sites and `broadcastLocal` call -- rather
// than a hand-rolled reproduction. That is load-bearing for BOTH mutation checks this file runs
// (round 2's lesson, re-applied): a test with its own copy of the door strings, or its own copy
// of the build-then-stage ordering, would stay green even if seam-demo.ts's real source
// regressed, because it would be asserting against itself.

// ---- pure unit gates (no DOM) -----------------------------------------------

test("SEAM_DEMO_DOORS has nine distinct doors (edit/undo/redo split, round 3)", () => {
  const values = Object.values(SEAM_DEMO_DOORS);
  assert.equal(values.length, 9, `expected 9 doors, got ${values.length}`);
  assert.equal(new Set(values).size, 9, `expected 9 DISTINCT doors, got ${JSON.stringify(values)}`);
  for (const v of values) assert.match(v as string, /^editor\/seam-demo\/\w+$/);
});

test("nativeDoorFor records the finest fact CommitOrigin knows about a native commit", () => {
  assert.equal(nativeDoorFor("edit"), SEAM_DEMO_DOORS.edit);
  assert.equal(nativeDoorFor("undo"), SEAM_DEMO_DOORS.undo);
  assert.equal(nativeDoorFor("redo"), SEAM_DEMO_DOORS.redo);
  // "dispatch" with nothing staged should never happen in practice (all six call sites stage
  // before dispatching) -- the defensive fallback is the generic edit door, not a crash.
  assert.equal(nativeDoorFor("dispatch"), SEAM_DEMO_DOORS.edit);
});

test("nextDoor reads and clears the staged door, falling back when nothing was staged", () => {
  const state: DoorState = { current: null };
  assert.equal(nextDoor(state, SEAM_DEMO_DOORS.edit), SEAM_DEMO_DOORS.edit, "nothing staged -> fallback");
  assert.equal(state.current, null, "fallback path leaves state cleared (already was)");

  state.current = SEAM_DEMO_DOORS.reply;
  assert.equal(nextDoor(state, SEAM_DEMO_DOORS.edit), SEAM_DEMO_DOORS.reply, "staged door wins over the fallback");
  assert.equal(state.current, null, "reading the door clears it");

  // Read-and-clear, not read-and-leave: a second read right after the first must NOT see the
  // door again (that would be exactly the cross-commit leak the mechanism exists to prevent).
  assert.equal(nextDoor(state, SEAM_DEMO_DOORS.edit), SEAM_DEMO_DOORS.edit, "a second read sees no leftover door");
});

test("withDoor stamps meta.door additively, keeping the rest of meta intact", () => {
  const txn: Transaction = { ops: [], meta: { origin: "dispatch", agent: "julian" } };
  const stamped = withDoor(txn, SEAM_DEMO_DOORS.comment);
  assert.equal((stamped.meta as { door?: unknown }).door, SEAM_DEMO_DOORS.comment);
  assert.equal(stamped.meta.origin, "dispatch", "origin survives the stamp");
  assert.equal(stamped.meta.agent, "julian", "agent survives the stamp");
  assert.deepEqual(txn.meta, { origin: "dispatch", agent: "julian" }, "the input Transaction is not mutated");
});

// THE ORDERING GATE (fix round 3's whole point): dispatchWithDoor must build BEFORE staging,
// so a throwing builder (buildRetractReply on a stale target is the reachable real case) never
// leaves a stale door for the commit that comes after it. Exercises `dispatchWithDoor` itself
// -- the SAME function all six of seam-demo.ts's call sites now call -- not a hand-rolled
// mirror of it, so a regression IN that function (e.g. someone "simplifying" it back to
// stage-then-build) is exactly what this test would catch.
test("dispatchWithDoor: a throwing builder never leaves a stale door for the next commit", () => {
  const state: DoorState = { current: null };
  const dispatched: (Op | readonly Op[])[] = [];
  const fakeEditor = { dispatch: (ops: Op | readonly Op[]) => { dispatched.push(ops); } };

  const throwingBuild = (): Op[] => { throw new Error("stale target -- simulates buildRetractReply/buildReact on a peer-retracted target"); };
  assert.throws(
    () => dispatchWithDoor(fakeEditor, state, SEAM_DEMO_DOORS.retractReply, throwingBuild),
    /stale target/,
  );
  assert.equal(state.current, null, "a throw during build must leave nothing staged");
  assert.equal(dispatched.length, 0, "a throw during build must never reach dispatch");

  // The next call, an entirely different verb, must get its OWN door -- not a leftover from
  // the aborted retractReply attempt.
  dispatchWithDoor(fakeEditor, state, SEAM_DEMO_DOORS.comment, () => []);
  assert.equal(state.current, SEAM_DEMO_DOORS.comment, "staged only by the SECOND call, not carried over from the first");
  assert.equal(dispatched.length, 1);
});

// ---- end-to-end: a REAL mounted editor, proving the synchronicity the mechanism relies on --

// mount.ts (view-dom) references bare globals (MutationObserver, Node, HTMLElement, Selection,
// Event, ...) the way real browser code does, not `window.X` -- every window global jsdom
// provides needs copying onto globalThis. Same one-realm-for-the-file convention as
// tools/homepage/web/region-editors.test.ts (this package's sibling "unmigrated surface").
let sharedDom: JSDOM | undefined;
const installDom = (): JSDOM => {
  if (sharedDom) return sharedDom;
  sharedDom = new JSDOM("<div id=\"root\"></div>", { pretendToBeVisual: true, url: "http://localhost/" });
  for (const key of Object.getOwnPropertyNames(sharedDom.window)) {
    if (!(key in globalThis)) (globalThis as any)[key] = (sharedDom.window as any)[key];
  }
  for (const key of ["Event", "EventTarget", "CustomEvent"]) {
    if (key in sharedDom.window) (globalThis as any)[key] = (sharedDom.window as any)[key];
  }
  (globalThis as any).window = sharedDom.window;
  (globalThis as any).document = sharedDom.window.document;
  return sharedDom;
};

const seatAllocator = (agent: string): Allocator => {
  let next = 100; // well clear of the seed doc's own ids (0)
  return {
    agent,
    alloc: (n) => Array.from({ length: n }, () => ({ agent, counter: next++ })),
    observe: (id) => { if (id.agent === agent && id.counter >= next) next = id.counter + 1; },
  };
};

const mountReal = () => {
  installDom();
  const root = document.createElement("div");
  document.body.appendChild(root);
  const seed: Doc = doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "hello"));
  const editor = createEditor({ agent: "julian", doc: seed, alloc: seatAllocator("julian") }).mount(root);

  // The exact wiring seam-demo.ts's `load()` uses (fix round 3: `meta.origin` captured, not
  // discarded) and the exact `nextDoor`/`nativeDoorFor`/`withDoor` shape `broadcastLocal` uses.
  const doorState: DoorState = { current: null };
  const broadcast: { door: unknown }[] = [];
  editor.onCommit((txn, meta) => {
    const door = nextDoor(doorState, nativeDoorFor(meta.origin));
    const stamped = withDoor(txn, door);
    broadcast.push({ door: (stamped.meta as { door?: unknown }).door });
  });

  return { editor, doorState, broadcast, root };
};

test("a staged door survives a real dispatch(), and native edit/undo/redo split three ways", () => {
  const { editor, doorState, broadcast, root } = mountReal();

  // A "dispatch"-origin commit with a door staged via dispatchWithDoor -- the exact pattern
  // every one of seam-demo.ts's six write call sites follows.
  dispatchWithDoor(editor, doorState, SEAM_DEMO_DOORS.resolve, () =>
    spliceAt(editor.doc, 3, 0, [text({ agent: "julian", counter: 200 }, "x")]));
  assert.equal(broadcast.length, 1);
  assert.equal(broadcast[0]!.door, SEAM_DEMO_DOORS.resolve);

  // A genuine native edit -- no call site staged a door for this one, so it must fall back to
  // its OWN door, not inherit the prior dispatch's.
  editor.type("!");
  assert.equal(broadcast.length, 2);
  assert.equal(broadcast[1]!.door, SEAM_DEMO_DOORS.edit, "a native edit must not inherit the previous dispatch's door");

  // Undo and redo are each their OWN door too (round 3's granularity fix) -- not folded into
  // "edit".
  editor.undo();
  assert.equal(broadcast.length, 3);
  assert.equal(broadcast[2]!.door, SEAM_DEMO_DOORS.undo, "undo must not be labeled as a plain edit");

  editor.redo();
  assert.equal(broadcast.length, 4);
  assert.equal(broadcast[3]!.door, SEAM_DEMO_DOORS.redo, "redo must not be labeled as a plain edit");

  editor.destroy();
  root.remove();
});

test("two back-to-back staged dispatches never cross-contaminate doors", () => {
  const { editor, doorState, broadcast, root } = mountReal();

  dispatchWithDoor(editor, doorState, SEAM_DEMO_DOORS.comment, () =>
    spliceAt(editor.doc, 3, 0, [text({ agent: "julian", counter: 200 }, "a")]));
  dispatchWithDoor(editor, doorState, SEAM_DEMO_DOORS.react, () =>
    spliceAt(editor.doc, 3, 0, [text({ agent: "julian", counter: 201 }, "b")]));

  assert.equal(broadcast.length, 2);
  assert.deepEqual(broadcast.map((b) => b.door), [SEAM_DEMO_DOORS.comment, SEAM_DEMO_DOORS.react]);

  editor.destroy();
  root.remove();
});

// THE END-TO-END ORDERING GATE: a builder that throws, driven through a REAL mounted editor
// via dispatchWithDoor, must not leak its door onto the next, unrelated commit.
test("end-to-end: a throwing dispatchWithDoor builder does not poison the next real commit", () => {
  const { editor, doorState, broadcast, root } = mountReal();

  const throwingBuild = (): Op[] => { throw new Error("stale target"); };
  assert.throws(() => dispatchWithDoor(editor, doorState, SEAM_DEMO_DOORS.retractReply, throwingBuild));
  assert.equal(doorState.current, null, "the throw must not have staged anything");
  assert.equal(broadcast.length, 0, "nothing committed, so nothing should have broadcast");

  // The next REAL commit -- a plain native edit, no call site involved at all -- must read as
  // a plain edit, not "retractReply".
  editor.type("!");
  assert.equal(broadcast.length, 1);
  assert.equal(broadcast[0]!.door, SEAM_DEMO_DOORS.edit, "must not inherit the aborted retractReply's door");

  editor.destroy();
  root.remove();
});
