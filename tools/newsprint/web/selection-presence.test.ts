import { test, expect } from "vitest";
import { apply, doc, marker, materialize, pid, spliceAt, text, tx } from "@zettel/model";
import { parseRemoteSelections, remoteSelectionDecorations, selectionFrame } from "./selection-presence.ts";

// " hello": marker at 0, "hello" at 1..5.
const sampleDoc = doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "hello"));
const charAt = (offset: number) => pid("julian", offset); // ids here are laid out to match offsets

test("parseRemoteSelections quarantines malformed frames and keeps well-formed anchors", () => {
  expect(parseRemoteSelections([
    { seat: "cc/a", from: { ref: charAt(2), bias: "before" }, to: { ref: charAt(4), bias: "after" }, since: 10 },
    { seat: "cc/b", from: { ref: charAt(2), bias: "sideways" }, to: { ref: charAt(4), bias: "after" }, since: 10 },
    { seat: "cc/c", from: 2, to: 5, since: 10 }, // the old offset wire: not repairable, so refused
    { seat: "cc/d", from: { ref: { agent: "x" }, bias: "before" }, to: { ref: charAt(4), bias: "after" }, since: 10 },
    { seat: "", from: { ref: "doc-start", bias: "before" }, to: { ref: "doc-end", bias: "after" }, since: 10 },
    null,
  ])).toEqual([
    { seat: "cc/a", from: { ref: charAt(2), bias: "before" }, to: { ref: charAt(4), bias: "after" }, since: 10 },
  ]);
});

test("document edges survive the wire", () => {
  expect(parseRemoteSelections([
    { seat: "cc/a", from: { ref: "doc-start", bias: "before" }, to: { ref: "doc-end", bias: "after" }, since: 1 },
  ])).toHaveLength(1);
});

test("selectionFrame names a range by its first and last SELECTED characters", () => {
  // offsets 2..5 = "ell"
  expect(selectionFrame(sampleDoc, 2, 5)).toEqual({
    from: { ref: charAt(2), bias: "before" },
    to: { ref: charAt(4), bias: "after" },
  });
});

test("selectionFrame names a caret by the character it sits before", () => {
  expect(selectionFrame(sampleDoc, 3, 3)).toEqual({
    from: { ref: charAt(3), bias: "before" },
    to: { ref: charAt(3), bias: "before" },
  });
});

test("a named range resolves to the same offsets it was taken at", () => {
  const frame = selectionFrame(sampleDoc, 2, 5);
  expect(remoteSelectionDecorations(sampleDoc, [{ seat: "cc/a", ...frame, since: 1 }], "julian"))
    .toEqual([{ from: 2, to: 5, className: "remote-selection" }]);
});

// The bias choice, made checkable rather than merely explained. `to` names the LAST SELECTED
// character (bias "after"), so text typed at either edge of a peer's selection falls outside it.
// Name the boundary instead (bias "before" on the high end, which resolves identically in a
// converged document and is therefore invisible to every other test here) and this one goes red:
// the highlight swallows the newly typed character, painting a peer as having selected something
// it never saw. That is the ghost in miniature.
test("text typed at either edge of a peer's selection stays outside it", () => {
  const frame = selectionFrame(sampleDoc, 2, 5); // "ell" of " hello"
  const grown = apply(sampleDoc, tx({ origin: "julian", agent: "julian" },
    spliceAt(sampleDoc, 5, 0, [text(pid("julian", 500), "X")])));
  const wider = apply(grown, tx({ origin: "julian", agent: "julian" },
    spliceAt(grown, 2, 0, [text(pid("julian", 600), "Y")])));
  expect(remoteSelectionDecorations(wider, [{ seat: "cc/a", ...frame, since: 1 }], "julian"))
    .toEqual([{ from: 3, to: 6, className: "remote-selection" }]);
  expect(materialize(wider).slice(3, 6), "exactly the three characters the peer selected").toBe("ell");
});

test("remoteSelectionDecorations filters this seat's own frame", () => {
  const frame = selectionFrame(sampleDoc, 1, 4);
  expect(remoteSelectionDecorations(sampleDoc, [{ seat: "julian", ...frame, since: 1 }], "julian")).toEqual([]);
});

test("a collapsed remote caret decorates the character it precedes", () => {
  const frame = selectionFrame(sampleDoc, 3, 3);
  expect(remoteSelectionDecorations(sampleDoc, [{ seat: "cc/a", ...frame, since: 1 }], "julian"))
    .toEqual([{ from: 3, to: 4, className: "remote-selection remote-caret" }]);
});

// The clairvoyance gate at unit scale: a name this document has never seen buys NO decoration.
// The old wire's failure mode was the opposite -- an out-of-range integer clamped to the end of
// the reader's document, so a peer editing a doc you had not yet folded parked its cursor on your
// last character and looked, to you, like a peer sitting somewhere it had never been.
test("a name this doc has never seen paints nothing -- it does not clamp to the end", () => {
  const unseen = { seat: "cc/a", from: { ref: pid("cc/a", 99), bias: "before" as const }, to: { ref: pid("cc/a", 99), bias: "before" as const }, since: 1 };
  expect(remoteSelectionDecorations(sampleDoc, [unseen], "julian")).toEqual([]);
});

test("a mixed frame -- one endpoint seen, one not -- paints nothing rather than half a selection", () => {
  const half = {
    seat: "cc/a",
    from: { ref: charAt(2), bias: "before" as const },
    to: { ref: pid("cc/a", 99), bias: "after" as const },
    since: 1,
  };
  expect(remoteSelectionDecorations(sampleDoc, [half], "julian")).toEqual([]);
});

// A tombstone is not an unseen id: the reader HAS the character, it is simply dead. That
// distinction is the difference between "the sender is ahead of my screen" (paint nothing) and
// "the text the sender named is gone from mine" (paint the collapse point, which is where the
// sender's caret actually sits).
test("a selection whose characters were all deleted collapses to a caret at the collapse point", () => {
  const frame = selectionFrame(sampleDoc, 2, 5);
  const after = apply(sampleDoc, tx({ origin: "julian", agent: "julian" },
    spliceAt(sampleDoc, 2, 3, undefined, undefined, undefined, pid("julian", 900))));
  const decos = remoteSelectionDecorations(after, [{ seat: "cc/a", ...frame, since: 1 }], "julian");
  expect(decos).toEqual([{ from: 2, to: 3, className: "remote-selection remote-caret" }]);
});

test("an empty document paints no caret at all", () => {
  const empty = doc();
  const frame = { ref: "doc-start", bias: "before" } as const;
  expect(remoteSelectionDecorations(empty, [{ seat: "cc/a", from: frame, to: frame, since: 1 }], "julian")).toEqual([]);
});
