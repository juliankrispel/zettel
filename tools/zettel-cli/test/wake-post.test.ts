import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { postWake } from "../src/wake-post.ts";

const wake = { recordId: "rid", record: "margin", seat: "cc/foo", file: "nik/x.1-1.json", seq: 5 };

test("postWake: POSTs the wake as JSON to the url", async () => {
  const bodies: string[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { bodies.push(b); res.end("ok"); });
  });
  await new Promise<void>((r) => server.listen(0, r));
  const { port } = server.address() as AddressInfo;
  await postWake(`http://127.0.0.1:${port}/wake`, wake);
  assert.deepEqual(JSON.parse(bodies[0]!), wake);
  await new Promise<void>((r) => server.close(() => r()));
});

test("postWake: a refused connection resolves without throwing", async () => {
  const logs: string[] = [];
  // Port 1 is not listening; the POST must fail internally and still resolve.
  await postWake("http://127.0.0.1:1/wake", wake, { timeoutMs: 200, log: (l) => logs.push(l) });
  assert.ok(logs.some((l) => /wake/i.test(l)));   // failure was logged, not raised
});
