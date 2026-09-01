import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { decideWake, type Wake } from "./decide.ts";
import { writabilityNotice } from "./writability.ts";
import { listTxnFiles, startFeed, type Feed } from "./seen.ts";
import { createQueue } from "./queue.ts";
import { fetchRoster, routeWake, type RosterRead } from "./dispatch.ts";
import { isMintableSeat } from "@zettel/collaboration/src/seat-grammar.ts";
import { suffixHint } from "../shelf.ts";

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

// The RESUME token's shape, named its own type on purpose: `Wake.seq` (decide.ts) is the
// transaction's Lamport seq, used with `read --since`, and it is a DIFFERENT counter from the
// butler's event-stream seq this anchor carries. `ResumeAnchor` cannot be constructed from a
// bare number, so a caller cannot typo one counter into the other's slot the way a shared `seq`
// field would invite.
export interface ResumeAnchor { readonly epoch: string; readonly seq: number; }

// Parses the `<epoch>.<streamSeq>` token `resumeTokenOf` prints, and only that shape: `epoch`
// may itself contain dots (it is an opaque butler-minted string, not guaranteed UUID-shaped
// forever), so this splits on the LAST dot rather than the first.
//
// The tail is checked against its SHAPE (`/^\d+$/`), not by handing it to `Number` and
// range-checking the result. `Number` accepts far more than digits — `Number("")` is `0`,
// `Number("0x10")` is `16`, `Number(" 7")` is `7`, `Number("1e3")` is `1000` — so a
// `Number.isInteger`/`>= 0` gate let a TRUNCATED token (`"<epoch>."`, tail `""`) through as a
// valid anchor at streamSeq 0, which is indistinguishable from a genuinely fresh stream: no
// refusal fires, and the butler replays its entire retained log for that seat. `/^\d+$/` accepts
// exactly the digit strings `resumeTokenOf` ever prints (`"0"` included — a butler with no
// events yet legitimately reports `hello.seq = 0`) and nothing `Number` would coerce.
export const parseResume = (token: string): ResumeAnchor | null => {
  const dot = token.lastIndexOf(".");
  const tail = token.slice(dot + 1);
  return dot <= 0 || !/^\d+$/.test(tail) ? null : { epoch: token.slice(0, dot), seq: Number(tail) };
};

// The grant a ONE-SHOT connection asks for, capped by the butler at 300000 regardless of what is
// requested here (Task 3). Chosen, not measured: long enough to cover an agent's own turnaround
// between `--next` exiting and the next `watch` reconnecting, short enough that a session that
// really did leave stops occupying the roster within a couple of minutes.
export const DEFAULT_GRACE_MS = 120_000;
// A resident watcher stays connected indefinitely, but its SEAT is only evidence while delivered
// work is acknowledged. The timer is armed by a wake, not by idle time; `answer --server` clears
// it through /seat/ack. Kept below the butler's 300s ceiling so a forgotten watcher self-heals.
export const DEFAULT_ATTENTION_LEASE_MS = 120_000;

export interface WatchOpts {
  readonly butler?: string | null;
  readonly dryRun?: boolean;
  readonly debounceMs?: number;
  readonly sweepMs?: number;
  readonly wakeOnAgents?: boolean;
  /**
   * Emit one JSON object per event on stdout instead of the prose line — for RESIDENT mode.
   * `--next` has always had this; the long-sitting mode did not, which is the gap this closes.
   */
  readonly json?: boolean;
  /** Where the JSON stream goes. Injected so a test never has to monkey-patch stdout. */
  readonly emit?: (line: string) => void;
  /**
   * Keystore root for the writability notice. Injected so a test can be hermetic: the default
   * reads the developer's REAL keystore, which would make "is this seat granted" depend on
   * whatever happens to be in `~/.local/share/zettel/keys` on the machine running the suite.
   * Read-only either way — the notice never mints (see writability.ts).
   */
  readonly keysRoot?: string;
  /** One-shot mode for agents: called with the first wake, then the watcher stops. */
  readonly onNext?: (wake: Wake) => void;
  /**
   * Resident host seam: called for a routed wake batch while this process still holds the seat.
   * `watch` itself still starts no process; only an explicit host supplies this callback.
   */
  readonly onWakes?: (wakes: readonly Wake[]) => void | Promise<void>;
  /** First confirmed live connection. Used by an explicit host before it reconciles backlog. */
  readonly onReady?: () => void;
  /** A terminal resident condition (seat refused or acknowledgement lease expired). */
  readonly onTerminal?: (error: Error) => void;
  readonly log?: (line: string) => void;
  /**
   * How long the butler should PARK this seat, in milliseconds, after this connection is
   * severed — rather than releasing it outright. Only ever CONSUMED when `onNext` is also set
   * (see `runWatch`'s own `graceMs` below): a resident watcher intends to stay, and asking for
   * grace it will never use would be a number with no meaning attached to it.
   */
  readonly graceMs?: number;
  /** Acknowledgement window for resident mode. Ignored by the one-shot form. */
  readonly residentLeaseMs?: number;
  /**
   * Where this stream picks up: the epoch and butler event-stream seq carried in a resume token
   * a PRIOR run printed (`resumeTokenOf`). Deliberately typed `ResumeAnchor`, not a bare number
   * or the transaction `seq` — see the comment on that type.
   */
  readonly resume?: ResumeAnchor;
  /** Called with this stream's resume token each time it advances, so a caller — the CLI printing
   *  a wake, or a test — can read the client's own word without reaching into the connection. */
  readonly onAnchor?: (token: string | null) => void;
  /** Injected so no test ever needs a butler. */
  readonly rosterOf?: (butler: string | null) => Promise<RosterRead>;
  /** Injected so tests can assert presence without opening a real SSE stream. */
  readonly presenceOf?: (butler: string | null, self: string, log: (line: string) => void) => Watcher;
}

export interface Watcher {
  stop(release?: boolean): void;
  /** Awaited GOODBYE for hosts: release the seat, then close presence. */
  leave?(): Promise<void>;
}

/** The client's own word about where it got to: `<epoch>.<streamSeq>`, or null before any hello
 *  has been seen. `streamSeq` is the BUTLER's event-stream seq — the same counter `since=`
 *  consumes on reconnect — never the transaction's Lamport `seq` (Wake.seq in decide.ts): mixing
 *  the two would hand a reader a cursor that means nothing to either `--resume` or `read
 *  --since`. */
export const resumeTokenOf = (stream: { cursor: number; epoch: string | null }): string | null =>
  stream.epoch === null ? null : `${stream.epoch}.${stream.cursor}`;

// `stop()` treats this as best effort for the generic doorbell; `leave()` exposes the same POST as
// an awaited operation for a host whose runtime death is a known GOODBYE, never a severance.
const releaseSeat = async (butler: string, seat: string): Promise<void> => {
  const response = await fetch(`${butler.replace(/\/$/, "")}/seat/release`, {
    method: "POST",
    body: JSON.stringify({ seat }),
    signal: AbortSignal.timeout(1500),
  });
  if (!response.ok) throw new Error(`seat release failed: HTTP ${response.status}`);
};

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
  /** Whose word bounded the drain (server.ts's own field of the same name). Absent means the
   *  connection was NOT anchored — a cold start with neither a client cursor nor a park to guess
   *  from — which is the one case where the disk-seed proxy below is still the best answer this
   *  process has. */
  readonly anchor?: "client" | "butler";
}

interface ButlerMentionEvent {
  readonly event: "mention";
  readonly seq: number;
  readonly file: string;
  readonly to: string;
  readonly mintingSeat: string | null;
}

interface ButlerLeaseExpiredEvent {
  readonly event: "lease-expired";
  readonly seq: number;
  readonly file: string;
  readonly seat: string;
}

type ButlerEvent = ButlerHelloEvent | ButlerTxnEvent | ButlerMentionEvent | ButlerLeaseExpiredEvent;

const eventPayload = (event: string, data: string, log: (line: string) => void): ButlerEvent | null => {
  if (event !== "hello" && event !== "txn" && event !== "mention" && event !== "lease-expired") return null;
  try {
    const payload = JSON.parse(data) as Record<string, unknown>;
    if (payload.event !== event) return null;
    if (typeof payload.seq !== "number" || !Number.isInteger(payload.seq)) return null;
    if (event === "hello") {
      if (typeof payload.epoch !== "string") return null;
      const rawAnchor = payload.anchor;
      const anchor = rawAnchor === "client" || rawAnchor === "butler" ? rawAnchor : undefined;
      // FAILS CLOSED, NOT SILENTLY: an unrecognized `anchor` value falls through to `undefined`
      // (unanchored) exactly like a genuinely absent one, and that fail-closed choice is correct
      // — it is the SAME conservative default a cold start already uses. But silent is not the
      // same as safe here: if the butler ever ships a THIRD anchor kind this client doesn't know
      // about yet, the visible symptom is identical to the founding defect this whole task
      // exists to fix — "stale mention replay ... ignoring" on a mention that should have woken
      // someone — with nothing in the log to say WHY. One line here is the difference between
      // that being a two-minute diagnosis and a re-run of Task 7's own investigation.
      if (rawAnchor !== undefined && anchor === undefined) {
        log(`hello carried an unrecognized anchor kind ${JSON.stringify(rawAnchor)} - treating as unanchored`);
      }
      return { event, seq: payload.seq, epoch: payload.epoch, ...(anchor === undefined ? {} : { anchor }) };
    }
    if (typeof payload.file !== "string") return null;
    if (event === "lease-expired") {
      if (typeof payload.seat !== "string") return null;
      return { event, seq: payload.seq, file: payload.file, seat: payload.seat };
    }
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

const parseFrame = (frame: string, log: (line: string) => void): ButlerEvent | null => {
  const event = frame.split("\n").find((l) => l.startsWith("event: "))?.slice("event: ".length).trim();
  const data = frame.split("\n").find((l) => l.startsWith("data: "))?.slice("data: ".length).trim();
  return event && data ? eventPayload(event, data, log) : null;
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

export const acknowledgeSeat = async (butler: string, seat: string, file: string): Promise<void> => {
  const res = await fetch(`${butler.replace(/\/$/, "")}/seat/ack`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ seat, file }),
    signal: AbortSignal.timeout(1500),
  });
  if (!res.ok) throw await responseError(res);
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
  graceMs: number,
  leaseMs: number,
  resume: ResumeAnchor | null,
  onAnchor: (token: string | null) => void,
  onReady: () => void,
  onTerminal: (error: Error) => void,
): Watcher => {
  const ac = new AbortController();
  let cursor = 0;
  let epoch: string | null = null;
  // CONSUMED THE MOMENT IT IS USED — success or failure — not merely "while epoch is still
  // null". The first version of this gated on `epoch !== null` alone: a hello updates `epoch`
  // locally, so a SUCCESSFUL connection naturally stopped resending `resume` on its own. But a
  // 409 (the butler saying "this anchor is unusable") is caught below and resets `cursor`/`epoch`
  // back to their cold-start values WITHOUT ever setting `epoch` — so `epoch !== null` stayed
  // false forever, and the exact anchor the butler just refused went straight back out on the
  // very next retry, and every retry after that: 409, 1s backoff, identical request, 409, forever
  // — `watch` never connects, no wake is ever delivered. Nulling `pendingResume` here, before the
  // request is even sent, means a refused (or otherwise failed) first attempt falls through to a
  // genuine cold start on retry, the same as if no `--resume` had been given at all.
  let pendingResume = resume;

  void (async () => {
    while (!ac.signal.aborted) {
      // PER CONNECTION ATTEMPT, not per process: a `let` declared inside this loop's body gets a
      // fresh binding every iteration, so a reconnect that lands cold (no hello anchor, or a 409)
      // cannot inherit `true` from a PRIOR connection that happened to be anchored. Set on the
      // hello frame below, and forced back to `false` on a 409 (an anchor the butler just refused
      // must never silently read as one it granted).
      let anchored = false;
      // Per connection attempt, same as `anchored`: whether THIS request asked to resume from an
      // epoch+seq. Compared against the hello below, because the two disagreeing is a diagnosis
      // nothing else can make -- see the log line there.
      let sentAnchor = false;
      // No `doc=`: the document is the `/<name>/` segment of the URL now, and the server chooses
      // the record from it before a seat claim is even considered. Sending a record's absolute
      // path to a server that already knows which record it is was the old way to prove we meant
      // this one, and there is nothing left for it to prove.
      const params = new URLSearchParams({ as: self });
      if (graceMs > 0) params.set("grace", String(graceMs));
      if (leaseMs > 0) params.set("lease", String(leaseMs));
      if (wakeOnAgents) params.set("wakeAgents", "1");
      if (epoch !== null) {
        params.set("since", String(cursor));
        params.set("epoch", epoch);
        sentAnchor = true;
      } else if (pendingResume !== null) {
        params.set("since", String(pendingResume.seq));
        params.set("epoch", pendingResume.epoch);
        pendingResume = null;
        sentAnchor = true;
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
            const event = parseFrame(frame, log);
            if (event === null) continue;
            if (event.event === "hello") {
              if (event.epoch !== epoch) {
                epoch = event.epoch;
                cursor = event.seq;
              }
              anchored = event.anchor !== undefined;
              // AN ANCHOR WE SENT AND DID NOT GET BACK IS A SILENT COLD START. The butler nulls a
              // `since` whose `epoch` it does not recognise (server.ts's `/events`) and the
              // resulting hello is byte-identical to one for a caller that sent no token at all,
              // so a pasted stale token -- yesterday's, or another butler's -- leaves exactly one
              // trace: "stale mention replay ... already on disk at start; ignoring", which names
              // the WRONG cause and reads like the defect this whole row exists to fix. Only this
              // process knows both halves (what it asked for, what came back), so only it can say
              // this. Same reasoning as the `unrecognized anchor kind` line above.
              if (sentAnchor && !anchored) {
                log(
                  "sent a resume anchor but hello came back unanchored - this butler does not know " +
                    "that epoch (it restarted, or the token is another butler's), so this connection " +
                    "is a COLD START: mentions already on disk stay suppressed",
                );
              }
              onAnchor(resumeTokenOf({ cursor, epoch }));
              onReady();
              continue;
            }
            if (event.event === "lease-expired") {
              const error = new Error(
                `presence lease expired: wake ${event.file} was not acknowledged; ` +
                  "this resident watcher is stopping so its open socket cannot claim attention",
              );
              log(error.message);
              ac.abort();
              onTerminal(error);
              return;
            }
            cursor = Math.max(cursor, event.seq);
            onAnchor(resumeTokenOf({ cursor, epoch }));
            if (event.event !== "mention" || event.to !== self) continue;
            // A REPLY THIS SEAT WROTE IS ITSELF A NEW FILE, and the butler addresses it back to
            // this seat: `offerTxn` (butler/src/server.ts) adds every THREAD SUBSCRIBER to a
            // txn's recipients without excluding the minting seat, so answering in a thread you
            // were mentioned in publishes `mention{to: self, mintingSeat: self}` for your own
            // file. Waking on that wakes you again, which writes another reply -- the runaway
            // decide.ts:47 calls "the only rule standing between the doorbell and a runaway",
            // which this path lacked. Two accidents used to hide it: `isAgentSeat` (false for a
            // seat with no "/", e.g. `claude-cowork`, and bypassed outright by
            // --wake-on-agents), and the disk seed -- which an ANCHORED drain now deliberately
            // outranks (below). Silent, like decide.ts's: your own writes are not traffic worth
            // narrating.
            if (event.mintingSeat === self) continue;
            if (!wakeOnAgents && isAgentSeat(event.mintingSeat)) {
              log(
                `mention from agent seat ${event.mintingSeat} - not auto-waking; ` +
                  `pass --wake-on-agents to change this [${event.file}]`,
              );
              continue;
            }
            // THE DISK SEED IS A PROXY. It answers "has this seat already heard this?" by asking
            // whether the file was on disk when this process started — correct at a cold start,
            // and strictly worse than a butler-supplied anchor whenever one exists: a mention that
            // lands during a park hits disk before the returning watcher's next process even
            // starts, so the proxy alone eats exactly the frames the park's retained-log drain was
            // built to redeliver (Task 7's founding defect). When the drain IS anchored, the
            // butler's own word is authoritative and the proxy stands down.
            //
            // This cannot double-wake: the drain window is (anchor, head]. Everything at or below
            // the anchor is by definition what this seat already heard, and is never sent — so
            // lifting the proxy here can only deliver the unheard tail, never resurrect the
            // archive.
            if (!anchored && seen.has(event.file)) {
              log(`stale mention replay for ${event.file} - already on disk at start; ignoring`);
              continue;
            }
            seen.add(event.file);
            // A butler MENTION FRAME carries the STREAM's event sequence, which is a different
            // counter from the transaction's Lamport `seq` — handing one over as the other would
            // give a reader a cursor that means nothing to `read --since`. So read the seq from
            // the file itself, which is on disk by the time the frame arrives.
            //
            // This path shipped as a flat `seq: null` and was wrong within the hour: whenever a
            // butler is connected — the ordinary case — every wake arrives HERE, so the cursor
            // was null exactly where it was needed. The tests missed it because they inject
            // `presenceOf` and drive the directory feed, never this branch. Gated now by a test
            // that drives the butler path specifically.
            onMention({
              file: event.file,
              from: event.mintingSeat ?? "unknown",
              seq: seqOfTxn(join(docDir, "txns"), event.file),
            });
          }
        }
      } catch (err) {
        if (!ac.signal.aborted) {
          if ((err as { status?: number }).status === 423) {
            const error = new Error(`seat claim refused at ${butler}: ${(err as Error).message}`);
            log(error.message);
            ac.abort();
            onTerminal(error);
            return;
          }
          log(`events unavailable at ${butler}: ${(err as Error).message}`);
          if ((err as { status?: number }).status === 409) {
            cursor = 0;
            epoch = null;
            // BELT AND BRACES, not load-bearing under today's PER-ITERATION `let anchored = false`
            // (declared at the top of the `while` body, above): the next loop iteration already
            // starts fresh regardless of this line, so on its own this assignment changes nothing
            // observable. Do not read it as evidence that `anchored` needs to survive across
            // connections, or as an argument for hoisting the declaration out of the loop — that
            // specific mutation is what watch-resume.test.ts's gate 4b (arm a) exists to catch,
            // and it stays caught precisely because the declaration is NOT hoisted. This line is
            // kept anyway as documentation-in-code for the rule it states: a refused resume anchor
            // must never silently read as one the butler granted. If a future refactor ever does
            // hoist the declaration, this is the one line standing between that refactor and a
            // 409 silently keeping the previous connection's anchor.
            anchored = false;
            log(`events anchor refused at ${butler} - reconnecting as a cold start`);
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
// The Lamport `seq` a transaction file declares, or null when it declares none we can trust.
//
// Null rather than a guess, every time it cannot be read: a fabricated cursor resumes a reader
// from the wrong place in silence, which is worse than telling them there is no cursor. An
// unreadable or half-written file is ordinary traffic here — `fs.watch` fires mid-write — so a
// failure is a null, never a throw that would take the doorbell down with it.
const seqOfTxn = (txnsDir: string, file: string): number | null => {
  try {
    const raw = (JSON.parse(readFileSync(join(txnsDir, file), "utf8")) as { seq?: unknown }).seq;
    return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
  } catch {
    return null;
  }
};

export const runWatch = (dir: string, self: string, opts?: WatchOpts): Watcher => {
  const txnsDir = join(dir, "txns");
  // An unusable record dir is the ONE fatal condition (spec, Part A). Without this the verb
  // cheerfully watches a path that does not exist — `listTxnFiles` swallows the readdir error and
  // returns [] — and sits there forever looking healthy. A doorbell wired to no door is exactly
  // the failure this whole slice exists to abolish, so it must be loud and immediate.
  if (!existsSync(join(dir, "base.json"))) {
    const hint = suffixHint(dir);
    throw new Error(hint === ""
      ? `no base.json in ${dir} — not a record directory`
      : `no base.json in ${dir}${hint}`);
  }
  if (!existsSync(txnsDir)) throw new Error(`no txns/ in ${dir} — not a record directory`);
  // In JSON mode stdout is a PAYLOAD, so it carries nothing but the event stream: every prose
  // line -- startup, skips, presence chatter -- moves to stderr. Same discipline as the staleness
  // warning and as `remove`'s echo: a consumer must never have to filter English out of a
  // machine-readable stream, and a human must never lose the sentence to get one.
  const log = opts?.log
    ?? ((l: string) => {
      const line = `zettel watch: ${l}`;
      if (opts?.json === true) console.error(line); else console.log(line);
    });
  const docDir = resolve(dir);
  const butler = opts?.butler ?? null;
  const rosterOf = opts?.rosterOf ?? fetchRoster;
  const wakeOnAgents = opts?.wakeOnAgents ?? false;
  // Resident mode's output becomes machine-readable, not just --next's. Until 2026-08-13 `--json`
  // applied ONLY to the one-shot form, so the mode an agent should use for a long sitting was the
  // one whose output could not be parsed and carried no cursor to resume from. A session that
  // wanted both presence and delivery therefore hand-rolled its own signal, and the one that did
  // dropped a mention. See docs/agent-presence.md and the watch design's gates 14 and 16.
  const emitJson = opts?.json ?? false;
  const emit = opts?.emit ?? ((line: string) => process.stdout.write(`${line}\n`));
  // Grace is a REQUEST FOR A RETURN, so only the one-shot form ever asks for it. A resident
  // watcher (no `onNext`) intends to stay for the sitting; granting it grace anyway would leave a
  // dead session's seat sitting in the roster for up to two minutes after it actually left, which
  // is a worse failure than the roster just showing it gone.
  const graceMs = opts?.onNext !== undefined ? (opts?.graceMs ?? DEFAULT_GRACE_MS) : 0;
  const leaseMs = opts?.onNext === undefined ? (opts?.residentLeaseMs ?? DEFAULT_ATTENTION_LEASE_MS) : 0;
  const resume = opts?.resume ?? null;
  const onAnchor = opts?.onAnchor ?? (() => {});
  let ready = false;
  const onReady = (): void => {
    if (ready) return;
    ready = true;
    opts?.onReady?.();
  };
  const onTerminal = opts?.onTerminal ?? (() => {});
  let stopped = false;
  let leaving: Promise<void> | null = null;
  let presence: Watcher = { stop: () => {} };
  let feed: Feed = { stop: () => {} };
  // `release` distinguishes an EXPLICIT GOODBYE (the default, and what a bare `.stop()` call —
  // an operator killing the process, `edit`'s shutdown path — means) from the DELIVERY exit,
  // which must NOT release: routing a wake is precisely the case the butler's park exists to
  // cover, and releasing there would hand the seat away the instant a wake arrives, before the
  // session that owns it has even read it.
  const stop = (release = true): void => {
    if (stopped) return;
    stopped = true;
    if (release && butler !== null) void releaseSeat(butler, self).catch(() => {
      // A generic watcher that cannot say goodbye is severed. Resident mode requests no park;
      // one-shot delivery calls stop(false) and deliberately keeps its bounded turnaround park.
    });
    feed.stop();
    presence.stop();
  };

  const leave = (): Promise<void> => {
    if (leaving !== null) return leaving;
    if (stopped) return Promise.resolve();
    stopped = true;
    // Stop accepting work first, but keep the presence socket open until the Butler has processed
    // the explicit release. This is its gate-5a "release before close" goodbye path.
    feed.stop();
    leaving = (async () => {
      try {
        if (butler !== null) await releaseSeat(butler, self);
      } finally {
        presence.stop();
      }
    })();
    return leaving;
  };

  // Both branches now end the same way: a line, and nothing else. The verb's whole output is what
  // it noticed and who it believes should answer — the acting is a human's.
  const dispatch = async (wakes: readonly Wake[]): Promise<void> => {
    const roster = await rosterOf(butler);
    const route = routeWake(self, roster, wakes);
    if (route.kind === "await") await opts?.onWakes?.(wakes);
    // WARN, NEVER SWALLOW. Computed once per dispatched batch (not per file event), and only
    // ever ADDED to the output: a seat that cannot write to this record still gets its mention,
    // because a mention that disappears because the recipient was not provisioned is the failure
    // this whole verb exists to prevent. See writability.ts for why this is not in decide.ts.
    const cannotWrite = writabilityNotice(docDir, self, opts?.keysRoot === undefined ? undefined : { keysRoot: opts.keysRoot });
    if (!emitJson) {
      log(route.line);
      if (cannotWrite !== null) log(cannotWrite);
      return;
    }
    // ONE OBJECT PER LINE, and the prose line rides inside it rather than being replaced: the
    // sentence is what a human debugging this at 2am reads, and dropping it to make room for
    // fields would trade a diagnosis for a schema. `seq` is the field that matters — the highest
    // one here is a cursor the reader can hand straight to `read --since`.
    const seqs = wakes.map((w) => w.seq).filter((n): n is number => n !== null);
    emit(JSON.stringify({
      event: route.kind === "await" ? "wake" : "unheld",
      dir: docDir,
      seat: self,
      wakes: wakes.map((w) => ({ file: w.file, from: w.from, seq: w.seq })),
      // Absent rather than zero when nothing carried a seq: a cursor of 0 would silently resume
      // from the beginning of the record, which is the wrong answer confidently given.
      ...(seqs.length === 0 ? {} : { seq: Math.max(...seqs) }),
      line: route.line,
      // Absent when the seat CAN write, so a reader tests presence rather than comparing against
      // a sentinel — and an older consumer that never looks for the field is unaffected.
      ...(cannotWrite === null ? {} : { cannotWrite }),
    }));
  };

  const queue = createQueue(dispatch, { debounceMs: opts?.debounceMs ?? 250 });
  // SEEDED from what is already on disk: the doorbell answers what arrives, never the archive.
  const seen = new Set(listTxnFiles(txnsDir));
  let eventDispatch = Promise.resolve();
  const routeEvent = (wake: Wake): void => {
    if (stopped) return;
    if (opts?.onNext !== undefined) {
      // STOP FIRST, THEN PRINT — the order is load-bearing, not tidiness. `onNext` is the CLI's
      // `printWake`, which loads the record and reads threads synchronously before its first
      // `await`: seconds of blocked event loop on a large record. With the socket still open, the
      // butler goes on writing every event published in that window into it, a write into a peer
      // that has not closed does not throw, and the watermark the butler samples when the socket
      // finally closes therefore counts them all as HEARD. They fall outside `(watermark, head]`
      // for ever, so a token-less return — the common path, per the spec's Amendment 4 — never
      // hears about them. Closing first makes the watermark a snapshot taken BEFORE the blocking
      // work, so anything published during the print is genuinely `> watermark` and is drained on
      // return. Nothing in `printWake` needs this connection: it reads the record from disk and
      // POSTs `/working` over a separate request.
      stop(false); // delivery, not a goodbye — the butler parks this seat, it does not release it
      opts.onNext(wake);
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
        : connectButlerEvents(
            butler, docDir, self, wakeOnAgents, seen, routeEvent, log,
            graceMs, leaseMs, resume, onAnchor, onReady, onTerminal,
          );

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
                stop(false); // delivery, not a goodbye — same rule as the butler SSE path above
                opts.onNext(wake); // and stopped first for the same reason: see routeEvent
                return;
              }
              if (wake) queue.add(wake);
            } catch (err) {
              log(`skipped ${file}: ${(err as Error).message}`);
            }
          },
          { sweepMs: opts?.sweepMs ?? 2000 },
        );
  if (butler === null || opts?.presenceOf !== undefined) onReady();
  log(`watching ${txnsDir} as ${self} (${seen.size} txns already present, none will be answered)`);

  return {
    stop,
    leave,
  };
};
