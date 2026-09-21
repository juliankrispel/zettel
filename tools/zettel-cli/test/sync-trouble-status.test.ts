import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cmdServe, type ServeVerbOpts } from "../src/serve-verb.ts";
import { cmdServeStatus } from "../src/serve-control.ts";
import { addRoot } from "../src/roots.ts";

// `zettel serve --status` must NAME a sync binding that is failing.
//
// On 2026-09-21 six bindings pointed at demo tunnels that no longer existed. Nothing said so:
// the only evidence was 324,981 lines in a log nobody reads, and the accumulation was invisible
// until it pinned a core. A binding that has stopped being useful has to be visible in the one
// command whose job is "what is this server doing".

interface Sandbox extends ServeVerbOpts {
  readonly configDir: string;
  readonly stateDir: string;
  readonly staticDir: string;
  readonly syncRoot: string;
  readonly heldRoot: string;
  readonly lines: string[];
  readonly log: (line: string) => void;
  readonly noBrowser: boolean;
}

const sandbox = (): Sandbox => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "sync-trouble-")));
  const lines: string[] = [];
  return {
    configDir: join(base, "config"),
    stateDir: join(base, "state"),
    staticDir: join(base, "static"),
    heldRoot: join(base, "held"),
    keysRoot: join(base, "keys"),
    syncRoot: join(base, "sync"),
    noBrowser: true,
    port: 0,
    lines,
    log: (line: string) => { lines.push(line); },
  };
};

/** A folder holding one real record, added as a root of `opts`. */
const rootWith = (opts: Sandbox, name: string): void => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sync-trouble-root-")));
  const dir = join(root, `${name}.zettel`);
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  assert.equal(addRoot(root, opts).kind, "added");
};

/** A binding pointing at a port nothing listens on: connection refused, immediately and forever. */
const deadBinding = (opts: Sandbox, recordId: string): void => {
  mkdirSync(opts.syncRoot, { recursive: true });
  writeFileSync(join(opts.syncRoot, `${recordId}.json`), JSON.stringify({
    recordId, relay: "http://127.0.0.1:1", dir: join(opts.heldRoot, "gone.zettel"),
    collisions: [], pendingInvites: [],
  }));
};

/** Poll `--status` until it says what we are waiting for, rather than sleeping a guessed span. */
const statusUntil = async (opts: Sandbox, want: RegExp, budgetMs = 8_000): Promise<string> => {
  const deadline = Date.now() + budgetMs;
  let report = "";
  for (;;) {
    opts.lines.length = 0;
    await cmdServeStatus(opts);
    report = opts.lines.join("\n");
    if (want.test(report)) return report;
    if (Date.now() > deadline) return report;
    await new Promise(r => setTimeout(r, 150));
  }
};

test("--status names a sync binding that cannot reach its relay", async (t: TestContext) => {
  const opts = sandbox();
  rootWith(opts, "margin");
  deadBinding(opts, "deadrelay000000000000000000000000000000001");
  const handle = await cmdServe(opts);
  t.after(() => handle.stop());

  const report = await statusUntil(opts, /deadrelay0/);
  assert.match(report, /deadrelay0/, `--status must name the failing binding, got:\n${report}`);
  assert.match(report, /sync/i, `and say it is a sync problem, got:\n${report}`);
});

test("--status says nothing about sync when every binding is healthy", async (t: TestContext) => {
  const opts = sandbox();
  rootWith(opts, "margin");
  const handle = await cmdServe(opts);
  t.after(() => handle.stop());

  opts.lines.length = 0;
  await cmdServeStatus(opts);
  const report = opts.lines.join("\n");
  assert.doesNotMatch(report, /could not reach its relay|dormant/,
    `a clean host must not invent a sync problem, got:\n${report}`);
});
