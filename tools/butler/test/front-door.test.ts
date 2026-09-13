import { test } from "node:test";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { serveRoots } from "../src/serve.ts";
import { BIRTH_RECEIPT_PREFIX, frontDoorPage, prefersHtml } from "../src/front-door.ts";

const bootRoot = (...names: readonly string[]): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "door-")));
  for (const name of names) {
    const dir = join(root, `${name}.zettel`);
    mkdirSync(join(dir, "txns"), { recursive: true });
    writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  }
  return root;
};

const serving = async (
  roots: readonly string[],
  opts: Parameters<typeof serveRoots>[1] = {},
): Promise<{ base: string; stop: () => Promise<void> }> => {
  const server = serveRoots(() => ({ kind: "ok", roots }), opts);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, stop: () => new Promise<void>((r) => server.close(() => r())) };
};

test("shelf JSON carries seat and active, and active orders by newest txn write", async () => {
  const root = bootRoot("older", "newer");
  // A txn makes `newer` the active one; backdate `older`'s base.json so the ordering is forced,
  // not incidental to mkdtemp timing.
  writeFileSync(join(root, "newer.zettel", "txns", "julian.0.json"), "{}");
  const past = new Date("2020-01-01T00:00:00Z");
  utimesSync(join(root, "older.zettel", "base.json"), past, past);
  const { base, stop } = await serving([root], { seatFor: (docPath) => docPath?.includes("newer") ? "julian" : null });
  try {
    const entries = (await (await fetch(base)).json()) as
      { name: string; seat: string | null; active: string | null }[];
    const newer = entries.find((e) => e.name === "newer");
    const older = entries.find((e) => e.name === "older");
    assert.ok(newer && older, `both records must be listed, got ${JSON.stringify(entries)}`);
    assert.equal(newer.seat, "julian", "seat is the seatFor answer");
    assert.equal(older.seat, null, "no seat is null, never a guess");
    assert.ok(newer.active !== null && older.active !== null, "both records have an active timestamp");
    assert.ok(newer.active > older.active, `newer must sort above older: ${newer.active} vs ${older.active}`);
    assert.match(newer.active, /^\d{4}-\d{2}-\d{2}T/, "active is ISO 8601");
  } finally { await stop(); }
});

const bootStatic = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "static-")));
  mkdirSync(join(dir, "app"));
  writeFileSync(join(dir, "index.html"), "<!doctype html><title>page</title>");
  writeFileSync(join(dir, "app", "manifest.webmanifest"), JSON.stringify({ name: "Colophon", start_url: "/" }));
  writeFileSync(join(dir, "app", "icon-192.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  return dir;
};

test("/.app/ serves the manifest with its own content-type, and icons as png", async () => {
  const { base, stop } = await serving([bootRoot("margin")], { staticDir: bootStatic() });
  try {
    const man = await fetch(`${base}/.app/manifest.webmanifest`);
    assert.equal(man.status, 200);
    assert.match(man.headers.get("content-type") ?? "", /application\/manifest\+json/);
    assert.equal(((await man.json()) as { name: string }).name, "Colophon");
    const icon = await fetch(`${base}/.app/icon-192.png`);
    assert.equal(icon.status, 200);
    assert.match(icon.headers.get("content-type") ?? "", /image\/png/);
  } finally { await stop(); }
});

test("/.app/ answers before any document could — and a missing file is a 404 sentence, not a shelf lookup", async () => {
  const { base, stop } = await serving([bootRoot("app")], { staticDir: bootStatic() });
  try {
    // A record legitimately named `app` must not shadow the namespace (dot-first segments are
    // unconstructible as document names — shelf.ts prunes them — but prove the routing order too).
    const man = await fetch(`${base}/.app/manifest.webmanifest`);
    assert.equal(man.status, 200, "the manifest wins even with a record named app on the shelf");
    const missing = await fetch(`${base}/.app/no-such-file.png`);
    assert.equal(missing.status, 404);
  } finally { await stop(); }
});

const BROWSER = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

test("a browser at / gets the front door: manifest linked, records as anchors, active-descending", async () => {
  // `zeal` is the newer (active) record and `quiet` the older one -- and `zeal` sorts LAST
  // alphabetically, so `indexOf("/zeal/") < indexOf("/quiet/")` below can only pass because the
  // list is ordered by active descending. With an alphabetically-first newer record (the original
  // `busy`/`quiet` pairing) this assertion would stay green even if the sort degraded to name
  // order, because busy-before-quiet is what name order gives you too.
  const root = bootRoot("quiet", "zeal");
  writeFileSync(join(root, "zeal.zettel", "txns", "julian.0.json"), "{}");
  const past = new Date("2020-01-01T00:00:00Z");
  utimesSync(join(root, "quiet.zettel", "base.json"), past, past);
  const { base, stop } = await serving([root], {
    staticDir: bootStatic(), seatFor: () => "julian",
  });
  try {
    const res = await fetch(base, { headers: { accept: BROWSER } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/html/);
    const html = await res.text();
    assert.ok(html.includes("<title>Colophon</title>"), "the page is Colophon");
    assert.ok(html.includes('rel="manifest"') && html.includes("/.app/manifest.webmanifest"), "manifest linked");
    assert.ok(html.includes('rel="apple-touch-icon"'), "apple-touch-icon linked");
    assert.ok(html.includes('type="image/svg+xml" href="/.app/colophon.svg"'), "adaptive mark linked");
    // Each anchor opens the READING PAGE, `/<record>/zoom/` -- the quiet shell, not the margin one.
    assert.ok(html.includes('href="/zeal/zoom/?as=julian"') && html.includes('href="/quiet/zoom/?as=julian"'),
      `both records as seated anchors, got:\n${html}`);
    assert.ok(html.indexOf("/zeal/") < html.indexOf("/quiet/"),
      "the fallback list is ordered by active descending — the pile is not alphabetical " +
      "(zeal is newer but sorts after quiet alphabetically, so this can only pass via active-descending)");
  } finally { await stop(); }
});

test("the machine branch of / is untouched: no accept header still gets JSON", async () => {
  const { base, stop } = await serving([bootRoot("margin")], { staticDir: bootStatic() });
  try {
    const res = await fetch(base);
    assert.match(res.headers.get("content-type") ?? "", /application\/json/);
    assert.ok(Array.isArray(await res.json()));
  } finally { await stop(); }
});

test("an empty shelf refuses into a named remedy: zettel init, on the door itself", async () => {
  const { base, stop } = await serving([bootRoot()], { staticDir: bootStatic() });
  try {
    const html = await (await fetch(base, { headers: { accept: BROWSER } })).text();
    assert.ok(html.includes("zettel init"), `an empty door names the verb that changes it, got:\n${html}`);
  } finally { await stop(); }
});

test("an empty shelf offers signed app birth beside, not instead of, zettel init", async () => {
  const { base, stop } = await serving([bootRoot()], {
    staticDir: bootStatic(), seatFor: () => "julian",
  });
  try {
    const html = await (await fetch(base, { headers: { accept: BROWSER } })).text();
    assert.match(html, /<form id="new-document-form"/);
    assert.match(html, /placeholder="Type a headline"/);
    assert.match(html, /zettel init &lt;dir&gt;/);
    assert.match(html, /fetch\("\/\.well-known\/zettel\/records"/,
      "the existing lifecycle route is the only birth door the page invokes");
    assert.match(html, /const seat = "julian"/,
      "the empty page uses the host-resolved seat rather than inventing one in the browser");
  } finally { await stop(); }
});

test("the front door and editor agree on the signed-birth receipt key", () => {
  const editor = readFileSync(
    join(import.meta.dirname, "..", "..", "newsprint", "web", "main.ts"), "utf8",
  );
  assert.equal(editor.match(/BIRTH_RECEIPT_PREFIX = "([^"]+)"/)?.[1], BIRTH_RECEIPT_PREFIX);
});

test("prefersHtml answers on an explicit text/html and on nothing else", () => {
  assert.equal(prefersHtml(BROWSER), true, "a browser address bar");
  assert.equal(prefersHtml("text/html"), true);
  assert.equal(prefersHtml("*/*"), false, "a wildcard means anything, and anything is not a request for html");
  assert.equal(prefersHtml("application/json"), false);
  assert.equal(prefersHtml(undefined), false);
  // The one thing a caller can say that explicitly REFUSES html. Getting html anyway would be
  // worse than never negotiating at all.
  assert.equal(prefersHtml("text/html;q=0,application/json"), false, "q=0 is a refusal, not a preference");
});

test("the door and the surface agree on the last-record key", async () => {
  const { LAST_RECORD_KEY: butlerKey } = await import("../src/front-door.ts");
  const { LAST_RECORD_KEY: newsprintKey } = await import("../../newsprint/web/last-record.ts");
  assert.equal(butlerKey, newsprintKey);
});

// ── frontDoorPage as a pure function, hand-built entries ────────────────────────────────────────
//
// Three more gates restored from the retired shelf-page.test.ts (git show be1301a0^) and adapted
// to `frontDoorPage`, which is exported and pure precisely so these can call it directly rather
// than booting a server and a filesystem fixture that cannot produce every input worth checking
// (a record named with markup, for one -- bootRoot writes a real directory, and `<b>bold</b>`
// is not a legal directory name).

test("frontDoorPage escapes a markup name — it appears as text, never as a live tag", () => {
  const html = frontDoorPage([{ name: "<b>bold</b>", seat: "julian", active: "2020-01-01T00:00:00Z" }]);
  assert.ok(html.includes("&lt;b&gt;bold&lt;/b&gt;"), `the name must be escaped, got:\n${html}`);
  assert.ok(!html.includes("<b>bold</b>"), `the raw tag must never appear live, got:\n${html}`);
});

test("frontDoorPage encodes a seat with URL-meaningful characters in the href, never pastes it", () => {
  const html = frontDoorPage([{ name: "margin", seat: "agent/session-7f3a", active: "2020-01-01T00:00:00Z" }]);
  assert.ok(html.includes("?as=agent%2Fsession-7f3a"), `the seat must be percent-encoded, got:\n${html}`);
  assert.ok(!html.includes("?as=agent/session-7f3a"), `the raw slash must never reach the href, got:\n${html}`);
});

test("frontDoorPage still lists an entry with no seat, as an anchor with no ?as=", () => {
  const html = frontDoorPage([{ name: "margin", seat: null, active: "2020-01-01T00:00:00Z" }]);
  // The exact href, quote-terminated right after the trailing slash: if a seat had been appended
  // the href would read `/margin/zoom/?as=...` and this substring would not match.
  assert.ok(html.includes('href="/margin/zoom/"'), `a seatless entry must still be an anchor, got:\n${html}`);
  assert.ok(!html.includes("/margin/zoom/?as="),
    `no seat means the margin anchor itself carries no ?as=, got:\n${html}`);
});

// ── The door wears newsprint's clothes, and these two gates are why that is safe ───────────────
//
// Restored from the retired shelf-page.test.ts (git show be1301a0^) and adapted to the front
// door, which inherited the same by-value copy this pair used to guard: the page carries its
// palette and its theme preflight BY VALUE rather than linking the editor's stylesheet, because
// the chrome is served per document and the door must survive a surface that is broken or
// unbuilt. A copy with nothing watching it is a lookalike that drifts on the first retune; these
// fail when it does, and name the file to change.

const readSrc = (...parts: readonly string[]): string =>
  readFileSync(join(import.meta.dirname, "..", ...parts), "utf8");

/** The `--name: value` pairs of one `:root` block, given the exact selector that opens it. */
const tokensIn = (source: string, selector: string): Map<string, string> => {
  const at = source.indexOf(selector);
  assert.notEqual(at, -1, `no ${selector} block — this gate cannot check what it cannot find`);
  const block = source.slice(at, source.indexOf("}", at));
  const out = new Map<string, string>();
  for (const [, name, value] of block.matchAll(/--([\w-]+):\s*([^;]+);/g)) out.set(name!, value!.trim());
  return out;
};

test("the front door is painted in newsprint's own palette, not an approximation of it", () => {
  const css = readSrc("..", "newsprint", "web", "newsprint.css");
  const door = readSrc("src", "front-door.ts");
  for (const selector of [":root {", ':root[data-color-scheme="dark"] {']) {
    const theirs = tokensIn(css, selector);
    const ours = tokensIn(door, selector);
    assert.ok(ours.size >= 5, `the door must actually define tokens in ${selector}, found ${ours.size}`);
    for (const [name, value] of ours) {
      assert.equal(
        value, theirs.get(name),
        `--${name} in ${selector} has drifted from newsprint.css. The door copies that palette by ` +
        "value (tools/butler/src/front-door.ts); update the copy, or stop claiming it is the same design.",
      );
    }
  }
});

test("the front door resolves the reader's theme from the same key the editor writes", () => {
  // localStorage is per ORIGIN and every document here shares one, so a reader who chose dark in a
  // document must get a dark door. A different key would silently give them the default forever.
  const door = readSrc("src", "front-door.ts");
  const editor = readFileSync(
    join(import.meta.dirname, "..", "..", "newsprint", "web", "index.html"), "utf8",
  );
  const key = /localStorage\.getItem\("([^"]+)"\)/;
  const theirs = editor.match(key)?.[1];
  assert.ok(theirs !== undefined, "the editor preflight no longer reads a storage key");
  assert.equal(door.match(key)?.[1], theirs, "the door must read the key the editor writes");
  assert.match(door, /dataset\.colorScheme = dark \? "dark" : "light"/, "and set the attribute the CSS keys on");
});


test("launch mark uses the shared silhouette and only animates on the first door of a session", () => {
  const html = frontDoorPage([{ name: "A draft", seat: "julian", active: null }]);
  const shared = readSrc("..", "newsprint", "web", "app", "colophon.svg");
  const paths = (svg: string) => [...svg.matchAll(/<path[^>]* d="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(paths(html), paths(shared), "the start screen must retain the chosen mark");
  const preflight = html.match(/<script>([\s\S]*?)<\/script>/)![1]!;
  const session = new Map<string, string>();
  const visit = (blocked = false) => {
    const dataset: Record<string, string> = {};
    runInNewContext(preflight, {
      document: { documentElement: { dataset } },
      localStorage: { getItem: () => "dark" },
      sessionStorage: {
        getItem: (key: string) => { if (blocked) throw new Error("blocked"); return session.get(key) ?? null; },
        setItem: (key: string, value: string) => session.set(key, value),
      },
    });
    return dataset;
  };
  assert.equal(visit().launch, "", "first arrival animates");
  assert.equal(visit().launch, undefined, "Library returns do not replay");
  session.clear();
  assert.equal(visit().launch, "", "a new window session animates again");
  assert.equal(visit(true).launch, undefined, "blocked storage leaves a still mark");
  assert.equal(visit().colorScheme, "dark", "the mark follows the reader's theme");
  assert.match(html, /@media \(prefers-reduced-motion: no-preference\)/);
});

test("opening the last record never waits for the title index, with safe embedded names", async () => {
  const name = 'old/</script><script>oops</script>';
  const entries = [
    { name, seat: 'agent/test', active: '2020-01-01' },
    { name: 'newest', seat: 'julian', active: '2026-09-13' },
  ];
  const html = frontDoorPage(entries);
  assert.equal(html.includes('<script>oops</script>'), false);
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)![1]!;
  for (const last of [name, 'deleted']) {
    let destination = '';
    await runInNewContext(script, {
      window: { dispatchEvent() {} },
      CustomEvent: class {},
      localStorage: { getItem: () => last },
      location: { replace: (url: string) => { destination = url; } },
      fetch: () => { assert.fail('startup must not request the title index'); },
    });
    const chosen = last === name ? entries[0]! : entries[1]!;
    assert.equal(destination, '/' + chosen.name.split('/').map(encodeURIComponent).join('/') + '/zoom/?as=' + encodeURIComponent(chosen.seat));
  }
});
