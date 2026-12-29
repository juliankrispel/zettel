// Zero-dependency Node HTTP + RFC 6455 WebSocket relay server for `@zettel/sync`.
//
// Routes each URL pathname to a document `Room`, streams transactions and ephemeral presence over
// WebSockets, serves point-in-time snapshots over HTTP (`GET /<room>?snapshot=1`), and exposes
// optional persistence hooks (`loadSnapshot`, `onCompact`) plus bounded-memory `autoCompactEvery`.
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { createRoom, type Connection, type RelaySnapshot, type Room, type RoomOptions } from "./room.js";

export type { Connection, RelaySnapshot, Room, RoomOptions };

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024; // 16 MiB

/** Options for `createRelayServer`. */
export interface RelayServerOptions {
  /** Maps an incoming HTTP/WS request to a room id; return `null` to reject with 403. */
  readonly roomId?: (req: IncomingMessage) => string | null;
  /** Loads an initial snapshot when a room is opened for the first time (sync or async). */
  readonly loadSnapshot?: (roomId: string) => RelaySnapshot | undefined | Promise<RelaySnapshot | undefined>;
  /** Called whenever a room compacts a new snapshot (e.g. persist to disk, SQLite, or Postgres). */
  readonly onCompact?: (roomId: string, snapshot: RelaySnapshot) => void | Promise<void>;
  /** Automatically compact a room's tail log once it reaches this many entries (requires a base snapshot). */
  readonly autoCompactEvery?: number;
  /** Maximum WebSocket message size in bytes (default 16 MiB). */
  readonly maxMessageBytes?: number;
  /** Optional existing Node `http.Server` to attach upgrade/request handlers to. */
  readonly server?: Server;
}

/** A running or ready-to-listen multi-room WebSocket relay server. */
export interface RelayServer {
  /** Underlying Node HTTP server. */
  readonly server: Server;
  /** Active rooms keyed by room id. */
  readonly rooms: ReadonlyMap<string, Room>;
  /** Gets or creates a room synchronously (e.g. to seed a snapshot or trigger `compact()`). */
  room(id: string, options?: RoomOptions): Room;
  /** Starts listening (defaults to port `0` on `127.0.0.1`) and resolves with the bound address. */
  listen(port?: number, host?: string): Promise<{ readonly port: number; readonly host: string; readonly url: string }>;
  /** Closes all active WebSocket connections and shuts down the HTTP server. */
  close(): Promise<void>;
}

const encodeFrame = (opcode: number, payload: Buffer): Buffer => {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
};

const closeFrame = (code: number): Buffer => {
  const payload = Buffer.alloc(2);
  payload.writeUInt16BE(code, 0);
  return encodeFrame(0x8, payload);
};

const defaultRoomId = (req: IncomingMessage): string => {
  const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
  return pathname.replace(/^\/+|\/+$/g, "") || "default";
};

/**
 * Creates a zero-dependency Node HTTP + WebSocket relay server for Zettel documents.
 *
 * - WebSocket connections on `/<roomId>` join that document's room and speak `@zettel/sync`'s
 *   JSON protocol (transactions, `{"after": n}`, snapshots, and ephemeral presence).
 * - `GET /<roomId>?snapshot=1` returns the room's latest JSON `RelaySnapshot` (`{ seq, doc }`)
 *   when a base snapshot exists, or `404` otherwise.
 * - `GET /health` returns `{ "ok": true, "rooms": <count> }`.
 */
export const createRelayServer = (options: RelayServerOptions = {}): RelayServer => {
  const maxBytes = options.maxMessageBytes ?? DEFAULT_MAX_BYTES;
  const resolveRoomId = options.roomId ?? defaultRoomId;
  const rooms = new Map<string, Room>();
  const loading = new Map<string, Promise<Room>>();
  const sockets = new Set<Duplex>();

  const makeRoom = (id: string, roomOpts: RoomOptions = {}): Room => {
    const merged: RoomOptions = {
      ...(options.autoCompactEvery !== undefined ? { autoCompactEvery: options.autoCompactEvery } : {}),
      ...roomOpts,
      onCompact: (snap) => {
        roomOpts.onCompact?.(snap);
        void options.onCompact?.(id, snap);
      },
    };
    const room = createRoom(merged);
    rooms.set(id, room);
    return room;
  };

  const getOrCreateSync = (id: string, roomOpts?: RoomOptions): Room =>
    rooms.get(id) ?? makeRoom(id, roomOpts);

  const getOrLoadRoom = (id: string): Promise<Room> => {
    const existing = rooms.get(id);
    if (existing !== undefined) return Promise.resolve(existing);
    const inflight = loading.get(id);
    if (inflight !== undefined) return inflight;
    const promise = Promise.resolve(options.loadSnapshot?.(id)).then((snapshot) => {
      loading.delete(id);
      return rooms.get(id) ?? makeRoom(id, snapshot !== undefined ? { snapshot } : {});
    }, (error) => {
      loading.delete(id);
      throw error;
    });
    loading.set(id, promise);
    return promise;
  };

  const handleHttp = (req: IncomingMessage, res: ServerResponse): void => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
      return;
    }
    if (req.method === "GET" && url.searchParams.get("snapshot") === "1") {
      const id = resolveRoomId(req);
      if (id === null) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "forbidden" }));
        return;
      }
      void getOrLoadRoom(id).then((room) => {
        const snap = room.latestSnapshot();
        if (snap === undefined) {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "no snapshot" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(snap));
      }, (error: unknown) => {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      });
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  };

  const server = options.server ?? createServer(handleHttp);
  if (options.server !== undefined) server.on("request", handleHttp);

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const upgrade = req.headers.upgrade?.toLowerCase();
    const key = req.headers["sec-websocket-key"];
    const id = resolveRoomId(req);
    if (upgrade !== "websocket" || typeof key !== "string" || id === null) {
      socket.write(id === null ? "HTTP/1.1 403 Forbidden\r\n\r\n" : "HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }

    const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    sockets.add(socket);

    const sendText = (text: string): void => {
      if (socket.writable && !socket.destroyed) socket.write(encodeFrame(0x1, Buffer.from(text, "utf8")));
    };

    let connection: Connection | undefined;
    let closed = false;
    const queued: string[] = [];

    const deliverIncoming = (text: string): void => {
      if (closed) return;
      if (connection !== undefined) connection.receive(text);
      else queued.push(text);
    };

    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      sockets.delete(socket);
      connection?.close();
      connection = undefined;
      queued.length = 0;
    };

    void getOrLoadRoom(id).then((room) => {
      if (closed) return;
      connection = room.connect(sendText);
      for (const msg of queued.splice(0)) {
        if (closed) break;
        connection.receive(msg);
      }
    }, () => {
      if (!closed && socket.writable) socket.write(closeFrame(1011));
      socket.destroy();
      cleanup();
    });

    let buf: Buffer = Buffer.alloc(0);
    const fragments: Buffer[] = [];
    let fragmentBytes = 0;

    const onData = (chunk: Buffer): void => {
      if (closed) return;
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const b0 = buf[0]!;
        const b1 = buf[1]!;
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        const len7 = b1 & 0x7f;

        let offset = 2;
        let payloadLen = len7;
        if (len7 === 126) {
          if (buf.length < 4) return;
          payloadLen = buf.readUInt16BE(2);
          offset = 4;
        } else if (len7 === 127) {
          if (buf.length < 10) return;
          const big = buf.readBigUInt64BE(2);
          if (big > BigInt(maxBytes)) {
            if (socket.writable) socket.write(closeFrame(1009));
            socket.end();
            cleanup();
            return;
          }
          payloadLen = Number(big);
          offset = 10;
        }

        if (payloadLen > maxBytes || fragmentBytes + payloadLen > maxBytes) {
          if (socket.writable) socket.write(closeFrame(1009));
          socket.end();
          cleanup();
          return;
        }

        const maskLen = masked ? 4 : 0;
        const frameLen = offset + maskLen + payloadLen;
        if (buf.length < frameLen) return;

        const payload = Buffer.from(buf.subarray(offset + maskLen, frameLen));
        if (masked) {
          const m0 = buf[offset]!, m1 = buf[offset + 1]!, m2 = buf[offset + 2]!, m3 = buf[offset + 3]!;
          for (let i = 0; i < payload.length; i++) {
            const k = i & 3;
            payload[i] = payload[i]! ^ (k === 0 ? m0 : k === 1 ? m1 : k === 2 ? m2 : m3);
          }
        }
        buf = buf.subarray(frameLen);

        if (opcode === 0x8) {
          if (socket.writable) socket.write(encodeFrame(0x8, payload.subarray(0, 2)));
          socket.end();
          cleanup();
          return;
        }
        if (opcode === 0x9) {
          if (socket.writable) socket.write(encodeFrame(0xA, payload));
          continue;
        }
        if (opcode === 0xA) continue;
        if (opcode === 0x1 || opcode === 0x0) {
          if (fin && fragments.length === 0) {
            deliverIncoming(payload.toString("utf8"));
          } else {
            fragments.push(payload);
            fragmentBytes += payload.length;
            if (fin) {
              const full = Buffer.concat(fragments).toString("utf8");
              fragments.length = 0;
              fragmentBytes = 0;
              deliverIncoming(full);
            }
          }
          continue;
        }
        if (socket.writable) socket.write(closeFrame(1003));
        socket.end();
        cleanup();
        return;
      }
    };

    socket.on("data", onData);
    socket.on("close", cleanup);
    socket.on("error", cleanup);
    if (head.length > 0) onData(head);
  });

  return {
    server,
    rooms,
    room: getOrCreateSync,
    listen(port = 0, host = "127.0.0.1") {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.off("error", reject);
          const addr = server.address() as AddressInfo;
          resolve({ port: addr.port, host: addr.address, url: `ws://${addr.address}:${addr.port}` });
        });
      });
    },
    close() {
      for (const s of [...sockets]) {
        if (s.writable) s.write(closeFrame(1001));
        s.destroy();
      }
      sockets.clear();
      return new Promise((resolve, reject) => {
        if (!server.listening) { resolve(); return; }
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
};
