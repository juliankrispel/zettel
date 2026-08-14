import { expect, test, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  openThreadFromComments, startSession, txnNames, typeInto, waitUntilReady, zettel, type Session,
} from "./harness.ts";

const blockHandleFor = (s: Session, needle: string): string => {
  const out = zettel(["read", s.rec, "--handles"], s.home).stdout;
  const line = out.split("\n").find((candidate) => candidate.includes(needle));
  if (!line) throw new Error(`no block contains ${JSON.stringify(needle)}:\n${out}`);
  return line.trim().split(/\s+/)[0]!;
};

/**
 * Waits for a block containing `needle` to exist in the RECORD (not merely the DOM), then
 * returns its handle.
 *
 * `zettel init` writes its own founding transaction -- the record's first, empty paragraph --
 * before a single keystroke is typed (proved by hand: a fresh `init` already reports `txns=1`).
 * So `txnNames(rec).length > 0` is true from the moment the session boots, and polling only that
 * count races the typed content's own commit: the DOM can show the words (Playwright's `type`
 * already landed them) while the CLI, reading the committed record, still sees only that founding
 * block. Polling the CLI's own read of the needle -- the thing every caller actually wants to be
 * true -- closes that race outright, and does it without a magic count borrowed from a fixture
 * with a different prelude (`docked-margin.e2e.ts`'s `toBeGreaterThan(2)` is sized for a 240-word
 * prelude no test in this file types).
 */
const waitForBlockHandle = async (s: Session, needle: string, timeout = 10_000): Promise<string> => {
  await expect.poll(() => zettel(["read", s.rec, "--handles"], s.home).stdout, { timeout })
    .toContain(needle);
  return blockHandleFor(s, needle);
};

/**
 * A fingerprint of every byte in the record's transaction directory.
 *
 * GATE 9's claim is that a full reading session leaves the record untouched. Filenames alone
 * (`txnNames`) prove nothing was created, renamed, or removed, but a script that rewrote a txn
 * file IN PLACE -- never legal, but the point of a gate is not trusting legality -- would sail
 * past a filenames-only compare. Hashing the sorted files' own bytes on top of their names closes
 * that hole.
 */
const recordFingerprint = (rec: string): { readonly names: readonly string[]; readonly digest: string } => {
  const names = txnNames(rec);
  const hash = createHash("sha256");
  for (const name of names) {
    hash.update(name);
    hash.update("|");
    hash.update(readFileSync(join(rec, "txns", name)));
    hash.update("|");
  }
  return { names, digest: hash.digest("hex") };
};

/**
 * The lane mark's own box, in viewport coordinates -- derived from the live layout, never
 * hard-coded, and never from a number this file wrote down.
 *
 * The mark is drawn by a pseudo-element (`::after`), so it has no `getBoundingClientRect` of its
 * own. The CSSOM resolved-value rule for a positioned box's offset properties (`top`/`right`/
 * `bottom`/`left`) hands back the USED pixel offset even on the axis the sheet left `auto` --
 * which is exactly the axis Task 9's fix made breakpoint-aware: the mark sits in the gutter to
 * the LEFT of the block above 759px (an explicit `right`, `left: auto`) and ABOVE the block below
 * it (an explicit `left`, `right: auto`). Reading both axes off the computed style, rather than
 * hand-measuring either geometry, is what lets one helper drive both the wide-viewport scope
 * click and the narrow-viewport one without knowing in advance which layout it is looking at.
 *
 * `height` IS READ, NOT ASSUMED, and that is the amendment's doing. The mark used to be a fixed
 * 1px dash centred on its own `top` by `transform: translateY(-50%)`, so the resolved `top` was
 * the click point outright. It is now a vertical rule pinned `top: 0; bottom: 0` -- the extent is
 * information -- so `top` is the mark's UPPER EDGE and a click there lands on the boundary. The
 * centre is the honest point at either breakpoint, and reading the height is also what GATE 2
 * below measures, so the two uses keep each other honest.
 */
const laneMarkBox = (page: Page, blockId: string): Promise<{
  readonly x: number; readonly y: number; readonly height: number; readonly blockHeight: number;
}> =>
  page.evaluate((id) => {
    const el = document.getElementById(id);
    if (el === null) throw new Error(`no rendered block has id ${id}`);
    const rect = el.getBoundingClientRect();
    const cs = getComputedStyle(el, "::after");
    let left = Number.parseFloat(cs.left);
    const width = Number.parseFloat(cs.width) || 4;
    if (!Number.isFinite(left)) {
      // A UA that reports the unset axis as literal "auto" rather than resolving it: derive the
      // left edge from the `right`-anchored box instead. Not expected in Chromium, but cheap
      // insurance against depending on an unspecified corner of the resolved-value algorithm.
      const right = Number.parseFloat(cs.right);
      left = rect.width - right - width;
    }
    const top = Number.parseFloat(cs.top);
    const height = Number.parseFloat(cs.height);
    return {
      x: rect.left + left + width / 2,
      y: rect.top + top + height / 2,
      height,
      blockHeight: rect.height,
    };
  }, blockId);

/** A peer's ink on `handle` -- the only thing that can light a lane mark for THIS reader. */
const peerComments = (s: Session, handle: string, body: string): void => {
  const filed = zettel(["--agent", "agent/peer", "comment", s.rec, handle, body], s.home);
  expect(filed.status, filed.stderr || filed.stdout).toBe(0);
};

// GATE 6, in a real layout. The unit test proves the shell's bookkeeping; this proves the
// GEOMETRY: one reservation, one visible occupant, and a reading column the dock does not bury.
//
// TOMBSTONE -- `heading-rail-layout.e2e.ts` STOOD BESIDE THIS FILE AND IS GONE. Its single test
// ("headings stay inside the reading column beside the thread rail") swept 901/1024/1151/1440px
// asserting `#editor h1`'s right edge never crossed `#rail > .rail-card`'s left edge. That is the
// geometry of a FOURTH COLUMN, and the three-pane chrome deletes the column outright rather than
// moving it: there is no always-present right-gutter surface for a heading to collide with any
// more. What survives of it is the assertion below -- the reading measure ends where the dock
// begins -- and its sibling in docked-margin.e2e.ts (`wide.measure.right <= wide.pane.left`).
// The swept-widths half has no successor, and deliberately so: the pane is an OVERLAY below
// 1152px by design (see docked-margin.e2e.ts's handset arm), so "never overlaps at 1024px" is a
// sentence about the retired rail and would be false about the pane.
test("the dock holds one occupant at a time and reserves its width once", async ({ page }) => {
  const s = await startSession();
  try {
    await page.setViewportSize({ width: 1280, height: 900 }); // inside the 72rem dock band
    await page.goto(s.url);
    await waitUntilReady(page);

    await typeInto(page, "the second paragraph carries the docked margin anchor", 5);

    // A thread, so the Margin has something to occupy the dock with.
    const block = await waitForBlockHandle(s, "second paragraph carries");
    const filed = zettel([
      "--agent", s.seat, "comment", s.rec, block, "Does this still read?",
    ], s.home);
    expect(filed.status, filed.stderr || filed.stdout).toBe(0);
    const thread = /thread (\S+)/.exec(filed.stdout)?.[1];
    expect(thread, `no thread handle in: ${filed.stdout}`).toBeTruthy();
    // GATE 4, and the fixture check that this test has a thread to displace Changes WITH. The
    // Comments button is ABSENT until the document holds one, so its arrival is the live signal
    // the rail card used to give -- and a click below on a button that never appeared would fail
    // rather than quietly leave the pane where it was.
    await expect(page.locator("[data-pane-button='comments']")).toBeVisible({ timeout: 10_000 });

    // Changes takes the dock.
    await page.locator("[data-pane-button='changes']").click();
    await expect(page.locator("#pane")).toHaveAttribute("data-occupant", "changes");
    await expect(page.locator("body")).toHaveClass(/is-dock-open/);
    const reserved = await page.evaluate(() => getComputedStyle(document.body).paddingRight);
    expect(Number.parseFloat(reserved)).toBeGreaterThan(0);

    // Opening a thread DISPLACES Changes rather than stacking beside it -- and the reservation is
    // the same one number, because it is the same one class.
    //
    // The occupant is `comments`, not `margin`: a thread is a FRAME pushed onto the Comments
    // root now, not an occupant in its own right. The pane names the root; the stack header
    // names the frame, which is the finer answer the old attribute could not give.
    await openThreadFromComments(page, thread!);
    await expect(page.locator("#pane")).toHaveAttribute("data-occupant", "comments");
    await expect(page.locator("#pane-stack-header .pane-stack-title")).toHaveText("Thread");
    // THE THREAD ORGANS FOLLOW THE FRAME, NOT THE ROOT, and this is a browser gate because jsdom
    // does no layout and could not see it. `#pane-body` and the reply composer belong to a
    // THREAD; while the Comments LIST is showing, the root is still `comments`, so a rule keyed
    // on the occupant left a composer offering to write into nothing sitting above the roster.
    await expect(page.locator("#pane")).toHaveAttribute("data-frame", "thread");
    await expect(page.locator("#pane-composer")).toBeVisible();
    await page.locator(".pane-stack-back").click();
    await expect(page.locator("#pane")).toHaveAttribute("data-frame", "root");
    await expect(page.locator("#pane-composer")).toBeHidden();
    await expect(page.locator("#pane-body")).toBeHidden();
    await page.locator(".comments-row").first().click();
    await expect(page.locator("#pane-composer")).toBeVisible();
    await expect(page.locator(".pane-stack-back")).toHaveAttribute("aria-label", "Back to Comments");
    expect(await page.evaluate(() => getComputedStyle(document.body).paddingRight)).toBe(reserved);

    // THE RESERVATION IS SPENT ON THE READING COLUMN, and this is the geometry half of that claim.
    // `paddingRight > 0` above says the page paid something; only a measurement says it paid
    // ENOUGH. This is where the retired rail's "must not sit under the dock" assertion goes: the
    // column that must stay clear of the dock is the document's own now, since it is the only
    // thing left to the left of it. Fails the moment the 72rem reservation stops applying or is
    // charged for a width the pane no longer has.
    const measure = await page.locator(".measure").boundingBox();
    const pane = await page.locator("#pane").boundingBox();
    expect(measure!.x + measure!.width, "the docked pane covers the reading column")
      .toBeLessThanOrEqual(pane!.x + 1);
  } finally {
    // Fix round 1, Important finding: the brief's own example (task-10-brief.md) omits this
    // wrapper, and this test carried that omission forward even though the other two tests in
    // this exact file (below) already use it. When a brief's example contradicts the established
    // convention in the file being edited, the file wins. Without this, `s.stop()` never runs and
    // the server process (and the temp record directory) outlives the test -- confirmed by hand
    // back when there were two of them: a run of the un-wrapped test left an orphaned
    // `tools/butler/src/index.ts` process and an orphaned `serve.mjs` process, both still
    // pointing at an abandoned `/tmp/newsprint-e2e-*/r.zettel`, findable in `ps aux` after the
    // test process had already reported passing and exited. There is one process now, and
    // `stop()` waits for its corpse rather than trusting the signal.
    await s.stop();
  }
});

// GATE 9. Reading never writes. This is the slice's most important unverified claim -- deferred
// twice for want of a browser -- so the cycle below drives every reading action the Changes pane
// and its neighbouring attention bell expose (open / scroll / scope / select / mark-read / close)
// and then proves the record's transaction directory is byte-identical to before the cycle
// started. Two things keep this from being decorative:
//   (1) every step asserts POSITIVELY that it did something -- the pane opened AND rendered rows,
//       the scope AND the filtering, a real selection, a real acknowledgement -- so the gate
//       cannot pass merely because nothing happened.
//   (2) it was proved capable of failing: a `zettel comment` call inserted mid-cycle (temporarily,
//       while developing this test) turned both the filenames and the digest assertion red. See
//       the task report for what that run showed.
test("GATE 9 -- a full open/scroll/scope/select/mark-read cycle leaves the record byte-identical", async ({ page }) => {
  const s = await startSession({ prefix: "changes-gate9-e2e-", seat: "agent" });
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(s.url);
    await waitUntilReady(page);

    await typeInto(page, "the opening paragraph sets up the record for the reading cycle", 5);
    await page.keyboard.press("Enter");
    await typeInto(page, "the second paragraph is the one this cycle scopes down to", 5);

    const block = await waitForBlockHandle(s, "the second paragraph is the one this cycle scopes");

    // A peer mentions this reader on the scoped block -- the one obligation the attention bell's
    // "Mark mentions read" exists for, and the reason the cycle below has something to mark.
    const filed = zettel([
      "--agent", "agent/peer", "comment", s.rec, block,
      `@${s.seat} does this still read well?`,
    ], s.home);
    expect(filed.status, filed.stderr || filed.stdout).toBe(0);
    // The count moved from the bell's badge onto the Notifications pane button when the popover
    // became a root. Same number, same meaning -- obligations, and only obligations.
    await expect(page.locator("[data-pane-button='notifications'] .pane-button-badge"))
      .toBeVisible({ timeout: 10_000 });

    // The lane mark needs a caption before it has a click point at all.
    await expect(page.locator(`#editor [id="${block}"]`))
      .toHaveAttribute("data-lane-mark", /.+/, { timeout: 10_000 });

    // ---- BASELINE. Everything above this line is the record being GIVEN something to read.
    // Nothing below may write to it -- that is this gate's entire subject.
    const before = recordFingerprint(s.rec);
    expect(before.names.length, "fixture: the record must hold something to not-write to").toBeGreaterThan(0);

    // OPEN. Changes takes the dock, unscoped, and the ledger genuinely rendered rows -- a gate
    // that passed because the pane never opened would prove nothing.
    await page.locator("[data-pane-button='changes']").click();
    await expect(page.locator("#pane")).toHaveAttribute("data-occupant", "changes");
    await expect(page.locator("#pane-stack-header .pane-stack-title")).toHaveText("Changes");
    await expect.poll(() => page.locator(".changes-act").count(), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(2);
    const unscopedCount = await page.locator(".changes-act").count();

    // SCROLL. The pane owns its own scroll container (`#pane`, per docked-margin.e2e.ts).
    await page.evaluate(() => { document.getElementById("pane")!.scrollTop = 40; });
    await page.waitForTimeout(60);
    await page.evaluate(() => { document.getElementById("pane")!.scrollTop = 0; });

    // SCOPE. A real click on the lane mark's own computed position -- not a call into
    // application code -- so this exercises the exact hit test Task 9 fixed.
    const point = await laneMarkBox(page, block);
    await page.mouse.click(point.x, point.y);
    await expect(page.locator(".changes-scope")).toHaveAttribute("data-handle", block);
    await expect.poll(() => page.locator(".changes-act").count()).toBeGreaterThan(0);
    await expect.poll(() => page.locator(".changes-act").count()).toBeLessThanOrEqual(unscopedCount);
    // Each SURVIVING act must genuinely touch the scoped block -- not that every block it ever
    // touched equals the scope, since one act (the comment below) legitimately names more than
    // one place (its own thread anchor, as well as the paragraph it was filed against).
    //
    // THE ROWS ARE OPENED TO READ THIS. Amendment 2 took the per-block address off the collapsed
    // card -- it names sections and counts now -- and moved one line per changed block, with its
    // own ink, into the expansion. The property is unchanged and so is the assertion; only where
    // it is read moved. Left pointing at the collapsed card it would have found no
    // `.changes-act-where` at all and passed on an empty array, which is the shape a gate takes
    // when its subject is renamed underneath it.
    const scopedRows = page.locator(".changes-act");
    const scopedCount = await scopedRows.count();
    for (let i = 0; i < scopedCount; i++) {
      const row = scopedRows.nth(i);
      await row.locator(".changes-act-expand").click();
      const handles = await row.locator(".changes-block .changes-act-where").evaluateAll(
        (els) => els.map((el) => (el as HTMLElement).dataset["handle"]),
      );
      expect(handles.length, "an opened act must name the blocks it touched").toBeGreaterThan(0);
      expect(handles, "every act left after scoping must touch the scoped block").toContain(block);
      await row.locator(".changes-act-expand").click();
    }

    // SELECT. A real row, a real click -- the ink read is charged only to what a reader asked for.
    await page.locator(".changes-act-go").first().click();
    await expect(page.locator(".changes-act.is-selected")).toHaveCount(1);
    await expect(page.locator(".changes-revert")).toBeVisible();

    // MARK-READ, from the NOTIFICATIONS ROOT. This was the bell's popover; the popover retired
    // and its content became a root of the same pane, so opening it now DISPLACES the Changes
    // ledger instead of floating over it. The property under test is untouched: two consumers of
    // ONE read set (GATE 1), and a mark-read narrowed to mentions.
    await page.locator("[data-pane-button='notifications']").click();
    await expect(page.locator("#pane-stack-header .pane-stack-title")).toHaveText("Notifications");
    const markRead = page.locator(".attention-mark-read");
    await expect(markRead).toBeVisible({ timeout: 10_000 });
    await markRead.click();
    // The count moved onto the button with the label that carries it.
    await expect(page.locator("[data-pane-button='notifications']"))
      .toHaveAttribute("aria-label", "attention: nothing for you");
    await expect(page.locator(".pane-button-badge")).toHaveCount(0);

    // CLOSE, so nothing stale is mounted behind the next root. ONE close now, in the stack's
    // header, whatever is showing and however deep -- there is no per-root close to pick.
    await page.locator(".pane-stack-close").click();
    await expect(page.locator("body")).not.toHaveClass(/is-dock-open/);
    await expect(page.locator("#pane-stack-header")).toHaveCount(0);

    // ---- THE ASSERTION. Same files, same order, same bytes.
    const after = recordFingerprint(s.rec);
    expect(after.names, "the read cycle must not create, rename, or remove a single txn file")
      .toEqual(before.names);
    expect(after.digest, "the read cycle must not change one byte inside any txn file")
      .toBe(before.digest);
  } finally {
    await s.stop();
  }
});

// Task 9's fix made the lane-mark hit test breakpoint-aware -- `event.clientX > box.left &&
// event.clientY >= box.top` bails only when BOTH hold, which is what lets a click register below
// 759px, where the strip has moved from the block's left gutter to ABOVE the block. That fix was
// verified by reading newsprint.css, never by a click landing on the pixel. This is that click.
test("below 759px, a real click on the lane mark still scopes the pane (Task 9's fix, clicked rather than read)", async ({ page }) => {
  const s = await startSession({ prefix: "changes-lane-narrow-e2e-", seat: "agent" });
  try {
    await page.setViewportSize({ width: 700, height: 900 }); // below the @media (max-width: 759px) band
    await page.goto(s.url);
    await waitUntilReady(page);

    // A first paragraph exists only so the second one is not flush against the masthead --
    // enough headroom above it for the narrow-viewport mark, which sits ABOVE its block, to
    // render clear of anything else painted there.
    await typeInto(page, "the first paragraph exists only to give the second one room above it", 5);
    await page.keyboard.press("Enter");
    await typeInto(page, "a narrow viewport paragraph for the lane mark click test", 5);

    const block = await waitForBlockHandle(s, "a narrow viewport paragraph for the lane mark");
    // A PEER HAS TO WRITE FOR THERE TO BE A MARK AT ALL. Since amendment 1 the lane is absent by
    // default and present only where the block changed since this reader's anchor -- and a
    // reader's own writes are never unread. This paragraph was typed in this browser, so without
    // somebody else's ink there is nothing here to click, and the fixture would be testing the
    // hit test against a mark that does not exist.
    peerComments(s, block, "does this still read at this width?");
    await expect(page.locator(`#editor [id="${block}"]`))
      .toHaveAttribute("data-lane-mark", /.+/, { timeout: 10_000 });

    // Confirm the fixture is actually exercising the narrow-viewport rule (lane-mark-style.
    // test.ts's `@media (max-width: 759px)` block) and not the wide one: the mark's resolved top
    // must sit ABOVE the block's own top, not beside it at the same line.
    const geometry = await page.evaluate((id) => {
      const el = document.getElementById(id)!;
      const rect = el.getBoundingClientRect();
      const cs = getComputedStyle(el, "::after");
      return { blockTop: rect.top, markTop: rect.top + Number.parseFloat(cs.top) };
    }, block);
    expect(geometry.markTop, "fixture: below 759px the mark must sit ABOVE the block, not beside it")
      .toBeLessThan(geometry.blockTop);

    const point = await laneMarkBox(page, block);
    // The mark STAYS above the block, AND IT IS THERE AT ALL. In the gutter the rule is pinned
    // `top: 0; bottom: 0` and spans its block on purpose; up here `top` is negative, so that same
    // bottom edge would run the box down through the middle of the prose -- a strikethrough, not
    // a mark. The narrow band's explicit height is what prevents that, and these are its two
    // failure directions: delete the height and the box either stretches into the block or
    // collapses to nothing, depending on what is left beside it. Every other assertion in this
    // file passes straight over both.
    expect(point.height, "the narrow-band mark must be visible at all").toBeGreaterThan(0);
    expect(geometry.markTop + point.height, "the narrow-band mark must not reach into the block")
      .toBeLessThanOrEqual(geometry.blockTop);
    await page.mouse.click(point.x, point.y);

    await expect(page.locator("#pane")).toHaveAttribute("data-occupant", "changes", { timeout: 10_000 });
    await expect(page.locator(".changes-scope")).toHaveAttribute("data-handle", block);
  } finally {
    await s.stop();
  }
});

// GATE 1 and GATE 2, in a real layout with the real sheet -- the two claims the amendment turns
// on, neither of which a unit test can finish. GATE 1's unit form (attribution.test.ts) proves
// the painter emits nothing; this proves the PAGE shows nothing, through the live lit set. GATE
// 2 has no unit form at all: "the mark spans its block" is a used height, and only a browser
// with this stylesheet loaded computes one.
//
// Both are asserted on the rendered result. The lit set is the input; a version of either gate
// that read `view.lit` would stay green while the page was covered in marks.
test("GATE 1 & 2 -- a read document shows no marks, and a mark spans the block it marks", async ({ page }) => {
  const s = await startSession({ prefix: "changes-lane-extent-e2e-", seat: "agent" });
  try {
    await page.setViewportSize({ width: 1280, height: 900 }); // wide: the gutter lane exists
    await page.goto(s.url);
    await waitUntilReady(page);

    await typeInto(page, "one short line", 5);
    await page.keyboard.press("Enter");
    // Long enough to wrap several times inside the measure, so its block box is multiples of the
    // short one's. The assertion below compares MEASURED heights rather than trusting this text
    // to wrap a particular number of times.
    await typeInto(page, [
      "this paragraph is deliberately long enough to wrap across several lines of the measure,",
      "because the claim under test is that the lane mark is as tall as the block it marks and",
      "not a dash of some fixed size parked beside it, which means the only way to see the",
      "difference is to put a tall block and a short block on the same page and measure both.",
    ].join(" "), 2);

    const shortBlock = await waitForBlockHandle(s, "one short line");
    const tallBlock = await waitForBlockHandle(s, "deliberately long enough to wrap");

    // ---- GATE 1. Every word on this page was typed by this reader, and a reader's own writes
    // are never unread. So the lane is EMPTY -- even though both blocks have a recorded hand,
    // which is precisely what the retired resting state used to mark.
    await expect(page.locator("#editor [data-lane-mark]")).toHaveCount(0);
    // Proved against the same page a moment later carrying marks, so "zero" here is a fact about
    // the ledger and not about a painter that never ran.
    await expect(page.locator(`#editor [id="${shortBlock}"]`)).toHaveAttribute("data-attribution-caption", /.+/);

    // ---- GATE 1, negative arm. A peer writes on each block; the page grows exactly two marks.
    peerComments(s, shortBlock, "a peer touches the short block");
    peerComments(s, tallBlock, "a peer touches the tall block");
    await expect(page.locator(`#editor [id="${shortBlock}"]`))
      .toHaveAttribute("data-lane-mark", /.+/, { timeout: 10_000 });
    await expect(page.locator(`#editor [id="${tallBlock}"]`))
      .toHaveAttribute("data-lane-mark", /.+/, { timeout: 10_000 });
    await expect(page.locator("#editor [data-lane-mark]")).toHaveCount(2);

    // ---- GATE 2. THIS IS THE GATE THAT FAILS IF ANYONE REINSTATES A FIXED-HEIGHT DASH.
    const short = await laneMarkBox(page, shortBlock);
    const tall = await laneMarkBox(page, tallBlock);

    // The fixture has to be worth measuring: if both blocks were the same height, "taller" would
    // pass on two dashes of equal size.
    expect(tall.blockHeight, "fixture: the tall block must genuinely wrap to several lines")
      .toBeGreaterThan(short.blockHeight * 2.5);

    expect(tall.height, "a mark on a tall block must be taller than one on a short block")
      .toBeGreaterThan(short.height);
    // And the strong form, which "taller" alone does not give: each mark is its OWN block's
    // height. A rule that scaled with the block by any other rule -- half of it, a fixed
    // multiple, the first N lines -- would satisfy "taller" and still not say *this much of it*.
    expect(short.height).toBeCloseTo(short.blockHeight, 1);
    expect(tall.height).toBeCloseTo(tall.blockHeight, 1);

    // ---- AND THE MARK SURVIVES BEING ASKED ABOUT. Hover puts the initials pill in the gutter,
    // and the sheet used to hide the mark while it showed -- correct when both were the same
    // 1rem slot, wrong now that the mark is a rule as tall as its block. Hover resolves for the
    // WHOLE block, so that rule blanked the lane whenever the pointer crossed the prose: the one
    // thing in the gutter carrying information, gone at the moment the reader asked who. Nothing
    // else in this file would notice, because every other measurement here is taken with the
    // pointer parked outside the editor.
    await page.locator(`#editor [id="${tallBlock}"]`).hover();
    await expect(page.locator(`#editor [id="${tallBlock}"].zattrib-hover`)).toHaveCount(1);
    const hovered = await page.evaluate((id) => {
      const cs = getComputedStyle(document.getElementById(id)!, "::after");
      return { opacity: Number.parseFloat(cs.opacity), height: Number.parseFloat(cs.height) };
    }, tallBlock);
    expect(hovered.opacity, "hovering a changed block must not blank its mark").toBeGreaterThan(0);
    expect(hovered.height, "and must not shrink it either").toBeCloseTo(tall.blockHeight, 1);
  } finally {
    await s.stop();
  }
});
