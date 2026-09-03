import { expect, test } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { heldRootOf, startSession, txnNames } from "./harness.ts";

const txnBytes = (dir: string) => txnNames(dir).map((name) => [name, readFileSync(join(dir, "txns", name), "utf8")]);

test("the shelf reaches a read-only staff page whose Summon returns to the existing margin", async ({ page }) => {
  const session = await startSession({ prefix: "shell-staff-e2e-", seat: "agent" });
  try {
    const config = join(session.home, "xdg", "zettel", "runners.json");
    const ledger = join(session.home, "state", "zettel", "agent-runs.jsonl");
    const runners = [{
      seat: session.seat,
      argv: ["/usr/bin/false", "{prompt}"],
      sessionIdField: "session_id",
      resumeArgv: ["/usr/bin/false", "{session}", "{prompt}"],
      timeoutMs: 60_000,
      resumeWithinMs: 1_800_000,
      machine: { repos: [session.home], egress: "none" },
    }, {
      seat: "cc/fresh",
      argv: ["/usr/bin/false", "{prompt}"],
      sessionIdField: "session_id",
      timeoutMs: 60_000,
      resumeWithinMs: 1_800_000,
      machine: { repos: [], egress: "internet" },
    }];
    writeFileSync(config, JSON.stringify(runners));
    const logDir = join(session.home, "state", "zettel", "agent-runs", "finished");
    writeFileSync(ledger, `${JSON.stringify({
      id: "finished", seat: session.seat, record: "r", thread: "reply=test", temperature: "resume",
      pid: 12, started: "2026-09-03T12:00:00.000Z", exited: "2026-09-03T12:00:01.250Z",
      code: null, signal: "SIGTERM", durationMs: 1250, timedOut: true, logDir,
    })}\n`);

    const birth = await fetch(`${session.origin}/.well-known/zettel/records`, {
      method: "POST",
      body: JSON.stringify({ name: "signed-notes", seat: session.seat }),
    });
    expect(birth.status, await birth.text()).toBe(201);
    const signed = join(heldRootOf(session.home), "signed-notes.zettel");
    const before = {
      config: readFileSync(config, "utf8"),
      ledger: readFileSync(ledger, "utf8"),
      unsigned: txnBytes(session.rec),
      signed: txnBytes(signed),
    };

    await page.goto(`${session.origin}/r/.shell/?as=${encodeURIComponent(session.seat)}`);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await page.locator("#documents").click();
    await expect(page.locator("#shelf")).toBeVisible();
    await page.locator(".shelf-more > summary").click();
    await page.getByRole("link", { name: "Staff" }).click();
    await expect(page).toHaveURL(new RegExp(`/r/\\.shell/staff\\.html\\?as=${encodeURIComponent(session.seat)}`));

    await expect(page.locator(".staff-card")).toHaveCount(2);
    await expect(page.locator(".staff-card").first()).toContainText("answers in minutes");
    await expect(page.locator(".staff-card").nth(1)).toContainText("fresh mind each time");
    await expect(page.locator(".staff-card").first()).toContainText("signed-notes — granted");
    await expect(page.locator(".staff-card").first()).toContainText("r — unsigned — runner entry alone governs");
    await expect(page.locator(".staff-card").first()).toContainText("resumed · 1s · stopped by SIGTERM at timeout");
    await expect(page.locator(".staff-card").first()).toContainText(logDir);
    const last = page.locator(".staff-card").first().locator(".staff-last-run");
    await expect(last).toHaveAttribute("data-temperature", "resume");
    await expect(last).toHaveAttribute("data-duration-ms", "1250");
    await expect(last).toHaveAttribute("data-code", "null");
    await expect(last).toHaveAttribute("data-signal", "SIGTERM");
    await expect(last).toHaveAttribute("data-timed-out", "true");
    await expect(last).toHaveAttribute("data-log-dir", logDir);

    await page.reload();
    await expect(page.locator(".staff-card")).toHaveCount(2);
    expect(readFileSync(config, "utf8")).toBe(before.config);
    expect(readFileSync(ledger, "utf8")).toBe(before.ledger);
    expect(txnBytes(session.rec)).toEqual(before.unsigned);
    expect(txnBytes(signed)).toEqual(before.signed);

    await page.locator(".staff-card").first().getByRole("link", { name: "Summon" }).click();
    await expect(page).toHaveURL(`${session.origin}/r/.shell/?as=${encodeURIComponent(session.seat)}#margin`);
    await expect(page.locator("#margin")).toBeVisible();
  } finally {
    await session.stop();
  }
});
