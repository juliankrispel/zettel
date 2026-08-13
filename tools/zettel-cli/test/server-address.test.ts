import { test } from "node:test";
import assert from "node:assert/strict";
import { originOf, resolveServer, serverBaseFor } from "../src/server-address.ts";

// --server NAMES A SERVER; the document comes from the <dir> the verb already has.

test("the flag wins, and the document name is derived from the dir", () => {
  const base = serverBaseFor("http://127.0.0.1:5555", "/tmp/notes/margin.zettel", {});
  assert.equal(base, "http://127.0.0.1:5555/margin");
});

test("ZETTEL_SERVER is used when no flag is given", () => {
  const found = resolveServer(null, { ZETTEL_SERVER: "http://127.0.0.1:6666" });
  assert.equal(found?.origin, "http://127.0.0.1:6666");
  assert.equal(found?.source, "env");
  assert.equal(found?.baseFor("/tmp/x/roadmap.zettel"), "http://127.0.0.1:6666/roadmap");
});

test("the flag outranks the environment", () => {
  const found = resolveServer("http://127.0.0.1:1111", { ZETTEL_SERVER: "http://127.0.0.1:2222" });
  assert.equal(found?.origin, "http://127.0.0.1:1111");
  assert.equal(found?.source, "flag");
});

test("no flag and no environment is ABSENCE, not an error", () => {
  // Absence is the ordinary case and falls through to the next step of the chain (the discovery
  // file, then starting one). It must not throw, or every verb would need a try/catch to ask
  // "was a server named at all".
  assert.equal(resolveServer(null, {}), null);
  assert.equal(serverBaseFor(null, "/tmp/x/margin.zettel", {}), null);
});

test("an empty or whitespace flag is absence, not a malformed URL", () => {
  assert.equal(resolveServer("", { }), null);
  assert.equal(resolveServer("   ", { }), null);
  assert.equal(resolveServer(null, { ZETTEL_SERVER: "  " }), null);
});

// --- the two refusals the chain turns on -----------------------------------------------------

test("an origin that also names a document REFUSES, and is never trimmed to fit", () => {
  // Trimming would accept `--server .../thesis` while watching `margin.zettel` and then talk
  // about the wrong document while reporting success. One place must have one address.
  assert.throws(
    () => originOf("http://127.0.0.1:4321/thesis", "flag"),
    (e: Error) => {
      assert.match(e.message, /names a document as well as a server/);
      assert.match(e.message, /"http:\/\/127\.0\.0\.1:4321"/, "the refusal names the origin to use instead");
      return true;
    },
  );
});

test("a query or fragment on the origin is refused too", () => {
  // The same defect wearing the shape that has already shipped here once: a query tacked onto a
  // base lands BEFORE the path when the two are joined by string concatenation.
  assert.throws(() => originOf("http://127.0.0.1:4321?probe", "flag"), /query or fragment/);
  assert.throws(() => originOf("http://127.0.0.1:4321#x", "flag"), /query or fragment/);
});

test("a bare origin, with or without a trailing slash, is accepted", () => {
  assert.equal(originOf("http://127.0.0.1:4321", "flag"), "http://127.0.0.1:4321");
  assert.equal(originOf("http://127.0.0.1:4321/", "flag"), "http://127.0.0.1:4321");
});

test("a value that is not a URL refuses, naming the flag it came from", () => {
  assert.throws(() => originOf("127.0.0.1:4321", "flag"), /--server .* is not a URL/);
  assert.throws(() => originOf("nonsense", "env"), /ZETTEL_SERVER .* is not a URL/);
});

test("a NAMED but unusable step refuses instead of falling through to the next", () => {
  // The whole point of the chain: absence falls through, presence does not. A typo'd --server
  // must never quietly leave the caller talking to a different server than the one they named.
  assert.throws(() => resolveServer("http://127.0.0.1:4321/margin", {}), /names a document/);
  // ...and it does NOT silently use the environment's perfectly good value instead.
  assert.throws(
    () => resolveServer("not-a-url", { ZETTEL_SERVER: "http://127.0.0.1:9999" }),
    /is not a URL/,
  );
});
