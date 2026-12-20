import { test, expect } from "@playwright/test";
import { home } from "./harness.js";

// showDeleted slice: track-changes as a READING. The playground renders a read-only
// #track-changes panel = project(liveDoc, …, {showDeleted:true}) beside the live
// #editor. Deleting text in the live editor makes it reappear struck-through, coloured
// by its DELETER, in the panel — while the live editor's own DOM stays free of <del>.
// The seeded doc's trailing blockquote is "Local wrote this. Remote wrote this."; the
// LOCAL peer is "user" (mount()'s default), so text it deletes is del[data-deleted-by="user"],
// which the playground's CSS colours.

// What this page exposes on window, typed for this file only (a global declaration would meet every other spec's).
declare const window: Window & Page.Hooks;
declare namespace Page {
  interface Hooks {
    __probe: { escapes(): number; bailed(): number };
  }
}

test("deleting live text surfaces it struck-through & deleter-coloured in the read-only panel; the live editor has no <del>; 0 escapes", async ({ page }) => {
  // `?track=1` opts this automated run into the track-changes panel (see playground.ts's
  // `wantsTrackChanges` — the panel is live for humans and for this test, but stays empty
  // under the other automated suites so it can't perturb their native Home/End caret nav).
  await page.goto("/playground.html?track=1");
  const editor = page.locator("#editor");
  const panel = page.locator("#track-changes");

  // baseline: nothing deleted yet, so no <del> anywhere.
  await expect(editor.locator("del")).toHaveCount(0);
  await expect(panel.locator("del")).toHaveCount(0);

  // select the leading word "Local" in the two-author blockquote and delete it.
  const para = editor.locator("blockquote", { hasText: "Remote wrote this." });
  await para.click();
  await page.keyboard.press(home); // caret to start of the blockquote's line
  // select "Local" (5 chars) with the keyboard, then delete.
  for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Delete");

  // the panel now shows the deleted "Local" struck-through, coloured by the local
  // peer "user" (data-deleted-by="user"). Poll — the panel re-renders on the doc subscribe.
  const struck = panel.locator('del[data-deleted-by="user"]');
  await expect.poll(() => struck.count()).toBeGreaterThan(0);
  // the colour the playground's attribute selector gives the local deleter, as the class gave it.
  await expect(struck.first()).toHaveCSS("text-decoration-color", "rgba(181, 84, 26, 0.6)");
  await expect(panel.locator("del[class]")).toHaveCount(0);
  await expect.poll(() => struck.first().evaluate((el) => el.textContent)).toBe("Local");

  // the live editor's own DOM has NO <del> — deletions stay invisible in the editable
  // surface; the panel is the only place they surface.
  await expect(editor.locator("del")).toHaveCount(0);
  // and the live editor's blockquote no longer shows "Local".
  await expect.poll(() => para.evaluate((el) => el.textContent)).toBe(" wrote this. Remote wrote this.");

  const escapes = await page.evaluate(() => window.__probe.escapes());
  const bailed = await page.evaluate(() => window.__probe.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});

// Guard the gating contract (see playground.ts's `wantsTrackChanges`): under automation
// WITHOUT `?track`, the panel must stay EMPTY. This is what keeps the panel from
// perturbing the other suites' native Home/End caret nav. If a future playwright.config
// change ever made `navigator.webdriver` read false under automation (e.g. a stealth
// flag), the panel would silently populate everywhere and reintroduce that regression —
// this test fails FIRST, with a direct pointer to the cause, instead of a mystery
// bisection across toolbar/decoration.
test("track-changes panel stays empty under automation without ?track (the isolation contract)", async ({ page }) => {
  await page.goto("/playground.html"); // no ?track
  const panel = page.locator("#track-changes");
  await expect(panel).toHaveCount(1); // the container exists
  await expect(panel.locator("*")).toHaveCount(0); // …but is never populated under automation
});
