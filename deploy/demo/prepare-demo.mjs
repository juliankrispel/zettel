#!/usr/bin/env node
// PREPARE A RECORD FOR A TWO-MACHINE DEMO, in the one order that works.
//
// Every step here is a step the rehearsal on 2026-09-13 got wrong at least once, and each failure
// was silent (receipts/2026-09-13-relay-rehearsal.md). The order is the whole point:
//
//   1. create SEALED    — a sealed founding carries mint.salt, so it gets an id of its own. Two
//                         CLEAR records born by one seat share a recordId (row 143), which makes
//                         `share` bind to the wrong mailbox and an invite admit to the wrong
//                         record. Sealed also means the relay holds only ciphertext.
//   2. grant the agent  — a seat cannot answer in a record it has no grant in.
//   3. the agent WRITES ONCE — the one nobody would guess. A mention only links against seats already
//                         in `seatsInDoc`, i.e. who has WRITTEN here. A grant makes a seat
//                         allowed, not present, so `@archivist` in a record it has never written
//                         in is inert text: `mentioned=[]`, no spawn, and every layer reports ok.
//   4. share            — binds the record to the relay.
//   5. invite           — LAST, because the blob copies the binding as it stands. Minted before
//                         the share, it carries 127.0.0.1 and is useless on the other machine.
//
// It refuses rather than guessing, and it never writes to a record it did not create.
import { argv, exit } from "node:process";

const arg = (name, fallback) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit === undefined ? fallback : hit.slice(name.length + 3);
};
const HOST = arg("host", "http://127.0.0.1:9388");
const RELAY = arg("relay", "https://relay.colophon.news");
const SEAT = arg("seat", "julian");
const AGENT = arg("agent", "archivist/claude");
const GUEST = arg("guest", "nik");
const NAME = arg("name", null);

if (NAME === null) {
  console.error("usage: node prepare-demo.mjs --name='Demo record' [--seat=julian] [--agent=archivist/claude] [--guest=nik] [--relay=…] [--host=…]");
  exit(2);
}

const call = async (tool, args) => {
  const res = await fetch(`${HOST}/.well-known/zettel/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
  });
  if (!res.ok) throw new Error(`${tool}: HTTP ${res.status} — is your host running at ${HOST}?`);
  const body = await res.json();
  const text = body?.result?.content?.[0]?.text ?? "";
  // The MCP door reports refusals as isError with a sentence, never as a status code. Surfacing
  // the sentence is the whole value: each one names its own remedy.
  if (body?.result?.isError) throw new Error(`${tool} refused: ${text}`);
  try { return JSON.parse(text); } catch { return { text }; }
};
const step = (n, what) => console.log(`${n}. ${what}`);

const main = async () => {
  step(1, `creating "${NAME}" as a SEALED record`);
  const born = await call("zettel_create_record", { name: NAME, seat: SEAT });
  if (born.regime !== "sealed") throw new Error(`expected a sealed record, got ${born.regime}. Refusing: a clear record can collide with another clear record's id (row 143).`);

  step(2, "seeding a first paragraph and a thread");
  await call("zettel_append", { record: NAME, markdown: `# ${NAME}\n\nWritten before the demo.`, seat: SEAT });
  const read = await call("zettel_read", { record: NAME, seat: SEAT, handles: true });
  const block = (read.text ?? "").split("\n").find((l) => l.includes("Written before the demo."));
  const handle = block?.trim().split(/\s+/)[0];
  if (handle === undefined) throw new Error("could not find the seeded paragraph's handle; nothing else was done.");
  const thread = await call("zettel_comment", { record: NAME, handle, text: "Demo thread.", seat: SEAT });

  step(3, `granting ${AGENT}`);
  const granted = await fetch(`${HOST}/.well-known/zettel/records/grant`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ record: NAME, seat: SEAT, grantee: AGENT }),
  });
  if (!granted.ok) throw new Error(`grant: HTTP ${granted.status} ${await granted.text()}`);

  step(4, `${AGENT} writes once — WITHOUT this, @mentions of it are silently inert`);
  await call("zettel_reply", { record: NAME, handle: thread.thread, markdown: "Present and listening.", seat: AGENT });

  step(5, `sharing to ${RELAY}`);
  const shared = await call("zettel_share", { record: NAME, relay: RELAY, seat: SEAT });
  if (shared.relay !== RELAY) throw new Error(`the record is bound to ${shared.relay}, not ${RELAY}. An invite would carry the wrong relay; fix the binding first.`);

  step(6, `inviting ${GUEST} — last, so the blob carries ${RELAY}`);
  const invite = await call("zettel_invite", { record: NAME, seat: GUEST });
  const decoded = JSON.parse(Buffer.from(invite.blob, "base64url").toString());
  if (decoded.relay !== RELAY) throw new Error(`the blob carries ${decoded.relay}; it would not reach ${GUEST}.`);

  console.log(`\n  record    ${NAME}\n  regime    ${born.regime}\n  relay     ${decoded.relay}\n  recordId  ${decoded.recordId}\n  seat      ${decoded.seat}`);
  console.log(`\nSend ${GUEST} this invite over a channel you trust — anyone holding it can claim the seat.`);
  console.log(`It is good for ONE machine: once ${GUEST} joins, a second invite for that seat is refused.\n`);
  console.log(invite.blob);
};

main().catch((err) => { console.error(`\n✗ ${err.message}\n`); exit(1); });
