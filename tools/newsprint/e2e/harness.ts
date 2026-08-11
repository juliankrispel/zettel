import { test, expect, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// THE SHARED SESSION HARNESS for the newsprint browser gates.
//
// Every gate in this directory needs the same scene: a temp record, a butler and a newsprint
// surface on free ports over it, and a URL that names all three. Building that scene is thirty
// lines that have nothing to do with any gate, so it lived — three times over — inside the spec
// files themselves (surface.e2e.ts, then a copy in conversation.e2e.ts, then a copy in
// vocabulary.e2e.ts, each copy's header naming the duplication as debt).
//
// THE FILENAME IS THE MECHANISM. Playwright's `testMatch` is `**/*.e2e.ts` (../../../
// playwright.config.ts), so a spec importing another SPEC makes Playwright discover and run that
// file's tests a second time — which is why the copies were copies rather than imports. A module
// with no `.e2e.` in its name is outside that glob: it can be imported freely, and is never
// collected as a suite of its own. Do not rename this file into the pattern.
//
// What belongs here is what all three files genuinely share. Helpers only one gate file needs
// (surface's POST meter, conversation's `blockHandleFor`/`seatsSummoned`, vocabulary's `open`)
// stay with their gates — a harness that accumulates single-caller helpers stops being a harness.

// The pty half of the seat prompt is macOS-only: `script(1)` takes `-q <file> <cmd…>` on BSD and
// `-qec "<cmd>" <file>` on util-linux. Off-darwin the record is born with `--agent` instead,
// which tests the SAME seat but skips the prompt conversation — so a `seat: "prompt"` session
// that falls back says so LOUDLY, in the run output and in the report annotations. A degraded
// gate that prints nothing is how a Linux CI silently loses gate 1's strongest form.
export const PTY_AVAILABLE = process.platform === "darwin";

const HERE = dirname(fileURLToPath(import.meta.url));
export const TOOLS = dirname(dirname(HERE));
export const CLI_ENTRY = join(TOOLS, "zettel-cli", "src", "index.ts");
export const BUTLER_ENTRY = join(TOOLS, "butler", "src", "index.ts");
export const NEWSPRINT_SERVE = join(TOOLS, "newsprint", "web", "serve.mjs");
export const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

/** The seat every gate in this directory writes as. */
const SEAT = "julian-krispel";

export const freePort = (): Promise<number> =>
  new Promise((res, rej) => {
    const s = createServer();
    s.on("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });

export const waitFor = async (url: string, ms = 20_000): Promise<void> => {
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

export const zettel = (args: string[], cwd: string, env: NodeJS.ProcessEnv = {}) =>
  spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd, encoding: "utf8",
    env: { ...process.env, ZETTEL_AGENT: "", XDG_CONFIG_HOME: join(cwd, "xdg"), ...env },
  });

/** Every txn file in the record, path-relative to `txns/`, sorted. */
export const txnNames = (rec: string): string[] => {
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

export interface Session {
  readonly rec: string;
  readonly home: string;
  // The seat this record was born with, and the seat its browser surface writes as (`?agent=`
  // in `url` below). A CLI write in a test must name a seat: the stored global default is read
  // back only when stdin is a terminal, and this harness drives the CLI through `spawnSync`,
  // whose stdin never is. Exposed here rather than by exporting `SEAT` so there is exactly one
  // name for it — every session-scoped CLI write in the suite passes `s.seat`, never a literal.
  readonly seat: string;
  readonly url: string;
  readonly butlerUrl: string;
  readonly butler: ChildProcess;
  readonly surface: ChildProcess;
  stop(): void;
}

/**
 * How the record gets its seat.
 *
 *   `"prompt"` — born through the REAL interactive prompt, answered `Julian Krispel`, with a real
 *     terminal underneath. The seat the session then uses is the one the prompt proposed and a
 *     human confirmed, never one the test chose. This is gate 1's first half (surface.e2e.ts) and
 *     it is why the option exists rather than the harness picking for everyone.
 *   `"agent"` — born with `--agent` directly. For gates the seat is not about: they still need a
 *     seat so the surface can write, but the prompt conversation is somebody else's gate and
 *     paying its ~1.6s of `sleep` per session buys them nothing.
 *
 * Off-darwin `"prompt"` degrades to `"agent"` and annotates the run; see PTY_AVAILABLE.
 */
export type SeatBirth = "prompt" | "agent";

export interface SessionOptions {
  /** `mkdtemp` prefix, so a stray temp directory names the suite that left it. */
  readonly prefix?: string;
  /** Default `"prompt"`: the stranger's own path unless a gate says otherwise. */
  readonly seat?: SeatBirth;
}

/**
 * The record born exactly as a stranger does it: through the real interactive prompt (`script(1)`
 * allocates the pty; the prompt is TTY-only by design), answered by hand.
 */
const initByPrompt = (home: string, rec: string): string => {
  const feed = `{ sleep 0.4; printf 'Julian Krispel\\n'; sleep 0.6; printf '\\n'; sleep 0.6; }`;
  const cmd = `${feed} | script -q /dev/null node --import ${JSON.stringify(TSX_LOADER)} ${JSON.stringify(CLI_ENTRY)} init ${JSON.stringify(rec)}`;
  const r = spawnSync("/bin/sh", ["-c", cmd], {
    cwd: home, encoding: "utf8",
    env: { ...process.env, ZETTEL_AGENT: "", XDG_CONFIG_HOME: join(home, "xdg") },
  });
  const both = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  // Spelled from SEAT, not repeated: these assert that the prompt's normalization of the fed
  // answer LANDS on the seat the rest of the suite writes as. A literal here would let the two
  // drift apart silently, which is the same leak the call sites had.
  expect(both, both).toMatch(new RegExp(`Write as "${SEAT}"\\?`));
  expect(both, both).toMatch(new RegExp(`seat {8}: ${SEAT}`));
  return SEAT;
};

const initWithAgent = (home: string, rec: string): string => {
  expect(zettel(["init", rec, "--agent", SEAT], home).status).toBe(0);
  return SEAT;
};

const birthRecord = (home: string, rec: string, seat: SeatBirth): string => {
  if (seat === "agent") {
    if (!PTY_AVAILABLE) {
      test.info().annotations.push({
        type: "note",
        description: "record born with --agent; seat prompting is surface.e2e.ts's gate, not this file's",
      });
    }
    return initWithAgent(home, rec);
  }
  if (PTY_AVAILABLE) return initByPrompt(home, rec);

  const why = `DEGRADED: the record was born with --agent, not the interactive prompt — ` +
    `script(1)'s pty flags differ on ${process.platform} (BSD '-q <file> <cmd>' vs util-linux ` +
    `'-qec "<cmd>" <file>'). Gate 1's prompt half did NOT run here; it is covered ` +
    `platform-independently by negotiateSeat's unit tests in tools/zettel-cli/test/seat-doors.test.ts.`;
  console.warn(`\n!! ${why}\n`);
  test.info().annotations.push({ type: "degraded", description: why });
  return initWithAgent(home, rec);
};

/**
 * A temp record with a butler and a newsprint surface live over it, and the URL that names all
 * three. The two entrypoints are the same pair `zettel edit` spawns (tools/zettel-cli/src/
 * paths.ts), started here directly so the caller holds each handle — which is the only way "kill
 * the butler mid-session" can be more than a metaphor.
 */
export const startSession = async (opts: SessionOptions = {}): Promise<Session> => {
  const home = mkdtempSync(join(tmpdir(), opts.prefix ?? "newsprint-e2e-"));
  const rec = join(home, "r.zettel");
  const seat = birthRecord(home, rec, opts.seat ?? "prompt");

  const bport = await freePort();
  const sport = await freePort();
  const butler = spawn("node", ["--import", TSX_LOADER, BUTLER_ENTRY, rec, String(bport)], {
    stdio: "ignore", env: { ...process.env, PORT: String(bport) },
  });
  const surface = spawn("node", [NEWSPRINT_SERVE], {
    stdio: "ignore", cwd: join(TOOLS, "newsprint"), env: { ...process.env, PORT: String(sport) },
  });
  const butlerUrl = `http://127.0.0.1:${bport}`;
  await waitFor(`${butlerUrl}/doc`);
  await waitFor(`http://127.0.0.1:${sport}/index.html`);

  return {
    rec, home, seat, butlerUrl,
    url:
      `http://127.0.0.1:${sport}/?butler=${encodeURIComponent(butlerUrl)}` +
      `&agent=${encodeURIComponent(seat)}&doc=${encodeURIComponent(rec)}`,
    butler, surface,
    stop: () => {
      butler.kill("SIGKILL");
      surface.kill("SIGKILL");
      rmSync(home, { recursive: true, force: true });
    },
  };
};

/** Click into the document and type it, at a rate a person could produce. */
export const typeInto = async (page: Page, text: string, delay = 30): Promise<void> => {
  await page.locator("#editor").click();
  await page.keyboard.type(text, { delay });
};

export const waitUntilReady = async (page: Page): Promise<void> => {
  await expect(page.locator("#booting")).toBeHidden();
  await expect
    .poll(() => page.locator("#editor").evaluate((el) => el.isContentEditable), { timeout: 15_000 })
    .toBe(true);
};
