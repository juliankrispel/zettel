import { test, expect, type Page } from "@playwright/test";
import { startSession as start, txnNames, typeInto as typeIntoAt, waitUntilReady, type Session } from "./harness.ts";

// THE COMPOSER'S TOOLBAR LANDS ON ITS SELECTION -- a gate that only a real browser can hold,
// because the defect it guards is a layout fact jsdom does not compute.
//
// The toolbar shell is `position: fixed` and is given VIEWPORT coordinates. A `transform`,
// `filter` or `will-change: transform` on ANY ancestor makes that ancestor the containing block
// for fixed-position descendants, at which point those coordinates are silently reinterpreted
// against the ancestor's box. `#pane` carries both `transform: translate3d(...)` and
// `will-change: transform` for its slide-in, so a shell appended beside the composer's host was
// displaced by exactly `#pane`'s origin: the code set 786.28/209.41 and the box rendered at
// 1532.52/273.41, a difference of 746.2/64.0 against a pane origin of 745.23/64.0.
//
// The placement maths was never wrong. The containing block was. This gate measures the
// rendered box against the selection, so it fails for either cause.
//
// Comments are made through the BROWSER, not the CLI: `zettel comment` is blocked by the
// seat/TTY finding (docs/cli-seat-tty-gate-finding.md), and a gate that dies at its own setup
// line proves nothing.
const startSession = (): Promise<Session> => start({ prefix: "margin-toolbar-e2e-", seat: "agent" });
const typeInto = (page: Page, text: string): Promise<void> => typeIntoAt(page, text, 20);

const openThread = async (page: Page, s: Session): Promise<void> => {
  await page.goto(s.url);
  await waitUntilReady(page);

  const sentence = "Somewhere in this sentence a phrase gets its own thread";
  await typeInto(page, sentence);
  await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);

  const phrase = "gets its own thread";
  const box = await page.evaluate((needle) => {
    const p = [...document.querySelectorAll("#editor p")].find((x) => (x.textContent ?? "").includes(needle))!;
    const t = p.firstChild as Text;
    const from = t.data.indexOf(needle);
    const to = from + needle.length;
    const r1 = document.createRange(); r1.setStart(t, from); r1.setEnd(t, from + 1);
    const r2 = document.createRange(); r2.setStart(t, to - 1); r2.setEnd(t, to);
    const sr = r1.getBoundingClientRect(); const er = r2.getBoundingClientRect();
    return { startX: sr.left, startY: sr.top + sr.height / 2, endX: er.right, endY: er.top + er.height / 2 };
  }, phrase);

  await page.mouse.move(box.startX, box.startY);
  await page.mouse.down();
  await page.mouse.move(box.endX, box.endY, { steps: 8 });
  await page.mouse.up();

  // `button[...]`, not `[...]`: the Tooltip wrapper mirrors the label onto a role="tooltip"
  // span, so the bare attribute selector is ambiguous.
  const commentButton = page.locator("button[aria-label='Comment on selection']");
  await expect(commentButton).toBeVisible({ timeout: 5_000 });
  await commentButton.click();
  await expect(page.locator("#pane")).toBeVisible();
};

test("a new comment pins and focuses an unobstructed reply editor at the bottom", async ({ page }) => {
  const s = await startSession();
  try {
    await page.setViewportSize({ width: 1200, height: 640 });
    await openThread(page, s);

    const input = page.locator(".composer-input");
    await expect(page.locator(".turn")).toHaveCount(0);
    await expect(input).toBeFocused();

    const focused = await page.evaluate(() => {
      const pane = document.getElementById("pane")!.getBoundingClientRect();
      const composer = document.getElementById("pane-composer")!.getBoundingClientRect();
      const host = document.querySelector<HTMLElement>(".composer-input")!;
      const paragraph = host.querySelector("p:only-child")!;
      return {
        bottomGap: Math.abs(pane.bottom - composer.bottom),
        hostPlaceholder: getComputedStyle(host, "::before").content,
        paragraphPlaceholder: getComputedStyle(paragraph, "::before").content,
        selectionInside: host.contains(window.getSelection()?.anchorNode ?? null),
      };
    });
    expect(focused.bottomGap, "an empty thread pulled its composer away from the viewport bottom").toBeLessThanOrEqual(1);
    expect(focused.hostPlaceholder, "the placeholder must leave before the caret arrives").toBe("none");
    expect(focused.paragraphPlaceholder, "generated paragraph content interferes with the caret").toBe("none");
    expect(focused.selectionInside, "focus arrived without a live caret in the reply editor").toBe(true);

    await page.locator(".pane-locate").focus();
    await expect(input).not.toBeFocused();
    const resting = await input.evaluate((host) => ({
      content: getComputedStyle(host, "::before").content,
      position: getComputedStyle(host, "::before").position,
    }));
    expect(resting.content).toContain("Write a reply");
    expect(resting.position, "the placeholder must be out of the editable paragraph's flow").toBe("absolute");
  } finally { await s.stop(); }
});

test("the composer's floating toolbar is placed on its selection in the dock and follows a pane resize", async ({ page }) => {
  const s = await startSession();
  try {
    await openThread(page, s);
    await expect(page.locator("body")).toHaveClass(/is-dock-open/);
    const input = page.locator(".composer-input");
    await input.click();
    await page.keyboard.type("select some of this text", { delay: 15 });

    const drag = await page.evaluate(() => {
      const host = document.querySelector(".composer-input")!;
      const t = document.createTreeWalker(host, NodeFilter.SHOW_TEXT).nextNode() as Text;
      const from = t.data.indexOf("some of this");
      const r1 = document.createRange(); r1.setStart(t, from); r1.setEnd(t, from + 1);
      const r2 = document.createRange(); r2.setStart(t, from + 11); r2.setEnd(t, from + 12);
      const a = r1.getBoundingClientRect(); const b = r2.getBoundingClientRect();
      return { startX: a.left, startY: a.top + a.height / 2, endX: b.right, endY: b.top + b.height / 2 };
    });
    await page.mouse.move(drag.startX, drag.startY);
    await page.mouse.down();
    await page.mouse.move(drag.endX, drag.endY, { steps: 6 });
    await page.mouse.up();

    const g = await page.evaluate(() => {
      const sel = window.getSelection()!;
      const selRect = sel.getRangeAt(0).getBoundingClientRect();
      const open = [...document.querySelectorAll(".floating-toolbar-shell")]
        .find((sh) => sh.querySelector(".floating-toolbar.is-open")) as HTMLElement | undefined;
      if (!open) return null;
      const r = open.getBoundingClientRect();
      return {
        selCentre: selRect.left + selRect.width / 2,
        selTop: selRect.top,
        barCentre: r.left + r.width / 2,
        barBottom: r.bottom,
        // What the code SET vs where the box IS -- these diverging is the containing-block bug.
        setLeft: parseFloat(open.style.left),
        actualLeft: r.left,
        insidePane: document.getElementById("pane")!.contains(open),
      };
    });

    expect(g, "the toolbar never opened for a real selection in the composer").not.toBeNull();
    expect(g!.insidePane, "the shell must not live inside the transformed #pane").toBe(false);
    // The rendered box must sit where the code put it. A containing-block bug shows up here as
    // a difference equal to the ancestor's origin -- 746px, when it happened.
    expect(Math.abs(g!.actualLeft - g!.setLeft),
      "rendered position disagrees with the position set: an ancestor is acting as the containing block").toBeLessThan(1);
    // And that position is ON the selection: centred over it, and above it.
    expect(Math.abs(g!.barCentre - g!.selCentre), "the toolbar is not centred on the selection").toBeLessThan(2);
    expect(g!.barBottom, "the toolbar should sit above the selection").toBeLessThanOrEqual(g!.selTop + 1);

    // Resize the LIVE dock. The composer's selection moves with the pane, so a toolbar left at
    // the old viewport coordinates is visibly wrong even though its original placement maths was
    // correct. It may follow or dismiss; it may never remain stranded.
    const resize = await page.locator("#pane-resize").boundingBox();
    expect(resize, "the docked pane exposes its resize handle").not.toBeNull();
    await page.mouse.move(resize!.x + resize!.width / 2, resize!.y + 80);
    await page.mouse.down();
    await page.mouse.move(resize!.x - 36, resize!.y + 80, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(120);

    const after = await page.evaluate(() => {
      const sel = window.getSelection()!;
      const sr = sel.getRangeAt(0).getBoundingClientRect();
      const open = [...document.querySelectorAll(".floating-toolbar-shell")]
        .find((sh) => sh.querySelector(".floating-toolbar.is-open")) as HTMLElement | undefined;
      if (!open) return { dismissed: true as const, selCentre: sr.left + sr.width / 2 };
      const r = open.getBoundingClientRect();
      return {
        dismissed: false as const,
        selCentre: sr.left + sr.width / 2,
        selTop: sr.top,
        barCentre: r.left + r.width / 2,
        barBottom: r.bottom,
      };
    });

    expect(Math.abs(after.selCentre - g!.selCentre), "fixture: resizing did not move the selected text").toBeGreaterThan(5);
    if (!after.dismissed) {
      expect(Math.abs(after.barCentre - after.selCentre), "toolbar stayed at its pre-resize coordinates").toBeLessThan(3);
      expect(after.barBottom).toBeLessThanOrEqual(after.selTop + 1);
    }
  } finally { await s.stop(); }
});


// THE WIDENED GATE. The first version of this test measured ONE selection at ONE scroll offset
// and generalised -- and shipped a toolbar the owner then found visibly misplaced. Measuring a
// single point is how a gate reports on a case instead of on a property.
//
// The second cause was `onReposition` re-applying `current.anchor`, the rect captured when the
// selection was made. `#pane` is `overflow-y: auto`, so scrolling it moves the text under a
// toolbar re-placed at the old coordinates. This measures AFTER scrolling, at several offsets,
// and requires the toolbar to track the selection or dismiss -- one that does neither is wrong
// twice.
// !! THIS GATE DOES NOT YET DISCRIMINATE -- verified, not assumed: it passes with the fix AND
// with the stale-rect bug reinstated. The fixture scrolls the wrong thing. `.composer-input`
// carries `max-height: 15rem; overflow-y: auto`, so twelve lines scroll the COMPOSER, and the
// pane never moves. Until the fixture displaces what the bug displaces, a green here is worth
// nothing -- see superpowers/audits/2026-08-06-review-instruments.md.
test("the toolbar tracks its selection across pane scrolling, or dismisses", async ({ page }) => {
  const s = await startSession();
  try {
    await openThread(page, s);
    const input = page.locator(".composer-input");
    await input.click();
    // Enough lines that the pane genuinely scrolls.
    for (let i = 0; i < 12; i++) {
      await page.keyboard.type(`line ${i} of the reply being written`, { delay: 5 });
      await page.keyboard.press("Enter");
    }
    await page.keyboard.type("select some of this text", { delay: 10 });

    const drag = await page.evaluate(() => {
      const host = document.querySelector(".composer-input")!;
      const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      let t: Text | null = null;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if ((n as Text).data.includes("some of this")) { t = n as Text; break; }
      }
      if (!t) return null;
      const from = t.data.indexOf("some of this");
      const r1 = document.createRange(); r1.setStart(t, from); r1.setEnd(t, from + 1);
      const r2 = document.createRange(); r2.setStart(t, from + 11); r2.setEnd(t, from + 12);
      const a = r1.getBoundingClientRect(); const b = r2.getBoundingClientRect();
      return { startX: a.left, startY: a.top + a.height / 2, endX: b.right, endY: b.top + b.height / 2 };
    });
    expect(drag, "fixture: could not find the text to select").not.toBeNull();
    await page.mouse.move(drag!.startX, drag!.startY);
    await page.mouse.down();
    await page.mouse.move(drag!.endX, drag!.endY, { steps: 6 });
    await page.mouse.up();

    // Measure at several scroll offsets, INCLUDING mid-selection scrolling of the pane itself.
    for (const dy of [0, 40, 120, -60]) {
      await page.evaluate((delta) => {
        document.getElementById("pane")!.scrollBy(0, delta);
        window.dispatchEvent(new Event("scroll"));
        document.getElementById("pane")!.dispatchEvent(new Event("scroll", { bubbles: false }));
      }, dy);
      await page.waitForTimeout(120);

      const g = await page.evaluate(() => {
        const sel = window.getSelection()!;
        if (sel.rangeCount === 0) return null;
        const sr = sel.getRangeAt(0).getBoundingClientRect();
        const open = [...document.querySelectorAll(".floating-toolbar-shell")]
          .find((sh) => sh.querySelector(".floating-toolbar.is-open")) as HTMLElement | undefined;
        if (!open) return { dismissed: true as const };
        const r = open.getBoundingClientRect();
        return {
          dismissed: false as const,
          dx: Math.abs((r.left + r.width / 2) - (sr.left + sr.width / 2)),
          gap: sr.top - r.bottom,
        };
      });

      // Tracks OR dismisses. Never a toolbar stranded where the selection used to be.
      if (g && !g.dismissed) {
        expect(g.dx, `after scrolling ${dy}px the toolbar is ${Math.round(g.dx)}px off its selection`).toBeLessThan(3);
        expect(g.gap, `after scrolling ${dy}px the toolbar is not adjacent to its selection`).toBeGreaterThan(-40);
      }
    }
  } finally { await s.stop(); }
});
