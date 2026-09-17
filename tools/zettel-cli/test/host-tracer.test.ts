import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, loadDoc, docDigest } from "@zettel/collaboration";
import { cmdServe } from "../src/serve-verb.ts";
import { addRoot } from "../src/roots.ts";
import { readDir } from "../src/doc-io.ts";
import { defaultKeysRoot } from "../src/keystore.ts";

// THE TRACER (spec §1): the host starts; a record is born app-held through MCP; it is edited
// through MCP; the record surface rings the SSE doorbell; it exports byte-faithfully. This test
// is the slice's definition of done.

// Kasten Ruling 1: cmdServe now resolves a default keystore whenever a caller injects none
// (signed-by-default), and that default is the developer's real ~/.local/share/zettel/keys.
// This test births a record and writes to it through cmdServe, so it pins its own `keysRoot`
// below AND proves the pin held: the real default is byte-for-byte what it was before this file
// ran a single test.
const REAL_KEYS_ROOT = defaultKeysRoot(process.env);
const realKeysSnapshot = (): readonly string[] | null =>
  existsSync(REAL_KEYS_ROOT) ? [...readdirSync(REAL_KEYS_ROOT)].sort() : null;
const beforeSuite = realKeysSnapshot();
after(() => {
  assert.deepEqual(
    realKeysSnapshot(), beforeSuite,
    "this suite must never create or grow the developer's real ~/.local/share/zettel/keys",
  );
});

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));
const MCP = "/.well-known/zettel/mcp";

let nextId = 0;
const call = async (origin: string, method: string, params: unknown): Promise<Record<string, unknown>> => {
  const res = await fetch(`${origin}${MCP}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++nextId, method, params }),
  });
  const parsed = (await res.json()) as { result?: Record<string, unknown>; error?: { message: string } };
  assert.equal(parsed.error, undefined, `MCP error from ${method}: ${parsed.error?.message}`);
  return parsed.result!;
};
const tool = async (origin: string, name: string, args: Record<string, unknown>): Promise<string> => {
  const r = await call(origin, "tools/call", { name, arguments: args });
  const content = (r["content"] as { text: string }[])[0]!.text;
  assert.equal(r["isError"], false, `${name} refused: ${content}`);
  return content;
};

test("the tracer: born app-held over MCP, edited over MCP, doorbell rings, exports byte-faithfully", { timeout: 120_000 }, async () => {
  const base = tmp("tracer-");
  const configDir = join(base, "config");
  const stateDir = join(base, "state");
  const staticDir = join(base, "static");
  mkdirSync(join(staticDir, ".shell"), { recursive: true });
  writeFileSync(join(staticDir, ".shell", "index.html"), "<!doctype html><title>newsprint</title>");
  const root = join(base, "root");
  mkdirSync(root, { recursive: true });
  assert.equal(addRoot(root, { configDir }).kind, "added");
  const heldRoot = join(base, "held");
  // Kasten Ruling 1: cmdServe now resolves a default keysRoot whenever one is not injected
  // (signed-by-default lands here), so this must be pinned OUT of the developer's real
  // $XDG_DATA_HOME/zettel/keys exactly as heldRoot already is.
  const keysRoot = join(base, "keys");

  const { origin, stop } = await cmdServe({
    configDir, stateDir, staticDir, heldRoot, keysRoot, noBrowser: true, log: () => {},
    // Port 0 ALWAYS in tests: node runs test files concurrently, and an unpinned fixture would
    // claim the real default (9388) — colliding with sibling suites and with any live host on
    // the developer's machine (and, worse, ADOPTING one — Task 4). See the plan's global rule.
    port: 0,
  });
  try {
    // `clear: true`, AND IT STAYS (task 10's ruling): the doors seal now, but this tracer reads
    // its record back through raw bytes (`new Client(seat, baseJson, txns)` and a byte-faithful
    // export diff), which on a sealed record is ciphertext. The sealed tracer is task 15.
    // Birth, through the first caller.
    // A seat the host has not met is a stranger at the MCP door (0.140.0); the tracer's first act
    // is to introduce itself, exactly as any agent session must.
    await tool(origin, "zettel_introduce", { seat: "cc/tracer", purpose: "the host tracer fixture" });
    await tool(origin, "zettel_create_record", { name: "notebook", seat: "cc/tracer", clear: true });

    // The doorbell: hold the stream open BEFORE writing, then write, then hear it ring.
    const events = await fetch(`${origin}/notebook/events?as=cc/tracer-ear`);
    assert.equal(events.status, 200);
    const reader = events.body!.getReader();
    const heard = (async (): Promise<string> => {
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        assert.ok(!done, "the stream ended before the doorbell rang");
        buffer += decoder.decode(value, { stream: true });
        const frame = buffer.split("\n\n").find((f) => f.includes("event: txn"));
        if (frame !== undefined) return frame;
      }
    })();

    // The edit path, in three movements: MCP's comment refuses the EMPTY birth block (proving
    // the refusal travels the wire), the block is grown through the record surface's own door
    // (POST /txn — the same door Newsprint uses), and then the comment lands over MCP.
    const read1 = await tool(origin, "zettel_read", { record: "notebook" });
    const handle = read1.split("\n").find((line) => !line.startsWith("regime:"))!.trim().split(/\s+/)[0]!;
    const refusal = await call(origin, "tools/call",
      { name: "zettel_comment", arguments: { record: "notebook", handle, text: "hi", seat: "cc/tracer" } });
    assert.equal(refusal["isError"], true, "an empty birth block refuses a comment, over the wire too");

    // Grow the block through the record surface (Newsprint's own door): POST /txn answers 201.
    const held = readDir(join(heldRoot, "notebook.zettel"));
    const author = new Client("cc/tracer", held.baseJson, held.txns);
    const grow = author.append("The first line of the notebook.", "test/tracer");
    const posted = await fetch(`${origin}/notebook/txn?name=${encodeURIComponent(grow.name)}`, {
      method: "POST", body: grow.json,
    });
    assert.equal(posted.status, 201, await posted.text());

    // The doorbell rang for that write — bounded, so a regression in the SSE/fs.watch chain
    // fails red instead of hanging the whole battery.
    const DOORBELL_MS = 30_000;
    const rang = await Promise.race([
      heard,
      new Promise<never>((_, reject) => setTimeout(
        () => reject(new Error(`no txn doorbell frame within ${DOORBELL_MS}ms — the SSE/fs.watch chain for held records is broken`)),
        DOORBELL_MS,
      ).unref()),
    ]);
    assert.match(rang, /event: txn/);

    // Now the comment lands, over MCP.
    const read2 = await tool(origin, "zettel_read", { record: "notebook" });
    const row = read2.split("\n").find((l) => l.includes("first line"))!;
    const handle2 = row.trim().split(/\s+/)[0]!;
    const thread = (JSON.parse(await tool(origin, "zettel_comment",
      { record: "notebook", handle: handle2, text: "A first comment.", seat: "cc/tracer" })) as { thread: string }).thread;
    await tool(origin, "zettel_reply",
      { record: "notebook", handle: thread, markdown: "And a reply.", seat: "cc/tracer" });

    // The editor page answers for a held record (Newsprint routing, chrome injected).
    const page = await fetch(`${origin}/notebook/`);
    assert.match(await page.text(), /<title>newsprint<\/title>/);

    // Export, and prove it: same digest, same files, and the receipt's numbers are the record's.
    const dest = join(tmp("tracer-dest-"), "notebook.zettel");
    const refusedDest = join(root, "snapshot.zettel");
    const refused = await call(origin, "tools/call", {
      name: "zettel_export_record", arguments: { record: "notebook", dest: refusedDest },
    });
    assert.equal(refused["isError"], true);
    assert.match(JSON.stringify(refused), /zettel_wait/);
    assert.equal(existsSync(refusedDest), false);
    const browserRefused = await fetch(`${origin}/notebook/export`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ dest: refusedDest }),
    });
    assert.equal(browserRefused.status, 400);
    assert.match(await browserRefused.text(), /snapshot/);
    assert.equal(existsSync(refusedDest), false);

    const receipt = JSON.parse(await tool(origin, "zettel_export_record",
      { record: "notebook", dest })) as { txns: number; digest: string };
    const heldNow = readDir(join(heldRoot, "notebook.zettel"));
    const copy = readDir(dest);
    assert.equal(receipt.txns, heldNow.txns.length);
    assert.equal(copy.baseJson, heldNow.baseJson);
    assert.deepEqual(copy.txns, heldNow.txns, "every txn byte-identical — export is the identity function plus proof");
    assert.equal(docDigest(loadDoc(copy.baseJson, copy.txns)), docDigest(loadDoc(heldNow.baseJson, heldNow.txns)));

    await reader.cancel();
  } finally { await stop(); }
});
