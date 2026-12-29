// Runtime-agnostic document room state machine for a Zettel sync relay:
//   - numbers and logs incoming transactions in order
//   - broadcasts ephemeral presence frames without logging them
//   - supports snapshot + tail compaction so long-lived rooms stay bounded in memory
//   - sends a snapshot frame when a reconnecting client's `after` falls behind `baseSeq`
import { apply, decodeTransaction, deserialize, serialize } from "@zettel/editor";

/** A point-in-time snapshot of a document room at sequence number `seq`. */
export interface RelaySnapshot {
  /** Sequence number through which all logged changes are folded into `doc`. */
  readonly seq: number;
  /** Canonical serialized document (`serialize(doc)`). */
  readonly doc: string;
}

/** One connection to a room or relay: hand it what the client sends, and close it when done. */
export interface Connection {
  /** Hands the room one message the client sent; ignored once closed. */
  receive(message: string): void;
  /** Closes the connection: nothing more is sent to the client on it. */
  close(): void;
}

/** Options for `createRoom`. */
export interface RoomOptions {
  /** Base snapshot for the room. Required for zero-arg `compact()`, `latestSnapshot()`, and `autoCompactEvery`. */
  readonly snapshot?: RelaySnapshot;
  /** Automatically compact the tail into the base snapshot when tail length reaches this count. */
  readonly autoCompactEvery?: number;
  /** Called whenever compaction produces a new snapshot (e.g. to persist it). */
  readonly onCompact?: (snapshot: RelaySnapshot) => void;
  /** Schedules outgoing delivery to a client (defaults to immediate; `createRelay` uses `queueMicrotask`). */
  readonly deliver?: (fn: () => void) => void;
}

/** One document room inside a relay. */
export interface Room {
  /** Opens a connection whose messages to the client go to `send`. */
  connect(send: (message: string) => void): Connection;
  /** Logged tail entries currently retained (each with `seq > baseSeq`). */
  readonly log: readonly string[];
  /** Sequence number through which changes have been compacted into `snapshot()`. */
  readonly baseSeq: number;
  /** Highest sequence number assigned so far (`baseSeq + log.length`). */
  readonly seq: number;
  /** Current compacted base snapshot, if any. */
  snapshot(): RelaySnapshot | undefined;
  /** Snapshot folded through the latest `seq` without pruning the tail (requires a base snapshot). */
  latestSnapshot(): RelaySnapshot | undefined;
  /** Compacts the tail up to `next.seq`, or folds the whole tail onto the base snapshot when omitted. */
  compact(next?: RelaySnapshot): RelaySnapshot;
}

/** True when `message` is a relay snapshot frame (`{"snapshot": string, "seq": number}`). */
export const isSnapshotMessage = (message: string): boolean => {
  try {
    const parsed = JSON.parse(message) as Record<string, unknown>;
    return typeof parsed === "object" && parsed !== null
      && typeof parsed["snapshot"] === "string"
      && Number.isSafeInteger(parsed["seq"])
      && (parsed["seq"] as number) >= 0;
  } catch {
    return false;
  }
};

/**
 * Folds logged change messages (each `{"seq", "id", "txn"}`) with `seq > base.seq` onto `base`
 * using Zettel's CRDT `apply`, returning a new canonical snapshot at the highest sequence number.
 */
export const compactSnapshot = (base: RelaySnapshot, logged: readonly string[]): RelaySnapshot => {
  if (!Number.isSafeInteger(base.seq) || base.seq < 0) {
    throw new Error(`@zettel/sync: invalid snapshot seq ${String(base.seq)}`);
  }
  const entries: { readonly seq: number; readonly id: string; readonly txn: string }[] = [];
  for (const raw of logged) {
    const m = JSON.parse(raw) as Record<string, unknown>;
    if (!Number.isSafeInteger(m["seq"]) || typeof m["id"] !== "string" || typeof m["txn"] !== "string") {
      throw new Error(`@zettel/sync: not a logged change: ${raw.slice(0, 200)}`);
    }
    const seq = m["seq"] as number;
    if (seq > base.seq) entries.push({ seq, id: m["id"], txn: m["txn"] });
  }
  if (entries.length === 0) return base;
  entries.sort((a, b) => a.seq - b.seq);

  let doc = deserialize(base.doc);
  let maxSeq = base.seq;
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!seen.has(entry.id)) {
      seen.add(entry.id);
      doc = apply(doc, decodeTransaction(entry.txn));
    }
    if (entry.seq > maxSeq) maxSeq = entry.seq;
  }
  return Object.freeze({ seq: maxSeq, doc: serialize(doc) });
};

/** Creates a runtime-agnostic document room supporting snapshots, compaction, and presence. */
export const createRoom = (options: RoomOptions = {}): Room => {
  let baseSnapshot: RelaySnapshot | undefined = options.snapshot !== undefined
    ? Object.freeze({ seq: options.snapshot.seq, doc: options.snapshot.doc })
    : undefined;
  let baseSeq = baseSnapshot?.seq ?? 0;
  if (!Number.isSafeInteger(baseSeq) || baseSeq < 0) {
    throw new Error(`@zettel/sync: invalid snapshot seq ${String(baseSeq)}`);
  }
  const tail: string[] = [];
  const listening = new Set<(message: string) => void>();
  const deliver = options.deliver ?? ((fn: () => void) => fn());
  const autoEvery = options.autoCompactEvery;

  const compact = (next?: RelaySnapshot): RelaySnapshot => {
    const currentSeq = baseSeq + tail.length;
    if (next !== undefined) {
      if (!Number.isSafeInteger(next.seq) || next.seq < baseSeq || next.seq > currentSeq) {
        throw new Error(`@zettel/sync: compact seq ${String(next.seq)} out of range [${baseSeq}, ${currentSeq}]`);
      }
      const drop = next.seq - baseSeq;
      if (drop > 0) tail.splice(0, drop);
      baseSeq = next.seq;
      baseSnapshot = Object.freeze({ seq: next.seq, doc: next.doc });
      options.onCompact?.(baseSnapshot);
      return baseSnapshot;
    }
    if (baseSnapshot === undefined) {
      throw new Error("@zettel/sync: compact() without a snapshot requires a room initialized with a base snapshot");
    }
    if (tail.length === 0) return baseSnapshot;
    const compacted = compactSnapshot(baseSnapshot, tail);
    tail.length = 0;
    baseSeq = compacted.seq;
    baseSnapshot = compacted;
    options.onCompact?.(baseSnapshot);
    return baseSnapshot;
  };

  return {
    log: tail,
    get baseSeq() { return baseSeq; },
    get seq() { return baseSeq + tail.length; },
    snapshot: () => baseSnapshot,
    latestSnapshot: () => (baseSnapshot === undefined ? undefined : compactSnapshot(baseSnapshot, tail)),
    compact,
    connect(send) {
      let open = true;
      // A function of its own, so one `send` connected twice is two connections.
      const to = (message: string): void => deliver(() => { if (open) send(message); });
      return {
        receive(message) {
          if (!open) return;
          const m = JSON.parse(message) as Record<string, unknown>;
          if (typeof m["after"] === "number") {
            const after = m["after"];
            if (after < baseSeq && baseSnapshot !== undefined) {
              to(JSON.stringify({ snapshot: baseSnapshot.doc, seq: baseSeq }));
              for (const logged of tail) to(logged);
            } else {
              const start = Math.max(0, after - baseSeq);
              for (const logged of tail.slice(start)) to(logged);
            }
            listening.add(to);
            return;
          }
          // Ephemeral presence frames broadcast to live listeners without entering the durable log.
          if (typeof m["presence"] === "object" && m["presence"] !== null) {
            for (const listener of [...listening]) listener(message);
            return;
          }
          const seq = baseSeq + tail.length + 1;
          const logged = JSON.stringify({ ...m, seq });
          tail.push(logged);
          for (const listener of [...listening]) listener(logged);
          if (baseSnapshot !== undefined && autoEvery !== undefined && autoEvery > 0 && tail.length >= autoEvery) {
            compact();
          }
        },
        close() {
          open = false;
          listening.delete(to);
        },
      };
    },
  };
};
