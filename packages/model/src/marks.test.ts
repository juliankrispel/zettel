import { expect, test } from "vitest";
import { pid } from "./ids.js";
import { text, doc } from "./fixtures.js";
import { applyOp, spliceAt } from "./ops.js";
import { attributesAt } from "./marks.js";
import { addMark, removeMark } from "@zettel/test-islands/bound";

const base = doc(text(pid("base", 0), "abcd")); // offsets 0..3

test("addMark makes attributesAt report the value over its span", () => {
  const d = applyOp(base, addMark(base, 1, 3, "bold", pid("a", 0), true));
  expect(attributesAt(d, 0)).toEqual({});          // before span
  expect(attributesAt(d, 1)).toEqual({ bold: true }); // in [1,3)
  expect(attributesAt(d, 2)).toEqual({ bold: true });
  expect(attributesAt(d, 3)).toEqual({});          // end exclusive
});

test("a later removeMark overrides an earlier addMark (LWW by op id)", () => {
  let d = applyOp(base, addMark(base, 0, 4, "bold", pid("a", 0), true));
  d = applyOp(d, removeMark(d, 0, 4, "bold", pid("a", 1))); // a:1 > a:0
  expect(attributesAt(d, 2)).toEqual({});
});

test("an earlier op never overrides a later one regardless of apply order", () => {
  let d = applyOp(base, removeMark(base, 0, 4, "bold", pid("a", 5)));
  d = applyOp(d, addMark(d, 0, 4, "bold", pid("a", 1), true)); // a:1 < a:5 -> remove still wins
  expect(attributesAt(d, 2)).toEqual({});
});

test("valued marks carry their value", () => {
  const d = applyOp(base, addMark(base, 0, 2, "link", pid("a", 0), "http://x"));
  expect(attributesAt(d, 1)).toEqual({ link: "http://x" });
});

test("code is non-expanding at its right edge, so typing after inline code exits it", () => {
  let d = applyOp(base, addMark(base, 1, 3, "code", pid("a", 0), true));
  d = applyOp(d, spliceAt(d, 3, 0, [text(pid("user", 4), "X")]));
  expect(attributesAt(d, 1)).toEqual({ code: true });
  expect(attributesAt(d, 2)).toEqual({ code: true });
  expect(attributesAt(d, 3)).toEqual({});
});

import { turnInto, indent, blockTypeAt, parentAt } from "./marks.js";
import { schemaOf } from "@zettel/editor";
import { kit } from "@zettel/kit";
import { marker } from "./fixtures.js";
import { offsetOf } from "./doc.js";

const defaultSchema = schemaOf(kit);

test("turnInto overrides a marker's block type via a mark", () => {
  const d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "hi"));
  const d2 = applyOp(d, turnInto(d, pid("a", 0), "heading", pid("a", 3)));
  expect(blockTypeAt(d2, offsetOf(d2, pid("a", 0))!)).toBe("heading");
});

test("indent sets a marker's parent via a mark; 'root' clears it", () => {
  const d = doc(marker(pid("a", 0), "list-item"), marker(pid("a", 1), "list-item"));
  const withParent = applyOp(d, indent(d, pid("a", 1), pid("a", 0), pid("a", 3)));
  expect(parentAt(withParent, offsetOf(withParent, pid("a", 1))!)).toEqual(pid("a", 0));
  const rooted = applyOp(withParent, indent(withParent, pid("a", 1), "root", pid("a", 4)));
  expect(parentAt(rooted, offsetOf(rooted, pid("a", 1))!)).toBe("root");
});

test("concurrent turnInto resolves last-writer-wins", () => {
  const base = doc(marker(pid("a", 0), "paragraph"));
  const t1 = applyOp(base, turnInto(base, pid("a", 0), "heading", pid("a", 5)));
  const t2 = applyOp(t1, turnInto(t1, pid("a", 0), "quote", pid("a", 2))); // lower id -> heading (a:5) still wins
  expect(blockTypeAt(t2, offsetOf(t2, pid("a", 0))!)).toBe("heading");
});

// ── ONE RESOLUTION PER DOC, NOT ONE PER CALL ───────────────────────────────────────────────────
//
// `attributesAt` used to re-resolve EVERY mark in the document on every call, and its callers ask
// it once per block. A per-block reader was the one that hurt: on a
// real 157-block record carrying 209 marks, that came to ~65,600 `resolveAnchor` calls -- 72ms of
// a 120ms keystroke. Two nested loops with the position lookup on
// the inside, so the cost is O(blocks x marks) and a document degrades as it gains comments.
//
// The resolution is LOOP-INVARIANT: within one pass `doc` never changes, so all 157 calls resolve
// the same marks to the same offsets.
//
// THIS GATE COUNTS, IT DOES NOT TIME. A duration gate on a hot path is a flake generator and tells
// you nothing about why; the count is the defect stated directly. `offsetOf` is the store call
// every `resolveAnchor` bottoms out in (doc.ts: `offsetOf = (doc, id) => doc.store.offsetOf(id)`),
// so counting it counts the work.
test("resolving a doc's marks happens once for the doc, not once per offset asked about", () => {
  let d = applyOp(base, addMark(base, 0, 4, "bold", pid("a", 0), true));
  d = applyOp(d, addMark(d, 1, 3, "italic", pid("a", 1), true));

  // A SHALLOW COPY, NOT A PROXY. The store is frozen and `offsetOf` is a read-only own property,
  // so a proxy's `get` trap is forbidden from returning anything but the real function.
  let lookups = 0;
  const real = d.store.offsetOf.bind(d.store);
  const counting = {
    ...d,
    store: { ...d.store, offsetOf: (id: Parameters<typeof real>[0]) => { lookups += 1; return real(id); } },
  } as typeof d;

  // The SAME doc object throughout -- a fresh wrapper each time would be a different doc, and
  // asking a different doc is exactly when re-resolution is correct.
  expect(attributesAt(counting, 0)).toEqual({ bold: true });
  expect(attributesAt(counting, 1)).toEqual({ bold: true, italic: true });
  expect(attributesAt(counting, 2)).toEqual({ bold: true, italic: true });
  expect(attributesAt(counting, 3)).toEqual({ bold: true });
  const afterFour = lookups;

  // Two marks, two anchors each. Anything above this means a later call re-resolved what the
  // first already knew; four calls x two marks x two anchors = 16 is the shape of the defect.
  expect(afterFour, "four questions about one unchanged doc must not resolve its marks four times")
    .toBeLessThanOrEqual(4);

  // And asking again costs nothing at all.
  attributesAt(counting, 2);
  expect(lookups, "a fifth question about the same doc must resolve nothing new").toBe(afterFour);
});

test("suggest-insert and suggest-delete are registered non-expanding (spec §3.1)", () => {
  // A proposal names a span; a human typing at its edge must not grow it. Same reason
  // `in-reply-to` is pinned: the expanding default would let a mark over an empty span swallow
  // whatever is typed next.
  expect(defaultSchema.markBias("suggest-insert")).toEqual({ startBias: "before", endBias: "after" });
  expect(defaultSchema.markBias("suggest-delete")).toEqual({ startBias: "before", endBias: "after" });
  expect(defaultSchema.markBias("some-unknown-mark")).toEqual({ startBias: "after", endBias: "before" }); // control
});

test("a doc that has actually changed is resolved afresh, not answered from the old one", () => {
  const d1 = applyOp(base, addMark(base, 0, 2, "bold", pid("a", 0), true));
  expect(attributesAt(d1, 3)).toEqual({});
  // Same store lineage, new mark log: the memo must not answer this from d1's resolution.
  const d2 = applyOp(d1, addMark(d1, 2, 4, "bold", pid("a", 1), true));
  expect(attributesAt(d2, 3), "a new mark must be visible immediately").toEqual({ bold: true });
});
