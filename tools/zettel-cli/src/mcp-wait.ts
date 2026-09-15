import { createHash } from "node:crypto";
import type { OwedThread } from "@zettel/marginalia";

export interface WaitEvent extends OwedThread { readonly replyTo?: string }
export interface WaitResult { readonly event: WaitEvent | null; readonly cursor: string }
export interface WaitArgs {
  readonly dir: string;
  readonly seat: string;
  readonly since?: unknown;
  readonly maxSeconds?: unknown;
  readonly signal?: AbortSignal;
  readonly read: () => readonly WaitEvent[];
}

const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Caller-owned receipts, never an acknowledgement or a second record of work owed. */
export const createWaiters = () => {
  const active = new Map<string, Map<string, { since: number; check(): void; stop(): void }>>();
  // ponytail: host-lifetime history, like presence; a restarted host has no listening history.
  const history = new Map<string, Map<string, { lastListening: number; awayAt: number; timer?: ReturnType<typeof setTimeout> }>>();
  const listeners = new Map<string, Set<() => void>>();
  const broadcast = (dir: string): void => { for (const listener of listeners.get(dir) ?? []) listener(); };
  let closed = false;
  return {
    read: (dir: string) => [...(active.get(dir) ?? [])].map(([agent, claim]) => ({
      agent, since: claim.since, status: "listening" as const,
    })),
    availability: (dir: string) => [...(history.get(dir) ?? [])].map(([seat, last]) => ({
      seat, lastListening: last.lastListening,
      available: (active.get(dir)?.has(seat) ?? false) || Date.now() < last.awayAt,
    })),
    listening: (dir: string, seat: string): boolean => active.get(dir)?.has(seat) ?? false,
    subscribe: (dir: string, listener: () => void): (() => void) => {
      const set = listeners.get(dir) ?? new Set();
      listeners.set(dir, set);
      set.add(listener);
      return () => { set.delete(listener); if (set.size === 0) listeners.delete(dir); };
    },
    changed: (dir: string): void => {
      for (const claim of [...(active.get(dir)?.values() ?? [])]) claim.check();
    },
    close: (): void => {
      closed = true;
      for (const seats of [...active.values()]) for (const claim of [...seats.values()]) claim.stop();
      for (const seats of history.values()) for (const last of seats.values()) clearTimeout(last.timer);
    },
    wait: async (args: WaitArgs): Promise<WaitResult> => {
      if (closed) throw new Error("zettel_wait: this host stopped");
      const seconds = args.maxSeconds === undefined ? 45 : args.maxSeconds;
      if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0 || seconds > 45) {
        throw new Error("zettel_wait: maxSeconds must be a number from 0 to 45");
      }
      const scope = digest([args.dir, args.seat]);
      let seen: string[] = [];
      if (args.since !== undefined) {
        try {
          if (typeof args.since !== "string" || args.since.length > 128_000) throw new Error();
          const cursor = JSON.parse(Buffer.from(args.since, "base64url").toString("utf8"));
          if (cursor.v !== 1 || cursor.scope !== scope || !Array.isArray(cursor.seen)
            || cursor.seen.length > 1024 || !cursor.seen.every((key: unknown) => typeof key === "string" && /^[a-f0-9]{64}$/.test(key))) throw new Error();
          seen = cursor.seen;
        } catch {
          throw new Error("zettel_wait: invalid cursor for this record and seat; omit since to recover outstanding mentions");
        }
      }
      const encode = (keys: readonly string[]): string => Buffer.from(JSON.stringify({ v: 1, scope, seen: keys })).toString("base64url");
      const cursor = args.since as string | undefined ?? encode([]);
      const deliveredKeys = new Set(seen);
      if (args.signal?.aborted) throw new Error("zettel_wait: caller disconnected; retry with the same cursor");
      const seats = active.get(args.dir) ?? new Map();
      if (seats.has(args.seat)) throw new Error(`zettel_wait: ${args.seat} is already listening in this record`);
      active.set(args.dir, seats);
      return new Promise<WaitResult>((resolve, reject) => {
        let done = false;
        const finish = (result: WaitResult | Error): void => {
          if (done) return;
          done = true;
          clearInterval(poll);
          clearTimeout(deadline);
          args.signal?.removeEventListener("abort", abort);
          const last = history.get(args.dir)!.get(args.seat)!;
          last.lastListening = Date.now();
          last.timer = setTimeout(() => broadcast(args.dir), Math.max(0, last.awayAt - Date.now()));
          last.timer.unref?.();
          seats.delete(args.seat);
          if (seats.size === 0) active.delete(args.dir);
          broadcast(args.dir);
          if (result instanceof Error) reject(result); else resolve(result);
        };
        const check = (expired = false): void => {
          try {
            const rows = args.read().filter((row) => row.mentioned);
            const keys = rows.map((row) => digest([row.thread, row.lastReply]));
            const index = keys.findIndex((key) => !deliveredKeys.has(key));
            if (index !== -1) {
              const liveKeys = new Set(keys);
              const delivered = [...seen.filter((key) => liveKeys.has(key)), keys[index]!];
              if (delivered.length > 1024) throw new Error("zettel_wait: 1024 delivered mentions remain unanswered; answer them before waiting again");
              finish({ event: rows[index]!, cursor: encode(delivered) });
            } else if (expired) finish({ event: null, cursor });
          } catch (err) { finish(err instanceof Error ? err : new Error(String(err))); }
        };
        const abort = (): void => finish(new Error("zettel_wait: caller disconnected; retry with the same cursor"));
        // ponytail: one bounded poll per waiting request catches filesystem-only writes;
        // share a directory watcher if many simultaneous readers make scans measurable.
        const poll = setInterval(check, 1000);
        const deadline = setTimeout(() => check(true), seconds * 1000);
        const started = Date.now();
        const past = history.get(args.dir) ?? new Map();
        clearTimeout(past.get(args.seat)?.timer);
        past.set(args.seat, { lastListening: started, awayAt: started + seconds * 2000 });
        history.set(args.dir, past);
        seats.set(args.seat, { since: started, check, stop: () => finish(new Error("zettel_wait: this host stopped")) });
        args.signal?.addEventListener("abort", abort, { once: true });
        broadcast(args.dir);
        check(seconds === 0);
      });
    },
  };
};

export type Waiters = ReturnType<typeof createWaiters>;
