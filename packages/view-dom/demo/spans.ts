import {
  doc, marker, text, pid, materialize, docAtPath, tx, apply,
  type Doc, type PositionId,
} from "@zettel/model";
import { mount, type MountHandle } from "../src/index.js";
import { registerTableIsland, tableIsland, cellKey, mergeCells, unmergeCells } from "@zettel/island-table";

// Merged-cell table demo (Task 5, table-spans). A SEPARATE page from table.html so this
// demo's merge/unmerge interactions can never perturb table.e2e.ts's existing 2x2-table
// assertions (the showDeleted/table lesson -- see .superpowers/sdd/task-5-brief.md). Seeds a
// plain 3x3 table (no merge), and exposes Merge/Unmerge controls -- both DOM buttons and a
// window.__apply hook -- that apply a REAL mergeCells/unmergeCells structural transaction
// through the REAL bundled @zettel/model + @zettel/island-table, then re-render the editor
// on the resulting doc. See ../e2e/spans.e2e.ts.
//
// Why REMOUNT rather than a live commit: MountHandle's public API (../src/mount.ts) has no
// seam for injecting an arbitrary structural Transaction -- its commit closures are internal
// to each binding (root/cell), reached only through the controlled input loop (typing,
// toolbar toggles, undo/redo). A structural table op (merge/unmerge) is none of those, and
// adding a new public "apply raw transaction" method to MountHandle would be a core src
// change, out of scope for this task (ZERO-CORE). Destroy + mount(host, newDoc) is a safe
// substitute: mount() unconditionally clears rootEl's children before rendering (see
// mount.ts's `while (rootEl.firstChild) rootEl.removeChild(...)`), so each remount is a
// clean full render of the new doc -- no leftover DOM from the previous instance.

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

// Merges the top row's first two cells, (R0,C0)+(R0,C1), into ONE colspan=2 <td> anchored at
// (R0,C0). (R0,C1) is the COVERED cell: its slot content ("R0C1") stays untouched in the doc
// -- render.ts's resolveMerges (island-table/src/index.ts) omits its <td> entirely, so it
// isn't reachable as an editing host while merged; unmergeCells TOMBSTONES the merge (never
// prunes it), so unmerging restores the covered cell's original content verbatim.
const mergeTxn = tx(
  { origin: "user", agent: "user" },
  mergeCells(ISLAND, MERGE_ID, ROWS[0]!, COLS[0]!, [ROWS[0]!], [COLS[0]!, COLS[1]!]),
);
// unmergeCells now requires a livenessId (ADR 016 — merge liveness is an LWW register). The
// demo mints a fixed one; this is the demo's throwaway remount hack (the mount transaction
// seam slice replaces it), so a stable id is fine.
const unmergeTxn = tx({ origin: "user", agent: "user" }, unmergeCells(ISLAND, MERGE_ID, pid("unmerge", 0)));

// Core view-dom is island-agnostic: register the table island before mount projects/renders.
registerTableIsland();
const host = document.getElementById("spans-editor")!;
(host as HTMLElement).style.whiteSpace = "pre-wrap";

let currentDoc = seedDoc();
let handle: MountHandle = mount(host as HTMLElement, currentDoc);

// Remount the editor on `d`: destroy the current handle (detaches its MutationObserver +
// listeners) and mount() a fresh one on the SAME host element. See the module comment above
// for why this substitutes for a live structural commit.
const remount = (d: Doc): void => {
  handle.destroy();
  currentDoc = d;
  handle = mount(host as HTMLElement, currentDoc);
};

const merge = (): void => remount(apply(currentDoc, mergeTxn));
const unmerge = (): void => remount(apply(currentDoc, unmergeTxn));

document.getElementById("merge-btn")!.addEventListener("click", merge);
document.getElementById("unmerge-btn")!.addEventListener("click", unmerge);

// A deterministic dump of every cell slot's content, in a fixed (row, col) order -- lets the
// e2e verify content at the MODEL level (not just the DOM), e.g. that a covered cell's text
// survives a merge/unmerge round-trip untouched.
const dumpDoc = (d: Doc): string =>
  ALL_SLOTS.map((k) => `${k}=${materialize(docAtPath(d, [{ islandId: ISLAND, slotId: k }]))}`).join("\n");

// Instrumentation for the e2e (mirrors table.ts's window.__editor). Reads through the
// `handle` closure variable so it always reflects whichever instance is CURRENTLY mounted,
// across remounts.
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
