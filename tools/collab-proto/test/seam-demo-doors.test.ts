import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { doc, marker, pid, spliceAt, text, type Doc, type Allocator, type Transaction } from "@zettel/model";
import { createEditor } from "@zettel/editor";
import { nextDoor, withDoor, SEAM_DEMO_DOORS, type DoorState } from "../web/seam-demo-doors.ts";

// Task 6, fix round 2: `tools/collab-proto/web/seam-demo.ts` is a THIRD live browser surface
// (after newsprint and web/main.ts) that broadcast unstamped -- discovered by the reviewer
// after the first two rounds. Its shape differs from both prior surfaces: it posts through
// exactly ONE choke point (`broadcastLocal`, `editor.onCommit`'s only listener) for every
// commit alike, and `editor.dispatch(...)`'s own commit always tags its Transaction with the
// generic CommitOrigin "dispatch" -- indistinguishable between the page's six write verbs by
// looking at the arrived Transaction alone. `seam-demo-doors.ts`'s `DoorState`/`nextDoor`/
// `withDoor` thread the door in from each call site instead; these gates prove that mechanism,
// both in isolation (pure, no DOM) and end-to-end against a REAL mounted `@zettel/editor`.
//
// Every assertion below reads `SEAM_DEMO_DOORS` -- the SAME exported constants object
// seam-demo.ts's six call sites reference (`doorState.current = SEAM_DEMO_DOORS.react;`, etc.)
// -- rather than a second, hand-typed copy of the seven strings. That is load-bearing for the
// mutation check this file exists to pass: a test with its own hardcoded door strings would
// stay green even if seam-demo.ts's copies were flattened to one value, because it would be
// asserting against itself, never against the shipped source. (Caught in review: an earlier
// draft of this file DID hardcode its own strings, and the flatten-to-one mutation passed all
// four tests -- a false green. Centralizing the doors as constants seam-demo.ts imports, and
// asserting against that same import here, is the fix.)

// ---- pure unit gates (no DOM) -----------------------------------------------

test("SEAM_DEMO_DOORS has seven distinct doors", () => {
  const values = Object.values(SEAM_DEMO_DOORS);
  assert.equal(values.length, 7, `expected 7 doors, got ${values.length}`);
  assert.equal(new Set(values).size, 7, `expected 7 DISTINCT doors, got ${JSON.stringify(values)}`);
  for (const v of values) assert.match(v as string, /^editor\/seam-demo\/\w+$/);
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

  // The exact wiring pattern seam-demo.ts uses: one `onCommit` listener, staging a door
  // immediately before each `dispatch(...)` call and reading it back via `nextDoor`.
  const doorState: DoorState = { current: null };
  const broadcast: { door: unknown }[] = [];
  editor.onCommit((txn) => {
    const door = nextDoor(doorState, SEAM_DEMO_DOORS.edit);
    const stamped = withDoor(txn, door);
    broadcast.push({ door: (stamped.meta as { door?: unknown }).door });
  });

  return { editor, doorState, broadcast, root };
};

test("a staged door survives a real dispatch(), and a native edit falls back", () => {
  const { editor, doorState, broadcast, root } = mountReal();

  // A "dispatch"-origin commit with a door staged first -- the exact pattern every one of
  // seam-demo.ts's six write call sites follows.
  doorState.current = SEAM_DEMO_DOORS.resolve;
  editor.dispatch(spliceAt(editor.doc, 3, 0, [text({ agent: "julian", counter: 200 }, "x")]));
  assert.equal(broadcast.length, 1);
  assert.equal(broadcast[0]!.door, SEAM_DEMO_DOORS.resolve);

  // A genuine native edit (mount's own "edit"-origin commit path, via `editor.type`) -- no
  // call site staged a door for this one, so it must fall back, not inherit the prior door.
  editor.type("!");
  assert.equal(broadcast.length, 2);
  assert.equal(broadcast[1]!.door, SEAM_DEMO_DOORS.edit, "a native edit must not inherit the previous dispatch's door");

  editor.destroy();
  root.remove();
});

test("two back-to-back staged dispatches never cross-contaminate doors", () => {
  const { editor, doorState, broadcast, root } = mountReal();

  doorState.current = SEAM_DEMO_DOORS.comment;
  editor.dispatch(spliceAt(editor.doc, 3, 0, [text({ agent: "julian", counter: 200 }, "a")]));

  doorState.current = SEAM_DEMO_DOORS.react;
  editor.dispatch(spliceAt(editor.doc, 3, 0, [text({ agent: "julian", counter: 201 }, "b")]));

  assert.equal(broadcast.length, 2);
  assert.deepEqual(broadcast.map((b) => b.door), [SEAM_DEMO_DOORS.comment, SEAM_DEMO_DOORS.react]);

  editor.destroy();
  root.remove();
});
