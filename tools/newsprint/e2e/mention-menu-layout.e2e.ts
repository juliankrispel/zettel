import { expect, test, type Page } from "@playwright/test";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Exercise the real composer, editor, and stylesheet in a browser. Only the conversation's
// height and roster are fixtures; no menu, caret, or containing-block geometry is mocked.
const bundle = await build({
  stdin: {
    contents: `
      import { createComposer } from './tools/newsprint/web/composer.ts';
      const seats = Array.from({ length: 24 }, (_, i) => ({
        seat: 'cc/person-' + String(i).padStart(2, '0'), present: true,
      }));
      const composer = createComposer({
        seats: () => seats,
        mentionableSeats: () => seats.map(row => row.seat),
        onSend: () => { throw new Error('Picking a mention must not send the draft'); },
      });
      document.querySelector('#pane').append(composer.el);
      composer.setThread('layout-fixture');
    `,
    resolveDir: process.cwd(), sourcefile: "mention-menu-layout-fixture.ts", loader: "ts",
  },
  alias: { "node:crypto": resolve("tools/newsprint/web/crypto-stub.ts") },
  bundle: true, write: false, format: "iife", platform: "browser",
});
const css = readFileSync(resolve("tools/newsprint/web/newsprint.css"), "utf8");

const mount = async (page: Page, spacer: number, inset = false): Promise<void> => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("http://127.0.0.1:5599");
  await page.setContent(`<style>${css}</style>
    <style>
      #pane { width: 440px; ${inset ? "top: 220px; bottom: 220px;" : ""} }
      #pane-body { flex: none; height: ${spacer}px; }
    </style>
    <aside id="pane" class="is-open" data-frame="thread"><div id="pane-body"></div></aside>`);
  await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
  await page.locator(".composer-input").click();
};

const geometry = (page: Page) => page.evaluate(() => {
  const pane = document.querySelector<HTMLElement>("#pane")!;
  const menu = document.querySelector<HTMLElement>(".mention-menu")!;
  const composer = document.querySelector<HTMLElement>("#pane-composer")!;
  const selected = menu.querySelector<HTMLElement>('[aria-selected="true"]')!;
  const paneRect = pane.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  const rowRect = selected.getBoundingClientRect();
  const caret = window.getSelection()!.getRangeAt(0).getBoundingClientRect();
  const top = Math.max(0, paneRect.top + pane.clientTop);
  const bottom = Math.min(innerHeight, paneRect.top + pane.clientTop + pane.clientHeight);
  const left = Math.max(0, paneRect.left + pane.clientLeft);
  const right = Math.min(innerWidth, paneRect.left + pane.clientLeft + pane.clientWidth);
  return {
    pane: paneRect.toJSON(), menu: menuRect.toJSON(), caret: caret.toJSON(),
    composer: composer.getBoundingClientRect().toJSON(),
    offsetParent: (menu.offsetParent as HTMLElement | null)?.id,
    paneScrollTop: pane.scrollTop,
    fits: menuRect.top >= top - 1 && menuRect.bottom <= bottom + 1
      && menuRect.left >= left - 1 && menuRect.right <= right + 1,
    anchored: Math.min(Math.abs(caret.top - menuRect.bottom), Math.abs(menuRect.top - caret.bottom)) <= 8,
    selectedVisible: rowRect.top >= menuRect.top && rowRect.bottom <= menuRect.bottom
      && [rowRect.top + 2, (rowRect.top + rowRect.bottom) / 2, rowRect.bottom - 2]
        .every(y => selected.contains(document.elementFromPoint((rowRect.left + rowRect.right) / 2, y))),
    scrollable: menu.scrollHeight > menu.clientHeight,
  };
});

const expectUsable = async (page: Page): Promise<void> => {
  await expect(page.getByRole("listbox", { name: "mention seats" })).toBeVisible();
  try {
    await expect.poll(async () => {
      const { fits, anchored, selectedVisible } = await geometry(page);
      return { fits, anchored, selectedVisible };
    }).toEqual({ fits: true, anchored: true, selectedVisible: true });
  } finally {
    await test.info().attach("mention-menu-geometry", {
      body: JSON.stringify(await geometry(page), null, 2), contentType: "application/json",
    });
  }
};

for (const [position, spacer] of [["top", 0], ["middle", 230], ["bottom", 1600], ["scrolled", 1600]] as const) {
  test(`reply mention options can be clicked with the composer at ${position}`, async ({ page }) => {
    await mount(page, spacer);
    await page.locator("#pane").evaluate((pane, scrolled) => {
      pane.scrollTop = scrolled ? pane.scrollHeight : 0;
    }, position === "scrolled");
    await page.keyboard.type("@");
    const measured = await geometry(page);
    if (position === "scrolled") expect(measured.paneScrollTop).toBeGreaterThan(0);
    else if (position === "top") expect(measured.composer.top).toBeLessThan(measured.pane.top + 100);
    else if (position === "middle") {
      expect(measured.composer.top).toBeGreaterThan(measured.pane.top + 200);
      expect(measured.composer.bottom).toBeLessThan(measured.pane.bottom - 200);
    } else expect(measured.composer.top).toBeGreaterThan(measured.pane.bottom - 200);
    await expectUsable(page);
    await page.getByRole("option", { name: "cc/person-00 - here now", exact: true }).click();
    await expect(page.locator(".composer-input")).toHaveText("@cc/person-00");
    await expect(page.getByRole("listbox", { name: "mention seats" })).toHaveCount(0);
  });
}

test("when neither side fits, the mention menu shrinks and keeps keyboard choices reachable", async ({ page }) => {
  await mount(page, 40, true);
  await page.keyboard.type("@");
  await expectUsable(page);
  expect((await geometry(page)).scrollable).toBe(true);
  // Wrap to the last row, beyond the shortened menu's initial visible portion.
  await page.keyboard.press("ArrowUp");
  await expectUsable(page);
  await page.keyboard.press("Enter");
  await expect(page.locator(".composer-input")).toHaveText("@cc/person-23");
  await expect(page.getByRole("listbox", { name: "mention seats" })).toHaveCount(0);
});

test("an open mention menu stays usable after the viewport shrinks", async ({ page }) => {
  await mount(page, 1600);
  await page.keyboard.type("@");
  await expectUsable(page);
  await page.setViewportSize({ width: 1280, height: 420 });
  await expectUsable(page);
});
