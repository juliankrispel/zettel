import { test, type TestContext } from "node:test";
import { spawn, type ChildProcess } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { cmdServe, type ServeVerbOpts } from "../src/serve-verb.ts";
import { discoveryPath, originOfRecord, readServer } from "../src/discovery.ts";
import { addRoot } from "../src/roots.ts";
import { cliEntry, newsprintPackageDir, spawnArgsFor } from "../src/paths.ts";

// THE PAGE THE SERVER SERVES MUST BE A PAGE THAT WORKS.
//
// In a source checkout `web/dist/bundle.js` does not exist until esbuild has written it -- the
// directory is gitignored, so a fresh clone has none. The page asks for it by name. The build used
// to happen in `serve.mjs`, which is now DELETED; without a build, `zettel serve` would bind a
// port and hand out a page whose only script 404s. That failure is not merely unreported, it is
// UNREPORTABLE: every notice the surface can draw is drawn by the script that did not load.
//
// GATED BY THE PAGE'S OWN PROMISE, NEVER BY A LIST. This file never names bundle.js or
// newsprint.css. It reads whatever the served HTML asks for and demands all of it, because a
// hand-written list is a second copy of the page's dependencies and the copy is what drifts. The
// packaged surface shipped green once with exactly this defect: the assertion looked for the
// substring "bundle.js", and the broken reference `./dist/bundle.js` contains it.
//
// EVERYTHING HERE BUILDS THE REAL tools/newsprint. That is why it is one file: node's test runner
// runs FILES in parallel and tests within a file in order, and two suites racing over
// `web/dist/` -- one deleting it while the other serves it -- would be a flake nobody could read.
//
// ⚠️ ONE RESIDUAL RACE, NAMED SO A STRANGE FAILURE ELSEWHERE HAS A POINTER. `help-examples.test.ts`
// spawns a real `zettel serve`, which in source mode now also builds, and this file deletes
// `web/dist/` once. If that single `rmSync` lands inside the other process's write, THAT test fails
// with "serve never printed a bound origin" and nothing in its output mentions this file. The
// window is one unlink against a ~250ms build that runs a handful of times per suite, so it has not
// been observed; if it ever is, the fix is to serialise the two files, not to weaken this gate --
// the unbuilt tree IS the condition under test.

interface Sandbox extends ServeVerbOpts {
  readonly configDir: string;
  readonly stateDir: string;
  readonly lines: string[];
  readonly log: (line: string) => void;
  readonly noBrowser: boolean;
}

/** No `staticDir`: this file is about the surface `zettel serve` REALLY serves. */
const sandbox = (): Sandbox => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "serve-page-")));
  const lines: string[] = [];
  return {
    configDir: join(base, "config"),
    stateDir: join(base, "state"),
    // cmdServe mkdirs this unconditionally at startup (spec §3, production behaviour): keep it
    // OUT of the developer's real $XDG_DATA_HOME/zettel/held.
    heldRoot: join(base, "held"),
    // Same reason, for the keystore (spec §5, Kasten Ruling 1): keep it OUT of the developer's
    // real $XDG_DATA_HOME/zettel/keys.
    keysRoot: join(base, "keys"),
    noBrowser: true,
    // Port 0 ALWAYS in tests: node runs test files concurrently, and an unpinned fixture would
    // claim the real default (9388) — colliding with sibling suites and with any live host on
    // the developer's machine (and, worse, ADOPTING one — Task 4). See the plan's global rule.
    port: 0,
    lines,
    log: (line: string) => { lines.push(line); },
  };
};

const rootWith = (opts: { configDir: string }, ...names: readonly string[]): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "serve-page-root-")));
  for (const name of names) {
    const dir = join(root, `${name}.zettel`);
    mkdirSync(join(dir, "txns"), { recursive: true });
    writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  }
  assert.equal(addRoot(root, opts).kind, "added");
  return root;
};

/**
 * Every RELATIVE thing the page asks the server for.
 *
 * Absolute and protocol-relative references are somebody else's server and not this gate's
 * business; `#`, `data:` and `mailto:` are not fetches at all. What is left is exactly the set
 * this server promised to be able to answer.
 */
const referencesIn = (html: string): string[] => {
  const found = new Set<string>();
  for (const [, ref] of html.matchAll(/\b(?:src|href)\s*=\s*"([^"]+)"/gu)) {
    if (ref === undefined || ref === "") continue;
    if (/^[a-z][a-z0-9+.-]*:/iu.test(ref) || ref.startsWith("//") || ref.startsWith("#")) continue;
    found.add(ref);
  }
  return [...found];
};

test("in a tree with NO prior build, every asset both served pages ask for answers 200", async (t: TestContext) => {
  // The fresh-checkout state, made real rather than assumed: the built surface is deleted, and the
  // only thing that can put it back is `zettel serve` itself.
  const distDirs = [
    join(newsprintPackageDir(), "web", "dist"),
    join(newsprintPackageDir(), "web", ".shell", "dist"),
  ];
  for (const dist of distDirs) rmSync(dist, { recursive: true, force: true });
  assert.equal(
    distDirs.some(existsSync), false,
    "the fixture must actually start with both static entries unbuilt",
  );

  const opts = sandbox();
  rootWith(opts, "margin");
  const handle = await cmdServe(opts);
  t.after(() => handle.stop());

  const failures: string[] = [];
  for (const path of ["/margin/", "/margin/.shell/"]) {
    const pageUrl = `${handle.origin}${path}`;
    const page = await fetch(pageUrl);
    if (page.status !== 200) {
      failures.push(`${path} -> HTTP ${page.status}`);
      continue;
    }
    const refs = referencesIn(await page.text());
    // A CLOSURE OF ZERO IS VACUOUS. Without this, deleting the page's script tag would make the
    // whole gate pass — the strongest possible version of the defect it exists to catch.
    assert.ok(refs.length >= 2, `${path} must ask for its own assets; found ${JSON.stringify(refs)}`);
    for (const ref of refs) {
      const url = new URL(ref, pageUrl);
      const res = await fetch(url);
      const body = await res.text();
      if (res.status !== 200) failures.push(`${ref} -> HTTP ${res.status} at ${url.pathname}`);
      else if (body.length === 0) failures.push(`${ref} -> 200 with an empty body at ${url.pathname}`);
    }
  }
  assert.deepEqual(
    failures, [],
    `every asset the page asks for must be served — the page renders and saves nothing without them:\n${failures.join("\n")}`,
  );
});

test("the build is said out loud, because it takes a moment and silence reads as a hang", async (t: TestContext) => {
  // Its own test rather than one more assertion on the closure gate above: an announcement that
  // fires before the fetches would fail FIRST under any mutation, and a gate that shadows the gate
  // it sits beside cannot be measured on its own. Separately, this one needs no unbuilt tree —
  // the build runs on every source-mode start, which is the point.
  const opts = sandbox();
  rootWith(opts, "margin");
  const handle = await cmdServe(opts);
  t.after(() => handle.stop());

  assert.match(
    opts.lines.join("\n"), /building/i,
    `starting must say what it is waiting on, got:\n${opts.lines.join("\n")}`,
  );
});

/** Wait for a condition, bounded. Returns whether it came true, so the caller's assertion names
 *  the property rather than failing as a bare timeout. */
const until = async (cond: () => boolean | Promise<boolean>, ms: number): Promise<boolean> => {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await cond()) return true;
    if (Date.now() >= deadline) return false;
    await delay(50);
  }
};

test("a real `zettel serve` process stops when asked over HTTP, releases its note, and exits 0", async (t: TestContext) => {
  // In-process tests can prove the note is released and the listener closed; they cannot prove the
  // PROCESS ends, because they are the process. A leaked timer or an unclosed record would keep a
  // detached server alive after it had told everyone it was gone, and only a real child can see it.
  // No signal is sent here — that is the property, and `t.after` only reaps if the test failed.
  const base = realpathSync(mkdtempSync(join(tmpdir(), "serve-child-")));
  const configDir = join(base, "config-home", "zettel");
  const root = rootWith({ configDir }, "margin", "roadmap");
  // `zettel serve`'s subprocess claims the CONFIGURED port (default 9388) — which on this
  // machine may be a REAL live host, which this spawn would then ADOPT (or fail to bind, since
  // adoption is not this task's job — see Task 4). Port 0 ALWAYS in tests, same reason and same
  // rule as every in-process fixture in this suite.
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "serve.json"), JSON.stringify({ port: 0 }));
  // A REAL CHILD PROCESS runs the REAL `zettel serve`, which now mkdirs a held root at startup
  // unconditionally (spec §3) — XDG_DATA_HOME must be scoped here exactly as XDG_STATE_HOME and
  // XDG_CONFIG_HOME already are, or this spawned process touches the developer's real
  // ~/.local/share/zettel/held.
  const env = {
    ...process.env,
    XDG_STATE_HOME: join(base, "state-home"),
    XDG_CONFIG_HOME: join(base, "config-home"),
    XDG_DATA_HOME: join(base, "data-home"),
  };
  void root; // named for the reader: it is the folder the roots file above now points at
  const note = { stateDir: join(base, "state-home", "zettel") };

  const child: ChildProcess = spawn(process.execPath, [...spawnArgsFor(cliEntry()), "serve", "--no-browser"], {
    env, stdio: "ignore",
  });
  let exited: number | null = null;
  child.on("exit", (code) => { exited = code; });
  // Registered BEFORE the first wait: a `until()` that gives up throws, and a reaper registered
  // after it would never be installed. Bounded, and it signals only what this test spawned.
  t.after(async () => {
    if (exited === null) { child.kill("SIGKILL"); await until(() => exited !== null, 5000); }
  });

  assert.equal(
    await until(() => readServer(note) !== null, 60_000), true,
    "the child must write a discovery note — nothing else can say where it is",
  );
  const standing = readServer(note)!;
  const origin = originOfRecord(standing);
  assert.equal(
    await until(async () => (await fetch(`${origin}/.well-known/zettel`).then((r) => r.status).catch(() => 0)) === 200, 30_000),
    true, "and answer at the address it published",
  );

  const res = await fetch(`${origin}/.well-known/zettel/stop`, { method: "POST" });
  assert.equal(res.status, 200, "the stop must be acknowledged before the socket goes");
  assert.equal(((await res.json()) as { stopping?: unknown }).stopping, true);

  assert.equal(await until(() => exited !== null, 30_000), true, "the process must END, not merely stop listening");
  assert.equal(exited, 0, "a server that was asked to stop exited cleanly, so its status is 0");
  assert.equal(
    existsSync(discoveryPath(note)), false,
    "and it released its own note on the way out — the only correct way for a claim to disappear",
  );
});
