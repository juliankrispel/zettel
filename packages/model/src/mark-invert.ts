import type { PositionId, Allocator } from "./ids.js";
import { createAllocator } from "./ids.js";
import type { Doc } from "./doc.js";
import type { MarkOp, MarkOpId } from "./marks.js";
import { attributesAt, addMark, removeMark } from "./marks.js";
import { resolveAnchor } from "./anchor.js";
import type { MarkChange } from "./ops.js";

const sameMarkValue = (a: unknown, b: unknown): boolean =>
  a === b || (a === undefined && b === undefined);

// A default allocator that guarantees same-agent LWW dominance: starts past BOTH the
// agent's highest mark-op counter seen in `before` AND the counter of the op being undone
// (`markOp` itself), so every counter-op the undo emits strictly outranks the op(s) it
// neutralizes (pidCompare is agent-first, counter-second, and `attributesAt` requires a
// strict `> 0` to win a tie — equal ids do NOT win).
//
// `before` is the state BEFORE `markOp` was applied, so `markOp`'s own id is by definition
// absent from `before.markOps`. Scanning `before` alone is therefore not enough: undoing the
// agent's own MOST RECENT mark op with sequentially-allocated (no-gap) counters would scan a
// max of exactly (markOp.counter - 1), producing a counter-op id EQUAL to markOp's id — a
// losing tie, not a win. Passing `markOp` in and seeding
// `Math.max(scannedMax, markOp.id.counter) + 1` closes that gap for both the common
// undo-the-latest-op case and any case where `before` happens to contain a higher counter.
//
// `History.undo`/`redo` no longer rely on this: they pass an explicit shared session
// `Allocator` (the unified id clock) into `invert`/`invertMarkOp`, which dominates by
// construction. This remains only as the default fallback below for direct,
// allocator-less `invertMarkOp`/`invert` calls (e.g. `mark-invert.test.ts`).
export const undoAllocator = (before: Doc, markOp: MarkOp): Allocator => {
  const agent = markOp.id.agent;
  let max = markOp.id.counter;
  for (const op of before.markOps) if (op.id.agent === agent && op.id.counter > max) max = op.id.counter;
  return createAllocator(agent, max + 1);
};

// Invert ONE mark op against `before` (the state BEFORE the op was applied). Emits
// fresh-id counter-ops restoring `before`'s value for the op's single key over each
// maximal sub-segment the op ACTUALLY changed (before-value !== op-produced-value).
// Append-only; never mutates markOps. Boundary expansion is restored because addMark/
// removeMark rebuild anchors on `before` with the type's own bias config.
export const invertMarkOp = (markOp: MarkOp, before: Doc, alloc?: Allocator): MarkChange[] => {
  const type = markOp.type;
  const s = resolveAnchor(before, markOp.start);
  const e = resolveAnchor(before, markOp.end);
  if (e <= s) return [];
  const opValue = markOp.action === "add" ? (markOp.value ?? true) : undefined;
  const a = alloc ?? undoAllocator(before, markOp);
  const valAt = (o: number): unknown => attributesAt(before, o)[type];
  const out: MarkChange[] = [];
  let segStart = s;
  let segVal = valAt(s);
  const flush = (segEnd: number, v: unknown): void => {
    if (segEnd <= segStart || sameMarkValue(v, opValue)) return; // skip unchanged sub-ranges
    const id: MarkOpId = a.alloc(1)[0]!;
    out.push(v === undefined
      ? removeMark(before, segStart, segEnd, type, id)
      : addMark(before, segStart, segEnd, type, id, v));
  };
  for (let o = s + 1; o < e; o++) {
    const v = valAt(o);
    if (!sameMarkValue(v, segVal)) { flush(o, segVal); segStart = o; segVal = v; }
  }
  flush(e, segVal);
  return out;
};
