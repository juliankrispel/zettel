import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serveRoots } from "../src/serve.ts";

// STOPPING A SERVER WITHOUT SIGNALLING IT.
//
// The server is long-lived and usually detached, so a person has to be able to end it. Every other
// way of ending a process is a signal, and this codebase's standing rule is that nothing signals a
// pid it did not spawn -- the pid in a note may have been recycled hours ago. An HTTP stop keeps
// that at exactly one rule with zero exceptions: only a process that is really there answers, and
// what answers stops itself.
//
// Realpathed fixtures for the same reason `well-known.test.ts` realpaths: macOS `mkdtemp` hands
// back /var/... for /private/var/..., and `shelfFor` realpaths what it scans.

const bootRoot = (...names: readonly string[]): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "stop-route-")));
  for (const name of names) {
    const dir = join(root, `${name}.zettel`);
    mkdirSync(join(dir, "txns"), { recursive: true });
    writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  }
  return root;
};

interface Running {
  readonly base: string;
  readonly server: Server;
  readonly stop: () => Promise<void>;
}

const serving = async (root: string, opts: Parameters<typeof serveRoots>[1] = {}): Promise<Running> => {
  const server: Server = serveRoots(() => ({ kind: "ok", roots: [root] }), opts);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    server,
    // Idempotent: every test registers this in `t.after`, and the point of most of them is that
    // the server has ALREADY stopped by then.
    stop: async () => {
      if (!server.listening) return;
      const closed = new Promise<void>((r) => server.close(() => r()));
      server.closeAllConnections();
      await closed;
    },
  };
};

/** Wait for a condition, bounded. Returns whether it came true — the caller asserts, so a timeout
 *  fails at the assertion that names the property rather than as a bare timeout. */
const until = async (cond: () => boolean, ms = 2000): Promise<boolean> => {
  const deadline = Date.now() + ms;
  while (!cond() && Date.now() < deadline) await delay(10);
  return cond();
};

test("POST /.well-known/zettel/stop acknowledges IN FULL before anything closes, and hands the stop to its owner", async (t: TestContext) => {
  // RESPOND FIRST, CLOSE SECOND. The hook here does what `zettel serve`'s does — it drops the
  // sockets — so a server that called it before the acknowledgement had flushed would leave this
  // client holding a dead connection, unable to tell "it stopped" from "it crashed".
  const root = bootRoot("margin");
  let told = 0;
  const run = await serving(root, {
    epoch: "the-memory-under-test",
    onStopRequested: () => {
      told++;
      run.server.closeAllConnections();
      run.server.close();
    },
  });
  t.after(() => run.stop());

  const res = await fetch(`${run.base}/.well-known/zettel/stop`, { method: "POST" });
  assert.equal(res.status, 200, "a stop that succeeded must say so, not drop the socket");
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
  const body = (await res.json()) as { stopping?: unknown; pid?: unknown; epoch?: unknown };
  assert.equal(body.stopping, true, `the acknowledgement must say what it is doing, got ${JSON.stringify(body)}`);
  assert.equal(body.pid, process.pid, "and name the process that is going away");
  assert.equal(body.epoch, "the-memory-under-test", "and the memory it is taking with it");

  assert.equal(told, 1, "the owner must be told exactly once that it was asked to stop");
  assert.equal(
    await until(() => !run.server.listening), true,
    "and the server must really stop listening, not merely answer that it would",
  );
});

test("a GET of the stop route stops NOTHING, and the refusal names the method that does", async (t: TestContext) => {
  // A GET is what a browser prefetch, a link preview, a restored tab and a curl-to-see all send.
  // A server that stopped on one could be taken down by a mouse resting over a link.
  const root = bootRoot("margin");
  let told = 0;
  const run = await serving(root, { onStopRequested: () => { told++; } });
  t.after(() => run.stop());

  const res = await fetch(`${run.base}/.well-known/zettel/stop`);
  assert.equal(res.status, 405, "a GET must be refused, not obeyed");
  const body = (await res.json()) as { error?: string };
  assert.match(body.error ?? "", /POST/, `the refusal must name the method that works, got: ${body.error}`);
  assert.match(body.error ?? "", /nothing was stopped/, `and say what did NOT happen, got: ${body.error}`);

  assert.equal(told, 0, "a GET must never reach the owner's stop hook");
  assert.equal(run.server.listening, true, "and the server must still be listening");
  // Alive in the sense that matters: it still answers the question that identifies it.
  assert.equal((await fetch(`${run.base}/.well-known/zettel`)).status, 200, "a refused GET must leave a working server");
});

test("with no owner to tell, a stopped server closes ITSELF", async (t: TestContext) => {
  // The hook exists because `zettel serve` has a discovery note only it can release. A caller with
  // nowhere to write anything down still means "stop" when it says stop.
  const root = bootRoot("margin");
  const run = await serving(root);
  t.after(() => run.stop());

  const res = await fetch(`${run.base}/.well-known/zettel/stop`, { method: "POST" });
  assert.equal(res.status, 200, "the acknowledgement is the same either way");
  assert.equal(((await res.json()) as { stopping?: unknown }).stopping, true);
  assert.equal(
    await until(() => !run.server.listening), true,
    "a server with no owner to hand the stop to must close itself rather than answer and stay up",
  );
});
