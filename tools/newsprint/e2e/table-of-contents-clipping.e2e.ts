import { expect, test } from "@playwright/test";
import { startSession, waitUntilReady, zettel } from "./harness.ts";

test("the scrolling wide contents list does not clip title endings", async ({ page }) => {
  const s = await startSession({ prefix: "contents-clipping-e2e-", seat: "agent" });
  try {
    const titles = [
      "Pass 1 — the schema",
      "Pass 2 — the layout",
      "Pass 3 — the judgment",
      "Every claim, and its proof",
      "Try to break it",
      ...Array.from({ length: 15 }, (_, index) => `Supporting passage ${index + 1} with a title`),
    ];
    const appended = zettel([
      "--agent", s.seat, "append", s.rec,
      titles.map((title) => `## ${title}`).join("\n\n"),
    ], s.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);

    await page.setViewportSize({ width: 1280, height: 562 });
    await page.goto(s.url);
    await waitUntilReady(page);
    await expect(page.locator(".contents-link")).toHaveCount(titles.length);

    const geometry = await page.evaluate(() => {
      const list = document.querySelector<HTMLElement>(".contents-list")!;
      const listBox = list.getBoundingClientRect();
      const clipped = [...list.querySelectorAll<HTMLElement>(".contents-link")]
        .filter((link) => link.getBoundingClientRect().right > listBox.right + 0.5)
        .map((link) => link.textContent ?? "");
      return {
        clientWidth: list.clientWidth,
        scrollWidth: list.scrollWidth,
        clientHeight: list.clientHeight,
        scrollHeight: list.scrollHeight,
        overflowX: getComputedStyle(list).overflowX,
        clipped,
      };
    });

    expect(geometry.scrollHeight, "fixture: the contents list must have a vertical scrollbar")
      .toBeGreaterThan(geometry.clientHeight);
    expect(geometry.overflowX, "fixture: vertical scrolling must exercise the clipping axis")
      .toBe("auto");
    expect(geometry.clipped, `links cross the contents clip edge: ${geometry.clipped.join(", ")}`)
      .toEqual([]);
    expect(
      geometry.scrollWidth,
      `contents needs ${geometry.scrollWidth - geometry.clientWidth}px of hidden horizontal space`,
    ).toBeLessThanOrEqual(geometry.clientWidth);
  } finally {
    s.stop();
  }
});
