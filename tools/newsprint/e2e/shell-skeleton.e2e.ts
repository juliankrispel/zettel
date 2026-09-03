import { expect, test } from "@playwright/test";
import { startSession, txnNames } from "./harness.ts";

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
    await page.setViewportSize({ width: 1200, height: 900 });
    await page.addInitScript(() => {
      localStorage.setItem("newsprint:birth-receipt:r", "Your key lives at /tmp/key; keep it safe.");
    });
    await page.goto(`${session.origin}/r/.shell/?as=${encodeURIComponent(session.seat)}`);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect.poll(() => page.locator("#editor").evaluate((element) => element.isContentEditable)).toBe(true);

    const dress = await page.locator("#document-region").evaluate((element) => {
      const box = element.getBoundingClientRect();
      const editor = getComputedStyle(document.getElementById("editor")!);
      return {
        width: box.width,
        left: box.left,
        right: innerWidth - box.right,
        editorOutline: editor.outlineStyle,
        editorWhiteSpace: editor.whiteSpace,
      };
    });
    expect(dress.width).toBeCloseTo(660, 0);
    expect(Math.abs(dress.left - dress.right)).toBeLessThan(1);
    expect(dress.editorOutline).toBe("none");
    expect(dress.editorWhiteSpace).toBe("pre-wrap");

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

    await page.goto(`${session.origin}/r/.shell/`);
    const refusal = page.locator("#refusal[role='alert']");
    await expect(refusal).toBeVisible();
    await expect(refusal).toContainText("seat");
    const refusalStyle = await refusal.evaluate((element) => {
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
        danger: resolve("--danger"),
        dangerInk: resolve("--danger-ink"),
      };
    });
    expect(refusalStyle.background).toBe(refusalStyle.danger);
    expect(refusalStyle.foreground).toBe(refusalStyle.dangerInk);
    expect(contrast(refusalStyle.foreground, refusalStyle.background)).toBeGreaterThanOrEqual(4.5);
  } finally {
    await session.stop();
  }
});
