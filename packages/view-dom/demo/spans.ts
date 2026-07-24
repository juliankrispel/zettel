import {
  doc, marker, text, pid, materialize, docAtPath,
  type Doc, type PositionId,
} from "@zettel/model";
import { mount, type MountHandle } from "../src/index.js";
import { registerTableIsland, tableIsland, cellKey, mergeCells, unmergeCells } from "@zettel/island-table";

// Merged-cell table demo (Task 5, table-spans; driven via MountHandle.dispatch since the
// mount transaction seam, ADR 017 Task 1). A SEPARATE page from table.html so this demo's
// merge/unmerge interactions can never perturb table.e2e.ts's existing 2x2-table assertions
// (the showDeleted/table lesson -- see .superpowers/sdd/task-5-brief.md). Seeds a plain 3x3
// table (no merge), and exposes Merge/Unmerge controls -- both DOM buttons and a
// window.__apply hook -- that DISPATCH a REAL mergeCells/unmergeCells structural transaction
// through `handle.dispatch()`, the editor's real commit -> history -> render -> selection
// loop (the same path typing/toggleMark/toggleList use) -- one live commit, one undo unit,
// no remount. See ../e2e/spans.e2e.ts.

// --- the table's own ids (island, rows, cols) ---
const ISLAND = pid("tbl", 0);
const ROWS: readonly PositionId[] = [pid("row", 0), pid("row", 1), pid("row", 2)];
const COLS: readonly PositionId[] = [pid("col", 0), pid("col", 1), pid("col", 2)];
const MERGE_ID = pid("merge", 0);

// Every cell is a self-contained slot doc: a paragraph marker + one text run labeled
// "R<r>C<c>", so its content is unambiguous wherever it renders -- as the merge's anchor, or
// (after unmerge restores it) in its own standalone <td>.
const cell = (r: number, c: number): Doc =>
  doc(marker(pid(`m${r}${c}`, 0), "paragraph"), text(pid(`t${r}${c}`, 0), `R${r}C${c}`));

const ALL_SLOTS = ROWS.flatMap((r) => COLS.map((c) => cellKey(r, c)));

const seedDoc = (): Doc => {
  const cells: Record<string, Doc> = {};
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) cells[cellKey(ROWS[r]!, COLS[c]!)] = cell(r, c);
  const t = tableIsland(ISLAND, ROWS, COLS, cells);
  // Block 0: a paragraph carrying the table island (an island renders inline within its
  // block, so it needs its OWN marker -- same shape as table.ts's seed).
  return doc(marker(pid("tbm", 0), "paragraph"), t);
};

// Core view-dom is island-agnostic: register the table island before mount projects/renders.
registerTableIsland();
const host = document.getElementById("spans-editor")!;
(host as HTMLElement).style.whiteSpace = "pre-wrap";

const handle: MountHandle = mount(host as HTMLElement, seedDoc());

// unmergeCells requires a livenessId (ADR 016 -- merge liveness is an LWW register). The
// demo mints a fixed one; a real client would mint a fresh one per unmerge gesture, but a
// stable id is fine here (this window only ever unmerges the one live merge at a time).
const UNMERGE_LIVENESS_ID = pid("unmerge", 0);

// Merges the top row's first two cells, (R0,C0)+(R0,C1), into ONE colspan=2 <td> anchored at
// (R0,C0). (R0,C1) is the COVERED cell: its slot content ("R0C1") stays untouched in the doc
// -- render.ts's resolveMerges (island-table/src/index.ts) omits its <td> entirely, so it
// isn't reachable as an editing host while merged; unmergeCells TOMBSTONES the merge (never
// prunes it), so unmerging restores the covered cell's original content verbatim.
const merge = (): void =>
  handle.dispatch(mergeCells(ISLAND, MERGE_ID, ROWS[0]!, COLS[0]!, [ROWS[0]!], [COLS[0]!, COLS[1]!]));
const unmerge = (): void =>
  handle.dispatch(unmergeCells(ISLAND, MERGE_ID, UNMERGE_LIVENESS_ID));

document.getElementById("merge-btn")!.addEventListener("click", merge);
document.getElementById("unmerge-btn")!.addEventListener("click", unmerge);

// A deterministic dump of every cell slot's content, in a fixed (row, col) order -- lets the
// e2e verify content at the MODEL level (not just the DOM), e.g. that a covered cell's text
// survives a merge/unmerge round-trip untouched.
const dumpDoc = (d: Doc): string =>
  ALL_SLOTS.map((k) => `${k}=${materialize(docAtPath(d, [{ islandId: ISLAND, slotId: k }]))}`).join("\n");

// Instrumentation for the e2e (mirrors table.ts's window.__editor).
(window as unknown as {
  __editor: { escapes(): number; bailed(): number; getDoc(): string };
}).__editor = {
  escapes: () => handle.escapes(),
  bailed: () => handle.bailed(),
  getDoc: () => dumpDoc(handle.getDoc()),
};

// A window hook alternative to the buttons (per the brief: "via `__apply` or a button"), for
// an e2e that would rather drive the action directly than locate+click a control.
(window as unknown as { __apply: (action: "merge" | "unmerge") => void }).__apply = (action) =>
  action === "merge" ? merge() : unmerge();
