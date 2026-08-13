import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createButler } from "../../butler/src/server.ts";
import { runWatch, type Watcher } from "../src/watch/index.ts";
import { docName } from "./stub-routes.ts";

const SELF = "cc/restart-probe";

const mention = (agent: string, seats: string[], counter = 800): string =>
  JSON.stringify({
    tv: 0,
    agent,
    range: "0",
    seq: 1,
    meta: { agent, origin: "reply", time: 0 },
    ops: [
      {
        insert: {
          content: seats.map((seat, i) => ({
            id: { agent, counter: counter + i },
            kind: "inline-object",
            objectType: "mention",
            props: { seat },
          })),
        },
      },
    ],
  });

const until = async (cond: () => boolean | Promise<boolean>, ms = 8000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail("condition not met in time");
};

const listen = (dir: string, port: number): Promise<{ server: Server; port: number }> =>
  new Promise((resolve) => {
    const server = createButler(dir, { eventSweepMs: 50 });
    server.listen(port, "127.0.0.1", () => resolve({ server, port: (server.address() as AddressInfo).port }));
  });

const closeServer = async (server: Server): Promise<void> => {
  server.closeAllConnections?.();
  await new Promise<void>((resolve, reject) => {
    server.close((err) => err ? reject(err) : resolve());
  });
};

const postTxn = async (base: string, name: string, body: string): Promise<void> => {
  const res = await fetch(`${base}/txn?name=${encodeURIComponent(name)}`, { method: "POST", body });
  assert.equal(res.status, 201, `POST /txn ${name} failed: ${await res.text()}`);
};

const rosterHas = async (base: string, seat: string): Promise<boolean> => {
  try {
    const res = await fetch(`${base}/roster`);
    if (!res.ok) return false;
    const roster = await res.json() as { agent?: unknown }[];
    return roster.some((s) => s.agent === seat);
  } catch {
    return false;
  }
};

test("watch survives butler reconnect and restart: archive stays quiet, fresh mention wakes once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "watch-restart-"));
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), '{"markOps":[],"runs":[],"v":1}');

  const first = await listen(dir, 0);
  // THE NAME RIDES IN THE BASE, exactly as `zettel edit` builds it: butler serves every route
  // under the document's name now, so a base without one reaches nothing. `postTxn`, `rosterHas`
  // and `runWatch` all append to this string and need no knowledge of the change.
  const butlerUrl = `http://127.0.0.1:${first.port}/${docName(dir)}`;
  const wakes: string[] = [];
  const lines: string[] = [];
  let watcher: Watcher | null = null;
  let second: { server: Server; port: number } | null = null;
  try {
    await postTxn(butlerUrl, "julian.100-100.json", mention("julian", [SELF]));

    watcher = runWatch(dir, SELF, {
      butler: butlerUrl,
      debounceMs: 10,
      log: (line) => lines.push(line),
      onNext: (wake) => wakes.push(wake.file),
    });
    await until(() => rosterHas(butlerUrl, SELF));

    first.server.closeAllConnections?.();
    await new Promise((r) => setTimeout(r, 1500));
    assert.deepEqual(wakes, [], "a retained archive mention must not burn --next after reconnect");
    assert.deepEqual(
      lines.filter((l) => l.includes("stale mention replay for julian.100-100.json")),
      [],
      "hello baselining should avoid asking the same butler to replay the startup archive",
    );

    await closeServer(first.server);
    second = await listen(dir, first.port);
    await until(() => rosterHas(butlerUrl, SELF));

    await postTxn(butlerUrl, "julian.200-200.json", mention("julian", [SELF], 900));
    await until(() => wakes.length >= 1);
    assert.deepEqual(wakes, ["julian.200-200.json"]);
  } finally {
    watcher?.stop();
    if (second !== null) await closeServer(second.server);
    rmSync(dir, { recursive: true, force: true });
  }
});
