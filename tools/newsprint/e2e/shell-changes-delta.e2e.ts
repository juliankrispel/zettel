import { expect, test, type Page } from "@playwright/test";
import { startSession, txnNames, zettel } from "./harness.ts";

const handleFor = (record: string, home: string, words: string): string => {
  const read = zettel(["read", record, "--handles"], home);
  expect(read.status, read.stderr || read.stdout).toBe(0);
  const row = read.stdout.split("\n").find((line) => line.includes(words));
  if (row === undefined) throw new Error(`no block contains ${JSON.stringify(words)}:\n${read.stdout}`);
  return row.trim().split(/\s+/)[0]!;
};

const revise = (record: string, home: string, agent: string, handle: string, text: string): void => {
  const result = zettel(["revise", "--agent", agent, record, handle, text], home);
  expect(result.status, result.stderr || result.stdout).toBe(0);
};

const triggerReadable = async (page: Page, selector: string): Promise<{ fired: number; active: string[] }> =>
  page.evaluate((want) => {
    const records = (window as unknown as {
      __zettelReadObservers: {
        active: boolean;
        element: Element;
        callback: (entries: readonly unknown[]) => void;
      }[];
    }).__zettelReadObservers;
    let fired = 0;
    for (const record of records) {
      if (!record.active || !record.element.isConnected || !record.element.matches(want)) continue;
      const rect = record.element.getBoundingClientRect();
      record.callback([{
        target: record.element,
        isIntersecting: true,
        boundingClientRect: rect,
        intersectionRect: { ...rect.toJSON(), height: Math.max(96, rect.height) },
      }]);
      fired++;
    }
    return {
      fired,
      active: records.filter((record) => record.active).map((record) =>
        `${record.element.isConnected}:${record.element.tagName}.${record.element.className}`),
    };
  }, selector);

const documentText = [
  "# A quiet record",
  "Opening context stays unchanged.",
  "This paragraph receives the reader's own away edit.",
  "Unchanged thread passage remains present in the margin.",
  "Another unchanged opening paragraph.",
  "## Security",
  "Security policy before the away revisions.",
  "Security context one.",
  "Security context two.",
  "Security context three.",
  "## Delivery",
  "Delivery note before the archive revision.",
  "Delivery context one.",
  "Delivery context two.",
  "Delivery context three.",
].join("\n\n");

test("changes and away-arrival share one three-heading read ledger without writing receipts", async ({ page }) => {
  const session = await startSession({ prefix: "shell-changes-delta-e2e-", seat: "agent" });
  try {
    const seeded = zettel(["append", "--agent", "cc/seed", session.rec, documentText], session.home);
    expect(seeded.status, seeded.stderr || seeded.stdout).toBe(0);
    const unchanged = handleFor(session.rec, session.home, "Unchanged thread passage");
    const commented = zettel([
      "comment", "--agent", "cc/peer", session.rec, unchanged, "A thread that stays visible while its prose is folded",
    ], session.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);
    const thread = /thread (\S+)/.exec(commented.stdout)?.[1];
    if (thread === undefined) throw new Error(`no thread handle in:\n${commented.stdout}`);

    await page.addInitScript({ content: `
      window.__zettelReadObservers = [];
      Object.defineProperty(window, "IntersectionObserver", { configurable: true, writable: true, value: class {
        constructor(callback) { this.callback = callback; this.records = []; }
        observe(element) {
          const record = { active: true, element, callback: this.callback };
          this.records.push(record);
          window.__zettelReadObservers.push(record);
        }
        unobserve(element) {
          for (const record of this.records) if (record.element === element) record.active = false;
        }
        disconnect() { for (const record of this.records) record.active = false; }
        takeRecords() { return []; }
      }});
    ` });
    await page.setViewportSize({ width: 1440, height: 700 });
    const shellUrl = `${session.origin}/r/?as=${encodeURIComponent(session.seat)}`;
    await page.goto(shellUrl);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect(page.locator(".changes-byline")).toBeVisible();
    await expect(page.locator("#changes-host")).toBeHidden();
    await expect(page.locator(".changes-arrival")).toBeHidden();

    await page.goto("about:blank");
    const security = handleFor(session.rec, session.home, "Security policy before");
    const own = handleFor(session.rec, session.home, "reader's own away edit");
    const delivery = handleFor(session.rec, session.home, "Delivery note before");
    revise(session.rec, session.home, "cc/peer", security, "Security policy after the first peer revision.");
    const replied = zettel([
      "reply", "--agent", "cc/peer", session.rec, thread, "A peer reply while the reader is away",
    ], session.home);
    expect(replied.status, replied.stderr || replied.stdout).toBe(0);
    revise(session.rec, session.home, session.seat, own, "This is the reader's own away edit and is not news.");
    revise(session.rec, session.home, "archivist/claude", delivery, "Delivery note after the archive revision.");
    revise(session.rec, session.home, "cc/peer", security, "Security policy after the second peer revision.");

    await page.goto(shellUrl);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect(page.locator(".changes-byline")).toBeVisible();
    await expect(page.locator(".changes-revised")).toContainText("2 passages new since your last visit");
    await expect(page.locator("#minimap")).toBeHidden();
    await expect(page.locator("#changes-host")).toBeVisible();
    await expect(page.locator(".changes-card .changes-row")).toHaveCount(2);
    const mixed = page.locator(".changes-row").filter({ hasText: "reply" });
    await expect(mixed).toContainText(/\d+ repl/);
    await expect(mixed).toContainText(/\d+ revision/);
    await expect(page.locator(".changes-card")).not.toContainText(session.seat);
    await expect(page.locator(".changes-arrival")).not.toContainText(session.seat);
    await expect(page.locator(".changes-arrival-passage")).toHaveCount(2);
    await expect(page.locator(".changes-unchanged").first()).toContainText(/paragraphs? unchanged/);
    await expect(page.locator(".changes-prior-toggle")).toHaveCount(2);
    await expect(page.locator("#margin")).toContainText("Unchanged thread passage remains present in the margin");

    const seatColors = await page.locator(".changes-seat").evaluateAll((seats) => ({
      seats: seats.map((element) => getComputedStyle(element).color),
      identity: getComputedStyle(document.documentElement).getPropertyValue("--identity").trim(),
      action: getComputedStyle(document.documentElement).getPropertyValue("--action").trim(),
    }));
    expect(new Set(seatColors.seats)).toEqual(new Set(["rgb(122, 74, 31)"]));
    expect(seatColors.identity).toBe("#7A4A1F");
    expect(seatColors.action).toBe("#2E6152");

    const beforeReading = txnNames(session.rec);
    await page.setViewportSize({ width: 768, height: 700 });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "dark";
      document.documentElement.dataset.colorScheme = "dark";
    });
    await page.locator("#settings > summary").focus();
    await page.keyboard.press("Enter");
    const changesOpener = page.locator(".changes-menu-open");
    await changesOpener.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".changes-card")).toBeVisible();
    expect(await page.locator(".changes-card").evaluate((card) => {
      const box = card.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
    })).toBe(true);
    await page.locator(".changes-ink-toggle").first().focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".changes-ink-body").first()).not.toBeEmpty();
    await page.keyboard.press("Escape");
    await expect(changesOpener).toBeFocused();
    await changesOpener.press("Enter");
    await expect(page.locator(".changes-ink-disclosure").first()).not.toHaveAttribute("open", "");
    await page.keyboard.press("Escape");
    await expect(changesOpener).toBeFocused();
    await page.setViewportSize({ width: 1440, height: 700 });
    await page.locator(".changes-prior-toggle").first().click();
    await expect(page.locator(".changes-prior-text").first()).toContainText("before");
    await page.locator(".changes-arrival-toggle").click();
    await expect(page.locator("#editor")).toBeVisible();
    await expect(page.locator(".changes-arrival")).toBeHidden();
    await page.locator(".changes-arrival-toggle").click();
    await expect(page.locator(".changes-arrival")).toBeVisible();
    expect(txnNames(session.rec)).toEqual(beforeReading);

    for (let pass = 0; pass < 4 && await page.locator("#changes-host").isVisible(); pass++) {
      const triggered = await triggerReadable(page, ".changes-arrival-passage, #margin [data-thread]");
      if (triggered.fired === 0) {
        const label = await page.locator(".changes-indicator").getAttribute("aria-label");
        throw new Error(`no readable target fired on pass ${pass} (${label}): ${JSON.stringify(triggered)}`);
      }
      await page.waitForTimeout(1_050);
    }
    await expect(page.locator("#changes-host")).toBeHidden();
    await expect(page.locator(".changes-arrival")).toBeHidden();
    await expect(page.locator("#editor")).toBeVisible();
    await expect(page.locator(".changes-revised")).toContainText(/^Revised /);
    expect(txnNames(session.rec)).toEqual(beforeReading);

    const ownRead = await triggerReadable(page, "#editor [data-z]");
    expect(ownRead.fired).toBeGreaterThan(0);
    await page.waitForTimeout(1_050);

    const fourth = zettel(["append", "--agent", session.seat, session.rec, "## Fourth\n\nA reader-authored fourth section."], session.home);
    expect(fourth.status, fourth.stderr || fourth.stdout).toBe(0);
    await expect(page.locator("#editor h2")).toHaveCount(3, { timeout: 10_000 });
    await expect(page.locator("#minimap")).toBeVisible();
    await expect(page.locator(".minimap-tick")).toHaveCount(0);

    await page.reload();
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect(page.locator("#changes-host")).toBeHidden();
    await expect(page.locator(".changes-arrival")).toBeHidden();
    await expect(page.locator(".minimap-tick")).toHaveCount(0);
  } finally {
    await session.stop();
  }
});
