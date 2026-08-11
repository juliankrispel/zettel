import { expect, test, type Page } from "@playwright/test";
import { startSession as start, waitUntilReady, zettel, type Session } from "./harness.ts";

const startSession = (): Promise<Session> =>
  start({ prefix: "newsprint-passage-arrival-e2e-", seat: "agent" });

const blockHandleFor = (session: Session, needle: string): string => {
  const read = zettel(["read", session.rec, "--handles"], session.home);
  expect(read.status, read.stderr || read.stdout).toBe(0);
  const line = read.stdout.split("\n").find((candidate) => candidate.includes(needle));
  if (line === undefined) {
    throw new Error(`no --handles line contains ${JSON.stringify(needle)}:\n${read.stdout}`);
  }
  const handle = line.trim().split(/\s+/)[0]!;
  if (handle === "(empty)") throw new Error(`the block containing ${JSON.stringify(needle)} is empty`);
  return handle;
};

type Rect = { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };

type PassageGeometry = {
  readonly glyphLines: readonly Rect[];
  readonly markerLines: readonly Rect[];
};

const passageGeometry = async (page: Page, handle: string): Promise<PassageGeometry> =>
  page.evaluate((canonicalHandle) => {
    const target = document.getElementById(canonicalHandle);
    if (target === null) throw new Error(`no rendered passage has id ${canonicalHandle}`);

    const range = document.createRange();
    range.selectNodeContents(target);
    const fragments = [...range.getClientRects()]
      .filter((rect) => rect.width > 0 && rect.height > 0)
      .sort((a, b) => a.top - b.top || a.left - b.left);

    // A range may produce adjacent fragments when inline formatting changes within one visual
    // line. The marker's promise is one swish per GLYPH LINE, so merge those fragments by their
    // real Chromium baselines before comparing the independently measured presentation layer.
    const glyphLines: Rect[] = [];
    for (const rect of fragments) {
      const existing = glyphLines.findIndex((line) =>
        Math.abs((line.top + line.bottom) / 2 - (rect.top + rect.bottom) / 2) <= 3,
      );
      if (existing < 0) {
        glyphLines.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
        continue;
      }
      const line = glyphLines[existing]!;
      glyphLines[existing] = {
        left: Math.min(line.left, rect.left),
        top: Math.min(line.top, rect.top),
        right: Math.max(line.right, rect.right),
        bottom: Math.max(line.bottom, rect.bottom),
      };
    }

    const markerLines = [...document.querySelectorAll<HTMLElement>("[data-passage-marker-line]")]
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
      })
      .sort((a, b) => a.top - b.top || a.left - b.left);

    return { glyphLines, markerLines };
  }, handle);

test("a deliberate canonical-hash arrival draws one snug swish per wrapped glyph line and replay replaces it", async ({ page }) => {
  const session = await startSession();
  try {
    const wrapped = [
      "A wrapped passage proves the marker follows the words a reader was sent to",
      "instead of painting the whole block box, even when the sentence keeps travelling",
      "across several honest lines in the document surface.",
    ].join(" ");
    const appended = zettel(["--agent", session.seat, "append", session.rec, `## ${wrapped}`], session.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);

    const wrappedHandle = blockHandleFor(session, "A wrapped passage proves");
    await page.setViewportSize({ width: 620, height: 720 });
    await page.goto(`${session.url}#${encodeURIComponent(wrappedHandle)}`);
    await waitUntilReady(page);

    const target = page.locator(`#editor [id="${wrappedHandle}"]`);
    await expect(target).toBeVisible();
    await expect.poll(async () => {
      const geometry = await passageGeometry(page, wrappedHandle);
      return geometry.glyphLines.length >= 3
        && geometry.markerLines.length === geometry.glyphLines.length;
    }).toBe(true);

    const first = await passageGeometry(page, wrappedHandle);
    expect(first.glyphLines.length, "the fixture must wrap onto several real Chromium glyph lines").toBeGreaterThanOrEqual(3);
    expect(first.markerLines).toHaveLength(first.glyphLines.length);

    for (const [index, glyph] of first.glyphLines.entries()) {
      const marker = first.markerLines[index]!;
      const glyphHeight = glyph.bottom - glyph.top;
      const edgeAllowance = Math.max(16, glyphHeight * 0.85);
      expect(marker.left, `marker ${index} starts wildly before its glyph line`).toBeGreaterThanOrEqual(
        glyph.left - edgeAllowance,
      );
      expect(marker.right, `marker ${index} ends wildly after its glyph line`).toBeLessThanOrEqual(
        glyph.right + edgeAllowance,
      );
      expect(
        Math.abs((marker.top + marker.bottom) / 2 - (glyph.top + glyph.bottom) / 2),
        `marker ${index} is not centred on its glyph line`,
      ).toBeLessThanOrEqual(glyphHeight * 0.25);
    }

    await page.locator("[data-passage-marker-line]").evaluateAll((lines) => {
      for (const line of lines) line.setAttribute("data-first-generated-set", "");
    });

    // Clicking the visible in-page outline link deliberately replays even though this passage is
    // already the current fragment. That drives the production link -> hash coordinator ->
    // arrival controller path; no marker module is imported here.
    const replayLink = page.locator(".contents-link").filter({ hasText: "A wrapped passage proves" });
    await expect(replayLink).toHaveAttribute("href", `#${wrappedHandle}`);
    await replayLink.click();

    await expect(page.locator("[data-first-generated-set]")).toHaveCount(0);
    await expect(page.locator("[data-passage-marker-line]")).toHaveCount(first.glyphLines.length);
    await expect(page.locator(".passage-marker-layer")).toHaveCount(1);
    expect((await passageGeometry(page, wrappedHandle)).markerLines).toHaveLength(first.glyphLines.length);
  } finally {
    session.stop();
  }
});

test("scrub-arrival-exits-to-head: a passage link remounts the live editor before drawing", async ({ page }) => {
  const session = await startSession();
  try {
    const heading = "The live passage waiting beyond the time machine";
    const appended = zettel(["--agent", session.seat, "append", session.rec, `## ${heading}`], session.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);
    const handle = blockHandleFor(session, heading);

    await page.goto(`${session.url}#${encodeURIComponent(handle)}`);
    await waitUntilReady(page);
    const passageLink = page.locator(".contents-link").filter({ hasText: heading });
    await expect(passageLink).toHaveAttribute("href", `#${handle}`);
    await expect(page.locator("[data-passage-marker-line]")).toHaveCount(1);

    await page.click("[data-scrub-open]");
    await expect(page.locator("#editor")).not.toHaveAttribute("contenteditable", "true");
    await expect(page.locator("#editor [contenteditable]")).toHaveCount(0);
    await expect(page.locator("#rail")).toHaveAttribute("data-scrubbing", "");
    await expect(page.locator("[data-passage-marker-line]")).toHaveCount(0);
    await expect(page.locator("#editor h2")).toHaveAttribute("id", handle);

    // Record browser-observable composition order across the real click. Entering scrub has
    // destroyed the editable mount; its return and the marker live in separate frames by
    // contract. The marker snapshot also proves it never paints against the historical DOM.
    await page.evaluate(() => {
      type ProbeWindow = Window & {
        passageArrivalOrder?: string[];
        passageArrivalObserver?: MutationObserver;
      };
      const probe = window as ProbeWindow;
      const order: string[] = [];
      let sawHead = false;
      let sawMarker = false;
      const sample = (): void => {
        const editor = document.getElementById("editor")!;
        const rail = document.getElementById("rail")!;
        if (!sawHead && editor.isContentEditable && !rail.hasAttribute("data-scrubbing")) {
          sawHead = true;
          order.push("live-editable-head");
        }
        if (!sawMarker && document.querySelector("[data-passage-marker-line]") !== null) {
          sawMarker = true;
          order.push(`marker:editable=${editor.isContentEditable}:scrubbing=${rail.hasAttribute("data-scrubbing")}`);
        }
      };
      const observer = new MutationObserver(sample);
      observer.observe(document.body, {
        attributes: true,
        childList: true,
        subtree: true,
        attributeFilter: ["contenteditable", "data-scrubbing"],
      });
      probe.passageArrivalOrder = order;
      probe.passageArrivalObserver = observer;
      sample();
    });

    // The target is already the current fragment, so this is an unambiguous deliberate replay:
    // the real visible link's handler runs while native hash navigation has nothing to change.
    await passageLink.click();
    await expect.poll(() => page.locator("#editor").evaluate((element) => element.isContentEditable)).toBe(true);
    await expect(page.locator("#rail")).not.toHaveAttribute("data-scrubbing", "");
    await expect(page.locator("[data-scrub-exit]")).toHaveCount(0);
    await expect(page.locator("[data-passage-marker-line]")).toHaveCount(1);
    await expect(page).toHaveURL((url) => decodeURIComponent(url.hash.slice(1)) === handle);

    const order = await page.evaluate(() => {
      const probe = window as Window & {
        passageArrivalOrder?: string[];
        passageArrivalObserver?: MutationObserver;
      };
      probe.passageArrivalObserver?.disconnect();
      return probe.passageArrivalOrder ?? [];
    });
    expect(order).toEqual([
      "live-editable-head",
      "marker:editable=true:scrubbing=false",
    ]);
  } finally {
    session.stop();
  }
});
