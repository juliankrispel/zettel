import { test, expect, type Page } from "@playwright/test";

test("kitchen sink: the starting document shows, edits cross over, and an offline side catches up", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");

  const a = page.locator("#a .editor"), b = page.locator("#b .editor");
  for (const sel of ["table", "aside.callout[data-tone=warn]", "mark", "strong", "figure", "details", "li[data-z-checked=true]"]) await expect(a.locator(sel)).toHaveCount(1);
  await expect(page.locator("#sync")).toHaveText("in sync");

  await a.locator("p", { hasText: "The end." }).click();
  await page.keyboard.type(" From A.");
  await expect(b.locator("p", { hasText: "The end. From A." })).toHaveCount(1);

  await page.locator("#b .online").uncheck();
  await a.locator("p", { hasText: "The end." }).click();
  await page.keyboard.type(" Again A.");
  await b.locator("blockquote").click();
  await page.keyboard.type(" B offline.");
  await expect(page.locator("#sync")).toHaveText("differs");
  await page.locator("#b .online").check();
  await expect(page.locator("#sync")).toHaveText("in sync");
  await expect(a.locator("blockquote")).toContainText("B offline.");
  await expect(b.locator("p", { hasText: "Again A." })).toHaveCount(1);

  expect(errors).toEqual([]);
});

test("ArrowLeft at the start of the paragraph after a figure goes to the end of the figure's caption", async ({ page }) => {
  await page.goto("/");
  const a = page.locator("#a .editor");
  await a.locator("p", { hasText: "The end." }).click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("!");
  await expect(a.locator("figcaption")).toHaveText("A figure and its caption!");
  await expect(a.locator("p", { hasText: "The end." })).toHaveText("The end.");
});

// Backspace at the start of the paragraph after a figure selects the figure, and typing replaces
// it (Julian 2026-12-21, 'WebKit figure Backspace'). Measured on main: WebKit's target range
// starts inside the caption, the editor selected nothing, and typing went before "The end.".
test("Backspace at the start of the paragraph after a figure selects it; typing replaces the figure", async ({ page }) => {
  await page.goto("/");
  const a = page.locator("#a .editor"), b = page.locator("#b .editor");
  await a.getByText("The end.", { exact: true }).click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("X");
  await expect(b.locator("figure")).toHaveCount(0);
  await expect(b.getByText("X", { exact: true })).toHaveCount(1);
  await expect(b.getByText("The end.", { exact: true })).toHaveCount(1);
  await expect(page.locator("#sync")).toHaveText("in sync");
});

// A double-click past a line's text puts the caret at the line's end (Julian 2026-12-21, 'Caret at
// the line's end'). Measured on main: Chromium and WebKit select only the line break, from the end
// of the quote's text to the start of the code block, and typing pulled the code into the quote;
// past a cell's or the caption's text WebKit selects out of the slot, into the next cell (the
// letter was lost) or to the start of "The end." (the letter landed there); past the closed
// details block's summary WebKit selects across the hidden body, and typing deleted it and the
// callout's title (Julian 2026-12-21, 'WebKit details data loss'). (Playwright's double-click in
// Firefox is two single clicks, so Firefox's cases show only that.)
for (const [past, kept] of [
  ["A quotation, set apart.", 'const editor = createCalloutEditor({ peer: "a" });'],
  ["A table", "of two columns"],
  ["A figure and its caption", "The end."],
  ["A details block", "Hidden until opened."],
] as const) {
  test(`a double-click past the text of '${past}', then typing, types at its end and keeps '${kept}'`, async ({ page }) => {
    await page.goto("/");
    const a = page.locator("#a .editor"), b = page.locator("#b .editor");
    const line = a.getByText(past, { exact: true });
    await line.scrollIntoViewIfNeeded();
    const end = await line.evaluate((el) => {
      const r = document.createRange();
      r.selectNodeContents(el);
      const box = r.getBoundingClientRect();
      return { x: box.right + 20, y: box.top + box.height / 2 };
    });
    await page.mouse.dblclick(end.x, end.y);
    await page.keyboard.type("X");
    await expect(b.getByText(`${past}X`, { exact: true })).toHaveCount(1);
    await expect(b.getByText(kept, { exact: true })).toHaveCount(1);
    await expect(page.locator("#sync")).toHaveText("in sync");
  });
}

// Enter at the start of a heading's text keeps the heading and puts an empty line before it
// (Julian 2026-12-21, 'Enter at a heading's start'). Measured on main in every engine: an empty
// heading was left above and the heading's text became a paragraph.
test("Enter at the start of a heading, then typing, keeps the heading and types into it", async ({ page }) => {
  await page.goto("/");
  const b = page.locator("#b .editor");
  await page.locator("#a .editor h2").getByText("Marks", { exact: true }).click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
  await page.keyboard.press("Enter");
  await page.keyboard.type("X");
  await expect(b.locator("h2")).toHaveText(["XMarks"]);
  await expect(page.locator("#sync")).toHaveText("in sync");
});

// Then Backspace takes the empty line away again and leaves the heading as it was (Julian
// 2026-12-21, 'Fix Backspace first'): joined, the heading had become a paragraph.
test("Enter then Backspace at the start of a heading, then typing, gives the heading back", async ({ page }) => {
  await page.goto("/");
  const b = page.locator("#b .editor");
  await page.locator("#a .editor h2").getByText("Marks", { exact: true }).click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("X");
  await expect(b.locator("h2")).toHaveText(["XMarks"]);
  await expect(b.locator("p").getByText("XMarks", { exact: true })).toHaveCount(0);
  await expect(page.locator("#sync")).toHaveText("in sync");
});

// Delete at the end of the last bullet pulls the numbered list's first item onto its line (Julian
// 2026-12-22, 'Fix bug B'): it changed nothing.
test("Delete at the end of the last bullet, then typing, pulls 'First' onto its line", async ({ page }) => {
  await page.goto("/");
  const b = page.locator("#b .editor");
  await page.locator("#a .editor").getByText("Another bullet", { exact: true }).click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
  await page.keyboard.press("Delete");
  await page.keyboard.type("X");
  await expect(b.getByText("Another bulletXFirst", { exact: true })).toHaveCount(1);
  await expect(b.locator("ol > li")).toHaveText(["Second"]);
  await expect(page.locator("#sync")).toHaveText("in sync");
});

// Delete at the end of the code block leaves the details after it whole (Julian 2026-12-22,
// 'Refuse both keys'): joined, its summary went onto the code line and its hidden body came out.
test("Delete at the end of the code block, then typing, leaves the details after it whole", async ({ page }) => {
  await page.goto("/");
  const b = page.locator("#b .editor");
  await page.locator("#a .editor pre").click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
  await page.keyboard.press("Delete");
  await page.keyboard.type("X");
  await expect(b.locator("pre")).toHaveText(['const editor = createCalloutEditor({ peer: "a" });X']);
  await expect(b.locator("details")).toHaveCount(1);
  await expect(b.locator("details p")).toHaveText(["Hidden until opened."]);
  await expect(page.locator("#sync")).toHaveText("in sync");
});

// After Shift+Down onto the callout's line, Chromium's and WebKit's target range ends inside the
// callout's tone button, which read as the end of the callout's text: typing deleted "Careful"
// (2026-12-22, hunt 3). A point in a view's own nodes reads as the gap they sit in. Firefox's own
// Shift+Down selects through "Careful", so there the line goes because it was selected. The callout
// itself stayed gone, its paragraph loose, until a block made again stayed around what it holds
// (Julian 2026-12-23, 'Keep the callout'). Shift+Down from a details is now the kit's in every
// engine and selects through "Careful" at the column, as Firefox's did, so typing replaces that line
// (Julian 2026-12-26, 'Kit takes the keys', 'Measure, then pin new text').
const openedToCallout = async (page: import("@playwright/test").Page) => {
  await page.goto("/");
  await page.locator("#a .editor [data-z-details-toggle]").click();
  await page.locator("#a .editor").getByText("Hidden until opened.", { exact: true }).click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
};
test("Shift+Down from the end of a details' body onto the callout, then typing, replaces the callout's first line and keeps the callout around its paragraph", async ({ page }) => {
  await openedToCallout(page);
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.type("X");
  const b = page.locator("#b .editor");
  await expect(b.getByText("Hidden until opened.X", { exact: true })).toHaveCount(1);
  await expect(b.locator("aside p")).toHaveText("A callout with a paragraph inside it.");
  await expect(b.getByText("A callout with a paragraph inside it.", { exact: true })).toHaveCount(1);
  await expect(page.locator("#sync")).toHaveText("in sync");
});
test("typing over a range that ends in the callout's tone button keeps the callout around its paragraph and its text", async ({ page }) => {
  await openedToCallout(page);
  await page.evaluate(() => {
    const t = [...document.querySelectorAll("#a .editor details p")].at(-1)!.firstChild as Text;
    window.getSelection()!.setBaseAndExtent(t, t.length, document.querySelector("#a .editor aside button")!, 0);
  });
  await page.keyboard.type("X");
  const b = page.locator("#b .editor");
  await expect(b.getByText("Hidden until opened.XCareful", { exact: true })).toHaveCount(1);
  await expect(b.locator("aside p")).toHaveText("A callout with a paragraph inside it.");
  await expect(page.locator("#sync")).toHaveText("in sync");
});

// Backspace and word deletes at a details' seam change nothing (2026-12-22, hunt 3; Backspace: Julian
// 2026-12-22, 'Refuse both keys'; its e2e written 2026-12-23). Alt+Backspace at the summary's start and
// Alt+Delete before the details dissolved it in every engine, and Chromium's Alt+Delete took the
// hidden body and the callout with it. Chromium crosses the seam on Alt+Backspace only from a caret
// on the summary itself, before its text, where Home puts it.
const seamCases = [
  ["with the caret on a details' summary, before its text", "Alt+Backspace", "summary"],
  ["at the start of a details' summary text", "Alt+Backspace", "summary text"],
  ["at the start of a details' summary text", "Backspace", "summary text"],
  ["at the end of the line before a details", "Alt+Delete", "pre text"],
] as const;
for (const [where, keys, point] of seamCases) {
  test(`${keys} ${where} changes nothing`, async ({ page, browserName }) => {
    await page.goto("/");
    const a = page.locator("#a .editor");
    await a.locator("pre").click();
    await page.evaluate((point) => {
      const host = document.querySelector(`#a .editor ${point === "pre text" ? "pre" : "summary"}`)!;
      if (point === "summary") return window.getSelection()!.setBaseAndExtent(host, 0, host, 0);
      const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      const texts: Text[] = [];
      for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) texts.push(n as Text);
      const t = texts.at(-1)!;
      const at = point === "pre text" ? t.length : 0;
      window.getSelection()!.setBaseAndExtent(t, at, t, at);
    }, point);
    await page.keyboard.press(keys);
    await page.keyboard.type("X");
    const b = page.locator("#b .editor");
    await expect(b.locator("details summary")).toHaveText(keys !== "Alt+Delete" ? "XA details block" : "A details block");
    await expect(b.locator("details p")).toHaveText("Hidden until opened.");
    await expect(b.locator("pre")).toHaveText(`const editor = createCalloutEditor({ peer: "a" });${keys === "Alt+Delete" ? "X" : ""}`);
  });
}

// Delete in an empty line just before a details removes the line and typing lands in the summary
// (Julian 2026-12-23, 'Remove the empty line'); since 'Refuse both keys' it did nothing.
test("Delete in an empty line before a details removes the line", async ({ page }) => {
  await page.goto("/");
  const a = page.locator("#a .editor");
  await a.locator("pre").click();
  await page.evaluate(() => {
    const pre = document.querySelector("#a .editor pre")!;
    const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
    let t: Text | null = null;
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) t = n as Text;
    window.getSelection()!.setBaseAndExtent(t!, t!.length, t!, t!.length);
  });
  // Enter twice at the code block's end leaves it: an empty line before the details.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  const between = () => a.evaluate((el) => { const s = el.querySelector("pre")!.nextElementSibling!; return s.tagName === "P" ? `P ${JSON.stringify(s.textContent)}` : s.tagName; });
  await expect.poll(between).toBe('P ""');
  await page.keyboard.press("Delete");
  await page.keyboard.type("X");
  const b = page.locator("#b .editor");
  await expect(b.locator("details summary")).toHaveText("XA details block");
  await expect(b.locator("details p")).toHaveText("Hidden until opened.");
  await expect(b.locator("pre")).toHaveText('const editor = createCalloutEditor({ peer: "a" });');
  await expect.poll(between).toBe("DETAILS");
});

// Typing over a summary's text keeps the letters in the summary. In WebKit the emptied summary's
// caret sat before its toggle, which WebKit takes no caret before, and the first letter landed at the
// end of the code block above, also after a refused Backspace (hunt 3, item I; Julian 2026-12-23,
// 'Wrong-block typing first').
for (const refused of [false, true]) {
  test(`typing over a summary's text lands in the summary${refused ? ", after a refused Backspace too" : ""}`, async ({ page }) => {
    await page.goto("/");
    await page.locator("#a .editor pre").click();
    await page.evaluate(() => {
      const t = document.createTreeWalker(document.querySelector("#a .editor details summary")!, NodeFilter.SHOW_TEXT).nextNode() as Text;
      window.getSelection()!.setBaseAndExtent(t, 0, t, t.length);
    });
    await page.keyboard.press("Backspace");
    if (refused) await page.keyboard.press("Backspace");
    await page.keyboard.type("New");
    const b = page.locator("#b .editor");
    await expect(b.locator("details summary")).toHaveText("New");
    await expect(b.locator("pre")).toHaveText('const editor = createCalloutEditor({ peer: "a" });');
  });
}

// ArrowLeft from the start of a summary's text left Chromium's caret on the summary, after the toggle
// then drawn before the text, and the next letter landed at the summary's END (hunt 3; Julian
// 2026-12-23, 'Fix the Chromium caret placement next'). With the toggle after the text (Julian
// 2026-12-25), every engine moves the caret to the end of the code block above.
test("a letter typed after ArrowLeft at a summary's start lands at the end of the line above", async ({ page }) => {
  await page.goto("/");
  await page.locator("#a .editor details summary").getByText("A details block").click();
  await page.evaluate(() => {
    const t = document.createTreeWalker(document.querySelector("#a .editor details summary")!, NodeFilter.SHOW_TEXT).nextNode() as Text;
    window.getSelection()!.setBaseAndExtent(t, 0, t, 0);
  });
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("XY");
  await expect.poll(() => page.evaluate(() => document.querySelector("#b .editor")!.textContent!.includes("XY"))).toBe(true);
  await expect(page.locator("#b .editor details summary")).toHaveText("A details block");
  await expect(page.locator("#b .editor pre")).toHaveText('const editor = createCalloutEditor({ peer: "a" });XY');
});

// Firefox's ArrowUp from the open body's first line passed over the summary into the code block
// above while the toggle was drawn before the summary's text (Julian 2026-12-25, 'Toggle after the
// text'). The letters type at the summary's start.
test("ArrowUp from the open body's first line types at the summary's start", async ({ page }) => {
  await page.goto("/");
  const a = page.locator("#a .editor");
  await a.locator("[data-z-details-toggle]").click();
  await page.evaluate(() => {
    const t = document.createTreeWalker(document.querySelector("#a .editor details p")!, NodeFilter.SHOW_TEXT).nextNode() as Text;
    window.getSelection()!.collapse(t, 0);
  });
  await page.keyboard.press("ArrowUp");
  await page.keyboard.type("XY");
  await expect(page.locator("#b .editor details summary")).toHaveText("XYA details block");
});

// WebKit's Cmd+Left from inside the summary moved the caret into the code block above while the
// toggle was drawn before the text (hunt 3, item I; Julian 2026-12-25, 'Toggle after the text').
test("Meta+ArrowLeft inside the summary types at the summary's start", async ({ page }) => {
  await page.goto("/");
  await page.locator("#a .editor pre").click();
  await page.evaluate(() => {
    const t = document.createTreeWalker(document.querySelector("#a .editor details summary")!, NodeFilter.SHOW_TEXT).nextNode() as Text;
    window.getSelection()!.collapse(t, 5);
  });
  await page.keyboard.press("Meta+ArrowLeft");
  await page.keyboard.type("XY");
  await expect(page.locator("#b .editor details summary")).toHaveText("XYA details block");
});

// One ArrowRight from the summary's end reaches the body's first line, and one ArrowLeft from that
// line's start comes back. Chromium stopped before and after the toggle drawn after the text (Julian
// 2026-12-25, 'Kit binds the two arrows'); a closed details opens (Julian, 'Bind it, open or closed').
for (const [name, opened, keys, expected] of [
  ["ArrowRight once at the open summary's end", true, "ArrowRight", ["A details block", "XYHidden until opened."]],
  ["ArrowRight once at the closed summary's end", false, "ArrowRight", ["A details block", "XYHidden until opened."]],
  // Twice: the second press steps into the text, where Chromium's stops after the toggle stayed at its end.
  ["ArrowLeft twice at the open body's start", true, "ArrowLeft", ["A details blocXYk", "Hidden until opened."]],
] as const) {
  test(`${name}, then typing, types where the caret went`, async ({ page }) => {
    await page.goto("/");
    const a = page.locator("#a .editor");
    await a.locator("pre").click();
    if (opened) await a.locator("[data-z-details-toggle]").click();
    await page.evaluate((left) => {
      const t = document.createTreeWalker(document.querySelector(left ? "#a .editor details p" : "#a .editor details summary")!, NodeFilter.SHOW_TEXT).nextNode() as Text;
      window.getSelection()!.collapse(t, left ? 0 : t.length);
    }, keys === "ArrowLeft");
    await page.keyboard.press(keys);
    if (keys === "ArrowLeft") await page.keyboard.press(keys);
    await page.keyboard.type("XY");
    const b = page.locator("#b .editor details");
    await expect(b.locator("summary")).toHaveText(expected[0]);
    await expect(b.locator("p").first()).toHaveText(expected[1]);
    if (!opened) await expect(a.locator("details")).toHaveJSProperty("open", true);
  });
}

// With Shift, one press across the toggle selects the seam between the summary and the body's first
// line, so typing replaces it: Chromium's first Shift+ArrowRight selected nothing (Julian 2026-12-25,
// 'Bind Shift only'). A second press goes on into the text past the seam.
const seam = "A details blockXYHidden until opened.";
for (const [name, opened, keys, presses, expected] of [
  ["Shift+ArrowRight once at the open summary's end", true, "Shift+ArrowRight", 1, seam],
  ["Shift+ArrowRight once at the closed summary's end", false, "Shift+ArrowRight", 1, seam],
  ["Shift+ArrowLeft once at the open body's start", true, "Shift+ArrowLeft", 1, seam],
  ["Shift+ArrowRight twice at the open summary's end", true, "Shift+ArrowRight", 2, "A details blockXYidden until opened."],
  ["Shift+ArrowLeft twice at the open body's start", true, "Shift+ArrowLeft", 2, "A details blocXYHidden until opened."],
] as const) {
  test(`${name}, then typing, replaces what it selected`, async ({ page }) => {
    await page.goto("/");
    const a = page.locator("#a .editor");
    await a.locator("pre").click();
    if (opened) await a.locator("[data-z-details-toggle]").click();
    await page.evaluate((left) => {
      const t = document.createTreeWalker(document.querySelector(left ? "#a .editor details p" : "#a .editor details summary")!, NodeFilter.SHOW_TEXT).nextNode() as Text;
      window.getSelection()!.collapse(t, left ? 0 : t.length);
    }, keys === "Shift+ArrowLeft");
    for (let i = 0; i < presses; i++) await page.keyboard.press(keys);
    await page.keyboard.type("XY");
    await expect(page.locator("#b .editor details summary")).toHaveText(expected);
  });
}

// A Shift selection from the code block above over the summary into the body: Chromium threw its
// focus back beside the anchor; the mirror, from the callout below to the summary's start, steps on
// into the code block (measured 2026-12-25; Julian, 'Kit steps the focus too').
for (const [name, keys, from, to, expected] of [
  ["Shift+ArrowRight from the code block over the open summary", "Shift+ArrowRight", ["pre", 2], ["details p", 0], "coXYidden until opened."],
  ["Shift+ArrowLeft from the callout to the open summary's start", "Shift+ArrowLeft", ["aside p", 2], ["details summary", 0], 'peer: "a" });XYcallout with a paragraph inside it.'],
] as const) {
  test(`${name}, then typing, replaces the selection to one character past the seam`, async ({ page }) => {
    await page.goto("/");
    const a = page.locator("#a .editor");
    await a.locator("pre").click();
    await a.locator("[data-z-details-toggle]").click();
    await page.evaluate(([from, to]) => {
      const first = (sel: string) => document.createTreeWalker(document.querySelector(`#a .editor ${sel}`)!, NodeFilter.SHOW_TEXT).nextNode() as Text;
      window.getSelection()!.setBaseAndExtent(first(from[0]), from[1], first(to[0]), to[1]);
    }, [from, to] as const);
    await page.keyboard.press(keys);
    await page.keyboard.type("XY");
    await expect(page.locator("#b .editor pre")).toContainText(expected);
  });
}

// Shift+Down and Shift+Up over a details whose body has a second line, typed by real keys. Chromium
// left the focus in place once the selection crossed the summary or the details' edge, on a bare
// page too, and Firefox passed over the body; the kit takes the keys there, so each press goes a
// line, either way (Julian 2026-12-26, 'Kit takes the keys'). The column differs by a character
// between engines. A plain arrow after makes a caret a line below the selection's end or above its
// start, where Chromium left a selection (Julian, 'Fix it in this branch', 'Start up, end down').
// The steps stop on an empty line, walk on from a table's cells and a figure's caption, and on the
// last line go to its end: Chromium's threw the focus back from there.
const shiftOverDetails = async (page: Page, sel: string, offset: number): Promise<void> => {
  await page.goto("/");
  const a = page.locator("#a .editor");
  await a.locator("pre").click();
  await a.locator("[data-z-details-toggle]").click();
  await a.locator("details p").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Second line");
  await page.evaluate(([sel, offset]) => {
    const t = document.createTreeWalker(document.querySelector(`#a .editor ${sel}`)!, NodeFilter.SHOW_TEXT).nextNode() as Text;
    window.getSelection()!.collapse(t, offset);
  }, [sel, offset] as const);
};
const focusText = (page: Page) => page.evaluate(() => { const s = window.getSelection()!; return `${(s.focusNode!.textContent ?? "").slice(0, 6)}@${s.focusOffset}${s.isCollapsed ? " caret" : ""}`; });
for (const [name, from, keys, ends] of [
  ["Shift+ArrowDown x5 from the code block", ["pre", 10], ["Down", "Down", "Down", "Down", "Down"], { chromium: "A call@12", firefox: "A call@12", webkit: "A call@12" }],
  ["Shift+ArrowDown x3 from the body's first line", ["details p", 3], ["Down", "Down", "Down"], { chromium: "A call@3", firefox: "A call@2", webkit: "A call@2" }],
  ["Shift+ArrowUp x4 from the callout's paragraph", ["aside p", 3], ["Up", "Up", "Up", "Up"], { chromium: "A deta@1", firefox: "A deta@1", webkit: "A deta@0" }],
  ["Shift+ArrowDown x4 then Shift+ArrowUp x2 from the code block", ["pre", 10], ["Down", "Down", "Down", "Down", "Up", "Up"], { chromium: "Hidden@12", firefox: "Hidden@12", webkit: "Hidden@12" }],
  ["Shift+ArrowUp x4 then Shift+ArrowDown x2 from the callout's paragraph", ["aside p", 3], ["Up", "Up", "Up", "Up", "Down", "Down"], { chromium: "Second@3", firefox: "Second@3", webkit: "Second@3" }],
  ["Shift+ArrowDown x10 from the body's first line, over the callout, the table and the figure to the last line's end", ["details p", 3], ["Down", "Down", "Down", "Down", "Down", "Down", "Down", "Down", "Down", "Down"], { chromium: "The en@8", firefox: "The en@8", webkit: "The en@8" }],
  ["Shift+ArrowDown x10 then Shift+ArrowUp x5 from the body's first line, back over the figure and the table", ["details p", 3], ["Down", "Down", "Down", "Down", "Down", "Down", "Down", "Down", "Down", "Down", "Up", "Up", "Up", "Up", "Up"], { chromium: "Carefu@6", firefox: "Carefu@6", webkit: "Carefu@6" }],
] as const) {
  test(`${name} moves the focus a line per press over a details`, async ({ page, browserName }) => {
    await shiftOverDetails(page, from[0], from[1]);
    for (const k of keys) await page.keyboard.press(`Shift+Arrow${k}`);
    expect(await focusText(page)).toBe(ends[browserName as keyof typeof ends]);
  });
}
test("typing after Shift+ArrowDown x3 from the code block replaces the code block's end, the details and the callout's first line", async ({ page }) => {
  await shiftOverDetails(page, "pre", 10);
  for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.type("XY");
  await expect(page.locator("#b .editor pre")).toHaveText("const editXY");
  await expect(page.locator("#b .editor details")).toHaveCount(0);
});
test("a plain ArrowDown after Shift+ArrowDown x3 over a details puts a caret a line past the focus", async ({ page }) => {
  await shiftOverDetails(page, "pre", 10);
  for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("ArrowDown");
  expect(await focusText(page)).toBe("Carefu@7 caret");
});
test("a plain ArrowUp after Shift+ArrowDown x3 over a details puts a caret a line above the selection's start", async ({ page }) => {
  await shiftOverDetails(page, "pre", 10);
  for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("ArrowUp");
  expect(await focusText(page)).toBe("A quot@11 caret");
});
// An empty line in the body, made by Enter at the end of its second line, is a line of its own.
test("Shift+ArrowDown from the code block stops on an empty line in a details' body", async ({ page }) => {
  await shiftOverDetails(page, "details p:last-of-type", 11);
  await page.keyboard.press("Enter");
  await page.evaluate(() => {
    const t = document.createTreeWalker(document.querySelector("#a .editor pre")!, NodeFilter.SHOW_TEXT).nextNode() as Text;
    window.getSelection()!.collapse(t, 10);
  });
  const out: string[] = [];
  for (let i = 0; i < 5; i++) { await page.keyboard.press("Shift+ArrowDown"); out.push(await focusText(page)); }
  expect(out).toEqual(["A deta@9", "Hidden@12", "Second@11", "@0", "Carefu@7"]);
});
// At a short column the lookup on the summary's line lands on its toggle, drawn left of its text:
// the kit goes to the text's start, where Chromium took a second press (measured 2026-12-26).
test("Shift+ArrowUp x8 at a short column from the last line, the anchor in the body, crosses the summary in one press", async ({ page }) => {
  await page.goto("/");
  const a = page.locator("#a .editor");
  await a.locator("[data-z-details-toggle]").click();
  await a.getByText("Hidden until opened.", { exact: true }).click();
  await page.evaluate(() => {
    const w = document.createTreeWalker(document.querySelector("#a .editor")!, NodeFilter.SHOW_TEXT);
    let hidden: Node | null = null, end: Node | null = null;
    for (let n = w.nextNode(); n; n = w.nextNode()) { if (n.textContent === "Hidden until opened.") hidden = n; if (n.textContent === "The end.") end = n; }
    window.getSelection()!.setBaseAndExtent(hidden!, 3, end!, 3);
  });
  const out: string[] = [];
  for (let i = 0; i < 8; i++) { await page.keyboard.press("Shift+ArrowUp"); out.push(await focusText(page)); }
  expect(out).toEqual(["A figu@3", "and tw@2", "A tabl@2", "A call@1", "Carefu@1", "Hidden@2", "A deta@0", "const @2"]);
});
// Chromium's Shift+ArrowRight from the code block's end leaves the focus on the summary element
// itself, a point that measures nothing; the kit measures the text beside it (measured 2026-12-26).
test("Shift+ArrowDown x2 after Shift+ArrowRight from the code block's end goes a line per press", async ({ page }) => {
  await page.goto("/");
  const a = page.locator("#a .editor");
  await a.locator("[data-z-details-toggle]").click();
  await a.getByText("Hidden until opened.", { exact: true }).click();
  await page.evaluate(() => {
    const t = document.createTreeWalker(document.querySelector("#a .editor pre")!, NodeFilter.SHOW_TEXT).nextNode() as Text;
    window.getSelection()!.collapse(t, t.length);
  });
  await page.keyboard.press("Shift+ArrowRight");
  const out: string[] = [];
  for (let i = 0; i < 2; i++) { await page.keyboard.press("Shift+ArrowDown"); out.push(await focusText(page)); }
  expect(out).toEqual(["Hidden@3", "Carefu@2"]);
});
// From the code block's end Chromium's Shift+ArrowRight sat on the summary's start for four presses;
// the kit steps the focus on into the summary and back (Julian 2026-12-26, 'Kit steps it too').
test("Shift+ArrowRight x4 then Shift+ArrowLeft x4 from the code block's end step the focus a character into the summary and back", async ({ page }) => {
  await page.goto("/");
  const a = page.locator("#a .editor");
  await a.locator("[data-z-details-toggle]").click();
  await a.getByText("Hidden until opened.", { exact: true }).click();
  await page.evaluate(() => {
    const t = document.createTreeWalker(document.querySelector("#a .editor pre")!, NodeFilter.SHOW_TEXT).nextNode() as Text;
    window.getSelection()!.collapse(t, t.length);
  });
  const out: string[] = [];
  for (const k of ["Shift+ArrowRight", "Shift+ArrowRight", "Shift+ArrowRight", "Shift+ArrowRight", "Shift+ArrowLeft", "Shift+ArrowLeft", "Shift+ArrowLeft", "Shift+ArrowLeft"]) { await page.keyboard.press(k); out.push(await focusText(page)); }
  expect(out).toEqual(["A deta@0", "A deta@1", "A deta@2", "A deta@3", "A deta@2", "A deta@1", "A deta@0", "const @50 caret"]);
});
// Shift+Alt+ArrowRight and Shift+Alt+ArrowLeft, macOS's word keys, over the summary go a word per
// press by one rule in every engine, WebKit's own: Chromium's jumped past the details onto the
// callout's label and back from the body stuck on the summary (Julian 2026-12-26, 'Chromium word
// keys'); Firefox's own also stopped at a line's end and at more of the code's punctuation (Julian,
// 'Kit's, as WebKit').
for (const [name, sel, offset, keys, expected] of [
  ["Shift+Alt+ArrowRight x6 from the code block's end", "pre", "end", "Shift+Alt+ArrowRight", ["A deta@1", "A deta@9", "A deta@15", "Hidden@6", "Hidden@12", "Hidden@19"]],
  ["Shift+Alt+ArrowLeft x6 from the body's second character", "details p", 1, "Shift+Alt+ArrowLeft", ["Hidden@0", "A deta@10", "A deta@2", "A deta@0", "const @44", "const @37"]],
] as const) {
  test(`${name} goes a word per press over the summary`, async ({ page }) => {
    await page.goto("/");
    const a = page.locator("#a .editor");
    await a.locator("[data-z-details-toggle]").click();
    await a.getByText("Hidden until opened.", { exact: true }).click();
    await page.evaluate(([sel, offset]) => {
      const t = document.createTreeWalker(document.querySelector(`#a .editor ${sel}`)!, NodeFilter.SHOW_TEXT).nextNode() as Text;
      window.getSelection()!.collapse(t, offset === "end" ? t.length : offset);
    }, [sel, offset] as const);
    const out: string[] = [];
    for (let i = 0; i < expected.length; i++) { await page.keyboard.press(keys); out.push(await focusText(page)); }
    expect(out).toEqual(expected);
  });
}
// A Shift+click in another part of the details than the selection's anchor or focus, its summary,
// its body or outside it, extends the selection to the point pressed in every engine, and the anchor
// stays: Chromium's moved nothing, stopped at an edge, or collapsed on the block after or, back in
// the anchor's block, on the point; WebKit's moved the anchor to the end farther from the press
// (Julian 2026-12-26/27, 'Only across details parts', 'Keep the anchor').
for (const [name, sel, [from, to], clicks, expected] of [
  ["from the code block onto the body", "pre", [10, 10], [["body", "left"]], ["const @10 -> Hidden@5"]],
  ["from the body onto the summary", "details p", [3, 3], [["summary", "left"]], ["Hidden@3 -> A deta@2"]],
  ["from the summary onto the body", "summary", [3, 3], [["body", "left"]], ["A deta@3 -> Hidden@5"]],
  ["from the body onto the code block", "details p", [3, 3], [["code", "left"]], ["Hidden@3 -> const @3"]],
  ["from the callout onto the summary", "aside p", [3, 3], [["summary", "left"]], ["A call@3 -> A deta@2"]],
  ["from the code block past the summary's text", "pre", [10, 10], [["summary", "right"]], ["const @10 -> A deta@15"]],
  ["from a backward range in the code block onto the body", "pre", [10, 5], [["body", "left"]], ["const @10 -> Hidden@5"]],
  ["from the body onto a table cell", "details p", [3, 3], [["cell", "left"]], ["Hidden@3 -> A tabl@4"]],
  ["from the code block onto the body, then back in the code block", "pre", [10, 10], [["body", "left"], ["code", "left"]], ["const @10 -> Hidden@5", "const @10 -> const @3"]],
] as const) {
  test(`a Shift+click ${name} extends the selection to the point pressed`, async ({ page }) => {
    await page.goto("/");
    const a = page.locator("#a .editor");
    await a.locator("[data-z-details-toggle]").click();
    await a.getByText("Hidden until opened.", { exact: true }).click();
    await page.evaluate(([sel, from, to]) => {
      const t = document.createTreeWalker(document.querySelector(`#a .editor ${sel}`)!, NodeFilter.SHOW_TEXT).nextNode() as Text;
      window.getSelection()!.setBaseAndExtent(t, from, t, to);
    }, [sel, from, to] as const);
    const out: string[] = [];
    for (const [onto, side] of clicks) {
      const target = { body: a.getByText("Hidden until opened.", { exact: true }), summary: a.locator("summary").getByText("A details block"), code: a.locator("pre"), cell: a.locator("td").first() }[onto];
      const box = (await (side === "right" ? a.locator("summary") : target).boundingBox())!;
      await page.keyboard.down("Shift");
      await page.mouse.click(side === "right" ? box.x + box.width - 20 : box.x + 40, box.y + 10);
      await page.keyboard.up("Shift");
      const anchor = await page.evaluate(() => { const s = window.getSelection()!; return `${(s.anchorNode!.textContent ?? "").slice(0, 6)}@${s.anchorOffset}`; });
      out.push(`${anchor} -> ${await focusText(page)}`);
    }
    expect(out).toEqual(expected);
  });
}
// A Shift+click on the toggle only shuts the details: over it Chromium's point lookup finds the
// summary, and the selection went there too.
test("a Shift+click on the details' toggle shuts it and leaves the selection where it was", async ({ page }) => {
  await page.goto("/");
  const a = page.locator("#a .editor");
  await a.locator("[data-z-details-toggle]").click();
  await a.getByText("Hidden until opened.", { exact: true }).click();
  await page.evaluate(() => {
    const t = document.createTreeWalker(document.querySelector("#a .editor pre")!, NodeFilter.SHOW_TEXT).nextNode() as Text;
    window.getSelection()!.collapse(t, 10);
  });
  const box = (await a.locator("[data-z-details-toggle]").boundingBox())!;
  await page.keyboard.down("Shift");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.up("Shift");
  expect([await focusText(page), await a.locator("details").first().evaluate((d) => (d as HTMLDetailsElement).open)]).toEqual(["const @10 caret", false]);
});
// A Shift+drag whose press the kit takes, from one part of the details to another, moves the
// focus with the mouse in every engine and the anchor stays: taking the press stopped Firefox's and
// WebKit's from following it, and Chromium's never had (Julian 2026-12-27, 'Follow presses it took').
// A plain drag (no anchor set first) from one part to another ends at the point released in every
// engine: Chromium's, on a bare page too, stopped at the edge of the part it started in or selected
// nothing (Julian 2026-12-27, 'Follow moves, fix on release').
for (const [name, sel, [press, drag], expected] of [
  ["from the code block, pressed in the body, along the body", "pre", [["details p", "Hidden", 3], ["details p", "opened", 2]], "const @2 -> Hidden@15"],
  ["from the code block, pressed in the body, onto the summary", "pre", [["details p", "Hidden", 3], ["summary", "details", 2]], "const @2 -> A deta@4"],
  ["from the body, pressed in the summary, onto the code block", "details p", [["summary", "details", 2], ["pre", "const", 3]], "Hidden@2 -> const @3"],
  ["from the body onto the summary", "", [["details p", "Hidden", 3], ["summary", "details", 2]], "Hidden@3 -> A deta@4"],
  ["from the code block onto the body", "", [["pre", "const", 3], ["details p", "Hidden", 3]], "const @3 -> Hidden@3"],
  ["from the summary onto the body", "", [["summary", "details", 2], ["details p", "Hidden", 3]], "A deta@4 -> Hidden@3"],
  ["from the body onto the code block", "", [["details p", "Hidden", 3], ["pre", "const", 3]], "Hidden@3 -> const @3"],
] as const) {
  test(`a ${sel === "" ? "drag" : "Shift+drag"} ${name} moves the focus with the mouse`, async ({ page }) => {
    await page.goto("/");
    const a = page.locator("#a .editor");
    await a.locator("[data-z-details-toggle]").click();
    await a.getByText("Hidden until opened.", { exact: true }).click();
    if (sel !== "") await page.evaluate((sel) => {
      const t = document.createTreeWalker(document.querySelector(`#a .editor ${sel}`)!, NodeFilter.SHOW_TEXT).nextNode() as Text;
      window.getSelection()!.collapse(t, 2);
    }, sel);
    const [p, q] = await Promise.all([press, drag].map(([selector, needle, i]) => page.evaluate(([selector, needle, i]) => {
      const t = document.createTreeWalker(document.querySelector(`#a .editor ${selector}`)!, NodeFilter.SHOW_TEXT).nextNode() as Text;
      const r = document.createRange();
      r.setStart(t, t.data.indexOf(needle) + i);
      r.setEnd(t, t.data.indexOf(needle) + i + 1);
      const b = r.getBoundingClientRect();
      return { x: b.left + 1, y: b.top + b.height / 2 };
    }, [selector, needle, i] as const))) as [{ x: number; y: number }, { x: number; y: number }];
    if (sel !== "") await page.keyboard.down("Shift");
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(q.x, q.y, { steps: 12 });
    await page.mouse.up();
    if (sel !== "") await page.keyboard.up("Shift");
    const anchor = await page.evaluate(() => { const s = window.getSelection()!; return `${(s.anchorNode!.textContent ?? "").slice(0, 6)}@${s.anchorOffset}`; });
    expect(`${anchor} -> ${await focusText(page)}`).toBe(expected);
  });
}
// A drag released on the toggle ends at the end of the summary's text in every engine, and one
// released past the end of the body's line at that line's end: Chromium's selected nothing from the
// code block or ended between blocks, WebKit's ended on the details or in the toggle, Firefox's and
// WebKit's from above at the summary's start (Julian 2026-12-27, 'End of the summary text').
for (const [from, onto, expected] of [
  ["pre", "toggle", "const @3 -> A deta@15"],
  ["details p", "toggle", "Hidden@3 -> A deta@15"],
  ["pre", "past the body's line", "const @3 -> Hidden@20"],
  ["details p", "past the body's line", "Hidden@3 -> Hidden@20"],
] as const) {
  test(`a drag from ${from === "pre" ? "the code block" : "the body"} released on ${onto === "toggle" ? "the toggle" : "the right of the body's line"} ends at ${onto === "toggle" ? "the summary's text's end" : "that line's end"}`, async ({ page }) => {
    await page.goto("/");
    const a = page.locator("#a .editor");
    await a.locator("[data-z-details-toggle]").click();
    await a.getByText("Hidden until opened.", { exact: true }).click();
    const [p, line] = await page.evaluate((from) => {
      const at = (sel: string) => { const t = document.createTreeWalker(document.querySelector(`#a .editor ${sel}`)!, NodeFilter.SHOW_TEXT).nextNode() as Text; const r = document.createRange(); r.setStart(t, 3); r.setEnd(t, 4); const b = r.getBoundingClientRect(); return { x: b.left + 1, y: b.top + b.height / 2 }; };
      return [at(from), at("details p")];
    }, from);
    const toggle = (await a.locator("[data-z-details-toggle]").boundingBox())!;
    const editor = (await a.boundingBox())!;
    const q = onto === "toggle" ? { x: toggle.x + toggle.width / 2, y: toggle.y + toggle.height / 2 } : { x: editor.x + editor.width - 4, y: line!.y };
    await page.mouse.move(p!.x, p!.y);
    await page.mouse.down();
    await page.mouse.move(q.x, q.y, { steps: 12 });
    await page.mouse.up();
    const anchor = await page.evaluate(() => { const s = window.getSelection()!; return `${(s.anchorNode!.textContent ?? "").slice(0, 6)}@${s.anchorOffset}`; });
    expect(`${anchor} -> ${await focusText(page)}`).toBe(expected);
  });
}
// A drag from the code block to just below a closed details ends at the start of the block after it
// in every engine, and opens the details it covers (d9824c1); with no block after it, at the end of
// its summary's text, the details shut. Firefox's ended in the hidden body: its lookup there finds
// nothing (Julian 2026-12-27, 'Keep opening, fix Firefox's end', 'End of the summary text').
const dragBelowDetails = async (page: Page, dy: number): Promise<string> => {
  const a = page.locator("#a .editor");
  const details = a.locator(":scope > details").last();
  if (await details.evaluate((d) => (d as HTMLDetailsElement).open)) await details.locator("[data-z-details-toggle]").click();
  await details.evaluate((d) => d.scrollIntoView({ block: "center" }));
  const p = await page.evaluate(() => {
    const t = document.createTreeWalker(document.querySelector("#a .editor pre")!, NodeFilter.SHOW_TEXT).nextNode() as Text;
    const r = document.createRange(); r.setStart(t, 3); r.setEnd(t, 4); const b = r.getBoundingClientRect();
    return { x: b.left + 1, y: b.top + b.height / 2 };
  });
  const d = (await details.boundingBox())!;
  const editor = (await a.boundingBox())!;
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(editor.x + 60, d.y + d.height + dy, { steps: 12 });
  await page.mouse.up();
  const anchor = await page.evaluate(() => { const s = window.getSelection()!; return `${(s.anchorNode!.textContent ?? "").slice(0, 6)}@${s.anchorOffset}`; });
  return `${anchor} -> ${await focusText(page)} ${(await details.evaluate((el) => (el as HTMLDetailsElement).open)) ? "open" : "shut"}`;
};
test("a drag past a closed details ends at the start of the block after it", async ({ page }) => {
  await page.goto("/");
  expect(await dragBelowDetails(page, 3)).toBe("const @3 -> Carefu@0 open");
});
test("a drag past a closed details ends on an empty line after it, or with no block after it at its summary's end", async ({ page }) => {
  await page.goto("/");
  // Delete from the callout's text to the end, then turn the empty callout off: an empty line.
  await page.evaluate(() => {
    const ed = document.querySelector("#a .editor") as HTMLElement;
    const w = document.createTreeWalker(document.querySelector("#a .editor aside")!, NodeFilter.SHOW_TEXT);
    let t = w.nextNode() as Text;
    while (t.parentElement?.closest("button")) t = w.nextNode() as Text;
    const all = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
    let last: Text | null = null;
    for (let n = all.nextNode(); n !== null; n = all.nextNode()) last = n as Text;
    ed.focus();
    window.getSelection()!.setBaseAndExtent(t, 0, last!, last!.length);
  });
  await page.keyboard.press("Delete");
  await page.locator("#a .toolbar button", { hasText: /^callout$/ }).click();
  const empty = await dragBelowDetails(page, 10);
  // Backspace in that empty line: the details is the last block.
  await page.evaluate(() => {
    const ed = document.querySelector("#a .editor") as HTMLElement;
    ed.focus();
    window.getSelection()!.collapse(ed.lastElementChild!, 0);
  });
  await page.keyboard.press("Backspace");
  const last = await page.evaluate(() => document.querySelector("#a .editor")!.lastElementChild!.nodeName);
  expect([empty, last, await dragBelowDetails(page, 3)]).toEqual(["const @3 -> @0 open", "DETAILS", "const @3 -> A deta@15 shut"]);
});
// A press inside the selection is the browser's, which may drag the text: the kit's moves changed
// what Firefox's dragged, from a range anchored in the code block (measured 2026-12-27). Each
// engine's own outcome, as on main.
test("a drag of selected text from the body leaves the selection to the browser", async ({ page, browserName }) => {
  await page.goto("/");
  const a = page.locator("#a .editor");
  await a.locator("[data-z-details-toggle]").click();
  await a.getByText("Hidden until opened.", { exact: true }).click();
  const [p, q] = await page.evaluate(() => {
    const first = (sel: string) => document.createTreeWalker(document.querySelector(`#a .editor ${sel}`)!, NodeFilter.SHOW_TEXT).nextNode() as Text;
    const at = (t: Text, i: number) => { const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + 1); const b = r.getBoundingClientRect(); return { x: b.left + 1, y: b.top + b.height / 2 }; };
    window.getSelection()!.setBaseAndExtent(first("pre"), 3, first("details p"), 10);
    return [at(first("details p"), 2), at(first("aside p"), first("aside p").data.indexOf("callout") + 3)];
  });
  await page.mouse.move(p!.x, p!.y);
  await page.mouse.down();
  await page.mouse.move(q!.x, q!.y, { steps: 12 });
  await page.mouse.up();
  const anchor = await page.evaluate(() => { const s = window.getSelection()!; return `${(s.anchorNode!.textContent ?? "").slice(0, 6)}@${s.anchorOffset}`; });
  expect(`${anchor} -> ${await focusText(page)}`).toBe({ chromium: "Hidden@2 -> Hidden@20", firefox: "const @3 -> Hidden@10", webkit: "Hidden@2 -> A call@5" }[browserName]);
});

// Delete at the end of the open summary joins the body's first line onto it. With the toggle after
// the text, Chromium's target range ran up to the toggle, nothing the editor holds, and nothing was
// deleted (Julian 2026-12-25, 'Delete as with no range').
test("Delete at the end of the open summary joins the body's first line onto it", async ({ page }) => {
  await page.goto("/");
  const a = page.locator("#a .editor");
  await a.locator("[data-z-details-toggle]").click();
  await page.evaluate(() => {
    const t = document.createTreeWalker(document.querySelector("#a .editor details summary")!, NodeFilter.SHOW_TEXT).nextNode() as Text;
    window.getSelection()!.collapse(t, t.length);
  });
  await page.keyboard.press("Delete");
  await expect(page.locator("#b .editor details summary")).toHaveText("A details blockHidden until opened.");
});

// Closed, WebKit's target range ran past the hidden body: it deleted the body's line and pulled the
// callout's text into the summary. It joins as when open (Julian 2026-12-25, 'Join, as when open').
// Firefox's ArrowDown from an open summary passes over the body to the callout, on any page. The
// caret goes to the body's first line at the x it had, the column Chromium and WebKit put it at
// (measured 2026-12-25, all three alike) (Julian 2026-12-25, 'Correct it when it skips').
for (const [at, typed] of [["end", "Hidden until openeXYd."], ["middle", "Hidden unXYtil opened."]] as const) {
  test(`ArrowDown from the open summary's ${at}, then typing, types on the body's first line at the column it had`, async ({ page }) => {
    await page.goto("/");
    const callout = await page.locator("#b .editor aside").textContent();
    await page.locator("#a .editor pre").click();
    await page.locator("#a .editor [data-z-details-toggle]").click();
    await page.evaluate((end) => {
      const t = document.createTreeWalker(document.querySelector("#a .editor details summary")!, NodeFilter.SHOW_TEXT).nextNode() as Text;
      window.getSelection()!.collapse(t, end ? t.length : 6);
    }, at === "end");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.type("XY");
    await expect(page.locator("#b .editor details p").first()).toHaveText(typed);
    await expect(page.locator("#b .editor aside")).toHaveText(callout!);
  });
}

// Firefox's ArrowUp from the callout's first line passes over the whole details, open or closed, to
// the code block. It goes to the body's last line, or the summary when closed, as in Chromium and
// WebKit (Julian 2026-12-25, 'Fix it here too').
for (const open of [true, false]) {
  test(`ArrowUp from the line after the ${open ? "open" : "closed"} details, then typing, types on its ${open ? "body's last line" : "summary"}`, async ({ page }) => {
    await page.goto("/");
    const pre = await page.locator("#b .editor pre").textContent();
    await page.locator("#a .editor pre").click();
    if (open) await page.locator("#a .editor [data-z-details-toggle]").click();
    await page.evaluate(() => {
      const t = document.createTreeWalker(document.querySelector("#a .editor aside")!, NodeFilter.SHOW_TEXT).nextNode() as Text;
      window.getSelection()!.collapse(t, 3);
    });
    await page.keyboard.press("ArrowUp");
    await page.keyboard.type("XY");
    await expect(page.locator(open ? "#b .editor details p" : "#b .editor summary")).toHaveText(open ? "Hidden until opened.XY" : "A details blockXY");
    await expect(page.locator("#b .editor pre")).toHaveText(pre!);
  });
}

// A press on the details' toggle took the keyboard focus: typing after the click went nowhere, and
// Space shut the details again. The focus stays in the editor (Julian 2026-12-25, 'Toggle press
// keeps focus').
test("After a click on the details' toggle, keys still go to the text: typing with a space types in the code block and leaves the details open", async ({ page }) => {
  await page.goto("/");
  const pre = await page.locator("#b .editor pre").textContent();
  await page.locator("#a .editor pre").click();
  await page.locator("#a .editor [data-z-details-toggle]").click();
  await page.keyboard.type("X Y");
  await expect(page.locator("#b .editor pre")).toContainText("X Y");
  expect((await page.locator("#b .editor pre").textContent())!.replace("X Y", "")).toBe(pre);
  await expect(page.locator("#a .editor details")).toHaveAttribute("open", "");
});

// Shut by its toggle with the caret in its body, the caret stayed in hidden text: Chromium's
// Backspace then deleted the whole hidden line. It goes to the summary's end (Julian 2026-12-25,
// 'Move it to the summary end').
test("Shutting the details by its toggle with the caret in its body, then Backspace, deletes the summary's last letter, not hidden text", async ({ page }) => {
  await page.goto("/");
  await page.locator("#a .editor pre").click();
  await page.locator("#a .editor [data-z-details-toggle]").click();
  await page.locator("#a .editor details p").first().click();
  await page.locator("#a .editor [data-z-details-toggle]").click();
  await page.keyboard.press("Backspace");
  await expect(page.locator("#b .editor summary")).toHaveText("A details bloc");
  await expect(page.locator("#b .editor details p").first()).toHaveText("Hidden until opened.");
  await expect(page.locator("#a .editor details")).not.toHaveAttribute("open", "");
});

// Control+D at the end of the code block just before the closed details is a delete no key claims:
// Chromium and WebKit aimed it across the seam, and the summary's text joined the code block. It
// changes nothing, as Delete there does (Julian 2026-12-25, 'Refuse it as the key does').
test("Control+D at the end of the line before the closed details changes nothing, as Delete does", async ({ page }) => {
  await page.goto("/");
  const pre = await page.locator("#b .editor pre").textContent();
  await page.locator("#a .editor pre").click();
  await page.evaluate(() => {
    const walk = document.createTreeWalker(document.querySelector("#a .editor details")!.previousElementSibling!, NodeFilter.SHOW_TEXT);
    let t = walk.nextNode() as Text;
    for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) t = n as Text;
    window.getSelection()!.collapse(t, t.length);
  });
  await page.keyboard.press("Control+d");
  await page.keyboard.type("XY");
  await expect(page.locator("#b .editor details summary")).toHaveText("A details block");
  await expect(page.locator("#b .editor pre")).toHaveText(`${pre}XY`);
});

test("Delete at the end of the closed summary joins the hidden body's first line onto it", async ({ page }) => {
  await page.goto("/");
  const callout = await page.locator("#b .editor aside").textContent();
  await page.locator("#a .editor pre").click();
  await page.evaluate(() => {
    const t = document.createTreeWalker(document.querySelector("#a .editor details summary")!, NodeFilter.SHOW_TEXT).nextNode() as Text;
    window.getSelection()!.collapse(t, t.length);
  });
  await page.keyboard.press("Delete");
  await expect(page.locator("#b .editor details summary")).toHaveText("A details blockHidden until opened.");
  await expect(page.locator("#b .editor aside")).toHaveText(callout!);
});

// The callout's tone button takes a caret, so an emptied callout line keeps its caret before it, and
// ArrowLeft leaves the callout. With the caret after the button, ArrowLeft stepped into its label and
// the next letter landed back in the callout (hunt 3, item I; Julian 2026-12-23, 'Only skip
// non-editable controls'). Where it goes differs by engine; it is not the callout.
test("ArrowLeft in an emptied callout line leaves the callout", async ({ page }) => {
  await page.goto("/");
  await page.locator("#a .editor aside").getByText("A callout with").click();
  await page.evaluate(() => {
    const t = [...document.querySelector("#a .editor aside")!.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent !== "") as Text;
    window.getSelection()!.setBaseAndExtent(t, 0, t, t.length);
  });
  await page.keyboard.press("Backspace");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("X");
  const own = () => page.evaluate(() => [...document.querySelector("#b .editor aside")!.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join(""));
  await expect.poll(() => page.evaluate(() => document.querySelector("#b .editor")!.textContent!.includes("X"))).toBe(true);
  expect(await own()).toBe("");
});

// Backspace at the start of an empty details' summary, its body one empty line, removes the details
// and the caret goes to the end of the block before (Julian 2026-12-23, 'Remove it only when empty');
// since 'Refuse both keys' it did nothing.
test("Backspace in an empty details removes it", async ({ page }) => {
  await page.goto("/");
  const a = page.locator("#a .editor");
  await a.locator("pre").click();
  // Selects all of the text under the first `selector` in editor a, or puts the caret at its end.
  const select = (selector: string, all: boolean) => page.evaluate(([selector, all]) => {
    const host = document.querySelector(`#a .editor ${selector}`)!;
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) texts.push(n as Text);
    const first = texts[0]!, last = texts.at(-1)!;
    window.getSelection()!.setBaseAndExtent(all ? first : last, all ? 0 : last.length, last, last.length);
  }, [selector, all] as const);
  // A line "x" after the code block, made a details "Details" with "x" its body.
  await select("pre", false);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("x");
  await select("pre + p", true);
  await page.locator("#a .toolbar button", { hasText: /^details$/ }).click();
  const made = a.locator("pre + details");
  await expect(made.locator("summary")).toHaveText("Details");
  // Opened, so every engine can select its body; then the body emptied, then the summary.
  const closed = await made.evaluate((d) => !(d as HTMLDetailsElement).open);
  if (closed) await made.locator("[data-z-details-toggle]").click();
  await expect(made).toHaveAttribute("open");
  await select("pre + details p", true);
  await page.keyboard.press("Backspace");
  await expect(made.locator("p")).toHaveText("");
  await select("pre + details summary", true);
  await page.keyboard.press("Backspace");
  await expect(made.locator("summary")).toHaveText("");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("X");
  const b = page.locator("#b .editor");
  await expect(b.locator("pre")).toHaveText('const editor = createCalloutEditor({ peer: "a" });X');
  await expect(b.locator("details")).toHaveCount(1);
  await expect(b.locator("details summary")).toHaveText("A details block");
});

// Shift+Down from the end of a closed details' summary runs over its hidden body in every engine; the
// details opens, so what a key would delete is in view (Julian 2026-12-22, bug D, 'Open it when
// covered'). Typing deleted the body unseen.
test("Shift+Down from the end of a closed details' summary opens it, the selected body in view", async ({ page }) => {
  await page.goto("/");
  const details = page.locator("#a .editor details");
  await expect(details).not.toHaveAttribute("open");
  await page.locator("#a .editor").getByText("A details block", { exact: true }).click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(details).toHaveAttribute("open");
  await expect(details.locator("p")).toBeVisible();
  expect(await page.evaluate(() => window.getSelection()!.getRangeAt(0).intersectsNode(document.querySelector("#a .editor details p")!))).toBe(true);
});
test("Shift+Up from the callout over a closed details' body opens it", async ({ page }) => {
  await page.goto("/");
  const details = page.locator("#a .editor details");
  await page.locator("#a .editor").getByText("A callout with a paragraph inside it.", { exact: true }).click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
  const covers = () => page.evaluate(() => window.getSelection()!.getRangeAt(0).intersectsNode(document.querySelector("#a .editor details p")!));
  for (let i = 0; i < 3 && !(await covers()); i++) await page.keyboard.press("Shift+ArrowUp");
  expect(await covers()).toBe(true);
  await expect(details).toHaveAttribute("open");
});
test("a triple-click on a closed details' summary keeps it closed", async ({ page }) => {
  await page.goto("/");
  const details = page.locator("#a .editor details");
  await page.locator("#a .editor").getByText("A details block", { exact: true }).click({ clickCount: 3 });
  await page.waitForTimeout(100);
  await expect(details).not.toHaveAttribute("open");
});
// A drag across a closed details opens it once the mouse is released, so what typing would delete
// is in view (Julian 2026-12-22, 'Open when the drag ends'): it deleted the body unseen everywhere.
for (const dir of ["down", "up"] as const) {
  test(`a drag ${dir} across a closed details opens it when the mouse is released`, async ({ page }) => {
    await page.goto("/");
    const details = page.locator("#a .editor details");
    await details.evaluate((d) => d.scrollIntoView({ block: "center" }));
    const at = (selector: string, needle: string, i: number) => page.evaluate(([selector, needle, i]) => {
      const walker = document.createTreeWalker(document.querySelector(selector)!, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode() as Text | null; n !== null; n = walker.nextNode() as Text | null) {
        if (!n.data.includes(needle)) continue;
        const r = document.createRange();
        r.setStart(n, n.data.indexOf(needle) + i);
        r.setEnd(n, n.data.indexOf(needle) + i + 1);
        const b = r.getBoundingClientRect();
        return { x: b.left + 1, y: b.top + b.height / 2 };
      }
      throw new Error(`no text ${needle}`);
    }, [selector, needle, i] as const);
    const code = await at("#a .editor pre", "createCalloutEditor", 0), careful = await at("#a .editor aside", "Careful", 3);
    const [from, to] = dir === "down" ? [code, careful] : [careful, code];
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await expect(details).not.toHaveAttribute("open");
    await page.mouse.up();
    await expect(details).toHaveAttribute("open");
    await expect(details.locator("p")).toBeVisible();
    // Its toggle still closes and opens it: a press of the toggle is not a drag.
    const toggle = details.locator("[data-z-details-toggle]");
    await toggle.click();
    await expect(details).not.toHaveAttribute("open");
    // Whether the range still covers the body here decides if the next press could reopen it wrongly.
    const covers = await page.evaluate(() => window.getSelection()!.rangeCount > 0 && window.getSelection()!.getRangeAt(0).intersectsNode(document.querySelector("#a .editor details p")!));
    test.info().annotations.push({ type: "covers after toggle", description: String(covers) });
    console.log(`covers after toggle (${test.info().project.name}, ${dir}): ${covers}`);
    await toggle.click();
    await expect(details).toHaveAttribute("open");
  });
}

// The callout's own text is the line above its paragraph. Emptied, that line stays, so a click on
// it puts the caret in the callout, not in the paragraph below.
test("a callout with no text of its own and a paragraph inside keeps its own line: typing there lands in the callout", async ({ page }) => {
  await page.goto("/");
  const a = page.locator("#a .editor");
  const aside = a.locator("aside.callout"), inner = aside.locator("p");
  // The callout's own text: its text without its tone button's or its paragraph's.
  const ownText = () => aside.evaluate((el) => { const c = el.cloneNode(true) as HTMLElement; for (const n of c.querySelectorAll("button, p")) n.remove(); return c.textContent; });
  await aside.click({ position: { x: 12, y: 12 } });
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
  for (let i = 0; i < "Careful".length; i++) await page.keyboard.press("Backspace");
  await expect.poll(ownText).toBe("");
  await a.locator("p", { hasText: "The end." }).click();
  const [box, p] = [(await aside.boundingBox())!, (await inner.boundingBox())!];
  await aside.click({ position: { x: 12, y: (p.y - box.y) / 2 } });
  await page.keyboard.type("X");
  await expect(inner).toHaveText("A callout with a paragraph inside it.");
  await expect.poll(ownText).toBe("X");
});


const ownText = (page: Page, side: string) => page.locator(`#${side} .editor aside.callout`).evaluate((el) => { const c = el.cloneNode(true) as HTMLElement; for (const n of c.querySelectorAll("button, p")) n.remove(); return c.textContent; });

// Backspace on the callout's emptied own line pulls its paragraph up into that line, the caret at its
// start (Julian 2026-12-23, 'Pull the first paragraph up'); made again around its paragraph, the
// callout would otherwise only come back as it was. With the details above closed, Chromium and
// WebKit aim this Backspace at its summary's end, and once deleted its hidden body (hunt 3, measured
// 2026-12-24); the kit's delete is asked at the caret instead.
for (const open of [false, true]) {
  test(`Backspace on a callout's emptied own line pulls its paragraph up into it, the details above ${open ? "open" : "closed"}`, async ({ page }) => {
    await page.goto("/");
    const a = page.locator("#a .editor");
    if (open) await a.locator("[data-z-details-toggle]").click();
    const aside = a.locator("aside.callout");
    await aside.click({ position: { x: 12, y: 12 } });
    await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
    for (let i = 0; i < "Careful".length; i++) await page.keyboard.press("Backspace");
    await expect.poll(() => ownText(page, "a")).toBe("");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("X");
    await expect.poll(() => ownText(page, "b")).toBe("XA callout with a paragraph inside it.");
    await expect(page.locator("#b .editor aside.callout p")).toHaveCount(0);
    await expect(page.locator("#b .editor").getByText("Hidden until opened.", { exact: true })).toHaveCount(1);
    await expect(a.locator("details")).toHaveJSProperty("open", open);
  });
}

// Backspace at the start of the callout's own text joins it onto the details' last line, as a
// paragraph's does, and the callout stays around its paragraph (Julian 2026-12-24, 'Join it, as a
// paragraph does'). With the details closed, Chromium and WebKit aimed this Backspace at the tone
// button's label and changed nothing; Firefox joined. The caret in its body opens the details.
test("Backspace at the start of the callout's text, under a closed details, joins it onto the details' last line and opens it", async ({ page }) => {
  await page.goto("/");
  const a = page.locator("#a .editor");
  await a.locator("aside.callout").click({ position: { x: 12, y: 12 } });
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("X");
  await expect(page.locator("#b .editor details p").last()).toHaveText("Hidden until opened.XCareful");
  await expect.poll(() => ownText(page, "b")).toBe("");
  await expect(page.locator("#b .editor aside.callout p")).toHaveText("A callout with a paragraph inside it.");
  await expect(a.locator("details")).toHaveJSProperty("open", true);
});

// Alt+, Meta+ and Control+Backspace there join too, as Backspace does (Julian 2026-12-24, 'Join, as
// Backspace does'). Measured on main: Alt+Backspace deleted the details' last word in Firefox and did
// nothing in Chromium and WebKit; Meta+Backspace did nothing anywhere; Control+Backspace did nothing
// in Firefox.
for (const mod of ["Alt", "Meta", "Control"] as const) {
  test(`${mod}+Backspace at the start of the callout's text, under a closed details, joins it onto the details' last line`, async ({ page }) => {
    await page.goto("/");
    const a = page.locator("#a .editor");
    await a.locator("aside.callout").click({ position: { x: 12, y: 12 } });
    await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
    await page.keyboard.press(`${mod}+Backspace`);
    await page.keyboard.type("X");
    await expect(page.locator("#b .editor details p").last()).toHaveText("Hidden until opened.XCareful");
    await expect.poll(() => ownText(page, "b")).toBe("");
    await expect(page.locator("#b .editor aside.callout p")).toHaveText("A callout with a paragraph inside it.");
    await expect(a.locator("details")).toHaveJSProperty("open", true);
  });
}

// WebKit put ArrowUp/Down into an emptied summary inside the toggle, and the typed letter was lost
// (Julian 2026-12-25, 'WebKit: caret out of the toggle'). Firefox passed over the summary's line
// while the toggle was drawn before its text (Julian 2026-12-25, 'Toggle after the text').
for (const from of ["the code block above, ArrowDown", "the body below, ArrowUp"] as const) {
  test(`into an emptied summary from ${from}, typing lands in the summary`, async ({ page }) => {
    await page.goto("/");
    const a = page.locator("#a .editor");
    await a.locator("pre").click();
    await page.evaluate(() => {
      const t = document.createTreeWalker(document.querySelector("#a .editor details summary")!, NodeFilter.SHOW_TEXT).nextNode() as Text;
      window.getSelection()!.setBaseAndExtent(t, 0, t, t.length);
    });
    await page.keyboard.press("Backspace");
    await expect(page.locator("#b .editor details summary")).toHaveText("");
    const down = from.endsWith("ArrowDown");
    if (!down) await a.locator("[data-z-details-toggle]").click();
    await page.evaluate((down) => {
      const host = document.querySelector(down ? "#a .editor pre" : "#a .editor details p")!;
      const w = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      let last: Text | null = null;
      for (let n = w.nextNode(); n !== null; n = w.nextNode()) { last = n as Text; if (!down) break; }
      window.getSelection()!.collapse(last!, down ? last!.length : 0);
    }, down);
    await page.keyboard.press(down ? "ArrowDown" : "ArrowUp");
    await page.keyboard.type("X");
    await expect(page.locator("#b .editor details summary")).toHaveText("X");
  });
}

// Alt+Delete at the end of the details' last line joins the callout's text onto it, as Delete does
// (Julian 2026-12-24, 'Join only, as Delete does'). Measured on main: WebKit deleted the callout's
// word "Careful" too; Chromium and Firefox only joined.
test("Alt+Delete at the end of the open details' last line joins the callout's text onto it, nothing deleted", async ({ page }) => {
  await page.goto("/");
  const a = page.locator("#a .editor");
  await a.locator("[data-z-details-toggle]").click();
  await a.getByText("Hidden until opened.", { exact: true }).click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
  await page.keyboard.press("Alt+Delete");
  await page.keyboard.type("X");
  await expect(page.locator("#b .editor details p").last()).toHaveText("Hidden until opened.XCareful");
  await expect.poll(() => ownText(page, "b")).toBe("");
  await expect(page.locator("#b .editor aside.callout p")).toHaveText("A callout with a paragraph inside it.");
});

// At a line's edge the word and line deletes join as Backspace and Delete do (Julian 2026-12-24,
// 'Join only, everywhere'). Measured on main: Firefox and WebKit took the word across the line break
// with Alt, so "Two" or "sink" went too; Chromium only joined.
for (const key of ["Alt+Backspace", "Alt+Delete", "Meta+Backspace", "Meta+Delete", "Control+Backspace", "Control+Delete"] as const) {
  test(`${key} at the seam of the title and the intro joins them, nothing deleted`, async ({ page }) => {
    await page.goto("/");
    const a = page.locator("#a .editor");
    await a.getByText("Marks", { exact: true }).click();
    const forward = key.endsWith("Delete");
    await page.evaluate(([t, atEnd]) => {
      const w = document.createTreeWalker(document.querySelector("#a .editor")!, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n !== null; n = w.nextNode()) if (n.textContent === t) return void window.getSelection()!.collapse(n, atEnd ? t.length : 0);
      throw new Error(`no text ${t}`);
    }, [forward ? "Zettel kitchen sink" : "Two editors, one document. Take one offline, edit both, then bring it back.", forward] as const);
    await page.keyboard.press(key);
    await page.keyboard.type("X");
    await expect(page.locator("#b .editor h1")).toHaveText("Zettel kitchen sinkXTwo editors, one document. Take one offline, edit both, then bring it back.");
    await expect(page.locator("#b .editor h2").first()).toHaveText("Marks");
  });
}
test("checking a todo with the caret in a table cell leaves the caret there: typing lands in the cell, also after undoing both", async ({ page }) => {
  await page.goto("/");
  const a = page.locator("#a .editor");
  const cell = a.locator("td", { hasText: "A table" });
  const box = () => a.locator("li input[type=checkbox]").first();
  await cell.click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
  const was = await box().isChecked();
  await box().click();
  await expect(box()).toBeChecked({ checked: !was });
  await page.keyboard.type("Q");
  await expect(cell).toHaveText("A tableQ");
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(box()).toBeChecked({ checked: was });
  await page.keyboard.type("R");
  await expect(cell).toHaveText("A tableR");
});
