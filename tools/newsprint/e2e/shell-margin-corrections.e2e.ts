import { expect, test } from "@playwright/test";
import { startSession, zettel } from "./harness.ts";

const handleFor = (record: string, home: string, words: string): string => {
  const read = zettel(["read", record, "--handles"], home);
  expect(read.status, read.stderr || read.stdout).toBe(0);
  const row = read.stdout.split("\n").find((line) => line.includes(words));
  if (row === undefined) throw new Error(`no block contains ${JSON.stringify(words)}:\n${read.stdout}`);
  return row.trim().split(/\s+/)[0]!;
};

const threadFrom = (stdout: string): string => {
  const handle = /thread (\S+)/.exec(stdout)?.[1];
  if (handle === undefined) throw new Error(`no thread handle in:\n${stdout}`);
  return handle;
};

const comment = (record: string, home: string, block: string, body: string): string => {
  const result = zettel(["--agent", "cc/asker", "comment", record, block, body], home);
  expect(result.status, result.stderr || result.stdout).toBe(0);
  return threadFrom(result.stdout);
};

test("margin mentions, page flow, and anchor states keep the document quiet", async ({ page }) => {
  const session = await startSession({ prefix: "shell-margin-corrections-e2e-", seat: "agent" });
  try {
    const longSeat = "cc/deliberately-long-seat-name-for-margin-layout";
    const appended = zettel(["--agent", session.seat, "append", session.rec, [
      "# Anchor states",
      "A resting passage keeps its quiet mark.",
      "An owed passage carries the reader's obligation.",
      "A resolved passage must return to plain typography.",
      ...Array.from({ length: 18 }, (_, index) => `Page-flow paragraph ${index + 1}.`),
    ].join("\n\n")], session.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);

    const bootstrap = zettel(["--agent", longSeat, "post", session.rec, "I establish this address."], session.home);
    expect(bootstrap.status, bootstrap.stderr || bootstrap.stdout).toBe(0);
    const recordThread = threadFrom(bootstrap.stdout);
    const mentionPost = zettel([
      "--agent", "cc/asker", "post", session.rec,
      `Before the address, please ask @${longSeat} then continue reading.`,
    ], session.home);
    expect(mentionPost.status, mentionPost.stderr || mentionPost.stdout).toBe(0);
    const mentionThread = threadFrom(mentionPost.stdout);

    const restingThread = comment(
      session.rec, session.home,
      handleFor(session.rec, session.home, "resting passage"),
      "A quiet anchored thread.",
    );
    const owedThread = comment(
      session.rec, session.home,
      handleFor(session.rec, session.home, "owed passage"),
      `@${session.seat} please read this tall thread.`,
    );
    for (let index = 0; index < 11; index++) {
      const reply = zettel([
        "--agent", `cc/reviewer-${index}`, "reply", session.rec, owedThread,
        `Turn ${index + 1}: this reply is deliberately long enough to make the expanded card participate in page flow without an inner scrollbar.`,
      ], session.home);
      expect(reply.status, reply.stderr || reply.stdout).toBe(0);
    }
    const resolvedThread = comment(
      session.rec, session.home,
      handleFor(session.rec, session.home, "resolved passage"),
      "This thread will be resolved before the page reads it.",
    );
    const resolved = zettel(["--agent", "cc/asker", "resolve", session.rec, resolvedThread], session.home);
    expect(resolved.status, resolved.stderr || resolved.stdout).toBe(0);

    await page.setViewportSize({ width: 1440, height: 520 });
    await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect.poll(() => page.locator("#editor").evaluate((element) => element instanceof HTMLElement && element.isContentEditable)).toBe(true);

    const restAnchor = page.locator(`[class~="zthread-${restingThread}"]`).first();
    const owedAnchor = page.locator(`[class~="zthread-${owedThread}"]`).first();
    await expect(restAnchor).toBeVisible();
    await expect(owedAnchor).toBeVisible();
    await expect(owedAnchor).toHaveAttribute("data-margin-owed", "");
    await expect(page.locator(`[class~="zthread-${resolvedThread}"]`)).toHaveCount(0);
    await expect(page.locator(`[class~="zthread-${recordThread}"]`)).toHaveCount(0);
    const resting = await page.locator("#editor").evaluate((editor, handles) => {
      const expected = (value: string): string => {
        const probe = document.createElement("span");
        probe.style.color = value;
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      };
      const style = (handle: string) => getComputedStyle(editor.querySelector(`[class~="zthread-${handle}"]`)!);
      const rest = style(handles.rest);
      const owed = style(handles.owed);
      return {
        rest: { color: rest.textDecorationColor, background: rest.backgroundColor },
        owed: { color: owed.textDecorationColor, background: owed.backgroundColor },
        restColor: expected("color-mix(in srgb, var(--ink) 40%, transparent)"),
        owedColor: expected("color-mix(in srgb, var(--obligation) 70%, transparent)"),
      };
    }, { rest: restingThread, owed: owedThread });
    expect(resting.rest).toEqual({ color: resting.restColor, background: "rgba(0, 0, 0, 0)" });
    expect(resting.owed).toEqual({ color: resting.owedColor, background: "rgba(0, 0, 0, 0)" });

    const margin = page.locator("#margin");
    await margin.locator(`.margin-row[data-thread="${mentionThread}"]`).click();
    const mention = margin.locator(`.margin-card[data-thread="${mentionThread}"] .mention`);
    await expect(mention).toHaveText(`@${longSeat}`);
    const mentionLayout = await mention.evaluate((node) => {
      const mentionRects = [...node.getClientRects()];
      const following = document.createRange();
      following.selectNodeContents(node.nextSibling!);
      const followingRects = [...following.getClientRects()];
      return {
        fragments: mentionRects.length,
        overlaps: mentionRects.some((a) => followingRects.some((b) =>
          a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top)),
        style: {
          display: getComputedStyle(node).display,
          family: getComputedStyle(node).fontFamily,
          color: getComputedStyle(node).color,
          border: getComputedStyle(node).borderTopWidth,
          background: getComputedStyle(node).backgroundColor,
          width: getComputedStyle(node).width,
        },
      };
    });
    expect(mentionLayout).toEqual({
      fragments: 1,
      overlaps: false,
      style: {
        display: "inline",
        family: '"IBM Plex Mono", "SF Mono", Menlo, monospace',
        color: "rgb(122, 74, 31)",
        border: "0px",
        background: "rgba(0, 0, 0, 0)",
        width: "auto",
      },
    });

    await margin.locator(`.margin-row[data-thread="${owedThread}"]`).click();
    const owedCard = margin.locator(`.margin-card[data-thread="${owedThread}"]`);
    await owedCard.locator(".margin-turns-disclose").click();
    await expect(owedAnchor).toHaveClass(/zthread-active/);
    await expect(owedAnchor).toHaveCSS("background-color", "rgba(241, 188, 38, 0.3)");
    await page.locator("#masthead").hover();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(owedAnchor).not.toHaveClass(/is-margin-associated/);

    await owedCard.hover();
    await expect(owedAnchor).toHaveClass(/is-margin-associated/);
    await page.locator("#masthead").hover();
    await expect(owedAnchor).not.toHaveClass(/is-margin-associated/);
    await owedCard.focus();
    await expect(owedAnchor).toHaveClass(/is-margin-associated/);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

    await owedAnchor.hover();
    await expect(owedCard).toHaveClass(/is-anchor-associated/);
    await page.locator("#masthead").hover();
    await expect(owedCard).not.toHaveClass(/is-anchor-associated/);
    // Prose has no tab stops. Make this fixture programmatically focusable to exercise
    // the delegated focus association, without asserting that production adds tabindex.
    await owedAnchor.evaluate((anchor) => { anchor.tabIndex = -1; anchor.focus(); });
    await expect(owedCard).toHaveClass(/is-anchor-associated/);
    await expect(owedAnchor).toBeFocused();
    await owedAnchor.evaluate((anchor) => anchor.removeAttribute("tabindex"));
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

    const flow = await owedCard.evaluate((card) => {
      const margin = document.getElementById("margin")!;
      const style = getComputedStyle(margin);
      return {
        cardHeight: card.getBoundingClientRect().height,
        viewportHeight: innerHeight,
        marginPosition: style.position,
        marginOverflow: style.overflowY,
        marginScroll: margin.scrollTop,
      };
    });
    expect(flow.cardHeight).toBeGreaterThan(flow.viewportHeight);
    expect(flow.marginPosition).toBe("static");
    expect(flow.marginOverflow).toBe("visible");
    expect(flow.marginScroll).toBe(0);
    await owedCard.locator(".margin-resolve").scrollIntoViewIfNeeded();

    await expect(owedCard.locator(".margin-resolve")).toBeInViewport();
    await owedCard.locator(".margin-reply-door").click();
    await owedCard.locator(".margin-reply-input").scrollIntoViewIfNeeded();
    await expect(owedCard.locator(".margin-reply-input")).toBeInViewport();
    expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0);
    expect(await margin.evaluate((node) => node.scrollTop)).toBe(0);

    await test.info().attach("margin-corrections", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
    await owedCard.locator(".margin-resolve").click();
    await expect(page.locator(`[class~="zthread-${owedThread}"]`)).toHaveCount(0);
    await expect(page.locator(".zthread-active")).toHaveCount(0);

    await margin.locator(`.margin-row[data-thread="${recordThread}"]`).click();
    await expect(margin.locator(`.margin-card[data-thread="${recordThread}"]`)).toBeVisible();
    await expect(page.locator(".zthread-active")).toHaveCount(0);
  } finally {
    await session.stop();
  }
});
