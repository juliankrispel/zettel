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
