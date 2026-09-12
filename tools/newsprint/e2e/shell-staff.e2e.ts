import { expect, test } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { heldRootOf, startSession, txnNames } from "./harness.ts";

const txnBytes = (dir: string) => txnNames(dir).map((name) => [name, readFileSync(join(dir, "txns", name), "utf8")]);

test("the shelf reaches staff list and detail pages with signed grant controls and a return to its record", async ({ page }, info) => {
  const session = await startSession({ prefix: "shell-staff-e2e-", seat: "agent" });
  try {
    await page.setViewportSize({ width: 768, height: 900 });
    await page.addInitScript(() => localStorage.setItem("newsprint:theme", "dark"));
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

    await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await page.locator("#documents").click();
    await expect(page.locator("#shelf")).toBeVisible();
    await page.locator(".shelf-more > summary").click();
    await page.getByRole("link", { name: "Staff" }).click();
    await expect(page).toHaveURL(new RegExp(`/r/staff\\.html\\?as=${encodeURIComponent(session.seat)}`));

    await expect(page.locator(".staff-row")).toHaveCount(2);
    await expect(page.locator("h1")).toHaveText("Staff");
    await expect(page.locator(".staff-row").nth(1)).toContainText("No answer in the recent ledger");
    await expect(page.locator("body")).not.toContainText(/people behind the records|Summon|unsigned/i);
    // LAYOUT RECEIPTS. Board 2HH-0 is a drawing; these are what the page actually paints.
    await page.screenshot({ path: info.outputPath("staff-list.png") });
    await page.locator(".staff-row").first().click();
    await expect(page).toHaveURL(new RegExp(`#${encodeURIComponent(session.seat)}$`));
    await expect(page.locator(".staff-card")).toHaveCount(1);
    await expect(page.locator(".staff-seat")).toHaveText(session.seat);
    await expect(page.locator(".staff-record-list")).toContainText("signed-notes");
    await expect(page.locator(".staff-details")).not.toHaveAttribute("open");
    await page.locator(".staff-details > summary").click();
    await expect(page.locator(".staff-last-run")).toContainText("resumed · 1s · stopped by SIGTERM at timeout");
    await expect(page.locator(".staff-details > .staff-log-dir")).toHaveText(logDir);
    await page.screenshot({ path: info.outputPath("staff-detail.png") });
    const last = page.locator(".staff-card").first().locator(".staff-last-run");
    await expect(last).toHaveAttribute("data-temperature", "resume");
    await expect(last).toHaveAttribute("data-duration-ms", "1250");
    await expect(last).toHaveAttribute("data-code", "null");
    await expect(last).toHaveAttribute("data-signal", "SIGTERM");
    await expect(last).toHaveAttribute("data-timed-out", "true");
    await expect(last).toHaveAttribute("data-log-dir", logDir);

    await page.reload();
    await expect(page.locator(".staff-card")).toHaveCount(1);
    expect(readFileSync(config, "utf8")).toBe(before.config);
    expect(readFileSync(ledger, "utf8")).toBe(before.ledger);
    expect(txnBytes(session.rec)).toEqual(before.unsigned);
    expect(txnBytes(signed)).toEqual(before.signed);

    await page.locator("#staff-crumb a").click();
    await expect(page.locator(".staff-row")).toHaveCount(2);
    await page.locator(".staff-row").nth(1).click();
    const fresh = page.locator(".staff-card");
    await expect(fresh.locator(".staff-seat")).toHaveText("cc/fresh");
    await fresh.locator(".staff-grant > summary").click();
    const beforeGrantCancel = txnBytes(signed);
    const grantTrigger = fresh.getByRole("button", { name: "grant", exact: true });
    await grantTrigger.focus();
    await grantTrigger.press("Enter");
    await expect(fresh.locator(".staff-confirm-title")).toHaveText("Grant cc/fresh on this document?");
    expect(await fresh.locator(".staff-confirm").evaluate((surface) => {
      const box = surface.getBoundingClientRect();
      const lane = surface.closest(".staff-card")!.getBoundingClientRect();
      return box.left >= lane.left && box.right <= lane.right;
    })).toBe(true);
    await expect(fresh.locator(".staff-confirm-body")).toHaveText(
      "The grant is a signed act in this record, written under your seat. cc/fresh can then read this document and answer here. You can revoke it later from the staff page.",
    );
    await page.keyboard.press("Escape");
    await expect(grantTrigger).toBeFocused();
    await expect(fresh.locator(".staff-confirm")).toHaveCount(0);
    expect(txnBytes(signed)).toEqual(beforeGrantCancel);

    await fresh.getByRole("button", { name: "grant", exact: true }).click();
    await fresh.getByRole("button", { name: "Grant", exact: true }).click();
    await expect.poll(() => txnNames(signed).length).toBe(beforeGrantCancel.length + 1);
    await expect(fresh).toContainText("signed-notesrevoke");

    await page.reload();
    await expect(page.locator(".staff-card")).toHaveCount(1);
    await expect(fresh).toContainText("signed-notesrevoke");
    const beforeRevokeCancel = txnBytes(signed);
    const revokeTrigger = fresh.getByRole("button", { name: "revoke", exact: true });
    await revokeTrigger.focus();
    await revokeTrigger.press("Enter");
    await expect(fresh.locator(".staff-confirm-title")).toHaveText("Revoke cc/fresh on this document?");
    // Birth defaults to sealed; the unit gate also pins the clear-record confirmation.
    await expect(fresh.locator(".staff-confirm-body")).toHaveText(
      "The revocation is a signed act in this record, written under your seat. cc/fresh can no longer answer here. Past history stays readable; future sealed writes close to this seat — and this seat name can never be granted on this document again.",
    );
    const colors = await fresh.locator(".staff-confirm").evaluate((card) => {
      const resolve = (value: string): string => {
        const probe = document.createElement("span");
        probe.style.color = value;
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      };
      const cancel = card.querySelector(".staff-confirm-cancel")!;
      const revoke = card.querySelector(".staff-confirm-action.is-revoke")!;
      return {
        cancelBorder: getComputedStyle(cancel).borderTopColor,
        cancelInk: getComputedStyle(cancel).color,
        revokeFill: getComputedStyle(revoke).backgroundColor,
        revokeInk: getComputedStyle(revoke).color,
        action: resolve("var(--action)"),
        danger: resolve("var(--danger)"),
        light: resolve("var(--action-ink)"),
      };
    });
    expect(colors.cancelBorder).toBe(colors.action);
    expect(colors.cancelInk).toBe(colors.action);
    expect(colors.revokeFill).toBe(colors.danger);
    expect(colors.revokeInk).toBe(colors.light);
    await page.keyboard.press("Escape");
    await expect(revokeTrigger).toBeFocused();
    await expect(fresh.locator(".staff-confirm")).toHaveCount(0);
    expect(txnBytes(signed)).toEqual(beforeRevokeCancel);

    await fresh.getByRole("button", { name: "revoke", exact: true }).click();
    await fresh.locator(".staff-confirm-action.is-revoke").click();
    await expect.poll(() => txnNames(signed).length).toBe(beforeRevokeCancel.length + 1);
    await expect(fresh).toContainText("signed-notesrevoked");
    await expect(fresh.getByRole("button", { name: "revoke", exact: true })).toHaveCount(0);

    await page.reload();
    await expect(page.locator(".staff-card")).toHaveCount(1);
    await expect(fresh).toContainText("signed-notesrevoked");
    await expect(fresh.getByRole("button", { name: /^grant$|^revoke$/ })).toHaveCount(0);

    await page.locator("#staff-back").click();
    await expect(page).toHaveURL(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await expect(page.locator("#boot-status")).toBeHidden();
  } finally {
    await session.stop();
  }
});
