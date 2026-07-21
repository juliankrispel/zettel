import type { StaticRangeLike } from "./range.js";

// The valve between the browser's beforeinput event and targetRangeToModel:
// decides which DOM-reported range (if any) is authoritative for this edit.
//
// - Exactly one target range (the common case: every browser that implements
//   getTargetRanges() reports one for a plain keystroke or selection edit) ->
//   use it directly, "target".
// - More than one (a multi-range Selection, e.g. Firefox column/box select) ->
//   v1 takes the first range and counts it separately ("multi-first") rather
//   than silently dropping the rest; a later slice can revisit merging them.
// - Zero (getTargetRanges() unimplemented -- jsdom, and some older browsers --
//   or the browser genuinely reports none for this event type) -> fall back
//   to the live Selection, counted as "fallback". The selection itself may be
//   null (no selection at all), which the caller must treat as a no-op.
export const chooseRange = (
  targetRanges: readonly StaticRangeLike[],
  selection: StaticRangeLike | null,
): { range: StaticRangeLike | null; source: "target" | "fallback" | "multi-first" } => {
  if (targetRanges.length === 1) return { range: targetRanges[0]!, source: "target" };
  if (targetRanges.length > 1) return { range: targetRanges[0]!, source: "multi-first" }; // v1: first, COUNTED
  return { range: selection, source: "fallback" }; // empty -> getSelection fallback (may be null)
};
