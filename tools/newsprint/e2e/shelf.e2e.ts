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

    // THE MENU OPENS A PANE; IT NO LONGER NAVIGATES, and that is the trade this gate now records.
    // It was `<a href="/">` to the shelf PAGE. The owner asked for a left pane listing every
    // document instead, so one click gets the list without leaving the document you are reading --
    // which is what a reader wanted the shelf for. What is genuinely lost is one-click access to
    // the shelf page itself; `/` still serves it, and every row here is a real anchor.
    const menu = page.locator("#shelf-link");
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await menu.click();
    await expect(menu).toHaveAttribute("aria-expanded", "true");

    // THE DOCUMENT YOU ARE READING IS MARKED, NOT LINKED -- it is where you are, and a link to
    // here would be a no-op wearing an affordance. This session's server serves exactly one
    // record, so that is the only row there is.
    const here = page.locator(".documents-row.is-current");
    await expect(here).toHaveText("r");
    await expect(here).toHaveAttribute("aria-current", "page");
    await expect(page.locator("a.documents-row"), "nothing to navigate to but here").toHaveCount(0);

    // ...and the shelf PAGE is still reachable, still hands out seated links, and is still how a
    // reader gets between servers' documents. The menu did not replace it; it saved the trip for
    // the common case.
    await page.goto(`${s.origin}/`);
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
