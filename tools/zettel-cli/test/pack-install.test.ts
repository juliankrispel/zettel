import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { linksSweeperEntry, stateSweeperEntry } from "../src/paths.ts";
import { readServer } from "../src/discovery.ts";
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
// Exclude /.app/ refs: they are server-route aliases into newsprint-static/app/, verified by
// the five explicit assertions below, not by this auto-derived check.
const relativeRefs = (html: string): string[] =>
  [...html.matchAll(/\b(?:src|href)\s*=\s*"([^"]+)"/g)]
    .map((m) => m[1]!)
    .filter((u) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\/\.app\/)/i.test(u));

const run = (cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): string =>
  execFileSync(cmd, args, { cwd, encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });

/**
 * Stop the server this fixture caused to exist, by IDENTITY.
 *
 * `zettel edit` starts a server when none is running, and that server is detached and outlives the
 * command on purpose -- so a tarball run leaves one behind unless something stops it. The pid comes
 * from THIS FIXTURE'S OWN discovery note, in a temp state dir nothing else can have written; this
 * never signals a pid it did not cause to exist, and never asks who is holding a port. It watches
 * for a floor rather than until the first absence: a note that has not been written yet is not
 * proof that nothing is coming.
 */
const reapServer = async (stateDir: string): Promise<void> => {
  const floor = Date.now() + 8_000;
  let quiet = 0;
  while (Date.now() < floor || quiet < 5) {
    const pid = readServer({ stateDir })?.pid ?? null;
    if (pid === null) quiet++;
    else { quiet = 0; try { process.kill(pid, "SIGTERM"); } catch { /* already gone */ } }
    await new Promise((r) => setTimeout(r, 200));
  }
};

test("the packed tarball installs into a bare directory and works end to end", async (t) => {
  const tmp = `/tmp/zettel-pack-${Math.random().toString(36).slice(2)}`;
  const install = join(tmp, "install");
  // A ROOT, AND A `*.zettel` RECORD INSIDE IT. The shelf is what gives a document an address, and it
  // only ever sees `<something>.zettel` directories under a configured root -- so a tarball run that
  // wants to OPEN a document has to arrange both, exactly as a person would.
  const docs = join(tmp, "docs");
  const rec = join(docs, "rec.zettel");
  mkdirSync(install, { recursive: true });
  mkdirSync(docs, { recursive: true });

  // EVERY USER-WRITABLE DIRECTORY, INSIDE THE FIXTURE. Config holds roots and seats; state holds
  // the discovery note that says where the server is; npm's cache is where `npm pack` and
  // `npm install` stage their own files. Without the state dir this test would find -- or start,
  // or stop -- the developer's own live server from a tarball run. Without the cache override a
  // broken or unwritable global npm cache can stop the supposedly-bare walk before Zettel runs.
  const stateHome = join(tmp, "xdg", "state");
  const XDG = {
    XDG_CONFIG_HOME: join(tmp, "xdg", "config"),
    XDG_STATE_HOME: stateHome,
    // `edit`'s real fallback spawns a real, detached `zettel serve`, which now mkdirs a held
    // root at startup unconditionally (spec §3). Without this, that spawned server would create
    // the developer's real ~/.local/share/zettel/held.
    XDG_DATA_HOME: join(tmp, "xdg", "data"),
    NPM_CONFIG_CACHE: join(tmp, "npm-cache"),
  };
  // `edit`'s real fallback spawns a real, detached `zettel serve`, which now claims the
  // CONFIGURED port (default 9388) — which on this machine may be a REAL live host, which that
  // spawn would then ADOPT (or fail to bind, since adoption is not this task's job — see
  // Task 4). Port 0 ALWAYS in tests, same reason and same rule as every other fixture that can
  // reach a real `zettel serve` boot.
  const configDirForServe = join(XDG.XDG_CONFIG_HOME, "zettel");
  mkdirSync(configDirForServe, { recursive: true });
  writeFileSync(join(configDirForServe, "serve.json"), JSON.stringify({ port: 0 }));
  const stateDir = join(stateHome, "zettel");

  t.after(async () => {
    await reapServer(stateDir);
    rmSync(tmp, { recursive: true, force: true });
  });

  // 1-2. Build and pack.
  run("node", ["build.mjs"], PKG);
  const packed = run("npm", ["pack", "--pack-destination", tmp], PKG, XDG).trim().split("\n").pop()!;
  const tarball = join(tmp, packed);
  assert.ok(existsSync(tarball), `pack must produce a tarball, got ${packed}`);

  // 3. Install into a tree whose node_modules starts empty.
  run("npm", ["init", "-y"], install, XDG);
  run("npm", ["install", tarball, "--no-audit", "--no-fund"], install, XDG);
  const bin = join(install, "node_modules", "zettel", "dist", "zettel.js");
  assert.ok(existsSync(bin), "the tarball must contain dist/zettel.js");

  // The link sweeper, which `zettel serve` spawns by path. Its NAME is derived from the accessor
  // that resolves it rather than typed here, for the reason the manifest check below spells out:
  // a hand-copied name is a second definition, and the copy is what drifts. In this process
  // BUNDLED is false, so the accessor names the source file; the tarball ships its built sibling.
  const sweeperInTarball = join(
    install, "node_modules", "zettel", "dist",
    basename(linksSweeperEntry()).replace(/\.ts$/, ".js"),
  );
  assert.ok(existsSync(sweeperInTarball), `zettel serve spawns ${basename(sweeperInTarball)}; the tarball ships none`);

  // The state sweeper, spawned by the same server on the same terms. Same derivation as above:
  // the accessor names the source file in this process, and the tarball must ship its built sibling.
  const stateSweeperInTarball = join(
    install, "node_modules", "zettel", "dist",
    basename(stateSweeperEntry()).replace(/\.ts$/, ".js"),
  );
  assert.ok(existsSync(stateSweeperInTarball), `zettel serve spawns ${basename(stateSweeperInTarball)}; the tarball ships none`);

  // The manifest, DERIVED FROM THE PAGE rather than hand-listed: every relative reference the
  // packaged index.html makes must exist as a file at the path it names, resolved inside the
  // static dir exactly as the server will resolve it. A hand-written list is a second copy of
  // the page's dependencies, and the copy is what drifts -- the list said `bundle.js` existed
  // (it did) while the page asked for `dist/bundle.js` (it did not).
  const staticDir = join(install, "node_modules", "zettel", "dist", "newsprint-static");
  const packagedChangesCss = join(staticDir, ".shell", "changes.css");
  const sourceChangesCss = join(dirname(PKG), "newsprint", "web", ".shell", "changes.css");
  assert.ok(existsSync(packagedChangesCss), "the tarball ships no .shell/changes.css for the mounted Changes link");
  assert.equal(readFileSync(packagedChangesCss, "utf8"), readFileSync(sourceChangesCss, "utf8"));
  const packagedSuggestionsCss = join(staticDir, ".shell", "suggestions.css");
  const sourceSuggestionsCss = join(dirname(PKG), "newsprint", "web", ".shell", "suggestions.css");
  assert.ok(existsSync(packagedSuggestionsCss), "the tarball ships no .shell/suggestions.css for the mounted Suggestions link");
  assert.equal(readFileSync(packagedSuggestionsCss, "utf8"), readFileSync(sourceSuggestionsCss, "utf8"));
  const packagedTransient = join(staticDir, ".shell", "transient.js");
  const sourceTransient = join(dirname(PKG), "newsprint", "web", ".shell", "transient.js");
  assert.ok(existsSync(packagedTransient), "the tarball ships no .shell/transient.js for dismissible transients");
  assert.equal(readFileSync(packagedTransient, "utf8"), readFileSync(sourceTransient, "utf8"));
  const htmlPaths = (readdirSync(staticDir, { recursive: true }) as string[])
    .filter((path) => path.endsWith(".html"))
    .sort();
  // THREE PAGES SINCE 2026-09-28: the front door, the classic reading page and the zoom page.
  // `.shell/staff.html` was the fourth and retired with the in-app runner it managed (board row
  // 180). Asserted exactly rather than as a floor, so a page that stops shipping is a failure and
  // not a quieter tarball.
  assert.deepEqual(htmlPaths, [".shell/index.html", ".shell/zoom/index.html", "index.html"],
    `the tarball must ship every static page, got: ${htmlPaths.join(", ")}`);
  for (const htmlPath of htmlPaths) {
    const packagedHtml = readFileSync(join(staticDir, htmlPath), "utf8");
    const refs = relativeRefs(packagedHtml);
    assert.ok(refs.length >= 2, `${htmlPath} must reference at least a script and a stylesheet, got: ${refs.join(", ")}`);
    for (const ref of refs) {
      assert.ok(
        existsSync(join(dirname(join(staticDir, htmlPath)), ref)),
        `${htmlPath} asks for '${ref}'; the tarball ships no matching asset`,
      );
    }
    const sourceHtml = readFileSync(join(dirname(PKG), "newsprint", "web", htmlPath), "utf8");
    assert.equal(packagedHtml, sourceHtml, `packaged ${htmlPath} must match its source byte for byte`);
  }

  for (const f of ["app/manifest.webmanifest", "app/icon-192.png", "app/icon-512.png",
                   "app/icon-maskable.png", "app/apple-touch-icon.png"]) {
    assert.ok(existsSync(join(staticDir, f)), `the tarball ships no newsprint-static/${f} — the installed app has no mark`);
  }

  // BYTE-IDENTITY, asserted rather than assumed. The copy step in build.mjs exists so the
  // packaged assets ARE the source assets; that only holds if the two layouts resolve the same
  // references the same way, which is the property the packaged 404 disproved. Pinning it here
  // means a future divergence has to be a deliberate act with a failing test in front of it.
  // 4. init, from a cwd with no git and no repo.
  // XDG_CONFIG_HOME inside the tarball fixture: `init --agent` stores the seat in per-user
  // config now, and this suite must not write to the developer's real ~/.config/zettel.
  run("node", [bin, "init", rec, "--agent", SEAT], tmp, XDG);
  assert.ok(existsSync(join(rec, "base.json")));
  const txnFiles = readdirSync(join(rec, "txns"), { recursive: true }) as string[];
  assert.ok(txnFiles.some((f) => String(f).endsWith(".json")), "init must write a birth txn");

  // 4b. The paired NEGATIVE: with no identity and no TTY, init must REFUSE -- not hang on a
  // prompt nobody can answer. A blocking prompt here would turn every future CI run into a
  // timeout with no message, which is the failure mode this pairing exists to catch.
  let refused = false;
  try {
    run("node", [bin, "init", join(docs, "rec2.zettel")], tmp, { ...XDG, ZETTEL_AGENT: "" });
  } catch {
    refused = true;
  }
  assert.equal(refused, true, "a non-TTY init with no identity must refuse, not prompt");

  // 5-6. edit: A DOOR, NOT A LAUNCHER. There are no ports to pass and no second process to wait
  // for -- `zettel edit` ensures a server (starting one if none is running), works out this
  // document's name on it, opens a URL and RETURNS. So this is a plain synchronous run with the
  // browser suppressed, and the interesting output is the address it printed.
  run("node", [bin, "roots", "add", docs], tmp, XDG);
  const editOut = run("node", [bin, "edit", rec, "--agent", SEAT, "--no-browser"], tmp, XDG);
  assert.match(
    editOut, /server\s+: http:\/\/127\.0\.0\.1:\d+ \((?:spawned|discovered)\)/,
    `edit must name the server AND how it found it:\n${editOut}`,
  );
  const opened = /^\s*open\s+:\s+(\S+)$/m.exec(editOut)?.[1];
  assert.ok(opened, `edit printed no URL to open:\n${editOut}`);
  const url = new URL(opened!);
  // THE NAME IS THE PATH NOW. Every route lives under `/<name>/`, derived through `docName` -- the
  // same call the server names itself through -- because the record directory is randomly named
  // per run and a hard-coded name would be a second rule that could disagree with the server's.
  // `edit` opens the reading page, `/<name>/zoom/` -- the page the front door opens (0.109.0).
  assert.equal(url.pathname, `/${docName(rec)}/zoom/`, `the document's reading page is the path: ${url.href}`);
  assert.deepEqual([...url.searchParams.keys()], ["as"], `?as= is the only query parameter: ${url.href}`);
  assert.equal(url.searchParams.get("as"), SEAT);

  // 7. The URL answers, and so does the page's WHOLE DEPENDENCY CLOSURE.
  //
  // `assert.match(html, /bundle\.js/)` used to stand here, and it is precisely why a page whose
  // only script 404'd on every load shipped green: the broken reference `./dist/bundle.js`
  // CONTAINS the substring `bundle.js`, so the page satisfied its own gate by naming a file the
  // server would not serve. A reference is a promise; the only way to check a promise is to call
  // it. Every relative src/href is fetched here, PARSED OUT OF THE HTML rather than listed, so an
  // asset added tomorrow is covered the day it is added -- and resolved against the page's own URL,
  // which is what makes `/<name>/` versus `/<name>` a thing this can still catch.
  // Resolved against the RECORD'S ROOT, `/<name>/`, where every packed page lives -- not against
  // the page `edit` opens, which is `/<name>/zoom/` since 0.109.0 and is itself one of these pages.
  const recordRoot = new URL(`/${docName(rec)}/`, url);
  for (const htmlPath of htmlPaths) {
    const pageUrl = new URL(htmlPath.endsWith("index.html") ? htmlPath.slice(0, -"index.html".length) : htmlPath, recordRoot);
    const index = await fetch(pageUrl);
    assert.equal(index.status, 200, `${pageUrl.href} answered ${index.status}`);
    const html = await index.text();
    const served = relativeRefs(html);
    assert.ok(served.length >= 2, `${htmlPath} must reference at least a script and a stylesheet, got: ${served.join(", ")}`);
    for (const ref of served) {
      const res = await fetch(new URL(ref, pageUrl));
      assert.equal(
        res.status, 200,
        `${htmlPath} references '${ref}' and the packaged server answers ${res.status}`,
      );
      assert.ok((await res.text()).length > 0, `'${ref}' is served empty`);
    }
    if (htmlPath === ".shell/index.html") {
      const mountedCss = await fetch(new URL("./changes.css", pageUrl));
      assert.equal(mountedCss.status, 200, "the stylesheet injected by the Changes mount is served");
      assert.ok((await mountedCss.text()).length > 0, "the mounted Changes stylesheet is served empty");
      const suggestionsCss = await fetch(new URL("./suggestions.css", pageUrl));
      assert.equal(suggestionsCss.status, 200, "the stylesheet injected by the Suggestions mount is served");
      assert.ok((await suggestionsCss.text()).length > 0, "the mounted Suggestions stylesheet is served empty");
    }

    // ...and the script among them is a real browser bundle, not an empty file with the right name
    // served by a catch-all.
    const scripts = [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*"([^"]+)"/g)].map((m) => m[1]!);
    assert.equal(scripts.length, 1, `${htmlPath} must load exactly one script, got: ${scripts.join(", ")}`);
    const bundle = await fetch(new URL(scripts[0]!, pageUrl));
    assert.equal(bundle.status, 200);
    assert.match(bundle.headers.get("content-type") ?? "", /javascript/);
    assert.ok((await bundle.text()).length > 1000, "the browser bundle must not be empty");
  }

  // 8. append, then read it back.
  run("node", [bin, "--agent", SEAT, "append", rec, "hello from the tarball"], tmp, XDG);
  const reading = run("node", [bin, "read", rec], tmp, XDG);
  assert.match(reading, /hello from the tarball/);

  // 8b. THE DOOR, WALKED FROM THE TARBALL. `zettel comment` needs a block handle, and until this
  // slice no verb printed one — so this test used to reach into the record's txn JSON and decode a
  // marker id itself (a `findBlockHandle` helper, four corrections deep). That helper was the
  // harness supplying the one thing the PRODUCT could not, which meant the gate was green while the
  // stranger's path was impassable: the front page's advice ("open threads in the editor") named a
  // surface the shipped editor does not have. It is deleted. The handle now comes out of `read
  // --handles`, parsed off the screen exactly as a reader lifts it, and pasted VERBATIM.
  const handlesOut = run("node", [bin, "read", rec, "--handles"], tmp, XDG);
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
  const commented = run("node", [bin, "--agent", SEAT, "comment", rec, handle, "is this right?"], tmp, XDG);
  const thread = commented.match(/thread (\S+)/)?.[1];
  assert.ok(thread, `could not find a thread handle in: ${commented}`);

  // ...and the thread is really in the record, readable by the verb the front page names. Exit 0
  // is not proof; this is the step the milestone's acceptance walk turns on.
  const threadsOut = run("node", [bin, "read", rec, "--comments"], tmp, XDG);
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
