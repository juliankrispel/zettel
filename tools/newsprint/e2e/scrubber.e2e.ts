import { test, expect, type Page } from "@playwright/test";
import { startSession as start, txnNames, typeInto, waitUntilReady, zettel, type Session } from "./harness.ts";

// THE TIME MACHINE, IN A REAL BROWSER (task 9, spec § 6 gate 7).
//
// The strip and the fade are geometry, and jsdom has been wrong about geometry five slices
// running (spec's own board row 17 citation) -- but the non-negotiable claim here is narrower
// and sharper than geometry: that the past is UNCONSTRUCTIBLE, not merely undisplayed, and that
// scrubbing the record never teaches the record anything. Both are about real input reaching a
// real DOM, which is exactly what jsdom cannot stand in for.
//
// `seat: "agent"` on purpose, matching vocabulary.e2e.ts: the seat prompt is surface.e2e.ts's
// gate, not this file's.
const startSession = (): Promise<Session> => start({ prefix: "newsprint-scrub-", seat: "agent" });

/** Append `n` real transactions to the record BEFORE the surface ever opens, so the strip has
 * more than the lone `init` transaction to draw ticks for. Returns the total txn count. */
const seedTxns = (s: Session, lines: readonly string[]): number => {
  for (const line of lines) {
    const r = zettel(["--agent", s.seat, "append", s.rec, line], s.home);
    expect(r.status, r.stderr).toBe(0);
  }
  return txnNames(s.rec).length;
};

// A DOCUMENT TALLER THAN THE WINDOW, in one transaction.
//
// Every fixture above this line is three short paragraphs, and that is exactly why the strip
// shipped four screens below the fold: on a document shorter than the viewport, an element in
// normal flow at the very end of `<body>` is on screen anyway, so "is the exit reachable" and
// "does the exit exist" gave the same answer for every gate in this file. `zettel append` takes a
// markdown SUBSET and splits on blank lines (`cmdAppend` → `Client.append`), so forty paragraphs
// cost one CLI spawn and one tick, not forty of each.
const seedTallDoc = (s: Session, paragraphs = 40): void => {
  const filler = "The record runs on past the bottom of the window, which is the whole point of "
    + "this fixture: a reader on a long document cannot see the foot of the page without scrolling "
    + "to it, and neither can a control parked there. ";
  const body = Array.from(
    { length: paragraphs },
    (_, i) => `Paragraph ${i + 1}. ${filler.repeat(2)}`,
  ).join("\n\n");
  const r = zettel(["--agent", s.seat, "append", s.rec, body], s.home);
  expect(r.status, r.stderr).toBe(0);
};

interface ExitGeometry {
  readonly top: number;
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
  readonly width: number;
  readonly height: number;
  readonly viewportW: number;
  readonly viewportH: number;
  readonly scrollY: number;
}

// MEASURED IN THE PAGE, DELIBERATELY NOT VIA `locator.boundingBox()`. The point of these gates is
// that no scrolling happens; a Playwright API that may scroll an element into view before
// measuring it would answer a question nobody asked, which is the same blindness the click-by-
// selector gates already had (see the header block below).
const exitGeometry = async (page: Page): Promise<ExitGeometry> => {
  const m = await page.evaluate(() => {
    const el = document.querySelector("[data-scrub-exit]");
    if (el === null) return null;
    const r = el.getBoundingClientRect();
    return {
      top: r.top, left: r.left, bottom: r.bottom, right: r.right, width: r.width, height: r.height,
      viewportW: window.innerWidth, viewportH: window.innerHeight, scrollY: window.scrollY,
    };
  });
  expect(m, "no [data-scrub-exit] in the DOM at all").not.toBeNull();
  return m as ExitGeometry;
};

/**
 * The exit control's box lies entirely inside the viewport, with NO SCROLLING OF ANY KIND — and
 * the second clause is not decoration. Measured while building these gates: with the pinning fix
 * reverted but the entry focus left scrolling (the state this branch shipped), the box assertions
 * alone go GREEN, because `focus()` scrolls the strip's flow position into view and the exit
 * genuinely is on screen once the reader has been thrown 3299px down a document they had not read.
 * "Reachable only after moving the reader" is not reachable; a gate that cannot tell those apart
 * is the same blindness as clicking by selector, one layer up. Every caller enters scrub from the
 * top of the document and never scrolls, so `scrollY === 0` is the exact statement of "without
 * scrolling" here.
 */
const expectExitReachable = async (page: Page, where: string): Promise<ExitGeometry> => {
  const g = await exitGeometry(page);
  const at = `${where} [box ${g.left},${g.top} → ${g.right},${g.bottom} in ${g.viewportW}x${g.viewportH}, scrollY ${g.scrollY}]`;
  // A zero-sized box is inside every viewport and reachable by nobody; assert it is real first.
  expect(g.width, `${at}: exit has no width`).toBeGreaterThan(0);
  expect(g.height, `${at}: exit has no height`).toBeGreaterThan(0);
  expect(g.scrollY, `${at}: the page had to scroll for the exit to be on screen`).toBe(0);
  expect(g.top, `${at}: exit is above the viewport`).toBeGreaterThanOrEqual(0);
  expect(g.left, `${at}: exit is left of the viewport`).toBeGreaterThanOrEqual(0);
  expect(g.bottom, `${at}: exit is below the fold`).toBeLessThanOrEqual(g.viewportH);
  expect(g.right, `${at}: exit is off the right edge`).toBeLessThanOrEqual(g.viewportW);
  return g;
};

/** The fixture's own precondition: this document really is taller than the window. */
const expectTallerThanViewport = async (page: Page): Promise<void> => {
  const m = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    viewportH: window.innerHeight,
  }));
  expect(m.scrollHeight, `fixture is not taller than the viewport (${m.scrollHeight} vs ${m.viewportH}) — these gates would prove nothing`)
    .toBeGreaterThan(m.viewportH * 2);
};

const open = async (page: Page, s: Session): Promise<void> => {
  await page.goto(s.url);
  await waitUntilReady(page);
};

test("the strip renders one tick per transaction, and scrubbing changes the reading", async ({ page }) => {
  const s = await startSession();
  try {
    const total = seedTxns(s, ["first paragraph", "second paragraph", "third paragraph"]);
    await open(page, s);

    await page.click("[data-scrub-open]");
    // CARDINALITY, not "at least one": the log is canonically ordered and the strip's own doc
    // comment says tick order IS replay order, re-derived from nothing -- one tick per
    // transaction is the whole claim.
    const ticks = page.locator("[data-tick]");
    await expect(ticks).toHaveCount(total);

    const atHead = await page.locator("#editor").textContent();
    // Tick 0 scrubs to "only the first transaction applied" (scrub-strip.ts: `onScrubTo(t.index
    // + 1)`) -- the record's `init`, well short of the three appended paragraphs at head.
    await ticks.first().click();
    await expect(page.locator("#editor")).not.toHaveText(atHead ?? "");
  } finally { s.stop(); }
});

// FIX ROUND 2, MINOR-1 (STILL ELEVATED): the owner's ruling was that the focus path must be
// real "because the scrubber is keyboard-driven by design and a hover-only slip makes the
// keyboard user scrub blind." Round 1 made a tick's focus SURVIVE a rebuild once something was
// already tick-focused -- but nothing moved focus onto a tick in the first place, so a keyboard
// user's actual primary journey (click "Time machine", then arrow) started blind and stayed
// blind through every arrow press. This is that journey, exactly, tested end to end rather than
// unit-testing refocus in isolation: enter scrub, press ArrowLeft ONCE, and the slip must
// already be showing real content.
test("the keyboard journey is not blind: entering scrub then arrowing shows the slip immediately", async ({ page }) => {
  const s = await startSession();
  try {
    seedTxns(s, ["alpha paragraph", "bravo paragraph", "charlie paragraph"]);
    await open(page, s);

    await page.click("[data-scrub-open]");
    // Entry itself must focus the current tick -- otherwise the FIRST arrow press has nothing
    // focused to move from, and `renderStrip`'s own refocus-across-rebuild (round 1) never gets
    // a chance to fire at all.
    await expect(page.locator("[data-tick][data-current]")).toBeFocused();

    await page.keyboard.press("ArrowLeft");

    const slip = page.locator("[data-scrub-slip]");
    await expect(slip).toBeVisible();
    await expect(slip).not.toBeEmpty();
    // The slip names the agent who authored the tick just scrubbed to -- real content, not
    // merely "some element became visible".
    await expect(slip).toContainText(s.seat);
  } finally { s.stop(); }
});

// FINAL WHOLE-BRANCH REVIEW, IMPORTANT-3 -- the THIRD miss on the owner's one ruling, and the
// reason this test covers a RANGE rather than a press. Rounds 1 and 2 each fixed a real half of
// "keyboard scrubbing must surface the slip" and each was verified with a SINGLE arrow press, which
// is precisely the shape of test both misses slipped through. Reaching POSITION 0 (the base
// document, one ArrowLeft from position 1) left the rail with no `[data-current]` at all: the
// refocus no-opped, focus fell to `<body>`, and `hadTickFocus` read false for the rest of the
// session -- so coming BACK to position 1 did not restore it either and the slip stayed hidden
// forever. Walk all the way down and all the way back, asserting at every step.
test("arrowing to the base document and back keeps the slip visible at every position", async ({ page }) => {
  const s = await startSession();
  try {
    const total = seedTxns(s, ["alpha paragraph", "bravo paragraph"]);
    await open(page, s);

    await page.click("[data-scrub-open]");
    const slip = page.locator("[data-scrub-slip]");
    await expect(page.locator("[data-tick][data-current]")).toBeFocused();

    // All the way down to position 0, then all the way back up to head. One extra press at each
    // end proves the clamp does not lose the slip either.
    const presses = [
      ...Array<string>(total + 1).fill("ArrowLeft"),
      ...Array<string>(total + 1).fill("ArrowRight"),
    ];
    for (const [i, key] of presses.entries()) {
      await page.keyboard.press(key);
      // The slip is the thing the ruling is about; the focused current tick is the mechanism that
      // keeps it alive across the rebuild, so both are asserted at every single step.
      await expect(page.locator("[data-tick][data-current]"), `press ${i} (${key})`).toBeFocused();
      await expect(slip, `press ${i} (${key})`).toBeVisible();
      await expect(slip, `press ${i} (${key})`).not.toBeEmpty();
    }
  } finally { s.stop(); }
});

test("the past is not editable in a real browser", async ({ page }) => {
  const s = await startSession();
  try {
    seedTxns(s, ["alpha paragraph"]);
    await open(page, s);

    await page.click("[data-scrub-open]");

    // Unconstructibility (spec gate 3): no editable node anywhere in the rendered past, and the
    // reused `#editor` host itself no longer carries the attribute that made it a promise. The
    // brief's plan sketched a SEPARATE `#scrub-surface` element; main.ts reuses `#editor` instead
    // (dozens of `#editor …` typography rules in newsprint.css would otherwise not apply to the
    // past), so THIS is the element the past is rendered into and the one that must prove it.
    //
    // `[contenteditable="true"]` specifically (fix round 1, Minor-3 elevated), not bare
    // `[contenteditable]`: render.ts puts `contenteditable="false"` on task-list checkboxes, and
    // a bare attribute-presence selector would match those too, failing this gate for the wrong
    // reason on any record that happens to carry a task list.
    await expect(page.locator('#editor [contenteditable="true"]')).toHaveCount(0);
    await expect(page.locator("#editor")).not.toHaveAttribute("contenteditable", "true");

    await page.locator("#editor").click();
    await page.keyboard.type("this must go nowhere", { delay: 30 });
    await expect(page.locator("#editor")).not.toContainText("this must go nowhere");
  } finally { s.stop(); }
});

test("scrubbing writes nothing to the record", async ({ page }) => {
  const s = await startSession();
  try {
    seedTxns(s, ["alpha paragraph", "bravo paragraph"]);
    const before = txnNames(s.rec);
    await open(page, s);

    await page.click("[data-scrub-open]");
    for (const _ of [0, 1, 2]) await page.keyboard.press("ArrowLeft");
    await page.click("[data-scrub-exit]");

    // Fix round 1/2, Minor-4: reading the record synchronously right after the exit click races
    // the assertion toward green. `expect.poll` is the WRONG tool here and was tried first --
    // `expect.poll` retries only UNTIL the assertion PASSES, and this one already passes on its
    // very first evaluation (`before` already equals the current, unchanged record), so it
    // returns immediately and buys ZERO settle window -- a gate that cannot observe the failure
    // it guards. A real wait, THEN a plain assertion (the same shape the write-during-scrub test
    // below uses at its own `waitForTimeout` + `expect`) is what actually gives a wrongly-minted
    // write a window to land before the comparison is trusted. Proved red/green by injection --
    // see the fix round 2 report.
    //
    // The record never learns what you looked at: same file SET, not just the same count (a
    // count match alone would miss "one file written, one file quarantined elsewhere").
    await page.waitForTimeout(500);
    expect(txnNames(s.rec)).toEqual(before);
  } finally { s.stop(); }
});

// THE CRITICAL FIX ROUND 1 REPRO, VERBATIM: open a thread in the pane, enter scrub, attempt a
// write from inside it. Before this fix, `client.resolve()` minted AND `post()` wrote the txn to
// the wire -- the record already had it -- before `editor.observeIds` ever ran into the
// destroyed `MountHandle` and threw; a HALF-COMPLETED write, not a refused one. `writes.test.ts`
// proves the unit in isolation; this proves the real three-click path end to end, through the
// real DOM, the real pane, and the real record.
test("a write attempted during scrub mints nothing and writes no txn file", async ({ page }) => {
  const s = await startSession();
  try {
    await open(page, s);
    await typeInto(page, "a paragraph that will carry a thread", 20);
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);

    const handle = zettel(["read", s.rec, "--handles"], s.home).stdout
      .split("\n").find((l) => l.includes("a paragraph that will carry"))?.trim().split(/\s+/)[0];
    expect(handle, "no block handle found for the seeded paragraph").toBeTruthy();
    const commented = zettel(["--agent", s.seat, "comment", s.rec, handle!, "a note to resolve"], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);

    const card = page.locator("#rail > .rail-card").first();
    await expect(card).toBeVisible({ timeout: 10_000 });
    await card.click();
    await expect(page.locator("#pane")).toBeVisible();

    await page.click("[data-scrub-open]");
    await expect(page.locator("#rail")).toHaveAttribute("data-scrubbing", "");

    const before = txnNames(s.rec);
    // `{ force: true }`: this proves the ATOMIC refusal inside `writes.ts` itself (the actual
    // requirement), independent of whether the pane's `inert` defense-in-depth layer also
    // happens to make the button unclickable in this exact browser/version -- a click that
    // reaches the handler by any means must still write nothing.
    await page.getByRole("button", { name: "Resolve thread" }).click({ force: true, timeout: 5_000 }).catch(() => {});

    // Give any wrongly-minted write a real window to land before trusting the comparison.
    await page.waitForTimeout(500);
    expect(txnNames(s.rec)).toEqual(before);
  } finally { s.stop(); }
});

test("exiting scrub remounts a genuinely editable, working surface", async ({ page }) => {
  const s = await startSession();
  try {
    await open(page, s);
    await page.locator("#editor").click();
    await page.keyboard.type("before scrub", { delay: 30 });
    await expect(page.locator("#editor")).toContainText("before scrub");

    await page.click("[data-scrub-open]");
    // `[contenteditable="true"]` (fix round 1, Minor-3 elevated): see the other occurrence's
    // comment above -- a bare `[contenteditable]` also matches the `="false"` render.ts puts on
    // task-list checkboxes.
    await expect(page.locator('#editor [contenteditable="true"]')).toHaveCount(0);
    await page.click("[data-scrub-exit]");

    // Real remount, not a cached DOM: `contenteditable` is back, and the rail's dimming lifted.
    await expect.poll(() => page.locator("#editor").evaluate((el) => el.isContentEditable)).toBe(true);
    await expect(page.locator("#rail")).not.toHaveAttribute("data-scrubbing", "");

    await page.locator("#editor").click();
    await page.keyboard.type("after scrub", { delay: 30 });
    await expect(page.locator("#editor")).toContainText("after scrub");
  } finally { s.stop(); }
});

// ─── REACHABILITY ────────────────────────────────────────────────────────────────────────────
//
// THE GATE FAILURE THIS SECTION EXISTS FOR. Every scrubber gate above clicks `[data-scrub-exit]`
// by selector, and Playwright SCROLLS AN ELEMENT INTO VIEW before it clicks it. So the suite
// proved, seven times over, that the exit control works — while being structurally incapable of
// noticing that a human could never see it. The reported symptom was "I pressed Time machine and
// things break, I can no longer edit": the remount was fine, the way out was four screens down
// (`position: sticky` on a child of a host that hugs it is a no-op) and, once the slip painted,
// 218px past the right edge of a 1280px window as well.
//
// Board row 17's standing lesson was "jsdom cannot see geometry". This is its sequel: a REAL
// browser cannot see geometry either if the test never asks about the viewport. So these gates
// ask, explicitly — `getBoundingClientRect()` against `window.innerWidth/innerHeight`, on a
// document deliberately taller than the window, with no scrolling and no `boundingBox()` helper
// that might scroll on the test's behalf. The short fixtures above are why this shipped: on a
// three-paragraph record the end of `<body>` is on screen regardless.
test("entering scrub puts the way out on screen, and does not move the reader", async ({ page }) => {
  const s = await startSession();
  try {
    seedTallDoc(s);
    await open(page, s);
    await expectTallerThanViewport(page);
    const before = await page.evaluate(() => window.scrollY);
    expect(before, "fixture precondition: the reader starts at the top").toBe(0);

    await page.click("[data-scrub-open]");
    await expect(page.locator("[data-scrub-exit]")).toBeVisible();

    const g = await expectExitReachable(page, "on entry");
    // DEFECT C, asserted as its own property rather than inferred from the box above: the entry
    // focus used to throw the reader from scrollY 0 to scrollY 3299 — the end of a document they
    // had not read — because focusing the tick scrolled its BODY-FLOW position into view. With
    // the strip pinned, that scroll bought nothing and cost the reader their place.
    expect(g.scrollY, "entering scrub teleported the reader").toBe(before);
  } finally { s.stop(); }
});

test("the way out stays on screen once the slip is populated, by focus and by hover", async ({ page }) => {
  const s = await startSession();
  try {
    seedTallDoc(s);
    // A second and third transaction, so there is a tick to hover that is not the one entry
    // focuses — the hover path needs somewhere else to go.
    expect(zettel(["--agent", s.seat, "append", s.rec, "a later paragraph"], s.home).status).toBe(0);
    expect(zettel(["--agent", s.seat, "append", s.rec, "a later paragraph still"], s.home).status).toBe(0);
    await open(page, s);
    await expectTallerThanViewport(page);

    await page.click("[data-scrub-open]");

    // THE FOCUS PATH is not a hypothetical here: main.ts focuses the current tick on entry, which
    // fires the tick's own `focus` listener, which shows the slip. That is why the exit was off
    // screen from the very first frame on this branch rather than only after a hover.
    const slip = page.locator("[data-scrub-slip]");
    await expect(slip).toBeVisible();
    await expect(slip).not.toBeEmpty();
    await expectExitReachable(page, "with the slip shown by entry focus");

    // THE HOVER PATH, over a different tick, so the slip repaints with different content.
    await page.locator("[data-tick]").first().hover();
    await expect(slip).toBeVisible();
    await expect(slip).not.toBeEmpty();
    await expectExitReachable(page, "with the slip shown by hover");
  } finally { s.stop(); }
});

// Three widths, one session: the strip is CSS-reflowed chrome, so resizing under a live scrub is
// the honest way to ask "does this row still put the exit on screen at this width" — and it also
// covers a reader who resizes mid-session, which no other gate does. 1280 is the suite's default
// desk, 1024 a small laptop, 768 a tablet in portrait.
for (const width of [1280, 1024, 768]) {
  test(`the way out is fully on screen at ${width}px wide`, async ({ page }) => {
    const s = await startSession();
    try {
      seedTallDoc(s);
      await open(page, s);
      await page.setViewportSize({ width, height: 720 });
      await expectTallerThanViewport(page);

      await page.click("[data-scrub-open]");
      // Measured with the slip SHOWING (entry focus populates it), because an empty slip is
      // exactly the state in which the shipped row happened to fit — the overflow arrives with
      // the content.
      await expect(page.locator("[data-scrub-slip]")).toBeVisible();
      await expectExitReachable(page, `at ${width}px`);
    } finally { s.stop(); }
  });
}

// DEFECT D. `enter()` answers `true` for "already scrubbing" (scrub-mode.ts), so the click handler's
// `if (scrub.enter()) return;` made the second press of the masthead control a silent no-op — the
// first gesture anyone tries to get out of a mode they got into by pressing that same thing. The
// state has to be ANNOUNCED as well as honoured: a toggle whose only tell is the document behind it
// is not a toggle to a screen reader.
test("the masthead control is a toggle: a second press leaves the time machine", async ({ page }) => {
  const s = await startSession();
  try {
    seedTallDoc(s);
    await open(page, s);
    const button = page.locator("[data-scrub-open]");
    await expect(button).toHaveAttribute("aria-pressed", "false");

    await page.click("[data-scrub-open]");
    await expect(page.locator("#rail")).toHaveAttribute("data-scrubbing", "");
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(button).toHaveAttribute("aria-label", /Return to now/);

    // The same button again — no Escape, no "Return to now", no reload.
    await page.click("[data-scrub-open]");
    await expect(page.locator("#rail")).not.toHaveAttribute("data-scrubbing", "");
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(button).toHaveAttribute("aria-label", /Time machine/);
    await expect.poll(() => page.locator("#editor").evaluate((el) => el.isContentEditable)).toBe(true);
  } finally { s.stop(); }
});

// DEFECT E. `attributionPainter` was built with `doc: () => editor!.doc`, and a deferred
// `schedule()` fires after `destroyEditor()` has nulled `editor` — so EVERY scrub entry threw an
// uncaught `TypeError: Cannot read properties of null (reading 'doc')`. Non-fatal, and therefore
// invisible to every gate in this file, all of which only ever asked about the DOM.
test("entering scrub raises no uncaught error", async ({ page }) => {
  const s = await startSession();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`${e.name}: ${e.message}`));
  try {
    seedTallDoc(s);
    await open(page, s);
    // A real edit first, so there is genuinely a deferred attribution paint in flight when the
    // teardown lands — entering scrub on an untouched page does not schedule one.
    await typeInto(page, "a paragraph that schedules an attribution paint", 10);

    await page.click("[data-scrub-open]");
    await expect(page.locator("[data-scrub-exit]")).toBeVisible();
    // The paint is deferred by `setTimeout(fn, 0)`; give it a real window to fire and throw.
    await page.waitForTimeout(500);

    expect(errors, `uncaught error(s) during scrub entry:\n${errors.join("\n")}`).toEqual([]);
  } finally { s.stop(); }
});

// DEFECT F, AND THE GATE THAT DID NOT CATCH IT. `scrub-mode.test.ts` asserts the `clearPresence`
// CALLBACK FIRES — which it always did. What it could not see is that the callback POSTed
// `/selection/clear` with no body, and the butler answers that with `400 {"error":"selection clear
// requires seat"}`: it cannot delete an entry from a seat-keyed map without being told the seat. So
// `scrub-mode.ts`'s documented boundary (3), "PRESENCE PAUSES, AND SAYS SO", silently did not
// happen, and peers went on painting this seat's caret at a position in a document this screen was
// no longer showing. A green test that means something other than what it claims.
//
// This gate asks the BUTLER instead of the caller: it watches the same `event: selection` frames
// every peer window consumes, proves this seat's frame is published first (a clear that clears
// nothing already-empty proves nothing), and then requires it to be gone.
const watchSelections = async (butlerUrl: string): Promise<{
  readonly seats: () => readonly string[];
  readonly stop: () => void;
}> => {
  const control = new AbortController();
  // No `?as=`, deliberately: an anonymous observer is not a seat, so it neither shows up in the
  // roster nor collides with the browser tab's own connection. It still receives the selection
  // snapshot on connect and every broadcast after (butler/src/server.ts `handleEvents`).
  const res = await fetch(`${butlerUrl}/events`, { signal: control.signal });
  let seats: readonly string[] = [];
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffered += decoder.decode(value, { stream: true });
        for (let end = buffered.indexOf("\n\n"); end !== -1; end = buffered.indexOf("\n\n")) {
          const frame = buffered.slice(0, end);
          buffered = buffered.slice(end + 2);
          if (!frame.startsWith("event: selection\n")) continue;
          const data = /^data: (.*)$/m.exec(frame)?.[1];
          if (data === undefined) continue;
          seats = (JSON.parse(data) as { seat: string }[]).map((e) => e.seat);
        }
      }
    } catch { /* the abort below lands here; nothing to say about it */ }
  })();
  return { seats: () => seats, stop: () => { control.abort(); } };
};

test("entering scrub actually clears this seat's presence at the butler", async ({ page }) => {
  const s = await startSession();
  const watch = await watchSelections(s.butlerUrl);
  try {
    await open(page, s);
    await typeInto(page, "a paragraph, and a caret sitting in it", 10);

    // FIXTURE FIRST: presence must genuinely be published before "it was cleared" can mean
    // anything. This is the assertion whose absence let the 400 through.
    await expect.poll(() => watch.seats(), { timeout: 10_000 }).toContain(s.seat);

    await page.click("[data-scrub-open]");

    await expect.poll(() => watch.seats(), { timeout: 10_000 }).not.toContain(s.seat);
  } finally { watch.stop(); s.stop(); }
});
