import { test, expect, type Locator, type Page } from "@playwright/test";
import {
  startSession as start,
  txnNames,
  waitUntilReady,
  type Session,
} from "./harness.ts";

const startSession = (): Promise<Session> => start({ prefix: "newsprint-tables-", seat: "agent" });

const open = async (page: Page): Promise<Session> => {
  const session = await startSession();
  await page.goto(session.url);
  await waitUntilReady(page);
  return session;
};

const insertFromPlus = async (page: Page, block: Locator): Promise<void> => {
  await block.click();
  const plus = page.getByRole("button", { name: "Open block menu" });
  await expect(plus).toBeVisible();
  const target = await plus.boundingBox();
  if (target === null) throw new Error("block plus did not render");
  // Travel like a person rather than letting Locator.click teleport to the target. The button is
  // anchored to the typing caret, so crossing the editor cannot retarget or move it.
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 6 });
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByLabel("Search blocks")).toBeFocused();
  await page.getByRole("menuitem", { name: "Table" }).click();
};

test("the plus belongs to the typing caret, not mouse hover", async ({ page }) => {
  const session = await open(page);
  try {
    await page.evaluate(() => {
      document.body.style.minHeight = "180vh";
      const editor = document.querySelector<HTMLElement>("#editor");
      if (editor !== null) editor.style.marginTop = "22rem";
    });
    const paragraph = page.locator("#editor p").first();
    const plus = page.getByRole("button", { name: "Open block menu" });
    await paragraph.hover();
    await expect(plus).toBeHidden();

    await paragraph.click();
    await page.keyboard.type("Caret");
    await page.waitForTimeout(300);
    await expect(plus).toBeHidden();
    await expect(plus).toBeVisible();
    await expect(plus.locator("xpath=..")).toHaveClass(/is-caret-pin/);
    // Let the shell's 120ms reveal transition settle before comparing geometry; otherwise the
    // same fixed position reports two transient translated y values.
    await page.waitForTimeout(150);
    const before = await plus.boundingBox();
    const editor = await page.locator("#editor").boundingBox();
    if (before === null || editor === null) throw new Error("caret plus geometry is unavailable");
    const caretBefore = await page.evaluate(() => {
      const range = window.getSelection()?.getRangeAt(0);
      if (range === undefined) return null;
      const rect = range.getBoundingClientRect();
      return { left: rect.left, top: rect.top };
    });
    if (caretBefore === null) throw new Error("typing caret geometry is unavailable");
    expect(Math.abs(before.x + before.width / 2 - caretBefore.left)).toBeLessThan(2);
    expect(Math.abs(before.y + before.height + 8 - caretBefore.top)).toBeLessThan(3);

    await page.evaluate(() => window.scrollBy(0, 100));
    await expect.poll(async () => (await plus.boundingBox())?.y).toBeCloseTo(before.y - 100, 0);
    const afterScroll = await plus.boundingBox();
    if (afterScroll === null) throw new Error("caret plus disappeared while scrolling");
    await page.mouse.move(editor.x + editor.width - 10, editor.y + editor.height - 10, { steps: 8 });
    const after = await plus.boundingBox();
    expect(after).toEqual(afterScroll);

    await page.keyboard.press("ArrowLeft");
    await expect(plus).toBeHidden();
    await page.waitForTimeout(300);
    await expect(plus).toBeHidden();
    await expect(plus).toBeVisible();
  } finally {
    await session.stop();
  }
});

test("tables can be inserted, edited, reshaped, and restored from the record", async ({ page }) => {
  const session = await open(page);
  try {
    const before = txnNames(session.rec).length;
    const editor = page.locator("#editor");

    await editor.click();
    await page.keyboard.type("Before the table", { delay: 20 });

    await insertFromPlus(page, editor.locator("p").first());

    const table = editor.locator("table[data-z-island]");
    await expect(table).toBeVisible();
    await expect(table.locator("td[data-z-table-cell]")).toHaveCount(9);

    const firstCell = table.locator("td[data-z-table-cell]").first();
    await firstCell.click();
    await page.keyboard.press("/");
    await expect(page.getByRole("menuitem", { name: "Table" })).toHaveCount(0);
    await page.getByRole("menuitem", { name: "Heading 2" }).click();
    await page.keyboard.type("Name", { delay: 20 });
    await expect(firstCell.locator("h2")).toHaveText("Name");

    const tools = page.getByRole("toolbar", { name: "Table tools" });
    await expect(tools).toBeVisible();
    await expect(tools.getByLabel("3 rows and 3 columns")).toBeVisible();

    await tools.getByRole("button", { name: "Add row below" }).click();
    await expect(table.locator("td[data-z-table-cell]")).toHaveCount(12);
    await expect(tools.getByLabel("4 rows and 3 columns")).toBeVisible();

    await tools.getByRole("button", { name: "Add column right" }).click();
    await expect(table.locator("td[data-z-table-cell]")).toHaveCount(16);
    await expect(tools.getByLabel("4 rows and 4 columns")).toBeVisible();

    await tools.getByRole("button", { name: "Delete row" }).click();
    await expect(table.locator("td[data-z-table-cell]")).toHaveCount(12);
    await expect(tools.getByLabel("3 rows and 4 columns")).toBeVisible();

    await tools.getByRole("button", { name: "Delete column" }).click();
    await expect(table.locator("td[data-z-table-cell]")).toHaveCount(9);
    await expect(tools.getByLabel("3 rows and 3 columns")).toBeVisible();

    // The structural commands flush the active cell before changing the table. Waiting for
    // their transaction files before reloading proves this is record state, not only DOM state.
    await expect.poll(() => txnNames(session.rec).length, { timeout: 10_000 }).toBeGreaterThan(before + 4);
    await page.reload();
    await waitUntilReady(page);

    const restored = page.locator("#editor table[data-z-island]");
    await expect(restored.locator("td[data-z-table-cell]")).toHaveCount(9);
    await expect(restored.locator("td[data-z-table-cell]").first().locator("h2")).toHaveText("Name");
  } finally {
    await session.stop();
  }
});

test("deleting a table leaves an editable paragraph behind", async ({ page }) => {
  const session = await open(page);
  try {
    const editor = page.locator("#editor");
    await editor.click();
    await page.keyboard.type("Keep this paragraph", { delay: 20 });
    await insertFromPlus(page, editor.locator("p").first());

    const table = editor.locator("table[data-z-island]");
    await expect(table).toBeVisible();
    await table.locator("td[data-z-table-cell]").first().click();
    await page.getByRole("toolbar", { name: "Table tools" })
      .getByRole("button", { name: "Delete table" })
      .click();

    await expect(table).toHaveCount(0);
    await expect(editor.locator("p")).toHaveCount(2);
    // Delete returns the caret to the owning paragraph; no recovery click should be needed.
    await page.keyboard.type("After deletion", { delay: 20 });
    await expect(editor.locator("p").last()).toHaveText("After deletion");
  } finally {
    await session.stop();
  }
});

test("editing ArrowUp does not bounce focus out of a top-row cell and back", async ({ page }) => {
  const session = await open(page);
  try {
    const editor = page.locator("#editor");
    await editor.focus();
    await page.keyboard.press("/");
    await page.keyboard.type("table");
    await page.keyboard.press("Enter");

    const cells = editor.locator("table[data-z-island] td[data-z-table-cell]");
    for (const [index, value] of ["First", "Second"].entries()) {
      const cell = cells.nth(index);
      await cell.click();
      await page.keyboard.type(value);
      await cell.evaluate((target) => {
        const text = target.querySelector("p")?.firstChild;
        if (!(text instanceof Text)) throw new Error("top-row cell has no text");
        (target as HTMLElement).focus();
        window.getSelection()?.setPosition(text, 2);
        document.body.dataset.tableArrowFocusEscaped = "false";
        const controller = new AbortController();
        document.addEventListener("focusin", (event) => {
          if (event.target instanceof Node && event.target !== target && !target.contains(event.target)) {
            document.body.dataset.tableArrowFocusEscaped = "true";
          }
        }, { capture: true, signal: controller.signal });
        window.setTimeout(() => controller.abort(), 500);
      });

      await page.keyboard.press("ArrowUp");
      await expect(page.locator("body")).toHaveAttribute("data-table-arrow-focus-escaped", "false");
      await expect(cell).toBeFocused();
    }

    const first = cells.first();
    await first.evaluate((cell) => {
      const text = cell.querySelector("p")?.firstChild;
      if (!(text instanceof Text)) throw new Error("first cell has no text");
      (cell as HTMLElement).focus();
      window.getSelection()?.setPosition(text, text.length);
    });
    await page.keyboard.press("Enter");
    await page.keyboard.type("Lower line");
    await expect(first.locator("p")).toHaveCount(2);
    await first.evaluate((cell) => {
      const text = cell.querySelectorAll("p")[1]?.firstChild;
      if (!(text instanceof Text)) throw new Error("lower line has no text");
      window.getSelection()?.setPosition(text, 2);
    });
    await page.keyboard.press("ArrowUp");
    await expect.poll(() => first.evaluate((cell) => {
      const anchor = window.getSelection()?.anchorNode;
      const element = anchor instanceof Element ? anchor : anchor?.parentElement;
      return element?.closest("p") === cell.querySelector("p");
    })).toBe(true);
    await expect(first).toBeFocused();
  } finally {
    await session.stop();
  }
});

test("table insertion and structural tools are reachable without a pointer", async ({ page }) => {
  const session = await open(page);
  try {
    const editor = page.locator("#editor");
    await editor.focus();
    await page.keyboard.press("/");
    await expect(page.getByLabel("Search blocks")).toBeFocused();
    await page.keyboard.type("table");
    await page.keyboard.press("Enter");

    const table = editor.locator("table[data-z-island]");
    await expect(table.locator("td[data-z-table-cell]")).toHaveCount(9);
    await expect(table.locator("td[data-z-table-cell]").first()).toBeFocused();

    await page.keyboard.press("Tab");
    await expect(table.locator("td[data-z-table-cell]").nth(1)).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(table.locator("td[data-z-table-cell]").first()).toBeFocused();

    await page.keyboard.type("Arrow");
    await table.locator("td[data-z-table-cell]").first().evaluate((cell) => {
      const text = cell.querySelector("p")?.firstChild;
      if (!(text instanceof Text)) throw new Error("first table cell has no text");
      (cell as HTMLElement).focus();
      window.getSelection()?.setPosition(text, 2);
    });
    await page.keyboard.press("ArrowDown");
    await expect(table.locator("td[data-z-table-cell]").first()).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(table.locator("td.is-cell-selected")).toHaveCount(1);
    await page.keyboard.press("ArrowDown");
    await expect(table.locator("td[data-z-table-cell]").nth(3)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(table.locator("td[data-z-table-cell]").first()).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(table.locator("td[data-z-table-cell]").nth(1)).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(table.locator("td[data-z-table-cell]").first()).toBeFocused();

    await page.keyboard.press("Enter");
    await expect(table.locator("td.is-cell-selected")).toHaveCount(0);
    await table.locator("td[data-z-table-cell]").first().evaluate((cell) => {
      const text = cell.querySelector("p")?.firstChild;
      if (!(text instanceof Text)) throw new Error("first table cell has no text");
      window.getSelection()?.setPosition(text, 2);
    });
    await page.keyboard.press("ArrowRight");
    await expect(table.locator("td[data-z-table-cell]").first()).toBeFocused();

    await page.keyboard.press("Alt+F10");
    const addRow = page.getByRole("toolbar", { name: "Table tools" })
      .getByRole("button", { name: "Add row below" });
    await expect(addRow).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(table.locator("td[data-z-table-cell]")).toHaveCount(12);

    await page.getByRole("toolbar", { name: "Table tools" })
      .getByRole("button", { name: "Select table" })
      .click();
    await expect(table).toHaveClass(/is-table-selected/);
    await expect.poll(() => page.evaluate(() => {
      const selection = window.getSelection();
      return document.activeElement instanceof HTMLTableElement
        && selection?.rangeCount === 0;
    })).toBe(true);
  } finally {
    await session.stop();
  }
});

test("a whole-table selection is atomic and Delete removes it as one undoable block", async ({ page }) => {
  const session = await open(page);
  try {
    const editor = page.locator("#editor");
    await editor.focus();
    await page.keyboard.press("/");
    await page.keyboard.type("table");
    await page.keyboard.press("Enter");
    const table = editor.locator("table[data-z-island]");
    await expect(table).toBeVisible();

    await page.getByRole("toolbar", { name: "Table tools" })
      .getByRole("button", { name: "Select table" })
      .click();
    await expect(table).toHaveClass(/is-table-selected/);
    await page.keyboard.press("Delete");
    await expect(table).toHaveCount(0);

    await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
    await expect(editor.locator("table[data-z-island]")).toBeVisible();
  } finally {
    await session.stop();
  }
});

test("table outline, gutter, and Shift+Down select the table without a text range; Enter creates prose below", async ({ page }) => {
  const session = await open(page);
  try {
    const editor = page.locator("#editor");
    await editor.click();
    await page.keyboard.type("Before");
    await insertFromPlus(page, editor.locator("p").first());
    const table = editor.locator("table[data-z-island]");
    const before = editor.locator(":scope > [data-z]").filter({ hasText: "Before" }).first();
    await expect(table).toBeVisible();

    await before.evaluate((block) => {
      const text = block.firstChild;
      if (!(text instanceof Text)) throw new Error("preceding paragraph has no text");
      (block.parentElement as HTMLElement).focus();
      window.getSelection()?.setPosition(text, text.length);
    });
    await page.keyboard.press("Shift+ArrowDown");
    await expect(table).toHaveClass(/is-table-selected/);
    await expect.poll(() => page.evaluate(() => window.getSelection()?.rangeCount)).toBe(0);

    const box = await table.boundingBox();
    if (box === null) throw new Error("table outline did not render");
    await before.click();
    await page.mouse.click(box.x + 2, box.y + box.height / 2);
    await expect(table).toHaveClass(/is-table-selected/);
    await expect.poll(() => page.evaluate(() => window.getSelection()?.rangeCount)).toBe(0);

    await before.click();
    await page.mouse.click(box.x - 5, box.y + box.height / 2);
    await expect(table).toHaveClass(/is-table-selected/);
    await expect.poll(() => page.evaluate(() => ({
      rangeCount: window.getSelection()?.rangeCount,
      tableFocused: document.activeElement instanceof HTMLTableElement,
    }))).toEqual({ rangeCount: 0, tableFocused: true });

    await page.keyboard.press("Enter");
    await page.keyboard.type("After");
    await expect.poll(() => table.evaluate((node) => {
      const owner = node.closest<HTMLElement>("[data-z]");
      return owner?.nextElementSibling?.textContent;
    })).toBe("After");
  } finally {
    await session.stop();
  }
});

test("Shift+Down extends an existing prose selection through the table but not the following document", async ({ page }) => {
  const session = await open(page);
  try {
    const editor = page.locator("#editor");
    await editor.click();
    await page.keyboard.type("Before");
    await insertFromPlus(page, editor.locator("p").first());
    const table = editor.locator("table[data-z-island]");
    await page.getByRole("toolbar", { name: "Table tools" })
      .getByRole("button", { name: "Select table" })
      .click();
    await page.keyboard.press("Enter");
    await page.keyboard.type("After");

    await table.evaluate((node) => {
      const block = document.querySelector<HTMLElement>("#editor > [data-z]");
      if (block === null) throw new Error("preceding paragraph is missing");
      const text = block.firstChild;
      if (!(text instanceof Text)) throw new Error("preceding paragraph has no text");
      (block.parentElement as HTMLElement).focus();
      const parent = node.parentNode;
      if (parent === null) throw new Error("table has no parent");
      window.getSelection()?.setBaseAndExtent(text, 0, parent, [...parent.childNodes].indexOf(node));
    });
    await page.keyboard.press("Shift+ArrowDown");

    await expect.poll(() => table.evaluate((node) => {
      const selection = window.getSelection();
      if (selection === null || selection.rangeCount !== 1) return null;
      const range = selection.getRangeAt(0);
      const owner = node.closest<HTMLElement>("[data-z]");
      const after = owner?.nextElementSibling ?? null;
      return {
        includesTable: range.intersectsNode(node),
        includesAfter: after === null ? true : range.intersectsNode(after),
      };
    })).toEqual({ includesTable: true, includesAfter: false });
  } finally {
    await session.stop();
  }
});

test("a custom question answer inside a table cell becomes the visible chosen option", async ({ page }) => {
  const session = await open(page);
  try {
    const editor = page.locator("#editor");
    await editor.focus();
    await page.keyboard.press("/");
    await page.keyboard.type("table");
    await page.keyboard.press("Enter");

    const firstCell = editor.locator("td[data-z-table-cell]").first();
    await expect(firstCell).toBeFocused();
    await page.keyboard.press("/");
    await page.keyboard.type("question");
    await page.keyboard.press("Enter");
    const card = firstCell.locator("[data-z-question]");
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("data-z-question", "open");
    await page.keyboard.type("Which route?");
    await expect(card).toContainText("Which route?");

    await card.getByRole("button", { name: "Give another answer" }).click();
    const other = card.getByRole("textbox", { name: "Other answer" });
    await other.fill("Take the tunnel");
    await other.press("Enter");
    await expect(card).toHaveAttribute("data-z-question", "decided");
    await expect(card.locator('[data-z-chosen="true"]')).toHaveCount(1);
    await expect(card.locator('[data-z-chosen="true"]')).toContainText("Take the tunnel");
  } finally { await session.stop(); }
});

test("Tab from the final table cell appends an editable row", async ({ page }) => {
  const session = await open(page);
  try {
    const editor = page.locator("#editor");
    await editor.focus();
    await page.keyboard.press("/");
    await page.keyboard.type("table");
    await page.keyboard.press("Enter");

    const table = editor.locator("table[data-z-island]");
    const cells = table.locator("td[data-z-table-cell]");
    await expect(cells).toHaveCount(9);
    await expect(cells.first()).toBeFocused();
    for (let index = 0; index < 9; index++) await page.keyboard.press("Tab");

    await expect(cells).toHaveCount(12);
    await expect(cells.nth(9)).toBeFocused();
    await page.keyboard.type("Still editable");
    await expect(cells.nth(9)).toContainText("Still editable");
  } finally {
    await session.stop();
  }
});

test("rectangular selection merges cells without losing covered content, and split restores it", async ({ page }) => {
  const session = await open(page);
  try {
    const editor = page.locator("#editor");
    await editor.click();
    await page.keyboard.type("Merge fixture");
    await insertFromPlus(page, editor.locator("p").first());
    const table = editor.locator("table[data-z-island]");
    const first = table.locator("td[data-z-table-cell]").nth(0);
    const second = table.locator("td[data-z-table-cell]").nth(1);
    const fourth = table.locator("td[data-z-table-cell]").nth(3);
    const fifth = table.locator("td[data-z-table-cell]").nth(4);
    for (const [cell, value] of [[first, "Alpha"], [second, "Beta"], [fourth, "Gamma"], [fifth, "Delta"]] as const) {
      await cell.click();
      await page.keyboard.type(value);
    }

    await first.click();
    await fifth.click({ modifiers: ["Shift"] });
    await expect(table.locator("td.is-cell-selected")).toHaveCount(4);
    const tools = page.getByRole("toolbar", { name: "Table tools" });
    await tools.getByRole("button", { name: "Merge selected cells" }).click();

    await expect(table.locator("td[data-z-table-cell]")).toHaveCount(6);
    await expect(table.locator("td[data-z-table-cell]").first()).toHaveAttribute("colspan", "2");
    await expect(table.locator("td[data-z-table-cell]").first()).toHaveAttribute("rowspan", "2");
    const mergedSlots = table.locator("td[data-z-table-cell]").first().locator(":scope > .z-table-merged-slot");
    await expect(mergedSlots).toHaveCount(4);
    await expect(mergedSlots).toHaveText(["Alpha", "Beta", "Gamma", "Delta"]);
    const slotPresentation = await mergedSlots.evaluateAll((slots) => slots.map((slot, index) => {
      const style = getComputedStyle(slot);
      const previous = index === 0 ? null : slots[index - 1]!.getBoundingClientRect();
      const current = slot.getBoundingClientRect();
      return {
        borderTopWidth: style.borderTopWidth,
        gapFromPrevious: previous === null ? 0 : current.top - previous.bottom,
      };
    }));
    expect(slotPresentation.slice(1).every(({ borderTopWidth, gapFromPrevious }) =>
      borderTopWidth === "0px" && gapFromPrevious < 2)).toBe(true);

    const undo = process.platform === "darwin" ? "Meta+z" : "Control+z";
    const redo = process.platform === "darwin" ? "Meta+Shift+z" : "Control+Shift+z";
    await table.locator("td[data-z-table-cell]").first().click();
    await page.keyboard.press(undo);
    await expect(table.locator("td[data-z-table-cell]")).toHaveCount(9);
    await expect(table.locator("td[data-z-table-cell]").nth(0)).toHaveText("Alpha");
    await expect(table.locator("td[data-z-table-cell]").nth(1)).toHaveText("Beta");
    await expect(table.locator("td[data-z-table-cell]").nth(3)).toHaveText("Gamma");
    await expect(table.locator("td[data-z-table-cell]").nth(4)).toHaveText("Delta");
    await page.keyboard.press(redo);
    await expect(table.locator("td[data-z-table-cell]")).toHaveCount(6);
    await expect(table.locator("td[data-z-table-cell]").first()).toContainText("Delta");

    await tools.getByRole("button", { name: "Split merged cell" }).click();

    await expect(table.locator("td[data-z-table-cell]")).toHaveCount(9);
    await expect(table.locator("td[data-z-table-cell]").nth(0)).toHaveText("Alpha");
    await expect(table.locator("td[data-z-table-cell]").nth(1)).toHaveText("Beta");
    await expect(table.locator("td[data-z-table-cell]").nth(3)).toHaveText("Gamma");
    await expect(table.locator("td[data-z-table-cell]").nth(4)).toHaveText("Delta");
    await table.locator("td[data-z-table-cell]").first().click();
    await page.keyboard.press(undo);
    await expect(table.locator("td[data-z-table-cell]")).toHaveCount(6);
    await expect(table.locator("td[data-z-table-cell]").first()).toContainText("Delta");
    await page.keyboard.press(redo);
    await expect(table.locator("td[data-z-table-cell]")).toHaveCount(9);
  } finally {
    await session.stop();
  }
});

test("dragging across cells creates a rectangular selection", async ({ page }) => {
  const session = await open(page);
  try {
    const editor = page.locator("#editor");
    await editor.click();
    await page.keyboard.type("Drag fixture");
    await insertFromPlus(page, editor.locator("p").first());
    const table = editor.locator("table[data-z-island]");
    const first = table.locator("td[data-z-table-cell]").nth(0);
    const fifth = table.locator("td[data-z-table-cell]").nth(4);
    const start = await first.boundingBox();
    const end = await fifth.boundingBox();
    if (start === null || end === null) throw new Error("table cells did not render");

    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 5 });
    await page.mouse.up();

    await expect(table.locator("td.is-cell-selected")).toHaveCount(4);
    await expect(page.getByRole("toolbar", { name: "Table tools" })
      .getByRole("button", { name: "Merge selected cells" })).toBeEnabled();
  } finally {
    await session.stop();
  }
});
