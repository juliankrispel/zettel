import { expect, test } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
    await expect(menu.getByRole("option")).toHaveCount(3);
    await expect(menu.getByRole("option", { name: "agent/overlap — answers in minutes" })).toBeVisible();
    await expect(menu.getByRole("option", { name: "runner/zulu — answers in minutes" })).toBeVisible();
    await expect(menu.getByRole("option", { name: "zoe — sees it next time they read" })).toBeVisible();
    await expect(menu).not.toContainText("agent/ghost");
    await expect(menu).not.toContainText(session.seat);
    expect(await menu.getByRole("option").evaluateAll((options) => options.every((option) => option.getAttribute("role") === "option"))).toBe(true);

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
    expect(await menu.evaluate((surface) => {
      const box = surface.getBoundingClientRect();
      const lane = document.getElementById("margin")!.getBoundingClientRect();
      return box.left >= lane.left && box.right <= lane.right;
    })).toBe(true);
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
    await compose.press("Escape");
    const composeDoor = margin.locator(".margin-compose-door");
    await expect(composeDoor).toBeFocused();
    await expect(compose).toHaveCount(0);
    await composeDoor.press("Escape");
    await expect(composeDoor).toBeFocused();
    await composeDoor.press("Enter");
    await expect(compose).toHaveValue("Draft @zulu");
    expect(await compose.evaluate((input) => (input as HTMLTextAreaElement).selectionStart)).toBe("Draft @zulu".length);
    expect(txnNames(session.rec)).toEqual([...beforeMenu]);

    await compose.fill("Please @zulu");
    await expect(menu.getByRole("option", { name: "runner/zulu — answers in minutes" })).toBeVisible();
    await compose.press("Enter");
    await expect(compose).toHaveValue("Please @runner/zulu ");
    await compose.press("Escape");
    await expect(composeDoor).toBeFocused();
    await composeDoor.press("Enter");
    await expect(compose).toHaveValue("Please @runner/zulu ");
    expect(await compose.evaluate((input) => (input as HTMLTextAreaElement).selectionStart)).toBe("Please @runner/zulu ".length);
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
    const replyDoor = margin.locator(".margin-reply-door");
    await replyDoor.focus();
    await replyDoor.press("Enter");
    const reply = margin.locator(".margin-reply-input");
    expect(await margin.locator(".margin-reply-form").evaluate((surface) => {
      const box = surface.getBoundingClientRect();
      const lane = document.getElementById("margin")!.getBoundingClientRect();
      return box.left >= lane.left && box.right <= lane.right;
    })).toBe(true);
    await reply.fill("Reply @zulu");
    await expect(menu.getByRole("option", { name: "runner/zulu — answers in minutes" })).toBeVisible();
    await reply.press("Escape");
    await expect(menu).toBeHidden();
    await reply.press("Escape");
    await expect(replyDoor).toBeFocused();
    await replyDoor.press("Escape");
    await expect(replyDoor).toBeFocused();
    await replyDoor.press("Enter");
    await expect(reply).toHaveValue("Reply @zulu");
    expect(await reply.evaluate((input) => (input as HTMLTextAreaElement).selectionStart)).toBe("Reply @zulu".length);
    await reply.fill("Reply @zulu");
    await expect(menu.getByRole("option", { name: "runner/zulu — answers in minutes" })).toBeVisible();
    await reply.press("Enter");
    await expect(reply).toHaveValue("Reply @runner/zulu ");
    await expect(reply).toBeFocused();
    await reply.press("Escape");
    await expect(replyDoor).toBeFocused();
    await replyDoor.press("Enter");
    await expect(reply).toHaveValue("Reply @runner/zulu ");
    expect(await reply.evaluate((input) => (input as HTMLTextAreaElement).selectionStart)).toBe("Reply @runner/zulu ".length);
    const beforeReply = new Set(txnNames(session.rec));
    await margin.getByRole("button", { name: "Send reply" }).click();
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

test("Send grants a signed runner before posting, while refusal preserves the inserted draft", async ({ page }) => {
  const session = await startSession({ prefix: "shell-grant-door-e2e-", seat: "agent" });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => localStorage.setItem("newsprint:theme", "light"));
    const receipts = "docs/superpowers/receipts/mention-grant-at-send";
    mkdirSync(receipts, { recursive: true });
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
    await page.goto(`${session.origin}/grant-door/?as=${encodeURIComponent(session.seat)}`);
    await waitUntilReady(page);
    const margin = page.locator("#margin");
    const grantDoor = margin.locator(".margin-compose-door");
    await grantDoor.focus();
    await grantDoor.press("Enter");
    const compose = margin.locator(".margin-compose-input");
    const beforeRead = new Set(txnNames(record));
    await compose.fill("@");
    await expect(margin.getByRole("listbox")).toBeVisible();
    await expect(margin.locator('[aria-selected="true"]')).toHaveCount(0);
    await expect(compose).not.toHaveAttribute("aria-activedescendant");
    await page.screenshot({ animations: "disabled", path: `${receipts}/01-bare-at.png` });
    await compose.press("Enter");
    await expect(compose).toHaveValue("@\n");
    await compose.fill("Draft @grant-runner");
    const option = margin.getByRole("option", { name: "cc/grant-runner — not yet granted on this document" });
    await expect(option).toBeVisible();
    await compose.press("Enter");
    await expect(compose).toHaveValue("Draft @cc/grant-runner ");
    await expect(margin.locator(".margin-grant-confirm")).toHaveCount(0);
    await expect(margin.locator(".margin-grant-note")).toHaveText(
      "cc/grant-runner is not yet granted on this document. Sending grants them — a signed act under your seat, revocable from the staff page.",
    );
    await compose.press("Escape");
    await expect(grantDoor).toBeFocused();
    await grantDoor.press("Enter");
    await expect(compose).toHaveValue("Draft @cc/grant-runner ");
    await expect(margin.getByRole("button", { name: "Grant and send" })).toBeVisible();
    expect(txnNames(record)).toEqual([...beforeRead]);

    await compose.fill("Please @grant-runner");
    await expect(option).toBeVisible();
    await option.click();
    await expect(margin.getByRole("button", { name: "Grant and send" })).toBeVisible();
    await page.screenshot({ animations: "disabled", path: `${receipts}/02-pending-grant.png` });
    await margin.getByRole("button", { name: "Grant and send" }).click();
    await expect.poll(() => txnNames(record).length).toBe(beforeRead.size + 2);
    const ordered = canonicalAdded(record, beforeRead);
    expect(ordered).toHaveLength(2);
    expect("grant" in ordered[0]!.env ? ordered[0]!.env.grant?.seat : undefined).toBe("cc/grant-runner");
    expect(mentionedSeats(ordered[1]!.env)).toEqual(["cc/grant-runner"]);

    await page.reload();
    await waitUntilReady(page);
    await margin.locator(".margin-row", { hasText: "Please @cc/grant-runner" }).click();
    await expect(margin.locator(".margin-turn .mention").filter({ hasText: "@cc/grant-runner" })).toHaveCount(1);

    await page.screenshot({ animations: "disabled", path: `${receipts}/03-granted-and-sent.png` });

    const raced = join(heldRootOf(session.home), "grant-race.zettel");
    await page.goto(`${session.origin}/grant-race/?as=${encodeURIComponent(session.seat)}`);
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
    await margin.getByRole("button", { name: "Grant and send" }).click();
    await expect(page.locator("#refusal")).toContainText("one seat, one key");
    await expect(margin.locator(".margin-grant-confirm")).toHaveCount(0);
    await expect(margin.getByRole("button", { name: "Grant and send" })).toBeEnabled();
    await expect(raceDraft).toHaveValue("Keep @cc/race  exactly");
    await expect.poll(() => txnNames(raced).length).toBe(beforeRace.size + 1);
    expect(mentionedIn(raced, addedTxns(raced, beforeRace))).toEqual([]);
  } finally {
    await session.stop();
  }
});
