import { test, expect } from "@playwright/test";

// M1's G-A5: a real browser confirms the composition wiring in mount.ts
// (composition.ts's gate + mount.ts's onCompositionStart/onCompositionEnd,
// Tasks 2-6) behaves as mount.composition.test.ts's jsdom pins claim --
// jsdom never fires real compositionstart/compositionend semantics, so this
// is the one place that risk actually gets killed. Fixture:
// ../demo/m1-ime-fixture.ts, doc shape borrowed verbatim from
// mount.composition.test.ts's `twoParas()`. The fixture is kept deliberately minimal.
// What this page exposes on window, typed for this file only (a global declaration would meet every other spec's).
declare const window: Window & Page.Hooks;
declare namespace Page {
  interface Hooks {
    __zettel: {
      materialize(): string;
      escapes(): number;
      composedMutations(): number;
      crossBlockDeclines(): number;
      staleMapDeclines(): number;
      // Fix round 1: REQUIRED `kind` discriminant -- see mount.ts's DivergenceEntry doc
      // comment for why an optional one would let `[]` mean two different things.
      divergence(): (
        | { kind: "diverged"; blockId: string; domText: string; modelText: string }
        | { kind: "unchecked"; blockId: string; modelText: string }
      )[];
    };
  }
}

test.describe("M1 G-A5: composition in a real browser", () => {
  test("Compose 'あ' after 'one'; the composed run lands in the model, no DOM escape", async ({ page }) => {
    await page.goto("/m1-ime-fixture.html");

    const before = await page.evaluate(() => window.__zettel.materialize());
    expect(before).toBe(" one two");

    await page.evaluate(() => {
      const p = document.querySelectorAll("p")[0]!;
      const range = document.createRange();
      range.setStart(p.firstChild!, 3); // caret after "one"
      range.collapse(true);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);

      p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      // The browser writes the composed character into the DOM during
      // composition; simulated here the same way mount.composition.test.ts
      // simulates it for jsdom (real Chromium does this natively for a real
      // IME, but Playwright's page.evaluate can't drive a real IME either).
      p.firstChild!.textContent = "oneあ";
      const r2 = document.createRange();
      r2.setStart(p.firstChild!, 4); // caret after the composed run
      r2.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r2);
      p.dispatchEvent(new CompositionEvent("compositionend", { data: "あ", bubbles: true }));
    });

    const materialized = await page.evaluate(() => window.__zettel.materialize());
    expect(materialized).toBe(" oneあ two");

    // Re-dispositioned by the counter split. This used to read 0 for an artifact reason
    // (same-task shape: no microtask checkpoint ran, and the compositionend drain wiped
    // the record -- measured in escape-accounting.e2e.ts). It now reads 0 because
    // composition-window mutations are counted as composedMutations, which is what a
    // composition is SUPPOSED to produce.
    const escapes = await page.evaluate(() => window.__zettel.escapes());
    expect(escapes).toBe(0);
    const composed = await page.evaluate(() => window.__zettel.composedMutations());
    expect(composed).toBeGreaterThan(0);
  });
});
