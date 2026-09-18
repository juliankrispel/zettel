import { expect, test } from "@playwright/test";
import { startSession, zettel } from "./harness.ts";

test("People names a namespaced agent by its full seat", async ({ page }) => {
  const session = await startSession({ prefix: "people-label-", seat: "agent" });
  await page.route("**/.well-known/zettel/invitations/people", route => route.fulfill({ json: {
    title: "A document", regime: "sealed", canInvite: false,
    people: [{ seat: "cc/board", state: "joined" }, { seat: "cc/perf", state: "joined" }],
  } }));
  try {
    await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}`);
    await expect(page.locator("#editor")).toHaveAttribute("contenteditable", "true");
    await page.getByRole("button", { name: "People on this document" }).click();
    const row = page.locator('.zoom-person[data-seat="cc/board"]');
    const name = row.locator(":scope > details > summary");
    await expect(row.locator(".zoom-disc")).toHaveText("B");
    await expect(name).toContainText("cc/board");
    await expect(page.locator('.zoom-person[data-seat="cc/perf"] > details > summary')).toContainText("cc/perf");
    await name.click();
    await expect(row.locator(":scope > details > p")).toHaveText("Agent. They answer when you name them in a document.");
  } finally { await session.stop(); }
});

test("People keeps a staged name, copies from a WebKit gesture, and leaves the document in place", async ({ page }, info) => {
  const session = await startSession({ prefix: "people-e2e-", seat: "agent" });
  if (info.project.name === "chromium") await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: session.origin });
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  let copied = false, joined = false, revoked = false, reads = 0;
  await page.route("**/.well-known/zettel/records/revoke", route => {
    expect(route.request().postDataJSON()).toEqual({ record: "r", seat: session.seat, target: "nik" });
    revoked = true; return route.fulfill({ json: { ok: true } });
  });
  await page.route("**/.well-known/zettel/invitations/*", async route => {
    const action = new URL(route.request().url()).pathname.split("/").pop();
    if (action === "invite") {
      expect(route.request().postDataJSON().invitee).toBe("nik");
      await new Promise(resolve => setTimeout(resolve, 100));
      copied = true;
      return route.fulfill({ json: { url: "colophon://join#PRIVATE_TEST_INVITATION", seat: "nik" } });
    }
    reads++;
    return route.fulfill({ json: { title: "A quiet document", regime: "sealed", canInvite: true, people: [
      { seat: session.seat, state: "joined" },
      { seat: "cc/board", state: "joined" },
      ...(copied ? [{ seat: "nik", state: revoked ? "revoked" : joined ? "joined" : "invited" }] : []),
    ] } });
  });
  try {
    await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}`);
    await expect(page.locator("#editor")).toHaveAttribute("contenteditable", "true");
    const beforeUrl = page.url();
    await page.getByRole("button", { name: "People on this document" }).click();
    await expect(page.getByRole("heading", { name: "People", exact: true })).toBeVisible();
    await expect(page.locator("#editor")).toBeVisible();
    expect(page.url()).toBe(beforeUrl);
    await page.getByRole("textbox", { name: "Name someone" }).fill("nik");
    await page.getByRole("textbox", { name: "Name someone" }).press("Enter");
    const copy = page.getByRole("button", { name: "Copy invitation", exact: true });
    await expect(copy).toBeFocused();
    const before = reads;
    await expect.poll(() => reads, { timeout: 10000 }).toBeGreaterThan(before);
    await expect(copy).toBeVisible();
    await expect(copy).toBeFocused();
    // Real clipboard.write with a promised Blob; no clipboard shim hides WebKit's gesture rule.
    await copy.click();
    await expect(page.getByRole("status").filter({ hasText: "Invitation copied for nik" })).toBeVisible();
    expect(copied).toBe(true);
    await page.screenshot({ path: `/private/tmp/colophon-people-${info.project.name}.png` });
    joined = true;
    const nik = page.locator('.zoom-person[data-seat="nik"]');
    await expect(nik.getByRole("button", { name: "Revoke nik", exact: true })).toBeVisible({ timeout: 10000 });
    await nik.getByRole("button", { name: "Revoke nik", exact: true }).click();
    await expect(page.locator(".zoom-people-confirm")).toContainText("cannot be invited again");
    expect(revoked).toBe(false);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "People", exact: true })).toBeVisible();
    await nik.getByRole("button", { name: "Revoke nik", exact: true }).click();
    await page.getByRole("button", { name: "Revoke access", exact: true }).click();
    await expect(nik.locator(".zoom-person-status")).toHaveText("Revoked");
    await page.keyboard.press("Escape");
    await expect(page.locator("#editor")).toBeVisible();
    await expect(page.getByRole("button", { name: "People on this document" })).toBeFocused();
    expect(page.url()).toBe(beforeUrl);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "People on this document" }).click();
    const bounds = await page.locator(".zoom-people").boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
    await page.screenshot({ path: `/private/tmp/colophon-people-narrow-${info.project.name}.png` });
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(page.locator("#editor")).toHaveAttribute("contenteditable", "true");
    expect(errors).toEqual([]);
    const blocked = await page.evaluate(async () => {
      try { await fetch("https://example.com/colophon-csp-check"); return false; }
      catch { return true; }
    });
    expect(blocked).toBe(true);
  } finally { await session.stop(); }
});


test("opening People from a conversation preserves the reply draft, URL and scroll", async ({ page }) => {
  const session = await startSession({ prefix: "people-draft-e2e-", seat: "agent" });
  try {
    const posted = zettel(["--agent", session.seat, "post", session.rec, "A conversation about this record"], session.home);
    expect(posted.status, posted.stderr).toBe(0);
    const thread = /thread (\S+)/.exec(posted.stdout)![1]!;
    await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}#c/${encodeURIComponent(thread)}`);
    const draft = page.locator(".zoom-composer-input");
    await expect(draft).toBeVisible(); await draft.click(); await page.keyboard.type("Keep this unsent reply.");
    const before = { url: page.url(), scroll: await page.evaluate(() => scrollY) };
    await page.getByRole("button", { name: "People on this document" }).click();
    await expect(page.getByRole("dialog", { name: "People", exact: true })).toBeVisible();
    await expect(draft).toHaveText("Keep this unsent reply.");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "People", exact: true })).toBeHidden();
    expect(page.url()).toBe(before.url); expect(await page.evaluate(() => scrollY)).toBe(before.scroll);
    await expect(draft).toHaveText("Keep this unsent reply.");
    // The old menu entry opens the same popover, not a second People page.
    await page.getByRole("button", { name: "Acts for this record" }).click();
    await page.getByRole("menuitem", { name: "People…", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "People", exact: true })).toBeVisible();
    expect(page.url()).toBe(before.url);
    await page.locator(".zoom-turn-body").first().click();
    await expect(page.getByRole("dialog", { name: "People", exact: true })).toBeHidden();
    await expect(draft).toHaveText("Keep this unsent reply.");
    await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}#people`);
    await expect(page.getByRole("dialog", { name: "People", exact: true })).toBeVisible();
    await expect(page.locator("#editor")).toBeVisible();
  } finally { await session.stop(); }
});
