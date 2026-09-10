import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { recordDir, serveOne } from "./one-record.ts";

const start = async (t: TestContext) => {
  const dir = recordDir();
  writeFileSync(join(dir, "base.json"), '{"markOps":[],"runs":[],"v":1}');
  const { base, stop } = await serveOne(dir, { eventWatch: false });
  const controllers: AbortController[] = [];
  t.after(async () => {
    controllers.forEach((c) => c.abort());
    await stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const open = async (params: Record<string, string>) => {
    const ctrl = new AbortController();
    controllers.push(ctrl);
    const response = await fetch(`${base}/events?${new URLSearchParams(params)}`, { signal: ctrl.signal });
    const frames: string[] = [];
    const reader = response.body!.getReader();
    void (async () => {
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split("\n\n");
          buffer = parts.pop()!;
          frames.push(...parts);
        }
      } catch { /* test closed the connection */ }
    })();
    return { status: response.status, frames, close: () => ctrl.abort() };
  };
  const roster = async () => await (await fetch(`${base}/roster`)).json();
  return { base, open, roster };
};

for (const [first, second, status] of [
  [false, false, 423], [false, true, 423], [true, false, 423], [true, true, 200],
] as const) {
  test(`shared claims: first=${first}, second=${second} answers ${status}`, async (t) => {
    const { open, roster } = await start(t);
    const claim = (shared: boolean) => ({ as: "julian", ...(shared ? { shared: "1" } : {}) });
    assert.equal((await open(claim(first))).status, 200);
    assert.equal((await open(claim(second))).status, status);
    assert.deepEqual((await roster()).map((s: { agent: string }) => s.agent), ["julian"]);
  });
}

test("both tabs hear wakes; closing one preserves presence and the surviving selection", async (t) => {
  const { base, open, roster } = await start(t);
  const first = await open({ as: "julian", shared: "1", grace: "80" });
  const second = await open({ as: "julian", shared: "1", grace: "80" });
  assert.equal(second.status, 200);
  const before = await roster();
  await fetch(`${base}/selection`, { method: "POST", body: JSON.stringify({
    seat: "julian", from: { ref: "doc-start", bias: "before" }, to: { ref: "doc-start", bias: "before" },
  }) });
  await fetch(`${base}/txn?name=peer.0.json`, { method: "POST", body: JSON.stringify({
    tv: 0, agent: "peer", seq: 1,
    ops: [{ insert: { content: [{ kind: "inline-object", objectType: "mention", props: { seat: "julian" } }] } }],
  }) });
  for (let i = 0; i < 50 && ![first, second].every((tab) => tab.frames.some((f) => f.includes('"event":"mention"'))); i++) await delay(10);
  for (const tab of [first, second]) {
    assert.ok(tab.frames.some((f) => f.includes('"event":"mention"')));
    assert.ok(tab.frames.some((f) => f.startsWith("event: selection") && f.includes('"seat":"julian"')));
  }
  const presenceCount = second.frames.filter((f) => f.startsWith("event: presence")).length;
  first.close();
  await delay(160); // longer than the departing tab's grace
  assert.deepEqual(await roster(), before, "the surviving connection keeps the original age");
  assert.equal(second.frames.filter((f) => f.startsWith("event: presence")).length, presenceCount);
  assert.ok(second.frames.filter((f) => f.startsWith("event: selection")).at(-1)!.includes('"seat":"julian"'));
  second.close();
  await delay(20);
  assert.deepEqual(await roster(), before, "only the last close parks");
  await delay(160);
  assert.deepEqual(await roster(), []);
});
