import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { startSession, waitUntilReady, zettel } from "./harness.ts";

test("the masthead reports the shelf's title and one canonical waiting count", async ({ page }) => {
  const s = await startSession({ prefix: "masthead-truth-e2e-", seat: "agent" });
  try {
    const append = (record: string, text: string): void => {
      const result = zettel(["append", "--agent", s.seat, record, text], s.home);
      expect(result.status, result.stderr || result.stdout).toBe(0);
    };
    append(s.rec, "# The whole app — a big document\n\nA record with a title.");
    const second = join(s.home, "second.zettel");
    const born = zettel(["init", second, "--agent", s.seat], s.home);
    expect(born.status, born.stderr || born.stdout).toBe(0);
    append(second, "# Second record\n\nAnother record.");
    for (const record of [s.rec, second]) {
      const asked = zettel(["post", "--agent", "cc/asker", record, `@${s.seat} please review`], s.home);
      expect(asked.status, asked.stderr || asked.stdout).toBe(0);
    }
    await expect.poll(async () => {
      const response = await fetch(`${s.origin}/.shelf/state?as=${encodeURIComponent(s.seat)}`);
      const body = await response.json() as { states: { record: string; waiting: boolean }[] };
      return body.states.filter(({ waiting }) => waiting).map(({ record }) => record).sort();
    }).toEqual(["r", "second"]);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${s.origin}/r/?as=${encodeURIComponent(s.seat)}`);
    await waitUntilReady(page);
    await expect(page.locator("#record-name")).toHaveText("The whole app — a big document");

    const obligation = page.locator("#obligations-host .masthead-obligations");
    await expect(obligation).toHaveText("●2 waiting on you");
    await expect(page.locator("#changes-host")).toHaveText("");
    if (process.env["ZETTEL_PAPER_RECEIPTS"] === "1") {
      await page.screenshot({ path: "/private/tmp/7G-0-masthead-truth.png", fullPage: true });
    }

    await obligation.click();
    const waiting = page.locator("#shelf .shelf-waiting");
    await expect(waiting).toBeVisible();
    await expect(waiting).toHaveAttribute("open", "");
    await expect(waiting.locator("summary")).toHaveAttribute("aria-label", "2 waiting on you");
    expect(await obligation.locator("span").nth(1).textContent())
      .toBe(await waiting.locator("summary strong").textContent());
    expect(await page.locator(".shelf-group h3, .shelf-unfiled > summary").first()
      .evaluate((heading) => getComputedStyle(heading).textTransform)).toBe("none");
    if (process.env["ZETTEL_PAPER_RECEIPTS"] === "1") {
      await page.screenshot({ path: "/private/tmp/1E-0-shelf-quiet.png", fullPage: true });
    }
  } finally {
    await s.stop();
  }
});
