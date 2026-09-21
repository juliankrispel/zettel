import { RecordIdCollision } from "./sync-state.ts";

/**
 * A failure retrying cannot fix. A record ID naming several local directories is a fact about
 * the shelf, not about the network: every future attempt reaches the same fork and refuses. The
 * only cure is a person moving a directory, so the loop stops and says so instead of spinning.
 */
const isPermanent = (err: Error): boolean => err instanceof RecordIdCollision;

/**
 * How long to wait before the next attempt at a relay that just failed.
 *
 * The SSE subscription loop used a FLAT 2s retry with no ceiling and no give-up. Against a relay
 * that will never answer again — an expired demo tunnel, say — that is ~1,800 attempts an hour,
 * each one re-running a whole-document read. One such binding logged 324,981 retries in a single
 * session and pinned a core; see the 2026-09-21 incident.
 *
 * Doubling from the same 2s base keeps a brief blip cheap to recover from while a lasting outage
 * settles into a slow poll. The cap is what makes the loop safe to leave running forever, which
 * is what lets a tunnel that comes back reconnect on its own with nothing to restart.
 */
export const BACKOFF_BASE_MS = 2_000;
export const BACKOFF_CAP_MS = 5 * 60_000;

/**
 * The delay after `consecutiveFailures` failures in a row — 1 for the first retry. Callers reset
 * the count to zero on a successful connect, so the next failure starts again at the base.
 */
export const backoffMs = (consecutiveFailures: number): number => {
  const n = Math.max(1, consecutiveFailures);
  // 2 ** (n - 1) overflows to Infinity for absurd n, which Math.min resolves to the cap.
  return Math.min(BACKOFF_BASE_MS * 2 ** (n - 1), BACKOFF_CAP_MS);
};

/** One failing binding, as `zettel serve --status` reports it. */
export interface SyncTrouble {
  readonly recordId: string;
  readonly consecutiveFailures: number;
  /** True once the loop has STOPPED. A dormant binding is not being retried at all. */
  readonly dormant: boolean;
  readonly reason: string;
}

export type FailureDecision =
  | { readonly action: "retry"; readonly delayMs: number; readonly log: string | null }
  | { readonly action: "stop"; readonly log: string | null };

interface BindingState {
  consecutiveFailures: number;
  dormant: boolean;
  reason: string;
  announced: boolean;
  cappedAnnounced: boolean;
}

/**
 * Whether to retry a failing sync binding, how long to wait, and what to say about it.
 *
 * Two rules do the work. **A permanent failure stops the loop** — a record ID that names several
 * directories cannot be resolved by asking again, so retrying it forever is pure waste; the loop
 * exits and the binding goes dormant until a person fixes the shelf. **Everything else is
 * transient** and keeps retrying on a capped backoff, because a relay that is down now may be up
 * later and nobody should have to restart the butler to pick it up again.
 *
 * Logging happens on TRANSITIONS, never per attempt: entering trouble, settling at the cap, and
 * recovering. That is what keeps an outage worth two lines instead of the 324,981 that one
 * expired tunnel wrote on 2026-09-21.
 */
export class SyncHealth {
  readonly #states = new Map<string, BindingState>();

  onFailure(recordId: string, err: Error): FailureDecision {
    const prev = this.#states.get(recordId);
    if (isPermanent(err)) {
      if (prev?.dormant === true) return { action: "stop", log: null };
      this.#states.set(recordId, {
        consecutiveFailures: (prev?.consecutiveFailures ?? 0) + 1,
        dormant: true, reason: err.message,
        announced: true, cappedAnnounced: true,
      });
      return { action: "stop", log: `sync: ${recordId} — ${err.message}` };
    }

    const consecutiveFailures = (prev?.consecutiveFailures ?? 0) + 1;
    const delayMs = backoffMs(consecutiveFailures);
    const state: BindingState = {
      consecutiveFailures, dormant: false, reason: err.message,
      announced: prev?.announced ?? false,
      cappedAnnounced: prev?.cappedAnnounced ?? false,
    };
    let log: string | null = null;
    // THE SECOND CONSECUTIVE FAILURE, not the first. `cmdServe` opens every binding's
    // subscription before it learns another server already holds the port, then aborts them —
    // so every ordinary CLI invocation brushes against a dead relay for a few milliseconds.
    // Announcing on the first failure made each of those print a sync complaint; waiting for the
    // second costs a real butler ~2s of silence and keeps short-lived processes quiet.
    if (!state.announced && consecutiveFailures >= 2) {
      state.announced = true;
      log = `sync: ${recordId} unreachable (${err.message}); retrying`;
    } else if (state.announced && delayMs >= BACKOFF_CAP_MS && !state.cappedAnnounced) {
      state.cappedAnnounced = true;
      log = `sync: ${recordId} still unreachable after ${consecutiveFailures} attempts; polling every 5m`;
    }
    this.#states.set(recordId, state);
    return { action: "retry", delayMs, log };
  }

  /** A successful connect. Clears the trouble and reports recovery once. */
  onConnect(recordId: string): { readonly log: string | null } {
    const prev = this.#states.get(recordId);
    this.#states.delete(recordId);
    if (prev === undefined || !prev.announced) return { log: null };
    return { log: `sync: ${recordId} reconnected after ${prev.consecutiveFailures} attempts` };
  }

  troubled(): readonly SyncTrouble[] {
    return [...this.#states].map(([recordId, s]) => ({
      recordId, consecutiveFailures: s.consecutiveFailures,
      dormant: s.dormant, reason: s.reason,
    }));
  }
}
