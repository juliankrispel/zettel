#!/usr/bin/env node
// Birth sealed, grant the existing agent seat, share, THEN invite: the blob copies the relay
// binding. Use an introduced agent seat whose name the person has confirmed. Never write as it.
import { parseArgs } from "node:util";
const { values } = parseArgs({ options: {
  host: { type: "string", default: "http://127.0.0.1:9388" },
  relay: { type: "string", default: "https://relay.colophon.news" },
  seat: { type: "string" }, agent: { type: "string", default: "archivist/claude" },
  guest: { type: "string", default: "nik" }, name: { type: "string" },
} });
const { host: HOST, relay: RELAY, seat: SEAT, agent: AGENT, guest: GUEST, name: NAME } = values;

if (!NAME?.trim() || !SEAT?.includes("/")) {
  console.error("usage: node prepare-demo.mjs --name='Demo record' --seat=namespace/purpose [--agent=archivist/claude] [--guest=nik] [--relay=…] [--host=…]");
  process.exit(2);
}

const call = async (tool, args) => {
  const res = await fetch(`${HOST}/.well-known/zettel/mcp`, {
    method: "POST",
    signal: AbortSignal.timeout(60_000),
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
  });
  if (!res.ok) throw new Error(`${tool}: HTTP ${res.status} — is your host running at ${HOST}?`);
  const body = await res.json();
  if (body.error) throw new Error(`${tool}: ${body.error.message}`);
  if (!Array.isArray(body.result?.content)) throw new Error(`${tool}: missing result`);
  const text = body?.result?.content?.[0]?.text ?? "";
  // The MCP door reports refusals as isError with a sentence, never as a status code. Surfacing
  // the sentence is the whole value: each one names its own remedy.
  if (body?.result?.isError) throw new Error(`${tool} refused: ${text}`);
  try { return JSON.parse(text); } catch { return { text }; }
};
const step = (n, what) => console.error(`${n}. ${what}`);

const main = async () => {
  step(1, `creating "${NAME}" as a SEALED record`);
  const born = await call("zettel_create_record", { name: NAME, seat: SEAT });
  if (born.regime !== "sealed") throw new Error(`expected a sealed record, got ${born.regime}.`);

  step(2, "seeding a first paragraph and a thread");
  await call("zettel_append", { record: NAME, markdown: `# ${NAME}\n\nWritten before the demo.`, seat: SEAT });
  const thread = await call("zettel_post", { record: NAME, text: "Demo thread. Add a reply here.", seat: SEAT });

  step(3, `granting ${AGENT}`);
  await call("zettel_grant", { record: NAME, seat: SEAT, grantee: AGENT });

  step(4, `sharing to ${RELAY}`);
  const shared = await call("zettel_share", { record: NAME, relay: RELAY });
  if (shared.relay !== RELAY) throw new Error(`the record is bound to ${shared.relay}, not ${RELAY}. An invite would carry the wrong relay; fix the binding first.`);

  step(5, `inviting ${GUEST} — last, so the blob carries ${RELAY}`);
  const invite = await call("zettel_invite", { record: NAME, seat: GUEST });
  const decoded = JSON.parse(Buffer.from(invite.blob, "base64url").toString());
  if (decoded.relay !== RELAY || decoded.seat !== GUEST) throw new Error(`the blob carries ${decoded.relay}; it would not reach ${GUEST}.`);

  console.error(`Ready. Keep stdout private: its invite reserves ${GUEST} for one machine. Do not test it on another machine.`);
  console.log(JSON.stringify({ record: NAME, regime: born.regime, relay: RELAY, seat: GUEST,
    agent: AGENT, thread: thread.thread, recordId: decoded.recordId, blob: invite.blob }, null, 2));
};

main().catch((err) => {
  console.error(`Preparation stopped: ${err.message}. Earlier steps may have landed; inspect the record before retrying.`);
  process.exitCode = 1;
});
