import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { serveRoots } from "../src/serve.ts";
import { prefersHtml } from "../src/front-door.ts";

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
  const { base, stop } = await serving([root], { seatFor: (docPath) => docPath.includes("newer") ? "julian" : null });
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
  const root = bootRoot("quiet", "busy");
  writeFileSync(join(root, "busy.zettel", "txns", "julian.0.json"), "{}");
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
    assert.ok(html.includes('href="/busy/?as=julian"') && html.includes('href="/quiet/?as=julian"'),
      `both records as seated anchors, got:\n${html}`);
    assert.ok(html.indexOf("/busy/") < html.indexOf("/quiet/"),
      "the fallback list is ordered by active descending — the pile is not alphabetical");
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
