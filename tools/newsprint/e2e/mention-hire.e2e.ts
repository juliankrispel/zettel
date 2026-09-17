import { expect, test } from "@playwright/test";
import { startSession, zettel } from "./harness.ts";

test("@ hiring asks without a default, preserves cancellation, sends once and remembers the holder", async ({ page }, info) => {
  const session = await startSession({ prefix: "mention-hire-e2e-", seat: "agent" });
  const errors: string[] = [], prepared: unknown[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/.well-known/zettel/staff", route => route.fulfill({ json: {
    runners: [], running: [], runs: [], records: [], introduced: [],
    hiring: { runners: [{ kind: "claude", label: "Claude Code", installed: true, hireable: true }] },
  } }));
  await page.route("**/.well-known/zettel/invitations/hire", route => {
    const args = route.request().postDataJSON(); if (!args.check) prepared.push(args);
    return route.fulfill({ json: { seat: `${args.name}/session`, notebook: `${args.name}-session's notebook` } });
  });
  await page.route("**/.well-known/zettel/records/grant", route => route.fulfill({ json: { ok: true } }));
  try {
    const posted = zettel(["--agent", session.seat, "post", session.rec, "A conversation"], session.home);
    const thread = /thread (\S+)/.exec(posted.stdout)![1]!;
    await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}#c/${encodeURIComponent(thread)}`);
    const draft = page.locator(".zoom-composer-input");
    await expect(draft).toBeVisible(); await draft.click(); await page.keyboard.type("@edith");
    await page.getByRole("option", { name: /Hire edith/ }).click();
    const dialog = page.getByRole("dialog", { name: "How will edith answer?" });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("input:checked")).toHaveCount(0);
    await expect(dialog.getByRole("radio", { name: "Claude Code on this Mac" })).toHaveCount(0);
    await page.keyboard.press("Escape"); await expect(dialog).toBeHidden();
    await expect(draft).toHaveText("@edith"); expect(prepared).toEqual([]);
    await draft.click(); await page.keyboard.press("End"); await page.keyboard.press("h"); await page.keyboard.press("Backspace");
    await page.getByRole("option", { name: /Hire edith/ }).click();
    await dialog.getByRole("radio", { name: "Connect an existing agent session" }).check();
    await expect(dialog.getByText("Bring your own agent", { exact: true })).toBeVisible();
    await expect(dialog.locator("pre")).toContainText(session.origin);
    await page.screenshot({ path: `/private/tmp/colophon-hire-${info.project.name}.png` });
    await dialog.getByRole("button", { name: "Use this agent" }).click();
    await expect(draft).toHaveText("@edith/session ");
    await page.keyboard.type("keep it plain");
    expect(prepared).toEqual([]);
    await page.locator(".zoom-composer-send").click();
    await expect(draft).toHaveText("");
    expect(prepared).toEqual([{ record: "r", seat: session.seat, name: "edith", holder: "session", briefing: "@edith/session keep it plain", check: false }]);
    await expect(page.locator(".zoom-turn-body").last()).toContainText("keep it plain");
    await draft.click(); await page.keyboard.type("@proofreader");
    await page.getByRole("option", { name: /Hire proofreader/ }).click();
    await expect(page.getByRole("radio", { name: "Connect an existing agent session" })).toBeChecked();
    await page.keyboard.press("Escape");
    await draft.click(); await draft.press("ControlOrMeta+A"); await page.keyboard.type("@");
    await page.getByRole("option", { name: /Hire an agent/ }).click();
    await page.getByRole("textbox", { name: "Agent’s name" }).fill("archivist");
    await page.setViewportSize({ width: 390, height: 844 });
    const bounds = await page.getByRole("dialog", { name: "Hire an agent" }).boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
    await page.getByRole("button", { name: "Use this agent" }).click();
    await expect(draft).toHaveText("@archivist/session ");
    expect(errors).toEqual([]);
  } finally { await session.stop(); }
});
