import { expect, test } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseAnyTxn, rangeStart } from "@zettel/collaboration";
import { mentionedSeats } from "@zettel/marginalia";
import { heldRootOf, startSession, txnNames, waitUntilReady, zettel } from "./harness.ts";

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

const mcpTool = async (origin: string, name: string, args: Record<string, string>) => {
  const response = await fetch(`${origin}/.well-known/zettel/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = await response.json() as { result?: { isError?: boolean; content?: { text?: string }[] }; error?: { message?: string } };
  expect(response.status, JSON.stringify(body)).toBe(200);
  expect(body.error, body.error?.message).toBeUndefined();
  return body.result!;
};

const canonicalAdded = (record: string, before: ReadonlySet<string>) => addedTxns(record, before)
  .map((name) => ({ name, env: parseAnyTxn(readFileSync(join(record, "txns", name), "utf8")) }))
  .sort((a, b) => a.env.seq - b.env.seq
    || (a.env.agent < b.env.agent ? -1 : a.env.agent > b.env.agent ? 1 : 0)
    || rangeStart(a.env.range) - rangeStart(b.env.range));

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

test("an ungranted signed runner row grants before it mints, while refusal preserves the draft", async ({ page }) => {
  const session = await startSession({ prefix: "shell-grant-door-e2e-", seat: "agent" });
  try {
    for (const name of ["grant-door", "grant-race"]) {
      const birth = await fetch(`${session.origin}/.well-known/zettel/records`, {
        method: "POST",
        body: JSON.stringify({ name, seat: session.seat }),
      });
      expect(birth.status, await birth.text()).toBe(201);
    }
    const runners = ["cc/grant-runner", "cc/race"];
    writeFileSync(join(session.home, "xdg", "zettel", "runners.json"), JSON.stringify(runners.map((seat) => ({
      seat,
      argv: ["/usr/bin/false", "{prompt}"],
      sessionIdField: "session_id",
      timeoutMs: 60_000,
      resumeWithinMs: 1_800_000,
      machine: { repos: [], egress: "none" },
    }))));

    const record = join(heldRootOf(session.home), "grant-door.zettel");
    await page.goto(`${session.origin}/grant-door/.shell/?as=${encodeURIComponent(session.seat)}`);
    await waitUntilReady(page);
    const margin = page.locator("#margin");
    await margin.locator(".margin-compose-door").click();
    const compose = margin.locator(".margin-compose-input");
    const beforeRead = new Set(txnNames(record));
    await compose.fill("Draft @grant-runner");
    const option = margin.getByRole("option", {
      name: "cc/grant-runner — not yet granted on this document",
    });
    await expect(option).toBeVisible();
    await option.click();
    await expect(compose).toHaveValue("Draft @grant-runner");
    await expect(margin.locator(".margin-grant-title")).toHaveText("Grant cc/grant-runner on this document?");
    await expect(margin.locator(".margin-grant-body")).toHaveText(
      "The grant is a signed act in this record, written under your seat. cc/grant-runner can then read this document and answer here. You can revoke it later from the staff page.",
    );
    await margin.locator(".margin-grant-confirm .margin-cancel").click();
    await expect(compose).toHaveValue("Draft @grant-runner");
    expect(txnNames(record)).toEqual([...beforeRead]);

    await compose.fill("Please @grant-runner");
    await expect(option).toBeVisible();
    await option.click();
    await margin.getByRole("button", { name: "Grant and summon" }).click();
    await expect.poll(() => txnNames(record).length).toBe(beforeRead.size + 2);
    const ordered = canonicalAdded(record, beforeRead);
    expect(ordered).toHaveLength(2);
    expect("grant" in ordered[0]!.env ? ordered[0]!.env.grant?.seat : undefined).toBe("cc/grant-runner");
    expect(mentionedSeats(ordered[1]!.env)).toEqual(["cc/grant-runner"]);

    await page.reload();
    await waitUntilReady(page);
    await margin.locator(".margin-row", { hasText: "Please @cc/grant-runner" }).click();
    await expect(margin.locator(".margin-turn .mention").filter({ hasText: "@cc/grant-runner" })).toHaveCount(1);

    const raced = join(heldRootOf(session.home), "grant-race.zettel");
    await page.goto(`${session.origin}/grant-race/.shell/?as=${encodeURIComponent(session.seat)}`);
    await waitUntilReady(page);
    await margin.locator(".margin-compose-door").click();
    const raceDraft = margin.locator(".margin-compose-input");
    await raceDraft.fill("Keep @race exactly");
    await raceDraft.evaluate((node) => {
      const input = node as HTMLTextAreaElement;
      input.setSelectionRange("Keep @race".length, "Keep @race".length);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const raceOption = margin.getByRole("option", { name: "cc/race — not yet granted on this document" });
    await expect(raceOption).toBeVisible();
    await raceOption.click();
    const beforeRace = new Set(txnNames(raced));
    await page.route("**/.well-known/zettel/mcp", async (route) => {
      const request = route.request();
      const body = request.postDataJSON() as { params?: { name?: string; arguments?: { grantee?: string } } };
      if (body.params?.name === "zettel_grant" && body.params.arguments?.grantee === "cc/race") {
        const racedGrant = await mcpTool(session.origin, "zettel_grant", {
          record: "grant-race", seat: session.seat, grantee: "cc/race", key: "raced-key",
        });
        expect(racedGrant.isError).toBe(false);
      }
      await route.continue();
    });
    await margin.getByRole("button", { name: "Grant and summon" }).click();
    await expect(page.locator("#refusal")).toContainText("one seat, one key");
    await expect(raceDraft).toHaveValue("Keep @race exactly");
    await expect.poll(() => txnNames(raced).length).toBe(beforeRace.size + 1);
    expect(mentionedIn(raced, addedTxns(raced, beforeRace))).toEqual([]);
  } finally {
    await session.stop();
  }
});
