import { test, expect } from "@playwright/test";

// WHAT THIS PROVES, AND WHAT IT DOES NOT.
//
// It proves the composition inverter did not BREAK -- a scripted composition, driven with
// its mutations in separate tasks (the shape a real keyboard produces, and the shape Task 0
// measured against), still lands correctly in the model, with an empty divergence reading.
//
// IT DOES NOT PROVE THAT GBOARD BEHAVES. Every composition here is synthesized by
// dispatchEvent, which is not an IME: the real thing produces non-cancelable beforeinput,
// unreliable data, and mutation timing no script reproduces. A GREEN RUN HERE CANNOT
// DISCHARGE THE ACTIVATION CRITERION in the slice spec -- only a real device pass can
// (docs/gboard-device-runsheet.md, written by the next task in this slice).
//
// If you are reading this green eighteen months from now and wondering whether the device
// pass happened: it did not happen here. This file cannot tell you that; go read the
// runsheet and its recorded outcome.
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
      divergence(): (
        | { kind: "diverged"; blockId: string; domText: string; modelText: string }
        | { kind: "unchecked"; blockId: string; modelText: string }
      )[];
    };
  }
}

// Drives one composition as a sequence of SEPARATE tasks: a compositionstart evaluate, then
// each DOM state of `states` in its OWN evaluate, then a compositionend evaluate. This is the
// entire methodological point of this file -- separate `page.evaluate` calls are separate
// browser tasks, so the MutationObserver's microtask checkpoint runs between each mutation,
// the same way it does for a real keyboard. `m1-ime.e2e.ts` drives its whole composition in
// ONE evaluate; that single-task shape is why its `escapes()` reads 0 for an artifact reason
// rather than a real one (measured in escape-accounting.e2e.ts). `data` is threaded through
// to shape a realistic CompositionEvent, but mount.ts's onCompositionEnd takes no `e`/`e.data`
// parameter at all (fix round 1, "e.data is not an input to the edit") -- the committed net
// effect is always the diff between the model's block text and the DOM's block text at
// compositionend, never the event's `data` field. So what determines each test's expected
// materialized string is the LAST entry of `states`, not `data`.
const compose = async (page: import("@playwright/test").Page, states: string[], data: string) => {
  await page.evaluate(() => {
    const p = document.querySelectorAll("p")[0]!;
    const r = document.createRange();
    r.setStart(p.firstChild!, p.firstChild!.textContent!.length);
    r.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  });
  for (const state of states) {
    await page.evaluate((text) => {
      const p = document.querySelectorAll("p")[0]!;
      p.firstChild!.textContent = text;
    }, state);
  }
  await page.evaluate((d) => {
    const p = document.querySelectorAll("p")[0]!;
    const r = document.createRange();
    r.setStart(p.firstChild!, p.firstChild!.textContent!.length);
    r.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    p.dispatchEvent(new CompositionEvent("compositionend", { data: d, bubbles: true }));
  }, data);
};

test.describe("Gboard scripted-composition regression (separate-task mutations)", () => {
  test("multi-keystroke insert lands as the net effect", async ({ page }) => {
    await page.goto("/m1-ime-fixture.html");
    await compose(page, ["oneh", "onehe", "onehel", "onehell", "onehello"], "hello");

    expect(await page.evaluate(() => window.__zettel.materialize())).toBe(" onehello two");
    expect(await page.evaluate(() => window.__zettel.divergence())).toEqual([]);
    // The whole point of the separate-task shape: prove the observer actually saw
    // composing-window traffic across those tasks (not that this test happened to no-op).
    expect(await page.evaluate(() => window.__zettel.composedMutations())).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.__zettel.crossBlockDeclines())).toBe(0);
    expect(await page.evaluate(() => window.__zettel.staleMapDeclines())).toBe(0);
  });

  test("autocorrect whole-word swap does not duplicate the word", async ({ page }) => {
    await page.goto("/m1-ime-fixture.html");
    // "one" -> compose "helo" -> autocorrect swaps the whole word to "hello". The historical
    // defect this guards (mount.ts's onCompositionEnd comment, "duplicates instead of
    // replacing"): an implementation that APPENDS the composed text instead of diffing the
    // whole block against the model would land "onehelohello", not "onehello".
    await compose(page, ["oneh", "onehe", "onehel", "onehelo", "onehello"], "hello");

    expect(await page.evaluate(() => window.__zettel.materialize())).toBe(" onehello two");
    expect(await page.evaluate(() => window.__zettel.divergence())).toEqual([]);
    expect(await page.evaluate(() => window.__zettel.composedMutations())).toBeGreaterThan(0);
  });

  test("mid-word backspace during composition lands as the net effect", async ({ page }) => {
    await page.goto("/m1-ime-fixture.html");
    // The documented corruptor: compose "hello", backspace to "hell", recompose to "help".
    await compose(page, ["oneh", "onehe", "onehel", "onehell", "onehello", "onehell", "onehelp"], "help");

    expect(await page.evaluate(() => window.__zettel.materialize())).toBe(" onehelp two");
    expect(await page.evaluate(() => window.__zettel.divergence())).toEqual([]);
    expect(await page.evaluate(() => window.__zettel.composedMutations())).toBeGreaterThan(0);
  });
});
