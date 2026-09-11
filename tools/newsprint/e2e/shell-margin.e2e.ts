import { expect, test, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TSX_LOADER, startSession, txnNames, zettel } from "./harness.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED_QUESTION = join(HERE, "seed-margin-question.ts");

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

const comment = (record: string, home: string, block: string, text: string): string => {
  const result = zettel(["comment", "--agent", "cc/asker", record, block, text], home);
  expect(result.status, result.stderr || result.stdout).toBe(0);
  return threadFrom(result.stdout);
};

const seedQuestion = (record: string, home: string, thread: string): void => {
  const result = spawnSync("node", [
    "--import", TSX_LOADER, SEED_QUESTION,
    record, "cc/asker", thread, "Ship this margin?", JSON.stringify(["Ship", "Wait"]), "0",
  ], {
    cwd: home,
    encoding: "utf8",
    env: {
      ...process.env,
      ZETTEL_AGENT: "",
      XDG_CONFIG_HOME: join(home, "xdg"),
      XDG_STATE_HOME: join(home, "state"),
      XDG_DATA_HOME: join(home, "data"),
      ZETTEL_NO_BROWSER: "1",
    },
  });
  expect(result.status, result.stderr || result.stdout).toBe(0);
};

const selectText = async (page: Page, words: string): Promise<void> => {
  await page.locator("#editor").evaluate((host, selected) => {
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    let node: Text | null;
    while ((node = walker.nextNode() as Text | null) !== null) {
      const from = node.data.indexOf(selected);
      if (from < 0) continue;
      const range = document.createRange();
      range.setStart(node, from);
      range.setEnd(node, from + selected.length);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      (host as HTMLElement).focus();
      host.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
      return;
    }
    throw new Error(`could not select ${JSON.stringify(selected)}`);
  }, words);
};

const longDocument = (): string => ["One", "Two", "Three", "Four"]
  .flatMap((heading, section) => [
    `${section === 0 ? "#" : "##"} ${heading}`,
    ...Array.from({ length: 24 }, (_, row) => `Section ${section + 1} passage ${row + 1}`),
  ])
  .join("\n\n");

test("the new shell margin is anchored in place and its explicit writes use the existing post door", async ({ page }) => {
  const session = await startSession({ prefix: "shell-margin-e2e-", seat: "agent" });
  try {
    const appended = zettel(["append", "--agent", "cc/asker", session.rec, longDocument()], session.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);

    const owedPost = zettel([
      "post", "--agent", "cc/asker", session.rec, `@${session.seat} can you review the whole record?`,
    ], session.home);
    expect(owedPost.status, owedPost.stderr || owedPost.stdout).toBe(0);
    const owedThread = threadFrom(owedPost.stdout);
    const quietPost = zettel(["post", "--agent", "cc/peer", session.rec, "A quiet record note"], session.home);
    expect(quietPost.status, quietPost.stderr || quietPost.stdout).toBe(0);

    const sameBlock = handleFor(session.rec, session.home, "Section 2 passage 12");
    const questionThread = comment(session.rec, session.home, sameBlock, "First note on this exact passage");
    comment(session.rec, session.home, sameBlock, "Second note on this exact passage");
    comment(session.rec, session.home, handleFor(session.rec, session.home, "Section 1 passage 4"), "Early note");
    comment(session.rec, session.home, handleFor(session.rec, session.home, "Section 2 passage 13"), "Crowded note");
    const pushThread = comment(
      session.rec,
      session.home,
      handleFor(session.rec, session.home, "Section 2 passage 15"),
      "Long review context ".repeat(80),
    );
    const afterPushThread = comment(
      session.rec, session.home, handleFor(session.rec, session.home, "Section 2 passage 18"), "After the long card",
    );
    const lateThread = comment(
      session.rec, session.home, handleFor(session.rec, session.home, "Section 4 passage 20"), "Late note",
    );
    seedQuestion(session.rec, session.home, questionThread);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect.poll(() => page.locator("#editor").evaluate((element) => element instanceof HTMLElement && element.isContentEditable)).toBe(true);

    const geometry = await page.locator("#document-region").evaluate((region) => {
      const documentBox = document.getElementById("editor")!.getBoundingClientRect();
      const marginBox = document.getElementById("margin")!.getBoundingClientRect();
      const regionBox = region.getBoundingClientRect();
      return {
        region: regionBox.width,
        document: documentBox.width,
        gap: marginBox.left - documentBox.right,
        margin: marginBox.width,
        centered: Math.abs(regionBox.left - (innerWidth - regionBox.right)),
      };
    });
    expect(geometry.region).toBeCloseTo(1100, 0);
    expect(geometry.document).toBeCloseTo(660, 0);
    expect(geometry.gap).toBeCloseTo(40, 0);
    expect(geometry.margin).toBeCloseTo(400, 0);
    expect(geometry.centered).toBeLessThan(1);

    const margin = page.locator("#margin");
    await expect(margin.locator(".margin-register-title")).toHaveText(["TO THIS DOCUMENT"]);
    await expect(margin.locator(".margin-register-record .margin-row")).toHaveCount(2);
    await expect(margin.locator(".margin-cluster")).toContainText("2 threads on this passage");
    await expect(margin.locator(".margin-show-all")).toHaveCount(0);
    await expect(margin.locator(".margin-waiting")).toHaveText("waiting on you");
    expect(await margin.textContent()).not.toMatch(/your turn|needs you|awaits/i);
    const seatColors = await margin.locator(".margin-seat").evaluateAll((seats) => ({
      actual: seats.map((seat) => getComputedStyle(seat).color),
      identity: getComputedStyle(document.documentElement).getPropertyValue("--identity").trim(),
    }));
    expect(new Set(seatColors.actual)).toEqual(new Set(["rgb(122, 74, 31)"]));
    expect(seatColors.identity).toBe("#7A4A1F");

    await expect.poll(() => page.evaluate((handle) => {
      const row = document.querySelector<HTMLElement>(`#margin .margin-row[data-thread="${handle}"]`);
      const anchor = [...document.querySelectorAll<HTMLElement>("#editor .zthread")]
        .find((element) => element.classList.contains(`zthread-${handle}`));
      return row === null || anchor === undefined ? Infinity
        : Math.abs(row.getBoundingClientRect().top - anchor.getBoundingClientRect().top);
    }, lateThread)).toBeLessThanOrEqual(12);

    const beforeOpen = await page.evaluate((handles) => ({
      recordTop: document.querySelector(".margin-register-record")!.getBoundingClientRect().top + scrollY,
      nextTop: document.querySelector<HTMLElement>(`.margin-row[data-thread="${handles.after}"]`)!
        .getBoundingClientRect().top + scrollY,
    }), { push: pushThread, after: afterPushThread });
    await margin.locator(`.margin-row[data-thread="${pushThread}"]`).click();
    await expect(margin.locator(`.margin-card[data-thread="${pushThread}"]`)).toBeVisible();
    await expect.poll(() => margin.locator(`.margin-row[data-thread="${afterPushThread}"]`)
      .evaluate((row) => row.getBoundingClientRect().top + scrollY)).toBeGreaterThan(beforeOpen.nextTop + 100);
    const openGeometry = await margin.evaluate((host) => ({
      recordTop: host.querySelector(".margin-register-record")!.getBoundingClientRect().top + scrollY,
      overflowY: getComputedStyle(host).overflowY,
      pageHeight: document.documentElement.scrollHeight,
      cardBottom: host.querySelector(".margin-card")!.getBoundingClientRect().bottom + scrollY,
    }));
    expect(openGeometry.recordTop).toBeCloseTo(beforeOpen.recordTop, 0);
    expect(openGeometry.overflowY).not.toMatch(/auto|scroll/);
    expect(openGeometry.pageHeight).toBeGreaterThan(900);
    expect(openGeometry.pageHeight).toBeGreaterThanOrEqual(openGeometry.cardBottom);
    await margin.locator(`.margin-row[data-thread="${pushThread}"]`).click();
    await expect(margin.locator(`.margin-card[data-thread="${pushThread}"]`)).toHaveCount(0);
    await expect.poll(() => margin.locator(`.margin-row[data-thread="${afterPushThread}"]`)
      .evaluate((row) => row.getBoundingClientRect().top + scrollY)).toBeCloseTo(beforeOpen.nextTop, 0);

    const readOnlyBefore = txnNames(session.rec).length;
    await page.evaluate(() => scrollTo({ top: 0 }));
    await page.locator(".minimap-thread.is-cluster").click();
    await expect(margin.locator(".margin-filter-head")).toHaveCount(0);
    await expect(margin.locator(`.margin-row[data-thread="${questionThread}"]`)).toBeVisible();
    await margin.locator(`.margin-row[data-thread="${questionThread}"]`).click();
    await expect(margin).toContainText("Ship this margin?");
    await expect(margin.locator(".margin-option")).toHaveCount(2);
    await expect(margin.locator("[data-margin-option-tap], .margin-option-tap")).toHaveCount(0);
    expect(txnNames(session.rec)).toHaveLength(readOnlyBefore);

    await margin.locator(`.margin-row[data-thread="${owedThread}"]`).click();
    await margin.locator(".margin-reply-door").click();
    await margin.locator(".margin-reply-input").fill("Reviewed from the margin");
    const beforeReply = txnNames(session.rec).length;
    await margin.locator(".margin-reply").click();
    await expect(margin).toContainText("Reviewed from the margin");
    await expect.poll(() => txnNames(session.rec).length).toBeGreaterThan(beforeReply);
    const postedTurn = margin.locator(".margin-turn").filter({ hasText: "Reviewed from the margin" });
    await expect(postedTurn.locator(".margin-time")).toHaveText("just now");
    await page.reload();
    await expect(page.locator("#boot-status")).toBeHidden();
    await margin.locator(`.margin-row[data-thread="${owedThread}"]`).click();
    await expect(postedTurn.locator(".margin-time")).toHaveText("just now");
    const beforeResolve = txnNames(session.rec).length;
    await margin.locator(".margin-resolve").click();
    await expect(margin.locator(`.margin-card[data-thread="${owedThread}"]`)).toHaveCount(0);
    await expect.poll(() => txnNames(session.rec).length).toBeGreaterThan(beforeResolve);

    await margin.locator(".margin-compose-door").click();
    await margin.locator(".margin-compose-input").fill(`A new whole-record note for @${session.seat}`);
    const beforePost = txnNames(session.rec).length;
    await margin.locator(".margin-compose-form .margin-send").click();
    await expect(margin).toContainText("A new whole-record note");
    await expect.poll(() => txnNames(session.rec).length).toBeGreaterThan(beforePost);

    const beforeComment = txnNames(session.rec).length;
    await page.getByText("Section 4 passage 24", { exact: true }).scrollIntoViewIfNeeded();
    await selectText(page, "Section 4 passage 24");
    await page.locator(".floating-toolbar.is-open").getByRole("button", { name: "Comment on selection" }).click();
    await expect(margin.locator(".margin-reply-input")).toBeFocused();
    await expect.poll(() => txnNames(session.rec).length).toBeGreaterThan(beforeComment);

    const comments = zettel(["read", session.rec, "--comments"], session.home);
    expect(comments.status, comments.stderr || comments.stdout).toBe(0);
    expect(comments.stdout).toContain("Reviewed from the margin");
    expect(comments.stdout).toContain("A new whole-record note");
    expect(comments.stdout).toMatch(new RegExp(`^● \\[resolved\\] \\(this record\\)  thread=${owedThread}$`, "m"));

    await page.reload();
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect(page.locator("#margin")).toContainText("A new whole-record note");
  } finally {
    await session.stop();
  }
});

test("the margin animates live branch work without disturbing a draft", async ({ page }, testInfo) => {
  const session = await startSession({ prefix: "shell-working-e2e-", seat: "agent" });
  try {
    const appended = zettel(["append", "--agent", "julian", session.rec,
      "# Security review\n\nPartners can access the tracking portal."], session.home);
    expect(appended.status, appended.stderr).toBe(0);
    const thread = comment(session.rec, session.home,
      handleFor(session.rec, session.home, "Partners can access"), "Please suggest improvements to this passage.");
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${session.origin}/r/?as=julian`);
    await expect(page.locator("#boot-status")).toBeHidden();
    await page.locator(`.margin-row[data-thread="${thread}"]`).click();
    const card = page.locator(`.margin-card[data-thread="${thread}"]`);
    const root = await card.locator("[data-reply]").first().getAttribute("data-reply");
    await card.locator(".margin-reply-door").click();
    const draft = card.getByRole("combobox", { name: "Reply to thread" });
    await draft.fill("Also check the portal login.");
    const before = txnNames(session.rec);
    const posted = await page.request.post(`${session.butlerUrl}/working`, {
      data: { seat: "archivist/claude", thread, file: "julian.1.json", branch: root, reply: root },
    });
    expect(posted.ok()).toBe(true);
    const spinner = card.locator(`[data-reply="${root}"] .working-spinner`);
    await expect(spinner).toBeVisible();
    await expect(card.getByRole("status")).toHaveText("archivist/claude is replying…");
    await expect(card.locator(".margin-byline .working-spinner")).toHaveCount(0);
    await expect(spinner).toHaveCSS("animation-name", "margin-working");
    const motion = await spinner.evaluate(async (node) => {
      getComputedStyle(node).transform;
      const animation = node.getAnimations()[0];
      const before = Number(animation?.currentTime ?? 0);
      await new Promise((resolve) => setTimeout(resolve, 300));
      return { connected: node.isConnected, elapsed: Number(animation?.currentTime ?? 0) - before };
    });
    expect(motion.connected, "layout must retain the animated node").toBe(true);
    expect(motion.elapsed, "the spinner must actually advance, not restart on each paint").toBeGreaterThan(150);
    await expect(draft).toBeFocused();
    await expect(draft).toHaveValue("Also check the portal login.");
    await page.screenshot({ path: testInfo.outputPath("thread-working.png"), fullPage: true });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(spinner).toHaveCSS("animation-name", "none");
    expect(txnNames(session.rec)).toEqual(before);
    const answered = zettel(["reply", "--agent", "archivist/claude", session.rec, thread,
      "The portal protocol depends on the server configuration."], session.home);
    expect(answered.status, answered.stderr).toBe(0);
    await expect(card.locator(".working-spinner")).toHaveCount(0);
    // The process claim is deliberately still live, including after a reconnect.
    await page.reload();
    await expect(page.locator("#boot-status")).toBeHidden();
    await page.locator(`.margin-row[data-thread="${thread}"]`).click();
    await expect(card.getByText("The portal protocol depends on the server configuration.")).toBeVisible();
    await expect(card.locator(".working-spinner")).toHaveCount(0);
    expect((await page.request.post(`${session.butlerUrl}/working/clear`, {
      data: { seat: "archivist/claude", thread, file: "julian.1.json" },
    })).ok()).toBe(true);
    await expect(card.locator(".working-spinner")).toHaveCount(0);
  } finally { await session.stop(); }
});
