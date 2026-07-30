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
  const seat = process.platform === "darwin"
    ? initByPrompt(home, rec)
    : (expect(zettel(["init", rec, "--agent", "julian-krispel"], home).status).toBe(0), "julian-krispel");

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
