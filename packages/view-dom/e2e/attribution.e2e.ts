import { test, expect } from "@playwright/test";

// Task 3 (attribution-exposure slice): the visible payoff for `authorship(doc, from, to)`
// (@zettel/model) -- per-author coloring on the SAME paint-decoration layer the
// paint-decorations slice shipped (../src/mount.ts's `opts.decorations`), proven end to
// end in a real Chromium. The playground's decorator (../demo/playground.ts,
// `authorDecorationsProvider`) maps `authorship()` segments -> a small deterministic
// agent -> class map ("user" -> "author-a", the LOCAL agent mount() stamps on typed
// text by default; "collab" -> "author-b", a seeded stand-in remote co-author) and is
// composed with the existing keyword-highlight decorator (Task 5, ../e2e/decoration.e2e.ts)
// into the ONE provider `mount()` accepts.
//
// The playground's starter doc (see ../demo/playground.ts) now ends with a trailing
// block (deliberately a <blockquote>, not a <p> -- see playground.ts's comment on why:
// several ../e2e/list.e2e.ts scenarios assert exactly ONE <p> exists) seeded from TWO
// agents:
//   <blockquote data-z="base:200">
//     <span class="author-a">Local wrote this. </span><span class="author-b">Remote wrote this.</span>
//   </blockquote>
// Everything else (block 0's paragraph, the 3-item list) is authored by agent "base",
// which the demo's agent->class map intentionally leaves UNCOLORED -- so this e2e can
// assert those blocks carry zero author-* spans as a control.

declare global {
  interface Window {
    __editor: {
      escapes(): number;
      bailed(): number;
    };
  }
}

test('per-author coloring: text authored by different agents renders in different-colored <span class="author-*">s, the RIGHT agent\'s class on the RIGHT text, everything else stays uncolored', async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");
  const authorPara = host.locator("blockquote", { hasText: "Remote wrote this." });
  await expect(authorPara).toHaveCount(1);

  // --- exactly one author-a span and one author-b span exist, doc-wide, at baseline ---
  await expect(host.locator(".author-a")).toHaveCount(1);
  await expect(host.locator(".author-b")).toHaveCount(1);

  // --- the RIGHT agent's class wraps the RIGHT text: "user"-authored text (author-a)
  // is exactly "Local wrote this. ", "collab"-authored text (author-b) is exactly
  // "Remote wrote this." -- not just "two classes exist somewhere". textContent (not
  // innerText) so no browser whitespace-collapsing masks a wrong boundary. ---
  const spanA = authorPara.locator("span.author-a");
  const spanB = authorPara.locator("span.author-b");
  await expect.poll(() => spanA.evaluate((el) => el.textContent)).toBe("Local wrote this. ");
  await expect.poll(() => spanB.evaluate((el) => el.textContent)).toBe("Remote wrote this.");

  // --- the two spans are adjacent and exhaustive: together they ARE the block's text,
  // nothing un-decorated slipped in between ---
  await expect.poll(() => authorPara.evaluate((el) => el.textContent)).toBe("Local wrote this. Remote wrote this.");

  // --- control: block 0 (agent "base", not in the demo's agent->class map) and the
  // list (also agent "base") carry NO author-* spans -- the coloring is scoped to the
  // two-author paragraph, not a blanket "color everything" overlay ---
  const block0 = host.locator("[data-z]").first();
  await expect(block0.locator(".author-a, .author-b")).toHaveCount(0);
  await expect(host.locator("ul .author-a, ul .author-b")).toHaveCount(0);

  const escapes = await page.evaluate(() => window.__editor.escapes());
  const bailed = await page.evaluate(() => window.__editor.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});

test("per-author coloring: typing as the local agent colors the NEW text in that agent's own author-a class, adjacent to (not merged with) the existing author-b span, 0 escapes", async ({
  page,
}) => {
  await page.goto("/playground.html");
  const host = page.locator("#editor");
  const authorPara = host.locator("blockquote", { hasText: "Remote wrote this." });

  // --- baseline: one author-a span (the seeded local text), one author-b span ---
  await expect(authorPara.locator("span.author-a")).toHaveCount(1);
  await expect(authorPara.locator("span.author-b")).toHaveCount(1);

  // --- place a real, deterministic collapsed caret at the END of the paragraph (the
  // same click-then-End technique ../e2e/decoration.e2e.ts and ../e2e/toolbar.e2e.ts
  // use), then type as the LOCAL agent ---
  await authorPara.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" more text");

  // --- typing produced a SECOND author-a span (the new text is authored "user", same
  // as the seeded local run, but not adjacent to it in the doc -- "collab"'s run sits
  // between them -- so authorship() reports it as its own segment, not a merge) ---
  await expect.poll(() => authorPara.locator("span.author-a").count()).toBe(2);
  await expect(authorPara.locator("span.author-b")).toHaveCount(1); // remote span untouched

  // --- the newly typed text is exactly what was typed, colored author-a, appended
  // after the (untouched) author-b span ---
  const newLocalSpan = authorPara.locator("span.author-a").nth(1);
  await expect.poll(() => newLocalSpan.evaluate((el) => el.textContent)).toBe(" more text");
  await expect
    .poll(() => authorPara.evaluate((el) => el.textContent))
    .toBe("Local wrote this. Remote wrote this. more text");

  // --- the pre-existing author-b span's text is byte-identical, untouched by the edit ---
  await expect
    .poll(() => authorPara.locator("span.author-b").evaluate((el) => el.textContent))
    .toBe("Remote wrote this.");

  const escapes = await page.evaluate(() => window.__editor.escapes());
  const bailed = await page.evaluate(() => window.__editor.bailed());
  expect(escapes, `bailed=${bailed}`).toBe(0);
});
