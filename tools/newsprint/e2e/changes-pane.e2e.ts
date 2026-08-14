import { expect, test, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startSession, txnNames, typeInto, waitUntilReady, zettel, type Session } from "./harness.ts";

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
 * The lane mark's own click point, in viewport coordinates -- derived from the live layout,
 * never hard-coded.
 *
 * The mark is drawn by a pseudo-element (`::after`), so it has no `getBoundingClientRect` of its
 * own. The CSSOM resolved-value rule for a positioned box's offset properties (`top`/`right`/
 * `bottom`/`left`) hands back the USED pixel offset even on the axis the sheet left `auto` --
 * which is exactly the axis Task 9's fix made breakpoint-aware: the mark sits in the gutter to
 * the LEFT of the block above 759px (an explicit `right`, `left: auto`) and ABOVE the block below
 * it (an explicit `left`, `right: auto`). Reading both axes off the computed style, rather than
 * hand-measuring either geometry, is what lets one helper drive both the wide-viewport scope
 * click (GATE 9, below) and the narrow-viewport one without knowing in advance which layout it is
 * looking at.
 *
 * `transform: translateY(-50%)` in the sheet needs no separate arithmetic: a box translated by
 * half its own height is centred exactly on its un-translated `top`, so the resolved `top` value
 * already IS the click point on that axis.
 */
const laneMarkPoint = (page: Page, blockId: string): Promise<{ x: number; y: number }> =>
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
    return { x: rect.left + left + width / 2, y: rect.top + top };
  }, blockId);

// GATE 6, in a real layout. The unit test proves the shell's bookkeeping; this proves the
// GEOMETRY: one reservation, one visible occupant, and the rail not buried in the dock/rail
// breakpoint band -- the band whose buried-index bug is commented at length in newsprint.css.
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
    await expect(page.locator("#rail > .rail-card").first()).toBeVisible({ timeout: 10_000 });

    // Changes takes the dock.
    await page.locator("#changes-open").click();
    await expect(page.locator("#pane")).toHaveAttribute("data-occupant", "changes");
    await expect(page.locator("body")).toHaveClass(/is-dock-open/);
    const reserved = await page.evaluate(() => getComputedStyle(document.body).paddingRight);
    expect(Number.parseFloat(reserved)).toBeGreaterThan(0);

    // Opening a thread DISPLACES Changes rather than stacking beside it -- and the reservation is
    // the same one number, because it is the same one class.
    await page.locator("#rail > .rail-card").first().click();
    await expect(page.locator("#pane")).toHaveAttribute("data-occupant", "margin");
    expect(await page.evaluate(() => getComputedStyle(document.body).paddingRight)).toBe(reserved);

    // The rail stays reachable: it must not sit under the dock.
    const rail = await page.locator("#rail").boundingBox();
    const pane = await page.locator("#pane").boundingBox();
    expect(rail!.x + rail!.width).toBeLessThanOrEqual(pane!.x);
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
    await expect(page.locator(".attention-badge-mention")).toBeVisible({ timeout: 10_000 });

    // The lane mark needs a caption before it has a click point at all.
    await expect(page.locator(`#editor [id="${block}"]`))
      .toHaveAttribute("data-lane-mark", /.+/, { timeout: 10_000 });

    // ---- BASELINE. Everything above this line is the record being GIVEN something to read.
    // Nothing below may write to it -- that is this gate's entire subject.
    const before = recordFingerprint(s.rec);
    expect(before.names.length, "fixture: the record must hold something to not-write to").toBeGreaterThan(0);

    // OPEN. Changes takes the dock, unscoped, and the ledger genuinely rendered rows -- a gate
    // that passed because the pane never opened would prove nothing.
    await page.locator("#changes-open").click();
    await expect(page.locator("#pane")).toHaveAttribute("data-occupant", "changes");
    await expect(page.locator(".changes-title")).toHaveText("Changes");
    await expect.poll(() => page.locator(".changes-act").count(), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(2);
    const unscopedCount = await page.locator(".changes-act").count();

    // SCROLL. The pane owns its own scroll container (`#pane`, per docked-margin.e2e.ts).
    await page.evaluate(() => { document.getElementById("pane")!.scrollTop = 40; });
    await page.waitForTimeout(60);
    await page.evaluate(() => { document.getElementById("pane")!.scrollTop = 0; });

    // SCOPE. A real click on the lane mark's own computed position -- not a call into
    // application code -- so this exercises the exact hit test Task 9 fixed.
    const point = await laneMarkPoint(page, block);
    await page.mouse.click(point.x, point.y);
    await expect(page.locator(".changes-scope")).toHaveAttribute("data-handle", block);
    await expect.poll(() => page.locator(".changes-act").count()).toBeGreaterThan(0);
    await expect.poll(() => page.locator(".changes-act").count()).toBeLessThanOrEqual(unscopedCount);
    // Each SURVIVING act must genuinely touch the scoped block -- not that every block it ever
    // touched equals the scope, since one act (the comment below) legitimately names more than
    // one place (its own thread anchor, as well as the paragraph it was filed against).
    const scopedRows = page.locator(".changes-act");
    for (let i = 0; i < (await scopedRows.count()); i++) {
      const handles = await scopedRows.nth(i).locator(".changes-act-where").evaluateAll(
        (els) => els.map((el) => (el as HTMLElement).dataset["handle"]),
      );
      expect(handles, "every act left after scoping must touch the scoped block").toContain(block);
    }

    // SELECT. A real row, a real click -- the ink read is charged only to what a reader asked for.
    await page.locator(".changes-act-go").first().click();
    await expect(page.locator(".changes-act.is-selected")).toHaveCount(1);
    await expect(page.locator(".changes-revert")).toBeVisible();

    // MARK-READ. The bell's own control -- a different ledger's UI from the Changes pane's,
    // sharing only the one read set (GATE 1) -- narrowed to mentions (Task 6 / Important 1).
    await page.locator(".attention-bell").click();
    const markRead = page.locator(".attention-mark-read");
    await expect(markRead).toBeVisible({ timeout: 10_000 });
    await markRead.click();
    await expect(page.locator(".attention-badge-mention")).toHaveCount(0);

    // CLOSE, so nothing stale is mounted behind the next occupant.
    await page.locator(".changes-close").click();
    await expect(page.locator("body")).not.toHaveClass(/is-dock-open/);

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

    const point = await laneMarkPoint(page, block);
    await page.mouse.click(point.x, point.y);

    await expect(page.locator("#pane")).toHaveAttribute("data-occupant", "changes", { timeout: 10_000 });
    await expect(page.locator(".changes-scope")).toHaveAttribute("data-handle", block);
  } finally {
    await s.stop();
  }
});
