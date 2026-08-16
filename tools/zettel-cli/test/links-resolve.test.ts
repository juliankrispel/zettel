import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { serveRoots } from "../../butler/src/serve.ts";
import { shelfFor } from "../src/shelf.ts";
import { outcomeFor } from "../src/links.ts";
import { digestOf } from "./txn-digest.ts";

// REALPATH THE FIXTURE ROOT. mkdtemp says /var, the shelf says /private/var, and a comparison
// of the two fails on the shelf being right. Every server fixture in this package does this —
// see handshake.test.ts, which says the same thing in the same words.
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "zettel-links-resolve-")));

/**
 * A record, made by writing the two things `scan()` looks for.
 *
 * No CLI spawn: `execFileSync` would park the event loop that hosts the in-process server, and
 * the symptom of that is a clean timeout that looks like a server bug. Nothing here needs the
 * CLI's birth logic — `scan()` finds a directory named `*.zettel` holding a `base.json`.
 *
 * `base.json` is a real (empty) `serialize(doc())`, not a bare placeholder object: the backlinks
 * route sweeps EVERY record on the shelf, including these, so every fixture in this file must be
 * something `diskIo.loadDoc` can actually parse — `deserialize` throws on anything missing the
 * format envelope's `v` field, which a hand-rolled `{blocks: []}` never had.
 */
const record = (path: string): string => {
  mkdirSync(join(path, "txns"), { recursive: true });
  writeFileSync(join(path, "base.json"), serialize(doc()));
  return path;
};

/** A record whose body cites `target` by name, for the backlinks route below. */
const recordCiting = (path: string, target: string): string => {
  mkdirSync(join(path, "txns"), { recursive: true });
  writeFileSync(join(path, "base.json"), serialize(
    doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), `cites [[${target}]] here`)),
  ));
  return path;
};

/**
 * `serveRoots` returns a listenable server directly — no wrapper, no `handle` plumbing.
 *
 * The roots arrive as a READER rather than a list (see live-roots): the server re-reads them on
 * every consultation so `roots add` takes effect without a restart. This fixture's roots never
 * change, so the reader is a constant — the same shape every other server fixture in this
 * package uses.
 */
const listen = async (roots: string[]) => {
  const server = serveRoots(() => ({ kind: "ok", roots }));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
};

test("GATE 1: every name that routes also links, and to the same record", async () => {
  record(join(ROOT, "alpha.zettel"));
  record(join(ROOT, "beta.zettel"));

  const shelf = shelfFor([ROOT]);
  const server = await listen([ROOT]);
  try {
    for (const shelved of shelf.docs) {
      // `/doc` rather than the bare `/<name>/`: `serveRoots` here carries no `staticDir` (this
      // fixture never boots the editor chrome), so a resolved name with nothing past it also
      // 404s — the record has no route AT "/" of its own, only a page would answer there. `/doc`
      // is a route every record answers unconditionally, so its status genuinely distinguishes
      // "this name is on the shelf" from "no document by that name", which a bare `/<name>/`
      // cannot without static assets in play.
      const routed = await fetch(`${server.origin}/${shelved.name}/doc`, { redirect: "manual" });
      assert.ok(routed.status !== 404, `${shelved.name} routes`);

      const linked = outcomeFor(shelf, shelved.name);
      assert.equal(linked.kind, "resolved", `${shelved.name} links`);
      assert.equal(linked.kind === "resolved" ? linked.doc.path : null, shelved.path,
        `${shelved.name} links to the SAME record it routes to`);
    }
  } finally { await server.close(); }
});

test("GATE 1: the lengthening case — a colliding root makes both names grow, in both readings", async () => {
  // Two records that both want the bare name `margin`. The shelf lengthens each to `<parent>/margin`.
  const left = join(ROOT, "left"); const right = join(ROOT, "right");
  record(join(left, "margin.zettel"));
  record(join(right, "margin.zettel"));

  const shelf = shelfFor([left, right]);
  const names = shelf.docs.map((d) => d.name).sort();
  assert.deepEqual(names, ["left/margin", "right/margin"], "the collision lengthened both names");

  const server = await listen([left, right]);
  try {
    // The LENGTHENED names route and link. (`/doc`, not bare `/<name>/` — see the comment in the
    // first gate: no `staticDir` here, so a resolved name with nothing past it also 404s.)
    for (const shelved of shelf.docs) {
      assert.ok((await fetch(`${server.origin}/${shelved.name}/doc`, { redirect: "manual" })).status !== 404);
      assert.equal(outcomeFor(shelf, shelved.name).kind, "resolved");
    }
    // And the bare name refuses in BOTH readings — 409 on the route, ambiguous on the link. The
    // ambiguous branch fires before the router even looks at what follows the name, so the bare
    // slash form is fine here (unlike the "one" case above, this status does not depend on
    // whether anything answers at "/").
    assert.equal((await fetch(`${server.origin}/margin/`, { redirect: "manual" })).status, 409);
    const bare = outcomeFor(shelf, "margin");
    assert.equal(bare.kind, "ambiguous");
    assert.equal(bare.kind === "ambiguous" ? bare.candidates.length : 0, 2);
  } finally { await server.close(); }
});

test("a name no record answers to is dangling, and names nothing", () => {
  const shelf = shelfFor([ROOT]);
  assert.deepEqual(outcomeFor(shelf, "no-such-record"), { kind: "dangling" });
});

// ---- Task 6: GET /<name>/backlinks -------------------------------------------------------

// Directly under ROOT, so they resolve to the plain names "target" and "source" — nothing else
// on this shelf answers to either.
record(join(ROOT, "target.zettel"));
recordCiting(join(ROOT, "source.zettel"), "target");

/**
 * Every record currently on the shelf, digested and joined. The backlinks route sweeps the
 * WHOLE shelf (that is what makes "what links here" possible at all), so "reading never writes"
 * has to mean every record stays byte-identical — not just the two named in the URL.
 */
const digestAll = (): string => shelfFor([ROOT]).docs.map((d) => digestOf(d.path)).join("|");

test("GET /<name>/backlinks lists the records that cite this one", async () => {
  const server = await listen([ROOT]);
  try {
    const res = await fetch(`${server.origin}/target/backlinks`);
    assert.equal(res.status, 200);
    const body = await res.json() as { backlinks: { record: string; snippet: string }[] };
    assert.equal(body.backlinks.length, 1);
    assert.equal(body.backlinks[0]!.record, "source");
    assert.ok(body.backlinks[0]!.snippet.includes("[[target]]"));
  } finally { await server.close(); }
});

test("the backlinks route does not write", async () => {
  const before = digestAll();
  const server = await listen([ROOT]);
  try { await fetch(`${server.origin}/target/backlinks`); } finally { await server.close(); }
  assert.equal(digestAll(), before, "serving backlinks wrote to a record");
});
