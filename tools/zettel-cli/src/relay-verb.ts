import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serveRoots } from "../../butler/src/serve.ts";
import { relayHandlers } from "./relay-handlers.ts";
import { defaultRelayStateRoot } from "./relay-store.ts";

// `zettel relay` (spec §3, §9): a small self-hostable server — the butler's own HTTP engine,
// carrying nothing but the relay's mailbox handlers. Deliberately NOT `zettel serve`: that
// process's whole security model is "loopback is the access control" for its unauthenticated
// self-claims (a seat, a stop request); the relay's own model is different by design (spec §3)
// — reads are capability-by-knowledge (the record id IS the token) and the one write check is
// the spam gate, not an identity check — so a relay is meant to be reached from OTHER hosts, and
// binds every interface rather than loopback-only.

export interface RelayVerbOpts {
  /** The OS chooses when absent (port 0) — same "nothing probes a range" reasoning `zettel
   *  serve` uses. Injected for tests and for a caller who wants a fixed, memorable port. */
  readonly port?: number;
  /** Where mailboxes live. Tests inject a temp dir — NEVER the real
   *  `$XDG_DATA_HOME/zettel/relay` — the real verb defaults there (see relay-store.ts). */
  readonly stateDir?: string;
  /** The environment owns `XDG_DATA_HOME`, read only when `stateDir` is absent. */
  readonly env?: NodeJS.ProcessEnv;
  /** Where the banner goes. Injected so a test can read it without capturing stdout. */
  readonly log?: (line: string) => void;
}

export interface RelayHandle {
  readonly origin: string;
  readonly port: number;
  readonly stateDir: string;
  readonly stop: () => Promise<void>;
}

const listen = (server: Server, port: number): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const failed = (err: Error): void => reject(err);
    server.once("error", failed);
    server.listen(port, () => { server.off("error", failed); resolve(); });
  });

/** Bind a relay server on the given (or OS-chosen) port, serving one mailbox store. Returns once
 *  it is listening; the process stays alive because the listener holds the loop open. */
export const cmdRelay = async (opts: RelayVerbOpts = {}): Promise<RelayHandle> => {
  const log = opts.log ?? ((line: string) => console.log(line));
  const stateDir = opts.stateDir ?? defaultRelayStateRoot(opts.env ?? process.env);
  const handlers = relayHandlers(stateDir);

  const server = serveRoots(() => ({ kind: "ok", roots: [] }), { relay: handlers });
  await listen(server, opts.port ?? 0);
  const { port } = server.address() as AddressInfo;
  const origin = `http://0.0.0.0:${port}`;

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
  };
  function onSignal(): void {
    void stop().then(() => process.exit(0));
  }
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  log(`zettel relay — listening on ${origin}, mailboxes under ${stateDir}`);
  log("Ctrl-C stops it.");

  return { origin, port, stateDir, stop };
};
