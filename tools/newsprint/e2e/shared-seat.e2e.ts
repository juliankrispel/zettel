import { expect, test, type Page } from "@playwright/test";
import { startSession, zettel, type Session } from "./harness.ts";

const ready = async (page: Page, session: Session): Promise<void> => {
  await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
  await expect.poll(() => page.locator("#editor").evaluate((el) => (el as HTMLElement).isContentEditable)).toBe(true);
};

const type = async (page: Page, words: string): Promise<void> => {
  await page.locator("#editor").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(words);
};

const reading = (session: Session): string => {
  const read = zettel(["read", session.rec], session.home);
  expect(read.status, read.stderr).toBe(0);
  return read.stdout;
};

test("two tabs share a seat live; a fallen-behind tab is frozen without saving its stale burst", async ({ browser }) => {
  const session = await startSession({ prefix: "shared-seat-", seat: "agent" });
  // Separate contexts keep page one's routes and its severed stream from touching page two.
  const firstContext = await browser.newContext();
  const secondContext = await browser.newContext();
  const first = await firstContext.newPage();
  const second = await secondContext.newPage();
  const errors: string[] = [];
  for (const page of [first, second]) page.on("pageerror", (error) => errors.push(String(error)));
  let releaseEvents = (): void => {};
  try {
    const appended = zettel(["--agent", session.seat, "append", session.rec, "Shared prose."], session.home);
    expect(appended.status, appended.stderr).toBe(0);
    await ready(first, session);
    await ready(second, session);
    const fromSecond = " Second tab writes.";
    await type(second, fromSecond);
    await expect(first.locator("#editor")).toContainText(fromSecond);
    await expect(first.locator("#refusal")).toBeHidden();
    const fromFirst = " First tab replies.";
    await type(first, fromFirst);
    await expect(second.locator("#editor")).toContainText(fromFirst);
    await expect(second.locator("#refusal")).toBeHidden();
    await expect.poll(async () => (await (await first.request.get(`${session.butlerUrl}/roster`)).json())
      .filter((seat: { agent: string }) => seat.agent === session.seat).length).toBe(1);

    const eventsReleased = new Promise<void>((resolve) => { releaseEvents = resolve; });
    await first.route("**/r/events?**", async (route) => {
      await eventsReleased;
      await route.continue().catch(() => {});
    });
    await first.route("**/r/txns", (route) => route.abort());
    // THE OUTAGE IS A BUTLER RESTART, the one a loopback tab can actually meet. Chromium's offline
    // emulation (context.setOffline, CDP emulateNetworkConditions) leaves an already-open
    // EventSource streaming (probed 2026-09-10: 12 s each, still "connected"), and window.stop()
    // closes it for good with no reconnect -- neither is the shape the shell handles. A restart
    // drops both streams; page two reconnects on its own, page one parks on the held route.
    await session.restart();
    await expect(first.locator("#refusal")).toContainText("Live updates interrupted");
    // Page two holds input until its catch-up has landed after the reconnect; wait for that.
    await expect.poll(() => second.locator("#editor").evaluate((el) => (el as HTMLElement).isContentEditable)).toBe(true);
    const winner = " The other tab gets there first.";
    await type(second, winner);
    await expect.poll(() => reading(session)).toContain(winner);
    expect(await first.locator("#editor").textContent()).not.toContain(winner);

    // Release fetch and immediately type before SSE's reconnect open. Hold SSE until the
    // POST answers to make that race deterministic: after open, the separate catch-up gate
    // must prevent typing entirely, so it would be wrong to expect a stale POST then.
    await first.unroute("**/r/txns");
    const refusal = first.waitForResponse((res) => res.url().includes("/txn?") && res.status() === 412);
    const loser = " UNSAVED STALE BURST WITH A DISTINCT COUNTER RANGE.";
    await type(first, loser);
    await refusal;
    await expect(first.locator("#refusal")).toContainText("This tab fell behind");
    await expect(first.locator("#editor")).not.toHaveAttribute("contenteditable");
    releaseEvents();
    await expect(first.locator("#editor")).toContainText(winner);
    await expect(first.locator("#refusal")).toContainText("This tab fell behind");
    const record = reading(session);
    expect(record).toContain(winner);
    expect(record).not.toContain(loser);
    expect(record).toContain(fromFirst);
    expect(record).toContain(fromSecond);
    expect(errors).toEqual([]);
  } finally {
    releaseEvents();
    await firstContext.close();
    await secondContext.close();
    await session.stop();
  }
});
