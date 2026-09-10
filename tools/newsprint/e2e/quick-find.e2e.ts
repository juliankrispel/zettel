import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { startSession, txnNames, waitUntilReady, zettel } from "./harness.ts";

// ONE KEYBOARD JOURNEY THROUGH THE REAL SHELF.
//
// Unit tests own ranking and DOM semantics. This gate owns the seams they cannot see: Cmd/Ctrl+P
// beating the browser's Print command, the dynamic shelf finding a record born after the server,
// focus returning to the editor on dismissal, a real result link carrying `?as=`, and the whole
// reader-local interaction leaving the append-only record untouched.
test("Cmd/Ctrl+P quick-finds another document without writing the one being read", async ({ page }) => {
  const s = await startSession({ prefix: "newsprint-quick-find-e2e-", seat: "agent" });
  try {
    await page.addInitScript(() => {
      const animate = Element.prototype.animate;
      const win = window as typeof window & { __shelfMotion: { className: string; duration: number }[] };
      win.__shelfMotion = [];
      Element.prototype.animate = function (frames, options) {
        const duration = typeof options === "number" ? options : Number(options?.duration ?? 0);
        win.__shelfMotion.push({ className: this.getAttribute("class") ?? "", duration });
        return animate.call(this, frames, options);
      };
    });
    const roadmap = join(s.home, "roadmap.zettel");
    const born = zettel(["init", roadmap, "--agent", s.seat], s.home);
    expect(born.status, born.stderr || born.stdout).toBe(0);

    await page.goto(s.url);
    await waitUntilReady(page);
    const editor = page.locator("#editor");
    await editor.focus();
    const before = txnNames(s.rec);

    await page.keyboard.press("ControlOrMeta+p");
    if (process.env["ZETTEL_PAPER_RECEIPTS"] === "1") {
      await page.evaluate(() => {
        for (const animation of document.getAnimations()) {
          animation.pause();
          animation.currentTime = Number(animation.effect?.getTiming().duration ?? 0) / 2;
        }
      });
      await page.screenshot({ path: "/private/tmp/shelf-motion-open.png", fullPage: true });
      await page.evaluate(() => { for (const animation of document.getAnimations()) animation.finish(); });
    }
    const query = page.getByRole("combobox", { name: "Quick find a document" });
    await expect(query).toBeVisible();
    await expect(query).toBeFocused();
    await expect(page.locator("#shelf-link")).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#left-pane")).toHaveAttribute("aria-hidden", "false");
    await expect.poll(() => page.evaluate(() =>
      (window as typeof window & { __shelfMotion: { className: string; duration: number }[] }).__shelfMotion
        .filter(({ className }) => className.includes("measure")).map(({ duration }) => duration)))
      .toContain(220);
    expect(await page.locator("#left-pane").evaluate((pane) => getComputedStyle(pane).transitionDuration))
      .toContain("0.22s");

    await query.fill("not-on-this-shelf");
    await expect(page.locator(".documents-no-matches")).toContainText("not-on-this-shelf");
    expect(txnNames(s.rec), "filtering the shelf wrote the record").toEqual(before);

    await page.keyboard.press("Escape");
    await expect(page.locator("#left-pane")).toHaveAttribute("aria-hidden", "true");
    await expect.poll(() => page.evaluate(() =>
      (window as typeof window & { __shelfMotion: { className: string; duration: number }[] }).__shelfMotion
        .filter(({ className }) => className.includes("measure")).length)).toBe(2);
    await expect(editor).toBeFocused();
    expect(txnNames(s.rec), "dismissing Quick Find wrote the record").toEqual(before);

    // Reopening selects the remembered query, so ordinary typing replaces it rather than
    // appending to a stale search. The server discovers `roadmap.zettel` without a restart.
    await page.keyboard.press("ControlOrMeta+p");
    await expect(query).toBeFocused();
    await page.keyboard.type("road");
    await expect(query).toHaveValue("road");

    const result = page.locator("a.documents-row.is-active");
    await expect(result).toHaveCount(1);
    await expect(result.locator(".documents-row-name")).toHaveText("roadmap");
    await expect(result).toHaveAttribute("href", `/roadmap/?as=${encodeURIComponent(s.seat)}`);

    await page.keyboard.press("Enter");
    await waitUntilReady(page);
    expect(new URL(page.url()).pathname).toBe("/roadmap/");
    expect(new URL(page.url()).searchParams.get("as")).toBe(s.seat);
    expect(txnNames(s.rec), "following a shelf link wrote the document left behind").toEqual(before);
  } finally {
    await s.stop();
  }
});
