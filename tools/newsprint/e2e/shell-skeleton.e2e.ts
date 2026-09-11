import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { startSession, txnNames, zettel } from "./harness.ts";

const contrast = (foreground: string, background: string): number => {
  const channel = (value: number): number => {
    const normalized = value / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (value: string): number => {
    const [r, g, b] = value.match(/[\d.]+/g)!.slice(0, 3).map(Number);
    return 0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
  };
  const a = luminance(foreground), b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

test("the shell types through the real mount and keeps loud chrome on its ruled tokens", async ({ page }) => {
  const session = await startSession({ prefix: "shell-skeleton-e2e-", seat: "agent" });
  try {
    let shelfReads = 0;
    let bootDocReads = 0;
    page.on("request", (request) => {
      const target = new URL(request.url());
      if (target.origin === session.origin && target.pathname === "/") shelfReads++;
      if (target.origin === session.origin && target.pathname === "/r/doc") bootDocReads++;
    });
    const nextRecord = join(session.home, "meki.zettel");
    const born = zettel(["init", nextRecord, "--agent", session.seat], session.home);
    expect(born.status, born.stderr || born.stdout).toBe(0);
    await page.setViewportSize({ width: 1200, height: 900 });
    await page.addInitScript(() => {
      localStorage.setItem("newsprint:birth-receipt:r", "Your key lives at /tmp/key; keep it safe.");
      const original = Element.prototype.scrollIntoView;
      (window as Window & { passageRestores?: string[] }).passageRestores = [];
      Element.prototype.scrollIntoView = function (...args) {
        if (this instanceof HTMLElement && this.id !== "") {
          (window as Window & { passageRestores?: string[] }).passageRestores!.push(this.id);
        }
        return original.apply(this, args as [ScrollIntoViewOptions]);
      };
    });
    await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect.poll(() => page.locator("#editor").evaluate((element) => element instanceof HTMLElement && element.isContentEditable)).toBe(true);
    if (process.env.CI) {
      expect(bootDocReads).toBe(1);
      expect(shelfReads).toBe(1);
    }

    const chrome = await page.locator("#masthead").evaluate((element) => {
      const token = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      const masthead = getComputedStyle(element);
      const title = getComputedStyle(document.getElementById("record-name")!);
      return {
        background: masthead.backgroundColor,
        paperChrome: token("--paper-chrome"),
        border: masthead.borderBottomColor,
        hairline: token("--hairline"),
        height: masthead.height,
        mastheadHeight: token("--masthead-h"),
        title: {
          family: title.fontFamily,
          size: title.fontSize,
          weight: title.fontWeight,
          underline: title.textDecorationLine,
        },
      };
    });
    expect(chrome.background).toBe("rgb(244, 240, 230)");
    expect(chrome.paperChrome).toBe("#F4F0E6");
    expect(chrome.border).toBe("rgba(26, 23, 18, 0.16)");
    expect(chrome.hairline).toBe("rgb(26 23 18 / 16%)");
    expect(chrome.height).toBe(chrome.mastheadHeight);
    expect(chrome.title).toEqual({
      family: 'Literata, "Iowan Old Style", Charter, Georgia, serif',
      size: "14.5px",
      weight: "600",
      underline: "none",
    });
    expect(await page.locator("#go-back").evaluate((element) => ({
      hidden: (element as HTMLButtonElement).hidden,
      historyLength: history.length,
    }))).toEqual({ hidden: true, historyLength: 2 });
    await expect(page.locator("#documents + #go-back")).toHaveCount(1);
    await expect(page.locator("#settings")).not.toHaveAttribute("open", "");
    await expect(page.locator("#settings > summary svg circle")).toHaveCount(3);
    await expect(page.locator("#connection")).toBeHidden();
    await expect(page.locator(".masthead-controls > #seat + #comments-host + #settings")).toHaveCount(1);

    const dress = await page.locator("#document-region").evaluate((element) => {
      const box = element.getBoundingClientRect();
      const editorElement = document.getElementById("editor")!;
      const editorBox = editorElement.getBoundingClientRect();
      const editor = getComputedStyle(editorElement);
      return {
        width: box.width,
        left: box.left,
        right: innerWidth - box.right,
        editorWidth: editorBox.width,
        editorLeft: editorBox.left,
        editorOutline: editor.outlineStyle,
        editorWhiteSpace: editor.whiteSpace,
      };
    });
    expect(dress.width).toBeCloseTo(1100, 0);
    expect(Math.abs(dress.left - dress.right)).toBeLessThan(1);
    expect(dress.editorWidth).toBeCloseTo(660, 0);
    expect(dress.editorLeft).toBeCloseTo(dress.left, 0);
    expect(dress.editorOutline).toBe("none");
    expect(dress.editorWhiteSpace).toBe("pre-wrap");

    const passage = await page.locator("#editor [data-z][id]").first().getAttribute("id");
    expect(passage).not.toBeNull();
    await page.evaluate((handle) => {
      const target = new URL(location.href);
      target.hash = handle!;
      history.pushState(history.state, "", target);
      (window as Window & { passageRestores?: string[] }).passageRestores = [];
    }, passage);
    const navigationCount = await page.evaluate(() => performance.getEntriesByType("navigation").length);
    let nextDocReads = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/meki/doc") nextDocReads++;
    });
    await page.setViewportSize({ width: 768, height: 900 });
    await page.evaluate(() => {
      localStorage.setItem("newsprint:theme", "dark");
      document.documentElement.dataset.theme = "dark";
      document.documentElement.dataset.colorScheme = "dark";
    });
    await page.locator("#documents").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#shelf")).toBeVisible();
    const newDocument = page.locator("#shelf-new-toggle");
    await newDocument.focus();
    await page.keyboard.press("Enter");
    const headline = page.locator("#shelf-new-name");
    await headline.fill("Half written");
    expect(await page.locator("#shelf-new-form").evaluate((form) => {
      const own = form.getBoundingClientRect();
      const lane = document.getElementById("shelf")!.getBoundingClientRect();
      return own.left >= lane.left && own.right <= lane.right;
    })).toBe(true);
    await page.keyboard.press("Escape");
    await expect(page.locator("#shelf-new-form")).toBeHidden();
    await expect(page.locator("#shelf")).toBeVisible();
    await expect(newDocument).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(headline).toHaveValue("");
    await page.locator("#shelf-new-cancel").focus();
    await page.keyboard.press("Enter");
    await expect(newDocument).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("#shelf")).toBeHidden();
    await expect(page.locator("#documents")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#shelf")).toBeVisible();
    await page.locator(".shelf-unfiled > summary").click();
    if (process.env.CI) expect(shelfReads).toBe(2);
    await page.locator('a.shelf-record[data-record="meki"]').click();
    await expect(page).toHaveURL(/\/meki\//);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect(page.locator("#record-name")).toHaveText("meki");
    await expect(page.locator("#shelf")).toBeHidden();
    await expect(page.locator("#go-back")).toBeVisible();
    expect(new URL(page.url()).searchParams.get("as")).toBe(session.seat);
    expect(nextDocReads).toBe(1);
    expect(await page.evaluate(() => performance.getEntriesByType("navigation").length)).toBe(navigationCount);
    await page.locator("#go-back").click();
    await expect(page).toHaveURL(new RegExp(`/r/\\?as=${encodeURIComponent(session.seat)}#${passage}$`));
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect.poll(() => page.evaluate((handle) =>
      (window as Window & { passageRestores?: string[] }).passageRestores?.filter((id) => id === handle).length ?? 0,
    passage)).toBe(1);
    expect(await page.evaluate(() => performance.getEntriesByType("navigation").length)).toBe(navigationCount);

    const receipt = page.locator("#birth-receipt[role='status']");
    await expect(receipt).toBeVisible();
    await expect(receipt).toContainText("Your key lives at /tmp/key");
    const receiptStyle = await receipt.evaluate((element) => {
      const resolve = (token: string): string => {
        const probe = document.createElement("span");
        probe.style.color = `var(${token})`;
        document.body.append(probe);
        const value = getComputedStyle(probe).color;
        probe.remove();
        return value;
      };
      const style = getComputedStyle(element);
      return {
        background: style.backgroundColor,
        foreground: style.color,
        raised: resolve("--paper-raised"),
        ink: resolve("--ink"),
        action: resolve("--action"),
        dismiss: getComputedStyle(document.getElementById("birth-receipt-dismiss")!).borderTopColor,
        theme: getComputedStyle(document.getElementById("theme-toggle")!).borderTopColor,
      };
    });
    expect(receiptStyle.background).toBe(receiptStyle.raised);
    expect(receiptStyle.foreground).toBe(receiptStyle.ink);
    expect(receiptStyle.dismiss).toBe(receiptStyle.action);
    expect(receiptStyle.theme).toBe(receiptStyle.action);
    expect(contrast(receiptStyle.foreground, receiptStyle.background)).toBeGreaterThanOrEqual(4.5);

    const before = txnNames(session.rec).length;
    await page.locator("#editor").click();
    await page.keyboard.type("typed through the shell seam", { delay: 20 });
    await expect.poll(() => txnNames(session.rec).length, { timeout: 10_000 }).toBeGreaterThan(before);

    const seatlessTraffic: string[] = [];
    page.on("request", (request) => {
      if (["fetch", "xhr", "eventsource"].includes(request.resourceType())) seatlessTraffic.push(request.url());
    });
    await page.goto(`${session.origin}/r/`);
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(page.locator("#record-name")).toHaveText("r");
    await expect(page.locator("#boot-status")).toHaveText(
      "Reading as a seat is how Colophon works. Add ?as=<seat> to this URL.",
    );
    await expect(page.locator("#refusal")).toBeHidden();
    await expect(page.locator("#connection")).toBeHidden();
    await expect(page.locator("#editor [contenteditable]")).toHaveCount(0);
    expect(seatlessTraffic).toEqual([]);
  } finally {
    await session.stop();
  }
});
