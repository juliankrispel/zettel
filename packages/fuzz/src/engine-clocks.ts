// The clocked re-runs of the undo fuzz (clocked-*.test.ts) replace `@zettel/model` with this:
// the real module, except that every transaction built with `tx` and every `undo`/`redo` is
// stamped the way an editor engine stamps them, each at one above everything stamped before it.
// The original suites run clockless and stay as they are; a clocked re-run imports the original
// file under `vi.mock("@zettel/model", ...)`, so the same properties and run counts execute with
// every register decided by clock first.
import type * as Model from "@zettel/model";

type M = typeof Model;

export const withEngineClocks = (real: M): M => {
  let last = 0;
  const next = (d?: Model.Doc): number => {
    last = Math.max(last, d === undefined ? 0 : real.highClock(d)) + 1;
    return last;
  };
  return {
    ...real,
    tx: (meta, ...ops) => real.tx({ ...meta, clock: next() }, ...ops),
    undo: (h, d, alloc, _clock, schema) => real.undo(h, d, alloc, next(d), schema),
    redo: (h, d, alloc, _clock, schema) => real.redo(h, d, alloc, next(d), schema),
  };
};
