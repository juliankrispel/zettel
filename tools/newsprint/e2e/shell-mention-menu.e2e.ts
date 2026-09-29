import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mentionedSeats } from "@zettel/marginalia";
import { startSession, txnNames, waitUntilReady, zettel } from "./harness.ts";

/*
 * WHAT THIS FILE USED TO GATE, AND WHY IT DOES NOT (board row 180, 2026-09-28).
 *
 * Two scenes stood here, both built on `runners.json`. The first wrote two runner entries and
 * asserted that the staff reading named them, that the `@` menu promised "answers in minutes" for
 * each, and that sending one spawned a process the run ledger recorded. The second wrote a runner,
 * mentioned it in a record it had no grant in, and drove "Grant and send". The in-app runner is
 * retired: nothing writes a runner entry, the staff reading carries no runners, and a mention of a
 * seat nobody is holding is reported by name rather than summoning anyone. Both scenes were already
 * red at `7d861662`, before the staff page came down -- the first at its `staffReading.runners`
 * assertion, the second because a bare `@` in a fresh record now opens no menu at all.
 *
 * The second scene's subject is gone rather than moved: the margin composer computes "not yet
 * granted on this document" from `records` in the staff reading, and that array has been empty
 * since the staff-records reader was deleted. Restoring that surface needs a supplier this slice
 * deleted, so it is a decision, not a test edit.
 *
 * What survives is the half that was never about runners, and it is what this scene now covers: the
 * menu joins the people who have written to the seats it can promise for, keeps a draft across an
 * Escape, and posts a mention that starts nothing.
 */

const threadFrom = (stdout: string): string => {
  const handle = /thread (\S+)/.exec(stdout)?.[1];
  if (handle === undefined) throw new Error(`no thread handle in:\n${stdout}`);
  return handle;
};

const addedTxns = (record: string, before: ReadonlySet<string>): string[] =>
  txnNames(record).filter((name) => !before.has(name));

const mentionedIn = (record: string, names: readonly string[]): string[] =>
  [...new Set(names.flatMap((name) =>
    mentionedSeats(JSON.parse(readFileSync(join(record, "txns", name), "utf8")))))]
    .sort();

const runLedger = (home: string): { readonly seat: string; readonly thread: string }[] => {
  try {
    return readFileSync(join(home, "state", "zettel", "agent-runs.jsonl"), "utf8")
      .trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
};

test("the shell mention menu promises only what it knows, and a mention starts nothing", async ({ page }) => {
  const session = await startSession({ prefix: "shell-mention-menu-e2e-", seat: "agent" });
  try {
    const agent = zettel(["post", "--agent", "agent/overlap", session.rec, "agent testimony"], session.home);
    expect(agent.status, agent.stderr || agent.stdout).toBe(0);
    const human = zettel(["post", "--agent", "zoe", session.rec, "human testimony"], session.home);
    expect(human.status, human.stderr || human.stdout).toBe(0);
    const humanThread = threadFrom(human.stdout);

    // THE READING IS STILL SERVED, AND CARRIES NO RUNNERS. The `@` menu and the margin's own poll
    // both read this route, so it keeping its path is what row 180's replacement door stands on.
    const staff = await fetch(`${session.origin}/.well-known/zettel/staff`);
    const staffBody = await staff.text();
    expect(staff.status, staffBody).toBe(200);
    const staffReading = JSON.parse(staffBody) as { runners?: unknown; introduced?: unknown[] };
    expect(staffReading.runners, "the reading must carry no runner table").toBeUndefined();
    expect(Array.isArray(staffReading.introduced), staffBody).toBe(true);

    await page.setViewportSize({ width: 768, height: 900 });
    await page.addInitScript(() => localStorage.setItem("newsprint:theme", "dark"));
    await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await waitUntilReady(page);
    const margin = page.locator("#margin");
    await margin.locator(".margin-compose-door").focus();
    await margin.locator(".margin-compose-door").press("Enter");
    const compose = margin.locator(".margin-compose-input");
    expect(await margin.locator(".margin-compose-form").evaluate((surface) => {
      const box = surface.getBoundingClientRect();
      const lane = document.getElementById("margin")!.getBoundingClientRect();
      return box.left >= lane.left && box.right <= lane.right;
    })).toBe(true);

    const beforeMenu = new Set(txnNames(session.rec));
    await compose.fill("Draft @");
    const menu = margin.getByRole("listbox", { name: "Mention a seat" });
    await expect(menu).toBeVisible();
    // ONE OPTION, AND THE PROMISE IS THE HONEST ONE. `zoe` has written here, so she can be named;
    // her promise is what this machine can actually keep, which is that she will see it when she
    // reads. `agent/overlap` has written too and is NOT offered: an agent-shaped seat is a promise
    // about delivery, and nothing here holds that seat.
    await expect(menu.getByRole("option")).toHaveCount(1);
    await expect(menu.getByRole("option", { name: "zoe — sees it next time they read" })).toBeVisible();
    await expect(menu).not.toContainText("agent/overlap");
    await expect(menu).not.toContainText(session.seat);
    const box = await menu.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(900);
    expect(await menu.evaluate((surface) => {
      const rect = surface.getBoundingClientRect();
      const lane = document.getElementById("margin")!.getBoundingClientRect();
      return rect.left >= lane.left && rect.right <= lane.right;
    })).toBe(true);
    const marginScroll = await margin.evaluate((element) => ({
      horizontal: element.scrollWidth - element.clientWidth,
      overflowY: getComputedStyle(element).overflowY,
    }));
    expect(marginScroll.horizontal).toBeLessThanOrEqual(1);
    expect(marginScroll.overflowY).not.toMatch(/auto|scroll/);

    await compose.fill("Draft @zo");
    await expect(menu.getByRole("option")).toHaveCount(1);
    await compose.press("ArrowUp");
    await expect(menu.getByRole("option")).toHaveAttribute("aria-selected", "true");
    await compose.press("Escape");
    await expect(menu).toBeHidden();
    await expect(compose).toHaveValue("Draft @zo");
    await compose.press("Escape");
    const composeDoor = margin.locator(".margin-compose-door");
    await expect(composeDoor).toBeFocused();
    await expect(compose).toHaveCount(0);
    await composeDoor.press("Enter");
    await expect(compose).toHaveValue("Draft @zo");
    expect(txnNames(session.rec)).toEqual([...beforeMenu]);

    await compose.fill("Please @zo");
    await expect(menu.getByRole("option", { name: "zoe — sees it next time they read" })).toBeVisible();
    await compose.press("Enter");
    await expect(compose).toHaveValue("Please @zoe ");
    const beforeChosen = new Set(txnNames(session.rec));
    await margin.locator(".margin-compose-form .margin-send").click();
    await expect.poll(() => txnNames(session.rec).length).toBeGreaterThan(beforeChosen.size);
    expect(mentionedIn(session.rec, addedTxns(session.rec, beforeChosen))).toEqual(["zoe"]);
    // NOTHING WAS STARTED, and that is the point of row 180 rather than an absence of coverage.
    expect(runLedger(session.home)).toEqual([]);

    await page.reload();
    await waitUntilReady(page);
    await margin.locator(`.margin-row[data-thread="${humanThread}"]`).click();
    const replyDoor = margin.locator(".margin-reply-door");
    await replyDoor.focus();
    await replyDoor.press("Enter");
    const reply = margin.locator(".margin-reply-input");
    await reply.fill("Reply @zo");
    await expect(menu.getByRole("option", { name: "zoe — sees it next time they read" })).toBeVisible();
    await reply.press("Enter");
    await expect(reply).toHaveValue("Reply @zoe ");
    const beforeReply = new Set(txnNames(session.rec));
    await margin.getByRole("button", { name: "Send reply" }).click();
    await expect.poll(() => txnNames(session.rec).length).toBeGreaterThan(beforeReply.size);
    expect(mentionedIn(session.rec, addedTxns(session.rec, beforeReply))).toEqual(["zoe"]);
    expect(runLedger(session.home)).toEqual([]);
  } finally {
    await session.stop();
  }
});
