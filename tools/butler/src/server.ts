import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, watch, type FSWatcher } from "node:fs";
import { join, dirname, resolve, sep } from "node:path";
import { isMintableTxnName } from "../../collab-proto/src/seat-grammar.ts";

// The file butler — a server with no opinions. It serves a doc directory
// (`base.json` + `txns/**.json`) and accepts append-only txn writes. It NEVER
// parses, merges, or transforms document content: `GET /doc` and `GET /txns`
// splice the on-disk file bytes verbatim into the response envelope, and
// `POST /txn` writes the request body verbatim. Swap `fs` for a socket and the
// trust model is unchanged. All convergence is the client's job, in the model.

// A txn filename is `<agent>.<counter-range>.json`. The rule for the agent half is NOT
// restated here — it is IMPORTED from the one place that owns it (collab-proto's
// seat-grammar.ts). Two grammars drift into exactly the contradiction one grammar exists to
// resolve, and this file's previous, wider pattern is the proof: it admitted uppercase,
// underscores and unbounded `/`-nesting that the minting side never produced, so "the butler
// accepts it" told you nothing about whether anything could write it.
//
// This costs the butler NO DEPENDENCY. seat-grammar.ts has zero imports of its own, so this
// is one more source file, not a graph; package.json still declares nothing, and the CLI's
// esbuild build inlines it into dist/butler.js. The relay stays dumb: it still never parses a
// document byte, and this rule is about a FILENAME, which is the one thing it has always had
// an opinion about.
//
// MINTING ONLY. `listTxnFiles` (GET /doc, GET /txns, the SSE watcher) is deliberately not
// routed through this: a record written before the grammar existed must still load, render
// and attribute, forever. Only the POST path narrows.
const isValidTxnName = (name: string, txnsDir: string): boolean => {
  if (!isMintableTxnName(name)) return false;
  // Defence in depth: the resolved path must stay inside txnsDir.
  const target = resolve(txnsDir, name);
  return target === resolve(txnsDir) || target.startsWith(resolve(txnsDir) + sep);
};

// Recursively list `*.json` files under `dir`, returning POSIX-style relative
// names (namespaced files like `advisor/sess-1.0-9.json` included), sorted.
const listTxnFiles = (dir: string, prefix = ""): string[] => {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listTxnFiles(join(dir, entry.name), rel));
    else if (entry.isFile() && entry.name.endsWith(".json")) out.push(rel);
  }
  return out.sort();
};

// Permissive CORS: the browser playground is served from a different origin (its own static
// port) than the butler, so it needs cross-origin reads/writes. A dumb relay on a private
// two-agent repo has nothing to protect here — the trust model is the repo, not the origin.
const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};

const sendJson = (res: ServerResponse, status: number, body: string): void => {
  res.writeHead(status, { "content-type": "application/json", ...CORS });
  res.end(body);
};

const sendError = (res: ServerResponse, status: number, message: string): void =>
  sendJson(res, status, JSON.stringify({ error: message }));

// Build a `{ "name":..., "content":<verbatim file bytes> }` envelope entry
// without ever parsing the file: the bytes ARE valid JSON, so splicing them
// verbatim keeps the whole envelope valid while the butler stays opaque.
const txnEntry = (txnsDir: string, name: string): string =>
  `{"content":${readFileSync(join(txnsDir, name), "utf8")},"name":${JSON.stringify(name)}}`;

const txnsArray = (txnsDir: string, names: readonly string[]): string =>
  `[${names.map((n) => txnEntry(txnsDir, n)).join(",")}]`;

const handleGetDoc = (res: ServerResponse, docDir: string, txnsDir: string): void => {
  const basePath = join(docDir, "base.json");
  if (!existsSync(basePath)) return sendError(res, 404, "no base.json in doc directory");
  const baseText = readFileSync(basePath, "utf8");
  const names = listTxnFiles(txnsDir);
  sendJson(res, 200, `{"base":${baseText},"txns":${txnsArray(txnsDir, names)}}`);
};

const handleGetTxns = (res: ServerResponse, txnsDir: string, since: string | null): void => {
  let names = listTxnFiles(txnsDir);
  if (since !== null) names = names.filter((n) => n > since);
  sendJson(res, 200, `{"txns":${txnsArray(txnsDir, names)}}`);
};

const readBody = (req: IncomingMessage): Promise<Buffer> =>
  new Promise((res, rej) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => res(Buffer.concat(chunks)));
    req.on("error", rej);
  });

const handlePostTxn = async (req: IncomingMessage, res: ServerResponse, txnsDir: string, name: string | null): Promise<void> => {
  if (name === null || name === "") return sendError(res, 400, "missing ?name=<agent>.<counter-range>.json");
  if (!isValidTxnName(name, txnsDir)) return sendError(res, 400, `invalid txn filename ${JSON.stringify(name)}`);
  const target = join(txnsDir, name);
  const body = await readBody(req);
  mkdirSync(dirname(target), { recursive: true });
  try {
    writeFileSync(target, body, { flag: "wx" }); // wx => fail if the file already exists
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST")
      return sendError(res, 409, `txn ${JSON.stringify(name)} already exists (append-only, never overwritten)`);
    throw err;
  }
  sendJson(res, 201, JSON.stringify({ name }));
};

type Seat = { agent: string; since: number };

interface ButlerOptions {
  readonly eventSweepMs?: number;
  readonly eventWatch?: boolean;
}

// SSE: emit the name of every new txn file the watcher observes, plus a `presence` roster of
// connections that named themselves with `?as=`. The roster is CONNECTION METADATA about
// sockets this process already owns — no document byte is parsed to build it, so the relay
// keeps its one design rule. It lives in memory, dies with the process, and never reaches the
// record (docs/agent-presence.md § 5).
const handleEvents = (
  req: IncomingMessage,
  res: ServerResponse,
  txnsDir: string,
  as: string | null,
  clients: Set<ServerResponse>,
  seats: Map<ServerResponse, string>,
  since: Map<string, number>,
  broadcastPresence: (only?: ServerResponse) => void,
  opts: ButlerOptions,
): void => {
  mkdirSync(txnsDir, { recursive: true }); // the watcher needs the directory to exist
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
    ...CORS,
  });
  res.write(": connected\n\n"); // a comment frame flushes headers immediately
  clients.add(res);
  if (as !== null && as !== "") {
    seats.set(res, as);
    if (!since.has(as)) since.set(as, Date.now());
  }
  const seen = new Set<string>(listTxnFiles(txnsDir));
  let watcher: FSWatcher | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const offer = (name: string): void => {
    if (!name.endsWith(".json") || seen.has(name)) return;
    if (!existsSync(join(txnsDir, name))) return; // ignore deletes/renames-away
    seen.add(name);
    res.write(`event: txn\ndata: ${name}\n\n`);
  };
  const sweep = (): void => {
    for (const name of listTxnFiles(txnsDir)) offer(name);
  };
  try {
    if (opts.eventWatch !== false) {
      watcher = watch(txnsDir, { recursive: true }, (_event, filename) => {
        if (typeof filename !== "string") return;
        offer(filename.split(sep).join("/"));
      });
      watcher.on("error", () => {
        watcher?.close();
        watcher = undefined;
      });
    }
    timer = setInterval(sweep, opts.eventSweepMs ?? 2000);
  } catch (err) {
    timer && clearInterval(timer);
    watcher?.close();
    clients.delete(res);
    seats.delete(res);
    // Same guard as the normal close path: drop the `since` stamp only when no other live
    // connection still holds this agent, so it isn't orphaned for the process's lifetime when
    // the watcher fails to construct.
    if (as !== null && as !== "" && ![...seats.values()].includes(as)) since.delete(as);
    res.end();
    throw err;
  }
  req.on("close", () => {
    timer && clearInterval(timer);
    watcher?.close();
    const agent = seats.get(res);
    clients.delete(res);
    seats.delete(res);
    // Drop the `since` stamp only when the LAST connection for that agent goes away, so the
    // seat survives closing one of two tabs.
    if (agent !== undefined && ![...seats.values()].includes(agent)) since.delete(agent);
    broadcastPresence();
  });
  // Every new connection gets a snapshot, named or not — a second tab under an agent already
  // in the roster changes nothing, so the change gate below would otherwise leave it blind.
  broadcastPresence(res);
  if (as !== null && as !== "") broadcastPresence();
};

export const createButler = (docDir: string, opts: ButlerOptions = {}): Server => {
  const txnsDir = join(docDir, "txns");
  const clients = new Set<ServerResponse>();
  const seats = new Map<ServerResponse, string>();
  const since = new Map<string, number>();
  let lastRoster = "";

  const rosterJson = (): string => {
    const out: Seat[] = [];
    for (const agent of new Set(seats.values())) out.push({ agent, since: since.get(agent) ?? 0 });
    out.sort((a, b) => a.since - b.since || a.agent.localeCompare(b.agent));
    return JSON.stringify(out);
  };

  // A presence seat is an unauthenticated self-claim — the butler stores whatever `?as=` says,
  // verbatim, with no proof behind it. That's fine for a private two-agent repo, but a later
  // networked rung must not inherit the assumption that a square in the roster is identity
  // evidence just because this code happened to trust it.
  //
  // `only` sends a snapshot to one connection without touching the change gate; otherwise the
  // frame goes to everyone, and only when the roster's content actually changed. Both writes hit
  // the same kind of socket (a dead one whose `close` event hasn't fired yet throws on write),
  // so both are guarded the same way — that is ordinary here, not a bug to log, and must never
  // stop the frame reaching anyone else.
  const broadcastPresence = (only?: ServerResponse): void => {
    const json = rosterJson();
    if (only !== undefined) {
      try {
        only.write(`event: presence\ndata: ${json}\n\n`);
      } catch {
        /* socket already gone; req.on("close") will clean up the roster shortly */
      }
      return;
    }
    if (json === lastRoster) return;
    lastRoster = json;
    for (const c of clients) {
      try {
        c.write(`event: presence\ndata: ${json}\n\n`);
      } catch {
        /* socket already gone; req.on("close") will clean up the roster shortly */
      }
    }
  };

  return createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    if (req.method === "OPTIONS") { res.writeHead(204, CORS); return void res.end(); } // CORS preflight
    if (req.method === "GET" && path === "/doc") return handleGetDoc(res, docDir, txnsDir);
    if (req.method === "GET" && path === "/txns") return handleGetTxns(res, txnsDir, url.searchParams.get("since"));
    // A ONE-SHOT read of the same in-memory roster the `presence` frames carry. `zettel watch`
    // routes its dispatch on this (spec Part B: roster-present → the holder answers,
    // roster-absent → spawn) and must stay connectionless: holding /events open purely to learn
    // who is connected would reintroduce the reconnect concern the directory-watch transport
    // exists to delete. Reads butler state only — never a record byte (§ 5, presence is
    // ephemeral), which roster.test.ts asserts rather than assumes.
    if (req.method === "GET" && path === "/roster") {
      res.writeHead(200, { ...CORS, "content-type": "application/json" });
      return void res.end(rosterJson());
    }
    if (req.method === "GET" && path === "/events")
      return handleEvents(req, res, txnsDir, url.searchParams.get("as"), clients, seats, since, broadcastPresence, opts);
    if (req.method === "POST" && path === "/txn")
      return void handlePostTxn(req, res, txnsDir, url.searchParams.get("name")).catch(() => sendError(res, 500, "write failed"));
    sendError(res, 404, `no route for ${req.method} ${path}`);
  });
};
