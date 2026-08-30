// runner-verb.ts — the stock `zettel runner` daemon.
//
// The SECOND half of the RCE defense started in runner-wake.ts: `parseWake` is the grammar gate,
// this module is the exec gate. A wake that passes both still only ever reaches
// `spawn(argv[0], argv.slice(1), { env })` — an argv array, never a shell string, never
// `sh -c`. `{token}` placeholders in the configured exec template are substituted one-for-one
// into argv elements, so nothing a hostile field could contain is ever concatenated into
// anything a shell parses.
//
// This is also where dedupe/coalesce live, so the host (whatever calls this daemon's /wake) can
// fire on every event without reasoning about double-spawns itself: the daemon is the one place
// that knows what is already running.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { spawn as nodeSpawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { defaultConfigDir } from "./seat.ts";
import { parseWake, type ValidWake } from "./runner-wake.ts";

export type SpawnFn = (
  cmd: string, args: readonly string[], opts: { env: NodeJS.ProcessEnv },
) => {
  on(ev: "exit", cb: () => void): void;
  // Real `child_process.spawn` fires "error" (never "exit") when the binary itself cannot be
  // launched — ENOENT for a typo'd runner.json exec, EACCES, and the like. A spawner that only
  // listens for "exit" wedges `absorbed`'s entry forever for that seat on exactly the failure a
  // hand-edited exec template is most likely to produce.
  on(ev: "error", cb: (err: Error) => void): void;
};

export interface RunnerOpts {
  port?: number; configDir?: string | null; env?: NodeJS.ProcessEnv;
  log?: (line: string) => void; spawn?: SpawnFn;
}
export interface RunnerHandle { origin: string; port: number; stop: () => Promise<void>; }

const DEFAULT_EXEC = ["claude", "-p"];

// Per the design doc (§3, corrected): the dedupe map is an in-flight guard, not a ledger of the
// past. An (recordId,seat,file) entry is tied to the spawn that absorbed it and lives only while
// that spawn is alive — the in-flight guard makes re-sending safe DURING a spawn, and clearing
// the whole entry in `release()` makes it EFFECTIVE after one. A k3 with no live spawn behind it
// must never suppress: the record is the backstop (a wake that spawns again just re-triggers work
// an idempotent agent turn tolerates), so under-suppression is free and over-suppression silently
// loses a nudge. `ACTED_CAP` remains a belt bound on however many absorbed sets stay resident
// (one per in-flight seat, each capped by the wakes it happens to have coalesced) — FIFO eviction
// of the oldest still-live entry keeps memory flat under an unbounded run.
const ACTED_CAP = 1024;

const readExec = (configDir: string): readonly string[] => {
  try {
    const raw = JSON.parse(readFileSync(join(configDir, "runner.json"), "utf8")) as { exec?: unknown };
    if (Array.isArray(raw.exec) && raw.exec.every((s) => typeof s === "string") && raw.exec.length > 0) {
      return raw.exec as string[];
    }
  } catch { /* absent or malformed → default */ }
  return DEFAULT_EXEC;
};

const wakeEnv = (base: NodeJS.ProcessEnv, w: ValidWake): NodeJS.ProcessEnv => ({
  ...base,
  ZETTEL_RECORDID: w.recordId ?? "", ZETTEL_RECORD: w.record,
  ZETTEL_SEAT: w.seat, ZETTEL_FILE: w.file, ZETTEL_SEQ: w.seq === null ? "" : String(w.seq),
});

// Each `{token}` becomes exactly ONE argv element — never concatenated into a shell string.
const subst = (argv: readonly string[], w: ValidWake): string[] =>
  argv.map((a) => {
    switch (a) {
      case "{recordId}": return w.recordId ?? "";
      case "{record}": return w.record;
      case "{seat}": return w.seat;
      case "{file}": return w.file;
      case "{seq}": return w.seq === null ? "" : String(w.seq);
      default: return a;
    }
  });

// Printable, collision-safe key encodings. A template-literal join with a bare separator
// character is one typo away from an unprintable byte landing in source (which happened here
// once already — git then renders the file as opaque binary and the diff shows no readable
// history). JSON.stringify of a tuple has no such failure mode: every element is escaped, the
// array shape makes the field boundaries unambiguous, and the result is plain, greppable text.
// `recordId` is `null` for every unsigned record — falling back to `null` there collapses ALL
// unsigned records into one idempotency space, so a second unsigned record's wake for the same
// seat is silently coalesced away and never spawns. Fall back to `record` (the local name,
// always present, single-host) instead: signed records still key on their stable hash (surviving
// a rename), unsigned records disambiguate by name.
const K3 = (w: ValidWake): string => JSON.stringify([w.recordId ?? w.record, w.seat, w.file]); // dedupe
const K2 = (w: ValidWake): string => JSON.stringify([w.recordId ?? w.record, w.seat]);         // coalesce

/**
 * `zettel runner` — an opt-in HTTP daemon that receives a wake (POST /wake) and spawns the
 * configured agent CLI. Not part of any write path; a caller has to run this explicitly and
 * point a host's wake delivery at it.
 */
export const cmdRunner = async (opts: RunnerOpts = {}): Promise<RunnerHandle> => {
  const env = opts.env ?? process.env;
  const log = opts.log ?? ((l: string) => console.log(l));
  const spawnFn = opts.spawn ?? (nodeSpawn as unknown as SpawnFn);
  const configDir = opts.configDir ?? defaultConfigDir(env);
  const exec = readExec(configDir);

  // (recordId,seat) → the (recordId,seat,file) wakes its live spawn has absorbed. The presence of
  // a k2 entry IS the in-flight signal; there is no separate `inFlight` set to keep in sync with
  // it. `release()` (below) deletes the whole k2 entry, in one step, on the same spawn's "exit" or
  // "error" — that is what keeps a dead spawn's absorbed wakes from suppressing a re-send.
  const absorbed = new Map<string, Set<string>>();
  // Global FIFO order of every currently-resident (k2,k3) pair, oldest first — the ACTED_CAP belt
  // bound below. Under normal operation `release()` empties a k2's whole set as soon as its spawn
  // exits, so this rarely has anything to evict; it exists for the pathological case of many
  // seats' spawns staying in flight at once.
  const order: { k2: string; k3: string }[] = [];
  let resident = 0;

  const evictOverCap = (): void => {
    while (resident > ACTED_CAP && order.length > 0) {
      const oldest = order.shift()!;
      const set = absorbed.get(oldest.k2);
      if (set !== undefined && set.delete(oldest.k3)) {
        resident--;
        if (set.size === 0) absorbed.delete(oldest.k2);
      }
    }
  };

  const handle = (w: ValidWake): void => {
    const k3 = K3(w);
    const k2 = K2(w);
    const live = absorbed.get(k2);
    if (live !== undefined) {
      if (live.has(k3)) return;               // identical wake, already absorbed by the live spawn — no-op
      live.add(k3);                            // different file, same seat, spawn in flight — coalesce
      order.push({ k2, k3 });
      resident++;
      evictOverCap();
      return;
    }
    // No live spawn holds this seat: either genuinely fresh, or a re-send of a wake whose earlier
    // spawn already exited (unanswered or not) — either way it spawns.
    absorbed.set(k2, new Set([k3]));
    order.push({ k2, k3 });
    resident++;
    evictOverCap();
    const argv = subst(exec, w);
    // `argv` is never empty: DEFAULT_EXEC has two elements, and readExec only ever returns a
    // configured exec when its length is > 0 — `subst` preserves length one-for-one.
    const child = spawnFn(argv[0]!, argv.slice(1), { env: wakeEnv(env, w) });
    const release = (): void => {
      const set = absorbed.get(k2);
      if (set !== undefined) resident -= set.size;
      absorbed.delete(k2);
    };
    child.on("exit", release);
    // Without this, a typo'd runner.json (ENOENT) or a permission error never fires "exit" —
    // spawn's own contract is "error" instead — and the seat wedges: `absorbed` never clears for
    // it, so every future wake for that seat is silently coalesced forever and nothing ever spawns
    // for it again.
    child.on("error", (err) => {
      release();
      log(`runner: spawn failed for seat ${w.seat} (${argv[0]}): ${err.message}`);
    });
  };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST" || (req.url ?? "") !== "/wake") { res.statusCode = 404; res.end(); return; }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let parsed: unknown;
      try { parsed = JSON.parse(body); } catch { res.statusCode = 400; res.end("bad json"); return; }
      const w = parseWake(parsed);
      if (w === null) { log(`runner: rejected malformed wake (spawned nothing)`); res.statusCode = 422; res.end("rejected"); return; }
      handle(w);
      res.statusCode = 202; res.end("accepted");
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;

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

  return { origin, port, stop };
};
