import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { startSession, waitUntilReady, zettel } from "./harness.ts";

test("the masthead reports the shelf's title, and its waiting group opens and stays open", async ({ page }) => {
  const s = await startSession({ prefix: "masthead-truth-e2e-", seat: "agent" });
  try {
    const append = (record: string, text: string): void => {
      const result = zettel(["append", "--agent", s.seat, record, text], s.home);
      expect(result.status, result.stderr || result.stdout).toBe(0);
    };
    append(s.rec, "# The whole app — a big document\n\nA record with a title.");
    const second = join(s.home, "second.zettel");
    const born = zettel(["init", second, "--agent", s.seat], s.home);
    expect(born.status, born.stderr || born.stdout).toBe(0);
    append(second, "# Second record\n\nAnother record.");
    for (const record of [s.rec, second]) {
      const asked = zettel(["post", "--agent", "cc/asker", record, `@${s.seat} please review`], s.home);
      expect(asked.status, asked.stderr || asked.stdout).toBe(0);
    }
    await expect.poll(async () => {
      const response = await fetch(`${s.origin}/.shelf/state?as=${encodeURIComponent(s.seat)}`);
      const body = await response.json() as { states: { record: string; waiting: boolean }[] };
      return body.states.filter(({ waiting }) => waiting).map(({ record }) => record).sort();
    }).toEqual(["r", "second"]);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${s.origin}/r/?as=${encodeURIComponent(s.seat)}`);
    await waitUntilReady(page);
    await expect(page.locator("#record-name")).toHaveText("The whole app — a big document");

    const obligation = page.locator("#obligations-host .masthead-obligations");
    await expect(obligation).toHaveText("●2 waiting on you");
    await expect(page.locator("#changes-host")).toHaveText("");
    if (process.env["ZETTEL_PAPER_RECEIPTS"] === "1") {
      await page.screenshot({ path: "/private/tmp/7G-0-masthead-truth.png", fullPage: true });
    }

    await obligation.click();
    const waiting = page.locator("#shelf .shelf-waiting");
    await expect(waiting).toBeVisible();
    // THE GROUP STAYS OPEN. It used to collapse a moment after opening: `render()` rebuilds the
    // waiting group from scratch, and the `open` set on the old node went with it. The expansion is
    // kept in the shelf's own state now (shelf.ts `waitingOpen`).
    await expect(waiting).toHaveAttribute("open", "");
    // The masthead-versus-group COUNT is no longer asserted here -- see the fixme below.
    expect(await page.locator(".shelf-group h3, .shelf-unfiled > summary").first()
      .evaluate((heading) => getComputedStyle(heading).textTransform)).toBe("none");
    if (process.env["ZETTEL_PAPER_RECEIPTS"] === "1") {
      await page.screenshot({ path: "/private/tmp/1E-0-shelf-quiet.png", fullPage: true });
    }
  } finally {
    await s.stop();
  }
});

// PARKED ON AN UNDECIDED PRODUCT QUESTION, NOT ON A BUG. This test's whole claim was "one canonical
// waiting count": the masthead's "N waiting on you" and the shelf's waiting group, one click away,
// say the same number. Two later decisions made that false, deliberately:
//
//   66ac5bd3 (2026-09-07), "count owed turns independently of shelf presence": the masthead counts
//   debt WHEREVER it is, including the record you are reading, while the shelf's waiting group lists
//   only records that owe you and that you are NOT in -- gated by shelf.test.ts's "top-bar debt
//   survives presence", which asserts the group is empty while the top bar counts the debt.
//
// So in this fixture, reading `r`, the masthead says 2 and the group says 1. Both tests cannot pass;
// one of them is describing a product that no longer exists. Which one is the owner's call:
//   - the numbers should always agree (restore this test; the group lists owed records wherever you are)
//   - or they mean different things (retire this assertion; relabel one of the two so the reader can
//     tell "owed to you anywhere" from "waiting on you elsewhere" without seeing 2 then 1).
// This went unnoticed because the test was already failing one line earlier, on the group collapsing.
test.fixme("the masthead's waiting count and the shelf's waiting group agree", async ({ page }) => {
  const s = await startSession({ prefix: "masthead-count-e2e-", seat: "agent" });
  try {
    const second = join(s.home, "second.zettel");
    expect(zettel(["init", second, "--agent", s.seat], s.home).status).toBe(0);
    for (const record of [s.rec, second]) {
      expect(zettel(["post", "--agent", "cc/asker", record, `@${s.seat} please review`], s.home).status).toBe(0);
    }
    await page.goto(`${s.origin}/r/?as=${encodeURIComponent(s.seat)}`);
    await waitUntilReady(page);
    const obligation = page.locator("#obligations-host .masthead-obligations");
    await expect(obligation).toHaveText("●2 waiting on you");
    await obligation.click();
    const waiting = page.locator("#shelf .shelf-waiting");
    await expect(waiting.locator("summary")).toHaveAttribute("aria-label", "2 waiting on you");
    expect(await obligation.locator("span").nth(1).textContent())
      .toBe(await waiting.locator("summary strong").textContent());
  } finally {
    await s.stop();
  }
});
