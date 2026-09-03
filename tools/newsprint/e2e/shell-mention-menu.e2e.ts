import { expect, test } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mentionedSeats } from "@zettel/marginalia";
import { startSession, txnNames, waitUntilReady, zettel } from "./harness.ts";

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

test("the shell mention menu is a real staff-backed promise ledger for Compose and Reply", async ({ page }) => {
  const session = await startSession({ prefix: "shell-mention-menu-e2e-", seat: "agent" });
  try {
    const overlap = zettel(["post", "--agent", "agent/overlap", session.rec, "runner testimony"], session.home);
    expect(overlap.status, overlap.stderr || overlap.stdout).toBe(0);
    const human = zettel(["post", "--agent", "zoe", session.rec, "human testimony"], session.home);
    expect(human.status, human.stderr || human.stdout).toBe(0);
    const humanThread = threadFrom(human.stdout);
    const ghost = zettel(["post", "--agent", "agent/ghost", session.rec, "historical agent testimony"], session.home);
    expect(ghost.status, ghost.stderr || ghost.stdout).toBe(0);

    const runnerSeats = ["runner/zulu", "agent/overlap"];
    writeFileSync(join(session.home, "xdg", "zettel", "runners.json"), JSON.stringify(runnerSeats.map((seat) => ({
      seat,
      argv: ["/usr/bin/false", "{prompt}"],
      sessionIdField: "session_id",
      timeoutMs: 60_000,
      resumeWithinMs: 1_800_000,
      machine: { repos: [], egress: "none" },
    }))));
    const staff = await fetch(`${session.origin}/.well-known/zettel/staff`);
    const staffBody = await staff.text();
    expect(staff.status, staffBody).toBe(200);
    const staffReading = JSON.parse(staffBody) as { runners: { seat: string }[] };
    expect(staffReading.runners.map((runner) => runner.seat)).toEqual(runnerSeats);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${session.origin}/r/.shell/?as=${encodeURIComponent(session.seat)}`);
    await waitUntilReady(page);
    const margin = page.locator("#margin");
    await margin.locator(".margin-compose-door").click();
    const compose = margin.locator(".margin-compose-input");
    const beforeMenu = new Set(txnNames(session.rec));
    await compose.fill("Draft @");
    const menu = margin.getByRole("listbox", { name: "Mention a seat" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("option")).toHaveCount(3);
    await expect(menu.getByRole("option", { name: "agent/overlap — answers in minutes" })).toBeVisible();
    await expect(menu.getByRole("option", { name: "runner/zulu — answers in minutes" })).toBeVisible();
    await expect(menu.getByRole("option", { name: "zoe — sees it next time they read" })).toBeVisible();
    await expect(menu).not.toContainText("agent/ghost");
    await expect(menu).not.toContainText(session.seat);
    expect(await menu.getByRole("option").evaluateAll((options) => options.every((option) => option instanceof HTMLButtonElement))).toBe(true);

    const joined = await menu.getByRole("option").evaluateAll((options) => options.map((option) => ({
      seat: option.querySelector(".margin-mention-seat")?.textContent,
      promise: option.querySelector(".margin-mention-promise")?.textContent,
    })));
    expect(joined).toEqual([
      { seat: "agent/overlap", promise: "answers in minutes" },
      { seat: "runner/zulu", promise: "answers in minutes" },
      { seat: "zoe", promise: "sees it next time they read" },
    ]);
    const box = await menu.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(900);
    expect(await compose.evaluate((input) => (input as HTMLTextAreaElement).selectionStart)).toBe("Draft @".length);
    const marginScroll = await margin.evaluate((element) => ({
      horizontal: element.scrollWidth - element.clientWidth,
      overflowY: getComputedStyle(element).overflowY,
    }));
    expect(marginScroll.horizontal).toBeLessThanOrEqual(1);
    expect(marginScroll.overflowY).not.toMatch(/auto|scroll/);

    await compose.fill("Draft @zulu");
    await expect(menu.getByRole("option")).toHaveCount(1);
    await compose.press("ArrowUp");
    await expect(menu.getByRole("option")).toHaveAttribute("aria-selected", "true");
    await compose.press("Escape");
    await expect(menu).toBeHidden();
    await expect(compose).toHaveValue("Draft @zulu");
    expect(txnNames(session.rec)).toEqual([...beforeMenu]);

    await compose.fill("Please @zulu");
    await expect(menu.getByRole("option", { name: "runner/zulu — answers in minutes" })).toBeVisible();
    await compose.press("Enter");
    await expect(compose).toHaveValue("Please @runner/zulu ");
    const beforeChosen = new Set(txnNames(session.rec));
    await margin.locator(".margin-compose-form .margin-send").click();
    await expect.poll(() => txnNames(session.rec).length).toBeGreaterThan(beforeChosen.size);
    expect(mentionedIn(session.rec, addedTxns(session.rec, beforeChosen))).toEqual(["runner/zulu"]);
    await expect.poll(() => runLedger(session.home)).toEqual([
      expect.objectContaining({ seat: "runner/zulu" }),
    ]);

    await page.reload();
    await waitUntilReady(page);
    await margin.locator(".margin-row", { hasText: "Please @runner/zulu" }).click();
    await expect(margin.locator(".margin-turn .mention").filter({ hasText: "@runner/zulu" })).toHaveCount(1);
    await margin.locator(".margin-compose-door").click();
    const manual = margin.locator(".margin-compose-input");
    await manual.fill("Manual @runner/zulu");
    const beforeManual = new Set(txnNames(session.rec));
    await margin.locator(".margin-compose-form .margin-send").click();
    await expect.poll(() => txnNames(session.rec).length).toBeGreaterThan(beforeManual.size);
    expect(mentionedIn(session.rec, addedTxns(session.rec, beforeManual))).toEqual([]);
    expect(runLedger(session.home)).toHaveLength(1);

    await page.reload();
    await waitUntilReady(page);
    await margin.locator(`.margin-row[data-thread="${humanThread}"]`).click();
    await margin.locator(".margin-reply").click();
    const reply = margin.locator(".margin-reply-input");
    await reply.fill("Reply @zulu");
    await expect(menu.getByRole("option", { name: "runner/zulu — answers in minutes" })).toBeVisible();
    await menu.getByRole("option", { name: "runner/zulu — answers in minutes" }).click();
    await expect(reply).toHaveValue("Reply @runner/zulu ");
    await expect(reply).toBeFocused();
    const beforeReply = new Set(txnNames(session.rec));
    await margin.locator(".margin-reply-form .margin-send").click();
    await expect.poll(() => txnNames(session.rec).length).toBeGreaterThan(beforeReply.size);
    expect(mentionedIn(session.rec, addedTxns(session.rec, beforeReply))).toEqual(["runner/zulu"]);
    await expect.poll(() => runLedger(session.home)).toEqual([
      expect.objectContaining({ seat: "runner/zulu" }),
      expect.objectContaining({ seat: "runner/zulu", thread: humanThread }),
    ]);
  } finally {
    await session.stop();
  }
});
