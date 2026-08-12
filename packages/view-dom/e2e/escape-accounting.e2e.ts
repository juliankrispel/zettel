import { test, expect } from "@playwright/test";

// TASK 0 MEASUREMENT, not a behavioral gate. It exists to answer one question with a
// number: does `escapes()` see a DOM mutation made during a composition when the
// mutation and the compositionend are in SEPARATE tasks (as they are for a real
// keyboard), rather than the same one (as they are in m1-ime.e2e.ts)?
//
// It asserts only the thing being measured, and it is expected to CHANGE meaning in
// Task 4 when the counter is split. Read its recorded number in the plan's Task 0
// notes before touching it.
declare global {
  interface Window {
    __zettel: { materialize(): string; escapes(): number };
  }
}

test.describe("Task 0: escape accounting across task boundaries", () => {
  test("a composition mutation in its OWN task is visible to escapes()", async ({ page }) => {
    await page.goto("/m1-ime-fixture.html");

    // Task 1: start the composition and place the caret.
    await page.evaluate(() => {
      const p = document.querySelectorAll("p")[0]!;
      const range = document.createRange();
      range.setStart(p.firstChild!, 3);
      range.collapse(true);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    });

    // Task 2: the DOM mutation, ALONE in its own task -- so the observer's microtask
    // checkpoint runs before anything drains it.
    await page.evaluate(() => {
      const p = document.querySelectorAll("p")[0]!;
      p.firstChild!.textContent = "oneあ";
    });

    const midComposition = await page.evaluate(() => window.__zettel.escapes());
    console.log(`MEASURED escapes() mid-composition, separate task: ${midComposition}`);
    expect(midComposition).toBeGreaterThan(0);
  });
});
