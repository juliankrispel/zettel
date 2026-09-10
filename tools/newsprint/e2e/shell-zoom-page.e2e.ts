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

// SAMPLE THE END STATE, NEVER A FRAME OF THE JOURNEY. Since 0.94.0 the ground, the door and an
// arriving turn all travel (spec §11), so a colour or a visibility read taken the instant after an
// interaction catches the transition mid-flight -- `background-color` comes back interpolated in
// `oklab(...)` rather than the `color(srgb ...)` the token declares, at an alpha part-way to its
// destination. Three scenes here failed exactly that way on the merge that brought motion in.
//
// The spec's own rule is the one to test against: "The end states are the truth; the motion is
// only how you get there." So drain `getAnimations()` first. This is NOT a sleep -- it resolves as
// soon as the page is genuinely still, and it would hang rather than pass if a transition never
// finished, which is the failure worth catching.
//
// A `toBeVisible()` is no longer a proxy for the door's own state either: the door transitions
// `display` with `allow-discrete`, so paint legitimately outlives the `hidden` attribute by
// `--tint`. Read the attribute; that is the contract.
const settled = async (page: Page): Promise<void> => {
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"));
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
 * Raise the passage door over a mark by putting a caret in it, and hand back its sheet.
 *
 * THE DOOR IS A REAL ELEMENT NOW (passage-door design §3A), so unlike the 7px `::after` ring it
 * replaced, a locator reaches it and no coordinate arithmetic is needed here at all. What IS
 * needed is the raise: the door appears on a collapsed caret inside the mark, or on hover, and on
 * nothing else -- so a scene that only located `.zoom-door-sheet` would be waiting for an element
 * that is correctly hidden.
 *
 * `clickMarkText` is the raise, and it is the same gesture §2 made ordinary: a click on marked
 * text places a caret exactly as it does in unmarked prose.
 */
const raiseDoor = async (page: Page, selector = "#editor .zthread") => {
  // LOWERED FIRST, AND THAT IS NOT CEREMONY. The door is ONE permanent element, so a scene that
  // raises it over a second mark while it is still up over the first sees `toBeVisible()` pass
  // instantly against the OLD sheet -- the new content lands a task later, when `selectionchange`
  // fires. That read a stale door once already (2026-09-09, the owed-dot gate, which reported 0
  // dots for a passage that has one). Clearing the Selection and moving the pointer off the text
  // takes both raise conditions away, so the wait below is a real transition.
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await page.mouse.move(0, 0);
  await expect(page.locator(".zoom-door")).toBeHidden();
  await clickMarkText(page, selector);
  await expect(page.locator(".zoom-door")).toBeVisible();
  return page.locator(".zoom-door-sheet");
};

/** Raise the door over a mark and walk through it. */
const clickDoor = async (page: Page, selector = "#editor .zthread"): Promise<void> => {
  await (await raiseDoor(page, selector)).click();
};

/**
 * Put `text` in the composer, replacing whatever is there.
 *
 * NOT `locator.fill()`, WHICH IS WHAT THIS REPLACED WHEN THE FIELD BECAME A MOUNTED EDITOR (board
 * 2B8-0). `fill` on a contenteditable sets the element's content and fires one `input` event; a
 * Zettel editor's model is not built from its DOM, so the words would appear on screen and the
 * reply would send WITHOUT THEM. Real keystrokes go through `beforeinput` and reach the model,
 * which is the whole path this scene exists to exercise.
 */
const typeInComposer = async (page: Page, text: string): Promise<void> => {
  const field = page.locator("#zoom-composer .zoom-composer-input");
  await field.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.type(text);
};

/** Where the caret sits inside the composer's field, as an offset into its own text. */
const composerCaret = (page: Page): Promise<number | null> => page.evaluate(() => {
  const selection = window.getSelection();
  const field = document.querySelector("#zoom-composer .zoom-composer-input");
  if (selection === null || selection.rangeCount === 0 || field === null) return null;
  if (!field.contains(selection.focusNode)) return null;
  const before = selection.getRangeAt(0).cloneRange();
  before.selectNodeContents(field);
  before.setEnd(selection.focusNode!, selection.focusOffset);
  return before.toString().length;
});

/** The middle of a mark's own TEXT. Since §2 that places a caret and navigates nowhere. */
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
    // The DOOR opens the conversation now. The pointer is left resting on the mark for the whole
    // gesture -- `clickMarkText` puts it there to place the caret -- which is the reproduction.
    // Hovering the mark's centre first is what raises the card on the classic shell.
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
    await expect(float.locator("button"))
      .toHaveCount(5);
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
// (2) THE OWED LABEL'S REASON, ON THE PAGE -- WHICH IS NOW THE FOOT ROW, NOT THE COMPOSER (board
// 2B8-0). `compose.test.ts` covers `composerOwed`'s positive path as a pure function; nothing
// proved the label ever reaches the DOM. The assertion here is on the REASON TEXT rather than on
// `hidden === false`: dropping the reason leaves a perfectly visible "waiting on you" with nothing
// attached at all, and a visibility-only gate passes under that mutation. The reason is PRINTED
// now rather than carried in a `title`, so the assertion reads the row's own text -- and the
// composer beside it is asserted to say nothing about the debt, which is the half that keeps the
// sentence in exactly one place.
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
    const owed = page.locator("#zoom-foot-row .zoom-foot-owed");
    const reason = page.locator("#zoom-foot-row .zoom-foot-reason");
    await expect(page.locator("#zoom-composer")).toBeVisible();
    await expect(field).toBeVisible();
    await expect(body.locator(".zoom-turn")).toHaveCount(2);

    // THE OWED LABEL, WITH ITS REASON -- the speaker's display form, the relationship, and a
    // claimed time read out of the transaction envelopes. The time alternative is pinned rather
    // than left open (`\S+` would swallow it): "time unclaimed" is precisely the silent reading
    // `times.ts` exists to prevent, and a loose pattern would accept it as a reason.
    await expect(owed).toBeVisible();
    await expect(owed).toHaveText("waiting on you");
    await expect(reason).toHaveText(/^· nik named you (just now|\d+m ago)$/);
    // ONE PLACE, AND ONLY ONE. The label used to live in the composer row; leaving a copy behind
    // would be two sentences about one debt, which is what moving it was meant to end.
    await expect(page.locator("#zoom-composer")).not.toContainText("waiting on you");
    await expect(page.locator(".zoom-composer-owed")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("zoom-composer-owed.png") });

    // SEND. Enter, no button, no Shift+Enter newline -- the field is one row.
    const before = txnNames(session.rec);
    const REPLY = "It reads well enough to me.";
    await typeInComposer(page, REPLY);
    await field.press("Enter");

    await expect(body.locator(".zoom-turn")).toHaveCount(3);
    await expect(body.locator(".zoom-turn").nth(2)).toContainText(REPLY);
    await expect(field).toHaveText("");
    // The reply reached the RECORD, not only the DOM. A turn painted locally with no transaction
    // behind it is exactly what a broken `dispatchRoot` would look like from this side of the wire.
    await expect.poll(() => txnNames(session.rec).length, { timeout: 10_000 })
      .toBeGreaterThan(before.length);
    // And the label is gone: this seat holds the last turn now, and it names nobody.
    await expect(owed).toBeHidden();
    await expect(reason).toBeHidden();
    await page.screenshot({ path: info.outputPath("zoom-composer-sent.png") });

    // THE ESCAPE HANDSHAKE. A draft in the field, focused.
    const DRAFT = "An unsent draft that Escape must not discard.";
    await typeInComposer(page, DRAFT);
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
    await expect(field).toHaveText(DRAFT);
    // THE CARET IS KEPT AS AN INTENT AND SPENT ON THE NEXT FOCUS (W9 clause 3). Placing it at
    // restore time would move a Selection into a contenteditable, which takes focus with it -- so
    // the composer would grab the caret out of whatever the reader was doing on arriving at the
    // page. Focusing here is what a reader does before typing, and the promise is kept then.
    await field.focus();
    expect(await composerCaret(page), "the returning draft's caret sits at the end")
      .toBe(DRAFT.length);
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

test("a caret in a mark raises the door, and the door -- not the text -- opens the conversation", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-door-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "Insulin is a peptide hormone worth discussing.";
    expect(append(session, PROSE)).toBe(1);
    const thread = comment(session, handleFor(session, PROSE), "What does this mean?");
    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);

    // AT REST THE DOOR IS DOWN. A door that were simply always up would satisfy every assertion
    // below and would be a permanent sheet floating over the reader's prose.
    await expect(page.locator(".zoom-door")).toBeHidden();

    // THREE HALVES, IN ONE SCENE, because each alone is decorative: a door that rises proves
    // nothing if the text also navigates, a text click that goes nowhere proves nothing if the
    // door never appeared, and a door that opens proves nothing if it says the wrong thing.
    // Settled before the negative is read -- a retrying matcher on "did not navigate" would wait
    // out the very navigation it claims did not happen.
    const sheet = await raiseDoor(page);
    await page.waitForTimeout(300);
    expect(new URL(page.url()).hash, "the mark's text is text").toMatch(/^#?$/);
    await expect(page.locator("#editor")).toBeVisible();
    // IT SAYS WHAT IS BEHIND IT (§3A): the author's disc, and who opened it.
    await expect(sheet).toContainText(session.seat);
    await expect(sheet.locator(".zoom-disc")).toHaveCount(1);

    // AND THE GROUND UNDER IT DEEPENS TO THE FULL HUE (§3B). Only a browser can say this: the
    // attribute landing (`door.test.ts`) and the rule existing (`css-contract`) are two halves
    // that compose here and nowhere else -- a rule whose selector had drifted from the attribute
    // would leave both of those green and the page unchanged. Found by a mutation that removed
    // the attribute and left every browser scene passing, 2026-09-09.
    const raisedGround = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>("#editor .zthread")!;
      const probe = document.createElement("span");
      probe.style.backgroundColor = "var(--highlight)";
      document.body.append(probe);
      const full = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return { open: el.dataset["doorOpen"], ground: getComputedStyle(el).backgroundColor, full };
    });
    expect(raisedGround.open, "the raised passage is hooked").toBe("");
    expect(raisedGround.ground, "and the hook is what the ground reads").toBe(raisedGround.full);
    await page.screenshot({ path: info.outputPath("zoom-door-raised.png") });

    await sheet.click();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);
    await expect(page.locator("#zoom-conversation")).toBeVisible();
    await expect(page.locator("#editor")).toBeHidden();
    // AND THE DOOR DOES NOT OUTLIVE THE LEVEL IT OPENED. The caret stays exactly where the reader
    // left it, in an `#editor` that is now hidden -- so a door watching only the Selection would
    // hang in the viewport over the conversation it just opened.
    await expect(page.locator(".zoom-door")).toBeHidden();
    await page.screenshot({ path: info.outputPath("zoom-door-opened.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// DEBT HAS TWO HOMES AND THEY ARE ONE SENTENCE (design §3B): the GROUND under the passage, and
// the door's own dot. Both halves are asserted here because they fail independently -- a ground
// that stopped changing would leave debt said only on a sheet the reader has to raise first, and a
// dot that stopped appearing would leave it said only in a tint the reader has to compare against
// another paragraph to notice.
//
// AND THE SHEET ITSELF MUST NOT CHANGE. That is §3's "one dot, one appearance", carried forward:
// the door is the same raised sheet either way, and the dot is what is added to it. A sheet that
// also turned --obligation would give debt a third home two pixels from the second.
test("debt shows in the ground and in the door's dot, and nowhere else", async ({ page }, info) => {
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

    // THE GROUND. Read as the resolved background, and compared against the two mixes zoom.css
    // actually ships rather than against each other alone: two marks painting NOTHING would
    // differ from nobody and agree with everybody.
    await settled(page);
    const grounds = await page.evaluate(() => {
      const of = (owed: boolean) => {
        const el = [...document.querySelectorAll("#editor .zthread")]
          .find((n) => ((n as HTMLElement).dataset["marginOwed"] !== undefined) === owed)!;
        return getComputedStyle(el).backgroundColor;
      };
      const expected = (color: string): string => {
        const probe = document.createElement("span");
        probe.style.backgroundColor = color;
        document.body.append(probe);
        const resolved = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return resolved;
      };
      return {
        rest: of(false),
        owed: of(true),
        restWant: expected("color-mix(in srgb, var(--highlight) 46.7%, transparent)"),
        owedWant: expected("color-mix(in srgb, var(--obligation) 12%, transparent)"),
        paper: expected("transparent"),
      };
    });
    expect(grounds.rest, "a discussed passage is grounded, not underlined").toBe(grounds.restWant);
    expect(grounds.rest, "and the ground is really painted").not.toBe(grounds.paper);
    expect(grounds.owed, "an owed passage takes the debt hue").toBe(grounds.owedWant);
    expect(grounds.owed).not.toBe(grounds.rest);

    // AND THE UNDERLINE IS GONE FROM BOTH. §3B retires it because the line vocabulary is spent on
    // link states -- a conversation and a dangling record link were the SAME dotted 1px rule.
    expect(await page.locator("#editor .zthread >> nth=0")
      .evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("none");

    // THE DOT, on the door raised over each of them in turn.
    const doorOver = async (owed: boolean) => {
      const index = await page.evaluate((want) => [...document.querySelectorAll("#editor .zthread")]
        .findIndex((n) => ((n as HTMLElement).dataset["marginOwed"] !== undefined) === want), owed);
      await raiseDoor(page, `#editor .zthread >> nth=${index}`);
      return page.evaluate(() => {
        const sheet = document.querySelector<HTMLElement>(".zoom-door-sheet")!;
        const style = getComputedStyle(sheet);
        return {
          dots: sheet.querySelectorAll(".zoom-door-owed").length,
          dress: [style.backgroundColor, style.borderTopColor, style.borderTopWidth,
            style.borderTopLeftRadius, style.boxShadow, style.color].join("|"),
        };
      });
    };
    const plainDoor = await doorOver(false);
    const owingDoor = await doorOver(true);
    expect(plainDoor.dots, "no debt, no dot").toBe(0);
    expect(owingDoor.dots, "one dot, once").toBe(1);
    expect(owingDoor.dress, "the sheet is the same sheet either way").toBe(plainDoor.dress);
    await page.screenshot({ path: info.outputPath("zoom-door-owed-and-not.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// THE SHAPE THAT BROKE THE OLD DOOR, NOW ANSWERED BY THE DOOR LEAVING THE TEXT. A paragraph
// carrying a whole-block mark AND a narrower mark inside it: view-dom splits the covering mark
// into three wrapper spans (`packages/projection/src/segment.ts` merges every covering
// decoration's classNames per OFFSET, and `render.ts` opens one span per distinct merged class
// string). The `::after` ring painted on every one of them, so a dot appeared mid-sentence twice,
// where no passage ends. §3A removes the class of defect rather than the instance: there is one
// door on the page at any time, it is not in the line, and it is positioned against the passage's
// FIRST rect.
//
// THIS SHAPE CANNOT BE BUILT IN JSDOM AND IT CANNOT BE BUILT FROM THE CLI. `zettel comment`
// anchors a whole block, so the nested mark is minted the way a reader mints one: select the
// phrase, press Ask.
//
// FOUR THINGS ARE ASSERTED AND EACH FAILS DIFFERENTLY: every fragment is grounded (the tint must
// not stop at a seam that is not a passage boundary), exactly one door exists however many
// fragments there are, the door aligns to the passage's start rather than to the fragment the
// caret is in, and each fragment's door names and reaches its own destination.
test("a covering mark split by a nested one grounds every fragment and raises one door", async ({ page }, info) => {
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
        grounded: (el as HTMLElement).dataset["conversation"] !== undefined,
        // The retired marker. Asserted absent rather than assumed: a painter that still wrote it
        // would leave a reader with no way to tell it had stopped meaning anything.
        door: (el as HTMLElement).dataset["door"],
      })));
    expect(fragments.map((f) => f.text), "the covering mark is split in three")
      .toEqual(["Insulin is a ", "peptide hormone", " worth discussing."]);
    expect(fragments.map((f) => f.grounded), "a conversation grounds every fragment it covers")
      .toEqual([true, true, true]);
    expect(fragments.map((f) => f.door), "and nothing marks a last fragment any more")
      .toEqual([undefined, undefined, undefined]);

    // ONE DOOR, AND ONE ONLY. The element is permanent (built at mount, hidden at rest), so this
    // counts the element rather than the paint -- three fragments must not grow three sheets.
    await raiseDoor(page, "#editor .zthread >> nth=2");
    await expect(page.locator(".zoom-door")).toHaveCount(1);

    // LEFT-ALIGNED TO WHERE THE PASSAGE BEGINS, not to the fragment the caret happens to sit in.
    // The caret is in the LAST fragment; the covering conversation starts at the paragraph.
    const aligned = await page.evaluate(() => {
      const first = document.querySelectorAll("#editor .zthread")[0]!.getClientRects()[0]!;
      const door = document.querySelector(".zoom-door")!.getBoundingClientRect();
      return { drift: Math.round(door.left - first.left), above: Math.round(first.top - door.bottom) };
    });
    expect(Math.abs(aligned.drift), `door left vs passage left: ${aligned.drift}px`)
      .toBeLessThanOrEqual(1);
    // AND ITS BOX TOUCHES THE MARK, which is what a hovering pointer has to cross. The visible gap
    // is the box's own transparent padding, so the box itself must not leave one.
    expect(Math.abs(aligned.above), `door bottom vs mark top: ${aligned.above}px`)
      .toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath("zoom-one-door-per-passage.png") });

    // EACH FRAGMENT'S DOOR NAMES AND REACHES ITS OWN DESTINATION. The middle fragment carries two
    // conversations, so it says so and stops at Level 1; the outer two carry only the covering
    // one, so they name its author and open it directly.
    await expect(page.locator(".zoom-door-sheet")).toContainText(session.seat);
    await page.locator(".zoom-door-sheet").click();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${covering}`);
    await page.keyboard.press("Escape");
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#?$/);

    await raiseDoor(page, "#editor .zthread >> nth=1");
    await expect(page.locator(".zoom-door-sheet")).toContainText("2 conversations");
    await page.locator(".zoom-door-sheet").click();
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#p\/.+/);
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// A BARE ENTER IS A PARAGRAPH SPLIT (design §2), AND THAT RULE OUTLIVED ITS OTHER HALF.
//
// Until §3A this scene had a partner: `Cmd/Ctrl+Enter` was the keyboard door, and both halves were
// gated together so neither could silently absorb the other. The modifier is retired -- it existed
// only because `::after` is not focusable, not tabbable and not activatable by a key, and the door
// is a real <button> now. What survives is the half that was never about the door: marked text is
// text first, so Enter in it must split the paragraph and must not be consumed.
//
// "ENTER DID NOT NAVIGATE" PASSES JUST AS WELL WHEN ENTER WAS SWALLOWED ENTIRELY, which would be a
// worse defect than the one §2 fixed and invisible from the address bar. The paragraph count is
// what tells them apart, so it is the assertion, not the hash.
test("a bare Enter in marked text splits the paragraph, and is not a door", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-mark-enter-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "Insulin is a peptide hormone worth discussing.";
    expect(append(session, PROSE)).toBe(1);
    comment(session, handleFor(session, PROSE), "What does this mean?");
    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);
    // COUNTED RELATIVE, NEVER ABSOLUTE: a record is born holding an empty block, so an appended
    // paragraph is never the only <p> on this page (hidden-region-delete.e2e.ts:224 names the
    // same block). Pinning the absolute number here would make this scene a gate on `zettel init`.
    const paragraphs = await page.locator("#editor > p").count();
    expect(paragraphs).toBeGreaterThan(0);

    await clickMarkText(page);
    await page.keyboard.press("Enter");
    await expect(page.locator("#editor > p")).toHaveCount(paragraphs + 1);
    await page.waitForTimeout(300);
    expect(new URL(page.url()).hash, "a bare Enter in marked text is not a door").toMatch(/^#?$/);
    await expect(page.locator("#editor")).toBeVisible();
    await page.screenshot({ path: info.outputPath("zoom-mark-bare-enter.png") });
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
    // A SECOND, UNDISCUSSED PARAGRAPH, because this scene needs somewhere to put the caret that is
    // not a mark: the door's own raise deepens the ground it stands over (`data-door-open`), so
    // reading the resting ground with the caret still inside the mark reads the door's deepening
    // and calls it a wash. The record's born-empty first block cannot serve -- it has no box.
    expect(append(session, `${PROSE}\n\nA second paragraph nobody has discussed.`)).toBe(2);
    comment(session, handleFor(session, PROSE), "What does this mean?");

    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);
    const wash = async () => {
      await settled(page);
      return page.locator("#editor .zthread")
        .evaluate((el) => getComputedStyle(el).backgroundColor);
    };
    // THE BASELINE IS THE GROUND, NOT PAPER (design §3B). Until 0.92 a mark on this page carried
    // no background at all, so "washed" and "not washed" were "amber" and "transparent". The mark
    // is a ground now, so the comparison has to be against the RESTING ground -- a scene that
    // still expected paper here would go red for the ground and never look at the wash, which is
    // its actual subject.
    const resting = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.backgroundColor = "color-mix(in srgb, var(--highlight) 46.7%, transparent)";
      document.body.append(probe);
      const value = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return value;
    });
    expect(await wash(), "a discussed passage rests on its ground").toBe(resting);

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
    // AND THE GROUND DID NOT DEEPEN TO THE OPEN-CARD AMBER. The door's own raise DOES deepen it
    // (`data-door-open`), and that is a different fact with a different hook -- so this is read
    // with the caret parked in unmarked prose, where neither the wash nor the door has any claim
    // on the mark and the ground must be exactly its resting value.
    await page.locator("#editor > p", { hasText: "A second paragraph nobody has discussed." })
      .click();
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);
    expect(await wash(), "the mark keeps its resting ground and nothing more").toBe(resting);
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
    await typeInComposer(page, DRAFT);
    await field.focus();
    await page.keyboard.press("Escape");
    await expect(field).not.toBeFocused();
    // Settled, THEN read un-retried: a level climb that was going to happen has had its chance.
    await page.waitForTimeout(300);
    expect(new URL(page.url()).hash, "the first Escape must not change level").toBe(`#c/${thread}`);
    await expect(field).toHaveText(DRAFT);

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
    // A contenteditable has no `placeholder`; the resting sentence is CSS content over this
    // attribute, which composer.ts maintains.
    await expect(page.locator("#zoom-composer .zoom-composer-input"))
      .toHaveAttribute("data-placeholder", "Reply to archivist…");

    // THE RESTING FIELD IS ONE LINE TALL, and this is the gate for a bug the owner caught by
    // looking: the placeholder is a `::before`, and the draft's content is a `<p>` -- a block. A
    // statically-positioned `::before` therefore cannot share a line with it. It generated an
    // anonymous block ABOVE the draft, so an empty composer stood two lines tall with "Reply…"
    // stranded over a caret on the second line, reading as though it already held something.
    //
    // MEASURING THE FIELD IS WHAT CATCHES IT. Asserting the placeholder's presence, its text, or
    // its colour all stayed green throughout -- the placeholder was never missing, it was in the
    // wrong flow. The height is the only reading that can tell those apart.
    const resting = (await page.locator("#zoom-composer .zoom-composer-input").boundingBox())!;
    expect(resting.height, "an empty composer is one line, not two").toBeLessThan(34);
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

// ---------------------------------------------------------------------------------------------
// THE FLOATING DOOR (passage-door design §3A/§3B). Three scenes about states no unit test can
// decide: a real pointer travelling between two elements, two transients that must never be up at
// once, and a key this page's four other listeners already argue over.
// ---------------------------------------------------------------------------------------------

// HOVER IS THE OTHER RAISE (§3A), and it is the one that needs a real pointer. The door and the
// mark are different elements, so a pointer crossing between them fires a leave on the first
// before an enter on the second -- and the door is positioned so the two boxes TOUCH, with the
// visible gap made of the door's own transparent padding, precisely so that crossing never lands
// on the paragraph in between. jsdom can assert the handler's logic; only a browser can assert
// that the geometry lets a reader reach the sheet at all.
test("hovering a mark raises the door, and the pointer can travel into it without losing it", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-door-hover-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "Insulin is a peptide hormone worth discussing.";
    expect(append(session, "A first paragraph nobody has discussed.\n\n" + PROSE)).toBe(2);
    const thread = comment(session, handleFor(session, PROSE), "What does this mean?");
    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);
    await expect(page.locator(".zoom-door")).toBeHidden();

    // NO CARET AT ALL -- `hover()` moves the pointer and nothing else, so this is the hover raise
    // on its own. A scene that clicked first would be re-testing the caret raise.
    await page.locator("#editor .zthread").hover();
    await expect(page.locator(".zoom-door")).toBeVisible();
    expect(await page.evaluate(() => window.getSelection()?.isCollapsed === true
      && window.getSelection()?.anchorNode !== null
      && (window.getSelection()!.anchorNode as Node).parentElement?.closest(".zthread") != null),
      "no caret was placed: this is hover alone").toBe(false);
    await page.screenshot({ path: info.outputPath("zoom-door-hover.png") });

    // THE JOURNEY, IN REAL STEPS. `mouse.move` with steps interpolates, so every intermediate
    // point is delivered as a real `pointerover` -- which is exactly what a gap between the two
    // boxes would break, and what a `hover()` teleport would hide.
    const to = await page.locator(".zoom-door-sheet").boundingBox();
    await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, { steps: 12 });
    await expect(page.locator(".zoom-door"), "the door survives the pointer reaching it")
      .toBeVisible();
    await page.mouse.down();
    await page.mouse.up();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);

    // AND HOVERING UNMARKED PROSE LOWERS IT AGAIN. Settled, not polled: a retrying matcher on a
    // hidden element would wait out a door that was on its way down for some other reason.
    await page.keyboard.press("Escape");
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#?$/);
    await page.locator("#editor > p").first().hover();
    await page.waitForTimeout(300);
    expect(await page.locator(".zoom-door").evaluate((el) => (el as HTMLElement).hidden),
      "unmarked prose has no door").toBe(true);
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// THE TWO FLOATS ARE DISJOINT BY CONSTRUCTION, NOT BY Z-INDEX (§3A). The selection float shows on
// a RANGE; the door shows on a COLLAPSED caret; a selection is never a caret. This asserts the
// state machine rather than the stacking: at every step exactly one of the two is up, and the
// transition between them is a real drag and a real click, because that is the only thing that
// moves a browser's Selection between those two states.
//
// A Z-INDEX GATE WOULD NOT CATCH THE DEFECT THIS PREVENTS. If the door ever raised on a range, the
// two sheets would both be correct-looking, both painted, and one would sit on top of the other --
// which reads as a bug in the LOSER's placement, not as a raise-condition error. Counting them is
// what names the real fault.
test("the selection float and the passage door are never up at the same time", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-door-disjoint-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "Insulin is a peptide hormone worth discussing.";
    expect(append(session, PROSE)).toBe(1);
    comment(session, handleFor(session, PROSE), "What does this mean?");
    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);

    const up = async () => {
      await settled(page);
      return page.evaluate(() => ({
      float: document.querySelector<HTMLElement>(".zoom-float")?.hidden === false,
      door: document.querySelector<HTMLElement>(".zoom-door")?.hidden === false,
      }));
    };
    expect(await up(), "at rest neither is up").toEqual({ float: false, door: false });

    // A CARET IN THE MARK: the door, and only the door.
    await clickMarkText(page);
    await expect(page.locator(".zoom-door")).toBeVisible();
    expect(await up(), "a caret is the door's state alone").toEqual({ float: false, door: true });
    await page.screenshot({ path: info.outputPath("zoom-door-caret-only.png") });

    // A RANGE OVER THE VERY SAME MARK: the selection float, and only the selection float. The
    // pointer ends the drag resting ON the mark, so a door that also watched hover would be up
    // here too -- which is the collision this rules out.
    await selectPhrase(page, "peptide hormone");
    await expect(page.locator(".zoom-float")).toBeVisible();
    expect(await up(), "a selection is the float's state alone").toEqual({ float: true, door: false });
    await page.screenshot({ path: info.outputPath("zoom-float-range-only.png") });

    // AND BACK. Collapsing the selection inside the mark returns the door and dismisses the float.
    await clickMarkText(page);
    await expect(page.locator(".zoom-door")).toBeVisible();
    expect(await up(), "collapsing hands the state back").toEqual({ float: false, door: true });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// ESCAPE IS NOT THE DOOR'S KEY, AND THE ABSENCE OF A LISTENER IS THE DECISION (§3A, W9).
//
// This page runs a four-party Escape handshake -- `select.ts` (document, CAPTURE), the composer's
// textarea (bubble), `main.ts`'s level router (document, bubble) and `links.ts:315` (the editor
// host, CAPTURE). Two of those four are on `document`, and a silent ordering bug shipped here
// once already. W9 dismisses one LAYER per press, innermost first, and a layer is something the
// reader is acting INSIDE: a composer holding an unsent draft, a float holding a pending command.
// This door holds nothing. It is raised by where the caret and the pointer are, and it leaves the
// moment either moves -- its own raise condition inverted, rather than a dismissal to ask for.
//
// AND TAKING ESCAPE WOULD COST SOMETHING REAL, which is what this scene measures. §2 made a caret
// in marked text ORDINARY, so a reader who has just clicked a discussed sentence is in exactly the
// state that raises this door. A listener here would eat their first Escape: climbing out of a
// passage would take two presses in marked text and one everywhere else.
//
// A WEAKER GATE -- "the level still changed" -- WOULD PASS UNDER A LISTENER that closed the door
// WITHOUT calling preventDefault, and that door would still be wrong: it would vanish under a key
// that means "go up", leaving nothing to click on the way back. Both halves are read.
test("Escape belongs to the levels, not to the door: the door is not a layer", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-door-escape-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "Insulin is a peptide hormone worth discussing.";
    expect(append(session, PROSE)).toBe(1);
    const thread = comment(session, handleFor(session, PROSE), "What does this mean?");
    await zoomReady(page, session);

    // AT LEVEL 0 THE DOOR STAYS UP. `router.up()` returns false at the document, so nothing else
    // on the page answers this key -- which makes it the clean read of whether the door does.
    await raiseDoor(page);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    expect(await page.locator(".zoom-door").evaluate((el) => (el as HTMLElement).hidden),
      "a hover/caret transient is not a layer Escape dismisses").toBe(false);
    expect(new URL(page.url()).hash).toMatch(/^#?$/);
    await page.screenshot({ path: info.outputPath("zoom-door-survives-escape.png") });

    // AND AT LEVEL 2, WHERE THE KEY HAS SOMEWHERE TO GO, THE FIRST PRESS IS STILL THE ROUTER'S.
    // The caret is left in the mark by the raise, so this is precisely the state a fifth listener
    // would have stolen: one press, one level.
    await page.locator(".zoom-door-sheet").click();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);
    await page.keyboard.press("Escape");
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#?$/);
    await expect(page.locator("#editor")).toBeVisible();
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// ==== LEVEL 2's OWN CHROME (board 2B8-0) ====================================================
//
// Four things arrive together -- a way back in the gutter, `Reply` beside the reply door, Resolve
// in the foot, and a foot that pins -- and NONE of them can be gated anywhere but here. Each is
// either a fact about geometry (what stays on screen when the page scrolls) or a fact about the
// whole wiring from a click, through `main.ts`, into a served record. `main.ts` is an entry script
// no unit test executes.

/**
 * THE WAY BACK NAMES ITS DESTINATION, AND THE KEY BESIDE IT.
 *
 * A WEAKER VERSION WOULD NOT CATCH IT. Asserting the control merely EXISTS at Level 2 passes with
 * it reading "Back" -- and "Back" is the thing this control is not, because a reader choosing
 * whether to leave is choosing where to go. So the label is asserted against the crumb's own parent
 * segment, and the branch case is asserted separately, because at Level 2 the parent happens to be
 * the record and any wrong rule that reaches for the record would pass there.
 */
test("the gutter names where back goes, prints its key, and is absent at Level 0", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-back-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "Insulin is a peptide hormone, and the gutter is empty beside it.";
    expect(append(session, PROSE)).toBe(1);
    const thread = comment(session, handleFor(session, PROSE), "Which cells make it?");
    replyAs(session, "archivist", thread, "The beta cells of the pancreas.");
    const turn = replyHandleFor(session, "The beta cells of the pancreas.");
    replyToTurn(session, "nik", turn, "And what triggers the release?");

    await zoomReady(page, session);
    const back = page.locator("#zoom-back .zoom-back");

    // LEVEL 0: `router.up()` returns false here, so a control would be a door onto nothing.
    await expect(back).toBeHidden();

    await clickDoor(page);
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);

    // LEVEL 2: the parent is the record, and the record is what it says.
    await expect(back).toBeVisible();
    await expect(back.locator(".zoom-back-label")).toHaveText("r");
    await expect(back.locator(".zoom-back-key")).toHaveText("esc");
    await expect(back).toHaveAttribute("aria-label", "Back to r");
    // ...and it really is in the GUTTER: entirely to the left of the reading column, in the space
    // the retired margin left. A control that named the right place from inside the measure would
    // pass every assertion above and have narrowed the text to do it.
    const geometry = await page.evaluate(() => {
      const rect = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
      const control = rect("#zoom-back .zoom-back");
      const column = rect("#zoom-convo-body");
      return { controlRight: control.right, columnLeft: column.left, columnWidth: column.width };
    });
    expect(geometry.controlRight, "the way back sits left of the reading column")
      .toBeLessThanOrEqual(geometry.columnLeft);
    await page.screenshot({ path: info.outputPath("zoom-back-level-2.png") });

    // LEVEL 3: the parent is the CONVERSATION now, not the record -- the one case that separates
    // "the crumb's parent" from "the record".
    await page.locator(".zoom-turn-replies").first().click();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#t/${turn}`);
    await expect(back).toBeVisible();
    await expect(back.locator(".zoom-back-label")).not.toHaveText("r");
    await expect(back.locator(".zoom-back-label")).toContainText("Insulin is a peptide hormone");

    // AND IT IS THE SAME ACT AS ESCAPE. Activating it climbs exactly one level, to the
    // conversation -- not out of the record and not two levels at once.
    await back.click();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);
    await expect(back.locator(".zoom-back-label")).toHaveText("r");
    /*
     * ...AND THE RECORD IS STILL THE RECORD, WHICH IS A SEPARATE DEFECT THIS FOUND.
     *
     * This page is served from `/<record>/zoom/`, and `bootShell`'s record navigator read that
     * path on every popstate as a record named `<record>/zoom`. So every climb -- Escape's as much
     * as this control's -- looked like a swap to a record nothing holds, and the page tore the
     * editor down and re-mounted it under that name. It was invisible because no gate on this page
     * had ever printed the record's name AFTER a history move; the way back does, in the gutter.
     * Fixed by `ShellBootOptions.routePath` (boot.ts), and this is the assertion that keeps it
     * fixed -- the crumb's record segment, read after a climb rather than before one.
     */
    await expect(page.locator(".zoom-crumb-record")).toHaveText("r");
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

/**
 * `Reply` MAKES A BRANCH, AND THE PROOF IS IN THE RECORD.
 *
 * A WEAKER VERSION WOULD NOT CATCH IT, and this one has three teeth. Asserting the composer's
 * placeholder changed proves only that a label was written; asserting a reply landed proves only
 * that the composer works, which `the composer answers the open conversation` already gates. What
 * makes this scene decisive is that the sent reply is NOT at Level 2 afterwards -- it is behind a
 * door that did not exist before, which is what "a branch" means -- and that `zettel read
 * --comments` says the record itself holds the edge.
 */
test("Reply on a turn targets the composer there, and sending makes a branch", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-reply-gesture-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "A paragraph with one answer and one question about it.";
    expect(append(session, PROSE)).toBe(1);
    const thread = comment(session, handleFor(session, PROSE), "Which signal dominates?");
    replyAs(session, "archivist", thread, "The dominant signal is insulin.");
    const turn = replyHandleFor(session, "The dominant signal is insulin.");

    await zoomReady(page, session);
    await clickDoor(page);
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);

    const body = page.locator("#zoom-convo-body");
    const field = page.locator("#zoom-composer .zoom-composer-input");
    await expect(body.locator(".zoom-turn")).toHaveCount(2);
    // NO DOOR YET. The branch this scene makes must not already exist, or every assertion below
    // is measuring the fixture.
    await expect(body.locator(".zoom-turn-replies")).toHaveCount(0);
    // `data-placeholder`, NOT `placeholder`. This scene was written against the textarea composer;
    // the field is a contenteditable now, which has no `placeholder` attribute at all -- the
    // resting sentence is CSS content keyed off this attribute (see `.zoom-composer-input::before`).
    await expect(field).toHaveAttribute("data-placeholder", "Reply…");

    // The Reply under the ARCHIVIST's turn, which is the second one -- picking the second is what
    // makes "the turn it sits under" a real claim rather than "the first turn".
    const reply = body.locator(".zoom-turn").nth(1).locator(".zoom-turn-reply");
    await expect(reply).toHaveText("Reply");
    await reply.click();

    // ONE GESTURE, NOT TWO: the composer is targeted AND has the caret.
    await expect(field).toHaveAttribute("data-placeholder", "Reply to archivist…");
    await expect(field).toBeFocused();
    await page.screenshot({ path: info.outputPath("zoom-reply-targeted.png") });

    const before = txnNames(session.rec);
    const BRANCHED = "Only after a meal, surely?";
    await page.keyboard.type(BRANCHED);
    await page.keyboard.press("Enter");

    // THE RECORD HOLDS THE EDGE. `--comments` prints `in-reply-to` for a branch member; a reply
    // that went top-level instead would still be in the record and still render on this page.
    await expect.poll(() => txnNames(session.rec).length, { timeout: 10_000 })
      .toBeGreaterThan(before.length);
    await expect.poll(
      () => zettel(["read", session.rec, "--comments"], session.home).stdout,
      { timeout: 10_000 },
    ).toContain(BRANCHED);

    /*
     * ...AND IT IS A BRANCH MEMBER, ASSERTED AGAINST THE PROJECTION RATHER THAN A RENDERING.
     *
     * The first draft of this looked for `turn`'s handle on the sent reply's own line of
     * `zettel read --comments`, and that is not where the CLI puts it: a member answering its
     * branch root carries no ` ↳ reply=` pointer at all, because the GROUPING is the statement
     * (reading.ts's `foldBranches` path). The structure is read here instead through the page's
     * own projection of `inReplyTo` -- the same `foldBranches` the CLI uses -- which is a
     * structure and not a pretty-printer: a door that did not exist before, carrying THIS turn's
     * handle, with the reply behind it and gone from the level above.
     */
    await expect(body.locator(".zoom-turn")).toHaveCount(2);
    const door = body.locator(".zoom-turn-replies");
    await expect(door).toHaveCount(1);
    await expect(door).toHaveText("1 reply ›");
    expect(await door.evaluate((el) => (el as HTMLElement).dataset["turn"])).toBe(turn);
    await expect(body, "a branch member belongs one level down").not.toContainText(BRANCHED);

    // THE ACT IS FINISHED WHEN THE REPLY LANDS. Leaving the composer pointed at that turn would
    // file the NEXT message into the same branch without the reader choosing it again.
    await expect(field).toHaveAttribute("data-placeholder", "Reply…");

    // ...and the branch is one click away, with the reply in it.
    await door.click();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#t/${turn}`);
    await expect(page.locator("#zoom-convo-body")).toContainText(BRANCHED);
    await page.screenshot({ path: info.outputPath("zoom-reply-branched.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

/**
 * RESOLVE, IN THE FOOT, BESIDE THE REASON -- and it reaches the record.
 *
 * This reverses a retirement: spec §5 said "No Resolve." and §9 listed it among the acts this
 * design retires. Julian ruled it back on 2026-09-09 and both sections are amended, so this gate
 * and the spec now say the same thing.
 *
 * A WEAKER VERSION WOULD NOT CATCH IT. Asserting the control disappears after a click passes if it
 * merely hid itself and wrote nothing -- which is the exact failure mode of a `.txn.ops` read on a
 * builder that returns a bare Transaction. `zettel read --comments` is what makes it real.
 */
test("Resolve sits beside the debt in the foot, and finishes the conversation", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-resolve-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "A paragraph whose conversation is about to be finished.";
    expect(append(session, PROSE)).toBe(1);
    const thread = comment(session, handleFor(session, PROSE), "Is this settled?");
    replyAs(session, "nik", thread, `@${session.seat} I think so.`);

    await zoomReady(page, session);
    await clickDoor(page);
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);

    const footRow = page.locator("#zoom-foot-row");
    const resolve = footRow.locator(".zoom-foot-resolve");
    await expect(footRow).toBeVisible();
    await expect(resolve).toBeVisible();
    // THE ACT BESIDE ITS REASON, ON ONE ROW. Both on the same element is the whole placement claim;
    // asserting each is visible somewhere on the page would pass with them a screen apart.
    await expect(footRow.locator(".zoom-foot-owed")).toHaveText("waiting on you");
    await expect(footRow.locator(".zoom-foot-reason")).toContainText("nik named you");
    // ...AND NOT IN THE COMPOSER, because resolving is not a way of writing.
    await expect(page.locator("#zoom-composer .zoom-foot-resolve")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("zoom-foot-resolve.png") });

    const before = txnNames(session.rec);
    await resolve.click();

    await expect.poll(() => txnNames(session.rec).length, { timeout: 10_000 })
      .toBeGreaterThan(before.length);
    await expect.poll(
      () => zettel(["read", session.rec, "--comments"], session.home).stdout,
      { timeout: 10_000 },
    ).toContain("[resolved]");
    // The act disappearing is the only feedback a resolve gets, and it must follow the record
    // rather than the click.
    await expect(resolve).toBeHidden();
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

/**
 * THE FOOT PINS, AND SO DOES THE HEADER -- the two things that must never leave a long thread.
 *
 * A WEAKER VERSION WOULD NOT CATCH IT. Asserting the foot is `visible` after a scroll passes on a
 * page that did not scroll at all, and passes again on one where the foot merely happens to be the
 * last thing in a short document. So the scroll is asserted non-zero first (the same honesty
 * `pinnedAfterScroll` above needed), and the foot's own bottom edge is measured against the
 * WINDOW's -- which is what "pinned" actually means and what a foot in ordinary flow would fail.
 */
test("on a long thread the foot pins to the window while the passage holds the top", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-foot-pin-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "A paragraph with a very long conversation hanging off it.";
    expect(append(session, PROSE)).toBe(1);
    const thread = comment(session, handleFor(session, PROSE), "The opening question.");
    for (let i = 0; i < 16; i += 1) {
      replyAs(session, i % 2 === 0 ? "nik" : "archivist", thread,
        `Turn ${i + 1}: a paragraph long enough that this thread runs well past one screen.`);
    }

    await zoomReady(page, session);
    await clickDoor(page);
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);
    await expect(page.locator("#zoom-convo-body .zoom-turn")).toHaveCount(17);

    const measured = await page.evaluate(() => {
      window.scrollTo(0, 1200);
      const rect = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
      const passage = rect("#zoom-passage");
      const foot = rect("#zoom-level-foot");
      const bar = rect("#zoom-topbar");
      return {
        scrolled: window.scrollY,
        passageTop: passage.top,
        barBottom: bar.bottom,
        footBottom: foot.bottom,
        viewport: window.innerHeight,
        backTop: rect("#zoom-back .zoom-back").top,
      };
    });
    // The page really moved. Without this the two edges below are simply where they started.
    expect(measured.scrolled, "the fixture must actually scroll").toBeGreaterThan(600);
    // The header still meets the bar, and the foot still meets the window's lower edge.
    expect(Math.abs(measured.passageTop - measured.barBottom), "the passage holds under the bar")
      .toBeLessThanOrEqual(1);
    expect(Math.abs(measured.footBottom - measured.viewport), "the foot holds at the window's foot")
      .toBeLessThanOrEqual(1);
    // ...and the way back came with them, rather than scrolling off the top with the first turn.
    expect(measured.backTop).toBeGreaterThan(measured.barBottom - 1);
    expect(measured.backTop).toBeLessThan(measured.viewport / 2);
    await page.screenshot({ path: info.outputPath("zoom-foot-pinned.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// THE PASSAGE TRAVELS BETWEEN LEVELS (spec §11, board `2DQ-0`) -- and this is the ONLY place it
// can be proven. `travel.test.ts` gates every decision the module makes before it reaches a
// browser (which edges travel, the FLIP arithmetic, the union of a multi-fragment mark), but jsdom
// implements neither layout nor the Web Animations API, so `getBoundingClientRect()` is all zeroes
// and `Element.prototype.animate` does not exist there. The flight itself is a browser fact.
//
// WHY A SPY AND NOT `document.getAnimations()`. Reading the live animation list races the flight:
// at 240ms a slow CI box can finish it before the assertion runs, and the scene would go green for
// the wrong reason on a fast one and red for the wrong reason on a slow one. Wrapping `animate`
// records what was ASKED FOR, which is the claim under test and is not time-dependent.
const spyOnFlights = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    const flights: { target: string; from: string }[] = [];
    (window as unknown as { __flights: typeof flights }).__flights = flights;
    const original = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, keyframes, options) {
      const frames = Array.isArray(keyframes) ? keyframes : [];
      const first = frames[0] as { transform?: string } | undefined;
      if (typeof first?.transform === "string") {
        flights.push({ target: this.className, from: first.transform });
      }
      return original.call(this, keyframes as Keyframe[], options);
    };
  });
};

const flightsOf = (page: Page) => page.evaluate(() =>
  (window as unknown as { __flights: { target: string; from: string }[] }).__flights
    .filter((f) => f.target.includes("zoom-convo-passage")));

test("the passage travels from the mark into the header when a conversation opens", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-travel-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    // PADDING ABOVE THE PASSAGE IS LOAD-BEARING. The travel's whole subject is the distance the
    // passage covers; a mark in the first paragraph starts near where the header lands, and a
    // flight of a few pixels would pass an assertion that the transform merely exists while
    // telling us nothing. Six paragraphs put real distance between the two.
    const PROSE = "Insulin is a peptide hormone worth discussing.";
    const filler = Array.from({ length: 6 }, (_, i) => `Paragraph ${i} which nobody discussed.`);
    expect(append(session, filler.join("\n\n") + "\n\n" + PROSE)).toBe(7);
    comment(session, handleFor(session, PROSE), "What does this mean?");
    await spyOnFlights(page);
    await zoomReady(page, session);
    await expect(page.locator("#editor .zthread")).toHaveCount(1);

    expect(await flightsOf(page), "nothing travels on the first paint").toEqual([]);

    const markBox = (await page.locator("#editor .zthread").boundingBox())!;
    await clickDoor(page);
    await expect(page.locator("#zoom-conversation")).toBeVisible();

    const flights = await flightsOf(page);
    expect(flights.length, "the header travelled exactly once").toBe(1);

    // THE TRANSFORM CARRIES THE HEADER BACK TO THE MARK, and both halves are read. A gate that
    // only asserted "a transform was requested" would pass against `translate(0px, 0px) scale(1)`
    // -- an animation that runs, costs a frame budget, and moves nothing.
    const from = flights[0]!.from;
    const [, dx, dy, scale] = from.match(
      /^translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\((-?[\d.]+)\)$/,
    )!;
    const headerBox = (await page.locator(".zoom-convo-passage").boundingBox())!;
    expect(Math.abs(Number(dy)), "the flight covers the real distance down the page").toBeGreaterThan(100);

    // SCALE IS THE MEASURED WIDTH RATIO, and asserting the ratio rather than a DIRECTION is the
    // point. The first draft of this scene asserted `scale < 1` -- "the passage grows into the
    // header" -- and went red against correct code, because a thread minted through the CLI is
    // anchored to a BLOCK: its mark spans the whole text column, which is exactly as wide as the
    // header, so the honest scale is 1. §11's "a phrase in a paragraph" is the selection-anchored
    // case; a block-anchored passage travels in position only, and that is right, not a shortfall.
    expect(Number(scale)).toBeCloseTo(markBox.width / headerBox.width, 2);

    // The opening frame must land ON the mark: header position plus the offset is where the mark was.
    expect(headerBox.y + Number(dy)).toBeCloseTo(markBox.y, 0);
    expect(headerBox.x + Number(dx)).toBeCloseTo(markBox.x, 0);

    // THE FLIGHT IS STILL VISIBLY IN FLIGHT AT ITS HALFWAY POINT, and this gate exists because its
    // absence let the defect ship three times. Every earlier assertion here was about the flight's
    // GEOMETRY -- that a transform was requested, that it lands on the mark, that the scale is the
    // width ratio -- and all of them passed while the reader saw nothing at all, because the curve
    // spent 95% of the distance in the first half. Measured on a real record before the fix:
    //   t=0    scale(1.184) translate(-56px, -4.9px)
    //   t=120  scale(1.010) translate(-3.0px, -0.27px)
    // Geometry is not perceptibility. This reads the curve where the eye actually is.
    const midway = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>(".zoom-convo-passage")!;
      const [flight] = el.getAnimations();
      if (flight === undefined) return null;
      const timing = flight.effect!.getTiming();
      flight.pause();
      flight.currentTime = (timing.duration as number) / 2;
      const half = getComputedStyle(el).transform;
      flight.finish();
      const m = half.match(/matrix\(([-\d.]+), 0, 0, [-\d.]+, ([-\d.]+), ([-\d.]+)\)/);
      return m === null ? null : { scale: Number(m[1]), x: Number(m[2]) };
    });
    expect(midway, "the flight is a real animation with a duration").not.toBeNull();
    // At the halfway point it must still be MEANINGFULLY short of home. Against the fade curve
    // this read 0.055 of the opening offset -- 94.5% arrived, which is what "no transition" was.
    const openingX = Math.abs(Number(dx));
    expect(Math.abs(midway!.x) / openingX, "still visibly travelling at the halfway point")
      .toBeGreaterThan(0.15);

    await page.screenshot({ path: info.outputPath("zoom-travel-landed.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

test("reduced motion opens the conversation with no flight at all", async ({ page }) => {
  const session = await startSession({ prefix: "zoom-travel-still-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "Insulin is a peptide hormone worth discussing.";
    const filler = Array.from({ length: 6 }, (_, i) => `Paragraph ${i} which nobody discussed.`);
    expect(append(session, filler.join("\n\n") + "\n\n" + PROSE)).toBe(7);
    comment(session, handleFor(session, PROSE), "What does this mean?");
    await spyOnFlights(page);
    await zoomReady(page, session);
    await clickDoor(page);

    // THE END STATE IS UNCHANGED, WHICH IS THE ACTUAL REQUIREMENT (§11). Asserting only "no
    // flight" would pass against a build where reduced motion broke the level change outright.
    await expect(page.locator("#zoom-conversation")).toBeVisible();
    await expect(page.locator(".zoom-convo-passage")).toHaveText(PROSE);
    expect(await flightsOf(page), "reduced motion asks for no animation at all").toEqual([]);
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// THE REGRESSION THIS SCENE EXISTS FOR, in the owner's own words: "the passage travel isn't
// happening." It was happening -- on phrase-level marks. A passage carrying TWO conversations
// routes to Level 1 (`levelForPassage`), and `directionOf` used to return null for the document ->
// passage edge, so paragraph marks cut while phrase marks flew. The reader sees one gesture
// behaving two ways, on a count nothing on screen shows them.
//
// TWO CONVERSATIONS ON ONE PASSAGE IS THE WHOLE FIXTURE. A scene with one thread lands at Level 2
// and passes against the defect -- which is exactly why the original travel gate, which used one,
// stayed green through the release that shipped it.
test("a passage with two conversations travels too, though it opens Level 1", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-travel-l1-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "Insulin is a peptide hormone worth discussing at length.";
    const filler = Array.from({ length: 6 }, (_, i) => `Paragraph ${i} which nobody discussed.`);
    expect(append(session, filler.join("\n\n") + "\n\n" + PROSE)).toBe(7);
    const block = handleFor(session, PROSE);
    comment(session, block, "What does this mean?");
    comment(session, block, "And a second question about the same words.");
    await spyOnFlights(page);
    await zoomReady(page, session);

    const markBox = (await page.locator("#editor .zthread").first().boundingBox())!;
    await clickDoor(page);

    // LEVEL 1, WHICH IS THE POINT. Asserting only that a flight happened would pass at Level 2 and
    // tell us nothing about the edge that was broken.
    await expect(page.locator("#zoom-passage-list")).toBeVisible();
    expect(page.url()).toContain("#p/");

    const flights = await flightsOf(page);
    expect(flights.length, "the passage travelled into Level 1's header").toBe(1);
    const [, dx, dy] = flights[0]!.from.match(
      /^translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\((-?[\d.]+)\)$/,
    )!;
    const headerBox = (await page.locator(".zoom-convo-passage").boundingBox())!;
    expect(Math.abs(Number(dy)), "and it covered the real distance").toBeGreaterThan(100);
    expect(headerBox.y + Number(dy)).toBeCloseTo(markBox.y, 0);
    expect(headerBox.x + Number(dx)).toBeCloseTo(markBox.x, 0);

    await page.screenshot({ path: info.outputPath("zoom-travel-level-1.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// No padding ABOVE the passage. The outgoing prose, rather than distance travelled, must make
// this read as a descent. Click and wind the real animations in one browser task so no wall-clock
// race can let a 240ms effect finish before we inspect it.
for (const destination of ["conversation", "passage"] as const) {
  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    test(`top-of-document descent to ${destination}: ${reducedMotion}`, async ({ page }, info) => {
      const session = await startSession({ prefix: "zoom-falls-away-", seat: "agent" });
      const quiet = quietPage(page);
      try {
        await page.emulateMedia({ reducedMotion });
        await page.setViewportSize({ width: 1440, height: 900 });
        const PROSE = "Insulin is a peptide hormone worth discussing.";
        append(session, `${PROSE}\n\nThe rest of the document stays where it was.\n\nAnd this paragraph falls away with it.`);
        const block = handleFor(session, PROSE);
        const thread = comment(session, block, "What does this mean?");
        replyAs(session, "nik", thread, "A historical reply, already here before the zoom.");
        if (destination === "passage") comment(session, block, "A second conversation here.");
        await zoomReady(page, session);
        await raiseDoor(page);
        const run = await page.evaluate(() => {
          const editor = document.querySelector<HTMLElement>("#editor")!;
          const prose = editor.querySelectorAll("p")[1]!;
          const before = prose.getBoundingClientRect().toJSON();
          document.querySelector<HTMLButtonElement>(".zoom-door-sheet")!.click();
          const body = document.querySelector<HTMLElement>("#zoom-convo-body")!;
          const rule = document.querySelector<HTMLElement>(".zoom-convo-rule")!;
          const header = document.querySelector<HTMLElement>(".zoom-convo-passage")!;
          const flight = header.getAnimations()[0];
          const opening = (flight?.effect as KeyframeEffect | undefined)?.getKeyframes()[0]?.transform ?? null;
          const animations = [editor, body, rule, header].flatMap((el) => el.getAnimations());
          const frame = (el: HTMLElement) => {
            const s = getComputedStyle(el);
            return { opacity: s.opacity, transform: s.transform, display: s.display };
          };
          const at = (time: number) => {
            for (const a of animations) { a.pause(); a.currentTime = time; }
            return { editor: frame(editor), body: frame(body), rule: frame(rule) };
          };
          const first = at(0);
          const middle = at(120);
          const during = prose.getBoundingClientRect().toJSON();
          const inert = editor.inert;
          const waiting = at(299);
          const rising = at(340);
          const end = at(600);
          for (const a of animations) a.finish();
          return { opening, before, during, inert, first, middle, waiting, rising, end };
        });
        expect(page.url()).toContain(destination === "conversation" ? "#c/" : "#p/");
        if (reducedMotion === "no-preference") {
          const dy = run.opening!.match(/^translate\([^,]+, (-?[\d.]+)px\)/)![1]!;
          expect(Math.abs(Number(dy)), "the short flight this fixture exists to exercise").toBeLessThan(20);
          expect(run.first.editor.display).not.toBe("none");
          expect(run.first.editor.opacity).toBe("1");
          expect(Number(run.middle.editor.opacity)).toBeGreaterThan(0);
          expect(Number(run.middle.editor.opacity)).toBeLessThan(1);
          // THE DOCUMENT MOVES SIDEWAYS AND ONLY SIDEWAYS. This assertion used to be
          // `toEqual(run.before)` -- "it holds still", per §11 as first written. §11 §A amends
          // that: the document drifts one `--drift` to the left as it goes, so the reader can tell
          // a descent from a climb. What must NOT change is everything else, and that is the half
          // worth keeping: no vertical movement, no reflow, no width change. A reader's eye is on
          // this prose at the moment they click, and a line that jumps up or rewraps under them is
          // the thing the original assertion was really protecting against.
          expect(run.during.y, "no vertical movement under the reader").toBe(run.before.y);
          expect(run.during.width, "no reflow").toBe(run.before.width);
          expect(run.during.height, "no reflow").toBe(run.before.height);
          expect(run.before.x - run.during.x, "it has drifted left, part-way to --drift")
            .toBeGreaterThan(0);
          expect(run.before.x - run.during.x).toBeLessThan(24);
          expect(run.inert).toBe(true);
          expect(run.waiting.rule.transform).toBe("matrix(0, 0, 0, 1, 0, 0)");
          if (destination === "conversation") {
            expect(run.waiting.body.opacity).toBe("0");
            // 24 across as well as 6 down, since §11 §A: the arriving level comes in from the
            // right. The 6px rise is unchanged; the lateral offset is what says which direction.
            expect(run.waiting.body.transform).toBe("matrix(1, 0, 0, 1, 24, 6)");
            expect(Number(run.rising.body.opacity)).toBeGreaterThan(0);
            expect(Number(run.rising.body.opacity)).toBeLessThan(1);
          }
        } else {
          expect(run.opening).toBeNull();
          expect(run.first.editor.display).toBe("none");
          expect(run.first.body.opacity).toBe("1");
          expect(run.first.body.transform).toBe("none");
          expect(run.first.rule.transform).toBe("none");
        }
        await expect(page.locator("#editor")).not.toHaveAttribute("data-falling");
        await expect(page.locator("#editor")).toBeHidden();
        await expect(page.locator("#zoom-conversation")).not.toHaveAttribute("data-zoom-arrival");
        await expect(page.locator(".zoom-convo-passage")).toHaveText(PROSE);
        await expect(page.locator(".zoom-convo-rule")).toHaveCSS("transform", "none");
        if (destination === "conversation") {
          await expect(page.locator("#zoom-convo-body")).toHaveCSS("opacity", "1");
          await expect(page.locator("#zoom-convo-body")).toHaveCSS("transform", "none");
          await expect(page.locator("#zoom-convo-body")).toContainText("A historical reply");
        }
        await page.screenshot({ path: info.outputPath(`top-${destination}-${reducedMotion}.png`) });

        // A fresh link to the SAME content is already there on first paint: no delayed history.
        await page.reload();
        await expect(page.locator(".zoom-convo-passage")).toHaveText(PROSE);
        expect(await page.locator("#zoom-conversation").evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
        await expect(page.locator("#zoom-conversation")).not.toHaveAttribute("data-zoom-arrival");
        quiet.assertQuiet();
      } finally { await session.stop(); }
    });
  }
}


test("Suggest from the float refuses unchanged wording, cancels, then files and accepts a decision", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-suggest-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1200, height: 900 });
    expect(append(session, "A sentence with old wording in it.")).toBe(1);
    await zoomReady(page, session);
    await selectPhrase(page, "old wording");
    const float = page.locator(".zoom-float");
    await expect(float.locator("button")).toHaveCount(5);
    await page.getByRole("button", { name: "Suggest a wording", exact: true }).click();
    const field = page.getByRole("textbox", { name: "Replacement wording" });
    await expect(field).toHaveValue("old wording");
    const before = txnNames(session.rec).length;
    await field.press("Enter");
    await expect(float.getByRole("alert")).toContainText("nothing to propose");
    expect(txnNames(session.rec)).toHaveLength(before);
    await field.press("Escape");
    await expect(field).toBeHidden();
    await expect(float).toBeVisible();
    await page.getByRole("button", { name: "Suggest a wording", exact: true }).click();
    await expect(field).toHaveValue("old wording");
    await field.fill("new wording");
    await field.press("Enter");
    await expect(page).toHaveURL(/#c\//);
    const url = page.url();
    const decision = page.locator(".zoom-decision");
    await expect(decision.locator("del")).toHaveText("old wording");
    await expect(decision.locator("ins")).toHaveText("new wording");
    await expect.poll(() => txnNames(session.rec).length).toBe(before + 1);
    await expect(float).toBeHidden();
    await settled(page);
    await page.screenshot({ path: info.outputPath("zoom-suggestion-pending.png") });
    await page.keyboard.press("Escape");
    await expect(page.locator("#editor del.zsuggest")).toHaveText("old");
    await expect(page.locator("#editor ins.zsuggest")).toHaveText("new");
    await expect(page.locator("#editor ins.zsuggest")).toHaveCSS("text-decoration-color", "rgb(46, 97, 82)");
    await page.goto(url);
    await expect(decision.getByRole("button", { name: "Accept", exact: true })).toBeVisible();
    await decision.getByRole("button", { name: "Accept", exact: true }).click();
    await expect(decision).toHaveText(`suggested wording · accepted by ${session.seat}`);
    await expect.poll(() => txnNames(session.rec).length).toBe(before + 2);
    await page.keyboard.press("Escape");
    await expect(page.locator("#editor")).toContainText("A sentence with new wording in it.");
    await expect(page.locator("#editor .zsuggest")).toHaveCount(0);
    quiet.assertQuiet();
  } finally { await session.stop(); }
});
