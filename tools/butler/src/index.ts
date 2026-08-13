#!/usr/bin/env node
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createButler } from "./server.ts";
import { claimButlerLock } from "./lock.ts";
import { candidatesFor } from "../../zettel-cli/src/shelf.ts";

// CLI: `butler <docDir> [port] [--idle-exit <secs>]`. docDir must contain (or will grow)
// `base.json` and a `txns/` directory. Fails loud on a missing directory — no silent default.

// FLAGS BEFORE POSITIONALS. `--idle-exit` is stripped out first so that `<docDir> [port]` keeps
// meaning exactly what it meant before this flag existed -- including `PORT` in the environment
// beating the positional.
const argv = process.argv.slice(2);
const positional: string[] = [];
let idleExitSecs: number | null = null;

for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]!;
  const inline = arg.startsWith("--idle-exit=");
  if (arg === "--idle-exit" || inline) {
    const raw = inline ? arg.slice("--idle-exit=".length) : argv[++i];
    const secs = Number(raw);
    // Refuse rather than guess: a mistyped budget that silently became a default would be a
    // lifetime nobody chose, which is the whole defect this flag exists to remove.
    if (raw === undefined || raw === "" || !Number.isFinite(secs) || secs <= 0) {
      console.error(
        `butler: --idle-exit wants a positive number of seconds, got ${JSON.stringify(raw ?? "")}`,
      );
      process.exit(1);
    }
    idleExitSecs = secs;
    continue;
  }
  positional.push(arg);
}

const [docArg, portArg] = positional;

if (!docArg || docArg === "-h" || docArg === "--help") {
  console.error(
    "usage: butler <docDir> [port] [--idle-exit <secs>]\n" +
    "  env PORT overrides [port]; default 4321\n" +
    "  --idle-exit <secs>  exit 0 after <secs> with no connected client. `zettel edit` passes\n" +
    "                      this; a butler you start by hand runs until you stop it.",
  );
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

// THE SINGLE-INSTANCE GUARD. A same-port collision was already caught below by the OS
// (EADDRINUSE) — the incident this guards against is the one the OS cannot see: two butlers on
// the SAME docDir, each on its own free port, both quietly relaying writes. A lock/pid file is
// claimed BEFORE the socket binds, so this refusal fires even when the requested port is free.
const claim = claimButlerLock(docDir, port);
if (!claim.ok) {
  const { pid, port: existingPort, startedAt } = claim.existing;
  console.error(
    `butler: another butler is already serving ${docDir}\n` +
    `  pid ${pid}, port ${existingPort}, started ${new Date(startedAt).toISOString()}\n` +
    "Refusing to start a second one — two butlers on one record can each relay writes the " +
    "other never sees. Stop that process, or just run 'zettel edit' again: it reuses a live " +
    "butler instead of starting a second one.",
  );
  process.exit(1);
}

const server = createButler(docDir, {
  idleExit: idleExitSecs === null ? undefined : {
    afterMs: idleExitSecs * 1000,
    onExit: () => {
      // Say it, and say the way back. An absence a reader has to infer is the failure mode this
      // whole slice is fixing -- a butler that vanishes without a word is a butler whose absence
      // gets diagnosed as something else.
      console.error(
        `butler: nobody has been connected for ${idleExitSecs}s — exiting. ` +
        `Nothing was lost; the record is on disk at ${docDir}. ` +
        `Start another with 'zettel edit ${docDir}'.`,
      );
      process.exit(0); // 'exit' releases the lock -- see the process.on("exit") handler above.
    },
  },
});

// A bind failure is the ONE startup error that must not arrive as a Node stack trace: it is the
// error a human is most likely to cause (a second `zettel edit`, a stale process) and the one
// with the most obvious fix. Without this listener the 'error' event throws out of the event
// loop, and the parent that spawned us sees an ERR_SERVER_ALREADY_LISTEN wall instead of a
// sentence.
server.on("error", (err: NodeJS.ErrnoException) => {
  claim.release();
  console.error(
    err.code === "EADDRINUSE"
      ? `butler: port ${port} is already in use — nothing is serving ${docDir}`
      : `butler: could not listen on port ${port}: ${err.message}`,
  );
  process.exit(1);
});

// The lock must not outlive this process: SIGINT/SIGTERM are the ordinary shutdown paths
// (`zettel edit` propagates its own Ctrl+C into this child — see tools/zettel-cli/src/edit.ts),
// and 'exit' is the safety net for anything else that reaches process.exit. A lock that never
// gets released this way is still fine — the pid check above reclaims it the moment this
// process is actually gone — but releasing here means the NEXT butler doesn't have to wait to
// discover that.
process.on("exit", () => claim.release());
process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));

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
  // `port` requested 0 ("any free port") is a lie once bound; the lock must name the port a
  // reuser (`zettel edit`) can actually connect to, not the request that produced it.
  claim.updatePort(bound);
  const name = candidatesFor(resolve(docDir))[0]!;
  console.log(`butler serving ${docDir} on http://127.0.0.1:${bound}/${name}`);
  console.log(`  GET /${name}/doc · GET /${name}/txns?since=<name> · POST /${name}/txn?name=<agent>.<range>.json · GET /${name}/events`);
});
