import { expect, test } from "@playwright/test";
import { openThreadFromComments, startSession, waitUntilReady, zettel } from "./harness.ts";

// A KNOWN, UNFIXED DEFECT, kept executable on purpose.
//
// At 390px the pane's scrollWidth exceeds its clientWidth by 16px, so the conversation can be
// scrolled sideways. A DOM probe named the cause: an unclassed `display:flex` div measuring 422px
// inside a 390px pane, alongside `.pane-stack-actions` (client 90, scroll 115) and several
// `.pane-tooltip-root` spans that overflow their own boxes.
//
// It is NOT about code fences. The same 16px was measured with the reply-fence fix reverted, so it
// predates that work; it was found while fixing fences and split out rather than folded in.
//
// `test.fail()` is the honest encoding: the assertion below states what SHOULD hold, and Playwright
// expects the test to fail while the defect stands. When someone fixes the pane, this test starts
// failing *because it passed*, which is the signal to delete this wrapper and fold the assertion
// back into the suite. A skipped test would have gone quietly stale instead.
test.fail();
test("the conversation pane does not scroll sideways at phone width", async ({ page }) => {
  const s = await startSession({ prefix: "pane-overflow-e2e-", seat: "agent" });
  const run = (...args: string[]): string => {
    const result = zettel(["--agent", s.seat, ...args], s.home);
    expect(result.status, result.stderr || result.stdout).toBe(0);
    return result.stdout;
  };
  try {
    run("append", s.rec, "Pane width");
    const rows = run("read", s.rec, "--handles", "--json").trim().split("\n").map(line => JSON.parse(line));
    run("comment", s.rec, rows.find(row => row.text === "Pane width").handle, "A reply, to give the pane a conversation to lay out.");
    const thread = JSON.parse(run("read", s.rec, "--comments", "--json").trim());
    await page.goto(s.url);
    await waitUntilReady(page);
    await openThreadFromComments(page, thread.handle);

    await page.setViewportSize({ width: 390, height: 1000 });
    await page.waitForTimeout(350);
    const overflow = await page.evaluate(() => {
      const pane = document.querySelector<HTMLElement>("#pane")!;
      return pane.scrollWidth - pane.clientWidth;
    });
    expect(overflow, "pane scrolls sideways at 390px").toBeLessThanOrEqual(1);
  } finally { await s.stop(); }
});
