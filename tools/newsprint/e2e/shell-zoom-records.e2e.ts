import { expect, test, type Page } from "@playwright/test";
import { join } from "node:path";
import { startSession, zettel } from "./harness.ts";

declare global {
  interface Window {
    recordGate: { original: Element; text: Node | null; x: number; animations: Animation[] };
  }
}

// Pause only the record controller's animations on their OWN clock. The real boot, navigator,
// editor, sidebar, links and network remain in charge; a reload loses this probe and fails.
const arm = async (page: Page) => page.evaluate(() => {
  const editor = document.getElementById("editor")!;
  const original = editor.querySelector("p")!;
  window.recordGate = { original, text: original.firstChild, x: original.getBoundingClientRect().x, animations: [] };
  const native = Element.prototype.animate;
  Element.prototype.animate = function (frames, options) {
    const animation = native.call(this, frames, options);
    if (this.parentElement?.id === "zoom-page" && Array.isArray(frames)
      && frames.some((frame) => "translate" in frame || "opacity" in frame)) {
      window.recordGate.animations.push(animation);
      animation.pause();
      animation.currentTime = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--travel")) / 2;
    }
    return animation;
  };
});
const finish = async (page: Page) => page.evaluate(() => {
  const animations = window.recordGate.animations.splice(0);
  for (const animation of animations) if (animation.playState !== "idle") animation.finish();
});
const departure = async (page: Page, direction: "forward" | "back") => {
  await expect.poll(() => page.evaluate(() => window.recordGate.animations.length)).toBeGreaterThan(0);
  const frame = await page.evaluate(() => {
    const { original, text, x } = window.recordGate;
    return { identity: original.isConnected && original.firstChild === text,
      visible: original.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
      opacity: Number(getComputedStyle(document.getElementById("editor")!).opacity),
      fraction: (original.getBoundingClientRect().x - x)
        / Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--drift")) };
  });
  expect(frame.identity && frame.visible).toBe(true);
  expect(frame.opacity).toBe(1);
  const distance = frame.fraction * (direction === "forward" ? -1 : 1);
  expect(distance).toBeGreaterThan(0.15);
  expect(distance).toBeLessThan(0.85);
};
const arrival = async (page: Page, words: string, direction: "forward" | "back") => {
  await expect(page.locator("#editor")).toContainText(words);
  const half = await page.locator("#editor").evaluate((editor) => ({
    x: editor.getBoundingClientRect().x, opacity: Number(getComputedStyle(editor).opacity),
    visible: editor.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
  }));
  expect(half.visible).toBe(true);
  expect(half.opacity).toBe(1);
  // THE PARAGRAPH CARRYING THE WORDS, not "the" paragraph. A freshly made record keeps an empty
  // first block and the appended text lands in a second, so `#editor p` matched two and Playwright's
  // strict mode refused it -- in a scene written where it could not be run.
  const ink = await page.locator("#editor p", { hasText: words }).elementHandle();
  await finish(page);
  await expect.poll(() => page.locator("#editor").evaluate((el) => getComputedStyle(el).translate)).toBe("none");
  const x = await page.locator("#editor").evaluate((el) => el.getBoundingClientRect().x);
  expect((half.x - x) * (direction === "forward" ? 1 : -1)).toBeGreaterThan(24 * 0.15);
  expect(await ink!.evaluate((el) => el.isConnected)).toBe(true);
  await expect(page.locator("#zoom-record-status")).toBeHidden();
  expect(await page.locator("#zoom-page").evaluate((el) => (el as HTMLElement).inert)).toBe(false);
};

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`records: sidebar, link, Back and Forward, with a slow fetch and failure (${reducedMotion})`, async ({ page }) => {
    const session = await startSession({ prefix: "zoom-record-travel-", seat: "agent" });
    try {
      const other = join(session.home, "other.zettel");
      for (const args of [
        ["init", other, "--agent", session.seat],
        ["append", "--agent", session.seat, other, "# Other record\n\nDifferent incoming ink. Return to [[r]]."],
        ["append", "--agent", session.seat, session.rec, "# First record\n\nOriginal outgoing ink. Follow [[other]]."],
      ]) { const run = zettel(args, session.home); expect(run.status, run.stderr || run.stdout).toBe(0); }
      await page.emulateMedia({ reducedMotion });
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}`);
      await expect(page.locator("#editor")).toContainText("Original outgoing ink");
      await expect(page.locator("#zoom-topbar .zoom-crumb-here")).toHaveText("r");
      await arm(page);
      if (!await page.locator("#zoom-sidebar").isVisible()) await page.locator("#zoom-nav-toggle").click();
      let release!: () => void;
      const delayed = new Promise<void>((resolve) => { release = resolve; });
      await page.route("**/other/doc", async (route) => { await delayed; await route.continue(); });
      await page.locator(".zoom-doc-row", { hasText: "Other record" }).click();
      if (reducedMotion === "no-preference") await departure(page, "forward");
      await finish(page);
      await expect(page.locator("#zoom-record-status")).toBeVisible();
      await expect(page.locator("#zoom-record-status")).toHaveText("Opening other…");
      expect(await page.evaluate(() => window.recordGate.original.isConnected)).toBe(false);
      release();
      if (reducedMotion === "no-preference") await arrival(page, "Different incoming ink", "forward");
      else {
        await expect(page.locator("#editor")).toContainText("Different incoming ink");
        await expect(page.locator("#zoom-record-status")).toBeHidden();
        expect(await page.locator("#zoom-page").evaluate((el) => (el as HTMLElement).inert)).toBe(false);
        expect(await page.locator("#editor").evaluate((el) => getComputedStyle(el).translate)).toBe("none");
      }
      await page.unroute("**/other/doc");
      for (const direction of ["back", "forward"] as const) {
        await page.evaluate(() => {
          const original = document.querySelector("#editor p")!;
          Object.assign(window.recordGate, { original, text: original.firstChild, x: original.getBoundingClientRect().x });
        });
        await page.evaluate((direction) => history[direction](), direction);
        if (reducedMotion === "no-preference") await departure(page, direction);
        await finish(page);
        const words = direction === "back" ? "Original outgoing ink" : "Different incoming ink";
        if (reducedMotion === "no-preference") await arrival(page, words, direction);
        else {
          await expect(page.locator("#editor")).toContainText(words);
          await expect(page.locator("#zoom-record-status")).toBeHidden();
          expect(await page.locator("#zoom-page").evaluate((el) => (el as HTMLElement).inert)).toBe(false);
        }
      }
      // THE FAILURE PATH, DRIVEN FROM THE SIDEBAR. Codex wrote this step against an inline `[[r]]`
      // link, which cannot be followed on the zoom page at all: record links there never resolve
      // (they render `.record-link-dangling`, on main as well as here -- see the fixme below). The
      // failure and its recovery are what this step exists to prove, and the sidebar reaches the
      // same swap, so it carries them instead of leaving the error state unverified.
      await page.route("**/r/doc", (route) => route.fulfill({ status: 503, body: "unavailable" }));
      await page.locator(".zoom-doc-row", { hasText: "First record" }).click();
      await finish(page);
      await expect(page.locator("#zoom-record-status")).toContainText("answered 503");
      await expect(page.locator("#zoom-record-status")).toBeVisible();
      await page.unroute("**/r/doc");
      // Same failed destination can be retried from the sidebar.
      await page.locator(".zoom-doc-row", { hasText: "First record" }).click();
      if (reducedMotion === "no-preference") await arrival(page, "Original outgoing ink", "forward");
      else await expect(page.locator("#editor")).toContainText("Original outgoing ink");
    } finally { await session.stop(); }
  });
}

// AN INLINE RECORD LINK TAKES THE SAME FORWARD SWAP AS THE SIDEBAR -- which it could not, until
// 0.107.0. On the zoom page `[[record]]` links never resolved: the page handed `bootShell` no shelf,
// so there was no index to resolve against, and every link rendered `.record-link-dangling`. This
// was parked as a fixme against that bug and is live again now that the page carries the index.
// The resolution itself is asserted first, so a regression names the bug rather than a click timeout.
test("an inline record link resolves on the zoom page, and takes the same forward swap as the sidebar", async ({ page }) => {
  const session = await startSession({ prefix: "zoom-record-link-", seat: "agent" });
  try {
    const other = join(session.home, "other.zettel");
    for (const args of [
      ["init", other, "--agent", session.seat],
      ["append", "--agent", session.seat, other, "# Other record\n\nDifferent incoming ink."],
      ["append", "--agent", session.seat, session.rec, "# First record\n\nOriginal outgoing ink. Follow [[other]]."],
    ]) { expect(zettel(args, session.home).status).toBe(0); }
    await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}`);
    await expect(page.locator("#editor")).toContainText("Follow");
    await expect(page.locator(".record-link", { hasText: "[[other]]" }),
      "the link resolves: a real `.record-link`, not the dangling variant").toBeVisible();
    await expect(page.locator(".record-link-dangling", { hasText: "[[other]]" })).toHaveCount(0);
    await page.locator(".record-link", { hasText: "[[other]]" }).click();
    await expect(page.locator("#editor")).toContainText("Different incoming ink");
  } finally { await session.stop(); }
});

test("nested outline: live headings, levels, navigation and record expansion", async ({ page }) => {
  const session = await startSession({ prefix: "zoom-nested-outline-", seat: "agent" });
  try {
    const other = join(session.home, "other.zettel");
    for (const args of [
      ["init", other, "--agent", session.seat],
      ["append", "--agent", session.seat, other, "# Other record\n\n## Other section"],
      ["append", "--agent", session.seat, session.rec, "# First record\n\n## Second level\n\n### Third level"],
    ]) { const run = zettel(args, session.home); expect(run.status, run.stderr || run.stdout).toBe(0); }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(() => localStorage.setItem("newsprint:sidebar-tab", "outline"));
    await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}`);
    await expect(page.locator("#editor")).toContainText("Third level");
    await expect(page.locator('#zoom-sidebar [role="tab"], #zoom-sidebar [role="tablist"], #zoom-sidebar [role="tabpanel"]')).toHaveCount(0);
    const current = page.locator('.zoom-doc-entry:has(.zoom-doc-row[aria-current="page"])');
    await expect(current.locator(".zoom-outline-row")).toHaveText(["Second level", "Third level"]);
    expect(await current.locator(".zoom-outline-row").evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset["level"]))).toEqual(["2", "3"]);
    const indents = await current.locator(".zoom-outline-row").evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().x + parseFloat(getComputedStyle(r).paddingLeft)));
    expect(indents[1]!).toBeGreaterThan(indents[0]!);

    await expect(page.locator('.zoom-doc-entry:not(:has([aria-current="page"])) .zoom-outline-row')).toHaveCount(0);
    const added = zettel(["--agent", session.seat, "append", session.rec, "## Live section"], session.home);
    expect(added.status, added.stderr || added.stdout).toBe(0);
    await expect(current.locator(".zoom-outline-row")).toHaveText(["Second level", "Third level", "Live section"]);
    await current.locator(".zoom-outline-row", { hasText: "Live section" }).click();
    await expect(page.locator("#editor h2", { hasText: "Live section" })).toBeInViewport();
    await page.locator(".zoom-doc-row", { hasText: "Other record" }).click();
    await expect(current.locator(".zoom-doc-row")).toHaveText("Other record");
    await expect(current.locator(".zoom-outline-row")).toHaveText(["Other section"]);
    await expect(page.locator('.zoom-doc-entry:not(:has([aria-current="page"])) .zoom-outline-row')).toHaveCount(0);
  } finally { await session.stop(); }
});


test("reading polish: activity order, clipped title tooltip and distinct duplicate records", async ({ page }) => {
  const session = await startSession({ prefix: "zoom-library-polish-", seat: "agent" });
  try {
    const title = "A title long enough to overflow the library column with room to spare";
    await page.route(`${session.origin}/`, route => route.fulfill({ json: [
      { name: "z-old", title: "Older", path: "/r/old.zettel", root: "/r", active: "2026-09-01T00:00:00Z" },
      { name: "r", title, path: session.rec, root: session.home, active: "2026-09-11T00:00:00Z" },
      { name: "s-duplicate", title, path: "/r/duplicate.zettel", root: "/r", active: null },
    ] }));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${session.origin}/r/zoom/?as=${session.seat}`);
    const rows = page.locator(".zoom-doc-row");
    await expect(rows).toHaveCount(3);
    await expect(rows.locator(".zoom-doc-title")).toHaveText([title, "Older", title]);
    const first = rows.first().locator(".zoom-doc-title");
    await expect(first).toHaveAttribute("title", title);
    await expect(first).toHaveCSS("white-space", "nowrap");
    await expect(first).toHaveCSS("text-overflow", "ellipsis");
    expect(await first.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
    await expect(rows.last().locator(".zoom-doc-source")).toHaveText("s-duplicate");
    expect(await rows.last().locator(".zoom-doc-source").evaluate(el => getComputedStyle(el).color))
      .not.toBe(await rows.last().locator(".zoom-doc-title").evaluate(el => getComputedStyle(el).color));
  } finally { await session.stop(); }
});
