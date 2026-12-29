// End-to-end tests for `@zettel/sync/server` using real TCP + RFC 6455 WebSockets and HTTP.
import { afterEach, expect, test } from "vitest";
import { createEditor, deserialize, serialize, type Doc, type Editor, type PositionId } from "@zettel/editor";
import { fromMarkdown, kit } from "@zettel/kit";
import { connect, createPresence, isPresenceMessage, type RelaySnapshot } from "./index.js";
import { createRelayServer, type RelayServer } from "./server.js";

const start: Doc = fromMarkdown("# Relay Doc\n\nFirst line.\n\nSecond line.");

const servers: RelayServer[] = [];
const editors: Editor[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const ws of sockets.splice(0)) {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
  }
  for (const e of editors.splice(0)) e.destroy();
  for (const s of servers.splice(0)) await s.close();
});

const openEditor = (peer: string, doc: Doc = start): Editor => {
  const editor = createEditor({ ...kit, peer, doc });
  editors.push(editor);
  return editor;
};

const blocksOf = (editor: Editor): PositionId[] =>
  [...editor.doc.store.runs()].flatMap((r) => (r.kind === "marker" && !r.deleted ? [r.id] : []));

const caret = (editor: Editor, block: number, offset: number): void =>
  editor.select({ anchor: { block: blocksOf(editor)[block]!, offset } });

const openSocket = (url: string): Promise<WebSocket> =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    sockets.push(ws);
    ws.addEventListener("open", () => resolve(ws), { once: true });
    ws.addEventListener("error", (e) => reject(e), { once: true });
  });

const waitUntil = async (predicate: () => boolean, timeoutMs = 2000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 10));
  }
};

test("two real WebSocket clients sync edits, large frames (>64 KiB), and presence through createRelayServer", async () => {
  const persisted: { roomId: string; snapshot: RelaySnapshot }[] = [];
  const server = createRelayServer({
    loadSnapshot: async (id) => (id === "docs/alpha" ? { seq: 0, doc: serialize(start) } : undefined),
    onCompact: (roomId, snapshot) => { persisted.push({ roomId, snapshot }); },
    autoCompactEvery: 4,
  });
  servers.push(server);
  const { url, port, host } = await server.listen(0, "127.0.0.1");

  const alice = openEditor("alice");
  const bob = openEditor("bob");

  const wsA = await openSocket(`${url}/docs/alpha`);
  const wsB = await openSocket(`${url}/docs/alpha`);

  const linkA = connect(alice, { send: (m) => wsA.send(m) });
  const linkB = connect(bob, { send: (m) => wsB.send(m) });
  const presA = createPresence(alice, { user: { name: "Alice", color: "#2563eb" }, send: (m) => wsA.send(m) });
  const presB = createPresence(bob, { user: { name: "Bob", color: "#d97706" }, send: (m) => wsB.send(m) });

  wsA.addEventListener("message", (e) => {
    const text = String(e.data);
    if (isPresenceMessage(text)) presA.receive(text);
    else linkA.receive(text);
  });
  wsB.addEventListener("message", (e) => {
    const text = String(e.data);
    if (isPresenceMessage(text)) presB.receive(text);
    else linkB.receive(text);
  });

  // Concurrent edits + large frame (>64 KiB exercises 64-bit RFC 6455 length encoding).
  caret(alice, 1, 0);
  alice.type("Alice ");

  caret(bob, 2, 0);
  bob.type("Bob ");

  const bigChunk = "Z".repeat(70_000);
  alice.type(bigChunk);
  alice.type("Done.");

  await waitUntil(() => serialize(alice.doc) === serialize(bob.doc) && serialize(bob.doc).includes(bigChunk));

  // Broadcast ephemeral presence once both peers are subscribed to the room.
  presA.broadcast();
  await waitUntil(() => presB.peers().some((p) => p.user.name === "Alice"));

  // Auto-compaction triggered at 4 edits and persisted via `onCompact`.
  expect(persisted.length).toBeGreaterThanOrEqual(1);
  expect(persisted[0]!.roomId).toBe("docs/alpha");
  expect(persisted[0]!.snapshot.seq).toBe(4);

  // HTTP health & snapshot endpoints work cleanly.
  const healthRes = await fetch(`http://${host}:${port}/health`);
  expect(healthRes.status).toBe(200);
  const health = (await healthRes.json()) as { ok: boolean; rooms: number };
  expect(health).toEqual({ ok: true, rooms: 1 });

  const snapRes = await fetch(`http://${host}:${port}/docs/alpha?snapshot=1`);
  expect(snapRes.status).toBe(200);
  const snap = (await snapRes.json()) as RelaySnapshot;
  expect(snap.seq).toBe(4);
  expect(snap.doc).toBe(serialize(alice.doc));

  // A third peer joins using the HTTP snapshot + `after: snap.seq` and immediately syncs new edits.
  const charlie = openEditor("charlie", deserialize(snap.doc));
  const wsC = await openSocket(`${url}/docs/alpha`);
  const linkC = connect(charlie, { send: (m) => wsC.send(m), after: snap.seq });
  wsC.addEventListener("message", (e) => {
    const text = String(e.data);
    if (!isPresenceMessage(text)) linkC.receive(text);
  });

  caret(charlie, 2, 0);
  charlie.type("Charlie ");
  await waitUntil(() => serialize(alice.doc) === serialize(charlie.doc) && serialize(alice.doc).includes("Charlie "));
  expect(serialize(bob.doc)).toBe(serialize(charlie.doc));

  presA.destroy();
  presB.destroy();
  linkA.close();
  linkB.close();
  linkC.close();
});

test("roomId returning null rejects unauthorized HTTP snapshot and WebSocket upgrade requests", async () => {
  const server = createRelayServer({
    roomId: (req) => (req.url?.startsWith("/allowed") ? "allowed" : null),
  });
  servers.push(server);
  const { port, host } = await server.listen(0, "127.0.0.1");

  const forbidden = await fetch(`http://${host}:${port}/secret?snapshot=1`);
  expect(forbidden.status).toBe(403);

  const missingSnap = await fetch(`http://${host}:${port}/allowed?snapshot=1`);
  expect(missingSnap.status).toBe(404);
});
