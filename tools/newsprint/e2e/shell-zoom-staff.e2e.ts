import { expect, test } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { startSession, zettel } from "./harness.ts";

test("Staff stays inside the reader, keeps ⌘P, and stops its poll when the reader leaves", async ({ page }, info) => {
  const session = await startSession({ prefix: "staff-in-shell-", seat: "agent" });
  const seat = "archivist/notes";
  try {
    writeFileSync(join(session.home, "xdg", "zettel", "runners.json"), JSON.stringify([{
      seat, argv: ["/usr/bin/false", "{prompt}"], sessionIdField: "session_id",
      timeoutMs: 60_000, resumeWithinMs: 1_800_000,
      machine: { repos: [], egress: "none" },
    }]));
    const added = zettel(["--agent", seat, "append", session.rec, "The archivist has written here."], session.home);
    expect(added.status, added.stderr || added.stdout).toBe(0);
    await page.setViewportSize({ width: 1440, height: 1000 });
    const url = `${session.origin}/r/zoom/?as=${encodeURIComponent(session.seat)}`;
    await page.goto(url);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect(page.locator(".zoom-crumb-here")).toHaveText("r");
    await expect(page.locator("#zoom-sidebar .zoom-doc-row")).toBeVisible();
    await page.evaluate(() => {
      Reflect.set(window, "staffSentinel", {
        bar: document.querySelector("#zoom-topbar .zoom-crumb"),
        sidebar: document.querySelector("#zoom-sidebar .zoom-sidebar-body"),
        editor: document.getElementById("editor"),
      });
    });
    const chromeStayed = async () => {
      expect(await page.evaluate(() => {
        const before = Reflect.get(window, "staffSentinel");
        return !!before && before.bar === document.querySelector("#zoom-topbar .zoom-crumb")
          && before.sidebar === document.querySelector("#zoom-sidebar .zoom-sidebar-body")
          && before.editor === document.getElementById("editor");
      })).toBe(true);
      await expect(page.locator("#zoom-sidebar")).toBeVisible();
      await expect(page.locator("#zoom-topbar")).toBeVisible();
    };
    let staffReads = 0;
    page.on("request", request => { if (new URL(request.url()).pathname === "/.well-known/zettel/staff") staffReads++; });
    await page.clock.install();
    // THROUGH ⌘P, NOT THE SIDEBAR'S FOOT. The foot's Staff link left the shelf with change
    // awareness (slice 1): the shelf lists records, and a door to a different room was the one
    // thing on it that was not one. The quick find's "place" row is the door that stayed.
    await page.keyboard.press("Meta+p");
    await page.getByRole("option", { name: /^Staff/ }).first().click();
    await expect(page.locator("#zoom-page .staff-row")).toHaveCount(1);
    expect(new URL(page.url()).hash).toBe("#staff");
    await expect(page.locator("#editor")).toBeHidden();
    await expect(page.locator("#zoom-foot")).toBeHidden();
    await expect(page.locator(".zoom-crumb-here")).toHaveText("Staff");
    await expect(page.locator(".zoom-crumb-record")).toBeHidden();
    await expect(page.locator(".staff-masthead, #staff-back, #staff-crumb")).toHaveCount(0);
    await chromeStayed();
    // SAMPLED AFTER THE ARRIVAL SETTLES. The crumb's new segment fades in, so a screenshot taken
    // the instant the level paints catches an empty bar and reads as a missing crumb — which is
    // exactly how it read the first time this scene was shot.
    await page.evaluate(() => Promise.all(document.getAnimations().filter((animation) => {
      const duration = animation.effect?.getTiming().duration ?? 0;
      return typeof duration === "number" && Number.isFinite(duration) && duration > 0;
    }).map((animation) => animation.finished.catch(() => {}))));
    await page.screenshot({ path: info.outputPath("staff-in-reader-list.png") });

    // ⌘P REACHES STAFF BY NAME, from inside staff itself — the finder is chrome, and chrome that
    // stops working once you are somewhere is not chrome.
    await page.keyboard.press("ControlOrMeta+p");
    await page.locator(".zoom-find-input").fill("staff");
    await expect(page.locator(".zoom-find-row[data-kind='place']")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(page.locator("#zoom-find")).toBeHidden();
    expect(new URL(page.url()).hash).toBe("#staff");

    const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === "/.well-known/zettel/staff");
    await page.clock.runFor(5_000);
    const refresh = await refreshed;
    expect(refresh.status()).toBe(304);
    expect(refresh.request().headers()["if-none-match"]).toBeTruthy();

    await page.keyboard.press("ControlOrMeta+p");
    await expect(page.locator("#zoom-find")).toBeVisible();
    await page.locator(".zoom-find-input").fill("archivist");
    await page.locator(".zoom-find-row[data-kind='staff']").click();
    await expect(page.locator("#zoom-find")).toBeHidden();
    expect(new URL(page.url()).hash).toBe(`#staff/${encodeURIComponent(seat)}`);
    await expect(page.locator("#zoom-page .staff-seat")).toHaveText(seat);
    await expect(page.locator(".zoom-crumb-step")).toHaveText("Staff");
    await expect(page.locator(".zoom-crumb-here")).toHaveText("Archivist");
    await chromeStayed();
    await page.screenshot({ path: info.outputPath("staff-in-reader-detail.png") });

    await page.getByRole("button", { name: "Staff", exact: true }).click();
    expect(new URL(page.url()).hash).toBe("#staff");
    await expect(page.locator(".staff-row")).toHaveAttribute("href", `#staff/${encodeURIComponent(seat)}`);
    await page.locator(".staff-row").click();
    await expect(page.locator(".staff-seat")).toHaveText(seat);
    await page.goBack();
    await expect(page.locator(".staff-row")).toHaveCount(1);
    expect(new URL(page.url()).hash).toBe("#staff");
    await chromeStayed();

    // Selecting the already open record must leave staff too; no record reload is needed.
    await page.locator("#zoom-sidebar .zoom-doc-row").click();
    await expect(page.locator("#editor")).toBeVisible();
    await expect(page.locator("#zoom-staff")).toBeHidden();
    await expect(page.locator(".zoom-crumb-here")).toHaveText("r");
    expect(new URL(page.url()).hash).toBe("");
    await chromeStayed();
    const readsBeforeLeaving = staffReads;
    await page.clock.runFor(10_000);
    expect(staffReads).toBe(readsBeforeLeaving);

    // Pasted addresses and reloads reach the same level with the same chrome.
    await page.goto(`${url}#staff/${encodeURIComponent(seat)}`);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect(page.locator(".staff-seat")).toHaveText(seat);
    await expect(page.locator("#zoom-sidebar")).toBeVisible();
    await expect(page.locator("#zoom-topbar")).toBeVisible();
    await expect(page.locator(".zoom-crumb-here")).toHaveText("Archivist");
    await page.reload();
    await expect(page.locator(".staff-seat")).toHaveText(seat);
    await page.goto(`${url}#staff/%`);
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect(page.locator("#editor")).toBeVisible();
    await expect(page.locator("#zoom-staff")).toBeHidden();
  } finally { await session.stop(); }
});

test("the hire form sends a terminal command through the desktop bridge", async ({ page }, info) => {
  const session = await startSession({ prefix: "staff-command-form-", seat: "agent" });
  try {
    await page.goto(`${session.origin}/r/zoom/?as=${session.seat}`);
    await expect(page.locator("#boot-status")).toBeHidden();
    await page.evaluate(() => {
      document.documentElement.dataset.host = "desktop";
      Reflect.set(window, "hireCalls", []);
      Reflect.set(window, "__TAURI__", { core: { invoke: (command: string, args: unknown) => {
        Reflect.get(window, "hireCalls").push({ command, args });
        return Promise.resolve();
      } } });
    });
    await page.goto(`${session.origin}/r/zoom/?as=${session.seat}#staff`);
    await page.getByRole("button", { name: "Hire someone", exact: true }).click();
    await expect(page.locator(".staff-hire-account")).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Command", exact: true })).toHaveValue("claude");
    await page.getByRole("textbox", { name: "Their name", exact: true }).fill("Editor");
    await page.getByRole("textbox", { name: "Command", exact: true }).fill("claude-work");
    await page.screenshot({ path: info.outputPath("command-hire.png") });
    await page.getByRole("button", { name: "Hire and say hello", exact: true }).click();
    expect(await page.evaluate(() => Reflect.get(window, "hireCalls"))).toEqual([
      { command: "request_hire", args: { name: "Editor", runner: "claude", command: "claude-work" } },
    ]);
  } finally { await session.stop(); }
});
