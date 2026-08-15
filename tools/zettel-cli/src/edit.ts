import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { ensureServer, type Ensured } from "./ensure-server.ts";
import { displayRoot } from "./roots.ts";
import { resolve as resolveOnShelf, scan, shelve, suffixHint } from "./shelf.ts";

// `zettel edit <dir>` — A DOOR, NOT A LAUNCHER.
//
// This used to be 388 lines. It spawned a butler (record server) AND a newsprint surface (static
// server), scraped a bound port out of each child's stdout, held a client open so the butler would
// not idle-exit, opened a browser, and relayed SIGINT to both children. Every one of those
// mechanisms existed for the same reason: there was ONE PROCESS PER DOCUMENT, so opening a document
// meant becoming its landlord.
//
// There is now ONE SERVER PER PERSON. It serves every `*.zettel` under the configured roots at
// `/<name>/`, and it serves the editor page itself. So the whole verb is:
//
//     ensure a server  →  work out this document's name on it  →  open the URL
//
// and the deletions are not simplifications of the old shape, they are the old shape's REASONS
// disappearing:
//
//   * NO SPAWNING, NO PORT SCRAPING, NO `--port`/`--butler-port`. There is exactly one way to start
//     a server (`zettel serve`) and one place that decides whether to (`ensure-server.ts`).
//   * NO HOLD, NO IDLE-EXIT BUDGET, NO LOCK FILE. A hold existed to keep a per-document butler
//     alive across the seconds between choosing it and a page connecting. A shared, long-lived
//     server has no countdown for this verb to outlive, so there is nothing to hold and nothing to
//     release. (`butler-hold.ts` and butler's `lock.ts` are no longer imported here.)
//   * NO FOREGROUND. `edit` opens a browser and EXITS. It has no children to wait on, and it must
//     never stop the server: that process is shared, and Ctrl-C in the terminal that happened to
//     open a document is not a request to close everybody else's.
//
// THE PRECEDENCE CHAIN IS NOT RE-DERIVED HERE. `--server` → `ZETTEL_SERVER` → the discovery file →
// start one is written once, in `ensure-server.ts`, and cited from the five verbs that need it.

/**
 * Flags this verb used to own, and the one verb that owns what they did.
 *
 * "unknown option" is not good enough for a flag that worked last week: the person typing it has a
 * working model of the tool, and the useful thing to say is which part of that model changed.
 */
const RETIRED_FLAGS = ["--port", "--butler-port"] as const;

/** The first retired flag in an argv, or null. Matches `--port` and `--port=5174` alike. */
export const retiredEditFlag = (argv: readonly string[]): string | null => {
  for (const arg of argv) {
    for (const flag of RETIRED_FLAGS) if (arg === flag || arg.startsWith(`${flag}=`)) return flag;
  }
  return null;
};

/** No `zettel: ` prefix — index.ts's top-level handler adds one, and two reads as a stutter. */
export const retiredEditFlagRefusal = (flag: string): string =>
  `edit: ${flag} is gone, and nothing was opened. 'zettel edit' no longer starts a server of its ` +
  "own — one server per person serves every document under your roots, and 'zettel serve' is the " +
  `only thing that starts one. If you wanted to choose the port, or to watch the server's output, ` +
  `run 'zettel serve' in its own terminal; otherwise drop ${flag} and 'zettel edit' will use the ` +
  "server that is running, or start one for you.";

// The program handed the URL. `ZETTEL_OPENER` overrides the platform default — an escape hatch for
// a machine whose browser is not reachable through `xdg-open`, and the seam the gates in
// test/edit.test.ts drive so they can assert on WHAT WAS OPENED rather than on a printed line.
const openerFor = (): string[] => {
  const override = process.env["ZETTEL_OPENER"];
  if (override) return override.split(" ").filter(Boolean);
  return [process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open"];
};

/** How long the last check before opening may take. Loopback: generous already. */
const REACHABLE_TIMEOUT_MS = 5_000;

/**
 * Ask the URL itself, immediately before handing it to a browser.
 *
 * THE HANDSHAKE IS NOT THE OPEN. `ensureServer` proves a server answered; this proves THIS PAGE, at
 * THIS ADDRESS, answers now. Between the two the server can stop — a Ctrl-C in the terminal that
 * started it, a crash, a `serve` that lost a race — and the old shape's worst failure was printing
 * a success banner for an address it had already been told was dead. Refusing here costs one
 * loopback round trip and is the difference between a refusal and a browser tab full of nothing.
 *
 * Returns null when it answered, or the reason it did not, in words.
 */
const whyUnreachable = async (url: string): Promise<string | null> => {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(REACHABLE_TIMEOUT_MS),
      headers: { accept: "text/html" },
    });
    await res.body?.cancel().catch(() => {});
    return res.status === 200 ? null : `it answered HTTP ${res.status}`;
  } catch (err) {
    return `it could not be reached (${err instanceof Error ? err.message : String(err)})`;
  }
};

export interface EditOpts {
  /** `--server <origin>`, when the caller named one. Handed straight to the chain. */
  readonly server?: string | null;
  readonly noBrowser?: boolean;
  /**
   * The raw argv, so a RETIRED flag can be refused BY NAME rather than by whatever the parser
   * happens to do with it. Defaults to this process's own.
   */
  readonly argv?: readonly string[];
  /**
   * How a server is found. Real callers never pass this; tests pass one so they can sandbox the
   * state dir, or stop the server in the instant between the handshake and the open. Same seam,
   * same reasoning, as `EnsureOpts.spawn` one module over.
   */
  readonly ensure?: (flag: string | undefined) => Promise<Ensured>;
  /** Where the banner goes. Injected so a test can read it without capturing stdout. */
  readonly log?: (line: string) => void;
}

export const cmdEdit = async (dir: string, seat: string, opts: EditOpts = {}): Promise<void> => {
  const log = opts.log ?? ((line: string) => console.log(line));

  // BEFORE ANYTHING ELSE, including the disk check: a person who typed a flag that no longer exists
  // is owed the answer to what they typed, not a report about the directory they named.
  const retired = retiredEditFlag(opts.argv ?? process.argv.slice(2));
  if (retired !== null) throw new Error(retiredEditFlagRefusal(retired));

  const named = resolvePath(dir);
  if (!existsSync(join(named, "base.json"))) {
    const hint = suffixHint(named);
    throw new Error(hint === ""
      ? `edit: no base.json in ${named}. Run 'zettel init ${named}' first.`
      : `edit: no base.json in ${named}${hint}`);
  }
  // REALPATHED, because the shelf is. `shelf.ts` realpaths every root it walks, so on macOS a
  // record reached through /var/... would not match its own entry under /private/var/... and this
  // verb would report a document the server serves as one it does not.
  const docDir = realpathSync(named);

  const { origin, how, facts } = await (opts.ensure ?? ((flag) => ensureServer(flag)))(
    opts.server ?? undefined,
  );

  // THE NAME, AS THE SERVER SEES IT — derived from the server's OWN roots, through the same module
  // the server names documents with. Not guessed from the directory's basename: a name is only
  // unique against a shelf, and the shelf is the server's, not ours.
  //
  // TOLERANTLY, BECAUSE THE SERVER IS TOLERANT. `shelfFor` is the STRICT walk, and this line is
  // reached only when a server is already running and answering -- a server that, by design, keeps
  // serving its reachable roots while one is unreachable. Walking strictly here made `zettel edit`
  // the one place that still died of a dead volume, on a document under a healthy root, and it
  // died with `scan`'s own `zettel: ` prefix doubled by index.ts and no door named.
  const found = resolveOnShelf(shelve(scan(facts.roots, { onUnreachableRoot: "report" }).docs), docDir);
  if (found.kind !== "one") {
    // A URL FOR A DOCUMENT THE SERVER CANNOT SERVE IS A LINK THAT 404s. This is the refusal that
    // did not exist while `edit` started its own butler for whatever directory it was pointed at:
    // there was no shelf to be absent from. Now there is, and being outside it is the ordinary
    // first-run state — so the refusal's whole job is to name the one command that fixes it.
    const serving = facts.documents.length === 0
      ? "It is serving no documents at all"
      : `It is serving ${facts.documents.length} document${facts.documents.length === 1 ? "" : "s"} ` +
        `(${facts.documents.join(", ")})`;
    throw new Error(
      `edit: the server at ${origin} does not serve ${docDir}, so there is no address to open. ` +
      `${serving} under ${facts.roots.map(displayRoot).join(", ")}. Nothing was opened. ` +
      `Run 'zettel roots add ${dirname(docDir)}' to put this record on the shelf — the running ` +
      "server picks it up immediately.",
    );
  }
  const name = found.doc.name;

  // `?as=` IS THE ONLY QUERY PARAMETER. `?butler=`, `?doc=` and `?agent=` are gone: the page is
  // served from the same place as the record, so it already knows which server it is talking to and
  // which document it is showing. The only thing it cannot know is who is reading.
  const url = `${origin}/${name}/?as=${encodeURIComponent(seat)}`;

  const unreachable = await whyUnreachable(url);
  if (unreachable !== null) {
    throw new Error(
      `edit: ${origin} answered when this command started, and ${unreachable} when it went to open ` +
      `${url}. Nothing was opened — the record is safe on disk at ${docDir}. Run 'zettel serve' to ` +
      "start a server, or 'zettel edit' again to find one.",
    );
  }

  log(`zettel edit ${docDir}`);
  log(`  seat    : ${seat}`);
  // NAME HOW IT WAS FOUND, not just where it is. `(spawned)` versus `(discovered)` versus
  // `(--server)` is the difference between five minutes and an afternoon the first time someone is
  // talking to a server they did not expect to be talking to.
  log(`  server  : ${origin} (${how})`);
  log(`  document: ${name}`);
  log(`  open    : ${url}`);

  // Suppressed by `--no-browser` or `ZETTEL_NO_BROWSER` (any non-empty value): every automated spawn
  // of `zettel edit` -- test or smoke -- MUST set one of these, or drive `ZETTEL_OPENER` at
  // something harmless. Without it, an unattended run pops a real browser tab on whatever machine
  // is running; this was caught only after it had already opened tabs in Julian's live Chrome.
  if (opts.noBrowser === true || !!process.env["ZETTEL_NO_BROWSER"]) {
    log("  browser : suppressed (--no-browser / ZETTEL_NO_BROWSER)");
    return;
  }

  const [opener, ...openerArgs] = openerFor();
  // spawn() reports a missing binary via an ASYNC 'error' event on the returned ChildProcess, not a
  // synchronous throw -- a try/catch around the spawn() call alone catches nothing here. An
  // EventEmitter's 'error' event with no listener throws inside Node, which kills this process a
  // tick after spawn returns. Concretely: `start` is a cmd.exe builtin rather than a PATH
  // executable, so Windows ENOENTs; a minimal Linux box without `xdg-open` does the same. The
  // listener below is what makes the opener's failure best-effort rather than fatal -- the URL is
  // already printed above.
  const openerChild = spawn(opener!, [...openerArgs, url], { stdio: "ignore", detached: true });
  openerChild.on("error", () => {});
  openerChild.unref();
};
