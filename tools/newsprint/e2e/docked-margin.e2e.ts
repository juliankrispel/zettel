import { expect, test, type Page } from "@playwright/test";
import { startSession, txnNames, typeInto, waitUntilReady, zettel, type Session } from "./harness.ts";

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

  const card = page.locator("#rail > .rail-card").first();
  await expect(card).toBeVisible({ timeout: 10_000 });
  const thread = await card.getAttribute("data-thread");
  expect(thread).toBeTruthy();
  return thread!;
};

const activeAnchorTop = (page: Page, thread: string): Promise<number> => page.evaluate((handle) => {
  const rects = [...document.querySelectorAll<HTMLElement>(`[class~="zthread-${handle}"]`)]
    .map((element) => element.getBoundingClientRect())
    .filter((rect) => rect.height > 0);
  return Math.min(...rects.map((rect) => rect.top));
}, thread);

const currentCardTop = async (page: Page, thread: string): Promise<number> => {
  const box = await page.locator(`.rail-card[data-thread="${thread}"]`).boundingBox();
  if (!box) throw new Error("active rail card has no rendered box");
  return box.y;
};

const expectCardOnAnchor = async (page: Page, thread: string): Promise<void> => {
  const [anchor, card] = await Promise.all([activeAnchorTop(page, thread), currentCardTop(page, thread)]);
  expect(Math.abs(card - anchor), `rail card ${card}px vs live anchor ${anchor}px`).toBeLessThanOrEqual(2);
};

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

test("the wide Margin docks beside live prose, remeasures its rail, and becomes a handset overlay", async ({ page }) => {
  const s = await startSession({ prefix: "docked-margin-e2e-", seat: "agent" });
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const thread = await seedWrappingThread(page, s);
    const beforeOpen = await activeAnchorTop(page, thread);

    await page.locator(`.rail-card[data-thread="${thread}"]`).click();
    await expect(page.locator("body")).toHaveClass(/is-dock-open/);
    await expect(page.locator("#pane")).toBeVisible();
    await expect(page.locator("#pane-scrim")).toHaveCount(0);
    await expect(page.locator(`.rail-card[data-thread="${thread}"]`)).toHaveClass(/is-active/);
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
    await expect(page.locator("[data-passage-marker-line]").first()).toBeVisible();
    await page.waitForTimeout(350);

    const wide = await page.evaluate(() => {
      const pane = document.getElementById("pane")!.getBoundingClientRect();
      const measure = document.querySelector(".measure")!.getBoundingClientRect();
      const editor = document.getElementById("editor")!.getBoundingClientRect();
      const rail = document.getElementById("rail")!.getBoundingClientRect();
      const root = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      return {
        pane: { left: pane.left, right: pane.right, width: pane.width },
        measure: { left: measure.left, right: measure.right },
        editor: { left: editor.left, right: editor.right },
        rail: { left: rail.left, right: rail.right, width: rail.width },
        root,
        paddingRight: Number.parseFloat(getComputedStyle(document.body).paddingRight),
      };
    });
    expect(wide.pane.width).toBeGreaterThanOrEqual(wide.root * 20 - 1);
    expect(wide.pane.width).toBeLessThanOrEqual(wide.root * 28 + 1);
    expect(Math.abs(wide.paddingRight - wide.pane.width), "page reservation and pane width diverged").toBeLessThan(1);
    expect(wide.measure.right).toBeLessThanOrEqual(wide.pane.left + 1);
    expect(wide.rail.right).toBeLessThanOrEqual(wide.editor.left + 1);
    expect(wide.rail.width).toBeLessThan(wide.pane.width / 2);

    const afterOpen = await activeAnchorTop(page, thread);
    expect(Math.abs(afterOpen - beforeOpen), "fixture: docking did not rewrap the prelude").toBeGreaterThan(10);
    await expectCardOnAnchor(page, thread);

    const layoutSnapshot = (): Promise<{ pane: number; measure: number; prelude: number; anchor: number }> => page.evaluate((handle) => ({
      pane: document.getElementById("pane")!.getBoundingClientRect().width,
      measure: document.querySelector(".measure")!.getBoundingClientRect().width,
      prelude: document.querySelector("#editor p")!.getBoundingClientRect().height,
      anchor: Math.min(...[...document.querySelectorAll<HTMLElement>(`[class~="zthread-${handle}"]`)]
        .map((element) => element.getBoundingClientRect().top)),
    }), thread);
    // Exercise the wider resize range so the fixture crosses a real line boundary.
    await dragPaneNarrower(page);
    await expectCardOnAnchor(page, thread);
    const beforeDrag = await layoutSnapshot();
    await dragPaneWider(page);
    const afterDrag = await layoutSnapshot();
    expect(afterDrag.pane - beforeDrag.pane, "fixture: the resize gesture did not widen the pane").toBeGreaterThan(20);
    expect(beforeDrag.measure - afterDrag.measure, "fixture: the document did not yield width to the pane").toBeGreaterThan(20);
    expect(Math.abs(afterDrag.prelude - beforeDrag.prelude), "fixture: the prelude did not gain a line").toBeGreaterThan(5);
    expect(Math.abs(afterDrag.anchor - beforeDrag.anchor), "fixture: pane drag did not move the wrapped anchor").toBeGreaterThan(5);
    await expectCardOnAnchor(page, thread);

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

    // The marker LEAVES on its own. It enters, lingers long enough to identify the passage a
    // reader was sent to, and exits through a short pigment fade (passage-marker.ts's `linger` +
    // `exitDuration`, ~2.5s all told). These three lines used to pin the opposite — "the chosen
    // marker does not fade" — and they were not wrong when written (c9a7fa2, 15:25) : the plan
    // said so. An hour later, on a branch that merged alongside this one, fe9ab3a amended the
    // plan's own sentence to the fade and shipped the unit gate for it. Two true statements, a
    // semantic merge conflict, and this assertion is the loser. The screenshot below wants the
    // settled reading hierarchy either way, which is what the line before c9a7fa2 waited for.
    //
    // Not vacuous: the `.pane-locate` click above already proved this arrival DREW a marker, so
    // the only way to reach zero here is the exit that fe9ab3a installed.
    await expect(page.locator("[data-passage-marker-line]")).toHaveCount(0, { timeout: 10_000 });
    await page.locator(".passage-marker-layer").evaluate((layer) => layer.remove());
    await test.info().attach("docked-margin-wide", {
      body: await page.screenshot(), contentType: "image/png",
    });
    const grayscale = await page.addStyleTag({ content: "html { filter: grayscale(1) !important; }" });
    await test.info().attach("docked-margin-grayscale", {
      body: await page.screenshot(), contentType: "image/png",
    });
    await grayscale.evaluate((element) => element.remove());

    // LEAVING A THREAD IS A POP, NOT A CLOSE. The thread was pushed onto the Comments root, so
    // stepping out of it lands on the list it came from -- shutting the pane here would throw
    // away the roster the reader is working through. The dock stays open, showing the list.
    await page.locator(".pane-close").click();
    await expect(page.locator("#pane-stack-header .pane-stack-title")).toHaveText("Comments");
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
        thread: active instanceof HTMLElement ? active.dataset["thread"] ?? null : null,
      };
    });
    expect(restored.onBody, "closing the Margin stranded focus on <body>").toBe(false);
    expect(restored.thread, "closing the Margin did not return focus to its rail opener").toBe(thread);
    await page.waitForTimeout(120);
    const afterClose = await activeAnchorTop(page, thread);
    expect(Math.abs(afterClose - afterDrag.anchor), "closing did not expand the document again").toBeGreaterThan(10);

    await page.locator(`.rail-card[data-thread="${thread}"]`).click();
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

    await page.locator(`.rail-card[data-thread="${thread}"]`).click();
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
    await page.locator(`.rail-card[data-thread="${thread}"]`).click();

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

    await page.setViewportSize({ width: 1000, height: 900 });
    await page.waitForTimeout(120);
    await assertLiveEditors("after dock to overlay");
    // 1000px sits in the band between the rail's own left-gutter breakpoint (900px) and the
    // dock's (72rem = 1152px, because a media-query `rem` is the initial font size, not the
    // fluid `html` rule). The rail kept its right-gutter position there -- exactly where the
    // overlaying pane lands -- so the index the reader opened the thread from was buried under
    // a surface that renders no scrim, and `restoreFocus` handed the caret to a card nobody
    // could see. Below the dock the pane may cover the prose; it may not cover the index.
    const band = await page.evaluate(() => {
      const rail = document.getElementById("rail")!.getBoundingClientRect();
      const pane = document.getElementById("pane")!.getBoundingClientRect();
      return { railRight: rail.right, railWidth: rail.width, paneLeft: pane.left };
    });
    expect(band.railWidth, "fixture: the rail must be laid out in the overlay band").toBeGreaterThan(0);
    expect(band.railRight, "the open Margin covers the thread index between 901px and the dock")
      .toBeLessThanOrEqual(band.paneLeft + 1);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(120);
    await assertLiveEditors("after overlay to dock");

    await dragPaneWider(page);
    await assertLiveEditors("after dock drag");
  } finally {
    await s.stop();
  }
});
