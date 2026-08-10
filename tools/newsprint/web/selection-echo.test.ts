// @vitest-environment jsdom
// Defect B, half one: this seat's OWN caret movement causes a re-render of the document.
// selectionchange -> 80ms debounced POST -> the butler broadcasts to ALL clients
// (server.ts:534, `for (const c of clients)`, no exclusion of the poster) -> this tab receives
// its own echo -> main.ts filters its own seat out of remoteSelections and then calls
// editor.refresh() ANYWAY. For a solo session that is a full reconcile per caret move.
//
// Wire format note: `parseAnchor` (selection-presence.ts) only accepts `ref` as the literal
// strings "doc-start"/"doc-end" OR an object `{ agent, counter }` (packages/model/src/ids.ts's
// `PositionId`) -- never a colon-joined string. A frame with the wrong shape is silently
// DROPPED by `parseRemoteSelections`, which would let these tests pass vacuously by comparing
// two empty arrays. Every test below asserts `.length` on the parsed roster BEFORE comparing,
// so a shape regression here fails loudly instead of passing for the wrong reason.
import { test, expect } from "vitest";
import { parseRemoteSelections, sameSelectionFrames } from "./selection-presence.ts";

const frame = (seat: string, counter: number) => ({
  seat,
  from: { ref: { agent: "julian", counter }, bias: "before" },
  to: { ref: { agent: "julian", counter }, bias: "before" },
  since: 1,
});

test("two identical filtered rosters compare equal", () => {
  const a = parseRemoteSelections([frame("peer", 3)]);
  const b = parseRemoteSelections([frame("peer", 3)]);
  expect(a.length).toBe(1);
  expect(b.length).toBe(1);
  expect(sameSelectionFrames(a, b)).toBe(true);
});

test("a peer moving compares unequal", () => {
  const a = parseRemoteSelections([frame("peer", 3)]);
  const b = parseRemoteSelections([frame("peer", 9)]);
  expect(a.length).toBe(1);
  expect(b.length).toBe(1);
  expect(sameSelectionFrames(a, b)).toBe(false);
});

test("an empty roster equals an empty roster -- the SOLO case, where every echo is our own", () => {
  const a = parseRemoteSelections([]);
  const b = parseRemoteSelections([]);
  expect(a.length).toBe(0);
  expect(b.length).toBe(0);
  expect(sameSelectionFrames(a, b)).toBe(true);
});
