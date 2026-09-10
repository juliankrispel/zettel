import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { recordDir, serveOne } from "./one-record.ts";

const start = async (t: TestContext) => {
  const dir = recordDir();
  writeFileSync(join(dir, "base.json"), '{"markOps":[],"runs":[],"v":1}');
  const { base, stop } = await serveOne(dir, { eventWatch: false });
  t.after(async () => { await stop(); rmSync(dir, { recursive: true, force: true }); });
  const post = (name: string) => fetch(`${base}/txn?name=${encodeURIComponent(name)}`, {
    method: "POST", body: '{"tv":0,"agent":"julian","seq":1,"ops":[]}',
  });
  return { dir, post };
};

test("a stale range is refused 412 without changing the transaction directory", async (t) => {
  const { dir, post } = await start(t);
  assert.equal((await post("julian.0-9.json")).status, 201);
  const before = readdirSync(join(dir, "txns"), { recursive: true });
  const stale = await post("julian.5-12.json");
  assert.equal(stale.status, 412);
  assert.deepEqual(await stale.json(), {
    error: "txn julian.5-12.json is stale: seat julian has already written through counter 9; this tab fell behind — reload to keep writing",
  });
  assert.deepEqual(readdirSync(join(dir, "txns"), { recursive: true }), before);
});

test("an offline tab's three queued files land in order, including hi+1", async (t) => {
  const { post } = await start(t);
  for (const name of ["julian.0-9.json", "julian.10-19.json", "julian.20.json"])
    assert.equal((await post(name)).status, 201, name);
});

test("a direct CLI file raises the watermark, including namespaced seats", async (t) => {
  const { dir, post } = await start(t);
  assert.equal((await post("agent/tab.0-9.json")).status, 201);
  mkdirSync(join(dir, "txns", "agent"), { recursive: true });
  writeFileSync(join(dir, "txns", "agent/tab.10-29.json"), '{}');
  assert.equal((await post("agent/tab.10-15.json")).status, 412);
  assert.equal((await post("agent/tab.30.json")).status, 201, "exactly hi+1");
  assert.equal((await post("julian.0.json")).status, 201, "different seat");
});

test("an exact filename retry is 409 even below a later high-water mark", async (t) => {
  const { post } = await start(t);
  assert.equal((await post("julian.0-9.json")).status, 201);
  assert.equal((await post("julian.10-19.json")).status, 201);
  assert.equal((await post("julian.0-9.json")).status, 409);
});

test("two concurrent overlapping POSTs cannot both land", async (t) => {
  const { post } = await start(t);
  const responses = await Promise.all([post("julian.0-9.json"), post("julian.0-12.json")]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [201, 412]);
});
