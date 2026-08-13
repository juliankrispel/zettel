import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createButler } from "../src/server.ts";
import { isMintableTxnName } from "../../collab-proto/src/seat-grammar.ts";

// THE BUTLER DERIVES THE GRAMMAR, IT DOES NOT RESTATE IT.
//
// Two grammars drift into exactly the contradiction one grammar exists to resolve, and this
// file's subject is that the drift is now structurally impossible: the POST path calls the
// shared `isMintableTxnName`, and the SERVING path calls nothing at all.

let docDir: string;
let server: Server;
let base: string;

const BASE_JSON = '{"markOps":[],"runs":[],"v":1}';
const txnBytes = (n: number) => `{"markOps":[],"ops":[${n}]}`;

beforeEach(() => {
  docDir = mkdtempSync(join(tmpdir(), "butler-grammar-"));
});

const start = async (files: Record<string, string> = {}): Promise<void> => {
  writeFileSync(join(docDir, "base.json"), BASE_JSON);
  const txns = join(docDir, "txns");
  mkdirSync(txns, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const target = join(txns, name);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, content);
  }
  server = createButler(docDir);
  const port = await new Promise<number>((res) => server.listen(0, () => res((server.address() as AddressInfo).port)));
  // Origin PLUS the document's name -- shelf.ts's rule (last segment, `.zettel` stripped).
  base = `http://127.0.0.1:${port}/${basename(docDir, ".zettel")}`;
};

const post = (name: string, body: string): Promise<Response> =>
  fetch(`${base}/txn?name=${encodeURIComponent(name)}`, { method: "POST", body });

// THE ORIGINAL DEFECT, at the layer that produced the 400. `zettel edit` put this seat in the
// surface URL, the browser POSTed this exact name, and the record server refused it — while
// the editor kept accepting keystrokes.
test("POST refuses the spaced seat that discarded every keystroke", async (t) => {
  t.after(() => server.close());
  await start();
  const res = await post("Julian Krispel.0-17.json", txnBytes(1));
  assert.equal(res.status, 400);
  assert.equal(existsSync(join(docDir, "txns", "Julian Krispel.0-17.json")), false);
});

// The old pattern was WIDER than anything the CLI could mint: uppercase, underscores, and
// unbounded `/`-nesting all passed. "The butler accepts it" therefore told you nothing about
// whether the record could hold it.
test("POST refuses the shapes the old, wider pattern let through", async (t) => {
  t.after(() => server.close());
  await start();
  for (const name of ["JULIAN.0.json", "jul_ian.0.json", "a/b/c.0.json", "-lead.0.json", "trail-.0.json"]) {
    const res = await post(name, txnBytes(1));
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(name)}`);
  }
});

// READ-TIME TOLERANCE. The grammar binds minting only; we do not invalidate history. A record
// that already contains a seat outside the grammar must still be served, in full, forever.
test("GET /doc and GET /txns serve a legacy seat the POST path would now refuse", async (t) => {
  t.after(() => server.close());
  const legacy = "Legacy_Agent/Session_1.0-4.json";
  assert.equal(isMintableTxnName(legacy), false, "fixture must be a name minting now refuses");
  await start({ [legacy]: txnBytes(42) });

  const doc = (await (await fetch(`${base}/doc`)).json()) as { txns: { name: string; content: unknown }[] };
  assert.deepEqual(doc.txns.map((t2) => t2.name), [legacy], "serving must not narrow with minting");
  assert.equal(JSON.stringify(doc.txns[0]!.content), txnBytes(42));

  const txns = (await (await fetch(`${base}/txns`)).json()) as { txns: { name: string }[] };
  assert.deepEqual(txns.txns.map((t2) => t2.name), [legacy]);

  // ...and the bytes on disk were never touched by any of it.
  assert.equal(readFileSync(join(docDir, "txns", legacy), "utf8"), txnBytes(42));
});

// THE DRIFT GATE. Not "the two rules currently agree" — they cannot disagree, because there is
// only one. This reads the source and asserts the butler holds no seat-shaped regex of its own.
test("the butler holds no second seat grammar", () => {
  const src = readFileSync(join(import.meta.dirname, "../src/server.ts"), "utf8");
  assert.match(src, /from "\.\.\/\.\.\/collab-proto\/src\/seat-grammar\.ts"/,
    "the butler must import the one grammar");
  // Any character class admitting letters or digits inside a regex literal here would be a
  // second opinion about what a seat may contain.
  const regexLiterals = src.match(/\/\^[^\n]*\$\//g) ?? [];
  for (const lit of regexLiterals) {
    assert.ok(!/\[[^\]]*a-z[^\]]*\]/i.test(lit),
      `${lit} restates the seat alphabet; derive it from seat-grammar.ts instead`);
  }
});

// And the butler still declares no npm dependencies: the shared grammar is a source file with
// no imports of its own, so importing it adds a file, not a graph. (The CLI's esbuild build
// inlines it into dist/butler.js, so the tarball gains nothing either.)
test("importing the grammar cost the butler no dependency", () => {
  const pkg = JSON.parse(readFileSync(join(import.meta.dirname, "../package.json"), "utf8")) as Record<string, unknown>;
  assert.equal(pkg["dependencies"], undefined);
  const grammar = readFileSync(join(import.meta.dirname, "../../collab-proto/src/seat-grammar.ts"), "utf8");
  assert.equal(/^\s*import\s/m.test(grammar), false, "seat-grammar.ts must stay import-free");
});
