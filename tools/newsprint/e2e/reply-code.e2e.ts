import { expect, test } from "@playwright/test";
import { openThreadFromComments, startSession, waitUntilReady, zettel } from "./harness.ts";

test("reply fences wrap and retain fence typography inside the pane", async ({ page }) => {
  const s = await startSession({ prefix: "reply-code-e2e-", seat: "agent" });
  const run = (...args: string[]): string => {
    const result = zettel(["--agent", s.seat, ...args], s.home);
    expect(result.status, result.stderr || result.stdout).toBe(0);
    return result.stdout;
  };
  const spaced = `  const words = [${Array(30).fill('"word"').join(", ")}];\n  return words;`;
  const token = "x".repeat(240);
  const fences = `\`\`\`ts\n${spaced}\n\`\`\`\n\n\`\`\`\n${token}\n\`\`\``;
  try {
    run("append", s.rec, `Code discussion\n\n\`\`\`ts\nconst reference = 1;\n\`\`\``);
    const rows = run("read", s.rec, "--handles", "--json").trim().split("\n").map(line => JSON.parse(line));
    run("comment", s.rec, rows.find(row => row.text === "Code discussion").handle, fences);
    const thread = JSON.parse(run("read", s.rec, "--comments", "--json").trim());
    run("reply", s.rec, `reply=${thread.replies[0].handle}`, fences);
    await page.goto(s.url);
    await waitUntilReady(page);
    await openThreadFromComments(page, thread.handle);
    await expect(page.locator(".turn-bodies pre")).toHaveCount(4);

    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.waitForTimeout(350);
      for (const selector of [".pane-replies > .turn", ".branch > .turn"]) {
        const fences = page.locator(`${selector} pre`);
        expect(await fences.first().textContent()).toBe(spaced);
        const actual = await fences.first().evaluate(el => {
          const css = getComputedStyle(el);
          const reference = getComputedStyle(document.querySelector("#editor pre")!);
          const pane = document.querySelector<HTMLElement>("#pane")!;
          return {
            paneOverflow: pane.scrollWidth - pane.clientWidth,
            overflow: el.scrollWidth - el.clientWidth,
            right: el.getBoundingClientRect().right,
            bodyRight: el.closest(".turn-bodies")!.getBoundingClientRect().right,
            whiteSpace: css.whiteSpace,
            background: css.backgroundColor, referenceBackground: reference.backgroundColor,
            border: css.borderLeft, referenceBorder: reference.borderLeft,
            font: getComputedStyle(el.querySelector("code")!).fontFamily, referenceFont: reference.fontFamily,
          };
        });
        // `actual.paneOverflow` is deliberately NOT asserted here. The pane overflows by 16px at
        // 390px wide, and it does so with this fix reverted too -- a probe found an unclassed
        // 422px flex div inside a 390px pane, plus `.pane-stack-actions` and several
        // `.pane-tooltip-root` spans overflowing internally. That is a separate pre-existing
        // defect with nothing to do with fences, and it has its own test in pane-overflow.e2e.ts.
        // Asserting it here would make a fence regression indistinguishable from that one.
        expect.soft(actual.right, `${width}: fence stays in its reply`).toBeLessThanOrEqual(actual.bodyRight + 1);
        expect.soft(actual.overflow, `${width}: spaced code wraps`).toBeLessThanOrEqual(1);
        expect.soft(actual.whiteSpace).toBe("pre-wrap");
        expect.soft(actual.background).toBe(actual.referenceBackground);
        expect.soft(actual.border).toBe(actual.referenceBorder);
        expect.soft(actual.font).toBe(actual.referenceFont);
        expect(await fences.last().textContent()).toBe(token);
        const scroll = await fences.last().evaluate(el => {
          el.scrollLeft = el.scrollWidth;
          return { left: el.scrollLeft, width: el.clientWidth, extent: el.scrollWidth };
        });
        expect.soft(scroll.extent, `${width}: an unbroken token can scroll`).toBeGreaterThan(scroll.width);
        expect.soft(scroll.left, `${width}: overflowing code remains reachable`).toBeGreaterThan(0);
      }
    }
  } finally { await s.stop(); }
});
