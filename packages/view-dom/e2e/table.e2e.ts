import { test, expect, type Page } from "@playwright/test";
import { end, home } from "./harness.js";

// Editable-tables slice, real-Chromium e2e (Task 7). Loads the SEPARATE
// /table.html demo (a 2x2 table of distinct-author cells above/below one outer
// text block — see ../demo/table.ts), and proves three things the jsdom unit
// tests cannot on their own: (pin 4) the undo seam unwinds edits across cell
// and outer hosts with the caret restored into the OWNING host; (pin 2) the
// selection a mouse drag from the outer text into a cell makes in each engine,
// and that typing over it keeps the table; (pin 6) two peers editing
// converge order-independently through the real bundled @zettel/model.

// What this page exposes on window, typed for this file only (a global declaration would meet every other spec's).
declare const window: Window & Page.Hooks;
declare namespace Page {
  interface Hooks {
    __editor: {
      escapes(): number;
      bailed(): number;
      getDoc(): string;
      undo(): void;
    };
    // pin 6: apply local + remote cell edits in both orders, return the
    // convergent dump. (sameCell, localFirst).
    __apply(sameCell: boolean, localFirst: boolean): string;
    // Adds a first row (dispatchRoot), without moving focus.
    __addRow(): void;
    // The same, naming where the caret goes (a root offset).
    __addRowSelecting(at: number): void;
  }
}

const KEY_A = "tbl:0|row:0|col:0"; // cell A (R0,C0)
const KEY_B = "tbl:0|row:0|col:1"; // cell B (R0,C1)

// Which host currently holds the collapsed caret: a cell (with its key), the
// outer text, or nothing. Read straight off window.getSelection().
const caretHost = (page: Page) =>
  page.evaluate(() => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return { host: "none" as const };
    const n = sel.getRangeAt(0).startContainer;
    const el = n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement;
    const cell = el?.closest("[data-z-slot]");
    if (cell) return { host: "cell" as const, key: cell.getAttribute("data-z-slot") };
    return { host: el?.closest("#table-editor") ? ("outer" as const) : ("none" as const) };
  });

test("undo seam (pin 4): edits in cell A / outer / cell B unwind in reverse with the caret restored into the correct host each time; 0 escapes", async ({ page }) => {
  await page.goto("/table.html");
  const editor = page.locator("#table-editor");
  await expect(editor).toHaveAttribute("contenteditable", "true");

  const cellA = page.locator(`[data-z-slot="${KEY_A}"]`);
  const cellB = page.locator(`[data-z-slot="${KEY_B}"]`);
  const outer = editor.locator("> p").first();

  await expect(cellA).toHaveText("A0");
  await expect(cellB).toHaveText("B0");
  await expect(outer).toHaveText("Outer");

  // --- three edits across three hosts (End first so each char appends) ---
  await cellA.click();
  await page.keyboard.press(end);
  await page.keyboard.type("L");
  await expect(cellA).toHaveText("A0L");

  // Type at the START of the outer text (Home), not the end: end-of-"Outer"
  // coincides with the following table block's boundary offset, an inherently
  // ambiguous caret spot that resolves into the table. The start is
  // unambiguously inside the outer text node, so the undo's restored caret is a
  // clean "outer host" signal.
  await outer.click();
  await page.keyboard.press(home);
  await page.keyboard.type("Z");
  await expect(outer).toHaveText("ZOuter");

  await cellB.click();
  await page.keyboard.press(end);
  await page.keyboard.type("R");
  await expect(cellB).toHaveText("B0R");

  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);

  // Each Cmd+Z must fire exactly ONE undo across the host boundary (a cross-host
  // restore that shifted focus synchronously used to double-unwind — see
  // mount.ts's restoreSel). expect.poll on the DOM text is enough to prove the
  // single-step unwind, since a double-step would revert an extra host.

  // --- undo 1: unwinds cell B; caret restored into cell B ---
  await page.keyboard.press("ControlOrMeta+z");
  await expect(cellB).toHaveText("B0");
  await expect(cellA).toHaveText("A0L"); // NOT double-unwound
  await expect(outer).toHaveText("ZOuter"); // NOT double-unwound
  await expect.poll(() => caretHost(page)).toEqual({ host: "cell", key: KEY_B });

  // --- undo 2: unwinds the outer edit; caret restored into the outer text ---
  await page.keyboard.press("ControlOrMeta+z");
  await expect(outer).toHaveText("Outer");
  await expect(cellA).toHaveText("A0L"); // NOT double-unwound
  await expect.poll(() => caretHost(page)).toEqual({ host: "outer" });

  // --- undo 3: unwinds cell A; caret restored into cell A ---
  await page.keyboard.press("ControlOrMeta+z");
  await expect(cellA).toHaveText("A0");
  await expect.poll(() => caretHost(page)).toEqual({ host: "cell", key: KEY_A });

  const escapes = await page.evaluate(() => window.__editor.escapes());
  const bailed = await page.evaluate(() => window.__editor.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});

test("cross-boundary selection (pin 2): a mouse drag from the outer text into a cell — the observed shape in each engine is recorded and asserted, and typing over it keeps the table", async ({ page, browserName }) => {
  await page.goto("/table.html");
  const editor = page.locator("#table-editor");
  const outer = editor.locator("> p").first();
  const cellA = page.locator(`[data-z-slot="${KEY_A}"]`);

  await expect(outer).toHaveText("Outer");
  await expect(cellA).toHaveText("A0");

  const outerBox = (await outer.boundingBox())!;
  const cellBox = (await cellA.boundingBox())!;

  // Real mouse drag: press inside the outer text, move into cell A, release.
  await page.mouse.move(outerBox.x + 8, outerBox.y + outerBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(outerBox.x + outerBox.width / 2, outerBox.y + outerBox.height / 2);
  await page.mouse.move(cellBox.x + cellBox.width / 2, cellBox.y + cellBox.height / 2, { steps: 8 });
  await page.mouse.up();

  const shape = await page.evaluate(() => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return { rangeCount: 0, collapsed: true, anchorHost: "none", focusHost: "none", spansHosts: false };
    const hostOf = (n: Node | null): string => {
      const el = n && n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n?.parentElement ?? null;
      const cell = el?.closest("[data-z-slot]");
      if (cell) return "cell:" + cell.getAttribute("data-z-slot");
      return el?.closest("#table-editor") ? "outer" : "none";
    };
    const anchorHost = hostOf(sel.anchorNode);
    const focusHost = hostOf(sel.focusNode);
    return {
      rangeCount: sel.rangeCount,
      collapsed: sel.getRangeAt(0).collapsed,
      anchorHost,
      focusHost,
      spansHosts: anchorHost !== focusHost,
    };
  });

  // RECORDED (real Chromium, captured not interpreted): dragging from the outer
  // text into cell A yields a single, NON-collapsed range that stays ENTIRELY
  // within the outer host — the browser clamps the selection to the host the
  // drag began in and refuses to extend it across the ce=true cell-host
  // boundary, so anchor and focus are BOTH "outer" and the selection never
  // spans both hosts. Firefox 162 and WebKit carry the focus into cell A (measured
  // 2026-12-20: "Outer"@1 to "A0"@2), so there the selection does span both. The
  // exact observed values below are baked in so any future change to this
  // behavior fails here loudly.
  const intoCell = browserName !== "chromium";
  expect(shape.rangeCount).toBe(1);
  expect(shape.collapsed).toBe(false);
  expect(shape.anchorHost).toBe("outer");
  expect(shape.focusHost).toBe(intoCell ? `cell:${KEY_A}` : "outer");
  expect(shape.spansHosts).toBe(intoCell);

  // Typing over it replaces the outer text it holds and stops at the table (Julian 2026-12-20,
  // 'Stop typing at the table'): Firefox and WebKit had deleted the table and all after "O". The
  // second letter lands after the first, so the caret was left there.
  await page.keyboard.type("ZY");
  await expect(outer).toHaveText(/^OZY/);
  await expect(cellA).toHaveText("A0");
  await expect(page.locator(`[data-z-slot="${KEY_B}"]`)).toHaveText("B0");

  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);
});

test("convergence (pin 6): two peers editing DIFFERENT cells converge order-independently; both editing the SAME cell converge per the slot CRDT", async ({ page }) => {
  await page.goto("/table.html");
  await expect(page.locator(`[data-z-slot="${KEY_A}"]`)).toHaveText("A0");

  // --- different cells (cell A local, cell B remote): both apply orders yield
  // the SAME doc, and both edits survive ---
  const diffLocalFirst = await page.evaluate(() => window.__apply(false, true));
  const diffRemoteFirst = await page.evaluate(() => window.__apply(false, false));
  expect(diffLocalFirst).toBe(diffRemoteFirst);
  expect(diffLocalFirst).toContain("A0L"); // local edit landed in cell A
  expect(diffLocalFirst).toContain("B0R"); // remote edit landed in cell B

  // --- same cell (both edit cell A's slot): converges per the slot CRDT,
  // order-independent, with BOTH characters present ---
  const sameLocalFirst = await page.evaluate(() => window.__apply(true, true));
  const sameRemoteFirst = await page.evaluate(() => window.__apply(true, false));
  expect(sameLocalFirst).toBe(sameRemoteFirst);
  expect(sameLocalFirst).toContain("L");
  expect(sameLocalFirst).toContain("R");

  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);
});

// Where the caret is: which cell, its offset within that cell's text, and whether that cell has
// focus.
const caretOf = (page: Page) =>
  page.evaluate(() => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return { key: null, offset: -1, focused: false, collapsed: false };
    const r = sel.getRangeAt(0);
    const n = r.startContainer;
    const el = n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement;
    const cell = el?.closest("[data-z-slot]") ?? null;
    let offset = -1;
    if (cell) {
      const before = document.createRange();
      before.selectNodeContents(cell);
      before.setEnd(r.startContainer, r.startOffset);
      offset = before.toString().length;
    }
    const active = document.activeElement;
    return { key: cell?.getAttribute("data-z-slot") ?? null, offset, focused: !!cell && !!active && (active === cell || active.contains(cell) || cell.contains(active)), collapsed: r.collapsed };
  });

// Puts the caret at the end of cell A (typing "L" there first when `edited`), adds a first row,
// and checks the caret is where it was, then types "Q". Returns whether cell A is the same
// element after the row is added.
const caretAcrossAddRow = async (page: Page, edited: boolean): Promise<boolean> => {
  await page.goto("/table.html");
  const cellA = page.locator(`[data-z-slot="${KEY_A}"]`);
  await expect(cellA).toHaveText("A0");

  await cellA.click();
  await page.keyboard.press(end);
  if (edited) await page.keyboard.type("L");
  const text = edited ? "A0L" : "A0";
  await expect(cellA).toHaveText(text);

  // Mark cell A's element so the check after can tell it is the same element.
  const caret = () => caretOf(page);
  await page.evaluate((key) => { (document.querySelector(`[data-z-slot="${key}"]`) as HTMLElement & { __mark?: true }).__mark = true; }, KEY_A);
  const rowsBefore = await page.locator("#table-editor tr").count();
  const at = { key: KEY_A, offset: text.length, focused: true, collapsed: true };
  expect(await caret()).toEqual(at);

  await page.evaluate(() => window.__addRow());
  await expect(page.locator("#table-editor tr")).toHaveCount(rowsBefore + 1);

  const kept = await page.evaluate((key) => (document.querySelector(`[data-z-slot="${key}"]`) as HTMLElement & { __mark?: true }).__mark === true, KEY_A);
  expect(await caret()).toEqual(at);

  await page.keyboard.type("Q");
  await expect(cellA).toHaveText(`${text}Q`);
  // The dump names a cell by its slot key (no island id), and its text follows the paragraph marker.
  const dump = (await page.evaluate(() => window.__editor.getDoc())).split("\n");
  expect(dump.find((line) => line.startsWith("row:0|col:0="))?.endsWith(`${text}Q`)).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);
  return kept;
};

test("adding a row keeps an unedited cell's element, and the caret in it: same focus and offset, and the next keystroke lands there; 0 escapes", async ({ page }) => {
  expect(await caretAcrossAddRow(page, false)).toBe(true);
});

test("adding a row rebuilds a cell edited since the table was drawn, and the caret stays in it: same focus and offset, and the next keystroke lands there; 0 escapes", async ({ page }) => {
  expect(await caretAcrossAddRow(page, true)).toBe(false);
});

test("undo and redo of adding a row, pressed in the cell, put the caret back in it: same focus and offset, and the next keystroke lands there; 0 escapes", async ({ page }) => {
  await page.goto("/table.html");
  const cellA = page.locator(`[data-z-slot="${KEY_A}"]`);
  await expect(cellA).toHaveText("A0");
  await cellA.click();
  await page.keyboard.press(end);
  const rows = page.locator("#table-editor tr");
  const rowsBefore = await rows.count();
  const at = { key: KEY_A, offset: 2, focused: true, collapsed: true };
  expect(await caretOf(page)).toEqual(at);

  await page.evaluate(() => window.__addRow());
  await expect(rows).toHaveCount(rowsBefore + 1);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(rows).toHaveCount(rowsBefore);
  expect(await caretOf(page)).toEqual(at);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(rows).toHaveCount(rowsBefore + 1);
  expect(await caretOf(page)).toEqual(at);

  await page.keyboard.type("Q");
  await expect(cellA).toHaveText("A0Q");
  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);
});

test("a row added with a named selection, from the caret in a cell: undo puts the caret back in the cell, focused; redo pressed there goes to the named selection, where typing lands; 0 escapes", async ({ page }) => {
  await page.goto("/table.html");
  const cellA = page.locator(`[data-z-slot="${KEY_A}"]`);
  await expect(cellA).toHaveText("A0");
  await cellA.click();
  await page.keyboard.press(end);
  const rows = page.locator("#table-editor tr");
  const rowsBefore = await rows.count();
  expect(await caretOf(page)).toEqual({ key: KEY_A, offset: 2, focused: true, collapsed: true });

  await page.evaluate(() => window.__addRowSelecting(2));
  await expect(rows).toHaveCount(rowsBefore + 1);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(rows).toHaveCount(rowsBefore);
  expect(await caretOf(page)).toEqual({ key: KEY_A, offset: 2, focused: true, collapsed: true });
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(rows).toHaveCount(rowsBefore + 1);
  await page.keyboard.type("Q");
  await expect.poll(() => page.evaluate(() => window.__editor.getDoc())).toContain("top= OQuter");
  await expect(cellA).toHaveText("A0");
  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);
});
