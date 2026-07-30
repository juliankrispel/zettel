import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { serializePositionId } from "@zettel/model";

// THE gate that proves the bundle is real. It must run from a directory containing no repo
// checkout, no tsx, and no workspace node_modules -- anything reachable from the repo would let
// a broken path accessor accidentally succeed, which is the whole failure class under test.
//
// Offline by construction: the package declares no dependencies, so nothing is fetched.
// This test NEVER contacts the npm registry (no publish, no view).

const PKG = dirname(dirname(fileURLToPath(import.meta.url))); // tools/zettel-cli
const SEAT = "cc/tarball-test";

const run = (cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): string =>
  execFileSync(cmd, args, { cwd, encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });

test("the packed tarball installs into a bare directory and works end to end", async (t) => {
  const tmp = `/tmp/zettel-pack-${Math.random().toString(36).slice(2)}`;
  const install = join(tmp, "install");
  const rec = join(tmp, "rec");
  mkdirSync(install, { recursive: true });

  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  // 1-2. Build and pack.
  run("node", ["build.mjs"], PKG);
  const packed = run("npm", ["pack", "--pack-destination", tmp], PKG).trim().split("\n").pop()!;
  const tarball = join(tmp, packed);
  assert.ok(existsSync(tarball), `pack must produce a tarball, got ${packed}`);

  // 3. Install into a tree whose node_modules starts empty.
  run("npm", ["init", "-y"], install);
  run("npm", ["install", tarball, "--no-audit", "--no-fund"], install);
  const bin = join(install, "node_modules", "zettel", "dist", "zettel.js");
  assert.ok(existsSync(bin), "the tarball must contain dist/zettel.js");

  // The manifest: a missing static asset fails HERE rather than in a stranger's browser.
  const staticDir = join(install, "node_modules", "zettel", "dist", "newsprint-static");
  for (const f of ["index.html", "newsprint.css", "bundle.js"]) {
    assert.ok(existsSync(join(staticDir, f)), `tarball must ship newsprint-static/${f}`);
  }

  // 4. init, from a cwd with no git and no repo.
  // XDG_CONFIG_HOME inside the tarball fixture: `init --agent` stores the seat in per-user
  // config now, and this suite must not write to the developer's real ~/.config/zettel.
  run("node", [bin, "init", rec, "--agent", SEAT], tmp, { XDG_CONFIG_HOME: join(tmp, "xdg") });
  assert.ok(existsSync(join(rec, "base.json")));
  const txnFiles = readdirSync(join(rec, "txns"), { recursive: true }) as string[];
  assert.ok(txnFiles.some((f) => String(f).endsWith(".json")), "init must write a birth txn");

  // 4b. The paired NEGATIVE: with no identity and no TTY, init must REFUSE -- not hang on a
  // prompt nobody can answer. A blocking prompt here would turn every future CI run into a
  // timeout with no message, which is the failure mode this pairing exists to catch.
  let refused = false;
  try {
    run("node", [bin, "init", join(tmp, "rec2")], tmp, { ZETTEL_AGENT: "", XDG_CONFIG_HOME: join(tmp, "xdg") });
  } catch {
    refused = true;
  }
  assert.equal(refused, true, "a non-TTY init with no identity must refuse, not prompt");

  // 5-6. edit, on ephemeral ports, browser suppressed.
  const child = spawn("node", [bin, "edit", rec, "--agent", SEAT, "--no-browser", "--port", "0", "--butler-port", "0"], {
    cwd: tmp,
    env: { ...process.env, ZETTEL_NO_BROWSER: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d: Buffer) => { out += d.toString(); });
  child.stderr.on("data", (d: Buffer) => { out += d.toString(); });

  const waitFor = async (re: RegExp, ms = 15000): Promise<RegExpMatchArray> => {
    const deadline = Date.now() + ms;
    for (;;) {
      const m = out.match(re);
      if (m) return m;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${re}\n--- output ---\n${out}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  };

  try {
    const butlerM = await waitFor(/butler serving .* on (http:\/\/127\.0\.0\.1:(\d+))/);
    const surfaceM = await waitFor(/newsprint surface on (http:\/\/127\.0\.0\.1:(\d+))/);
    const butlerUrl = butlerM[1]!;
    const surfaceUrl = surfaceM[1]!;
    assert.notEqual(butlerM[2], "0", "butler must print the BOUND port, not the requested 0");
    assert.notEqual(surfaceM[2], "0", "newsprint must print the BOUND port, not the requested 0");

    // 7. Both servers answer, and the surface serves the bundle the page asks for.
    const doc = await fetch(`${butlerUrl}/doc`);
    assert.equal(doc.status, 200);
    const index = await fetch(`${surfaceUrl}/`);
    assert.equal(index.status, 200);
    const html = await index.text();
    assert.match(html, /bundle\.js/, "index.html must reference the bundle");
    const bundle = await fetch(`${surfaceUrl}/bundle.js`);
    assert.equal(bundle.status, 200);
    assert.match(bundle.headers.get("content-type") ?? "", /javascript/);
    assert.ok((await bundle.text()).length > 1000, "the browser bundle must not be empty");
  } finally {
    // 10. SIGINT stops both children.
    child.kill("SIGINT");
    await new Promise<void>((r) => { child.on("exit", () => r()); setTimeout(() => r(), 2000); });
  }

  // 8. append, then read it back.
  run("node", [bin, "--agent", SEAT, "append", rec, "hello from the tarball"], tmp);
  const reading = run("node", [bin, "read", rec], tmp);
  assert.match(reading, /hello from the tarball/);

  // 9. comment then summon: exactly ONE line on stdout, and it survives a real shell.
  const commented = run("node", [bin, "--agent", SEAT, "comment", rec, findBlockHandle(rec), "is this right?"], tmp);
  const thread = commented.match(/thread (\S+)/)?.[1];
  assert.ok(thread, `could not find a thread handle in: ${commented}`);
  const summoned = run("node", [bin, "summon", rec, thread!, "--agent", SEAT], tmp);
  const lines = summoned.trim().split("\n");
  assert.equal(lines.length, 1, `summon must print exactly one line, got ${lines.length}:\n${summoned}`);
  assert.match(lines[0]!, /^ZETTEL_AGENT=\S+ claude -p '.*'$/);
  assert.doesNotMatch(lines[0]!, /CLAUDE\.md/);
});

// A block handle to comment on, read back out of the record's txn files -- specifically a block
// that has TEXT, not the (still-empty) birth marker.
//
// PROVED against real `zettel init`/`append` output (not guessed), three corrections deep:
//
// #1 -- envelope shape: the on-disk txn is FLAT (`{ agent, meta, ops, range, seq, tv }`), no
// wrapping `tx` field, so the `env.tx.ops` half of the fallback below never actually fires for
// files this CLI writes; it stays only because it costs nothing and matches @zettel/model's
// in-memory `{ tx: { ops } }` shape if that ever leaks to disk.
//
// #2 -- where the runs live: each splice op carries its inserted runs at `op.insert.content`
// (packages/model/src/ops.ts's `Splice` type: `insert?: { after, content: readonly Run[] }`),
// NOT `op.runs` -- there is no `runs` field anywhere in a serialized op. `op.runs` is a method on
// a live Doc's RunStore (`doc.store.runs()`), not a JSON property; guessing it here silently
// returned `[]` and made this throw "no block marker found" for a reason unrelated to what the
// test proves.
//
// #3 -- handle encoding: a block HANDLE (what `comment`/`parsePositionId` accept) is NOT
// `${agent}.${counter}` -- that string failed with "non-digit-start token is a reserved/unknown
// format". The canonical wire format (packages/model/src/ids.ts, ADR 014) is
// `${counter}.${base64urlUnpadded(utf8(agent))}`, produced by `serializePositionId` -- the same
// function index.ts's `cmdComment` path parses via `parsePositionId(handle)`.
//
// #4 -- WHICH marker: the first marker found is `init`'s birth marker, an INTENTIONALLY empty
// paragraph (init.ts: "the birth marker is a paragraph so the newly-init'd doc is mountable as
// an empty paragraph"). `cmdComment` refuses an empty block (index.ts:177, "cannot comment an
// empty block") -- confirmed by running it: the birth marker's handle fails there, not at
// summon. The block worth commenting on is the one `append` created ("hello from the tarball"),
// identifiable in the raw op shape as a marker immediately followed by a "text" run in the same
// `content` array. Take the LAST such marker across all txn files, so a record with more than
// one appended block still lands on real content instead of the first (possibly still-empty)
// one.
const findBlockHandle = (rec: string): string => {
  const dir = join(rec, "txns");
  const walk = (d: string): string[] =>
    readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith(".json") ? [join(d, e.name)] : []);
  let fallback: string | undefined;
  let withContent: string | undefined;
  for (const f of walk(dir)) {
    const env = JSON.parse(readFileSync(f, "utf8"));
    const ops = env?.tx?.ops ?? env?.ops ?? [];
    for (const op of ops) {
      const content = op?.insert?.content ?? [];
      for (let i = 0; i < content.length; i++) {
        const run = content[i];
        if (run?.kind !== "marker" || !run?.id) continue;
        fallback ??= serializePositionId(run.id);
        const next = content[i + 1];
        if (next && next.kind !== "marker") withContent = serializePositionId(run.id);
      }
    }
  }
  if (withContent) return withContent;
  if (fallback) return fallback;
  throw new Error(`no block marker found in ${rec}`);
};
