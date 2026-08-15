// tools/collab-proto/web/seam-demo-doors.ts
//
// meta.door for seam-demo.ts (Task 6 fix round 2, corrected round 3). Pulled into its own
// DOM-free module, same reason web/doors.ts was pulled out of main.ts in fix round 1:
// seam-demo.ts touches `document`/`location`/`fetch` at module top level, so nothing defined
// there is importable from this package's plain node:test runner -- these functions are, and
// are what seam-demo.ts's `broadcastLocal` and its six `editor.dispatch(...)` call sites
// actually call.
//
// SHAPE: unlike main.ts's five writes (each a `Client.<verb>()` call returning an
// already-built `{name, json}` file `doors.ts` could decode/patch/re-encode), seam-demo.ts
// posts through exactly ONE choke point -- `broadcastLocal`, `editor.onCommit`'s only
// listener -- for every kind of local commit alike: native prose edits/undo/redo AND all six
// programmatic `editor.dispatch(...)` calls (reply/resolve/retractThread/retractReply/react/
// comment) equally. `editor.dispatch`'s own commit always tags its Transaction with the
// generic `CommitOrigin` "dispatch" (packages/editor-core/src/txn-loop.ts), which cannot tell
// those six call sites apart from each other, so there is no `meta.origin` signal
// `broadcastLocal` could read a PER-VERB door off, the way commit-scheduler.ts's
// `flush()`/`onCommit` do for newsprint's two doors.
//
// ROUND 3 CORRECTION: an earlier version of this comment claimed `CommitOrigin` "does not
// distinguish edit/undo/redo from each other either" -- that was FALSE. `CommitOrigin` is
// `"edit" | "dispatch" | "undo" | "redo"` (txn-loop.ts) and IS readable: newsprint's own
// main.ts (`editor.onCommit((txn, meta) => { scheduler.onCommit(txn, meta); })`) captures and
// branches on it. seam-demo.ts's `onCommit((txn) => { void broadcastLocal(txn); })` simply
// discarded the second argument -- the collapse was by OMISSION, not by the mechanism being
// blind. Fixed: `onCommit` now captures `meta.origin` and passes it through, and
// `nativeDoorFor` below records the finest fact the mechanism actually knows -- three doors
// (edit/undo/redo), not one -- because a too-coarse stamp can never be split apart after the
// fact (the information simply was not written), while a too-fine one only costs an
// aggregation at read time.
//
// So the six DISPATCH verbs' doors are threaded in from the CALL SITE instead, via a small
// piece of state: each of the six call sites sets `state.current` immediately before calling
// `editor.dispatch(...)`, and `broadcastLocal` calls `nextDoor(state, fallback)` to
// read-and-clear it. This is safe without a lock because `editor.dispatch` is synchronous all
// the way through `onCommit` (mount.ts's `syncDom()` calls `loop.drainCommits()`, which fires
// every queued `onCommit` listener, before `dispatch()` returns -- see
// mount.dispatch.test.ts's "Pin 1 symmetry" gate for the same synchronicity this relies on),
// so `state.current` is always read by THIS SAME call's commit, never a later one.
//
// ORDERING RULE (fix round 3, a real leak, not hypothetical): every call site MUST build its
// ops FIRST and stage the door SECOND, immediately before `dispatch(...)` -- never the other
// way around. A builder (`buildReact`, `buildRetractReply`, ...) can throw on a stale target
// (a peer's concurrent edit landing between this session's last render and the click is a
// NORMAL path on a multi-agent surface, not an edge case -- `buildRetractReply` ->
// `replyBlockRange` throws exactly this way, comments.ts:411). If the door were staged BEFORE
// the (possibly-throwing) builder ran, a throw would leave `state.current` set, and the NEXT
// commit of any kind -- unrelated, from a different call site entirely -- would broadcast
// under the stale door. A wrong stamp is worse than a missing one: a missing stamp shows up as
// an unexpected pre-instrument count that invites investigation, while a wrong stamp produces
// a number that looks right and isn't -- exactly the failure this whole feature exists to
// prevent. `nextDoor`'s read-and-clear happens inside `broadcastLocal`, which only ever runs
// for a commit that has ALREADY happened (via `onCommit`) -- so a throw before `dispatch()` is
// ever called means no commit happened, `broadcastLocal` never runs for it, and the next
// GENUINE commit is the first thing to consume whatever `state.current` holds. Build-then-stage
// is what keeps that consumption honest: the door is only ever staged once the builder has
// already proven it will not throw.
//
// This is now STRUCTURAL, not a convention repeated (and re-riskable) at six call sites:
// `dispatchWithDoor` below is the ONE place the build-then-stage order is written, and all six
// call sites in seam-demo.ts go through it rather than staging `state.current` by hand. A
// future call site that wants a seventh verb calls `dispatchWithDoor(editor, doorState, DOOR,
// build)` and gets the safe order for free -- there is no second way to spell it that could
// regress back to stage-then-build. (Before this refactor, that regression was one misplaced
// line at ANY of six sites; this file's own test imports and drives this exact function, so a
// reordering inside it is exactly what the "ordering" test below would catch.)
import type { Op, Transaction } from "@zettel/model";
import type { CommitOrigin } from "@zettel/view-dom";

// The nine doors, named once. seam-demo.ts's six `dispatch(...)` call sites and its three
// native-commit fallbacks (edit/undo/redo) all reference these constants rather than retyping
// the literal string at each site -- the point being that "flatten all doors to one value"
// (the mutation check this file's own test runs) has exactly ONE place to mutate, and the test
// file's own assertions read the SAME constants seam-demo.ts does. A test that hardcoded its
// own copy of these strings would stay green if seam-demo.ts's copies were flattened or
// swapped -- it would be asserting against itself, not against the shipped source.
export const SEAM_DEMO_DOORS = {
  edit: "editor/seam-demo/edit",
  undo: "editor/seam-demo/undo",
  redo: "editor/seam-demo/redo",
  reply: "editor/seam-demo/reply",
  resolve: "editor/seam-demo/resolve",
  retractThread: "editor/seam-demo/retractThread",
  retractReply: "editor/seam-demo/retractReply",
  react: "editor/seam-demo/react",
  comment: "editor/seam-demo/comment",
} as const;

// The fallback door for a commit with nothing staged: "edit"/"undo"/"redo" map to their own
// door (the finest fact `CommitOrigin` gives for a native commit); "dispatch" mapping here
// would mean a `dispatch(...)` call site forgot to stage a door before calling `dispatch` --
// should never happen (all six do), so it falls back to the generic edit door rather than
// inventing a tenth, structurally-unreachable-in-practice door for a bug class ordering itself
// doesn't prevent.
export const nativeDoorFor = (origin: CommitOrigin): string =>
  origin === "undo" ? SEAM_DEMO_DOORS.undo
    : origin === "redo" ? SEAM_DEMO_DOORS.redo
      : SEAM_DEMO_DOORS.edit;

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

/** The minimal shape `dispatchWithDoor` needs from an editor -- `@zettel/editor`'s `Editor` and
 *  view-dom's `MountHandle` both satisfy it structurally. */
export interface DispatchLike {
  dispatch(op: Op | readonly Op[]): void;
}

/** THE build-then-stage choke point (see the ORDERING RULE above). Runs `build()` first --
 *  letting it throw all the way out, untouched, before `state.current` is ever written -- and
 *  only stages the door and calls `dispatch` once `build()` has proven it will not throw. Every
 *  one of seam-demo.ts's six write call sites goes through this instead of hand-staging
 *  `doorState.current`, so there is exactly one place the safe order is spelled. */
export const dispatchWithDoor = (
  editor: DispatchLike,
  state: DoorState,
  door: string,
  build: () => Op | readonly Op[],
): void => {
  const ops = build();
  state.current = door;
  editor.dispatch(ops);
};
