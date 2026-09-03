import { expect, test } from "@playwright/test";
import { startSession, zettel } from "./harness.ts";

const handleFor = (record: string, home: string, words: string): string => {
  const read = zettel(["read", record, "--handles"], home);
  expect(read.status, read.stderr || read.stdout).toBe(0);
  const line = read.stdout.split("\n").find((candidate) => candidate.includes(words));
  if (line === undefined) throw new Error(`no block contains ${JSON.stringify(words)}:\n${read.stdout}`);
  return line.trim().split(/\s+/)[0]!;
};

const longDocument = (): string => ["One", "Two", "Three", "Four"]
  .flatMap((heading, section) => [
    `${section === 0 ? "#" : "##"} ${heading}`,
    ...Array.from({ length: 40 }, (_, row) => `Section ${section + 1} passage ${row + 1}`),
  ])
  .join("\n\n");

test("the shell minimap is the proportional scrollbar and keeps its three kinds of ink honest", async ({ page }) => {
  const session = await startSession({ prefix: "shell-minimap-e2e-", seat: "agent" });
  try {
    const seeded = zettel(["append", "--agent", "cc/peer", session.rec, longDocument()], session.home);
    expect(seeded.status, seeded.stderr || seeded.stdout).toBe(0);
    for (const words of ["Section 2 passage 20", "Section 2 passage 21"]) {
      const commented = zettel([
        "comment", "--agent", "cc/peer", session.rec, handleFor(session.rec, session.home, words), "Please check this",
      ], session.home);
      expect(commented.status, commented.stderr || commented.stdout).toBe(0);
    }

    await page.setViewportSize({ width: 1200, height: 900 });
    await page.goto(`${session.origin}/r/.shell/?as=${encodeURIComponent(session.seat)}`);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect.poll(() => page.locator("#editor").evaluate((element) => element.isContentEditable)).toBe(true);

    const minimap = page.locator("#minimap");
    await expect(minimap).toBeVisible();
    await expect(minimap).toHaveAttribute("role", "scrollbar");
    await expect(page.locator(".minimap-heading")).toHaveCount(4);
    await expect(page.locator(".minimap-thread.is-cluster")).toHaveCount(1);
    await expect(page.locator(".minimap-thread.is-yours")).toHaveCount(1);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollbarWidth)).toBe("none");
    expect(await page.evaluate(() => {
      const rail = document.querySelector<HTMLElement>(".minimap-rail")!.getBoundingClientRect();
      const editor = document.getElementById("editor")!.getBoundingClientRect();
      return rail.right <= editor.left;
    })).toBe(true);

    const proportions = await page.evaluate(() => {
      const rail = document.querySelector<HTMLElement>(".minimap-rail")!;
      const band = document.querySelector<HTMLElement>(".minimap-viewport")!;
      return {
        band: band.getBoundingClientRect().height / rail.getBoundingClientRect().height,
        viewport: innerHeight / document.documentElement.scrollHeight,
      };
    });
    expect(proportions.band).toBeCloseTo(proportions.viewport, 3);

    await page.locator("#documents").focus();
    await page.keyboard.press("F6");
    await expect(minimap).toBeFocused();
    await page.keyboard.press("F6");
    await expect(page.locator("#margin")).toBeFocused();
    await page.keyboard.press("F6");
    await expect(page.locator("#editor")).toBeFocused();
    await page.locator("#minimap").focus();
    await page.keyboard.press("End");
    await expect.poll(async () => Number(await minimap.getAttribute("aria-valuenow")))
      .toBe(await minimap.evaluate((element) => Number(element.getAttribute("aria-valuemax"))));
    await page.keyboard.press("Home");
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);

    const band = page.locator(".minimap-viewport");
    const bandBox = await band.boundingBox();
    if (bandBox === null) throw new Error("viewport band has no browser geometry");
    await page.mouse.move(bandBox.x + bandBox.width / 2, bandBox.y + bandBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(bandBox.x + bandBox.width / 2, bandBox.y + bandBox.height / 2 + 90);
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(80);

    const beforeHover = await page.evaluate(() => ({
      document: document.getElementById("document-region")!.getBoundingClientRect().toJSON(),
      rail: document.querySelector<HTMLElement>(".minimap-rail")!.getBoundingClientRect().toJSON(),
      height: document.documentElement.scrollHeight,
    }));
    await page.locator(".minimap-thread.is-cluster").hover();
    await page.waitForTimeout(100);
    await expect(page.locator(".minimap-panel")).toBeVisible();
    await expect(page.locator(".minimap-panel-target")).toHaveCount(2);
    expect(Number(await page.locator("#editor").evaluate((element) => getComputedStyle(element).opacity))).toBeLessThan(1);
    const afterHover = await page.evaluate(() => ({
      document: document.getElementById("document-region")!.getBoundingClientRect().toJSON(),
      rail: document.querySelector<HTMLElement>(".minimap-rail")!.getBoundingClientRect().toJSON(),
      height: document.documentElement.scrollHeight,
    }));
    expect(afterHover).toEqual(beforeHover);

    const peerInk = zettel([
      "revise", "--agent", "cc/peer", session.rec,
      handleFor(session.rec, session.home, "Section 4 passage 40"), "Section 4 passage 40, revised",
    ], session.home);
    expect(peerInk.status, peerInk.stderr || peerInk.stdout).toBe(0);
    await expect(page.locator(".minimap-tick")).toHaveCount(1, { timeout: 10_000 });
    await expect(page.locator(".minimap-tick")).toHaveAttribute("aria-label", /New ink · cc\/peer/);

    await page.evaluate(() => document.querySelector("#editor h2")?.remove());
    await expect(minimap).toBeHidden();
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollbarWidth)).not.toBe("none");
    await page.locator("#documents").focus();
    await page.keyboard.press("F6");
    await expect(page.locator("#margin")).toBeFocused();
    await page.keyboard.press("F6");
    await expect(page.locator("#editor")).toBeFocused();

    await page.goto(session.url);
    await expect.poll(() => page.locator("#editor").evaluate((element) => element.isContentEditable)).toBe(true);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollbarWidth)).not.toBe("none");
  } finally {
    await session.stop();
  }
});
