import { expect, test, type Page } from "@playwright/test";
import { startSession, txnNames, zettel, type Session } from "./harness.ts";

// THE READING PAGE (Z1), IN A REAL BROWSER.
//
// `?view=zoom` is a second shell over the same record: the same `bootShell`, the same editor
// mount, and none of the classic furniture. Everything worth gating here is a fact about a live
// page that no unit test can see -- what actually PAINTS, where a click lands, and what the
// address bar says afterwards.
//
// THE ABSENCES ARE THE SUBJECT. `zoom/index.html` carries seventeen inert hosts purely because
// `bootShell` dereferences them, `#margin` among them -- so "there is no margin here" cannot be
// asserted by absence of the element. It is asserted as geometry: every one of those hosts must
// paint a 0x0 box. That is the assertion "hiding is rendering" would break, and the reason it is
// written as width AND height rather than `toBeHidden()`.

/**
 * Boot is over when the editor is live. `#boot-status` is checked for parity with the classic
 * gates, and it is deliberately weak on this page -- the zoom shell keeps that element inside
 * `#zoom-boot-hosts`, which is `display: none` from the first paint, so it is hidden before the
 * bundle has done anything at all. The contenteditable poll is what actually waits.
 */
const ready = async (page: Page, url: string): Promise<void> => {
  await page.goto(url);
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await expect
    .poll(() => page.locator("#editor").evaluate((el) => el.isContentEditable), { timeout: 15_000 })
    .toBe(true);
};

/**
 * Open the reading page through `?view=zoom`, and wait until the record is really open.
 *
 * The crumb is the readiness signal rather than ceremony: `.zoom-crumb-here` is painted from
 * `onRecordMounted`, so it stays empty for as long as the record routes are unreachable -- which
 * a contenteditable poll alone would not notice.
 */
const zoomReady = async (page: Page, session: Session): Promise<void> => {
  await ready(page, `${session.origin}/r/?view=zoom&as=${session.seat}`);
  await expect(page.locator("#zoom-topbar .zoom-crumb-here")).toHaveText("r", { timeout: 15_000 });
};

/** Seed prose. The receipt's `block=` lines stop at ten, so handles come from `--handles`. */
const append = (session: Session, text: string): number => {
  const run = zettel(["--agent", session.seat, "append", session.rec, text], session.home);
  expect(run.status, `append: ${run.stderr || run.stdout}`).toBe(0);
  const counted = /^appended (\d+) block/.exec(run.stdout);
  expect(counted, `append printed no count: ${run.stdout}`).not.toBeNull();
  return Number(counted![1]);
};

/** The handle of the block whose text is `text`, read the way a person reads one. */
const handleFor = (session: Session, text: string): string => {
  const run = zettel(["read", session.rec, "--handles"], session.home);
  expect(run.status, `read --handles: ${run.stderr || run.stdout}`).toBe(0);
  const line = run.stdout.split("\n").find((row) => row.includes(text));
  expect(line, `no block reading ${JSON.stringify(text)} in:\n${run.stdout}`).toBeDefined();
  return line!.trim().split(/\s+/)[0]!;
};

/** Open a thread on a block, and hand back the thread handle the receipt named. */
const comment = (session: Session, block: string, text: string): string => {
  const run = zettel(["--agent", session.seat, "comment", session.rec, block, text], session.home);
  expect(run.status, `comment: ${run.stderr || run.stdout}`).toBe(0);
  const named = /thread (\S+)/.exec(run.stdout);
  expect(named, `comment printed no thread handle: ${run.stdout}`).not.toBeNull();
  return named![1]!;
};

/** A reply to an existing thread, written as `seat` rather than the session's own. */
const replyAs = (session: Session, seat: string, thread: string, text: string): void => {
  const run = zettel(["--agent", seat, "reply", session.rec, thread, text], session.home);
  expect(run.status, `reply: ${run.stderr || run.stdout}`).toBe(0);
};

/**
 * Drag across `phrase` with a real mouse, the way the composer gates do.
 *
 * The text node is found with a TreeWalker rather than `p.firstChild`: a commented paragraph is
 * wrapped in a `.zthread` span, so the paragraph's first child is an element and the direct read
 * throws on exactly the documents this file seeds.
 */
const selectPhrase = async (page: Page, phrase: string): Promise<void> => {
  const box = await page.evaluate((needle) => {
    const host = document.getElementById("editor")!;
    const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    let text: Text | null = null;
    while (walk.nextNode()) {
      const node = walk.currentNode as Text;
      if (node.data.includes(needle)) { text = node; break; }
    }
    if (text === null) throw new Error(`no text node holds ${JSON.stringify(needle)}`);
    const from = text.data.indexOf(needle);
    const to = from + needle.length;
    const head = document.createRange(); head.setStart(text, from); head.setEnd(text, from + 1);
    const tail = document.createRange(); tail.setStart(text, to - 1); tail.setEnd(text, to);
    const first = head.getBoundingClientRect();
    const last = tail.getBoundingClientRect();
    return {
      startX: first.left, startY: first.top + first.height / 2,
      endX: last.right, endY: last.top + last.height / 2,
    };
  }, phrase);
  await page.mouse.move(box.startX, box.startY);
  await page.mouse.down();
  await page.mouse.move(box.endX, box.endY, { steps: 8 });
  await page.mouse.up();
};

const boxOf = (page: Page, selector: string) =>
  page.locator(selector).evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  });

/**
 * COLLECT UNCAUGHT PAGE ERRORS, AND ASSERT THEM EMPTY AT THE END OF EVERY SCENE.
 *
 * A green scene proved nothing about a stack overflow for two releases: `repaint()` announced
 * itself as a commit, `main.ts`'s `onCommit` called back into the page, and the resulting
 * RangeError escaped a click handler as an uncaught page error no assertion read
 * (zoom/mount.ts:206-228 records it). The conversation's DOM was already painted by then, so every
 * visual assertion in this file passed. Nothing else in this directory listens for one -- there
 * was not a single `pageerror` listener under e2e/ before this slice -- so this is the only
 * instrument that would have seen it.
 */
const quietPage = (page: Page): { assertQuiet(): void } => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  return { assertQuiet: () => expect(errors, "the page must stay quiet").toEqual([]) };
};

/**
 * Click a mark's DOOR -- the 7px filled dot `zoom.css` draws as `#editor .zthread::after`.
 *
 * `locator.click()` CANNOT REACH IT. The door is a pseudo-element, so it is in no DOM and is never
 * an event target of its own; Playwright aims a locator click at the element's centre, which on a
 * `.zthread` span is the mark's own TEXT -- and since the passage-door slice that places a caret
 * and navigates nowhere, which is the whole point. Only a coordinate reaches the ring.
 *
 * THE LAST CLIENT RECT, NOT THE BOUNDING ONE, read exactly the way `marks.ts`'s `doorHit` reads
 * it: `::after` renders at the END of the content, so on a mark broken across lines it lives in
 * the last line fragment. `getBoundingClientRect()` would union the fragments and put the "door"
 * at the right edge of whichever line happened to be widest -- a strip of ordinary prose.
 *
 * `right - 3` is the middle of the 7px dot, not its edge. `doorHit` accepts the half-open band
 * `(right - DOOR_HIT, right]`, so probing the boundary itself would pass under a hit box that had
 * drifted a pixel; the interior is what actually says the door is where the paint is.
 */
const clickDoor = async (page: Page, selector = "#editor .zthread"): Promise<void> => {
  const at = await page.locator(selector).evaluate((el) => {
    const rects = [...el.getClientRects()];
    const last = rects[rects.length - 1]!;
    return { x: last.right - 3, y: (last.top + last.bottom) / 2 };
  });
  await page.mouse.click(at.x, at.y);
};

/** The middle of a mark's own TEXT -- far from the door, which is the last 10px of the last line. */
const clickMarkText = async (page: Page, selector = "#editor .zthread"): Promise<void> => {
  const box = (await page.locator(selector).boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
};

/**
 * Scroll to the bottom and report where the pinned passage sits against the bar's lower edge.
 *
 * THE WINDOW IS SHRUNK WHEN THE PAGE DOES NOT OVERFLOW IT, and that is the honest way round.
 * Pinning is a fact about a page taller than its window. Level 2 with a long thread genuinely
 * overflows 900px; LEVEL 1 LISTING TWO CONVERSATIONS DOES NOT -- it is a header and two rows --
 * so `scrollTo(0, 2000)` there clamps to zero and leaves the header at its natural offset, which
 * is 32px BELOW the bar. A gate that scrolled a page that cannot scroll would read that natural
 * offset as a seam, or pass while measuring nothing at all. So the fixture is made to scroll:
 * `scrolled` is asserted non-zero before the gap is read, which is what makes the measurement
 * mean "the header stayed" rather than "the header never had to move".
 */
const pinnedAfterScroll = async (page: Page): Promise<{
  gap: number; height: number; scrolled: number; content: number; view: number;
}> => {
  // THE CONTENT'S OWN HEIGHT, MEASURED FROM THE FLOW. Two things had to be ruled out to get this
  // number, and each one silently reported the viewport's own height instead:
  //   - `documentElement.scrollHeight` never reports less than the viewport, so a page shorter
  //     than its window reads back exactly the window;
  //   - `#zoom-sidebar` is `position: fixed` and full-height, so it is a body child whose bottom
  //     edge IS the viewport's, whatever the page below it does.
  // Both produced the same useless equality (740px in 740px, measured twice on 2026-09-09) and
  // both would have left this gate scrolling a page that cannot scroll. Only the IN-FLOW children
  // say how tall the page really is.
  const measure = () => page.evaluate(() => {
    const bottoms = [...document.body.querySelectorAll<HTMLElement>(":scope > *")]
      .filter((el) => getComputedStyle(el).position !== "fixed")
      .map((el) => el.getBoundingClientRect().bottom + window.scrollY);
    return {
      content: Math.ceil(Math.max(0, ...bottoms)),
      view: window.innerHeight,
      width: window.innerWidth,
    };
  });
  const room = await measure();
  if (room.content <= room.view + 40) {
    await page.setViewportSize({ width: room.width, height: Math.max(200, room.content - 160) });
  }
  await page.evaluate(() => window.scrollTo(0, 100_000));
  const now = await measure();
  return {
    ...await page.evaluate(() => {
      const bar = document.getElementById("zoom-topbar")!.getBoundingClientRect();
      const head = document.getElementById("zoom-passage")!.getBoundingClientRect();
      return {
        gap: Math.round(head.top - bar.bottom),
        height: head.height,
        scrolled: Math.round(window.scrollY),
      };
    }),
    content: now.content,
    view: now.view,
  };
};

/** `bootShell`'s coupling, host by host. None of these is furniture this page renders. */
const INERT_HOSTS = [
  "#margin", "#record-link-completion", "#passage-link-tools", "#backlinks-foot-host",
  "#go-back", "#seat", "#connection", "#birth-receipt",
] as const;

/** Classic surfaces that do not exist on this page at all — not hidden, not stubbed: absent. */
const ABSENT_SURFACES = [
  "#masthead", "#minimap", "#pane", "#document-region", "#loud-chrome", "#settings",
  ".floating-toolbar",
] as const;

test("?view=zoom lands on the reading page: crumb, marks, and no chrome around them", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-at-rest-", seat: "agent" });
  try {
    await page.setViewportSize({ width: 1200, height: 900 });
    expect(append(session, "First paragraph about the sea.\n\nSecond paragraph about the sky."))
      .toBe(2);
    comment(session, handleFor(session, "First paragraph about the sea."), "Is the sea right?");
    comment(session, handleFor(session, "Second paragraph about the sky."), "And the sky?");

    // Taken AFTER the seeding and BEFORE the browser: this scene only reads, and the equality at
    // the end is what says so. A page that commits on boot would move this list.
    const before = txnNames(session.rec);
    await zoomReady(page, session);

    // The redirect is honoured and the seat rides along; `view` has been consumed.
    const landed = new URL(page.url());
    expect(landed.pathname).toBe("/r/zoom/");
    expect(landed.searchParams.get("as")).toBe(session.seat);
    expect(landed.searchParams.get("view")).toBeNull();

    await expect(page.locator(".zoom-crumb-library")).toHaveText("Library");
    await expect(page.locator("#editor")).toContainText("First paragraph about the sea.");
    await expect(page.locator("#editor .zthread")).toHaveCount(2);

    for (const selector of ABSENT_SURFACES) {
      await expect(page.locator(selector), `${selector} is not on the reading page`).toHaveCount(0);
    }
    for (const selector of INERT_HOSTS) {
      await expect(page.locator(selector), `${selector} exists for bootShell`).toHaveCount(1);
      expect(await boxOf(page, selector), `${selector} must paint nothing`)
        .toEqual({ width: 0, height: 0 });
    }
    await page.screenshot({ path: info.outputPath("zoom-at-rest.png"), fullPage: true });

    expect(txnNames(session.rec)).toEqual(before);
  } finally { await session.stop(); }
});

test("a mark opens its conversation, and Escape returns to the offset it was read from", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-levels-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1200, height: 700 });
    // Enough prose that the page genuinely scrolls; the mark sits deep inside it so the offset
    // restored at the end is a real one rather than zero.
    const paragraphs = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} of the long reading.`);
    expect(append(session, paragraphs.join("\n\n"))).toBe(40);
    const thread = comment(
      session, handleFor(session, "Paragraph 25 of the long reading."), "What does this passage mean?",
    );

    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);

    // Put the mark on screen ourselves, so the click needs no scroll of its own — a Playwright
    // auto-scroll would move the very offset this scene is about to remember.
    const offset = await page.evaluate(() => {
      const mark = document.querySelector("#editor .zthread")!;
      const top = mark.getBoundingClientRect().top + window.scrollY;
      window.scrollTo(0, Math.max(0, Math.round(top - 300)));
      return Math.round(window.scrollY);
    });
    expect(offset, "the seeded document must actually scroll").toBeGreaterThan(0);
    await page.screenshot({ path: info.outputPath("zoom-document-scrolled.png") });

    // THE DOOR, NOT THE MARK'S TEXT (passage-door design §2). This used to be
    // `locator.click()` on the span, and that contract is exactly what this slice retired: a click
    // on the mark's own letters now places a caret and goes nowhere. Only the ring after it opens.
    await clickDoor(page);
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);
    await expect(page.locator("#editor")).toBeHidden();
    await expect(page.locator("#zoom-conversation")).toBeVisible();
    await expect(page.locator("#zoom-conversation .zoom-convo-passage"))
      .toHaveText("Paragraph 25 of the long reading.");
    await expect(page.locator("#zoom-conversation .zoom-turn-body"))
      .toContainText("What does this passage mean?");
    await page.screenshot({ path: info.outputPath("zoom-conversation-level.png") });

    await page.keyboard.press("Escape");
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#?$/);
    await expect(page.locator("#editor")).toBeVisible();
    await expect(page.locator("#zoom-conversation")).toBeHidden();
    await expect(page.locator("#zoom-pending")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBe(offset);
    await page.screenshot({ path: info.outputPath("zoom-back-at-offset.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// FIX C (2026-09-08 owner findings): the classic-shell anchor hovercard was observed painting ON
// TOP of the conversation's first turn when a reader opened a conversation from a mark and left
// the pointer resting on it. At Level 2 the mark is already the door -- clicking it zoomed here --
// so the hovercard (which also offers "Open thread") is duplicate, occluding chrome. Fixed by
// never attaching it on this page (links.ts's `anchorPreview: false`, wired through boot.ts) --
// this asserts the popover element never exists, not merely that it is hidden.
test("no anchor hovercard paints over the conversation, even with the pointer left on the mark", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-no-hovercard-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    expect(append(session, "A paragraph worth discussing, to open as a conversation.")).toBe(1);
    const thread = comment(
      session, handleFor(session, "A paragraph worth discussing, to open as a conversation."), "What about this?",
    );

    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);

    // Hover before clicking -- on the classic shell this is exactly what raises the hovercard.
    // Then click WITHOUT moving the pointer elsewhere first: Playwright's click already puts the
    // pointer at the mark's centre, so the pointer is left resting right where the reader clicked,
    // which is the reproduction reported live.
    await page.locator("#editor .zthread").hover();
    // The DOOR opens the conversation now, and it sits inside the mark's own box, so the pointer
    // is still left resting on the mark -- which is the reproduction. Hovering the mark's centre
    // first is what raises the card on the classic shell.
    await clickDoor(page);
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);
    await expect(page.locator("#zoom-conversation")).toBeVisible();
    // A DIRECT count, not `expect(locator).toHaveCount(0)`: that matcher RETRIES for up to its
    // default timeout, and on the classic shell (anchorPreview left on) the card that IS present
    // here self-hides on its own ~280ms after `#editor` goes `hidden` -- the browser's own hover
    // state desyncing once the anchor is no longer hit-testable. A retrying matcher would simply
    // wait out that unrelated timer and pass whether or not this page ever attached the card at
    // all. A single un-retried count, taken the instant the conversation is visible, is what
    // actually distinguishes "never attached" from "attached, then raced away by a timer".
    expect(await page.locator("[data-popover='anchor-preview']").count()).toBe(0);
    expect(await page.locator(".anchor-preview").count()).toBe(0);
    await page.screenshot({ path: info.outputPath("zoom-no-hovercard.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

test("Ask on a selection mints a conversation and lands on it", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-ask-", seat: "agent" });
  try {
    await page.setViewportSize({ width: 1200, height: 900 });
    expect(append(
      session, "A sentence with a phrase worth asking about.\n\nAnd a second paragraph after it.",
    )).toBe(2);
    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(0);
    await expect(page.locator(".zoom-float")).toBeHidden();

    const before = txnNames(session.rec);
    await selectPhrase(page, "a phrase worth asking about");
    const float = page.locator(".zoom-float");
    await expect(float).toBeVisible();
    await expect(float.locator(".zoom-float-bold, .zoom-float-italic, .zoom-float-link, .zoom-float-ask"))
      .toHaveCount(4);
    await page.screenshot({ path: info.outputPath("zoom-selection-float.png") });

    await page.locator(".zoom-float-ask").click();
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#c\/.+/);
    await expect(page.locator("#editor")).toBeHidden();
    await expect(page.locator("#zoom-conversation")).toBeVisible();
    await expect(page.locator("#zoom-conversation .zoom-convo-passage"))
      .toHaveText("a phrase worth asking about");
    // Ask mints the thread with no reply yet -- the composer that would add one is a later level.
    await expect(page.locator("#zoom-conversation .zoom-turn")).toHaveCount(0);
    await expect.poll(() => txnNames(session.rec).length, { timeout: 10_000 })
      .toBeGreaterThan(before.length);

    // AND THE FLOAT DOES NOT COME BACK. `dispatchRoot` re-renders the editor, which fires
    // `selectionchange` on its own task after the navigation; a selection survives the text being
    // hidden (`hidden` neither collapses it nor clears `isContentEditable`), so the float used to
    // re-show and park in the viewport corner -- where `placeToolbar` clamps a 0x0 rect -- over a
    // page it has nothing to do with. Polled well past the last frame that re-showed it.
    for (const settle of [250, 750, 1500]) {
      await page.waitForTimeout(settle);
      await expect(page.locator(".zoom-float"), `the float came back ${settle}ms after Ask`)
        .toBeHidden();
    }
    await page.screenshot({ path: info.outputPath("zoom-after-ask.png") });

    // The thread the address bar names is the thread the record gained: reload at Level 0 and
    // the new mark is there to be read.
    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);
  } finally { await session.stop(); }
});

test("a conversation with turns from two seats renders both, every turn names its speaker, and Escape returns to the text", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-conversation-turns-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1200, height: 900 });
    const PROSE = "A paragraph worth discussing in the conversation view.";
    expect(append(session, PROSE)).toBe(1);
    const thread = comment(session, handleFor(session, PROSE), "First question about this.");
    // Two replies from two DIFFERENT seats -- "nik", then the comment's own seat again. The
    // second reply sharing its author with the FIRST turn is what makes "every turn names its
    // speaker" a real assertion rather than a trivial one: `nik`'s reply is a fresh speaker (name
    // shown), and session.seat's own return turn must ALSO print its name again (owner finding,
    // 2026-09-08: gating the name on first-appearance-only left a bare disc on every continuation
    // turn -- an empty row on any thread where a speaker returns).
    replyAs(session, "nik", thread, "A different seat replies.");
    replyAs(session, session.seat, thread, "The first speaker comes back.");

    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);

    await clickDoor(page);
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);
    await expect(page.locator("#editor")).toBeHidden();

    const conversation = page.locator("#zoom-conversation");
    await expect(conversation).toBeVisible();
    // "Arrives in Z2." is the placeholder every OTHER unbuilt level still shows (`#zoom-pending`);
    // this level is real now, so neither the element nor its text belongs on this page.
    await expect(page.locator("#zoom-pending")).toHaveCount(0);
    await expect(conversation).not.toContainText("Arrives in Z2.");

    // Both turns, with their own text -- the two replies this scene added.
    await expect(conversation.locator(".zoom-turn")).toHaveCount(3);
    await expect(conversation).toContainText("First question about this.");
    await expect(conversation).toContainText("A different seat replies.");
    await expect(conversation).toContainText("The first speaker comes back.");

    // The first speaker's name (session.seat) prints on its first appearance AND again on its
    // later, third turn -- every turn names its speaker now (owner finding, 2026-09-08).
    await expect(conversation.locator(".zoom-turn-name", { hasText: session.seat })).toHaveCount(2);
    await expect(conversation.locator(".zoom-turn-name", { hasText: "nik" })).toHaveCount(1);

    // A REAL BROWSER GATE ON THE TIME BRIDGE (2026-09-08 known-gap sweep). `times.ts` exists
    // specifically to contain the fact that a reply handle (`counter.base64(agent)`) and the
    // attribution index's key (`agent:counter`) are different strings -- get that lookup wrong
    // and every `.zoom-turn-time` silently reads "time unclaimed" instead of throwing, which
    // looks like missing data rather than a defect. No gate here asserted on that text before;
    // this is a REAL record, served and read over HTTP by a REAL browser, so a live regression
    // in the bridge fails HERE, not just in a unit fixture that hands a Turn its time directly.
    // Three turns, three different consecutive authors (session.seat, nik, session.seat) -- no
    // run longer than one turn, so every turn starts its own run and prints a time (spec §5).
    const times = conversation.locator(".zoom-turn-time");
    await expect(times).toHaveCount(3);
    for (const i of [0, 1, 2]) {
      await expect(times.nth(i)).not.toHaveText(/time unclaimed/i);
      await expect(times.nth(i)).not.toHaveText("");
    }

    // THE COMPOSER IS WIRED (task 3, composer plan). `main.ts` is the only file that hands the
    // open thread's handle down to a composer built one file away, and NO unit test executes
    // `main.ts` -- it is an entry script. This is the only surface on which
    // `page.setComposerThread(level.handle)` can be gated at all. Sending is Task 5's scene; this
    // asserts the wire, both directions.
    await expect(page.locator("#zoom-composer")).toBeVisible();
    await expect(page.locator("#zoom-composer .zoom-composer-input")).toBeVisible();

    await page.screenshot({ path: info.outputPath("zoom-conversation-two-seats.png") });

    await page.keyboard.press("Escape");
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#?$/);
    await expect(page.locator("#editor")).toBeVisible();
    await expect(page.locator("#editor")).toContainText(PROSE);
    await expect(conversation).toBeHidden();
    // The composer's OWN `hidden`, read off the element rather than through `toBeHidden()` --
    // `#zoom-composer` is a child of `#zoom-conversation`, so a `toBeHidden()` here would pass on
    // the ancestor alone and never see `setComposerThread(null)` at all.
    expect(await page.locator("#zoom-composer").evaluate((el) => (el as HTMLElement).hidden))
      .toBe(true);
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// THE COMPOSER, END TO END (Task 5, composer plan). Three facts live only on this surface.
//
// (1) THE ESCAPE HANDSHAKE, WHICH IS THE RISK OF THE WHOLE SLICE. Three parties see Escape on this
// page and they do not share one ordering. Against `main.ts`'s level router -- a BUBBLE listener
// on `document` (main.ts:206) -- the composer's own textarea listener wins by tree position,
// because bubbling runs target-to-root. Against `select.ts`'s selection float it does NOT: that
// listener is on `document` in the CAPTURE phase (select.ts:212), and capture runs root-to-target,
// so `document` sees the key FIRST no matter what the textarea attached. The composer is safe only
// because the float's handler returns early unless the float was genuinely open
// (select.ts:198-199), and the float cannot be open at Level 2, where the editor is hidden. That is
// a BEHAVIOURAL invariant, not a DOM-ordering guarantee. A jsdom unit test cannot gate it -- it
// would only ever agree with whichever ordering the test itself set up, which is exactly how this
// reasoning got written backwards in the plan's first draft. Only a real browser, with all three
// parties live at once over a real record, decides it.
//
// (2) THE OWED LABEL'S REASON, ON THE PAGE. `compose.test.ts` covers `composerOwed`'s positive path
// as a pure function; nothing proved the label ever reaches the DOM. The assertion here is on the
// REASON TEXT rather than on `hidden === false`: dropping `owed.title = state.reason` leaves a
// perfectly visible "waiting on you" beside the field with no reason attached at all, and a
// visibility-only gate passes under that mutation. Measured against it, not assumed.
//
// (3) SEND, AND THE CARET. Enter mints a real reply into a real record over HTTP; and a draft that
// survived a dismissal must come back with its caret at the end -- the half of draft safety that
// an `input.value` assertion cannot see (the same weaker-gate trap Task 2 already hit once).
test("the composer answers the open conversation: the owed label, a sent reply, and the Escape handshake", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-composer-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "A paragraph the composer is going to answer.";
    expect(append(session, PROSE)).toBe(1);
    const thread = comment(session, handleFor(session, PROSE), "First question about this.");
    // The LAST turn names the reading seat. `composerOwed` reads `OwedThread.mentioned`, which is
    // computed against the last live reply ALONE (unanswered.ts:83) -- a mention on an earlier turn
    // would not raise this label. Written as plain `@seat` prose on purpose: that is what a seat
    // typing into any field produces, and `mentionedInText` is the path it takes.
    replyAs(session, "nik", thread, `@${session.seat} what do you make of it?`);

    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);
    await clickDoor(page);
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);

    const body = page.locator("#zoom-convo-body");
    const field = page.locator("#zoom-composer .zoom-composer-input");
    const owed = page.locator("#zoom-composer .zoom-composer-owed");
    await expect(page.locator("#zoom-composer")).toBeVisible();
    await expect(field).toBeVisible();
    await expect(body.locator(".zoom-turn")).toHaveCount(2);

    // THE OWED LABEL, WITH ITS REASON -- the speaker's display form, the relationship, and a
    // claimed time read out of the transaction envelopes. The time alternative is pinned rather
    // than left open (`\S+` would swallow it): "time unclaimed" is precisely the silent reading
    // `times.ts` exists to prevent, and a loose pattern would accept it as a reason.
    await expect(owed).toBeVisible();
    await expect(owed).toHaveText("● waiting on you");
    await expect(owed).toHaveAttribute("title", /^nik named you (just now|\d+m ago)$/);
    await expect(owed).toHaveAttribute("aria-label", /^nik named you (just now|\d+m ago)$/);
    await page.screenshot({ path: info.outputPath("zoom-composer-owed.png") });

    // SEND. Enter, no button, no Shift+Enter newline -- the field is one row.
    const before = txnNames(session.rec);
    const REPLY = "It reads well enough to me.";
    await field.fill(REPLY);
    await field.press("Enter");

    await expect(body.locator(".zoom-turn")).toHaveCount(3);
    await expect(body.locator(".zoom-turn").nth(2)).toContainText(REPLY);
    await expect(field).toHaveValue("");
    // The reply reached the RECORD, not only the DOM. A turn painted locally with no transaction
    // behind it is exactly what a broken `dispatchRoot` would look like from this side of the wire.
    await expect.poll(() => txnNames(session.rec).length, { timeout: 10_000 })
      .toBeGreaterThan(before.length);
    // And the label is gone: this seat holds the last turn now, and it names nobody.
    await expect(owed).toBeHidden();
    await page.screenshot({ path: info.outputPath("zoom-composer-sent.png") });

    // THE ESCAPE HANDSHAKE. A draft in the field, focused.
    const DRAFT = "An unsent draft that Escape must not discard.";
    await field.fill(DRAFT);
    await expect(field).toBeFocused();

    // FIRST ESCAPE: the field lets go, and the level does not move.
    await page.keyboard.press("Escape");
    await expect(field).not.toBeFocused();
    // Settled, THEN read un-retried. A level climb that was going to happen has had its chance by
    // now, and a retrying matcher pointed at a negative would simply wait out the very transition
    // it claims did not occur.
    await page.waitForTimeout(300);
    expect(new URL(page.url()).hash, "the first Escape must not climb a level").toBe(`#c/${thread}`);
    expect(await page.locator("#editor").evaluate((el) => (el as HTMLElement).hidden)).toBe(true);
    expect(await page.locator("#zoom-conversation").evaluate((el) => (el as HTMLElement).hidden))
      .toBe(false);
    // `#zoom-passage`, not `body` (= `#zoom-convo-body`): the passage moved into a permanent
    // sibling of the turns with the passage-door slice's Task 4, because `renderConversation`
    // replaces the turns host's children on every commit and a pinned header cannot survive that.
    await expect(page.locator("#zoom-passage .zoom-convo-passage")).toHaveText(PROSE);

    // SECOND ESCAPE: the composer is no longer focused, so the router gets it and the level climbs.
    await page.keyboard.press("Escape");
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#?$/);
    await expect(page.locator("#editor")).toBeVisible();
    await expect(page.locator("#editor")).toContainText(PROSE);

    // THE DRAFT COMES BACK, CARET AND ALL -- from page memory, never the record.
    await clickDoor(page);
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);
    await expect(field).toHaveValue(DRAFT);
    expect(
      await field.evaluate((el) => (el as HTMLTextAreaElement).selectionStart),
      "the returning draft's caret sits at the end",
    ).toBe(DRAFT.length);
    // Nothing was written by leaving and returning: the only transaction this scene minted is the
    // one reply above. An unsent draft that touched the record would show up right here.
    expect(txnNames(session.rec).length).toBe(before.length + 1);
    await page.screenshot({ path: info.outputPath("zoom-composer-draft-returned.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

test("at 1440, the sidebar sits open: Documents selected, the record marked, and the frame holds its measure", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-sidebar-wide-", seat: "agent" });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    expect(append(session, "A short paragraph for the wide sidebar scene.")).toBe(1);
    await zoomReady(page, session);

    await expect(page.locator("#zoom-sidebar")).toBeVisible();
    await expect(page.locator(".zoom-sidebar-tab", { hasText: "Documents" }))
      .toHaveAttribute("aria-selected", "true");
    // The open record is marked in its own list -- by weight, not a second row.
    await expect(page.locator('.zoom-doc-row[aria-current="page"]')).toHaveCount(1);

    // The reading column keeps --measure-doc (660px) regardless of the sidebar's own 260px --
    // #zoom-frame's margin-left makes the room, #zoom-page never resizes its own measure.
    await expect.poll(() =>
      page.locator("#editor").evaluate((el) => Math.round(el.getBoundingClientRect().width)))
      .toBe(660);
    await expect.poll(() =>
      page.locator("#zoom-frame").evaluate((el) => getComputedStyle(el).marginLeft))
      .toBe("260px");
    await page.screenshot({ path: info.outputPath("zoom-sidebar-1440-open.png"), fullPage: true });

    // Collapse it, and the frame's own measure must not move -- only the offset does.
    await page.locator("#zoom-nav-toggle").click();
    await expect(page.locator("#zoom-sidebar")).toBeHidden();
    await expect.poll(() =>
      page.locator("#zoom-frame").evaluate((el) => getComputedStyle(el).marginLeft))
      .toBe("0px");
    await expect.poll(() =>
      page.locator("#editor").evaluate((el) => Math.round(el.getBoundingClientRect().width)))
      .toBe(660);
    await page.screenshot({ path: info.outputPath("zoom-sidebar-1440-collapsed.png"), fullPage: true });
  } finally { await session.stop(); }
});

test("at 900, the sidebar starts closed on a first visit, and a stored open choice wins after reload", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-sidebar-narrow-", seat: "agent" });
  try {
    await page.setViewportSize({ width: 900, height: 900 });
    expect(append(session, "A short paragraph for the narrow sidebar scene.")).toBe(1);
    await zoomReady(page, session);
    // No stored choice, and 900 is below NARROW (1100): closed by default.
    await expect(page.locator("#zoom-sidebar")).toBeHidden();
    await page.screenshot({ path: info.outputPath("zoom-sidebar-900-first-visit.png"), fullPage: true });

    await page.evaluate(() => localStorage.setItem("newsprint:sidebar", "open"));
    await page.reload();
    await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
    await expect
      .poll(() => page.locator("#editor").evaluate((el) => el.isContentEditable), { timeout: 15_000 })
      .toBe(true);
    await expect(page.locator("#zoom-topbar .zoom-crumb-here")).toHaveText("r", { timeout: 15_000 });

    // The stored choice beats the narrow default.
    await expect(page.locator("#zoom-sidebar")).toBeVisible();
  } finally { await session.stop(); }
});

test("the theme control in the sidebar foot flips the color scheme, and the choice survives a reload", async ({ page }) => {
  const session = await startSession({ prefix: "zoom-sidebar-theme-", seat: "agent" });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    expect(append(session, "A short paragraph for the theme scene.")).toBe(1);
    await zoomReady(page, session);
    await expect(page.locator("#zoom-sidebar")).toBeVisible();

    const before = await page.evaluate(() => document.documentElement.dataset["colorScheme"]);
    // Adopted into the foot, not recreated: `#theme-control-host` moved wholesale (sidebar.ts:112).
    const toggle = page.locator("#zoom-sidebar [data-theme-toggle]");
    await expect(toggle).toBeVisible();
    // The cycle is system -> light -> dark -> system; at most two clicks are needed to leave
    // whichever resolved shade the page booted into.
    for (let i = 0; i < 3; i++) {
      await toggle.click();
      const now = await page.evaluate(() => document.documentElement.dataset["colorScheme"]);
      if (now !== before) break;
    }
    const after = await page.evaluate(() => document.documentElement.dataset["colorScheme"]);
    expect(after, "clicking the foot's theme control must change the color scheme").not.toBe(before);

    await page.reload();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset["colorScheme"]))
      .toBe(after);
  } finally { await session.stop(); }
});

test("Escape still belongs to the levels, with the sidebar open", async ({ page }) => {
  const session = await startSession({ prefix: "zoom-sidebar-escape-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    expect(append(session, "A paragraph worth commenting on for the sidebar Escape scene.")).toBe(1);
    const thread = comment(
      session,
      handleFor(session, "A paragraph worth commenting on for the sidebar Escape scene."),
      "What does this passage mean?",
    );

    await zoomReady(page, session);
    await expect(page.locator("#zoom-sidebar")).toBeVisible();
    await expect(page.locator("#editor .zthread")).toHaveCount(1);

    await clickDoor(page);
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);
    await expect(page.locator("#zoom-sidebar")).toBeVisible();

    await page.keyboard.press("Escape");
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#?$/);
    // The three surfaces coexist: the float's capture-phase listener, the level router's bubble-
    // phase listener, and the sidebar (which binds none) all live on this page at once -- this is
    // where the Z1 listener-order bug actually lived.
    await expect(page.locator("#zoom-sidebar")).toBeVisible();
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// FOUND IN THE FIELD, 2026-09-08, on the real host: opening the reading page without `?as=<seat>`
// rendered a BLANK reading column and said nothing at all. `bootShell` does say why -- it writes
// "Reading as a seat is how Colophon works…" into `#boot-status` (boot.ts:171-174) -- but this
// page keeps that element inside `#zoom-boot-hosts`, which `zoom.css:15` sets `display: none`, so
// the one sentence a stuck reader needs was rendered invisibly. The classic shell prints the same
// sentence in its own layout and was always fine; this is the zoom page's own regression.
//
// Asserted as VISIBLE TEXT, not as element presence: the whole defect was an element that existed,
// held the right words, and could not be read.
test("a seatless visit says why, instead of rendering a blank page", async ({ page }) => {
  const session = await startSession({ prefix: "zoom-seatless-", seat: "agent" });
  try {
    expect(append(session, "A paragraph nobody can read without a seat.")).toBe(1);
    // No `as=` at all -- the exact URL a reader lands on from the redirect.
    await page.goto(`${session.origin}/r/zoom/`);
    const blocked = page.locator("#zoom-blocked");
    await expect(blocked).toBeVisible({ timeout: 15_000 });
    await expect(blocked).toHaveText(/Reading as a seat is how Colophon works/);
    // And it is genuinely legible, not merely present in the DOM: the defect was a 0x0 box.
    const box = await blocked.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(0);
    expect(box?.height ?? 0).toBeGreaterThan(0);
  } finally { await session.stop(); }
});

test("the classic shell is untouched without ?view=zoom", async ({ page }) => {
  const session = await startSession({ prefix: "zoom-classic-", seat: "agent" });
  try {
    await page.setViewportSize({ width: 1200, height: 900 });
    expect(append(session, "The classic shell still opens this record.")).toBe(1);
    await ready(page, `${session.origin}/r/?as=${session.seat}`);
    expect(new URL(page.url()).pathname).toBe("/r/");

    await expect(page.locator("#masthead")).toBeVisible();
    await expect(page.locator("#margin")).toHaveCount(1);
    const margin = await boxOf(page, "#margin");
    expect(margin.width, "the classic margin is a real surface").toBeGreaterThan(0);

    await expect(page.locator("#zoom-topbar")).toHaveCount(0);
    await expect(page.locator("#zoom-page")).toHaveCount(0);
    await expect(page.locator("#zoom-foot")).toHaveCount(0);
    await expect(page.locator(".zoom-float")).toHaveCount(0);
  } finally { await session.stop(); }
});

// ---------------------------------------------------------------------------------------------
// THE PASSAGE DOOR (design §1-§5). Five scenes, and every one of them is here rather than in a
// unit test because jsdom has no layout: there is no caret to place, no client rect to measure a
// 7px pseudo-element against, and no real listener ordering for Escape to be decided by.
// ---------------------------------------------------------------------------------------------

// THE DEFECT THIS SLICE FIXES (passage-door design §1). Clicking marked text used to zoom, so it
// was the one place in a genuinely contentEditable column where a caret could not be seen --
// nothing prevented the caret, but `opts.go(...)` changed the level in the same tick and paint()
// hid `#editor` before the frame painted.
test("clicking marked text places a caret, and typing lands in the document", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-mark-caret-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "Insulin is a peptide hormone worth discussing.";
    expect(append(session, PROSE)).toBe(1);
    comment(session, handleFor(session, PROSE), "What does this mean?");
    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);

    // The MIDDLE of the mark -- its text, not the ring after it.
    await clickMarkText(page);

    // The level did NOT change, the editor is still showing, and the caret is really inside the
    // mark -- asserted from the live Selection, not from the absence of navigation. "Nothing
    // happened" and "a caret landed" look identical from the address bar.
    expect(new URL(page.url()).hash).toMatch(/^#?$/);
    await expect(page.locator("#editor")).toBeVisible();
    expect(await page.evaluate(() => {
      const sel = window.getSelection();
      const node = sel?.anchorNode ?? null;
      const el = node instanceof Element ? node : node?.parentElement ?? null;
      return sel?.isCollapsed === true && el?.closest(".zthread") !== null && el !== null;
    }), "the caret must be inside the mark").toBe(true);

    // AND TYPING LANDS. This is the assertion a weaker version would miss: a caret that exists but
    // whose keystrokes are swallowed is the same defect wearing a different face, and a Selection
    // check alone passes under it.
    const before = txnNames(session.rec);
    await page.keyboard.type("XYZ");
    await expect.poll(() => page.locator("#editor").innerText(), { timeout: 10_000 })
      .toContain("XYZ");
    // Into the RECORD, not only the DOM.
    await expect.poll(() => txnNames(session.rec).length, { timeout: 10_000 })
      .toBeGreaterThan(before.length);
    await page.screenshot({ path: info.outputPath("zoom-caret-in-mark.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

test("the door after a mark opens its conversation; the mark's own text does not", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-door-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "Insulin is a peptide hormone worth discussing.";
    expect(append(session, PROSE)).toBe(1);
    const thread = comment(session, handleFor(session, PROSE), "What does this mean?");
    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);

    // BOTH HALVES, IN ONE SCENE, because either alone is decorative: a door that opens proves
    // nothing if the text opens too, and text that does not open proves nothing if the door is
    // dead. Settled before it is read -- a negative behind a retrying matcher would simply wait
    // out the very navigation it claims did not happen.
    await clickMarkText(page);
    await page.waitForTimeout(300);
    expect(new URL(page.url()).hash, "the mark's text is text").toMatch(/^#?$/);

    await clickDoor(page);
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);
    await expect(page.locator("#zoom-conversation")).toBeVisible();
    await expect(page.locator("#editor")).toBeHidden();
    await page.screenshot({ path: info.outputPath("zoom-door-opened.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// TWO ASSERTIONS, ONE FOR EACH HALF (design §3, §8), so neither can silently absorb the other.
// This reads the PSEUDO-ELEMENT's computed style -- `getComputedStyle(el, "::after")` -- which is
// the only way to see a door that is in no DOM, and the reason a DOM-only assertion here would be
// decorative.
test("the door is identical owed and not owed, while the underline is not", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-door-owed-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    expect(append(session, "One passage here.\n\nAnother passage there.")).toBe(2);
    comment(session, handleFor(session, "One passage here."), "A question nobody owes.");
    const owedThread = comment(session, handleFor(session, "Another passage there."), "A question.");
    replyAs(session, "nik", owedThread, `@${session.seat} what do you think?`);

    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(2);
    await expect.poll(() => page.locator("#editor .zthread[data-margin-owed]").count()).toBe(1);

    const read = (wantOwed: boolean) => page.evaluate((owed) => {
      const el = [...document.querySelectorAll("#editor .zthread")]
        .find((n) => ((n as HTMLElement).dataset["marginOwed"] !== undefined) === owed)!;
      const door = getComputedStyle(el, "::after");
      const text = getComputedStyle(el);
      return {
        door: [door.content, door.borderTopColor, door.borderTopWidth, door.width, door.height,
          door.marginLeft, door.borderTopLeftRadius].join("|"),
        underline: text.textDecorationColor,
      };
    }, wantOwed);

    const plain = await read(false);
    const owing = await read(true);
    // The door is really there before it is compared: two marks with no `::after` at all would
    // agree perfectly, and that agreement would mean nothing.
    expect(plain.door, "the door is painted").toContain("7px|7px");
    expect(owing.door, "the door never changes").toBe(plain.door);
    expect(owing.underline, "the underline is where debt is said").not.toBe(plain.underline);
    await page.screenshot({ path: info.outputPath("zoom-door-owed-and-not.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// ONE DOOR PER PASSAGE, ON THE SHAPE THAT BROKE IT (defect found by looking at the live record,
// 2026-09-09). A paragraph carrying a whole-block mark AND a narrower mark inside it: view-dom
// splits the covering mark into three wrapper spans (packages/projection/src/segment.ts merges
// every covering decoration's classNames per OFFSET, and render.ts opens one span per distinct
// merged class string), and the door rule painted an `::after` on every one of them -- so a ring
// appeared mid-sentence, twice, where no passage ends.
//
// THIS SHAPE CANNOT BE BUILT IN JSDOM AND IT CANNOT BE BUILT FROM THE CLI. `zettel comment`
// anchors a whole block, so the nested mark is minted the way a reader mints one: select the
// phrase, press Ask. Every fixture in the passage-door slice used single-fragment marks, which is
// exactly why nothing caught this.
//
// FOUR THINGS ARE ASSERTED AND EACH ONE FAILS DIFFERENTLY. The attribute alone would be
// decorative (a marker nothing paints from), the paint alone would not say WHICH fragment, the
// hit box alone would not say what the reader sees, and the two live doors are what stop a fix
// that simply deletes rings until the count is right.
test("a covering mark split by a nested one paints one door per passage, not one per fragment", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-door-fragments-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "Insulin is a peptide hormone worth discussing.";
    expect(append(session, PROSE)).toBe(1);
    const covering = comment(session, handleFor(session, PROSE), "The whole paragraph.");
    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);

    await selectPhrase(page, "peptide hormone");
    await page.locator(".zoom-float-ask").click();
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#c\/.+/);

    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(3);

    const fragments = await page.evaluate(() => [...document.querySelectorAll("#editor .zthread")]
      .map((el) => ({
        text: el.textContent ?? "",
        marked: (el as HTMLElement).dataset["door"] !== undefined,
        // The pseudo-element is in no DOM, so this is the only way to see whether a ring is
        // actually painted. `auto` is what a `::after` with no `content` reports.
        ring: getComputedStyle(el, "::after").width,
      })));
    expect(fragments.map((f) => f.text), "the covering mark is split in three")
      .toEqual(["Insulin is a ", "peptide hormone", " worth discussing."]);
    // The nested mark's passage ends at "hormone" -- mid-sentence, and correctly so (design §3
    // draws exactly this: `peptide hormone ○`). The covering mark's passage ends at the
    // paragraph. NOTHING ends after "Insulin is a ".
    expect(fragments.map((f) => f.ring), "one ring per passage, not per fragment")
      .toEqual(["auto", "7px", "7px"]);
    expect(fragments.map((f) => f.marked), "and the marker attribute is what the paint reads")
      .toEqual([false, true, true]);

    // AND THE HIT BOX WENT WITH THE PAINT. A door is 10px of geometry, not a DOM node, so a
    // fragment that no longer paints a ring must no longer navigate either -- otherwise the last
    // ten pixels of "Insulin is a " are a strip of ordinary prose that zooms.
    await clickDoor(page, "#editor .zthread >> nth=0");
    await page.waitForTimeout(300);
    expect(new URL(page.url()).hash, "a fragment with no door is not a door").toMatch(/^#?$/);

    // BOTH SURVIVING DOORS STILL OPEN. The nested fragment carries two threads, so it opens the
    // passage; the last fragment carries only the covering one, so it opens that conversation.
    await clickDoor(page, "#editor .zthread >> nth=2");
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${covering}`);
    await page.keyboard.press("Escape");
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#?$/);

    await clickDoor(page, "#editor .zthread >> nth=1");
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#p\/.+/);
    await page.screenshot({ path: info.outputPath("zoom-one-door-per-passage.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// RULED BY THE OWNER, 2026-09-08. A bare Enter is a paragraph split -- a mark's text is text first
// (design §2), so it cannot also be navigation -- and Cmd/Ctrl+Enter keeps the door on the
// keyboard from exactly where the caret already is, which a pseudo-element can never offer:
// `::after` is not focusable, not tabbable, and not activatable by a key.
//
// BOTH HALVES ARE GATED HERE, and the pairing is the point. "Enter did not navigate" passes just
// as well when Enter was swallowed entirely -- which would be a worse defect than the one this
// replaced, and invisible from the address bar. The paragraph count is what tells them apart.
test("Cmd/Ctrl+Enter opens the conversation from a caret in a mark; a bare Enter splits the paragraph", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-mark-enter-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "Insulin is a peptide hormone worth discussing.";
    expect(append(session, PROSE)).toBe(1);
    const thread = comment(session, handleFor(session, PROSE), "What does this mean?");
    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);
    // COUNTED RELATIVE, NEVER ABSOLUTE: a record is born holding an empty block, so an appended
    // paragraph is never the only <p> on this page (hidden-region-delete.e2e.ts:224 names the
    // same block). Pinning the absolute number here would make this scene a gate on `zettel init`.
    const paragraphs = await page.locator("#editor > p").count();
    expect(paragraphs).toBeGreaterThan(0);

    // THE MODIFIED ENTER IS THE DOOR. `ControlOrMeta` rather than `Meta`: the handler accepts
    // either, and so does every machine this suite runs on.
    await clickMarkText(page);
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);
    await expect(page.locator("#zoom-conversation")).toBeVisible();
    await page.screenshot({ path: info.outputPath("zoom-mark-modified-enter.png") });

    // AND IT DID NOT ALSO SPLIT: the handler preventDefaults on success, so the paragraph the
    // caret was sitting in is still one paragraph when the reader comes back.
    await page.keyboard.press("Escape");
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#?$/);
    await expect(page.locator("#editor")).toBeVisible();
    await expect(page.locator("#editor > p")).toHaveCount(paragraphs);

    // A BARE ENTER IS A PARAGRAPH SPLIT, exactly as it is in unmarked prose.
    await clickMarkText(page);
    await page.keyboard.press("Enter");
    await expect(page.locator("#editor > p")).toHaveCount(paragraphs + 1);
    await page.waitForTimeout(300);
    expect(new URL(page.url()).hash, "a bare Enter in marked text is not a door").toMatch(/^#?$/);
    await expect(page.locator("#editor")).toBeVisible();
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// THE ACTIVE-ANCHOR WASH, WHICH THIS PAGE HAS NO WAY TO MEAN (defect found by looking, 2026-09-09).
//
// `boot.ts`'s `mountConversation` attaches its own click listener to the editor host and, on a
// click anywhere in a `.zthread`, sets its private `activeHandle` and paints
// `decorateActiveAnchor` -- which adds `zthread-active`, which `document.css` dresses with
// `--highlight`. That is the classic shell's vocabulary: board PK-0 rules the amber wash means
// "the thread's card is open, hovered, or focused in the margin", and this page has no margin and
// no cards, so the wash asserted something with no referent.
//
// IT COULD NEVER FIRE HERE BEFORE 0.91.0. The listener has always been attached -- the zoom page
// mounts the same assembly -- but a click on marked text used to zoom to the conversation in the
// same tick, so the washed anchor was hidden before the frame painted. Making marks editable is
// what made an old listener visible; it did not add one.
//
// BOTH HALVES ARE HERE ON PURPOSE. Asserting only the reading page would stay green if the wash
// were deleted outright from `thread-class.ts`, which would silently strip the classic shell of
// the one signal that says which anchor its open card belongs to.
//
// WHAT THE CLASSIC HALF DOES NOT PIN, MEASURED RATHER THAN ASSUMED: flipping `activeAnchor`'s
// default to `false` in `mountConversation` leaves this scene GREEN, because `margin.ts:1127`
// calls `decorateActiveAnchor` itself when the card opens -- a second writer of the same class on
// that surface. The gate on the default is `active-anchor.test.ts`, where five tests bite. This
// half gates the end-to-end fact (the classic anchor still lights, in the highlight token) and
// says so rather than claiming more.
test("clicking a mark on the reading page does not wash it amber, while the classic shell still does", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-active-wash-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "Insulin is a peptide hormone worth discussing.";
    expect(append(session, PROSE)).toBe(1);
    comment(session, handleFor(session, PROSE), "What does this mean?");

    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);
    const wash = () => page.locator("#editor .zthread")
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(await wash(), "nothing is washed before the click").toBe("rgba(0, 0, 0, 0)");

    await clickMarkText(page);
    // SETTLED, NOT POLLED: a retrying matcher on a negative waits out the very paint it claims did
    // not happen. `decorateActiveAnchor` runs synchronously inside the click, so 300ms is already
    // long past it.
    await page.waitForTimeout(300);
    // THE CLICK REALLY LANDED. Without this the scene passes just as well on a page where the
    // pointer hit nothing at all, which is the same green for the opposite reason.
    expect(await page.evaluate(() => {
      const sel = window.getSelection();
      const node = sel?.anchorNode ?? null;
      const el = node instanceof Element ? node : node?.parentElement ?? null;
      return sel?.isCollapsed === true && el?.closest(".zthread") != null;
    }), "the caret must be inside the mark").toBe(true);
    await expect(page.locator("#editor .zthread-active"), "no cards here, so no open-card wash")
      .toHaveCount(0);
    expect(await wash(), "the mark keeps the paper behind it").toBe("rgba(0, 0, 0, 0)");
    await page.screenshot({ path: info.outputPath("zoom-no-active-wash.png") });

    // AND THE CLASSIC SHELL KEEPS IT. Same record, same seat, no `?view=zoom`: the margin is real
    // there, so the wash has something to be about.
    await ready(page, `${session.origin}/r/?as=${session.seat}`);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);
    await clickMarkText(page);
    await expect(page.locator("#editor .zthread-active"), "the classic anchor still lights")
      .toHaveCount(1);
    expect(await wash(), "and it is the highlight token that lights it")
      .toBe("rgba(241, 188, 38, 0.3)");
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// THE INSULIN SHAPE, AS A FIXTURE (design §1). Two conversations on one passage: `levelForPassage`
// sends that to Level 1, which until this slice rendered "Arrives in Z2." Two `comment` calls on
// the same block share ONE span -- packages/projection/src/segment.ts merges every covering
// decoration's classNames into one sorted set -- so `toHaveCount(1)` below is load-bearing: if the
// editor ever nested two spans instead, `anchorHandles`'s `closest` would see one handle, the door
// would go to Level 2, and this assertion is what names that.
test("a passage with two conversations opens Level 1, and the passage stays pinned at both levels", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-level-one-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const BLOCK = "Insulin is a peptide hormone worth discussing at length.";
    expect(append(session, BLOCK)).toBe(1);
    const handle = handleFor(session, BLOCK);
    const first = comment(session, handle, "What does this mean?");
    const second = comment(session, handle, "Is the wording right?");
    expect(second).not.toBe(first);
    // ONE LONG REPLY, NOT NINETY SHORT ONES. Level 2 has to genuinely overflow 900px for the pin
    // to be a fact rather than an arrangement, and a reply is a single CLI spawn whatever its
    // length -- ninety `zettel reply` calls would buy the same page height for ninety times the
    // seconds.
    replyAs(session, "nik", first,
      Array.from({ length: 90 }, (_, i) => `A sentence of the long answer, number ${i}.`).join(" "));

    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);
    // LEVEL 0, with the door at rest at the end of the passage -- the first frame of the walk this
    // scene makes: text, door, Level 1, row, Level 2.
    await page.screenshot({ path: info.outputPath("zoom-level-zero-door.png") });
    await clickDoor(page);

    // LEVEL 1, not a placeholder and not a conversation. WHICH of the two handles names the
    // passage is not the seeding order: `destinationFor` takes the FIRST handle on the span, and
    // that class list is a SORTED set, so a counter crossing a digit boundary ("10." sorts before
    // "9.") swaps them. Either handle is a correct address for this passage; a `#c/` hash is not.
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#p\//);
    expect([`#p/${first}`, `#p/${second}`]).toContain(new URL(page.url()).hash);
    const passageHash = new URL(page.url()).hash;

    await expect(page.locator("#zoom-pending")).toHaveCount(0);
    await expect(page.locator("#zoom-passage .zoom-convo-passage")).toBeVisible();
    await expect(page.locator("#zoom-passage .zoom-convo-passage")).toHaveText(BLOCK);
    await expect(page.locator("#zoom-passage-list .zoom-passage-row")).toHaveCount(2);
    // NO COMPOSER AT LEVEL 1 (§5), read off the element ITSELF. `#zoom-composer` is a child of
    // `#zoom-conversation`, which is visible at this level, so a matcher satisfied by a hidden
    // ancestor would say nothing at all about `page.setComposerThread(null)` -- which is the whole
    // difference between this level and the one below it.
    expect(await page.locator("#zoom-composer").evaluate((el) => (el as HTMLElement).hidden))
      .toBe(true);
    await page.screenshot({ path: info.outputPath("zoom-level-one.png") });

    // THE PASSAGE STAYS. The header's top edge must still meet the bar's bottom edge after the
    // page has scrolled -- which is what turns a wrong `top:` value red instead of leaving a seam
    // nobody measures.
    const atLevelOne = await pinnedAfterScroll(page);
    expect(atLevelOne.scrolled,
      `the Level 1 fixture must actually scroll (content ${atLevelOne.content}px in ${atLevelOne.view}px)`)
      .toBeGreaterThan(0);
    expect(atLevelOne.height, "the header is really painted").toBeGreaterThan(0);
    expect(Math.abs(atLevelOne.gap), `header/bar gap at Level 1: ${atLevelOne.gap}px`)
      .toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 1440, height: 900 });

    // A ROW IS A DOOR DOWN -- addressed by its own `data-thread`, never by list position: row
    // order is `readThreads`'s and this scene has no business pinning it.
    await page.locator(`#zoom-passage-list .zoom-passage-row[data-thread="${first}"]`).click();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${first}`);
    await expect(page.locator("#zoom-convo-body .zoom-turn")).toHaveCount(2);
    await expect(page.locator("#zoom-composer")).toBeVisible();

    const atLevelTwo = await pinnedAfterScroll(page);
    expect(atLevelTwo.scrolled,
      `the Level 2 fixture must actually scroll (content ${atLevelTwo.content}px in ${atLevelTwo.view}px)`)
      .toBeGreaterThan(0);
    expect(atLevelTwo.height, "the header is really painted").toBeGreaterThan(0);
    expect(Math.abs(atLevelTwo.gap), `header/bar gap at Level 2: ${atLevelTwo.gap}px`)
      .toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath("zoom-passage-pinned.png") });
    await page.setViewportSize({ width: 1440, height: 900 });

    // Escape climbs exactly one level: back to Level 1, then to the document.
    await page.keyboard.press("Escape");
    await expect.poll(() => new URL(page.url()).hash).toBe(passageHash);
    await expect(page.locator("#zoom-passage-list .zoom-passage-row")).toHaveCount(2);
    await page.keyboard.press("Escape");
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#?$/);
    await expect(page.locator("#editor")).toBeVisible();
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// THE HANDSHAKE, WITH ALL OF IT LIVE AT ONCE (design §8). A caret is not a listener -- the parties
// are the float (document, CAPTURE, select.ts:212), record-link completion (the editor host,
// CAPTURE, links.ts:315 -- the fifth party the design never counted, a no-op while no completion
// popup is open), the composer (its own textarea, bubble) and the level router (document, bubble)
// -- but a caret sitting in the hidden editor is a state none of Z2b's gates covered, and the
// invariant that keeps the composer safe (the float is a no-op while closed, and cannot open above
// Level 0) is behavioural, not structural. jsdom would only agree with whichever ordering the test
// itself set up, which is exactly how this got written backwards once. Only a browser decides it.
test("Escape still climbs a level with a caret left in marked text, and the composer still eats the first one", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-escape-caret-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "Insulin is a peptide hormone worth discussing.";
    expect(append(session, PROSE)).toBe(1);
    const thread = comment(session, handleFor(session, PROSE), "What does this mean?");
    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);

    // Put a caret in the mark FIRST, then open the conversation through the door. The caret is
    // live inside a hidden `#editor` for the rest of this scene -- which is the new state.
    await clickMarkText(page);
    await clickDoor(page);
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);
    expect(await page.evaluate(() => {
      const node = window.getSelection()?.anchorNode ?? null;
      const el = node instanceof Element ? node : node?.parentElement ?? null;
      return el?.closest("#editor") !== null && el !== null;
    }), "the caret is still in the hidden editor").toBe(true);

    // The float must not be up -- a collapsed caret is not a selection, so it never opened.
    await expect(page.locator(".zoom-float")).toBeHidden();

    const field = page.locator("#zoom-composer .zoom-composer-input");
    const DRAFT = "an unsent draft";
    await field.fill(DRAFT);
    await field.focus();
    await page.keyboard.press("Escape");
    await expect(field).not.toBeFocused();
    // Settled, THEN read un-retried: a level climb that was going to happen has had its chance.
    await page.waitForTimeout(300);
    expect(new URL(page.url()).hash, "the first Escape must not change level").toBe(`#c/${thread}`);
    await expect(field).toHaveValue(DRAFT);

    await page.keyboard.press("Escape");
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#?$/);
    await expect(page.locator("#editor")).toBeVisible();
    await page.screenshot({ path: info.outputPath("zoom-escape-with-caret.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

/**
 * The `reply=` handle of the reply whose text is `text`, read the way a person reads one.
 *
 * `zettel read --comments` prints `<seat>: <text>   reply=<handle>` per turn, so this is the same
 * shape as `handleFor` above and for the same reason: a fixture must never depend on reply ORDER
 * to name a handle.
 */
const replyHandleFor = (session: Session, text: string): string => {
  const run = zettel(["read", session.rec, "--comments"], session.home);
  expect(run.status, `read --comments: ${run.stderr || run.stdout}`).toBe(0);
  const line = run.stdout.split("\n").find((row) => row.includes(text));
  expect(line, `no reply reading ${JSON.stringify(text)} in:\n${run.stdout}`).toBeDefined();
  const named = /reply=(\S+)/.exec(line!);
  expect(named, `that line names no reply handle: ${line}`).not.toBeNull();
  return named![1]!;
};

/**
 * A reply ANSWERING A NAMED TURN -- `zettel reply <dir> <reply-handle>`, which is what AGENTS.md
 * rule 9 instructs every agent in this repository to do, and therefore the ordinary shape of a
 * turn here rather than an edge case.
 */
const replyToTurn = (session: Session, seat: string, turn: string, text: string): void => {
  const run = zettel(["--agent", seat, "reply", session.rec, turn, text], session.home);
  expect(run.status, `reply to turn: ${run.stderr || run.stdout}`).toBe(0);
  expect(run.stdout, "the receipt must say it branched").toContain("in reply to reply=");
};

// LEVEL 3 (board 22W-0), END TO END. Nothing below this line can be gated anywhere else: `main.ts`
// is an entry script no unit test executes, so the `#t/` route, the composer's target at Level 3,
// and the crumb's growth are only ever wired here.
//
// THE FIXTURE IS ASSERTED FIRST. A thread whose replies were all top-level would make every
// assertion in this scene vacuous -- Level 2 would show all three turns, there would be no door,
// and a page that never learned about branches at all would pass the "both turns render" half.
// `replyToTurn` checks the receipt says "in reply to reply=" before the browser is opened.
test("a branch: the reply count opens the turn, the head is that turn, and Escape climbs back", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-branch-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "Regulation of blood glucose depends on more than one signal.";
    expect(append(session, PROSE)).toBe(1);
    const thread = comment(session, handleFor(session, PROSE), "Which signal dominates?");
    replyAs(session, "archivist", thread, "The dominant signal is insulin.");
    const turn = replyHandleFor(session, "The dominant signal is insulin.");
    replyToTurn(session, "nik", turn, "Only after a meal, surely?");
    replyToTurn(session, "archivist", turn, "After a meal, yes, and for hours afterwards.");
    // A top-level turn beside the branch, so "Level 2 shows the heads" is a real distinction and
    // not just "Level 2 shows the first turn".
    replyAs(session, "nik", thread, "A separate point about glucagon.");

    await zoomReady(page, session);
    await clickDoor(page);
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);

    const conversation = page.locator("#zoom-conversation");
    // LEVEL 2 SHOWS THE HEADS AND NOTHING ELSE. Three turns: the question, the answer that was
    // itself answered, and the separate point. The two branch members are one level down.
    await expect(conversation.locator(".zoom-turn")).toHaveCount(3);
    await expect(conversation).toContainText("The dominant signal is insulin.");
    await expect(conversation).toContainText("A separate point about glucagon.");
    await expect(conversation, "a branch member belongs to Level 3")
      .not.toContainText("Only after a meal, surely?");

    // ONE DOOR, UNDER THE TURN THAT WAS ANSWERED, NAMING THAT TURN.
    const door = conversation.locator(".zoom-turn-replies");
    await expect(door).toHaveCount(1);
    await expect(door).toHaveText("2 replies ›");
    expect(await door.evaluate((el) => (el as HTMLElement).dataset["turn"])).toBe(turn);
    await page.screenshot({ path: info.outputPath("zoom-level-2-with-branch.png") });

    await door.click();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#t/${turn}`);

    // THE HEAD IS THE TURN BEING ANSWERED, IN FULL.
    const head = conversation.locator(".zoom-turn[data-head]");
    await expect(head).toHaveCount(1);
    await expect(head).toContainText("The dominant signal is insulin.");
    await expect(head.locator(".zoom-turn-name")).toHaveText("archivist");
    // Nothing above it but the crumb: the passage header is Level 2's head and stands down.
    expect(await page.locator("#zoom-passage").evaluate((el) => (el as HTMLElement).hidden))
      .toBe(true);
    // One rule, carrying the count, then the replies -- and the head carries NO door of its own
    // (found by looking, 2026-09-09): its children are this page, so the only reply-count row on
    // the level would have been a control that goes where the reader already is.
    await expect(conversation.locator(".zoom-branch-rule")).toContainText("2 replies");
    await expect(conversation.locator(".zoom-turn[data-head] .zoom-turn-replies")).toHaveCount(0);
    await expect(conversation.locator(".zoom-turn-replies"), "no door anywhere on this level")
      .toHaveCount(0);
    await expect(conversation.locator(".zoom-turn")).toHaveCount(3); // the head plus its two replies
    await expect(conversation).toContainText("Only after a meal, surely?");
    await expect(conversation).toContainText("After a meal, yes, and for hours afterwards.");
    await expect(conversation, "the sibling top-level turn is one level up")
      .not.toContainText("A separate point about glucagon.");

    // THE CRUMB GREW BY ONE SEGMENT, and its parent segment is a door back.
    const crumb = page.locator("#zoom-topbar .zoom-crumb");
    await expect(crumb.locator(".zoom-crumb-step")).toHaveCount(1);
    await expect(crumb.locator(".zoom-crumb-here")).toContainText("archivist");

    // THE COMPOSER NAMES WHO YOU ARE ANSWERING.
    await expect(page.locator("#zoom-composer .zoom-composer-input"))
      .toHaveAttribute("placeholder", "Reply to archivist…");
    await page.screenshot({ path: info.outputPath("zoom-level-3-branch.png") });

    // AND A REPLY SENT HERE ANSWERS THAT TURN, not the thread at large -- read back from the
    // RECORD, because on screen a top-level reply and a branch reply look identical until you
    // leave the page and come back.
    await page.locator("#zoom-composer .zoom-composer-input").click();
    await page.keyboard.type("A reply from inside the branch.");
    await page.keyboard.press("Enter");
    await expect(conversation).toContainText("A reply from inside the branch.");
    await expect.poll(() => {
      const run = zettel(["read", session.rec, "--comments"], session.home);
      return run.stdout;
    }, { timeout: 15_000 }).toContain("A reply from inside the branch.");
    const sent = zettel(["read", session.rec, "--comments"], session.home).stdout;
    const line = sent.split("\n").find((row) => row.includes("A reply from inside the branch."))!;
    const sibling = sent.split("\n").find((row) => row.includes("Only after a meal, surely?"))!;
    // Same indentation as the branch's other members: the record put it inside the branch.
    expect(line.length - line.trimStart().length)
      .toBe(sibling.length - sibling.trimStart().length);

    // ESCAPE CLIMBS EXACTLY ONE LEVEL: back to the conversation, not out to the document.
    await page.keyboard.press("Escape"); // the composer eats the first one
    await page.keyboard.press("Escape");
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);
    await expect(conversation.locator(".zoom-turn[data-head]")).toHaveCount(0);
    await expect(page.locator("#zoom-passage")).toBeVisible();
    await expect(conversation).toContainText("A separate point about glucagon.");
    // And the branch now counts three.
    await expect(conversation.locator(".zoom-turn-replies")).toHaveText("3 replies ›");

    await page.keyboard.press("Escape");
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#?$/);
    await expect(page.locator("#editor")).toBeVisible();
    quiet.assertQuiet();
  } finally { await session.stop(); }
});
