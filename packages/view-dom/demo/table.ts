import {
  doc, marker, text, pid, materialize, positionCount,
  docAtPath, spliceAt, tx, apply,
  type Doc, type SlotId, type Transaction,
} from "@zettel/model";
import { mount, defaultPaste, keymap } from "../src/index.js";
import { probe } from "../src/testing.js";
import { schemaOf } from "../../editor/src/index.js";
import { bindings, kit, todoSiblings } from "../../kit/src/index.js";
import { tableIsland, table, cellKey, addRow } from "@zettel/island-table";

// Editable-tables demo page (Task 7). A SEPARATE page from the playground so it
// cannot perturb the pre-existing playground e2e suites (the show-deleted
// lesson). It mounts a FIXED 2x2 table fixture whose four cells are authored by
// DISTINCT peers (so two-peer convergence is a real reconciliation, not a
// no-op), plus a top-level "outer" text block so the undo seam can cross a cell
// host -> the outer text -> another cell host. See ../e2e/table.e2e.ts.

// --- the table's own ids (island, rows, cols) ---
const ISLAND = pid("tbl", 0);
const R0 = pid("row", 0);
const R1 = pid("row", 1);
const C0 = pid("col", 0);
const C1 = pid("col", 1);

// Every cell is a self-contained slot doc: a paragraph marker + one text run.
// The text run's peer (its PositionId's peer) is DISTINCT per cell, so the
// seed content is genuinely multi-author.
const cell = (markerId: ReturnType<typeof pid>, textId: ReturnType<typeof pid>, s: string): Doc =>
  doc(marker(markerId, "paragraph"), text(textId, s));

// The four live cells, keyed by cellKey(row, col). Cell (R0,C0) is "cell A" and
// (R0,C1) is "cell B" in the e2e's undo-seam narrative.
const SLOT_A: SlotId = cellKey(R0, C0);
const SLOT_B: SlotId = cellKey(R0, C1);
const ALL_SLOTS: SlotId[] = [cellKey(R0, C0), cellKey(R0, C1), cellKey(R1, C0), cellKey(R1, C1)];

const seedDoc = (): Doc => {
  const t = tableIsland(ISLAND, [R0, R1], [C0, C1], {
    [cellKey(R0, C0)]: cell(pid("ma", 0), pid("ann", 0), "A0"),
    [cellKey(R0, C1)]: cell(pid("mb", 0), pid("bob", 0), "B0"),
    [cellKey(R1, C0)]: cell(pid("mc", 0), pid("cat", 0), "C0"),
    [cellKey(R1, C1)]: cell(pid("md", 0), pid("dan", 0), "D0"),
  });
  // Block 0: the outer text paragraph. Block 1: a paragraph carrying the table
  // island (an island renders inline within its block, so it needs its OWN
  // marker to stay out of the outer text block).
  return doc(
    marker(pid("out", 0), "paragraph"), text(pid("out", 1), "Outer"),
    marker(pid("tbm", 0), "paragraph"), t,
  );
};

// Core view-dom is island-agnostic: list the table for mount, under a schema that declares it.
const host = document.getElementById("table-editor")!;
(host as HTMLElement).style.whiteSpace = "pre-wrap";
const views = [...kit.views, table];
const schema = schemaOf({ ...kit, views });
const handle = mount(host as HTMLElement, seedDoc(), { views, schema, keys: [keymap(bindings)], paste: [defaultPaste({ siblingAttrs: todoSiblings })] });

// A deterministic, order-independent dump of a doc's editable content: the
// top-level materialize plus each cell slot's materialize, cells in a fixed
// sorted order. Two docs that converged to the same state produce byte-identical
// dumps regardless of the order their edits were applied.
const dumpDoc = (d: Doc): string => {
  const cells = [...ALL_SLOTS].sort();
  const lines = cells.map((k) => `${k}=${materialize(docAtPath(d, [{ islandId: ISLAND, slotId: k }]))}`);
  return [`top=${materialize(d)}`, ...lines].join("\n");
};

// Build a path-prefixed transaction that inserts `ch` at the END of a cell's
// current text, authored by `peer`. This is exactly the shape a live cell
// binding commits (a splice built against the slot doc, then path-prefixed onto
// the outer doc — see mount.ts's makeCellBinding), just authored by an
// arbitrary peer so two peers' edits can be reconciled.
const cellInsertTxn = (outer: Doc, slotId: SlotId, peer: string, counter: number, ch: string): Transaction => {
  const slot = docAtPath(outer, [{ islandId: ISLAND, slotId }]);
  const at = positionCount(slot); // append at the slot's live end
  const op = spliceAt(slot, at, 0, [text(pid(peer, counter), ch)], undefined, [{ islandId: ISLAND, slotId }]);
  return tx({ origin: "user", peer }, op);
};

// The convergence property (pin 6), computed over the REAL bundled @zettel/model
// in the browser. Two peers edit the seed: a LOCAL peer ("user") and a REMOTE
// peer ("remote"). `sameCell` decides whether they touch the same slot (cell A,
// converging per the slot CRDT) or different slots (cell A vs cell B,
// independent). `localFirst` picks the apply order. A convergent system returns
// the SAME dump for both orders — that equality is the e2e's load-bearing assertion.
const converge = (sameCell: boolean, localFirst: boolean): string => {
  const seed = seedDoc();
  const remoteSlot = sameCell ? SLOT_A : SLOT_B;
  const localTxn = cellInsertTxn(seed, SLOT_A, "user", 900, "L");
  const remoteTxn = cellInsertTxn(seed, remoteSlot, "remote", 950, "R");
  const [first, second] = localFirst ? [localTxn, remoteTxn] : [remoteTxn, localTxn];
  return dumpDoc(apply(apply(seed, first), second));
};

// Instrumentation for the e2e (mirrors the playground/tracer window hooks).
(window as unknown as {
  __editor: {
    escapes(): number;
    bailed(): number;
    getDoc(): string;
    undo(): void;
  };
}).__editor = {
  escapes: () => probe(handle).escapes(),
  bailed: () => probe(handle).bailed(),
  getDoc: () => dumpDoc(handle.getDoc()),
  undo: () => handle.undo(),
};

// pin 6 hook: apply a second peer's transaction under the two apply orders and
// return the convergent dump. Named `__apply` per the brief; it applies a remote
// peer's cell edit alongside the local one and yields the reconciled state.
(window as unknown as { __apply: (sameCell: boolean, localFirst: boolean) => string }).__apply =
  (sameCell, localFirst) => converge(sameCell, localFirst);

// Adds a first row to the table, as a toolbar would, without moving focus. dispatchRoot, since
// with the caret in a cell dispatch would put the op under that cell's path.
(window as unknown as { __addRow: () => void }).__addRow = () => handle.dispatchRoot(addRow(ISLAND, pid("row", 9), "start"));
// The same, with the caller naming where the caret goes (a root offset).
(window as unknown as { __addRowSelecting: (at: number) => void }).__addRowSelecting = (at) =>
  handle.dispatchRoot(addRow(ISLAND, pid("row", 9), "start"), { select: { lo: at, hi: at } });
