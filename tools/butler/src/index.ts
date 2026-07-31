#!/usr/bin/env node
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createButler } from "./server.ts";

// CLI: `butler <docDir> [port]`. docDir must contain (or will grow) `base.json`
// and a `txns/` directory. Fails loud on a missing directory — no silent default.
const [, , docArg, portArg] = process.argv;

if (!docArg || docArg === "-h" || docArg === "--help") {
  console.error("usage: butler <docDir> [port]   (env PORT overrides [port]; default 4321)");
  process.exit(docArg ? 0 : 1);
}

const docDir = resolve(docArg);
if (!existsSync(docDir)) {
  console.error(`butler: doc directory does not exist: ${docDir}`);
  process.exit(1);
}

const port = Number(process.env.PORT ?? portArg ?? 4321);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`butler: invalid port ${JSON.stringify(process.env.PORT ?? portArg)}`);
  process.exit(1);
}

const server = createButler(docDir);

// A bind failure is the ONE startup error that must not arrive as a Node stack trace: it is the
// error a human is most likely to cause (a second `zettel edit`, a stale process) and the one
// with the most obvious fix. Without this listener the 'error' event throws out of the event
// loop, and the parent that spawned us sees an ERR_SERVER_ALREADY_LISTEN wall instead of a
// sentence.
server.on("error", (err: NodeJS.ErrnoException) => {
  console.error(
    err.code === "EADDRINUSE"
      ? `butler: port ${port} is already in use — nothing is serving ${docDir}`
      : `butler: could not listen on port ${port}: ${err.message}`,
  );
  process.exit(1);
});

// HOST 127.0.0.1, EXPLICITLY, and it is not a detail. The line below advertises
// `http://127.0.0.1:<port>`; binding the wildcard instead advertises an address this process
// may not own. macOS's dual-stack default lets a server on `::` and a server on `127.0.0.1`
// hold the "same" port simultaneously, so a wildcard bind can succeed while a DIFFERENT
// process answers every request to the URL we just printed — measured, and the mechanism
// behind `zettel edit` opening a browser onto a stranger's page. Binding the exact host we
// name makes the OS enforce the claim: EADDRINUSE if it is not ours.
// (It also stops an append-only write endpoint from listening on every interface, which the
// wildcard bind quietly did.)
//
// NARROW ON PURPOSE, 2026-07-30: this is a deliberate behaviour change, accepted by the owner.
// butler is no longer reachable from another machine on the LAN — editing a record from a phone
// or a second laptop stops working. If that is ever wanted it wants an explicit `--host`, which
// makes the exposure a decision someone took; reverting to `listen(port)` would restore it by
// accident, along with the defect above.
server.listen(port, "127.0.0.1", () => {
  // The BOUND port, not the requested one: `--port 0` asks the OS to choose, and echoing the
  // request back prints "http://127.0.0.1:0", which is useless to a human and unparseable by
  // the tarball gate that reads this line to find the server.
  const bound = (server.address() as import("node:net").AddressInfo).port;
  console.log(`butler serving ${docDir} on http://127.0.0.1:${bound}`);
  console.log("  GET /doc · GET /txns?since=<name> · POST /txn?name=<agent>.<range>.json · GET /events");
});
