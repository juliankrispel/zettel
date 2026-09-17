import { expect, test } from "@playwright/test";
import { startSession } from "./harness.ts";

test("People keeps a staged name, copies from a WebKit gesture, and returns to the document", async ({ page }, info) => {
  const session = await startSession({ prefix: "people-e2e-", seat: "agent" });
  if (info.project.name === "chromium") await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: session.origin });
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  let copied = false, joined = false, reads = 0;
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
      ...(copied ? [{ seat: "nik", state: joined ? "joined" : "invited" }] : []),
    ] } });
  });
  try {
    await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}`);
    await expect(page.locator("#editor")).toHaveAttribute("contenteditable", "true");
    await page.getByRole("button", { name: "Acts for this record" }).click();
    await page.getByRole("menuitem", { name: "People…", exact: true }).click();
    await expect(page.getByRole("heading", { name: "People", exact: true })).toBeVisible();
    await expect(page.locator("#editor")).toBeHidden();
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
    await expect(page.locator(".zoom-person").filter({ hasText: "nik" })).toHaveText("nikJoined", { timeout: 10000 });
    await page.keyboard.press("Escape");
    await expect(page.locator("#editor")).toBeVisible();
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
