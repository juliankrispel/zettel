import { test, expect, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { mentionedSeats } from "@zettel/marginalia";

// TASK 11: THE CHROMIUM GATES FOR THE CONVERSATION SURFACE (G3, G5-ii, G7 + four gates carried
// forward from earlier reviews). jsdom reports every rect as zero and never moves real focus,
// so geometry (G3, carried gates 4/5/6) and caret-after-click (G5-ii) are only CLAIMS until a
// real browser runs them. G7 additionally checks that the CLI -- a second, independent reader
// of the same record -- agrees with what the browser just wrote.
//
// Harness: copied from ../e2e/surface.e2e.ts (free-port helper, `zettel` spawner, butler+surface
// startup via `startSession`) rather than imported, because that file exports nothing -- see its
// own top-of-file comment for why each test there starts its own pair of servers over its own
// temp record. Kept byte-for-byte identical in shape (same PTY-vs-`--agent` fallback, same
// degraded-gate annotation) so this file does not become a second, drifting harness.
const PTY_AVAILABLE = process.platform === "darwin";

const HERE = dirname(fileURLToPath(import.meta.url));
const TOOLS = dirname(dirname(HERE));
const CLI_ENTRY = join(TOOLS, "zettel-cli", "src", "index.ts");
const BUTLER_ENTRY = join(TOOLS, "butler", "src", "index.ts");
const NEWSPRINT_SERVE = join(TOOLS, "newsprint", "web", "serve.mjs");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const freePort = (): Promise<number> =>
  new Promise((res, rej) => {
    const s = createServer();
    s.on("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });

const waitFor = async (url: string, ms = 20_000): Promise<void> => {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      await fetch(url);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error(`nothing came up at ${url}`);
      await new Promise((r) => setTimeout(r, 150));
    }
  }
};

const zettel = (args: string[], cwd: string, env: NodeJS.ProcessEnv = {}) =>
  spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd, encoding: "utf8",
    env: { ...process.env, ZETTEL_AGENT: "", XDG_CONFIG_HOME: join(cwd, "xdg"), ...env },
  });

const txnNames = (rec: string): string[] => {
  const out: string[] = [];
  const walk = (d: string, prefix: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(d, e.name), rel);
      else if (e.name.endsWith(".json")) out.push(rel);
    }
  };
  walk(join(rec, "txns"), "");
  return out.sort();
};

interface Session {
  readonly rec: string;
  readonly home: string;
  readonly url: string;
  readonly butlerUrl: string;
  readonly butler: ChildProcess;
  readonly surface: ChildProcess;
  stop(): void;
}

const initByPrompt = (home: string, rec: string): string => {
  const feed = `{ sleep 0.4; printf 'Julian Krispel\\n'; sleep 0.6; printf '\\n'; sleep 0.6; }`;
  const cmd = `${feed} | script -q /dev/null node --import ${JSON.stringify(TSX_LOADER)} ${JSON.stringify(CLI_ENTRY)} init ${JSON.stringify(rec)}`;
  const r = spawnSync("/bin/sh", ["-c", cmd], {
    cwd: home, encoding: "utf8",
    env: { ...process.env, ZETTEL_AGENT: "", XDG_CONFIG_HOME: join(home, "xdg") },
  });
  const both = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  expect(both, both).toMatch(/Write as "julian-krispel"\?/);
  expect(both, both).toMatch(/seat {8}: julian-krispel/);
  return "julian-krispel";
};

const startSession = async (): Promise<Session> => {
  const home = mkdtempSync(join(tmpdir(), "newsprint-conv-e2e-"));
  const rec = join(home, "r.zettel");
  let seat: string;
  if (PTY_AVAILABLE) {
    seat = initByPrompt(home, rec);
  } else {
    const why = `DEGRADED: the record was born with --agent, not the interactive prompt -- see ` +
      `surface.e2e.ts's own startSession for the full reasoning (platform script(1) flag drift).`;
    console.warn(`\n!! ${why}\n`);
    test.info().annotations.push({ type: "degraded", description: why });
    expect(zettel(["init", rec, "--agent", "julian-krispel"], home).status).toBe(0);
    seat = "julian-krispel";
  }

  const bport = await freePort();
  const sport = await freePort();
  const butler = spawn("node", ["--import", TSX_LOADER, BUTLER_ENTRY, rec, String(bport)], {
    stdio: "ignore", env: { ...process.env, PORT: String(bport) },
  });
  const surface = spawn("node", [NEWSPRINT_SERVE], {
    stdio: "ignore", cwd: join(TOOLS, "newsprint"), env: { ...process.env, PORT: String(sport) },
  });
  await waitFor(`http://127.0.0.1:${bport}/doc`);
  await waitFor(`http://127.0.0.1:${sport}/index.html`);

  return {
    rec, home,
    butlerUrl: `http://127.0.0.1:${bport}`,
    url: `http://127.0.0.1:${sport}/?butler=${encodeURIComponent(`http://127.0.0.1:${bport}`)}&agent=${encodeURIComponent(seat)}`,
    butler, surface,
    stop: () => {
      butler.kill("SIGKILL");
      surface.kill("SIGKILL");
      rmSync(home, { recursive: true, force: true });
    },
  };
};

const typeInto = async (page: Page, text: string): Promise<void> => {
  await page.locator("#editor").click();
  await page.keyboard.type(text, { delay: 20 });
};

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
    await expect(page.locator("#masthead")).toHaveText("julian-krispel");

    // Long enough to wrap across several lines at the default viewport width, with a markdown
    // link over words 10-12 -- strictly inside the anchor, touching neither edge.
    const words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india"];
    const linked = "[juliet kilo lima](https://example.com/mid)";
    const tail = ["mike", "november", "oscar", "papa", "quebec", "romeo", "sierra", "tango",
      "uniform", "victor", "whiskey", "xray", "yankee", "zulu", "alphatwo", "bravotwo", "charlietwo", "deltatwo"];
    const para = [...words, linked, ...tail].join(" ");
    const before = txnNames(s.rec);
    expect(zettel(["append", s.rec, para], s.home).status).toBe(0);

    // The page was already booted BEFORE this txn landed -- the SSE `/events` connection
    // (main.ts's `connect()`) delivers it live, so the paint this gate measures is a fresh
    // post-boot repaint, never the stale one-time layout `#booting`'s own (soon-hidden) line
    // leaves behind on the very first synchronous paint (measured separately; see this file's
    // final report for the numbers -- staying clear of that timing pitfall is why every gate
    // below keeps ONE page open across its whole test rather than reloading after each write).
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(before.length);
    await expect(page.locator("#editor")).toContainText("juliet kilo lima", { timeout: 10_000 });

    const handle = blockHandleFor(s.rec, s.home, "alpha bravo charlie");
    expect(zettel(["comment", s.rec, handle, "note"], s.home).status).toBe(0);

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
    s.stop();
  }
});

// ---- G5-ii: THE CARET AFTER SEND -------------------------------------------
//
// jsdom's version of this gate was vacuous: jsdom's synthetic `click()` never moves real focus,
// so "the caret stayed in the composer" held whether or not the code actually returned focus to
// the textarea after Send. This is the version that means something: a real mousedown/mouseup/
// click on `.composer-send` in real Chromium, then REAL keystrokes (`page.keyboard.type`, which
// goes wherever the OS says focus currently is -- it does not target an element the test names).
test("G5-ii: after clicking Send, real keystrokes land in the composer, not the document", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);
    await expect(page.locator("#masthead")).toHaveText("julian-krispel");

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
    expect(zettel(["comment", s.rec, handle, "opening note"], s.home).status).toBe(0);

    await expect(page.locator(".rail-card")).toHaveCount(1, { timeout: 10_000 });
    await page.locator(".rail-card").first().click();
    await expect(page.locator("#pane")).toBeVisible();

    const editorTextBefore = await page.locator("#editor").evaluate((el) => el.textContent ?? "");

    const composerInput = page.locator(".composer-input");
    await composerInput.click();
    await page.keyboard.type("a real draft, typed with real keystrokes", { delay: 15 });
    await page.locator(".composer-send").click();

    // The draft is sent (textarea cleared) -- and, per composer.ts's own contract, focus
    // returns to the textarea synchronously in the SAME click handler.
    await expect(composerInput).toHaveValue("");

    // Real further keystrokes, with NO explicit re-focus call of this test's own -- if Send's
    // click knocked focus out to the document/editor (or nowhere), this is where it would show.
    await page.keyboard.type("x", { delay: 15 });

    await expect(composerInput).toHaveValue("x");
    const editorTextAfter = await page.locator("#editor").evaluate((el) => el.textContent ?? "");
    expect(editorTextAfter, "the keystroke leaked into the document instead of the composer").toBe(editorTextBefore);

    await expect.poll(
      () => zettel(["read", s.rec, "--comments"], s.home).stdout.includes("a real draft, typed with real keystrokes"),
      { timeout: 10_000 },
    ).toBe(true);
  } finally {
    s.stop();
  }
});

test("clicking a text anchor opens its comment thread without duplicating the quote in the rail", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);
    await expect(page.locator("#masthead")).toHaveText("julian-krispel");

    const sentence = "a paragraph whose anchored text should be the only quote";
    await typeInto(page, sentence);
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);

    const handle = blockHandleFor(s.rec, s.home, "anchored text should");
    expect(zettel(["comment", s.rec, handle, "opening note"], s.home).status).toBe(0);

    const card = page.locator(".rail-card").first();
    await expect(card).toHaveCount(1, { timeout: 10_000 });
    await expect(card, "the rail indicator is metadata, not a duplicate quote").not.toContainText("anchored text should");
    const threadHandle = await card.getAttribute("data-thread");
    expect(threadHandle).toBeTruthy();

    await page.locator(`[class~="zthread-${threadHandle}"]`).first().click();
    await expect(page.locator("#pane")).toBeVisible();
    await expect(page.locator(".pane-excerpt")).toContainText(sentence);
  } finally {
    s.stop();
  }
});

test("mentions UX: a never-written watcher appears in the menu, mints visibly, and wakes", async ({ page }) => {
  const s = await startSession();
  const watcherSeat = "cc/newsprint-fresh-watch";
  const watcher = spawn("node", [
    "--import", TSX_LOADER, CLI_ENTRY,
    "--agent", watcherSeat,
    "--butler", s.butlerUrl,
    "watch", s.rec,
  ], {
    cwd: s.home,
    env: { ...process.env, ZETTEL_AGENT: "", XDG_CONFIG_HOME: join(s.home, "xdg") },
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
    await expect(page.locator("#masthead")).toHaveText("julian-krispel");
    await typeInto(page, "a paragraph that needs an agent");
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);

    const handle = blockHandleFor(s.rec, s.home, "a paragraph that needs");
    expect(zettel(["comment", s.rec, handle, "opening note"], s.home).status).toBe(0);
    await expect(page.locator(".rail-card")).toHaveCount(1, { timeout: 10_000 });
    await page.locator(".rail-card").first().click();

    const input = page.locator(".composer-input");
    await input.click();
    await page.keyboard.type("@cc/news", { delay: 10 });
    const menuRow = page.locator(".mention-menu button", { hasText: watcherSeat });
    await expect(menuRow).toBeVisible({ timeout: 10_000 });
    await menuRow.click();
    await expect(input).toHaveValue(`@${watcherSeat} `);
    await expect(page.locator(".composer-mention.minted")).toHaveText(`@${watcherSeat}`);
    await page.keyboard.type("please look", { delay: 10 });
    await page.locator(".composer-send").click();

    await expect(page.locator(".turn-body .mention", { hasText: `@${watcherSeat}` })).toBeVisible({ timeout: 10_000 });
    expect(seatsSummoned(s.rec)).toContain(watcherSeat);
    await expect.poll(() => watcherOut.includes(`awaiting ${watcherSeat}`), { timeout: 10_000 }).toBe(true);
  } finally {
    watcher.kill("SIGKILL");
    s.stop();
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
    await expect(page.locator("#masthead")).toHaveText("julian-krispel");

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

    const affordance = page.locator(".selection-comment-affordance");
    await expect(affordance).toBeVisible({ timeout: 5_000 });
    await affordance.click();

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
    s.stop();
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
    await expect(page.locator("#masthead")).toHaveText("julian-krispel");

    await typeInto(page, "a paragraph whose thread will be resolved into the group");
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);
    const handle = blockHandleFor(s.rec, s.home, "a paragraph whose thread");
    const commented = zettel(["comment", s.rec, handle, "note"], s.home);
    expect(commented.status).toBe(0);
    const threadHandle = /thread (\S+)/.exec(commented.stdout)?.[1];
    expect(threadHandle).toBeTruthy();
    expect(zettel(["resolve", s.rec, threadHandle!], s.home).status).toBe(0);

    await expect(page.locator(".rail-group")).toBeVisible({ timeout: 10_000 });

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
    s.stop();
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
    await expect(page.locator("#masthead")).toHaveText("julian-krispel");

    // 40 short, distinct paragraphs -- comfortably taller than any one viewport.
    const paras = Array.from({ length: 40 }, (_, i) => `paragraph number ${i} of the tall record`);
    const before = txnNames(s.rec);
    expect(zettel(["append", s.rec, paras.join("\n\n")], s.home).status).toBe(0);
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(before.length);
    await expect(page.locator("#editor")).toContainText("paragraph number 35 of the tall record", { timeout: 10_000 });

    const handle = blockHandleFor(s.rec, s.home, "paragraph number 35 of the tall record");
    expect(zettel(["comment", s.rec, handle, "note"], s.home).status).toBe(0);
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
    s.stop();
  }
});

// ---- CARRIED GATE (Task 9's review): a genuine-but-zero rect ------------------------------
//
// `selection-comment.ts`'s guard checks whether `getBoundingClientRect` EXISTS, not whether it
// returned a USABLE rect -- if a real, non-collapsed selection's Range ever measured (0,0,0,0) in
// Blink, the "Comment" button would render at the viewport's literal top-left corner instead of
// near the selection. Three real-Chromium attempts to produce that case (each measured, not
// assumed):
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
    await expect(page.locator("#masthead")).toHaveText("julian-krispel");

    expect(zettel(["append", s.rec, "aaaaaaaaaa bbbbbbbbbb cccccccccc dddddddddd eeeeeeeeee ffffffffff"], s.home).status).toBe(0);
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
    s.stop();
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
    await expect(page.locator("#masthead")).toHaveText("julian-krispel");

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

    const affordance = page.locator(".selection-comment-affordance");
    await expect(affordance).toBeVisible({ timeout: 5_000 });
    await affordance.click();

    // Comment opened the pane on the new thread -- REPLY through the real composer.
    await expect(page.locator("#pane")).toBeVisible();
    await page.locator(".composer-input").click();
    await page.keyboard.type("a reply from the whole-scene gate", { delay: 15 });
    await page.locator(".composer-send").click();
    await expect.poll(
      () => zettel(["read", s.rec, "--comments"], s.home).stdout.includes("a reply from the whole-scene gate"),
      { timeout: 10_000 },
    ).toBe(true);

    // RESOLVE through the pane's own lifecycle action (Task 6), not the CLI -- the point of
    // "once, end to end" is that every step goes through the surface a reader actually uses.
    const resolveButton = page.locator(".pane-action", { hasText: "Resolve" });
    await expect(resolveButton).toBeVisible();
    await resolveButton.click();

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
    s.stop();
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
    await expect(page.locator("#masthead")).toHaveText("julian-krispel");

    await typeInto(page, "a paragraph a thread will anchor to");
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);
    const handle = blockHandleFor(s.rec, s.home, "a paragraph a thread");
    expect(zettel(["comment", s.rec, handle, "opening note"], s.home).status).toBe(0);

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
    // host, before its ~500ms idle timer can drain it. Close the pane first: the Study pane's
    // scrim correctly blocks pointer clicks into the editor while a thread is open, and this
    // gate is about the write refusal path, not about clicking through that modal layer.
    await page.locator(".pane-close").click();
    await page.locator("#editor").click();
    await page.keyboard.press("End");
    await page.keyboard.type("Z", { delay: 5 });
    await page.locator("#editor").evaluate((el) => el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
    await page.locator(".rail-card").first().click();
    await expect(composerInput).toHaveValue("a draft that must not be lost");

    await expect(page.locator("#alarm")).toBeHidden();
    await page.locator(".composer-send").click();

    await expect(page.locator("#alarm")).toBeVisible({ timeout: 2_000 });
    await expect(page.locator("#alarm")).toContainText(/finish|try again/i);
    // The banner explains itself in the reader's own terms -- never the raw thrown message
    // (writes.ts's own wording, "refusing to mint against a doc...").
    await expect(page.locator("#alarm")).not.toContainText("refusing to mint");
    // THE DRAFT SURVIVES: composer.ts's `doSend` only clears the textarea AFTER `onSend`
    // returns normally -- the refusal re-thrown out of main.ts's `onSend` wrapper (so the
    // draft is not silently discarded) means that line never runs.
    await expect(composerInput).toHaveValue("a draft that must not be lost");

    // The record never saw the reply either -- consistent with "no data is lost, but nothing
    // was filed": the CLI's own reader agrees no reply landed.
    const midRead = zettel(["read", s.rec, "--comments"], s.home).stdout;
    expect(midRead).not.toContain("a draft that must not be lost");

    // End the (synthetic) composition and retry -- the SAME successful write that follows
    // clears the banner on its own (main.ts's `reportRefusal` doc comment: any successful
    // `post` -> `drain` -> `setHealthy()` already hides `#alarm`, no separate un-set needed).
    await page.locator("#editor").evaluate((el) => el.dispatchEvent(new CompositionEvent("compositionend", { data: "", bubbles: true })));
    await page.locator(".composer-send").click();
    await expect(composerInput).toHaveValue("");
    await expect(page.locator("#alarm")).toBeHidden({ timeout: 10_000 });
    await expect.poll(
      () => zettel(["read", s.rec, "--comments"], s.home).stdout.includes("a draft that must not be lost"),
      { timeout: 10_000 },
    ).toBe(true);
  } finally {
    s.stop();
  }
});
