import { test, expect } from "@playwright/test";

// TASK 0 MEASUREMENT, not a behavioral gate. It exists to answer one question with a
// number: does `escapes()` see a DOM mutation made during a composition when the
// mutation and the compositionend are in SEPARATE tasks (as they are for a real
// keyboard), rather than the same one (as they are in m1-ime.e2e.ts)?
//
// It asserted only the thing being measured, and it CHANGED MEANING in Task 4 when the
// counter was split, exactly as flagged above. Task 0 measured escapes()===1 here: the
// observer's microtask checkpoint ran (separate task) before anything drained it, and at
// that point `escapes` was the ONLY counter a composing-window mutation could land in.
// Now `gate.composing()` routes it to `composedMutations` instead -- correctly, since
// this mutation genuinely happens inside an open composition (compositionend is never
// dispatched in this test) and composing-window traffic is expected, not an escape. So
// `escapes()` now reads 0 for a real reason, and `composedMutations()` carries the count
// that used to (mis)report as an escape.
// What this page exposes on window, typed for this file only (a global declaration would meet every other spec's).
declare const window: Window & Page.Hooks;
declare namespace Page {
  interface Hooks {
    __zettel: {
      materialize(): string; escapes(): number;
      composedMutations(): number; crossBlockDeclines(): number;
      divergence(): (
        | { kind: "diverged"; blockId: string; domText: string; modelText: string }
        | { kind: "unchecked"; blockId: string; modelText: string }
      )[];
    };
  }
}

test.describe("Task 0: escape accounting across task boundaries", () => {
  test("a composition mutation in its OWN task is counted as composedMutations, not escapes", async ({ page }) => {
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
    // checkpoint runs before anything drains it. compositionend is deliberately never
    // dispatched: gate.composing() is still true when the observer callback fires.
    await page.evaluate(() => {
      const p = document.querySelectorAll("p")[0]!;
      p.firstChild!.textContent = "oneあ";
    });

    const midComposition = await page.evaluate(() => window.__zettel.escapes());
    const composed = await page.evaluate(() => window.__zettel.composedMutations());
    console.log(`MEASURED escapes()=${midComposition} composedMutations()=${composed} mid-composition, separate task`);
    expect(midComposition).toBe(0);
    expect(composed).toBeGreaterThan(0);
  });
});
