// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { probe } from "./testing.js";
import { doc, marker, text, pid, materialize, positionCount, docAtPath, type Doc } from "@zettel/model";
import { project } from "@zettel/test-islands/bound";
import { tableIsland, cellKey, figureIsland, table, figure, testSchema } from "@zettel/test-islands";
import { render, islandRegions } from "./render.js";
import { mount, type MountHandle } from "./mount.js";
import { kit } from "@zettel/kit";

// Two island types in one document. `table` and `figure` are both listed in `islands`; THIS file
// proves they COEXIST in one
// document/mount without cross-capture -- a scenario no earlier gate exercised (table.test
// only ever mounts a table, figure.test only ever mounts a figure) -- plus a
// characterization of the nested (figure-in-a-cell) shape the cross-capture filter
// protects against.

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});

afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

// Places a collapsed DOM Selection at `charOffset` inside `host`'s first descendant <p>'s
// text node. Mirrors mount.table.test.ts's selectInCell / figure.test.ts's inline range
// construction -- both islands render their editable slot interior as a <p> holding a
// single text node.
const selectInHost = (host: HTMLElement, charOffset: number): void => {
  const p = host.querySelector("p");
  if (!p) throw new Error("expected a <p> inside the host");
  const tn = p.firstChild;
  if (!tn || tn.nodeType !== Node.TEXT_NODE) throw new Error("expected a text node inside the host's <p>");
  const range = document.createRange();
  range.setStart(tn, charOffset);
  range.collapse(true);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection");
  sel.removeAllRanges();
  sel.addRange(range);
};

const fireInsertTextOn = (host: HTMLElement, data: string): void => {
  host.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true, bubbles: true }));
};

// ============================================================================
// TEST 1 -- SIBLING TYPES: a table AND a figure as sibling
// blocks in ONE doc/mount, distinct ids/peers, both interiors editable, no
// cross-capture between the two bindings.
// ============================================================================

const TABLE_ID = pid("tbl", 0);
const ROW0 = pid("row", 0);
const COL0 = pid("col", 0);
const FIGURE_ID = pid("fig", 0);

const tableZid = `${TABLE_ID.peer}:${TABLE_ID.counter}`; // "tbl:0"
const figureZid = `${FIGURE_ID.peer}:${FIGURE_ID.counter}`; // "fig:0"
const cellSlotId = cellKey(ROW0, COL0); // "row:0|col:0"

// A doc with THREE top-level blocks, each needing its own marker per the render rules (an
// island renders inline within its block, so it needs its own paragraph marker to stay out
// of any surrounding text run): an outer "OUT" text line, a 1x1 table (cell holds "CELL"),
// and a figure (caption holds "CAP"). Distinct id-peers ("tbl"/"row"/"col" vs "fig"/"mm"/
// "mx"/"cm"/"cx" vs "p"/"o") so nothing collides.
const siblingDoc = (): Doc => {
  const cellDoc = doc(marker(pid("cm", 0), "paragraph"), text(pid("cx", 0), "CELL"));
  const t = tableIsland(TABLE_ID, [ROW0], [COL0], { [cellSlotId]: cellDoc });
  const mediaDoc = doc(marker(pid("mm", 0), "paragraph"), text(pid("mx", 0), "IMG"));
  const captionDoc = doc(marker(pid("capm", 0), "paragraph"), text(pid("capx", 0), "CAP"));
  const f = figureIsland(FIGURE_ID, mediaDoc, captionDoc);
  return doc(
    marker(pid("p", 0), "paragraph"), text(pid("o", 0), "OUT"),
    marker(pid("p", 1), "paragraph"), t,
    marker(pid("p", 2), "paragraph"), f,
  );
};

test("sibling table + figure through ONE mount: both interiors editable, correct per-slot routing, no cross-capture, escapes()===0", () => {
  handle = mount(root, siblingDoc(), { views: [...kit.views, table, figure], schema: testSchema });

  const td = root.querySelector<HTMLElement>(`[data-z-slot="${tableZid}|${cellSlotId}"]`)!;
  const cap = root.querySelector<HTMLElement>(`figcaption[data-z-slot="${figureZid}|caption"]`)!;
  expect(td).toBeTruthy();
  expect(cap).toBeTruthy();
  expect(td.textContent).toBe("CELL");
  expect(cap.textContent).toBe("CAP");

  const topBefore = positionCount(handle.getDoc());
  const cellPath = [{ islandId: TABLE_ID, slotId: cellSlotId }] as const;
  const captionPath = [{ islandId: FIGURE_ID, slotId: "caption" }] as const;

  const capTextBeforeCellEdit = materialize(docAtPath(handle.getDoc(), captionPath));

  // --- edit the table CELL host ---
  selectInHost(td, 4); // caret after "CELL"
  fireInsertTextOn(td, "Z");

  expect(td.textContent).toBe("CELLZ");
  expect(materialize(docAtPath(handle.getDoc(), cellPath))).toContain("CELLZ");

  // NO cross-capture: the figure's caption slot is byte-identical across the cell edit.
  expect(materialize(docAtPath(handle.getDoc(), captionPath))).toBe(capTextBeforeCellEdit);
  // and the figcaption's rendered content is untouched too.
  expect(cap.textContent).toBe("CAP");

  const cellTextAfterCellEdit = materialize(docAtPath(handle.getDoc(), cellPath));

  // --- edit the figure CAPTION host ---
  selectInHost(cap, 3); // caret after "CAP"
  fireInsertTextOn(cap, "Q");

  expect(cap.textContent).toBe("CAPQ");
  expect(materialize(docAtPath(handle.getDoc(), captionPath))).toContain("CAPQ");

  // NO cross-capture: the table cell's slot is byte-identical across the caption edit.
  expect(materialize(docAtPath(handle.getDoc(), cellPath))).toBe(cellTextAfterCellEdit);
  expect(td.textContent).toBe("CELLZ");

  // the top-level offset space still counts BOTH islands as one opaque position each --
  // neither's interior editing perturbed the outer doc's position count.
  expect(positionCount(handle.getDoc())).toBe(topBefore);

  // no browser mutation slipped past preventDefault on either host.
  expect(probe(handle).escapes()).toBe(0);
});

// ============================================================================
// TEST 2 -- NESTED CROSS-CAPTURE CHARACTERIZATION: a figure nested inside a
// table cell's slot doc. Proves the table's element does not declare the nested
// figcaption as one of its regions (no cross-capture), and documents that the
// nested figure's caption is NOT bound as a mount-level editing host this
// slice (ensureCells walks TOP-LEVEL island runs only -- a deferred nested-binding
// limitation).
// ============================================================================

const NTABLE_ID = pid("ntbl", 0);
const NROW0 = pid("nrow", 0);
const NCOL0 = pid("ncol", 0);
const NFIGURE_ID = pid("nfig", 0);

const nTableZid = `${NTABLE_ID.peer}:${NTABLE_ID.counter}`;
const nCellSlotId = cellKey(NROW0, NCOL0);

// A 1x1 table whose ONE cell's slot doc CONTAINS a figure island (nested figure-in-a-cell).
const nestedDoc = (): Doc => {
  const mediaDoc = doc(marker(pid("nmm", 0), "paragraph"), text(pid("nmx", 0), "IMG"));
  const captionDoc = doc(marker(pid("ncapm", 0), "paragraph"), text(pid("ncapx", 0), "CAP"));
  const f = figureIsland(NFIGURE_ID, mediaDoc, captionDoc);
  const cellDoc = doc(marker(pid("ncm", 0), "paragraph"), f); // figure needs its own marker in the cell
  const t = tableIsland(NTABLE_ID, [NROW0], [NCOL0], { [nCellSlotId]: cellDoc });
  return doc(marker(pid("np", 0), "paragraph"), t);
};

test("nested figure-in-a-cell: the table's element declares only its own cell; the nested figcaption is the figure's region, not the table's", () => {
  const d = nestedDoc();
  const { root: out } = render(project(d), { views: [...kit.views, table, figure] });

  const tableEl = out.querySelector<HTMLElement>(`[data-z-island="${nTableZid}"]`)!;
  expect(tableEl).toBeTruthy();

  // NON-VACUITY: the rendered table holds TWO editable regions -- its own <td> and the nested
  // figure's <figcaption> -- so "only its own cell" is a real distinction.
  const rawHosts = tableEl.querySelectorAll<HTMLElement>("[data-z-slot]");
  expect(rawHosts.length).toBe(2);
  const rawFigcaption = [...rawHosts].find((el) => el.tagName === "FIGCAPTION")!;
  expect(rawFigcaption).toBeTruthy();
  expect(rawFigcaption.getAttribute("data-z-slot")).toBe(`${NFIGURE_ID.peer}:${NFIGURE_ID.counter}|caption`);

  const regions = islandRegions(tableEl);
  expect(regions.length).toBe(1);
  expect(regions[0]!.slotId).toBe(nCellSlotId);
  expect(regions[0]!.host.tagName).toBe("TD");
  expect(regions[0]!.host.getAttribute("data-z-slot")).toBe(`${nTableZid}|${nCellSlotId}`);

  // The nested figure is drawn by the same `islands` list as the table around it.
  const figureEl = tableEl.querySelector<HTMLElement>(`figure[data-z-island="${NFIGURE_ID.peer}:${NFIGURE_ID.counter}"]`)!;
  expect(figureEl).not.toBeNull();
  expect(islandRegions(figureEl)).toEqual([{ slotId: "caption", host: rawFigcaption }]);
});

test("CHARACTERIZATION: mount binds the table's own cell but NOT the nested figure's caption this slice (ensureCells walks top-level island runs only -- deferred, not a bug)", () => {
  handle = mount(root, nestedDoc(), { views: [...kit.views, table, figure], schema: testSchema });

  // pathKey format (mount-internal, mirrored here): "<islandPeer>:<islandCounter>|<slotId>"
  const cellPathKey = `${NTABLE_ID.peer}:${NTABLE_ID.counter}|${nCellSlotId}`;
  const nestedCaptionPathKey = `${NFIGURE_ID.peer}:${NFIGURE_ID.counter}|caption`;

  // Positive control: the table's OWN top-level cell got a live binding.
  expect(probe(handle).debugCell(cellPathKey)).toBeTruthy();

  // DOCUMENTED DEFERRAL (soft assertion, not a feature gate): the nested figure's caption
  // has NO live mount-level binding -- mount binds the regions of the OUTER doc's top-level
  // island runs only, and the nested figure island lives inside the cell's slot doc, never as
  // a top-level run. So the top-level table's binding is created (above), but nothing walks
  // into the cell's slot doc to also bind the figure's caption. This is a limitation this
  // slice does not lift; it is recorded here as the current, correct-by-omission shape -- NOT a
  // cross-capture bug (Test 1 above proves the table's element does not declare the caption
  // among its own regions).
  expect(probe(handle).debugCell(nestedCaptionPathKey)).toBeUndefined();
});
