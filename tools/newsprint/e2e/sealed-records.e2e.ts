import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { heldRootOf, startSession, txnNames } from "./harness.ts";

for (const surface of ["", "zoom/", "legacy/"]) {
  test(`sealed records read, type, and receive live edits on ${surface || "the default shell"}`, async ({ page }) => {
    const session = await startSession({ prefix: "sealed-browser-", seat: "agent" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const response = await fetch(`${session.origin}/.well-known/zettel/mcp`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
      const body = await response.json() as any;
      expect(body.error).toBeUndefined();
      expect(body.result.isError).not.toBe(true);
      return body.result.content[0].text;
    };
    try {
      const birth = JSON.parse(await call("zettel_create_record", { name: "private", seat: session.seat }));
      expect(birth.regime).toBe("sealed");
      await call("zettel_append", { record: "private", seat: session.seat, markdown: "A secret browser paragraph." });
      const view = await fetch(`${session.origin}/private/doc`);
      expect(view.status, await view.clone().text()).toBe(200);
      expect(await view.text()).toContain("secret browser");
      await page.goto(`${session.origin}/private/${surface}?as=${encodeURIComponent(session.seat)}`);
      const editor = page.locator("#editor");
      await expect(editor).toContainText("A secret browser paragraph.");
      await expect(page.locator(surface === "legacy/" ? ".record-regime" : "#record-regime")).toHaveText("sealed");
      await editor.click();
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.type(" Browser-only sentinel.");
      await expect.poll(() => call("zettel_read", { record: "private" })).toContain("Browser-only sentinel.");
      await call("zettel_append", { record: "private", seat: session.seat, markdown: "A live encrypted arrival." });
      await expect(editor).toContainText("A live encrypted arrival.");
      const dir = join(heldRootOf(session.home), "private.zettel");
      for (const name of txnNames(dir)) {
        const json = readFileSync(join(dir, "txns", name), "utf8");
        expect(JSON.parse(json).tv).toBe(2);
        expect(json).not.toMatch(/secret browser|Browser-only sentinel|live encrypted arrival/);
      }
      expect(JSON.parse(readFileSync(join(dir, "base.json"), "utf8")).tv).toBe(2);
      expect(errors).toEqual([]);
    } catch (error) { console.error({ errors, server: session.output() }); throw error; }
    finally { await session.stop(); }
  });
}
