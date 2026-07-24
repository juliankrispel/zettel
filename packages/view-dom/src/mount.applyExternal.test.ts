// @vitest-environment jsdom
// Transactions IN (ADR 017, the mount transaction seam, Task 4): `MountHandle.applyExternal`
// integrates a peer's transaction(s) into the local doc -- apply, re-render ONCE, preserve
// the local caret (via Task 3's anchor snapshot/restore), advance the id clock (Pin 1), and
// add NO History entry (no undo unit, `onCommit` does NOT fire -- no echo). `subscribe`'s bare
// change-ping DOES fire (the UI must repaint). See docs/superpowers/specs/
// 2026-07-24-mount-transaction-seam-design.md and docs/decisions/017-mount-transaction-seam.md.
import { test, expect, vi, beforeEach, afterEach } from "vitest";
import {
  doc, marker, text, pid, addMark, spliceAt, tx, apply, materialize, positionCount, pidCompare,
  type Doc, type Transaction, type MarkChange,
} from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";
import { reconcile } from "./reconcile.js";
import { tableIsland, cellKey, addRow, registerBuiltinIslandsForTest } from "@zettel/test-islands";

// mount() is island-AGNOSTIC (it never auto-registers) -- register the built-in island
// types explicitly, same as every other island-touching view-dom test.
registerBuiltinIslandsForTest();

vi.mock("./reconcile.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./reconcile.js")>();
  return { ...actual, reconcile: vi.fn(actual.reconcile) };
});

const oneBlockDoc = (str: string): Doc => doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), str));

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
  (reconcile as unknown as ReturnType<typeof vi.fn>).mockClear();
});
afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

const domPointAt = (el: Element, charOffset: number): { node: Node; offset: number } => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let remaining = charOffset;
  let node = walker.nextNode();
  let last: Text | null = null;
  while (node) {
    const t = node as unknown as Text;
    const len = t.data.length;
    if (remaining <= len) return { node: t, offset: remaining };
    remaining -= len;
    last = t;
    node = walker.nextNode();
  }
  if (last) return { node: last, offset: last.data.length };
  throw new Error("expected an element with a text child");
};
const selectAt = (el: Element, loChar: number, hiChar: number = loChar): void => {
  const a = domPointAt(el, loChar);
  const b = domPointAt(el, hiChar);
  const range = document.createRange();
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset);
  const sel = window.getSelection();
  if (!sel) throw new Error("no window Selection available");
  sel.removeAllRanges();
  sel.addRange(range);
};

test("applyExternal applies the ops and re-renders, fires subscribe but NOT onCommit, and adds no History entry", () => {
  handle = mount(root, oneBlockDoc("hello"), { agent: "user" });
  const before = handle.getDoc();

  let commitFired = false;
  handle.onCommit(() => { commitFired = true; });
  let notifyCount = 0;
  handle.subscribe(() => { notifyCount++; });

  const remoteTxn: Transaction = tx(
    { origin: "remote", agent: "peer" },
    spliceAt(before, positionCount(before), 0, [text(pid("peer", 0), "!")]),
  );
  handle.applyExternal(remoteTxn);

  expect(materialize(handle.getDoc())).toBe(materialize(apply(before, remoteTxn)));
  expect(notifyCount).toBe(1);
  expect(commitFired).toBe(false);

  // No History entry: undo() has nothing local to undo, so it's an exact no-op.
  const afterExternal = handle.getDoc();
  handle.undo();
  expect(materialize(handle.getDoc())).toBe(materialize(afterExternal));
});

test("caret preserved: a remote insert strictly before the local caret shifts the restored caret by the insert length", () => {
  // marker at offset 0, "abcdefgh" at offsets 1..8 (positionCount = 9).
  const baseDoc = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "abcdefgh"));
  handle = mount(root, baseDoc, { agent: "user" });
  const p = root.querySelector("p")!;
  selectAt(p, 4); // model offset 5 ("abcd|efgh")

  const before = handle.getDoc();
  const remoteTxn: Transaction = tx(
    { origin: "remote", agent: "peer" },
    spliceAt(before, 2, 0, [text(pid("peer", 0), "XY")]), // strictly before offset 5
  );
  handle.applyExternal(remoteTxn);

  const sel = window.getSelection()!;
  const resolved = handle.debugResolveDomPoint(sel.anchorNode!, sel.anchorOffset);
  expect(resolved).toBe(7); // shifted by the insert length, same char ('e')
});

test("bulk: applyExternal([t1..tN]) integrates all N in order with exactly ONE reconcile pass", () => {
  handle = mount(root, oneBlockDoc("hello"), { agent: "user" });
  const d0 = handle.getDoc();
  const t1: Transaction = tx({ origin: "remote", agent: "peer" }, spliceAt(d0, positionCount(d0), 0, [text(pid("peer", 0), "A")]));
  const d1 = apply(d0, t1);
  const t2: Transaction = tx({ origin: "remote", agent: "peer" }, spliceAt(d1, positionCount(d1), 0, [text(pid("peer", 1), "B")]));
  const d2 = apply(d1, t2);

  (reconcile as unknown as ReturnType<typeof vi.fn>).mockClear();
  handle.applyExternal([t1, t2]);

  expect(materialize(handle.getDoc())).toBe(materialize(d2));
  expect(materialize(handle.getDoc())).toBe(" helloAB");
  expect((reconcile as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1);
});

test("Pin 1: applyExternal advances the clock so a later local undo's counter-op dominates a same-agent remote op it overlaps", () => {
  // Both the local mount AND the "remote" transaction below use agent "user" -- the
  // realistic same-user, multiple-device/session scenario Pin 1 protects: absent
  // clock-advance, the two allocators' counters collide/underrank each other, and
  // ADR 012's cross-agent LWW asymmetry doesn't apply (same agent -> pure counter compare).
  handle = mount(root, oneBlockDoc("hello"), { agent: "user" });
  const p = root.querySelector("p")!;
  // Select "ell" (model offsets [2,5), "h|ell|o") and bold it -- one local edit,
  // one undo unit. The mount's own allocator (agent "user", starts at 1) mints
  // this mark op's id as {agent:"user", counter:1}.
  selectAt(p, 1, 4);
  handle.toggleMark("bold");
  const localMarkId = pid("user", 1);
  expect(materialize(handle.getDoc())).toBe(" hello"); // marks don't change text content

  // A "remote" same-agent transaction (another session of the SAME user) overlapping
  // the just-bolded range, with a counter far ahead of the local allocator's current
  // high-water (1) -- simulating a peer session that has minted many more local ids.
  const remoteMarkId = pid("user", 500);
  const d = handle.getDoc();
  const remoteTxn: Transaction = tx(
    { origin: "remote", agent: "user" },
    addMark(d, 2, 5, "bold", remoteMarkId, false), // overlapping "ell", bold=false (removed)
  );
  handle.applyExternal(remoteTxn);

  let undoTxn: Transaction | undefined;
  handle.onCommit((txn, meta) => { if (meta.origin === "undo") undoTxn = txn; });
  handle.undo();

  expect(undoTxn).toBeDefined();
  const undoMarkOps = undoTxn!.ops.filter((op): op is MarkChange => op.op === "mark" && op.markOp.type === "bold");
  expect(undoMarkOps.length).toBeGreaterThan(0);
  // The undo's fresh counter-op(s) must OUTRANK (pidCompare > 0) the remote op they
  // neutralize -- this is the LWW-dominance guarantee Pin 1 exists to preserve. (localMarkId
  // is asserted too, as a sanity check that the undo really is inverting THIS edit.)
  expect(localMarkId).toEqual(pid("user", 1));
  for (const op of undoMarkOps) expect(pidCompare(op.markOp.id, remoteMarkId)).toBeGreaterThan(0);
});

test("Pin 1 (island change ids): applyExternal observes ids MINTED INSIDE an island change payload (addRow.id), not just the op's own islandId", () => {
  // A table already lives in the local doc (islandId + row/col ids all on OTHER agents, so
  // they never compete with the local "user" allocator's own high-water mark).
  const ISLAND = pid("t", 0);
  const ROW0 = pid("r", 0);
  const COL0 = pid("c", 0);
  const cell = doc(marker(pid("m", 0), "paragraph"), text(pid("x", 0), "A"));
  const baseDoc = doc(
    marker(pid("p", 0), "paragraph"), text(pid("z", 0), "hi"),
    tableIsland(ISLAND, [ROW0], [COL0], { [cellKey(ROW0, COL0)]: cell }),
  );
  handle = mount(root, baseDoc, { agent: "user" }); // local allocator: agent "user", starts at 1

  // A same-agent remote op (another session of the SAME user, mirroring the Pin 1 test
  // above) whose addRow MINTS a fresh row id at a counter far ahead of the local
  // allocator's high-water (1). The op's own `islandId` (ISLAND, agent "t") never touches
  // the "user" allocator -- only `change.id` does, and `change` is opaque to core.
  const remoteRowId = pid("user", 50);
  const remoteTxn: Transaction = tx({ origin: "remote", agent: "user" }, addRow(ISLAND, remoteRowId, "start"));
  handle.applyExternal(remoteTxn);

  // A LOCAL edit right after: its freshly-minted id comes off the SAME "user" allocator --
  // if applyExternal failed to observe remoteRowId, this mints counter 1 again (colliding
  // under, not dominating, remoteRowId's counter 50).
  let captured: Transaction | undefined;
  handle.onCommit((txn) => { captured = txn; });
  handle.insertText("!");

  expect(captured).toBeDefined();
  const inserted = captured!.ops.flatMap((op) => (op.op === "splice" && op.insert ? op.insert.content : []));
  expect(inserted.length).toBeGreaterThan(0);
  const mintedId = inserted[0]!.kind === "text" ? inserted[0]!.startId : inserted[0]!.id;
  expect(mintedId.agent).toBe("user");
  expect(pidCompare(mintedId, remoteRowId)).toBeGreaterThan(0);
});

test("Pin 1 (inserted island props/slots): applyExternal observes ids inside an INSERTED, already-populated island's props + slot Docs, not just its own top-level id", () => {
  const baseDoc = doc(marker(pid("p", 0), "paragraph"), text(pid("z", 0), "hi"));
  handle = mount(root, baseDoc, { agent: "user" }); // local allocator: agent "user", starts at 1

  // A same-agent remote SPLICE inserting an already-populated table -- every id it carries
  // (its own top-level id, its rowIds/colIds, and the ids inside its cell slot Doc) is on
  // agent "user" at counters ABOVE the local allocator's high-water. The highest of these
  // (the cell's marker, counter 64) sits inside a SLOT DOC -- reachable only by recursing
  // through the island's `slots`, not from the island's own `r.id` alone.
  const ISLAND = pid("user", 60);
  const ROW0 = pid("user", 61);
  const COL0 = pid("user", 62);
  const cellTextId = pid("user", 63);
  const cellMarkerId = pid("user", 64);
  const cell = doc(marker(cellMarkerId, "paragraph"), text(cellTextId, "A"));
  const populatedTable = tableIsland(ISLAND, [ROW0], [COL0], { [cellKey(ROW0, COL0)]: cell });

  const before = handle.getDoc();
  const remoteTxn: Transaction = tx(
    { origin: "remote", agent: "user" },
    spliceAt(before, positionCount(before), 0, [populatedTable]),
  );
  handle.applyExternal(remoteTxn);

  let captured: Transaction | undefined;
  handle.onCommit((txn) => { captured = txn; });
  handle.insertText("!");

  expect(captured).toBeDefined();
  const inserted = captured!.ops.flatMap((op) => (op.op === "splice" && op.insert ? op.insert.content : []));
  expect(inserted.length).toBeGreaterThan(0);
  const mintedId = inserted[0]!.kind === "text" ? inserted[0]!.startId : inserted[0]!.id;
  expect(mintedId.agent).toBe("user");
  // Must dominate EVERY id the inserted island carried, including the one buried inside
  // its slot Doc (cellMarkerId, the highest counter of the five).
  for (const integrated of [ISLAND, ROW0, COL0, cellTextId, cellMarkerId]) {
    expect(pidCompare(mintedId, integrated)).toBeGreaterThan(0);
  }
});
