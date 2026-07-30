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

const listen = async (dir: string) => {
  const server = createNewsprintServer(dir);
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

// The static server must never hand out files outside its own directory. A request for
// ../../../etc/passwd is the classic probe, and `join()` alone happily resolves it.
test("path traversal cannot escape the static dir", async () => {
  const d = fixture();
  writeFileSync(join(d, "..", `secret-${d.split("-").pop()}.txt`), "should not be served");
  const { server, base } = await listen(d);
  const res = await fetch(`${base}/../secret-${d.split("-").pop()}.txt`);
  assert.notEqual(res.status, 200);
  server.close(); rmSync(d, { recursive: true, force: true });
});
