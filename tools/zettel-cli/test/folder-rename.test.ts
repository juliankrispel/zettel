import { acceptTxn } from "../src/txn-door.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync, renameSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { Client, recordIdOf } from "@zettel/collaboration";
import { serveRoots } from "../../butler/src/serve.ts";
import { custodyHandlers } from "../src/custody.ts";
import { readDir } from "../src/doc-io.ts";
import { readStoredSeat, writeStoredSeat } from "../src/seat.ts";
import { outcomeFor } from "../src/links.ts";
import { shelfFor } from "../src/shelf.ts";

test("rename preview uses the real sweep; moving changes addresses and literal links, keeps identity, and expires path seats", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "folder-rename-")));
  const held = join(root, "held");
  const files = join(root, "files");
  const keysRoot = join(root, "keys");
  mkdirSync(files);
  const custody = custodyHandlers(held, { keysRoot });
  custody.birth("insulin", "julian", { clear: true });
  const source = join(held, "insulin.zettel");
  const dest = join(held, "insulin-study.zettel");
  const id = recordIdOf(readDir(source).txns);
  assert.ok(id);
  const bytes = readDir(source);
  const make = (name: string, prose: string) => {
    const dir = join(files, `${name}.zettel`);
    mkdirSync(join(dir, "txns"), { recursive: true });
    writeFileSync(join(dir, "base.json"), serialize(doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), prose))));
    return dir;
  };
  const citation = make("cites", "[[insulin]] twice [[insulin]] and a longer spelling [[held/insulin]]");
  make("also-cites", "[[insulin.zettel/]]");
  make("unrelated", "[[nowhere]]");
  const originalProse = readFileSync(join(citation, "base.json"));
  const config = { configDir: join(root, "config") };
  writeStoredSeat(source, "nik", config);
  const serve = async () => {
    const server = serveRoots(() => ({ kind: "ok", roots: [files] }), { heldRoot: held, acceptTxn: acceptTxn(keysRoot), recordIdOf: (dir) => recordIdOf(readDir(dir).txns) });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  };
  const { server, origin } = await serve();
  const close = () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
  try {
    const preview = await fetch(`${origin}/insulin/zoom/rename-preview`);
    assert.equal(preview.status, 200);
    assert.deepEqual(await preview.json(), { name: "insulin", path: source, recordId: id, linkingRecords: 2 });
    assert.equal((await fetch(`${origin}/insulin/zoom/rename-preview`, { method: "POST" })).status, 405);
    const refused = await fetch(`${origin}/cites/zoom/rename-preview`);
    assert.equal(refused.status, 409);
    assert.match(await refused.text(), /File-root and unsigned/);
    const trashPreview = await fetch(`${origin}/cites/zoom/trash-preview`);
    assert.equal(trashPreview.status, 200);
    assert.deepEqual(await trashPreview.json(), { name: "cites", path: citation, recordId: "", linkingRecords: 0 });
    assert.equal((await fetch(`${origin}/cites/zoom/trash-preview`, { method: "POST" })).status, 405);
    assert.equal(readFileSync(join(citation, "base.json")).compare(originalProse), 0);
    assert.equal((await fetch(`${origin}/insulin/zoom/txns`)).status, 200);
    assert.equal(outcomeFor(shelfFor([files, held]), "insulin").kind, "resolved");
    const identity = await (await fetch(`${origin}/.well-known/zettel`)).json();
    const controller = new AbortController();
    const stream = async (name: string) => {
      const response = await fetch(`${origin}/${name}/events`, { signal: controller.signal });
      const reader = response.body!.getReader();
      await reader.read(); // Initial presence snapshot, on this same connection.
      return reader;
    };
    const peer = await stream("unrelated"), sameRecord = await stream("insulin");
    const move = (body: unknown) => fetch(`${origin}/.well-known/zettel/record-move`, {
      method: "POST", body: JSON.stringify(body),
    });
    assert.equal((await fetch(`${origin}/.well-known/zettel/record-move`)).status, 405);
    const prepared = await move({ action: "prepare", source, destination: dest, recordId: id });
    assert.equal(prepared.status, 200, await prepared.clone().text());
    const { token } = await prepared.json();
    assert.equal((await fetch(`${origin}/insulin/txns`)).status, 503);
    assert.equal((await fetch(`${origin}/unrelated/txn?name=test.json`, { method: "POST", body: "{}" })).status, 503);
    assert.equal((await move({ action: "finish", token: "wrong" })).status, 409);
    // Only the desktop moves bytes. The host merely suspends and reconciles its paths.
    renameSync(source, dest);
    assert.equal((await move({ action: "finish", token })).status, 200);
    assert.equal((await move({ action: "finish", token })).status, 200, "finishing is idempotent after a lost response");
    const afterIdentity = await (await fetch(`${origin}/.well-known/zettel`)).json();
    assert.equal(afterIdentity.epoch, identity.epoch);
    assert.equal(afterIdentity.pid, identity.pid);
    const landed = async (name: string, reader: ReadableStreamDefaultReader<Uint8Array>) => {
      const response = await (await fetch(`${origin}/${name}/doc`)).json();
      const client = new Client("julian", JSON.stringify(response.base), response.txns.map((t: any) => ({ name: t.name, json: JSON.stringify(t.content) })));
      const file = client.append("After the rename", "test/rename");
      const posted = await fetch(`${origin}/${name}/txn?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file.json });
      assert.equal(posted.status, 201, await posted.text());
      let frames = "";
      const timer = setTimeout(() => controller.abort(), 3000);
      try {
        while (!frames.includes(file.name)) {
          const chunk = await reader.read();
          assert.equal(chunk.done, false, "the original SSE connection stays open");
          frames += new TextDecoder().decode(chunk.value);
        }
      } finally { clearTimeout(timer); }
    };
    // Keep the identity/byte assertions below about the move itself, before new writes.
    assert.deepEqual(readDir(dest), bytes);
    await landed("unrelated", peer);
    await landed("insulin-study", sameRecord);
    // Attachment arrivals must follow the relocated watcher on the original stream too.
    const assetName = `${"a".repeat(64)}.bin`;
    mkdirSync(join(dest, "assets"), { recursive: true });
    writeFileSync(join(dest, "assets", assetName), "attachment after rename");
    let assetFrames = "";
    const assetTimer = setTimeout(() => controller.abort(), 3000);
    try {
      while (!assetFrames.includes(assetName)) {
        const chunk = await sameRecord.read();
        assert.equal(chunk.done, false);
        assetFrames += new TextDecoder().decode(chunk.value);
      }
      assert.match(assetFrames, /event: asset/);
    } finally { clearTimeout(assetTimer); }
    controller.abort();
    const renamedBytes = readDir(dest);
    assert.deepEqual(readDir(dest), renamedBytes);
    assert.equal(recordIdOf(readDir(dest).txns), id);
    assert.equal(readStoredSeat(dest, config), null);
    assert.equal(readStoredSeat(source, config), null);
    assert.deepEqual(readFileSync(join(citation, "base.json")), originalProse);
    assert.equal(outcomeFor(shelfFor([files, held]), "insulin").kind, "dangling");
    assert.equal(outcomeFor(shelfFor([files, held]), "insulin-study").kind, "resolved");
    assert.equal((await fetch(`${origin}/insulin/zoom/txns`)).status, 404);
    assert.equal((await fetch(`${origin}/insulin-study/zoom/txns`)).status, 200);
    const next = await (await fetch(`${origin}/insulin-study/zoom/rename-preview`)).json();
    assert.equal(next.linkingRecords, 0);
    assert.equal(next.recordId, id);
    const broken = make("unreadable", "");
    writeFileSync(join(broken, "base.json"), "not a record");
    const failed = await fetch(`${origin}/insulin-study/zoom/rename-preview`);
    assert.equal(failed.status, 503, "a failed sweep never becomes a zero-link confirmation");
    assert.match(await failed.text(), /link sweep/);
    assert.deepEqual(readDir(dest), renamedBytes, "a preview, successful or refused, writes nothing");
    assert.equal((await move({ action: "prepare", source: dest, destination: join(held, "later.zettel"), recordId: id })).status, 200);
    const stopped = await fetch(`${origin}/.well-known/zettel/stop`, { method: "POST" });
    assert.equal(stopped.status, 200, "Quit remains available if a native move cannot finish");
    await stopped.text();
  } finally { await close(); }
});
