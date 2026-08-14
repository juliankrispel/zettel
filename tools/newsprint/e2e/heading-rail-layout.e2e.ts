import { expect, test } from "@playwright/test";
import { startSession, waitUntilReady, zettel } from "./harness.ts";

test("headings stay inside the reading column beside the thread rail", async ({ page }) => {
  const s = await startSession({ prefix: "heading-rail-layout-e2e-", seat: "agent" });
  try {
    const heading = "Table grid geometry validation — PR 13988";
    const appended = zettel([
      "--agent", s.seat, "append", s.rec,
      `# ${heading}\n\nPR 13988 adds seven table rules to the content-model validator.`,
    ], s.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);

    const handles = zettel(["read", s.rec, "--handles"], s.home).stdout;
    const headingLine = handles.split("\n").find((line) => line.includes(heading));
    expect(headingLine, `no block contains ${JSON.stringify(heading)}:\n${handles}`).toBeTruthy();
    const headingHandle = headingLine!.trim().split(/\s+/)[0]!;

    const commented = zettel([
      "--agent", s.seat, "comment", s.rec, headingHandle,
      "A nearby thread must remain outside the document's reading column.",
    ], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);

    // Begin in the band from the report, then sweep the complete right-rail range and one wider
    // desktop. At 900px the rail moves left; at 1152px an opened Margin would begin to dock.
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto(s.url);
    await waitUntilReady(page);

    const card = page.locator("#rail > .rail-card").first();
    await expect(card).toBeVisible({ timeout: 10_000 });
    for (const width of [901, 1024, 1151, 1440]) {
      await page.setViewportSize({ width, height: 768 });
      const geometry = await page.evaluate(() => {
        const headingBox = document.querySelector("#editor h1")!.getBoundingClientRect();
        const cardBox = document.querySelector("#rail > .rail-card")!.getBoundingClientRect();
        return {
          headingRight: headingBox.right,
          cardLeft: cardBox.left,
          overlap: headingBox.right - cardBox.left,
        };
      });

      expect(
        geometry.headingRight,
        `at ${width}px the heading overlaps the thread rail by ${geometry.overlap.toFixed(1)}px`,
      ).toBeLessThanOrEqual(geometry.cardLeft + 1);
    }
  } finally {
    await s.stop();
  }
});
