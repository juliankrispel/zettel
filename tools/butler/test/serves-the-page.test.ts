import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { serveRoots } from "../src/serve.ts";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";

// THE PAGE IS SERVED FROM THE SAME PLACE AS THE RECORD.
//
// That is the whole point of the merge: "its page is served from the same place, so the page talks
// to where it came from. Nothing has to tell it where its record lives." What makes it delicate is
// that the page's own references are RELATIVE, so where the page appears to live decides whether
// they resolve at all.

const STATIC = realpathSync(join(import.meta.dirname, "..", "..", "newsprint", "web"));

// BUILD THE BUNDLE IF IT IS NOT THERE, rather than skipping or tolerating its absence. The whole
// point of the relative-reference gate is that the page's OWN files load, and "the file happened
// not to exist" is indistinguishable from "the URL resolved to the wrong place" if the gate is
// allowed to shrug. A skip here would rot into a gate that never runs.
if (!existsSync(join(STATIC, "dist", "bundle.js"))
  || !existsSync(join(STATIC, ".shell", "dist", "bundle.js"))) {
  execFileSync("node", ["web/build.mjs"], { cwd: join(STATIC, ".."), stdio: "inherit" });
}

const bootRoot = (...names: readonly string[]): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "page-")));
  for (const name of names) {
    const dir = join(root, `${name}.zettel`);
    mkdirSync(join(dir, "txns"), { recursive: true });
    writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  }
  return root;
};

const bootStatic = (): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "shell-static-")));
  mkdirSync(join(root, ".shell", "dist"), { recursive: true });
  writeFileSync(join(root, "index.html"), "<!doctype html><main id=\"editor\">legacy</main>");
  writeFileSync(join(root, "doc"), "static must not win");
  writeFileSync(join(root, ".shell", "index.html"), `<!doctype html>
    <link rel="stylesheet" href="./tokens.css">
    <link rel="stylesheet" href="./shell.css">
    <script type="module" src="./dist/bundle.js"></script>`);
  writeFileSync(join(root, ".shell", "tokens.css"), ":root { color: black; }");
  writeFileSync(join(root, ".shell", "shell.css"), "main { display: block; }");
  writeFileSync(join(root, ".shell", "dist", "bundle.js"), "export {};");
  return root;
};

const serving = async (root: string, staticDir = STATIC): Promise<{ base: string; stop: () => Promise<void> }> => {
  const server = serveRoots(() => ({ kind: "ok", roots: [root] }), { staticDir });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, stop: () => new Promise<void>((r) => server.close(() => r())) };
};

test("attachment HEAD waits for sync, reports failure, and allows a later download", async () => {
  const root = bootRoot("attachment-check"), name = `${"a".repeat(64)}.bin`;
  let finish!: () => void, requested!: () => void;
  const server = serveRoots(() => ({ kind: "ok", roots: [root] }), {
    staticDir: bootStatic(),
    ensureAsset: () => new Promise<void>(resolve => { finish = resolve; requested(); }),
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/attachment-check/zoom/assets/${name}`;
  try {
    for (const available of [false, true]) {
      const started = new Promise<void>(resolve => { requested = resolve; });
      let answered = false;
      const request = fetch(url, { method: "HEAD" }).then(response => { answered = true; return response; });
      await started;
      assert.equal(answered, false);
      if (available) {
        const assets = join(root, "attachment-check.zettel", "assets");
        mkdirSync(assets); writeFileSync(join(assets, name), "file bytes");
      }
      finish();
      const response = await request;
      assert.equal(response.status, available ? 200 : 503);
      assert.equal(await response.text(), "");
      if (available) assert.equal(response.headers.get("content-disposition"), "attachment");
    }
    assert.equal(await (await fetch(url)).text(), "file bytes");
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test("old shell URLs redirect permanently without losing their suffix or seat", async () => {
  const { base, stop } = await serving(bootRoot("margin"), bootStatic());
  try {
    for (const [from, pathname] of [
      ["/margin/.shell", "/margin/"],
      ["/margin/.shell/", "/margin/"],
      ["/margin/.shell/tokens.css", "/margin/tokens.css"],
    ] as const) {
      const res = await fetch(`${base}${from}?as=cc/probe`, { redirect: "manual" });
      assert.equal(res.status, 308, `${from} is a permanent redirect`);
      const to = new URL(res.headers.get("location")!, base);
      assert.equal(to.pathname, pathname);
      assert.equal(to.searchParams.get("as"), "cc/probe");
    }
  } finally { await stop(); }
});

test("the shell page and every relative reference it declares are served with browser MIME types", async () => {
  const { base, stop } = await serving(bootRoot("margin"), bootStatic());
  try {
    const pageUrl = `${base}/margin/`;
    const page = await fetch(pageUrl);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type") ?? "", /text\/html/);
    const html = await page.text();
    const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]!);
    assert.deepEqual(refs, ["./tokens.css", "./shell.css", "./dist/bundle.js"]);
    for (const ref of refs) {
      const res = await fetch(new URL(ref, pageUrl));
      assert.equal(res.status, 200, `${ref} did not load`);
      assert.match(res.headers.get("content-type") ?? "", ref.endsWith(".css") ? /text\/css/ : /javascript/);
    }
  } finally { await stop(); }
});

test("default and legacy routes work for nested names without shadowing record routes", async () => {
  const staticDir = bootStatic();
  const { base, stop } = await serving(bootRoot("notes/margin"), staticDir);
  try {
    assert.equal(
      await (await fetch(`${base}/notes/margin/`)).text(),
      readFileSync(join(staticDir, ".shell", "index.html"), "utf8"),
    );
    assert.equal(
      await (await fetch(`${base}/notes/margin/legacy/`)).text(),
      readFileSync(join(staticDir, "index.html"), "utf8"),
    );
    const doc = await fetch(`${base}/notes/margin/doc`);
    assert.equal(doc.status, 200);
    assert.match(doc.headers.get("content-type") ?? "", /application\/json/);
    assert.notEqual(await doc.text(), "static must not win");
    assert.deepEqual(
      await (await fetch(`${base}/notes/margin/legacy/doc`)).json(),
      await (await fetch(`${base}/notes/margin/doc`)).json(),
    );
  } finally { await stop(); }
});

test("GET /<name>/ serves the editor page", async () => {
  const { base, stop } = await serving(bootRoot("margin"));
  try {
    const res = await fetch(`${base}/margin/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/html/);
    assert.match(await res.text(), /id="editor"/);
  } finally { await stop(); }
});

test("EVERY relative reference the page makes resolves against its own document", async () => {
  // THE GATE THIS PHASE EXISTS FOR. `index.html` asks for `./newsprint.css` and `./dist/bundle.js`.
  // Served at `/margin` those resolve to `/newsprint.css` — no document, 404, a blank editor. The
  // test does not hardcode the two files: it parses whatever the page actually asks for, so a new
  // reference added later is covered without anyone remembering to add it here.
  const { base, stop } = await serving(bootRoot("margin"));
  try {
    const pageUrl = `${base}/margin/`;
    const html = await (await fetch(pageUrl)).text();
    const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
      .map((m) => m[1]!)
      .filter((r) => !/^(https?:)?\/\//.test(r) && !r.startsWith("data:") && !r.startsWith("#"));
    assert.ok(refs.length >= 2, `the page must reference its own assets; found ${refs.length}`);
    for (const ref of refs) {
      const resolved = new URL(ref, pageUrl);
      const res = await fetch(resolved);
      assert.equal(res.status, 200, `${ref} resolved to ${resolved.pathname} and did not load`);
      assert.ok((await res.arrayBuffer()).byteLength > 0, `${ref} loaded empty`);
    }
  } finally { await stop(); }
});

test("GET /<name> without the slash redirects to the form the page's own links need", async () => {
  // A page at `/margin` and a page at `/margin/` are DIFFERENT BASES for relative resolution, and
  // only the second one works. The typed form must keep working, so it redirects rather than 404s
  // — and the query has to survive, or `?as=<seat>` is lost and the editor opens seatless.
  const { base, stop } = await serving(bootRoot("margin"));
  try {
    const res = await fetch(`${base}/margin?as=cc/probe`, { redirect: "manual" });
    assert.ok(res.status === 301 || res.status === 302, `expected a redirect, got ${res.status}`);
    const to = new URL(res.headers.get("location")!, base);
    assert.equal(to.pathname, "/margin/");
    assert.equal(to.searchParams.get("as"), "cc/probe", "the seat must survive the redirect");
  } finally { await stop(); }
});

test("two documents get the same shell page, and each resolves its own copy of it", async () => {
  const { base, stop } = await serving(bootRoot("margin", "roadmap"));
  try {
    const a = await (await fetch(`${base}/margin/`)).text();
    const b = await (await fetch(`${base}/roadmap/`)).text();
    assert.equal(a, b, "one page, doc-agnostic, served for every document");
    assert.equal((await fetch(`${base}/margin/tokens.css`)).status, 200);
    assert.equal((await fetch(`${base}/roadmap/tokens.css`)).status, 200);
  } finally { await stop(); }
});

test("the legacy prefix preserves the page and every relative record or static path", async () => {
  const root = bootRoot("margin");
  mkdirSync(join(root, "margin.zettel", "assets"), { recursive: true });
  writeFileSync(join(root, "margin.zettel", "assets", "same.txt"), "record asset");
  const { base, stop } = await serving(root);
  try {
    const redirect = await fetch(`${base}/margin/legacy?as=cc/probe`, { redirect: "manual" });
    assert.equal(redirect.status, 302);
    assert.equal(new URL(redirect.headers.get("location")!, base).href, `${base}/margin/legacy/?as=cc/probe`);

    const pageUrl = `${base}/margin/legacy/`;
    const html = await (await fetch(pageUrl)).text();
    assert.equal(html, readFileSync(join(STATIC, "index.html"), "utf8"));
    const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
      .map((match) => match[1]!)
      .filter((ref) => !/^(https?:)?\/\//.test(ref) && !ref.startsWith("data:") && !ref.startsWith("#"));
    assert.ok(refs.length >= 2);
    for (const ref of refs) {
      const res = await fetch(new URL(ref, pageUrl));
      assert.equal(res.status, 200, `${ref} did not survive the legacy prefix`);
    }
    assert.deepEqual(
      await (await fetch(`${base}/margin/legacy/doc`)).json(),
      await (await fetch(`${base}/margin/doc`)).json(),
    );
    assert.equal(await (await fetch(`${base}/margin/legacy/assets/same.txt`)).text(), "record asset");
  } finally { await stop(); }
});

test("a record's assets are served under its own name, and only its own", async () => {
  const root = bootRoot("margin", "roadmap");
  for (const name of ["margin", "roadmap"]) {
    mkdirSync(join(root, `${name}.zettel`, "assets"), { recursive: true });
    writeFileSync(join(root, `${name}.zettel`, "assets", "same.txt"), `i belong to ${name}`);
  }
  const { base, stop } = await serving(root);
  try {
    assert.equal(await (await fetch(`${base}/margin/assets/same.txt`)).text(), "i belong to margin");
    assert.equal(await (await fetch(`${base}/roadmap/assets/same.txt`)).text(), "i belong to roadmap");
  } finally { await stop(); }
});

// ---- RE-HOMED FROM tools/zettel-cli/test/newsprint-server.test.ts -------------------------------
//
// Those gates were written against `createNewsprintServer`, the standalone static server that
// `zettel edit` used to spawn per document. That process is deleted; the claims are not. Each one
// is a promise the BROWSER depends on, and the browser now asks this server instead — so they are
// re-asked here, under `/<name>/`, against the routes that answer today.
//
// Two of the five needed no new test: "/ serves index.html as text/html" is the first test in this
// file, and "a traversal cannot escape the static dir" is the last one — refused at the name layer,
// with the refusal's REASON asserted, which is strictly stronger than the old `assert.notEqual(200)`.

test("every kind of file the page can ask for arrives with the content type a browser needs", async () => {
  // A stylesheet served as application/octet-stream is not applied, and a script served as
  // text/plain is not executed — so "200" is not the property. The extensions here are the ones
  // that actually travel: the page's own chrome (.html/.css/.js) and a record's figure images
  // (.png), which is the one an editor puts on screen from inside a document.
  const root = bootRoot("margin");
  mkdirSync(join(root, "margin.zettel", "assets"), { recursive: true });
  writeFileSync(join(root, "margin.zettel", "assets", "diagram.png"), "image-bytes");
  const { base, stop } = await serving(root);
  try {
    const cases: readonly [string, RegExp][] = [
      ["/margin/", /text\/html/],
      ["/margin/tokens.css", /text\/css/],
      ["/margin/dist/bundle.js", /javascript/],
      ["/margin/legacy/newsprint.css", /text\/css/],
      ["/margin/assets/diagram.png", /image\/png/],
    ];
    for (const [path, type] of cases) {
      const res = await fetch(`${base}${path}`);
      assert.equal(res.status, 200, `${path} did not answer`);
      assert.match(res.headers.get("content-type") ?? "", type, `${path} came back mistyped`);
      assert.ok((await res.arrayBuffer()).byteLength > 0, `${path} answered 200 with nothing in it`);
    }
  } finally { await stop(); }
});

test("a file the chrome does not have 404s rather than throwing", async () => {
  // `readFile` on a missing path REJECTS, and an unhandled rejection inside a request handler kills
  // the server for everybody — every other document on the shelf included, which is a consequence
  // the one-document server could not have had. So the gate is not only "404": it is that the
  // server is still answering afterwards.
  const { base, stop } = await serving(bootRoot("margin"));
  try {
    assert.equal((await fetch(`${base}/margin/nope.js`)).status, 404);
    assert.equal((await fetch(`${base}/margin/assets/nope.png`)).status, 404);
    assert.equal((await fetch(`${base}/margin/`)).status, 200, "a miss must not take the server down");
  } finally { await stop(); }
});

test("a static path cannot escape the chrome directory, and an asset path cannot escape its record", async () => {
  const root = bootRoot("margin");
  mkdirSync(join(root, "margin.zettel", "assets"), { recursive: true });
  writeFileSync(join(root, "margin.zettel", "assets", "real.txt"), "reachable");
  const { base, stop } = await serving(root);
  try {
    // Prove the fixture first: the gate can fetch a real asset, so a refusal below means the guard
    // fired rather than the request being malformed.
    assert.equal((await fetch(`${base}/margin/assets/real.txt`)).status, 200);
    // ASSERT WHICH GUARD FIRED, not merely that something did. Mutating away `sendFile`'s
    // containment check reddened NOTHING here, because these requests never reach it: `fetch`
    // normalises `../..` away client-side before sending, and the encoded forms are refused at the
    // name layer first. A "not 200" assertion is satisfied by all three of those and cannot tell
    // them apart -- so it proved nothing about the guard it was named for.
    for (const escape of [
      "/margin/assets/%2e%2e%2f%2e%2e%2fbase.json",
      "/margin/%2e%2e%2f%2e%2e%2fetc/passwd",
    ]) {
      const res = await fetch(`${base}${escape}`);
      assert.equal(res.status, 400, `${escape} was not refused at the name layer`);
      const body = (await res.json()) as { error?: string };
      assert.match(body.error ?? "", /cannot contain '\.\.'/, `${escape} was refused for the wrong reason`);
    }
    // And the client-normalised form is simply a different URL by the time it arrives -- it asks
    // for a document that does not exist, which is a 404 about NAMING, not about escaping.
    const normalised = await fetch(`${base}/margin/assets/../../../etc/passwd`);
    assert.equal(normalised.status, 404);
  } finally { await stop(); }
});

/*
 * THE READING PAGE IS A PAGE PREFIX, AND THE RECORD KEEPS ITS ENDPOINTS UNDER IT.
 *
 * `/<record>/zoom/` exists so the page's own relative references reach its own bundle. But the
 * EDITOR resolves things relative to the page too, and everything a record answers -- `doc`,
 * `txns`, `backlinks`, `assets/` -- would then be asked for one segment too deep and 404. The
 * `/zoom` segment is therefore stripped before record routing, exactly as `/legacy` is, so one
 * record has one set of endpoints no matter which page is reading it. Static files still come
 * from the reading page's own directory, or `./dist/bundle.js` would resolve, after stripping,
 * to the CLASSIC bundle -- which is the failure this asserts against by name.
 */
test("the reading page keeps the record's endpoints and its own bundle", async () => {
  const staticDir = bootStatic();
  mkdirSync(join(staticDir, ".shell", "zoom", "dist"), { recursive: true });
  writeFileSync(join(staticDir, ".shell", "zoom", "index.html"),
    "<!doctype html><script type=\"module\" src=\"./dist/bundle.js\"></script>");
  writeFileSync(join(staticDir, ".shell", "zoom", "dist", "bundle.js"), "export const which = 'zoom';");
  writeFileSync(join(staticDir, ".shell", "dist", "bundle.js"), "export const which = 'classic';");

  const root = bootRoot("notes/margin");
  const { base, stop } = await serving(root, staticDir);
  try {
    // `?view=zoom` chooses the page and hands off to the directory it lives in, keeping the seat.
    const chosen = await fetch(`${base}/margin/?view=zoom&as=julian`, { redirect: "manual" });
    assert.equal(chosen.status, 302);
    assert.equal(chosen.headers.get("location"), "/margin/zoom/?as=julian");

    // Without the trailing slash the page's relative references would climb one level too far.
    const slash = await fetch(`${base}/margin/zoom?as=julian`, { redirect: "manual" });
    assert.equal(slash.status, 302);
    assert.equal(slash.headers.get("location"), "/margin/zoom/?as=julian");

    // The page itself, and ITS bundle -- not the classic one.
    const page = await fetch(`${base}/margin/zoom/?as=julian`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /\.\/dist\/bundle\.js/);
    assert.equal(await (await fetch(`${base}/margin/zoom/dist/bundle.js`)).text(), "export const which = 'zoom';");
    assert.equal(await (await fetch(`${base}/margin/dist/bundle.js`)).text(), "export const which = 'classic';");

    // THE ONE THIS TEST EXISTS FOR: the record answers under the page prefix.
    for (const route of ["doc", "txns"]) {
      assert.equal((await fetch(`${base}/margin/zoom/${route}`)).status, 200,
        `/margin/zoom/${route} must reach the record, not the chrome`);
    }
    // ...and shared chrome one level up still resolves.
    assert.equal((await fetch(`${base}/margin/tokens.css`)).status, 200);

    // The classic page is untouched by any of it.
    const classic = await fetch(`${base}/margin/?as=julian`);
    assert.equal(classic.status, 200);
    assert.match(await classic.text(), /shell\.css/);
  } finally { await stop(); }
});

test("uploaded files download verbatim, safely, from their own record", async () => {
  const root = bootRoot("margin", "roadmap");
  const { base, stop } = await serving(root);
  try {
    for (const bytes of ["<script>alert(1)</script>", ""]) {
      const response = await fetch(`${base}/margin/file`, { method: "POST", body: bytes });
      assert.equal(response.status, 201);
      const stored = await response.json() as { path: string; bytes: number };
      assert.match(stored.path, /^assets\/[a-f0-9]{64}\.bin$/);
      assert.equal(stored.bytes, Buffer.byteLength(bytes));
      const download = await fetch(`${base}/margin/zoom/${stored.path}`);
      assert.equal(download.headers.get("content-type"), "application/octet-stream");
      assert.equal(download.headers.get("content-disposition"), "attachment");
      assert.equal(download.headers.get("x-content-type-options"), "nosniff");
      assert.equal(await download.text(), bytes);
      assert.equal((await fetch(`${base}/roadmap/${stored.path}`)).status, 404);
      const repeat = await fetch(`${base}/margin/file`, { method: "POST", body: bytes });
      assert.deepEqual(await repeat.json(), { path: stored.path, bytes: stored.bytes, mime: "text/plain" });
    }
    const large = await fetch(`${base}/margin/file`, { method: "POST", body: Buffer.alloc(25 * 1024 * 1024 + 1) });
    assert.equal(large.status, 413);
  } finally { await stop(); }
});
