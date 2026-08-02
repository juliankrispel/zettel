import { test, expect, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// M2.5 Task 10 — THE GESTURES IN A REAL BROWSER.
//
// Everything the vocabulary shipped with is gated in jsdom, and this slice has already been
// bitten twice by exactly that: the caret-after-conversion defect reached Julian's screen with
// a green suite behind it, and the first test written to catch it PASSED against the broken
// code because its fixture had a single block (with only one block, `dispatch`'s clamp-to-end
// lands on the right answer by accident). Both failures are about a caret, which is the thing
// jsdom models least like a browser. So these three run where the caret is real.
//
// `escapes()` is NOT asserted here, though the plan asked for it: the newsprint surface exposes
// no editor handle to the page (unlike the view-dom playground, which does), so there is nothing
// to read. Adding one purely for a test would put a debug seam in a shipping surface. The gates
// below assert what a person can see instead, which is the stronger claim anyway.
//
// The harness is COPIED from surface.e2e.ts, as conversation.e2e.ts already copies it and for
// the same stated reason — that file exports nothing, and importing a test module would make
// Playwright run its tests a second time. This is now the third copy, which is one too many;
// the fix is a shared `harness.ts`, and it is filed rather than done here because it would mean
// editing two files whose browser gates currently pass, inside a task about adding gates.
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

interface Session {
  readonly rec: string;
  readonly home: string;
  readonly url: string;
  readonly butler: ChildProcess;
  readonly surface: ChildProcess;
  stop(): void;
}

const startSession = async (): Promise<Session> => {
  const home = mkdtempSync(join(tmpdir(), "newsprint-vocab-"));
  const rec = join(home, "r.zettel");
  // The seat is not what these gates are about — surface.e2e.ts owns the prompt half of that,
  // with the platform caveat. Here the record is simply born with a seat so the surface can write.
  if (!PTY_AVAILABLE) {
    test.info().annotations.push({ type: "note", description: "record born with --agent; seat prompting is surface.e2e.ts's gate, not this file's" });
  }
  expect(zettel(["init", rec, "--agent", "julian-krispel"], home).status).toBe(0);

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
    url:
      `http://127.0.0.1:${sport}/?butler=${encodeURIComponent(`http://127.0.0.1:${bport}`)}` +
      `&agent=${encodeURIComponent("julian-krispel")}&doc=${encodeURIComponent(rec)}`,
    butler, surface,
    stop: () => {
      butler.kill("SIGKILL");
      surface.kill("SIGKILL");
      rmSync(home, { recursive: true, force: true });
    },
  };
};

const waitUntilReady = async (page: Page): Promise<void> => {
  await expect(page.locator("#booting")).toBeHidden();
  await expect
    .poll(() => page.locator("#editor").evaluate((el) => el.isContentEditable), { timeout: 15_000 })
    .toBe(true);
};

const open = async (page: Page): Promise<Session> => {
  const s = await startSession();
  await page.goto(s.url);
  await waitUntilReady(page);
  await page.locator("#editor").click();
  return s;
};

// A real keypress, with a delay, so the surface sees the same event stream a person produces.
const type = (page: Page, text: string) => page.keyboard.type(text, { delay: 30 });

test("G-8: '- ' becomes a bullet, and what the author types next lands INSIDE the item", async ({ page }) => {
  const s = await open(page);
  try {
    await type(page, "- ");
    await expect(page.locator("#editor li")).toHaveCount(1);

    // THE CARET GATE, and the reason this file exists. The conversion moves text out from
    // under the caret; if the caret is left at its old numeric offset the next character
    // lands somewhere else in the document — which is precisely what reached Julian's screen
    // with a green jsdom suite behind it.
    await type(page, "milk");
    await expect(page.locator("#editor li")).toHaveText("milk");
    // ...and nowhere else. If the caret had escaped the item, the text would still be SOMEWHERE.
    await expect(page.locator("#editor")).toHaveText("milk");
  } finally { s.stop(); }
});

test("G-8: ONE undo takes the bullet back to the literal text that was typed", async ({ page }) => {
  const s = await open(page);
  try {
    await type(page, "- ");
    await expect(page.locator("#editor li")).toHaveCount(1);

    await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");

    await expect(page.locator("#editor li")).toHaveCount(0);
    // The literal text is "-", NOT "- ": the space is what TRIGGERED the rule and was
    // prevented, so it never entered the document and undo cannot return it. (The plan
    // predicted "- "; the prediction was wrong about its own mechanism, not the code.)
    await expect(page.locator("#editor p").first()).toHaveText("-");
  } finally { s.stop(); }
});

test("G-8: inside a fence the caret crosses the newline, and typing lands on the right line", async ({ page }) => {
  const s = await open(page);
  try {
    await type(page, "```ts");
    await page.keyboard.press("Enter");
    await expect(page.locator("#editor pre")).toHaveCount(1);

    // Two lines inside ONE block (shape A: a fence holds its own newlines).
    await type(page, "one");
    await page.keyboard.press("Enter");
    await type(page, "two");
    await expect(page.locator("#editor pre")).toHaveText("one\ntwo");

    // Cross the \n backwards and write on line 1. This is the traversal jsdom cannot
    // model: whether a caret can sit either side of a newline inside one text node is a
    // question about layout, and only a browser has one.
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("End");
    await type(page, "!");
    await expect(page.locator("#editor pre")).toHaveText("one!\ntwo");
  } finally { s.stop(); }
});

test("G-8: Enter inside a blockquote keeps the empty line and continuation inside the quote", async ({ page }) => {
  const s = await open(page);
  try {
    await type(page, "> ");
    await expect(page.locator("#editor blockquote")).toHaveCount(1);

    await type(page, "quoted");
    await page.keyboard.press("Enter");
    await expect(page.locator("#editor blockquote")).toHaveCount(2);
    await expect(page.locator("#editor p")).toHaveCount(0);

    await type(page, "continued");
    const quotes = page.locator("#editor blockquote");
    await expect(quotes).toHaveCount(2);
    await expect(quotes.nth(0)).toHaveText("quoted");
    await expect(quotes.nth(1)).toHaveText("continued");
    await expect(page.locator("#editor p")).toHaveCount(0);
  } finally { s.stop(); }
});

test("G-5: newsprint INHERITS Tab — it indents inside a list and never moves focus out", async ({ page }) => {
  // A confirmation, not a re-proof. Tab is handled inside mount()'s own onKeyDown, so
  // packages/view-dom/e2e/list.e2e.ts is the primary pin for the gesture; the only thing a
  // different surface can get wrong is failing to inherit it — or adding a second handler
  // that double-fires it, which is why newsprint's own keydown listener deliberately has no
  // Tab branch.
  const s = await open(page);
  try {
    await type(page, "- one");
    await page.keyboard.press("Enter");
    await type(page, "two");
    await expect(page.locator("#editor li")).toHaveCount(2);

    await page.keyboard.press("Tab");

    // The second item is now nested: a list inside the first item.
    await expect(page.locator("#editor li li, #editor li ul li, #editor li ol li")).toHaveCount(1);
    // Focus never left the editor — a Tab that moves focus is a Tab the editor did not handle.
    await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("editor");
  } finally { s.stop(); }
});
