import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { serveRoots, type ServeOptions } from "../../butler/src/serve.ts";
import type { RootsRead } from "../src/roots.ts";
import { arrangementOf } from "../src/arrangement-io.ts";

// REALPATH THE FIXTURE ROOT. mkdtemp says /var, the shelf says /private/var, and a comparison of
// the two fails on the shelf being right. Every server fixture in this package does this.
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "zettel-arrangement-")));

/**
 * `serveRoots` returns a listenable server, not a listening one — every fixture in this package
 * binds it explicitly (see ensure-server.test.ts, links-resolve.test.ts) before reading
 * `server.address()`. This wraps that boilerplate once for every test below.
 */
const listen = async (
  rootsNow: () => RootsRead,
  opts?: ServeOptions,
): Promise<{ port: number; close: () => Promise<void> }> => {
  const server = serveRoots(rootsNow, opts);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return { port, close: () => new Promise<void>((r) => server.close(() => r())) };
};

const record = (name: string, blocks: readonly { type: string; text: string }[]): void => {
  const dir = join(ROOT, `${name}.zettel`);
  mkdirSync(join(dir, "txns"), { recursive: true });
  const nodes = blocks.flatMap((b, i) => [
    marker(pid("julian", i * 2), b.type),
    text(pid("julian", i * 2 + 1), b.text),
  ]);
  writeFileSync(join(dir, "base.json"), serialize(doc(...nodes)));
};

test("the arrangement is served, with each member resolved", async () => {
  record("margin", [{ type: "paragraph", text: "the margin" }]);
  record("shelf", [
    { type: "heading", text: "Margins" },
    { type: "paragraph", text: "Why these belong together." },
    { type: "paragraph", text: "[[margin]] and [[nowhere]]" },
  ]);

  const { port, close } = await listen(() => ({ kind: "ok", roots: [ROOT] }), { arrangement: arrangementOf });
  const got = await (await fetch(`http://127.0.0.1:${port}/.shelf/arrangement`)).json();
  await close();

  assert.deepEqual(got, {
    groups: [{
      title: "Margins",
      level: 1,
      note: "Why these belong together.",
      root: ROOT,
      members: [
        { name: "margin", outcome: "resolved", record: "margin" },
        { name: "nowhere", outcome: "dangling" },
      ],
    }],
    unreadable: [],
  });
});

test("an ambiguous member names every candidate rather than picking one", async () => {
  const nested = join(ROOT, "a");
  mkdirSync(nested, { recursive: true });
  // Two records answering to `twin`, which is what makes the name ambiguous.
  for (const dir of [join(ROOT, "twin.zettel"), join(nested, "twin.zettel")]) {
    mkdirSync(join(dir, "txns"), { recursive: true });
    writeFileSync(join(dir, "base.json"),
      serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "x"))));
  }
  record("shelf", [
    { type: "heading", text: "Twins" },
    { type: "paragraph", text: "[[twin]]" },
  ]);

  const { port, close } = await listen(() => ({ kind: "ok", roots: [ROOT] }), { arrangement: arrangementOf });
  const got = await (await fetch(`http://127.0.0.1:${port}/.shelf/arrangement`)).json();
  await close();

  const member = got.groups[0].members[0];
  assert.equal(member.outcome, "ambiguous");
  assert.equal(member.candidates.length, 2);
  assert.equal(member.record, undefined, "an ambiguous member resolves to no single record");
});

// THE HELD ROOT IS ARRANGEABLE. Held records belong to no repository, so if the held directory
// were left out of the loop they could never be grouped at all -- they would sit in Unfiled
// forever with no way out, which is the opposite of what a shelf record is for.
test("a shelf record in the held root arranges held records", async () => {
  const held = realpathSync(mkdtempSync(join(tmpdir(), "zettel-arrangement-held-")));
  const heldRecord = (name: string, blocks: readonly { type: string; text: string }[]): void => {
    const dir = join(held, `${name}.zettel`);
    mkdirSync(join(dir, "txns"), { recursive: true });
    const nodes = blocks.flatMap((b, i) => [
      marker(pid("julian", i * 2), b.type),
      text(pid("julian", i * 2 + 1), b.text),
    ]);
    writeFileSync(join(dir, "base.json"), serialize(doc(...nodes)));
  };
  heldRecord("scratch", [{ type: "paragraph", text: "notes" }]);
  heldRecord("shelf", [
    { type: "heading", text: "Mine" },
    { type: "paragraph", text: "[[scratch]]" },
  ]);

  const { port, close } = await listen(
    () => ({ kind: "ok", roots: [ROOT] }),
    { heldRoot: held, arrangement: arrangementOf },
  );
  const got = await (await fetch(`http://127.0.0.1:${port}/.shelf/arrangement`)).json();
  await close();

  const mine = got.groups.find((g: { title: string }) => g.title === "Mine");
  assert.ok(mine, "the held root's own shelf record must be read");
  assert.deepEqual(mine.members, [{ name: "scratch", outcome: "resolved", record: "scratch" }]);
});

// A MISSING SHELF RECORD IS NOT AN ERROR. It means nobody has arranged anything here.
test("a root with no shelf record serves an empty arrangement, not a failure", async () => {
  const bare = realpathSync(mkdtempSync(join(tmpdir(), "zettel-arrangement-bare-")));
  const { port, close } = await listen(() => ({ kind: "ok", roots: [bare] }), { arrangement: arrangementOf });
  const response = await fetch(`http://127.0.0.1:${port}/.shelf/arrangement`);
  const got = await response.json();
  await close();

  assert.equal(response.status, 200);
  assert.deepEqual(got, { groups: [], unreadable: [] });
});

// A SHELF RECORD THAT EXISTS BUT WILL NOT LOAD is not the same fact as no shelf record at all --
// "nobody has arranged anything" and "I could not ask" have to stay distinguishable, or a root
// with a broken shelf record silently reads as an unfiled one with no way to discover why.
test("a shelf record that exists but will not load is reported unreadable, not silently skipped", async () => {
  const broken = realpathSync(mkdtempSync(join(tmpdir(), "zettel-arrangement-broken-")));
  mkdirSync(join(broken, "shelf.zettel", "txns"), { recursive: true });
  // Missing the format envelope's `v` field -- `@zettel/model`'s own `deserialize` throws on this.
  writeFileSync(join(broken, "shelf.zettel", "base.json"), "{}");

  const bare = realpathSync(mkdtempSync(join(tmpdir(), "zettel-arrangement-genuinely-bare-")));

  const { port, close } = await listen(
    () => ({ kind: "ok", roots: [broken, bare] }),
    { arrangement: arrangementOf },
  );
  const got = await (await fetch(`http://127.0.0.1:${port}/.shelf/arrangement`)).json();
  await close();

  assert.deepEqual(got.groups, []);
  assert.equal(got.unreadable.length, 1, "only the root with an existing, broken shelf record is reported");
  assert.equal(got.unreadable[0].root, broken);
  assert.match(got.unreadable[0].detail, /unsupported doc format version/,
    "the detail is the thrown error's own message, not a generic one");
});

// STARTED WITHOUT THE HOOK is a different fact from NOBODY HAS ARRANGED ANYTHING, and answering
// the second for the first would be substituting for absence.
test("a server started without an arrangement reader answers 503, not an empty arrangement", async () => {
  const { port, close } = await listen(() => ({ kind: "ok", roots: [ROOT] })); // no `arrangement` hook
  const response = await fetch(`http://127.0.0.1:${port}/.shelf/arrangement`);
  const body = await response.json();
  await close();

  assert.equal(response.status, 503);
  assert.match(body.error, /without one|no arrangement reader/i);
});

test("serving the arrangement mints no transaction", async () => {
  const dir = join(ROOT, "shelf.zettel", "txns");
  const before = readdirSync(dir).length;
  const { port, close } = await listen(() => ({ kind: "ok", roots: [ROOT] }), { arrangement: arrangementOf });
  await (await fetch(`http://127.0.0.1:${port}/.shelf/arrangement`)).json();
  await close();
  assert.equal(readdirSync(dir).length, before, "reading the shelf record must not write to it");
});
