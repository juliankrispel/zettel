# Colophon Front Door Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Newsprint becomes installable as **Colophon** — manifest + icons under `/.app/`, a front-door page at `/` that replaces the server-rendered shelf and reopens the last-visited record with the seat the server answers.

**Architecture:** The butler router gains an unconstructible `/.app/` static namespace (same law as `/.well-known/zettel`) and its `/` HTML branch swaps `shelfPage` for a front-door page whose inline script redirects to `/<record>/?as=<seat>`; the shelf JSON grows additive `seat` and `active` fields to power it; newsprint writes `newsprint:last-record` on successful boot and links the manifest from `index.html`.

**Tech Stack:** Node http (tools/butler, zero-dependency), node native test runner (butler + CLI), vitest (newsprint web), Playwright (e2e + one-off icon rasterizer), esbuild bundle packing (tools/zettel-cli/build.mjs).

**Spec:** `docs/superpowers/specs/2026-08-30-colophon-front-door-design.md` — read it first; every task below argues from it.

## Global Constraints

- **Branch/worktree:** all work on branch `colophon-front-door` in `.worktrees/colophon-front-door`. The primary checkout stays on `main`; never touch it.
- **NEVER run any `pnpm` verb in the worktree** — it fires a dep check that deletes `node_modules`. Use the raw commands given in each task.
- **Worktree `node_modules`:** the fresh worktree has none. Task 1 Step 0 mirrors the primary's (root symlink + per-package `cp -RP`); every later task assumes that ran. Before trusting any green run, `realpath` one workspace package under test and confirm it resolves **inside the worktree**.
- **Shell:** the interactive `cd` is nvm-wrapped and exits 1 without `.nvmrc`, so `cd X && cmd` silently runs nothing. Join with `;` (`cd X; cmd`) or run `bash -c "cd X && cmd"`.
- **Names:** the installed artifact says **Colophon** (manifest, dock, icon); everything inside the surface stays **newsprint** (files, CSS, `newsprint:` localStorage keys). Ratified in spec § 1 — do not rename inward.
- **Colors:** parchment is `#efebe0` (`rgb(239 235 224)`, the `--paper` token in `tools/newsprint/web/newsprint.css`).
- **Records:** any `*.zettel` txn files appearing in `git status` are other sessions' traffic — never stage, never clean, never block on them. Stage paths explicitly; never `git add -A` or `git add .`.
- **No browser from automation:** every spawned CLI/e2e run must have `ZETTEL_NO_BROWSER=1` (the e2e harness sets it itself).
- **Version rule:** one **minor** bump (0.49.0 → 0.50.0) with a changelog entry, in the same commit as the last user-visible change (Task 8) — not one bump per task.

All paths below are relative to `.worktrees/colophon-front-door` unless absolute.

---

### Task 1: Shelf JSON grows `seat` and `active`

**Files:**
- Modify: `tools/butler/src/serve.ts` (the `ShelfEntry` interface ~:301, `shelfJson` ~:500)
- Test: `tools/butler/test/front-door.test.ts` (create)

**Interfaces:**
- Consumes: `serveRoots(rootsNow, opts)` and its existing `opts.seatFor?: (docPath: string) => string | null` (`serve.ts:68`).
- Produces: `GET /` JSON entries of shape `{ name, path, root, seat: string | null, active: string | null }` — Task 4's page script and fallback list, and Task 7's e2e, rely on exactly these field names. `active` is ISO 8601 of the newest txn-file mtime (falling back to `base.json`'s mtime for a txn-less record), `null` only when nothing is statable.

- [ ] **Step 0: Mirror node_modules into the worktree** (one-time setup for every task)

```bash
WT=/Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door
PRIMARY=/Users/juliankrispel/projects/zettel
ln -s $PRIMARY/node_modules $WT/node_modules
for nm in $(find $PRIMARY/packages $PRIMARY/tools -maxdepth 2 -name node_modules -type d); do
  mkdir -p $WT/${nm#$PRIMARY/}; cp -RP $nm/. $WT/${nm#$PRIMARY/}/
done
realpath $WT/tools/newsprint/node_modules/@zettel/editor   # MUST print a path inside $WT
```

If the realpath resolves into the primary, stop and fix before any test run — green from the wrong tree is not green.

- [ ] **Step 1: Write the failing test**

Create `tools/butler/test/front-door.test.ts`. Follow the local idiom in `tools/butler/test/shelf-page.test.ts` (`bootRoot`, `serving`, node:test + assert/strict). Test 1a asserts the new JSON fields:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { serveRoots } from "../src/serve.ts";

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
```

- [ ] **Step 2: Run it, verify it fails for the right reason**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door/tools/butler; node --test test/front-door.test.ts
```

Expected: FAIL — `seat`/`active` are `undefined` on the entries. (Butler runs standalone on node's native TS type-stripping; no build step.)

- [ ] **Step 3: Implement**

In `tools/butler/src/serve.ts`:

1. Extend the imports from `node:fs` with `readdirSync` and `statSync` (check what the file already imports and add only what is missing).
2. Widen the entry type (~:301):

```ts
interface ShelfEntry {
  readonly name: string; readonly path: string; readonly root: string;
  readonly seat: string | null; readonly active: string | null;
}
```

3. Add the activity helper beside `shelfJson`:

```ts
/**
 * When this record last changed: the newest txn-file mtime, or base.json's for a record that has
 * never been written to. Claimed by the filesystem, not by txn `meta` — meta timestamps are
 * unverified by covenant, and mtime is what "recently active" means to the person who was here.
 */
const newestActivity = (docPath: string): string | null => {
  let newest = 0;
  const consider = (file: string): void => {
    try { const t = statSync(file).mtimeMs; if (t > newest) newest = t; } catch {}
  };
  const walk = (dir: string): void => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p); else consider(p);
    }
  };
  walk(join(docPath, "txns"));
  if (newest === 0) consider(join(docPath, "base.json"));
  return newest === 0 ? null : new Date(newest).toISOString();
};
```

4. In `shelfJson` (~:508), extend the mapping:

```ts
const entries: ShelfEntry[] = shelf.docs.map((doc) => ({
  name: doc.name,
  path: doc.path,
  root: rootFor(doc.path),
  seat: seatFor === undefined ? null : seatFor(doc.path),
  active: newestActivity(doc.path),
}));
```

`seatFor` is already destructured from opts at ~:360 and already in scope for the HTML branch (~:954); no plumbing needed.

- [ ] **Step 4: Run the test, verify it passes; run the whole butler suite**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door/tools/butler; node --test test/front-door.test.ts; node --test test/*.test.ts
```

Expected: front-door test PASS, and the full suite green with a **counted** total (baseline was 116 passing on main — demand the count, not just "passed").

- [ ] **Step 5: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door
git add tools/butler/src/serve.ts tools/butler/test/front-door.test.ts
git commit -m "feat(butler): shelf JSON answers seat and active per record"
```

---

### Task 2: The Colophon mark — icon assets and manifest

**Files:**
- Create: `tools/newsprint/web/app/colophon.svg`
- Create: `tools/newsprint/web/app/make-icons.mjs`
- Create (generated, checked in): `tools/newsprint/web/app/icon-192.png`, `icon-512.png`, `icon-maskable.png`, `apple-touch-icon.png`
- Create: `tools/newsprint/web/app/manifest.webmanifest`

**Interfaces:**
- Produces: the five static files Task 3 serves under `/.app/` and Task 6 packs into the tarball. The manifest's icon `src` values are absolute `/.app/…` paths — Task 3's routes must match them exactly.

- [ ] **Step 1: Draw the mark**

`tools/newsprint/web/app/colophon.svg` — a printer's-device mark: ink on parchment, in the page's own aesthetic. Use exactly the page's colors (`#efebe0` parchment, `#1a1a1a`-class ink — read `newsprint.css` `--ink-rgb` and use its value). A serviceable device: a double-rule roundel with a ligature "C" set in a serif stack. Starting point (refine by eye, keep it geometric and plain — a mark, not an illustration):

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="#efebe0"/>
  <circle cx="256" cy="256" r="196" fill="none" stroke="#1a1a1a" stroke-width="14"/>
  <circle cx="256" cy="256" r="168" fill="none" stroke="#1a1a1a" stroke-width="5"/>
  <text x="256" y="330" text-anchor="middle" font-family="Iowan Old Style, Georgia, serif"
        font-size="240" fill="#1a1a1a">C</text>
</svg>
```

- [ ] **Step 2: Write the rasterizer**

`tools/newsprint/web/app/make-icons.mjs` — a one-off script, checked in so the mark can be regenerated, using the repo's existing Playwright (root devDependency; no new deps):

```js
// One-off rasterizer for the Colophon mark. Outputs are CHECKED IN — bundle mode ships files,
// not toolchains — so this only runs when the mark changes. Run from the repo root:
//   node tools/newsprint/web/app/make-icons.mjs
import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const svg = readFileSync(join(HERE, "colophon.svg"), "utf8");

// name, canvas size, glyph size. The maskable export pads the mark into the central ~66% —
// Android and some launchers crop maskable icons to a circle, so a full-bleed mark gets its
// edges guillotined; everything outside the safe zone must be plain parchment.
const RENDERS = [
  ["icon-192.png", 192, 192],
  ["icon-512.png", 512, 512],
  ["apple-touch-icon.png", 180, 180],
  ["icon-maskable.png", 512, 340],
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [name, canvas, glyph] of RENDERS) {
  const inset = (canvas - glyph) / 2;
  await page.setViewportSize({ width: canvas, height: canvas });
  await page.setContent(`<body style="margin:0;background:#efebe0">
    <div style="position:absolute;left:${inset}px;top:${inset}px;width:${glyph}px;height:${glyph}px">${svg}</div>
  </body>`);
  await page.screenshot({ path: join(HERE, name) });
  console.log(`${name}: ${canvas}x${canvas}, glyph ${glyph}`);
}
await browser.close();
```

- [ ] **Step 3: Generate and eyeball all four PNGs**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door; node tools/newsprint/web/app/make-icons.mjs
```

Then **Read each of the four PNGs as images and look at them**: the mark centered, ink on parchment, no clipping; the maskable's device fully inside the central ~66% with parchment margin all around. Iterate on the SVG until they read as a printer's mark at 192px. This eyeball is a required step, not a nicety — the spec (§ 2) says so.

- [ ] **Step 4: Write the manifest**

`tools/newsprint/web/app/manifest.webmanifest`:

```json
{
  "name": "Colophon",
  "short_name": "Colophon",
  "start_url": "/",
  "scope": "/",
  "display": "standalone",
  "background_color": "#efebe0",
  "theme_color": "#efebe0",
  "icons": [
    { "src": "/.app/icon-192.png", "sizes": "192x192", "type": "image/png" },
    { "src": "/.app/icon-512.png", "sizes": "512x512", "type": "image/png" },
    { "src": "/.app/icon-maskable.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
  ]
}
```

- [ ] **Step 5: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door
git add tools/newsprint/web/app
git commit -m "feat(newsprint): the Colophon mark — icons and web-app manifest"
```

---

### Task 3: `/.app/` — the unconstructible static namespace

**Files:**
- Modify: `tools/butler/src/serve.ts` (`CONTENT_TYPES` ~:219, router — beside the `WELL_KNOWN` match ~:938)
- Test: `tools/butler/test/front-door.test.ts` (extend)

**Interfaces:**
- Consumes: Task 2's files in `<staticDir>/app/`; `sendFile(res, root, relative)` (`serve.ts:240`); the existing `staticRoot`.
- Produces: `GET /.app/<file>` serving from `<staticDir>/app/`, `application/manifest+json` for `.webmanifest`. Task 4's `<link>` hrefs and Task 2's manifest icon `src` paths depend on this prefix verbatim.

- [ ] **Step 1: Write the failing tests**

Append to `tools/butler/test/front-door.test.ts`. These need a static dir: build a temp one with an `app/` subdir (don't depend on tools/newsprint from a butler test — the butler stays standalone):

```ts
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
```

- [ ] **Step 2: Run, verify both fail** (`/.app/…` currently 404s as "no document named .app")

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door/tools/butler; node --test test/front-door.test.ts
```

- [ ] **Step 3: Implement**

In `tools/butler/src/serve.ts`:

1. `CONTENT_TYPES` gains `".webmanifest": "application/manifest+json",`.
2. Beside `WELL_KNOWN` (~:267) add: `const APP_CHROME = "/.app/";`
3. In the router, immediately after the `WELL_KNOWN` block (~:938–943) and before the `/` branch — same placement argument, worth a short comment citing it: dot-first segments are pruned by `shelf.ts`'s `scan`, so `/.app/…` is unconstructible as a document path, exactly the `/.well-known` law:

```ts
if (pathname.startsWith(APP_CHROME)) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return sendJson(res, 405, JSON.stringify({ error: `the app chrome is a GET; ${req.method} is not answered here` }));
  }
  if (staticRoot === null) {
    return sendJson(res, 404, JSON.stringify({ error: "this server carries no browser surface" }));
  }
  return void sendFile(res, resolvePath(join(staticRoot, "app")), pathname.slice(APP_CHROME.length));
}
```

(`sendFile` already refuses traversal and 404s with a sentence; the router already refuses `..` segments before this point.)

- [ ] **Step 4: Run the tests, then the whole butler suite — counted**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door/tools/butler; node --test test/front-door.test.ts; node --test test/*.test.ts
```

- [ ] **Step 5: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door
git add tools/butler/src/serve.ts tools/butler/test/front-door.test.ts
git commit -m "feat(butler): /.app/ — unconstructible chrome namespace for manifest and icons"
```

---

### Task 4: The front door at `/` — shelfPage retires

**Files:**
- Create: `tools/butler/src/front-door.ts`
- Modify: `tools/butler/src/serve.ts` (import ~:14, HTML branch of `/` ~:945–961)
- Delete: `tools/butler/src/shelf-page.ts`, `tools/butler/test/shelf-page.test.ts`
- Test: `tools/butler/test/front-door.test.ts` (extend)

**Interfaces:**
- Consumes: Task 1's entry shape `{ name, seat, active }`; Task 3's `/.app/` hrefs; `prefersHtml` and the theme-preflight script from `shelf-page.ts` (moved, verbatim).
- Produces: `prefersHtml(accept: string | undefined): boolean` and `frontDoorPage(entries: readonly FrontDoorEntry[]): string` where `FrontDoorEntry = { readonly name: string; readonly seat: string | null; readonly active: string | null }`; exported `LAST_RECORD_KEY = "newsprint:last-record"` (Task 5 exports the same constant from the newsprint side and a test pins them equal).

- [ ] **Step 1: Write the failing tests**

Append to `tools/butler/test/front-door.test.ts`:

```ts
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
```

Also port `prefersHtml`'s gate before deleting its old home — copy the `prefersHtml` test block from `tools/butler/test/shelf-page.test.ts` (:71–75) into `front-door.test.ts`, importing from `../src/front-door.ts`.

- [ ] **Step 2: Run, verify the new tests fail** (same butler command as Task 3 Step 2)

- [ ] **Step 3: Implement `front-door.ts`**

Create `tools/butler/src/front-door.ts`. Move `prefersHtml` and the theme-preflight `<script>` string out of `shelf-page.ts` **verbatim** (they are tested/positioned deliberately). Then:

```ts
/** Must equal newsprint's web/last-record.ts LAST_RECORD_KEY — a test pins them together.
 *  The key says newsprint, not Colophon: the surface owns its storage prefix (spec § 1). */
export const LAST_RECORD_KEY = "newsprint:last-record";

export interface FrontDoorEntry {
  readonly name: string;
  readonly seat: string | null;
  readonly active: string | null;
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** `/a/b/` for a possibly-nested record name, each segment URI-encoded. */
const recordHref = (name: string, seat: string | null): string => {
  const path = "/" + name.split("/").map(encodeURIComponent).join("/") + "/";
  return seat === null ? path : `${path}?as=${encodeURIComponent(seat)}`;
};
```

`frontDoorPage(entries)` returns a full HTML document:

- `<head>`: `<meta charset>`, viewport, `<title>Colophon</title>`, `<meta name="theme-color" content="#efebe0">`, `<link rel="manifest" href="/.app/manifest.webmanifest">`, `<link rel="apple-touch-icon" href="/.app/apple-touch-icon.png">`, `<link rel="icon" href="/.app/icon-192.png">`, the theme preflight script, and a small inline `<style>` in the page's parchment idiom (borrow the retiring `shelf-page.ts`'s CSS as the base — it already speaks the house style).
- `<body>`: an `<h1>Colophon</h1>` masthead, a `<p id="door-status"></p>` for the script's refusals, and the fallback: every entry as `<a href="${recordHref(e.name, e.seat)}">${escapeHtml(e.name)}</a>`, **sorted by `active` descending, nulls last, ties by name** — with a one-line comment citing the-shelf record's lesson (an escape hatch that presents the pile alphabetically preserves the disease in the escape hatch). Empty shelf: no list, instead a sentence naming the remedy — `nothing on this shelf yet — zettel init <dir> births a record`.
- The inline redirect script (only emitted when `entries.length > 0`):

```html
<script>
(async () => {
  let last = null;
  try { last = localStorage.getItem("newsprint:last-record"); } catch {}
  let entries;
  try {
    const res = await fetch("/", { headers: { accept: "application/json" } });
    if (!res.ok) return; // the anchor list is already on the page
    entries = await res.json();
  } catch { return; }
  if (!Array.isArray(entries) || entries.length === 0) return;
  const byActive = [...entries].sort((a, b) =>
    String(b.active ?? "").localeCompare(String(a.active ?? "")) || String(a.name).localeCompare(String(b.name)));
  const chosen = entries.find((e) => e.name === last) ?? byActive[0];
  if (chosen.seat == null) {
    document.getElementById("door-status").textContent =
      "no seat is chosen for " + chosen.name + " — run: zettel seat, then reload";
    return;
  }
  location.replace("/" + chosen.name.split("/").map(encodeURIComponent).join("/")
    + "/?as=" + encodeURIComponent(chosen.seat));
})();
</script>
```

The script fetches `/` as JSON rather than reading the embedded list — spec § 3's shape: the page never depends on the script having run, and the script reads the server's current answer, not the page's snapshot.

- [ ] **Step 4: Rewire `serve.ts`, delete `shelf-page.ts`**

1. `serve.ts:14` becomes `import { prefersHtml, frontDoorPage } from "./front-door.ts";`
2. The HTML branch (~:945–961) already computes `docs` with `seat`; reshape it to the front-door call — the entries must be the same trio the JSON answers (name/seat/active), so compute them once:

```ts
if (prefersHtml(req.headers.accept)) {
  const entries = refreshed().docs.map((doc) => ({
    name: doc.name,
    seat: seatFor === undefined ? null : seatFor(doc.path),
    active: newestActivity(doc.path),
  }));
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  return void res.end(frontDoorPage(entries));
}
```

Note what falls away: `shelfPage` took `roots`/`unreachable`/`rootsProblem`. The front door does not render root groupings (the documents pane is the shelf now — spec § 3). `rootsProblem`/`unreachable` reporting on `/` HTML goes with the page; the server banner and JSON error paths still carry those. If a test elsewhere depended on the shelf page's trouble text, that test names the retirement — delete it with `shelf-page.test.ts`, don't strand it.

3. `git rm tools/butler/src/shelf-page.ts tools/butler/test/shelf-page.test.ts` — deleted, not stranded (spec § 3). First grep for other importers: `grep -rn "shelf-page" tools packages --include="*.ts" | grep -v node_modules` must come back empty (besides the files being deleted) before the rm.

- [ ] **Step 5: Run the butler suite — counted — and eyeball the page**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door/tools/butler; node --test test/*.test.ts
```

The count DROPS by shelf-page.test.ts's tests and grows by front-door's — name both numbers in the report. Then render the door once by hand: start a throwaway server against a temp root (the `serving` helper pattern, or `node --import tsx ../zettel-cli/src/index.ts serve --port 0` in a scratch XDG home per the e2e harness's containment rule), `curl -H "accept: text/html"` it, and read the HTML.

- [ ] **Step 6: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door
git add tools/butler/src/front-door.ts tools/butler/src/serve.ts tools/butler/test/front-door.test.ts
git rm tools/butler/src/shelf-page.ts tools/butler/test/shelf-page.test.ts
git commit -m "feat(butler): the front door at / — Colophon page replaces the shelf chrome"
```

---

### Task 5: Newsprint remembers, and links the manifest

**Files:**
- Create: `tools/newsprint/web/last-record.ts`
- Test: `tools/newsprint/web/last-record.test.ts` (create)
- Modify: `tools/newsprint/web/main.ts` (`load()` at :2021 — end of its body; stale comment ~:160–176)
- Modify: `tools/newsprint/web/index.html` (`<head>`; the masthead comment)
- Test: `tools/butler/test/front-door.test.ts` (one key-parity gate)

**Interfaces:**
- Consumes: `LAST_RECORD_KEY` from Task 4 (butler side), `ATTENTION_RECORD` (main.ts:176).
- Produces: `LAST_RECORD_KEY = "newsprint:last-record"` and `rememberLastRecord(storage: Pick<Storage, "setItem">, name: string): void` from `tools/newsprint/web/last-record.ts`.

- [ ] **Step 1: Write the failing vitest**

`tools/newsprint/web/last-record.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { LAST_RECORD_KEY, rememberLastRecord } from "./last-record.ts";

describe("rememberLastRecord", () => {
  it("writes the record name under the newsprint key", () => {
    const wrote = new Map<string, string>();
    rememberLastRecord({ setItem: (k, v) => void wrote.set(k, v) }, "roadmap");
    expect(wrote.get(LAST_RECORD_KEY)).toBe("roadmap");
    expect(LAST_RECORD_KEY).toBe("newsprint:last-record");
  });

  it("survives barred storage — a throw is absorbed, never surfaced", () => {
    expect(() => rememberLastRecord({ setItem: () => { throw new Error("QuotaExceededError"); } }, "r"))
      .not.toThrow();
  });
});
```

- [ ] **Step 2: Run, verify it fails** (module missing)

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door; npx vitest run tools/newsprint/web/last-record.test.ts
```

- [ ] **Step 3: Implement and wire**

`tools/newsprint/web/last-record.ts`:

```ts
// Where the front door learns which book to reopen. The KEY string is duplicated in
// tools/butler/src/front-door.ts (LAST_RECORD_KEY there) because the butler is standalone and
// imports nothing from this package at runtime; a butler test imports BOTH and pins them equal.
//
// Keyed by record NAME, and that is a decision on the record, not an oversight (spec § 4): a
// renamed record loses last-visited continuity and the door falls through to most-recently-
// active — the same fallback as deletion. The future fix is keying by recordId once the shelf
// JSON exposes the birth identity.
export const LAST_RECORD_KEY = "newsprint:last-record";

/** Absorbs storage refusals: a barred localStorage costs continuity, never the boot. */
export const rememberLastRecord = (storage: Pick<Storage, "setItem">, name: string): void => {
  try { storage.setItem(LAST_RECORD_KEY, name); } catch {}
};
```

In `main.ts`: import it beside the other `./` imports, and at the **end of `load()`'s body** (after the mount and wiring succeed — a boot that refuses must not remember, and every refusal in `load()` throws before its last line) add:

```ts
rememberLastRecord(localStorage, ATTENTION_RECORD);
```

Also in `main.ts` (~:160–176): the ledger comment's parenthetical claiming "the server binds an ephemeral port, so its origin changes every time it restarts" is stale since rung zero. Correct it in place with a dated note (the serve-verb port comment's idiom): the origin is stable (port 9388, stable-origin spec) as of 2026-08-30; keying by name remains right because names, not origins, are what the ledger means.

In `index.html` `<head>` (after the viewport meta):

```html
<link rel="manifest" href="/.app/manifest.webmanifest" />
<link rel="apple-touch-icon" href="/.app/apple-touch-icon.png" />
<link rel="icon" href="/.app/icon-192.png" />
```

(Absolute hrefs on purpose — this page is served at `/<name>/`, and a relative href would resolve under the record. A comment saying exactly that, in the file's own voice.) And the masthead comment's clause "`/` is still the shelf, and the pane's own rows are still plain anchors" gets its update: `/` is now the front door, whose fallback list is still plain anchors — the escape hatch survives as anchors, not chrome.

Add the key-parity gate to `tools/butler/test/front-door.test.ts` (butler tests can import a dep-free TS module cross-package; the newsprint module has zero imports):

```ts
test("the door and the surface agree on the last-record key", async () => {
  const { LAST_RECORD_KEY: butlerKey } = await import("../src/front-door.ts");
  const { LAST_RECORD_KEY: newsprintKey } = await import("../../newsprint/web/last-record.ts");
  assert.equal(butlerKey, newsprintKey);
});
```

- [ ] **Step 4: Run the gates**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door; npx vitest run tools/newsprint
cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door/tools/butler; node --test test/*.test.ts
```

Expected: vitest green with a counted total (index.html/theme gates may read the modified files — if one reds, read what it protects before touching it), butler green including the parity gate.

- [ ] **Step 5: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door
git add tools/newsprint/web/last-record.ts tools/newsprint/web/last-record.test.ts \
  tools/newsprint/web/main.ts tools/newsprint/web/index.html tools/butler/test/front-door.test.ts
git commit -m "feat(newsprint): remember the last record; link the Colophon manifest"
```

---

### Task 6: The tarball carries the mark

**Files:**
- Modify: `tools/zettel-cli/build.mjs` (the asset copy loop ~:130)
- Modify: `tools/zettel-cli/test/pack-install.test.ts` (the newsprint-static assertions ~:122–135)

**Interfaces:**
- Consumes: Task 2's `tools/newsprint/web/app/` directory.
- Produces: `dist/newsprint-static/app/` in the built package — which is what `newsprintStaticDir()` + Task 3's `join(staticRoot, "app")` resolve to in bundle mode.

- [ ] **Step 1: Extend the pack test first**

In `tools/zettel-cli/test/pack-install.test.ts`, beside the existing `newsprint-static` assertions (~:122):

```ts
for (const f of ["app/manifest.webmanifest", "app/icon-192.png", "app/icon-512.png",
                 "app/icon-maskable.png", "app/apple-touch-icon.png"]) {
  assert.ok(existsSync(join(staticDir, f)), `the tarball ships no newsprint-static/${f} — the installed app has no mark`);
}
```

- [ ] **Step 2: Run it, verify it fails**

```bash
bash -c "cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door/tools/zettel-cli && node --import tsx --test test/pack-install.test.ts"
```

Expected: FAIL on the new assertions (the build does not yet copy `app/`). This test packs and installs — it is slow; that is what it is for.

- [ ] **Step 3: Implement**

In `tools/zettel-cli/build.mjs`, after the `index.html`/`newsprint.css` copy loop (~:130):

```js
// The Colophon chrome (manifest + icons) rides beside the page it installs — served at
// /.app/ from <staticDir>/app in both source and bundle mode, so the layouts stay identical.
await cp(join(TOOLS, "newsprint/web/app"), join(DIST, "newsprint-static/app"), { recursive: true });
```

(`cp` is already imported at the top of `build.mjs`.) This copies `colophon.svg`/`make-icons.mjs` too — inspectable provenance beside its outputs, same argument as the existing "COPIED, not inlined" comment.

- [ ] **Step 4: Run, verify it passes**

Same command as Step 2. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door
git add tools/zettel-cli/build.mjs tools/zettel-cli/test/pack-install.test.ts
git commit -m "feat(cli): pack the Colophon chrome into newsprint-static/app"
```

---

### Task 7: e2e — the dock launch, round trip

**Files:**
- Create: `tools/newsprint/e2e/front-door.e2e.ts`

**Interfaces:**
- Consumes: the shared harness (`tools/newsprint/e2e/harness.ts`): `startSession` (temp record named `r`, seat `julian-krispel`, server on `--port 0`, ZETTEL_NO_BROWSER set), `Session.url` (`<origin>/r/?as=<seat>`), `waitUntilReady`.

- [ ] **Step 1: Write the spec**

`tools/newsprint/e2e/front-door.e2e.ts` (the harness file's header explains the `.e2e.ts` glob; imports from `./harness.ts` are safe):

```ts
import { test, expect } from "@playwright/test";
import { startSession, waitUntilReady } from "./harness.ts";

// THE DOCK LAUNCH, ROUND TRIP. Reading a record teaches the browser which book is open
// (newsprint:last-record); launching at / — what the installed Colophon app does, start_url "/"
// — must reopen that book, seated, without the CLI in the loop. One test carries both halves:
// the write on boot and the read on launch.
test("visiting / after reading a record reopens that record, seated", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(s.url);           // read the record once: boot writes last-record
    await waitUntilReady(page);
    await page.goto(`${s.origin}/`);  // the dock launch
    await page.waitForURL(`${s.origin}/r/?as=${encodeURIComponent(s.seat)}`);
    await waitUntilReady(page);       // and the page it landed on actually boots
  } finally { await s.stop(); }
});

test("a cold launch at / lands on the most recently active record", async ({ page }) => {
  const s = await startSession();
  try {
    await page.goto(`${s.origin}/`);  // no last-record in this fresh context
    await page.waitForURL(new RegExp(`/r/\\?as=`));
  } finally { await s.stop(); }
});
```

Before writing, read `harness.ts`'s `Session` interface for the exact property names (`url`, `origin`-or-equivalent — the harness exposes "the SERVER's origin, with no document on it"; use its real name, and `stop`'s real name) and mirror an existing spec (`empty-document.e2e.ts` is the smallest) for the session lifecycle idiom. If the harness's origin property is named differently (e.g. `server`), use that — do not invent `s.origin` if it does not exist.

- [ ] **Step 2: Run it**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door; ZETTEL_NO_BROWSER=1 npx playwright test tools/newsprint/e2e/front-door.e2e.ts
```

Expected: both tests PASS. (Known baseline: the wider e2e suite has 3–4 pre-existing reds at certain worker counts — board row 70; this task's gate is these two tests, run alone.)

- [ ] **Step 3: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door
git add tools/newsprint/e2e/front-door.e2e.ts
git commit -m "test(e2e): the dock launch round trip — / reopens the last record, seated"
```

---

### Task 8: Version, changelog, help sweep

**Files:**
- Modify: `tools/zettel-cli/package.json` (version 0.49.0 → 0.50.0)
- Modify: `tools/zettel-cli/CHANGELOG.md` (new top entry)
- Maybe modify: `tools/zettel-cli/src/help.ts` (only if the sweep below hits)

**Interfaces:**
- Consumes: everything shipped in Tasks 1–7.

- [ ] **Step 1: Sweep the user-visible strings**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door
grep -rn "shelf" tools/zettel-cli/src/help.ts tools/zettel-cli/src/serve-verb.ts | grep -iv "shelf-names\|shelfFor\|currentShelf\|shelf\.ts"
```

Read every hit that describes `/` to a person (help text, serve banner). Any sentence promising "a shelf page at /" now promises the front door — rewrite it to say what ships (prose-claims-need-a-mechanism-grep: every user-visible string names a mechanism that exists). Internal identifiers stay; the shelf as a data structure is alive and unrenamed.

- [ ] **Step 2: Bump and write the entry**

`tools/zettel-cli/package.json`: `"version": "0.50.0"`. New entry at the top of the changelog body (match the existing entry format exactly — read the 0.49.0 entry first):

```markdown
## 0.50.0 — Colophon: the front door

- Newsprint is installable as **Colophon**: `GET /.app/manifest.webmanifest` and icons under
  `/.app/` (a dot-first namespace no document name can occupy), linked from every page —
  Safari's Add to Dock and Chrome's Install both work against the stable origin.
- `GET /` for a browser is the front door, replacing the shelf page: it reopens your
  last-visited record seated as `?as=<seat>`, falls back to the most recently active record,
  and refuses into named remedies (`zettel init`, `zettel seat`). The machine answer at `/`
  is unchanged in shape but each entry gains `seat` and `active` (additive).
- The in-newsprint documents pane is the shelf now; the standalone page is retired.
```

- [ ] **Step 3: Run the version gate and the CLI protocol/help gates**

```bash
bash -c "cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door/tools/zettel-cli && node --import tsx --test test/version.test.ts test/help.test.ts"
```

Expected: PASS (version gate fails if the entry and manifest disagree, or the entry has no bullets).

- [ ] **Step 4: Commit**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door
git add tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md
git status --short   # if help.ts changed in Step 1, add it too — explicitly, by path
git commit -m "chore(cli): 0.50.0 — Colophon front door, /.app chrome, seat+active in shelf JSON"
```

---

### Task 9: Full gates, whole-branch review, the merge question

**Files:** none new — verification and review only.

- [ ] **Step 1: Full suites, counted, from the worktree**

```bash
WT=/Users/juliankrispel/projects/zettel/.worktrees/colophon-front-door
cd $WT/tools/butler; node --test test/*.test.ts
bash -c "cd $WT/tools/zettel-cli && node --import tsx --test test/*.test.ts"
cd $WT; npx vitest run
cd $WT; npx tsc --noEmit -p tools/zettel-cli/tsconfig.json
cd $WT; ZETTEL_NO_BROWSER=1 npx playwright test tools/newsprint/e2e/front-door.e2e.ts
```

Every run reports a **count** against the merge-base baseline (run the same suite on `main` first if the baseline is unknown — "it fails without my changes" is measured, not assumed). `tsc -b` is banned as a gate (it skips unreferenced packages); the `--noEmit -p` form above is the honest one. Nobody runs a repo-wide `pnpm typecheck` — do not start now in a worktree.

- [ ] **Step 2: Install-and-look** — the receipt that ends with an icon

```bash
bash -c "cd $WT/tools/zettel-cli && npm pack --pack-destination /tmp"  # or reuse pack-install's tarball
```

Install the freshly built `zettel` into a scratch prefix (mirror `pack-install.test.ts`'s recipe), point `XDG_CONFIG_HOME`/`XDG_STATE_HOME` at a scratch home with one record, run `zettel serve --port 0`, and against the printed origin: `curl -s <origin>/.app/manifest.webmanifest | head`, `curl -s -H "accept: text/html" <origin>/ | head -40`. Then, on the developer's real machine only if Julian is driving: open the origin in Safari/Chrome and confirm the install affordance appears. Report what was verified mechanically vs. what needs Julian's eyes.

- [ ] **Step 3: Whole-branch review pass**

Read `git diff main...colophon-front-door` as ONE diff (standing practice — per-commit review inspects intentions, whole-branch inspects compositions), then run the requesting-code-review flow per the subagent-driven-development skill's task cadence.

- [ ] **Step 4: Ask the merge question in so many words**

Report the counted gates and the § 2 eyeball receipts to Julian and ask, explicitly: **"Merge `colophon-front-door` to local main?"** — the merge seam is a named pause; a generic completion menu is too quiet. No push: remote pushes are Julian-gated, always. After his word: merge in the primary checkout (which stayed on `main`), leave the primary on `main`, verify the gates once more in the primary post-merge (a fixture git cannot carry — verify in the primary AFTER merge), and remove the worktree only when Julian is done with it.
