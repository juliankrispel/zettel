import { expect, test } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { startSession, waitUntilReady, zettel, type Session } from "./harness.ts";

/** The same shape every other spec here uses: a handle by the words the block contains. */
const blockHandleFor = (s: Session, needle: string): string => {
  const out = zettel(["read", s.rec, "--handles"], s.home).stdout;
  const line = out.split("\n").find((candidate) => candidate.includes(needle));
  if (!line) throw new Error(`no block contains ${JSON.stringify(needle)}:\n${out}`);
  return line.trim().split(/\s+/)[0]!;
};

// GATES 5 AND 6: the panes claim space, and claiming it never touches the record.
//
// WHY THIS FILE IS A BROWSER TEST AND COULD NOT BE ANYTHING ELSE: jsdom does no layout, so every
// claim here -- what the measure's box is, whether a pane covers it, whether it is centred -- is
// unaskable outside a real engine. The unit suite is structurally blind to this class, and the
// history of this chrome is a history of that blindness: the rail's displacement band, the
// composer's fixed-height column, the two panes' unmeasured roots.
//
// THE WIDTH LIST IS THE POINT. A single width proves nothing about a rule written in `min()` and
// `max()`: the failure mode is a BAND, not a point, and the band that produced the buried-index
// bug was 901px-1151px -- between where the rail moved to the left gutter and where the dock began
// reserving. Measured then: at 1000px the rail occupied x 729-985 and the pane x 597-1000. That
// width stays in this list forever, along with both edges of the old breakpoint.

const WIDTHS = [760, 860, 900, 901, 1000, 1100, 1151, 1152, 1280, 1440, 1920] as const;

/** `--measure-floor`, in px at a 16px root: the reading width below which docking is not worth it. */
const MEASURE_FLOOR_PX = 26 * 16;

/** Every byte of the record's transaction directory, as one fingerprint. */
const fingerprintTxnDir = (rec: string): { names: string[]; digest: string } => {
  const dir = join(rec, "txns");
  const walk = (at: string, prefix = ""): string[] =>
    readdirSync(at, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? walk(join(at, entry.name), `${prefix}${entry.name}/`)
        : [`${prefix}${entry.name}`]);
  const names = walk(dir).sort();
  const hash = createHash("sha256");
  for (const name of names) {
    hash.update(name);
    hash.update(readFileSync(join(dir, name)));
  }
  return { names, digest: hash.digest("hex") };
};

test("GATE 5 -- an open pane reserves its width and the measure re-centres, at every width", async ({ page }) => {
  const s = await startSession({ prefix: "pane-geometry-e2e-", seat: "agent" });
  try {
    await page.goto(s.url);
    await waitUntilReady(page);
    // CHANGES, not Threads: the geometry under test is the pane's, and Changes is the one root
    // that exists on every record -- the Comments button is conditional (GATE 4), so opening
    // through it would make this gate depend on a fixture having a thread, which is a dependency
    // on something it is not testing.
    await page.getByRole("button", { name: "Changes" }).click();
    await expect(page.locator("#pane-stack-header")).toBeVisible();

    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      // The reservation is a computed property, so let the frame settle before measuring it.
      await page.waitForTimeout(120);

      const boxes = await page.evaluate(() => {
        const measure = document.querySelector(".measure")!.getBoundingClientRect();
        const pane = document.getElementById("pane")!.getBoundingClientRect();
        const editor = document.getElementById("editor")!.getBoundingClientRect();
        return {
          measure: { left: measure.left, right: measure.right },
          pane: { left: pane.left, right: pane.right, width: pane.width },
          editor: { left: editor.left, right: editor.right },
          reserved: Number.parseFloat(getComputedStyle(document.body).paddingRight) || 0,
          win: window.innerWidth,
        };
      });

      if (boxes.reserved > 0) {
        // WHERE IT RESERVES, THE PROSE IS NEVER UNDER IT. `#editor` rather than `.measure`,
        // because the measure carries the outline's lane in its padding and may legitimately
        // extend further than the prose does; what a reader must never lose is the words.
        expect(boxes.editor.right, `the prose runs under the pane at ${width}px`)
          .toBeLessThanOrEqual(boxes.pane.left + 1);

        // ...AND IT RE-CENTRES: the gaps either side of the measure match, which is what
        // "re-centres in what is left" means and what sliding under an overlay would break.
        const leftGap = boxes.measure.left;
        const rightGap = boxes.win - boxes.reserved - boxes.measure.right;
        expect(Math.abs(leftGap - rightGap), `the measure is not centred at ${width}px`)
          .toBeLessThan(2);

        // A RESERVATION SMALLER THAN THE PANE IS NOT A RESERVATION. Written as a taper this was
        // `min(paneWidth, spaceLeft)`, which shrank as the window narrowed while the pane kept
        // its own width -- 344px reserved for a 352px pane at 760px, and the prose under the
        // difference. Reserve the whole thing or overlay; there is no half.
        expect(boxes.reserved, `the reservation is narrower than the pane at ${width}px`)
          .toBeGreaterThanOrEqual(boxes.pane.width - 1);
      } else {
        // OVERLAYING IS DECLARED BEHAVIOUR, at the one kind of width that has nothing to
        // re-centre into -- so the gate is that the overlay is JUSTIFIED, not that it never
        // happens. An overlay on a wide desk reddens here, which is the failure worth catching:
        // the old rule overlaid at 1151px for no reason but a breakpoint.
        expect(boxes.win, `the pane overlaid at ${width}px, where it had room to dock`)
          .toBeLessThan(boxes.pane.width + MEASURE_FLOOR_PX);
      }
    }
  } finally {
    await s.stop();
  }
});

test("GATE 6 -- resizing and folding the panes leaves the record byte-identical", async ({ page }) => {
  const s = await startSession({ prefix: "pane-gate6-e2e-", seat: "agent" });
  try {
    await page.goto(s.url);
    await waitUntilReady(page);

    // THE FINGERPRINT IS TAKEN AFTER THE PAGE IS LIVE, deliberately: booting the surface is
    // allowed to write (it claims a seat), and folding this test's subject in with that would let
    // a real write hide inside a legitimate one.
    const before = fingerprintTxnDir(s.rec);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("button", { name: "Changes" }).click();
    await expect(page.locator("#pane-stack-header")).toBeVisible();

    // RESIZE the right pane by dragging its separator.
    const handle = page.locator("#pane-resize");
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x - 90, box.y + 200, { steps: 8 });
    await page.mouse.up();

    // RESIZE the left pane, and FOLD it.
    const leftHandle = page.locator("#contents-resize");
    const leftBox = (await leftHandle.boundingBox())!;
    await page.mouse.move(leftBox.x + leftBox.width / 2, leftBox.y + 200);
    await page.mouse.down();
    await page.mouse.move(leftBox.x + 70, leftBox.y + 200, { steps: 8 });
    await page.mouse.up();
    await page.locator("#contents-toggle").click();
    await expect(page.locator("#contents-toggle")).toHaveAttribute("aria-expanded", "false");

    const stored = await page.evaluate(() => localStorage.getItem("newsprint:pane-metrics"));
    expect(stored, "the widths must be remembered SOMEWHERE, or this gate proves nothing")
      .not.toBeNull();
    const metrics = JSON.parse(stored!) as { leftCollapsed: boolean };
    expect(metrics.leftCollapsed, "the fold is what was just done").toBe(true);

    // RELOAD, and the reader's geometry comes back.
    await page.reload();
    await waitUntilReady(page);
    await expect(page.locator("#contents-toggle")).toHaveAttribute("aria-expanded", "false");

    // ---- THE ASSERTION. Same files, same bytes. Reading never writes.
    const after = fingerprintTxnDir(s.rec);
    expect(after.names, "a geometry cycle must not create, rename or remove a txn file")
      .toEqual(before.names);
    expect(after.digest, "a geometry cycle must not change one byte inside any txn file")
      .toBe(before.digest);
  } finally {
    await s.stop();
  }
});
