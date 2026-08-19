import { test, expect, type Page } from "@playwright/test";

// Merged-cell table slice (Task 5, table-spans), real-Chromium e2e. Loads the SEPARATE
// /spans.html demo (a plain 3x3 table -- see ../demo/spans.ts), a page kept deliberately
// separate from /table.html so this slice's merge/unmerge interactions can never perturb
// table.e2e.ts's existing 2x2-table assertions (the showDeleted/table lesson). Proves, end
// to end through the REAL bundled @zettel/model + @zettel/island-table + view-dom render:
//   - RENDER: a merged cell renders as ONE <td colspan="2">, the covered cell's <td> absent.
//   - MERGE: a mergeCells structural op (via the "Merge" button) turns two adjacent plain
//     cells into that one spanning <td>; escapes() === 0.
//   - UNMERGE: an unmergeCells op restores BOTH cells, the covered one reappearing with its
//     ORIGINAL text -- proving unmerge is a tombstone (content preserved), not a prune.
//   - COVERED EDITABLE: while merged, every source cell keeps an editable `data-z-slot`
//     host inside the one visual spanning cell, so no content is hidden or flattened.

declare global {
  interface Window {
    __editor: {
      escapes(): number;
      bailed(): number;
      getDoc(): string;
    };
    // A window hook alternative to the buttons -- see ../demo/spans.ts.
    __apply(action: "merge" | "unmerge"): void;
  }
}

const KEY_ANCHOR = "tbl:0|row:0|col:0"; // (R0,C0) -- the merge's anchor cell
const KEY_COVERED = "tbl:0|row:0|col:1"; // (R0,C1) -- the merge's covered cell
const KEY_R0C2 = "tbl:0|row:0|col:2"; // untouched neighbor in the same row

// Which host currently holds the collapsed caret -- read straight off
// window.getSelection(), same helper shape as table.e2e.ts's caretHost.
const caretHost = (page: Page) =>
  page.evaluate(() => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return { host: "none" as const };
    const n = sel.getRangeAt(0).startContainer;
    const el = n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement;
    const cell = el?.closest("[data-z-slot]");
    if (cell) return { host: "cell" as const, key: cell.getAttribute("data-z-slot") };
    return { host: el?.closest("#spans-editor") ? ("outer" as const) : ("none" as const) };
  });

test("render + merge: one spanning cell visibly hosts both source documents; 0 escapes", async ({ page }) => {
  await page.goto("/spans.html");
  const editor = page.locator("#spans-editor");
  await expect(editor).toHaveAttribute("contenteditable", "true");

  const row0 = editor.locator("tr").first();
  const anchorCell = page.locator(`[data-z-table-cell="${KEY_ANCHOR}"]`);
  const anchor = page.locator(`[data-z-slot="${KEY_ANCHOR}"]`);
  const covered = page.locator(`[data-z-slot="${KEY_COVERED}"]`);
  const r0c2 = page.locator(`[data-z-slot="${KEY_R0C2}"]`);

  // --- baseline: unmerged, three plain cells in row 0 ---
  await expect(row0.locator("td")).toHaveCount(3);
  await expect(anchor).toHaveText("R0C0");
  await expect(covered).toHaveText("R0C1");
  await expect(r0c2).toHaveText("R0C2");
  await expect(anchor).not.toHaveAttribute("colspan");

  // --- merge ---
  await page.locator("#merge-btn").click();

  // RENDER: one spanning <td>, covered cell's <td> gone, row count dropped 3 -> 2.
  await expect(row0.locator("td")).toHaveCount(2);
  await expect(anchorCell).toHaveAttribute("colspan", "2");
  await expect(covered).toHaveCount(1);
  await expect(anchorCell.locator("[data-z-slot]")).toHaveCount(2);
  // Both source documents remain visible inside the spanning cell.
  await expect(anchor).toHaveText("R0C0");
  await expect(covered).toHaveText("R0C1");
  await expect(r0c2).toHaveText("R0C2"); // uninvolved neighbor unaffected

  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);
});

test("unmerge: restores BOTH cells, the covered one reappearing with its ORIGINAL preserved content (not deleted, not blank)", async ({ page }) => {
  await page.goto("/spans.html");
  const editor = page.locator("#spans-editor");
  const row0 = editor.locator("tr").first();
  const anchorCell = page.locator(`[data-z-table-cell="${KEY_ANCHOR}"]`);
  const anchor = page.locator(`[data-z-slot="${KEY_ANCHOR}"]`);
  const covered = page.locator(`[data-z-slot="${KEY_COVERED}"]`);

  await page.locator("#merge-btn").click();
  await expect(row0.locator("td")).toHaveCount(2);
  await expect(anchorCell.locator("[data-z-slot]")).toHaveCount(2);

  await page.locator("#unmerge-btn").click();

  // both cells are back, as their OWN <td>s.
  await expect(row0.locator("td")).toHaveCount(3);
  await expect(anchor).not.toHaveAttribute("colspan");
  await expect(covered).toHaveCount(1);
  // the covered cell's ORIGINAL text survived the merge/unmerge round-trip untouched --
  // this is the tombstone-not-prune property (ADR: merges/deletedMerges) proven end to end.
  await expect(covered).toHaveText("R0C1");
  await expect(anchor).toHaveText("R0C0");

  // model-level confirmation, independent of the DOM assertion above.
  const dump = await page.evaluate(() => window.__editor.getDoc());
  expect(dump).toContain("row:0|col:0= R0C0");
  expect(dump).toContain("row:0|col:1= R0C1");

  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);
});

test("covered source document remains independently editable while merged", async ({ page }) => {
  await page.goto("/spans.html");
  const anchorCell = page.locator(`[data-z-table-cell="${KEY_ANCHOR}"]`);
  const covered = page.locator(`[data-z-slot="${KEY_COVERED}"]`);

  await page.locator("#merge-btn").click();
  await expect(anchorCell).toHaveAttribute("colspan", "2");
  await expect(covered).toHaveCount(1);
  await covered.click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await expect(covered).toHaveText("R0C1!");
  await expect.poll(() => caretHost(page)).toEqual({ host: "cell", key: KEY_COVERED });

  await page.locator("#unmerge-btn").click();
  await expect(covered).toHaveText("R0C1!");
  expect(await covered.evaluate((host) => host.tagName)).toBe("TD");

  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);
});

// Alternative trigger surface (per the brief: "via `__apply` or a button"): drives the same
// merge/unmerge ops through the window hook instead of clicking the buttons, proving the two
// surfaces are equivalent (both call the demo's own merge()/unmerge()).
test("__apply hook: merge/unmerge via window.__apply produce the same render as the buttons", async ({ page }) => {
  await page.goto("/spans.html");
  const row0 = page.locator("#spans-editor tr").first();
  const anchorCell = page.locator(`[data-z-table-cell="${KEY_ANCHOR}"]`);
  const anchor = page.locator(`[data-z-slot="${KEY_ANCHOR}"]`);
  const covered = page.locator(`[data-z-slot="${KEY_COVERED}"]`);

  await page.evaluate(() => window.__apply("merge"));
  await expect(row0.locator("td")).toHaveCount(2);
  await expect(anchorCell).toHaveAttribute("colspan", "2");
  await expect(anchor).toHaveText("R0C0");
  await expect(covered).toHaveText("R0C1");

  await page.evaluate(() => window.__apply("unmerge"));
  await expect(row0.locator("td")).toHaveCount(3);
  await expect(covered).toHaveText("R0C1");

  await expect.poll(() => page.evaluate(() => window.__editor.escapes())).toBe(0);
});
