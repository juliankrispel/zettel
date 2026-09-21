import type { SyncBinding } from "./sync-state.ts";
import type { SyncHealth } from "./sync-backoff.ts";

/** Just the part of `Response` this loop reads, so a test can supply one without a socket. */
export interface SseResponse {
  readonly status: number;
  readonly body: { getReader(): { read(): Promise<{ value?: Uint8Array; done: boolean }> } } | null;
}

export interface SseDeps {
  readonly fetch: (url: string, init: { signal: AbortSignal }) => Promise<SseResponse>;
  /** Injected so a test can assert the SCHEDULE without waiting out a real backoff. */
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly runSync: (binding: SyncBinding) => Promise<void>;
  readonly log: (line: string) => void;
  readonly health: SyncHealth;
}

/**
 * Wait, but wake immediately if the subscription is aborted.
 *
 * Both halves matter. Unref'd and abort-aware, because with a 5m ceiling a plain `setTimeout`
 * would hold `serve --stop` open for whatever the wait had left to run. And the listener is
 * DETACHED on the normal path: one attached per attempt and never removed is a leak that trips
 * Node's max-listener warning during exactly the long outage this module exists to make quiet.
 */
export const abortableSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise<void>((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const onAbort = (): void => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, ms);
    timer.unref?.();
    signal.addEventListener("abort", onAbort, { once: true });
  });

/**
 * One record's receive side: hold an SSE stream open, and re-sync whenever it says something
 * changed. Lifted out of `serve-verb.ts` so the RETRY POLICY is testable without a relay — the
 * 2026-09-21 incident lived entirely in this loop's error handling and nothing could reach it.
 *
 * Every path that waits goes through `health`, which is what guarantees no branch can
 * reintroduce an unbounded retry: a non-200, a thrown fetch, and a stream that simply ends are
 * all failures of the same connection, and the only way to wait here is to ask what to do next.
 * A permanent failure returns instead of waiting, which is how the loop is allowed to end.
 */
export const runSseSubscription = async (
  binding: SyncBinding, signal: AbortSignal, deps: SseDeps,
): Promise<void> => {
  const url = `${binding.relay}/.well-known/zettel/relay/records/${binding.recordId}/events`;

  /** Report the failure and wait as told. True means the loop must stop for good. */
  const backOff = async (err: Error): Promise<boolean> => {
    if (signal.aborted) return true;
    const decision = deps.health.onFailure(binding.recordId, err);
    if (decision.log !== null) deps.log(decision.log);
    if (decision.action === "stop") return true;
    await deps.sleep(decision.delayMs, signal);
    return false;
  };

  while (!signal.aborted) {
    try {
      const res = await deps.fetch(url, { signal });
      if (res.status !== 200 || res.body === null) {
        if (await backOff(new Error(`relay answered ${res.status}`))) return;
        continue;
      }

      // A live connection clears the trouble: a relay that flaps must come back to the base
      // delay, not stay parked on the 5m poll its last outage earned.
      const recovered = deps.health.onConnect(binding.recordId);
      if (recovered.log !== null) deps.log(recovered.log);

      // ON (RE)CONNECT, A MANIFEST DIFF BOTH DIRECTIONS (spec §4) — not only the events this
      // stream happens to replay: a connection opened after this host was offline for a
      // while must catch up on everything it missed, and a manifest diff is what already
      // does that (`eventsSince`/SSE replay is a wake-up signal only, never the catch-up
      // mechanism itself — the fold is the decider, see sync-engine.ts).
      await deps.runSync(binding);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let boundary: number;
        let changed = false;
        while ((boundary = buf.indexOf("\n\n")) !== -1) {
          const frame = buf.slice(0, boundary);
          buf = buf.slice(boundary + 2);
          if (frame.startsWith("event: txn")) changed = true;
        }
        // One manifest covers every complete event already delivered in this chunk.
        if (changed) await deps.runSync(binding);
      }
    } catch (err) {
      if (signal.aborted) return;
      if (await backOff(err as Error)) return;
      continue;
    }
    // The stream ended without throwing. That is still a dropped connection, so it waits on the
    // same schedule — but the `onConnect` above already reset it, so a healthy relay that cycles
    // its stream reconnects at the base delay rather than decaying.
    if (await backOff(new Error("stream ended"))) return;
  }
};
