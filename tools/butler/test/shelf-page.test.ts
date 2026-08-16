import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { serveRoots } from "../src/serve.ts";
import { prefersHtml, shelfPage } from "../src/shelf-page.ts";

// THE SHELF IS TWO THINGS AT ONE ADDRESS.
//
// `GET /` is the list every machine client reads AND the page a person is handed, because `/` is
// the only root path that cannot collide with a document name -- a folder called `shelf.zettel`
// legitimately answers to `/shelf/`. So these gates are mostly about the SEAM: that asking one way
// never gets you the other, and in particular that the page never displaces the JSON, since this
// project's own editor reads that JSON to find its own directory.

const BROWSER = "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8";

const bootRoot = (...names: readonly string[]): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "shelf-")));
  for (const name of names) {
    const dir = join(root, `${name}.zettel`);
    mkdirSync(join(dir, "txns"), { recursive: true });
    writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  }
  return root;
};

const serving = async (roots: readonly string[]): Promise<{ base: string; stop: () => Promise<void> }> => {
  const server = serveRoots(() => ({ kind: "ok", roots }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, stop: () => new Promise<void>((r) => server.close(() => r())) };
};

test("a browser asking for / gets a page listing every document, each linking to its own address", async () => {
  const { base, stop } = await serving([bootRoot("margin", "roadmap")]);
  try {
    const res = await fetch(base, { headers: { accept: BROWSER } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/html/);
    const html = await res.text();
    for (const name of ["margin", "roadmap"]) {
      assert.ok(html.includes(`href="/${name}/"`), `the page must link to ${name}, got:\n${html}`);
      assert.ok(html.includes(`>${name}<`), `and name it, got:\n${html}`);
    }
  } finally { await stop(); }
});

test("the JSON answer at / survives the page: a wildcard Accept is still the machine list", async () => {
  // THE REGRESSION THIS EXISTS FOR. `fetch()` sends `*/*`, and the editor page calls `GET /` to
  // find its own directory. If content negotiation treated "anything" as "html", every existing
  // client of this route would start receiving a document listing page instead of the list.
  const { base, stop } = await serving([bootRoot("margin")]);
  try {
    for (const accept of ["*/*", "application/json", undefined]) {
      const res = await fetch(base, accept === undefined ? {} : { headers: { accept } });
      assert.match(
        res.headers.get("content-type") ?? "", /application\/json/,
        `Accept: ${accept ?? "(absent)"} must still be answered with the list`,
      );
      const shelf = (await res.json()) as { name: string; path: string }[];
      assert.equal(shelf.length, 1);
      assert.equal(shelf[0]!.name, "margin");
      assert.ok(shelf[0]!.path.endsWith("margin.zettel"), "and the path the editor needs");
    }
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

test("a document whose name is markup appears as text, not as markup", () => {
  // Names come from the FILESYSTEM, so they are not a trusted vocabulary: `a<b&c.zettel` is a
  // legal directory. On the page that is text.
  const html = shelfPage(
    [{ name: "a<b&c", path: "/notes/a<b&c.zettel" }], ["/notes"], { unreachable: [], rootsProblem: null },
  );
  assert.ok(!html.includes("<b&c"), `the raw name must not reach the markup, got:\n${html}`);
  assert.ok(html.includes("a&lt;b&amp;c"), `it must appear escaped, got:\n${html}`);
});

test("an empty shelf says so out loud, and names the verb that changes it", () => {
  // Configured roots with nothing under them is a real state and a confusing one: a blank page
  // reads as a broken server. The banner makes the same statement for the same reason.
  const html = shelfPage([], ["/notes"], { unreachable: [], rootsProblem: null });
  assert.match(html, /no documents yet/i, `an empty shelf must say so, got:\n${html}`);
  assert.match(html, /zettel roots add/, `and name the way out, got:\n${html}`);
});

test("documents are grouped under the root they were found in, longest match winning", () => {
  // Roots may nest through symlinks or later edits, and the heading has to name the folder that
  // actually holds the document rather than the first one that happens to be a prefix of it.
  const html = shelfPage(
    [{ name: "deep", path: "/notes/inner/deep.zettel" }, { name: "top", path: "/notes/top.zettel" }],
    ["/notes", "/notes/inner"],
    { unreachable: [], rootsProblem: null },
  );
  const inner = html.indexOf("/notes/inner");
  const deep = html.indexOf(">deep<");
  assert.ok(inner !== -1 && deep > inner, `deep belongs under the inner root, got:\n${html}`);
});

test("a document under no configured root is still listed rather than silently dropped", () => {
  // A shelf that omits something the server is actually serving is worse than an odd heading:
  // the page is how a person finds out what exists.
  const html = shelfPage(
    [{ name: "stray", path: "/elsewhere/stray.zettel" }], ["/notes"], { unreachable: [], rootsProblem: null },
  );
  assert.ok(html.includes('href="/stray/"'), `the stray document must still be reachable, got:\n${html}`);
});

test("a shelf link carries the seat, because the page refuses a URL that does not name one", () => {
  // The editor throws on a missing `?as=`. An unseated shelf link would therefore be an error page
  // one click after the shelf did its job, which is the whole loop this page exists to close.
  const html = shelfPage(
    [{ name: "margin", path: "/notes/margin.zettel", seat: "julian-krispel" }], ["/notes"],
    { unreachable: [], rootsProblem: null },
  );
  assert.ok(html.includes('href="/margin/?as=julian-krispel"'), `got:\n${html}`);
});

test("a seat with characters that mean something in a URL is encoded, not pasted", () => {
  // Agent seats are namespaced with a slash (`agent/session-7f3a`), which is a path separator in
  // the href it is being written into.
  const html = shelfPage(
    [{ name: "margin", path: "/notes/margin.zettel", seat: "agent/session-7f3a" }], ["/notes"],
    { unreachable: [], rootsProblem: null },
  );
  assert.ok(html.includes("as=agent%2Fsession-7f3a"), `the seat must be encoded, got:\n${html}`);
  assert.ok(!html.includes("as=agent/session"), `and never raw, got:\n${html}`);
});

test("with no seat resolvable the document is still listed, rather than hidden", () => {
  // A shelf that omits what it cannot fully describe is a shelf that lies about what exists. The
  // page's own refusal is a better teacher than an absence.
  const html = shelfPage(
    [{ name: "margin", path: "/notes/margin.zettel", seat: null }], ["/notes"],
    { unreachable: [], rootsProblem: null },
  );
  assert.ok(html.includes('href="/margin/"'), `got:\n${html}`);
});

test("the server puts the resolver's seat into the links it serves", async () => {
  const root = bootRoot("margin");
  const server = serveRoots(() => ({ kind: "ok", roots: [root] }), { seatFor: (p) => (p.endsWith("margin.zettel") ? "julian-krispel" : null) });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  try {
    const html = await (await fetch(`http://127.0.0.1:${port}/`, { headers: { accept: BROWSER } })).text();
    assert.ok(html.includes('href="/margin/?as=julian-krispel"'), `got:\n${html}`);
  } finally { await new Promise<void>((r) => server.close(() => r())); }
});

test("with nothing to seat any link, the page says why rather than letting the click fail", () => {
  // A FRESH MACHINE IS THIS CASE. The interactive `init` prompt does not persist the name it asks
  // for, so a person can have used the CLI and still have nothing stored — and every link here
  // would then land on the editor's "missing ?as=" refusal, with no hint of what to do about it.
  const html = shelfPage(
    [{ name: "margin", path: "/notes/margin.zettel", seat: null }], ["/notes"],
    { unreachable: [], rootsProblem: null },
  );
  assert.match(html, /no seat is stored/i, `the page must say what is missing, got:\n${html}`);
  assert.match(html, /zettel seat --global/, `and name the command that fixes it, got:\n${html}`);
});

test("when the seats are known the page does not nag about seats", () => {
  const html = shelfPage(
    [{ name: "margin", path: "/notes/margin.zettel", seat: "julian" }], ["/notes"],
    { unreachable: [], rootsProblem: null },
  );
  assert.doesNotMatch(html, /no seat is stored/i, `got:\n${html}`);
});

// ── AN ABSENCE MUST NEVER BE UNEXPLAINED, AND THE EXPLANATION IS UNTRUSTED TEXT ────────────────
//
// The trouble is reported in three places -- the handshake, this page, and `zettel serve --status`
// -- so a shelf that is short for a reason says the reason wherever a person is looking. `shelfPage`
// is a PURE FUNCTION, so these need no server: roots and reasons in, markup out.
//
// The second gate is the one nobody was watching. A root's path and a walk's failure reason both
// come from the FILESYSTEM and from `node:fs`'s error text, neither of which is a trusted
// vocabulary -- a folder may legitimately be called `a&b<c` -- and a branch whose whole subject is
// unexplained absences must not answer one with broken markup.

test("an unreachable root is named on the page, with its reason and what it costs the list", () => {
  const html = shelfPage(
    [{ name: "margin", path: "/notes/margin.zettel", seat: "julian" }],
    ["/notes", "/Volumes/usb"],
    {
      unreachable: [{ root: "/Volumes/usb", reason: "does not exist or cannot be read (ENOENT)." }],
      rootsProblem: null,
    },
  );
  assert.ok(html.includes("/Volumes/usb"), `the root that went away must be NAMED, got:\n${html}`);
  assert.match(html, /does not exist or cannot be read \(ENOENT\)/, `and the reason given, got:\n${html}`);
  assert.match(html, /missing from this list/i, `and what it costs the list said, got:\n${html}`);
  assert.ok(html.includes(">margin<"), `while the reachable root keeps its documents, got:\n${html}`);
});

test("an unreadable roots file is a DIFFERENT sentence from an unreachable root", () => {
  // Two problems with two remedies: a folder is fixed by fixing the folder, a config by fixing the
  // file. One sentence about both would leave the reader guessing which they have.
  const html = shelfPage(
    [{ name: "margin", path: "/notes/margin.zettel" }], ["/notes"],
    { unreachable: [], rootsProblem: "/c/zettel/roots.json is not valid JSON: Unexpected end of input" },
  );
  assert.match(html, /your roots file could not be read/i, `the config must be named, got:\n${html}`);
  assert.match(html, /not valid JSON/, `with the reason, got:\n${html}`);
  assert.match(html, /last ones this server could see/i, `and the list explained, got:\n${html}`);
  assert.doesNotMatch(html, /missing from this list/i, `no FOLDER is unreachable here, got:\n${html}`);
});

test("a root path and a failure reason are escaped, exactly as a document name is", () => {
  const html = shelfPage(
    [], ["/notes"],
    {
      unreachable: [{ root: "/vol/<script>alert(1)</script>&x", reason: "gone <b>&</b> unreadable" }],
      rootsProblem: "roots.json holds <script>bad()</script> & is not valid JSON",
    },
  );
  assert.ok(!html.includes("<script>alert(1)</script>"), `a root path is text, not markup, got:\n${html}`);
  assert.ok(!html.includes("<script>bad()</script>"), `and so is a config reason, got:\n${html}`);
  assert.ok(!html.includes("<b>&</b>"), `and so is a walk's reason, got:\n${html}`);
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;&amp;x"), `escaped, not dropped, got:\n${html}`);
  assert.ok(html.includes("&lt;script&gt;bad()&lt;/script&gt; &amp; is not valid JSON"), `got:\n${html}`);
  assert.ok(html.includes("gone &lt;b&gt;&amp;&lt;/b&gt; unreadable"), `got:\n${html}`);
});

// ── The shelf wears newsprint's clothes, and these two gates are why that is safe ──────────────
//
// The page carries its palette and its theme preflight BY VALUE rather than linking the editor's
// stylesheet, because the chrome is served per document and the shelf must survive a surface that
// is broken or unbuilt. A copy with nothing watching it is a lookalike that drifts on the first
// retune; these fail when it does, and name the file to change.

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

test("the shelf is painted in newsprint's own palette, not an approximation of it", () => {
  const css = readSrc("..", "newsprint", "web", "newsprint.css");
  const page = readSrc("src", "shelf-page.ts");
  for (const selector of [":root {", ':root[data-color-scheme="dark"] {']) {
    const theirs = tokensIn(css, selector);
    const ours = tokensIn(page, selector);
    assert.ok(ours.size >= 5, `the shelf must actually define tokens in ${selector}, found ${ours.size}`);
    for (const [name, value] of ours) {
      assert.equal(
        value, theirs.get(name),
        `--${name} in ${selector} has drifted from newsprint.css. The shelf copies that palette by ` +
        "value (tools/butler/src/shelf-page.ts); update the copy, or stop claiming it is the same design.",
      );
    }
  }
});

test("the shelf resolves the reader's theme from the same key the editor writes", () => {
  // localStorage is per ORIGIN and every document here shares one, so a reader who chose dark in a
  // document must get a dark shelf. A different key would silently give them the default forever.
  const page = readSrc("src", "shelf-page.ts");
  const editor = readFileSync(
    join(import.meta.dirname, "..", "..", "newsprint", "web", "index.html"), "utf8",
  );
  const key = /localStorage\.getItem\("([^"]+)"\)/;
  const theirs = editor.match(key)?.[1];
  assert.ok(theirs !== undefined, "the editor preflight no longer reads a storage key");
  assert.equal(page.match(key)?.[1], theirs, "the shelf must read the key the editor writes");
  assert.match(page, /dataset\.colorScheme = dark \? "dark" : "light"/, "and set the attribute the CSS keys on");
});
