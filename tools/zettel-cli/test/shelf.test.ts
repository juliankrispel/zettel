import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdirSync, mkdtempSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { candidatesFor, refusalFor, resolve, scan, shelfFor, shelve } from "../src/shelf.ts";

const nameOf = (paths: readonly string[], path: string): string => {
  const found = shelve(paths).docs.find((doc) => doc.path === path);
  assert.ok(found, `${path} not on the shelf`);
  return found.name;
};

test("warm scans avoid directory listings but discover nested additions, completed records and renames", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "shelf-cache-")));
  const nested = join(root, "deep", "notes");
  mkdirSync(nested, { recursive: true });
  scan([root]);
  const original = fs.readdirSync;
  let reads = 0;
  t.mock.method(fs, "readdirSync", (...args: Parameters<typeof original>) => {
    reads++;
    return original(...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  assert.deepEqual(scan([root]).docs, []);
  assert.equal(reads, 0, "unchanged directory entries must not be read again");
  const record = join(nested, "new.zettel");
  mkdirSync(record);
  assert.deepEqual(scan([root]).malformed, [record]);
  writeFileSync(join(record, "base.json"), "{}");
  assert.deepEqual(scan([root]).docs, [record], "base.json can arrive without changing its parent's listing");
  const renamed = join(root, "renamed");
  renameSync(join(root, "deep"), renamed);
  assert.deepEqual(scan([root]).docs, [join(renamed, "notes", "new.zettel")]);
});

// ---------------------------------------------------------------------------- naming

test("a lone document is named by its last segment", () => {
  assert.equal(nameOf(["/home/j/notes/docs/margin.zettel"], "/home/j/notes/docs/margin.zettel"), "margin");
});

test("a collision grows BOTH names by exactly one segment, not to full paths", () => {
  const paths = ["/r/docs/margin.zettel", "/r/site/margin.zettel"];
  assert.equal(nameOf(paths, paths[0]!), "docs/margin");
  assert.equal(nameOf(paths, paths[1]!), "site/margin");
});

test("only the colliding names grow; a bystander keeps its short name", () => {
  const paths = ["/r/docs/margin.zettel", "/r/site/margin.zettel", "/r/docs/roadmap.zettel"];
  assert.equal(nameOf(paths, "/r/docs/roadmap.zettel"), "roadmap");
});

test("a name grows only as far as it must", () => {
  const paths = ["/r/a/deep/x/margin.zettel", "/r/b/deep/x/margin.zettel"];
  // Both share `x/margin` and `deep/x/margin`; `a/...` vs `b/...` is the first difference.
  assert.equal(nameOf(paths, paths[0]!), "a/deep/x/margin");
  assert.equal(nameOf(paths, paths[1]!), "b/deep/x/margin");
});

test("a document whose every relative suffix is shared still gets a name", () => {
  // /a/margin runs out of relative suffixes -- `margin` and `a/margin` are both shared. Only the
  // absolute form, carrying its leading slash, separates them.
  const paths = ["/a/margin.zettel", "/b/a/margin.zettel"];
  assert.equal(nameOf(paths, "/a/margin.zettel"), "/a/margin");
  assert.equal(nameOf(paths, "/b/a/margin.zettel"), "b/a/margin");
});

test("every document on a shelf has a distinct name", () => {
  const paths = ["/a/margin.zettel", "/b/a/margin.zettel", "/a/roadmap.zettel", "/c/margin.zettel"];
  const names = shelve(paths).docs.map((doc) => doc.name);
  assert.equal(new Set(names).size, names.length, names.join(", "));
});

test("the same path listed twice is one document with a short name", () => {
  // Overlapping roots (~ and ~/notes) discover the same directory twice. Without the dedup it
  // would collide with itself and every name on the shelf would be a full path.
  const path = "/home/j/notes/margin.zettel";
  assert.equal(nameOf([path, path], path), "margin");
  assert.equal(shelve([path, path]).docs.length, 1);
});

test("the shelf is sorted by name", () => {
  const shelf = shelve(["/r/zebra.zettel", "/r/alpha.zettel", "/r/middle.zettel"]);
  assert.deepEqual(shelf.docs.map((doc) => doc.name), ["alpha", "middle", "zebra"]);
});

test("candidates run shortest first and end at the absolute path", () => {
  assert.deepEqual(candidatesFor("/a/b/margin.zettel"), ["margin", "b/margin", "a/b/margin", "/a/b/margin"]);
});

// ---------------------------------------------------------------------------- resolving

const shelf = shelve(["/r/docs/margin.zettel", "/r/site/margin.zettel", "/r/docs/roadmap.zettel"]);

test("the short name resolves", () => {
  const found = resolve(shelf, "roadmap");
  assert.equal(found.kind, "one");
  assert.equal(found.kind === "one" ? found.doc.path : "", "/r/docs/roadmap.zettel");
});

test("a longer suffix resolves to the same document as its short name", () => {
  assert.deepEqual(resolve(shelf, "docs/roadmap"), resolve(shelf, "roadmap"));
});

test("the full path always resolves, with or without .zettel", () => {
  for (const query of ["/r/docs/margin", "/r/docs/margin.zettel", "/r/docs/margin.zettel/"]) {
    const found = resolve(shelf, query);
    assert.equal(found.kind, "one", query);
    assert.equal(found.kind === "one" ? found.doc.path : "", "/r/docs/margin.zettel", query);
  }
});

test("an ambiguous name REFUSES and names the candidates", () => {
  const found = resolve(shelf, "margin");
  assert.equal(found.kind, "ambiguous");
  assert.deepEqual(
    found.kind === "ambiguous" ? found.candidates.map((doc) => doc.name).sort() : [],
    ["docs/margin", "site/margin"],
  );
  const refusal = refusalFor(found);
  assert.match(refusal ?? "", /docs\/margin/u);
  assert.match(refusal ?? "", /site\/margin/u);
});

test("an unknown name refuses without inventing a document", () => {
  const found = resolve(shelf, "nowhere");
  assert.equal(found.kind, "unknown");
  assert.match(refusalFor(found) ?? "", /no document named/u);
});

test("resolving a document that exists refuses nothing", () => {
  assert.equal(refusalFor(resolve(shelf, "roadmap")), null);
});

test("adding a root can lengthen a name -- the one way a short name moves", () => {
  const before = shelve(["/r/docs/margin.zettel"]);
  assert.equal(before.docs[0]!.name, "margin");
  const after = shelve(["/r/docs/margin.zettel", "/other/margin.zettel"]);
  assert.equal(after.docs.find((doc) => doc.path === "/r/docs/margin.zettel")!.name, "docs/margin");
  // ...but the long form kept working across the change, which is why it is the one to write down.
  assert.equal(resolve(before, "/r/docs/margin").kind, "one");
  assert.equal(resolve(after, "/r/docs/margin").kind, "one");
});

// ---------------------------------------------------------------------------- scanning

// Realpathed, because `scan` is: on macOS mkdtemp hands back /var/... for /private/var/...,
// and a fixture comparing the two strings would fail on the module being right.
const tmpRoot = (): string => realpathSync(mkdtempSync(join(tmpdir(), "shelf-")));

const record = (dir: string): string => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "base.json"), "{}");
  return dir;
};

test("scan finds records under a root and prunes copies", () => {
  const root = tmpRoot();
  record(join(root, "docs", "margin.zettel"));
  record(join(root, "site", "homepage.zettel"));
  record(join(root, ".worktrees", "feature", "docs", "margin.zettel"));
  record(join(root, ".claude", "worktrees", "x", "docs", "margin.zettel"));
  record(join(root, "node_modules", "pkg", "fixture.zettel"));

  const found = scan([root]);
  assert.deepEqual(
    found.docs.map((path) => path.slice(root.length)),
    ["/docs/margin.zettel", "/site/homepage.zettel"],
  );
});

test("scan never descends into a record", () => {
  const root = tmpRoot();
  const doc = record(join(root, "margin.zettel"));
  // A record's own innards must not look like more documents.
  record(join(doc, "txns", "nested.zettel"));
  assert.deepEqual(scan([root]).docs, [doc]);
});

test("a *.zettel directory with no base.json is named, not silently dropped", () => {
  const root = tmpRoot();
  record(join(root, "good.zettel"));
  mkdirSync(join(root, "broken.zettel"), { recursive: true });
  const found = scan([root]);
  assert.deepEqual(found.docs.map((p) => p.slice(root.length)), ["/good.zettel"]);
  assert.deepEqual(found.malformed.map((p) => p.slice(root.length)), ["/broken.zettel"]);
});

test("a record under a fixtures/ path is test material and never reaches the shelf", () => {
  // THE RULING (docs/the-shelf.zettel): "Fixtures are not documents. A record under a fixtures/
  // path is test material and the shelf hides it by convention — no mark, no config, a path
  // rule." Measured before this rule existed (2026-09-02): the live shelf carried five fixture
  // rows, the two frozen copies of the Terradon records collided with their originals, both
  // originals were lengthened to `zettel/…`, and every `[[terradon-game-thesis]]` on the shelf
  // read ambiguous. The link resolver was never wrong; the shelf was naming test data.
  const root = tmpRoot();
  const live = record(join(root, "docs", "thesis.zettel"));
  record(join(root, "tools", "cli", "test", "fixtures", "thesis.zettel"));
  record(join(root, "fixtures", "other.zettel"));

  assert.deepEqual(scan([root]).docs, [live]);
  const shelf = shelfFor([root]);
  assert.equal(shelf.docs[0]!.name, "thesis", "the live record keeps its short name");
  assert.equal(resolve(shelf, "thesis").kind, "one", "so a [[thesis]] link resolves to it");
});

test("an explicitly configured fixtures root still walks, like a dot-directory root", () => {
  // Same escape hatch as `.notes` and `node_modules`: the prune applies BELOW a root, never to
  // the root itself. `zettel roots add ./fixtures` is a supported way to read test material.
  const parent = tmpRoot();
  const root = join(parent, "fixtures");
  record(join(root, "thesis.zettel"));
  assert.equal(scan([root]).docs.length, 1);
});

test("an explicitly configured dot-directory root still works", () => {
  // The prune applies BELOW a root, never to the root itself: `zettel roots add ~/.notes`.
  const parent = tmpRoot();
  const root = join(parent, ".notes");
  record(join(root, "margin.zettel"));
  assert.equal(scan([root]).docs.length, 1);
});

test("symlinks are not followed", () => {
  const root = tmpRoot();
  const real = record(join(root, "real", "margin.zettel"));
  symlinkSync(join(root, "real"), join(root, "mirror"), "dir");
  assert.deepEqual(scan([root]).docs, [real]);
});

test("a root that does not exist THROWS rather than shelving nothing", () => {
  assert.throws(() => scan(["/no/such/root"]), /does not exist or cannot be read/u);
});

test("overlapping roots yield one document, still short-named", () => {
  const outer = tmpRoot();
  const inner = join(outer, "notes");
  record(join(inner, "margin.zettel"));
  const shelved = shelfFor([outer, inner]);
  assert.equal(shelved.docs.length, 1);
  assert.equal(shelved.docs[0]!.name, "margin");
});
