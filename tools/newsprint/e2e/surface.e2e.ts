import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  CLI_ENTRY, TOOLS, TSX_LOADER,
  startSession as start, txnNames, typeInto, waitFor, waitUntilReady, zettel,
  type Session,
} from "./harness.ts";

// THE TWO GATES THAT NEED A REAL BROWSER.
//
//   1. A stranger answers "Who are you?" with `Julian Krispel`, confirms the normalized seat,
//      and the live editor round-trips a keystroke end-to-end into the record.
//   6. The record server is killed mid-session; the surface tells the human, on screen, within one
//      commit cycle — rather than console.error-ing while the editor keeps taking keystrokes.
//
// Neither is expressible in jsdom: gate 1 is a keystroke through a contenteditable into a
// model-authoritative editor and out to an HTTP server, and gate 6 is what a person SEES.
//
// The scene each gate needs lives in ./harness.ts — a NON-spec module, so importing it here does
// not make Playwright collect its contents as a second suite. Gate 1's first half is the `seat`
// option: `"prompt"` births the record through the REAL interactive prompt (pty and all), which
// is what makes the seat below one a human confirmed rather than one this test chose.
const startSession = (): Promise<Session> => start({ prefix: "newsprint-e2e-", seat: "prompt" });

/** Counters installed before any page script runs, so nothing the surface does escapes them. */
interface PostMeter { posts: number; inflight: number; maxInflight: number }
const meterPosts = (page: Page) =>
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

/**
 * Put a record server back at the EXACT address the killed one held — the only thing that can make
 * "and it heals" mean anything.
 *
 * The page has unsaved words in it, so the property under test is that it recovers WITHOUT a
 * reload; a reload is precisely the thing that would lose them. That rules out starting a second
 * `zettel serve` without `--port 0`: a second serve adopts the running host (discovery note records
 * the stable address), so it can never land back on the address this tab is talking to.
 *
 * `revive-roots.ts` can, because it takes the port: `serveRoots` over the session's home, bound
 * where the killed server stood. The shelf names `<home>/r.zettel` as `r`, so `/r/doc`, `/r/txn`
 * and `/r/events` are exactly where the page is already asking. What comes back is a different
 * PROCESS at the same ADDRESS, which is what the user's own recovery looks like too.
 *
 * Spawned by this test, so this test may signal it.
 */
const REVIVE_ENTRY = join(TOOLS, "newsprint", "e2e", "revive-roots.ts");
const reviveAt = (s: Session): ChildProcess =>
  spawn("node", ["--import", TSX_LOADER, REVIVE_ENTRY, s.home, String(s.port)], {
    stdio: "ignore", env: { ...process.env },
  });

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
    expect(fresh.every((n) => n.startsWith(`${s.seat}.`)), fresh.join(",")).toBe(true);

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
    await s.stop();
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
    await s.stop();
  }
});

test("`zettel edit` itself opens a surface that writes", async () => {
  // The verb the stranger actually runs, end to end. What it DOES has changed completely and what
  // it must PROVE has not: the URL it hands a browser names a real page, carries the seat, and is
  // one the record server will accept writes at.
  //
  // `edit` no longer spawns anything of its own — no `--port`, no `--butler-port`, no two children
  // whose stdout it scrapes for ports. It finds a server or starts ONE (ensure-server.ts), works
  // out this document's name on that server's own shelf, prints the address, and EXITS. So this
  // test now provides the two things a first run needs — a root, and somewhere private to keep the
  // discovery note — and then reads the verb's own banner.
  const home = realpathSync(mkdtempSync(join(tmpdir(), "newsprint-edit-")));
  const rec = join(home, "r.zettel");
  // XDG_STATE_HOME is not tidiness here: without it, `edit` reads the DEVELOPER's discovery note,
  // finds their real running server, and this test starts editing their actual documents.
  const env = {
    ...process.env, ZETTEL_AGENT: "",
    XDG_CONFIG_HOME: join(home, "xdg"), XDG_STATE_HOME: join(home, "state"),
    ZETTEL_NO_BROWSER: "1",
  };
  const initialized = zettel(["init", rec, "--agent", "julian-krispel"], home);
  expect(initialized.status, initialized.stderr || initialized.stdout).toBe(0);
  // A record outside every root has no name and therefore no address; `edit` refuses and names this
  // command. Running the command the refusal names is the whole first-run path.
  const rooted = zettel(["roots", "add", home], home);
  expect(rooted.status, rooted.stderr || rooted.stdout).toBe(0);

  // `--agent` on the EDIT invocation too, and not because a seat is merely convenient here: this
  // spawn is the third of the four seatless-write failures dbc59df fixed in this file, and it was
  // left behind because its symptom looked like a hung server ("nothing came up at …/index.html")
  // rather than a refusal. It is the same cause. `init --agent` deliberately does NOT store the
  // seat — "cannot be confirmed as a human's choice when stdin is not a terminal" — so the seat a
  // stranger's terminal would supply from the stored default has to be named here, exactly as the
  // CLI's own refusal instructs ("a script, CI step, or test passes --agent <name>").
  const edit = spawn("node", [
    "--import", TSX_LOADER, CLI_ENTRY, "--agent", "julian-krispel", "edit", rec, "--no-browser",
  ], { cwd: home, stdio: ["ignore", "pipe", "pipe"], env });
  let out = "";
  edit.stdout?.on("data", (c: Buffer) => { out += c.toString(); });
  edit.stderr?.on("data", (c: Buffer) => { out += c.toString(); });
  let origin: string | null = null;
  try {
    // The verb EXITS now — it has no children to wait on and must never own the shared server —
    // so waiting for its exit is the readiness signal, and its status is part of the claim.
    const code = await new Promise<number | null>((r) => edit.on("exit", r));
    expect(code, `zettel edit must exit 0:\n${out}`).toBe(0);

    const url = /open\s*: (\S+)/.exec(out)?.[1];
    expect(url, `zettel edit must print the URL it opened:\n${out}`).toBeTruthy();
    const opened = new URL(url!);
    origin = opened.origin;
    // The page is under the DOCUMENT'S NAME, with the trailing slash its relative references need,
    // and `?as=` is the only parameter left — `?butler=`, `?doc=` and `?agent=` went with the
    // second process, because a page served beside its record already knows both.
    expect(opened.pathname).toBe("/r/");
    expect(opened.searchParams.get("as")).toBe("julian-krispel");
    expect([...opened.searchParams.keys()]).toEqual(["as"]);

    // The address really serves the page...
    await waitFor(url!);
    // ...and the seat it baked in is one the record server accepts — the property that was false.
    const posted = await fetch(`${origin}/r/txn?name=${encodeURIComponent("julian-krispel.9999.json")}`, {
      method: "POST", body: '{"agent":"julian-krispel","ops":[],"range":"9999","seq":1,"v":1}',
    });
    expect(posted.status).toBe(201);
  } finally {
    // THE SERVER `edit` STARTED IS NOT OURS TO SIGNAL. It is detached and unref'd on purpose, so
    // its pid was never this process's to kill — the standing rule is that nothing signals a pid it
    // did not spawn. It is asked to stop over HTTP instead, which is the door the product ships
    // (`zettel serve --stop`), and only a process that is really there can answer.
    if (origin !== null) {
      await fetch(`${origin}/.well-known/zettel/stop`, { method: "POST" }).catch(() => {});
    }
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
      await editor.evaluate((el) => el instanceof HTMLElement && el.isContentEditable),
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
    await s.stop();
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
      .poll(() => page.locator("#editor").evaluate((el) => el instanceof HTMLElement && el.isContentEditable), { timeout: 15_000 })
      .toBe(true);
    await expect(page.locator("#booting")).toBeAttached();
    await expect(page.locator("#booting")).toBeHidden();
    await expect(page.locator("#record-tools")).toContainText(basename(s.rec));
    await expect(page.locator(".record-path")).toHaveAttribute("title", s.rec);
    // TWO DOORS FOR TWO CASES. The invite control stays, as one glyph beside the record's own
    // name: it is the COLD-GUEST door, for wanting an agent here without having decided which.
    // The mention path (`mention-brief.tsx`) is the other one, for when you have typed a seat and
    // the brief can name it. The command strip they used to share is gone, and so is the
    // keyboard-help popover -- every shortcut is named by the control that performs its action
    // now (GATE 8, shortcuts.test.ts).
    //
    // Asserted in a REAL browser as well as in jsdom because this is where a control that
    // survived under another name would still be visible.
    await expect(page.locator(".record-commands")).toHaveCount(0);
    await expect(page.locator('[aria-label="Keyboard shortcuts"]')).toHaveCount(0);
    await expect(page.locator('.record-summary [aria-label="Invite agent"]')).toHaveCount(1);
    await expect(page.locator('[aria-label="Invite agent"] svg')).toHaveCount(1);
    await expect(page.locator("#record-tools button")).toHaveCount(1);
  } finally {
    await s.stop();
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
    const commented = zettel(["--agent", s.seat, "comment", s.rec, handle, "ein", "Kommentar"], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);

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
    await s.stop();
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
    const commented = zettel(["--agent", s.seat, "comment", s.rec, line.trim().split(/\s+/)[0]!, "ein", "Kommentar"], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);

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
    await s.stop();
  }
});

// ---- GATE 6 ----------------------------------------------------------------

// THE SUBJECT IS RENAMED, THE CLAIM IS NOT. There is no separate butler to kill any more — one
// server holds the record and serves the page — so what dies here is that one process. The property
// the gate exists for is untouched and is about the PAGE: a surface whose writes are failing must
// say so on screen, not console.error while it keeps taking keystrokes.
test("killing the record server mid-session puts a banner on screen within one commit cycle", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);
    await typeInto(page, "before");
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(1);
    await expect(page.locator("#alarm")).toBeHidden();

    // The record server dies. Nothing tells the page; it finds out by trying to write.
    s.server.kill("SIGKILL");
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
    const revived = reviveAt(s);
    try {
      await waitFor(`${s.butlerUrl}/doc`);
      await expect(page.locator("#alarm")).toBeHidden({ timeout: 15_000 });
      const read = zettel(["read", s.rec], s.home);
      expect(read.stdout, `${read.stdout}${read.stderr}`).toContain("before after");
    } finally {
      revived.kill("SIGKILL");
    }
  } finally {
    await s.stop();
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

    s.server.kill("SIGKILL");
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
    const revived = reviveAt(s);
    try {
      await waitFor(`${s.butlerUrl}/doc`);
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
    await s.stop();
  }
});
