import { test, expect, type Page } from "@playwright/test";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";
import { clipboardTest } from "./harness.js";

// A real contenteditable and real key events, with no live record or server involved.
const bundle = buildSync({
  stdin: { contents: `
    import { mount } from '@zettel/test-islands/bound';
    import { probe } from '@zettel/view-dom/testing';
    import { doc, marker, text, pid, materialize } from '@zettel/model';
    window.setup = (nested, body = "quoted", after = "after", kind = "blockquote") => {
      window.quoteEditor?.destroy();
      const q = pid('base', 100);
      window.quoteEditor = mount(document.querySelector('#editor'), doc(
        marker(pid('base', 0), 'heading-2'), text(pid('base', 1), 'Headline'),
        marker(q, kind),
        ...(nested ? [marker(pid('base', 101), 'paragraph', {}, q)] : []),
        ...(body ? [text(pid('base', 110), body)] : []),
        marker(pid('base', 200), 'paragraph'), ...(after ? [text(pid('base', 201), after)] : [])
      ));
      window.quoteProbe = probe(window.quoteEditor);
      window.modelText = () => materialize(window.quoteEditor.getDoc());
    };
  `, resolveDir: fileURLToPath(new URL("../src", import.meta.url)), loader: "ts" },
  bundle: true, write: false, format: "iife",
}).outputFiles[0]!.text;

const setup = async (page: Page, nested: boolean) => {
  await page.setContent('<div id="editor" style="white-space:pre-wrap"></div>');
  await page.addScriptTag({ content: bundle });
  await page.evaluate((n) => (window as any).setup(n), nested);
};

const caret = async (page: Page, selector: string, end: boolean) => {
  await page.locator(selector).evaluate((el, atEnd) => {
    (document.querySelector('#editor') as HTMLElement).focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(!atEnd);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  }, end);
};

for (const nested of [false, true]) {
  for (const [selector, key, end] of [
    [nested ? 'blockquote > p' : 'blockquote', 'Backspace', false],
    ['#editor > p', 'Backspace', false],
    ['h2', 'Delete', true],
    [nested ? 'blockquote > p' : 'blockquote', 'Delete', true],
  ] as const) {
    test(`${nested ? 'container' : 'leaf'} quote: ${key} at ${selector} preserves every character`, async ({ page }) => {
      await setup(page, nested);
      const before = await page.evaluate(() => (window as any).modelText());
      await caret(page, selector, end);
      await page.keyboard.press(key);
      await expect(page.locator('#editor')).toHaveText('Headlinequotedafter');
      const after = await page.evaluate(() => (window as any).modelText());
      expect(after.replaceAll(' ', '')).toBe('Headlinequotedafter');
      await page.evaluate(() => (window as any).quoteEditor.undo());
      expect(await page.evaluate(() => (window as any).modelText())).toBe(before);
      await page.evaluate(() => (window as any).quoteEditor.redo());
      expect(await page.evaluate(() => (window as any).modelText())).toBe(after);
    });
  }

  clipboardTest(`${nested ? 'container' : 'leaf'} quote: copy a headline in the same editor and paste into quote`, async ({ page }) => {
    await setup(page, nested);
    await page.locator('h2').evaluate(el => {
      (document.querySelector('#editor') as HTMLElement).focus();
      const range = document.createRange();
      range.selectNodeContents(el);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    });
    await page.keyboard.press('ControlOrMeta+c');
    await caret(page, nested ? 'blockquote > p' : 'blockquote', true);
    await page.keyboard.press('ControlOrMeta+v');
    await expect(page.locator('blockquote')).toContainText('Headline');
    await expect(page.locator('#editor > h2')).toHaveText('Headline');
    expect(await page.evaluate(() => (window as any).modelText())).toContain('Headline');
    expect(await page.evaluate(() => (window as any).quoteProbe.escapes())).toBe(0);
  });
}

for (const kind of ["paragraph", "heading-2", "blockquote", "code"] as const) {
  for (const [body, after] of [["", "after"], ["quoted", ""], ["", ""]]) {
    for (const backspaceIn of ["middle", "last"] as const) {
      test(`${kind}, middle=${JSON.stringify(body)}, last=${JSON.stringify(after)}: Backspace in ${backspaceIn} loses no adjacent text`, async ({ page }) => {
        await setup(page, false);
        await page.evaluate(({ body, after, kind }) => (window as any).setup(false, body, after, kind), { body, after, kind });
        await caret(page, `#editor > :nth-child(${backspaceIn === 'middle' ? 2 : 3})`, false);
        const before = await page.evaluate(() => (window as any).modelText());
        await page.keyboard.press('Backspace');
        await expect(page.locator('#editor')).toHaveText(`Headline${body}${after}`);
        const afterDelete = await page.evaluate(() => (window as any).modelText());
        expect(afterDelete.replaceAll(' ', '')).toBe(`Headline${body}${after}`);
        await page.evaluate(() => (window as any).quoteEditor.undo());
        expect(await page.evaluate(() => (window as any).modelText())).toBe(before);
        await page.evaluate(() => (window as any).quoteEditor.redo());
        expect(await page.evaluate(() => (window as any).modelText())).toBe(afterDelete);
        await page.keyboard.type('X');
        expect(await page.evaluate(() => (window as any).modelText())).toContain('X');
        expect(await page.evaluate(() => (window as any).quoteProbe.escapes())).toBe(0);
      });
    }
  }
}
