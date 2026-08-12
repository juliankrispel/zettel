import { get, type ClientRequest, type IncomingMessage } from "node:http";
import type { ButlerLockInfo } from "../../butler/src/lock.ts";

// THE HOLD. `zettel edit` used to DECIDE which butler it would use (a PID-only lock read) and
// then, seconds later -- surface spawn, esbuild bundle, browser launch -- something else would
// finally connect. Row 38 gave butlers an idle countdown, so those seconds became a window in
// which the chosen butler could exit, leaving `edit` printing a URL for a process that was gone.
//
// This module deletes the window rather than shrinking it: the reuse decision IS the connection.
// `edit` learns which butler it is using by successfully holding a client against it, so there is
// no earlier moment at which it could have "decided" and no later moment at which holding begins.
//
// Spec: docs/superpowers/specs/2026-08-11-edit-holds-its-butler-design.md

/**
 * How long to wait for `hello` before giving up.
 *
 * Justified, not picked. `hello` is written in the same synchronous block as `registerClient`
 * (tools/butler/src/server.ts:326-328), so a healthy butler's hello latency is the local
 * round-trip -- milliseconds. 5s is margin over a mechanism-bounded quantity, three orders of
 * magnitude clear of it, not a tuning guess about a variable load. It is a backstop for a
 * process wedged mid-startup or a non-butler squatting the port, and `timeoutMs` is a parameter
 * so tests can drive it rather than sleep through it.
 */
export const HOLD_TIMEOUT_MS = 5_000;

/**
 * Why a hold could not be taken. Deliberately the same four words `RosterFailure`
 * (src/watch/dispatch.ts) uses for the same four states, so the two absences read alike to a
 * human meeting them. It is a separate type rather than an import because the wire paths differ
 * -- the roster reads with `fetch` (errors arrive wrapped in `cause`), the hold with `node:http`
 * (errors arrive as `err.code`) -- and a shared type would imply a shared classifier that does
 * not exist. `no-butler` has no analogue here: a hold is only ever attempted against a URL.
 */
export type HoldFailure = "refused" | "vanished" | "timeout" | "unusable";

export interface Held {
  /** Close our client. Idempotent, and never reported through `onLost`. */
  readonly release: () => void;
  /**
   * Register the one callback for "the butler went away". Fires at most once.
   *
   * If the loss already landed before this is called, the callback fires immediately with the
   * remembered reason -- registration is not a race against the wire. A caller that spawns a
   * bundler and a browser before it ever calls `onLost` (seconds, not microseconds) must not lose
   * a loss that arrived during that window.
   */
  readonly onLost: (cb: (reason: string) => void) => void;
}

export type Hold =
  | { readonly ok: true; readonly held: Held }
  | { readonly ok: false; readonly failure: HoldFailure; readonly reason: string };

// ECONNRESET is not ECONNREFUSED and must not be rendered as it: a connection the kernel already
// accepted, then torn down, is a different wire-level fact from one refused at connect time. The
// same distinction dispatch.ts draws between `refused` and `vanished`, for the same reason.
const causeOf = (err: NodeJS.ErrnoException): HoldFailure =>
  err.code === "ECONNREFUSED" ? "refused"
  : err.code === "ECONNRESET" || err.code === "ECONNABORTED" ? "vanished"
  : "unusable";

/**
 * Open a SEATLESS client against `butlerUrl`'s /events and resolve once butler has counted it.
 *
 * Seatless is load-bearing, not incidental: `handleEvents` passes `claimsSeat ? as : null` to
 * `registerClient` (server.ts:328), so a connection with no `?as=` counts toward the client set
 * that gates idle-exit while taking no roster seat. `zettel watch`'s dispatch routes on the
 * presence roster, so a seat held by something that will never read makes the watcher stand down
 * and spawn nobody -- presence as a black hole that reports success. `edit`'s hold must never
 * become a presence. The seat in `edit`'s URL belongs to the browser page.
 */
export const holdButler = (butlerUrl: string, timeoutMs: number = HOLD_TIMEOUT_MS): Promise<Hold> =>
  new Promise<Hold>((resolveHold) => {
    const url = `${butlerUrl.replace(/\/$/, "")}/events`;

    let settled = false;
    let released = false;
    let lostFired = false;
    // Remembered, not just latched: a loss can land seconds before anyone calls onLost (Task 3
    // registers it only after awaiting Promise.all on an esbuild bundle and a browser launch), and
    // there is no second wire event coming to redeliver it. `lostFired` alone answered "has this
    // already happened", which was enough to enforce at-most-once but not enough to answer WHAT
    // happened to a caller who asks later -- so onLost must reconstruct the answer, not just the
    // fact, from what `lose()` leaves behind here.
    let lostReason: string | null = null;
    let lostCb: ((reason: string) => void) | null = null;

    // Nothing on `req` can fire before this executor returns, so every handler below is attached
    // after all of these are initialised.
    const req: ClientRequest = get(url, { headers: { accept: "text/event-stream" } });

    const fail = (failure: HoldFailure, reason: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      resolveHold({ ok: false, failure, reason });
    };

    const succeed = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // THE UNREF. The hold must never be the reason `zettel edit` is still running: a SIGKILLed
      // `edit` then takes this socket down with the process, butler sees the close, and the idle
      // countdown resumes. That is row 38's property surviving by construction rather than by
      // anyone remembering to call release() on the way out.
      //
      // DEVIATION FROM BRIEF (see task-1-report.md Step 5/6): the brief places this call in a
      // `req.on("socket", (s) => s.unref())` handler, fired the instant the socket is assigned --
      // before the TCP handshake completes. Measured: with nothing else pinning the event loop (the
      // `hold-unref-driver.ts` scenario this exact line exists to gate), that handler unrefs before
      // the response ever arrives, and a bare Node process exits at that point (code 13, "Detected
      // unsettled top-level await") without ever seeing the hello frame -- so the driver test failed
      // deterministically, not on the deliberate mutation. Unref belongs to the HELD steady state,
      // not the connecting one: while we are still waiting to be counted, we want the process to
      // stay alive to complete that handshake (bounded by `timeoutMs` either way); once `succeed()`
      // runs we have our receipt and are purely watching for loss, which is when giving the socket
      // back to a caller's own idle-exit is correct.
      req.socket?.unref();
      resolveHold({ ok: true, held: { release, onLost } });
    };

    // At most once, ever, and never for a connection we closed ourselves. Both guarantees live
    // here rather than at each call site, because a dropped stream can raise `end`, `close` and
    // `error` for one event and a caller must hear one loss.
    const lose = (reason: string): void => {
      if (released || lostFired || !settled) return;
      lostFired = true;
      lostReason = reason;
      lostCb?.(reason);
    };

    const release = (): void => {
      if (released) return;
      released = true;
      req.destroy();
    };

    // A loss that already landed is delivered on registration, not dropped for having missed the
    // moment: `lostFired` guards `lose()` against firing this cb a second time, so a late
    // registration replaying the remembered reason here is the only delivery that cb will ever get.
    const onLost = (cb: (reason: string) => void): void => {
      lostCb = cb;
      if (lostFired && lostReason !== null) cb(lostReason);
    };

    const timer = setTimeout(
      () => fail("timeout", `no hello frame from ${url} within ${timeoutMs}ms`),
      timeoutMs,
    );
    timer.unref();

    req.on("error", (err) => {
      const e = err as NodeJS.ErrnoException;
      if (settled) return void lose(`${e.code ?? e.name}: ${e.message}`);
      fail(causeOf(e), `${url}: ${e.message}`);
    });

    req.on("response", (res: IncomingMessage) => {
      if (res.statusCode !== 200) {
        res.resume(); // drain, or the socket lingers
        return void fail("unusable", `${url} answered ${res.statusCode}, not an event stream`);
      }
      res.setEncoding("utf8");
      let seen = "";
      res.on("data", (chunk: string) => {
        if (settled) return;
        seen += chunk;
        // `registerClient` runs in the same synchronous block that writes this frame, so the
        // frame ARRIVING is the receipt that we are counted and the countdown was re-assessed.
        // Resolving on TCP connect, or on headers alone, would be a receipt for a weaker fact.
        if (/^event: hello$/m.test(seen)) succeed();
      });
      res.on("end", () => lose(`the event stream from ${url} ended`));
      res.on("close", () => {
        if (!settled) return void fail("vanished", `${url} closed the stream before a hello frame`);
        lose(`the connection to ${url} closed`);
      });
      res.on("error", (err) => lose(`${url}: ${(err as Error).message}`));
    });
  });

/**
 * What to do when a hold against a butler named by a LIVE lock fails.
 *
 * Extracted from the I/O so the judgment can be gated with no process and no timing. Two arms --
 * the third outcome, reuse, is the `ok` path and never reaches here.
 */
export type ReuseOutcome =
  | { readonly kind: "spawn"; readonly note: string }
  | { readonly kind: "refuse"; readonly message: string };

// A reason is a clause inside somebody's sentence. Anything multi-line arriving here is a stack
// or a dump, and a human meeting a stack in the middle of an explanation reads it as a crash.
const asClause = (reason: string): string => reason.split("\n")[0]!.trim();

export const decideAfterFailedHold = (
  docDir: string,
  lock: ButlerLockInfo,
  reread: ButlerLockInfo | null,
  reason: string,
): ReuseOutcome =>
  // The pid is gone: the butler exited between our lock read and our hold -- this row's own race.
  // It self-heals, because a dead holder's lock is stale and `claimButlerLock` reclaims it. NOTE
  // this branch is narrow by construction: a cleanly idle-exiting butler releases its own lock on
  // the way out, so `liveButlerLock` would have returned null and there would have been no reuse
  // decision at all. Only an exit landing INSIDE the window gets here.
  reread === null
    ? {
        kind: "spawn",
        note:
          `zettel edit: the butler holding ${docDir} (pid ${lock.pid}, port ${lock.port}) exited ` +
          `before this invocation could connect (${asClause(reason)}). Starting a fresh one.`,
      }
    // Still alive, and not accepting: mid-startup (the lock is claimed BEFORE the socket binds --
    // butler/src/index.ts:65 vs :142), or wedged. Name the pid the RE-READ found, not the one we
    // first saw: in the time we spent failing, a different process may have taken the claim, and
    // sending someone to `kill` a pid that no longer owns this record is worse than saying nothing.
    : {
        kind: "refuse",
        message:
          `zettel edit: a butler (pid ${reread.pid}) claims ${docDir} on port ${reread.port} but is ` +
          `not accepting connections (${asClause(reason)}). Nothing was started. Stop that process, ` +
          `or wait for it to finish starting and try again.`,
      };
