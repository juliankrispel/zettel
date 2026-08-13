import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { docName } from "./stub-routes.ts";

// THE gate that proves the bundle is real. It must run from a directory containing no repo
// checkout, no tsx, and no workspace node_modules -- anything reachable from the repo would let
// a broken path accessor accidentally succeed, which is the whole failure class under test.
//
// Offline by construction: the package declares no dependencies, so nothing is fetched.
// This test NEVER contacts the npm registry (no publish, no view).

const PKG = dirname(dirname(fileURLToPath(import.meta.url))); // tools/zettel-cli
const SEAT = "cc/tarball-test";

// Every reference the page makes to something the SURFACE SERVER must supply: `src` and `href`
// attributes, minus anything that resolves elsewhere (absolute URLs, protocol-relative, in-page
// fragments, data: URIs). Deliberately a parse of the shipped HTML rather than a list kept
// beside it -- a list is a second copy of the page's dependencies, and the copy is what drifts.
const relativeRefs = (html: string): string[] =>
  [...html.matchAll(/\b(?:src|href)\s*=\s*"([^"]+)"/g)]
    .map((m) => m[1]!)
    .filter((u) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(u));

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

  // The manifest, DERIVED FROM THE PAGE rather than hand-listed: every relative reference the
  // packaged index.html makes must exist as a file at the path it names, resolved inside the
  // static dir exactly as the server will resolve it. A hand-written list is a second copy of
  // the page's dependencies, and the copy is what drifts -- the list said `bundle.js` existed
  // (it did) while the page asked for `dist/bundle.js` (it did not).
  const staticDir = join(install, "node_modules", "zettel", "dist", "newsprint-static");
  const packagedHtml = readFileSync(join(staticDir, "index.html"), "utf8");
  const refs = relativeRefs(packagedHtml);
  assert.ok(refs.length >= 2, `index.html must reference at least a script and a stylesheet, got: ${refs.join(", ")}`);
  for (const ref of refs) {
    assert.ok(existsSync(join(staticDir, ref)), `index.html asks for '${ref}'; the tarball ships no newsprint-static/${ref}`);
  }

  // BYTE-IDENTITY, asserted rather than assumed. The copy step in build.mjs exists so the
  // packaged assets ARE the source assets; that only holds if the two layouts resolve the same
  // references the same way, which is the property the packaged 404 disproved. Pinning it here
  // means a future divergence has to be a deliberate act with a failing test in front of it.
  const sourceHtml = readFileSync(join(dirname(PKG), "newsprint", "web", "index.html"), "utf8");
  assert.equal(packagedHtml, sourceHtml, "the packaged index.html must be the source index.html, byte for byte");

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
    // THE NAME IS PART OF THE URL NOW, so it is part of what the banner has to print. Every
    // butler route lives under `/<name>` (`one-window-many-documents`), and the URL a reader
    // copies off this line is only usable if it carries that segment -- `${origin}/doc` is a 404.
    // Captured from the banner rather than appended here: appending would assert this test's own
    // construction, while capturing asserts the tool's. Derived through `docName`, the same call
    // butler names itself through, because the record directory is randomly named per run.
    const butlerM = await waitFor(
      new RegExp(`butler serving .* on (http://127\\.0\\.0\\.1:(\\d+)/${docName(rec)})`),
    );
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

    // THE DEPENDENCY CLOSURE, not the front door.
    //
    // `assert.match(html, /bundle\.js/)` used to stand here, and it is precisely why a page
    // whose only script 404'd on every load shipped green: the broken reference
    // `./dist/bundle.js` CONTAINS the substring `bundle.js`, so the page satisfied its own
    // gate by naming a file the server would not serve. A reference is a promise; the only
    // way to check a promise is to call it. Every relative src/href the page makes is fetched
    // here, PARSED OUT OF THE HTML rather than listed, so an asset added tomorrow is covered
    // the day it is added.
    const served = relativeRefs(html);
    assert.ok(served.length >= 2, `index.html must reference at least a script and a stylesheet, got: ${served.join(", ")}`);
    for (const ref of served) {
      const res = await fetch(new URL(ref, `${surfaceUrl}/`));
      assert.equal(
        res.status, 200,
        `index.html references '${ref}' and the packaged server answers ${res.status} — the page loads and does nothing`,
      );
      assert.ok((await res.text()).length > 0, `'${ref}' is served empty`);
    }

    // ...and the script among them is a real browser bundle, not an empty file with the right
    // name served by a catch-all.
    const scripts = [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*"([^"]+)"/g)].map((m) => m[1]!);
    assert.equal(scripts.length, 1, `index.html must load exactly one script, got: ${scripts.join(", ")}`);
    const bundle = await fetch(new URL(scripts[0]!, `${surfaceUrl}/`));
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

  // 8b. THE DOOR, WALKED FROM THE TARBALL. `zettel comment` needs a block handle, and until this
  // slice no verb printed one — so this test used to reach into the record's txn JSON and decode a
  // marker id itself (a `findBlockHandle` helper, four corrections deep). That helper was the
  // harness supplying the one thing the PRODUCT could not, which meant the gate was green while the
  // stranger's path was impassable: the front page's advice ("open threads in the editor") named a
  // surface the shipped editor does not have. It is deleted. The handle now comes out of `read
  // --handles`, parsed off the screen exactly as a reader lifts it, and pasted VERBATIM.
  const handlesOut = run("node", [bin, "read", rec, "--handles"], tmp);
  const handleRows = handlesOut.split("\n")
    .map((l) => /^(\d+\.[A-Za-z0-9_-]+)\s+(\S.*)$/.exec(l))
    .filter((m): m is RegExpExecArray => m !== null);
  assert.ok(
    handleRows.length >= 1,
    `'read --handles' gave a stranger no handle to comment on, so 'comment' cannot be reached from a tarball at all:\n${handlesOut}`,
  );
  assert.match(handlesOut, /^\d+\.[A-Za-z0-9_-]+\s*$/m, `init's empty birth block must still have a marker handle:\n${handlesOut}`);
  const handle = handleRows[0]![1]!;
  assert.equal(handleRows[0]![2], "hello from the tarball", "the handle must sit beside the block it names");

  // 9. comment opens a thread that is readable from the tarball.
  const commented = run("node", [bin, "--agent", SEAT, "comment", rec, handle, "is this right?"], tmp);
  const thread = commented.match(/thread (\S+)/)?.[1];
  assert.ok(thread, `could not find a thread handle in: ${commented}`);

  // ...and the thread is really in the record, readable by the verb the front page names. Exit 0
  // is not proof; this is the step the milestone's acceptance walk turns on.
  const threadsOut = run("node", [bin, "read", rec, "--comments"], tmp);
  assert.ok(
    threadsOut.includes(thread!) && threadsOut.includes("is this right?"),
    `the thread opened from a --handles handle is not in 'read --comments':\n${threadsOut}`,
  );
});

// `findBlockHandle` used to live here: ~55 lines that opened the record's txn files, dug the
// marker ids out of `op.insert.content`, encoded them as `<counter>.<base64url(agent)>`, and
// skipped `init`'s deliberately-empty birth marker because `comment` refuses one. It carried four
// documented corrections, every one of them knowledge a READER of this tool would also have needed
// and had no way to acquire — which is the tell. A test helper that has to reimplement the product
// is measuring the helper.
//
// It is gone. Step 8b above takes the handle from `zettel read --handles`, which is the only form
// of this fact worth pinning: what a stranger can obtain. The four corrections survive where they
// belong — `blockSpans`/`commentable` in src/index.ts (the marker walk and the empty-block rule)
// and `serializePositionId` in @zettel/model (the encoding, ADR 014).
