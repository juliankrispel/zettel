import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { decideWake, type Wake } from "./decide.ts";
import { listTxnFiles, startFeed, type Feed } from "./seen.ts";
import { createQueue } from "./queue.ts";
import { fetchRoster, routeWake, type RosterRead } from "./dispatch.ts";
import { isMintableSeat } from "../../../collab-proto/src/seat-grammar.ts";

// DESCOPED 2026-07-28, Julian's merge ruling for `claude/gate-practice`, superseding "spawn behind
// an opt-in flag": the spawn path is gone — `defaultSpawn`, the tool allowlist, the seatbelt
// profile that confined it, and all of their gates. `watch` notices, decides, debounces and routes;
// the roster-absent branch says so and stops. Nothing this verb does now starts a process.
//
// The reasoning, recorded because a later reader will otherwise try to add it back: a spawn turns a
// mention into remote code execution — anyone who can write a txn into the directory, including a
// `git pull`, could trigger it — and every mechanism tried for containing that either failed to
// contain or bought the containment at a price that kept growing (the seatbelt profile ended up
// needing the keychain to let a session authenticate at all). Deleting the surface is the only
// version of this with nothing left to verify. Scope ruling:
// `docs/agent-presence.md` § 8.
export interface WatchOpts {
  readonly butler?: string | null;
  readonly dryRun?: boolean;
  readonly debounceMs?: number;
  readonly sweepMs?: number;
  readonly wakeOnAgents?: boolean;
  /** One-shot mode for agents: called with the first wake, then the watcher stops. */
  readonly onNext?: (wake: Wake) => void;
  readonly log?: (line: string) => void;
  /** Injected so no test ever needs a butler. */
  readonly rosterOf?: (butler: string | null) => Promise<RosterRead>;
  /** Injected so tests can assert presence without opening a real SSE stream. */
  readonly presenceOf?: (butler: string | null, self: string, log: (line: string) => void) => Watcher;
}

export interface Watcher {
  stop(): void;
}

interface ButlerTxnEvent {
  readonly event: "txn";
  readonly seq: number;
  readonly file: string;
  readonly mintingSeat: string | null;
}

interface ButlerHelloEvent {
  readonly event: "hello";
  readonly seq: number;
  readonly epoch: string;
}

interface ButlerMentionEvent {
  readonly event: "mention";
  readonly seq: number;
  readonly file: string;
  readonly to: string;
  readonly mintingSeat: string | null;
}

type ButlerEvent = ButlerHelloEvent | ButlerTxnEvent | ButlerMentionEvent;

const eventPayload = (event: string, data: string): ButlerEvent | null => {
  if (event !== "hello" && event !== "txn" && event !== "mention") return null;
  try {
    const payload = JSON.parse(data) as Record<string, unknown>;
    if (payload.event !== event) return null;
    if (typeof payload.seq !== "number" || !Number.isInteger(payload.seq)) return null;
    if (event === "hello") {
      if (typeof payload.epoch !== "string") return null;
      return { event, seq: payload.seq, epoch: payload.epoch };
    }
    if (typeof payload.file !== "string") return null;
    if (payload.mintingSeat !== null && typeof payload.mintingSeat !== "string") return null;
    if (event === "mention") {
      if (typeof payload.to !== "string") return null;
      return { event, seq: payload.seq, file: payload.file, to: payload.to, mintingSeat: payload.mintingSeat };
    }
    return { event, seq: payload.seq, file: payload.file, mintingSeat: payload.mintingSeat };
  } catch {
    return null;
  }
};

const framesOf = (chunked: string): { frames: string[]; rest: string } => {
  const parts = chunked.split("\n\n");
  return { frames: parts.slice(0, -1), rest: parts.at(-1) ?? "" };
};

const parseFrame = (frame: string): ButlerEvent | null => {
  const event = frame.split("\n").find((l) => l.startsWith("event: "))?.slice("event: ".length).trim();
  const data = frame.split("\n").find((l) => l.startsWith("data: "))?.slice("data: ".length).trim();
  return event && data ? eventPayload(event, data) : null;
};

const responseError = async (res: Response): Promise<Error & { status?: number }> => {
  let err: Error & { status?: number };
  try {
    const body = await res.json() as { error?: unknown };
    err = typeof body.error === "string" ? new Error(`HTTP ${res.status}: ${body.error}`) : new Error(`HTTP ${res.status}`);
  } catch {
    err = new Error(`HTTP ${res.status}`);
  }
  err.status = res.status;
  return err;
};

const connectPresence = (butler: string | null, self: string, log: (line: string) => void): Watcher => {
  if (butler === null) return { stop: () => {} };
  const ac = new AbortController();
  void (async () => {
    try {
      const res = await fetch(`${butler.replace(/\/$/, "")}/events?as=${encodeURIComponent(self)}`, {
        signal: ac.signal,
      });
      if (!res.ok || !res.body) return;
      const reader = res.body.getReader();
      for (;;) {
        const { done } = await reader.read();
        if (done) return;
      }
    } catch (err) {
      if (!ac.signal.aborted) log(`presence unavailable at ${butler}: ${(err as Error).message}`);
    }
  })();
  return { stop: () => ac.abort() };
};

const connectButlerEvents = (
  butler: string,
  docDir: string,
  self: string,
  wakeOnAgents: boolean,
  seen: Set<string>,
  onMention: (wake: Wake) => void,
  log: (line: string) => void,
): Watcher => {
  const ac = new AbortController();
  let cursor = 0;
  let epoch: string | null = null;

  void (async () => {
    while (!ac.signal.aborted) {
      const params = new URLSearchParams({ as: self, doc: docDir });
      if (epoch !== null) {
        params.set("since", String(cursor));
        params.set("epoch", epoch);
      }
      try {
        const res = await fetch(`${butler.replace(/\/$/, "")}/events?${params}`, { signal: ac.signal });
        if (!res.ok) throw await responseError(res);
        if (!res.body) throw new Error(`HTTP ${res.status}`);
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const parsed = framesOf(buf);
          buf = parsed.rest;
          for (const frame of parsed.frames) {
            const event = parseFrame(frame);
            if (event === null) continue;
            if (event.event === "hello") {
              if (event.epoch !== epoch) {
                epoch = event.epoch;
                cursor = event.seq;
              }
              continue;
            }
            cursor = Math.max(cursor, event.seq);
            if (event.event !== "mention" || event.to !== self) continue;
            if (!wakeOnAgents && isAgentSeat(event.mintingSeat)) {
              log(
                `mention from agent seat ${event.mintingSeat} - not auto-waking; ` +
                  `pass --wake-on-agents to change this [${event.file}]`,
              );
              continue;
            }
            // The doorbell answers what arrives, never the archive. This is the
            // same seeded set the fs fallback owns; replayed butler frames must
            // not wake twice, whether they are startup archive or reconnect gap-fill.
            if (seen.has(event.file)) {
              log(`stale mention replay for ${event.file} - already on disk at start; ignoring`);
              continue;
            }
            seen.add(event.file);
            onMention({ file: event.file, from: event.mintingSeat ?? "unknown" });
          }
        }
      } catch (err) {
        if (!ac.signal.aborted) {
          if ((err as { status?: number }).status === 423) {
            log(`seat claim refused at ${butler}: ${(err as Error).message}`);
            ac.abort();
            return;
          }
          log(`events unavailable at ${butler}: ${(err as Error).message}`);
          if ((err as { status?: number }).status === 409) {
            cursor = 0;
            epoch = null;
          }
        }
      }
      if (!ac.signal.aborted) await new Promise((r) => setTimeout(r, 1000));
    }
  })();

  return { stop: () => ac.abort() };
};

const isAgentSeat = (seat: string | null): seat is string =>
  seat !== null && seat.includes("/") && isMintableSeat(seat);

// The doorbell: notice → decide → debounce → route. Each step lives in its own module; this only
// wires them, which is deliberate — the wiring is the part no headless test can fully cover, so
// there should be as little of it as possible (the row-9 lesson: a pin can guard an extracted
// function while the call site quietly reintroduces the bug).
export const runWatch = (dir: string, self: string, opts?: WatchOpts): Watcher => {
  const txnsDir = join(dir, "txns");
  // An unusable record dir is the ONE fatal condition (spec, Part A). Without this the verb
  // cheerfully watches a path that does not exist — `listTxnFiles` swallows the readdir error and
  // returns [] — and sits there forever looking healthy. A doorbell wired to no door is exactly
  // the failure this whole slice exists to abolish, so it must be loud and immediate.
  if (!existsSync(join(dir, "base.json"))) throw new Error(`no base.json in ${dir} — not a record directory`);
  if (!existsSync(txnsDir)) throw new Error(`no txns/ in ${dir} — not a record directory`);
  const log = opts?.log ?? ((l: string) => console.log(`zettel watch: ${l}`));
  const docDir = resolve(dir);
  const butler = opts?.butler ?? null;
  const rosterOf = opts?.rosterOf ?? fetchRoster;
  const wakeOnAgents = opts?.wakeOnAgents ?? false;
  let stopped = false;
  let presence: Watcher = { stop: () => {} };
  let feed: Feed = { stop: () => {} };
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    feed.stop();
    presence.stop();
  };

  // Both branches now end the same way: a line, and nothing else. The verb's whole output is what
  // it noticed and who it believes should answer — the acting is a human's.
  const dispatch = async (wakes: readonly Wake[]): Promise<void> => {
    const roster = await rosterOf(butler);
    log(routeWake(self, roster, wakes).line);
  };

  const queue = createQueue(dispatch, { debounceMs: opts?.debounceMs ?? 250 });
  // SEEDED from what is already on disk: the doorbell answers what arrives, never the archive.
  const seen = new Set(listTxnFiles(txnsDir));
  let eventDispatch = Promise.resolve();
  const routeEvent = (wake: Wake): void => {
    if (opts?.onNext !== undefined) {
      opts.onNext(wake);
      stop();
      return;
    }
    eventDispatch = eventDispatch
      .then(() => dispatch([wake]))
      .catch((err) => log(`dispatch failed for ${wake.file}: ${(err as Error).stack ?? (err as Error).message}`));
  };
  presence =
    opts?.presenceOf !== undefined
      ? opts.presenceOf(butler, self, log)
      : butler === null
        ? connectPresence(butler, self, log)
        : connectButlerEvents(butler, docDir, self, wakeOnAgents, seen, routeEvent, log);

  feed =
    butler !== null && opts?.presenceOf === undefined
      ? { stop: () => {} }
      : startFeed(
          txnsDir,
          seen,
          (file) => {
            // Guarded per file. `watch` is the CLI's first long-running verb, and index.ts's single
            // synchronous try/catch cannot catch anything thrown from a watcher callback — a doorbell
            // that dies silently is worse than no doorbell. A read failure here is ordinary traffic
            // too: fs.watch fires on files that are still being written.
            try {
              const json = readFileSync(join(txnsDir, file), "utf8");
              const wake = decideWake(file, json, self);
              if (wake && opts?.onNext !== undefined) {
                opts.onNext(wake);
                stop();
                return;
              }
              if (wake) queue.add(wake);
            } catch (err) {
              log(`skipped ${file}: ${(err as Error).message}`);
            }
          },
          { sweepMs: opts?.sweepMs ?? 2000 },
        );
  log(`watching ${txnsDir} as ${self} (${seen.size} txns already present, none will be answered)`);

  return {
    stop,
  };
};
