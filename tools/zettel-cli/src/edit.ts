import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// `zettel edit <dir>` — the dev-server verb. Spawns butler (record server) and newsprint
// (editor surface) as child processes, opens a browser pointed at the surface with the
// butler + seat baked into the query string, and propagates Ctrl+C to both children.

const DEFAULT_BUTLER_PORT = 4321;
const DEFAULT_SURFACE_PORT = 5174;

// tools/zettel-cli/src/edit.ts -> tools/. Butler and newsprint are sibling tool packages;
// deriving this from import.meta.url (rather than process.cwd()) means `zettel edit` finds
// them regardless of the invoking shell's working directory -- `pnpm test` runs from
// tools/zettel-cli/, a manual smoke test typically runs from the repo root, and both must
// resolve the same sibling paths.
const TOOLS_DIR = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const BUTLER_ENTRY = join(TOOLS_DIR, "butler", "src", "index.ts");
const NEWSPRINT_DIR = join(TOOLS_DIR, "newsprint");
// tsx as an --import loader (not the `tsx` binary) so there is no wrapper process between
// this process and the child -- SIGINT/SIGTERM sent to `child` lands on the actual node
// process running the server, with no child-of-child to also chase down.
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

// Spawn one child async and return it. stdio:"inherit" so butler/newsprint's own console
// output (including their "serving on http://..." lines) is visible in the parent terminal.
const spawnChild = (
  label: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd?: string,
): ChildProcess => {
  const child = spawn("node", args, { env, stdio: "inherit", cwd });
  child.on("error", (err) => console.error(`zettel edit: ${label} failed to start: ${err.message}`));
  child.on("exit", (code, sig) => {
    if (code !== 0 && code !== null) console.error(`zettel edit: ${label} exited ${code} (${sig ?? ""})`);
  });
  return child;
};

export const cmdEdit = async (
  dir: string,
  seat: string,
  opts: { port?: number; butlerPort?: number; noBrowser?: boolean } = {},
): Promise<void> => {
  const docDir = resolve(dir);
  if (!existsSync(join(docDir, "base.json"))) {
    throw new Error(`zettel edit: no base.json in ${docDir}. Run 'zettel init ${docDir}' first.`);
  }
  const bport = opts.butlerPort ?? DEFAULT_BUTLER_PORT;
  const sport = opts.port ?? DEFAULT_SURFACE_PORT;

  const butlerEnv = { ...process.env, PORT: String(bport) };
  const surfaceEnv = { ...process.env, PORT: String(sport) };

  const butler = spawnChild(
    "butler",
    ["--import", TSX_LOADER, BUTLER_ENTRY, docDir, String(bport)],
    butlerEnv,
  );
  // newsprint's serve.mjs resolves its static files as `join("web", p)` relative to its OWN
  // cwd (see tools/newsprint/web/serve.mjs) -- it is normally launched via `pnpm dev` from
  // tools/newsprint/, so cwd is set explicitly here to match rather than inheriting ours.
  const surface = spawnChild(
    "newsprint",
    ["--import", TSX_LOADER, "web/serve.mjs"],
    surfaceEnv,
    NEWSPRINT_DIR,
  );

  const butlerUrl = `http://127.0.0.1:${bport}`;
  const url = `http://127.0.0.1:${sport}/?butler=${butlerUrl}&agent=${encodeURIComponent(seat)}`;
  console.log(`zettel edit ${docDir}`);
  console.log(`  seat    : ${seat}`);
  console.log(`  butler  : ${butlerUrl}`);
  console.log(`  surface : ${url}`);

  // Open the browser -- macOS 'open', Windows 'start', else 'xdg-open' (Linux and friends).
  // Best-effort: detached + unref so a slow/failed opener never holds the CLI's event loop
  // open, and a failure here (no GUI, e.g. CI or a headless smoke test) is not fatal.
  //
  // Suppressed by `--no-browser` or `ZETTEL_NO_BROWSER` (any non-empty value): every automated
  // spawn of `zettel edit` -- test or smoke -- MUST set one of these. Without it, a test run
  // pops a real browser tab on whatever machine runs the suite; this was caught only after it
  // had already opened tabs in Julian's live Chrome from an unattended test/smoke run. A real
  // browser opening is Task 24's acceptance step alone, driven by Julian, never a side effect
  // of CI or an agent's own verification pass.
  const noBrowser = opts.noBrowser === true || !!process.env["ZETTEL_NO_BROWSER"];
  if (noBrowser) {
    console.log("  browser : suppressed (--no-browser / ZETTEL_NO_BROWSER)");
  } else {
    const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
    // spawn() reports a missing binary via an ASYNC 'error' event on the returned
    // ChildProcess, not a synchronous throw -- a try/catch around the spawn() call alone
    // catches nothing here. An EventEmitter's 'error' event with no listener throws inside
    // Node, which crashes THIS process (taking butler+newsprint down with it) a tick after
    // the spawn call returns. Concretely: `start` is a cmd.exe builtin, not a PATH
    // executable, so `spawn("start", [url])` without `shell:true` ENOENTs on Windows; a
    // minimal Linux box without `xdg-open` installed hits the same path. The listener below
    // is what actually delivers "best-effort, URLs already printed" -- the opener's failure
    // is swallowed instead of taking the CLI down with it.
    const openerChild = spawn(opener, [url], { stdio: "ignore", detached: true });
    openerChild.on("error", () => {
      // No opener available (headless environment, or a missing platform opener) -- the
      // URLs are already printed above.
    });
    openerChild.unref();
  }

  // Propagate SIGINT/SIGTERM to both children on parent Ctrl+C / kill. Both entries are
  // spawned directly as `node --import tsx ...` (not the `tsx` CLI binary), so each `child`
  // handle IS the server process -- no child-of-child to reach separately.
  const kill = (): void => {
    butler.kill("SIGINT");
    surface.kill("SIGINT");
  };
  process.on("SIGINT", kill);
  process.on("SIGTERM", kill);

  // Await both children exiting before returning -- this is what keeps `zettel edit` running
  // in the foreground until Ctrl+C (or the children die on their own).
  await Promise.all([
    new Promise<void>((r) => butler.on("exit", () => r())),
    new Promise<void>((r) => surface.on("exit", () => r())),
  ]);
};
