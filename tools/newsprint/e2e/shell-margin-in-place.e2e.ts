import { expect, test, type Locator, type Page } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { startSession, txnNames, zettel, type Session } from "./harness.ts";

const run = (session: Session, seat: string, ...args: string[]): string => {
  const result = zettel(["--agent", seat, ...args], session.home);
  expect(result.status, result.stderr || result.stdout).toBe(0);
  return result.stdout;
};

const block = (session: Session, words: string): string => {
  const line = run(session, session.seat, "read", session.rec, "--handles").split("\n")
    .find((line) => line.includes(words));
  if (line === undefined) throw new Error(`No block: ${words}`);
  return line.trim().split(/\s+/)[0]!;
};

const comment = (session: Session, words: string, message: string, seat = "cc/asker"): string => {
  const output = run(session, seat, "comment", session.rec, block(session, words), message);
  const handle = /thread (\S+)/.exec(output)?.[1];
  if (handle === undefined) throw new Error(output);
  return handle;
};

const styles = (node: Locator, properties: string[], pseudo?: string) => node.evaluate((node, { properties, pseudo }) => {
  const style = getComputedStyle(node, pseudo);
  return Object.fromEntries(properties.map((property) => [property, style.getPropertyValue(property)]));
}, { properties, pseudo });

const y = (node: Locator): Promise<number> => node.evaluate((node) => node.getBoundingClientRect().top + scrollY);

const watchMotion = (page: Page): Promise<void> => page.addInitScript(() => {
  const animate = Element.prototype.animate;
  const win = window as typeof window & { __marginMotion: { key: string | null; duration: number }[] };
  win.__marginMotion = [];
  Element.prototype.animate = function (frames, options) {
    const duration = typeof options === "number" ? options : Number(options?.duration ?? 0);
    win.__marginMotion.push({ key: this.getAttribute("data-margin-motion-key"), duration });
    return animate.call(this, frames, options);
  };
});

test("one anchored column fans out in place, keeps testimony in its footer, and resolves every dress value", async ({ page }) => {
  const session = await startSession({ prefix: "margin-in-place-", seat: "agent" });
  try {
    await watchMotion(page);
    run(session, session.seat, "append", session.rec, [
      "# The margin, in place",
      "Threads live beside the passages they are about. The page remains the one scroller.",
      "## A quiet conversation",
      "The relay holds a mailbox per record, with durable bytes and a wake channel.",
      "## More than one voice",
      "Wakes are information-poor by design. The frame says something changed and nothing else.",
      "A nearby passage remains in position while its neighbour opens.",
      "## What the record keeps",
      "A resolved observation keeps its place in the record.",
      "This passage will be removed after its conversation is recorded.",
    ].join("\n\n"));
    const openThread = comment(session, "The relay holds", "Serialized by what, exactly? If two members post at once, who decides the order?", "cc/unclaimed");
    run(session, session.seat, "reply", session.rec, openThread, "The mailbox — one per record, so writes serialize by construction. Order is not truth though.");
    const reading = run(session, session.seat, "read", session.rec, "--comments");
    const replyHandles = [...reading.matchAll(/reply=(\S+)/g)].map((match) => match[1]!);
    expect(replyHandles.length).toBeGreaterThanOrEqual(2);
    run(session, "alex", "reply", session.rec, `reply=${replyHandles[1]}`, "Worth a sentence in the text itself?");
    run(session, session.seat, "reply", session.rec, `reply=${replyHandles[1]}`, "Agreed — draft it as a suggestion.");
    run(session, "archivist/claude", "reply", session.rec, openThread, "One sentence proposed on the paragraph.");
    const first = comment(session, "Wakes are information", "Keep the wake channel honest.");
    const second = comment(session, "Wakes are information", `@${session.seat} keep the reconnect diagram?`);
    const later = comment(session, "A nearby passage", "A later row must move down and recover.");
    const resolved = comment(session, "A resolved observation", "This is settled.");
    run(session, "cc/asker", "resolve", session.rec, resolved);
    const gone = comment(session, "This passage will be removed", "The conversation remains testimony.");
    run(session, session.seat, "remove", session.rec, block(session, "This passage will be removed"));
    run(session, "cc/asker", "post", session.rec, "A quiet note to this document.");

    // An unsigned reading fixture with an absent claim. No record file is rewritten.
    await page.route("**/r/doc", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      for (const file of body.txns) {
        if (file.content.agent === "cc/unclaimed") delete file.content.meta.time;
      }
      await route.fulfill({ response, json: body });
    });
    await page.setViewportSize({ width: 1440, height: 980 });
    await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    const margin = page.locator("#margin");
    const footer = margin.locator(".margin-footer");
    const row = (handle: string) => margin.locator(`.margin-row[data-thread="${handle}"]`);
    await expect(footer.locator("summary")).toHaveText("1 resolved · 1 whose passage is gone");
    await expect(footer.locator(".margin-row")).toHaveCount(2);
    await expect(footer.locator(`.margin-row[data-thread="${resolved}"]`)).toHaveCount(1);
    await expect(footer.locator(`.margin-row[data-thread="${gone}"]`)).toHaveCount(1);
    await expect(margin.locator(".margin-filter-head, .margin-show-all, [data-mode], [data-pane]")).toHaveCount(0);
    expect(await styles(footer.locator("summary"), ["font-size", "line-height", "color", "border-bottom-width", "border-top-width", "border-left-width", "border-right-width", "border-radius"]))
      .toEqual({ "font-size": "11px", "line-height": "14px", color: "rgb(141, 134, 122)", "border-bottom-width": "1px", "border-top-width": "0px", "border-left-width": "0px", "border-right-width": "0px", "border-radius": "0px" });
    expect((await styles(footer.locator("summary"), ["font-family"]))["font-family"]).toContain("Inter");
    const before = txnNames(session.rec);
    await footer.locator("summary").click();
    await expect(row(gone)).toBeVisible();
    await footer.locator("summary").click();
    await expect(row(gone)).toBeHidden();
    await page.locator("#masthead").hover();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.screenshot({ path: "/private/tmp/margin-in-place-quiet.png", fullPage: true });

    const registerTop = await y(margin.locator(".margin-register-record"));
    const laterTop = await y(row(later));
    const cluster = margin.locator(".margin-cluster");
    const clusterTop = await y(cluster);
    await cluster.scrollIntoViewIfNeeded();
    const beforeScroll = await page.evaluate(() => scrollY);
    await page.evaluate(() => { (window as typeof window & { __marginMotion: unknown[] }).__marginMotion = []; });
    await cluster.click();
    expect(await page.evaluate(() => (window as typeof window & { __marginMotion: { duration: number }[] }).__marginMotion
      .map(({ duration }) => duration))).toEqual(expect.arrayContaining([140, 220]));
    if (process.env["ZETTEL_PAPER_RECEIPTS"] === "1") {
      await page.evaluate(() => {
        for (const animation of document.getAnimations()) {
          const duration = Number(animation.effect?.getTiming().duration ?? 0);
          animation.pause();
          animation.currentTime = duration / 2;
        }
      });
      await page.screenshot({ path: "/private/tmp/margin-cluster-motion-mid.png", fullPage: true });
      await page.evaluate(() => { for (const animation of document.getAnimations()) animation.finish(); });
    }
    await expect(cluster).toHaveAttribute("aria-expanded", "true");
    await expect(row(first)).toBeVisible();
    await expect(row(second)).toBeVisible();
    await expect.poll(() => y(row(later))).toBeGreaterThan(laterTop);
    expect(await y(cluster)).toBeCloseTo(clusterTop, 0);
    expect(await page.evaluate(() => scrollY)).toBe(beforeScroll);
    expect(await y(margin.locator(".margin-register-record"))).toBeCloseTo(registerTop, 0);
    await expect(cluster).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(cluster).toBeFocused();
    await expect(row(first)).toBeHidden();
    await expect.poll(() => y(row(later))).toBeCloseTo(laterTop, 0);
    expect(await page.evaluate(() => scrollY)).toBe(beforeScroll);

    // The long-document neighbour gate exercises the minimap's cluster arrival.
    await cluster.click();
    await expect(cluster).toHaveAttribute("aria-expanded", "true");

    await row(openThread).click();
    let card = margin.locator(`.margin-card[data-thread="${openThread}"]`);
    card = margin.locator(`.margin-card[data-thread="${openThread}"]`);
    await expect(card.locator(".margin-reply-door")).toHaveCount(1);
    await expect(card.locator(".margin-turn")).toHaveCount(2);
    const history = card.locator(".margin-turns-disclose");
    await expect(history).toHaveText("Show 3 hidden turns");
    await page.evaluate(() => { (window as typeof window & { __marginMotion: unknown[] }).__marginMotion = []; });
    await history.click();
    if (process.env["ZETTEL_PAPER_RECEIPTS"] === "1") {
      await page.evaluate(() => {
        for (const animation of document.getAnimations()) {
          animation.pause();
          animation.currentTime = Number(animation.effect?.getTiming().duration ?? 0) / 2;
        }
      });
      await page.screenshot({ path: "/private/tmp/margin-thread-history-motion-mid.png", fullPage: true });
      await page.evaluate(() => { for (const animation of document.getAnimations()) animation.finish(); });
    }
    await expect(card.locator(".margin-turn")).toHaveCount(5);
    expect(await page.evaluate(() => (window as typeof window & { __marginMotion: { duration: number }[] }).__marginMotion
      .map(({ duration }) => duration))).toEqual(expect.arrayContaining([140, 220]));
    await expect(history).toHaveText("Hide 3 earlier turns");
    await expect(card.locator(".margin-time").first()).toHaveText("time unclaimed");
    await expect(card.locator(".margin-time").nth(1)).not.toHaveText("time unclaimed");
    expect(await styles(card, ["padding-top", "padding-right", "padding-bottom", "padding-left", "row-gap"]))
      .toEqual({ "padding-top": "13px", "padding-right": "15px", "padding-bottom": "13px", "padding-left": "15px", "row-gap": "10px" });
    expect(await styles(card.locator(".margin-quote"), ["font-size", "line-height", "font-style", "color"]))
      .toEqual({ "font-size": "10.5px", "line-height": "14px", "font-style": "italic", color: "rgb(141, 134, 122)" });
    expect(await styles(card.locator(".margin-resolve"), ["font-size", "line-height", "color"]))
      .toEqual({ "font-size": "12.5px", "line-height": "16px", color: "rgb(122, 74, 31)" });
    await expect(card.locator(".margin-resolve")).toHaveCount(1);
    await expect(card.locator(".margin-card-head .margin-resolve")).toHaveCount(0);
    expect(await card.locator(".margin-exit-row").evaluate((row) => {
      const reply = row.querySelector(".margin-reply-input")!.getBoundingClientRect();
      const resolve = row.querySelector(".margin-resolve")!.getBoundingClientRect();
      return Math.abs(resolve.left - reply.right - 12) < 1
        && Math.abs(resolve.top + resolve.height / 2 - reply.top - reply.height / 2) < 1;
    })).toBe(true);
    const turns = card.locator(".margin-turn");
    expect(await styles(turns.first(), ["row-gap"])).toEqual({ "row-gap": "4px" });
    expect(await styles(turns.first().locator(".margin-seat"), ["font-size", "font-weight", "line-height", "color"]))
      .toEqual({ "font-size": "11px", "font-weight": "600", "line-height": "14px", color: "rgb(122, 74, 31)" });
    expect((await styles(turns.first().locator(".margin-seat"), ["font-family"]))["font-family"]).toContain("IBM Plex Mono");
    expect(await styles(turns.nth(1).locator(".margin-seat"), ["color"])).toEqual({ color: "rgb(26, 23, 18)" });
    expect(await styles(turns.last().locator(".margin-seat"), ["color"])).toEqual({ color: "rgb(122, 74, 31)" });
    expect(await styles(turns.first().locator(".margin-time"), ["font-size", "line-height", "color", "text-align"]))
      .toEqual({ "font-size": "10px", "line-height": "12px", color: "rgb(141, 134, 122)", "text-align": "right" });
    expect((await styles(turns.first().locator(".margin-time"), ["font-family"]))["font-family"]).toContain("Inter");
    expect(await turns.first().locator(".margin-byline").evaluate((byline) =>
      Math.abs(byline.getBoundingClientRect().right - byline.querySelector("time")!.getBoundingClientRect().right))).toBeLessThan(1);
    expect(await styles(turns.first().locator(".margin-turn-body"), ["font-size", "line-height", "color"]))
      .toEqual({ "font-size": "12.5px", "line-height": "18.75px", color: "rgb(26, 23, 18)" });
    expect((await styles(turns.first().locator(".margin-turn-body"), ["font-family"]))["font-family"]).toContain("Inter");
    expect(await styles(turns.nth(1).locator(".margin-turn-body"), ["color"])).toEqual({ color: "rgb(74, 65, 55)" });
    expect(await styles(card.locator(".margin-branch"), ["padding-left", "column-gap"]))
      .toEqual({ "padding-left": "6px", "column-gap": "10px" });
    expect(await styles(card.locator(".margin-branch-rail"), ["width", "background-color"]))
      .toEqual({ width: "2px", "background-color": "color(srgb 0.478431 0.290196 0.121569 / 0.25)" });
    expect(await styles(card.locator(".margin-branch-turns"), ["row-gap"])).toEqual({ "row-gap": "8px" });
    expect(await styles(card.locator(".is-branch .margin-seat").first(), ["font-size", "line-height", "font-weight"]))
      .toEqual({ "font-size": "10.5px", "line-height": "14px", "font-weight": "600" });
    expect(await styles(card.locator(".is-branch .margin-turn-body").first(), ["font-size", "line-height"]))
      .toEqual({ "font-size": "12px", "line-height": "18px" });
    const replyDoor = card.locator(".margin-reply-door");
    await expect(replyDoor).toHaveAttribute("aria-label", "Reply to this conversation");
    const restingStyle = await styles(replyDoor, ["background-color", "border-radius", "padding-top", "padding-right", "padding-bottom", "padding-left", "font-size", "line-height", "font-family", "color"]);
    await replyDoor.click();
    const composer = card.locator(".margin-reply-input");
    expect(await styles(composer, ["background-color", "border-radius", "padding-top", "padding-right", "padding-bottom", "padding-left", "font-size", "line-height"]))
      .toEqual({ "background-color": "rgb(247, 243, 233)", "border-radius": "2px", "padding-top": "7px", "padding-right": "11px", "padding-bottom": "7px", "padding-left": "11px", "font-size": "12.5px", "line-height": "16px" });
    expect((await styles(composer, ["font-family"]))["font-family"]).toContain("Inter");
    expect(await styles(composer, ["color"], "::placeholder")).toEqual({ color: "rgb(141, 134, 122)" });
    expect(restingStyle).toEqual({
      ...(await styles(composer, ["background-color", "border-radius", "padding-top", "padding-right", "padding-bottom", "padding-left", "font-size", "line-height", "font-family"])),
      color: "rgb(141, 134, 122)",
    });
    await expect(composer).toHaveAttribute("placeholder", "Reply…");
    const composerHeight = (await composer.boundingBox())!.height;
    await composer.focus();
    expect((await composer.boundingBox())!.height).toBe(composerHeight);
    await composer.fill("@a");
    await expect(card.locator(".margin-mention-menu")).toBeVisible();
    await expect(card.locator("button")).toHaveCount(0);
    await composer.fill("");
    await composer.blur();
    expect(await styles(row(later), ["height", "background-color", "border-radius"]))
      .toEqual({ height: "34px", "background-color": "rgba(0, 0, 0, 0)", "border-radius": "0px" });
    await expect(row(later).locator(".margin-chevron")).toHaveCount(1);
    expect(await styles(row(later).locator(".margin-row-text"), ["white-space"])).toEqual({ "white-space": "nowrap" });
    await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); scrollTo(0, 0); });
    await page.locator("#masthead").hover();
    await page.screenshot({ path: "/private/tmp/margin-in-place-open.png", fullPage: true });
    expect(txnNames(session.rec)).toEqual(before);
  } finally { await session.stop(); }
});

test("closed collapsibles seat conversations at their actionable summary and re-seat on opening", async ({ page }) => {
  const session = await startSession({ prefix: "margin-details-", seat: "agent" });
  try {
    const input = join(session.home, "blocks.json");
    writeFileSync(input, JSON.stringify([
      { kind: "heading", text: "A folded passage" },
      { kind: "paragraph", text: "The conversation remains reachable while the details is closed." },
      { kind: "details", id: "outer", text: "Outer summary" },
      { kind: "paragraph", parent: "outer", text: "A little context before the nested disclosure." },
      { kind: "details", id: "inner", parent: "outer", text: "Inner summary" },
      { kind: "paragraph", parent: "inner", text: "The actual anchored passage lives inside." },
    ]));
    run(session, session.seat, "append", "--blocks", input, session.rec);
    const thread = comment(session, "The actual anchored", "A conversation in the details.");
    await page.setViewportSize({ width: 1440, height: 980 });
    await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    const row = page.locator(`.margin-row[data-thread="${thread}"]`);
    const details = page.locator("#editor details");
    const outer = details.first();
    const inner = details.nth(1);
    const before = txnNames(session.rec);
    const aligned = async (target: Locator) => expect.poll(async () => Math.abs(await y(row) - await y(target))).toBeLessThan(2);
    await expect(row).toBeVisible();
    await aligned(outer.locator(":scope > summary"));
    await outer.locator(":scope > summary > button").click();
    await aligned(inner.locator(":scope > summary"));
    await inner.locator(":scope > summary > button").click();
    await aligned(page.locator(`[class~="zthread-${thread}"]`).first());
    await outer.locator(":scope > summary > button").click();
    await aligned(outer.locator(":scope > summary"));
    await expect(page.locator(".margin-footer")).toHaveCount(0);
    expect(txnNames(session.rec)).toEqual(before);
  } finally { await session.stop(); }
});
