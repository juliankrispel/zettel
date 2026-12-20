import { test, expect, type Page } from "@playwright/test";
import { clipboardTest, readClipboard } from "./harness.js";

// Grouped top-level blocks in a real browser (../demo/grouped.ts): 2,000 blocks in groups of 100
// with the kit's `groupCss`, so every group the caret is not near skips rendering. Each scenario
// also runs on the same page ungrouped, its control: a scenario that passes there and fails
// grouped is the grouping's fault. Where the control's own answer is the oracle (PageDown,
// select-all, paste), one test runs both pages and compares.

// What this page exposes on window, typed for this file only (a global declaration would meet every other spec's).
declare const window: Window & Page.Hooks;
declare namespace Page {
  interface Hooks {
    __grouped: {
      blocks(): number; texts(): string[]; focusBlock(): number; caretIn(i: number, where?: "start" | "end"): void;
      groups(): { blocks: number; near: boolean }[]; materialize(): string;
    };
  }
}

const N = 2000;
const MODES = [["grouped", 100], ["ungrouped control", 0]] as const;

const open = async (page: Page, groups: number): Promise<void> => {
  await page.goto(`/grouped.html?n=${N}&groups=${groups}`);
  await page.waitForFunction(() => window.__grouped !== undefined);
};
const caretIn = (page: Page, i: number, where: "start" | "end" = "end"): Promise<void> => page.evaluate(([b, w]) => window.__grouped.caretIn(b as number, w as "start" | "end"), [i, where] as const);
const focusBlock = (page: Page): Promise<number> => page.evaluate(() => window.__grouped.focusBlock());
const texts = (page: Page): Promise<string[]> => page.evaluate(() => window.__grouped.texts());
const press = async (page: Page, key: string, times: number): Promise<number[]> => {
  const at: number[] = [];
  for (let k = 0; k < times; k++) { await page.keyboard.press(key); at.push(await focusBlock(page)); }
  return at;
};
const range = (from: number, count: number, step = 1): number[] => Array.from({ length: count }, (_, k) => from + step * (k + 1));
const frames = (page: Page): Promise<unknown> => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
// Whether top-level block `i` is skipped: a `content-visibility: auto` ancestor is not rendering it.
const skipped = (page: Page, i: number): Promise<boolean> => page.evaluate((b) => {
  const host = document.getElementById("editor")!;
  const blocks = [...host.children].flatMap((c) => c.hasAttribute("data-z-group") ? [...c.children] : [c]);
  return !blocks[b]!.checkVisibility({ contentVisibilityAuto: true });
}, i);

test("the page is grouped as the scenarios assume: groups of 100, the list ending the first and the table beginning the second", async ({ page }) => {
  await open(page, 100);
  const groups = await page.evaluate(() => window.__grouped.groups());
  expect(groups.map((g) => g.blocks)).toEqual(Array(20).fill(100));
  const t = await texts(page);
  expect(t[99]).toBe("Item aItem bItem c");
  expect(t[100]).toContain("Cell one");
});

// The render-skip gate: the CSS takes effect, so groups far from the caret are not rendered. Each
// element under `content-visibility: auto` reports `contentvisibilityautostatechange` as it starts
// or stops being skipped; the gate reads each group's last report. With the caret in block 5 and
// the page at its top, every group but the first two (near the caret, and on screen) and the last
// (never skipped by groupCss) is skipped: 17 of 20.
for (const [mode, groups] of MODES) {
  test(`groups far from the caret skip rendering [${mode}]`, async ({ page }) => {
    await page.addInitScript(() => {
      const last = new Map<Element, boolean>();
      document.addEventListener("contentvisibilityautostatechange", (e) => { last.set(e.target as Element, (e as Event & { skipped: boolean }).skipped); }, true);
      (window as unknown as { __skipped: () => number[] }).__skipped = () => {
        const all = [...document.querySelectorAll("#editor > [data-z-group]")];
        // A group marked near after its report has no `content-visibility: auto` left, and reports
        // nothing more: its last report is stale.
        return [...last].filter(([el, s]) => s && getComputedStyle(el).contentVisibility === "auto").map(([el]) => all.indexOf(el));
      };
    });
    await open(page, groups);
    await caretIn(page, 5);
    await frames(page);
    await frames(page);
    const skipped = (await page.evaluate(() => (window as unknown as { __skipped: () => number[] }).__skipped())).sort((a, b) => a - b);
    expect(skipped).toEqual(groups > 0 ? Array.from({ length: 17 }, (_, k) => k + 2) : []);
  });
}

for (const [mode, groups] of MODES) {
  test.describe(mode, () => {
    test(`ArrowDown and ArrowUp cross group boundaries one block at a time [${mode}]`, async ({ page }) => {
      await open(page, groups);
      await caretIn(page, 190);
      expect(await press(page, "ArrowDown", 25)).toEqual(range(190, 25));
      expect(await press(page, "ArrowUp", 25)).toEqual(range(215, 25, -1));
      // A long run: three boundaries, the caret's group changing under every one.
      await caretIn(page, 150);
      expect(await press(page, "ArrowDown", 260)).toEqual(range(150, 260));
      expect(await press(page, "ArrowUp", 260)).toEqual(range(410, 260, -1));
    });

    test(`Shift+ArrowDown and Shift+ArrowUp extend across a group boundary [${mode}]`, async ({ page }) => {
      await open(page, groups);
      await caretIn(page, 195, "start");
      expect(await press(page, "Shift+ArrowDown", 10)).toEqual(range(195, 10));
      const selected = await page.evaluate(() => window.getSelection()!.toString());
      for (let i = 195; i < 205; i++) expect(selected).toContain(`Paragraph ${i}.`);
      expect(selected).not.toContain("Paragraph 205.");
      expect(await press(page, "Shift+ArrowUp", 10)).toEqual(range(205, 10, -1));
      expect(await page.evaluate(() => window.getSelection()!.isCollapsed)).toBe(true);
    });

    test(`Cmd+Down goes to the document's end [${mode}]`, async ({ page }) => {
      await open(page, groups);
      await caretIn(page, 10);
      await page.keyboard.press("ControlOrMeta+ArrowDown");
      expect(await focusBlock(page)).toBe(N - 1);
      await page.keyboard.type("!");
      expect((await texts(page))[N - 1]).toBe(`Paragraph ${N - 1}.!`);
    });

    test(`Cmd+Up goes to the document's start [${mode}]`, async ({ page }) => {
      await open(page, groups);
      await caretIn(page, 1500);
      await page.keyboard.press("ControlOrMeta+ArrowUp");
      expect(await focusBlock(page)).toBe(0);
      await page.keyboard.type("!");
      expect((await texts(page))[0]).toBe("!Paragraph 0.");
    });

    test(`an IME composition at the last block of a group commits there, and Enter after it [${mode}]`, async ({ page, browserName }) => {
      test.skip(browserName !== "chromium", "the composition is driven through Chromium's DevTools protocol");
      await open(page, groups);
      await caretIn(page, 199);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.imeSetComposition", { text: "か", selectionStart: 1, selectionEnd: 1 });
      await cdp.send("Input.imeSetComposition", { text: "かな", selectionStart: 2, selectionEnd: 2 });
      await cdp.send("Input.insertText", { text: "仮名" });
      let t = await texts(page);
      expect(t[199]).toBe("Paragraph 199.仮名");
      expect(t[200]).toBe("Paragraph 200.");
      await page.keyboard.press("Enter");
      await page.keyboard.type("x");
      t = await texts(page);
      expect(t.slice(199, 202)).toEqual(["Paragraph 199.仮名", "x", "Paragraph 200."]);
      expect(t.length).toBe(N + 1);
    });

    test(`find-in-page (window.find, a weak proxy) finds text in a group far from the caret [${mode}]`, async ({ page }) => {
      await open(page, groups);
      await caretIn(page, 5);
      expect(await skipped(page, 1050), "precondition: block 1050's group is skipped when grouped").toBe(groups > 0);
      expect(await page.evaluate(() => (window as unknown as { find(s: string): boolean }).find("Paragraph 1050."))).toBe(true);
      expect(await focusBlock(page)).toBe(1050);
    });

    test(`a list ending one group and a table beginning the next: arrows, typing and Enter [${mode}]`, async ({ page }) => {
      await open(page, groups);
      await caretIn(page, 98);
      expect(await press(page, "ArrowDown", 3)).toEqual([99, 99, 99]);
      await page.keyboard.type("!");
      await page.keyboard.press("Enter");
      await page.keyboard.type("d");
      await page.keyboard.press("Tab");
      // Indented: "d" now sits in a list inside the list.
      expect(await page.evaluate(() => {
        const w = document.createTreeWalker(document.getElementById("editor")!, NodeFilter.SHOW_TEXT);
        for (let n = w.nextNode(); n !== null; n = w.nextNode()) if (n.textContent === "d") {
          let lists = 0;
          for (let e = n.parentElement; e !== null; e = e.parentElement) if (e.tagName === "UL" || e.tagName === "OL") lists++;
          return lists;
        }
        return -1;
      })).toBe(2);
      // The caret at the end of "Cell three", in the cell's own editing host.
      await page.evaluate(() => {
        const w = document.createTreeWalker(document.getElementById("editor")!, NodeFilter.SHOW_TEXT);
        let t: Text | null = null;
        for (let n = w.nextNode(); n !== null; n = w.nextNode()) if (n.textContent === "Cell three") t = n as Text;
        (t!.parentElement!.closest('[contenteditable="true"]') as HTMLElement).focus();
        window.getSelection()!.collapse(t!, t!.length);
      });
      await page.keyboard.type("?");
      const t = await texts(page);
      expect(t[99]).toBe("Item aItem bItem c!d");
      expect(t[100]).toContain("Cell three?");
      expect(t[101]).toBe("Paragraph 101.");
    });

    test(`a typed key moves no block between groups [${mode}]`, async ({ page }) => {
      await open(page, groups);
      await caretIn(page, 150);
      await page.evaluate(() => {
        const host = document.getElementById("editor")!;
        const observer = new MutationObserver(() => {});
        observer.observe(host, { childList: true, subtree: true });
        (window as unknown as { __top: () => number }).__top = () => observer.takeRecords().filter((m) => m.target === host || (m.target as Element).parentElement === host).length;
      });
      const before = await page.evaluate(() => window.__grouped.groups());
      await page.keyboard.type("twenty characters ok");
      expect(await page.evaluate(() => (window as unknown as { __top: () => number }).__top())).toBe(0);
      expect(await page.evaluate(() => window.__grouped.groups().map((g) => g.blocks))).toEqual(before.map((g) => g.blocks));
      expect((await texts(page))[150]).toBe("Paragraph 150.twenty characters ok");
    });

    clipboardTest(`a selection across three groups copies exactly and is typed over [${mode}]`, async ({ page }) => {
      await open(page, groups);
      await caretIn(page, 150, "start");
      expect((await press(page, "Shift+ArrowDown", 260)).at(-1)).toBe(410);
      await page.keyboard.press("ControlOrMeta+C");
      const text = await readClipboard(page);
      expect(text.split(/\n+/).filter((l) => l !== "")).toEqual(Array.from({ length: 260 }, (_, k) => `Paragraph ${150 + k}.`));
      await page.keyboard.type("x");
      const t = await texts(page);
      expect(t.length).toBe(N - 260);
      expect(t.slice(149, 152)).toEqual(["Paragraph 149.", "xParagraph 410.", "Paragraph 411."]);
    });

    test(`after undo writes the caret into a far group, ArrowDown moves on from there [${mode}]`, async ({ page, browserName }) => {
      // Measured 2026-12-20: in Firefox a group drawn once stays drawn after the caret leaves and
      // the page scrolls back, so the far group this needs cannot be made.
      test.skip(groups > 0 && browserName === "firefox", "Firefox keeps drawing a group the caret has left");
      await open(page, groups);
      // Block 1099 ends a group in the middle, so ArrowDown also crosses into the next.
      await caretIn(page, 1099);
      await page.keyboard.type("x");
      await caretIn(page, 5);
      await page.evaluate(() => { window.scrollTo(0, 0); });
      await frames(page);
      expect(await skipped(page, 1099), "precondition: block 1099's group is skipped when grouped").toBe(groups > 0);
      await page.keyboard.press("ControlOrMeta+Z");
      expect((await texts(page))[1099]).toBe("Paragraph 1099.");
      expect(await focusBlock(page)).toBe(1099);
      expect(await press(page, "ArrowDown", 2)).toEqual([1100, 1101]);
    });
  });
}

// The control's answer is the oracle: each runs on the ungrouped page, then the grouped one.
const both = async (page: Page, run: () => Promise<unknown>): Promise<[unknown, unknown]> => {
  await open(page, 0);
  const control = await run();
  await open(page, 100);
  return [await run(), control];
};

test("PageDown lands where it lands ungrouped", async ({ page }) => {
  const [grouped, control] = await both(page, async () => { await caretIn(page, 590); return press(page, "PageDown", 3); });
  // Headless, PageDown leaves the caret where it was on both pages (the design's probe saw the
  // control fail too), so this holds the grouped page to the control and no more.
  expect(grouped).toEqual(control);
});

clipboardTest("select-all copies exactly what it copies ungrouped", async ({ page }) => {
  const [grouped, control] = await both(page, async () => {
    await caretIn(page, 5);
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("ControlOrMeta+C");
    return readClipboard(page);
  });
  expect(control).toContain(`Paragraph ${N - 1}.`);
  expect((control as string).length).toBeGreaterThan(30_000);
  expect(grouped).toEqual(control);
});

// WebKit closes the second group with a stray </p>, which paste drops (clipboard-html.ts parsedBody).
clipboardTest("a paste of a copy spanning two groups lands as it does ungrouped", async ({ page }) => {
  const [grouped, control] = await both(page, async () => {
    await caretIn(page, 195, "start");
    await press(page, "Shift+ArrowDown", 10);
    await page.keyboard.press("ControlOrMeta+C");
    await caretIn(page, N - 1);
    await page.keyboard.press("ControlOrMeta+V");
    return texts(page);
  });
  expect((control as string[]).length).toBeGreaterThan(N + 5);
  expect(grouped).toEqual(control);
});

// What a paste of that copy is handed: the browser's own serialization of the selection, read off
// the paste event before the editor's handler. It carries the group elements around the blocks, so
// paste (clipboard-html.ts parsedBody) must read a group as its children, never as a block;
// mount.paste-views.test.ts holds that rule with a view that claims a plain div.
clipboardTest("a copy spanning two groups hands paste the group elements around the blocks", async ({ page, browserName }) => {
  await open(page, 100);
  await caretIn(page, 195, "start");
  await press(page, "Shift+ArrowDown", 10);
  await page.keyboard.press("ControlOrMeta+C");
  await caretIn(page, N - 1);
  await page.evaluate(() => {
    window.addEventListener("paste", (e) => { (window as unknown as { __html: string }).__html = e.clipboardData?.getData("text/html") ?? ""; }, { capture: true, once: true });
  });
  await page.keyboard.press("ControlOrMeta+V");
  const groups = await page.evaluate(() => {
    const body = new DOMParser().parseFromString((window as unknown as { __html: string }).__html, "text/html").body;
    return [...body.querySelectorAll("[data-z-group]")].map((g) => [...g.querySelectorAll(":scope > [data-z]")].map((b) => b.textContent));
  });
  // The selection ends at the start of block 205, so the copy holds blocks 195 to 204; Firefox
  // also carries 205's empty start (measured 2026-12-20), and that paste lands as the control's.
  expect(groups).toEqual([
    Array.from({ length: 5 }, (_, k) => `Paragraph ${195 + k}.`),
    [...Array.from({ length: 5 }, (_, k) => `Paragraph ${200 + k}.`), ...(browserName === "firefox" ? [""] : [])],
  ]);
});
