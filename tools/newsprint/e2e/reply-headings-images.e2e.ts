import { expect, test } from "@playwright/test";
import { resolve, join } from "node:path";
import { unlinkSync } from "node:fs";
import { startSession, waitUntilReady, zettel } from "./harness.ts";
import type { Thread } from "@zettel/marginalia";

for (const surface of ["legacy", "zoom"]) {
  test(`${surface}: CLI second reply renders headings and real image bytes; absence is explicit`, async ({ page }) => {
    const s = await startSession({ prefix: `reply-image-${surface}-`, seat: "agent" });
    const run = (...args: string[]): string => {
      const result = zettel(["--agent", s.seat, ...args], s.home);
      expect(result.status, result.stderr || result.stdout).toBe(0);
      return result.stdout;
    };
    try {
      run("append", s.rec, "Image discussion");
      const rows = run("read", s.rec, "--handles", "--json").trim().split("\n").map(line => JSON.parse(line));
      const block = rows.find(row => row.text === "Image discussion");
      run("comment", s.rec, block.handle, "First reply");
      const thread = JSON.parse(run("read", s.rec, "--comments", "--json").trim()) as Thread;
      const imported = run("image", s.rec, resolve(process.cwd(), "docs/assets/margin-quote-anchor-states.png"), "diagram");
      const asset = /asset=(\S+)/.exec(imported)![1]!;
      run("reply", s.rec, `thread=${thread.handle}`, `# One\n\n## Two\n\n### Three\n\n![diagram](${asset})`);
      const saved = JSON.parse(run("read", s.rec, "--comments", "--json").trim()) as Thread;
      expect(saved.replies).toHaveLength(2);
      expect(saved.replies[1]!.author).toBe(s.seat);
      expect(saved.replies[1]!.blocks.map(b => b.kind)).toEqual(["heading", "heading-2", "heading-3", "image"]);
      expect(saved.replies[1]!.blocks[3]!.asset).toBe(asset);

      await page.goto(`${s.origin}/r/${surface}/?as=${encodeURIComponent(s.seat)}${surface === "zoom" ? `#c/${thread.handle}` : ""}`);
      await waitUntilReady(page);
      if (surface === "legacy") await page.locator("#editor .zthread").click();
      const bodies = page.locator(surface === "zoom" ? ".zoom-turn-body" : ".turn-bodies");
      await expect(bodies.locator("h1")).toHaveText("One");
      await expect(bodies.locator("h2")).toHaveText("Two");
      await expect(bodies.locator("h3")).toHaveText("Three");
      const image = bodies.locator("img");
      await expect(image).toBeVisible();
      await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
      expect(await image.getAttribute("alt")).toBe("diagram");

      unlinkSync(join(s.rec, asset));
      await image.evaluate((el: HTMLImageElement) => { el.src += "?missing=1"; });
      await expect(bodies.locator(".reply-image-error")).toBeVisible();
      await expect(bodies.locator(".reply-image-error")).toContainText(`Image unavailable: ${asset}`);
    } finally { await s.stop(); }
  });
}
