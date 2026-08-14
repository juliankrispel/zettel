import { test, expect, type Page } from "@playwright/test";
import { spawn } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { mentionedSeats } from "@zettel/marginalia";
import {
  CLI_ENTRY, TSX_LOADER,
  startSession as start, txnNames, typeInto as typeIntoAt, waitUntilReady, zettel,
  type Session,
} from "./harness.ts";

// TASK 11: THE CHROMIUM GATES FOR THE CONVERSATION SURFACE (G3, G5-ii, G7 + four gates carried
// forward from earlier reviews). jsdom reports every rect as zero and never moves real focus,
// so geometry (G3, carried gates 4/5/6) and caret-after-click (G5-ii) are only CLAIMS until a
// real browser runs them. G7 additionally checks that the CLI -- a second, independent reader
// of the same record -- agrees with what the browser just wrote.
//
// Harness: ./harness.ts, shared with surface.e2e.ts and vocabulary.e2e.ts. It was copied into
// each of the three for a real reason -- a spec importing another SPEC makes Playwright discover
// and run that file's tests a second time -- and the fix is that harness.ts is deliberately NOT
// named `*.e2e.ts`, so it falls outside the config's testMatch and can simply be imported.
// See its own header before renaming it.
const startSession = (): Promise<Session> => start({ prefix: "newsprint-conv-e2e-", seat: "prompt" });

// This file types a little faster than surface.e2e.ts's default: these gates run long scenes
// (a 40-paragraph record, a mouse-drag selection, a whole select/comment/reply/resolve pass).
const typeInto = (page: Page, text: string): Promise<void> => typeIntoAt(page, text, 20);

// The block handle for the paragraph containing `needle` -- `zettel read --handles` prints one
// line per body block, handle first. Skips `(empty)` rows (an empty block has no handle at all).
const blockHandleFor = (rec: string, home: string, needle: string): string => {
  const out = zettel(["read", rec, "--handles"], home).stdout;
  const line = out.split("\n").find((l) => l.includes(needle));
  if (!line) throw new Error(`no --handles line contains ${JSON.stringify(needle)}:\n${out}`);
  const handle = line.trim().split(/\s+/)[0]!;
  if (handle === "(empty)") throw new Error(`the block containing ${JSON.stringify(needle)} is empty:\n${out}`);
  return handle;
};

const seatsSummoned = (rec: string): string[] => {
  const out = new Set<string>();
  const walk = (d: string): void => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!e.endsWith(".json")) continue;
      for (const s of mentionedSeats(JSON.parse(readFileSync(p, "utf8")))) out.add(s);
    }
  };
  walk(join(rec, "txns"));
  return [...out].sort();
};

// ---- G3: UNION GEOMETRY -----------------------------------------------------
//
// render.ts's `captureInline` deliberately COALESCES a decoration span across a NESTED bold/
// italic run ("a gloss decoration with bold over its middle stays ONE span rather than becoming
// three adjacent .gloss elements" -- render.ts, captureInline's own doc comment) -- confirmed
// empirically here before writing this gate: bolding the middle third of an anchored paragraph
// produces exactly ONE `[class~="zthread-<handle>"]` element with a nested `<strong>`, not three.
// A LINK mark, by contrast, DOES split it: `captureInline`'s coalescing loop force-closes (and
// later reopens) the decoration's `<span class>` whenever the `link` value changes, even though
// the decoration's own class never changes (render.ts ~L222-246). So THIS gate's fixture is a
// long paragraph with a markdown link over its middle third, seeded via `zettel append` (no
// keystrokes needed to build it) -- the mechanism `rail.ts`'s own doc comment describes as "other
// marks split the run", measured for real rather than assumed.
test("G3: an anchor split into >=3 spans positions the rail indicator at the union's minimum top, not any single fragment's", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);

    // Long enough to wrap across several lines at the default viewport width, with a markdown
    // link over words 10-12 -- strictly inside the anchor, touching neither edge.
    const words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india"];
    const linked = "[juliet kilo lima](https://example.com/mid)";
    const tail = ["mike", "november", "oscar", "papa", "quebec", "romeo", "sierra", "tango",
      "uniform", "victor", "whiskey", "xray", "yankee", "zulu", "alphatwo", "bravotwo", "charlietwo", "deltatwo"];
    const para = [...words, linked, ...tail].join(" ");
    const before = txnNames(s.rec);
    const appended = zettel(["--agent", s.seat, "append", s.rec, para], s.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);

    // The page was already booted BEFORE this txn landed -- the SSE `/events` connection
    // (main.ts's `connect()`) delivers it live, so the paint this gate measures is a fresh
    // post-boot repaint, never the stale one-time layout `#booting`'s own (soon-hidden) line
    // leaves behind on the very first synchronous paint (measured separately; see this file's
    // final report for the numbers -- staying clear of that timing pitfall is why every gate
    // below keeps ONE page open across its whole test rather than reloading after each write).
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(before.length);
    await expect(page.locator("#editor")).toContainText("juliet kilo lima", { timeout: 10_000 });

    const handle = blockHandleFor(s.rec, s.home, "alpha bravo charlie");
    const commented = zettel(["--agent", s.seat, "comment", s.rec, handle, "note"], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);

    await expect(page.locator(".rail-card")).toHaveCount(1, { timeout: 10_000 });
    const threadHandle = await page.locator(".rail-card").first().getAttribute("data-thread");
    expect(threadHandle).toBeTruthy();

    // PROVE THE FIXTURE FIRST: the anchor really painted >=3 sibling spans before anything is
    // asserted about their placement.
    const rects = await page.evaluate((h) => {
      const els = [...document.querySelectorAll(`[class~="zthread-${h}"]`)];
      return els.map((e) => {
        const r = e.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, height: r.height };
      });
    }, threadHandle);
    expect(rects.length, `only ${rects.length} span(s) painted -- this fixture must produce >=3: ${JSON.stringify(rects)}`).toBeGreaterThanOrEqual(3);

    const realFragments = rects.filter((r) => r.height > 0);
    const unionMinTop = Math.min(...realFragments.map((r) => r.top));

    // THE VACUOUSNESS CHECK the brief demands: for ordinary left-to-right block/inline flow (no
    // floats, no absolute positioning, no transforms -- everything this surface's CSS actually
    // uses), the DOM-order-FIRST matched fragment of one contiguous anchor is ALWAYS visually
    // topmost -- confirmed by measurement (both equalled 168.75px in the probe that shaped this
    // fixture). So "first fragment's top" can never differ from the true union and comparing
    // against it would make this gate pass on an implementation that only ever measured
    // `els[0]`, i.e. exactly vacuous. The comparison that is NOT vacuous, and the one an
    // `els[0]`-only implementation (or F1's original defect) actually gets wrong, is the LAST
    // fragment's top -- on a wrapped, multi-line anchor its top is the BOTTOM line's top, which
    // this fixture proves differs from the true (topmost) union by a real, non-trivial amount.
    const lastFragmentTop = realFragments[realFragments.length - 1]!.top;
    const naiveVsUnionDelta = Math.abs(lastFragmentTop - unionMinTop);
    expect(naiveVsUnionDelta, "the fixture is vacuous: a single-fragment measurement already equals the true union").toBeGreaterThan(5);

    const cardTopPx = await page.locator(".rail-card").first().evaluate((el) => parseFloat((el as HTMLElement).style.top));
    expect(Math.abs(cardTopPx - unionMinTop), `card top ${cardTopPx} vs union min top ${unionMinTop}`).toBeLessThanOrEqual(2);
  } finally {
    await s.stop();
  }
});

// ---- G5-ii: THE CARET AFTER SEND -------------------------------------------
//
// jsdom's version of this gate was vacuous: jsdom's synthetic `click()` never moves real focus,
// so "the caret stayed in the composer" held whether or not the code actually returned focus to
// the textarea after Send. This is the version that means something: a real mousedown/mouseup/
// click on `.composer-send` in real Chromium, then REAL keystrokes (`page.keyboard.type`, which
// goes wherever the OS says focus currently is -- it does not target an element the test names).
test("G5-ii: keystrokes land in the composer and never in the document -- before a send, and after one yields focus", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);

    await typeInto(page, "a paragraph a thread will anchor to");
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);
    // The caret is deliberately LEFT parked at the end of the body text, live and focused,
    // while the CLI's `comment` lands over SSE. This gate used to clear the selection first,
    // because doing so was the only way past a defect this file found empirically: the peer's
    // write appends marginalia content that `showBlock: isBodyBlock` hides, the doc-end caret
    // anchor re-resolved into that hidden region, and `applyExternal`'s caret restore threw
    // "offset N maps to no block" -- BEFORE `notify()`, so `editor.subscribe(paint)` (boot.ts)
    // never ran and the rail silently stopped updating. Fixed in view-dom (task-board.md row
    // 29): the restore now lands on the nearest offset the view can address. Leaving the caret
    // parked is therefore no longer a workaround to avoid -- it is the real-Chromium half of
    // that fix's proof, and the `.rail-card` assertion below is what would go red without it.
    const handle = blockHandleFor(s.rec, s.home, "a paragraph a thread");
    const commented = zettel(["--agent", s.seat, "comment", s.rec, handle, "opening note"], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);

    await expect(page.locator(".rail-card")).toHaveCount(1, { timeout: 10_000 });
    await page.locator(".rail-card").first().click();
    await expect(page.locator("#pane")).toBeVisible();

    const editorTextBefore = await page.locator("#editor").evaluate((el) => el.textContent ?? "");

    const composerInput = page.locator(".composer-input");
    await composerInput.click();
    await page.keyboard.type("a real draft, typed with real keystrokes", { delay: 15 });
    await page.locator(".composer-send").click();

    // The draft is sent, so the field clears.
    //
    // `toHaveText`, not `toHaveValue`: `.composer-input` stopped being a <textarea> in
    // c39c931 and became a contenteditable div, and `toHaveValue` does not apply to one --
    // so from that commit until the margin-editor slice these assertions silently never ran.
    // The shape is proven in the whole-scene gate below, which is green.
    await expect(composerInput).toHaveText("");

    // FOCUS IS YIELDED ON SEND, and this gate used to assert the opposite.
    //
    // Until abfd10a ("keep thread work visible") composer.ts re-focused the host synchronously in
    // the send handler, and this test's next keystroke was expected to land back in the field. That
    // contract was deliberately reversed: sending completes an editing turn, so focus is released
    // and the expanded editor contracts while the newly materialised `.turn` takes its place --
    // beginning another reply is an explicit return to the Reply door, not a state you are left
    // sitting in. composer.ts:380-385 is that decision, and it shipped with its own jsdom pins.
    //
    // This browser gate kept asserting the superseded behaviour, which is why it went red rather
    // than the product. What it MUST still protect is the property in its title -- a keystroke
    // after a send may not leak into the DOCUMENT -- and that property is unchanged and arguably
    // more load-bearing now: with the composer no longer holding focus, a stray keystroke has one
    // more place it could wrongly go.
    await expect
      .poll(() => composerInput.evaluate((el) => el.ownerDocument.activeElement === el))
      .toBe(false);

    // Real further keystrokes, with NO explicit re-focus call of this test's own. They must reach
    // neither the composer (focus was yielded) nor the document (the leak this gate exists for).
    await page.keyboard.type("x", { delay: 15 });

    await expect(composerInput).toHaveText("");
    const editorTextAfter = await page.locator("#editor").evaluate((el) => el.textContent ?? "");
    expect(editorTextAfter, "the keystroke leaked into the document after the composer yielded focus").toBe(editorTextBefore);

    // ...and the pen comes back on an explicit return, which is the other half of the new
    // contract. Without this the gate would pass on a composer that could never be typed in
    // again -- "focus was yielded" is only correct if returning to it works.
    await composerInput.click();
    await page.keyboard.type("y", { delay: 15 });
    await expect(composerInput).toHaveText("y");

    await expect.poll(
      () => zettel(["read", s.rec, "--comments"], s.home).stdout.includes("a real draft, typed with real keystrokes"),
      { timeout: 10_000 },
    ).toBe(true);
  } finally {
    await s.stop();
  }
});

// The anchor click SELECTS; the rail card OPENS. That split is deliberate (boot.ts's
// `selectThread`, carved out of `openThread` in 7f38d97: "they mark the text as active but do not
// summon the pane just because a reader clicked commented prose") and is pinned in jsdom by
// marginalia-visible.test.ts's "clicking the anchored text selects its thread without opening the
// pane". This gate was written the day BEFORE that split and went on asserting the old contract —
// it clicked the anchor and waited for `#pane` — which is a stale gate, not a defect: the surface
// really does what its own tests say, and the pane really does hold the one quote.
//
// It is still worth asserting HERE, in real Chromium, and not only in jsdom: a real click on
// commented prose also moves the caret, and `onAnchorClick` returns early on a non-collapsed
// selection, so a jsdom `element.click()` (which moves no focus and leaves no selection) cannot
// tell "deliberately declined to open the pane" from "the handler never ran at all".
test("clicking a text anchor selects its thread, and the pane it opens from the rail holds the only quote", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);

    const sentence = "a paragraph whose anchored text should be the only quote";
    await typeInto(page, sentence);
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);

    const handle = blockHandleFor(s.rec, s.home, "anchored text should");
    const commented = zettel(["--agent", s.seat, "comment", s.rec, handle, "opening note"], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);

    const card = page.locator(".rail-card").first();
    await expect(card).toHaveCount(1, { timeout: 10_000 });
    await expect(card, "the rail indicator is metadata, not a duplicate quote").not.toContainText("anchored text should");
    const threadHandle = await card.getAttribute("data-thread");
    expect(threadHandle).toBeTruthy();

    const anchor = page.locator(`[class~="zthread-${threadHandle}"]`).first();
    await anchor.click();
    await expect(anchor, "the click did not reach the anchor's own thread").toHaveClass(/zthread-active/);
    await expect(page.locator("#pane"), "reading commented prose summoned the Margin uninvited")
      .toHaveAttribute("aria-hidden", "true");

    // The quote lives in the pane, exactly once, and the rail card is what summons it.
    await card.click();
    await expect(page.locator("#pane")).toBeVisible();
    await expect(page.locator(".pane-excerpt")).toContainText(sentence);
  } finally {
    await s.stop();
  }
});

test("mentions UX: a never-written watcher appears in the menu, mints visibly, and wakes", async ({ page }) => {
  const s = await startSession();
  const watcherSeat = "cc/newsprint-fresh-watch";
  const watcher = spawn("node", [
    "--import", TSX_LOADER, CLI_ENTRY,
    "--agent", watcherSeat,
    // `--server` takes the ORIGIN and nothing else — never `s.butlerUrl`, which carries the
    // document. The verb already has the document (it takes a `<dir>`), and a flag that carried it
    // too would give one invocation two addresses that can disagree; `server-address.ts` refuses a
    // path for exactly that reason. This used to say `--butler`, which 0.8.0 removed.
    "--server", s.origin,
    "watch", s.rec,
  ], {
    cwd: s.home,
    env: {
      ...process.env, ZETTEL_AGENT: "",
      XDG_CONFIG_HOME: join(s.home, "xdg"), XDG_STATE_HOME: join(s.home, "state"),
    },
  });
  let watcherOut = "";
  watcher.stdout?.on("data", (d) => { watcherOut += String(d); });
  watcher.stderr?.on("data", (d) => { watcherOut += String(d); });

  try {
    await expect.poll(() => watcherOut.includes("watching"), { timeout: 10_000 }).toBe(true);
    await expect.poll(async () => {
      const seats = (await (await fetch(`${s.butlerUrl}/roster`)).json()) as { agent: string }[];
      return seats.map((x) => x.agent).includes(watcherSeat);
    }, { timeout: 10_000 }).toBe(true);

    await page.goto(s.url);
    await waitUntilReady(page);
    await typeInto(page, "a paragraph that needs an agent");
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);

    const handle = blockHandleFor(s.rec, s.home, "a paragraph that needs");
    const commented = zettel(["--agent", s.seat, "comment", s.rec, handle, "opening note"], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);
    await expect(page.locator(".rail-card")).toHaveCount(1, { timeout: 10_000 });
    await page.locator(".rail-card").first().click();

    const input = page.locator(".composer-input");
    await input.click();
    await page.keyboard.type("@cc/news", { delay: 10 });
    const menuRow = page.locator(".mention-menu button", { hasText: watcherSeat });
    await expect(menuRow).toBeVisible({ timeout: 10_000 });
    const popupGap = await page.evaluate(() => {
      const selection = window.getSelection()!;
      const focus = selection.focusNode as Text;
      const caret = document.createRange();
      caret.setStart(focus, Math.max(0, selection.focusOffset - 1));
      caret.setEnd(focus, selection.focusOffset);
      const character = caret.getBoundingClientRect();
      const menu = document.querySelector<HTMLElement>(".mention-menu")!.getBoundingClientRect();
      return character.top - menu.bottom;
    });
    expect(popupGap, "the reply mention popover is stranded above the whole editor, not the caret")
      .toBeGreaterThanOrEqual(0);
    expect(popupGap).toBeLessThanOrEqual(8);
    await menuRow.click();
    // toHaveText, not toHaveValue -- contenteditable since c39c931. See the note at the
    // G5-ii assertion above.
    await expect(input).toHaveText(`@${watcherSeat}`);
    await expect(page.locator(".composer-mention.minted")).toHaveText(`@${watcherSeat}`);
    await page.keyboard.type("please look", { delay: 10 });
    await page.locator(".composer-send").click();

    await expect(page.locator(".turn-body .mention", { hasText: `@${watcherSeat}` })).toBeVisible({ timeout: 10_000 });
    expect(seatsSummoned(s.rec)).toContain(watcherSeat);
    await expect.poll(() => watcherOut.includes(`awaiting ${watcherSeat}`), { timeout: 10_000 }).toBe(true);
  } finally {
    watcher.kill("SIGKILL");
    await s.stop();
  }
});

test("mentions UX: a never-written agent stays mentionable while working after its watcher disconnects", async ({ page }) => {
  const s = await startSession();
  const workingSeat = "cc/newsprint-working";

  try {
    await page.goto(s.url);
    await waitUntilReady(page);
    await typeInto(page, "a paragraph with follow-up work");
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);

    const handle = blockHandleFor(s.rec, s.home, "a paragraph with follow-up");
    const commented = zettel(["--agent", s.seat, "comment", s.rec, handle, "opening note"], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);
    const card = page.locator(".rail-card").first();
    await expect(card).toHaveCount(1, { timeout: 10_000 });
    const thread = await card.getAttribute("data-thread");
    expect(thread).toBeTruthy();

    const claim = await fetch(`${s.butlerUrl}/working`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ seat: workingSeat, thread, file: "julian.working-wake.json" }),
    });
    expect(claim.status).toBe(200);
    await expect(page.getByLabel(`Open the thread where ${workingSeat} is working`)).toBeVisible();
    const roster = (await (await fetch(`${s.butlerUrl}/roster`)).json()) as { agent: string }[];
    expect(roster.map((seat) => seat.agent)).not.toContain(workingSeat);

    await card.click();
    const input = page.locator(".composer-input");
    await input.click();
    await page.keyboard.type("@newsprint-work", { delay: 10 });
    const menuRow = page.locator(".mention-menu button", { hasText: workingSeat });
    await expect(menuRow).toBeVisible({ timeout: 10_000 });
    await menuRow.click();
    await page.keyboard.type("please include this follow-up", { delay: 10 });
    const before = txnNames(s.rec);
    await page.locator(".composer-send").click();

    await expect(page.locator(".turn-body .mention", { hasText: `@${workingSeat}` })).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(before.length);
    const fresh = txnNames(s.rec).filter((name) => !before.includes(name));
    const summoned = fresh.flatMap((name) =>
      mentionedSeats(JSON.parse(readFileSync(join(s.rec, "txns", name), "utf8"))));
    expect(summoned).toContain(workingSeat);
  } finally {
    await s.stop();
  }
});

// ---- G7: SELECTION -> COMMENT, READ BACK BY A DIFFERENT READER -------------
//
// Selects with the MOUSE (a real drag: mousedown at the start of "quick", mouseup at the end of
// "fox" -- computed from the live DOM's own Range rects, never guessed pixel offsets), clicks the
// floating "Comment" affordance, and then reads the record back with the CLI -- a reader that
// shares no in-memory state with the browser at all -- to check the two agree on the excerpt.
test("G7: a mouse selection commented from the browser reads back, verbatim, from the CLI", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);

    const sentence = "The quick brown fox jumps over the lazy dog";
    await typeInto(page, sentence);
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);
    await expect(page.locator("#editor")).toContainText(sentence);

    const phrase = "quick brown fox";
    const { startX, startY, endX, endY } = await page.evaluate((needle) => {
      const p = [...document.querySelectorAll("#editor p")].find((x) => (x.textContent ?? "").includes(needle))!;
      const textNode = p.firstChild as Text;
      const full = textNode.data;
      const from = full.indexOf(needle);
      const to = from + needle.length;
      const startRange = document.createRange();
      startRange.setStart(textNode, from);
      startRange.setEnd(textNode, from + 1);
      const endRange = document.createRange();
      endRange.setStart(textNode, to - 1);
      endRange.setEnd(textNode, to);
      const sr = startRange.getBoundingClientRect();
      const er = endRange.getBoundingClientRect();
      return { startX: sr.left, startY: sr.top + sr.height / 2, endX: er.right, endY: er.top + er.height / 2 };
    }, phrase);

    // A real mouse drag: down at the phrase's first character, up at its last.
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(endX, endY, { steps: 8 });
    await page.mouse.up();

    const commentButton = page.getByRole("button", { name: "Comment on selection" });
    await expect(commentButton).toBeVisible({ timeout: 5_000 });
    await commentButton.click();

    await expect(page.locator("#pane")).toBeVisible();
    await expect.poll(
      () => zettel(["read", s.rec, "--comments"], s.home).stdout.includes(phrase),
      { timeout: 10_000 },
    ).toBe(true);

    const commentsOut = zettel(["read", s.rec, "--comments"], s.home).stdout;
    const m = /“([^”]*)”/.exec(commentsOut);
    expect(m, `no anchored excerpt found in:\n${commentsOut}`).toBeTruthy();
    expect(m![1]).toBe(phrase);
  } finally {
    await s.stop();
  }
});

// ---- CARRIED GATE (Task 5's review): the group <details> is never absolutely positioned ------
//
// Today this rests on code inspection alone -- a jsdom pin would pass VACUOUSLY (every rect is
// zero, so the placement loop that sets `.style.position`/`.style.top` never has anything to
// disagree with). This proves it in a real layout: a resolved thread's card, and the group
// `<details>` itself, carry no `top` from the rail's own placement pass and sit in ordinary
// document flow at the end of the rail.
test("carried (Task 5 review): the resolved/orphaned group is never absolutely positioned", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);

    await typeInto(page, "a paragraph whose thread will be resolved into the group");
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);
    const handle = blockHandleFor(s.rec, s.home, "a paragraph whose thread");
    const commented = zettel(["--agent", s.seat, "comment", s.rec, handle, "note"], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);
    const threadHandle = /thread (\S+)/.exec(commented.stdout)?.[1];
    expect(threadHandle).toBeTruthy();
    const resolved = zettel(["--agent", s.seat, "resolve", s.rec, threadHandle!], s.home);
    expect(resolved.status, resolved.stderr || resolved.stdout).toBe(0);

    // THE GROUP IS OPENED FROM THE MASTHEAD, not from its own summary. 5ba9957 moved the count
    // line into the fixed comment controls (`aria-controls="rail-resolved-group"`) and made the
    // `<details>`'s native summary screen-reader-only (`.rail-group summary` is the 1px clip in
    // newsprint.css). A collapsed group is therefore a real element with a ZERO-height box, which
    // is what this line's original `toBeVisible()` has been reporting as "hidden" ever since —
    // the group was always there, and the geometry below was always true; nothing ever expanded
    // it. Drive the affordance a reader actually has, then measure.
    await expect(page.locator(".rail-group")).toHaveCount(1, { timeout: 10_000 });
    await page.getByRole("button", { name: /^Show resolved comments/ }).click();
    await expect(page.locator(".rail-group")).toBeVisible();

    // In normal flow, not absolutely positioned: neither the `<details>` nor its `.rail-card`
    // children ever receive a `top`/`position:absolute` from the rail's placement pass (only the
    // OPEN cards do -- marginalia.ts's own loop only ever writes those two properties onto an
    // element found via `[data-thread="<open handle>"]`, never onto anything inside `.rail-group`).
    const details = page.locator(".rail-group");
    await expect(details).toHaveJSProperty("style.top", "");
    expect(await details.evaluate((el) => getComputedStyle(el).position)).not.toBe("absolute");
    const groupCard = details.locator(".rail-card").first();
    await expect(groupCard).toHaveJSProperty("style.top", "");
    expect(await groupCard.evaluate((el) => getComputedStyle(el).position)).not.toBe("absolute");

    // At the END of the rail: the last child of #rail is the group, not an open card sorted
    // past it.
    const lastChildClass = await page.locator("#rail").evaluate((el) => el.lastElementChild?.className ?? "");
    expect(lastChildClass).toContain("rail-group");
  } finally {
    await s.stop();
  }
});

// ---- CARRIED GATE (Task 5's review): a long rail on a tall record --------------------------
//
// `#rail` is `position: absolute` in DOCUMENT space with no scroll region of its own (rail's own
// CSS doc comment). A card anchored far down a tall record is reached by ordinary PAGE scroll,
// not a second, independent scroll position -- this builds a record tall enough to need that and
// checks a late card lands beside its own text once the reader scrolls there, rather than
// clipped at an old viewport-relative position or stranded off top-left.
test("carried (Task 5 review): a late anchor on a tall record is reached by page scroll, not clipped or stranded", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);

    // 40 short, distinct paragraphs -- comfortably taller than any one viewport.
    const paras = Array.from({ length: 40 }, (_, i) => `paragraph number ${i} of the tall record`);
    const before = txnNames(s.rec);
    const appended = zettel(["--agent", s.seat, "append", s.rec, paras.join("\n\n")], s.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(before.length);
    await expect(page.locator("#editor")).toContainText("paragraph number 35 of the tall record", { timeout: 10_000 });

    const handle = blockHandleFor(s.rec, s.home, "paragraph number 35 of the tall record");
    const commented = zettel(["--agent", s.seat, "comment", s.rec, handle, "note"], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);
    await expect(page.locator(".rail-card")).toHaveCount(1, { timeout: 10_000 });

    // Scroll the late anchor's own paragraph into view (ordinary page scroll -- there is no
    // second scroll container to target).
    await page.locator("#editor p", { hasText: "paragraph number 35" }).scrollIntoViewIfNeeded();
    await page.waitForTimeout(300); // let the browser settle the scroll before measuring

    const anchorRect = await page.locator("#editor p", { hasText: "paragraph number 35" }).boundingBox();
    const cardRect = await page.locator(".rail-card").first().boundingBox();
    expect(anchorRect).toBeTruthy();
    expect(cardRect).toBeTruthy();

    const viewport = page.viewportSize()!;
    // NOT clipped: the card is inside the visible viewport...
    expect(cardRect!.y, `card top ${cardRect!.y} is above the viewport`).toBeGreaterThanOrEqual(-2);
    expect(cardRect!.y, `card bottom ${cardRect!.y + cardRect!.height} is below the viewport`)
      .toBeLessThanOrEqual(viewport.height + 2);
    // ...and NOT stranded at some stale top-left origin: its vertical center sits close to the
    // anchor paragraph's own vertical center (both measured in the SAME, current viewport).
    const cardCenter = cardRect!.y + cardRect!.height / 2;
    const anchorCenter = anchorRect!.y + anchorRect!.height / 2;
    expect(Math.abs(cardCenter - anchorCenter), `card center ${cardCenter} vs anchor center ${anchorCenter}`).toBeLessThan(200);
  } finally {
    await s.stop();
  }
});

// ---- CARRIED GATE (Task 9's review): a genuine-but-zero rect ------------------------------
//
// The floating toolbar's guard checks whether `getBoundingClientRect` returns a usable rect,
// not merely whether the method exists. If a real, non-collapsed selection's Range ever
// measured (0,0,0,0) in Blink, the "Comment" button would render at the viewport's literal
// top-left corner instead of near the selection. Three real-Chromium attempts to produce that
// case (each measured, not assumed):
//
//   1. A trailing space at a `white-space: pre-wrap` soft-wrap boundary (the mechanism this
//      surface's own CSS doc comment names for the CARET case) -- real rect, ~4.6px wide, never
//      zero.
//   2. A selection spanning ONLY the document's leading empty paragraph's marker (a `<br>`, no
//      printable glyph) -- width 0, but top/bottom non-zero (the line's own height, ~22px).
//   3. A zero-width space (U+200B) between two words -- width 0, but again top/bottom non-zero.
//
// In every case Blink still returns the enclosing LINE BOX's height even when the glyph itself
// has none. This is an HONEST "could not reproduce": the code's own defect (existence-only
// checking) is real and stands as written, but no selection built here forced Blink to return a
// wholly-degenerate rect for a NON-collapsed Range. This test asserts the three measured
// candidates directly, so the negative result is itself pinned by real numbers rather than
// merely claimed in a comment.
test("carried (Task 9 review): could not reproduce a genuinely all-zero Range rect in real Chromium (documented, not faked)", async ({ page }) => {
  const s = await startSession();
  try {
    await page.setViewportSize({ width: 400, height: 800 });
    await page.goto(s.url);
    await waitUntilReady(page);

    const appended = zettel(["--agent", s.seat, "append", s.rec, "aaaaaaaaaa bbbbbbbbbb cccccccccc dddddddddd eeeeeeeeee ffffffffff"], s.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);
    await expect(page.locator("#editor")).toContainText("aaaaaaaaaa", { timeout: 10_000 });

    // Attempt 1: every space in a wrapped paragraph under `white-space: pre-wrap`.
    const spaceRects = await page.evaluate(() => {
      const p = [...document.querySelectorAll("#editor p")].find((x) => (x.textContent ?? "").includes("aaaaaaaaaa"))!;
      const t = p.firstChild as Text;
      const out: { top: number; bottom: number; width: number }[] = [];
      for (let i = 0; i < t.data.length; i++) {
        if (t.data[i] !== " ") continue;
        const r = document.createRange();
        r.setStart(t, i); r.setEnd(t, i + 1);
        const rect = r.getBoundingClientRect();
        out.push({ top: rect.top, bottom: rect.bottom, width: rect.width });
      }
      return out;
    });
    expect(spaceRects.length).toBeGreaterThan(0);
    for (const r of spaceRects) {
      expect(r.top === 0 && r.bottom === 0, `a wrap-boundary space measured fully zero: ${JSON.stringify(r)}`).toBe(false);
    }

    // Attempt 2: the leading empty paragraph's own marker-only span.
    const emptyParaRect = await page.evaluate(() => {
      const br = document.querySelector("#editor p br")!;
      const r = document.createRange();
      r.setStartBefore(br); r.setEndAfter(br);
      const rect = r.getBoundingClientRect();
      return { collapsed: r.collapsed, top: rect.top, bottom: rect.bottom, width: rect.width };
    });
    expect(emptyParaRect.collapsed, "the marker-only range must be non-collapsed for this attempt to be on-topic").toBe(false);
    expect(emptyParaRect.top === 0 && emptyParaRect.bottom === 0, `the marker-only range measured fully zero: ${JSON.stringify(emptyParaRect)}`).toBe(false);

    // Attempt 3: a zero-width space (U+200B) between two words.
    await page.locator("#editor").click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("zwsp:one​two", { delay: 5 });
    await expect(page.locator("#editor")).toContainText("zwsp:one", { timeout: 10_000 });
    const zwspRect = await page.evaluate(() => {
      const p = [...document.querySelectorAll("#editor p")].find((x) => (x.textContent ?? "").includes("zwsp:one"))!;
      const t = [...p.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").includes("zwsp:one")) as Text;
      const idx = t.data.indexOf("​");
      const r = document.createRange();
      r.setStart(t, idx); r.setEnd(t, idx + 1);
      const rect = r.getBoundingClientRect();
      return { collapsed: r.collapsed, top: rect.top, bottom: rect.bottom, width: rect.width };
    });
    expect(zwspRect.collapsed).toBe(false);
    expect(zwspRect.top === 0 && zwspRect.bottom === 0, `the zero-width-space range measured fully zero: ${JSON.stringify(zwspRect)}`).toBe(false);
  } finally {
    await s.stop();
  }
});

// ---- CARRIED GATE: the whole scene, once -----------------------------------
//
// Open a thread from a mouse selection, reply to it, resolve it, and confirm the rail's group
// line reads with the counts that follow -- one test, end to end, in a real browser.
test("carried: the whole scene end to end -- select, comment, reply, resolve, the group line agrees", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);

    const sentence = "Somewhere in this sentence a phrase gets its own thread";
    await typeInto(page, sentence);
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);

    const phrase = "gets its own thread";
    const { startX, startY, endX, endY } = await page.evaluate((needle) => {
      const p = [...document.querySelectorAll("#editor p")].find((x) => (x.textContent ?? "").includes(needle))!;
      const t = p.firstChild as Text;
      const from = t.data.indexOf(needle);
      const to = from + needle.length;
      const sr = (() => { const r = document.createRange(); r.setStart(t, from); r.setEnd(t, from + 1); return r.getBoundingClientRect(); })();
      const er = (() => { const r = document.createRange(); r.setStart(t, to - 1); r.setEnd(t, to); return r.getBoundingClientRect(); })();
      return { startX: sr.left, startY: sr.top + sr.height / 2, endX: er.right, endY: er.top + er.height / 2 };
    }, phrase);

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(endX, endY, { steps: 8 });
    await page.mouse.up();

    const commentButton = page.getByRole("button", { name: "Comment on selection" });
    await expect(commentButton).toBeVisible({ timeout: 5_000 });
    await commentButton.click();

    // Comment opened the pane on the new thread -- REPLY through the real composer.
    await expect(page.locator("#pane")).toBeVisible();
    const composerInput = page.locator(".composer-input");
    await composerInput.click();
    await page.keyboard.type("a reply from the whole-scene gate", { delay: 15 });

    // THE SPACE GATE. `.composer-input` had no `white-space: pre-wrap` from c39c931 -- when it
    // stopped being a <textarea> and became a mounted editor -- until the margin-editor slice.
    // Chromium collapsed each trailing space to zero width and `getTargetRanges()` then
    // reported the pre-space offset for the next keystroke, so every space was dropped: this
    // very sentence reached the record as "areplyfromthewhole-scenegate". Asserted on the
    // SCREEN as well as in the record below, so a regression says which half broke.
    await expect(composerInput).toHaveText("a reply from the whole-scene gate");
    // `toHaveText` NORMALIZES whitespace, so on its own it observes interior collapse (the
    // failure mode above) but NOT a trailing-space-only regression -- and a gate must be able
    // to observe the failure mode it guards. The retry does the waiting; this exact read does
    // the guarding. Two lines, both modes covered, instead of a documented gap.
    expect(await composerInput.textContent()).toBe("a reply from the whole-scene gate");

    await page.locator(".composer-send").click();
    await expect.poll(
      () => zettel(["read", s.rec, "--comments"], s.home).stdout.includes("a reply from the whole-scene gate"),
      { timeout: 10_000 },
    ).toBe(true);

    // And the field is empty afterwards. This is also the matcher-shape check for the three
    // repaired assertions elsewhere in this file: `.composer-input` is a contenteditable div,
    // so `toHaveValue` -- which is what those carried since c39c931 -- silently never applied.
    // Those three tests cannot currently run (they die at a `zettel` CLI seat line, see
    // docs/cli-seat-tty-gate-finding.md), so this green test is where the replacement shape is
    // proven against real Chromium.
    await expect(composerInput).toHaveText("");

    // RESOLVE through the pane's own lifecycle action (Task 6), not the CLI -- the point of
    // "once, end to end" is that every step goes through the surface a reader actually uses.
    const resolveButton = page.getByRole("button", { name: "Resolve thread" });
    await expect(resolveButton).toBeVisible();
    await resolveButton.click();

    // RESOLVING RETURNS TO THE LIST, it does not dismiss the pane. The thread was a frame pushed
    // onto the Comments root, so finishing with it pops -- and what the reader lands on is the
    // roster they were working through, with this thread moved into its Resolved tab. Shutting
    // the pane here would have been the old one-occupant behaviour, where a thread WAS the pane.
    await expect(page.locator("#pane")).toHaveClass(/is-open/);
    await expect(page.locator("#pane-stack-header .pane-stack-title")).toHaveText("Comments");
    await expect(page.locator(".zthread-active")).toHaveCount(0);
    await page.locator(".comments-tab", { hasText: "Resolved" }).click();
    await expect(page.locator(".comments-row.is-resolved")).toHaveCount(1);

    // The rail's group line reads with the counts that follow: one resolved, zero orphaned --
    // this thread is the only one, and it was resolved, not orphaned.
    await expect(page.locator(".rail-group summary")).toHaveText("1 resolved · 0 orphaned", { timeout: 10_000 });

    // The record itself agrees: resolved (not deleted), and the reply is there.
    const finalRead = zettel(["read", s.rec, "--comments"], s.home).stdout;
    expect(finalRead).toContain("[resolved]");
    expect(finalRead).toContain("a reply from the whole-scene gate");
    const m = /“([^”]*)”/.exec(finalRead);
    expect(m![1]).toBe(phrase);
  } finally {
    await s.stop();
  }
});

// ---- FINDING 2 (final whole-branch review): a refused write is no longer silent -----------
//
// writes.ts's `ensureFlushed` guard throws when `scheduler.pendingCount() > 0` survives a
// flush -- the signal that an IME composition is (likely) still open. That only happens for
// real when an "edit"-origin commit is sitting in the scheduler's ~500ms idle window AND
// composing is true (commit-scheduler.ts's `flush()` is then a deliberate, never-rescheduled
// no-op -- see its own doc comment). Reproduced here without a real IME: type one character
// into `#editor` (lands in the pending queue, timer running) and IMMEDIATELY dispatch a real
// `compositionstart` on the SAME element -- the exact event main.ts's own listener (registered
// after `.mount()`) is wired to. Once `composing` is true the pending edit stays stuck
// (unaffected by whether the timer already fired), so the timing here is not a race: clicking
// Send now, at any point before `compositionend`, reliably hits the guard.
test("FINDING 2: a refused write shows a visible banner and leaves the composer's draft intact", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);

    await typeInto(page, "a paragraph a thread will anchor to");
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);
    const handle = blockHandleFor(s.rec, s.home, "a paragraph a thread");
    const commented = zettel(["--agent", s.seat, "comment", s.rec, handle, "opening note"], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);

    await expect(page.locator(".rail-card")).toHaveCount(1, { timeout: 10_000 });
    await page.locator(".rail-card").first().click();
    await expect(page.locator("#pane")).toBeVisible();

    // RED-FIRST PROOF (recorded in final-fix-report.md): against the pre-fix code, this same
    // sequence throws an uncaught `Error` inside the composer's click handler -- the banner
    // below never appears, and `#alarm` stays hidden the whole test, which is exactly the
    // "reader clicks Resolve/Send and nothing happens at all" defect the finding names.
    const composerInput = page.locator(".composer-input");
    await composerInput.click();
    await page.keyboard.type("a draft that must not be lost", { delay: 15 });

    // Put the MAIN editor's commit-scheduler into "pending work survives a flush" -- an
    // ordinary keystroke there (an "edit"-origin commit lands in the shared scheduler every
    // writer verb flushes first), followed at once by a real `compositionstart` on the same
    // host, before its ~500ms idle timer can drain it. The Margin stays open: the dock has no
    // scrim and the document is deliberately a live editing surface beside it.
    await page.locator("#editor").click();
    await page.keyboard.press("End");
    await page.keyboard.type("Z", { delay: 5 });
    await page.locator("#editor").evaluate((el) => el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
    await expect(page.locator("#pane")).toBeVisible();
    await expect(composerInput).toHaveText("a draft that must not be lost");
    await expect(page.locator(".composer-send")).toBeHidden();

    await expect(page.locator("#alarm")).toBeHidden();
    await composerInput.click();
    await page.locator(".composer-send").click();

    await expect(page.locator("#alarm")).toBeVisible({ timeout: 2_000 });
    await expect(page.locator("#alarm")).toContainText(/finish|try again/i);
    // The banner explains itself in the reader's own terms -- never the raw thrown message
    // (writes.ts's own wording, "refusing to mint against a doc...").
    await expect(page.locator("#alarm")).not.toContainText("refusing to mint");
    // THE DRAFT SURVIVES: composer.ts's `doSend` only clears the textarea AFTER `onSend`
    // returns normally -- the refusal re-thrown out of main.ts's `onSend` wrapper (so the
    // draft is not silently discarded) means that line never runs.
    await expect(composerInput).toHaveText("a draft that must not be lost");

    // The record never saw the reply either -- consistent with "no data is lost, but nothing
    // was filed": the CLI's own reader agrees no reply landed.
    const midRead = zettel(["read", s.rec, "--comments"], s.home).stdout;
    expect(midRead).not.toContain("a draft that must not be lost");

    // End the (synthetic) composition and retry -- the SAME successful write that follows
    // clears the banner on its own (main.ts's `reportRefusal` doc comment: any successful
    // `post` -> `drain` -> `setHealthy()` already hides `#alarm`, no separate un-set needed).
    await page.locator("#editor").evaluate((el) => el.dispatchEvent(new CompositionEvent("compositionend", { data: "", bubbles: true })));
    await page.locator(".composer-send").click();
    await expect(composerInput).toHaveText("");
    await expect(page.locator("#alarm")).toBeHidden({ timeout: 10_000 });
    await expect.poll(
      () => zettel(["read", s.rec, "--comments"], s.home).stdout.includes("a draft that must not be lost"),
      { timeout: 10_000 },
    ).toBe(true);
  } finally {
    await s.stop();
  }
});
