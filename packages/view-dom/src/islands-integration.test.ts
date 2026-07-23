// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import { doc, marker, text, pid, materialize, positionCount, docAtPath, type Doc } from "@zettel/model";
import { project } from "@zettel/projection";
import { tableIsland, cellKey, figureIsland, registerBuiltinIslandsForTest } from "@zettel/test-islands";
import { render } from "./render.js";
import { mount, type MountHandle } from "./mount.js";
import { getIslandView } from "./islands/island-registry.js";

// Task 4 (island-registry slice): the "registry is real" scenarios. Both `table` and
// `figure` are registered island types (Tasks 2/3); THIS file proves they COEXIST in one
// document/mount without cross-capture -- a scenario no earlier gate exercised (table.test
// only ever mounts a table, figure.test only ever mounts a figure) -- plus a
// characterization of the nested (figure-in-a-cell) shape the cross-capture filter
// protects against.

beforeEach(() => {
  registerBuiltinIslandsForTest(); // idempotent; registers table + figure
});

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
// TEST 1 -- SIBLING TYPES ("registry is real"): a table AND a figure as sibling
// blocks in ONE doc/mount, distinct ids/agents, both interiors editable, no
// cross-capture between the two bindings.
// ============================================================================

const TABLE_ID = pid("tbl", 0);
const ROW0 = pid("row", 0);
const COL0 = pid("col", 0);
const FIGURE_ID = pid("fig", 0);

const tableZid = `${TABLE_ID.agent}:${TABLE_ID.counter}`; // "tbl:0"
const figureZid = `${FIGURE_ID.agent}:${FIGURE_ID.counter}`; // "fig:0"
const cellSlotId = cellKey(ROW0, COL0); // "row:0|col:0"

// A doc with THREE top-level blocks, each needing its own marker per the render rules (an
// island renders inline within its block, so it needs its own paragraph marker to stay out
// of any surrounding text run): an outer "OUT" text line, a 1x1 table (cell holds "CELL"),
// and a figure (caption holds "CAP"). Distinct id-agents ("tbl"/"row"/"col" vs "fig"/"mm"/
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
  handle = mount(root, siblingDoc());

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
  expect(handle.escapes()).toBe(0);
});

// ============================================================================
// TEST 2 -- NESTED CROSS-CAPTURE CHARACTERIZATION: a figure nested inside a
// table cell's slot doc. Proves the table's enumerateHosts filter rejects the
// nested figcaption (no cross-capture / no corruption), and documents that the
// nested figure's caption is NOT bound as a mount-level editing host this
// slice (ensureCells walks TOP-LEVEL island runs only -- island-registry Task
// 3's deferred nested-binding limitation).
// ============================================================================

const NTABLE_ID = pid("ntbl", 0);
const NROW0 = pid("nrow", 0);
const NCOL0 = pid("ncol", 0);
const NFIGURE_ID = pid("nfig", 0);

const nTableZid = `${NTABLE_ID.agent}:${NTABLE_ID.counter}`;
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

test("nested figure-in-a-cell: table's enumerateHosts filters out the nested figcaption (no cross-capture); raw DOM proves the filter had something real to reject", () => {
  const d = nestedDoc();
  const { root: out } = render(d, project(d));

  const tableEl = out.querySelector<HTMLElement>(`[data-z-island="${nTableZid}"]`)!;
  expect(tableEl).toBeTruthy();

  // NON-VACUITY: the raw rendered DOM actually contains BOTH a data-z-slot host (the
  // table's own <td>) AND a nested foreign one (the figure's <figcaption>) -- so the
  // facet's filter has something real to reject, not an empty set it trivially passes.
  const rawHosts = tableEl.querySelectorAll<HTMLElement>("[data-z-slot]");
  expect(rawHosts.length).toBe(2);
  const rawFigcaption = [...rawHosts].find((el) => el.tagName === "FIGCAPTION")!;
  expect(rawFigcaption).toBeTruthy();
  // its data-z-slot leads with the FIGURE's zid, not the table's -- the shape the filter
  // must reject.
  const figureZidPrefix = `${NFIGURE_ID.agent}:${NFIGURE_ID.counter}|`;
  expect(rawFigcaption.getAttribute("data-z-slot")).toBe(`${figureZidPrefix}caption`);

  // The load-bearing assertion: the table facet's OWN enumerateHosts filters that raw set
  // down to ONLY its own cell(s) -- no cross-capture, no corruption.
  const hosts = getIslandView("table")!.binding!.enumerateHosts(tableEl, NTABLE_ID);
  expect(hosts.length).toBe(1);
  expect(hosts[0]!.host.tagName).toBe("TD");
  expect(hosts[0]!.host.getAttribute("data-z-slot")).toBe(`${nTableZid}|${nCellSlotId}`);
  expect(hosts[0]!.slotPath).toEqual([{ islandId: NTABLE_ID, slotId: nCellSlotId }]);
  expect(hosts.some((h) => h.host.tagName === "FIGCAPTION")).toBe(false);
});

test("CHARACTERIZATION: mount binds the table's own cell but NOT the nested figure's caption this slice (ensureCells walks top-level island runs only -- deferred, not a bug)", () => {
  handle = mount(root, nestedDoc());

  // pathKey format (mount-internal, mirrored here): "<islandAgent>:<islandCounter>|<slotId>"
  const cellPathKey = `${NTABLE_ID.agent}:${NTABLE_ID.counter}|${nCellSlotId}`;
  const nestedCaptionPathKey = `${NFIGURE_ID.agent}:${NFIGURE_ID.counter}|caption`;

  // Positive control: the table's OWN top-level cell got a live binding.
  expect(handle.debugCell!(cellPathKey)).toBeTruthy();

  // DOCUMENTED DEFERRAL (soft assertion, not a feature gate): the nested figure's caption
  // has NO live mount-level binding -- mount's enumerateHostBindings only walks the OUTER
  // doc's top-level `doc.store.runs()`, and the nested figure island lives inside the
  // cell's slot doc, never as a top-level run. So the top-level table's binding is created
  // (above), but nothing walks into the cell's slot doc to also bind the figure's caption.
  // This is the island-registry Task 3 limitation this slice does not lift; it is recorded
  // here as the current, correct-by-omission shape -- NOT a cross-capture bug (Test 1 above
  // proves the enumerateHosts filter would reject it even if something did try).
  expect(handle.debugCell!(nestedCaptionPathKey)).toBeUndefined();
});
