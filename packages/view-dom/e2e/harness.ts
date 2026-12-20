import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type Page } from "@playwright/test";

// What a spec needs to run the same in Chromium, Firefox and WebKit.

// The line's start and end. On a Mac, Playwright's WebKit and Firefox scroll on Home and End
// instead of moving the caret; Cmd+Left and Cmd+Right move it in every engine.
export const home = process.platform === "darwin" ? "Meta+ArrowLeft" : "Home";
export const end = process.platform === "darwin" ? "Meta+ArrowRight" : "End";

// The clipboard, through real keys on a field of its own: WebKit and Firefox grant a page no
// clipboard permission, and read the clipboard only on a paste. Focus and the selection are put
// back after, so a spec carries on where it was.
const aside = async (page: Page, key: string, data?: { text: string; html?: string }): Promise<string> => {
  await page.evaluate((data) => {
    const s = getSelection()!;
    const field = document.body.appendChild(document.createElement("textarea"));
    (window as unknown as { __aside: unknown }).__aside = { field, focus: document.activeElement, at: s.anchorNode === null ? null : [s.anchorNode, s.anchorOffset, s.focusNode, s.focusOffset] };
    if (data !== undefined) {
      document.addEventListener("copy", (e) => {
        e.preventDefault();
        e.clipboardData!.setData("text/plain", data.text);
        if (data.html !== undefined) e.clipboardData!.setData("text/html", data.html);
      }, { capture: true, once: true });
      field.value = "x";
    }
    field.focus();
    field.select();
  }, data);
  await page.keyboard.press(key);
  return page.evaluate(() => {
    const { field, focus, at } = (window as unknown as { __aside: { field: HTMLTextAreaElement; focus: Element | null; at: [Node, number, Node, number] | null } }).__aside;
    const value = field.value;
    field.remove();
    if (focus instanceof HTMLElement) focus.focus({ preventScroll: true });
    if (at !== null) getSelection()!.setBaseAndExtent(...at);
    return value;
  });
};
/** Puts `text` (and `html`, when given) on the clipboard. */
export const writeClipboard = async (page: Page, text: string, html?: string): Promise<void> => {
  await aside(page, "ControlOrMeta+c", html === undefined ? { text } : { text, html });
};
/** The clipboard's text. */
export const readClipboard = (page: Page): Promise<string> => aside(page, "ControlOrMeta+v");

// One clipboard test at a time, across workers and engines: WebKit's and stock Firefox's clipboard
// is the system's, one for every page. A lock left by a worker that died is taken over.
const lock = join(tmpdir(), "zettel-e2e-clipboard.lock");
const held = (): boolean => {
  try { process.kill(Number(readFileSync(join(lock, "pid"), "utf8")), 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== "ESRCH"; }
};
/** `test`, holding the clipboard for the whole of each test. Waiting for it has its own timeout, so
 *  a queue of clipboard tests does not spend the test's. */
export const clipboardTest = test.extend<{ clipboard: void }>({
  clipboard: [async ({}, use) => {
    for (;;) {
      try { mkdirSync(lock); break; } catch { if (!held()) rmSync(lock, { recursive: true, force: true }); else await new Promise((r) => setTimeout(r, 50)); }
    }
    writeFileSync(join(lock, "pid"), String(process.pid));
    try { await use(); } finally { rmSync(lock, { recursive: true, force: true }); }
  }, { auto: true, timeout: 120_000 }],
});
