// A relay in memory, and a network that is bad at carrying messages to and from it, for tests and
// demos.
import { createRoom, type Connection, type RelaySnapshot, type Room, type RoomOptions } from "./room.js";

export type { Connection, RelaySnapshot };

/** A relay: `connect` takes what sends to the client and returns the connection. */
export type Relay = Room;

/** Options for `createRelay`. */
export type RelayOptions = Omit<RoomOptions, "deliver">;

/** A relay in memory. A connection is sent changes once it has said hello; it is sent the logged
 *  ones after the number it gives, then each new one. Like a relay over a network, it never
 *  answers at once: what it sends is delivered on a microtask, in order. */
export const createRelay = (options: RelayOptions = {}): Relay =>
  createRoom({ ...options, deliver: queueMicrotask });

/** One client's end of a `faultyNetwork`. */
export interface Plug {
  /** Opens a new connection to the relay, closing any before it, and returns what sends on it. */
  connect(): (message: string) => void;
  /** Closes the connection. What is in flight to or from it is lost, and what is sent on it after
   *  is dropped. */
  disconnect(): void;
}

/** A network that holds messages until a test delivers them, as `faultyNetwork` makes it. */
export interface FaultyNetwork {
  /** A client's end: `receive` is handed what the relay sends it. */
  plug(receive: (message: string) => void): Plug;
  /** Delivers one message in flight, if any; returns whether it did. */
  step(): boolean;
  /** Delivers until nothing is in flight. `faults: false` delivers everything in order, once. */
  run(options?: { readonly faults?: boolean }): Promise<void>;
  /** How many messages the network has dropped and duplicated so far. */
  faults(): { dropped: number; duplicated: number };
}

/**
 * A network between clients and `relay` that holds every message until `step` or `run` delivers
 * it. Messages to the relay arrive in the order sent, as on one socket, and are lost only with
 * their connection; some arrive twice (`duplicate`). Messages from the relay may arrive out of
 * order (`reorder`), twice, or not at all (`drop`): a client gets a dropped one back only when it
 * reconnects. Faults are drawn from `seed`, so a run repeats.
 */
export const faultyNetwork = (
  relay: Relay,
  options: { readonly seed: number; readonly drop?: number; readonly duplicate?: number; readonly reorder?: boolean },
): FaultyNetwork => {
  let state = options.seed >>> 0;
  const random = (): number => { // mulberry32
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const counts = { dropped: 0, duplicated: 0 };
  interface Line {
    readonly toRelay: string[];
    readonly toClient: string[];
    readonly connection: Connection;
    readonly receiving: (message: string) => void;
  }
  const lines: Line[] = [];

  const deliver = (faults: boolean): boolean => {
    const busy = lines.filter((l) => l.toRelay.length + l.toClient.length > 0);
    if (busy.length === 0) return false;
    const line = busy[Math.floor(random() * busy.length)]!;
    const up = line.toClient.length === 0 || (line.toRelay.length > 0 && random() < 0.5);
    const queue = up ? line.toRelay : line.toClient;
    const at = !up && faults && options.reorder ? Math.floor(random() * queue.length) : 0;
    const message = queue[at]!;
    if (faults && random() < (options.duplicate ?? 0)) counts.duplicated++; // it stays in flight
    else queue.splice(at, 1);
    if (!up && faults && random() < (options.drop ?? 0)) { counts.dropped++; return true; }
    if (up) line.connection.receive(message);
    else line.receiving(message);
    return true;
  };

  return {
    plug(receive) {
      let current: Line | undefined;
      const disconnect = (): void => {
        if (current === undefined) return;
        current.connection.close();
        lines.splice(lines.indexOf(current), 1);
        current = undefined;
      };
      return {
        connect() {
          disconnect();
          const toClient: string[] = [];
          const line: Line = { toRelay: [], toClient, connection: relay.connect((m) => toClient.push(m)), receiving: receive };
          lines.push(line);
          current = line;
          return (message) => { if (current === line) line.toRelay.push(message); };
        },
        disconnect,
      };
    },
    step: () => deliver(true),
    async run(o) {
      for (;;) {
        while (deliver(o?.faults ?? true));
        await new Promise((done) => setTimeout(done, 0)); // what the relay has yet to hand over
        if (lines.every((l) => l.toRelay.length + l.toClient.length === 0)) return;
      }
    },
    faults: () => ({ ...counts }),
  };
};
