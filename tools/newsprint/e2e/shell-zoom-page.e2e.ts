import { shortcutFor } from "../web/shortcuts.ts";
import { DOCUMENT_FEATURES } from "../web/surfaces.ts";
import { readFileSync } from "node:fs";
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
    .poll(() => page.locator("#editor").evaluate((el) => el instanceof HTMLElement && el.isContentEditable), { timeout: 15_000 })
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
  "#go-back", "#seat", "#connection",
] as const;
// `#birth-receipt` left this list when the front door began landing births on this page: it is
// rendered here now, hidden only until a key note is waiting (front-door.e2e.ts proves it shows).

/** Classic chrome is absent; reply selection tools must be closed on the reading page at rest. */
const ABSENT_SURFACES = [
  "#masthead", "#minimap", "#pane", "#document-region", "#loud-chrome", "#settings",
  ".floating-toolbar.is-open",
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

    await expect(page.locator(".zoom-crumb-library")).toHaveCount(0);
    await expect(page.locator(".zoom-crumb-here")).toHaveText("r");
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
    await expect(page.locator("#editor")).toHaveAttribute("inert", "");
    await expect(page.locator("#zoom-conversation")).toBeVisible();
    await expect(page.locator("#zoom-passage"))
      .toHaveAttribute("aria-label", "Paragraph 25 of the long reading.");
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
      .toHaveCount(1 + DOCUMENT_FEATURES.blocks.size + DOCUMENT_FEATURES.marks.size + 2);
    await page.screenshot({ path: info.outputPath("zoom-selection-float.png") });

    await page.locator(".zoom-float-ask").click();
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#c\/.+/);
    await expect(page.locator("#editor")).toHaveAttribute("inert", "");
    await expect(page.locator("#zoom-conversation")).toBeVisible();
    await expect(page.locator("#zoom-passage"))
      .toHaveAttribute("aria-label", "a phrase worth asking about");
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
    await expect(page.locator("#editor")).toHaveAttribute("inert", "");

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
// (3) SEND, AND THE CARET. Cmd/Ctrl+Enter mints a real reply into a real record over HTTP; and a draft that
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
    const waiting = page.getByRole("button", { name: "1 waiting on you · Open the first waiting conversation", exact: true });
    await expect(waiting).toHaveText("1 waiting on you→");
    for (const [width, theme] of [[1440, "light"], [600, "dark"]] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(theme => { document.documentElement.dataset["colorScheme"] = theme; }, theme);
      await expect(page.locator("html")).toHaveCSS("color-scheme", theme);
      await expect(waiting).toHaveCSS("color", theme === "dark" ? "rgb(238, 232, 220)" : "rgb(26, 23, 18)");
      const box = await waiting.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(28);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`waiting-${theme}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => { document.documentElement.dataset["colorScheme"] = "light"; });
    await waiting.focus();
    await waiting.press("Enter");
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

    // SEND. Cmd/Ctrl+Enter sends; plain Enter belongs to the editor.
    const before = txnNames(session.rec);
    const REPLY = "It reads well enough to me.";
    await typeInComposer(page, REPLY);
    await field.press("ControlOrMeta+Enter");

    await expect(body.locator(".zoom-turn")).toHaveCount(3);
    await expect(body.locator(".zoom-turn").nth(2)).toContainText(REPLY);
    await expect(field).toHaveText("");
    // The reply reached the RECORD, not only the DOM. A turn painted locally with no transaction
    // behind it is exactly what a broken `dispatchRoot` would look like from this side of the wire.
    await expect.poll(() => txnNames(session.rec).length, { timeout: 10_000 })
      .toBeGreaterThan(before.length);
    // And the label is gone: this seat holds the last turn now, and it names nobody.
    await expect(owed).toBeHidden();
    await expect(waiting).toBeHidden();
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
    expect(await page.locator("#editor").evaluate((el) => (el as HTMLElement).inert)).toBe(true);
    expect(await page.locator("#zoom-conversation").evaluate((el) => (el as HTMLElement).hidden))
      .toBe(false);
    // `#zoom-passage`, not `body` (= `#zoom-convo-body`): the passage moved into a permanent
    // sibling of the turns with the passage-door slice's Task 4, because `renderConversation`
    // replaces the turns host's children on every commit and a pinned header cannot survive that.
    await expect(page.locator("#zoom-passage")).toHaveAttribute("aria-label", PROSE);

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

test("at 1440, the sidebar sits open: no tabs, the record marked, and the frame holds its measure", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-sidebar-wide-", seat: "agent" });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    expect(append(session, "A short paragraph for the wide sidebar scene.")).toBe(1);
    await zoomReady(page, session);

    await expect(page.locator("#zoom-sidebar")).toBeVisible();
    await expect(page.locator('#zoom-sidebar [role="tab"], #zoom-sidebar [role="tabpanel"]')).toHaveCount(0);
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
      .poll(() => page.locator("#editor").evaluate((el) => el instanceof HTMLElement && el.isContentEditable), { timeout: 15_000 })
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
    await expect(page.locator("#editor")).toHaveAttribute("inert", "");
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
    await expect(page.locator("#zoom-passage")).toBeVisible();
    await expect(page.locator("#zoom-passage")).toHaveAttribute("aria-label", BLOCK);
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
test("Acts and Show reply return from the document to a hidden draft", async ({ page }) => {
  const session = await startSession({ prefix: "zoom-update-draft-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    const prose = "A document with a conversation.";
    append(session, prose);
    const thread = comment(session, handleFor(session, prose), "A question.");
    replyAs(session, session.seat, thread, "A turn with a draft reply.");
    const turn = replyHandleFor(session, "A turn with a draft reply.");
    // The native initialization script marks the page before its editor mounts.
    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        if (!document.documentElement) return;
        document.documentElement.dataset["host"] = "desktop";
        observer.disconnect();
      });
      observer.observe(document, { childList: true });
    });
    await zoomReady(page, session);
    await page.getByRole("button", { name: "Acts for this record" }).click();
    await expect(page.getByRole("menuitem", { name: "Return to unsent reply" })).toBeHidden();
    await page.keyboard.press("Escape");
    await page.evaluate((turn) => { location.hash = `#t/${turn}`; }, turn);
    const input = page.locator(".zoom-composer-input");
    await input.click();
    await page.keyboard.type("Keep this unsent branch reply.");
    await page.keyboard.press("Escape"); // blur the editor before navigating
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.locator("#zoom-composer")).toBeHidden();
    const prepare = readFileSync("apps/desktop/src/prepare-update.js", "utf8");
    await expect.poll(() => page.evaluate((source) => window.eval(`(${source})(location.href)`), prepare)).toBe("unsent-reply");
    await page.getByRole("button", { name: "Acts for this record" }).click();
    await expect(page.getByRole("menuitem", { name: "Return to unsent reply" })).toBeFocused();
    await page.getByRole("menuitem", { name: "Return to unsent reply" }).click();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#t/${turn}`);
    await expect(input).toHaveText("Keep this unsent branch reply.");
    await expect(input).toBeFocused();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.locator("#zoom-composer")).toBeHidden();
    await page.evaluate(() => window.dispatchEvent(new Event("colophon:show-unsent-reply")));
    await expect.poll(() => new URL(page.url()).hash).toBe(`#t/${turn}`);
    await expect(input).toHaveText("Keep this unsent branch reply.");
    await expect(input).toBeFocused();
    await expect(input).toBeInViewport();
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(input).toHaveText("");
    // The ready check makes the page inert; poll its marker instead of calling it twice.
    await expect.poll(() => page.evaluate((source) =>
      document.documentElement.dataset["colophonUpdating"] === "true" || window.eval(`(${source})(location.href)`) === true,
    prepare)).toBe(true);
    expect(zettel(["read", session.rec, "--comments"], session.home).stdout).toContain("Keep this unsent branch reply.");
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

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
    await page.keyboard.press("ControlOrMeta+Enter");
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

    await page.locator("#editor .zthread").hover();
    await page.waitForTimeout(150);
    expect(await page.locator(".zoom-door").evaluate(el => (el as HTMLElement).hidden)).toBe(true);
    await page.locator("#editor > p").first().hover();
    await page.waitForTimeout(400);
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
 * THE WAY BACK DISCLOSES ITS DESTINATION, AND PRINTS THE KEY BESIDE IT.
 *
 * A WEAKER VERSION WOULD NOT CATCH IT. Asserting the control merely EXISTS at Level 2 passes with
 * it reading "Back" -- and "Back" is the thing this control is not, because a reader choosing
 * whether to leave is choosing where to go. OWNER REVERSAL (2026-09-10): the printed name
 * takes too much space. Keep the information in a hover/focus tooltip and its accessible name.
 * That name is still asserted against the crumb's own parent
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

    // LEVEL 2: the parent is the crumb's record segment, disclosed on request.
    await expect(back).toBeVisible();
    await expect(back).toHaveAccessibleName("Back to r");
    await expect(back.locator(".zoom-back-tooltip")).toHaveText("Back to r");
    await expect(back).toHaveAccessibleName(`Back to ${await page.locator(".zoom-crumb-record").textContent()}`);
    await expect(back.locator(".zoom-back-label")).toHaveCount(0);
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
    const parent = await page.locator(".zoom-crumb-step").last().textContent();
    await expect(back).toHaveAccessibleName(`Back to ${parent}`);
    await expect(back).not.toHaveAccessibleName("Back to r");
    await expect(back.locator(".zoom-back-tooltip")).toContainText("Insulin is a peptide hormone");
    await back.focus();
    await expect(back.locator(".zoom-back-tooltip")).toBeVisible();
    await page.mouse.move(0, 0);
    await back.evaluate((el) => (el as HTMLElement).blur());
    await expect(back.locator(".zoom-back-tooltip")).toBeHidden();
    await back.hover();
    await expect(back.locator(".zoom-back-tooltip")).toBeVisible();

    // AND IT IS THE SAME ACT AS ESCAPE. Activating it climbs exactly one level, to the
    // conversation -- not out of the record and not two levels at once.
    await back.click();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);
    await expect(back).toHaveAccessibleName("Back to r");
    await expect(back.locator(".zoom-back-tooltip")).toHaveText("Back to r");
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

// Sending a turn reply reveals its branch while preserving the record's branch structure.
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
    await page.keyboard.press("ControlOrMeta+Enter");

    // THE RECORD HOLDS THE EDGE. `--comments` prints `in-reply-to` for a branch member; a reply
    // that went top-level instead would still be in the record and still render on this page.
    await expect.poll(() => txnNames(session.rec).length, { timeout: 10_000 })
      .toBeGreaterThan(before.length);
    await expect.poll(
      () => zettel(["read", session.rec, "--comments"], session.home).stdout,
      { timeout: 10_000 },
    ).toContain(BRANCHED);

    // Sending reveals the branch we just answered and keeps the new response visible.
    await expect.poll(() => new URL(page.url()).hash).toBe(`#t/${turn}`);
    await settled(page);
    const sent = body.locator(".zoom-turn").filter({ hasText: BRANCHED });
    await expect(sent).toBeVisible();
    await expect.poll(() => sent.evaluate(el => {
      const box = el.getBoundingClientRect();
      const foot = document.getElementById("zoom-level-foot")!.getBoundingClientRect();
      return box.top >= 60 && box.bottom <= foot.top;
    })).toBe(true);
    await expect(field).toHaveAttribute("data-placeholder", "Reply to archivist…");

    // Back still exposes the branch door, and the record keeps the original branch structure.
    await page.locator(".zoom-back").click();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);
    await expect(body.locator(".zoom-turn-replies")).toHaveText("1 reply ›");
    await expect(body).not.toContainText(BRANCHED);
    await body.locator(".zoom-turn-replies").click();
    await expect(body).toContainText(BRANCHED);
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
test("the debt sits in the foot, Resolve in the send menu, and it finishes the conversation", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-resolve-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const PROSE = "A paragraph whose conversation is about to be finished.";
    append(session, Array.from({ length: 25 }, (_, i) => `Paragraph ${i} makes room to preserve the reading position.`).join("\n\n"));
    expect(append(session, PROSE)).toBe(1);
    const thread = comment(session, handleFor(session, PROSE), "Is this settled?");
    replyAs(session, "nik", thread, `@${session.seat} I think so.`);

    await zoomReady(page, session);
    const offset = await page.locator("#editor .zthread").first().evaluate(el => {
      window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 300);
      return Math.round(window.scrollY);
    });
    expect(offset).toBeGreaterThan(0);
    await clickDoor(page);
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);

    const footRow = page.locator("#zoom-foot-row");
    await expect(footRow).toBeVisible();
    // THE DEBT AND ITS REASON, ON ONE ROW. Both on the same element is the whole placement claim;
    // asserting each is visible somewhere on the page would pass with them a screen apart.
    await expect(footRow.locator(".zoom-foot-owed")).toHaveText("waiting on you");
    await expect(footRow.locator(".zoom-foot-reason")).toContainText("nik named you");
    // THE ACT IS IN THE COMPOSER NOW (2026-09-21), behind the caret beside Send, and the foot row
    // carries none of its own.
    await expect(footRow.locator("button")).toHaveCount(0);
    const resolve = page.locator('#zoom-composer .zoom-composer-menu [data-act="resolve"]');
    await page.locator("#zoom-composer .zoom-composer-more").click();
    await expect(resolve).toBeVisible();
    await page.screenshot({ path: info.outputPath("zoom-send-menu-resolve.png") });

    const before = txnNames(session.rec);
    await resolve.click();

    await expect.poll(() => txnNames(session.rec).length, { timeout: 10_000 })
      .toBeGreaterThan(before.length);
    await expect.poll(
      () => zettel(["read", session.rec, "--comments"], session.home).stdout,
      { timeout: 10_000 },
    ).toContain("[resolved]");
    await expect(resolve).toBeHidden();
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#?$/);
    await expect(page.locator("#editor")).not.toHaveAttribute("data-aperture", "");
    await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBe(offset);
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

// The animation is paused at creation so the perceptibility readings cannot miss its 240ms
// window on a busy machine. We inspect the real editor and real record, never a rendered copy.
for (const destination of ["conversation", "passage"] as const) {
  for (const position of ["top", "scrolled-wrapped"] as const) {
    test(`aperture ${destination}, ${position}: visible crop, pinned identity, reverse and reduced end state`, async ({ page }, info) => {
      const session = await startSession({ prefix: "zoom-aperture-", seat: "agent" });
      const quiet = quietPage(page);
      try {
        await page.setViewportSize({ width: 1440, height: 900 });
        const PROSE = position === "top" ? "Insulin is a peptide hormone worth discussing."
          : "A passage wrapping across several lines must keep every original word and its original line breaks. ".repeat(4).trim();
        const filler = position === "top" ? "" : Array.from({ length: 35 }, (_, i) => `Undiscussed paragraph ${i}.`).join("\n\n") + "\n\n";
        append(session, `${filler}${PROSE}\n\nEverything beyond this passage leaves the window.`);
        const block = handleFor(session, PROSE);
        const thread = comment(session, block, "What does this mean?");
        for (let i = 0; i < 18; i++) replyAs(session, "nik", thread, `Reply ${i}: enough discussion to scroll well past the pinned passage.`);
        if (destination === "passage") {
          // Enough list rows to exercise the same sticky window at Level 1.
          for (let i = 0; i < 20; i++) comment(session, block, `Another conversation ${i}.`);
        }
        await page.addInitScript(() => {
          const flights: Animation[] = [];
          (window as unknown as { apertureFlights: Animation[] }).apertureFlights = flights;
          const original = Element.prototype.animate;
          Element.prototype.animate = function (frames, options) {
            const animation = original.call(this, frames, options);
            if (this.id === "editor") { animation.pause(); animation.currentTime = 0; flights.push(animation); }
            return animation;
          };
        });
        await zoomReady(page, session);
        const offset = await page.evaluate(() => {
          const editor = document.querySelector<HTMLElement>("#editor")!;
          const mark = editor.querySelector<HTMLElement>(".zthread")!;
          (window as unknown as { apertureOriginal: Node | null }).apertureOriginal = mark.firstChild;
          if (mark.getBoundingClientRect().top > 700) window.scrollTo(0, mark.getBoundingClientRect().top + window.scrollY - 300);
          return window.scrollY;
        });
        if (position === "scrolled-wrapped") expect(offset).toBeGreaterThan(500);
        await clickDoor(page);
        await expect.poll(() => page.evaluate(() => (window as unknown as { apertureFlights: Animation[] }).apertureFlights.length)).toBe(1);
        expect(page.url()).toContain(destination === "conversation" ? "#c/" : "#p/");
        const read = async (time: number) => page.evaluate((time) => {
          const editor = document.querySelector<HTMLElement>("#editor")!;
          const flight = (window as unknown as { apertureFlights: Animation[] }).apertureFlights.at(-1)!;
          flight.currentTime = time;
          const s = getComputedStyle(editor);
          const mark = editor.querySelector<HTMLElement>(".zthread")!;
          const rect = mark.getBoundingClientRect();
          let opacity = 1;
          for (let el: HTMLElement | null = mark; el; el = el.parentElement) opacity *= Number(getComputedStyle(el).opacity);
          return { clip: s.clipPath, transform: s.transform, opacity,
            visible: mark.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
            y: rect.y, inert: editor.inert, same: mark.firstChild === (window as unknown as { apertureOriginal: Node }).apertureOriginal };
        }, time);
        const first = await read(0);
        const middle = await read(120);
        await page.screenshot({ path: info.outputPath("aperture-halfway.png") });
        const end = await read(240);
        for (const frame of [first, middle, end]) {
          expect(frame.opacity).toBe(1);
          expect(frame.visible).toBe(true);
          expect(frame.inert).toBe(true);
          expect(frame.same).toBe(true);
          expect(frame.y).toBeGreaterThan(0);
          expect(frame.y).toBeLessThan(900);
        }
        // Pick the largest inset, so a top-of-document passage (top inset zero) is still gated.
        const insets = (clip: string) => clip.match(/[-\d.]+(?=px)/g)!.map(Number);
        const finalInsets = insets(end.clip);
        const index = finalInsets.indexOf(Math.max(...finalInsets));
        const progress = insets(middle.clip)[index]! / finalInsets[index]!;
        expect(progress).toBeGreaterThan(0.1);
        expect(progress, "the crop must remain substantially incomplete halfway through").toBeLessThan(0.85);
        await page.evaluate(() => (window as unknown as { apertureFlights: Animation[] }).apertureFlights.at(-1)!.finish());
        await expect(page.locator("#editor")).toBeVisible();
        await expect(page.locator(".zoom-convo-passage")).toHaveCount(0);
        // PINNED MEANS A CONSTANT OFFSET, NOT A ZERO ONE. This used to assert the mark sat flush
        // with the slot's top, which was true only while the aperture cropped to the passage
        // alone. It now keeps a line of context above (0.101.0), so the mark sits one context line
        // down -- measured 30.29px on this fixture, which is a 27.5px line at the 1.1 scale. The
        // claim the old assertion was really making is that scrolling the conversation does not
        // move the passage, and that is what is asserted now: the same offset either side of a
        // 900px scroll, and an offset no larger than the context band allows.
        const pinOffset = () => page.evaluate(() => {
          const mark = document.querySelector("#editor .zthread")!.getBoundingClientRect();
          const slot = document.querySelector(".zoom-convo-head")!.getBoundingClientRect();
          return mark.top - slot.top;
        });
        const before = await pinOffset();
        expect(before, "the passage sits in the slot, below at most one context line").toBeGreaterThanOrEqual(-1);
        expect(before, "and never more than the 32px context cap at the 1.1 scale below it").toBeLessThan(36);
        await page.evaluate(() => window.scrollTo(0, 900));
        await expect.poll(async () => Math.abs((await pinOffset()) - before), {
          message: "scrolling the conversation must not move the passage in its window",
        }).toBeLessThan(1);
        expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
        await page.screenshot({ path: info.outputPath("aperture-pinned.png") });
        await page.keyboard.press("Escape");
        await expect.poll(() => page.evaluate(() => (window as unknown as { apertureFlights: Animation[] }).apertureFlights.length)).toBe(2);
        const climb = await read(100);
        expect(climb.opacity).toBe(1);
        expect(climb.visible).toBe(true);
        expect(climb.same).toBe(true);
        expect(await page.evaluate(() => (window as unknown as { apertureFlights: Animation[] }).apertureFlights.at(-1)!.effect!.getTiming().duration)).toBe(200);
        await page.screenshot({ path: info.outputPath("aperture-climb-halfway.png") });
        await page.evaluate(() => (window as unknown as { apertureFlights: Animation[] }).apertureFlights.at(-1)!.finish());
        await expect(page.locator("#editor")).toHaveCSS("clip-path", "none");
        await expect(page.locator("#editor")).toHaveCSS("transform", "none");
        expect(await page.evaluate(() => window.scrollY)).toBeCloseTo(offset, 0);
        // POLLED, not read once: `release()` runs from the animation's own `finish` listener, so
        // the editor becomes editable again a task after `finish()` returns rather than within it.
        // Reading it synchronously catches the document mid-release and reports it as permanently
        // inert -- which is a far more alarming failure than the truth.
        await expect.poll(() => page.locator("#editor").evaluate((el) => (el as HTMLElement).inert))
          .toBe(false);

        // Same departure, same viewport, different preference: compare the actual destination.
        await page.emulateMedia({ reducedMotion: "reduce" });
        await clickDoor(page);
        await expect(page.locator("#editor")).toHaveCSS("clip-path", end.clip);
        await expect(page.locator("#editor")).toHaveCSS("transform", end.transform);
        expect(await page.evaluate(() => (window as unknown as { apertureFlights: Animation[] }).apertureFlights.length)).toBe(2);
        const url = page.url();
        await page.reload();
        await expect(page.locator("#zoom-passage")).toHaveAttribute("aria-label", PROSE);
        await expect(page.locator("#editor")).toBeVisible();
        expect(page.url()).toBe(url);
        expect(await page.evaluate(() => (window as unknown as { apertureFlights: Animation[] }).apertureFlights.length)).toBe(0);
        await expect(page.locator("#editor")).not.toHaveCSS("clip-path", "none");
        quiet.assertQuiet();
      } finally { await session.stop(); }
    });
  }
}

test("a supplied suggestion can still be reviewed and accepted", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-suggest-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1200, height: 900 });
    expect(append(session, "A sentence with old wording in it.")).toBe(1);
    const before = txnNames(session.rec).length;
    await staffTool(session, "zettel_introduce", { seat: "archivist/claude", purpose: "Suggestion review test fixture" });
    const suggestion = await staffTool(session, "zettel_suggest", {
      handle: handleFor(session, "A sentence with old wording in it."),
      text: "A sentence with new wording in it.", seat: "archivist/claude",
    });
    await zoomReady(page, session);
    await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}#c/${suggestion.thread}`);
    const url = page.url();
    const decision = page.locator(".zoom-decision");
    await expect(decision.locator("del")).toHaveText("old");
    await expect(decision.locator("ins")).toHaveText("new");
    await expect.poll(() => txnNames(session.rec).length).toBe(before + 1);
    await settled(page);
    await page.screenshot({ path: info.outputPath("zoom-suggestion-pending.png") });
    await page.keyboard.press("Escape");
    await expect(page.locator("#editor del.zsuggest")).toHaveText("old");
    await expect(page.locator("#editor ins.zsuggest")).toHaveText("new");
    await expect(page.locator("#editor ins.zsuggest")).toBeHidden();
    await expect(page.locator("#editor del.zsuggest")).toHaveCSS("text-decoration-line", "none");
    await expect(page.locator(".zoom-suggestion-trigger")).toHaveCount(1);
    await page.locator(".zoom-suggestion-trigger").click();
    await expect(page).toHaveURL(url);
    await page.goto(url);
    await expect(decision.getByRole("button", { name: "Accept", exact: true })).toBeVisible();
    await decision.getByRole("button", { name: "Accept", exact: true }).click();
    // A decided suggestion names its author as well as its decider (0.116.0, row 105).
    await expect(decision).toHaveText(`suggested by archivist/claude · accepted by ${session.seat}`);
    await expect.poll(() => txnNames(session.rec).length).toBe(before + 2);
    await page.keyboard.press("Escape");
    await expect(page.locator("#editor")).toContainText("A sentence with new wording in it.");
    await expect(page.locator("#editor .zsuggest")).toHaveCount(0);
    await expect(page.locator(".zoom-suggestion-mark")).toHaveCount(0);
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`a remote retraction leaves on its original node (${reducedMotion})`, async ({ page }) => {
    const session = await startSession({ prefix: "zoom-leaving-", seat: "agent" });
    const quiet = quietPage(page);
    try {
      await page.emulateMedia({ reducedMotion });
      await page.setViewportSize({ width: 1440, height: 900 });
      const prose = "A passage whose conversation changes while someone reads it.";
      append(session, prose);
      const thread = comment(session, handleFor(session, prose), "The turn above must hold still.");
      replyAs(session, "archivist", thread, "These are the original words that will leave.");
      replyAs(session, "nik", thread, "This later turn waits for the space to close.");
      const handle = replyHandleFor(session, "These are the original words that will leave.");
      await zoomReady(page, session);
      await clickDoor(page);
      await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);
      const body = page.locator("#zoom-convo-body");
      await expect(body.locator(".zoom-turn")).toHaveCount(3);
      await page.locator("#zoom-frame").evaluate(async (el) => {
        // SETTLED, NOT ALL-SUCCEEDED. `Animation.finished` REJECTS with an AbortError when a run is
        // cancelled, and a run being superseded -- a travel replaced by a later render -- is normal
        // on this page. `Promise.all` turned that into "The user aborted a request" and failed the
        // scene under ordinary motion, while the reduced-motion twin (no runs to cancel) passed.
        await Promise.allSettled(el.getAnimations({ subtree: true }).map((a) => a.finished));
      });
      const probe = await body.locator(`[data-handle="${handle}"]`).evaluateHandle((element) => {
        const body = element.querySelector(".zoom-turn-body")!;
        const above = element.previousElementSibling!;
        const below = element.nextElementSibling!;
        const state = { element, body, text: body.firstChild!.firstChild, above, below,
          aboveY: above.getBoundingClientRect().top, belowY: below.getBoundingClientRect().top,
          y: element.getBoundingClientRect().top, animations: [] as Animation[], observer: null as MutationObserver | null };
        state.observer = new MutationObserver(() => {
          if (!element.hasAttribute("data-leaving")) return;
          const settle = Number.parseFloat(getComputedStyle(element).getPropertyValue("--settle"));
          state.animations = element.getAnimations();
          for (const animation of state.animations) { animation.pause(); animation.currentTime = settle * 0.2; }
          state.observer!.disconnect();
        });
        state.observer.observe(element, { attributes: true, attributeFilter: ["data-leaving"] });
        return state;
      });
      const retracted = zettel(["--agent", "archivist", "retract", session.rec, `reply=${handle}`], session.home);
      expect(retracted.status, retracted.stderr || retracted.stdout).toBe(0);
      if (reducedMotion === "no-preference") {
        await expect.poll(() => probe.evaluate((p) => p.animations.length)).toBe(3);
        const mid = await probe.evaluate((p) => {
          let opacity = 1;
          for (let el: Element | null = p.body; el; el = el.parentElement) opacity *= Number(getComputedStyle(el).opacity);
          return {
            same: p.element.isConnected && p.element.querySelector(".zoom-turn-body") === p.body && p.body.firstChild!.firstChild === p.text,
            visible: p.body.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }), opacity,
            remaining: (6 - (p.y - p.element.getBoundingClientRect().top)) / 6,
            above: p.above.getBoundingClientRect().top - p.aboveY,
            below: p.below.getBoundingClientRect().top - p.belowY,
          };
        });
        expect(mid.same).toBe(true);
        expect(mid.visible).toBe(true);
        expect(mid.opacity).toBe(1);
        expect(mid.remaining).toBeGreaterThan(0.15);
        expect(mid.remaining).toBeLessThan(1);
        expect(mid.above).toBeCloseTo(0, 2);
        expect(mid.below).toBeCloseTo(0, 2);
        await probe.evaluate((p) => { for (const animation of p.animations) animation.finish(); });
      }
      await expect(body.locator(".zoom-turn")).toHaveCount(2);
      expect(await probe.evaluate((p) => p.element.isConnected)).toBe(false);
      await expect(body.locator("[data-leaving], [inert]")).toHaveCount(0);
      await expect(body).toContainText("The turn above must hold still.");
      await expect(body).toContainText("This later turn waits for the space to close.");
      await probe.evaluate((p) => p.observer!.disconnect());
      await probe.dispose();
      quiet.assertQuiet();
    } finally { await session.stop(); }
  });
}

// STAFF, FROM THE READING PAGE AND BACK. The sidebar's Staff link was a bare `../staff.html`, which
// dropped `?as=` -- and the staff page reads the staff AS a seat, so every click landed on "Staff
// unavailable -- This page needs a seat in ?as= before it can read the staff." Reported by the owner as
// "staff doesn't work". And the staff page's own way back went to the classic page, so even with a
// seat a zoom reader was handed to the other surface. Asserted as the whole trip, since each half
// looked fine on its own.
// SUPERSEDED BY THE STAFF LEVEL (0.123.0), and red on main from the moment that merged: this
// scene required the sidebar's Staff link to NAVIGATE to /.staff/staff.html and the page to say
// "The people behind the records" — the two things Julian's ruling and row 114 retired. Staff
// renders inside the reading page now, and that copy was false (they are programs on this Mac).
// Its replacement is `shell-zoom-staff.e2e.ts`: the level, the crumb, the chrome staying mounted,
// the poll stopping. Left as a comment rather than deleted, because a scene that disappears with
// its subject is indistinguishable from one nobody noticed was gone.

// Browser-only gates: real geometry, native Enter/beforeinput, and focus in the shared URL form.
test("reply selection tools float over the draft, preserve a link, and Cmd/Ctrl+Enter sends", async ({ page }) => {
  const session = await startSession({ prefix: "zoom-reply-toolbar-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    const prose = "A passage to answer with formatting.";
    append(session, prose);
    const thread = comment(session, handleFor(session, prose), "A question.");
    replyAs(session, "nik", thread, "A known mention seat.");
    await zoomReady(page, session);
    await clickDoor(page);
    const field = page.locator(".zoom-composer-input");
    await expect(page.locator(".zoom-composer-bar")).toHaveCount(0);
    await expect(page.locator(".zoom-composer-hint")).toHaveText("⌘Enter to send");
    await field.click();
    await page.keyboard.type("read the spec");
    await field.press("ControlOrMeta+A");
    const toolbar = page.getByRole("toolbar", { name: "Selection tools" });
    await expect(toolbar).toBeVisible();
    const geometry = await toolbar.evaluate((el) => {
      const bar = el.getBoundingClientRect();
      const selection = window.getSelection()!.getRangeAt(0).getBoundingClientRect();
      return { dx: (bar.left + bar.right - selection.left - selection.right) / 2,
        gap: selection.top - bar.bottom };
    });
    expect(Math.abs(geometry.dx)).toBeLessThan(3);
    expect(geometry.gap).toBeGreaterThanOrEqual(0);
    expect(geometry.gap).toBeLessThan(20);
    await toolbar.getByRole("button", { name: "Bold", exact: true }).click();
    await toolbar.getByRole("button", { name: "Edit link", exact: true }).click();
    const url = page.getByRole("textbox", { name: "Link URL" });
    await expect(url).toBeFocused();
    await url.fill("https://example.test/spec");
    await url.press("Enter");
    await expect(field.locator('a[href="https://example.test/spec"]')).toHaveText("read the spec");
    await field.press("ArrowRight");
    await field.press("Enter");
    await page.keyboard.type("Second paragraph @ni", { delay: 20 });
    await expect(page.locator(".zoom-mention-menu")).toBeVisible();
    const before = txnNames(session.rec);
    await field.press("Enter"); // completion, never Send
    await expect(field).toContainText("@nik ");
    expect(txnNames(session.rec)).toEqual(before);
    await field.press("ControlOrMeta+Enter");
    await expect(field).toHaveText("");
    await expect.poll(() => txnNames(session.rec).length).toBeGreaterThan(before.length);
    await page.reload();
    const reply = page.locator("#zoom-convo-body .zoom-turn").last();
    await expect(reply.locator('a[href="https://example.test/spec"]')).toHaveText("read the spec");
    await expect(reply.locator("strong, b").first()).toContainText("read the spec");
    await expect(reply).toContainText("Second paragraph");
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

for (const [trigger, selector] of [["- ", "ul li"], ["1. ", "ol li"], ["> ", "blockquote"], ["```", "pre"]] as const) {
  test(`reply Markdown ${JSON.stringify(trigger)} and plain Enter survive Send and reload`, async ({ page }) => {
    const session = await startSession({ prefix: "zoom-reply-markdown-", seat: "agent" });
    const quiet = quietPage(page);
    try {
      const prose = "A passage to answer with blocks.";
      append(session, prose);
      comment(session, handleFor(session, prose), "A question.");
      await zoomReady(page, session);
      await clickDoor(page);
      const field = page.locator(".zoom-composer-input");
      await field.click();
      await page.keyboard.type(trigger, { delay: 20 });
      if (trigger === "```") await field.press("Enter");
      await page.keyboard.type("first");
      await expect(field.locator(selector).first()).toContainText("first");
      const before = txnNames(session.rec);
      await field.press("Enter");
      await page.keyboard.type("second");
      expect(txnNames(session.rec)).toEqual(before);
      if (trigger === "```") await expect(field.locator("pre")).toHaveText("first\nsecond");
      // Enter LEAVES a reply quote for a plain paragraph: replies are flat, and a quote holding
      // paragraphs serializes destructively (composer-doors.test.ts, "Enter in a composer
      // blockquote does not normalize it into a container of paragraphs").
      else if (trigger === "> ") {
        await expect(field.locator("blockquote")).toHaveText("first");
        await expect(field.locator("blockquote > p")).toHaveCount(0);
        await expect(field.locator("blockquote + p")).toHaveText("second");
      } else await expect(field.locator(selector)).toHaveCount(2);
      await field.press("ControlOrMeta+Enter");
      await expect(field).toHaveText("");
      await expect.poll(() => txnNames(session.rec).length).toBeGreaterThan(before.length);
      await page.reload();
      const reply = page.locator("#zoom-convo-body .zoom-turn").last();
      await expect(reply).toContainText("first");
      await expect(reply).toContainText("second");
      await expect(reply.locator(selector).first()).toContainText("first");
      quiet.assertQuiet();
    } finally { await session.stop(); }
  });
}

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  for (const opening of [false, true]) {
    test(`sidebar travel: ${opening ? "opening" : "closing"} (${reducedMotion})`, async ({ page }) => {
      const session = await startSession({ prefix: "zoom-sidebar-slide-", seat: "agent" });
      try {
        await page.emulateMedia({ reducedMotion });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.addInitScript((opening) => {
          if (sessionStorage.getItem("sidebar-seeded")) return;
          localStorage.setItem("newsprint:sidebar", opening ? "closed" : "open");
          sessionStorage.setItem("sidebar-seeded", "yes");
        }, opening);
        await zoomReady(page, session);
        // Flush the resting style, toggle, then capture the real transitions before a frame passes.
        const motion = await page.evaluate(async () => {
          const side = document.getElementById("zoom-sidebar")!;
          const frame = document.getElementById("zoom-frame")!;
          const start = { x: side.getBoundingClientRect().x, margin: parseFloat(getComputedStyle(frame).marginLeft) };
          document.getElementById("zoom-nav-toggle")!.click();
          await Promise.resolve(); // mount's nav observer moves the frame in this same turn
          const animations = [side, frame].map((el) => el.getAnimations().filter((a) => Number(a.effect?.getTiming().duration) > 0));
          for (const runs of animations) for (const animation of runs) {
            animation.pause();
            animation.currentTime = Number(animation.effect!.getTiming().duration) / 2;
          }
          return {
            start,
            halfway: { x: side.getBoundingClientRect().x, margin: parseFloat(getComputedStyle(frame).marginLeft) },
            duration: parseFloat(getComputedStyle(side).getPropertyValue("--travel")),
            animations: animations.map((runs) => runs.map((a) => a.effect!.getTiming())),
          };
        });
        expect(motion.start).toEqual({ x: opening ? -260 : 0, margin: opening ? 0 : 260 });
        if (reducedMotion === "reduce") {
          expect(motion.duration).toBe(0);
          expect(motion.animations).toEqual([[], []]);
        } else {
          expect(motion.duration).toBeGreaterThan(0);
          for (const runs of motion.animations) {
            expect(runs.length, "sidebar and frame both travel").toBeGreaterThan(0);
            expect(runs[0]!.duration).toBe(motion.duration);
          }
          expect(motion.halfway.x).toBeGreaterThan(-260);
          expect(motion.halfway.x).toBeLessThan(0);
          expect(motion.halfway.margin).toBeGreaterThan(0);
          expect(motion.halfway.margin).toBeLessThan(260);
          expect(motion.halfway.x + 260).toBeCloseTo(motion.halfway.margin, 0);
          await page.evaluate(() => {
            for (const id of ["zoom-sidebar", "zoom-frame"]) {
              for (const animation of document.getElementById(id)!.getAnimations()) animation.finish();
            }
          });
        }
        const sidebar = page.locator("#zoom-sidebar");
        if (opening) await expect(sidebar).toBeVisible();
        else await expect(sidebar).toBeHidden();
        expect(await sidebar.evaluate((el) => (el as HTMLElement).inert)).toBe(!opening);
        await expect(sidebar).toHaveAttribute("aria-hidden", String(!opening));
        expect(await page.evaluate(() => localStorage.getItem("newsprint:sidebar"))).toBe(opening ? "open" : "closed");
        await page.reload();
        await expect(page.locator("#zoom-topbar .zoom-crumb-here")).toHaveText("r");
        await expect(page.locator("#zoom-nav-toggle")).toHaveAttribute("aria-expanded", String(opening));
      } finally { await session.stop(); }
    });
  }
}

for (const branch of ["thread", "open", "closed"] as const) {
  test(`external reply reconciles connected turns in ${branch} conversation`, async ({ page }) => {
    const session = await startSession({ prefix: "zoom-reconcile-", seat: "agent" });
    const quiet = quietPage(page);
    try {
      const prose = "A passage whose conversation stays put.";
      append(session, prose);
      const thread = comment(session, handleFor(session, prose), "Opening question.");
      const root = replyHandleFor(session, "Opening question.");
      replyToTurn(session, "nik", root, "Existing branch answer.");
      replyAs(session, "nik", thread, "Existing top-level answer.");
      await zoomReady(page, session);
      await clickDoor(page);
      if (branch === "open") await page.locator(".zoom-turn-replies").click();
      await settled(page);
      const field = page.locator(".zoom-composer-input");
      await field.click();
      await page.keyboard.type("Draft stays here");
      const probe = await page.evaluateHandle(() => {
        const host = document.getElementById("zoom-convo-body")!;
        const turns = [...host.querySelectorAll<HTMLElement>(".zoom-turn")];
        const ink = turns.map((turn) => turn.querySelector(".zoom-turn-body")!.firstChild!.firstChild!);
        const selection = window.getSelection()!;
        selection.setBaseAndExtent(ink[0]!, 0, ink[0]!, 7);
        const removed: Node[] = [];
        // Every turn that RECEIVED the arrival stamp in the window -- inserted with it, or given it.
        // Read at the end instead, this raced the 160ms animation that now clears the stamp.
        const arrived: string[] = [];
        const observer = new MutationObserver((records) => {
          for (const record of records) {
            removed.push(...record.removedNodes);
            for (const node of record.addedNodes) {
              if (node instanceof HTMLElement && node.matches(".zoom-turn[data-arrived]")) arrived.push(node.textContent ?? "");
            }
            if (record.type === "attributes" && (record.target as HTMLElement).hasAttribute("data-arrived")) {
              arrived.push((record.target as HTMLElement).textContent ?? "");
            }
          }
        });
        observer.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-arrived"] });
        // ...and every arrival whose ink animation RAN TO ITS END: a stamp stripped by the next
        // render mid-animation cancels it, and the turn pops in instead of arriving.
        const inked: string[] = [];
        host.addEventListener("animationend", (event) => {
          const turn = event.target as HTMLElement;
          if (event.animationName === "zoom-turn-ink" && turn.matches(".zoom-turn")) inked.push(turn.textContent ?? "");
        });
        return { host, turns, ink, removed, arrived, inked, observer, y: scrollY };
      });
      if (branch === "thread") replyAs(session, "archivist", thread, "External arrival.");
      else replyToTurn(session, "archivist", root, "External arrival.");
      if (branch === "closed") await expect(page.locator(".zoom-turn-replies")).toHaveText("2 replies ›");
      else await expect(page.locator("#zoom-convo-body")).toContainText("External arrival.");
      const result = await probe.evaluate((p) => ({
        same: p.turns.every((turn, i) => turn.isConnected && turn.querySelector(".zoom-turn-body")!.firstChild!.firstChild === p.ink[i]),
        detached: p.turns.some((turn) => p.removed.includes(turn)) || p.ink.some((ink) => p.removed.some((node) => node.contains(ink))),
        selection: window.getSelection()!.toString(),
        arrived: p.arrived,
        inked: p.inked,
        scroll: scrollY - p.y,
      }));
      expect(result.same).toBe(true);
      expect(result.detached, "reusing an object after disconnecting it still resets selection and motion").toBe(false);
      expect(result.selection).toBe("Opening");
      expect(result.arrived).toHaveLength(branch === "closed" ? 0 : 1);
      if (branch !== "closed") expect(result.arrived[0]).toContain("External arrival.");
      if (branch !== "closed") {
        await expect.poll(() => probe.evaluate((p) => p.inked.length), { message: "the arrival's ink animation completes" }).toBe(1);
      }
      expect(result.scroll).toBe(0);
      await expect(field).toHaveText("Draft stays here");
      if (branch === "open") await expect(page).toHaveURL(/#t\//);
      await probe.evaluate((p) => p.observer.disconnect());
      await probe.dispose();
      quiet.assertQuiet();
    } finally { await session.stop(); }
  });
}

test("reply placeholder disappears for empty list items and returns for one empty paragraph", async ({ page }) => {
  const session = await startSession({ prefix: "zoom-placeholder-", seat: "agent" });
  try {
    const prose = "A passage for the placeholder.";
    append(session, prose);
    comment(session, handleFor(session, prose), "Question.");
    await zoomReady(page, session);
    await clickDoor(page);
    const field = page.locator(".zoom-composer-input");
    const placeholder = () => field.evaluate((el) => getComputedStyle(el, "::before").content);
    await expect.poll(placeholder).toBe('"Reply…"');
    await field.click();
    await page.keyboard.type("- ", { delay: 20 });
    await expect(field.locator("ul li")).toHaveCount(1);
    await expect.poll(placeholder).toBe("none");
    await field.press("Enter");
    await expect(field.locator("ul li")).toHaveCount(0);
    await expect.poll(placeholder).toBe('"Reply…"');
  } finally { await session.stop(); }
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`conversation aperture scroll sweep has no overlap or jump (${reducedMotion})`, async ({ page }, info) => {
    const session = await startSession({ prefix: "zoom-scroll-sweep-", seat: "agent" });
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ reducedMotion });
      const prose = "Insulin is a peptide hormone produced by the beta cells of the pancreas. ".repeat(5);
      append(session, prose);
      const thread = comment(session, handleFor(session, prose.slice(0, 40)), "First turn. " + "A long discussion of this passage. ".repeat(15));
      replyAs(session, "nik", thread, Array.from({ length: 12 }, (_, i) => `Turn ${i}. ` + "More discussion to fill the conversation. ".repeat(12)).join("\n---\n"));
      await zoomReady(page, session);
      await clickDoor(page);
      await settled(page);
      const rows = await page.evaluate(async () => {
        const head = document.querySelector<HTMLElement>(".zoom-convo-head")!;
        const editor = document.getElementById("editor")!;
        const first = document.querySelector<HTMLElement>("#zoom-convo-body .zoom-turn")!;
        const frame = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
        const max = document.documentElement.scrollHeight - innerHeight;
        const positions = [...new Set([0, 30, 60, 90, 120, 160, 220, 300, 450, 650, 900, max / 2, max].map(Math.round))].sort((a, b) => a - b);
        const rows = [];
        for (const requested of [...positions, ...positions.toReversed()]) {
          scrollTo(0, requested);
          await frame();
          const y = scrollY;
          await frame();
          const box = editor.getBoundingClientRect();
          const [top, , bottom] = getComputedStyle(editor).clipPath.match(/-?[\d.]+(?=px)/g)!.map(Number);
          const slot = head.getBoundingClientRect();
          const turn = first.getBoundingClientRect();
          const clip = { top: box.top + top!, bottom: box.bottom - bottom! };
          // Hit testing the aperture's band must see the opaque passage ground, never turn ink.
          const overlaps = [...document.querySelectorAll<HTMLElement>("#zoom-convo-body .zoom-turn-body")].some((body) => {
            const b = body.getBoundingClientRect();
            const lo = Math.max(b.top, clip.top), hi = Math.min(b.bottom, clip.bottom);
            return hi > lo && body.contains(document.elementFromPoint(b.left + b.width / 2, (lo + hi) / 2));
          });
          rows.push({ requested, y, jump: scrollY - y, clip, slot: { top: slot.top, bottom: slot.bottom }, first: { top: turn.top, bottom: turn.bottom }, overlaps, height: document.documentElement.scrollHeight });
        }
        return rows;
      });
      await info.attach("geometry-sweep.json", { body: JSON.stringify(rows, null, 2), contentType: "application/json" });
      expect(Math.max(...rows.map((row) => row.y))).toBeGreaterThan(1000);
      for (const row of rows) {
        expect.soft(row.y, JSON.stringify(row)).toBeCloseTo(row.requested, 0);
        expect.soft(row.jump, JSON.stringify(row)).toBe(0);
        expect.soft(row.clip.top, JSON.stringify(row)).toBeCloseTo(row.slot.top, 0);
        expect.soft(row.clip.bottom, JSON.stringify(row)).toBeCloseTo(row.slot.bottom, 0);
        expect.soft(row.overlaps, JSON.stringify(row)).toBe(false);
      }
      expect(new Set(rows.map((row) => row.height)).size, "scrolling must not change the layout height").toBe(1);
    } finally { await session.stop(); }
  });
}

// THE BRANCH ARRIVAL ENDS, AND THE TURN IT LIFTED COMES BACK DOWN. The owner saw a turn's text
// painted OVER the pinned passage after scrolling (2026-09-10). Cause: a branch trip lifts the
// travelling turn (`data-branch-subject`, z-index 22, above the passage's 20) and only ever
// cleared it when the crumb's hold animation ended -- an animation the per-segment crumb (0.104.0)
// removed. Nothing ended the arrival after that; the lift lived as long as the page. This scene
// makes both trips (into the branch and back), then puts the returning turn under the passage.
test("a branch trip leaves no lifted turn: the returning turn scrolls under the pinned passage", async ({ page }) => {
  const session = await startSession({ prefix: "zoom-branch-lift-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1400, height: 900 });
    const PROSE = "Insulin lowers blood sugar after a meal, and it does so within minutes.";
    expect(append(session, PROSE)).toBe(1);
    const thread = comment(session, handleFor(session, PROSE), "Can we say it more plainly?");
    replyAs(session, "archivist", thread, "The subject turn, which is answered in a branch.");
    const turn = replyHandleFor(session, "The subject turn, which is answered in a branch.");
    replyToTurn(session, "nik", turn, "A reply inside the branch.");
    const LONG = "A long answer that takes several lines to say, so the level can scroll. ".repeat(10).trim();
    for (let i = 0; i < 4; i++) replyAs(session, "archivist", thread, `${LONG} (${i})`);

    await zoomReady(page, session);
    await clickDoor(page);
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);
    const settled = async (where: string): Promise<void> => {
      await expect(page.locator("[data-branch-subject]"), `${where}: the lift is cleared`).toHaveCount(0);
      await expect(page.locator("#zoom-frame[data-zoom-branch-arrival]"), `${where}: the arrival ended`).toHaveCount(0);
    };

    await page.locator("#zoom-conversation .zoom-turn-replies").click();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#t/${turn}`);
    await settled("into the branch");
    await page.keyboard.press("Escape");
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${thread}`);
    await settled("back from the branch");

    // Put the returning turn exactly under the pinned passage: the passage must be what is there.
    const covered = await page.evaluate(() => {
      const subject = [...document.querySelectorAll<HTMLElement>("#zoom-convo-body .zoom-turn")]
        .find((t) => t.textContent?.includes("The subject turn"))!;
      const passage = document.getElementById("zoom-passage")!;
      // In steps: the passage only sticks once the page scrolls, so its resting top is no target.
      for (let y = scrollY; y < scrollY + 3000; y += 8) {
        scrollTo(0, y);
        const box = passage.getBoundingClientRect();
        if (subject.getBoundingClientRect().top < box.top + 16) break;
      }
      const box = passage.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + 24);
      return { underPassage: subject.getBoundingClientRect().top < box.bottom, hitSubject: subject.contains(hit) };
    });
    expect(covered.underPassage, "the scroll really put the turn under the passage").toBe(true);
    expect(covered.hitSubject, "the passage, not the turn, is on top").toBe(false);
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// THE PINNED PASSAGE FOLLOWS THE SIDEBAR. The window onto the document is `position: fixed`, so the
// frame's push (margin-left, animated) moved the conversation and left the passage behind -- 130px
// adrift, measured live on 0.109.0 after one toggle. Sampled every frame through the slide, the gap
// between the crop's left edge and the conversation head's may not move.
for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`the pinned passage follows a sidebar toggle at Level 2 (${reducedMotion})`, async ({ page }) => {
    const session = await startSession({ prefix: "zoom-aperture-follow-", seat: "agent" });
    const quiet = quietPage(page);
    try {
      await page.emulateMedia({ reducedMotion });
      await page.setViewportSize({ width: 1440, height: 900 });
      const PROSE = "Insulin lowers blood sugar after a meal, and it does so within minutes of eating.";
      expect(append(session, PROSE)).toBe(1);
      comment(session, handleFor(session, PROSE), "Is that fast enough?");
      await zoomReady(page, session);
      await clickDoor(page);
      await settled(page);
      const drift = await page.evaluate(async () => {
        const editor = document.getElementById("editor")!;
        const head = document.querySelector<HTMLElement>(".zoom-convo-head")!;
        const gap = (): number => {
          const inset = getComputedStyle(editor).clipPath.match(/-?[\d.]+px/g)?.map(Number.parseFloat) ?? [0, 0, 0, 0];
          return editor.getBoundingClientRect().left + (inset[3] ?? 0) - head.getBoundingClientRect().left;
        };
        const rest = gap();
        const samples: number[] = [];
        document.getElementById("zoom-nav-toggle")!.click();
        const until = performance.now() + 900;
        // Sampled AFTER each frame (a task queued from the frame callback), i.e. what was painted. A
        // sample taken INSIDE requestAnimationFrame runs before that frame's own re-pin (the follow
        // loop's callback, or the resize observer after layout) and reads a state never on screen.
        while (performance.now() < until) {
          await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));
          samples.push(gap() - rest);
        }
        return { rest, worst: Math.max(...samples.map(Math.abs)), last: samples[samples.length - 1] };
      });
      expect(drift.worst, `the crop stays on the head through the slide (rest gap ${drift.rest}px)`).toBeLessThan(2);
      if (drift.last === undefined) throw new Error("No sidebar motion samples collected");
      expect(Math.abs(drift.last)).toBeLessThan(1);
      quiet.assertQuiet();
    } finally { await session.stop(); }
  });
}

// Staff use the same public MCP door as the summoned runner. Read structure through CLI JSON.
// The MCP door is the agent's door: every staffTool write names a staff seat, never the person's
// (a bare human seat is refused there since 2026-09-14).
const staffTool = async (session: Session, name: string, args: Record<string, string>) => {
  const response = await fetch(`${session.origin}/.well-known/zettel/mcp`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { ...(name === "zettel_introduce" ? {} : { record: "r" }), ...args } } }),
  });
  const body = await response.json() as { result?: { isError?: boolean; content: { text: string }[] }; error?: { message: string } };
  expect(response.ok, JSON.stringify(body)).toBe(true);
  const result = body.result;
  if (body.error || result?.isError) throw new Error(body.error?.message ?? result?.content[0]?.text);
  return JSON.parse(result!.content[0]!.text.split("\n")[0]!) as { thread: string; reply: string };
};
const staffThreads = (session: Session) => {
  const result = zettel(["read", session.rec, "--comments", "--show-deleted", "--json"], session.home);
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim().split("\n").map((line) => JSON.parse(line)) as import("@zettel/marginalia").Thread[];
};

for (const inBranch of [false, true]) {
  test(`staff answer ${inBranch ? "in a branch" : "in the main list"}: activity, one turn, grouped decisions and stable ink`, async ({ page }) => {
    const session = await startSession({ prefix: "zoom-staff-turn-", seat: "agent" });
    const quiet = quietPage(page);
    try {
      append(session, "First wording.\n\nSecond wording.");
      const blocks = [handleFor(session, "First wording."), handleFor(session, "Second wording.")];
      const thread = comment(session, blocks[0]!, "Please review these words.");
      const root = staffThreads(session).find((row) => row.handle === thread)!.replies[0]!.handle;
      const ask = inBranch ? (await staffTool(session, "zettel_reply", {
        handle: thread, replyTo: root, markdown: "Please review in this branch.", seat: "archivist/claude",
      })).reply : root;
      await zoomReady(page, session);
      await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}#c/${thread}`);
      const claims = ["archivist/claude", "advisor/claude"].map((seat) => ({ seat, thread, reply: ask, branch: root, file: `${seat.replaceAll("/", "-")}.wake.json` }));
      for (const claim of claims) expect((await page.request.post(`${session.butlerUrl}/working`, { data: claim })).ok()).toBe(true);
      const host = page.locator("#zoom-convo-body");
      if (inBranch) {
        await expect(host.locator(".zoom-working")).toHaveCount(0);
        const door = host.locator(".zoom-turn-replies");
        await expect(door).toContainText("archivist is working on a reply…");
        await expect(door).toContainText("advisor is working on a reply…");
        await door.click();
      }
      await expect(host.locator(".zoom-working")).toHaveCount(2);
      await expect(host.locator(".zoom-working").first()).toContainText("archivist is working on a reply…");
      expect(await host.evaluate((node) => node.lastElementChild?.className)).toBe("zoom-working");
      const disc = host.locator(".zoom-working .zoom-disc").first();
      await expect(disc).toHaveCSS("animation-name", "zoom-working-pulse");
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(disc).toHaveCSS("animation-name", "none");
      await page.emulateMedia({ reducedMotion: "no-preference" });
      const firstTurn = await host.locator(".zoom-turn").first().elementHandle();
      await host.evaluate((node) => {
        const seen: string[] = [];
        (window as unknown as { staffArrivals: string[] }).staffArrivals = seen;
        new MutationObserver(() => {
          for (const turn of node.querySelectorAll<HTMLElement>(".zoom-turn[data-arrived]")) seen.push(turn.dataset["handle"]!);
        }).observe(node, { childList: true, subtree: true });
      });
      const answer = await staffTool(session, "zettel_reply", {
        handle: thread, markdown: "One considered answer with both edits.", seat: "archivist/claude", ...(inBranch ? { replyTo: root } : {}),
      });
      const answerTurn = host.locator(`.zoom-turn[data-handle="${answer.reply}"]`);
      await expect(answerTurn).toBeVisible();
      await expect.poll(() => page.evaluate(() => (window as unknown as { staffArrivals: string[] }).staffArrivals)).toContain(answer.reply);
      await expect(host.locator(".zoom-working")).toHaveCount(1);
      expect(await firstTurn!.evaluate((node) => node === document.querySelector("#zoom-convo-body .zoom-turn"))).toBe(true);
      expect((await page.request.post(`${session.butlerUrl}/working/clear`, { data: claims[1] })).ok()).toBe(true);
      await expect(host.locator(".zoom-working")).toHaveCount(0);
      const first = await staffTool(session, "zettel_suggest", { handle: blocks[0]!, text: "First improved wording.", seat: "archivist/claude", thread, attach: answer.reply });
      await expect(answerTurn.locator(".zoom-suggestions")).toHaveCount(1);
      const group = await answerTurn.locator(".zoom-suggestions").elementHandle();
      const firstRow = await answerTurn.locator("[data-proposal]").elementHandle();
      const second = await staffTool(session, "zettel_suggest", { handle: blocks[1]!, text: "Second improved wording.", seat: "archivist/claude", thread, attach: answer.reply });
      await expect(answerTurn.locator(".zoom-suggestions h3")).toHaveText("2 suggested edits");
      expect(await group!.evaluate((node) => node.isConnected)).toBe(true);
      expect(await firstRow!.evaluate((node) => node.isConnected)).toBe(true);
      await expect(answerTurn.locator(".zoom-suggestions [data-proposal]")).toHaveCount(2);
      await expect(answerTurn.locator("h4").first()).toHaveText("First wording. · open");
      const rows = staffThreads(session);
      for (const suggestion of [first, second]) expect(rows.find((row) => row.handle === suggestion.thread)!.proposal!.conversation).toEqual({ thread, reply: answer.reply });
      expect(rows.find((row) => row.handle === thread)!.replies.filter((reply) => reply.author === "archivist/claude")).toHaveLength(1);
      expect(rows.find((row) => row.handle === thread)!.replies.find((reply) => reply.handle === answer.reply)!.inReplyTo?.value).toBe(inBranch ? root : undefined);
      await answerTurn.locator(`[data-proposal="${first.thread}"] .zoom-decision-accept`).click();
      await expect(answerTurn.locator(`[data-proposal="${first.thread}"]`)).toHaveAttribute("data-status", "accepted");
      await answerTurn.locator(`[data-proposal="${second.thread}"] .zoom-decision-reject`).click();
      await expect(answerTurn.locator(`[data-proposal="${second.thread}"]`)).toHaveAttribute("data-status", "rejected");
      const later = await staffTool(session, "zettel_reply", { handle: thread, markdown: "Later **marked** reply", seat: "archivist/claude", ...(inBranch ? { replyTo: root } : {}) });
      await expect(host.locator(`[data-handle="${later.reply}"] strong`)).toHaveText("marked");
      expect(await group!.evaluate((node) => node.isConnected)).toBe(true);
      expect(staffThreads(session).find((row) => row.handle === thread)!.replies.at(-1)!.handle).toBe(later.reply);
      quiet.assertQuiet();
    } finally { await session.stop(); }
  });
}

test("staff legacy note replies each retain their one-edit group; bad attachments write nothing", async ({ page }) => {
  const session = await startSession({ prefix: "zoom-staff-legacy-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    append(session, "First wording.\n\nSecond wording.");
    const block = handleFor(session, "First wording.");
    const thread = comment(session, block, "Review");
    await staffTool(session, "zettel_suggest", { handle: block, text: "First improved wording.", thread, note: "First note", seat: "archivist/claude" });
    await staffTool(session, "zettel_suggest", { handle: handleFor(session, "Second wording."), text: "Second improved wording.", thread, note: "Second note", seat: "archivist/claude" });
    await zoomReady(page, session);
    await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}#c/${thread}`);
    await expect(page.locator(".zoom-suggestions")).toHaveCount(2);
    await expect(page.locator(".zoom-suggestions h3")).toHaveText(["1 suggested edit", "1 suggested edit"]);
    const answer = staffThreads(session).find((row) => row.handle === thread)!.replies.at(-1)!.handle;
    const other = comment(session, block, "A different conversation");
    const args = { handle: block, text: "Different wording.", thread, attach: answer, seat: "archivist/claude" };
    const badAttachments: Record<string, string>[] = [{ attach: "reply=99999.Y2MvYm90" }, { thread: other }, { seat: session.seat }, { note: "a note" }, { replyTo: answer }];
    for (const extra of badAttachments) {
      const before = txnNames(session.rec);
      await expect(staffTool(session, "zettel_suggest", { ...args, ...extra })).rejects.toThrow();
      expect(txnNames(session.rec)).toEqual(before);
    }
    await staffTool(session, "zettel_retract", { handle: thread, reply: answer, seat: "archivist/claude" });
    const before = txnNames(session.rec);
    await expect(staffTool(session, "zettel_suggest", args)).rejects.toThrow();
    expect(txnNames(session.rec)).toEqual(before);
    quiet.assertQuiet();
  } finally { await session.stop(); }
});


test("reading polish: computed book type, spacing, markers and one ground in every door state", async ({ page }) => {
  const styles = ["tokens.css", "document.css", "zoom.css"].map(file =>
    readFileSync(`tools/newsprint/web/.shell/${file}`, "utf8")).join("\n");
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.setContent(`<style>${styles}</style><main id="zoom-page"><div id="editor">
    <h1>Insulin</h1><p>Body</p><h2>Regulation</h2><h3>Detail</h3><p>Next block</p>
    <ul><li>Bullet</li></ul><ol><li>Number</li></ol>
    <p data-open-suggestion><span class="zthread" data-conversation>Discussed old wording</span></p>
    <p><span class="zthread" data-conversation>Ordinary conversation</span></p>
    </div><div id="zoom-conversation">Conversation</div></main>
    <button class="zoom-state-dot" aria-label="Waiting"></button>`);
  const editor = page.locator("#editor");
  for (const [tag, size, leading, weight] of [
    ["h1", "26px", "32px", "600"], ["h2", "19px", "26px", "600"],
    ["h3", "17px", "26px", "600"], ["p", "17px", "27.54px", "400"],
  ]) {
    const el = editor.locator(tag!).first();
    await expect(el).toHaveCSS("font-size", size!);
    await expect(el).toHaveCSS("line-height", leading!);
    await expect(el).toHaveCSS("font-weight", weight!);
    await expect(el).toHaveCSS("font-family", /Literata/);
    await expect(el).toHaveCSS("color", "rgb(26, 23, 18)");
  }
  await expect(editor.locator("p").first()).toHaveCSS("margin-top", "18px");
  await expect(editor.locator("h2")).toHaveCSS("margin-top", "24px");
  await expect(page.locator("#zoom-page")).toHaveCSS("padding-top", "36px");
  await expect(page.locator("#zoom-page")).toHaveCSS("padding-bottom", "44px");
  expect(await editor.locator("li").evaluateAll(items => items.map(el =>
    getComputedStyle(el, "::marker").color === getComputedStyle(el).color))).toEqual([true, true]);
  // The FIRST conversation span, the one inside the suggestion's block -- by position, not by the
  // block's attribute, because the last step removes that attribute and must still find the span.
  const span = editor.locator("[data-conversation]").first();
  for (const state of ["rest", "owed", "door", "aperture"]) {
    await span.evaluate((el, state) => {
      el.toggleAttribute("data-margin-owed", state === "owed");
      el.toggleAttribute("data-door-open", state === "door" || state === "aperture");
      document.getElementById("editor")!.toggleAttribute("data-aperture", state === "aperture");
    }, state);
    await expect(span).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(span).toHaveCSS("text-decoration-line", "underline");
    await expect(span).toHaveCSS("text-decoration-style", "dotted");
  }
  await span.evaluate(el => {
    document.getElementById("editor")!.removeAttribute("data-aperture");
    el.parentElement!.removeAttribute("data-open-suggestion");
  });
  await expect(span).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const dot = page.locator(".zoom-state-dot");
  await expect(dot).toHaveCSS("cursor", "pointer");
  await dot.hover();
  await expect(dot).toHaveCSS("outline-style", "solid");
  await page.mouse.move(500, 500);
  await dot.focus();
  await expect(dot).toHaveCSS("outline-style", "solid");
});


const documentBlockLabels = {
  heading: "Heading 1", "heading-2": "Heading 2", "heading-3": "Heading 3",
  list: "Bulleted list", "ordered-list": "Numbered list", "todo-list": "Todo list",
  blockquote: "Blockquote", "code-block": "Code block", details: "Collapse selection",
};
const documentMarkLabels = {
  bold: "Bold", italic: "Italic", underline: "Underline", strikethrough: "Strikethrough",
  code: "Inline code", link: "Edit link",
};

test("the document selection has one float with all DOCUMENT_FEATURES and a comment icon", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-document-toolbar-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    append(session, "A passage with every document tool.");
    await zoomReady(page, session);
    await page.evaluate(() => document.fonts.ready);
    await selectPhrase(page, "every document tool");
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("every document tool");
    const float = page.locator(".zoom-float");
    await expect(float).toHaveCount(1);
    await expect(page.getByRole("toolbar", { name: "Selection tools" })).toHaveCount(1);
    await expect(float.locator(".floating-toolbar.is-open")).toHaveCount(1);
    const expected = ["Paragraph", ...[...DOCUMENT_FEATURES.blocks].map(k => documentBlockLabels[k]),
      ...[...DOCUMENT_FEATURES.marks].map(k => documentMarkLabels[k]), "Comment on selection"];
    expect(await float.locator("button").evaluateAll(nodes => nodes.map(n => n.getAttribute("aria-label")).sort()))
      .toEqual(expected.sort());
    const commentIcon = float.getByRole("button", { name: "Comment on selection", exact: true });
    await expect(commentIcon.locator("svg")).toBeVisible();
    await expect(commentIcon.locator(".floating-toolbar-label")).toBeHidden();
    await expect(float.getByRole("button", { name: /Suggest/ })).toHaveCount(0);
    await expect(float.getByRole("button", { name: "Underline", exact: true })).toBeHidden();
    await expect(float.getByRole("button", { name: "Heading 2", exact: true })).toBeHidden();
    await page.screenshot({ path: info.outputPath("compact-toolbar.png") });
    await float.locator('summary[aria-label="Paragraph style"]').click();
    const options = float.locator("details[open] .floating-toolbar-options");
    await expect(options).toBeVisible();
    const bounds = await options.boundingBox();
    expect(bounds!.width).toBeGreaterThan(180);
    expect(bounds!.height).toBeGreaterThan(200);
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    await page.screenshot({ path: info.outputPath("paragraph-menu.png") });
    await page.keyboard.press("Escape");
    await expect(float.locator("details[open]")).toHaveCount(0);
    await expect(float).toBeVisible();
    await expect(float.locator('summary[aria-label="Paragraph style"]')).toBeFocused();
    await float.locator('summary[aria-label="More formatting"]').click();
    await float.getByRole("button", { name: "Underline", exact: true }).click();
    await expect(page.locator("#editor u")).toHaveText("every document tool");
    await commentIcon.click();
    await expect(page).toHaveURL(/#c\//);
    await expect(page.locator("#zoom-passage")).toHaveAttribute("aria-label", "every document tool");
    await expect(float).toBeHidden();
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

for (const [trigger, selector] of [
  ["- ", "ul li"], ["1. ", "ol li"], ["> ", "blockquote"],
  ["# ", "h1"], ["## ", "h2"], ["### ", "h3"], ["```", "pre"],
  ["[ ] ", 'li:has(input[type="checkbox"])'],
] as const) {
  test(`document Markdown ${JSON.stringify(trigger)} transforms and survives reload`, async ({ page }) => {
    const session = await startSession({ prefix: "zoom-document-markdown-", seat: "agent" });
    const quiet = quietPage(page);
    try {
      append(session, "A paragraph before the new block.");
      await zoomReady(page, session);
      const host = page.locator("#editor");
      await selectPhrase(page, "A paragraph before the new block.");
      await host.press("ArrowRight");
      await host.press("Enter");
      await page.keyboard.type(trigger, { delay: 20 });
      if (trigger === "```") await host.press("Enter");
      await page.keyboard.type("kept document wording");
      await expect(host.locator(selector).last()).toContainText("kept document wording");
      // Poll the durable record for the LAST typing burst, not merely the rule's earlier txn.
      await expect.poll(() => zettel(["read", session.rec], session.home).stdout)
        .toContain("kept document wording");
      await page.reload();
      await expect(host.locator(selector).last()).toContainText("kept document wording");
      quiet.assertQuiet();
    } finally { await session.stop(); }
  });
}

for (const surface of ["document", "reply"] as const) test(`every advertised formatting shortcut acts in the reading ${surface}`, async ({ page }) => {
  const session = await startSession({ prefix: `zoom-shortcuts-${surface}-`, seat: "agent" });
  const quiet = quietPage(page);
  try {
    append(session, "Select these words for formatting.");
    const thread = comment(session, handleFor(session, "Select these words"), "Discuss formatting.");
    await zoomReady(page, session);
    if (surface === "reply") await clickDoor(page);
    const field = page.locator(surface === "reply" ? ".zoom-composer-input" : "#editor");
    if (surface === "reply") { await field.click(); await page.keyboard.type("Select these words for formatting."); }
    const select = async () => {
      await field.evaluate(el => {
        (el as HTMLElement).focus();
        const block = [...el.querySelectorAll("[data-z]")].find(n => n.textContent?.includes("Select these words"))!;
        const range = document.createRange(); range.selectNodeContents(block);
        const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
      });
    };
    const selectors = { bold: "strong", italic: "em", underline: "u", strikethrough: "s", "inline-code": "code",
      link: 'a[href="https://example.test/shortcut"]', "heading-1": "h1", "heading-2": "h2", "heading-3": "h3", paragraph: "p" };
    for (const id of ["bold", "italic", "underline", "strikethrough", "inline-code", "link", "heading-1", "heading-2", "heading-3", "paragraph"] as const) {
      await select();
      const toolbar = page.getByRole("toolbar", { name: "Selection tools" });
      await expect(toolbar).toBeVisible();
      const shortcut = shortcutFor(id);
      await expect(toolbar.locator(`[data-shortcut-home="${id}"]`)).toHaveAttribute("aria-keyshortcuts", shortcut.ariaKeyShortcuts);
      const before = txnNames(session.rec).length;
      const keys = ["ControlOrMeta", ...(shortcut.combo.alt ? ["Alt"] : []), ...(shortcut.combo.shift ? ["Shift"] : []), shortcut.combo.key].join("+");
      await page.keyboard.press(keys);
      if (id === "link") {
        const url = page.getByRole("textbox", { name: "Link URL" });
        await expect(url).toBeFocused();
        await url.fill("https://example.test/shortcut");
        await url.press("Enter");
      }
      await expect(field.locator(selectors[id]).filter({ hasText: "Select these words" }).first()).toBeVisible();
      if (surface === "document") await expect.poll(() => txnNames(session.rec).length).toBeGreaterThan(before);
    }
    await select();
    await page.keyboard.press("Alt+F10");
    await expect.poll(() => page.getByRole("toolbar", { name: "Selection tools" }).evaluate(el => el.contains(document.activeElement))).toBe(true);
    await select();
    if (surface === "reply") {
      await page.keyboard.press("ControlOrMeta+Enter");
      await expect.poll(() => zettel(["read", session.rec, "--comments"], session.home).stdout).toContain("example.test/shortcut");
    } else {
      await page.keyboard.press("ControlOrMeta+Shift+M");
      await expect(page.locator("#editor")).toHaveAttribute("data-aperture", "");
    }
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

// Row 112: these are layout receipts, deliberately additional to the deterministic gates.
import { seedWalkPassage } from "./walk-passage.fixture.ts";

for (const pair of ["0-1", "0-2", "2-3"] as const) test(`walk 2/11: three scroll readings for ${pair}`, async ({ page }, info) => {
  const session = await startSession({ prefix: "walk-scroll-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    const fixture = seedWalkPassage(session);
    await page.setViewportSize({ width: 1280, height: pair === "0-1" ? 160 : 500 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await zoomReady(page, session);
    const route = async (hash: string) => {
      await page.evaluate(hash => { location.hash = hash; }, hash);
      await expect.poll(() => new URL(page.url()).hash).toBe(hash);
      await settled(page);
    };
    if (pair === "2-3") await route(`#c/${fixture.first}`);
    await page.evaluate(() => scrollTo(0, 40));
    const before = await page.evaluate(() => scrollY);
    expect(before).toBe(40);
    await route(pair === "0-1" ? `#p/${fixture.first}` : pair === "0-2" ? `#c/${fixture.first}` : `#t/${fixture.root}`);
    if (pair === "0-1") {
      await expect(page.locator(".zoom-passage-row")).toHaveCount(2);
      await expect(page.locator(".zoom-passage-line")).toHaveText(["First question.", "Second question."]);
      // Current Level 1 gaps, characterized rather than redesigned in this branch.
      await expect(page.locator("#zoom-composer")).toBeHidden();
      await expect(page.locator(".zoom-passage-row time")).toHaveCount(0);
    }
    await page.evaluate(() => scrollTo(0, 100));
    const inside = await page.evaluate(() => scrollY);
    expect(inside).toBeGreaterThan(before);
    await page.screenshot({ path: info.outputPath(`${pair}-child.png`) });
    await page.keyboard.press("Escape");
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(before);
    await settled(page);
    const after = await page.evaluate(() => scrollY);
    expect([before, inside, after]).toEqual([40, inside, 40]);
    await info.attach("scroll-readings", { body: JSON.stringify({ before, inside, after }), contentType: "application/json" });
    await page.screenshot({ path: info.outputPath(`${pair}-restored.png`) });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

test("walk 3: door dismisses on descent, climb, back/forward and record switch", async ({ page }) => {
  const session = await startSession({ prefix: "walk-door-", seat: "agent" });
  try {
    const fixture = seedWalkPassage(session);
    const otherPath = `${session.home}/other.zettel`;
    for (const args of [["init", otherPath, "--agent", session.seat],
      ["--agent", session.seat, "append", otherPath, "# Other record\n\nOther reading."]]) {
      const run = zettel(args, session.home);
      expect(run.status, run.stderr).toBe(0);
    }
    await zoomReady(page, session);
    await raiseDoor(page);
    await page.evaluate(hash => { location.hash = hash; }, `#c/${fixture.first}`);
    await expect(page.locator(".zoom-door")).toHaveAttribute("hidden", "");
    await page.keyboard.press("Escape");
    await expect(page.locator("#editor")).not.toHaveAttribute("inert", "");
    await expect(page.locator(".zoom-door")).toHaveAttribute("hidden", "");
    await raiseDoor(page);
    await page.goForward();
    await expect(page.locator(".zoom-door")).toHaveAttribute("hidden", "");
    await page.goBack();
    await expect(page.locator(".zoom-door")).toHaveAttribute("hidden", "");
    await raiseDoor(page);
    if (!await page.locator("#zoom-sidebar").isVisible()) await page.locator("#zoom-nav-toggle").click();
    await page.locator(".zoom-doc-row", { hasText: "Other record" }).click();
    await expect(page.locator("#editor")).toContainText("Other reading.");
    await expect(page.locator(".zoom-door:not([hidden])")).toHaveCount(0);
  } finally { await session.stop(); }
});

test("walk 7/8/16: computed chips, second-level Reply, sidebar breakpoint and back bounds", async ({ page }) => {
  const css = ["tokens.css", "document.css", "zoom.css"].map(file => readFileSync(`tools/newsprint/web/.shell/${file}`, "utf8")).join("\n");
  await page.setContent(`<style>${css}</style><div id="zoom-frame"><main id="zoom-page"><div id="zoom-conversation">
    <div id="zoom-back"><button class="zoom-back">← esc</button></div>
    <article class="zoom-turn"><div class="zoom-turn-body"><span class="mention">@archivist/claude</span></div><button class="zoom-turn-reply">Reply</button></article>
    <div class="zoom-composer-input"><span class="mention">@archivist/claude</span></div>
    <div class="zoom-mention-menu"><span class="zoom-mention-name">@archivist/claude</span></div>
    </div></main></div>`);
  for (const selector of [".zoom-turn-body .mention", ".zoom-composer-input .mention", ".zoom-mention-name"]) {
    const chip = page.locator(selector);
    await expect(chip).toHaveText("@archivist/claude");
    await expect(chip).toHaveCSS("padding", "3px 5px");
    await expect(chip).toHaveCSS("border-radius", "3px");
    const wash = await chip.evaluate(el => getComputedStyle(el).backgroundColor);
    expect(wash).toMatch(/0\.1\)?$/);
  }
  await page.mouse.move(0, 0);
  await expect(page.locator(".zoom-turn-reply")).toHaveCSS("opacity", "0");
  await page.locator(".zoom-turn").hover();
  await expect(page.locator(".zoom-turn-reply")).toHaveCSS("opacity", "1");
  await page.mouse.move(0, 0);
  await page.locator(".zoom-turn-reply").focus();
  await expect(page.locator(".zoom-turn-reply")).toHaveCSS("opacity", "1");
  for (const width of [430, 1099, 1100, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const nav of ["open", "closed"]) {
      await page.evaluate(nav => { document.body.dataset.nav = nav; }, nav);
      await settled(page);
      const bounds = await page.evaluate(() => {
        const back = document.querySelector(".zoom-back")!.getBoundingClientRect();
        const column = document.querySelector("#zoom-conversation")!.getBoundingClientRect();
        return { left: back.left, column: column.left, right: back.right, frame: document.querySelector("#zoom-frame")!.getBoundingClientRect().left };
      });
      expect(bounds.left).toBeGreaterThanOrEqual(bounds.frame);
      expect(bounds.right).toBeLessThanOrEqual(bounds.column);
      expect(bounds.right).toBeLessThanOrEqual(width);
    }
  }
});

// THE ASK MUST NAME THE SEAT THIS PAGE IS SEATED AS. `composerOwed` reads `.mentioned`, which is
// computed against the last live reply, so a mention of some other spelling of the reader leaves
// the row correctly silent -- this scene was red for exactly that reason before it ever gated the
// feature. The session's seat is the prompt's ("julian-krispel"), never a name a test picked.
for (const decide of ["accept", "reject"] as const) test(`walk 9: ${decide} answers the named ask; later ask renews it`, async ({ page }) => {
  const session = await startSession({ prefix: "walk-decision-", seat: "agent" });
  try {
    append(session, "Old wording for review.");
    const block = handleFor(session, "Old wording for review.");
    const thread = comment(session, block, "Review this passage.");
    const answer = await staffTool(session, "zettel_reply", { handle: thread, markdown: `@${session.seat} Please decide.`, seat: "archivist/claude" });
    await staffTool(session, "zettel_suggest", { handle: block, text: "New wording for review.", thread, attach: answer.reply, seat: "archivist/claude" });
    await zoomReady(page, session);
    await page.evaluate(hash => { location.hash = hash; }, `#c/${thread}`);
    await expect(page.locator(".zoom-foot-owed")).toBeVisible();
    await expect(page.locator(".zoom-composer-more")).toBeVisible();
    await page.locator(`.zoom-decision-${decide}`).click();
    await expect(page.locator(".zoom-foot-owed")).toBeHidden();
    await expect(page.locator(".zoom-composer-more")).toBeVisible(); // opener still may finish it
    await staffTool(session, "zettel_reply", { handle: thread, markdown: `@${session.seat} Another question.`, seat: "archivist/claude" });
    await expect(page.locator(".zoom-foot-owed")).toBeVisible();
    await page.goto(`${session.origin}/r/?view=zoom&as=other#c/${thread}`);
    await expect(page.locator(".zoom-turn")).not.toHaveCount(0);
    await expect(page.locator(".zoom-composer-more")).toBeHidden();
  } finally { await session.stop(); }
});

test("walk 11/14: two conversation heads at normal width; sidebar defaults to the window breakpoint", async ({ page }, info) => {
  const session = await startSession({ prefix: "walk-level1-", seat: "agent" });
  try {
    const fixture = seedWalkPassage(session);
    for (const width of [1099, 1100, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await page.addInitScript(() => localStorage.removeItem("newsprint:sidebar"));
      await zoomReady(page, session);
      await expect(page.locator("#zoom-sidebar")).toHaveAttribute("aria-hidden", String(width < 1100));
    }
    await clickDoor(page);
    await expect.poll(() => new URL(page.url()).hash).toMatch(/^#p\//);
    await expect(page.locator(".zoom-passage-row")).toHaveCount(2);
    await page.screenshot({ path: info.outputPath("level-1-two-conversations.png"), fullPage: true });
    await page.locator(`.zoom-passage-row[data-thread="${fixture.second}"]`).click();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#c/${fixture.second}`);
    await expect(page.locator(".zoom-turn-body")).toHaveText("Second question.");
    await page.keyboard.press("Escape");
    await expect(page.locator(".zoom-passage-row")).toHaveCount(2);
  } finally { await session.stop(); }
});

import { build } from "esbuild";
import { resolve } from "node:path";
test("walk 6: visible reply times and named regions without native tooltips at levels 2 and 3", async ({ page }, info) => {
  const css = ["tokens.css", "zoom.css"].map(file => readFileSync(`tools/newsprint/web/.shell/${file}`, "utf8")).join("\n");
  await page.setContent(`<style>${css}</style><main id="zoom-page"><div id="zoom-conversation"><div id="level2"></div><div id="level3"></div></div></main>`);
  // THE SAME `node:crypto` STUB THE SHIPPING BUNDLES USE (tools/zettel-cli/build.mjs:131, and its
  // note "same stub, third site"). `view.ts` reaches `@zettel/collaboration` transitively, so a
  // browser build of it without this alias fails to resolve a node builtin -- which is a build
  // error, not a page fact, and it reads as this scene's subject failing.
  const bundle = await build({ bundle: true, write: false, format: "iife", platform: "browser",
    alias: { "node:crypto": resolve("tools/newsprint/web/crypto-stub.ts") }, stdin: {
    resolveDir: process.cwd(), contents: `
      import { renderConversation } from './tools/newsprint/web/.shell/zoom/conversation/view.ts';
      import { turnsOf } from './tools/newsprint/web/.shell/zoom/conversation/turns.ts';
      const replies = ['First', 'Same run', 'Tomorrow'].map((text, i) => ({
        author: 'nik', handle: 'turn-' + i, text, blocks: [{ text, kind: 'paragraph', marks: [] }], reactions: [], deleted: false,
      }));
      const times = [Date.parse('2026-09-09T09:07:00Z'), Date.parse('2026-09-09T09:08:00Z'), Date.parse('2026-09-10T10:09:00Z')];
      const turns = turnsOf(replies, h => times[Number(h.split('-')[1])], Date.parse('2026-09-11T12:00:00Z'));
      const model = { turns, self: 'julian', replies: () => 0, open: () => {}, answer: () => {}, head: null };
      renderConversation(document.getElementById('level2'), model);
      renderConversation(document.getElementById('level3'), { ...model, head: {
        turn: { ...turns[0], reply: { ...replies[0], handle: 'head' } }, date: 'Wednesday 9 September', rule: '3 replies · Wednesday 9 September',
      }});
    `,
  } });
  await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
  for (const level of ["#level2", "#level3"]) {
    const host = page.locator(level);
    await expect(host.locator(".zoom-day-rule")).toHaveText("Thursday 10 September");
    const turns = host.locator(".zoom-turn:not([data-head])");
    await expect(turns.nth(0).locator(".zoom-turn-time")).toHaveText("09:07");
    await expect(turns.nth(1).locator(".zoom-turn-time")).toHaveText("09:08");
    for (const turn of await turns.all()) {
      await expect(turn).not.toHaveAttribute("title");
      await expect(turn).toHaveAccessibleName("Reply by nik");
    }
    await expect(turns.nth(2).locator(".zoom-turn-time")).toHaveText("10:09");
    const rects = await turns.nth(0).evaluate(el => {
      const name = el.querySelector(".zoom-turn-name")!.getBoundingClientRect();
      const clock = el.querySelector(".zoom-turn-time")!.getBoundingClientRect();
      return { gap: clock.left - name.right, baseline: clock.bottom - name.bottom };
    });
    expect(rects.gap).toBe(8);
    expect(Math.abs(rects.baseline)).toBeLessThanOrEqual(3);
  }
  await expect(page.locator("#level3 .zoom-branch-rule")).toHaveText("3 replies · Wednesday 9 September");
  await page.screenshot({ path: info.outputPath("time-rule-levels-2-and-3.png"), fullPage: true });
});

test.describe("row 105 marks only", () => {
  test.use({ hasTouch: true });
  test("unchanged editable prose, one gutter, keyboard and tap decisions, and stale refusal", async ({ page }, info) => {
    const session = await startSession({ prefix: "zoom-marks-only-", seat: "agent" });
    const quiet = quietPage(page);
    try {
      await page.setViewportSize({ width: 1200, height: 900 });
      append(session, "Old paragraph wording.\n\n- Old list wording.");
      const paragraph = handleFor(session, "Old paragraph wording.");
      const item = handleFor(session, "Old list wording.");
      await zoomReady(page, session);
      const editor = page.locator("#editor");
      const before = await editor.innerText();
      const threads: string[] = [];
      for (const [handle, text] of [[paragraph, "New paragraph wording."], [item, "New list wording."]] as const) {
        const thread = comment(session, handle, "Review this wording.");
        threads.push(thread);
        await staffTool(session, "zettel_suggest", { handle, text, thread, note: "A more accurate word.", seat: "archivist/claude" });
      }
      const marks = page.locator(".zoom-suggestion-mark");
      await expect(marks).toHaveCount(2);
      expect(await editor.innerText()).toBe(before);
      await expect(editor.locator('p[data-open-suggestion]')).toHaveCount(1);
      await expect(editor.locator('li[data-open-suggestion]')).toHaveCount(1);
      await expect(editor.locator('ul[data-open-suggestion], ol[data-open-suggestion], details[data-open-suggestion]')).toHaveCount(0);
      await expect(editor.locator('[contenteditable="false"]')).toHaveCount(0);
      const geometry = await page.evaluate(() => {
        const left = document.querySelector("#editor")!.getBoundingClientRect().left;
        const blocks = [...document.querySelectorAll("#editor [data-open-suggestion]")].map(el => el.getBoundingClientRect());
        return [...document.querySelectorAll(".zoom-suggestion-mark")].map(el => {
          const rect = el.getBoundingClientRect();
          const spine = getComputedStyle(el.querySelector("button")!, "::before");
          return { offset: left - rect.left - parseFloat(spine.left), width: spine.width,
            color: spine.backgroundColor, spineHeight: parseFloat(spine.height),
            height: rect.height, blockHeight: blocks.find(block => Math.abs(block.top - rect.top) < 1)?.height };
        });
      });
      for (const mark of geometry) {
        expect(mark.offset).toBeCloseTo(18);
        expect(mark.width).toBe("2px");
        expect(mark.height).toBe(mark.blockHeight);
        expect(mark.spineHeight).toBeCloseTo(mark.height, 1);
        expect(mark.color).toBe("rgb(46, 97, 82)");
      }
      const trigger = marks.first().locator(".zoom-suggestion-trigger");
      const sentence = marks.first().locator(".zoom-suggestion-sheet button");
      await trigger.hover();
      await expect(sentence).toBeVisible();
      await expect(sentence).toHaveText(new RegExp(`^Suggested by ${session.seat} · .+ · changes wording\\. Open to accept or reject ›$`));
      await page.mouse.move(0, 0);
      await expect(sentence).toBeHidden();
      await trigger.focus();
      await expect(sentence).toBeVisible();
      await page.keyboard.press("Tab");
      await expect(sentence).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(new RegExp(`#c/${threads[0]}$`));
      await page.locator(".zoom-decision-accept").click();
      await expect(page.locator('.zoom-decision[data-status="accepted"]')).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(marks).toHaveCount(1);
      await expect(editor.locator("p[data-open-suggestion]")).toHaveCount(0);

      // Real typing in pending prose must work, then the card must explain why Accept cannot.
      await selectPhrase(page, "list wording.");
      await page.keyboard.type("edited list wording.");
      await expect.poll(() => editor.locator("li").innerText()).toBe("Old edited list wording.");
      const remaining = marks.locator(".zoom-suggestion-trigger");
      await remaining.tap();
      const link = marks.locator(".zoom-suggestion-sheet button");
      await expect(link).toBeVisible();
      await page.screenshot({ path: info.outputPath("row105-list-spine-tap.png") });
      await link.tap();
      await expect(page).toHaveURL(new RegExp(`#c/${threads[1]}$`));
      await expect(page.locator(".zoom-suggestion-stale")).toHaveText("Stale — the wording has changed since this was suggested. Reject it or request a new suggestion.");
      const writes = txnNames(session.rec).length;
      await page.locator(".zoom-decision-accept").click();
      await expect(page.locator(".zoom-suggestion-refusal")).toHaveText("accept: this proposal is stale — the wording has changed since it was suggested. Reject it or request a new suggestion. Nothing was written.");
      expect(txnNames(session.rec)).toHaveLength(writes);
      await page.screenshot({ path: info.outputPath("row105-stale-decision.png") });
      await page.locator(".zoom-decision-reject").click();
      await expect(page.locator('.zoom-decision[data-status="rejected"]')).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(marks).toHaveCount(0);
      await expect(editor.locator("[data-open-suggestion]")).toHaveCount(0);
      expect(await editor.locator("li").innerText()).toBe("Old edited list wording.");
      quiet.assertQuiet();
    } finally { await session.stop(); }
  });
});

for (const pick of [false, true]) test(`mention editing recovers after deleting ${pick ? "a completed chip" : "the query"} and typing again`, async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-mention-reset-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    append(session, "A passage to discuss.");
    const thread = comment(session, handleFor(session, "A passage to discuss."), "A first turn.");
    replyAs(session, "nik", thread, "Another participant.");
    await zoomReady(page, session);
    await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}#c/${thread}`);
    const field = page.locator(".zoom-composer-input");
    await expect(field).toBeVisible();
    await field.click();
    await page.keyboard.type("@ni");
    await expect(page.locator(".zoom-mention-menu")).toBeVisible();
    if (pick) {
      await field.press("Enter");
      await expect(field.locator('.mention[contenteditable="false"]')).toHaveCount(1);
    }
    for (let i = 0; i < 6; i++) await field.press("Backspace");
    await page.keyboard.type("A fresh reply");
    await page.screenshot({ path: info.outputPath("after-backspace.png") });
    await expect(field).toHaveAttribute("data-empty", "false");
    await expect(field).toHaveText("A fresh reply");
    await expect(page.locator(".zoom-mention-menu")).toBeHidden();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.locator(".zoom-turn").last()).toContainText("A fresh reply");
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

test("mention options are unobscured near the passage header", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-mention-layer-", seat: "agent" });
  try {
    await page.setViewportSize({ width: 1000, height: 600 });
    append(session, "A passage to discuss.\n\nRoster.");
    const thread = comment(session, handleFor(session, "Roster."), "A first turn.");
    for (const seat of ["nik", "archivist/claude", "advisor/claude"]) replyAs(session, seat, thread, "Another participant.");
    await zoomReady(page, session);
    await page.evaluate(() => document.fonts.ready);
    await selectPhrase(page, "A passage to discuss.");
    await page.getByRole("button", { name: "Comment on selection", exact: true }).click();
    await settled(page);
    const field = page.locator(".zoom-composer-input");
    await field.click();
    await page.keyboard.type("@");
    const menu = page.getByRole("listbox", { name: "Mention a seat" });
    await expect(menu).toBeVisible();
    await page.screenshot({ path: info.outputPath("mention-menu.png") });
    await expect(menu.getByRole("option")).toHaveCount(4); // three people and Hire
    // The aperture is opaque but inert, so ordinary hit testing looks through the visual obstruction.
    await page.locator("#editor").evaluate(el => { (el as HTMLElement).inert = false; (el as HTMLElement).style.pointerEvents = "auto"; });
    expect(await menu.getByRole("option").evaluateAll(rows => rows.map(row => {
      const r = row.getBoundingClientRect();
      return [r.top + 2, r.top + r.height / 2, r.bottom - 2].every(y => row.contains(document.elementFromPoint(r.x + r.width / 2, y)));
    }))).toEqual([true, true, true, true]);
  } finally { await session.stop(); }
});

for (const another of [false, true]) test(`archiving the open record confirms the change and Undo restores it (${another ? "next record" : "last record"})`, async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-archive-feedback-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    append(session, "A record to put away.\n\n" + Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1}: keep my place while I put this record away.`).join("\n\n"));
    if (another) {
      const other = `${session.home}/next.zettel`;
      expect(zettel(["init", other, "--agent", session.seat], session.home).status).toBe(0);
      expect(zettel(["--agent", session.seat, "append", other, "The next active record."], session.home).status).toBe(0);
    }
    await zoomReady(page, session);
    await settled(page);
    await page.evaluate(() => window.scrollTo(0, 400));
    const scroll = await page.evaluate(() => window.scrollY);
    expect(scroll).toBeGreaterThan(0);
    const url = page.url();
    const editor = await page.locator("#editor").elementHandle();
    await page.getByRole("button", { name: "Acts for this record", exact: true }).click();
    await page.getByRole("menuitem", { name: "Archive this record", exact: true }).click();
    const notice = page.locator(".zoom-archive-notice");
    await expect(notice.getByRole("status")).toContainText("archived.");
    await expect(page.locator(".zoom-record-archived")).toBeVisible();
    expect(page.url()).toBe(url);
    expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
    expect(await editor!.evaluate(el => el === document.querySelector("#editor"))).toBe(true);
    await page.getByRole("button", { name: "Acts for this record", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Restore this record", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.screenshot({ path: info.outputPath("archived.png") });
    await notice.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(notice.getByRole("status")).toContainText("restored.");
    await expect(page.locator(".zoom-record-archived")).toBeHidden();
    expect(page.url()).toBe(url);
    expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
    expect(await editor!.evaluate(el => el === document.querySelector("#editor"))).toBe(true);
    await expect(page.locator("#editor")).toContainText("A record to put away.");
    await page.getByRole("button", { name: "Acts for this record", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Archive this record", exact: true })).toBeVisible();
    await expect(notice).toBeHidden({ timeout: 10_000 });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

test("record links preview on hover and keyboard caret, open a tab, and edit in place", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-link-preview-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    append(session, "Before [linked words](https://example.test/before) after.");
    await zoomReady(page, session);
    await settled(page);
    await selectPhrase(page, "after.");
    await page.keyboard.press("ArrowRight");
    const link = page.locator('#editor a').first();
    await link.hover();
    const preview = page.getByRole("group", { name: "Link preview", exact: true });
    await expect(preview).toBeVisible();
    const linkBox = (await link.boundingBox())!;
    const previewBox = (await preview.boundingBox())!;
    // Move through the gap at a human pace, instead of Playwright teleporting onto the action.
    await page.mouse.move(linkBox.x + linkBox.width / 2, (linkBox.y + previewBox.y + previewBox.height) / 2);
    await page.waitForTimeout(400);
    await expect(preview).toBeVisible();
    await page.mouse.move(2, 2);
    const float = page.locator('.zoom-float');
    await page.waitForFunction(() => (document.querySelector(".zoom-float") as HTMLElement).hidden);
    // The dismissed surface is already inert, but remains painted long enough to fade.
    expect(await float.evaluate(el => (el as HTMLElement).inert)).toBe(true);
    expect(await float.evaluate(el => Number(getComputedStyle(el).opacity))).toBeGreaterThan(0);
    await expect(preview).toBeHidden();
    await link.hover();
    const target = preview.getByRole("link", { name: "Open link in new tab" });
    await expect(target).toHaveAttribute("href", "https://example.test/before");
    await page.context().route("https://example.test/**", route => route.fulfill({ body: "Link destination" }));
    const popupPromise = page.waitForEvent("popup", { timeout: 10_000 });
    const targetBox = (await target.boundingBox())!;
    await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2, { steps: 40 });
    // The native trace closes the preview on selectionchange BEFORE pointerdown arrives.
    await page.evaluate(() => document.dispatchEvent(new Event("selectionchange")));
    expect(await float.evaluate(el => (el as HTMLElement).hidden)).toBe(false);
    // Native WebKit may update selection after pointerdown, before compatibility mousedown.
    await page.evaluate(() => document.addEventListener('pointerdown', () => {
      queueMicrotask(() => document.dispatchEvent(new Event('selectionchange')));
    }, { once: true }));
    await page.mouse.down();
    // WKWebView can also deliver selectionchange between press and release with the caret elsewhere.
    await page.evaluate(() => document.dispatchEvent(new Event("selectionchange")));
    expect(await float.evaluate(el => (el as HTMLElement).hidden)).toBe(false);
    await page.mouse.up();
    const popup = await popupPromise;
    await expect(popup).toHaveURL("https://example.test/before");
    await popup.close();
    await link.hover();
    await preview.getByRole("button", { name: "Edit link", exact: true }).hover();
    await page.mouse.down();
    await page.evaluate(() => document.dispatchEvent(new Event("selectionchange")));
    await page.mouse.up();
    await expect(page.getByRole("textbox", { name: "Link URL", exact: true })).toHaveValue("https://example.test/before");
    await page.getByRole("textbox", { name: "Link URL", exact: true }).fill("https://example.test/after");
    await page.getByRole("button", { name: "Apply link", exact: true }).click();
    await expect(page.locator('#editor a')).toHaveAttribute("href", "https://example.test/after");
    await expect(page.locator('#editor')).toHaveText("Before linked words after.");
    await selectPhrase(page, "Before ");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(preview).toBeVisible();
    await expect(preview.getByRole("link")).toHaveAttribute("href", "https://example.test/after");
    await page.screenshot({ path: info.outputPath("link-preview.png") });
    await page.keyboard.press("Escape");
    await expect(page.locator('.zoom-float')).toBeHidden();
    await page.mouse.move(2, 2);
    // Near the viewport edge the preview flips below the link; its hover bridge must flip too.
    await page.addStyleTag({ content: '#editor a { position: fixed; top: 12px; left: 50%; z-index: 35; }' });
    await link.hover();
    await expect(page.locator('.zoom-float .floating-toolbar')).toHaveClass(/is-below/);
    const lowerLinkBox = (await link.boundingBox())!;
    const lowerPreviewBox = (await preview.boundingBox())!;
    await page.mouse.move(lowerLinkBox.x + lowerLinkBox.width / 2,
      (lowerLinkBox.y + lowerLinkBox.height + lowerPreviewBox.y) / 2);
    await page.waitForTimeout(400);
    await expect(preview).toBeVisible();
    await preview.getByRole("button", { name: "Edit link", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Link URL", exact: true })).toHaveValue("https://example.test/after");
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await float.evaluate(el => getComputedStyle(el).transitionDuration.split(",").every(t => parseFloat(t) === 0))).toBe(true);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(float).toBeHidden();
    quiet.assertQuiet();
  } finally { await session.stop(); }
});


test("editing a todo link prefills its URL and preserves the task text", async ({ page }) => {
  const session = await startSession({ prefix: "zoom-todo-link-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    append(session, "Links to review.\n\n- [ ] [linked words](https://example.test/before) after.");
    await zoomReady(page, session);
    await settled(page);
    const link = page.locator('#editor a').first();
    await link.hover();
    await page.getByRole("button", { name: "Edit link", exact: true }).click();
    const input = page.getByRole("textbox", { name: "Link URL", exact: true });
    await expect(input).toHaveValue("https://example.test/before");
    await expect(page.getByRole("button", { name: "Bold", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Comment on selection", exact: true })).toHaveCount(0);
    await input.fill("https://example.test/after");
    await page.getByRole("button", { name: "Apply link", exact: true }).click();
    await expect(link).toHaveAttribute("href", "https://example.test/after");
    await expect(link).toHaveText("linked words");
    await expect(page.locator('#editor')).toContainText("after.");
    await expect(page.locator('#editor input[type="checkbox"]')).toHaveCount(1);
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

for (const count of [1, 2]) test(`a discussed link shares one popover with ${count} conversation(s)`, async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-link-context-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    append(session, "Before [linked words](https://example.test/context) after.");
    const block = handleFor(session, "linked words");
    const first = comment(session, block, "First question.");
    if (count === 2) comment(session, block, "Another question.");
    await zoomReady(page, session);
    await settled(page);
    await selectPhrase(page, "after.");
    await page.keyboard.press("ArrowRight");
    const link = page.locator('#editor a').first();
    await link.hover();
    const toolbar = page.locator('.zoom-float');
    const conversation = toolbar.locator('.zoom-door-sheet');
    await expect(conversation).toContainText(`${count} conversation`);
    await expect(page.locator('body > .zoom-door')).toHaveCount(0);
    await expect(toolbar.getByRole('link', { name: 'Open link in new tab' })).toHaveAttribute('href', 'https://example.test/context');
    const row = (await conversation.boundingBox())!;
    const address = (await toolbar.locator('.floating-link-preview').boundingBox())!;
    expect(row.y).toBeGreaterThanOrEqual(address.y + address.height);
    await conversation.hover();
    await page.waitForTimeout(450);
    await expect(conversation).toBeVisible();
    await page.screenshot({ path: info.outputPath('combined-link-popover.png') });
    await toolbar.getByRole('button', { name: 'Edit link', exact: true }).click();
    await expect(toolbar.getByRole('textbox', { name: 'Link URL' })).toHaveValue('https://example.test/context');
    await expect(page.locator('.zoom-door')).toBeHidden();
    await expect(toolbar.getByRole('button', { name: 'Bold', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.mouse.move(2, 2);
    await link.hover();
    await conversation.hover();
    await page.mouse.down();
    await page.evaluate(() => document.dispatchEvent(new Event('selectionchange')));
    await page.mouse.up();
    await expect.poll(() => new URL(page.url()).hash).toBe(count === 1 ? `#c/${first}` : `#p/${first}`);
    await expect(toolbar).toBeHidden();
    quiet.assertQuiet();
  } finally { await session.stop(); }
});


test("a fragmented suggested ending renders readable Before and After passages", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-readable-diff-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    const prefix = "guru-ui#14236 — editor entity batching, refactored to in-store batchEntityUpserts (651KB conversion ~16.5s → 3.5s); plugins untouched, CI green, ";
    const original = prefix + "back to draft for Julian's pass.";
    const proposed = prefix + "ready for review again (no longer draft).";
    append(session, original);
    await staffTool(session, "zettel_introduce", { seat: "cc/diff-test", purpose: "Readable suggestion test fixture" });
    const suggestion = await staffTool(session, "zettel_suggest", {
      handle: handleFor(session, original), text: proposed, seat: "cc/diff-test",
    });
    await zoomReady(page, session);
    await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}#c/${suggestion.thread}`);
    const decision = page.locator(".zoom-decision");
    await expect(decision.locator(".zoom-suggestion-before")).toHaveText("Before" + original);
    await expect(decision.locator(".zoom-suggestion-after")).toHaveText("After" + proposed);
    await expect(decision.locator("del, ins")).toHaveCount(0);
    await settled(page);
    await page.screenshot({ path: info.outputPath("readable-suggestion-diff.png") });
    await decision.getByRole("button", { name: "Accept", exact: true }).click();
    await expect(decision).toContainText("accepted by");
    await page.keyboard.press("Escape");
    await expect(page.locator("#editor")).toContainText(proposed);
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

test("mention picker stays compact in a zoomed thread with long staff descriptions", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-compact-mentions-", seat: "agent" });
  try {
    // A 1860×1150 window at 250% zoom has this CSS viewport.
    await page.setViewportSize({ width: 744, height: 460 });
    append(session, "A passage to discuss.");
    const thread = comment(session, handleFor(session, "A passage to discuss."), "A first turn.");
    const purpose = "Payments, VAT and Stripe reconciliation — builds the code, runs the read-only checks against production, and explains everything that needs attention.";
    for (let i = 0; i < 8; i++) {
      await staffTool(session, "zettel_introduce", { seat: `cc/payments-${i}`, purpose });
    }
    await zoomReady(page, session);
    await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}#c/${thread}`);
    await settled(page);
    await page.locator(".zoom-composer-input").click();
    await page.keyboard.type("@");
    const menu = page.getByRole("listbox", { name: "Mention a seat" });
    await expect(menu.getByRole("option")).toHaveCount(9); // eight grants and Hire
    const bounds = await menu.boundingBox();
    expect(bounds!.height).toBeLessThanOrEqual(460 * 0.4 + 1);
    expect(bounds!.y).toBeGreaterThanOrEqual(8);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(744 - 8);
    expect(await menu.locator(".zoom-mention-purpose").first().evaluate(el => el.getBoundingClientRect().height)).toBeLessThanOrEqual(36);
    await expect(menu).toHaveCSS("opacity", "1");
    await page.screenshot({ path: info.outputPath("compact-mentions.png") });
    for (let i = 0; i < 7; i++) await page.keyboard.press("ArrowDown");
    const active = menu.locator('[aria-selected="true"]');
    const activeBox = await active.boundingBox();
    const menuBox = await menu.boundingBox();
    expect(activeBox!.y).toBeGreaterThanOrEqual(menuBox!.y);
    expect(activeBox!.y + activeBox!.height).toBeLessThanOrEqual(menuBox!.y + menuBox!.height);
    await page.keyboard.press("Enter");
    await expect(page.locator(".zoom-composer-input")).toContainText("@cc/payments-7");
    await expect(menu).toBeHidden();
  } finally { await session.stop(); }
});


test("thread quotes keep their rule and compact inset while drafting and after Send", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-thread-quotes-", seat: "agent" });
  try {
    const prose = "A passage with a quoted reply.";
    append(session, prose);
    const thread = comment(session, handleFor(session, prose), "Explain this passage.");
    await ready(page, `${session.origin}/r/?view=zoom&as=${session.seat}#c/${thread}`);
    const field = page.locator(".zoom-composer-input");
    await expect(field).toBeVisible();
    await field.click();
    await page.keyboard.type("> pruning also applies to non-terminal draft saves");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("what does that mean?");
    const draft = field.locator("blockquote");
    await expect(draft).toHaveText("pruning also applies to non-terminal draft saves");
    await page.screenshot({ path: info.outputPath("quote-draft.png") });
    await expect(draft).toHaveCSS("border-left-style", "solid");
    await expect(draft).toHaveCSS("border-left-width", "2px");
    await expect(draft).toHaveCSS("margin-left", "0px");
    await expect(draft).toHaveCSS("margin-right", "0px");
    await expect(draft).toHaveCSS("margin-top", "0px");
    await field.press("ControlOrMeta+Enter");
    const sent = page.locator(".zoom-turn-body blockquote");
    await expect(sent).toHaveText("pruning also applies to non-terminal draft saves");
    await expect(sent).toHaveCSS("border-left-style", "solid");
    await expect(sent).toHaveCSS("border-left-width", "2px");
    await expect(sent).toHaveCSS("margin-left", "0px");
    await expect(sent).toHaveCSS("margin-right", "0px");
    for (const [width, theme] of [[1440, "light"], [600, "dark"]] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((theme) => { document.documentElement.dataset["colorScheme"] = theme; }, theme);
      await settled(page);
      const quote = await sent.boundingBox();
      const body = await sent.locator("..").boundingBox();
      expect(quote!.x).toBeGreaterThanOrEqual(body!.x);
      expect(quote!.x + quote!.width).toBeLessThanOrEqual(body!.x + body!.width);
      await page.screenshot({ path: info.outputPath(`quote-sent-${theme}.png`) });
    }
  } finally { await session.stop(); }
});


test("quoted passage links open directly by click and keyboard", async ({ page }) => {
  const session = await startSession({ prefix: "zoom-passage-link-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    append(session, "Before [linked words](https://example.test/quoted) after. [A longer linked passage that wraps onto several lines when the reading column is narrow](https://example.test/wrapped)\n\n[Outside the passage](https://example.test/outside)");
    const thread = comment(session, handleFor(session, "linked words"), "Discuss this link.");
    const before = txnNames(session.rec);
    await ready(page, `${session.origin}/r/?view=zoom&as=${session.seat}#c/${thread}`);
    await expect(page.locator(".zoom-composer-input")).toBeVisible();
    await settled(page);
    await page.context().route("https://example.test/**", route => route.fulfill({ body: "Link destination" }));
    const follow = async (activate: () => Promise<unknown>, url: string): Promise<void> => {
      const [popup] = await Promise.all([page.waitForEvent("popup", { timeout: 10_000 }), activate()]);
      await expect(popup).toHaveURL(url);
      await popup.close();
      await expect(page).toHaveURL(new RegExp(`#c/${thread}$`));
      await expect(page.locator(".zoom-float")).toHaveAttribute("hidden", "");
      expect(await page.locator("#editor").evaluate(el => (el as HTMLElement).inert)).toBe(true);
    };
    const source = page.locator("#editor a").first();
    const box = (await source.boundingBox())!;
    await follow(() => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2), "https://example.test/quoted");
    const hit = page.locator(".zoom-passage-links a").first();
    await expect(page.locator(".zoom-passage-links a[href='https://example.test/outside']")).toHaveCount(0);
    await hit.focus();
    await follow(() => page.keyboard.press("Enter"), "https://example.test/quoted");
    await page.setViewportSize({ width: 600, height: 360 });
    await settled(page);
    await page.evaluate(() => window.scrollTo(0, 1000));
    const wrapped = page.locator(".zoom-passage-links a[href='https://example.test/wrapped']");
    await expect.poll(() => wrapped.count()).toBeGreaterThan(1);
    // Scroll delivery pins the passage on the next frame; wait for its real hit target.
    await expect.poll(() => page.locator('#editor a[href="https://example.test/wrapped"]').evaluate(el => {
      const rect = [...el.getClientRects()].at(-1)!;
      return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest("a")?.href;
    })).toBe("https://example.test/wrapped");
    const lastLine = (await page.locator('#editor a[href="https://example.test/wrapped"]').evaluate(el => {
      const rect = [...el.getClientRects()].at(-1)!;
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }));
    await follow(() => page.mouse.click(lastLine.x + lastLine.width / 2, lastLine.y + lastLine.height / 2), "https://example.test/wrapped");
    expect(txnNames(session.rec)).toEqual(before);
    await page.locator(".zoom-crumb-record").click();
    await expect(page.locator("#zoom-topbar .zoom-crumb-here")).toHaveText("r");
    await settled(page);
    await expect(page.locator(".zoom-passage-links a")).toHaveCount(0);
    await source.hover();
    await expect(page.getByRole("group", { name: "Link preview", exact: true }).getByRole("button", { name: "Edit link", exact: true })).toBeVisible();
    quiet.assertQuiet();
  } finally { await session.stop(); }
});

test("updates open full conversations, keep navigation unread, and acknowledge reading and replies", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-updates-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const prose = "Make the reading experience quieter, while keeping every conversation within reach.";
    append(session, prose);
    const thread = comment(session, handleFor(session, prose), "How does the revised navigation feel?\n\n" + "Earlier discussion about the reading experience.\n\n".repeat(16));
    const firstText = "The sidebar now keeps its width while records load. I also softened the transition into the last record.";
    replyAs(session, "cc/review", thread, firstText);
    const first = replyHandleFor(session, firstText);
    const nestedText = "One decision remains: should archived records appear only when someone asks to see them?";
    replyToTurn(session, "nik", first, nestedText);
    const nested = replyHandleFor(session, nestedText);
    const lastText = "The keyboard shortcuts are ready to try, too.\n\n" + "More detail about the keyboard shortcuts.\n\n".repeat(20);
    replyAs(session, "cc/review", thread, lastText);
    const last = replyHandleFor(session, "More detail about the keyboard shortcuts.   reply=");
    const before = txnNames(session.rec);
    await zoomReady(page, session);
    const trigger = page.locator(".zoom-state-dot");
    await expect(trigger).toContainText("3 updates for you");
    await trigger.click();
    await expect(page.getByRole("dialog", { name: "Updates for you" })).toHaveCount(0);
    const visibleReply = page.locator(`.zoom-turn[data-handle="${first}"]`);
    await expect(visibleReply).toBeFocused();
    await expect(page.locator("#zoom-passage")).toHaveAttribute("aria-label", prose);
    await expect(page.locator(".zoom-review-boundary")).toHaveText("New since you last read");
    await expect(page.locator(".zoom-turn[data-review-past]")).toHaveCount(1);
    const nav = page.getByRole("navigation", { name: "Review updates" });
    await expect(nav).toContainText("Reply 1 of 3");
    await settled(page);
    await expect(trigger).toContainText("3 updates");
    await page.screenshot({ path: info.outputPath("updates-reading.png") });
    await nav.getByRole("button", { name: "Next reply →", exact: true }).click();
    const nestedReply = page.locator(`.zoom-turn[data-handle="${nested}"]`);
    await expect(nestedReply).toBeFocused();
    await expect(nav).toContainText("Reply 2 of 3");
    await nav.getByRole("button", { name: "Next reply →", exact: true }).click();
    await expect(page.locator(`.zoom-turn[data-handle="${last}"]`)).toBeFocused();
    await expect(nav).toBeHidden();
    await settled(page); await expect(trigger).toContainText("3 updates");
    expect(txnNames(session.rec)).toEqual(before);

    // Only an actual reading gesture can acknowledge a reply passed under the sticky passage.
    await trigger.click(); await expect(visibleReply).toBeFocused(); await settled(page);
    await page.evaluate(() => new Promise<void>(resolve => {
      let y = scrollY, still = 0;
      const frame = () => { still = y === scrollY ? still + 1 : 0; y = scrollY;
        if (still >= 6) resolve(); else requestAnimationFrame(frame); };
      requestAnimationFrame(frame);
    }));
    await expect.poll(() => visibleReply.evaluate(el => el.getBoundingClientRect().top > document.getElementById("zoom-passage")!.getBoundingClientRect().bottom)).toBe(true);
    await page.mouse.move(1100, 500);
    await page.mouse.wheel(0, 600);
    await settled(page);
    await expect(trigger).toContainText("2 updates");
    expect(txnNames(session.rec)).toEqual(before);
    await nav.getByRole("button", { name: "Next reply →", exact: true }).click();
    await expect(nestedReply).toBeFocused();
    const field = page.locator("#zoom-composer .zoom-composer-input");
    await field.click(); await page.keyboard.type("Yes, keep archived records out until requested.");
    await page.keyboard.press("ControlOrMeta+Enter");
    const sent = page.locator(".zoom-turn").filter({ hasText: "Yes, keep archived records out until requested." });
    await expect(sent).toBeVisible(); await expect(trigger).toContainText("1 update");
    await settled(page);
    await expect.poll(() => sent.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.top >= 60 && box.bottom <= document.getElementById("zoom-level-foot")!.getBoundingClientRect().top;
    })).toBe(true);
    await page.screenshot({ path: info.outputPath("updates-replied.png") });
    replyToTurn(session, "nik", first, "Another question arrived after your reply.");
    await expect(trigger).toContainText("2 updates");
    await page.reload(); await expect(trigger).toContainText("2 updates");
    await trigger.click(); await expect(nav).toContainText("Reply 1 of 2");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(async () => {
      const box = (await nav.boundingBox())!; return box.x >= 0 && box.x + box.width <= 390;
    }).toBe(true);
    await settled(page);
    await page.screenshot({ path: info.outputPath("updates-narrow.png") });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(() => { document.documentElement.dataset["colorScheme"] = "dark"; });
    await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
    await settled(page);
    await page.screenshot({ path: info.outputPath("updates-dark.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});


test("flat threads preserve old references, quote into one draft, and return to the conversation", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-flat-threads-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const prose = "Keep the conversation in one reading column.";
    append(session, prose);
    const thread = comment(session, handleFor(session, prose), "Opening question");
    const root = replyHandleFor(session, "Opening question");
    replyToTurn(session, "nik", root, "First answer");
    const member = replyHandleFor(session, "First answer");
    replyToTurn(session, "cc/review", member, "Answer to that answer");
    const last = replyHandleFor(session, "Answer to that answer");
    await ready(page, `${session.origin}/r/?view=zoom&as=${session.seat}#t/${last}`);
    const turns = page.locator("#zoom-convo-body .zoom-turn");
    await expect(turns).toHaveCount(3);
    await expect(page.locator(".zoom-turn[data-head]")).toHaveAttribute("data-handle", root);
    await expect(page.locator(".zoom-turn-replies")).toHaveCount(0);
    await expect(page.locator(".zoom-turn-reference")).toContainText("First answer");
    const field = page.locator(".zoom-composer-input");
    await field.click(); await page.keyboard.type("Keep this answer");
    const answer = page.locator(`.zoom-turn[data-handle="${member}"]`);
    await answer.hover();
    await answer.getByRole("button", { name: "Reply", exact: true }).click();
    await expect(field).toHaveText("Keep this answer");
    await expect(page.locator(".zoom-composer-reference")).toContainText("First answer");
    await page.getByRole("button", { name: "Remove reply reference" }).click();
    await expect(field).toHaveText("Keep this answer");
    await expect(page.locator(".zoom-composer-reference")).toBeHidden();
    await answer.hover(); await answer.getByRole("button", { name: "Reply", exact: true }).click();
    await expect(page.locator(".zoom-composer-reference")).toBeVisible();
    await page.screenshot({ path: info.outputPath("flat-thread-draft.png") });
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(turns).toHaveCount(4);
    await expect(page.locator(".zoom-turn-replies")).toHaveCount(0);
    await expect(page.locator(".zoom-composer-reference")).toBeHidden();
    const sent = turns.filter({ hasText: "Keep this answer" });
    await expect(sent.locator(".zoom-turn-reference")).toContainText("First answer");
    await page.locator(".zoom-composer-input").evaluate(el => (el as HTMLElement).blur());
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(new RegExp(`#c/${thread}$`));
    await expect(page.locator(".zoom-turn-replies")).toHaveText("3 replies ›");
    await page.locator(".zoom-turn-replies").click();
    await expect(turns).toHaveCount(4);
    await page.setViewportSize({ width: 768, height: 1024 });
    await settled(page);
    await page.screenshot({ path: info.outputPath("flat-thread-narrow.png") });
    const reading = zettel(["read", session.rec, "--comments"], session.home).stdout;
    const line = reading.split("\n").find(row => row.includes("Keep this answer"));
    expect(line).toContain(`↳ reply=${member}`);
    quiet.assertQuiet();
  } finally { await session.stop(); }
});


test("below-fold replies offer a quiet catch-up door without moving the reading or draft", async ({ page }, info) => {
  const session = await startSession({ prefix: "zoom-live-arrivals-", seat: "agent" });
  const quiet = quietPage(page);
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const prose = "Discuss the changes while keeping your place.";
    append(session, prose);
    const thread = comment(session, handleFor(session, prose), "Opening question.\n\n" + "Earlier discussion stays in view.\n\n".repeat(30));
    await zoomReady(page, session);
    await page.evaluate(thread => { location.hash = `#c/${thread}`; }, thread);
    const field = page.locator("#zoom-composer .zoom-composer-input");
    await field.click(); await page.keyboard.type("Keep this unfinished thought");
    await page.evaluate(() => scrollTo(0, 160)); await settled(page);
    const reading = page.locator("#zoom-convo-body .zoom-turn").first();
    const before = await reading.boundingBox();
    const scroll = await page.evaluate(() => scrollY);
    replyAs(session, "cc/review", thread, "A new answer beyond the reading position.");
    const first = replyHandleFor(session, "A new answer beyond the reading position.");
    const arrival = page.getByRole("button", { name: "↓ 1 new reply", exact: true });
    await expect(arrival).toBeVisible(); await expect(field).toBeFocused();
    await expect(field).toHaveText("Keep this unfinished thought");
    expect(await page.evaluate(() => scrollY)).toBe(scroll);
    expect((await reading.boundingBox())!.y).toBe(before!.y);
    replyAs(session, "nik", thread, "A second answer beyond the reading position.");
    await expect(page.getByRole("button", { name: "↓ 2 new replies", exact: true })).toBeVisible();
    await settled(page);
    await page.screenshot({ path: info.outputPath("conversation-new-replies.png") });
    const beforeVisit = txnNames(session.rec);
    await page.getByRole("button", { name: "↓ 2 new replies", exact: true }).click();
    const firstReply = page.locator(`.zoom-turn[data-handle="${first}"]`);
    await expect(firstReply).toBeFocused();
    await expect(page.locator(".zoom-review-arrivals")).toBeHidden();
    await expect(field).toHaveText("Keep this unfinished thought");
    await expect(page.locator(".zoom-state-dot")).toContainText("2 updates");
    expect(txnNames(session.rec)).toEqual(beforeVisit);
    await settled(page); await page.screenshot({ path: info.outputPath("conversation-caught-up.png") });
    quiet.assertQuiet();
  } finally { await session.stop(); }
});


test("mention picker dismisses through keyup and keeps its action labels readable", async ({ page }, info) => {
  const session = await startSession({ prefix: "mention-dismissal-", seat: "agent" });
  try {
    append(session, "A passage to discuss.");
    const thread = comment(session, handleFor(session, "A passage to discuss."), "Who can review this?");
    replyAs(session, "nik", thread, "I can review it.");
    await zoomReady(page, session);
    await page.evaluate(t => { location.hash = `c/${t}`; }, thread);
    const field = page.locator(".zoom-composer-input");
    await expect(field).toBeVisible(); await settled(page);
    await field.click(); await page.keyboard.type("@n");
    const menu = page.locator(".zoom-mention-menu");
    await expect(menu).toBeVisible();
    await expect(menu.locator("[data-hire]")).toBeVisible();
    await expect(menu).toHaveCSS("opacity", "1");
    const name = menu.locator("[data-hire] .zoom-mention-name");
    expect(await name.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(field).toHaveAttribute("role", "textbox");
    const active = await field.getAttribute("aria-activedescendant");
    await expect(menu.locator('[aria-selected="true"]')).toHaveAttribute("id", active!);
    await page.screenshot({ path: info.outputPath("mention-picker.png") });
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden(); await expect(field).toBeFocused(); await expect(field).toHaveText("@n");
    await page.keyboard.type("i"); await expect(menu).toBeVisible();
    await page.keyboard.press("ControlOrMeta+A"); await page.keyboard.press("Backspace");
    await page.keyboard.type("@cc/stranger");
    await expect(menu).toContainText("Check the name");
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden(); await expect(field).toBeFocused();
    await page.keyboard.press("Escape"); await expect(field).not.toBeFocused();
  } finally { await session.stop(); }
});

test("failed mention lookup keeps the reply until Send retries successfully", async ({ page }, info) => {
  const session = await startSession({ prefix: "mention-lookup-", seat: "agent" });
  try {
    append(session, "A passage to discuss.");
    const thread = comment(session, handleFor(session, "A passage to discuss."), "Who can review this?");
    await page.route("**/.well-known/zettel/staff", route => route.fulfill({ status: 503, body: "Unavailable" }));
    await zoomReady(page, session);
    await page.evaluate(t => { location.hash = `c/${t}`; }, thread);
    const field = page.locator(".zoom-composer-input");
    await expect(field).toBeVisible(); await settled(page);
    await field.click(); await page.keyboard.type("Please ask @cc/quiet");
    await expect(page.locator(".zoom-mention-menu")).toContainText("Couldn’t load people");
    const before = txnNames(session.rec);
    await page.locator(".zoom-composer-send").click();
    await expect(page.getByText("Couldn’t load people. Your reply hasn’t been sent. Try Send again.", { exact: true })).toBeVisible();
    await expect(field).toHaveText("Please ask @cc/quiet"); expect(txnNames(session.rec)).toEqual(before);
    await expect(page.locator(".zoom-mention-menu")).toBeHidden(); await settled(page);
    await page.screenshot({ path: info.outputPath("mention-lookup-failed.png") });
    await page.unroute("**/.well-known/zettel/staff");
    // A successful read confirms this unknown name is intentional prose; it can now send.
    await page.locator(".zoom-composer-send").click();
    await expect(field).toHaveText("");
    await expect(page.getByText("Please ask @cc/quiet", { exact: true })).toBeVisible();
  } finally { await session.stop(); }
});
