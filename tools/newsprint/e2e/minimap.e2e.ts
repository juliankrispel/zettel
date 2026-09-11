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
    `${section === 0 ? "#" : section === 2 ? "###" : "##"} ${heading}`,
    ...Array.from({ length: 40 }, (_, row) => `Section ${section + 1} passage ${row + 1}`),
  ])
  .join("\n\n");

test("the shell minimap is the proportional scrollbar and keeps its three kinds of ink honest", async ({ page }, testInfo) => {
  const session = await startSession({ prefix: "shell-minimap-e2e-", seat: "agent" });
  try {
    const seeded = zettel(["append", "--agent", "cc/peer", session.rec, longDocument()], session.home);
    expect(seeded.status, seeded.stderr || seeded.stdout).toBe(0);
    for (const words of [
      "Section 2 passage 20", "Section 2 passage 21",
      "Section 3 passage 20", "Section 3 passage 21", "Section 3 passage 22",
      "Section 4 passage 20",
    ]) {
      const commented = zettel([
        "comment", "--agent", "cc/peer", session.rec, handleFor(session.rec, session.home, words), "Please check this",
      ], session.home);
      expect(commented.status, commented.stderr || commented.stdout).toBe(0);
    }

    await page.setViewportSize({ width: 1200, height: 900 });
    await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect.poll(() => page.locator("#editor").evaluate((element) => element instanceof HTMLElement && element.isContentEditable)).toBe(true);

    const minimap = page.locator("#minimap");
    await expect(minimap).toBeVisible();
    await expect(minimap).toHaveAttribute("role", "scrollbar");
    await expect(page.locator(".minimap-heading")).toHaveCount(4);
    await expect(page.locator(".minimap-thread.is-cluster:not(.is-spread)")).toHaveCount(1);
    await expect(page.locator(".minimap-thread.is-spread")).toHaveCount(1);
    await expect(page.locator(".minimap-thread:not(.is-cluster)")).toHaveCount(1);
    await expect(page.locator(".minimap-thread.is-yours")).toHaveCount(3);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollbarWidth)).toBe("none");
    expect(await page.evaluate(() => {
      const rail = document.querySelector<HTMLElement>(".minimap-rail")!.getBoundingClientRect();
      const editor = document.getElementById("editor")!.getBoundingClientRect();
      return rail.right <= editor.left;
    })).toBe(true);

    const anatomy = await page.evaluate(() => {
      const rail = document.querySelector<HTMLElement>(".minimap-rail")!;
      const band = document.querySelector<HTMLElement>(".minimap-viewport")!;
      const size = (selector: string): [number, number] => {
        const rect = document.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
        return [rect.width, rect.height];
      };
      const railRect = rail.getBoundingClientRect();
      const bandRect = band.getBoundingClientRect();
      return {
        rail: railRect.width,
        title: size('.minimap-heading[data-level="1"]'),
        heading: size('.minimap-heading[data-level="2"]'),
        subheading: size('.minimap-heading[data-level="3"]'),
        dot: size(".minimap-thread:not(.is-cluster)"),
        spread: size(".minimap-thread.is-spread"),
        cluster: size(".minimap-thread.is-cluster:not(.is-spread)"),
        band: bandRect.width,
        bandOffset: bandRect.left - railRect.left,
        bandZ: getComputedStyle(band).zIndex,
      };
    });
    expect(anatomy).toEqual({
      rail: 44,
      title: [26, 3],
      heading: [18, 2],
      subheading: [18, 2],
      dot: [6, 6],
      spread: [20, 6],
      cluster: [10, 8],
      band: 44,
      bandOffset: 0,
      bandZ: "1",
    });

    await page.locator("#documents").focus();
    await page.setViewportSize({ width: 768, height: 900 });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "dark";
      document.documentElement.dataset.colorScheme = "dark";
    });
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await page.waitForTimeout(300);
    await page.keyboard.press("F6");
    await expect(minimap).toBeFocused();
    const focusedGeometry = await minimap.evaluate((host) => {
      const rail = host.querySelector<HTMLElement>(".minimap-rail")!;
      const rect = rail.getBoundingClientRect();
      const editorLeft = document.getElementById("editor")!.getBoundingClientRect().left;
      const style = getComputedStyle(rail);
      const outside = Math.max(0, Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset));
      return { width: rect.width, paintedRight: rect.right + outside, editorLeft };
    });
    expect(focusedGeometry.width).toBe(44);
    expect(focusedGeometry.paintedRight).toBeLessThanOrEqual(focusedGeometry.editorLeft);
    await minimap.screenshot({ path: testInfo.outputPath("minimap-focus-ring.png") });
    await page.keyboard.press("Enter");
    await expect(page.locator(".minimap-panel")).toBeVisible();
    expect(await page.locator(".minimap-panel").evaluate((panel) => {
      const box = panel.getBoundingClientRect();
      const lane = document.getElementById("minimap")!.getBoundingClientRect();
      return box.left >= lane.left && box.right <= lane.right && box.top >= 0 && box.bottom <= innerHeight;
    })).toBe(true);
    await expect(page.locator(".minimap-panel-target").first()).toBeFocused();
    const later = page.getByRole("button", { name: "Show later sections" });
    const earlier = page.getByRole("button", { name: "Show earlier sections" });
    await expect(later).toBeVisible();
    await later.focus();
    await later.press("Enter");
    await expect.poll(() => page.locator(".minimap-panel-scroll").evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    await expect(earlier).toBeVisible();
    await earlier.focus();
    await earlier.press("Enter");
    await page.keyboard.press("Escape");
    await expect(minimap).toBeFocused();
    await expect(page.locator(".minimap-panel")).toBeHidden();
    await expect(page.locator(".minimap-panel")).toBeEmpty();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator(".minimap-panel-target").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(minimap).toBeFocused();
    await page.keyboard.press("F6");
    await expect(page.locator("#margin")).toBeFocused();
    await page.keyboard.press("F6");
    await expect(page.locator("#editor")).toBeFocused();
    await page.setViewportSize({ width: 1200, height: 900 });
    await page.locator("#minimap").focus();
    await page.keyboard.press("End");
    await expect.poll(async () => Number(await minimap.getAttribute("aria-valuenow")))
      .toBe(await minimap.evaluate((element) => Number(element.getAttribute("aria-valuemax"))));
    await page.keyboard.press("Home");
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    await expect.poll(() => page.evaluate(() => {
      const rail = document.querySelector<HTMLElement>(".minimap-rail")!.getBoundingClientRect();
      const band = document.querySelector<HTMLElement>(".minimap-viewport")!.getBoundingClientRect();
      return band.top - rail.top;
    })).toBeCloseTo(0, 1);

    const band = page.locator(".minimap-viewport");
    const bandBox = await band.boundingBox();
    if (bandBox === null) throw new Error("viewport band has no browser geometry");
    const expectedDragScroll = await page.evaluate(() => {
      const rail = document.querySelector<HTMLElement>(".minimap-rail")!.getBoundingClientRect();
      const band = document.querySelector<HTMLElement>(".minimap-viewport")!.getBoundingClientRect();
      const max = document.documentElement.scrollHeight - innerHeight;
      return 90 / (rail.height - band.height) * max;
    });
    await page.mouse.move(bandBox.x + bandBox.width / 2, bandBox.y + bandBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(bandBox.x + bandBox.width + 20, bandBox.y + bandBox.height / 2);
    const deepWash = await page.evaluate(() => {
      const probe = document.createElement("i");
      probe.style.background = "color-mix(in srgb, var(--ink) 12%, transparent)";
      document.body.append(probe);
      const answer = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return answer;
    });
    await expect.poll(() => band.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(deepWash);
    await page.mouse.move(bandBox.x + bandBox.width / 2, bandBox.y + bandBox.height / 2 + 90);
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(expectedDragScroll, 0);

    const beforeHover = await page.evaluate(() => ({
      document: document.getElementById("document-region")!.getBoundingClientRect().toJSON(),
      rail: document.querySelector<HTMLElement>(".minimap-rail")!.getBoundingClientRect().toJSON(),
      height: document.documentElement.scrollHeight,
    }));
    await page.locator(".minimap-thread.is-cluster:not(.is-spread)").hover();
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
    expect(await page.locator(".minimap-tick").evaluate((element) => {
      const tick = element.getBoundingClientRect();
      const rail = document.querySelector<HTMLElement>(".minimap-rail")!.getBoundingClientRect();
      return { width: tick.width, height: tick.height, farEdge: rail.right - tick.right };
    })).toEqual({ width: 3, height: 14, farEdge: 0 });

    await page.mouse.move(1190, 890);
    await page.locator("#documents").focus();
    await page.waitForTimeout(300);
    const contentHeight = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: 1200, height: Math.floor(contentHeight * 0.9) });
    await expect.poll(() => page.evaluate(() => {
      const rail = document.querySelector<HTMLElement>(".minimap-rail")!;
      const band = document.querySelector<HTMLElement>(".minimap-viewport")!;
      return Math.abs(
        band.getBoundingClientRect().height / rail.getBoundingClientRect().height
        - innerHeight / document.documentElement.scrollHeight,
      );
    })).toBeLessThan(0.001);
    const tunedHeight = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: 1200, height: Math.floor(tunedHeight * 0.9) });
    await expect.poll(() => page.evaluate(() => {
      const rail = document.querySelector<HTMLElement>(".minimap-rail")!;
      const band = document.querySelector<HTMLElement>(".minimap-viewport")!;
      return Math.abs(
        band.getBoundingClientRect().height / rail.getBoundingClientRect().height
        - innerHeight / document.documentElement.scrollHeight,
      );
    })).toBeLessThan(0.001);
    const restWash = await page.evaluate(() => {
      const rail = document.querySelector<HTMLElement>(".minimap-rail")!;
      const band = document.querySelector<HTMLElement>(".minimap-viewport")!;
      const probe = document.createElement("i");
      probe.style.background = "color-mix(in srgb, var(--ink) 5%, transparent)";
      document.body.append(probe);
      const answer = {
        fraction: band.getBoundingClientRect().height / rail.getBoundingClientRect().height,
        viewport: innerHeight / document.documentElement.scrollHeight,
        background: getComputedStyle(band).backgroundColor,
        expected: getComputedStyle(probe).backgroundColor,
        border: getComputedStyle(band).borderWidth,
      };
      probe.remove();
      return answer;
    });
    expect(restWash.fraction).toBeCloseTo(restWash.viewport, 3);
    expect(restWash.fraction).toBeGreaterThan(0.88);
    expect(restWash.background).toBe(restWash.expected);
    expect(restWash.border).toBe("0px");

    await page.evaluate(() => document.querySelector("#editor h2")?.remove());
    await expect(minimap).toBeHidden();
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollbarWidth)).not.toBe("none");
    await page.locator("#documents").focus();
    await page.keyboard.press("F6");
    await expect(page.locator("#margin")).toBeFocused();
    await page.keyboard.press("F6");
    await expect(page.locator("#editor")).toBeFocused();

    await page.goto(session.url);
    await expect.poll(() => page.locator("#editor").evaluate((element) => element instanceof HTMLElement && element.isContentEditable)).toBe(true);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollbarWidth)).not.toBe("none");
  } finally {
    await session.stop();
  }
});
