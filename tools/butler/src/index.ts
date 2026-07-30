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
server.listen(port, () => {
  // The BOUND port, not the requested one: `--port 0` asks the OS to choose, and echoing the
  // request back prints "http://127.0.0.1:0", which is useless to a human and unparseable by
  // the tarball gate that reads this line to find the server.
  const bound = (server.address() as import("node:net").AddressInfo).port;
  console.log(`butler serving ${docDir} on http://127.0.0.1:${bound}`);
  console.log("  GET /doc · GET /txns?since=<name> · POST /txn?name=<agent>.<range>.json · GET /events");
});
