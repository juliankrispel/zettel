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

type PassageHighlightState = {
  readonly exists: boolean;
  readonly text: string;
  readonly alpha: string;
  readonly generatedPresentationNodes: number;
};

const passageHighlightState = (page: Page, handle: string): Promise<PassageHighlightState> =>
  page.evaluate((canonicalHandle) => {
    const target = document.getElementById(canonicalHandle);
    if (target === null) throw new Error(`no rendered passage has id ${canonicalHandle}`);
    const registry = (CSS as unknown as {
      highlights: { get(name: string): Iterable<AbstractRange> | undefined };
    }).highlights;
    const highlight = registry.get("passage-arrival");
    const ranges = highlight === undefined ? [] : [...highlight];
    return {
      exists: highlight !== undefined,
      text: ranges.map((range) => range instanceof Range ? range.toString() : "").join(""),
      alpha: getComputedStyle(target).getPropertyValue("--passage-highlight-alpha").trim(),
      generatedPresentationNodes: document
        .querySelectorAll(".passage-marker-layer, .passage-marker-line, .passage-marker-svg").length,
    };
  }, handle);

test("a deliberate canonical-hash arrival highlights the target contents natively and replay replaces it", async ({ page }) => {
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
    await expect.poll(async () => (await passageHighlightState(page, wrappedHandle)).text).toBe(wrapped);
    await expect.poll(async () =>
      Number((await passageHighlightState(page, wrappedHandle)).alpha),
    ).toBeGreaterThan(0);
    const first = await passageHighlightState(page, wrappedHandle);
    expect(first.exists).toBe(true);
    expect(Number(first.alpha), "the target itself must own the animated highlight value").toBeGreaterThan(0);
    expect(first.generatedPresentationNodes).toBe(0);

    await page.evaluate(() => {
      const registry = (CSS as unknown as {
        highlights: { get(name: string): object | undefined };
      }).highlights;
      (window as unknown as { __firstPassageHighlight?: object }).__firstPassageHighlight =
        registry.get("passage-arrival");
    });

    // Clicking the visible in-page outline link deliberately replays even though this passage is
    // already the current fragment. That drives the production link -> hash coordinator ->
    // arrival controller path; the presentation module is never imported here.
    const replayLink = page.locator(".contents-link").filter({ hasText: "A wrapped passage proves" });
    await expect(replayLink).toHaveAttribute("href", `#${wrappedHandle}`);
    await replayLink.click();

    await expect(page).toHaveURL((url) => decodeURIComponent(url.hash.slice(1)) === wrappedHandle);
    await expect.poll(() => page.evaluate(() => {
      const registry = (CSS as unknown as {
        highlights: { get(name: string): object | undefined };
      }).highlights;
      return registry.get("passage-arrival")
        !== (window as unknown as { __firstPassageHighlight?: object }).__firstPassageHighlight;
    })).toBe(true);
    const replayed = await passageHighlightState(page, wrappedHandle);
    expect(replayed.text).toBe(wrapped);
    expect(replayed.generatedPresentationNodes).toBe(0);
  } finally {
    await session.stop();
  }
});
