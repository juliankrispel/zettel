import { expect, test } from "@playwright/test";
import { startSession, zettel } from "./harness.ts";

// WALKING SOMEBODY ELSE'S CHANGES, IN THE RECORD ITSELF.
//
// THIS SCENE EXISTS BECAUSE EVERY UNIT TEST WAS GREEN WHILE THE FEATURE WAS DEAD. On 2026-09-23
// "Show changes" did nothing at all on every click: `startWalk` read a `const` three lines before
// its declaration, from inside a closure that runs immediately -- legal to TypeScript (a closure
// may name a later binding), fatal at runtime. Nothing below the click was covered end to end, so
// 800 passing tests said nothing about whether the button worked. The pieces were also each tested
// against an injected fake: a fake ledger cannot tell you that OPENING a record counts as having
// opened it, which was the other defect found by hand the same afternoon.
//
// So this asserts the whole path, in the browser, against a real ledger and a real record: seed a
// change as somebody else, click the row's own button, and read what the page says.

const handleFor = (record: string, home: string, words: string): string => {
  const read = zettel(["read", record, "--handles"], home);
  expect(read.status, read.stderr || read.stdout).toBe(0);
  const row = read.stdout.split("\n").find((line) => line.includes(words));
  if (row === undefined) throw new Error(`no block contains ${JSON.stringify(words)}:\n${read.stdout}`);
  return row.trim().split(/\s+/)[0]!;
};

// A surgical edit through the CLI's own door: `--old`/`--new` against a frozen reading, which is
// how a real collaborator's write arrives -- character-granular, not a whole-block replacement.
const rewrite = (record: string, home: string, agent: string, handle: string, old: string, now: string): void => {
  const json = zettel(["read", record, "--handles", "--json"], home);
  expect(json.status, json.stderr || json.stdout).toBe(0);
  const reading = JSON.parse(json.stdout.split("\n")[0]!).reading as string;
  const result = zettel(
    ["--agent", agent, "revise", "--reading", reading, "--old", old, "--new", now, record, handle],
    home,
  );
  expect(result.status, result.stderr || result.stdout).toBe(0);
};

test("a change somebody else made is shown in the record, and the editor comes back after", async ({ page }) => {
  const s = await startSession({ prefix: "change-walk-" });
  const rec = s.rec;

  // A heading, so the shelf row is findable by what it SHOWS (its title), and a paragraph for
  // somebody else to rewrite.
  expect(zettel(["append", rec, "# Ops notes"], s.home, { ZETTEL_AGENT: "alex" }).status).toBe(0);
  expect(zettel(["append", rec, "The relay restarts itself; the app does not."], s.home,
    { ZETTEL_AGENT: "alex" }).status).toBe(0);

  // ARRIVE FIRST, so this device has a baseline to measure against. Opening a record is what
  // records it as opened -- before 2026-09-23 it was not, and the row stayed "new" forever, which
  // meant a walk was never even offered.
  await page.goto(`${s.origin}/r/zoom/?as=${encodeURIComponent(s.seat)}`);
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await expect(page.locator("#editor")).toContainText("The relay restarts itself");

  // Somebody else rewrites a passage while this reader is looking elsewhere.
  const handle = handleFor(rec, s.home, "The relay restarts");
  rewrite(rec, s.home, "alex", handle, "the app does not", "the desktop app needs a nudge");

  await page.reload();
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await page.locator("#zoom-nav-toggle").click();

  const row = page.locator(".zoom-doc-entry", { has: page.locator('.zoom-doc-row:has-text("Ops notes")') });
  await row.locator(".zoom-doc-row").hover();
  const show = page.locator(".zoom-doc-show-changes");
  await expect(show).toBeVisible();
  await show.click();

  // THE DIFF IS IN THE RECORD, and the test of that is that BOTH VERSIONS are legible in place:
  // read the passage without its <ins> and you get the sentence as it stood; read it without its
  // <del> and you get the sentence as it stands. That invariant is what a reader is actually
  // getting, and it survives any later change to how the regions are grouped.
  // THE WALK IS ASYNC: it opens the ledger before it renders anything, so every assertion below
  // waits for the bubble first rather than racing the click.
  await expect(page.locator(".zoom-change-navigation")).toBeVisible();

  const versions = await page.evaluate(() => {
    const passage = [...document.querySelectorAll("#editor [data-z]")]
      .find((el) => el.textContent?.includes("relay restarts"))!;
    const without = (tag: string): string => {
      const copy = passage.cloneNode(true) as HTMLElement;
      copy.querySelectorAll(tag).forEach((node) => node.remove());
      return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
    };
    return { before: without("ins"), now: without("del") };
  });
  expect(versions.before).toBe("The relay restarts itself; the app does not.");
  expect(versions.now).toBe("The relay restarts itself; the desktop app needs a nudge.");

  // GROUPED INTO WORDS, NOT LETTERS. Before this was fixed the same edit rendered as <del>oe</del>
  // and <del>ot</del> -- the letters the two versions happen to share, struck one at a time --
  // because `revise` splices at the character and the surface painted each run as its own node.
  // "app" is NOT among them, and that is the second half of the rule: it survives in both
  // versions, so striking it would report a removal nobody made. Only a REPLACEMENT claims the
  // live word around it; a pure addition leaves it alone (the heading that gained " — relay"
  // rendered as "Ops [struck notes] notes — relay" until this was fixed).
  const struck = await page.locator("#editor del").allInnerTexts();
  expect(struck).toEqual(["does", "not."]);

  // WHO AND WHERE is what the line prints; what happened is on the page. The verb survives as the
  // accessible name, for a reader the strikethrough cannot reach.
  // WHO AND WHEN in the kicker, the place in the walk with the navigation. The claimed time is
  // the writer's own -- the CLI stamps one on every write -- so this asserts its SHAPE, not a
  // clock this test does not own.
  await expect(page.locator(".zoom-change-label")).toHaveText(/^alex · (just now|\d+[mhd] ago)$/);
  await expect(page.locator(".zoom-change-place")).toHaveText("1 of 1");
  await expect(page.locator(".zoom-change-label")).toHaveAttribute("aria-label", /alex rewrote this passage/);

  // ONE PASSAGE'S DIFF AT A TIME. Every unread write is rendered, but only the passage the walk is
  // ON shows its marks: elsewhere the record reads as it stands, so stepping feels like reading
  // one change rather than auditing a document.
  const shown = await page.evaluate(() => {
    const visible = (el: Element): boolean => getComputedStyle(el).display !== "none";
    const here = document.querySelector("#editor .zoom-change-here")!;
    const elsewhere = [...document.querySelectorAll("#editor [data-z]")].filter((el) => el !== here);
    return {
      here: [...here.querySelectorAll("del")].filter(visible).length,
      elsewhere: elsewhere.flatMap((el) => [...el.querySelectorAll("del")]).filter(visible).length,
    };
  });
  expect(shown.here).toBeGreaterThan(0);
  expect(shown.elsewhere).toBe(0);

  // AND THE EDITOR COMES BACK. The live host is parked while the walk runs; a walk that failed to
  // hand it back would leave the record unreadable and uneditable with no way out but a reload.
  await page.locator(".zoom-change-accept").click();
  await expect(page.locator(".zoom-change-navigation")).toHaveCount(0);
  await expect(page.locator("#editor")).toHaveAttribute("contenteditable", "true");
  await expect(page.locator("#editor del")).toHaveCount(0);
  await expect(page.locator("#editor")).toContainText("the desktop app needs a nudge");
  await expect(page.locator("#editor-parked")).toHaveCount(0);

  await s.stop();
});

// A WHOLE PASSAGE SOMEBODY REMOVED (owner's ruling, 2026-09-24: "lets render a removed block").
//
// Deleting a paragraph deletes its marker, and the marker is what separates one block from the
// next -- so with the marker skipped, its words flowed into the paragraph above and read as though
// they had always been part of it. A removed block now keeps its own boundary, the walk stops at
// it, and it is struck whole.
test("a passage somebody removed is shown as its own struck block", async ({ page }) => {
  const s = await startSession({ prefix: "change-walk-gone-" });
  const rec = s.rec;

  expect(zettel(["append", rec, "# Ops notes"], s.home, { ZETTEL_AGENT: "alex" }).status).toBe(0);
  expect(zettel(["append", rec, "The relay restarts itself."], s.home, { ZETTEL_AGENT: "alex" }).status).toBe(0);
  expect(zettel(["append", rec, "Escalation ladder: on-call, then the relay owner."], s.home,
    { ZETTEL_AGENT: "alex" }).status).toBe(0);

  await page.goto(`${s.origin}/r/zoom/?as=${encodeURIComponent(s.seat)}`);
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await expect(page.locator("#editor")).toContainText("Escalation ladder");

  const gone = handleFor(rec, s.home, "Escalation ladder");
  expect(zettel(["--agent", "alex", "remove", rec, gone], s.home).status).toBe(0);

  await page.reload();
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await page.locator("#zoom-nav-toggle").click();
  const row = page.locator(".zoom-doc-entry", { has: page.locator('.zoom-doc-row:has-text("Ops notes")') });
  await row.locator(".zoom-doc-row").hover();
  await page.locator(".zoom-doc-show-changes").click();
  await expect(page.locator(".zoom-change-navigation")).toBeVisible();

  // ITS OWN BLOCK, not swallowed by the paragraph above: the struck words sit in an element of
  // their own, and the paragraph before them still reads as itself.
  const shape = await page.evaluate(() => {
    const blocks = [...document.querySelectorAll("#editor [data-z]")];
    const struck = blocks.filter((b) => b.querySelector("del") !== null);
    return {
      struckBlocks: struck.length,
      struckText: struck.map((b) => b.textContent?.trim()),
      previous: blocks[blocks.indexOf(struck[0]!) - 1]?.textContent?.trim(),
    };
  });
  expect(shape.struckBlocks).toBe(1);
  expect(shape.struckText).toEqual(["Escalation ladder: on-call, then the relay owner."]);
  expect(shape.previous).toBe("The relay restarts itself.");

  // And the walk can reach it: it is the passage the line is speaking for -- and the line says
  // REMOVED, not "rewrote". A rewritten passage is still there to read; this one is not.
  await expect(page.locator("#editor .zoom-change-here")).toContainText("Escalation ladder");
  await expect(page.locator(".zoom-change-label")).toHaveAttribute("aria-label", /alex removed this passage/);

  await s.stop();
});

// A CHANGE INSIDE A LIST ITEM (owner, on screen, 2026-09-24: a list of additions read as ordinary
// text while the bubble pointed straight at it).
//
// The rule that shows one passage's diff at a time was written as a DESCENDANT selector -- marks
// hidden inside every `[data-z]` that is not the walked passage -- and a list item sits inside a
// list, which is a block too. The item the walk was standing on had its own marks hidden by its
// container. Shown by the more specific rule instead, the current passage wins wherever it nests.
test("a change inside a list item is shown when the walk is on that item", async ({ page }) => {
  const s = await startSession({ prefix: "change-walk-list-" });
  const rec = s.rec;

  expect(zettel(["append", rec, "# Ops notes"], s.home, { ZETTEL_AGENT: "alex" }).status).toBe(0);
  expect(zettel(["append", rec, "- Check the shelf paints\n- Check the relay log"], s.home,
    { ZETTEL_AGENT: "alex" }).status).toBe(0);

  await page.goto(`${s.origin}/r/zoom/?as=${encodeURIComponent(s.seat)}`);
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await expect(page.locator("#editor")).toContainText("Check the relay log");

  const item = handleFor(rec, s.home, "Check the shelf paints");
  // A REPLACEMENT, so the item holds both a removal and an addition: the two are hidden by
  // different means outside the walked passage (display for one, the underline for the other), and
  // a gate that watched only one of them would not have caught this.
  rewrite(rec, s.home, "alex", item, "the shelf paints", "the sidebar renders");

  await page.reload();
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await page.locator("#zoom-nav-toggle").click();
  const row = page.locator(".zoom-doc-entry", { has: page.locator('.zoom-doc-row:has-text("Ops notes")') });
  await row.locator(".zoom-doc-row").hover();
  await page.locator(".zoom-doc-show-changes").click();
  await expect(page.locator(".zoom-change-navigation")).toBeVisible();

  // The walked item is a <li> inside a <ul>: its own marks must be visible, container or no.
  const shown = await page.evaluate(() => {
    const here = document.querySelector("#editor .zoom-change-here")!;
    const marked = (el: Element): boolean => {
      const style = getComputedStyle(el);
      // A removal is hidden by `display`, an addition by dropping its underline: a gate that
      // watched only one of the two would pass while the other stayed invisible.
      return style.display !== "none"
        && (el.tagName === "DEL" || style.textDecorationLine.includes("underline"));
    };
    return {
      tag: here.tagName.toLowerCase(),
      nested: here.parentElement?.hasAttribute("data-z") ?? false,
      struck: [...here.querySelectorAll("del")].filter(marked).length,
      added: [...here.querySelectorAll("ins")].filter(marked).length,
    };
  });
  // A STOP MUST HAVE SOMETHING TO SHOW. Appending a list writes the list CONTAINER as well as its
  // items, and a container has no words of its own -- so it became a stop that marked nothing and
  // anchored the bubble to an empty element (owner, on screen, 2026-09-24: a bubble pointing at
  // nothing, "1 of 11").
  const stops = await page.locator(".zoom-change-place").textContent();
  expect(stops).toBe("1 of 1");

  expect(shown.tag).toBe("li");
  expect(shown.nested).toBe(true);
  expect(shown.struck).toBeGreaterThan(0);
  expect(shown.added).toBeGreaterThan(0);

  // AND IT IS IN THE FOREGROUND. Opacity is not inherited, it COMPOSITES: the item was set to 1
  // and still could not be brighter than the list around it, so the walked passage read at exactly
  // the weight of the dimmed page behind it. The number that matters is the PRODUCT up the
  // ancestor chain, which is what a reader actually sees.
  const presence = await page.evaluate(() => {
    const product = (from: Element | null): number => {
      let value = 1;
      for (let el = from; el !== null && el !== document.body; el = el.parentElement) {
        value *= Number.parseFloat(getComputedStyle(el).opacity || "1");
      }
      return value;
    };
    const here = document.querySelector("#editor .zoom-change-here")!;
    const other = [...document.querySelectorAll("#editor li[data-z]")].find((el) => el !== here)!;
    return { walked: product(here), neighbour: product(other) };
  });
  expect(presence.walked).toBeCloseTo(1, 2);
  expect(presence.neighbour).toBeLessThan(0.8);

  // A WALKED PASSAGE CAN BE A CONTAINER, and then its own children were the only thing on screen
  // that could not be read: the rule dimming every other block dimmed them too, inside the very
  // passage the walk was showing (owner, on screen, 2026-09-24).
  //
  // THE OPACITY IS ANIMATED, so the value read straight after a class change is the one the
  // transition STARTED from -- 0.4, every time, however the CSS is written. This waits for the
  // animations to finish before believing a number, which cost two wrong conclusions about a rule
  // that was correct all along.
  const inside = await page.evaluate(async () => {
    const product = (from: Element | null): number => {
      let value = 1;
      for (let el = from; el !== null && el !== document.body; el = el.parentElement) {
        value *= Number.parseFloat(getComputedStyle(el).opacity || "1");
      }
      return value;
    };
    const list = document.querySelector("#editor ul[data-z], #editor ol[data-z]");
    if (list === null) return null;
    // An item that is NOT the walked passage: the walked one is already full for its own reasons,
    // so measuring it would pass whether or not a container lifts its children.
    const other = [...list.querySelectorAll("li[data-z]")]
      .find((el) => !el.classList.contains("zoom-change-here"));
    if (other === undefined) return null;
    const was = document.querySelector("#editor .zoom-change-here");
    was?.classList.remove("zoom-change-here");
    list.classList.add("zoom-change-here");
    await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined)));
    const seen = product(other);
    list.classList.remove("zoom-change-here");
    was?.classList.add("zoom-change-here");
    return seen;
  });
  expect(inside).toBeCloseTo(1, 2);

  await s.stop();
});

// THE WALK HAS TO GO TO THE PASSAGE (owner, on screen, 2026-09-24: a bubble at the top of the
// window with nothing marked beside it -- its passage was above the fold).
//
// "Show changes" closes the shelf and starts the walk in the same breath, so the smooth scroll to
// the first passage runs WHILE the frame's margin is animating. The scroll lands against a layout
// that is still moving, and a reader who had scrolled away sees a bubble pointing at nothing.
test("the walk brings its first passage into view, even from the bottom of a long record", async ({ page }) => {
  const s = await startSession({ prefix: "change-walk-scroll-" });
  const rec = s.rec;

  expect(zettel(["append", rec, "# Ops notes"], s.home, { ZETTEL_AGENT: "alex" }).status).toBe(0);
  expect(zettel(["append", rec, "The relay restarts itself."], s.home, { ZETTEL_AGENT: "alex" }).status).toBe(0);
  // Enough paragraphs that the first one leaves the window.
  for (let i = 0; i < 25; i += 1) {
    expect(zettel(["append", rec, `Filler paragraph ${i} about the relay, the tunnel and the desktop app.`],
      s.home, { ZETTEL_AGENT: "alex" }).status).toBe(0);
  }

  await page.goto(`${s.origin}/r/zoom/?as=${encodeURIComponent(s.seat)}`);
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await expect(page.locator("#editor")).toContainText("Filler paragraph 24");

  const handle = handleFor(rec, s.home, "The relay restarts itself");
  rewrite(rec, s.home, "alex", handle, "restarts itself", "restarts itself in under a minute");

  await page.reload();
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  // THE READER IS SOMEWHERE ELSE when they ask: at the foot of the record, not the head.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.locator("#zoom-nav-toggle").click();
  const row = page.locator(".zoom-doc-entry", { has: page.locator('.zoom-doc-row:has-text("Ops notes")') });
  await row.locator(".zoom-doc-row").hover();
  await page.locator(".zoom-doc-show-changes").click();
  await expect(page.locator(".zoom-change-navigation")).toBeVisible();

  await expect(async () => {
    const seen = await page.evaluate(() => {
      const here = document.querySelector("#editor .zoom-change-here");
      if (here === null) return null;
      const rect = here.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, height: window.innerHeight };
    });
    expect(seen).not.toBeNull();
    expect(seen!.bottom).toBeGreaterThan(0);
    expect(seen!.top).toBeLessThan(seen!.height);
  }).toPass({ timeout: 4_000 });

  await s.stop();
});

// A STOP MUST HAVE SOMETHING TO SHOW (owner, on screen, 2026-09-24: a bubble pointing at nothing,
// "1 of 11"). Appending a list writes the list CONTAINER as well as its items, and a container has
// no words of its own -- so it became a stop of its own that marked nothing, anchored the bubble
// to an empty element, and inflated the count the reader is asked to walk.
test("a list arriving whole is one stop per item, never one for the list itself", async ({ page }) => {
  const s = await startSession({ prefix: "change-walk-container-" });
  const rec = s.rec;

  expect(zettel(["append", rec, "# Ops notes"], s.home, { ZETTEL_AGENT: "alex" }).status).toBe(0);

  await page.goto(`${s.origin}/r/zoom/?as=${encodeURIComponent(s.seat)}`);
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await expect(page.locator("#editor")).toContainText("Ops notes");

  expect(zettel(["append", rec, "- Check the tunnel\n- Check the relay log"], s.home,
    { ZETTEL_AGENT: "alex" }).status).toBe(0);

  await page.reload();
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await page.locator("#zoom-nav-toggle").click();
  const row = page.locator(".zoom-doc-entry", { has: page.locator('.zoom-doc-row:has-text("Ops notes")') });
  await row.locator(".zoom-doc-row").hover();
  await page.locator(".zoom-doc-show-changes").click();
  await expect(page.locator(".zoom-change-navigation")).toBeVisible();

  // Two items arrived, so there are two stops -- not three.
  await expect(page.locator(".zoom-change-place")).toHaveText("1 of 2");

  // AND A WHOLLY-ADDED PASSAGE STARTS WHERE ITS NEIGHBOURS DO. The gap that separates a removal
  // from its replacement was carried by every insertion, which indented any passage that began
  // with one (owner, on screen, 2026-09-24).
  //
  // MEASURED ON THE TEXT, not on the block: an inline margin moves the words INSIDE a passage and
  // leaves its box exactly where it was, so a gate that compared block edges could not see this at
  // all -- which is how it was written the first time.
  const edges = await page.evaluate(() => {
    const here = document.querySelector("#editor .zoom-change-here")!;
    const range = document.createRange();
    range.selectNodeContents(here);
    const style = getComputedStyle(here);
    return {
      text: range.getBoundingClientRect().left,
      content: here.getBoundingClientRect().left + Number.parseFloat(style.paddingInlineStart || "0"),
    };
  });
  expect(Math.abs(edges.text - edges.content)).toBeLessThan(1);
  // And the passage the walk is on has words in it.
  await expect(page.locator("#editor .zoom-change-here")).not.toBeEmpty();

  await s.stop();
});

// REVIEWING IS NOT ACCEPTING (owner's ruling, 2026-09-24). Walking marks nothing: a reader who
// steps through and leaves has not told the record anything, and the changes are still theirs to
// read. One deliberate act clears them -- and it clears the WHOLE walk, including the passages
// they chose not to visit.
test("leaving a walk keeps the changes; accepting one clears them", async ({ page }) => {
  const s = await startSession({ prefix: "change-walk-accept-" });
  const rec = s.rec;

  expect(zettel(["append", rec, "# Ops notes"], s.home, { ZETTEL_AGENT: "alex" }).status).toBe(0);
  expect(zettel(["append", rec, "The relay restarts itself."], s.home, { ZETTEL_AGENT: "alex" }).status).toBe(0);
  expect(zettel(["append", rec, "The tunnel is checked hourly."], s.home, { ZETTEL_AGENT: "alex" }).status).toBe(0);

  await page.goto(`${s.origin}/r/zoom/?as=${encodeURIComponent(s.seat)}`);
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await expect(page.locator("#editor")).toContainText("The tunnel is checked hourly");

  const first = handleFor(rec, s.home, "The relay restarts itself");
  rewrite(rec, s.home, "alex", first, "restarts itself", "restarts itself in under a minute");
  const second = handleFor(rec, s.home, "The tunnel is checked");
  rewrite(rec, s.home, "alex", second, "hourly", "every ten minutes");

  const openWalk = async (): Promise<void> => {
    await page.locator("#zoom-nav-toggle").click();
    const row = page.locator(".zoom-doc-entry", { has: page.locator('.zoom-doc-row:has-text("Ops notes")') });
    await row.locator(".zoom-doc-row").hover();
    await page.locator(".zoom-doc-show-changes").click();
    await expect(page.locator(".zoom-change-navigation")).toBeVisible();
  };

  await page.reload();
  await expect(page.locator("#boot-status")).toBeHidden({ timeout: 15_000 });
  await openWalk();
  await expect(page.locator(".zoom-change-place")).toHaveText("1 of 2");

  // Walk the first passage and LEAVE. Nothing is claimed.
  await page.locator(".zoom-change-next").click();
  await page.locator(".zoom-change-close").click();
  await expect(page.locator(".zoom-change-navigation")).toHaveCount(0);

  await openWalk();
  await expect(page.locator(".zoom-change-place")).toHaveText("1 of 2");

  // ACCEPT FROM THE FIRST PASSAGE: the second was never visited, and is cleared all the same.
  await page.locator(".zoom-change-accept").click();
  await expect(page.locator(".zoom-change-navigation")).toHaveCount(0);

  // The row has nothing left to say, so it offers no walk.
  await page.locator("#zoom-nav-toggle").click();
  const row = page.locator(".zoom-doc-entry", { has: page.locator('.zoom-doc-row:has-text("Ops notes")') });
  await row.locator(".zoom-doc-row").hover();
  await expect(page.locator(".zoom-doc-show-changes")).toBeHidden();

  await s.stop();
});
