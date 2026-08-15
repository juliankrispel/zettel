// tools/collab-proto/web/seam-demo-doors.ts
//
// meta.door for seam-demo.ts (Task 6 fix round 2). Pulled into its own DOM-free module, same
// reason web/doors.ts was pulled out of main.ts in fix round 1: seam-demo.ts touches
// `document`/`location`/`fetch` at module top level, so nothing defined there is importable
// from this package's plain node:test runner -- these two functions are, and are what
// seam-demo.ts's `broadcastLocal` and its six `editor.dispatch(...)` call sites actually call.
//
// SHAPE: unlike main.ts's five writes (each a `Client.<verb>()` call returning an
// already-built `{name, json}` file `doors.ts` could decode/patch/re-encode), seam-demo.ts
// posts through exactly ONE choke point -- `broadcastLocal`, `editor.onCommit`'s only
// listener -- for every kind of local commit alike: native prose edits AND all six
// programmatic `editor.dispatch(...)` calls (reply/resolve/retractThread/retractReply/react/
// comment) equally. `editor.dispatch`'s own commit always tags its Transaction with the
// generic `CommitOrigin` "dispatch" (packages/editor-core/src/txn-loop.ts), which cannot tell
// those six call sites apart from each other -- only from a native edit -- so there is no
// `meta.origin` signal `broadcastLocal` could read the door off, the way
// commit-scheduler.ts's `flush()`/`onCommit` do for newsprint's two doors.
//
// So the door is threaded in from the CALL SITE instead, via a small piece of state: each of
// the six call sites sets `state.current` immediately before calling `editor.dispatch(...)`,
// and `broadcastLocal` calls `nextDoor(state, fallback)` to read-and-clear it. This is safe
// without a lock because `editor.dispatch` is synchronous all the way through `onCommit`
// (mount.ts's `syncDom()` calls `loop.drainCommits()`, which fires every queued `onCommit`
// listener, before `dispatch()` returns -- see mount.dispatch.test.ts's "Pin 1 symmetry" gate
// for the same synchronicity this relies on), so `state.current` is always read by THIS SAME
// call's commit, never a later one, and is cleared before the next dispatch can set it. A
// commit that reaches `nextDoor` with `state.current` still unset (nothing
// dispatched-and-instrumented this tick) is a native edit, undo, or redo -- `CommitOrigin`
// itself does not distinguish those three from each other either, so they collapse onto one
// caller-supplied fallback door (matching the "fine grain only where the mechanism
// distinguishes" rule newsprint's doors already follow).
import type { Transaction } from "@zettel/model";

// The seven doors, named once. seam-demo.ts's six `dispatch(...)` call sites and its one
// native-edit fallback all reference these constants rather than retyping the literal string
// at each site -- the point being that "flatten all seven doors to one value" (the mutation
// check this file's own test runs) has exactly ONE place to mutate, and this test file's own
// assertions read the SAME constants seam-demo.ts does. A test that hardcoded its own copy of
// these strings would stay green if seam-demo.ts's copies were flattened or swapped -- it
// would be asserting against itself, not against the shipped source.
export const SEAM_DEMO_DOORS = {
  edit: "editor/seam-demo/edit",
  reply: "editor/seam-demo/reply",
  resolve: "editor/seam-demo/resolve",
  retractThread: "editor/seam-demo/retractThread",
  retractReply: "editor/seam-demo/retractReply",
  react: "editor/seam-demo/react",
  comment: "editor/seam-demo/comment",
} as const;

export interface DoorState { current: string | null }

/** Read-and-clear the door a call site staged for the commit about to broadcast. */
export const nextDoor = (state: DoorState, fallback: string): string => {
  const door = state.current ?? fallback;
  state.current = null;
  return door;
};

/** Stamp `meta.door` onto a Transaction, additively -- same shape as web/doors.ts's `withDoor`,
 *  just operating on the bare `Transaction` seam-demo.ts already has in hand (broadcastLocal
 *  receives one straight from `editor.onCommit`) rather than a serialized `{name, json}` file. */
export const withDoor = (txn: Transaction, door: string): Transaction => {
  const meta = { ...txn.meta, door };
  return { ...txn, meta };
};
