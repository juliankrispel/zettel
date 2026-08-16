import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createButler } from "../../butler/src/server.ts";
import { runWatch } from "../src/watch/index.ts";
import { fetchRoster, routeWake } from "../src/watch/dispatch.ts";
import { docName } from "./stub-routes.ts";

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const until = async (condition: () => boolean | Promise<boolean>, ms = 3_000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await delay(20);
  }
  throw new Error("condition never became true");
};

test("awaited leave posts the explicit goodbye before closing presence", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zettel-watch-leave-"));
  mkdirSync(join(dir, "txns"));
  writeFileSync(join(dir, "base.json"), JSON.stringify({ version: 1, agent: "seed", name: "leave" }));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const order: string[] = [];
  let body = "";
  const server: Server = createServer((req, res) => {
    req.setEncoding("utf8");
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      assert.equal(req.url, "/seat/release");
      order.push("release");
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const watcher = runWatch(dir, "agent/leave", {
    butler: `http://127.0.0.1:${address.port}`,
    presenceOf: () => ({ stop: () => { order.push("presence-stop"); } }),
    rosterOf: async () => ({ reachable: true, seats: new Set(["agent/leave"]), failure: null }),
    log: () => {},
  });
  assert.equal(typeof watcher.leave, "function", "a host needs an awaited goodbye, not fire-and-forget stop");
  await watcher.leave!();
  assert.deepEqual(JSON.parse(body), { seat: "agent/leave" });
  assert.deepEqual(order, ["release", "presence-stop"]);
});

test("a real Butler forgets an explicitly leaving seat and the next wake takes the no-holder path", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zettel-watch-real-leave-"));
  mkdirSync(join(dir, "txns"));
  writeFileSync(join(dir, "base.json"), JSON.stringify({ markOps: [], runs: [], v: 1 }));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const server = createButler(dir, { eventSweepMs: 50 });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections?.();
    return new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${docName(dir)}`;
  const seat = "agent/dead-runtime";
  let ready = false;
  const watcher = runWatch(dir, seat, {
    butler: origin,
    onReady: () => { ready = true; },
    log: () => {},
  });

  await until(() => ready);
  await until(async () => (await fetchRoster(origin)).seats.has(seat));
  assert.equal(typeof watcher.leave, "function");
  await watcher.leave!();
  await until(async () => !(await fetchRoster(origin)).seats.has(seat));

  const roster = await fetchRoster(origin);
  assert.deepEqual([...roster.seats], [], "death is a goodbye, never a 120-second park");
  const route = routeWake(seat, roster, [{ file: "julian.1.json", from: "julian", seq: 1 }]);
  assert.equal(route.kind, "unheld");
  assert.match(route.line, /no holder for agent\/dead-runtime/);
});
