import { expect, test } from "@playwright/test";
import { startSession as start, waitUntilReady, zettel, type Session } from "./harness.ts";

const startSession = (): Promise<Session> => start({ prefix: "newsprint-shelf-e2e-", seat: "agent" });

// THE LOOP, WALKED RATHER THAN ASSERTED IN PIECES.
//
// One server serves every document at `/<name>/` and the shelf that lists them at `/`. Each half
// can be right on its own and the journey still broken: the shelf can render a perfect list of
// links the editor refuses, because the editor throws on a URL that does not name a seat. So this
// gate goes out of the document and back into it, by clicking, the way a person would.

test("from a document you can reach the shelf, and from the shelf a document, by clicking", async ({ page }) => {
  const s = await startSession();
  try {
    // A STORED SEAT IS PART OF THE SCENE, not setup noise. The shelf writes `?as=` into its links
    // from what this machine has written down, and the fixture's record is born through the
    // interactive prompt, which does not persist what it asked for. A person who has run
    // `zettel seat --global` once is the case this gate is about; the case with nothing stored is
    // covered by butler's shelf-page tests, which assert the page says so.
    const seated = zettel(["seat", "--global", s.seat], s.home);
    expect(seated.status, seated.stderr || seated.stdout).toBe(0);

    await page.goto(s.url);
    await waitUntilReady(page);

    const shelfLink = page.locator("#shelf-link");
    await expect(shelfLink).toBeVisible();
    await shelfLink.click();
    await page.waitForURL(`${s.origin}/`);

    const entry = page.locator("a.doc").first();
    await expect(entry).toBeVisible();
    await expect(entry).toContainText("r");

    await entry.click();
    // BACK IN THE DOCUMENT, EDITING. Not merely "the URL changed": the editor refuses a seatless
    // URL by replacing the whole body with a message, so a shelf handing out unseated links would
    // still change the URL and still look like navigation from the outside.
    await waitUntilReady(page);
    await expect(page.locator("#editor")).toBeVisible();
    expect(new URL(page.url()).searchParams.get("as")).toBe(s.seat);
  } finally {
    await s.stop();
  }
});

test("the shelf is a page for a browser and a list for everything else, at one address", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(`${s.origin}/`);
    await expect(page.locator("a.doc")).toHaveCount(1);

    // The editor page itself calls `GET /` to find its own directory. If the page displaced the
    // list, that call would start receiving markup and the record tools would go dark. Asked from
    // the page's own origin, so this is the same request the editor makes.
    const asMachine = await page.evaluate(async () => {
      const res = await fetch("/");
      return { type: res.headers.get("content-type"), body: await res.text() };
    });
    expect(asMachine.type).toMatch(/application\/json/);
    expect((JSON.parse(asMachine.body) as { name: string }[]).map((d) => d.name)).toContain("r");
  } finally {
    await s.stop();
  }
});
