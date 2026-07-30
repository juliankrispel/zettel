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
  await page.keyboard.type(text, { delay: 30 });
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
    await expect(page.locator("#masthead")).toHaveText("julian-krispel");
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
    await expect(page.locator("#masthead")).toHaveText("julian-krispel");
    await expect
      .poll(() => page.locator("#editor").evaluate((el) => el.isContentEditable), { timeout: 15_000 })
      .toBe(true);
    await expect(page.locator("#booting")).toBeAttached();
    await expect(page.locator("#booting")).toBeHidden();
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
