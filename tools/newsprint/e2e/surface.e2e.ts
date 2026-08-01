import { test, expect, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// THE TWO GATES THAT NEED A REAL BROWSER.
//
//   1. A stranger answers "Who are you?" with `Julian Krispel`, confirms the normalized seat,
//      and the live editor round-trips a keystroke end-to-end into the record.
//   6. The butler is killed mid-session; the surface tells the human, on screen, within one
//      commit cycle — rather than console.error-ing while the editor keeps taking keystrokes.
//
// Neither is expressible in jsdom: gate 1 is a keystroke through a contenteditable into a
// model-authoritative editor and out to an HTTP server, and gate 6 is what a person SEES.

// The pty half of gate 1 is macOS-only: `script(1)` takes `-q <file> <cmd…>` on BSD and
// `-qec "<cmd>" <file>` on util-linux. Off-darwin the record is born with `--agent` instead,
// which tests the SAME seat but skips the prompt conversation — so every test that falls back
// says so LOUDLY, in the run output and in the report annotations. A degraded gate that prints
// nothing is how a Linux CI silently loses gate 1's strongest form.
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
  readonly butler: ChildProcess;
  readonly surface: ChildProcess;
  stop(): void;
}

/**
 * GATE 1's FIRST HALF, done exactly as a stranger does it: the record is born through the REAL
 * interactive prompt, answered `Julian Krispel`, with a real terminal underneath (`script(1)`
 * allocates the pty; the prompt is TTY-only by design). The seat the rest of this file uses is
 * therefore the one the prompt proposed and a human confirmed — never one the test chose.
 */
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
  const home = mkdtempSync(join(tmpdir(), "newsprint-e2e-"));
  const rec = join(home, "r.zettel");
  let seat: string;
  if (PTY_AVAILABLE) {
    seat = initByPrompt(home, rec);
  } else {
    const why = `DEGRADED: the record was born with --agent, not the interactive prompt — ` +
      `script(1)'s pty flags differ on ${process.platform} (BSD '-q <file> <cmd>' vs util-linux ` +
      `'-qec "<cmd>" <file>'). Gate 1's prompt half did NOT run here; it is covered ` +
      `platform-independently by negotiateSeat's unit tests in tools/zettel-cli/test/seat-doors.test.ts.`;
    console.warn(`\n!! ${why}\n`);
    test.info().annotations.push({ type: "degraded", description: why });
    expect(zettel(["init", rec, "--agent", "julian-krispel"], home).status).toBe(0);
    seat = "julian-krispel";
  }

  const bport = await freePort();
  const sport = await freePort();
  // The same two entrypoints `zettel edit` spawns (tools/zettel-cli/src/paths.ts), started
  // here directly so the test holds each handle — which is the only way "kill the butler
  // mid-session" can be more than a metaphor.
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
    url:
      `http://127.0.0.1:${sport}/?butler=${encodeURIComponent(`http://127.0.0.1:${bport}`)}` +
      `&agent=${encodeURIComponent(seat)}&doc=${encodeURIComponent(rec)}`,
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
  await page.keyboard.type(text, { delay: 30 });
};

const waitUntilReady = async (page: Page): Promise<void> => {
  await expect(page.locator("#booting")).toBeHidden();
  await expect
    .poll(() => page.locator("#editor").evaluate((el) => el.isContentEditable), { timeout: 15_000 })
    .toBe(true);
};

/** Counters installed before any page script runs, so nothing the surface does escapes them. */
interface PostMeter { posts: number; inflight: number; maxInflight: number }
const meterPosts = (page: Page): Promise<void> =>
  page.addInitScript(() => {
    const w = window as unknown as { fetch: typeof fetch; __meter: PostMeter };
    w.__meter = { posts: 0, inflight: 0, maxInflight: 0 };
    const real = w.fetch.bind(window);
    w.fetch = ((...args: Parameters<typeof fetch>) => {
      const isPost = String(args[0] ?? "").includes("/txn?");
      if (isPost) {
        w.__meter.posts++;
        w.__meter.inflight++;
        w.__meter.maxInflight = Math.max(w.__meter.maxInflight, w.__meter.inflight);
      }
      return real(...args).finally(() => { if (isPost) w.__meter.inflight--; });
    }) as typeof fetch;
  });

const readMeter = (page: Page): Promise<PostMeter> =>
  page.evaluate(() => (window as unknown as { __meter: PostMeter }).__meter);

// ---- GATE 1 ----------------------------------------------------------------

test("a keystroke typed under the prompt-confirmed seat reaches the record and comes back", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);
    const before = txnNames(s.rec);

    await typeInto(page, "the stranger types this");

    // OUT: a new txn file, named for the confirmed seat, on disk.
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(before.length);
    const fresh = txnNames(s.rec).filter((n) => !before.includes(n));
    expect(fresh.every((n) => n.startsWith("julian-krispel.")), fresh.join(",")).toBe(true);

    // ...and the CLI — a different reader entirely — sees the text.
    const read = zettel(["read", s.rec], s.home);
    expect(read.stdout, `${read.stdout}${read.stderr}`).toContain("the stranger types this");

    // BACK: a fresh page load rebuilds the doc from the record and shows it. This is what
    // "round-trips end-to-end" means, and it is the assertion the old silent-discard bug
    // could never have passed.
    await page.goto(s.url);
    await expect(page.locator("#editor")).toContainText("the stranger types this");

    // Nothing was failing, so nothing was claimed to be.
    await expect(page.locator("#alarm")).toBeHidden();
  } finally {
    s.stop();
  }
});

// The reported defect, walked in the stranger's own path rather than a demo page:
// pasting into the editor `zettel edit` opens did nothing. `insertFromPaste` was
// not in the input matrix (../../../packages/view-dom/src/input.ts), so the surface
// declined the event, the browser pasted into the contenteditable behind the
// model's back, and the record never heard about it -- the text was gone at the
// next reconcile or the next page load.
//
// ../../../packages/view-dom/e2e/paste.e2e.ts proves the mount-level loop against a
// real clipboard; this proves the SAME keystroke reaches a real record through a
// real butler -- the thing the user was actually missing. Multi-line on purpose:
// blocks are where a paste can go wrong in ways a single line never shows.
test("pasted text reaches the record, blocks and all", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const s = await startSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);
    const before = txnNames(s.rec);

    await page.locator("#editor").click();
    await page.evaluate(() => navigator.clipboard.writeText("pasted first line\npasted second line"));
    await page.keyboard.press("ControlOrMeta+v");

    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(before.length);

    // The CLI -- a different reader entirely, with no DOM in it -- sees both lines,
    // which is only possible if the paste became a model transaction.
    const read = zettel(["read", s.rec], s.home);
    expect(read.stdout, `${read.stdout}${read.stderr}`).toContain("pasted first line");
    expect(read.stdout, `${read.stdout}${read.stderr}`).toContain("pasted second line");

    // And it survives a reload -- the property the old uncontrolled paste could
    // never have had, since nothing about it was ever written down.
    await page.goto(s.url);
    await expect(page.locator("#editor")).toContainText("pasted first line");
    await expect(page.locator("#editor")).toContainText("pasted second line");
    await expect(page.locator("#alarm")).toBeHidden();
  } finally {
    s.stop();
  }
});

test("`zettel edit` itself opens a surface that writes", async () => {
  // The verb the stranger actually runs, end to end: it spawns both servers, bakes the seat
  // into the URL, and that URL must be one the record server will accept writes from.
  const home = mkdtempSync(join(tmpdir(), "newsprint-edit-"));
  const rec = join(home, "r.zettel");
  expect(zettel(["init", rec, "--agent", "julian-krispel"], home).status).toBe(0);
  const bport = await freePort();
  const sport = await freePort();
  const edit = spawn("node", [
    "--import", TSX_LOADER, CLI_ENTRY, "edit", rec,
    "--port", String(sport), "--butler-port", String(bport), "--no-browser",
  ], {
    cwd: home, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ZETTEL_AGENT: "", XDG_CONFIG_HOME: join(home, "xdg"), ZETTEL_NO_BROWSER: "1" },
  });
  let out = "";
  edit.stdout?.on("data", (c: Buffer) => { out += c.toString(); });
  edit.stderr?.on("data", (c: Buffer) => { out += c.toString(); });
  try {
    await waitFor(`http://127.0.0.1:${sport}/index.html`);
    await waitFor(`http://127.0.0.1:${bport}/doc`);
    const url = /surface : (\S+)/.exec(out)?.[1];
    expect(url, `zettel edit must print the surface URL:\n${out}`).toBeTruthy();
    // The seat it baked in is one the record server accepts — the property that was false.
    const posted = await fetch(`http://127.0.0.1:${bport}/txn?name=${encodeURIComponent("julian-krispel.9999.json")}`, {
      method: "POST", body: '{"agent":"julian-krispel","ops":[],"range":"9999","seq":1,"v":1}',
    });
    expect(posted.status).toBe(201);
    expect(new URL(url!).searchParams.get("agent")).toBe("julian-krispel");
    expect(new URL(url!).searchParams.get("doc")).toBe(rec);
  } finally {
    edit.kill("SIGKILL");
    rmSync(home, { recursive: true, force: true });
  }
});

// ---- THE JS-LESS PAGE ------------------------------------------------------
//
// A surface that is editable before its bundle has booted is the worst member of the exit-0
// family: `contenteditable` needs no JavaScript, so the page renders, takes the caret, accepts a
// paragraph of someone's thinking, and drops all of it on refresh. Every safety net this file
// tests -- the alarm banner, the retry queue, `data-writes="failing"` -- is drawn by the very
// script that failed to load, so the failure is not merely unreported: it is unreportable.
//
// The bundle is blocked at the NETWORK, not by deleting a file, because that is the shape of
// every real cause: a 404 from a broken reference (which shipped), an offline cache, a CSP, a
// proxy. The assertions are on what the browser HONOURS (`isContentEditable`) and on what a real
// keyboard achieves (nothing), never on the attribute string -- an attribute can be present,
// absent, or overridden by an ancestor, and only one of those three questions matters.
test("with the bundle blocked, the surface refuses input instead of pretending", async ({ page }) => {
  const s = await startSession();
  try {
    await page.route("**/bundle.js", (route) => route.abort());
    await page.goto(s.url);

    const editor = page.locator("#editor");
    await expect(editor).toBeAttached();
    const before = await editor.innerHTML();
    const txnsBefore = txnNames(s.rec);

    // The browser's own answer, which is the one that decides whether keystrokes land.
    expect(
      await editor.evaluate((el) => el.isContentEditable),
      "the editor is editable with no editor behind it — every keystroke is lost on refresh",
    ).toBe(false);

    // ...and the same question asked with a keyboard. `force` because a non-editable div is
    // still clickable; the point is that focusing and typing changes nothing.
    await editor.click({ force: true });
    await page.keyboard.type("a paragraph nobody will ever see again", { delay: 10 });

    expect(await editor.innerHTML(), "typing into the dead surface changed the DOM").toBe(before);
    expect(txnNames(s.rec), "typing into the dead surface reached the record").toEqual(txnsBefore);

    // The page must also SAY so rather than looking like a slow load forever.
    await expect(page.locator("#booting")).toBeVisible();
  } finally {
    s.stop();
  }
});

// The paired positive, so the gate above cannot be satisfied by a surface that is never editable
// at all: with the bundle allowed to load, the same element becomes editable -- and it does so
// only once it is wired to the model, which is what makes typing into it mean something.
test("with the bundle loaded, the surface becomes editable and says it is ready", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);
    await expect
      .poll(() => page.locator("#editor").evaluate((el) => el.isContentEditable), { timeout: 15_000 })
      .toBe(true);
    await expect(page.locator("#booting")).toBeAttached();
    await expect(page.locator("#booting")).toBeHidden();
    await expect(page.locator("#record-tools")).toContainText(s.rec);
    await page.locator(".record-commands summary").click();
    await expect(page.locator(".record-command").nth(1)).toContainText(s.rec);
  } finally {
    s.stop();
  }
});

// ---- THE [OBJ] BOX ---------------------------------------------------------
//
// `zettel comment` files a thread as a `comment-thread` island in a `marginalia` block at the
// document's end. This surface registers no island types (text-only, this milestone), so an
// unregistered island renders as its raw placeholder: one U+FFFC OBJECT REPLACEMENT CHARACTER,
// which Chromium paints as a dotted box reading [OBJ]. That is what the owner saw under his own
// prose during the acceptance walk — the CLI's reading was clean, the record was correct, and
// only the browser disagreed, because `zettel read` skips the comment region and newsprint did
// not. Making `comment` REACHABLE from the CLI (`read --handles`, this branch) is what exposed
// it: before that, a CLI-only user could not obtain a block handle, so newsprint never met an
// island.
//
// This lives here rather than beside the jsdom gates because the defect is a PAINTED CHARACTER
// in a real browser, over a record built by the real CLI. It asserts on the rendered text, never
// on a class or an attribute.
const SENTINEL = "￼";

test("a record commented from the CLI renders in the browser with no object-replacement glyph", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);
    await typeInto(page, "Das ist ein schoener Zettel");
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);

    // The stranger's own path: `read --handles` for the handle, then `comment`. Both verbs, not
    // a hand-built record — the point is that the two readers agree about a record the SHIPPED
    // commands produced.
    const handles = zettel(["read", s.rec, "--handles"], s.home);
    const line = handles.stdout.split("\n").find((l) => l.includes("Zettel"));
    expect(line, `no handle line in:\n${handles.stdout}${handles.stderr}`).toBeTruthy();
    const handle = line!.trim().split(/\s+/)[0]!;
    const commented = zettel(["comment", s.rec, handle, "ein", "Kommentar"], s.home);
    expect(commented.status, `${commented.stdout}${commented.stderr}`).toBe(0);

    // THE CLI'S READING IS THE CONTROL: it was always clean, and stays clean.
    const read = zettel(["read", s.rec], s.home);
    expect(read.stdout).toContain("Das ist ein schoener Zettel");
    expect(read.stdout, "the CLI's body reading must never carry the sentinel").not.toContain(SENTINEL);

    // A FRESH LOAD, which is how the owner met the box: the surface re-derives the doc from the
    // record and renders it.
    await page.goto(s.url);
    await expect(page.locator("#editor")).toContainText("Das ist ein schoener Zettel");
    const painted = await page.locator("#editor").evaluate((el) => el.textContent ?? "");
    expect(painted, `the [OBJ] box is on screen: ${JSON.stringify(painted)}`).not.toContain(SENTINEL);
    // The prose is untouched by the filter — the whole visible document is exactly what was typed.
    expect(painted.trim()).toBe("Das ist ein schoener Zettel");

    // ...and the thread is still IN the record, reachable where it lives. Hidden, never deleted.
    const comments = zettel(["read", s.rec, "--comments"], s.home);
    expect(comments.stdout).toContain("ein Kommentar");

    // THE SURFACE STILL EDITS. A live keystroke on a record that carries an island must land in
    // the record and come back — a filter that hid the region by shifting the offsets the editor
    // writes through would corrupt exactly here.
    await typeInto(page, "!");
    await expect.poll(
      () => zettel(["read", s.rec], s.home).stdout.includes("Das ist ein schoener Zettel!"),
      { timeout: 10_000 },
    ).toBe(true);
    await page.goto(s.url);
    await expect(page.locator("#editor")).toContainText("Das ist ein schoener Zettel!");
    expect(await page.locator("#editor").evaluate((el) => el.textContent ?? "")).not.toContain(SENTINEL);
    // The comment survived the edit intact.
    expect(zettel(["read", s.rec, "--comments"], s.home).stdout).toContain("ein Kommentar");
    await expect(page.locator("#alarm")).toBeHidden();
  } finally {
    s.stop();
  }
});

// THE ONE GESTURE THAT COULD REACH THE HIDDEN REGION. The comment region sits immediately after
// the last body block in MODEL space while having no DOM at all, so a forward-delete at the end
// of the visible document is the keystroke that asks "what is after this?" — and if the answer
// crossed the curtain it would merge the region's marker away, spilling the thread island into
// the writer's own paragraph (and the [OBJ] box back onto the screen) with nothing on screen to
// explain it. A real browser derives the deleted span from the DOM, so the position it would
// need does not exist; this measures that rather than assuming it.
test("forward-delete at the end of the visible document cannot reach the hidden comment region", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);
    await typeInto(page, "Das ist ein schoener Zettel");
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);
    const line = zettel(["read", s.rec, "--handles"], s.home).stdout.split("\n").find((l) => l.includes("Zettel"))!;
    expect(zettel(["comment", s.rec, line.trim().split(/\s+/)[0]!, "ein", "Kommentar"], s.home).status).toBe(0);

    await page.goto(s.url);
    await expect(page.locator("#editor")).toContainText("Das ist ein schoener Zettel");
    await page.locator("#editor").click();
    // To the very end of the visible text, then ask for the character after it. Three times, so a
    // single absorbed keystroke cannot pass for a boundary.
    await page.keyboard.press("ControlOrMeta+ArrowDown");
    await page.keyboard.press("End");
    for (let i = 0; i < 3; i++) await page.keyboard.press("Delete");
    await page.waitForTimeout(1_000); // a full commit cycle (the scheduler's 500ms idle flush)

    const after = await page.locator("#editor").evaluate((el) => el.textContent ?? "");
    expect(after, `forward-delete pulled the hidden region into the body: ${JSON.stringify(after)}`)
      .not.toContain(SENTINEL);
    expect(after.trim()).toBe("Das ist ein schoener Zettel");
    // The record's own answer: the body reading is unchanged and the thread is still filed.
    expect(zettel(["read", s.rec], s.home).stdout).toContain("Das ist ein schoener Zettel");
    expect(zettel(["read", s.rec], s.home).stdout).not.toContain("🗨");
    expect(zettel(["read", s.rec, "--comments"], s.home).stdout).toContain("ein Kommentar");
  } finally {
    s.stop();
  }
});

// ---- GATE 6 ----------------------------------------------------------------

test("killing the butler mid-session puts a banner on screen within one commit cycle", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);
    await typeInto(page, "before");
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);
    await expect(page.locator("#alarm")).toBeHidden();

    // The record server dies. Nothing tells the page; it finds out by trying to write.
    s.butler.kill("SIGKILL");
    await new Promise((r) => setTimeout(r, 300));

    const t0 = Date.now();
    await typeInto(page, " after");

    // ONE COMMIT CYCLE: the scheduler's 500ms idle flush plus the failed POST. 5s is a
    // generous ceiling for "the human is told before they have typed a second sentence".
    await expect(page.locator("#alarm")).toBeVisible({ timeout: 5_000 });
    const elapsed = Date.now() - t0;
    expect(elapsed, `banner took ${elapsed}ms`).toBeLessThan(5_000);

    const alarm = page.locator("#alarm");
    await expect(alarm).toContainText("not saving", { ignoreCase: true });
    await expect(alarm).toContainText("not in the record");
    // The page itself has visibly changed state — a banner alone can be scrolled past.
    await expect(page.locator("body")).toHaveAttribute("data-writes", "failing");

    // AND IT HEALS. The words are still in the editor, so bringing the record server back
    // must deliver them rather than requiring a reload that would lose them.
    const bport = new URL(new URL(s.url).searchParams.get("butler")!).port;
    const revived = spawn("node", ["--import", TSX_LOADER, BUTLER_ENTRY, s.rec, bport], {
      stdio: "ignore", env: { ...process.env, PORT: bport },
    });
    try {
      await waitFor(`http://127.0.0.1:${bport}/doc`);
      await expect(page.locator("#alarm")).toBeHidden({ timeout: 15_000 });
      const read = zettel(["read", s.rec], s.home);
      expect(read.stdout, `${read.stdout}${read.stderr}`).toContain("before after");
    } finally {
      revived.kill("SIGKILL");
    }
  } finally {
    s.stop();
  }
});

// The retry loop's cost, measured rather than reasoned about. It runs for the life of the tab
// (deliberately — the banner promises retry, and a loop that quietly gave up would reintroduce,
// in slow motion, the pretence this whole change removes), so "does it spin, accumulate, or
// leak?" is a question a long editing session will eventually ask on the user's behalf.
//
// Three properties, all asserted from inside the page against a counted `fetch`:
//
//   * IT DOES NOT SPIN. Retry is QUEUE-DRIVEN, not heartbeat-driven: `drain()` only schedules
//     another attempt when it just failed with something still undelivered. With nothing
//     pending — an idle record, a hidden tab, a healthy butler — nothing is scheduled at all.
//   * NOTHING ACCUMULATES. One timer at a time (`if (retryTimer === null)`) and one drain at a
//     time (the `draining` guard), so the post rate stays ~1 per 2s instead of multiplying each
//     cycle, and never more than one request is in flight.
//   * A HIDDEN TAB is covered by the first property, not a separate mechanism: with nothing
//     pending it schedules nothing, and with something pending Chromium's background-timer
//     throttling makes the loop SLOWER, never faster. (The idle half is asserted below; the
//     throttling half is the browser's guarantee, not ours, and is not re-tested here.)
test("the retry loop does not spin, accumulate, or leak over an outage", async ({ page }) => {
  const s = await startSession();
  try {
    await meterPosts(page);
    await page.goto(s.url);
    await typeInto(page, "before");
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);

    s.butler.kill("SIGKILL");
    await new Promise((r) => setTimeout(r, 300));
    await typeInto(page, " during");
    await expect(page.locator("#alarm")).toBeVisible({ timeout: 5_000 });

    // Six seconds of a dead server: at ~2s per retry that is 2-5 attempts. A doubling or
    // per-keystroke pile-up would blow past this ceiling immediately.
    const start = await readMeter(page);
    await new Promise((r) => setTimeout(r, 6_000));
    const after = await readMeter(page);
    const attempts = after.posts - start.posts;
    expect(attempts, `${attempts} retries in 6s — the loop is spinning`).toBeLessThanOrEqual(6);
    expect(attempts, `${attempts} retries in 6s — the loop stopped retrying`).toBeGreaterThanOrEqual(2);
    expect(after.maxInflight, "never more than one POST in flight").toBe(1);
    expect(after.inflight, "no request left dangling between attempts").toBeLessThanOrEqual(1);

    // Recovery, then IDLE: the queue drains, the banner clears, and with nothing pending the
    // loop must go completely quiet. This is the assertion that says "it does not spin".
    const bport = new URL(new URL(s.url).searchParams.get("butler")!).port;
    const revived = spawn("node", ["--import", TSX_LOADER, BUTLER_ENTRY, s.rec, bport], {
      stdio: "ignore", env: { ...process.env, PORT: bport },
    });
    try {
      await waitFor(`http://127.0.0.1:${bport}/doc`);
      await expect(page.locator("#alarm")).toBeHidden({ timeout: 15_000 });
      const settled = await readMeter(page);
      await new Promise((r) => setTimeout(r, 4_000)); // four seconds of nobody typing
      const idle = await readMeter(page);
      expect(idle.posts - settled.posts, "an idle, healthy session must POST nothing at all").toBe(0);
      expect(idle.inflight, "and hold nothing in flight").toBe(0);
    } finally {
      revived.kill("SIGKILL");
    }
  } finally {
    s.stop();
  }
});
