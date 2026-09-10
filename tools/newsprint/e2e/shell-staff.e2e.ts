import { expect, test } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { heldRootOf, startSession, txnNames } from "./harness.ts";

const txnBytes = (dir: string) => txnNames(dir).map((name) => [name, readFileSync(join(dir, "txns", name), "utf8")]);

test("the shelf reaches a read-only staff page whose Summon returns to the existing margin", async ({ page }) => {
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

    await expect(page.locator(".staff-card")).toHaveCount(2);
    await expect(page.locator(".staff-card").first()).toContainText("answers in minutes");
    await expect(page.locator(".staff-card").nth(1)).toContainText("fresh mind each time");
    await expect(page.locator(".staff-card").first()).toContainText("signed-notes — granted");
    await expect(page.locator(".staff-card").nth(1)).toContainText("signed-notes — not granted");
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

    const fresh = page.locator(".staff-card").nth(1);
    const beforeGrantCancel = txnBytes(signed);
    const grantTrigger = fresh.getByRole("button", { name: "not granted" });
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

    await fresh.getByRole("button", { name: "not granted" }).click();
    await fresh.getByRole("button", { name: "Grant", exact: true }).click();
    await expect.poll(() => txnNames(signed).length).toBe(beforeGrantCancel.length + 1);
    await expect(fresh).toContainText("signed-notes — granted · Revoke");

    await page.reload();
    await expect(page.locator(".staff-card")).toHaveCount(2);
    await expect(fresh).toContainText("signed-notes — granted · Revoke");
    const beforeRevokeCancel = txnBytes(signed);
    const revokeTrigger = fresh.getByRole("button", { name: "Revoke" });
    await revokeTrigger.focus();
    await revokeTrigger.press("Enter");
    await expect(fresh.locator(".staff-confirm-title")).toHaveText("Revoke cc/fresh on this document?");
    // THE SEALED SENTENCE, BECAUSE THIS FIXTURE IS SEALED. `staff.js` words revocation by regime:
    // a sealed record says past history stays readable while future sealed writes close; a clear
    // one says reading is not revoked. This assertion was written for a clear record and went stale
    // without anything about revocation changing -- sealed became the birth DEFAULT
    // (`custody.ts`, spec §0.5 ruling 5), so the fixture changed regime underneath it.
    //
    // WHAT THIS COSTS: the clear-regime sentence is no longer asserted anywhere in the browser. The
    // harness has no way to birth a clear record. That branch still lives in `staff.js:255` and is
    // now uncovered here -- named, rather than silently traded away.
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

    await fresh.getByRole("button", { name: "Revoke" }).click();
    await fresh.locator(".staff-confirm-action.is-revoke").click();
    await expect.poll(() => txnNames(signed).length).toBe(beforeRevokeCancel.length + 1);
    await expect(fresh).toContainText("signed-notes — revoked");
    await expect(fresh.getByRole("button", { name: "Revoke" })).toHaveCount(0);

    await page.reload();
    await expect(page.locator(".staff-card")).toHaveCount(2);
    await expect(fresh).toContainText("signed-notes — revoked");
    await expect(fresh.getByRole("button", { name: /not granted|Revoke/ })).toHaveCount(0);

    await page.locator(".staff-card").first().getByRole("link", { name: "Summon" }).click();
    await expect(page).toHaveURL(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}#margin`);
    await expect(page.locator("#margin")).toBeVisible();
  } finally {
    await session.stop();
  }
});
