import type { PositionId, AgentId, Allocator } from "./ids.js";
import { createAllocator } from "./ids.js";
import type { Doc } from "./doc.js";
import type { MarkOp, MarkOpId } from "./marks.js";
import { attributesAt, addMark, removeMark } from "./marks.js";
import { resolveAnchor } from "./anchor.js";
import type { MarkChange } from "./ops.js";

const sameMarkValue = (a: unknown, b: unknown): boolean =>
  a === b || (a === undefined && b === undefined);

// A default allocator that guarantees same-agent LWW dominance: starts one past the
// agent's highest mark-op counter in `before`, so every counter-op the undo emits
// outranks the op(s) it neutralizes (pidCompare is agent-first, counter-second).
//
// CAVEAT (found while testing this file, not yet fixed): this scan only sees `before`,
// which by definition excludes the very op(s) being undone. In the common case — undoing
// the agent's own MOST RECENT mark op, counters allocated sequentially with no gaps — the
// scanned max is exactly (target op's counter - 1), so this produces a counter-op whose id
// is EXACTLY EQUAL to the id of the op it's supposed to outrank. Equal ids don't win ties in
// `attributesAt` (`pidCompare(...) > 0` is required, not `>= 0`; the first-seen op in
// `doc.markOps` — the original — keeps winning), so the undo silently no-ops. Repro: agent
// "a" adds bold [0,2) as op #0, then bold [1,4) as op #1 (the op to undo); calling
// `invert(t, before)` with NO explicit allocator (so it falls back to this function) leaves
// offset 2 still bold after the "undo". Any caller relying on this default for the
// single-most-recent-op case needs to seed past the target op's own counter too, e.g.
// `Math.max(scannedMax, markOp.id.counter) + 1` — this implementation does not.
export const undoAllocator = (before: Doc, agent: AgentId): Allocator => {
  let max = -1;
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
  const a = alloc ?? undoAllocator(before, markOp.id.agent);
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
