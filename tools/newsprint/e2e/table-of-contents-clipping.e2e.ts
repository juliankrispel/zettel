import { expect, test } from "@playwright/test";
import { startSession, waitUntilReady, zettel } from "./harness.ts";

test("the scrolling wide contents list keeps every title reachable and advertises its overflow", async ({ page }) => {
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

    const earlier = page.getByRole("button", { name: "Show earlier sections" });
    const later = page.getByRole("button", { name: "Show later sections" });
    await expect(earlier).toBeHidden();
    await expect(later, "a clipped title must read as scrollable, not broken").toBeVisible();

    await later.click();
    await expect(earlier).toBeVisible();
    await expect.poll(() => page.locator(".contents-list").evaluate((list) => list.scrollTop))
      .toBeGreaterThan(0);
    await page.locator(".contents-list").evaluate((list) => {
      list.scrollTop = list.scrollHeight;
      list.dispatchEvent(new Event("scroll"));
    });
    await expect(later).toBeHidden();

    const finalLink = page.locator(".contents-link").last();
    const finalGeometry = await Promise.all([
      page.locator(".contents-list").boundingBox(),
      finalLink.boundingBox(),
    ]);
    expect(finalGeometry[0]).not.toBeNull();
    expect(finalGeometry[1]).not.toBeNull();
    expect(finalGeometry[1]!.y + finalGeometry[1]!.height)
      .toBeLessThanOrEqual(finalGeometry[0]!.y + finalGeometry[0]!.height + 0.5);
  } finally {
    await s.stop();
  }
});

test("the contents outline starts at the top of the document gutter", async ({ page }) => {
  const s = await startSession({ prefix: "contents-placement-e2e-", seat: "agent" });
  try {
    const appended = zettel(["--agent", s.seat, "append", s.rec, "## Section"], s.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);

    await page.setViewportSize({ width: 1280, height: 562 });
    await page.goto(s.url);
    await waitUntilReady(page);
    await expect(page.locator(".contents-link")).toHaveCount(1);
    await page.getByRole("button", { name: "Collapse contents" }).click();

    const placement = await page.evaluate(() => {
      const contents = document.querySelector<HTMLElement>("#contents")!;
      const measure = document.querySelector<HTMLElement>(".measure")!;
      return {
        actual: contents.getBoundingClientRect().top,
        expected: measure.getBoundingClientRect().top
          + parseFloat(getComputedStyle(measure).paddingTop)
          + parseFloat(getComputedStyle(contents).top),
      };
    });
    expect(Math.abs(placement.actual - placement.expected)).toBeLessThan(1);
  } finally {
    await s.stop();
  }
});
