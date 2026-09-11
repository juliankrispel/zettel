import { test, expect, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

// THE SHARED SESSION HARNESS for the newsprint browser gates.
//
// Every gate in this directory needs the same scene: a temp record, a server live over it, and a
// URL that names the document and the seat. Building that scene is thirty lines that have nothing
// to do with any gate, so it lived — three times over — inside the spec files themselves
// (surface.e2e.ts, then a copy in conversation.e2e.ts, then a copy in vocabulary.e2e.ts, each
// copy's header naming the duplication as debt).
//
// ONE SERVER, NOT TWO. This used to spawn a butler AND a `newsprint/web/serve.mjs` surface on two
// hand-picked ports, and hand the page `?butler=<origin>&agent=<seat>&doc=<dir>` so it could find
// its way back. Both of those are gone. `zettel serve` serves every `*.zettel` under the configured
// roots at `/<name>/`, the editor page included, so the page talks to where it came from and `?as=`
// is the only parameter it reads. The surface process is deleted outright — it held no connection,
// so it could never learn that nobody was there, and 55 orphans were measured on one laptop.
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
export const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

/** The seat every gate in this directory writes as. */
const SEAT = "julian-krispel";

/** The record every session births, and therefore the name it is served under. */
const DOC_NAME = "r";

// THE HARNESS PINS `--port 0`, AND THE PIN IS LOAD-BEARING. Production `zettel serve` claims the
// configured port (default 9388, stable-origin spec § 2) — which on a developer's machine may be
// a REAL live host, and an unpinned session would ADOPT it: green tests against somebody's
// actual documents. Ephemeral-per-session keeps every suite isolated; the discovery note still
// says where each one landed, which is how `untilServing` finds it. The ONE gate that needs a
// FIXED port (stable-origin.e2e.ts — origin stability is its subject) probes a free one itself.

/**
 * Wait until `url` ANSWERS — 200, not merely "the socket accepted the connection".
 *
 * The `catch`-only form this replaces returned the moment `fetch` did not throw, and a 404 is a
 * successful fetch. Against the one-server routes that made the harness declare readiness while the
 * server was answering `{"error":"this server serves \"r\"; \"/doc\" is not one of its routes"}`,
 * and the failure then surfaced twenty assertions downstream instead of once, at the door. A
 * reference is a promise, and the only way to check a promise is to call it.
 */
export const waitFor = async (url: string, ms = 20_000): Promise<void> => {
  const deadline = Date.now() + ms;
  let last = "nothing was tried";
  for (;;) {
    try {
      const res = await fetch(url);
      await res.body?.cancel().catch(() => {});
      if (res.ok) return;
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
    }
    if (Date.now() > deadline) throw new Error(`${url} never answered 200 within ${ms}ms — last: ${last}`);
    await delay(150);
  }
};

/**
 * Run the CLI inside a session's home.
 *
 * ALL THREE XDG dirs are redirected under `cwd`, and that is a containment rule rather than
 * tidiness: `XDG_CONFIG_HOME` keeps a fixture out of the developer's `seats.json`/`roots.json`,
 * `XDG_STATE_HOME` keeps it out of their `server.json` — which is the note that says where their
 * REAL running server is — and `XDG_DATA_HOME` keeps it out of their held root and keystore
 * (`~/.local/share/zettel/{held,keys}`, custody.ts/keystore.ts). Without the second one, any verb
 * that falls through to discovery would find the machine's live server and start reading and
 * writing somebody's actual documents; without the third, any birth through the custody door
 * would land a record in the developer's REAL private custody, signed with a key minted into
 * their real keystore.
 */
export const zettel = (args: string[], cwd: string, env: NodeJS.ProcessEnv = {}) =>
  spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd, encoding: "utf8",
    env: {
      ...process.env, ZETTEL_AGENT: "",
      XDG_CONFIG_HOME: configHomeOf(cwd), XDG_STATE_HOME: stateHomeOf(cwd), XDG_DATA_HOME: dataHomeOf(cwd),
      // Belt and braces with the `serve` spawn's own copy below: any verb reached through this
      // helper is automation, and no automation may open the developer's browser.
      ZETTEL_NO_BROWSER: "1",
      ...env,
    },
  });

// Spelled once, because the spawned server and every CLI call must agree about them: the roots the
// server reads are the roots `zettel roots add` wrote, and the note the harness polls is the note
// the server writes.
const configHomeOf = (home: string): string => join(home, "xdg");
const stateHomeOf = (home: string): string => join(home, "state");
const dataHomeOf = (home: string): string => join(home, "data");

/** The session's held root — where a birth through the custody door lands (custody.ts). */
export const heldRootOf = (home: string): string => join(dataHomeOf(home), "zettel", "held");
/** Where `zettel serve` writes down the address it landed on. See zettel-cli/src/discovery.ts. */
const discoveryNoteOf = (home: string): string => join(stateHomeOf(home), "zettel", "server.json");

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
  // The seat this record was born with, and the seat its browser surface writes as (`?as=`
  // in `url` below). A CLI write in a test must name a seat: the stored global default is read
  // back only when stdin is a terminal, and this harness drives the CLI through `spawnSync`,
  // whose stdin never is. Exposed here rather than by exporting `SEAT` so there is exactly one
  // name for it — every session-scoped CLI write in the suite passes `s.seat`, never a literal.
  readonly seat: string;
  /** The legacy page, seated. Default-shell scenes address `/<record>/` directly. */
  readonly url: string;
  /** The SERVER's origin, with no document on it — what `--server` wants, and only that. */
  readonly origin: string;
  /** The bound port, for the one gate that has to put something else on this exact address. */
  readonly port: number;
  /**
   * This document's base on that server: `<origin>/r`. Every record route hangs off it
   * (`/doc`, `/txns`, `/txn`, `/events`, `/roster`, `/working`), which is exactly what the page
   * itself computes from its own location.
   */
  readonly butlerUrl: string;
  /**
   * The one server process, held so a gate can kill it. `s.butler` is gone with the two-process
   * shape — there is no second handle to confuse this one with.
   */
  readonly server: ChildProcess;
  /** Whatever the server said on its way up. Named in failures, so a refusal is readable. */
  readonly output: () => string;
  stop(): Promise<void>;
  /** Kill the server and bring it back on the same port: the butler-restart outage. */
  restart(): Promise<void>;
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
    env: {
      ...process.env, ZETTEL_AGENT: "",
      XDG_CONFIG_HOME: configHomeOf(home), XDG_STATE_HOME: stateHomeOf(home), XDG_DATA_HOME: dataHomeOf(home),
    },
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

/** The port `zettel serve` wrote in its discovery note, or null while it has not written one. */
const publishedPort = (home: string): number | null => {
  try {
    const note: unknown = JSON.parse(readFileSync(discoveryNoteOf(home), "utf8"));
    const port = (note as { port?: unknown }).port;
    return typeof port === "number" && Number.isInteger(port) ? port : null;
  } catch {
    return null;
  }
};

/**
 * Wait until the server is genuinely ready to be a scene — and prove each half separately.
 *
 * THREE FACTS, NOT ONE. The note says where it landed; the handshake says a zettel server of the
 * right protocol is really there and which documents it holds; `/<name>/doc` says THIS record is
 * reachable at the address the page will use. The old harness checked none of them — it waited for
 * `fetch` not to throw, which any listening socket satisfies — so a server that was up and serving
 * the wrong routes read as ready, and twenty browser assertions failed instead of one.
 */
// COMFORTABLY UNDER PLAYWRIGHT'S OWN TEST TIMEOUT (90s, ../../../playwright.config.ts), and that is
// the whole reason for the number. A readiness budget that reaches the test timeout is a budget
// that can never report: the run dies with "Test timeout of 90000ms exceeded" and the sentence
// below -- which names the document, the route and the server's own output -- is never printed.
// Measured: at 90s a mutated fixture failed in exactly that useless way. A source-mode start is an
// esbuild build plus a bind, ~2s observed and a few seconds under parallel load, so 40s is still
// four doublings of headroom.
const untilServing = async (home: string, child: ChildProcess, output: () => string, ms = 40_000): Promise<{ origin: string; port: number }> => {
  const deadline = Date.now() + ms;
  let last = "no discovery note yet";
  for (;;) {
    // A server that has EXITED will never become ready, and waiting the full budget for it turns a
    // one-line refusal (no roots, a bad seat, a failed build) into a timeout that names nothing.
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `zettel serve exited (code ${child.exitCode}, signal ${child.signalCode}) before it served anything:\n${output()}`,
      );
    }
    const port = publishedPort(home);
    if (port !== null) {
      const origin = `http://127.0.0.1:${port}`;
      try {
        const hello = await fetch(`${origin}/.well-known/zettel`);
        if (hello.ok) {
          const facts = (await hello.json()) as { documents?: unknown };
          const documents = Array.isArray(facts.documents) ? facts.documents : [];
          if (documents.includes(DOC_NAME)) {
            const doc = await fetch(`${origin}/${DOC_NAME}/doc`);
            await doc.body?.cancel().catch(() => {});
            if (doc.ok) return { origin, port };
            last = `${origin}/${DOC_NAME}/doc answered HTTP ${doc.status}`;
          } else {
            last = `the handshake lists ${JSON.stringify(documents)}, which does not include ${JSON.stringify(DOC_NAME)}`;
          }
        } else {
          last = `the handshake answered HTTP ${hello.status}`;
        }
      } catch (err) {
        last = err instanceof Error ? err.message : String(err);
      }
    }
    if (Date.now() > deadline) {
      throw new Error(`zettel serve never became ready within ${ms}ms — ${last}\n${output()}`);
    }
    await delay(100);
  }
};

/** Wait for a child to be really gone. Bounded, and it only ever waits on what we spawned. */
const reap = async (child: ChildProcess, ms = 10_000): Promise<boolean> => {
  const deadline = Date.now() + ms;
  while (child.exitCode === null && child.signalCode === null) {
    if (Date.now() > deadline) return false;
    await delay(25);
  }
  return true;
};

/**
 * A temp record with ONE server live over it, and the URL that names the document and the seat.
 *
 * The server is the same one `zettel edit` finds (tools/zettel-cli/src/ensure-server.ts) — started
 * here directly rather than discovered, so the caller holds the handle, which is the only way "kill
 * the record server mid-session" can be more than a metaphor.
 */
export const startSession = async (opts: SessionOptions = {}): Promise<Session> => {
  // REALPATHED AT BIRTH. On macOS `mkdtemp` hands back `/var/…` and `shelf.ts` realpaths every root
  // it walks, so the server reports the record at `/private/var/…`. A fixture holding the other
  // spelling compares two names for one directory and fails on a difference that is not one — and
  // `s.rec` is asserted against what the PAGE displays (surface.e2e.ts's `.record-path` title).
  const home = realpathSync(mkdtempSync(join(tmpdir(), opts.prefix ?? "newsprint-e2e-")));
  const rec = join(home, `${DOC_NAME}.zettel`);
  const seat = birthRecord(home, rec, opts.seat ?? "prompt");

  // THE SHELF IS THE ONLY WAY IN. A server serves what its roots say it serves; a record outside
  // them has no name and therefore no address. `zettel edit` refuses in exactly this situation and
  // names this command, so the fixture runs the command the refusal names.
  const added = zettel(["roots", "add", home], home);
  expect(added.status, `roots add: ${added.stderr || added.stdout}`).toBe(0);

  let output = "";
  // One launcher for birth and for `restart()`: the same argv, cwd and environment, so a restarted
  // server is the same server on the same port and not a second shape the tests never meant.
  const launch = (portArg: string): ChildProcess => spawn("node", ["--import", TSX_LOADER, CLI_ENTRY, "serve", "--port", portArg], {
    cwd: home,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env, ZETTEL_AGENT: "",
      XDG_CONFIG_HOME: configHomeOf(home), XDG_STATE_HOME: stateHomeOf(home), XDG_DATA_HOME: dataHomeOf(home),
      // AND A REAL TAB IN THE DEVELOPER'S BROWSER, WITHOUT THIS. `serve`'s human-friendly startup
      // (0.22.0) opens the shelf in the machine's browser unless suppressed, and this harness
      // starts one server PER TEST -- so a full run of this directory opened a tab per session on
      // the laptop watching it. Measured 2026-08-18, on a temp record that no longer existed by
      // the time the tab was read. Every other automated spawn in this repository sets this;
      // `startSession` was the one that predated the behaviour it needed to suppress.
      ZETTEL_NO_BROWSER: "1",
    },
  });
  const collect = (chunk: Buffer): void => { output += chunk.toString(); };
  const attach = (child: ChildProcess): ChildProcess => {
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    return child;
  };
  let server = attach(launch("0"));
  const say = (): string => output;

  let origin: string;
  let port: number;
  try {
    ({ origin, port } = await untilServing(home, server, say));
  } catch (err) {
    // A session that never came up must still leave nothing behind — otherwise the first failure
    // of the day leaks the process that caused it and every later diagnosis is polluted.
    server.kill("SIGKILL");
    await reap(server);
    rmSync(home, { recursive: true, force: true });
    throw err;
  }

  // PROVEN PER SESSION, not assumed once. The banner is the only observable that says no tab was
  // opened, and `ZETTEL_NO_BROWSER` is passed per spawn -- so a suppression that stops working
  // (a renamed variable, a copied spawn that omits it) shows up here, on the first session, rather
  // than as a pile of tabs on whichever laptop happens to be running the suite.
  expect(say(), "an automated session must not open the developer's browser").toContain("not opened");

  return {
    rec, home, seat, origin, port, output: say,
    get server() { return server; },
    // THE BUTLER RESTARTED. The one outage a tab can meet on loopback: every open event stream
    // dies at once and reconnects on its own, and the record is served again on the SAME port.
    // SIGKILL and reap first, as `stop()` does, so a restart never leaves two servers behind.
    restart: async () => {
      server.kill("SIGKILL");
      if (!(await reap(server))) throw new Error(`the session's server (pid ${server.pid}) survived SIGKILL before restart:\n${output}`);
      server = attach(launch(String(port)));
      const again = await untilServing(home, server, say);
      expect(again.port, "a restarted session must come back on its own port").toBe(port);
    },
    butlerUrl: `${origin}/${DOC_NAME}`,
    url: `${origin}/${DOC_NAME}/legacy/?as=${encodeURIComponent(seat)}`,
    stop: async () => {
      // SIGKILL AND VERIFY, in that order, and only on what this harness spawned. A `stop()` that
      // signals and returns is how a green run leaks: the suite that measured this whole migration
      // was itself producing the orphans it was meant to be counting.
      server.kill("SIGKILL");
      const gone = await reap(server);
      // Removed AFTER the server is dead, never before: a live server holds this record and would
      // be writing into a directory that is being deleted underneath it.
      rmSync(home, { recursive: true, force: true });
      if (!gone) {
        throw new Error(`the session's server (pid ${server.pid}) survived SIGKILL — it is leaked:\n${output}`);
      }
    },
  };
};

/** Click into the document and type it, at a rate a person could produce. */
export const typeInto = async (page: Page, text: string, delayMs = 30): Promise<void> => {
  await page.locator("#editor").click();
  await page.keyboard.type(text, { delay: delayMs });
};

export const waitUntilReady = async (page: Page): Promise<void> => {
  await expect(page.locator("#booting")).toBeHidden();
  await expect
    .poll(() => page.locator("#editor").evaluate((el) => el instanceof HTMLElement && el.isContentEditable), { timeout: 15_000 })
    .toBe(true);
};

/**
 * Open the pane's COMMENTS ROOT — where the right-gutter rail's job went.
 *
 * Every gate that used to reach for `#rail > .rail-card` comes through here, because reaching a
 * thread is now two gestures rather than one: the roster is a root of the right pane, and it is
 * not on screen until somebody asks for it.
 *
 * THE WAITS ARE THE POINT, not ceremony. The button exists only once the document holds a thread
 * (pane-buttons.tsx's `hasComments`), so waiting for it is the fixture check that there is a
 * roster to open at all — a click on a control that never rendered is a silent no-op, and every
 * `.comments-row` assertion downstream would then be counting an empty set and passing. The
 * button also TOGGLES, so the attributes below assert the pane ARRIVED at the list rather than
 * assuming the press opened it.
 */
export const openCommentsRoot = async (page: Page): Promise<void> => {
  const button = page.locator("[data-pane-button='comments']");
  await expect(button, "the Comments pane button appears once the document has a thread")
    .toBeVisible({ timeout: 10_000 });
  // THE BUTTON IS A TOGGLE, so this asks first. A helper called `open` that shuts the pane when
  // it was already open is a trap, and it sprang: a test that read a row and then opened a thread
  // through `openThreadFromComments` (which calls this) got a closed pane and a five-second
  // timeout on `data-occupant`, which reads as "the root never opened" rather than "it opened
  // twice".
  const pane = page.locator("#pane");
  if (await pane.getAttribute("data-occupant") !== "comments") await button.click();
  await expect(pane).toHaveAttribute("data-occupant", "comments");
  await expect(pane).toHaveAttribute("data-frame", "root");
  await expect(page.locator(".comments-row").first()).toBeVisible({ timeout: 10_000 });
};

/**
 * Open one thread THROUGH the Comments root — the gesture that replaced clicking a rail card.
 *
 * Opening PUSHES a frame onto the root rather than replacing it, and `data-frame` is what says a
 * thread is on top. Asserting it here is what stops a caller whose row selector matched nothing
 * from carrying on against a pane that never left the list: a click on a zero-match locator
 * throws, but a click on the WRONG row would not, and this pins that a thread genuinely opened.
 */
export const openThreadFromComments = async (page: Page, thread: string): Promise<void> => {
  await openCommentsRoot(page);
  await page.locator(`.comments-row[data-thread="${thread}"]`).click();
  await expect(page.locator("#pane")).toHaveAttribute("data-frame", "thread");
};
