import type { Span } from "./blocks.js";

// The canonical order for a block's `spans` array — defined ONCE, here, so `parse`, `serialize`,
// and any other producer of `Span[]` (Task 4's `fromDoc` included) agree on a single spelling
// for how overlapping/nested spans are laid out in the array. Without this, two structurally-
// identical nestings (e.g. bold wrapping a link vs. a link wrapping bold, when both happen to
// share the exact same [from,to) range) could each be represented by either producer in either
// array order, and `parse(serialize(b)) === b` would fail on ARRAY ORDER alone even when the
// rendered markdown is byte-correct (found in fix round 1, review Important 6).
//
// Primary key: `from` ascending (left-to-right, matching scan order). Secondary key: `to`
// descending (a WIDER span — one that starts at the same offset but reaches further — is the
// OUTER one in any real nesting, so it sorts first). For a genuine tie (identical [from,to), e.g.
// `***a***`'s simultaneous bold+italic, or two separately-nested delimiter pairs that both
// happen to wrap their entire inner content) there is no scan-order signal left to break the
// tie correctly in general — so canonicalizeSpans is a STABLE sort, and callers are responsible
// for constructing ties in the order they actually mean (outer-before-inner): `parse.ts` does
// this by pushing an outer span before merging in its recursively-parsed inner spans, which
// canonicalizeSpans then leaves untouched.
export const compareSpans = (a: Span, b: Span): number => a.from - b.from || b.to - a.to;

// Returns a NEW array in canonical order; never mutates the input. Safe (and a no-op) to call
// on an already-canonical array — `parse.ts` always applies it before returning, and any other
// producer of a block's `Inline.spans` (Task 4's `fromDoc`) should too, for the same reason.
export const canonicalizeSpans = (spans: readonly Span[]): Span[] => spans.slice().sort(compareSpans);
