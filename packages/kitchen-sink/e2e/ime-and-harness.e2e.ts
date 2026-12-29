import { expect, test, type Page } from "@playwright/test";

interface HarnessState {
  readonly html: string;
  readonly mirrorHtml: string;
  readonly inSync: boolean;
  readonly outline: string;
  readonly text: string;
  readonly eventCount: number;
  readonly visualViewportHeight: number;
}

interface RecordedEvent {
  readonly seq: number;
  readonly type: string;
  readonly inputType?: string;
  readonly data?: string | null;
  readonly key?: string;
}

interface MobileHarnessHandle {
  reset(markdown?: string): HarnessState;
  state(): HarnessState;
  trace(): readonly RecordedEvent[];
  clearTrace(): void;
  placeCaret(blockIndex: number, offset: number): void;
}

declare global {
  interface Window {
    __ZETTEL_HARNESS__?: MobileHarnessHandle;
  }
}

// Drives a multi-step CJK IME composition across separate browser tasks so MutationObserver
// checkpoints run between every intermediate DOM state, matching real OS IME timing.
const runImeComposition = async (page: Page, states: readonly string[], finalData: string): Promise<void> => {
  await page.evaluate(() => {
    const host = document.querySelector<HTMLElement>("#editor")!;
    host.focus();
    const p = host.querySelector("p")!;
    const text = p.firstChild!;
    const r = document.createRange();
    r.setStart(text, text.textContent!.length);
    r.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  });
  for (const nextText of states) {
    await page.evaluate((value) => {
      const p = document.querySelector("#editor p")!;
      p.firstChild!.textContent = value;
      p.dispatchEvent(new CompositionEvent("compositionupdate", { data: value, bubbles: true }));
    }, nextText);
  }
  await page.evaluate((data) => {
    const p = document.querySelector("#editor p")!;
    const text = p.firstChild!;
    const r = document.createRange();
    r.setStart(text, text.textContent!.length);
    r.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    p.dispatchEvent(new CompositionEvent("compositionend", { data, bubbles: true }));
  }, finalData);
};

test.describe("Mobile harness, CJK IME composition, and trace recorder", () => {
  test("Japanese Hiragana -> Kanji IME lands cleanly, syncs with headless mirror, and undoes in one step", async ({ page }) => {
    await page.goto("/mobile-harness.html");
    await page.evaluate(() => window.__ZETTEL_HARNESS__!.reset("Hello:"));

    await runImeComposition(page, ["Hello:n", "Hello:に", "Hello:にほん", "Hello:日本"], "日本");

    const after = await page.evaluate(() => window.__ZETTEL_HARNESS__!.state());
    expect(after.html).toBe("<p>Hello:日本</p>");
    expect(after.inSync).toBe(true);

    // Undo button reverses the composed Kanji insert cleanly and keeps the mirror in sync.
    await page.locator('#toolbar button[data-tool="undo"]').click();
    const undone = await page.evaluate(() => window.__ZETTEL_HARNESS__!.state());
    expect(undone.html).toBe("<p>Hello:</p>");
    expect(undone.inSync).toBe(true);
  });

  test("Chinese Pinyin mid-composition backspace and cancel leave document untouched and in sync", async ({ page }) => {
    await page.goto("/mobile-harness.html");
    await page.evaluate(() => window.__ZETTEL_HARNESS__!.reset("Prefix:"));

    // User types "zh", backspaces to "z", then cancels the composition (DOM returns to "Prefix:").
    await runImeComposition(page, ["Prefix:z", "Prefix:zh", "Prefix:z", "Prefix:"], "");

    const after = await page.evaluate(() => window.__ZETTEL_HARNESS__!.state());
    expect(after.html).toBe("<p>Prefix:</p>");
    expect(after.inSync).toBe(true);
  });

  test("Korean Hangul Jamo composition followed by space and Latin typing stays model-authoritative", async ({ page }) => {
    await page.goto("/mobile-harness.html");
    await page.evaluate(() => window.__ZETTEL_HARNESS__!.reset("Hi:"));

    await runImeComposition(page, ["Hi:ㅎ", "Hi:하", "Hi:한", "Hi:한ㄱ", "Hi:한글"], "한글");
    await page.keyboard.type(" ok");

    const after = await page.evaluate(() => window.__ZETTEL_HARNESS__!.state());
    expect(after.html).toBe("<p>Hi:한글 ok</p>");
    expect(after.inSync).toBe(true);

    // Trace recorder captured the full composition + input sequence as replayable JSON.
    const trace = await page.evaluate(() => window.__ZETTEL_HARNESS__!.trace());
    expect(trace.some((e) => e.type === "compositionstart")).toBe(true);
    expect(trace.some((e) => e.type === "compositionupdate")).toBe(true);
    expect(trace.some((e) => e.type === "compositionend")).toBe(true);
    expect(trace.some((e) => e.type === "beforeinput")).toBe(true);
    expect(after.eventCount).toBe(trace.length);
  });
});
