import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createNewsprintServer } from "../src/newsprint-server.ts";

const fixture = () => {
  const d = `/tmp/zettel-np-test-${Math.random().toString(36).slice(2)}`;
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "index.html"), "<h1>newsprint</h1>");
  writeFileSync(join(d, "bundle.js"), "export const x = 1;");
  writeFileSync(join(d, "newsprint.css"), "body { color: red }");
  return d;
};

const listen = async (dir: string, assetDir?: string) => {
  const server = createNewsprintServer(dir, assetDir);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return { server, base: `http://127.0.0.1:${port}` };
};

test("/ serves index.html as text/html", async () => {
  const d = fixture();
  const { server, base } = await listen(d);
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/html/);
  assert.match(await res.text(), /newsprint/);
  server.close(); rmSync(d, { recursive: true, force: true });
});

test("bundle.js and the stylesheet get correct content types", async () => {
  const d = fixture();
  const { server, base } = await listen(d);
  const js = await fetch(`${base}/bundle.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type") ?? "", /javascript/);
  const css = await fetch(`${base}/newsprint.css`);
  assert.match(css.headers.get("content-type") ?? "", /text\/css/);
  server.close(); rmSync(d, { recursive: true, force: true });
});

test("an unknown path 404s rather than throwing", async () => {
  const d = fixture();
  const { server, base } = await listen(d);
  assert.equal((await fetch(`${base}/nope.js`)).status, 404);
  server.close(); rmSync(d, { recursive: true, force: true });
});

test("serves record images only from the configured asset directory", async () => {
  const d = fixture();
  const assets = join(d, "record-assets");
  mkdirSync(assets);
  writeFileSync(join(assets, "diagram.png"), "image-bytes");
  const { server, base } = await listen(d, assets);
  try {
    const image = await fetch(`${base}/assets/diagram.png`);
    assert.equal(image.status, 200);
    assert.match(image.headers.get("content-type") ?? "", /image\/png/);
    assert.equal(await image.text(), "image-bytes");
    assert.notEqual((await fetch(`${base}/assets/..%2Findex.html`)).status, 200);
  } finally {
    server.close(); rmSync(d, { recursive: true, force: true });
  }
});

// The static server must never hand out files outside its own directory.
//
// A literal ".." in the request line is NOT a live vector here: WHATWG `URL` collapses
// dot-segments in `.pathname` before the handler ever sees them -- true for fetch() clients
// (undici normalizes client-side) and for raw sockets alike (Node's own URL parsing
// normalizes server-side too), verified directly against this server. So "/../secret.txt"
// arrives already flattened to "/secret.txt" and can never reach `join()` with a real ".." in
// it -- guard or no guard.
//
// The genuine vector is an ENCODED separator. URL normalization only collapses dot-segments
// that are already real "/"-delimited path segments; it does not decode "%2F" first, so
// "/..%2Fsecret.txt" survives `.pathname` untouched. The handler's `decodeURIComponent()`
// then runs AFTER that normalization pass and turns "%2F" into "/", producing a REAL ".."
// that reaches `join()` for the first time -- exactly the case the containment guard exists
// to catch.
test("path traversal via an encoded separator cannot escape the static dir", async () => {
  const d = fixture();
  const secretName = `secret-${d.split("-").pop()}.txt`;
  // The secret lives OUTSIDE d (one directory up), so a successful escape is observable: it
  // would come back as a 200 carrying this exact body.
  const secretPath = join(d, "..", secretName);
  writeFileSync(secretPath, "leaked");

  // Prove the fixture before the property. Run the SAME parse-then-decode expression the
  // handler uses (`decodeURIComponent(new URL(req.url, "http://x").pathname)`, from
  // src/newsprint-server.ts) against the crafted request path, and confirm it actually
  // yields a real ".." segment. If this assertion ever failed, the property test below could
  // pass for the wrong reason -- the request mangled into 404-worthy nonsense rather than
  // stopped by the guard -- and the test would be vacuous again.
  const requestPath = `/..%2F${secretName}`;
  const decoded = decodeURIComponent(new URL(requestPath, "http://x").pathname);
  assert.equal(
    decoded,
    `/../${secretName}`,
    "the crafted request must decode to a real .. after URL parsing, or this isn't testing the guard",
  );

  const { server, base } = await listen(d);
  try {
    const res = await fetch(`${base}${requestPath}`);
    assert.notEqual(res.status, 200, "the guard should reject the escape rather than serve the secret");
  } finally {
    server.close();
    rmSync(d, { recursive: true, force: true });
    rmSync(secretPath, { force: true });
  }
});
