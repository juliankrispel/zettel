import { test, expect } from "vitest";
import { doc, marker, pid, text } from "@zettel/model";
import { parseRemoteSelections, remoteSelectionDecorations } from "./selection-presence.ts";

const sampleDoc = doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "hello"));

test("parseRemoteSelections quarantines malformed frames and normalizes ranges", () => {
  expect(parseRemoteSelections([
    { seat: "cc/a", from: 5.8, to: 2.2, since: 10 },
    { seat: "cc/b", from: "bad", to: 2, since: 10 },
    null,
  ])).toEqual([{ seat: "cc/a", from: 2, to: 5, since: 10 }]);
});

test("remoteSelectionDecorations filters self and clamps remote ranges", () => {
  expect(remoteSelectionDecorations(sampleDoc, [
    { seat: "julian", from: 1, to: 4, since: 1 },
    { seat: "cc/a", from: 2, to: 99, since: 2 },
  ], "julian")).toEqual([
    { from: 2, to: 6, className: "remote-selection" },
  ]);
});

test("a collapsed remote caret decorates the nearest visible position", () => {
  expect(remoteSelectionDecorations(sampleDoc, [
    { seat: "cc/a", from: 3, to: 3, since: 1 },
  ], "julian")).toEqual([
    { from: 3, to: 4, className: "remote-selection remote-caret" },
  ]);
});
