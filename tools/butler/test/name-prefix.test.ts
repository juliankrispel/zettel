import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createButler } from "../src/server.ts";

// EVERY ROUTE LIVES UNDER THE DOCUMENT'S NAME.
//
// One server will serve many records, so the name is the only thing in a request that says WHICH
// record is meant. A router that ignored it would answer every caller with whichever document it
// happened to hold -- handing over another record's bytes while reporting 200.

const bootDoc = (basename = "margin"): string => {
  const home = mkdtempSync(join(tmpdir(), "name-prefix-"));
  const dir = join(home, `${basename}.zettel`);
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  return dir;
};

const serving = async (dir: string, name?: string): Promise<{ base: string; stop: () => Promise<void> }> => {
  const server = createButler(dir, name === undefined ? {} : { name });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    stop: () => new Promise<void>((r) => server.close(() => r())),
  };
};

test("a document is served under its name, and the bare route is gone", async () => {
  const { base, stop } = await serving(bootDoc("margin"));
  try {
    assert.equal((await fetch(`${base}/margin/doc`)).status, 200, "the named route serves the record");
    // Not merely "different" -- the unnamed route must not answer at all. A server that still
    // answered /doc would let every client keep working while asking for no document in
    // particular, which is exactly the state this change exists to end.
    assert.equal((await fetch(`${base}/doc`)).status, 404, "the bare route must be gone, not aliased");
  } finally { await stop(); }
});

test("a request for another document's name is refused, not served this one", async () => {
  const { base, stop } = await serving(bootDoc("margin"));
  try {
    const wrong = await fetch(`${base}/roadmap/doc`);
    assert.equal(wrong.status, 404);
    const body = (await wrong.json()) as { error?: string };
    // The refusal names what this server does serve, so a caller who guessed wrong learns the
    // right name instead of just being told no.
    assert.match(body.error ?? "", /"margin"/, "the refusal names the document actually served");
    assert.match(body.error ?? "", /"\/roadmap\/doc"/, "and names what was asked for");
  } finally { await stop(); }
});

test("the name is derived from the record, not from the directory it sits in", async () => {
  // `shelf.ts`'s rule: the last segment with `.zettel` stripped. Same module the CLI resolves
  // names through, so the two cannot drift.
  const { base, stop } = await serving(bootDoc("newsprint-lifetime"));
  try {
    assert.equal((await fetch(`${base}/newsprint-lifetime/doc`)).status, 200);
  } finally { await stop(); }
});

test("a multi-segment name is matched whole, not split on the first separator", async () => {
  // A name grows a segment when two documents collide (`docs/margin`). Splitting the path on "/"
  // and taking one segment would make every such document unreachable.
  const { base, stop } = await serving(bootDoc("margin"), "docs/margin");
  try {
    assert.equal((await fetch(`${base}/docs/margin/doc`)).status, 200, "the whole name is the prefix");
    assert.equal((await fetch(`${base}/margin/doc`)).status, 404, "half a name is not the name");
    assert.equal((await fetch(`${base}/docs/doc`)).status, 404);
  } finally { await stop(); }
});

test("a name-shaped prefix that only shares a leading substring is refused", async () => {
  // `/margin-notes/doc` starts with `/margin` as a STRING. Only a separator makes it a segment
  // boundary, and matching on the raw prefix would serve `margin` to a caller asking for
  // `margin-notes`.
  const { base, stop } = await serving(bootDoc("margin"));
  try {
    const wrong = await fetch(`${base}/margin-notes/doc`);
    assert.equal(wrong.status, 404);
    // 404 ALONE PROVES NOTHING HERE, and asserting only the status let a real defect through:
    // a router matching the raw prefix turns this into path "-notes/doc", which 404s as an
    // unknown ROUTE. Same status, different reason, and the wrong one means `/margin-notes/...`
    // was accepted as `margin`'s traffic. The body is what separates "not this document" from
    // "no such route", so the body is what this asserts.
    const body = (await wrong.json()) as { error?: string };
    assert.match(body.error ?? "", /this server serves "margin"/,
      "a name that merely shares a leading substring must be refused BY NAME, not by route");
  } finally { await stop(); }
});

test("the routes under a name are the same routes as before", async () => {
  const { base, stop } = await serving(bootDoc("margin"));
  try {
    assert.equal((await fetch(`${base}/margin/txns`)).status, 200);
    assert.equal((await fetch(`${base}/margin/roster`)).status, 200);
    // Unknown sub-routes still 404 -- a known name does not make everything under it valid.
    assert.equal((await fetch(`${base}/margin/nope`)).status, 404);
  } finally { await stop(); }
});
