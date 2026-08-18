import { expect, test, type Page } from "@playwright/test";
import {
  openThreadFromComments, startSession, txnNames, typeInto, waitUntilReady, zettel, type Session,
} from "./harness.ts";

const blockHandleFor = (s: Session, needle: string): string => {
  const out = zettel(["read", s.rec, "--handles"], s.home).stdout;
  const line = out.split("\n").find((candidate) => candidate.includes(needle));
  if (!line) throw new Error(`no block contains ${JSON.stringify(needle)}:\n${out}`);
  return line.trim().split(/\s+/)[0]!;
};

const seedWrappingThread = async (page: Page, s: Session): Promise<string> => {
  await page.goto(s.url);
  await waitUntilReady(page);

  // Short equal-width words make the pane's 24rem -> 28rem drag change words-per-line, not
  // merely shave unused whitespace off lines. The gate below still proves the resulting Y move.
  const prelude = Array.from({ length: 240 }, () => "wrap").join(" ");
  await typeInto(page, prelude, 1);
  await page.keyboard.press("Enter");
  await page.keyboard.type("the second paragraph carries the docked margin anchor", { delay: 5 });
  await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(2);

  const block = blockHandleFor(s, "second paragraph carries");
  const filed = zettel([
    "--agent", s.seat, "comment", s.rec, block,
    "The opening voice asks whether this remains readable.",
  ], s.home);
  expect(filed.status, filed.stderr || filed.stdout).toBe(0);

  // THE HANDLE COMES FROM THE RECORD, NOT THE SCREEN, and that is a change of substance rather
  // than of spelling. It used to be read off the rail card, which was on screen from the moment
  // the thread existed. Its successor -- a row in the pane's Comments root -- is only on screen
  // once somebody OPENS that root, and opening it docks the pane and rewraps the prose. Two of
  // the three callers below measure the document's layout BEFORE the dock opens, so seeding
  // through the roster would have quietly spent the very transition they assert.
  const thread = /thread (\S+)/.exec(filed.stdout)?.[1];
  expect(thread, `no thread handle in: ${filed.stdout}`).toBeTruthy();
  // The pane's Comments button is absent until the document holds a thread, so its arrival is the
  // live confirmation the rail card used to give: the browser has SEEN the comment, not merely
  // the CLI. Without it the openers below would race the SSE delivery.
  await expect(page.locator("[data-pane-button='comments']")).toBeVisible({ timeout: 10_000 });
  return thread!;
};

const activeAnchorTop = (page: Page, thread: string): Promise<number> => page.evaluate((handle) => {
  const rects = [...document.querySelectorAll<HTMLElement>(`[class~="zthread-${handle}"]`)]
    .map((element) => element.getBoundingClientRect())
    .filter((rect) => rect.height > 0);
  return Math.min(...rects.map((rect) => rect.top));
}, thread);

// TOMBSTONE -- `currentCardTop` / `expectCardOnAnchor` STOOD HERE AND ARE GONE.
//
// They asserted that the rail card for a thread sat within 2px of its anchor's measured top, and
// that it stayed there through every relayout the dock caused (open, drag narrower, drag wider).
// That property is not weakened, it is UNCONSTRUCTIBLE: the rail packed cards against measured
// anchor positions (`rail.ts`'s `measureAnchors` + `placeCards`), and the Comments root that
// replaced it is a list -- comments-root.tsx says it outright, "a list has no positions". Nothing
// in the surface reads an anchor's rect any more.
//
// What the four deleted calls were WORTH is kept where they stood, in the fixture assertions
// around them: the prose genuinely rewraps when the dock opens, and genuinely rewraps again when
// the pane is dragged. Those were the preconditions that made a card-on-anchor check meaningful,
// and they are still the preconditions for the caret and geometry gates that follow.

const dragPane = async (page: Page, deltaX: number): Promise<void> => {
  const resize = await page.locator("#pane-resize").boundingBox();
  expect(resize, "the pane exposes a resize handle at this width").not.toBeNull();
  await page.mouse.move(resize!.x + resize!.width / 2, resize!.y + 100);
  await page.mouse.down();
  await page.mouse.move(resize!.x + deltaX, resize!.y + 100, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(120);
};

const dragPaneWider = (page: Page): Promise<void> => dragPane(page, -120);
const dragPaneNarrower = (page: Page): Promise<void> => dragPane(page, 120);

const dragComposer = async (page: Page, deltaY: number): Promise<void> => {
  const resize = await page.locator(".composer-resize").boundingBox();
  expect(resize, "the reply editor exposes its horizontal separator").not.toBeNull();
  await page.mouse.move(resize!.x + resize!.width / 2, resize!.y + resize!.height / 2);
  await page.mouse.down();
  await page.mouse.move(resize!.x + resize!.width / 2, resize!.y + deltaY, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(220);
};

test("the wide Margin docks beside live prose, keeps the reading column clear, and becomes a handset overlay", async ({ page }) => {
  const s = await startSession({ prefix: "docked-margin-e2e-", seat: "agent" });
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const thread = await seedWrappingThread(page, s);
    const beforeOpen = await activeAnchorTop(page, thread);

    await openThreadFromComments(page, thread);
    await expect(page.locator("body")).toHaveClass(/is-dock-open/);
    await expect(page.locator("#pane")).toBeVisible();
    // A `#pane-scrim` assertion stood here and was VACUOUS: no scrim has ever existed in
    // production markup or CSS, so `toHaveCount(0)` could not fail whatever the pane did. The
    // property is real -- the pane is non-modal, it lays no scrim over the document -- and it is
    // honestly pinned at source, where the absence is checkable against the thing that would
    // introduce it: `chrome-layering.test.ts` reads the shipped markup, `pane-shell.test.ts`
    // asserts the shell sets no `role="dialog"`/`aria-modal`. A gate that cannot fail is worse
    // than no gate, because the suite then reads as if it covers this.
    await expect(page.locator("#pane")).not.toHaveAttribute("aria-modal", "true");
    // WHICH THREAD IS OPEN IS SAID IN THE PROSE, and only there. The rail card wore `.is-active`;
    // its successor row carries `aria-current`, but the Comments root is not repainted while a
    // thread frame is on top of it (main.ts's `paintComments` returns at depth), so a row's
    // current-ness is not observable from here -- asserting it would be a locator that matches
    // nothing pretending to be a gate. The anchor's own `zthread-active` is the live signal, and
    // it is the one a reader actually reads.
    await expect(page.locator(`[class~="zthread-${thread}"]`).first()).toHaveClass(/zthread-active/);
    await expect(page.locator("#pane-sticky-header > .pane-excerpt")).toBeVisible();

    const resizeChrome = await page.evaluate(() => {
      const pane = document.getElementById("pane")!.getBoundingClientRect();
      const handle = document.getElementById("pane-resize")!.getBoundingClientRect();
      return {
        paneTop: pane.top,
        handleTop: handle.top,
        handleBottom: handle.bottom,
        viewportBottom: window.innerHeight,
      };
    });
    expect(Math.abs(resizeChrome.handleTop - resizeChrome.paneTop), "resize edge does not begin below the masthead").toBeLessThanOrEqual(1);
    expect(Math.abs(resizeChrome.handleBottom - resizeChrome.viewportBottom), "resize edge does not reach the screen bottom").toBeLessThanOrEqual(1);

    await page.locator(".pane-action").hover();
    await expect(page.locator(".pane-tooltip-root", { has: page.locator(".pane-action") }).getByRole("tooltip")).toBeVisible();
    await page.locator(".pane-locate").click();
    await expect.poll(() => page.evaluate(() =>
      (CSS as unknown as { highlights: { has(name: string): boolean } })
        .highlights.has("passage-arrival"),
    )).toBe(true);
    await page.waitForTimeout(350);

    const wide = await page.evaluate(() => {
      const pane = document.getElementById("pane")!.getBoundingClientRect();
      const measure = document.querySelector(".measure")!.getBoundingClientRect();
      const editor = document.getElementById("editor")!.getBoundingClientRect();
      const root = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      return {
        pane: { left: pane.left, right: pane.right, width: pane.width },
        measure: { left: measure.left, right: measure.right },
        editor: { left: editor.left, right: editor.right },
        root,
        paddingRight: Number.parseFloat(getComputedStyle(document.body).paddingRight),
      };
    });
    expect(wide.pane.width).toBeGreaterThanOrEqual(wide.root * 20 - 1);
    expect(wide.pane.width).toBeLessThanOrEqual(wide.root * 28 + 1);
    expect(Math.abs(wide.paddingRight - wide.pane.width), "page reservation and pane width diverged").toBeLessThan(1);
    expect(wide.measure.right).toBeLessThanOrEqual(wide.pane.left + 1);
    // The two lines that stood here measured `#rail` -- that it sat left of the editor and took
    // less than half the pane's width. There is no third column to measure. The reading column's
    // own clearance (the line above) is what is left of the claim, and the ASSERTION BELOW is the
    // part of the retired pair that had independent value: the dock takes width from the document
    // rather than being painted over it, so real prose must remain to the LEFT of the pane and
    // wide enough to read in.
    expect(wide.editor.right).toBeLessThanOrEqual(wide.pane.left + 1);
    expect(wide.editor.right - wide.editor.left, "the dock left the document no room to read in")
      .toBeGreaterThan(wide.pane.width);

    const afterOpen = await activeAnchorTop(page, thread);
    expect(Math.abs(afterOpen - beforeOpen), "fixture: docking did not rewrap the prelude").toBeGreaterThan(10);

    const layoutSnapshot = (): Promise<{ pane: number; measure: number; prelude: number; anchor: number }> => page.evaluate((handle) => ({
      pane: document.getElementById("pane")!.getBoundingClientRect().width,
      measure: document.querySelector(".measure")!.getBoundingClientRect().width,
      prelude: document.querySelector("#editor p")!.getBoundingClientRect().height,
      anchor: Math.min(...[...document.querySelectorAll<HTMLElement>(`[class~="zthread-${handle}"]`)]
        .map((element) => element.getBoundingClientRect().top)),
    }), thread);
    // Exercise the wider resize range so the fixture crosses a real line boundary.
    await dragPaneNarrower(page);
    const beforeDrag = await layoutSnapshot();
    await dragPaneWider(page);
    const afterDrag = await layoutSnapshot();
    expect(afterDrag.pane - beforeDrag.pane, "fixture: the resize gesture did not widen the pane").toBeGreaterThan(20);
    expect(beforeDrag.measure - afterDrag.measure, "fixture: the document did not yield width to the pane").toBeGreaterThan(20);
    expect(Math.abs(afterDrag.prelude - beforeDrag.prelude), "fixture: the prelude did not gain a line").toBeGreaterThan(5);
    expect(Math.abs(afterDrag.anchor - beforeDrag.anchor), "fixture: pane drag did not move the wrapped anchor").toBeGreaterThan(5);

    // No scrim and no inert document: real input lands beside an open thread and leaves it open.
    await page.locator("#editor").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" live", { delay: 10 });
    await expect(page.locator("#pane")).toBeVisible();
    await expect(page.locator("#editor")).toContainText("live");

    // Add distinct voices and a deliberately wide code line for the typography/screenshot gate.
    const peer = zettel([
      "--agent", "agent/peer", "reply", s.rec, thread,
      "A second voice answers in a separate paragraph.\n\n```ts\nconst deliberatelyWideLine = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';\n```",
    ], s.home);
    expect(peer.status, peer.stderr || peer.stdout).toBe(0);
    const third = zettel(["--agent", s.seat, "reply", s.rec, thread, "The first voice returns with a short conclusion."], s.home);
    expect(third.status, third.stderr || third.stdout).toBe(0);
    await expect(page.locator(".turn")).toHaveCount(3, { timeout: 10_000 });

    const type = await page.evaluate(() => {
      const replies = document.querySelector(".pane-replies")!.getBoundingClientRect();
      const probe = document.createElement("span");
      probe.style.cssText = "position:absolute;visibility:hidden;width:42ch;font:inherit";
      document.getElementById("pane")!.append(probe);
      const cap = probe.getBoundingClientRect().width;
      probe.remove();
      const pre = document.querySelector<HTMLElement>(".turn-bodies pre")!;
      return {
        replies: replies.width,
        cap,
        codeScrolls: pre.scrollWidth > pre.clientWidth,
        bylines: document.querySelectorAll(".turn-byline").length,
      };
    });
    expect(type.replies).toBeLessThanOrEqual(type.cap + 1);
    expect(type.codeScrolls).toBe(true);
    expect(type.bylines).toBe(3);

    // The pane owns the scroll container. Pin the header against that real container at a
    // deliberately short height, then scroll through replies and the static composer sibling:
    // a sticky node nested inside `#pane-body` would be bounded by that shorter parent and leave
    // with it, while this header must remain available through the entire Margin.
    const shortPane = await page.addStyleTag({ content: "#pane { bottom: auto !important; height: 16rem !important; }" });
    const sticky = await page.evaluate(() => {
      const pane = document.getElementById("pane")!;
      const head = document.getElementById("pane-sticky-header")!;
      pane.scrollTop = pane.scrollHeight;
      const paneTop = pane.getBoundingClientRect().top;
      const headTop = head.getBoundingClientRect().top;
      return {
        position: getComputedStyle(head).position,
        scrollTop: pane.scrollTop,
        topDelta: headTop - paneTop,
      };
    });
    expect(sticky.position).toBe("sticky");
    expect(sticky.scrollTop, "fixture: the shortened Margin did not overflow").toBeGreaterThan(0);
    expect(Math.abs(sticky.topDelta), "the Margin header scrolled away from the pane top").toBeLessThanOrEqual(1);
    await expect(page.locator("#pane-sticky-header")).toHaveClass(/is-collapsed/);
    await shortPane.evaluate((element) => element.remove());
    await page.locator("#pane").evaluate((pane) => { pane.scrollTop = 0; });
    await expect(page.locator("#pane-sticky-header")).not.toHaveClass(/is-collapsed/);

    // The highlight LEAVES on its own. It enters, lingers long enough to identify the passage a
    // reader was sent to, and exits through a short pigment fade (~2.6s all told). These lines
    // used to pin the opposite — "the chosen
    // marker does not fade" — and they were not wrong when written (c9a7fa2, 15:25) : the plan
    // said so. An hour later, on a branch that merged alongside this one, fe9ab3a amended the
    // plan's own sentence to the fade and shipped the unit gate for it. Two true statements, a
    // semantic merge conflict, and this assertion is the loser. The screenshot below wants the
    // settled reading hierarchy either way, which is what the line before c9a7fa2 waited for.
    //
    // Not vacuous: the `.pane-locate` click above already proved this arrival DREW a highlight, so
    // the only way to reach zero here is the exit that fe9ab3a installed.
    await expect.poll(() => page.evaluate(() =>
      (CSS as unknown as { highlights: { has(name: string): boolean } })
        .highlights.has("passage-arrival"),
    ), { timeout: 10_000 }).toBe(false);
    await test.info().attach("docked-margin-wide", {
      body: await page.screenshot(), contentType: "image/png",
    });
    const grayscale = await page.addStyleTag({ content: "html { filter: grayscale(1) !important; }" });
    await test.info().attach("docked-margin-grayscale", {
      body: await page.screenshot(), contentType: "image/png",
    });
    await grayscale.evaluate((element) => element.remove());

    // LEAVING A THREAD IS A POP, NOT A CLOSE, and there is now exactly ONE control that does it.
    // `.pane-close` was the thread's own close, drawn by a header the thread drew for itself
    // beside the stack's -- two closes on one surface, doing different things, one of them
    // labelled for the frame and one for the pane. The thread's header is gone; `back` is how you
    // leave a frame, and it lands on the list it came from rather than shutting the roster the
    // reader is working through.
    await expect(page.locator(".pane-close"), "the thread must draw no close of its own")
      .toHaveCount(0);
    await page.locator(".pane-stack-back").click();
    await expect(page.locator("#pane-stack-header .pane-stack-title")).toHaveText("Threads");
    await expect(page.locator("body")).toHaveClass(/is-dock-open/);

    // ...and the stack's own close is what dismisses it, from any depth.
    await page.locator(".pane-stack-close").click();
    await expect(page.locator("body")).not.toHaveClass(/is-dock-open/);
    // The pane renders itself empty BEFORE the shell is told it closed, so the Close button the
    // reader just pressed is already detached and focus has already fallen to <body> by then. A
    // shell that reads `document.activeElement` at that moment concludes focus was never inside
    // and restores nothing -- the next Tab restarts from the top of the page.
    const restored = await page.evaluate(() => {
      const active = document.activeElement;
      return {
        onBody: active === document.body || active === null,
        id: active instanceof HTMLElement ? active.id : null,
      };
    });
    expect(restored.onBody, "closing the Margin stranded focus on <body>").toBe(false);
    // THE CARET GOES BACK TO THE RECORD, not to the entry that opened the thread. It used to be
    // handed to the rail card, which was a control OUTSIDE the pane and survived its dismissal.
    // The Comments row is inside the surface that just shut, so returning focus there would put
    // the caret on something aria-hidden; main.ts's `restoreFocus` names `#editor` for exactly
    // that reason. Still the same gate against the same defect -- a shell that reads
    // `document.activeElement` too late restores NOTHING, and this reads `null` rather than a
    // different destination.
    expect(restored.id, "closing the Margin did not return focus to the document").toBe("editor");
    await page.waitForTimeout(120);
    const afterClose = await activeAnchorTop(page, thread);
    expect(Math.abs(afterClose - afterDrag.anchor), "closing did not expand the document again").toBeGreaterThan(10);

    await openThreadFromComments(page, thread);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(350);
    const narrow = await page.evaluate(() => {
      const pane = document.getElementById("pane")!.getBoundingClientRect();
      const handle = getComputedStyle(document.getElementById("pane-resize")!);
      return {
        pane: { left: pane.left, width: pane.width },
        paddingRight: Number.parseFloat(getComputedStyle(document.body).paddingRight),
        handle: handle.display,
        viewport: window.innerWidth,
      };
    });
    expect(narrow.pane.left).toBeCloseTo(0, 0);
    expect(narrow.pane.width).toBeCloseTo(narrow.viewport, 0);
    expect(narrow.paddingRight).toBe(0);
    expect(narrow.handle).toBe("none");
    await test.info().attach("docked-margin-handset", {
      body: await page.screenshot(), contentType: "image/png",
    });
  } finally {
    await s.stop();
  }
});

test("the reply editor stays pinned, expands on focus, resizes within bounds, and gently reveals an offscreen caret", async ({ page }) => {
  const s = await startSession({ prefix: "docked-composer-e2e-", seat: "agent" });
  try {
    await page.setViewportSize({ width: 1200, height: 640 });
    const thread = await seedWrappingThread(page, s);
    for (let i = 0; i < 11; i++) {
      const reply = zettel([
        "--agent", `agent/reader-${i}`, "reply", s.rec, thread,
        `Reply ${i} makes the conversation tall enough to read behind the pinned editor.`,
      ], s.home);
      expect(reply.status, reply.stderr || reply.stdout).toBe(0);
    }

    await openThreadFromComments(page, thread);
    await expect(page.locator(".turn")).toHaveCount(12, { timeout: 10_000 });
    const resting = await page.evaluate(() => {
      const pane = document.getElementById("pane")!;
      const composer = document.getElementById("pane-composer")!;
      const p = pane.getBoundingClientRect();
      const c = composer.getBoundingClientRect();
      return {
        paneBottom: p.bottom,
        composerBottom: c.bottom,
        height: c.height,
        root: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
        overflows: pane.scrollHeight > pane.clientHeight,
      };
    });
    expect(resting.overflows, "fixture: the Margin must have something to scroll behind the footer").toBe(true);
    expect(Math.abs(resting.composerBottom - resting.paneBottom), "the resting composer left the screen bottom").toBeLessThanOrEqual(1);
    expect(resting.height).toBeLessThan(resting.root * 6);
    await expect(page.locator(".composer-send")).toBeHidden();
    expect(await page.locator(".composer-input").evaluate((host) =>
      getComputedStyle(host, "::before").content,
    )).toContain("Write a reply");

    for (const edge of [0, 1]) {
      const pinned = await page.evaluate((atEnd) => {
        const pane = document.getElementById("pane")!;
        pane.scrollTop = atEnd ? pane.scrollHeight : 0;
        const p = pane.getBoundingClientRect();
        const c = document.getElementById("pane-composer")!.getBoundingClientRect();
        return { delta: c.bottom - p.bottom, scrollTop: pane.scrollTop };
      }, edge);
      if (edge === 1) expect(pinned.scrollTop).toBeGreaterThan(0);
      expect(Math.abs(pinned.delta), `composer is not pinned at scroll edge ${edge}`).toBeLessThanOrEqual(2.5);
    }

    const input = page.locator(".composer-input");
    await input.click();
    await page.waitForTimeout(220);
    await expect(page.locator(".composer-send")).toBeVisible();
    await expect(page.locator(".composer-send")).toHaveText("Reply ⌘↵");
    const expanded = await page.evaluate(() => {
      const pane = document.getElementById("pane")!.getBoundingClientRect();
      const composer = document.getElementById("pane-composer")!.getBoundingClientRect();
      const root = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      const paneBackground = getComputedStyle(document.getElementById("pane")!).backgroundColor;
      const composerBackground = getComputedStyle(document.getElementById("pane-composer")!, "::before").backgroundColor;
      const inputColor = getComputedStyle(document.querySelector<HTMLElement>(".composer-input")!).color;
      return {
        paneHeight: pane.height, height: composer.height, bottom: composer.bottom, paneBottom: pane.bottom, root,
        paneBackground, composerBackground, inputColor,
      };
    });
    expect(expanded.height).toBeGreaterThanOrEqual(expanded.root * 8 - 2);
    expect(Math.abs(expanded.bottom - expanded.paneBottom)).toBeLessThanOrEqual(1);
    expect(expanded.composerBackground, "focus should lift the reply surface off the Margin paper")
      .not.toBe(expanded.paneBackground);
    expect(expanded.inputColor).toBe("rgb(14, 12, 9)");

    for (let i = 0; i < 6; i++) {
      await page.keyboard.type(`growing line ${i}`, { delay: 2 });
      await page.keyboard.press("Enter");
    }
    await expect.poll(async () => (await page.locator("#pane-composer").boundingBox())!.height)
      .toBeGreaterThan(expanded.height + 12);
    const grown = await page.locator("#pane-composer").boundingBox();
    expect(grown!.height).toBeLessThanOrEqual(Math.min(expanded.root * 22, expanded.paneHeight * 0.58) + 2);

    await dragComposer(page, -1000);
    const maximum = await page.evaluate(() => {
      const pane = document.getElementById("pane")!.getBoundingClientRect();
      const composer = document.getElementById("pane-composer")!.getBoundingClientRect();
      const root = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      return { paneHeight: pane.height, height: composer.height, root };
    });
    expect(maximum.height).toBeLessThanOrEqual(Math.min(maximum.root * 22, maximum.paneHeight * 0.58) + 2);

    await dragComposer(page, 1000);
    const minimum = await page.evaluate(() => {
      const composer = document.getElementById("pane-composer")!.getBoundingClientRect();
      const root = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      return { height: composer.height, root };
    });
    expect(minimum.height).toBeGreaterThanOrEqual(minimum.root * 8 - 2);

    await page.locator(".pane-locate").focus();
    await page.waitForTimeout(220);
    const contracted = await page.locator("#pane-composer").boundingBox();
    expect(contracted!.height).toBeLessThan(minimum.root * 6);

    await input.click();
    for (let i = 0; i < 18; i++) {
      await page.keyboard.type(`caret line ${i}`, { delay: 2 });
      await page.keyboard.press("Enter");
    }
    await page.evaluate(() => {
      const host = document.querySelector<HTMLElement>(".composer-input")!;
      const original = host.scrollTo.bind(host);
      const probe = { calls: 0, behaviors: [] as string[] };
      (window as unknown as { __caretScrollProbe: typeof probe }).__caretScrollProbe = probe;
      host.scrollTo = ((options: ScrollToOptions) => {
        probe.calls += 1;
        probe.behaviors.push(options.behavior ?? "auto");
        original(options);
      }) as typeof host.scrollTo;
      host.scrollTop = host.scrollHeight;
      const first = document.createTreeWalker(host, NodeFilter.SHOW_TEXT).nextNode() as Text;
      const range = document.createRange();
      range.setStart(first, 0);
      range.collapse(true);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });

    await expect.poll(() => page.evaluate(() =>
      (window as unknown as { __caretScrollProbe: { calls: number } }).__caretScrollProbe.calls,
    )).toBeGreaterThan(0);
    await expect.poll(() => page.evaluate(() => {
      const host = document.querySelector<HTMLElement>(".composer-input")!;
      const selection = window.getSelection()!;
      const caret = selection.getRangeAt(0).getBoundingClientRect();
      const rect = host.getBoundingClientRect();
      return caret.top >= rect.top + 8 && caret.bottom <= rect.bottom - 8;
    }), { timeout: 3_000 }).toBe(true);

    const corrected = await page.evaluate(() => {
      const probe = (window as unknown as { __caretScrollProbe: { calls: number; behaviors: string[] } }).__caretScrollProbe;
      return { calls: probe.calls, behaviors: probe.behaviors };
    });
    expect(corrected.behaviors[0]).toBe("smooth");
    await page.evaluate(() => {
      for (let i = 0; i < 6; i++) document.dispatchEvent(new Event("selectionchange"));
    });
    await page.waitForTimeout(120);
    expect(await page.evaluate(() =>
      (window as unknown as { __caretScrollProbe: { calls: number } }).__caretScrollProbe.calls,
    ), "an already-visible caret must not retrigger scrolling").toBe(corrected.calls);
  } finally {
    await s.stop();
  }
});

test("composer and in-turn editors survive drag and dock-overlay crossings without losing their active caret", async ({ page }) => {
  const s = await startSession({ prefix: "docked-margin-editors-e2e-", seat: "agent" });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const thread = await seedWrappingThread(page, s);
    await openThreadFromComments(page, thread);

    const composer = page.locator(".composer-input");
    await composer.click();
    await page.keyboard.type("composer draft survives geometry", { delay: 10 });
    await page.evaluate(() => {
      const host = document.querySelector<HTMLElement>(".composer-input")!;
      const text = document.createTreeWalker(host, NodeFilter.SHOW_TEXT).nextNode() as Text;
      const selection = window.getSelection()!;
      (window as unknown as { __dockGate: unknown }).__dockGate = {
        composerHost: host,
        composerText: text,
        composerValue: host.textContent,
        activeNode: selection.anchorNode,
        activeOffset: selection.anchorOffset,
      };
    });

    await dragPaneWider(page);
    const composerAfterDrag = await page.evaluate(() => {
      const gate = (window as unknown as { __dockGate: Record<string, unknown> }).__dockGate;
      const selection = window.getSelection()!;
      return {
        host: document.querySelector(".composer-input") === gate["composerHost"],
        text: (gate["composerText"] as Node).isConnected,
        value: document.querySelector(".composer-input")!.textContent === gate["composerValue"],
        caretNode: selection.anchorNode === gate["activeNode"],
        caretOffset: selection.anchorOffset === gate["activeOffset"],
      };
    });
    for (const [claim, held] of Object.entries(composerAfterDrag)) expect.soft(held, `composer ${claim} after drag`).toBe(true);

    await page.locator("button[aria-label='Edit reply']").first().click();
    const edit = page.locator(".turn-edit-host");
    await expect(edit).toBeVisible();
    await edit.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" amended in place", { delay: 10 });
    await page.evaluate(() => {
      const gate = (window as unknown as { __dockGate: Record<string, unknown> }).__dockGate;
      const host = document.querySelector<HTMLElement>(".turn-edit-host")!;
      const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      let text: Text | null = null;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) text = node as Text;
      const selection = window.getSelection()!;
      gate["editHost"] = host;
      gate["editText"] = text;
      gate["editValue"] = host.textContent;
      gate["activeNode"] = selection.anchorNode;
      gate["activeOffset"] = selection.anchorOffset;
    });

    const assertLiveEditors = async (label: string): Promise<void> => {
      const state = await page.evaluate(() => {
        const gate = (window as unknown as { __dockGate: Record<string, unknown> }).__dockGate;
        const selection = window.getSelection()!;
        return {
          composerHost: document.querySelector(".composer-input") === gate["composerHost"],
          composerText: (gate["composerText"] as Node).isConnected,
          composerValue: document.querySelector(".composer-input")!.textContent === gate["composerValue"],
          editHost: document.querySelector(".turn-edit-host") === gate["editHost"],
          editText: (gate["editText"] as Node).isConnected,
          editValue: document.querySelector(".turn-edit-host")!.textContent === gate["editValue"],
          caretNode: selection.anchorNode === gate["activeNode"],
          caretOffset: selection.anchorOffset === gate["activeOffset"],
        };
      });
      for (const [claim, held] of Object.entries(state)) expect.soft(held, `${claim} ${label}`).toBe(true);
    };

    // 640px, not 1000px. THE OVERLAY MOVED, and this fixture had to move with it: the
    // reservation used to stop at a 72rem BREAKPOINT, so 1000px was an overlay. It is arithmetic
    // now -- reserve while the measure keeps `--measure-floor`, overlay below that -- which is
    // the fix for the band this very file's neighbour recorded a buried-index bug in. 1000px is
    // squarely docked today; an overlay needs a window too narrow to re-centre into.
    await page.setViewportSize({ width: 640, height: 900 });
    await page.waitForTimeout(120);
    await assertLiveEditors("after dock to overlay");
    // TOMBSTONE -- "the open Margin must not cover the thread index" RETIRED HERE.
    //
    // 1000px sits in the band between the rail's old left-gutter breakpoint (900px) and the dock's
    // (72rem = 1152px, because a media-query `rem` is the initial font size, not the fluid `html`
    // rule). The rail kept its right-gutter position in that band -- exactly where the overlaying
    // pane lands -- so the index the reader opened the thread from was buried under a surface that
    // renders no scrim. The defect required two surfaces; there is one now. The index is a root of
    // the very pane that used to cover it, so "the pane may cover the prose, it may not cover the
    // index" is a sentence with no second subject left. Nothing replaces it, and nothing should:
    // a gate re-aimed at `#pane` against itself would assert `paneLeft <= paneLeft`.
    //
    // The band ITSELF is still exercised -- that is what the two `assertLiveEditors` calls either
    // side of this are for, and they are the reason this viewport step stays.
    const band = await page.evaluate(() => {
      const pane = document.getElementById("pane")!.getBoundingClientRect();
      const measure = document.querySelector(".measure")!.getBoundingClientRect();
      return {
        paneLeft: pane.left,
        measureRight: measure.right,
        paddingRight: Number.parseFloat(getComputedStyle(document.body).paddingRight),
      };
    });
    // ...and the crossing genuinely HAPPENED, which is what makes "after dock to overlay" above a
    // label rather than a wish. Below the width where a reserved measure would still be readable,
    // the reservation stops, so the pane takes no page width and lies OVER the reading column
    // instead of beside it -- the exact opposite of the docked geometry this same test asserts at
    // 1440px (`wide.measure.right <= wide.pane.left`). A viewport change that never actually left
    // the docked layout reddens both of these.
    expect(band.paddingRight, "fixture: an overlaying pane reserves no page width").toBe(0);
    expect(band.measureRight, "fixture: at this width the pane must overlay the reading column")
      .toBeGreaterThan(band.paneLeft);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(120);
    await assertLiveEditors("after overlay to dock");

    await dragPaneWider(page);
    await assertLiveEditors("after dock drag");
  } finally {
    await s.stop();
  }
});
