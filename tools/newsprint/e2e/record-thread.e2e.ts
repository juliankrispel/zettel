import { expect, test } from "@playwright/test";
import { openCommentsRoot, startSession as start, waitUntilReady, zettel, type Session } from "./harness.ts";

// record-scoped-threads spec G21: a record-scoped thread mentioning the viewer arrives over SSE,
// the comments list shows it under open with no removed-passage wording, the pane opens on click
// without a quote or a locate control, a reply lands, resolve moves it to resolved.
const startSession = (): Promise<Session> => start({ prefix: "newsprint-record-thread-e2e-", seat: "agent" });

test("a record-scoped thread reads honestly in the list and the pane, and replies and resolves", async ({ page }) => {
  const s = await startSession();
  try {
    const appended = zettel(["--agent", "cc/asker", "append", s.rec, "some prose to have a body"], s.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);

    await page.goto(s.url);
    await waitUntilReady(page);

    // ARRIVAL over SSE: posted AFTER the page is open, by another seat, mentioning the page's seat.
    const posted = zettel(["--agent", "cc/bot", "post", s.rec, `@${s.seat} is the whole thing coherent?`], s.home);
    expect(posted.status, posted.stderr || posted.stdout).toBe(0);
    const thread = /thread (\S+)/.exec(posted.stdout)![1]!;

    // The row lives in the Comments root list — assert its honest rendering there before
    // navigating into the thread, because opening the thread pushes a frame that replaces the
    // list (the row is gone from the DOM once the pane's data-frame is "thread").
    await openCommentsRoot(page);
    const row = page.locator(`.comments-row[data-thread="${thread}"]`);
    await expect(row).toHaveAttribute("aria-label", /^Thread to this record, 1 turn, last from cc\/bot/);
    await expect(row).not.toContainText("the text this thread pointed at was deleted");
    await expect(row.locator(".comments-row-anchor")).toHaveText(/is the whole thing coherent\?$/);

    const pane = page.locator("#pane");
    await row.click();
    await expect(pane).toHaveAttribute("data-frame", "thread");
    await expect(pane.locator(".pane-quote")).toHaveCount(0);
    await expect(pane.locator(".pane-locate")).toHaveCount(0);
    await expect(pane.locator(".pane-note")).toHaveCount(0);
    await expect(pane).toContainText("is the whole thing coherent?");

    // Reply from the page: the same composer gesture conversation.e2e.ts uses (real keystrokes).
    const composerInput = page.locator(".composer-input");
    await composerInput.click();
    await page.keyboard.type("yes, read end to end", { delay: 15 });
    await page.locator(".composer-send").click();
    await expect(pane).toContainText("yes, read end to end");

    await pane.locator(".pane-action").click(); // Resolve
    await expect(page.locator(`.comments-row[data-thread="${thread}"]`)).toHaveCount(0); // gone from the open tab

    // The CLI reads the same thing.
    const read = zettel(["read", s.rec, "--comments"], s.home).stdout;
    expect(read).toMatch(new RegExp(`^● \\[resolved\\] \\(this record\\)  thread=${thread}$`, "m"));
    expect(read).toContain("yes, read end to end");
  } finally {
    await s.stop();
  }
});
