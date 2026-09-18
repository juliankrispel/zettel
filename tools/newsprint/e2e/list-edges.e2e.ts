import { test, expect, type Page } from "@playwright/test";
import { startSession, waitUntilReady, zettel, type Session } from "./harness.ts";

// LIST EDGE CASES (2026-09-18). Each scene is a defect a 63+42-scenario sweep of the zoom page found
// in BOTH engines (or, where named, one), driven here through the real keyboard and a real
// clipboard: the payload is copied with Cmd+C from a scratch element outside the editor, so the
// engine writes its own clipboard flavours exactly as a copy from another app would. Runs under
// `newsprint` (Chromium) and `newsprint-webkit`: the app is WKWebView, and two of these defects
// were engine-specific.

const outline = (page: Page): Promise<string[]> => page.locator("#editor").evaluate((root) => {
  const lines: string[] = [];
  const own = (el: Element): string => [...el.childNodes]
    .filter((n) => n.nodeType === Node.TEXT_NODE || (n instanceof HTMLElement && !/^(UL|OL|INPUT)$/.test(n.tagName)))
    .map((n) => n.textContent ?? "").join("").replace(/​|﻿/g, "");
  const walk = (el: Element, depth: number): void => {
    for (const child of el.children) {
      if (child.tagName === "UL" || child.tagName === "OL") { walk(child, depth); continue; }
      if (child.tagName === "LI") {
        const state = child.getAttribute("data-z-checked");
        const box = state === null ? "" : state === "true" ? "[x] " : "[ ] ";
        lines.push(`${"  ".repeat(depth)}${child.parentElement!.tagName === "OL" ? "1." : "-"} ${box}${own(child)}`);
        for (const sub of child.children) if (sub.tagName === "UL" || sub.tagName === "OL") walk(sub, depth + 1);
        continue;
      }
      if (child.tagName === "P") lines.push(`${"  ".repeat(depth)}${own(child)}`);
    }
  };
  walk(root, 0);
  return lines.filter((line, i) => !(i === 0 && line === "")); // the record's own empty first paragraph
});

const caret = (page: Page, word: string, at: "start" | "end", focusWord?: string) => page.evaluate(({ word, at, focusWord }) => {
  const root = document.querySelector("#editor") as HTMLElement;
  const find = (w: string): Text => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent === w) return n as Text;
    throw new Error(`no text ${w}`);
  };
  root.focus();
  const a = find(word);
  const r = document.createRange();
  r.setStart(a, at === "start" ? 0 : word.length);
  if (focusWord) { const f = find(focusWord); r.setEnd(f, focusWord.length); } else r.collapse(true);
  getSelection()!.removeAllRanges();
  getSelection()!.addRange(r);
}, { word, at, focusWord });

const pasteHtml = async (page: Page, html: string): Promise<void> => {
  await page.evaluate((html) => {
    (window as unknown as { __saved: Range }).__saved = getSelection()!.getRangeAt(0).cloneRange();
    const src = document.createElement("div");
    src.id = "__pastesrc";
    src.contentEditable = "true";
    src.innerHTML = html;
    src.style.cssText = "position:fixed;left:0;bottom:0;opacity:0.01";
    document.body.append(src);
    src.focus();
    const r = document.createRange(); r.selectNodeContents(src);
    getSelection()!.removeAllRanges(); getSelection()!.addRange(r);
  }, html);
  await page.keyboard.press("ControlOrMeta+c");
  await page.evaluate(() => {
    document.getElementById("__pastesrc")!.remove();
    (document.querySelector("#editor") as HTMLElement).focus();
    getSelection()!.removeAllRanges();
    getSelection()!.addRange((window as unknown as { __saved: Range }).__saved);
  });
  await page.keyboard.press("ControlOrMeta+v");
};

const withRecord = async (page: Page, seed: string, body: (s: Session) => Promise<void>): Promise<void> => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {});
  const s = await startSession({ prefix: "list-edges-", seat: "agent" });
  try {
    expect(zettel(["--agent", s.seat, "append", s.rec, seed], s.home).status).toBe(0);
    await page.goto(`${s.origin}/r/zoom/?as=${encodeURIComponent(s.seat)}`);
    await waitUntilReady(page);
    await body(s);
    // The record, not only the page: what was shown is what was saved. Typing publishes on a
    // schedule, so wait until the RECORD holds every word the page shows before reloading --
    // a reload that outruns the save would test the scheduler, not the list.
    const shown = await outline(page);
    const words = shown.map((line) => line.replace(/^\s*(?:-|1\.) (?:\[[ x]\] )?/, "")).filter((w) => w.length > 0);
    await expect.poll(() => { const read = zettel(["read", s.rec], s.home).stdout; return words.filter((w) => !read.includes(w)); }, { timeout: 15_000 }).toEqual([]);
    await page.reload();
    await waitUntilReady(page);
    await expect.poll(() => outline(page)).toEqual(shown);
  } finally {
    await s.stop();
  }
};

const LIST = "- apple\n- banana\n- cherry";

test("a Google Docs list keeps its words, and its nested item", async ({ page }) => {
  await withRecord(page, "Intro words here", async () => {
    await caret(page, "Intro words here", "end");
    await page.keyboard.press("Enter");
    await pasteHtml(page, '<b id="docs-internal-guid-x" style="font-weight:normal"><ul><li><p><span>red</span></p></li><ul><li><p><span>rose</span></p></li></ul><li><p><span>green</span></p></li></ul></b>');
    await expect.poll(() => outline(page)).toEqual(["Intro words here", "- red", "  - rose", "- green"]);
  });
});

test("a rich list pasted mid-list lands at the caret, not after the whole list", async ({ page }) => {
  await withRecord(page, LIST, async () => {
    await caret(page, "banana", "end");
    await pasteHtml(page, "<ul><li>red</li><li>green</li></ul>");
    await expect.poll(() => outline(page)).toEqual(["- apple", "- bananared", "- green", "- cherry"]);
  });
});

test("Enter on an empty middle item splits the list around a paragraph", async ({ page }) => {
  await withRecord(page, LIST, async () => {
    await caret(page, "apple", "end");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("mid");
    await expect.poll(() => outline(page)).toEqual(["- apple", "mid", "- banana", "- cherry"]);
  });
});

test("Enter on an empty nested item moves it out one level, in place", async ({ page }) => {
  await withRecord(page, "- apple\n- banana\n  - berry\n  - bramble\n- cherry", async () => {
    await caret(page, "berry", "end");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("out");
    await expect.poll(() => outline(page)).toEqual(["- apple", "- banana", "  - berry", "- out", "  - bramble", "- cherry"]);
  });
});

test("Enter on an empty todo in the middle leaves the todo list (Chromium reported it as a line break)", async ({ page }) => {
  await withRecord(page, "- [ ] apple\n- [x] banana\n- [ ] cherry", async () => {
    await caret(page, "apple", "end");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("mid");
    await expect.poll(() => outline(page)).toEqual(["- [ ] apple", "mid", "- [x] banana", "- [ ] cherry"]);
  });
});

test("lines pasted into a todo become unchecked todos", async ({ page }) => {
  await withRecord(page, "- [ ] apple\n- [x] banana", async () => {
    await caret(page, "apple", "end");
    await pasteHtml(page, "one<br>two");
    await expect.poll(() => outline(page)).toEqual(["- [ ] appleone", "- [ ] two", "- [x] banana"]);
  });
});

test("copied todos keep their check marks (Chromium dropped the HTML from the paste)", async ({ page }) => {
  await withRecord(page, "- [ ] apple\n- [x] banana\n- [ ] cherry", async () => {
    await caret(page, "apple", "start", "banana");
    await page.keyboard.press("ControlOrMeta+c");
    await caret(page, "cherry", "end");
    await page.keyboard.press("Enter");
    await page.keyboard.press("ControlOrMeta+v");
    await expect.poll(() => outline(page)).toEqual(["- [ ] apple", "- [x] banana", "- [ ] cherry", "- [ ] apple", "- [x] banana"]);
  });
});
